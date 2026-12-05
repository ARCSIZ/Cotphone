/**
 * Валидация Telegram WebApp initData.
 *
 * Как это работает:
 * 1. Telegram-клиент при открытии Mini App передаёт строку initData,
 *    подписанную HMAC-SHA256 секретом, производным от токена бота.
 * 2. Мы пересчитываем эту подпись на сервере и сравниваем.
 * 3. Если подпись совпала — значит запрос реально пришёл из Telegram
 *    и user внутри initData — реальный, подделать нельзя (без токена бота).
 *
 * Документация: https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 */
const crypto = require('crypto');

const BOT_TOKEN = process.env.BOT_TOKEN;

if (!BOT_TOKEN) {
  console.warn('[telegramAuth] BOT_TOKEN is not set — Telegram auth will always fail. Set it in env vars.');
}

// Секретный ключ выводится из токена бота один раз (дорогая операция — кэшируем).
// Важно: кэшируем только если BOT_TOKEN реально задан. Раньше при первом вызове
// с пустым BOT_TOKEN в кэш попадал ключ, выведенный из '' — и даже если токен
// потом появлялся в env (например, обновили переменные без полного рестарта
// процесса), validateInitData всё равно продолжала бы использовать старый
// негодный ключ, потому что !cachedSecretKey было уже true один раз и больше
// никогда не пересчитывалось.
let cachedSecretKey = null;
function getSecretKey() {
  if (!cachedSecretKey && BOT_TOKEN) {
    cachedSecretKey = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  }
  return cachedSecretKey;
}

/**
 * @param {string} initData - сырая строка initData, присланная фронтендом as-is
 * @param {number} maxAgeSeconds - максимальный возраст initData (защита от replay-атак), по умолчанию 24 часа
 * @returns {{ok: true, user: object, authDate: number} | {ok: false, reason: string}}
 */
function validateInitData(initData, maxAgeSeconds = 86400) {
  if (!BOT_TOKEN) return { ok: false, reason: 'server_not_configured' };
  if (!initData || typeof initData !== 'string') return { ok: false, reason: 'missing_init_data' };

  let parsed;
  try {
    parsed = new URLSearchParams(initData);
  } catch (e) {
    return { ok: false, reason: 'malformed_init_data' };
  }

  const hash = parsed.get('hash');
  if (!hash) return { ok: false, reason: 'missing_hash' };

  // Строим data-check-string: все поля кроме hash, отсортированные по ключу, "key=value" через \n
  const pairs = [];
  for (const [key, value] of parsed.entries()) {
    if (key === 'hash') continue;
    pairs.push(`${key}=${value}`);
  }
  pairs.sort();
  const dataCheckString = pairs.join('\n');

  const computedHash = crypto
    .createHmac('sha256', getSecretKey())
    .update(dataCheckString)
    .digest('hex');

  // Сравнение с защитой от timing-атак
  const validSig = timingSafeEqualHex(computedHash, hash);
  if (!validSig) return { ok: false, reason: 'invalid_signature' };

  const authDate = parseInt(parsed.get('auth_date') || '0', 10);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!authDate || nowSec - authDate > maxAgeSeconds) {
    return { ok: false, reason: 'expired' };
  }

  let user;
  try {
    user = JSON.parse(parsed.get('user') || '{}');
  } catch (e) {
    return { ok: false, reason: 'malformed_user' };
  }
  if (!user || !user.id) return { ok: false, reason: 'missing_user' };

  return { ok: true, user, authDate };
}

function timingSafeEqualHex(a, b) {
  if (a.length !== b.length) return false;
  const bufA = Buffer.from(a, 'hex');
  const bufB = Buffer.from(b, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

module.exports = { validateInitData };
