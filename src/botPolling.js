/**
 * Простой long-polling бот на голом fetch (без сторонних библиотек).
 *
 * Что делает:
 * - Постоянно опрашивает Telegram API (getUpdates) на новые сообщения.
 * - Когда пользователь пишет боту /start (или просто открывает диалог) —
 *   отправляет приветственное сообщение с inline-кнопкой, которая открывает
 *   Mini App (web_app button).
 *
 * Почему long polling, а не webhook:
 * - Не требует отдельного публичного HTTPS-эндпоинта с сертификатом настройками —
 *   работает "из коробки" на любом хостинге, включая Render Free.
 * - Просто: один процесс, который в цикле дёргает Telegram API.
 *
 * ВАЖНО: если у бота где-то ещё стоит webhook (например, был настроен раньше),
 * long polling работать не будет, пока webhook не снят — код ниже сам снимает
 * webhook при старте (deleteWebhook), так что можно не переживать об этом.
 */

const BOT_TOKEN = process.env.BOT_TOKEN;
// URL Mini App, которую откроет кнопка. Можно переопределить через переменную
// окружения MINI_APP_URL, если фронтенд лежит не по стандартному пути.
const MINI_APP_URL = process.env.MINI_APP_URL || 'https://cotphone.onrender.com';

const API_URL = `https://api.telegram.org/bot${BOT_TOKEN}`;

const { query } = require('./db/pool');
const { isStaff } = require('./roles');

let offset = 0;
let stopped = false;

