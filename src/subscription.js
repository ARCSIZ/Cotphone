/**
 * subscription.js — обязательная подписка на канал/группу проекта.
 *
 * Чаты для проверки (бот должен быть в них АДМИНИСТРАТОРОМ, иначе Telegram
 * не отдаёт статус участника — тогда проверка этого чата пропускается):
 *   REQUIRED_CHANNEL      @username канала         (по умолчанию @cottaven)
 *   REQUIRED_CHANNEL_URL  ссылка для кнопки         (по умолчанию https://t.me/cottaven)
 *   REQUIRED_GROUP_ID     числовой id группы -100…  (по умолчанию -1002160927264 — группа COTTAVEN; пустая строка — не проверять)
 *   REQUIRED_GROUP_URL    ссылка-приглашение группы (по умолчанию https://t.me/+XoGHqmwBkHNmZjNi)
 *   SUBSCRIPTION_CHECK=off — выключить проверку целиком.
 *
 * Сбой Telegram API не закрывает игру всем: такой чат считается пройденным.
 */
const BOT_TOKEN = process.env.BOT_TOKEN;

function requiredChats() {
  if (String(process.env.SUBSCRIPTION_CHECK || '').toLowerCase() === 'off') return [];
  const list = [];
  const channel = process.env.REQUIRED_CHANNEL === undefined ? '@cottaven' : process.env.REQUIRED_CHANNEL;
  if (channel) {
    list.push({ chatId: channel, title: 'Канал COTTAVEN', url: process.env.REQUIRED_CHANNEL_URL || ('https://t.me/' + channel.replace(/^@/, '')) });
  }
  const group = process.env.REQUIRED_GROUP_ID === undefined ? '-1002160927264' : process.env.REQUIRED_GROUP_ID;
  if (group) {
    list.push({ chatId: group, title: 'Группа COTTAVEN', url: process.env.REQUIRED_GROUP_URL || 'https://t.me/+XoGHqmwBkHNmZjNi' });
  }
  return list;
}

const OK_STATUSES = new Set(['creator', 'administrator', 'member', 'restricted']);
const cache = new Map(); // `${chatId}:${tgId}` -> { at, ok }
const OK_TTL = 10 * 60 * 1000;
const NO_TTL = 15 * 1000;

async function isMember(chatId, tgId) {
  const key = chatId + ':' + tgId;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < (hit.ok ? OK_TTL : NO_TTL)) return hit.ok;
  // Строгая проверка: доступ только если Telegram подтвердил участие.
  // Ответ Telegram с ошибкой (пользователя нет в чате, бот не видит чат и т.п.) = не пускаем.
  // Исключение — сбой сети/таймаут или лимит Telegram: пропускаем, ничего не кэшируя.
  let ok = false, cacheOk = false;
  try {
    const url = `https://api.telegram.org/bot${BOT_TOKEN}/getChatMember?chat_id=${encodeURIComponent(chatId)}&user_id=${encodeURIComponent(tgId)}`;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 4000);
    const r = await fetch(url, { signal: ctrl.signal }).finally(() => clearTimeout(t));
    const d = await r.json().catch(() => null);
    if (d && d.ok) {
      const m = d.result || {};
      ok = OK_STATUSES.has(m.status) && !(m.status === 'restricted' && m.is_member === false);
      cacheOk = ok;
    } else if (!d || d.error_code === 429 || d.error_code >= 500) {
      return true; // лимит или сбой Telegram — не наказываем игрока и не кэшируем
    } else {
      if (d && d.description && !/user not found|PARTICIPANT_ID_INVALID/i.test(d.description)) {
        console.warn('[subscription] getChatMember failed for', chatId, '-', d.description, '(бот должен быть администратором этого чата)');
      }
      ok = false;
    }
  } catch (e) {
    return true; // сеть/таймаут — пропускаем без кэша, следующий запрос проверит заново
  }
  cache.set(key, { at: Date.now(), ok: cacheOk });
  return ok;
}
/** @returns {Promise<{ok:boolean, missing:Array<{title,url}>}>} */
async function check(tgId) {
  const chats = requiredChats();
  if (!chats.length || !BOT_TOKEN || !tgId || Number(tgId) <= 0) return { ok: true, missing: [] };
  const results = await Promise.all(chats.map((c) => isMember(c.chatId, tgId)));
  const missing = chats.filter((c, i) => !results[i]).map((c) => ({ title: c.title, url: c.url }));
  return { ok: missing.length === 0, missing };
}

/** Сбросить кэш (кнопка «Я подписался»). */
function forget(tgId) {
  for (const k of cache.keys()) if (k.endsWith(':' + tgId)) cache.delete(k);
}

module.exports = { check, forget, requiredChats };
