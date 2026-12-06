// Простой in-memory rate limiter (fixed window). Хранит счётчики в памяти
// процесса — этого достаточно для одного инстанса на Fly/Render.

const buckets = new Map();

setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of buckets) {
    if (now - bucket.windowStart > bucket.windowMs * 2) buckets.delete(key);
  }
}, 5 * 60 * 1000).unref();

// IP клиента. Раньше бралось ПЕРВОЕ значение X-Forwarded-For — его клиент
// пишет сам, так что лимит обходился подстановкой случайного заголовка.
// Теперь:
//  1. на Fly (есть FLY_APP_NAME) — Fly-Client-IP, его выставляет прокси Fly;
//  2. за другим прокси (Render или TRUST_X_FORWARDED_FOR=true) — ПОСЛЕДНЕЕ
//     значение X-Forwarded-For: его дописал прокси хостинга, а не клиент;
//  3. иначе адрес сокета. Без прокси заголовкам доверять нельзя вообще —
//     клиент пишет их сам.
const ON_FLY = !!process.env.FLY_APP_NAME;
const TRUST_XFF = process.env.TRUST_X_FORWARDED_FOR === 'true' || !!process.env.RENDER_EXTERNAL_URL;
function clientKey(req) {
  const flyIp = req.headers['fly-client-ip'];
  if (ON_FLY && flyIp) return String(flyIp).trim();
  const fwd = req.headers['x-forwarded-for'];
  if (TRUST_XFF && fwd) {
    const parts = String(fwd).split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }
  return req.socket.remoteAddress || 'unknown';
}

/**
 * @param {object} opts
 * @param {number} opts.windowMs  длина окна
 * @param {number} opts.max       максимум запросов за окно
 * @param {string} [opts.keyPrefix]
 * @param {string[]} [opts.methods] ограничивать только эти HTTP-методы (по умолчанию все)
 */
function rateLimit({ windowMs, max, keyPrefix = '', methods = null }) {
  const methodSet = methods ? new Set(methods.map((m) => m.toUpperCase())) : null;
  return function (req, res, next) {
    if (methodSet && !methodSet.has(req.method)) return next();
    const key = keyPrefix + ':' + clientKey(req);
    const now = Date.now();
    let bucket = buckets.get(key);
    if (!bucket || now - bucket.windowStart >= windowMs) {
      bucket = { windowStart: now, windowMs, count: 0 };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > max) {
      const retryAfterSec = Math.ceil((bucket.windowStart + windowMs - now) / 1000);
      res.setHeader('Retry-After', String(Math.max(1, retryAfterSec)));
      return res.status(429).json({ error: 'too_many_requests' });
    }
    next();
  };
}

module.exports = { rateLimit, clientKey };
