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

const { deliver } = require('./phoneNotify');

/**
 * Уведомление игроку: на телефон (история + баннер) и в личку бота.
 * Раньше функция только слала сообщение ботом — теперь каждое такое событие
 * попадает и на телефон, а бот учитывает настройки игрока (категории, без звука).
 *
 * @param {number|string} tgId — настоящий Telegram user ID
 * @param {string} text — HTML-текст для бота (заголовок для телефона берётся из первой строки)
 * @param {object} [meta] — { category, app, title, body, data, botAllowed }
 */
async function sendTelegramMessage(tgId, text, meta = {}) {
  await deliver(Object.assign({ category: 'system', app: 'system' }, meta, { tgId, botText: text }));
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
async function notifyTransferIn({ recipientTgId, recipientHandle, senderDisplayName, senderHandle, amount, note, botAllowed = true }) {
  const noteText = note ? `\n💬 <i>${escapeHtml(note)}</i>` : '';
  const text =
    `💰 <b>Входящий перевод</b>\n` +
    `\n` +
    `Вам пришло <b>$${amount.toFixed(2)}</b>\n` +
    `От: ${escapeHtml(senderDisplayName)} <code>@${escapeHtml(senderHandle)}</code>` +
    noteText +
    `\n\n` +
    `Откройте кошелёк, чтобы увидеть новый баланс.`;

  await sendTelegramMessage(recipientTgId, text, {
    category: 'money', app: 'wallet', botAllowed,
    title: 'Входящий перевод',
    body: `+$${amount.toFixed(2)} от ${senderDisplayName}` + (note ? ` · ${note}` : ''),
  });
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

  await sendTelegramMessage(tgId, text, {
    category: 'money', app: 'wallet',
    title: `${symbol}: ${sign}${changePercent.toFixed(2)}%`,
    body: `Курс $${formatPrice(previousPrice)} → $${formatPrice(currentPrice)}`,
  });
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
async function notifyTelegramDm({ recipientTgId, senderDisplayName, senderHandle, messageText, hasPhoto, chatId, botAllowed = true }) {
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

  await sendTelegramMessage(recipientTgId, text, {
    category: 'messages', app: 'telegram', botAllowed,
    title: senderDisplayName,
    body: messageText ? messageText.slice(0, 200) : (hasPhoto ? 'Фотография' : 'Новое сообщение'),
    data: chatId ? { chatId } : null,
    group: chatId ? `chat:${chatId}` : undefined,
  });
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
