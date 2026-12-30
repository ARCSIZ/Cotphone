const express = require('express');
const multer = require('multer');
const crypto = require('crypto');
const sharp = require('sharp');
const { requireAuth } = require('../middleware/auth');
const { query } = require('../db/pool');

const router = express.Router();

const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

function guessExt(mime) {
  if (mime === 'image/png') return '.png';
  if (mime === 'image/webp') return '.webp';
  if (mime === 'image/gif') return '.gif';
  return '.jpg';
}

// Фото раньше сохранялись в БД байт-в-байт как загружены с телефона (частенько
// 3-8MB, 4000x3000px), хотя нигде в интерфейсе не показываются больше нескольких
// сотен пикселей (аватарки ~80px, посты в ленте — на ширину телефона). Это и была
// главная причина "долго грузятся фотки": каждое открытие профиля/ленты качало
// оригинал целиком. Пережимаем при загрузке один раз — дальше отдаём уже лёгкий
// файл на все последующие просмотры (Cache-Control ниже и так кэширует его
// намертво, так что сжатие происходит только один раз за фото, не при каждом GET).
const MAX_DIMENSION = 1600; // сторона побольше — с запасом хватает даже на полноэкранный просмотр поста
const JPEG_QUALITY = 82;
const WEBP_QUALITY = 82;

async function compressImage(buffer, mime) {
  const img = sharp(buffer, { failOn: 'error', limitInputPixels: 30_000_000,
    animated: mime === 'image/gif' }).rotate();
  const meta = await img.metadata();
  const format = { 'image/jpeg':'jpeg','image/png':'png','image/webp':'webp','image/gif':'gif' }[mime];
  if (!format || meta.format !== format) throw new Error('invalid_image');
  if (format === 'gif') {
    if ((meta.width || 0) * (meta.height || 0) > 30_000_000) throw new Error('invalid_image');
    return { buffer: await img.gif().toBuffer(), mime };
  }
  const needsResize = meta.width > MAX_DIMENSION || meta.height > MAX_DIMENSION;
  const resized = needsResize
    ? img.resize({ width: MAX_DIMENSION, height: MAX_DIMENSION, fit: 'inside', withoutEnlargement: true })
    : img;

  if (mime === 'image/png') {
    // PNG чаще всего используется для аватарок/скриншотов с прозрачностью — сохраняем
    // формат (чтобы не потерять альфа-канал), но всё равно ужимаем компрессией.
    const out = await resized.png({ compressionLevel: 8 }).toBuffer();
    return { buffer: out, mime: 'image/png' };
  }
  if (mime === 'image/webp') {
    const out = await resized.webp({ quality: WEBP_QUALITY }).toBuffer();
    return { buffer: out, mime: 'image/webp' };
  }
  // JPEG и всё остальное — перекодируем в JPEG с разумным качеством, это даёт
  // наибольший выигрыш в размере для обычных фотографий с телефона.
  const out = await resized.jpeg({ quality: JPEG_QUALITY, mozjpeg: true }).toBuffer();
  return { buffer: out, mime: 'image/jpeg' };

}

// ВАЖНО: файлы больше НЕ пишутся на диск контейнера. Render Free (и подобные
// ephemeral-хостинги) не дают постоянный диск — локальная папка uploads/
// очищается при каждом редеплое/рестарте/пересыпании, и все ссылки на
// аватарки/фото в чатах ломались бы. Вместо этого держим файл в памяти
// (multer.memoryStorage) ровно на время запроса и сразу пишем его содержимое
// в Postgres (колонка uploads.data) — БД переживает редеплои, файл отдаётся
// обратно через GET /api/upload/:id.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 }, // 8MB max
  fileFilter: (req, file, cb) => {
    if (!ALLOWED_MIME.has(file.mimetype)) {
      return cb(new Error('unsupported_file_type'));
    }
    cb(null, true);
  },
});

/**
 * POST /api/upload/image
 * multipart/form-data, field name: "image"
 * Требует авторизации. Сохраняет содержимое файла в БД, возвращает публичный URL вида
 * /api/upload/<id>.<ext> — по этому URL файл будет отдаваться и после любого редеплоя.
 */
