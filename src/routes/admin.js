const express = require('express');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { pool, query } = require('../db/pool');
const {
  canManageMoney,
  canDeleteCharacter,
  canBan,
  canGrantRole,
  canManageRoles,
  canManagePresident,
  assignableRoles,
} = require('../roles');
const logFeed = require('../adminLogFeed');
const { sendTelegramMessage } = require('../notifications');
const { SUPPORTED_SYMBOLS } = require('../cryptoPrices');

const router = express.Router();

// Все роуты этого файла — только для сотрудников (проверяется дальше на каждом
// роуте конкретное право через roles.js, т.к. права у admin/owner/tech_admin разные).
router.use(requireAuth, requireAdmin);

async function logAction(actorId, targetId, action, details) {
  try {
    await query(
      `INSERT INTO admin_action_log (actor_id, target_id, action, details) VALUES ($1, $2, $3, $4)`,
      [actorId, targetId || null, action, details ? JSON.stringify(details) : null]
    );
  } catch (e) {
    console.error('[admin] failed to write action log:', e);
    // Не блокируем основное действие из-за лога
  }
}

// ────────────────────────────────────────────────────────────────
// АНТИ-МАССОВЫЙ-СНОС ЗАЩИТА
// ────────────────────────────────────────────────────────────────
// Если один и тот же admin/owner/tech_admin удаляет 10+ персонажей, которые
// БЫЛИ ОДОБРЕНЫ (status='approved' на момент удаления), в течение 60 секунд —
// это подозрительно похоже на взлом аккаунта или злонамеренный/ошибочный
// массовый снос игроков, а не на обычную модерацию (модерация обычно чистит
// pending/rejected заявки, а не рушит уже одобренных персонажей пачками).
// Черновики/отклонённые заявки в счётчик НЕ идут — удаление мусора не должно
// триггерить защиту.
//
// При срабатывании:
//  - роль обнулятеся до 'user' (и is_admin=false, чтобы старый фолбэк-чек в
//    requireAdmin тоже не пропустил);
//  - role_locked=TRUE — блокирует любое автоматическое восстановление роли
//    при логине, В ТОМ ЧИСЛЕ для жёстко прошитого tech_admin (см. auth.js);
//  - разблокировать может только тот, кто имеет прямой доступ к БД (консоль
//    Railway) — намеренно нет никакого API/UI для снятия role_locked, чтобы
//    взломанный или скомпрометированный аккаунт не мог сам себя разблокировать.
const MASS_DELETE_THRESHOLD = 10;
const MASS_DELETE_WINDOW_MS = 60 * 1000;

async function checkMassDeleteSafeguard(actorId) {
  try {
    const { rows } = await query(
      `SELECT count(*)::int AS cnt
       FROM admin_action_log
       WHERE actor_id = $1
         AND action = 'delete_character'
         AND created_at >= now() - interval '60 seconds'
         AND (details->>'was_approved')::boolean IS TRUE`,
      [actorId]
    );
    const recentApprovedDeletes = rows[0]?.cnt || 0;
    if (recentApprovedDeletes < MASS_DELETE_THRESHOLD) return null;

    const actorRes = await query('SELECT id, role, tg_id, tg_username FROM users WHERE id = $1', [actorId]);
    const actor = actorRes.rows[0];
    if (!actor || actor.role === 'user') return null; // уже разжалован — ничего делать не нужно

    const reason = `Автоблокировка: удалено ${recentApprovedDeletes} одобренных персонажей за 60 секунд (была роль: ${actor.role}).`;
    await query(
      `UPDATE users SET role = 'user', is_admin = FALSE, role_locked = TRUE,
                          role_locked_at = now(), role_locked_reason = $2
       WHERE id = $1`,
      [actorId, reason]
    );
    await logAction(actorId, actorId, 'auto_role_lock', {
      previous_role: actor.role,
      approved_deletes_last_60s: recentApprovedDeletes,
      reason,
    });
    console.warn(`[admin] MASS-DELETE SAFEGUARD TRIGGERED for user id=${actorId} (tg_id=${actor.tg_id}, was ${actor.role}) — role locked to 'user'.`);
    (async () => {
      try {
        await logFeed.logAutoRoleLock({ actor, previousRole: actor.role, count: recentApprovedDeletes });
      } catch (e2) { console.error('[admin] auto-lock logFeed failed:', e2); }
    })();
    return { previousRole: actor.role, count: recentApprovedDeletes };
  } catch (e) {
    console.error('[admin] checkMassDeleteSafeguard failed:', e);
    return null;
  }
}

// ────────────────────────────────────────────────────────────────
// МОЯ РОЛЬ / ПРАВА — фронту нужно знать, что показывать в интерфейсе
// ────────────────────────────────────────────────────────────────

/** GET /api/admin/me — моя роль и список доступных мне действий */
router.get('/me', async (req, res) => {
  const role = req.user.role;
  return res.json({
    role,
    permissions: {
      canManageMoney: canManageMoney(role),
      canDeleteCharacter: canDeleteCharacter(role),
      canBan: canBan(role),
      canManageRoles: canManageRoles(role),
      canManagePresident: canManagePresident(role),
      assignableRoles: assignableRoles(role),
    },
  });
});

// ────────────────────────────────────────────────────────────────
// ЗАЯВКИ GOV
// ────────────────────────────────────────────────────────────────

/**
 * GET /api/admin/applications?status=pending|approved|rejected (по умолчанию — все, без удалённых)
 *
 * ВАЖНО (перфоманс): раньше здесь всегда отдавался ПОЛНЫЙ form_data (JSONB со
 * всеми ~15 полями анкеты — паспортные данные, здоровье, психика и т.д.) для
 * КАЖДОЙ заявки при КАЖДОМ запросе, а список анкет в админке поллится раз в
 * 5 секунд. При 60+ одобренных анкетах это означало гонять по сети и парсить
 * на клиенте десятки крупных JSON-объектов каждые 5 секунд, хотя на списке
 * реально показываются только имя, фото и био — отсюда минутная загрузка.
 * Список теперь отдаёт только эти три поля из form_data (form_data_brief),
 * а не всю анкету целиком. Полную анкету при открытии карточки конкретного
 * человека фронт запрашивает отдельно через GET /applications/:caseNumber.
 */
