const { requireRank } = require('../roles');
/**
 * Промокоды — фразы вроде «PROMO2027», которые выпускает админка.
 *
 * Игрок:  POST /api/promo/redeem { code }  (телефон: Настройки → Промокод; бот: /promo КОД)
 * Админы: GET/POST /api/promo/admin, PATCH /api/promo/admin/:id, GET /api/promo/admin/:id/redemptions,
 *         POST /api/promo/admin/redemptions/:id/revoke
 *
 * Правила и защита:
 *  - одна активация на АККАУНТ (не на персонажа), награда — в кошелёк активного персонажа;
 *  - строка кода блокируется (FOR UPDATE), уникальный индекс (code_id, account_id) — даже
 *    параллельные запросы дают одну награду; при ошибке откатывается всё;
 *  - перебор: 10 попыток в минуту, после 20 неверных подряд — блок на час и сигнал в лог;
 *    ответ на любой несуществующий/выключенный/истёкший код одинаковый (`promo_invalid`);
 *  - сумма награды берётся только из базы, клиент шлёт лишь текст кода;
 *  - потолок награды на код (PROMO_MAX_USD / PROMO_MAX_STARS), выше — только тех-админ.
 */
const express = require('express');
const { pool, query } = require('../db/pool');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const personas = require('../personas');
const { deliver } = require('../phoneNotify');

const router = express.Router();
const MAX_USD = Number(process.env.PROMO_MAX_USD) || 100000;
const MAX_STARS = Number(process.env.PROMO_MAX_STARS) || 10000;
const CODE_RE = /^[A-Za-z0-9А-Яа-яЁё_-]{3,32}$/;

const normalize = (c) => String(c || '').trim().toUpperCase();

// ── Защита от перебора (в памяти процесса; один инстанс на Fly) ──
const attempts = new Map(); // accountId -> { windowStart, count, fails, blockedUntil }
function checkAttempt(accountId) {
  const now = Date.now();
  let a = attempts.get(accountId);
  if (!a) { a = { windowStart: now, count: 0, fails: 0, blockedUntil: 0 }; attempts.set(accountId, a); }
  if (a.blockedUntil > now) return { ok: false, error: 'promo_blocked', retryAfterSec: Math.ceil((a.blockedUntil - now) / 1000) };
  if (now - a.windowStart > 60000) { a.windowStart = now; a.count = 0; }
  a.count++;
  if (a.count > 10) return { ok: false, error: 'too_many_requests', retryAfterSec: Math.ceil((a.windowStart + 60000 - now) / 1000) };
  return { ok: true, a };
}
function registerFail(accountId) {
  const a = attempts.get(accountId);
  if (!a) return;
  a.fails++;
  if (a.fails >= 20) {
    a.blockedUntil = Date.now() + 3600 * 1000;
    a.fails = 0;
    query(`INSERT INTO admin_action_log (actor_id, target_id, action, details) VALUES ($1, $1, 'promo_bruteforce_block', $2)`,
      [accountId, JSON.stringify({ blockedForMin: 60 })]).catch(() => {});
  }
}
setInterval(() => {
  const now = Date.now();
  for (const [k, a] of attempts) if (now - a.windowStart > 3600 * 1000 && a.blockedUntil < now) attempts.delete(k);
}, 10 * 60 * 1000).unref();

/**
 * Активация промокода. Общая для телефона и бота.
 * @returns {Promise<{ok:true, rewardUsd, rewardStars, code}|{ok:false, status, error, retryAfterSec?}>}
 */
