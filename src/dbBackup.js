/**
 * dbBackup.js — полный бэкап всей БД в один JSON-файл и отправка его
 * тех-админу (ADMIN_TG_ID) в личку через Telegram-бота.
 *
 * Что делает:
 * 1. Спрашивает у Postgres список ВСЕХ пользовательских таблиц (через
 *    information_schema) — не хардкодим список руками, чтобы при добавлении
 *    новой таблицы в schema.sql бэкап подхватил её автоматически.
 * 2. Выгружает содержимое каждой таблицы целиком (SELECT *).
 * 3. bytea-колонки (uploads.data — файлы/фото пользователей)
 *    кодируются в base64 внутри JSON, чтобы их тоже можно было сохранить —
 *    по прямому запросу это должно быть ВКЛЮЧЕНО в бэкап, а не пропущено.
 * 4. Собирает всё в один JSON-файл, отправляет через Telegram Bot API
 *    (sendDocument) в личку ADMIN_TG_ID.
 *
 * Ограничение Telegram Bot API: файлы через обычный sendDocument (не через
 * локальный Bot API сервер) ограничены 50MB. Если бэкап оказался больше —
 * НЕ обрезаем и не портим данные, а режем итоговый JSON-буфер на части по
 * ~49MB и отправляем их админу последовательно отдельными документами
 * (db-backup-<ts>.json.part001, .part002, …). Части — это просто сырые
 * байтовые куски одного и того же файла (не отдельные валидные JSON), их
 * нужно склеить по порядку (например `cat *.part* > backup.json`), чтобы
 * получить исходный файл обратно.
 */

const { pool } = require('./db/pool');

const BOT_TOKEN = process.env.BOT_TOKEN;
const ADMIN_TG_ID = process.env.ADMIN_TG_ID;
const API_URL = BOT_TOKEN ? `https://api.telegram.org/bot${BOT_TOKEN}` : null;

// Оставляем запас от жёсткого лимита Telegram в 50MB (52428800 байт) —
// сама сериализация в multipart/form-data добавляет немного оверхеда.
const TELEGRAM_MAX_FILE_BYTES = 49 * 1024 * 1024;

/** Список имён таблиц пользовательской схемы (без служебных таблиц Postgres). */
async function listTables() {
  const { rows } = await pool.query(`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    ORDER BY table_name
  `);
  return rows.map((r) => r.table_name);
}

/**
 * Выгружает все строки одной таблицы. Buffer-значения (bytea-колонки, как
 * uploads.data) конвертируются в base64 прямо на месте — JSON.stringify не
 * умеет сериализовать Buffer в компактном виде сам по себе.
 */
async function dumpTable(tableName) {
  // Идентификатор таблицы приходит из information_schema (сама БД), а не от
  // пользователя ввода — безопасно подставлять напрямую в SQL здесь.
  const { rows } = await pool.query(`SELECT * FROM "${tableName}"`);
  return rows.map((row) => {
    const out = {};
    for (const [key, value] of Object.entries(row)) {
      if (Buffer.isBuffer(value)) {
        out[key] = { __bytea_base64__: value.toString('base64') };
      } else {
        out[key] = value;
      }
    }
    return out;
  });
}

/** Собирает бэкап всех таблиц в один объект { meta, tables: { name: [...rows] } }. */
async function buildFullBackup() {
  const tableNames = await listTables();
  const tables = {};
  for (const name of tableNames) {
    tables[name] = await dumpTable(name);
  }
  return {
    meta: {
      generatedAt: new Date().toISOString(),
      tableCount: tableNames.length,
      tables: tableNames,
    },
    tables,
  };
}

/** Отправляет документ (Buffer) в личку через Telegram Bot API sendDocument. */
async function sendDocumentToAdmin(buffer, filename, caption) {
  if (!API_URL) {
    console.warn('[dbBackup] BOT_TOKEN not set — skipping backup send');
    return;
  }
  if (!ADMIN_TG_ID) {
    console.warn('[dbBackup] ADMIN_TG_ID not set — skipping backup send');
    return;
  }

  const form = new FormData();
  form.append('chat_id', ADMIN_TG_ID);
  if (caption) form.append('caption', caption);
  form.append('document', new Blob([buffer], { type: 'application/json' }), filename);

  try {
    const res = await fetch(`${API_URL}/sendDocument`, { method: 'POST', body: form });
    const data = await res.json();
    if (!data.ok) {
      // 403 = админ не писал боту (/start) — без этого Telegram не разрешает
      // боту первым начинать личку, это ограничение платформы, не наша ошибка.
      console.error('[dbBackup] sendDocument failed:', data.description);
    } else {
      console.log('[dbBackup] backup sent to admin successfully');
    }
  } catch (e) {
    console.error('[dbBackup] sendDocument request error:', e.message);
  }
}

