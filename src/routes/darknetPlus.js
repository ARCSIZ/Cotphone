const { requireRank } = require('../roles');
/**
 * Даркнет: анонимный форум и криминальные бизнесы.
 *  - На форуме у персонажа постоянный анонимный ник Ghost-XXXX (HMAC от id персонажа);
 *    настоящий автор игрокам не отдаётся, админы видят его в /api/dn/admin/*.
 *  - Криминальный бизнес может открыть только участник криминальной фракции;
 *    входит в общий лимит «2 бизнеса на персонажа» (src/limits.js). Одобряет админка.
 */
const express = require('express');
const crypto = require('crypto');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { pool, query } = require('../db/pool');
const limits = require('../limits');

const router = express.Router();
const SECRET = process.env.JWT_SECRET || 'darknet';
const nick = (uid) => 'Ghost-' + crypto.createHmac('sha256', SECRET).update('dn:' + uid).digest('hex').slice(0, 4).toUpperCase();
const CATS = ['deals', 'services', 'rumors', 'recruit', 'other'];

// антиспам: тема раз в 10 минут, ответ раз в 15 секунд
const lastThread = new Map(), lastPost = new Map();
async function banned(uid) { return (await query('SELECT 1 FROM darknet_forum_bans WHERE user_id = $1', [uid])).rows.length > 0; }

