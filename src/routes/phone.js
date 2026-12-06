/**
 * /api/phone — системная часть телефона:
 *   уведомления (история, прочитано, очистка) и Cotphone ID
 *   (активный персонаж, адрес почты, настройки дублирования в бота).
 */
const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { query } = require('../db/pool');
const { CATEGORIES } = require('../phoneNotify');

const router = express.Router();
router.use(requireAuth);

const EMAIL_DOMAIN = 'icloud.rp';
const EMAIL_LOCAL_RE = /^[a-z0-9](?:[a-z0-9._]{1,28})[a-z0-9]$/;
const KEEP_DAYS = 30;

// ── Уведомления ────────────────────────────────────────────────

/** GET /api/phone/notifications?limit=60 — неочищенные уведомления, новые сверху */
router.get('/notifications', async (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 60, 1), 150);
  try {
    // Ленивая уборка старых записей этого игрока
    await query(`DELETE FROM phone_notifications WHERE user_id = $1 AND created_at < now() - ($2 || ' days')::interval`, [req.user.uid, String(KEEP_DAYS)]);
    const { rows } = await query(
      `SELECT id, app, category, title, body, data, created_at, read_at
       FROM phone_notifications
       WHERE user_id = $1 AND cleared_at IS NULL
       ORDER BY id DESC LIMIT $2`,
      [req.user.uid, limit]
    );
    return res.json({ notifications: rows });
  } catch (e) {
    console.error('[phone/notifications] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/phone/notifications/read  body: { app?: string, ids?: number[] } — без параметров = все */
router.post('/notifications/read', async (req, res) => {
  const app = typeof req.body?.app === 'string' ? req.body.app.slice(0, 30) : null;
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter(Number.isInteger).slice(0, 200) : null;
  try {
    let sql = `UPDATE phone_notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL`;
    const params = [req.user.uid];
    if (app) { params.push(app); sql += ` AND app = $${params.length}`; }
    if (ids && ids.length) { params.push(ids); sql += ` AND id = ANY($${params.length}::bigint[])`; }
    const r = await query(sql, params);
    return res.json({ ok: true, updated: r.rowCount });
  } catch (e) {
    console.error('[phone/notifications/read] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/phone/notifications/clear  body: { id?: number } — без id = очистить всё */
router.post('/notifications/clear', async (req, res) => {
  const id = req.body?.id != null ? Number(req.body.id) : null;
  if (id !== null && !Number.isInteger(id)) return res.status(400).json({ error: 'invalid_id' });
  try {
    const params = [req.user.uid];
    let sql = `UPDATE phone_notifications SET cleared_at = now(), read_at = COALESCE(read_at, now())
               WHERE user_id = $1 AND cleared_at IS NULL`;
    if (id !== null) { params.push(id); sql += ` AND id = $2`; }
    const r = await query(sql, params);
    return res.json({ ok: true, cleared: r.rowCount });
  } catch (e) {
    console.error('[phone/notifications/clear] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ── Cotphone ID ────────────────────────────────────────────────

async function loadProfile(userId) {
  const [userRes, appsRes, accRes, walletRes] = await Promise.all([
    query('SELECT id, tg_id, tg_username, tg_first_name, tg_last_name FROM users WHERE id = $1', [userId]),
    query(
      `SELECT DISTINCT ON (slot) id, slot, full_name, passport_number, status, form_data->>'photo' AS photo, deleted_at
       FROM gov_applications WHERE user_id = $1
       ORDER BY slot ASC, submitted_at DESC`,
      [userId]
    ),
    query('SELECT active_application_id, email_local, bot_prefs, bot_silent FROM cotphone_accounts WHERE user_id = $1', [userId]),
    query('SELECT usd_balance FROM wallets WHERE user_id = $1', [userId]),
  ]);
  const u = userRes.rows[0] || {};
  const characters = appsRes.rows
    .filter((a) => !a.deleted_at && a.status === 'approved')
    .map((a) => ({
      id: a.id, slot: a.slot, fullName: a.full_name, passportNumber: a.passport_number,
      photo: /^\/api\/upload\/\d+\.(jpg|jpeg|png|webp|gif)$/.test(a.photo || '') ? a.photo : null,
    }));
  const acc = accRes.rows[0] || {};
  const active = characters.find((c) => c.id === acc.active_application_id) || characters[0] || null;
  const prefs = {};
  for (const c of CATEGORIES) prefs[c] = !(acc.bot_prefs && acc.bot_prefs[c] === false);
  return {
    tgUsername: u.tg_username || null,
    tgName: [u.tg_first_name, u.tg_last_name].filter(Boolean).join(' ') || null,
    characters,
    activeCharacter: active,
    emailLocal: acc.email_local || null,
    email: acc.email_local ? `${acc.email_local}@${EMAIL_DOMAIN}` : null,
    emailDomain: EMAIL_DOMAIN,
    balance: walletRes.rows[0] ? Number(walletRes.rows[0].usd_balance) : 0,
    botPrefs: prefs,
    botSilent: !!acc.bot_silent,
  };
}

/** GET /api/phone/profile */
router.get('/profile', async (req, res) => {
  try {
    return res.json(await loadProfile(req.user.uid));
  } catch (e) {
    console.error('[phone/profile GET] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * PATCH /api/phone/profile
 * body: { activeCharacterId?, emailLocal?, botPrefs?: {category:bool}, botSilent? }
 */
router.patch('/profile', async (req, res) => {
  const b = req.body || {};
  try {
    await query(`INSERT INTO cotphone_accounts (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`, [req.user.uid]);

    if (b.activeCharacterId !== undefined) {
      const id = Number(b.activeCharacterId);
      const own = await query(
        `SELECT id FROM gov_applications WHERE id = $1 AND user_id = $2 AND status = 'approved' AND deleted_at IS NULL`,
        [id, req.user.uid]
      );
      if (!own.rows.length) return res.status(400).json({ error: 'invalid_character' });
      await query('UPDATE cotphone_accounts SET active_application_id = $2, updated_at = now() WHERE user_id = $1', [req.user.uid, id]);
    }

    if (b.emailLocal !== undefined) {
      const local = String(b.emailLocal || '').trim().toLowerCase();
      if (!EMAIL_LOCAL_RE.test(local) || /[._]{2}/.test(local)) return res.status(400).json({ error: 'invalid_email' });
      try {
        await query('UPDATE cotphone_accounts SET email_local = $2, updated_at = now() WHERE user_id = $1', [req.user.uid, local]);
      } catch (e) {
        if (e.code === '23505') return res.status(409).json({ error: 'email_taken' });
        throw e;
      }
    }

    if (b.botPrefs && typeof b.botPrefs === 'object') {
      const clean = {};
      for (const c of CATEGORIES) if (typeof b.botPrefs[c] === 'boolean') clean[c] = b.botPrefs[c];
      await query(
        `UPDATE cotphone_accounts SET bot_prefs = bot_prefs || $2::jsonb, updated_at = now() WHERE user_id = $1`,
        [req.user.uid, JSON.stringify(clean)]
      );
    }

    if (typeof b.botSilent === 'boolean') {
      await query('UPDATE cotphone_accounts SET bot_silent = $2, updated_at = now() WHERE user_id = $1', [req.user.uid, b.botSilent]);
    }

    return res.json(await loadProfile(req.user.uid));
  } catch (e) {
    console.error('[phone/profile PATCH] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

module.exports = router;
