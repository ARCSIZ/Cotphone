const { Pool, types } = require('pg');
const fs = require('fs');
const path = require('path');

// pg по умолчанию возвращает BIGINT/BIGSERIAL (OID 20) как строку, а не число —
// это защита от потери точности за пределами Number.MAX_SAFE_INTEGER. Но все id
// в этой БД (BIGSERIAL PRIMARY KEY) в реальности далеко не приближаются к этой
// границе, а строковые id ломают сравнения на фронте (например, "5" !== 5 при
// поиске пользователя по id после parseInt) — фронт тихо не находит совпадение
// и ничего не происходит по клику. Приводим BIGINT к обычному числу глобально,
// чтобы такого разъезжания типов не было ни в одном роуте.
types.setTypeParser(20, (val) => (val === null ? null : parseInt(val, 10)));

// Supabase: шифрование включается через sslmode=require в DATABASE_URL.
// Для проверки сертификата можно отдельно передать DATABASE_CA.
// Если DATABASE_CA не задан, а база на Supabase — берём встроенный в репозиторий
// корневой сертификат Supabase (src/db/ca.pem, он публичный и общий для всех
// проектов Supabase). Так достаточно задать один секрет DATABASE_URL.
function loadCa() {
  if (process.env.DATABASE_CA) return process.env.DATABASE_CA.replace(/\\n/g, '\n');
  if (/supabase\.(com|co)/.test(process.env.DATABASE_URL || '')) {
    try {
      return fs.readFileSync(path.join(__dirname, 'ca.pem'), 'utf8');
    } catch (e) {
      console.warn('[db] bundled ca.pem not found:', e.message);
    }
  }
  return null;
}

// pg-connection-string читает ?sslmode=... из DATABASE_URL и ПЕРЕЗАПИСЫВАЕТ наш
// объект ssl — из-за этого сертификат из ca.pem игнорировался и падало
// "self-signed certificate in certificate chain". Вырезаем sslmode из строки
// подключения, а режим SSL задаём сами ниже.
function stripSslMode(cs) {
  return cs
    .replace(/([?&])sslmode=[^&]*&/, '$1')
    .replace(/[?&]sslmode=[^&]*$/, '');
}

const rawUrl = process.env.DATABASE_URL || '';
const ca = loadCa();

let ssl = false;
if (ca) {
  // Полная проверка сертификата по нашему CA.
  ssl = { ca, rejectUnauthorized: true };
} else if (rawUrl.includes('render.com') || process.env.PGSSL === 'true' || /[?&]sslmode=require/.test(rawUrl)) {
  // Фоллбэк (как раньше): Render Postgres — self-signed на внутреннем пути,
  // поэтому rejectUnauthorized: false.
  ssl = { rejectUnauthorized: false };
}

const pool = new Pool({
  connectionString: stripSslMode(rawUrl),
  ssl,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

pool.on('error', (err) => {
  // Ошибки на неиспользуемых (idle) соединениях не должны валить процесс
  console.error('[db] unexpected pool error:', err.message);
});

async function query(text, params) {
  return pool.query(text, params);
}

async function initSchema() {
  const schemaPath = path.join(__dirname, 'schema.sql');
  const sql = fs.readFileSync(schemaPath, 'utf8');

  // Run the whole SQL script in one transaction so startup cannot use a partial schema.
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(sql);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  console.log('[db] schema ensured');
}

module.exports = { pool, query, initSchema };