// ── Форум ─────────────────────────────────────────────────────
router.get('/forum', requireAuth, async (req, res) => {
  const cat = CATS.includes(req.query.cat) ? req.query.cat : null;
  try {
    const { rows } = await query(
      `SELECT t.id, t.category, t.title, left(t.body, 160) AS preview, t.created_at, t.last_post_at, t.locked, t.author_id,
              (SELECT count(*)::int FROM darknet_posts p WHERE p.thread_id = t.id AND p.deleted_at IS NULL) AS replies
       FROM darknet_threads t WHERE t.deleted_at IS NULL ${cat ? 'AND t.category = $1' : ''}
       ORDER BY t.last_post_at DESC LIMIT 60`,
      cat ? [cat] : []
    );
    return res.json({ me: nick(req.user.uid), threads: rows.map(({ author_id, ...t }) => ({ ...t, author: nick(author_id), mine: Number(author_id) === Number(req.user.uid) })) });
  } catch (e) { console.error('[dn/forum] error:', e); return res.status(500).json({ error: 'server_error' }); }
});
router.get('/forum/:id(\\d+)', requireAuth, async (req, res) => {
  try {
    const t = await query('SELECT * FROM darknet_threads WHERE id = $1 AND deleted_at IS NULL', [parseInt(req.params.id, 10)]);
    if (!t.rows.length) return res.status(404).json({ error: 'not_found' });
    const p = await query('SELECT id, author_id, body, created_at FROM darknet_posts WHERE thread_id = $1 AND deleted_at IS NULL ORDER BY id LIMIT 300', [t.rows[0].id]);
    const th = t.rows[0];
    return res.json({
      thread: { id: th.id, category: th.category, title: th.title, body: th.body, created_at: th.created_at, locked: th.locked, author: nick(th.author_id), mine: Number(th.author_id) === Number(req.user.uid) },
      posts: p.rows.map((x) => ({ id: x.id, body: x.body, created_at: x.created_at, author: nick(x.author_id), mine: Number(x.author_id) === Number(req.user.uid), op: Number(x.author_id) === Number(th.author_id) })),
    });
  } catch (e) { return res.status(500).json({ error: 'server_error' }); }
});
router.post('/forum', requireAuth, async (req, res) => {
  const title = String(req.body?.title || '').trim().slice(0, 120);
  const body = String(req.body?.body || '').trim().slice(0, 2000);
  const cat = CATS.includes(req.body?.category) ? req.body.category : 'other';
  if (title.length < 3 || body.length < 3) return res.status(400).json({ error: 'too_short' });
  try {
    if (await banned(req.user.uid)) return res.status(403).json({ error: 'forum_banned' });
    const last = lastThread.get(req.user.uid) || 0;
    if (Date.now() - last < 10 * 60 * 1000) return res.status(429).json({ error: 'slow_down', retryAfterSec: Math.ceil((last + 600000 - Date.now()) / 1000) });
    const { rows } = await query('INSERT INTO darknet_threads (author_id, category, title, body) VALUES ($1, $2, $3, $4) RETURNING id', [req.user.uid, cat, title, body]);
    lastThread.set(req.user.uid, Date.now());
    return res.status(201).json({ id: Number(rows[0].id) });
  } catch (e) { return res.status(500).json({ error: 'server_error' }); }
});
router.post('/forum/:id(\\d+)/posts', requireAuth, async (req, res) => {
  const body = String(req.body?.body || '').trim().slice(0, 2000);
  if (body.length < 1) return res.status(400).json({ error: 'empty' });
  try {
    if (await banned(req.user.uid)) return res.status(403).json({ error: 'forum_banned' });
    const t = await query('SELECT id, locked FROM darknet_threads WHERE id = $1 AND deleted_at IS NULL', [parseInt(req.params.id, 10)]);
    if (!t.rows.length) return res.status(404).json({ error: 'not_found' });
    if (t.rows[0].locked) return res.status(409).json({ error: 'locked' });
    const last = lastPost.get(req.user.uid) || 0;
    if (Date.now() - last < 15000) return res.status(429).json({ error: 'slow_down', retryAfterSec: Math.ceil((last + 15000 - Date.now()) / 1000) });
    const { rows } = await query('INSERT INTO darknet_posts (thread_id, author_id, body) VALUES ($1, $2, $3) RETURNING id, created_at', [t.rows[0].id, req.user.uid, body]);
    await query('UPDATE darknet_threads SET last_post_at = now() WHERE id = $1', [t.rows[0].id]);
    lastPost.set(req.user.uid, Date.now());
    return res.status(201).json({ post: { id: rows[0].id, body, created_at: rows[0].created_at, author: nick(req.user.uid), mine: true } });
  } catch (e) { return res.status(500).json({ error: 'server_error' }); }
});
router.delete('/forum/posts/:id(\\d+)', requireAuth, async (req, res) => {
  const r = await query('UPDATE darknet_posts SET deleted_at = now() WHERE id = $1 AND author_id = $2 RETURNING id', [parseInt(req.params.id, 10), req.user.uid]).catch(() => ({ rows: [] }));
  return r.rows.length ? res.json({ ok: true }) : res.status(404).json({ error: 'not_found' });
});

