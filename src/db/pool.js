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

// CA-сертификат Postgres (self-signed "Project CA"). Берём из переменной окружения
// DATABASE_CA (PEM целиком, \n можно писать как есть или как литерал "\\n"),
// а если её нет — из файла src/db/ca.pem рядом с этим модулем.
function loadCa() {
  if (process.env.DATABASE_CA) {
    return process.env.DATABASE_CA.replace(/\\n/g, '\n');
  }
  const caPath = path.join(__dirname, 'ca.pem');
  if (fs.existsSync(caPath)) {
    return fs.readFileSync(caPath, 'utf8');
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

  // Раньше весь файл выполнялся одним pool.query(sql) — если один statement
  // посередине падал (как было с CREATE INDEX на ещё не добавленной колонке),
  // все последующие ALTER/CREATE после него молча не выполнялись, причём
  // это повторялось при каждом рестарте сервера. Разбиваем на отдельные
  // statement'ы и выполняем по одному, чтобы одна проблемная миграция
  // не блокировала остальные.
  const statements = sql
    .split(/;\s*(?:\n|$)/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const statement of statements) {
    try {
      await pool.query(statement);
    } catch (e) {
      console.error('[db] schema statement failed:', e.message, '\n  statement:', statement.slice(0, 120).replace(/\n/g, ' '));
      // Продолжаем со следующими statement'ами вместо обрыва всей миграции —
      // одна неудачная строка не должна блокировать остальные таблицы/индексы/колонки.
    }
  }
  console.log('[db] schema ensured');
}

module.exports = { pool, query, initSchema };
