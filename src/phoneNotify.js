/**
 * phoneNotify.js — единая точка уведомлений игрока.
 *
 * Каждое уведомление:
 *  1. сохраняется в phone_notifications (история: экран блокировки, центр уведомлений);
 *  2. сразу летит на открытый телефон по WebSocket ({ type: 'phone-notification' });
 *  3. дублируется в личку Telegram-бота, если игрок не выключил эту категорию
 *     в «Настройки → Уведомления» (cotphone_accounts.bot_prefs), с учётом
 *     режима «без звука» (bot_silent → disable_notification).
 *
 * Категории: messages | money | admin | instagram | system.
 */
const { query } = require('./db/pool');

const CATEGORIES = ['messages', 'money', 'admin', 'instagram', 'system'];
const BOT_TOKEN = process.env.BOT_TOKEN;
const API_URL = BOT_TOKEN ? `https://api.telegram.org/bot${BOT_TOKEN}` : null;

/** Сырая отправка сообщения ботом (без записи на телефон). */
async function sendBotMessage(tgId, html, { silent = false } = {}) {
  if (!API_URL || !tgId) return false;
  try {
    const res = await fetch(`${API_URL}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: tgId, text: html, parse_mode: 'HTML', disable_notification: !!silent }),
    });
    const data = await res.json();
    if (!data.ok) console.warn(`[phoneNotify] bot sendMessage failed for tg_id=${tgId}:`, data.description);
    return !!data.ok;
  } catch (e) {
    console.error('[phoneNotify] bot fetch error:', e.message);
    return false;
  }
}

// ── Текст бота → заголовок/текст для телефона ──────────────────
function decodeEntities(s) {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}
function stripEmoji(s) {
  return s.replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}️‍⃣]/gu, '');
}
function clean(s) {
  return stripEmoji(decodeEntities(String(s || '').replace(/<[^>]+>/g, ''))).replace(/[ \t]+/g, ' ').trim();
}
function fromBotText(html) {
  const lines = String(html || '').split('\n').map(clean).filter(Boolean);
  const title = (lines[0] || 'Уведомление').slice(0, 120);
  const body = lines.slice(1).join(' ').slice(0, 400);
  return { title, body };
}

// ── Пользователь / настройки ───────────────────────────────────
async function resolveUser({ userId, tgId }) {
  // Персонаж (теневой users-ряд, tg_id < 0): телефон — его, а бот пишет в личку
  // владельца аккаунта (bot_tg) с его настройками дублирования (account_id).
  const sel = `SELECT u.id, u.tg_id, COALESCE(o.tg_id, u.tg_id) AS bot_tg, COALESCE(u.owner_user_id, u.id) AS account_id,
                      (SELECT full_name FROM gov_applications g WHERE g.persona_user_id = u.id LIMIT 1) AS character_name,
                      (SELECT count(*)::int FROM gov_applications g WHERE g.user_id = COALESCE(u.owner_user_id, u.id)
                         AND g.persona_user_id IS NOT NULL AND g.deleted_at IS NULL) AS persona_count
               FROM users u LEFT JOIN users o ON o.id = u.owner_user_id`;
  if (userId) {
    const { rows } = await query(`${sel} WHERE u.id = $1`, [userId]);
    return rows[0] || null;
  }
  if (tgId) {
    const { rows } = await query(`${sel} WHERE u.tg_id = $1`, [String(tgId)]);
    return rows[0] || null;
  }
  return null;
}
async function getBotPrefs(userId) {
  const { rows } = await query('SELECT bot_prefs, bot_silent FROM cotphone_accounts WHERE user_id = $1', [userId]);
  const prefs = (rows[0] && rows[0].bot_prefs) || {};
  return { prefs, silent: !!(rows[0] && rows[0].bot_silent) };
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function hub() {
  // Ленивая загрузка — ws/hub.js тянет за собой middleware/auth и т.п.
  return require('./ws/hub');
}

/**
 * Доставить уведомление.
 * @param {object} n
 * @param {number} [n.userId]   внутренний id игрока (или tgId)
 * @param {number|string} [n.tgId]
 * @param {string} n.category   messages | money | admin | instagram | system
 * @param {string} n.app        приложение, которое откроется по тапу
 * @param {string} [n.title]    заголовок на телефоне (по умолчанию — из botText)
 * @param {string} [n.body]
 * @param {object} [n.data]     доп. данные (chatId, postId…)
 * @param {string} [n.botText]  HTML-текст для бота; без него в бота ничего не уходит
 * @param {boolean} [n.botAllowed=true] дополнительный запрет бота со стороны вызывающего
 * @param {boolean} [n.phone=true] записывать ли на телефон
 * @param {string} [n.group] ключ группы: непрочитанное уведомление этой группы обновляется, а не дублируется
 */
async function deliver(n) {
  try {
    const user = await resolveUser(n);
    if (!user) {
      // Игрок ещё ни разу не заходил в Mini App — только бот (если есть куда).
      if (n.tgId && Number(n.tgId) > 0 && n.botText && n.botAllowed !== false) await sendBotMessage(n.tgId, n.botText);
      return null;
    }
    const category = CATEGORIES.includes(n.category) ? n.category : 'system';
    const derived = n.botText ? fromBotText(n.botText) : { title: '', body: '' };
    const title = clean(n.title || derived.title || 'Уведомление').slice(0, 120);
    const body = clean(n.body != null ? n.body : derived.body).slice(0, 400);

    let notification = null;
    if (n.phone !== false && n.group) {
      // Группировка (например, все сообщения одного чата): обновляем непрочитанное
      // уведомление этой группы вместо новой карточки на каждое сообщение.
      const { rows } = await query(
        `UPDATE phone_notifications
         SET title = $3, body = $4, created_at = now(),
             data = jsonb_set(COALESCE(data, '{}'::jsonb), '{count}', to_jsonb(COALESCE((data->>'count')::int, 1) + 1))
         WHERE id = (
           SELECT id FROM phone_notifications
           WHERE user_id = $1 AND data->>'group' = $2 AND read_at IS NULL AND cleared_at IS NULL
             AND created_at > now() - interval '12 hours'
           ORDER BY id DESC LIMIT 1)
         RETURNING id, app, category, title, body, data, created_at, read_at`,
        [user.id, n.group, title, body || null]
      );
      if (rows[0]) {
        notification = rows[0];
        try { hub().sendTo(user.id, { type: 'phone-notification', notification }); } catch (e) { /* ws не поднят */ }
      }
    }
    if (n.phone !== false && !notification) {
      if (n.group) n.data = Object.assign({}, n.data || {}, { group: n.group, count: 1 });
      const { rows } = await query(
        `INSERT INTO phone_notifications (user_id, app, category, title, body, data)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, app, category, title, body, data, created_at, read_at`,
        [user.id, n.app || 'system', category, title, body || null, n.data ? JSON.stringify(n.data) : null]
      );
      notification = rows[0];
      try { hub().sendTo(user.id, { type: 'phone-notification', notification }); } catch (e) { /* ws не поднят */ }
    }

    if (n.botText && n.botAllowed !== false && user.bot_tg && Number(user.bot_tg) > 0) {
      const { prefs, silent } = await getBotPrefs(user.account_id);
      // Несколько персонажей — подписываем, к кому относится уведомление.
      const text = user.persona_count > 1 && user.character_name
        ? `<b>[${escapeHtml(user.character_name)}]</b>\n${n.botText}` : n.botText;
      if (prefs[category] !== false) await sendBotMessage(user.bot_tg, text, { silent });
    }
    return notification;
  } catch (e) {
    console.error('[phoneNotify] deliver failed:', e.message);
    return null;
  }
}

module.exports = { deliver, sendBotMessage, fromBotText, CATEGORIES };