router.get('/applications', async (req, res) => {
  const status = req.query.status;
  try {
    const params = [];
    let sql = `SELECT a.id, a.user_id, a.slot, a.case_number, a.full_name, a.status,
                      jsonb_build_object(
                        'firstName', a.form_data->>'firstName',
                        'lastName', a.form_data->>'lastName',
                        'photo', a.form_data->>'photo',
                        'bio', a.form_data->>'bio'
                      ) AS form_data_brief,
                      a.passport_number, a.reviewed_by, a.reviewed_at, a.submitted_at, a.reject_reason,
                      u.tg_id, u.tg_username, u.is_banned,
                      r.tg_username AS reviewed_by_username, r.tg_first_name AS reviewed_by_name
               FROM gov_applications a
               JOIN users u ON u.id = a.user_id
               LEFT JOIN users r ON r.id = a.reviewed_by
               WHERE a.deleted_at IS NULL`;
    if (status) {
      params.push(status);
      sql += ` AND a.status = $${params.length}`;
    }
    sql += ' ORDER BY a.submitted_at DESC';
    const { rows } = await query(sql, params);
    return res.json({ applications: rows });
  } catch (e) {
    console.error('[admin/applications GET] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * GET /api/admin/applications/:caseNumber — полная анкета одной заявки
 * (весь form_data), для карточки-шита в админке. Отдельно от списка выше,
 * чтобы список оставался лёгким при поллинге.
 */
router.get('/applications/:caseNumber', async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT a.id, a.user_id, a.slot, a.case_number, a.full_name, a.form_data, a.status,
              a.passport_number, a.reviewed_by, a.reviewed_at, a.submitted_at, a.reject_reason,
              u.tg_id, u.tg_username, u.is_banned,
              r.tg_username AS reviewed_by_username, r.tg_first_name AS reviewed_by_name
       FROM gov_applications a
       JOIN users u ON u.id = a.user_id
       LEFT JOIN users r ON r.id = a.reviewed_by
       WHERE a.case_number = $1 AND a.deleted_at IS NULL`,
      [req.params.caseNumber]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    return res.json({ application: rows[0] });
  } catch (e) {
    console.error('[admin/applications/:caseNumber GET] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * PATCH /api/admin/applications/:caseNumber
 * body: { status: 'approved' | 'rejected' | 'pending', reason?: string }
 * При отклонении (status='rejected') причина ОБЯЗАТЕЛЬНА — игрок должен видеть,
 * что не так с анкетой, а не просто получить отказ без объяснений.
 */
router.patch('/applications/:caseNumber', async (req, res) => {
  const status = req.body?.status;
  if (!['approved', 'rejected', 'pending'].includes(status)) {
    return res.status(400).json({ error: 'invalid_status' });
  }
  const reason = req.body?.reason ? String(req.body.reason).trim().slice(0, 500) : null;
  if (status === 'rejected' && !reason) {
    return res.status(400).json({ error: 'reason_required' });
  }
  try {
    const { rows } = await query(
      `UPDATE gov_applications
       SET status = $2, reviewed_by = $3, reviewed_at = now(),
           reject_reason = CASE WHEN $2 = 'rejected' THEN $4 ELSE NULL END
       WHERE case_number = $1 AND deleted_at IS NULL
       RETURNING id, user_id, case_number, full_name, status, reviewed_at, reject_reason, passport_number`,
      [req.params.caseNumber, status, req.user.uid, reason]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    const app = rows[0];

    // Одобренный персонаж получает свой «телефон» (кошелёк, соцсети…) — см. personas.js.
    const personas = require('../personas');
    personas.invalidate(app.user_id);
    let personaId = null;
    if (status === 'approved') {
      try { personaId = await personas.ensurePersona(app.id); } catch (e) { console.error('[admin] ensurePersona failed:', e.message); }
    }

    // Кто принял/отклонил — фиксируем в общем журнале действий (для фильтров/аудита),
    // а не только в reviewed_by анкеты.
    if (status === 'approved' || status === 'rejected') {
      await logAction(req.user.uid, app.user_id, status === 'approved' ? 'approve_character' : 'reject_character', {
        case_number: app.case_number, full_name: app.full_name, reason: reason || null,
        passport_number: app.passport_number,
      });
    }

    // Уведомление игроку в личку бота + лог в служебную группу — best-effort,
    // не блокируем ответ администратору, если Telegram недоступен.
    (async () => {
      try {
        const actorRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [req.user.uid]);
        const targetRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [app.user_id]);
        const actor = actorRes.rows[0];
        const target = targetRes.rows[0];
        // «Одобрено» — на телефон самого персонажа (у него теперь свой телефон),
        // бот всё равно пишет владельцу (tg_id персоны < 0 → phoneNotify найдёт владельца).
        let notifyTgId = target?.tg_id;
        if (status === 'approved' && personaId && personaId !== app.user_id) {
          const pr = await query('SELECT tg_id FROM users WHERE id = $1', [personaId]);
          if (pr.rows[0]) notifyTgId = pr.rows[0].tg_id;
        }

        if (status === 'approved' || status === 'rejected') {
          await logFeed.logCharacterDecision({
            actor, target, fullName: app.full_name, caseNumber: app.case_number,
            passportNumber: app.passport_number, decision: status, reason,
          });
        }

        if (notifyTgId) {
          const passportLabel = app.passport_number ? `паспорт #${app.passport_number}` : `ID персонажа ${escapeHtmlNotif(app.case_number)}`;
          if (status === 'approved') {
            await sendTelegramMessage(notifyTgId,
              `✅ <b>Анкета одобрена</b>\n\nПерсонаж «${escapeHtmlNotif(app.full_name)}» (${passportLabel}) прошёл проверку.`, { category: 'admin', app: 'gov' });
          } else if (status === 'rejected') {
            await sendTelegramMessage(notifyTgId,
              `❌ <b>Анкета отклонена</b>\n\nПерсонаж «${escapeHtmlNotif(app.full_name)}» (${passportLabel}) не прошёл проверку.\n📝 Причина: ${escapeHtmlNotif(reason)}\n\nВы можете исправить анкету и подать её заново.`, { category: 'admin', app: 'gov' });
          }
        }
      } catch (notifyErr) {
        console.error('[admin/applications PATCH] notify/log failed:', notifyErr);
      }
    })();

    return res.json({ application: app });
  } catch (e) {
    console.error('[admin/applications PATCH] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

function escapeHtmlNotif(str) {
  return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * DELETE /api/admin/applications/:caseNumber — удалить персонажа (освобождает слот).
 * Доступно tech_admin, owner, admin (все три роли имеют это право по ТЗ).
 */
router.delete('/applications/:caseNumber', async (req, res) => {
  if (!canDeleteCharacter(req.user.role)) return res.status(403).json({ error: 'insufficient_role' });
  try {
    const { rows } = await query(
      `UPDATE gov_applications SET deleted_at = now(), deleted_by = $2
       WHERE case_number = $1 AND deleted_at IS NULL
       RETURNING id, user_id, slot, case_number, full_name, passport_number, status`,
      [req.params.caseNumber, req.user.uid]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    const wasApproved = rows[0].status === 'approved';
    require('../personas').invalidate(rows[0].user_id);
    await logAction(req.user.uid, rows[0].user_id, 'delete_character', {
      case_number: rows[0].case_number,
      full_name: rows[0].full_name,
      slot: rows[0].slot,
      passport_number: rows[0].passport_number,
      was_approved: wasApproved,
    });
    // Анти-массовый-снос защита: только удаления ОДОБРЕННЫХ персонажей считаются
    // (см. checkMassDeleteSafeguard выше). Не блокируем ответ клиенту, если она
    // сработает не мгновенно, но и не даём ей потеряться — ждём результат, чтобы
    // при необходимости сообщить актёру, что его только что разжаловали.
    let safeguardResult = null;
    if (wasApproved) {
      safeguardResult = await checkMassDeleteSafeguard(req.user.uid);
    }
    (async () => {
      try {
        const actorRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [req.user.uid]);
        await logFeed.logCharacterDeleted({
          actor: actorRes.rows[0], fullName: rows[0].full_name, caseNumber: rows[0].case_number,
          passportNumber: rows[0].passport_number,
        });
      } catch (e2) { console.error('[admin/applications DELETE] log failed:', e2); }
    })();
    const response = { ok: true, deleted: rows[0] };
    if (safeguardResult) {
      response.roleLocked = true;
      response.message = `Вы удалили ${safeguardResult.count} одобренных персонажей за минуту — роль "${safeguardResult.previousRole}" автоматически снята в целях безопасности. Восстановление возможно только вручную через администрирование БД.`;
    }
    return res.json(response);
  } catch (e) {
    console.error('[admin/applications DELETE] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// ФРАКЦИИ (заявки на создание + управление)
// ────────────────────────────────────────────────────────────────

/** GET /api/admin/factions?status=pending|approved|rejected — заявки/фракции с инфо о владельце */
router.get('/factions', async (req, res) => {
  const status = req.query.status;
  try {
    const params = [];
    let sql = `
      SELECT f.id, f.name, f.description, f.group_url, f.avatar_url, f.owner_id,
             f.status, f.balance, f.created_at, f.reviewed_at, f.reject_reason,
             u.tg_id AS owner_tg_id, u.tg_username AS owner_username, u.is_banned AS owner_banned,
             COALESCE(p.display_name, u.tg_first_name, 'Игрок') AS owner_name,
             r.tg_username AS reviewed_by_username, r.tg_first_name AS reviewed_by_name,
             (SELECT count(*)::int FROM faction_members m WHERE m.faction_id = f.id) AS members_count
      FROM factions f
      JOIN users u ON u.id = f.owner_id
      LEFT JOIN tg_profiles p ON p.user_id = f.owner_id
      LEFT JOIN users r ON r.id = f.reviewed_by`;
    if (status) {
      params.push(status);
      sql += ` WHERE f.status = $${params.length}`;
    }
    sql += ' ORDER BY f.created_at DESC';
    const { rows } = await query(sql, params);
    return res.json({ factions: rows });
  } catch (e) {
    console.error('[admin/factions GET] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * PATCH /api/admin/factions/:id — одобрить или отклонить заявку на фракцию.
 * При одобрении владелец сразу становится участником со ролью 'owner'.
 */
router.patch('/factions/:id', async (req, res) => {
  const factionId = parseInt(req.params.id, 10);
  const status = req.body?.status;
  if (!Number.isInteger(factionId)) return res.status(400).json({ error: 'invalid_faction_id' });
  if (!['approved', 'rejected', 'pending'].includes(status)) {
    return res.status(400).json({ error: 'invalid_status' });
  }
  const reason = req.body?.reason ? String(req.body.reason).trim().slice(0, 500) : null;
  if (status === 'rejected' && !reason) {
    return res.status(400).json({ error: 'reason_required' });
  }
  try {
    const { rows } = await query(
      `UPDATE factions
       SET status = $2, reviewed_by = $3, reviewed_at = now(),
           reject_reason = CASE WHEN $2 = 'rejected' THEN $4 ELSE NULL END
       WHERE id = $1
       RETURNING id, name, owner_id, status, reject_reason`,
      [factionId, status, req.user.uid, reason]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    const faction = rows[0];

    const actorRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [req.user.uid]);
    const ownerRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [faction.owner_id]);
    const actor = actorRes.rows[0];
    const owner = ownerRes.rows[0];

    if (status === 'approved') {
      // Владелец мог тем временем (пока заявка ждала решения) вступить в
      // ДРУГУЮ фракцию через приглашение — тогда его нельзя одновременно
      // сделать owner'ом этой. Проверяем явно, чтобы дать админу понятную
      // ошибку, а не 500 от уникального индекса idx_faction_members_one_per_user.
      // Владелец может состоять в других фракциях; проверяем только аккаунтный лимит владения.
      const limits = require('../limits');
      const overLimit = (await limits.factionsOwnedByAccount(faction.owner_id, { excludeFactionId: factionId })) >= limits.FACTION_OWN_PER_ACCOUNT;
      if (overLimit) {
        // Откатываем статус обратно в pending — заявка остаётся на рассмотрении.
        await query(
          `UPDATE factions SET status = 'pending', reviewed_by = NULL, reviewed_at = NULL WHERE id = $1`,
          [factionId]
        );
        return res.status(409).json({ error: 'owner_in_another_faction' });
      }

      // Владелец автоматически становится участником-владельцем своей фракции
      try {
        await query(
          `INSERT INTO faction_members (faction_id, user_id, role)
           VALUES ($1, $2, 'owner')
           ON CONFLICT (faction_id, user_id) DO UPDATE SET role = 'owner'`,
          [factionId, faction.owner_id]
        );
      } catch (e) {
        if (e.code === '23505' && e.constraint === 'idx_faction_members_one_per_user') {
          await query(
            `UPDATE factions SET status = 'pending', reviewed_by = NULL, reviewed_at = NULL WHERE id = $1`,
            [factionId]
          );
          return res.status(409).json({ error: 'owner_in_another_faction' });
        }
        throw e;
      }
      // Уведомляем владельца об одобрении
      try {
        if (owner?.tg_id) {
          const safeName = String(faction.name).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
          require('../notifications').sendTelegramMessage(owner.tg_id,
            `✅ <b>Фракция одобрена</b>\n\nВаша фракция «${safeName}» прошла рассмотрение и открыта.\nУправление — в разделе «Фракции».`, { category: 'admin', app: 'gov' }).catch(() => {});
        }
      } catch (notifyErr) { console.error('[admin/factions PATCH] notify failed:', notifyErr); }

      await logAction(req.user.uid, faction.owner_id, 'approve_faction', { faction_id: factionId, name: faction.name });
      logFeed.logFactionDecision({ actor, factionName: faction.name, ownerName: owner?.tg_username ? `@${owner.tg_username}` : owner?.tg_first_name, decision: 'approved' }).catch(() => {});
    } else if (status === 'rejected') {
      // Снимаем ВСЁ членство — и владельца, и рядовых сотрудников, если они
      // успели набраться при более раннем approve. Раньше удалялся только
      // owner: рядовые member'ы оставались висеть на фракции без статуса
      // 'approved' — сами не видели её (GET /mine фильтрует по
      // status='approved'), но уникальный индекс не пускал их ни создать
      // свою фракцию, ни вступить в другую, хотя canCreate отвечал true.
      await query(
        `DELETE FROM faction_members WHERE faction_id = $1`,
        [factionId]
      );
      await logAction(req.user.uid, faction.owner_id, 'reject_faction', { faction_id: factionId, name: faction.name, reason });
      logFeed.logFactionDecision({ actor, factionName: faction.name, ownerName: owner?.tg_username ? `@${owner.tg_username}` : owner?.tg_first_name, decision: 'rejected', reason }).catch(() => {});
      try {
        if (owner?.tg_id) {
          const safeName = String(faction.name).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
          sendTelegramMessage(owner.tg_id,
            `❌ <b>Заявка на фракцию отклонена</b>\n\nФракция «${safeName}» не прошла рассмотрение.\n📝 Причина: ${escapeHtmlNotif(reason)}\n\nВы можете подать заявку заново.`, { category: 'admin', app: 'gov' }).catch(() => {});
        }
      } catch (notifyErr) { console.error('[admin/factions PATCH] notify failed:', notifyErr); }
    } else {
      // Ручной возврат в pending должен, как и rejected, снимать ВСЁ
      // членство — и владельца, и рядовых сотрудников, если оно успело
      // набраться при approve (см. комментарий в ветке rejected выше).
      await query(
        `DELETE FROM faction_members WHERE faction_id = $1`,
        [factionId]
      );
      await logAction(req.user.uid, faction.owner_id, 'pending_faction', { faction_id: factionId, name: faction.name });
    }

    return res.json({ ok: true, faction });
  } catch (e) {
    console.error('[admin/factions PATCH] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** DELETE /api/admin/factions/:id — расформировать фракцию полностью */
router.delete('/factions/:id', async (req, res) => {
  const factionId = parseInt(req.params.id, 10);
  if (!Number.isInteger(factionId)) return res.status(400).json({ error: 'invalid_faction_id' });
  try {
    const { rows } = await query('DELETE FROM factions WHERE id = $1 RETURNING id, name, owner_id', [factionId]);
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    await logAction(req.user.uid, rows[0].owner_id, 'delete_faction', { faction_id: factionId, name: rows[0].name });
    (async () => {
      try {
        const actorRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [req.user.uid]);
        await logFeed.logFactionDeleted({ actor: actorRes.rows[0], factionName: rows[0].name });
      } catch (e2) { console.error('[admin/factions DELETE] log failed:', e2); }
    })();
    return res.json({ ok: true });
  } catch (e) {
    console.error('[admin/factions DELETE] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// КРИМИНАЛЬНЫЕ ФРАКЦИИ (даркнет) — заявки на банды + управление.
// Логика 1-в-1 с блоком гос-фракций выше, отдельные таблицы crime_factions/*.
// ────────────────────────────────────────────────────────────────

/** GET /api/admin/crime-factions?status=pending|approved|rejected */
router.get('/crime-factions', async (req, res) => {
  const status = req.query.status;
  try {
    const params = [];
    let sql = `
      SELECT f.id, f.name, f.description, f.group_url, f.avatar_url, f.owner_id,
             f.status, f.balance, f.created_at, f.reviewed_at, f.reject_reason,
             u.tg_id AS owner_tg_id, u.tg_username AS owner_username, u.is_banned AS owner_banned,
             COALESCE(p.display_name, u.tg_first_name, 'Игрок') AS owner_name,
             r.tg_username AS reviewed_by_username, r.tg_first_name AS reviewed_by_name,
             (SELECT count(*)::int FROM crime_faction_members m WHERE m.faction_id = f.id) AS members_count
      FROM crime_factions f
      JOIN users u ON u.id = f.owner_id
      LEFT JOIN tg_profiles p ON p.user_id = f.owner_id
      LEFT JOIN users r ON r.id = f.reviewed_by`;
    if (status) {
      params.push(status);
      sql += ` WHERE f.status = $${params.length}`;
    }
    sql += ' ORDER BY f.created_at DESC';
    const { rows } = await query(sql, params);
    return res.json({ factions: rows });
  } catch (e) {
    console.error('[admin/crime-factions GET] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * PATCH /api/admin/crime-factions/:id — одобрить или отклонить заявку на банду.
 * При одобрении владелец сразу становится участником со ролью 'owner'.
 */
router.patch('/crime-factions/:id', async (req, res) => {
  const factionId = parseInt(req.params.id, 10);
  const status = req.body?.status;
  if (!Number.isInteger(factionId)) return res.status(400).json({ error: 'invalid_faction_id' });
  if (!['approved', 'rejected', 'pending'].includes(status)) {
    return res.status(400).json({ error: 'invalid_status' });
  }
  const reason = req.body?.reason ? String(req.body.reason).trim().slice(0, 500) : null;
  if (status === 'rejected' && !reason) {
    return res.status(400).json({ error: 'reason_required' });
  }
  try {
    const { rows } = await query(
      `UPDATE crime_factions
       SET status = $2, reviewed_by = $3, reviewed_at = now(),
           reject_reason = CASE WHEN $2 = 'rejected' THEN $4 ELSE NULL END
       WHERE id = $1
       RETURNING id, name, owner_id, status, reject_reason`,
      [factionId, status, req.user.uid, reason]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    const faction = rows[0];

    const actorRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [req.user.uid]);
    const ownerRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [faction.owner_id]);
    const actor = actorRes.rows[0];
    const owner = ownerRes.rows[0];

    if (status === 'approved') {
      // Владелец мог тем временем вступить в ДРУГУЮ банду через приглашение —
      // тогда его нельзя одновременно сделать owner'ом этой. Проверяем явно,
      // чтобы вернуть админу понятную ошибку, а не 500 от уникального индекса
      // idx_crime_faction_members_one_per_user.
      const elsewhere = await query(
        'SELECT 1 FROM crime_faction_members WHERE user_id = $1 AND faction_id != $2',
        [faction.owner_id, factionId]
      );
      if (elsewhere.rows.length > 0) {
        await query(
          `UPDATE crime_factions SET status = 'pending', reviewed_by = NULL, reviewed_at = NULL WHERE id = $1`,
          [factionId]
        );
        return res.status(409).json({ error: 'owner_in_another_faction' });
      }

      try {
        await query(
          `INSERT INTO crime_faction_members (faction_id, user_id, role)
           VALUES ($1, $2, 'owner')
           ON CONFLICT (faction_id, user_id) DO UPDATE SET role = 'owner'`,
          [factionId, faction.owner_id]
        );
      } catch (e) {
        if (e.code === '23505' && e.constraint === 'idx_crime_faction_members_one_per_user') {
          await query(
            `UPDATE crime_factions SET status = 'pending', reviewed_by = NULL, reviewed_at = NULL WHERE id = $1`,
            [factionId]
          );
          return res.status(409).json({ error: 'owner_in_another_faction' });
        }
        throw e;
      }
      try {
        if (owner?.tg_id) {
          const safeName = String(faction.name).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
          sendTelegramMessage(owner.tg_id,
            `✅ <b>Банда одобрена</b>\n\nВаша банда «${safeName}» прошла рассмотрение и открыта.\nУправление — в даркнете, раздел «Фракции».`, { category: 'admin', app: 'darknet' }).catch(() => {});
        }
      } catch (notifyErr) { console.error('[admin/crime-factions PATCH] notify failed:', notifyErr); }

      await logAction(req.user.uid, faction.owner_id, 'approve_crime_faction', { faction_id: factionId, name: faction.name });
      logFeed.logCrimeFactionDecision({ actor, factionName: faction.name, ownerName: owner?.tg_username ? `@${owner.tg_username}` : owner?.tg_first_name, decision: 'approved' }).catch(() => {});
    } else if (status === 'rejected') {
      // Снимаем ВСЁ членство — и владельца, и рядовых участников, если они
      // успели набраться при более раннем approve (см. аналогичный
      // комментарий в блоке businesses/factions выше).
      await query(
        `DELETE FROM crime_faction_members WHERE faction_id = $1`,
        [factionId]
      );
      await logAction(req.user.uid, faction.owner_id, 'reject_crime_faction', { faction_id: factionId, name: faction.name, reason });
      logFeed.logCrimeFactionDecision({ actor, factionName: faction.name, ownerName: owner?.tg_username ? `@${owner.tg_username}` : owner?.tg_first_name, decision: 'rejected', reason }).catch(() => {});
      try {
        if (owner?.tg_id) {
          const safeName = String(faction.name).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
          sendTelegramMessage(owner.tg_id,
            `❌ <b>Заявка на банду отклонена</b>\n\nБанда «${safeName}» не прошла рассмотрение.\n📝 Причина: ${escapeHtmlNotif(reason)}\n\nВы можете подать заявку заново.`, { category: 'admin', app: 'darknet' }).catch(() => {});
        }
      } catch (notifyErr) { console.error('[admin/crime-factions PATCH] notify failed:', notifyErr); }
    } else {
      // Ручной возврат в pending должен, как и rejected, снимать ВСЁ
      // членство — и владельца, и рядовых участников, если оно успело
      // набраться при approve (см. комментарий в ветке rejected выше).
      await query(
        `DELETE FROM crime_faction_members WHERE faction_id = $1`,
        [factionId]
      );
      await logAction(req.user.uid, faction.owner_id, 'pending_crime_faction', { faction_id: factionId, name: faction.name });
    }

    return res.json({ ok: true, faction });
  } catch (e) {
    console.error('[admin/crime-factions PATCH] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** DELETE /api/admin/crime-factions/:id — расформировать банду полностью */
router.delete('/crime-factions/:id', async (req, res) => {
  const factionId = parseInt(req.params.id, 10);
  if (!Number.isInteger(factionId)) return res.status(400).json({ error: 'invalid_faction_id' });
  try {
    const { rows } = await query('DELETE FROM crime_factions WHERE id = $1 RETURNING id, name, owner_id', [factionId]);
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    await logAction(req.user.uid, rows[0].owner_id, 'delete_crime_faction', { faction_id: factionId, name: rows[0].name });
    (async () => {
      try {
        const actorRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [req.user.uid]);
        await logFeed.logCrimeFactionDeleted({ actor: actorRes.rows[0], factionName: rows[0].name });
      } catch (e2) { console.error('[admin/crime-factions DELETE] log failed:', e2); }
    })();
    return res.json({ ok: true });
  } catch (e) {
    console.error('[admin/crime-factions DELETE] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// БИЗНЕСЫ (приложение "Business") — заявки на бизнес + управление.
// Логика 1-в-1 с блоком криминальных фракций выше, отдельные таблицы businesses/*.
// ────────────────────────────────────────────────────────────────

/** GET /api/admin/business?status=pending|approved|rejected */
router.get('/business', async (req, res) => {
  const status = req.query.status;
  try {
    const params = [];
    let sql = `
      SELECT b.id, b.name, b.character_name, b.description, b.is_legal, b.location_text,
             b.group_url, b.avatar_url, b.owner_id,
             b.status, b.balance, b.created_at, b.reviewed_at, b.reject_reason,
             u.tg_id AS owner_tg_id, u.tg_username AS owner_username, u.is_banned AS owner_banned,
             COALESCE(p.display_name, u.tg_first_name, 'Игрок') AS owner_name,
             r.tg_username AS reviewed_by_username, r.tg_first_name AS reviewed_by_name,
             (SELECT count(*)::int FROM business_members m WHERE m.business_id = b.id) AS members_count
      FROM businesses b
      JOIN users u ON u.id = b.owner_id
      LEFT JOIN tg_profiles p ON p.user_id = b.owner_id
      LEFT JOIN users r ON r.id = b.reviewed_by`;
    if (status) {
      params.push(status);
      sql += ` WHERE b.status = $${params.length}`;
    }
    sql += ' ORDER BY b.created_at DESC';
    const { rows } = await query(sql, params);
    return res.json({ businesses: rows });
  } catch (e) {
    console.error('[admin/business GET] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * PATCH /api/admin/business/:id — одобрить или отклонить заявку на бизнес.
 * При одобрении владелец сразу становится сотрудником со ролью 'owner'.
 */
router.patch('/business/:id', async (req, res) => {
  const businessId = parseInt(req.params.id, 10);
  const status = req.body?.status;
  if (!Number.isInteger(businessId)) return res.status(400).json({ error: 'invalid_business_id' });
  if (!['approved', 'rejected', 'pending'].includes(status)) {
    return res.status(400).json({ error: 'invalid_status' });
  }
  const reason = req.body?.reason ? String(req.body.reason).trim().slice(0, 500) : null;
  if (status === 'rejected' && !reason) {
    return res.status(400).json({ error: 'reason_required' });
  }
  try {
    const { rows } = await query(
      `UPDATE businesses
       SET status = $2, reviewed_by = $3, reviewed_at = now(),
           reject_reason = CASE WHEN $2 = 'rejected' THEN $4 ELSE NULL END
       WHERE id = $1
       RETURNING id, name, owner_id, status, reject_reason`,
      [businessId, status, req.user.uid, reason]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    const business = rows[0];

    const actorRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [req.user.uid]);
    const ownerRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [business.owner_id]);
    const actor = actorRes.rows[0];
    const owner = ownerRes.rows[0];

    if (status === 'approved') {
      // Владелец мог тем временем вступить в ДРУГОЙ бизнес через приглашение —
      // тогда его нельзя одновременно сделать owner'ом этого. Проверяем явно,
      // чтобы вернуть админу понятную ошибку, а не 500 от уникального индекса
      // idx_business_members_one_per_user.
      // Лимит 2 бизнеса на персонажа (эту заявку не считаем).
      const limits = require('../limits');
      if (!(await limits.canHoldAnotherBusiness(business.owner_id, { excludeBusinessId: businessId }))) {
        await query(
          `UPDATE businesses SET status = 'pending', reviewed_by = NULL, reviewed_at = NULL WHERE id = $1`,
          [businessId]
        );
        return res.status(409).json({ error: 'owner_in_another_business' });
      }

      try {
        await query(
          `INSERT INTO business_members (business_id, user_id, role)
           VALUES ($1, $2, 'owner')
           ON CONFLICT (business_id, user_id) DO UPDATE SET role = 'owner'`,
          [businessId, business.owner_id]
        );
      } catch (e) {
        if (e.code === '23505' && e.constraint === 'idx_business_members_one_per_user') {
          await query(
            `UPDATE businesses SET status = 'pending', reviewed_by = NULL, reviewed_at = NULL WHERE id = $1`,
            [businessId]
          );
          return res.status(409).json({ error: 'owner_in_another_business' });
        }
        throw e;
      }
      try {
        if (owner?.tg_id) {
          const safeName = String(business.name).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
          sendTelegramMessage(owner.tg_id,
            `✅ <b>Бизнес одобрен</b>\n\nВаш бизнес «${safeName}» прошёл рассмотрение и открыт.\nУправление — в приложении Business.`, { category: 'admin', app: 'business' }).catch(() => {});
        }
      } catch (notifyErr) { console.error('[admin/business PATCH] notify failed:', notifyErr); }

      await logAction(req.user.uid, business.owner_id, 'approve_business', { business_id: businessId, name: business.name });
      logFeed.logBusinessDecision({ actor, businessName: business.name, ownerName: owner?.tg_username ? `@${owner.tg_username}` : owner?.tg_first_name, decision: 'approved' }).catch(() => {});
    } else if (status === 'rejected') {
      // Снимаем ВСЁ членство — и владельца, и рядовых сотрудников, если они
      // успели набраться при более раннем approve. Раньше здесь удалялся
      // только owner: рядовые member'ы оставались висеть в business_members
      // на бизнесе без статуса 'approved' — сами их не видели (GET /mine
      // фильтрует по status='approved'), но уникальный индекс
      // idx_business_members_one_per_user всё равно не пускал их ни в
      // /api/business/mine.canCreate (там это не учитывалось — ошибочно
      // показывало canCreate:true), ни вступить в другой бизнес.
      await query(
        `DELETE FROM business_members WHERE business_id = $1`,
        [businessId]
      );
      await logAction(req.user.uid, business.owner_id, 'reject_business', { business_id: businessId, name: business.name, reason });
      logFeed.logBusinessDecision({ actor, businessName: business.name, ownerName: owner?.tg_username ? `@${owner.tg_username}` : owner?.tg_first_name, decision: 'rejected', reason }).catch(() => {});
      try {
        if (owner?.tg_id) {
          const safeName = String(business.name).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
          sendTelegramMessage(owner.tg_id,
            `❌ <b>Заявка на бизнес отклонена</b>\n\nБизнес «${safeName}» не прошёл рассмотрение.\n📝 Причина: ${escapeHtmlNotif(reason)}\n\nВы можете подать заявку заново.`, { category: 'admin', app: 'business' }).catch(() => {});
        }
      } catch (notifyErr) { console.error('[admin/business PATCH] notify failed:', notifyErr); }
    } else {
      // Ручной возврат в pending должен, как и rejected, снимать ВСЁ
      // членство — и владельца, и рядовых сотрудников, если оно успело
      // набраться при approve. Иначе в базе остаётся бизнес без статуса
      // 'approved', но с живыми member-строками: сами сотрудники их не
      // видят (GET /mine фильтрует по status='approved'), однако constraint
      // idx_business_members_one_per_user всё равно блокирует им создание
      // своего бизнеса или вступление в другой — при том что
      // /api/business/mine.canCreate ошибочно отвечал бы true.
      await query(
        `DELETE FROM business_members WHERE business_id = $1`,
        [businessId]
      );
      await logAction(req.user.uid, business.owner_id, 'pending_business', { business_id: businessId, name: business.name });
    }

    return res.json({ ok: true, business });
  } catch (e) {
    console.error('[admin/business PATCH] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** DELETE /api/admin/business/:id — удалить бизнес полностью */
router.delete('/business/:id', async (req, res) => {
  const businessId = parseInt(req.params.id, 10);
  if (!Number.isInteger(businessId)) return res.status(400).json({ error: 'invalid_business_id' });
  try {
    const { rows } = await query('DELETE FROM businesses WHERE id = $1 RETURNING id, name, owner_id', [businessId]);
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    await logAction(req.user.uid, rows[0].owner_id, 'delete_business', { business_id: businessId, name: rows[0].name });
    (async () => {
      try {
        const actorRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [req.user.uid]);
        await logFeed.logBusinessDeleted({ actor: actorRes.rows[0], businessName: rows[0].name });
      } catch (e2) { console.error('[admin/business DELETE] log failed:', e2); }
    })();
    return res.json({ ok: true });
  } catch (e) {
    console.error('[admin/business DELETE] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// ЛИЦЕНЗИИ USA.GOV (оружие / броня)
// ────────────────────────────────────────────────────────────────

/** GET /api/admin/licenses?status=pending|approved|rejected */
router.get('/licenses', async (req, res) => {
  const status = req.query.status;
  try {
    const params = [];
    let sql = `
      SELECT l.id, l.user_id, l.character_id, l.license_type, l.category, l.license_number, l.form_data, l.status,
             l.reject_reason, l.reviewed_by, l.reviewed_at, l.submitted_at,
             a.case_number AS character_case_number, a.full_name AS character_name,
             a.passport_number AS character_passport_number,
             u.tg_id, u.tg_username, u.is_banned,
             r.tg_username AS reviewed_by_username, r.tg_first_name AS reviewed_by_name
      FROM gov_licenses l
      JOIN gov_applications a ON a.id = l.character_id
      JOIN users u ON u.id = l.user_id
      LEFT JOIN users r ON r.id = l.reviewed_by`;
    if (status) {
      params.push(status);
      sql += ` WHERE l.status = $${params.length}`;
    }
    sql += ' ORDER BY l.submitted_at DESC';
    const { rows } = await query(sql, params);
    return res.json({ licenses: rows });
  } catch (e) {
    console.error('[admin/licenses GET] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

const LICENSE_TYPE_LABELS = { weapon: 'на оружие', armor: 'на броню', driver: 'водительские права' };

/**
 * PATCH /api/admin/licenses/:id
 * body: { status: 'approved' | 'rejected', reason?: string }
 * Причина обязательна при отказе — как и в остальных заявках USA.gov.
 */
router.patch('/licenses/:id', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const status = req.body?.status;
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'invalid_id' });
  if (!['approved', 'rejected', 'revoked'].includes(status)) return res.status(400).json({ error: 'invalid_status' });
  const reason = req.body?.reason ? String(req.body.reason).trim().slice(0, 500) : null;
  if ((status === 'rejected' || status === 'revoked') && !reason) return res.status(400).json({ error: 'reason_required' });
  // Отзыв уже выданной лицензии/прав (например, за нарушения в RP).
  if (status === 'revoked') {
    try {
      const { rows } = await query(
        `UPDATE gov_licenses SET status = 'revoked', reviewed_by = $2, reviewed_at = now(), reject_reason = $3
         WHERE id = $1 AND status = 'approved' RETURNING id, user_id, character_id, license_type, category`,
        [id, req.user.uid, reason]
      );
      if (!rows.length) return res.status(404).json({ error: 'not_found_or_not_approved' });
      await logAction(req.user.uid, rows[0].user_id, 'license_revoke', { licenseId: id, type: rows[0].license_type, category: rows[0].category, reason });
      const ch = await query('SELECT full_name, persona_user_id FROM gov_applications WHERE id = $1', [rows[0].character_id]);
      const c = ch.rows[0] || {};
      require('../phoneNotify').deliver({
        userId: c.persona_user_id || rows[0].user_id, category: 'admin', app: 'gov',
        title: 'Лицензия отозвана', body: `${LICENSE_TYPE_LABELS[rows[0].license_type] || ''}${rows[0].category ? ' ' + rows[0].category : ''}: ${reason}`,
        botText: `<b>Лицензия отозвана</b>\n${c.full_name || ''}: ${LICENSE_TYPE_LABELS[rows[0].license_type] || ''}${rows[0].category ? ' ' + rows[0].category : ''}\nПричина: ${reason.replace(/</g, '&lt;')}`,
      }).catch(() => {});
      return res.json({ license: rows[0] });
    } catch (e) {
      console.error('[admin/licenses revoke] error:', e);
      return res.status(500).json({ error: 'server_error' });
    }
  }

  try {
    const { rows } = await query(
      `UPDATE gov_licenses
       SET status = $2, reviewed_by = $3, reviewed_at = now(),
           reject_reason = CASE WHEN $2 = 'rejected' THEN $4 ELSE NULL END
       WHERE id = $1 AND status = 'pending'
       RETURNING id, user_id, character_id, license_type, status, reject_reason`,
      [id, status, req.user.uid, reason]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'not_found_or_already_reviewed' });
    const lic = rows[0];

    const charRes = await query('SELECT case_number, full_name FROM gov_applications WHERE id = $1', [lic.character_id]);
    const character = charRes.rows[0] || {};

    await logAction(req.user.uid, lic.user_id, status === 'approved' ? 'approve_license' : 'reject_license', {
      license_id: lic.id, license_type: lic.license_type, character_id: lic.character_id,
      case_number: character.case_number, full_name: character.full_name, reason: reason || null,
    });

    (async () => {
      try {
        const actorRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [req.user.uid]);
        const actor = actorRes.rows[0];
        const typeLabel = LICENSE_TYPE_LABELS[lic.license_type] || lic.license_type;
        const charLabel = character.full_name || character.case_number || '';

        await logFeed.logLicenseDecision({
          actor,
          licenseTypeLabel: `Лицензия ${typeLabel}`,
          characterName: charLabel,
          decision: status,
          reason,
        });

        const targetRes = await query('SELECT tg_id FROM users WHERE id = $1', [lic.user_id]);
        const target = targetRes.rows[0];
        if (!target?.tg_id) return;
        const charLabelHtml = escapeHtmlNotif(charLabel);
        if (status === 'approved') {
          await sendTelegramMessage(target.tg_id,
            `✅ <b>Лицензия одобрена</b>\n\nЛицензия ${typeLabel} для персонажа «${charLabelHtml}» одобрена.`, { category: 'admin', app: 'gov' });
        } else {
          await sendTelegramMessage(target.tg_id,
            `❌ <b>Лицензия отклонена</b>\n\nЗаявка на лицензию ${typeLabel} для персонажа «${charLabelHtml}» отклонена.\n📝 Причина: ${escapeHtmlNotif(reason)}\n\nВы можете подать заявку заново.`, { category: 'admin', app: 'gov' });
        }
      } catch (notifyErr) {
        console.error('[admin/licenses PATCH] notify failed:', notifyErr);
      }
    })();

    return res.json({ ok: true, license: lic });
  } catch (e) {
    console.error('[admin/licenses PATCH] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// ПОЛЬЗОВАТЕЛИ (поиск, баланс, бан, роли)
// ────────────────────────────────────────────────────────────────

/**
 * GET /api/admin/users?q=search — список/поиск пользователей.
 * Поиск теперь дополнительно ищет по нику в Roblox (form_data->>'robloxNick'
 * одной из живых анкет пользователя) — удобно пробить игрока по игровому
 * нику, если он уже подавал анкету на персонажа.
 */
router.get('/users', async (req, res) => {
  const q = (req.query.q || '').trim();
  try {
    const params = [];
    let sql = `
      SELECT u.id, u.tg_id, u.tg_username, u.is_admin, u.role, u.is_banned, u.ban_reason, u.created_at,
             u.flagged, u.flagged_at, u.flag_note, u.is_president,
             p.display_name, p.handle,
             w.usd_balance,
             (SELECT count(*)::int FROM gov_applications a WHERE a.user_id = u.id AND a.deleted_at IS NULL) AS character_count,
             (SELECT string_agg(DISTINCT a.form_data->>'robloxNick', ', ')
                FROM gov_applications a
                WHERE a.user_id = u.id AND a.deleted_at IS NULL AND a.form_data->>'robloxNick' IS NOT NULL) AS roblox_nicks,
             (SELECT a.form_data->>'photo' FROM gov_applications a
                WHERE a.user_id = u.id AND a.status = 'approved' AND a.deleted_at IS NULL
                ORDER BY a.submitted_at DESC LIMIT 1) AS character_photo,
             (SELECT json_agg(json_build_object('symbol', ch.symbol, 'amount', ch.amount) ORDER BY ch.symbol)
                FROM crypto_holdings ch WHERE ch.user_id = u.id AND ch.amount > 0) AS crypto_holdings
      FROM users u
      LEFT JOIN tg_profiles p ON p.user_id = u.id
      LEFT JOIN wallets w ON w.user_id = u.id
      WHERE u.id != 0 AND u.owner_user_id IS NULL`;
    if (q) {
      sql += ` AND (
        p.handle ILIKE $1 OR p.display_name ILIKE $1 OR u.tg_username ILIKE $1 OR u.tg_id::text ILIKE $1
        OR EXISTS (
          SELECT 1 FROM gov_applications a
          WHERE a.user_id = u.id AND a.deleted_at IS NULL AND a.form_data->>'robloxNick' ILIKE $1
        )
      )`;
      params.push(`%${q}%`);
    }
    sql += ' ORDER BY u.created_at DESC LIMIT 100';
    const { rows } = await query(sql, params);
    return res.json({ users: rows });
  } catch (e) {
    console.error('[admin/users] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** GET /api/admin/users/:userId/characters — все персонажи (слоты) пользователя, для карточки в админке */
router.get('/users/:userId/characters', async (req, res) => {
  const userId = parseInt(req.params.userId, 10);
  if (!Number.isInteger(userId)) return res.status(400).json({ error: 'invalid_user_id' });
  try {
    const { rows } = await query(
      `SELECT DISTINCT ON (slot) id, slot, case_number, full_name, form_data, status,
              passport_number, reviewed_at, submitted_at, deleted_at
       FROM gov_applications
       WHERE user_id = $1
       ORDER BY slot ASC, submitted_at DESC`,
      [userId]
    );
    return res.json({ characters: rows.filter(r => !r.deleted_at) });
  } catch (e) {
    console.error('[admin/users/:id/characters] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * POST /api/admin/users/:userId/adjust-balance
 * body: { amount: number, note?: string }  — amount может быть отрицательным (списание)
 * Доступно всем трём ролям (tech_admin, owner, admin).
 */
/**
 * GET /api/admin/users/:userId/characters — персонажи аккаунта с их «телефонами»:
 * баланс, бизнесы, фракции. Нужен админке, чтобы начислять деньги конкретному персонажу.
 */
router.get('/users/:userId/characters', async (req, res) => {
  const userId = parseInt(req.params.userId, 10);
  if (!Number.isInteger(userId)) return res.status(400).json({ error: 'invalid_params' });
  try {
    const { rows } = await query(
      `SELECT g.id, g.slot, g.full_name, g.status, g.passport_number, g.persona_user_id,
              w.usd_balance,
              (SELECT json_agg(json_build_object('id', b.id, 'name', b.name, 'role', m.role))
                 FROM business_members m JOIN businesses b ON b.id = m.business_id AND b.status = 'approved'
                WHERE m.user_id = g.persona_user_id) AS businesses,
              (SELECT json_agg(json_build_object('id', f.id, 'name', f.name, 'role', m.role))
                 FROM faction_members m JOIN factions f ON f.id = m.faction_id AND f.status = 'approved'
                WHERE m.user_id = g.persona_user_id) AS factions
       FROM gov_applications g
       LEFT JOIN wallets w ON w.user_id = g.persona_user_id
       WHERE g.user_id = $1 AND g.deleted_at IS NULL
       ORDER BY g.slot, g.submitted_at DESC`,
      [userId]
    );
    return res.json({ characters: rows.map((r) => ({
      id: Number(r.id), slot: r.slot, fullName: r.full_name, status: r.status, passportNumber: r.passport_number,
      personaUserId: r.persona_user_id ? Number(r.persona_user_id) : null,
      balance: r.usd_balance != null ? Number(r.usd_balance) : null,
      businesses: r.businesses || [], factions: r.factions || [],
    })) });
  } catch (e) {
    console.error('[admin/characters] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

router.post('/users/:userId/adjust-balance', async (req, res) => {
  if (!canManageMoney(req.user.role)) return res.status(403).json({ error: 'insufficient_role' });
  const accountUserId = parseInt(req.params.userId, 10);
  // body.personaUserId — кошелёк конкретного персонажа этого аккаунта (см. /characters).
  let userId = accountUserId;
  if (req.body?.personaUserId != null) {
    const pid = parseInt(req.body.personaUserId, 10);
    const own = await query('SELECT 1 FROM users WHERE id = $1 AND (id = $2 OR owner_user_id = $2)', [pid, accountUserId]);
    if (!own.rows.length) return res.status(400).json({ error: 'invalid_character' });
    userId = pid;
  }
  const amount = Number(req.body?.amount);
  const note = req.body?.note ? String(req.body.note).slice(0, 200) : 'Admin adjustment';
  if (!Number.isFinite(amount) || amount === 0) return res.status(400).json({ error: 'invalid_amount' });

  try {
    const { rows } = await query(
      `UPDATE wallets SET usd_balance = usd_balance + $2 WHERE user_id = $1
       RETURNING usd_balance`,
      [userId, amount]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'wallet_not_found' });

    // Сохраняем реальный знак amount (а не Math.abs), иначе в истории транзакций
    // списание админом выглядит неотличимо от начисления — пользователь видит
    // положительное число без указания направления.
    await query(
      `INSERT INTO wallet_transactions (user_id, kind, asset, amount, note)
       VALUES ($1, 'admin_adjust', 'USD', $2, $3)`,
      [userId, amount, note]
    );

    await logAction(req.user.uid, userId, amount > 0 ? 'balance_add' : 'balance_remove', {
      amount, note, newBalance: Number(rows[0].usd_balance),
    });

    (async () => {
      try {
        const actorRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [req.user.uid]);
        const targetRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [userId]);
        await logFeed.logBalanceChange({
          actor: actorRes.rows[0], target: targetRes.rows[0], amount, note, newBalance: Number(rows[0].usd_balance),
        });
      } catch (e2) { console.error('[admin/adjust-balance] log failed:', e2); }
    })();

    return res.json({ ok: true, newBalance: Number(rows[0].usd_balance) });
  } catch (e) {
    console.error('[admin/adjust-balance] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * POST /api/admin/users/:userId/adjust-crypto
 * body: { symbol: string, amount: number, note?: string }
 *   amount может быть отрицательным (списание). Если списание уводит остаток
 *   в ноль или ниже — остаток фиксируется на 0 (запретить уйти в минус) и строка
 *   холдинга удаляется, как и в обычном user-flow списания (см. wallet.js).
 * Доступно тем же ролям, что и adjust-balance (canManageMoney).
 */
router.post('/users/:userId/adjust-crypto', async (req, res) => {
  if (!canManageMoney(req.user.role)) return res.status(403).json({ error: 'insufficient_role' });
  const userId = parseInt(req.params.userId, 10);
  const symbol = String(req.body?.symbol || '').toUpperCase().trim();
  const amount = Number(req.body?.amount);
  const note = req.body?.note ? String(req.body.note).slice(0, 200) : 'Admin adjustment';
  if (!Number.isInteger(userId)) return res.status(400).json({ error: 'invalid_user_id' });
  if (!SUPPORTED_SYMBOLS.includes(symbol)) return res.status(400).json({ error: 'unsupported_symbol' });
  if (!Number.isFinite(amount) || amount === 0) return res.status(400).json({ error: 'invalid_amount' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Гарантируем, что у пользователя вообще есть кошелёк (крипто-холдинг привязан к user_id,
    // но явной проверки существования wallets тут не нужно — crypto_holdings не ссылается на wallets).
    const existing = await client.query(
      'SELECT amount FROM crypto_holdings WHERE user_id = $1 AND symbol = $2 FOR UPDATE',
      [userId, symbol]
    );
    const current = existing.rows.length ? Number(existing.rows[0].amount) : 0;
    let next = current + amount;
    if (next < 0) next = 0; // защита от ухода в минус при случайном чрезмерном списании

    if (existing.rows.length) {
      if (next <= 0.00000001) {
        await client.query('DELETE FROM crypto_holdings WHERE user_id = $1 AND symbol = $2', [userId, symbol]);
      } else {
        await client.query('UPDATE crypto_holdings SET amount = $3 WHERE user_id = $1 AND symbol = $2', [userId, symbol, next]);
      }
    } else if (next > 0) {
      await client.query(
        'INSERT INTO crypto_holdings (user_id, symbol, amount) VALUES ($1, $2, $3)',
        [userId, symbol, next]
      );
    }

    const actualDelta = next - current; // реальное изменение (может отличаться от amount, если сработала защита от минуса)
    await client.query(
      `INSERT INTO wallet_transactions (user_id, kind, asset, amount, note)
       VALUES ($1, 'admin_adjust', $2, $3, $4)`,
      [userId, symbol, actualDelta, note]
    );

    await client.query('COMMIT');

    await logAction(req.user.uid, userId, actualDelta > 0 ? 'crypto_add' : 'crypto_remove', {
      symbol, amount: actualDelta, note, newAmount: next,
    });

    (async () => {
      try {
        const actorRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [req.user.uid]);
        const targetRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [userId]);
        await logFeed.logCryptoBalanceChange({
          actor: actorRes.rows[0], target: targetRes.rows[0], symbol, amount: actualDelta, note, newAmount: next,
        });
      } catch (e2) { console.error('[admin/adjust-crypto] log failed:', e2); }
    })();

    return res.json({ ok: true, symbol, newAmount: next });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('[admin/adjust-crypto] error:', e);
    return res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

/**
 * POST /api/admin/users/:userId/ban
 * body: { reason?: string }
 * Доступно tech_admin и owner (НЕ admin).
 */
router.post('/users/:userId/ban', async (req, res) => {
  if (!canBan(req.user.role)) return res.status(403).json({ error: 'insufficient_role' });
  const userId = parseInt(req.params.userId, 10);
  if (!Number.isInteger(userId)) return res.status(400).json({ error: 'invalid_user_id' });
  const reason = req.body?.reason ? String(req.body.reason).slice(0, 300) : null;

  try {
    // Нельзя забанить того, чья роль равна или выше по иерархии (защита от бана
    // owner-ом другого owner-а, или кого угодно баном самого tech_admin).
    const targetRes = await query('SELECT role FROM users WHERE id = $1', [userId]);
    if (targetRes.rows.length === 0) return res.status(404).json({ error: 'not_found' });
    const targetRole = targetRes.rows[0].role;
    const RANK = { user: 0, admin: 1, owner: 2, tech_admin: 3 };
    if (RANK[targetRole] >= RANK[req.user.role] && userId !== req.user.uid) {
      return res.status(403).json({ error: 'cannot_ban_equal_or_higher_role' });
    }

    const { rows } = await query(
      `UPDATE users SET is_banned = true, banned_at = now(), banned_by = $2, ban_reason = $3
       WHERE id = $1 RETURNING id, tg_id, is_banned`,
      [userId, req.user.uid, reason]
    );
    await logAction(req.user.uid, userId, 'ban', { reason });
    (async () => {
      try {
        const actorRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [req.user.uid]);
        const targetRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [userId]);
        await logFeed.logBanChange({ actor: actorRes.rows[0], target: targetRes.rows[0], banned: true, reason });
      } catch (e2) { console.error('[admin/ban] log failed:', e2); }
    })();
    return res.json({ ok: true, user: rows[0] });
  } catch (e) {
    console.error('[admin/ban] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/admin/users/:userId/unban — доступно tech_admin и owner */
router.post('/users/:userId/unban', async (req, res) => {
  if (!canBan(req.user.role)) return res.status(403).json({ error: 'insufficient_role' });
  const userId = parseInt(req.params.userId, 10);
  if (!Number.isInteger(userId)) return res.status(400).json({ error: 'invalid_user_id' });

  try {
    const { rows } = await query(
      `UPDATE users SET is_banned = false, banned_at = NULL, banned_by = NULL, ban_reason = NULL
       WHERE id = $1 RETURNING id, tg_id, is_banned`,
      [userId]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    await logAction(req.user.uid, userId, 'unban', null);
    (async () => {
      try {
        const actorRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [req.user.uid]);
        const targetRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [userId]);
        await logFeed.logBanChange({ actor: actorRes.rows[0], target: targetRes.rows[0], banned: false });
      } catch (e2) { console.error('[admin/unban] log failed:', e2); }
    })();
    return res.json({ ok: true, user: rows[0] });
  } catch (e) {
    console.error('[admin/unban] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// РОЛИ (иерархия)
// ────────────────────────────────────────────────────────────────

/**
 * POST /api/admin/users/:userId/role
 * body: { role: 'owner' | 'admin' | 'user' }  — 'user' означает "снять роль"
 * tech_admin может выдать/забрать owner и admin.
 * owner может выдать/забрать только admin.
 * Роль tech_admin через этот роут выдать/забрать НЕЛЬЗЯ никогда.
 */
router.post('/users/:userId/role', async (req, res) => {
  const userId = parseInt(req.params.userId, 10);
  const newRole = req.body?.role;
  if (!Number.isInteger(userId)) return res.status(400).json({ error: 'invalid_user_id' });
  if (!['owner', 'admin', 'user'].includes(newRole)) return res.status(400).json({ error: 'invalid_role' });

  try {
    const targetRes = await query('SELECT role, role_locked FROM users WHERE id = $1', [userId]);
    if (targetRes.rows.length === 0) return res.status(404).json({ error: 'not_found' });
    const currentRole = targetRes.rows[0].role;

    if (currentRole === 'tech_admin') {
      return res.status(403).json({ error: 'cannot_change_tech_admin' });
    }

    // Анти-массовый-снос защита (см. checkMassDeleteSafeguard): пока role_locked=TRUE,
    // роль этому пользователю нельзя вернуть даже через админку — ни владельцу, ни
    // тех-админу. Иначе взломанный/скомпрометированный аккаунт, который сам себя
    // только что разжаловал массовым сносом персонажей, мог бы попросить сообщника
    // с доступом к панели тут же вернуть его роль обратно, и блокировка была бы
    // бессмысленной. Единственный путь снять её — прямой SQL из консоли Railway.
    if (targetRes.rows[0].role_locked && newRole !== 'user') {
      return res.status(423).json({ error: 'role_locked', message: 'Роль заблокирована анти-массовый-снос защитой. Снять блокировку можно только напрямую в БД (Railway console).' });
    }

    // Проверяем право: либо на выдачу newRole, либо (если снимаем роль) на
    // управление той ролью, которая у пользователя есть СЕЙЧАС.
    const roleToCheck = newRole === 'user' ? currentRole : newRole;
    if (roleToCheck !== 'user' && !canGrantRole(req.user.role, roleToCheck)) {
      return res.status(403).json({ error: 'insufficient_role' });
    }

    const finalRole = newRole === 'user' ? 'user' : newRole;
    const { rows } = await query(
      `UPDATE users SET role = $2, is_admin = $3 WHERE id = $1
       RETURNING id, tg_id, tg_username, role, is_admin`,
      [userId, finalRole, finalRole !== 'user']
    );
    await logAction(req.user.uid, userId, newRole === 'user' ? 'revoke_role' : 'grant_role', {
      previousRole: currentRole, newRole: finalRole,
    });
    (async () => {
      try {
        const actorRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [req.user.uid]);
        const targetRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [userId]);
        await logFeed.logRoleChange({ actor: actorRes.rows[0], target: targetRes.rows[0], previousRole: currentRole, newRole: finalRole });
      } catch (e2) { console.error('[admin/role] log failed:', e2); }
    })();
    return res.json({ ok: true, user: rows[0] });
  } catch (e) {
    console.error('[admin/role] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// РОЛЬ "ПРЕЗИДЕНТ" (игровая должность, управляет казной страны)
// Доступно только owner и tech_admin (обычный admin эту кнопку даже не видит
// на фронте — см. проверку MY_PERMS.canManagePresident в admin-panel-app.html).
// Президент всегда один: назначение нового автоматически снимает предыдущего.
// ────────────────────────────────────────────────────────────────

/**
 * POST /api/admin/users/:userId/president
 * body: { isPresident: boolean }
 * Выдаёт или забирает игровую должность "президент". Так как президент
 * всегда только один, при выдаче новому все остальные автоматически
 * теряют флаг is_president (в одной транзакции, чтобы никогда не было
 * двух президентов одновременно даже при гонке запросов).
 */
router.post('/users/:userId/president', async (req, res) => {
  if (!canManagePresident(req.user.role)) return res.status(403).json({ error: 'insufficient_role' });
  const userId = parseInt(req.params.userId, 10);
  const isPresident = !!req.body?.isPresident;
  if (!Number.isInteger(userId)) return res.status(400).json({ error: 'invalid_user_id' });

  try {
    const targetRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [userId]);
    if (targetRes.rows.length === 0) return res.status(404).json({ error: 'not_found' });

    let previousPresident = null;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (isPresident) {
        const prevRes = await client.query(
          `SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE is_president = TRUE AND id != $1`,
          [userId]
        );
        previousPresident = prevRes.rows[0] || null;
        // Снимаем флаг у всех (в т.ч. у прежнего президента), затем выдаём новому.
        await client.query('UPDATE users SET is_president = FALSE WHERE is_president = TRUE');
        await client.query('UPDATE users SET is_president = TRUE WHERE id = $1', [userId]);
      } else {
        await client.query('UPDATE users SET is_president = FALSE WHERE id = $1', [userId]);
      }
      await client.query('COMMIT');
    } catch (txErr) {
      await client.query('ROLLBACK');
      throw txErr;
    } finally {
      client.release();
    }

    await logAction(req.user.uid, userId, isPresident ? 'grant_president' : 'revoke_president', {
      previousPresidentId: previousPresident?.id || null,
    });

    return res.json({ ok: true, userId, isPresident, previousPresident });
  } catch (e) {
    console.error('[admin/president] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// "НА КОНТРОЛЕ" — пометка подозрительных/проблемных игроков
// ────────────────────────────────────────────────────────────────

/**
 * POST /api/admin/users/:userId/flag
 * body: { flagged: boolean, note?: string }
 * Доступно всем трём ролям (это не бан, просто заметка для администрации).
 */
router.post('/users/:userId/flag', async (req, res) => {
  const userId = parseInt(req.params.userId, 10);
  if (!Number.isInteger(userId)) return res.status(400).json({ error: 'invalid_user_id' });
  const flagged = !!req.body?.flagged;
  const note = req.body?.note ? String(req.body.note).trim().slice(0, 300) : null;

  try {
    const { rows } = await query(
      `UPDATE users SET flagged = $2, flagged_at = CASE WHEN $2 THEN now() ELSE NULL END,
              flagged_by = CASE WHEN $2 THEN $3 ELSE NULL END,
              flag_note = CASE WHEN $2 THEN $4 ELSE NULL END
       WHERE id = $1 RETURNING id, tg_id, flagged, flag_note`,
      [userId, flagged, req.user.uid, note]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    await logAction(req.user.uid, userId, flagged ? 'flag_user' : 'unflag_user', { note });
    (async () => {
      try {
        const actorRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [req.user.uid]);
        const targetRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [userId]);
        await logFeed.logFlagChange({ actor: actorRes.rows[0], target: targetRes.rows[0], flagged, note });
      } catch (e2) { console.error('[admin/flag] log failed:', e2); }
    })();
    return res.json({ ok: true, user: rows[0] });
  } catch (e) {
    console.error('[admin/flag] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// БЫСТРЫЙ АУДИТ ИГРОКА — вся активность на одном экране
// ────────────────────────────────────────────────────────────────

/**
 * GET /api/admin/users/:userId/audit — сводка по игроку: персонажи, переводы,
 * последние посты в Instagram-клоне, действия администрации над ним.
 * Экономит админу переключение между тремя разделами при разборе жалобы/спора.
 */
router.get('/users/:userId/audit', async (req, res) => {
  const userId = parseInt(req.params.userId, 10);
  if (!Number.isInteger(userId)) return res.status(400).json({ error: 'invalid_user_id' });
  try {
    const userRes = await query(
      `SELECT u.id, u.tg_id, u.tg_username, u.tg_first_name, u.role, u.is_banned, u.ban_reason,
              u.flagged, u.flag_note, u.created_at, u.last_seen_at,
              p.display_name, p.handle, w.usd_balance
       FROM users u
       LEFT JOIN tg_profiles p ON p.user_id = u.id
       LEFT JOIN wallets w ON w.user_id = u.id
       WHERE u.id = $1`,
      [userId]
    );
    if (userRes.rows.length === 0) return res.status(404).json({ error: 'not_found' });

    const [characters, transactions, posts, actionsOnUser, actionsByUser] = await Promise.all([
      query(
        `SELECT DISTINCT ON (slot) id, slot, case_number, full_name, status, passport_number, submitted_at, reject_reason, deleted_at
         FROM gov_applications WHERE user_id = $1
         ORDER BY slot ASC, submitted_at DESC`,
        [userId]
      ),
      query(
        `SELECT id, kind, asset, amount, note, created_at
         FROM wallet_transactions WHERE user_id = $1
         ORDER BY created_at DESC LIMIT 25`,
        [userId]
      ),
      query(
        `SELECT id, caption, created_at,
                (SELECT count(*)::int FROM insta_likes l WHERE l.post_id = ip.id) AS likes_count
         FROM insta_posts ip WHERE user_id = $1
         ORDER BY created_at DESC LIMIT 10`,
        [userId]
      ),
      query(
        `SELECT l.id, l.action, l.details, l.created_at, actor.tg_username AS actor_username
         FROM admin_action_log l LEFT JOIN users actor ON actor.id = l.actor_id
         WHERE l.target_id = $1 ORDER BY l.created_at DESC LIMIT 20`,
        [userId]
      ),
      query(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE action IN ('approve_character','approve_faction')) AS approved,
                count(*) FILTER (WHERE action IN ('reject_character','reject_faction')) AS rejected
         FROM admin_action_log WHERE actor_id = $1`,
        [userId]
      ),
    ]);

    return res.json({
      user: userRes.rows[0],
      characters: characters.rows.filter(c => !c.deleted_at),
      transactions: transactions.rows,
      posts: posts.rows,
      actionsOnUser: actionsOnUser.rows,
      moderationStatsIfAdmin: actionsByUser.rows[0],
    });
  } catch (e) {
    console.error('[admin/audit] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// МАССОВАЯ РАССЫЛКА через бота
// ────────────────────────────────────────────────────────────────

/**
 * POST /api/admin/broadcast
 * body: { text: string, userId?: number }  — если userId не указан, шлём всем.
 * Доступно всем трём ролям администрации. Отправка идёт пачками, чтобы не
 * упереться в rate limit Telegram (не более ~30 сообщений/сек).
 */
router.post('/broadcast', async (req, res) => {
  const text = (req.body?.text || '').trim();
  if (!text) return res.status(400).json({ error: 'text_required' });
  if (text.length > 2000) return res.status(400).json({ error: 'text_too_long' });
  const userId = req.body?.userId ? parseInt(req.body.userId, 10) : null;

  try {
    let targets;
    if (userId) {
      const r = await query('SELECT tg_id FROM users WHERE id = $1 AND id != 0', [userId]);
      if (r.rows.length === 0) return res.status(404).json({ error: 'not_found' });
      targets = r.rows;
    } else {
      const r = await query('SELECT tg_id FROM users WHERE id != 0 AND tg_id IS NOT NULL');
      targets = r.rows;
    }

    const safeText = `📢 <b>Сообщение от администрации</b>\n\n${escapeHtmlNotif(text)}`;
    const BATCH_SIZE = 25;
    let sent = 0;
    for (let i = 0; i < targets.length; i += BATCH_SIZE) {
      const batch = targets.slice(i, i + BATCH_SIZE);
      await Promise.all(batch.map(t => sendTelegramMessage(t.tg_id, safeText, { category: 'system', app: 'system' }).catch(() => {})));
      sent += batch.length;
      if (i + BATCH_SIZE < targets.length) await new Promise(r => setTimeout(r, 1000));
    }

    await logAction(req.user.uid, userId, 'broadcast_message', { text, audience: userId ? 'single' : 'all', count: sent });
    (async () => {
      try {
        const actorRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [req.user.uid]);
        await logFeed.logBroadcast({ actor: actorRes.rows[0], audience: userId ? 'single' : 'all', count: sent, text });
      } catch (e2) { console.error('[admin/broadcast] log failed:', e2); }
    })();

    return res.json({ ok: true, sent });
  } catch (e) {
    console.error('[admin/broadcast] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// INSTAGRAM-КЛОН — модерация постов
// ────────────────────────────────────────────────────────────────

/** GET /api/admin/instagram/posts?q=&limit= — список постов для модерации (поиск по автору/подписи) */
router.get('/instagram/posts', async (req, res) => {
  const q = (req.query.q || '').trim();
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);
  try {
    const params = [];
    let sql = `
      SELECT ip.id, ip.user_id, ip.caption, ip.image_url, ip.created_at,
             u.tg_username, COALESCE(p.display_name, u.tg_first_name) AS author_name, p.handle,
             (SELECT count(*)::int FROM insta_likes l WHERE l.post_id = ip.id) AS likes_count,
             (SELECT count(*)::int FROM insta_comments c WHERE c.post_id = ip.id) AS comments_count
      FROM insta_posts ip
      JOIN users u ON u.id = ip.user_id
      LEFT JOIN tg_profiles p ON p.user_id = ip.user_id`;
    if (q) {
      sql += ` WHERE (p.handle ILIKE $1 OR p.display_name ILIKE $1 OR u.tg_username ILIKE $1 OR ip.caption ILIKE $1)`;
      params.push(`%${q}%`);
    }
    params.push(limit);
    sql += ` ORDER BY ip.created_at DESC LIMIT $${params.length}`;
    const { rows } = await query(sql, params);
    return res.json({ posts: rows });
  } catch (e) {
    console.error('[admin/instagram/posts] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** DELETE /api/admin/instagram/posts/:id — удалить любой пост (модерация), в отличие от /api/instagram/posts/:id (только свой) */
router.delete('/instagram/posts/:id', async (req, res) => {
  const postId = parseInt(req.params.id, 10);
  if (!Number.isInteger(postId)) return res.status(400).json({ error: 'invalid_post_id' });
  try {
    const { rows } = await query('DELETE FROM insta_posts WHERE id = $1 RETURNING id, user_id, caption', [postId]);
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    await logAction(req.user.uid, rows[0].user_id, 'delete_instagram_post', { post_id: postId, caption: rows[0].caption });
    (async () => {
      try {
        const actorRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [req.user.uid]);
        const targetRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [rows[0].user_id]);
        await logFeed.logInstagramPostDeleted({ actor: actorRes.rows[0], target: targetRes.rows[0], postId });
      } catch (e2) { console.error('[admin/instagram/posts DELETE] log failed:', e2); }
    })();
    return res.json({ ok: true });
  } catch (e) {
    console.error('[admin/instagram/posts DELETE] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// ДАРКНЕТ — модерация объявлений
// ────────────────────────────────────────────────────────────────

/** GET /api/admin/darknet/listings?q=&limit= — список объявлений для модерации (поиск по названию/продавцу) */
router.get('/darknet/listings', async (req, res) => {
  const q = (req.query.q || '').trim();
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);
  try {
    const params = [];
    let sql = `
      SELECT l.id, l.seller_id, l.title, l.description, l.price, l.category, l.image_url,
             l.status, l.created_at,
             u.tg_username, COALESCE(p.display_name, u.tg_first_name) AS author_name, p.handle
      FROM darknet_listings l
      JOIN users u ON u.id = l.seller_id
      LEFT JOIN tg_profiles p ON p.user_id = l.seller_id`;
    if (q) {
      sql += ` WHERE (p.handle ILIKE $1 OR p.display_name ILIKE $1 OR u.tg_username ILIKE $1 OR l.title ILIKE $1)`;
      params.push(`%${q}%`);
    }
    params.push(limit);
    sql += ` ORDER BY l.created_at DESC LIMIT $${params.length}`;
    const { rows } = await query(sql, params);
    return res.json({ listings: rows });
  } catch (e) {
    console.error('[admin/darknet/listings] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** DELETE /api/admin/darknet/listings/:id — удалить любое объявление (модерация), в отличие от /api/darknet/listings/:id (только свой продавец) */
router.delete('/darknet/listings/:id', async (req, res) => {
  const listingId = parseInt(req.params.id, 10);
  if (!Number.isInteger(listingId)) return res.status(400).json({ error: 'invalid_listing_id' });
  try {
    const { rows } = await query('DELETE FROM darknet_listings WHERE id = $1 RETURNING id, seller_id, title', [listingId]);
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    await logAction(req.user.uid, rows[0].seller_id, 'delete_darknet_listing', { listing_id: listingId, title: rows[0].title });
    (async () => {
      try {
        const actorRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [req.user.uid]);
        const targetRes = await query('SELECT id, tg_id, tg_username, tg_first_name FROM users WHERE id = $1', [rows[0].seller_id]);
        await logFeed.logDarknetListingDeleted({ actor: actorRes.rows[0], target: targetRes.rows[0], listingId, title: rows[0].title });
      } catch (e2) { console.error('[admin/darknet/listings DELETE] log failed:', e2); }
    })();
    return res.json({ ok: true });
  } catch (e) {
    console.error('[admin/darknet/listings DELETE] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// ЖУРНАЛ ДЕЙСТВИЙ
// ────────────────────────────────────────────────────────────────

/**
 * GET /api/admin/log?limit=50&action=&actorId=&targetQuery=&from=&to=
 * Расширенный журнал с фильтрами:
 *  - action: конкретный тип действия (approve_character, ban, balance_add, ...)
 *  - actorId: только действия конкретного админа (внутренний user id)
 *  - targetQuery: поиск по @username/имени/tg_id цели действия
 *  - from/to: диапазон дат (ISO), включительно
 */
router.get('/log', async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, 500);
  const { action, actorId, targetQuery, from, to } = req.query;
  try {
    const params = [];
    let sql = `SELECT l.id, l.action, l.details, l.created_at,
              actor.tg_username AS actor_username, actor.tg_id AS actor_tg_id, actor.id AS actor_id,
              target.tg_username AS target_username, target.tg_id AS target_tg_id, target.id AS target_id
       FROM admin_action_log l
       LEFT JOIN users actor ON actor.id = l.actor_id
       LEFT JOIN users target ON target.id = l.target_id
       WHERE 1=1`;
    if (action) {
      // Поддерживаем как один тип действия ('ban'), так и список через запятую
      // ('balance_add,balance_remove') — фронт группирует связанные действия
      // в один пункт фильтра (например «Деньги» = начисления + списания).
      const actionList = String(action).split(',').map(s => s.trim()).filter(Boolean);
      params.push(actionList);
      sql += ` AND l.action = ANY($${params.length})`;
    }
    if (actorId) {
      params.push(parseInt(actorId, 10));
      sql += ` AND l.actor_id = $${params.length}`;
    }
    if (targetQuery) {
      params.push(`%${targetQuery}%`);
      sql += ` AND (target.tg_username ILIKE $${params.length} OR target.tg_id::text ILIKE $${params.length})`;
    }
    if (from) {
      params.push(from);
      sql += ` AND l.created_at >= $${params.length}`;
    }
    if (to) {
      params.push(to);
      sql += ` AND l.created_at <= $${params.length}`;
    }
    params.push(limit);
    sql += ` ORDER BY l.created_at DESC LIMIT $${params.length}`;
    const { rows } = await query(sql, params);
    return res.json({ log: rows });
  } catch (e) {
    console.error('[admin/log] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * GET /api/admin/log/actions — список различных action, встречавшихся в журнале
 * (для выпадающего списка фильтра на фронте, чтобы не хардкодить набор).
 */
router.get('/log/actions', async (req, res) => {
  try {
    const { rows } = await query('SELECT DISTINCT action FROM admin_action_log ORDER BY action');
    return res.json({ actions: rows.map(r => r.action) });
  } catch (e) {
    console.error('[admin/log/actions] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * GET /api/admin/stats/:userId — личная статистика модерации админа: сколько
 * анкет/фракций всего просмотрел, сколько одобрил, сколько отклонил.
 * Используется и веб-панелью, и командой /me бота (см. botPolling.js).
 */
router.get('/stats/:userId', async (req, res) => {
  const userId = parseInt(req.params.userId, 10);
  if (!Number.isInteger(userId)) return res.status(400).json({ error: 'invalid_user_id' });
  try {
    const { rows } = await query(
      `SELECT
         count(*) FILTER (WHERE action = 'approve_character')::int AS characters_approved,
         count(*) FILTER (WHERE action = 'reject_character')::int AS characters_rejected,
         count(*) FILTER (WHERE action = 'approve_faction')::int AS factions_approved,
         count(*) FILTER (WHERE action = 'reject_faction')::int AS factions_rejected,
         count(*) FILTER (WHERE action = 'ban')::int AS bans,
         count(*) FILTER (WHERE action = 'unban')::int AS unbans,
         count(*) FILTER (WHERE action = 'balance_add')::int AS balance_adds,
         count(*) FILTER (WHERE action = 'balance_remove')::int AS balance_removes,
         count(*) FILTER (WHERE action = 'delete_character')::int AS characters_deleted,
         count(*) FILTER (WHERE action = 'delete_faction')::int AS factions_deleted,
         count(*)::int AS total_actions
       FROM admin_action_log WHERE actor_id = $1`,
      [userId]
    );
    return res.json({ stats: rows[0] });
  } catch (e) {
    console.error('[admin/stats] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * ────────────────────────────────────────────────────────────────
 * ТЕХ. РАБОТЫ (maintenance mode)
 * ────────────────────────────────────────────────────────────────
 * Только tech_admin и owner могут читать/менять этот флаг — обычному admin
 * такое право по ТЗ ролей не положено (это уровень чувствительности как у
 * управления деньгами/банами, см. roles.js).
 */
const { getMaintenanceState, setMaintenanceState } = require('../maintenance');

/** GET /api/admin/maintenance — текущее состояние режима тех. работ. */
router.get('/maintenance', async (req, res) => {
  if (!canManageRoles(req.user.role)) {
    // Переиспользуем canManageRoles (tech_admin/owner) — то же самое множество
    // ролей, которым в ТЗ разрешено самое чувствительное управление сайтом.
    return res.status(403).json({ error: 'forbidden' });
  }
  try {
    const state = await getMaintenanceState();
    return res.json({ maintenance: state });
  } catch (e) {
    console.error('[admin/maintenance GET] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * POST /api/admin/maintenance — включить/выключить режим тех. работ.
 * body: { enabled: boolean, message?: string }
 */
router.post('/maintenance', async (req, res) => {
  if (!canManageRoles(req.user.role)) {
    return res.status(403).json({ error: 'forbidden' });
  }
  const enabled = !!req.body?.enabled;
  const message = typeof req.body?.message === 'string' ? req.body.message.trim() : null;
  try {
    const state = await setMaintenanceState(enabled, message, req.user.uid);
    await logAction(req.user.uid, null, enabled ? 'maintenance_on' : 'maintenance_off', { message });
    return res.json({ maintenance: state });
  } catch (e) {
    console.error('[admin/maintenance POST] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});


// ────────────────────────────────────────────────────────────────
// ЖУРНАЛ ПЕРЕПИСОК Telegram-клона (безопасность): отправка, правка,
// удаление, пересылка, группы. Удалённые сообщения видны админам.
// ────────────────────────────────────────────────────────────────
router.get('/tg-log', async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 100, 300);
  const before = parseInt(req.query.before, 10) || null;
  const params = [];
  const where = [];
  if (req.query.action) { params.push(String(req.query.action)); where.push(`l.action = $${params.length}`); }
  if (req.query.chatId) { params.push(parseInt(req.query.chatId, 10)); where.push(`l.chat_id = $${params.length}`); }
  if (req.query.q) {
    params.push('%' + String(req.query.q).slice(0, 100) + '%');
    where.push(`(l.text_before ILIKE $${params.length} OR l.text_after ILIKE $${params.length} OR p.handle ILIKE $${params.length} OR p.display_name ILIKE $${params.length} OR c.title ILIKE $${params.length})`);
  }
  if (before) { params.push(before); where.push(`l.id < $${params.length}`); }
  params.push(limit);
  try {
    const { rows } = await query(
      `SELECT l.id, l.chat_id, l.message_id, l.action, l.text_before, l.text_after, l.meta, l.created_at,
              p.display_name AS actor_name, p.handle AS actor_handle, au.tg_username AS actor_tg,
              g.full_name AS actor_character,
              c.kind AS chat_kind, c.title AS chat_title
       FROM tg_message_log l
       LEFT JOIN tg_profiles p ON p.user_id = l.actor_id
       LEFT JOIN users u ON u.id = l.actor_id
       LEFT JOIN users au ON au.id = COALESCE(u.owner_user_id, u.id)
       LEFT JOIN gov_applications g ON g.persona_user_id = l.actor_id
       LEFT JOIN tg_chats c ON c.id = l.chat_id
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY l.id DESC LIMIT $${params.length}`,
      params
    );
    return res.json({ log: rows });
  } catch (e) {
    console.error('[admin/tg-log] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** Переписка целиком (включая удалённые) — для разбора жалоб. */
router.get('/tg-chats/:chatId/messages', async (req, res) => {
  const chatId = parseInt(req.params.chatId, 10);
  try {
    const members = await query(
      `SELECT m.user_id, p.display_name, p.handle FROM tg_chat_members m LEFT JOIN tg_profiles p ON p.user_id = m.user_id WHERE m.chat_id = $1`, [chatId]);
    const { rows } = await query(
      `SELECT m.id, m.sender_id, m.text, m.photo_url, m.voice_url, m.system, m.sent_at, m.edited_at, m.deleted_at, m.fwd_name,
              p.display_name AS sender_name, p.handle AS sender_handle
       FROM tg_messages m LEFT JOIN tg_profiles p ON p.user_id = m.sender_id
       WHERE m.chat_id = $1 ORDER BY m.id DESC LIMIT 300`,
      [chatId]
    );
    await logAction(req.user.uid, null, 'tg_chat_view', { chatId });
    return res.json({ members: members.rows, messages: rows.reverse() });
  } catch (e) {
    console.error('[admin/tg-chat] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** Удалить сообщение у всех (модерация). */
router.post('/tg-messages/:id/delete', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  try {
    const { rows } = await query('UPDATE tg_messages SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL RETURNING id, chat_id, text', [id]);
    if (!rows.length) return res.status(404).json({ error: 'not_found' });
    await query(`INSERT INTO tg_message_log (chat_id, message_id, actor_id, action, text_before, meta) VALUES ($1, $2, $3, 'admin_delete', $4, $5)`,
      [rows[0].chat_id, id, req.user.uid, rows[0].text, JSON.stringify({ by: 'admin' })]);
    await logAction(req.user.uid, null, 'tg_message_delete', { messageId: id, chatId: rows[0].chat_id });
    require('../ws/hub').broadcastToChatParticipants(rows[0].chat_id, { type: 'message_deleted', chatId: Number(rows[0].chat_id), messageIds: [id] });
    return res.json({ ok: true });
  } catch (e) {
    console.error('[admin/tg-delete] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});


/** Instagram Direct: последние сообщения (включая удалённые) — для разбора жалоб. */
router.get('/ig-dm', async (req, res) => {
  const params = [];
  let where = '';
  if (req.query.q) { params.push('%' + String(req.query.q).slice(0, 100) + '%'); where = `WHERE m.text ILIKE $1 OR s.handle ILIKE $1 OR r.handle ILIKE $1`; }
  try {
    const { rows } = await query(
      `SELECT m.id, m.thread_id, m.text, m.post_id, m.created_at, m.deleted_at,
              s.handle AS sender_handle, r.handle AS recipient_handle
       FROM insta_dm_messages m
       JOIN insta_dm_threads t ON t.id = m.thread_id
       LEFT JOIN insta_profiles s ON s.user_id = m.sender_id
       LEFT JOIN insta_profiles r ON r.user_id = CASE WHEN t.user_a = m.sender_id THEN t.user_b ELSE t.user_a END
       ${where}
       ORDER BY m.id DESC LIMIT 200`,
      params
    );
    return res.json({ messages: rows });
  } catch (e) {
    console.error('[admin/ig-dm] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});


// ────────────────────────────────────────────────────────────────
// ПОЧТА CotCloud: вся переписка (включая удалённые) + удаление
// ────────────────────────────────────────────────────────────────
router.get('/mail', async (req, res) => {
  const params = [];
  let where = '';
  if (req.query.q) { params.push('%' + String(req.query.q).slice(0, 100) + '%'); where = 'WHERE from_addr ILIKE $1 OR to_addr ILIKE $1 OR subject ILIKE $1 OR body ILIKE $1'; }
  try {
    const { rows } = await query(
      `SELECT m.id, m.from_addr, m.to_addr, m.subject, m.body, m.created_at, m.read_at,
              m.deleted_by_sender_at, m.deleted_by_recipient_at, m.deleted_by_admin_at,
              fa.tg_username AS from_tg, ta.tg_username AS to_tg
       FROM mail_messages m
       LEFT JOIN users fu ON fu.id = m.from_user_id LEFT JOIN users fa ON fa.id = COALESCE(fu.owner_user_id, fu.id)
       LEFT JOIN users tu ON tu.id = m.to_user_id LEFT JOIN users ta ON ta.id = COALESCE(tu.owner_user_id, tu.id)
       ${where} ORDER BY m.id DESC LIMIT 200`,
      params
    );
    return res.json({ messages: rows });
  } catch (e) {
    console.error('[admin/mail] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});
router.post('/mail/:id/delete', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  try {
    const { rows } = await query('UPDATE mail_messages SET deleted_by_admin_at = now(), deleted_by_admin_id = $2 WHERE id = $1 AND deleted_by_admin_at IS NULL RETURNING id, from_addr, to_addr, subject', [id, req.user.uid]);
    if (!rows.length) return res.status(404).json({ error: 'not_found' });
    await logAction(req.user.uid, null, 'mail_delete', rows[0]);
    return res.json({ ok: true });
  } catch (e) {
    return res.status(500).json({ error: 'server_error' });
  }
});


// ────────────────────────────────────────────────────────────────
// ПРЕДМЕТЫ: каталог и выдача персонажам (инвентарь — routes/inventory.js)
// ────────────────────────────────────────────────────────────────
router.get('/items', async (req, res) => {
  try {
    const { rows } = await query('SELECT * FROM item_types ORDER BY id DESC');
    const log = await query(
      `SELECT l.*, t.name AS item_name, g.full_name AS actor_character FROM inventory_log l
       LEFT JOIN item_types t ON t.id = l.item_type_id LEFT JOIN gov_applications g ON g.persona_user_id = l.actor_id
       ORDER BY l.id DESC LIMIT 60`);
    return res.json({ items: rows, log: log.rows });
  } catch (e) { return res.status(500).json({ error: 'server_error' }); }
});
router.post('/items', async (req, res) => {
  if (!canManageMoney(req.user.role)) return res.status(403).json({ error: 'insufficient_role' });
  const b = req.body || {};
  const name = String(b.name || '').trim().slice(0, 60);
  if (!name) return res.status(400).json({ error: 'name_required' });
  try {
    const { rows } = await query(
      `INSERT INTO item_types (name, description, category, icon, color, stackable, max_stack, tradable)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [name, String(b.description || '').slice(0, 300), String(b.category || 'misc').slice(0, 30), String(b.icon || 'box').slice(0, 20),
        /^#[0-9a-f]{6}$/i.test(b.color || '') ? b.color : '#5e5ce6', b.stackable !== false, Math.max(1, Math.min(999, parseInt(b.maxStack, 10) || 99)), b.tradable !== false]
    );
    await logAction(req.user.uid, null, 'item_type_create', { id: rows[0].id, name });
    return res.status(201).json({ item: rows[0] });
  } catch (e) { return res.status(500).json({ error: 'server_error' }); }
});
/** POST /api/admin/items/:id/give { passport, quantity } — выдать предмет персонажу */
router.post('/items/:id/give', async (req, res) => {
  if (!canManageMoney(req.user.role)) return res.status(403).json({ error: 'insufficient_role' });
  const typeId = parseInt(req.params.id, 10);
  const qty = Math.max(1, Math.min(9999, parseInt(req.body?.quantity, 10) || 1));
  const { pool } = require('../db/pool');
  const inv = require('./inventory');
  const client = await pool.connect();
  try {
    const t = await query('SELECT * FROM item_types WHERE id = $1', [typeId]);
    if (!t.rows.length) return res.status(404).json({ error: 'item_not_found' });
    const p = await query(`SELECT persona_user_id, full_name FROM gov_applications WHERE passport_number = $1 AND status = 'approved' AND deleted_at IS NULL`, [parseInt(req.body?.passport, 10)]);
    if (!p.rows.length || !p.rows[0].persona_user_id) return res.status(404).json({ error: 'passport_not_found' });
    const pid = Number(p.rows[0].persona_user_id);
    await client.query('BEGIN');
    const ok = await inv.putInto(client, 'character', pid, t.rows[0], qty);
    if (!ok) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'no_space' }); }
    await client.query(`INSERT INTO inventory_log (actor_id, action, item_type_id, quantity, to_kind, to_id) VALUES ($1, 'admin_give', $2, $3, 'character', $4)`, [req.user.uid, typeId, qty, pid]);
    await client.query('COMMIT');
    await logAction(req.user.uid, pid, 'item_give', { item: t.rows[0].name, qty });
    require('../phoneNotify').deliver({ userId: pid, category: 'admin', app: 'inventory', title: 'Получен предмет', body: `${t.rows[0].name} × ${qty}`, botText: `<b>Получен предмет</b>\n${t.rows[0].name} × ${qty}` }).catch(() => {});
    return res.json({ ok: true, character: p.rows[0].full_name });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[admin/items/give] error:', e);
    return res.status(500).json({ error: 'server_error' });
  } finally { client.release(); }
});

module.exports = router;
