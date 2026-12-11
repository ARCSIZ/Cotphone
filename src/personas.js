/**
 * personas.js — персонажи как отдельные «телефоны».
 *
 * Аккаунт (users-ряд с настоящим tg_id) может иметь до 3 персонажей
 * (gov_applications.slot 1..3). У каждого ОДОБРЕННОГО персонажа есть
 * persona_user_id — users-ряд, от имени которого работают кошелёк,
 * Telegram/Instagram внутри телефона, уведомления, бизнесы и фракции.
 *
 *  - первый одобренный персонаж аккаунта получает сам аккаунт
 *    (persona_user_id = user_id) — все старые данные игрока остаются у него;
 *  - остальные получают «теневой» users-ряд (owner_user_id = аккаунт,
 *    tg_id = -id). Раз выданная персона за анкетой закрепляется навсегда,
 *    даже если анкету потом удалят (данные не «переезжают» к другому персонажу).
 *
 * Активный персонаж аккаунта — cotphone_accounts.active_application_id
 * (на строке аккаунта). Если не выбран — первый одобренный по слоту.
 */
const crypto = require('crypto');
const { pool, query } = require('./db/pool');

const PERSONA_START_USD = Number.isFinite(Number(process.env.PERSONA_START_USD))
  ? Math.max(0, Number(process.env.PERSONA_START_USD))
  : 4500;