router.post('/image', requireAuth, (req, res) => {
  upload.single('image')(req, res, async (err) => {
    if (err) {
      const msg = err.message === 'unsupported_file_type' ? 'unsupported_file_type' : 'upload_failed';
      return res.status(400).json({ error: msg });
    }
    if (!req.file) return res.status(400).json({ error: 'no_file' });

    let compressed;
    try { compressed = await compressImage(req.file.buffer, req.file.mimetype); }
    catch { return res.status(400).json({ error: 'invalid_image' }); }
    const { buffer: compressedBuffer, mime: finalMime } = compressed;
    const privateRp = req.query.scope === 'rp';

    // Расширение — только из проверенного/итогового MIME-типа, не из имени файла
    // клиента (защита от подделки расширения через originalname).
    const ext = guessExt(finalMime);
    const filename = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`;

    try {
      const { rows } = await query(
        `INSERT INTO uploads (owner_id, filename, mime_type, data, private_rp) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [req.user.uid, filename, finalMime, compressedBuffer, privateRp]
      );
      const id = rows[0].id;
      const publicUrl = `/api/${privateRp ? 'rp/media' : 'upload'}/${id}${ext}`;
      return res.json({ url: publicUrl });
    } catch (e) {
      console.error('[upload] failed to store file in db:', e);
      return res.status(500).json({ error: 'server_error' });
    }
  });
});

/**
 * POST /api/upload/audio — голосовые сообщения Telegram-клона.
 * multipart field "audio": webm/ogg/mp4/mpeg, до 2 МБ (~1–2 минуты). Сжатия нет.
 */
const AUDIO_MIME = { 'audio/webm': '.webm', 'audio/ogg': '.ogg', 'audio/mp4': '.m4a', 'audio/mpeg': '.mp3', 'audio/aac': '.aac', 'video/webm': '.webm' };
const uploadAudio = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const base = String(file.mimetype || '').split(';')[0];
    if (!AUDIO_MIME[base]) return cb(new Error('unsupported_file_type'));
    cb(null, true);
  },
});
router.post('/audio', requireAuth, (req, res) => {
  uploadAudio.single('audio')(req, res, async (err) => {
    if (err) {
      const msg = err.message === 'unsupported_file_type' ? 'unsupported_file_type' : (err.code === 'LIMIT_FILE_SIZE' ? 'file_too_large' : 'upload_failed');
      return res.status(400).json({ error: msg });
    }
    if (!req.file) return res.status(400).json({ error: 'no_file' });
    const base = String(req.file.mimetype).split(';')[0];
    const ext = AUDIO_MIME[base];
    const mime = base === 'video/webm' ? 'audio/webm' : base;
    try {
      const { rows } = await query(
        `INSERT INTO uploads (owner_id, filename, mime_type, data) VALUES ($1, $2, $3, $4) RETURNING id`,
        [req.user.uid, `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`, mime, req.file.buffer]
      );
      return res.json({ url: `/api/upload/${rows[0].id}${ext}` });
    } catch (e) {
      console.error('[upload/audio] failed:', e);
      return res.status(500).json({ error: 'server_error' });
    }
  });
});

/**
 * GET /api/upload/:idWithExt — отдаёт содержимое файла из БД.
 * :idWithExt — вида "123.jpg" (расширение игнорируется, используется только для красоты
 * URL и корректных превью-иконок в некоторых клиентах; реальный content-type берётся
 * из БД, а не из расширения в URL).
 *
 * Вынесен в отдельный экспорт (getFile), а не только внутрь router, чтобы
 * server.js мог смонтировать именно эту раздачу файлов ДО maintenanceGate —
 * просмотр уже загруженных фото должен работать даже в режиме тех. работ
 * (см. комментарий в server.js).
 */
async function getFile(req, res) {
  const id = parseInt(req.params.idWithExt, 10);
  if (!Number.isFinite(id)) return res.status(400).json({ error: 'invalid_id' });

  try {
    const { rows } = await query('SELECT mime_type, data FROM uploads WHERE id = $1 AND private_rp IS NOT TRUE', [id]);
    if (rows.length === 0 || !rows[0].data) return res.status(404).json({ error: 'not_found' });

    res.setHeader('Content-Type', rows[0].mime_type);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    // Доп. слой защиты: запрещаем браузеру угадывать/переопределять content-type
    // и не разрешаем исполнение скриптов в контексте этого ответа.
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    return res.send(rows[0].data);
  } catch (e) {
    console.error('[upload] failed to read file from db:', e);
    return res.status(500).json({ error: 'server_error' });
  }
}
router.get('/:idWithExt', getFile);

module.exports = { router, getFile, compressImage, guessExt };