// ── Криминальные бизнесы ──────────────────────────────────────
async function inCrimeFaction(uid) {
  const r = await query(`SELECT 1 FROM crime_faction_members m JOIN crime_factions f ON f.id = m.faction_id AND f.status = 'approved' WHERE m.user_id = $1`, [uid]).catch(() => ({ rows: [] }));
  return r.rows.length > 0;
}
router.get('/biz', requireAuth, async (req, res) => {
  try {
    const mine = await query(
      `SELECT b.*, m.role FROM crime_business_members m JOIN crime_businesses b ON b.id = m.business_id WHERE m.user_id = $1 AND b.status = 'approved'
       UNION ALL SELECT b.*, 'owner' AS role FROM crime_businesses b WHERE b.owner_id = $1 AND b.status IN ('pending', 'rejected')
       ORDER BY created_at DESC`, [req.user.uid]);
    const all = await query(`SELECT id, name, kind, description, created_at, (SELECT count(*)::int FROM crime_business_members m WHERE m.business_id = b.id) AS members FROM crime_businesses b WHERE status = 'approved' ORDER BY created_at DESC LIMIT 50`);
    const used = await limits.businessSlotsUsed(req.user.uid);
    const members = {};
    for (const b of mine.rows.filter((x) => x.status === 'approved')) {
      const m = await query(`SELECT m.user_id, m.role, g.full_name, g.passport_number FROM crime_business_members m LEFT JOIN gov_applications g ON g.persona_user_id = m.user_id WHERE m.business_id = $1`, [b.id]);
      members[b.id] = m.rows;
    }
    return res.json({ mine: mine.rows.map((b) => ({ ...b, balance: Number(b.balance), members: members[b.id] || [] })), all: all.rows, canCreate: used < limits.BUSINESS_PER_CHARACTER && await inCrimeFaction(req.user.uid), inCrimeFaction: await inCrimeFaction(req.user.uid), used, limit: limits.BUSINESS_PER_CHARACTER });
  } catch (e) { console.error('[dn/biz] error:', e); return res.status(500).json({ error: 'server_error' }); }
});
router.post('/biz', requireAuth, async (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 40);
  const kind = String(req.body?.kind || '').trim().slice(0, 60);
  const description = String(req.body?.description || '').trim().slice(0, 500);
  if (name.length < 2 || !kind) return res.status(400).json({ error: 'invalid_fields' });
  try {
    if (!(await inCrimeFaction(req.user.uid))) return res.status(403).json({ error: 'crime_faction_required' });
    if (!(await limits.canHoldAnotherBusiness(req.user.uid))) return res.status(409).json({ error: 'business_limit' });
    const { rows } = await query('INSERT INTO crime_businesses (name, kind, description, owner_id) VALUES ($1, $2, $3, $4) RETURNING id', [name, kind, description, req.user.uid]);
    return res.status(201).json({ id: Number(rows[0].id) });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'name_taken' });
    return res.status(500).json({ error: 'server_error' });
  }
});
async function ownBiz(id, uid) {
  const r = await query(`SELECT * FROM crime_businesses WHERE id = $1 AND owner_id = $2 AND status = 'approved'`, [id, uid]);
  return r.rows[0] || null;
}
/** Деньги: deposit — из кошелька в кассу, withdraw — из кассы в кошелёк (владелец) */
router.post('/biz/:id(\\d+)/:op(deposit|withdraw)', requireAuth, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const amount = Math.floor((Number(req.body?.amount) || 0) * 100) / 100;
  if (!(amount >= 0.01)) return res.status(400).json({ error: 'invalid_amount' });
  const client = await pool.connect();
  try {
    if (!(await ownBiz(id, req.user.uid))) return res.status(403).json({ error: 'owner_only' });
    await client.query('BEGIN');
    const w = await client.query('SELECT usd_balance FROM wallets WHERE user_id = $1 FOR UPDATE', [req.user.uid]);
    const b = await client.query('SELECT balance FROM crime_businesses WHERE id = $1 FOR UPDATE', [id]);
    if (req.params.op === 'deposit') {
      if (!w.rows.length || Number(w.rows[0].usd_balance) < amount) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'insufficient_funds' }); }
      await client.query('UPDATE wallets SET usd_balance = usd_balance - $2 WHERE user_id = $1', [req.user.uid, amount]);
      await client.query('UPDATE crime_businesses SET balance = balance + $2 WHERE id = $1', [id, amount]);
    } else {
      if (Number(b.rows[0].balance) < amount) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'insufficient_funds' }); }
      await client.query('UPDATE crime_businesses SET balance = balance - $2 WHERE id = $1', [id, amount]);
      await client.query('UPDATE wallets SET usd_balance = usd_balance + $2 WHERE user_id = $1', [req.user.uid, amount]);
    }
    await client.query('COMMIT');
    return res.json({ ok: true });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    return res.status(500).json({ error: 'server_error' });
  } finally { client.release(); }
});
/** Участники: владелец добавляет по номеру паспорта / убирает */
router.post('/biz/:id(\\d+)/members', requireAuth, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  try {
    if (!(await ownBiz(id, req.user.uid))) return res.status(403).json({ error: 'owner_only' });
    const p = await query(`SELECT persona_user_id FROM gov_applications WHERE passport_number = $1 AND status = 'approved' AND deleted_at IS NULL`, [parseInt(req.body?.passport, 10)]);
    if (!p.rows.length || !p.rows[0].persona_user_id) return res.status(404).json({ error: 'passport_not_found' });
    const uid = Number(p.rows[0].persona_user_id);
    if (!(await limits.canHoldAnotherBusiness(uid))) return res.status(409).json({ error: 'business_limit' });
    await query('INSERT INTO crime_business_members (business_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, uid]);
    require('../phoneNotify').deliver({ userId: uid, category: 'system', app: 'darknet', title: 'Даркнет', body: 'Вас добавили в криминальный бизнес' }).catch(() => {});
    return res.json({ ok: true });
  } catch (e) { return res.status(500).json({ error: 'server_error' }); }
});
router.delete('/biz/:id(\\d+)/members/:uid(\\d+)', requireAuth, async (req, res) => {
  const id = parseInt(req.params.id, 10), uid = parseInt(req.params.uid, 10);
  try {
    const own = await ownBiz(id, req.user.uid);
    if (!own && uid !== Number(req.user.uid)) return res.status(403).json({ error: 'owner_only' });
    if (own && uid === Number(req.user.uid)) return res.status(409).json({ error: 'owner_cannot_leave' });
    await query(`DELETE FROM crime_business_members WHERE business_id = $1 AND user_id = $2 AND role <> 'owner'`, [id, uid]);
    return res.json({ ok: true });
  } catch (e) { return res.status(500).json({ error: 'server_error' }); }
});

