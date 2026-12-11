/**
 * Инвентарь: ячейки у персонажа (24), бизнеса (48) и фракции (48).
 * Предметы берутся из каталога item_types (ведёт админка). Передача между
 * своими ячейками/бизнесами/фракциями и другому персонажу по номеру паспорта.
 * Права: персонаж — только своё; бизнес/фракция — участники кладут,
 * забирать может только владелец.
 */
const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { pool, query } = require('../db/pool');

const router = express.Router();
router.use(requireAuth);
const SIZE = { character: 24, business: 48, faction: 48 };

async function access(kind, id, uid) {
  // -> { view, put, take } для контейнера
  if (kind === 'character') {
    const own = Number(id) === Number(uid);
    return { view: own, put: own, take: own };
  }
  const t = kind === 'business' ? ['business_members', 'business_id', 'businesses'] : ['faction_members', 'faction_id', 'factions'];
  const { rows } = await query(
    `SELECT m.role FROM ${t[0]} m JOIN ${t[2]} x ON x.id = m.${t[1]} AND x.status = 'approved' WHERE m.${t[1]} = $1 AND m.user_id = $2`,
    [id, uid]
  );
  if (!rows.length) return { view: false, put: false, take: false };
  return { view: true, put: true, take: rows[0].role === 'owner' };
}
async function containers(uid) {
  const [b, f] = await Promise.all([
    query(`SELECT b.id, b.name, m.role FROM business_members m JOIN businesses b ON b.id = m.business_id AND b.status = 'approved' WHERE m.user_id = $1`, [uid]),
    query(`SELECT f.id, f.name, m.role FROM faction_members m JOIN factions f ON f.id = m.faction_id AND f.status = 'approved' WHERE m.user_id = $1`, [uid]),
  ]);
  return [{ kind: 'character', id: Number(uid), name: 'Персонаж', role: 'owner', size: SIZE.character }]
    .concat(b.rows.map((r) => ({ kind: 'business', id: Number(r.id), name: r.name, role: r.role, size: SIZE.business })))
    .concat(f.rows.map((r) => ({ kind: 'faction', id: Number(r.id), name: r.name, role: r.role, size: SIZE.faction })));
}
async function items(client, kind, id) {
  const { rows } = await client.query(
    `SELECT i.id, i.slot, i.quantity, i.meta, t.id AS type_id, t.name, t.description, t.category, t.icon, t.color, t.image_url, t.stackable, t.max_stack, t.tradable
     FROM inventory_items i JOIN item_types t ON t.id = i.item_type_id WHERE i.owner_kind = $1 AND i.owner_id = $2 ORDER BY i.slot`,
    [kind, id]
  );
  return rows;
}
/** Положить qty предметов type в контейнер (стопки + свободные ячейки). Возвращает false, если не влезает. */
async function putInto(client, kind, id, type, qty) {
  const max = type.stackable ? Math.max(1, type.max_stack) : 1;
  const cur = await client.query('SELECT id, slot, quantity, item_type_id FROM inventory_items WHERE owner_kind = $1 AND owner_id = $2 FOR UPDATE', [kind, id]);
  let left = qty;
  for (const r of cur.rows) {
    if (left <= 0) break;
    if (Number(r.item_type_id) !== Number(type.id) || r.quantity >= max) continue;
    const add = Math.min(left, max - r.quantity);
    await client.query('UPDATE inventory_items SET quantity = quantity + $2, updated_at = now() WHERE id = $1', [r.id, add]);
    left -= add;
  }
  const used = new Set(cur.rows.map((r) => r.slot));
  for (let s = 0; s < SIZE[kind] && left > 0; s++) {
    if (used.has(s)) continue;
    const add = Math.min(left, max);
    await client.query('INSERT INTO inventory_items (owner_kind, owner_id, slot, item_type_id, quantity) VALUES ($1, $2, $3, $4, $5)', [kind, id, s, type.id, add]);
    used.add(s);
    left -= add;
  }
  return left === 0;
}