/**
 * Режет буфер на части размером не больше `chunkBytes` каждая.
 * Возвращает массив Buffer-ов (последний может быть меньше остальных).
 */
function splitBufferIntoChunks(buffer, chunkBytes) {
  const chunks = [];
  for (let offset = 0; offset < buffer.length; offset += chunkBytes) {
    chunks.push(buffer.subarray(offset, offset + chunkBytes));
  }
  return chunks;
}

/**
 * Отправляет большой бэкап частями: режет буфер на куски ≤ TELEGRAM_MAX_FILE_BYTES
 * и шлёт их админу по очереди отдельными документами, с номером части в имени
 * файла и в подписи. Перед частями отправляет текстовое сообщение-анонс.
 */
async function sendBackupInParts(buffer, baseFilename, sizeMb, tableCount) {
  const chunks = splitBufferIntoChunks(buffer, TELEGRAM_MAX_FILE_BYTES);

  await sendTextToAdmin(
    `🗄 <b>Автобэкап БД (частями)</b>\n` +
    `Дата: ${new Date().toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })}\n` +
    `Таблиц: ${tableCount}\n` +
    `Общий размер: <b>${sizeMb}MB</b>\n` +
    `Файл превышает лимит Telegram (50MB), поэтому будет отправлен ${chunks.length} частями подряд.\n\n` +
    `Чтобы восстановить файл — скачай все части по порядку и склей их, например:\n` +
    `<code>cat ${baseFilename}.part* &gt; ${baseFilename}</code>`
  );

  for (let i = 0; i < chunks.length; i++) {
    const partNum = String(i + 1).padStart(3, '0');
    const partFilename = `${baseFilename}.part${partNum}`;
    const partCaption = `Часть ${i + 1}/${chunks.length} — ${partFilename}`;
    console.log(`[dbBackup] sending part ${i + 1}/${chunks.length} (${(chunks[i].length / (1024 * 1024)).toFixed(2)}MB)…`);
    await sendDocumentToAdmin(Buffer.from(chunks[i]), partFilename, partCaption);
  }

  await sendTextToAdmin(
    `✅ Все ${chunks.length} частей автобэкапа отправлены.`
  );
}

/** Отправляет короткое текстовое сообщение админу (для предупреждений об ошибке/размере). */
async function sendTextToAdmin(text) {
  if (!API_URL || !ADMIN_TG_ID) return;
  try {
    await fetch(`${API_URL}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: ADMIN_TG_ID, text, parse_mode: 'HTML' }),
    });
  } catch (e) {
    console.error('[dbBackup] sendMessage error:', e.message);
  }
}

/** Формирует бэкап и отправляет его (или предупреждение о размере) админу. */
async function runBackupAndSend() {
  console.log('[dbBackup] starting full DB backup…');
  try {
    const backup = await buildFullBackup();
    const json = JSON.stringify(backup);
    const buffer = Buffer.from(json, 'utf8');
    const sizeMb = (buffer.length / (1024 * 1024)).toFixed(2);
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `db-backup-${timestamp}.json`;

    console.log(`[dbBackup] backup built: ${sizeMb}MB, ${backup.meta.tableCount} tables`);

    if (buffer.length > TELEGRAM_MAX_FILE_BYTES) {
      await sendBackupInParts(buffer, filename, sizeMb, backup.meta.tableCount);
      return;
    }

    const caption =
      `🗄 <b>Автобэкап БД</b>\n` +
      `Дата: ${new Date().toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })}\n` +
      `Таблиц: ${backup.meta.tableCount}\n` +
      `Размер: ${sizeMb}MB`;

    await sendDocumentToAdmin(buffer, filename, caption);
  } catch (e) {
    console.error('[dbBackup] backup generation failed:', e.message);
    await sendTextToAdmin(
      `❌ <b>Автобэкап БД не удался</b>\n\nОшибка: <code>${escapeHtml(e.message)}</code>`
    );
  }
}

function escapeHtml(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const BACKUP_INTERVAL_MS = 6 * 60 * 60 * 1000; // каждые 6 часов
let backupTimer = null;

/**
 * Запускает автобэкап: один раз сразу при вызове (например, при старте
 * сервера) и затем повторно каждые 6 часов, пока процесс жив.
 */
function startDbBackupTimer() {
  if (process.env.ENABLE_TELEGRAM_DB_BACKUP !== 'true') {
    console.log('[dbBackup] disabled; set ENABLE_TELEGRAM_DB_BACKUP=true to enable');
    return;
  }
  if (backupTimer) return;
  // Первый бэкап — сразу при старте (не ждём первые 6 часов вхолостую).
  runBackupAndSend();
  backupTimer = setInterval(runBackupAndSend, BACKUP_INTERVAL_MS);
  console.log('[dbBackup] scheduled every 6 hours');
}

module.exports = { startDbBackupTimer, runBackupAndSend, buildFullBackup };