async function tgCall(method, body) {
  const res = await fetch(`${API_URL}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  return res.json();
}

async function sendWelcome(chatId, firstName) {
  const name = firstName ? `, ${firstName}` : '';
  await tgCall('sendMessage', {
    chat_id: chatId,
    text: `Привет${name}!\n\nНажми кнопку ниже, чтобы открыть приложение.\nАнкету персонажа можно заполнить и здесь: /register\nПромокод: /promo КОД`,
    reply_markup: {
      inline_keyboard: [
        [
          {
            text: 'Открыть приложение',
            web_app: { url: MINI_APP_URL },
          },
        ],
      ],
    },
  });
}

/**
 * /me — только в личке бота, только для администрации (admin/owner/tech_admin).
 * Показывает личную статистику модерации: сколько всего анкет/фракций
 * рассмотрел, сколько одобрил, сколько отклонил, сколько банов/выплат сделал.
 * Данные берутся из admin_action_log (см. GET /api/admin/stats/:userId).
 */
async function handleMeCommand(chatId, fromTgId) {
  try {
    const userRes = await query('SELECT id, role, is_admin FROM users WHERE tg_id = $1', [fromTgId]);
    if (userRes.rows.length === 0 || !(isStaff(userRes.rows[0].role) || userRes.rows[0].is_admin)) {
      await tgCall('sendMessage', { chat_id: chatId, text: 'Эта команда доступна только администрации.' });
      return;
    }
    const userId = userRes.rows[0].id;
    const { rows } = await query(
      `SELECT
         count(*) FILTER (WHERE action = 'approve_character')::int AS characters_approved,
         count(*) FILTER (WHERE action = 'reject_character')::int AS characters_rejected,
         count(*) FILTER (WHERE action = 'approve_faction')::int AS factions_approved,
         count(*) FILTER (WHERE action = 'reject_faction')::int AS factions_rejected,
         count(*) FILTER (WHERE action = 'ban')::int AS bans,
         count(*) FILTER (WHERE action = 'unban')::int AS unbans,
         count(*) FILTER (WHERE action = 'balance_add')::int AS balance_adds,
         count(*) FILTER (WHERE action = 'balance_remove')::int AS balance_removes,
         count(*) FILTER (WHERE action = 'delete_character')::int AS characters_deleted,
         count(*) FILTER (WHERE action = 'delete_faction')::int AS factions_deleted,
         count(*)::int AS total_actions
       FROM admin_action_log WHERE actor_id = $1`,
      [userId]
    );
    const s = rows[0];
    const totalCharacters = s.characters_approved + s.characters_rejected;
    const totalFactions = s.factions_approved + s.factions_rejected;
    const text =
      `📊 <b>Твоя статистика модерации</b>\n\n` +
      `<b>Анкеты персонажей</b> (всего просмотрено: ${totalCharacters})\n` +
      `✅ Одобрено: ${s.characters_approved}\n` +
      `❌ Отклонено: ${s.characters_rejected}\n` +
      `🗑 Удалено персонажей: ${s.characters_deleted}\n\n` +
      `<b>Заявки на фракции</b> (всего просмотрено: ${totalFactions})\n` +
      `✅ Одобрено: ${s.factions_approved}\n` +
      `❌ Отклонено: ${s.factions_rejected}\n` +
      `🗑 Расформировано: ${s.factions_deleted}\n\n` +
      `<b>Прочее</b>\n` +
      `🚫 Банов: ${s.bans} · ✅ Разбанов: ${s.unbans}\n` +
      `💰 Начислений: ${s.balance_adds} · 💸 Списаний: ${s.balance_removes}\n\n` +
      `Всего действий в журнале: <b>${s.total_actions}</b>`;
    await tgCall('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML' });
  } catch (e) {
    console.error('[botPolling] /me failed:', e.message);
    await tgCall('sendMessage', { chat_id: chatId, text: 'Не удалось получить статистику, попробуйте позже.' }).catch(() => {});
  }
}

let router = null;
function getRouter() { return router || (router = require('./botRouter').create(tgCall)); }

async function handleUpdate(update) {
  if (update.callback_query) { await getRouter().onCallback(update.callback_query).catch((e) => console.error('[bot] callback failed:', e.message)); return; }
  const msg = update.message;
  if (!msg) return;

  const text = (msg.text || '').trim();
  const chatId = msg.chat && msg.chat.id;
  if (!chatId) return;

  // Отвечаем на /start (в т.ч. /start с параметром вида /start payload)
  if (text === '/start' || text.startsWith('/start ')) {
    await sendWelcome(chatId, msg.from && msg.from.first_name);
    // обязательная подписка: сразу показываем, на что подписаться
    if (msg.chat.type === 'private' && msg.from) await getRouter().subscriptionGate(chatId, msg.from.id).catch(() => {});
    return;
  }

  // /me — только в личных сообщениях с ботом (не в группах), только для админов.
  if ((text === '/me' || text.startsWith('/me ')) && msg.chat.type === 'private') {
    await handleMeCommand(chatId, msg.from && msg.from.id);
    return;
  }

  // /register, /promo, /queue, /approve, /reject, ответы в анкете — botRouter.js
  try { await getRouter().onMessage(msg); } catch (e) { console.error('[bot] message failed:', e.message); }
}

async function pollLoop() {
  while (!stopped) {
    try {
      const res = await fetch(
        `${API_URL}/getUpdates?timeout=30&offset=${offset}`,
      );
      const data = await res.json();

      if (data.ok && Array.isArray(data.result)) {
        for (const update of data.result) {
          offset = update.update_id + 1;
          await handleUpdate(update);
        }
      } else if (!data.ok) {
        if (data.error_code === 409) {
          // Conflict: ещё один инстанс бота опрашивает getUpdates с тем же токеном.
          // Обычно это старый Render-инстанс, который вот-вот погасят при деплое —
          // ждём подольше вместо того, чтобы спамить логи той же ошибкой каждые 3с.
          console.warn('[botPolling] another instance is polling (expected during deploy), backing off');
          await sleep(10000);
        } else {
          console.error('[botPolling] getUpdates error:', data.description);
          await sleep(3000);
        }
      }
    } catch (e) {
      console.error('[botPolling] poll error:', e.message);
      await sleep(3000);
    }
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function startBotPolling() {
  if (!BOT_TOKEN) {
    console.warn('[botPolling] BOT_TOKEN is not set — bot polling disabled.');
    return;
  }

  // На всякий случай снимаем webhook, если он был где-то настроен раньше —
  // getUpdates не работает, пока активен webhook.
  try {
    await tgCall('deleteWebhook', { drop_pending_updates: false });
  } catch (e) {
    console.error('[botPolling] failed to delete webhook:', e.message);
  }

  console.log('[botPolling] started, listening for /start ...');
  pollLoop();
  // меню команд по «/»: игрокам — свои, администрации — с /queue, /approve, /reject; обновляем раз в час
  const sync = () => getRouter().syncCommands().catch((e) => console.error('[bot] setMyCommands failed:', e.message));
  setTimeout(sync, 3000);
  setInterval(sync, 60 * 60 * 1000).unref();
}

function stopBotPolling() {
  stopped = true;
}

module.exports = { startBotPolling, stopBotPolling };