async function redeem(accountId, rawCode) {
  const gate = checkAttempt(accountId);
  if (!gate.ok) return { ok: false, status: 429, error: gate.error, retryAfterSec: gate.retryAfterSec };
  const code = normalize(rawCode);
  if (!CODE_RE.test(code)) { registerFail(accountId); return { ok: false, status: 400, error: 'promo_invalid' }; }

  const active = await personas.resolveActive(accountId);
  if (!active.personaUserId) return { ok: false, status: 403, error: 'character_locked' };
  const personaId = active.personaUserId;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT * FROM promo_codes WHERE code = $1 FOR UPDATE`, [code]
    );
    const p = rows[0];
    const now = new Date();
    const invalid = !p || !p.active || (p.starts_at && new Date(p.starts_at) > now) ||
      (p.expires_at && new Date(p.expires_at) <= now);
    if (invalid) {
      await client.query('ROLLBACK');
      registerFail(accountId);
      return { ok: false, status: 404, error: 'promo_invalid' };
    }
    if (p.max_uses != null && p.used_count >= p.max_uses) {
      await client.query('ROLLBACK');
      return { ok: false, status: 409, error: 'promo_exhausted' };
    }
    const used = await client.query('SELECT 1 FROM promo_redemptions WHERE code_id = $1 AND account_id = $2', [p.id, accountId]);
    if (used.rows.length) {
      await client.query('ROLLBACK');
      return { ok: false, status: 409, error: 'promo_already_used' };
    }
    if (p.min_account_age_days > 0) {
      const age = await client.query(`SELECT created_at FROM users WHERE id = $1`, [accountId]);
      const created = age.rows[0] && new Date(age.rows[0].created_at);
      if (!created || (Date.now() - created.getTime()) < p.min_account_age_days * 86400000) {
        await client.query('ROLLBACK');
        return { ok: false, status: 403, error: 'promo_account_too_new', days: p.min_account_age_days };
      }
    }

    const usd = Number(p.reward_usd) || 0;
    const stars = Number(p.reward_stars) || 0;
    await client.query(
      `INSERT INTO wallets (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`, [personaId]
    );
    await client.query(
      `UPDATE wallets SET usd_balance = usd_balance + $2, stars_balance = stars_balance + $3 WHERE user_id = $1`,
      [personaId, usd, stars]
    );
    if (usd > 0) {
      await client.query(
        `INSERT INTO wallet_transactions (user_id, kind, asset, amount, note) VALUES ($1, 'promo', 'USD', $2, $3)`,
        [personaId, usd, 'Промокод ' + p.code]
      );
    }
    await client.query(
      `INSERT INTO promo_redemptions (code_id, account_id, persona_user_id, reward_usd, reward_stars) VALUES ($1, $2, $3, $4, $5)`,
      [p.id, accountId, personaId, usd, stars]
    );
    await client.query('UPDATE promo_codes SET used_count = used_count + 1 WHERE id = $1', [p.id]);
    await client.query('COMMIT');

    const a = attempts.get(accountId); if (a) a.fails = 0;
    const parts = [usd > 0 ? '$' + usd.toLocaleString('en-US') : null, stars > 0 ? stars + ' звёзд' : null].filter(Boolean).join(' и ');
    deliver({
      userId: personaId, category: 'money', app: 'wallet',
      title: 'Промокод активирован', body: `${p.code}: +${parts || 'награда'}`,
      botText: `<b>Промокод активирован</b>\n${p.code}: +${parts || 'награда'}`,
    }).catch(() => {});
    return { ok: true, code: p.code, rewardUsd: usd, rewardStars: stars };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    if (e.code === '23505') return { ok: false, status: 409, error: 'promo_already_used' };
    throw e;
  } finally {
    client.release();
  }
}

router.post('/redeem', requireAuth, async (req, res) => {
  try {
    const r = await redeem(req.user.accountId || req.user.uid, req.body && req.body.code);
    if (!r.ok) return res.status(r.status).json({ error: r.error, retryAfterSec: r.retryAfterSec, days: r.days });
    return res.json(r);
  } catch (e) {
    console.error('[promo/redeem] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ── Админка ────────────────────────────────────────────────────
const admin = express.Router();
admin.use(requireAuth, requireAdmin, requireRank('economy'));
const isTech = (req) => req.user.role === 'tech_admin';

async function logAction(actorId, action, details) {
  await query(`INSERT INTO admin_action_log (actor_id, target_id, action, details) VALUES ($1, NULL, $2, $3)`,
    [actorId, action, JSON.stringify(details)]).catch(() => {});
}

admin.get('/', async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT p.*, u.tg_username AS created_by_username FROM promo_codes p
       LEFT JOIN users u ON u.id = p.created_by ORDER BY p.created_at DESC LIMIT 200`
    );
    return res.json({ promos: rows, limits: { maxUsd: MAX_USD, maxStars: MAX_STARS } });
  } catch (e) {
    console.error('[promo/admin list] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

admin.post('/', async (req, res) => {
  const b = req.body || {};
  const code = normalize(b.code);
  if (!CODE_RE.test(code)) return res.status(400).json({ error: 'invalid_code' });
  const usd = Math.round((Number(b.rewardUsd) || 0) * 100) / 100;
  const stars = Math.floor(Number(b.rewardStars) || 0);
  if (usd < 0 || stars < 0 || (usd === 0 && stars === 0)) return res.status(400).json({ error: 'invalid_reward' });
  if (!isTech(req) && (usd > MAX_USD || stars > MAX_STARS)) return res.status(403).json({ error: 'reward_over_limit', maxUsd: MAX_USD, maxStars: MAX_STARS });
  const maxUses = b.maxUses == null || b.maxUses === '' ? null : Math.max(1, Math.floor(Number(b.maxUses)));
  if (maxUses !== null && !Number.isFinite(maxUses)) return res.status(400).json({ error: 'invalid_max_uses' });
  const expiresAt = b.expiresAt ? new Date(b.expiresAt) : null;
  if (expiresAt && (isNaN(expiresAt) || expiresAt <= new Date())) return res.status(400).json({ error: 'invalid_expires' });
  const startsAt = b.startsAt ? new Date(b.startsAt) : null;
  if (startsAt && isNaN(startsAt)) return res.status(400).json({ error: 'invalid_starts' });
  const minAge = Math.max(0, Math.min(365, Math.floor(Number(b.minAccountAgeDays) || 0)));
  try {
    const { rows } = await query(
      `INSERT INTO promo_codes (code, reward_usd, reward_stars, max_uses, starts_at, expires_at, min_account_age_days, created_by)
       VALUES ($1, $2, $3, $4, COALESCE($5, now()), $6, $7, $8) RETURNING *`,
      [code, usd, stars, maxUses, startsAt, expiresAt, minAge, req.user.uid]
    );
    await logAction(req.user.uid, 'promo_create', { code, usd, stars, maxUses, expiresAt, minAge });
    return res.status(201).json({ promo: rows[0] });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'code_taken' });
    console.error('[promo/admin create] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

admin.patch('/:id(\\d+)', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const b = req.body || {};
  try {
    if (typeof b.active === 'boolean') {
      const { rows } = await query('UPDATE promo_codes SET active = $2 WHERE id = $1 RETURNING *', [id, b.active]);
      if (!rows.length) return res.status(404).json({ error: 'not_found' });
      await logAction(req.user.uid, b.active ? 'promo_enable' : 'promo_disable', { id, code: rows[0].code });
      return res.json({ promo: rows[0] });
    }
    return res.status(400).json({ error: 'nothing_to_update' });
  } catch (e) {
    console.error('[promo/admin patch] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

admin.get('/:id(\\d+)/redemptions', async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT r.id, r.created_at, r.reward_usd, r.reward_stars, r.revoked_at,
              a.tg_username, g.full_name AS character_name
       FROM promo_redemptions r
       JOIN users a ON a.id = r.account_id
       LEFT JOIN gov_applications g ON g.persona_user_id = r.persona_user_id
       WHERE r.code_id = $1 ORDER BY r.created_at DESC LIMIT 500`,
      [parseInt(req.params.id, 10)]
    );
    return res.json({ redemptions: rows });
  } catch (e) {
    console.error('[promo/admin redemptions] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** Отменить активацию: забрать награду обратно (сколько осталось на балансе, не уходя в минус). */
admin.post('/redemptions/:id(\\d+)/revoke', async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query('SELECT * FROM promo_redemptions WHERE id = $1 FOR UPDATE', [parseInt(req.params.id, 10)]);
    const r = rows[0];
    if (!r) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'not_found' }); }
    if (r.revoked_at) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'already_revoked' }); }
    const w = await client.query('SELECT usd_balance, stars_balance FROM wallets WHERE user_id = $1 FOR UPDATE', [r.persona_user_id]);
    const bal = w.rows[0] || { usd_balance: 0, stars_balance: 0 };
    const takeUsd = Math.min(Number(r.reward_usd), Number(bal.usd_balance));
    const takeStars = Math.min(Number(r.reward_stars), Number(bal.stars_balance));
    await client.query('UPDATE wallets SET usd_balance = usd_balance - $2, stars_balance = stars_balance - $3 WHERE user_id = $1',
      [r.persona_user_id, takeUsd, takeStars]);
    if (takeUsd > 0) {
      await client.query(`INSERT INTO wallet_transactions (user_id, kind, asset, amount, note) VALUES ($1, 'admin_adjust', 'USD', $2, 'Отмена промокода')`,
        [r.persona_user_id, -takeUsd]);
    }
    await client.query('UPDATE promo_redemptions SET revoked_at = now(), revoked_by = $2 WHERE id = $1', [r.id, req.user.uid]);
    await client.query('COMMIT');
    await logAction(req.user.uid, 'promo_revoke', { redemptionId: r.id, takeUsd, takeStars });
    return res.json({ ok: true, takeUsd, takeStars });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[promo/admin revoke] error:', e);
    return res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

router.use('/admin', admin);
module.exports = router;
module.exports.redeem = redeem;
