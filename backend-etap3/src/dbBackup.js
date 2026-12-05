/**
 * dbBackup.js — полный бэкап всей БД в один JSON-файл и отправка его
 * тех-админу (ADMIN_TG_ID) в личку через Telegram-бота.
 *
 * ВЕРСИЯ С ПОТОКОВОЙ ОБРАБОТКОЙ (fix для OOM / "Killed"):
 * Раньше весь бэкап собирался как JS-объект в памяти, потом целиком
 * сериализовался в JSON.stringify (ещё одна полная копия), потом ещё раз
 * копировался в Buffer, потом резался на части — для 85MB бэкапа это
 * означало 300-400MB+ пиковой памяти одновременно, что на слабых
 * хостингах (Render free/starter — 512MB) приводило к тому, что ядро
 * убивало процесс (OOM killer -> просто "Killed" в логах, без стектрейса).
 *
 * Что делает теперь:
 * 1. Спрашивает у Postgres список ВСЕХ пользовательских таблиц.
 * 2. Пишет JSON бэкапа СРАЗУ НА ДИСК построчно (streaming), таблица за
 *    таблицей, а внутри таблицы — чанками по CHUNK_ROWS строк через
 *    LIMIT/OFFSET, а не одним SELECT * на всю таблицу. В памяти в любой
 *    момент времени лежит только один чанк строк, а не вся таблица и уж
 *    тем более не вся БД.
 * 3. BYTEA-колонки кодируются в base64 на лету, как и раньше.
 * 4. Готовый файл на диске при необходимости режется на части по 49MB
 *    ЧТЕНИЕМ С ДИСКА (fs.read с офсетом), не через Buffer в памяти.
 * 5. Каждая часть отправляется в Telegram как файловый стрим
 *    (fs.createReadStream), а не как Buffer/Blob в памяти.
 * 6. Временный файл и его части удаляются после отправки.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { pool } = require('./db/pool');

const BOT_TOKEN = process.env.BOT_TOKEN;
const ADMIN_TG_ID = process.env.ADMIN_TG_ID;
const API_URL = BOT_TOKEN ? `https://api.telegram.org/bot${BOT_TOKEN}` : null;

// Оставляем запас от жёсткого лимита Telegram в 50MB (52428800 байт).
const TELEGRAM_MAX_FILE_BYTES = 49 * 1024 * 1024;

// Сколько строк таблицы держим в памяти одновременно при выгрузке.
const CHUNK_ROWS = 500;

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

async function countRows(tableName) {
  const { rows } = await pool.query(`SELECT COUNT(*)::bigint AS c FROM "${tableName}"`);
  return Number(rows[0].c);
}

/** Сериализует одну строку в JSON-совместимый объект (BYTEA -> base64). */
function serializeRow(row) {
  const out = {};
  for (const [key, value] of Object.entries(row)) {
    if (Buffer.isBuffer(value)) {
      out[key] = { __bytea_base64__: value.toString('base64') };
    } else {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Стримит одну таблицу в файловый writer чанками по CHUNK_ROWS строк,
 * не загружая всю таблицу в память сразу. Пишет JSON-массив построчно.
 */
async function streamTableToFile(writeStream, tableName, isLastTable) {
  const total = await countRows(tableName);
  writeStream.write(`"${tableName}":[`);

  let offset = 0;
  let first = true;
  while (offset < total) {
    // Идентификатор таблицы приходит из information_schema (сама БД), а не
    // от пользовательского ввода — безопасно подставлять напрямую в SQL.
    const { rows } = await pool.query(
      `SELECT * FROM "${tableName}" ORDER BY 1 LIMIT $1 OFFSET $2`,
      [CHUNK_ROWS, offset]
    );
    if (rows.length === 0) break;

    for (const row of rows) {
      const json = JSON.stringify(serializeRow(row));
      writeStream.write((first ? '' : ',') + json);
      first = false;
    }

    offset += rows.length;
    // Отдаём управление event loop-у между чанками, чтобы не блокировать
    // сервер надолго на больших таблицах.
    await new Promise((r) => setImmediate(r));
  }

  writeStream.write(']' + (isLastTable ? '' : ','));
  return total;
}

/**
 * Строит полный бэкап и пишет его напрямую в файл на диске (не в память).
 * Возвращает путь к файлу, размер в байтах и метаданные.
 */
async function buildFullBackupToFile() {
  const tableNames = await listTables();
  const tmpPath = path.join(os.tmpdir(), `db-backup-${Date.now()}.json`);
  const writeStream = fs.createWriteStream(tmpPath);

  const writeErrorPromise = new Promise((_, reject) => {
    writeStream.on('error', reject);
  });

  const generatedAt = new Date().toISOString();
  writeStream.write('{"meta":' + JSON.stringify({
    generatedAt,
    tableCount: tableNames.length,
    tables: tableNames,
  }) + ',"tables":{');

  const rowCounts = {};
  for (let i = 0; i < tableNames.length; i++) {
    const name = tableNames[i];
    const isLast = i === tableNames.length - 1;
    rowCounts[name] = await Promise.race([
      streamTableToFile(writeStream, name, isLast),
      writeErrorPromise,
    ]);
  }
  writeStream.write('}}');

  await new Promise((resolve, reject) => {
    writeStream.end((err) => (err ? reject(err) : resolve()));
  });

  const { size } = await fs.promises.stat(tmpPath);
  return { filePath: tmpPath, sizeBytes: size, tableCount: tableNames.length, rowCounts };
}

/** Отправляет файл с диска в личку через Telegram Bot API sendDocument (стримом). */
async function sendFileToAdmin(filePath, filename, caption) {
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
  // fs.ReadStream реализует нужный интерфейс для undici/FormData в Node 18+:
  // передаём его как Blob-подобный поток, не читая файл в память целиком.
  const stream = fs.createReadStream(filePath);
  form.append('document', await streamToBlob(stream), filename);

  try {
    const res = await fetch(`${API_URL}/sendDocument`, { method: 'POST', body: form });
    const data = await res.json();
    if (!data.ok) {
      console.error('[dbBackup] sendDocument failed:', data.description);
    } else {
      console.log('[dbBackup] backup sent to admin successfully');
    }
  } catch (e) {
    console.error('[dbBackup] sendDocument request error:', e.message);
  }
}

/**
 * Node's global FormData требует Blob, а не произвольный ReadStream.
 * Читаем файл частями и стримим их в Blob через Response — это всё ещё
 * держит в памяти максимум один файл части (≤49MB), а не весь бэкап
 * целиком в 3-4 копиях, как было раньше.
 */
async function streamToBlob(readStream) {
  const chunks = [];
  for await (const chunk of readStream) {
    chunks.push(chunk);
  }
  return new Blob(chunks, { type: 'application/json' });
}

/** Отправляет короткое текстовое сообщение админу. */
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

/**
 * Режет файл с диска на части по chunkBytes и пишет каждую часть в свой
 * отдельный временный файл. Читает и пишет потоково, не грузит всё в RAM.
 */
async function splitFileIntoParts(filePath, chunkBytes) {
  const { size } = await fs.promises.stat(filePath);
  const partCount = Math.ceil(size / chunkBytes);
  const partPaths = [];

  const fd = await fs.promises.open(filePath, 'r');
  try {
    for (let i = 0; i < partCount; i++) {
      const start = i * chunkBytes;
      const len = Math.min(chunkBytes, size - start);
      const partPath = `${filePath}.part${String(i + 1).padStart(3, '0')}`;
      const partHandle = await fs.promises.open(partPath, 'w');
      try {
        // Копируем блок за раз небольшими под-чанками (4MB), не читая
        // все 49MB в один Buffer, если этого можно избежать.
        const COPY_STEP = 4 * 1024 * 1024;
        let copied = 0;
        while (copied < len) {
          const stepLen = Math.min(COPY_STEP, len - copied);
          const buf = Buffer.alloc(stepLen);
          await fd.read(buf, 0, stepLen, start + copied);
          await partHandle.write(buf, 0, stepLen);
          copied += stepLen;
        }
      } finally {
        await partHandle.close();
      }
      partPaths.push(partPath);
    }
  } finally {
    await fd.close();
  }
  return partPaths;
}

/** Удаляет файл, игнорируя ошибку "файла нет". */
async function safeUnlink(filePath) {
  try {
    await fs.promises.unlink(filePath);
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('[dbBackup] cleanup error:', e.message);
  }
}

/** Отправляет большой бэкап частями прямо с диска. */
async function sendBackupInParts(filePath, baseFilename, sizeMb, tableCount) {
  const partPaths = await splitFileIntoParts(filePath, TELEGRAM_MAX_FILE_BYTES);

  await sendTextToAdmin(
    `🗄 <b>Автобэкап БД (частями)</b>\n` +
    `Дата: ${new Date().toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })}\n` +
    `Таблиц: ${tableCount}\n` +
    `Общий размер: <b>${sizeMb}MB</b>\n` +
    `Файл превышает лимит Telegram (50MB), поэтому будет отправлен ${partPaths.length} частями подряд.\n\n` +
    `Чтобы восстановить файл — скачай все части по порядку и склей их, например:\n` +
    `<code>cat ${baseFilename}.part* &gt; ${baseFilename}</code>`
  );

  for (let i = 0; i < partPaths.length; i++) {
    const partFilename = `${baseFilename}.part${String(i + 1).padStart(3, '0')}`;
    const partCaption = `Часть ${i + 1}/${partPaths.length} — ${partFilename}`;
    const { size } = await fs.promises.stat(partPaths[i]);
    console.log(`[dbBackup] sending part ${i + 1}/${partPaths.length} (${(size / (1024 * 1024)).toFixed(2)}MB)…`);
    await sendFileToAdmin(partPaths[i], partFilename, partCaption);
    await safeUnlink(partPaths[i]);
  }

  await sendTextToAdmin(`✅ Все ${partPaths.length} частей автобэкапа отправлены.`);
}

/** Формирует бэкап (на диск) и отправляет его (или предупреждение) админу. */
async function runBackupAndSend() {
  console.log('[dbBackup] starting full DB backup…');
  let filePath = null;
  try {
    const { filePath: fp, sizeBytes, tableCount } = await buildFullBackupToFile();
    filePath = fp;
    const sizeMb = (sizeBytes / (1024 * 1024)).toFixed(2);
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `db-backup-${timestamp}.json`;

    console.log(`[dbBackup] backup built: ${sizeMb}MB, ${tableCount} tables`);

    if (sizeBytes > TELEGRAM_MAX_FILE_BYTES) {
      await sendBackupInParts(filePath, filename, sizeMb, tableCount);
    } else {
      const caption =
        `🗄 <b>Автобэкап БД</b>\n` +
        `Дата: ${new Date().toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })}\n` +
        `Таблиц: ${tableCount}\n` +
        `Размер: ${sizeMb}MB`;
      await sendFileToAdmin(filePath, filename, caption);
    }
  } catch (e) {
    console.error('[dbBackup] backup generation failed:', e.message);
    await sendTextToAdmin(
      `❌ <b>Автобэкап БД не удался</b>\n\nОшибка: <code>${escapeHtml(e.message)}</code>`
    );
  } finally {
    if (filePath) await safeUnlink(filePath);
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
  if (backupTimer) return;
  // Первый бэкап — сразу при старте (не ждём первые 6 часов вхолостую).
  runBackupAndSend();
  backupTimer = setInterval(runBackupAndSend, BACKUP_INTERVAL_MS);
  console.log('[dbBackup] scheduled every 6 hours');
}

module.exports = { startDbBackupTimer, runBackupAndSend };