router.post('/biz/:id(\\d+)/leave', requireAuth, async (req, res) => {
  const r = await query(`DELETE FROM crime_business_members WHERE business_id = $1 AND user_id = $2 AND role <> 'owner' RETURNING 1`, [parseInt(req.params.id, 10), req.user.uid]).catch(() => ({ rows: [] }));
  return r.rows.length ? res.json({ ok: true }) : res.status(409).json({ error: 'owner_cannot_leave' });
});

// ── Админка даркнета ──────────────────────────────────────────
const admin = express.Router();
admin.use(requireAuth, requireAdmin);
admin.get('/forum', requireRank('admin'), async (req, res) => {
  const { rows } = await query(
    `SELECT t.*, g.full_name AS author_character, a.tg_username AS author_tg,
            (SELECT count(*)::int FROM darknet_posts p WHERE p.thread_id = t.id) AS replies
     FROM darknet_threads t LEFT JOIN gov_applications g ON g.persona_user_id = t.author_id
     LEFT JOIN users u ON u.id = t.author_id LEFT JOIN users a ON a.id = COALESCE(u.owner_user_id, u.id)
     ORDER BY t.last_post_at DESC LIMIT 100`);
  return res.json({ threads: rows.map((t) => ({ ...t, author_nick: nick(t.author_id) })) });
});
admin.get('/forum/:id(\\d+)', requireRank('admin'), async (req, res) => {
  const { rows } = await query(
    `SELECT p.*, g.full_name AS author_character FROM darknet_posts p LEFT JOIN gov_applications g ON g.persona_user_id = p.author_id WHERE p.thread_id = $1 ORDER BY p.id`, [parseInt(req.params.id, 10)]);
  return res.json({ posts: rows.map((p) => ({ ...p, author_nick: nick(p.author_id) })) });
});
admin.post('/forum/:id(\\d+)/:op(delete|lock|unlock)', requireRank('admin'), async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const sql = { delete: 'UPDATE darknet_threads SET deleted_at = now() WHERE id = $1', lock: 'UPDATE darknet_threads SET locked = TRUE WHERE id = $1', unlock: 'UPDATE darknet_threads SET locked = FALSE WHERE id = $1' }[req.params.op];
  await query(sql, [id]);
  await query(`INSERT INTO admin_action_log (actor_id, action, details) VALUES ($1, $2, $3)`, [req.user.uid, 'dn_thread_' + req.params.op, JSON.stringify({ id })]).catch(() => {});
  return res.json({ ok: true });
});
admin.post('/forum/posts/:id(\\d+)/delete', requireRank('admin'), async (req, res) => {
  await query('UPDATE darknet_posts SET deleted_at = now() WHERE id = $1', [parseInt(req.params.id, 10)]);
  return res.json({ ok: true });
});
admin.post('/forum/ban/:uid(\\d+)', requireRank('admin'), async (req, res) => {
  await query('INSERT INTO darknet_forum_bans (user_id, banned_by) VALUES ($1, $2) ON CONFLICT DO NOTHING', [parseInt(req.params.uid, 10), req.user.uid]);
  await query(`INSERT INTO admin_action_log (actor_id, target_id, action) VALUES ($1, $2, 'dn_forum_ban')`, [req.user.uid, parseInt(req.params.uid, 10)]).catch(() => {});
  return res.json({ ok: true });
});
admin.get('/biz', async (req, res) => {
  const { rows } = await query(
    `SELECT b.*, g.full_name AS owner_character, a.tg_username AS owner_tg FROM crime_businesses b
     LEFT JOIN gov_applications g ON g.persona_user_id = b.owner_id LEFT JOIN users u ON u.id = b.owner_id LEFT JOIN users a ON a.id = COALESCE(u.owner_user_id, u.id)
     ORDER BY (b.status = 'pending') DESC, b.created_at DESC LIMIT 100`);
  return res.json({ businesses: rows });
});
admin.post('/biz/:id(\\d+)/:op(approve|reject)', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  try {
    const r = await query(`SELECT * FROM crime_businesses WHERE id = $1 AND status = 'pending'`, [id]);
    if (!r.rows.length) return res.status(404).json({ error: 'not_found_or_reviewed' });
    const b = r.rows[0];
    if (req.params.op === 'approve') {
      if (!(await limits.canHoldAnotherBusiness(b.owner_id))) {
        // заявку не считаем: проверяем лимит без неё
        const used = await limits.businessSlotsUsed(b.owner_id);
        if (used - 1 >= limits.BUSINESS_PER_CHARACTER) return res.status(409).json({ error: 'owner_business_limit' });
      }
      await query(`UPDATE crime_businesses SET status = 'approved', reviewed_by = $2, reviewed_at = now() WHERE id = $1`, [id, req.user.uid]);
      await query(`INSERT INTO crime_business_members (business_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING`, [id, b.owner_id]);
    } else {
      await query(`UPDATE crime_businesses SET status = 'rejected', reviewed_by = $2, reviewed_at = now(), reject_reason = $3 WHERE id = $1`, [id, req.user.uid, String(req.body?.reason || '').slice(0, 300) || null]);
    }
    await query(`INSERT INTO admin_action_log (actor_id, target_id, action, details) VALUES ($1, $2, $3, $4)`, [req.user.uid, b.owner_id, 'crime_business_' + req.params.op, JSON.stringify({ id, name: b.name })]).catch(() => {});
    require('../phoneNotify').deliver({ userId: b.owner_id, category: 'admin', app: 'darknet', title: req.params.op === 'approve' ? 'Бизнес открыт' : 'Заявка отклонена', body: b.name, botText: `<b>Даркнет</b>\n«${b.name}»: ${req.params.op === 'approve' ? 'одобрено' : 'отклонено'}` }).catch(() => {});
    return res.json({ ok: true });
  } catch (e) { console.error('[dn/admin/biz] error:', e); return res.status(500).json({ error: 'server_error' }); }
});
router.use('/admin', admin);

module.exports = router;
