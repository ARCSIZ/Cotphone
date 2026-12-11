const express = require('express');
const { validateInitData } = require('../telegramAuth');
const { issueToken } = require('../middleware/auth');
const { query } = require('../db/pool');

const router = express.Router();

// Главный админ (tech_admin) — Telegram ID из ADMIN_TG_ID (см. adminIds.js).
// Роль восстанавливается автоматически при каждом логине этого tg_id,
// даже если её по ошибке снимут через админку/БД напрямую.
const { isTechAdminTgId } = require('../adminIds');

/**
 * POST /api/auth/telegram
 * body: { initData: string }
 *
 * Проверяет подпись Telegram, создаёт пользователя (и его wallet/tg-профиль-заготовку)
 * при первом визите, возвращает JWT для дальнейших запросов.
 */
router.post('/telegram', async (req, res) => {
  const { initData } = req.body || {};
  const result = validateInitData(initData);
  if (!result.ok) {
    return res.status(401).json({ error: result.reason });
  }

  const tgUser = result.user;
  const tgId = String(tgUser.id);
  const isTechAdmin = isTechAdminTgId(tgId);

  try {
    // upsert пользователя.
    // role: если это жёстко прошитый tech_admin — всегда 'tech_admin' (перетирает
    // что угодно, что было раньше). Для всех остальных — не трогаем role при
    // повторном логине (COALESCE с текущим значением через подзапрос ниже),
    // чтобы обычный логин не сбрасывал ранее выданную роль admin/owner на 'user'.
    //
    // ИСКЛЮЧЕНИЕ (role_locked): если сработала анти-массовый-снос защита
    // (см. checkMassDeleteSafeguard в routes/admin.js) — role_locked=TRUE, и
    // тогда роль НЕ восстанавливается автоматически даже для жёстко прошитого
    // tech_admin. Это намеренно: цель защиты — гарантированно отобрать права
    // до ручного разбирательства, а автоматическое авто-восстановление при
    // следующем же логине свело бы её на нет. Разблокировка — только прямым
    // SQL из консоли Railway (см. комментарий у колонки в schema.sql).
    const upsertSql = `
      INSERT INTO users (tg_id, tg_first_name, tg_last_name, tg_username, is_admin, role, last_seen_at)
      VALUES ($1, $2, $3, $4, $5, $6, now())
      ON CONFLICT (tg_id) DO UPDATE SET
        tg_first_name = EXCLUDED.tg_first_name,
        tg_last_name = EXCLUDED.tg_last_name,
        tg_username = EXCLUDED.tg_username,
        is_admin = users.is_admin OR EXCLUDED.is_admin,
        role = CASE
          WHEN users.role_locked THEN users.role
          WHEN $6 = 'tech_admin' THEN 'tech_admin'
          ELSE users.role
        END,
        last_seen_at = now()
      RETURNING id, tg_id, tg_first_name, tg_last_name, tg_username, is_admin, role, is_banned, ban_reason, created_at, role_locked
    `;
    const { rows } = await query(upsertSql, [
      tgId,
      tgUser.first_name || null,
      tgUser.last_name || null,
      tgUser.username || null,
      isTechAdmin,
      isTechAdmin ? 'tech_admin' : 'user',
    ]);
    const user = rows[0];
    if (isTechAdmin && user.role !== 'tech_admin') {
      // Самая частая причина "секрет задал, а админку не выдаёт" — role_locked.
      console.warn(`[auth] tg_id ${tgId} is ADMIN_TG_ID but got role '${user.role}'` +
        (user.role_locked ? ` because role_locked=TRUE. Unlock: UPDATE users SET role_locked = FALSE WHERE tg_id = '${tgId}';` : ''));
    }

    if (user.is_banned) {
      return res.status(403).json({ error: 'banned', reason: user.ban_reason || null });
    }

    // Гарантируем существование wallet со стартовым балансом $4500 (стартовый капитал персонажа) (только при первом создании)
    await query(
      `INSERT INTO wallets (user_id, usd_balance) VALUES ($1, 4500.00)
       ON CONFLICT (user_id) DO NOTHING`,
      [user.id]
    );

    // Гарантируем строку tg_profiles (без onboarding — фронт сам спросит никнейм/юз при первом входе)
    const existingProfile = await query('SELECT user_id, onboarded FROM tg_profiles WHERE user_id = $1', [user.id]);
    if (existingProfile.rows.length === 0) {
      // Временный handle, который клиент обязан сменить на онбординге (onboarded=false).
      // Раньше `user${id}${rand}`.slice(0,10) при длинных id обрезал случайную часть
      // с конца, из-за чего разные пользователи могли получить одинаковый tempHandle —
      // а handle UNIQUE NOT NULL, так что второй INSERT падал с 500 и человек не мог
      // зайти вообще. Теперь используем крипто-случайный суффикс фиксированной длины,
      // не зависящей от длины id, и ретраим на случай редкой коллизии.
      let tempHandle;
      let inserted = false;
      for (let attempt = 0; attempt < 5 && !inserted; attempt++) {
        tempHandle = 'u' + require('crypto').randomBytes(5).toString('hex').slice(0, 9);
        try {
          await query(
            `INSERT INTO tg_profiles (user_id, display_name, handle, onboarded)
             VALUES ($1, $2, $3, false)`,
            [user.id, tgUser.first_name || 'User', tempHandle]
          );
          inserted = true;
        } catch (e) {
          if (e.code === '23505') continue; // unique_violation на handle — пробуем другой
          throw e;
        }
      }
      if (!inserted) throw new Error('failed_to_generate_temp_handle');
    }

    const token = issueToken({ uid: user.id, tg_id: user.tg_id, is_admin: user.is_admin, role: user.role });

    return res.json({
      token,
      user: {
        id: user.id,
        tg_id: user.tg_id,
        first_name: user.tg_first_name,
        last_name: user.tg_last_name,
        username: user.tg_username,
        is_admin: user.is_admin,
        role: user.role,
      },
    });
  } catch (e) {
    console.error('[auth/telegram] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * GET /api/auth/me
 * Быстрая проверка валидности токена + актуальные данные пользователя.
 */
router.get('/me', require('../middleware/auth').requireAuth, async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT u.id, u.tg_id, u.tg_first_name, u.tg_last_name, u.tg_username, u.is_admin, u.role,
              p.display_name, p.handle, p.avatar_url, p.bio, p.onboarded
       FROM users u
       LEFT JOIN tg_profiles p ON p.user_id = u.id
       WHERE u.id = $1`,
      [req.user.uid]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    await query('UPDATE users SET last_seen_at = now() WHERE id = $1', [req.user.uid]);
    return res.json({ user: rows[0] });
  } catch (e) {
    console.error('[auth/me] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

module.exports = router;
