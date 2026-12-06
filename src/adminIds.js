/**
 * Главный админ (роль tech_admin) — задаётся ТОЛЬКО переменной окружения
 * ADMIN_TG_ID (Telegram ID; можно несколько через запятую).
 *
 * Раньше:
 *  - значение сравнивалось с Telegram ID побайтово — если секрет на хостинге
 *    случайно сохранили с кавычками ("8376083253") или пробелом/переводом
 *    строки, совпадения не было никогда, и роль молча не выдавалась;
 *  - без переменной главным админом становился жёстко прошитый ID автора;
 *  - при смене ADMIN_TG_ID старый главный админ навсегда оставался с ролью
 *    tech_admin в базе (код никогда её не снимал).
 */
const { query } = require('./db/pool');

function parseAdminIds(raw) {
  return String(raw || '')
    .split(/[,;\s]+/)
    .map((s) => s.replace(/['"`]/g, '').trim())
    .filter((s) => /^\d+$/.test(s));
}

const TECH_ADMIN_TG_IDS = parseAdminIds(process.env.ADMIN_TG_ID);

function isTechAdminTgId(tgId) {
  return TECH_ADMIN_TG_IDS.includes(String(tgId).trim());
}

/**
 * Приводит роли в БД в соответствие с ADMIN_TG_ID при старте сервера:
 *  - у всех, чей tg_id НЕ в списке, роль tech_admin снимается;
 *  - тем, кто в списке и уже есть в базе, роль выдаётся сразу (не дожидаясь
 *    их следующего входа).
 * role_locked (анти-массовый-снос защита) уважается: такой пользователь
 * роль не получает, в лог пишется SQL для ручной разблокировки.
 * Если ADMIN_TG_ID не задан — ничего не трогаем (чтобы опечатка в конфиге не
 * разжаловала всех разом), только предупреждаем.
 */
async function syncTechAdmins() {
  if (TECH_ADMIN_TG_IDS.length === 0) {
    console.warn('[admin] ADMIN_TG_ID is not set or invalid — no main admin (tech_admin) will be granted. Raw value:', JSON.stringify(process.env.ADMIN_TG_ID || ''));
    return;
  }
  console.log('[admin] main admin (tech_admin) Telegram ID(s):', TECH_ADMIN_TG_IDS.join(', '));

  const demoted = await query(
    `UPDATE users SET role = 'user', is_admin = FALSE
     WHERE role = 'tech_admin' AND NOT (tg_id::text = ANY($1::text[]))
     RETURNING tg_id`,
    [TECH_ADMIN_TG_IDS]
  );
  if (demoted.rows.length) {
    console.log('[admin] removed tech_admin from:', demoted.rows.map((r) => r.tg_id).join(', '));
  }

  const promoted = await query(
    `UPDATE users SET role = 'tech_admin', is_admin = TRUE
     WHERE tg_id::text = ANY($1::text[]) AND role_locked IS NOT TRUE AND role <> 'tech_admin'
     RETURNING tg_id`,
    [TECH_ADMIN_TG_IDS]
  );
  if (promoted.rows.length) {
    console.log('[admin] granted tech_admin to:', promoted.rows.map((r) => r.tg_id).join(', '));
  }

  const locked = await query(
    `SELECT tg_id FROM users WHERE tg_id::text = ANY($1::text[]) AND role_locked IS TRUE`,
    [TECH_ADMIN_TG_IDS]
  );
  for (const r of locked.rows) {
    console.warn(
      `[admin] tg_id ${r.tg_id} is in ADMIN_TG_ID but role_locked=TRUE (anti-mass-delete safeguard) — role NOT granted. ` +
      `Unlock manually in the DB: UPDATE users SET role_locked = FALSE WHERE tg_id = '${r.tg_id}';`
    );
  }
}

module.exports = { TECH_ADMIN_TG_IDS, isTechAdminTgId, syncTechAdmins, parseAdminIds };