router.get('/', async (req, res) => {
  try {
    const list = await containers(req.user.uid);
    const kind = SIZE[req.query.kind] ? req.query.kind : 'character';
    const id = kind === 'character' ? Number(req.user.uid) : parseInt(req.query.id, 10);
    const acc = await access(kind, id, req.user.uid);
    if (!acc.view) return res.status(403).json({ error: 'forbidden' });
    return res.json({ containers: list, current: { kind, id, size: SIZE[kind], canTake: acc.take }, items: await items({ query }, kind, id) });
  } catch (e) {
    console.error('[inventory] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * POST /api/inventory/transfer
 * { from:{kind,id}, slot, quantity, to:{kind,id} | toPassport, toSlot? }
 * toSlot (перестановка внутри одного контейнера) — меняет ячейки местами.
 */
router.post('/transfer', async (req, res) => {
  const b = req.body || {};
  const from = b.from || {};
  if (!SIZE[from.kind]) return res.status(400).json({ error: 'invalid_from' });
  const fromId = from.kind === 'character' ? Number(req.user.uid) : parseInt(from.id, 10);
  const slot = parseInt(b.slot, 10);
  let qty = parseInt(b.quantity, 10);
  const client = await pool.connect();
  try {
    const fa = await access(from.kind, fromId, req.user.uid);
    if (!fa.take) return res.status(403).json({ error: 'cannot_take' });
    await client.query('BEGIN');
    const src = await client.query(
      `SELECT i.*, t.name, t.stackable, t.max_stack, t.tradable FROM inventory_items i JOIN item_types t ON t.id = i.item_type_id
       WHERE i.owner_kind = $1 AND i.owner_id = $2 AND i.slot = $3 FOR UPDATE OF i`,
      [from.kind, fromId, slot]
    );
    const it = src.rows[0];
    if (!it) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'empty_slot' }); }
    if (!Number.isInteger(qty) || qty < 1) qty = it.quantity;
    qty = Math.min(qty, it.quantity);

    // Перестановка внутри контейнера
    if (Number.isInteger(parseInt(b.toSlot, 10)) && !b.to && !b.toPassport) {
      const ts = parseInt(b.toSlot, 10);
      if (ts < 0 || ts >= SIZE[from.kind]) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'invalid_slot' }); }
      await client.query('UPDATE inventory_items SET slot = -1 WHERE owner_kind = $1 AND owner_id = $2 AND slot = $3', [from.kind, fromId, ts]);
      await client.query('UPDATE inventory_items SET slot = $4 WHERE owner_kind = $1 AND owner_id = $2 AND slot = $3', [from.kind, fromId, slot, ts]);
      await client.query('UPDATE inventory_items SET slot = $3 WHERE owner_kind = $1 AND owner_id = $2 AND slot = -1', [from.kind, fromId, slot]);
      await client.query('COMMIT');
      return res.json({ ok: true });
    }

    let toKind, toId;
    if (b.toPassport) {
      if (!it.tradable) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'not_tradable' }); }
      const p = await query(`SELECT persona_user_id FROM gov_applications WHERE passport_number = $1 AND status = 'approved' AND deleted_at IS NULL`, [parseInt(b.toPassport, 10)]);
      if (!p.rows.length || !p.rows[0].persona_user_id) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'passport_not_found' }); }
      toKind = 'character'; toId = Number(p.rows[0].persona_user_id);
    } else {
      const to = b.to || {};
      if (!SIZE[to.kind]) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'invalid_to' }); }
      toKind = to.kind; toId = to.kind === 'character' ? Number(req.user.uid) : parseInt(to.id, 10);
      const ta = await access(toKind, toId, req.user.uid);
      if (!ta.put) { await client.query('ROLLBACK'); return res.status(403).json({ error: 'cannot_put' }); }
    }
    if (toKind === from.kind && Number(toId) === Number(fromId)) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'same_container' }); }

    if (qty === it.quantity) await client.query('DELETE FROM inventory_items WHERE id = $1', [it.id]);
    else await client.query('UPDATE inventory_items SET quantity = quantity - $2 WHERE id = $1', [it.id, qty]);
    const ok = await putInto(client, toKind, toId, { id: it.item_type_id, stackable: it.stackable, max_stack: it.max_stack }, qty);
    if (!ok) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'no_space' }); }
    await client.query(
      `INSERT INTO inventory_log (actor_id, action, item_type_id, quantity, from_kind, from_id, to_kind, to_id) VALUES ($1, 'transfer', $2, $3, $4, $5, $6, $7)`,
      [req.user.uid, it.item_type_id, qty, from.kind, fromId, toKind, toId]
    );
    await client.query('COMMIT');
    if (toKind === 'character' && Number(toId) !== Number(req.user.uid)) {
      require('../phoneNotify').deliver({ userId: toId, category: 'system', app: 'inventory', title: 'Вам передали предмет', body: `${it.name} × ${qty}`, botText: `<b>Вам передали предмет</b>\n${it.name} × ${qty}` }).catch(() => {});
    }
    return res.json({ ok: true });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[inventory/transfer] error:', e);
    return res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

/** POST /api/inventory/drop { from:{kind,id}, slot, quantity } — выбросить */
router.post('/drop', async (req, res) => {
  const from = (req.body || {}).from || {};
  if (!SIZE[from.kind]) return res.status(400).json({ error: 'invalid_from' });
  const fromId = from.kind === 'character' ? Number(req.user.uid) : parseInt(from.id, 10);
  try {
    const fa = await access(from.kind, fromId, req.user.uid);
    if (!fa.take) return res.status(403).json({ error: 'cannot_take' });
    const slot = parseInt(req.body.slot, 10);
    const { rows } = await query('SELECT id, quantity, item_type_id FROM inventory_items WHERE owner_kind = $1 AND owner_id = $2 AND slot = $3', [from.kind, fromId, slot]);
    if (!rows.length) return res.status(404).json({ error: 'empty_slot' });
    const qty = Math.min(rows[0].quantity, Math.max(1, parseInt(req.body.quantity, 10) || rows[0].quantity));
    if (qty >= rows[0].quantity) await query('DELETE FROM inventory_items WHERE id = $1', [rows[0].id]);
    else await query('UPDATE inventory_items SET quantity = quantity - $2 WHERE id = $1', [rows[0].id, qty]);
    await query(`INSERT INTO inventory_log (actor_id, action, item_type_id, quantity, from_kind, from_id) VALUES ($1, 'drop', $2, $3, $4, $5)`, [req.user.uid, rows[0].item_type_id, qty, from.kind, fromId]);
    return res.json({ ok: true });
  } catch (e) {
    return res.status(500).json({ error: 'server_error' });
  }
});

module.exports = router;
module.exports.putInto = putInto;
module.exports.SIZE = SIZE;
