/**
 * Почта CotCloud — письма между персонажами по адресам вида name@cotcloud.
 * Адрес задаётся в «Настройки → Cotphone ID» (уникальный, см. routes/phone.js).
 * Работает от имени активного персонажа (personaScope в server.js).
 * Админы видят всю переписку и могут удалять письма (routes/admin.js → /mail).
 */
const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { query } = require('../db/pool');
const { deliver } = require('../phoneNotify');

const router = express.Router();
router.use(requireAuth);
const DOMAIN = 'cotcloud';
const LOCAL_RE = /^[a-z0-9](?:[a-z0-9._]{1,28})[a-z0-9]$/;

function parseAddr(v) {
  const s = String(v || '').trim().toLowerCase();
  const local = s.includes('@') ? s.split('@')[0] : s;
  const dom = s.includes('@') ? s.split('@')[1] : DOMAIN;
  if (dom !== DOMAIN || !LOCAL_RE.test(local)) return null;
  return local;
}
async function myAddress(uid) {
  const r = await query('SELECT email_local FROM cotphone_accounts WHERE user_id = $1', [uid]);
  return r.rows[0] && r.rows[0].email_local ? `${r.rows[0].email_local}@${DOMAIN}` : null;
}

// Простой антиспам: 20 писем за 10 минут с персонажа
const sent = new Map();
function canSend(uid) {
  const now = Date.now();
  const list = (sent.get(uid) || []).filter((t) => now - t < 10 * 60 * 1000);
  if (list.length >= 20) { sent.set(uid, list); return false; }
  list.push(now); sent.set(uid, list);
  return true;
}

router.get('/me', async (req, res) => {
  try { return res.json({ address: await myAddress(req.user.uid), domain: DOMAIN }); }
  catch (e) { return res.status(500).json({ error: 'server_error' }); }
});

/** GET /api/mail?folder=inbox|sent&q= */
router.get('/', async (req, res) => {
  const folder = req.query.folder === 'sent' ? 'sent' : 'inbox';
  const params = [req.user.uid];
  let where = folder === 'sent'
    ? 'from_user_id = $1 AND deleted_by_sender_at IS NULL'
    : 'to_user_id = $1 AND deleted_by_recipient_at IS NULL';
  where += ' AND deleted_by_admin_at IS NULL';
  if (req.query.q) { params.push('%' + String(req.query.q).slice(0, 80) + '%'); where += ` AND (subject ILIKE $2 OR body ILIKE $2 OR from_addr ILIKE $2 OR to_addr ILIKE $2)`; }
  try {
    const { rows } = await query(
      `SELECT id, from_addr, to_addr, subject, left(body, 140) AS preview, created_at, read_at FROM mail_messages WHERE ${where} ORDER BY id DESC LIMIT 100`,
      params
    );
    const unread = await query('SELECT count(*)::int AS n FROM mail_messages WHERE to_user_id = $1 AND read_at IS NULL AND deleted_by_recipient_at IS NULL AND deleted_by_admin_at IS NULL', [req.user.uid]);
    return res.json({ messages: rows, unread: unread.rows[0].n, address: await myAddress(req.user.uid) });
  } catch (e) {
    console.error('[mail list] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

router.get('/:id(\\d+)', async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT * FROM mail_messages WHERE id = $1 AND deleted_by_admin_at IS NULL
         AND ((to_user_id = $2 AND deleted_by_recipient_at IS NULL) OR (from_user_id = $2 AND deleted_by_sender_at IS NULL))`,
      [parseInt(req.params.id, 10), req.user.uid]
    );
    const m = rows[0];
    if (!m) return res.status(404).json({ error: 'not_found' });
    if (Number(m.to_user_id) === Number(req.user.uid) && !m.read_at) await query('UPDATE mail_messages SET read_at = now() WHERE id = $1', [m.id]);
    return res.json({ message: { id: m.id, from: m.from_addr, to: m.to_addr, subject: m.subject, body: m.body, created_at: m.created_at, reply_to_id: m.reply_to_id, incoming: Number(m.to_user_id) === Number(req.user.uid) } });
  } catch (e) {
    console.error('[mail get] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/mail { to, subject, body, replyToId? } */
router.post('/', async (req, res) => {
  const toLocal = parseAddr(req.body?.to);
  const subject = String(req.body?.subject || '').trim().slice(0, 150);
  const body = String(req.body?.body || '').trim().slice(0, 5000);
  if (!toLocal) return res.status(400).json({ error: 'invalid_address' });
  if (!body && !subject) return res.status(400).json({ error: 'empty' });
  try {
    const from = await myAddress(req.user.uid);
    if (!from) return res.status(409).json({ error: 'no_address' });
    const rcpt = await query('SELECT user_id FROM cotphone_accounts WHERE email_local = $1', [toLocal]);
    if (!rcpt.rows.length) return res.status(404).json({ error: 'address_not_found' });
    if (!canSend(req.user.uid)) return res.status(429).json({ error: 'too_many' });
    const toId = Number(rcpt.rows[0].user_id);
    const replyTo = req.body?.replyToId ? parseInt(req.body.replyToId, 10) : null;
    const ins = await query(
      `INSERT INTO mail_messages (from_user_id, from_addr, to_user_id, to_addr, subject, body, reply_to_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, created_at`,
      [req.user.uid, from, toId, `${toLocal}@${DOMAIN}`, subject, body, Number.isInteger(replyTo) ? replyTo : null]
    );
    deliver({
      userId: toId, category: 'messages', app: 'mail', group: 'mail',
      title: from, body: subject || body.slice(0, 80), data: { mailId: Number(ins.rows[0].id) },
      botText: `<b>Новое письмо</b> от ${from}\n${(subject || body.slice(0, 120)).replace(/</g, '&lt;')}`,
    }).catch(() => {});
    return res.status(201).json({ ok: true, id: Number(ins.rows[0].id) });
  } catch (e) {
    console.error('[mail send] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

router.delete('/:id(\\d+)', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  try {
    const a = await query('UPDATE mail_messages SET deleted_by_recipient_at = now() WHERE id = $1 AND to_user_id = $2 RETURNING id', [id, req.user.uid]);
    const b = await query('UPDATE mail_messages SET deleted_by_sender_at = now() WHERE id = $1 AND from_user_id = $2 RETURNING id', [id, req.user.uid]);
    if (!a.rows.length && !b.rows.length) return res.status(404).json({ error: 'not_found' });
    return res.json({ ok: true });
  } catch (e) {
    return res.status(500).json({ error: 'server_error' });
  }
});

/** GET /api/mail/lookup?q= — подсказки адресов */
router.get('/lookup', async (req, res) => {
  const q = String(req.query.q || '').toLowerCase().replace(/@.*$/, '').replace(/[^a-z0-9._]/g, '');
  if (q.length < 2) return res.json({ addresses: [] });
  try {
    const { rows } = await query(
      `SELECT c.email_local, g.full_name FROM cotphone_accounts c
       LEFT JOIN gov_applications g ON g.persona_user_id = c.user_id AND g.deleted_at IS NULL
       WHERE c.email_local LIKE $1 ORDER BY c.email_local LIMIT 8`,
      [q + '%']
    );
    return res.json({ addresses: rows.map((r) => ({ address: `${r.email_local}@${DOMAIN}`, name: r.full_name || null })) });
  } catch (e) {
    return res.status(500).json({ error: 'server_error' });
  }
});

module.exports = router;