/** Уже существующая persona_user_id анкеты либо создаёт её. Только для одобренных анкет. */
async function ensurePersona(applicationId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const appRes = await client.query(
      `SELECT id, user_id, full_name, status, persona_user_id FROM gov_applications WHERE id = $1`,
      [applicationId]
    );
    const app = appRes.rows[0];
    if (!app) { await client.query('ROLLBACK'); return null; }
    if (app.persona_user_id) { await client.query('COMMIT'); return Number(app.persona_user_id); }
    if (app.status !== 'approved') { await client.query('ROLLBACK'); return null; }

    // Сериализуем выдачу персон внутри одного аккаунта.
    await client.query('SELECT pg_advisory_xact_lock(918273, $1::int)', [Number(app.user_id) % 2147483647]);

    // Повторная проверка после блокировки (параллельный запрос мог уже создать).
    const again = await client.query('SELECT persona_user_id FROM gov_applications WHERE id = $1', [applicationId]);
    if (again.rows[0].persona_user_id) { await client.query('COMMIT'); return Number(again.rows[0].persona_user_id); }

    const accountId = Number(app.user_id);
    const usedAccount = await client.query(
      'SELECT 1 FROM gov_applications WHERE persona_user_id = $1 LIMIT 1', [accountId]
    );

    let personaId;
    if (!usedAccount.rows.length) {
      // Самый первый персонаж аккаунта — живёт на самом аккаунте.
      personaId = accountId;
    } else {
      const acc = (await client.query('SELECT tg_username FROM users WHERE id = $1', [accountId])).rows[0] || {};
      const idRes = await client.query(`SELECT nextval(pg_get_serial_sequence('users', 'id')) AS id`);
      personaId = Number(idRes.rows[0].id);
      const [first, ...rest] = String(app.full_name || '').split(' ');
      await client.query(
        `INSERT INTO users (id, tg_id, tg_first_name, tg_last_name, tg_username, owner_user_id, role)
         VALUES ($1, $2, $3, $4, $5, $6, 'user')`,
        [personaId, -personaId, first || null, rest.join(' ') || null, acc.tg_username || null, accountId]
      );
      await client.query(
        `INSERT INTO wallets (user_id, usd_balance) VALUES ($1, $2) ON CONFLICT (user_id) DO NOTHING`,
        [personaId, PERSONA_START_USD]
      );
      // Заготовка профиля Telegram-клона (онбординг спросит ник/юз сам) — как в routes/auth.js.
      for (let attempt = 0; attempt < 5; attempt++) {
        const handle = 'u' + crypto.randomBytes(5).toString('hex').slice(0, 9);
        try {
          await client.query('SAVEPOINT tgp');
          await client.query(
            `INSERT INTO tg_profiles (user_id, display_name, handle, onboarded) VALUES ($1, $2, $3, false)
             ON CONFLICT (user_id) DO NOTHING`,
            [personaId, app.full_name || 'Игрок', handle]
          );
          await client.query('RELEASE SAVEPOINT tgp');
          break;
        } catch (e) {
          await client.query('ROLLBACK TO SAVEPOINT tgp');
          if (e.code !== '23505') throw e;
        }
      }
    }

    await client.query('UPDATE gov_applications SET persona_user_id = $2 WHERE id = $1', [applicationId, personaId]);
    await client.query('COMMIT');
    invalidate(accountId);
    return personaId;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** Персоны для всех одобренных анкет без неё (по порядку слотов) — при старте сервера. */
async function backfill() {
  const { rows } = await query(
    `SELECT id FROM gov_applications
     WHERE status = 'approved' AND deleted_at IS NULL AND persona_user_id IS NULL
     ORDER BY user_id, slot, submitted_at`
  );
  for (const r of rows) {
    try { await ensurePersona(r.id); } catch (e) { console.error('[personas] backfill failed for app', r.id, e.message); }
  }
  if (rows.length) console.log(`[personas] backfilled ${rows.length} character(s)`);
}

// ── Активный персонаж аккаунта (с коротким кэшем) ─────────────────
const cache = new Map(); // accountId -> { at, value }
const TTL_MS = 5000;
function invalidate(accountId) { cache.delete(Number(accountId)); }

/**
 * Текущие персонажи аккаунта (последняя живая анкета в каждом слоте).
 * @returns {Promise<Array<{id, slot, fullName, status, personaUserId, passportNumber, photo}>>}
 */
async function listCharacters(accountId) {
  const { rows } = await query(
    `SELECT DISTINCT ON (slot) id, slot, full_name, status, persona_user_id, passport_number,
            form_data->>'photo' AS photo, deleted_at, reject_reason
     FROM gov_applications WHERE user_id = $1
     ORDER BY slot ASC, submitted_at DESC`,
    [accountId]
  );
  return rows
    .filter((a) => !a.deleted_at)
    .map((a) => ({
      id: Number(a.id),
      slot: a.slot,
      fullName: a.full_name,
      status: a.status,
      rejectReason: a.reject_reason || null,
      personaUserId: a.persona_user_id ? Number(a.persona_user_id) : null,
      passportNumber: a.passport_number,
      photo: /^\/api\/upload\/\d+\.(jpg|jpeg|png|webp|gif)$/.test(a.photo || '') ? a.photo : null,
    }));
}

/**
 * Активный персонаж аккаунта.
 * @returns {Promise<{character: object|null, personaUserId: number|null, locked: string|null}>}
 *   locked: null — телефон доступен; 'pending' | 'rejected' — анкета активного
 *   персонажа не одобрена; 'no_character' — у аккаунта нет ни одного персонажа.
 */
async function resolveActive(accountId) {
  accountId = Number(accountId);
  const hit = cache.get(accountId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;

  const [chars, accRes] = await Promise.all([
    listCharacters(accountId),
    query('SELECT active_application_id FROM cotphone_accounts WHERE user_id = $1', [accountId]),
  ]);
  const wanted = accRes.rows[0] && accRes.rows[0].active_application_id;
  let character = chars.find((c) => c.id === Number(wanted)) || null;
  if (!character) character = chars.find((c) => c.status === 'approved') || chars[0] || null;

  let value;
  if (!character) {
    value = { character: null, personaUserId: null, locked: 'no_character' };
  } else if (character.status !== 'approved') {
    value = { character, personaUserId: null, locked: character.status };
  } else {
    let pid = character.personaUserId;
    if (!pid) pid = await ensurePersona(character.id);
    value = { character: Object.assign({}, character, { personaUserId: pid }), personaUserId: pid, locked: pid ? null : 'pending' };
  }
  cache.set(accountId, { at: Date.now(), value });
  return value;
}

/** Аккаунт-владелец для любого users.id (персоны или самого аккаунта). */
async function accountOf(userId) {
  const { rows } = await query('SELECT COALESCE(owner_user_id, id) AS acc FROM users WHERE id = $1', [userId]);
  return rows[0] ? Number(rows[0].acc) : null;
}

module.exports = { ensurePersona, backfill, resolveActive, listCharacters, accountOf, invalidate, PERSONA_START_USD };
