/**
 * notifications.js — отправка уведомлений пользователям через Telegram-бота
 *
 * Используется для:
 * 1. Уведомление о входящем переводе (пополнение кошелька)
 * 2. Уведомление при резком изменении курса криптовалюты
 *
 * Бот отправляет сообщение напрямую в личку пользователя по его tg_id.
 * Это работает только если пользователь уже писал боту (нажимал /start) —
 * иначе Telegram вернёт ошибку 403 "Forbidden: bot can't initiate conversation".
 */

const BOT_TOKEN = process.env.BOT_TOKEN;
const API_URL = BOT_TOKEN ? `https://api.telegram.org/bot${BOT_TOKEN}` : null;

/**
 * Отправить сообщение через бота в личку пользователя.
 * @param {number|string} tgId — настоящий Telegram user ID
 * @param {string} text — текст сообщения (поддерживает HTML-разметку)
 */
async function sendTelegramMessage(tgId, text) {
  if (!API_URL) {
    console.warn('[notifications] BOT_TOKEN not set — skipping TG message');
    return;
  }
  try {
    const res = await fetch(`${API_URL}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: tgId,
        text,
        parse_mode: 'HTML',
      }),
    });
    const data = await res.json();
    if (!data.ok) {
      // 403 = пользователь не писал боту, 400 = невалидный chat_id
      // Не кидаем ошибку — просто логируем, чтобы не ломать основную операцию
      console.warn(`[notifications] sendMessage failed for tg_id=${tgId}:`, data.description);
    }
  } catch (e) {
    console.error('[notifications] fetch error:', e.message);
  }
}

/**
 * Уведомление о входящем переводе (пополнение кошелька).
 * @param {object} opts
 * @param {number|string} opts.recipientTgId — tg_id получателя
 * @param {string} opts.recipientHandle — @handle получателя
 * @param {string} opts.senderDisplayName — отображаемое имя отправителя
 * @param {string} opts.senderHandle — @handle отправителя
 * @param {number} opts.amount — сумма перевода (USD)
 * @param {string} [opts.note] — заметка к переводу
 */
async function notifyTransferIn({ recipientTgId, recipientHandle, senderDisplayName, senderHandle, amount, note }) {
  const noteText = note ? `\n💬 <i>${escapeHtml(note)}</i>` : '';
  const text =
    `💰 <b>Входящий перевод</b>\n` +
    `\n` +
    `Вам пришло <b>$${amount.toFixed(2)}</b>\n` +
    `От: ${escapeHtml(senderDisplayName)} <code>@${escapeHtml(senderHandle)}</code>` +
    noteText +
    `\n\n` +
    `Откройте кошелёк, чтобы увидеть новый баланс.`;

  await sendTelegramMessage(recipientTgId, text);
}

/**
 * Уведомление о резком изменении курса.
 * @param {object} opts
 * @param {number|string} opts.tgId — tg_id пользователя
 * @param {string} opts.symbol — символ монеты, например 'BTC'
 * @param {number} opts.changePercent — изменение в % (положительное = рост, отрицательное = падение)
 * @param {number} opts.currentPrice — текущая цена в USD
 * @param {number} opts.previousPrice — предыдущая цена в USD
 */
async function notifyPriceAlert({ tgId, symbol, changePercent, currentPrice, previousPrice }) {
  const direction = changePercent > 0 ? '📈' : '📉';
  const sign = changePercent > 0 ? '+' : '';
  const text =
    `${direction} <b>Резкое движение курса: ${symbol}</b>\n` +
    `\n` +
    `Изменение: <b>${sign}${changePercent.toFixed(2)}%</b>\n` +
    `Было: <b>$${formatPrice(previousPrice)}</b>\n` +
    `Стало: <b>$${formatPrice(currentPrice)}</b>\n` +
    `\n` +
    `<i>Откройте кошелёк, чтобы проверить ваш портфель.</i>`;

  await sendTelegramMessage(tgId, text);
}

/**
 * Уведомление о новом сообщении в клоне-телеграма (Mini App чат).
 * @param {object} opts
 * @param {number|string} opts.recipientTgId — tg_id получателя (настоящий Telegram)
 * @param {string} opts.senderDisplayName — отображаемое имя отправителя (ФИО персонажа или @handle)
 * @param {string} [opts.senderHandle] — @handle отправителя, если есть
 * @param {string} opts.messageText — текст сообщения (уже обрезанный/санитизированный)
 * @param {boolean} [opts.hasPhoto] — сообщение с фото (текста может не быть)
 */
async function notifyTelegramDm({ recipientTgId, senderDisplayName, senderHandle, messageText, hasPhoto }) {
  const preview = messageText
    ? (messageText.length > 200 ? escapeHtml(messageText.slice(0, 200)) + '…' : escapeHtml(messageText))
    : (hasPhoto ? '📷 Фото' : '');
  const handleText = senderHandle ? ` <code>@${escapeHtml(senderHandle)}</code>` : '';
  const text =
    `✉️ <b>Новое сообщение в Telegram</b>\n` +
    `\n` +
    `От: ${escapeHtml(senderDisplayName)}${handleText}` +
    (preview ? `\n${preview}` : '') +
    `\n\n` +
    `Откройте Telegram в приложении, чтобы ответить.`;

  await sendTelegramMessage(recipientTgId, text);
}

/** Форматировать цену: большие числа без лишних знаков, маленькие — с точностью */
function formatPrice(price) {
  if (price >= 1000) return price.toLocaleString('en-US', { maximumFractionDigits: 2 });
  if (price >= 1) return price.toFixed(4);
  return price.toFixed(6);
}

/** Экранировать HTML-символы для безопасной вставки в parse_mode: HTML */
function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

module.exports = { sendTelegramMessage, notifyTransferIn, notifyPriceAlert, notifyTelegramDm };
