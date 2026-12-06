const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { query } = require('../db/pool');
const { sendTo, broadcastToChatParticipants } = require('../ws/hub');
const { notifyTelegramDm } = require('../notifications');

const router = express.Router();

// Юзернейм: 4–10 символов, только буквы/цифры/_, не может состоять только из цифр,
// должен начинаться с буквы или нижнего подчёркивания.
const HANDLE_RE = /^[a-zA-Z_][a-zA-Z0-9_]{3,9}$/;
const SYSTEM_USER_ID = 0; // служебный аккаунт "Telegram", см. schema.sql

function normalizeHandle(h) {
  return (h || '').trim().replace(/^@/, '');
}

// Разрешаем в качестве avatarUrl/photoUrl только относительные пути вида
// "/api/upload/<id>.<ext>", которые реально выдаёт POST /api/upload/image. Это
// предотвращает XSS/open-redirect, когда клиент присылает в поле произвольную
// строку (например, ' onerror=alert(1) или javascript:...), которая затем без
// экранирования атрибута вставляется во фронтенде в src="...".
const UPLOAD_URL_RE = /^\/api\/upload\/\d+\.(jpg|jpeg|png|webp|gif)$/;
function isValidUploadUrl(v) {
  return typeof v === 'string' && UPLOAD_URL_RE.test(v);
}

async function chatIdFor(userA, userB) {
  const a = Math.min(userA, userB);
  const b = Math.max(userA, userB);
  const existing = await query('SELECT id FROM tg_chats WHERE user_a = $1 AND user_b = $2', [a, b]);
  if (existing.rows.length > 0) return existing.rows[0].id;

  // Гонка процессов: между SELECT выше и INSERT ниже другой параллельный запрос
  // (например, оба собеседника открывают чат друг с другом одновременно, или
  // пользователь дважды быстро тапает "написать") мог успеть вставить строку
  // с тем же (user_a, user_b) первым — тогда наш INSERT падает с unique_violation
  // (23505) на UNIQUE (user_a, user_b), хотя чат уже существует. Ловим этот
  // конкретный код ошибки и просто дочитываем id только что созданной строки,
  // вместо того чтобы ронять запрос пользователя с 500.
  try {
    const created = await query(
      'INSERT INTO tg_chats (user_a, user_b) VALUES ($1, $2) RETURNING id',
      [a, b]
    );
    return created.rows[0].id;
  } catch (e) {
    if (e.code === '23505') {
      const retry = await query('SELECT id FROM tg_chats WHERE user_a = $1 AND user_b = $2', [a, b]);
      if (retry.rows.length > 0) return retry.rows[0].id;
    }
    throw e;
  }
}

// ────────────────────────────────────────────────────────────────
// ОНБОРДИНГ
// ────────────────────────────────────────────────────────────────

/**
 * POST /api/telegram/onboard
 * body: { displayName: string, handle: string }
 * Первый запуск: пользователь придумывает никнейм и @юз (3-10 букв/цифр/_).
 */
router.post('/onboard', requireAuth, async (req, res) => {
  const displayName = (req.body?.displayName || '').trim().slice(0, 40);
  const handle = normalizeHandle(req.body?.handle);

  if (!displayName) return res.status(400).json({ error: 'display_name_required' });
  if (!HANDLE_RE.test(handle)) return res.status(400).json({ error: 'invalid_handle' });

  try {
    // Регистрация (первый онбординг) разрешена только если у аккаунта есть
    // хотя бы один одобренный персонаж (gov_applications.status = 'approved').
    // Тех, кто уже прошёл онбординг раньше (до введения этого правила), это
    // не трогает — проверяем только на входе в сам онбординг.
    const approved = await query(
      `SELECT id FROM gov_applications WHERE persona_user_id = $1 AND status = 'approved' AND deleted_at IS NULL LIMIT 1`,
      [req.user.uid]
    );
    if (approved.rows.length === 0) {
      return res.status(403).json({ error: 'no_approved_character' });
    }

    const taken = await query(
      'SELECT user_id FROM tg_profiles WHERE lower(handle) = lower($1) AND user_id != $2',
      [handle, req.user.uid]
    );
    if (taken.rows.length > 0) return res.status(409).json({ error: 'handle_taken' });

    const { rows } = await query(
      `UPDATE tg_profiles SET display_name = $2, handle = $3, onboarded = true
       WHERE user_id = $1
       RETURNING user_id, display_name, handle, avatar_url, bio, onboarded`,
      [req.user.uid, displayName, handle]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'profile_not_found' });

    // Отправляем приветственное системное сообщение "Ваш аккаунт создан" — только один раз,
    // при первом онбординге (проверяем, нет ли уже такого чата).
    try {
      const chatId = await chatIdFor(req.user.uid, SYSTEM_USER_ID);
      const already = await query('SELECT id FROM tg_messages WHERE chat_id = $1 LIMIT 1', [chatId]);
      if (already.rows.length === 0) {
        const welcomeText = 'Ваш аккаунт создан. Добро пожаловать в Telegram — быстрый и безопасный мессенджер.';
        const { rows: msgRows } = await query(
          `INSERT INTO tg_messages (chat_id, sender_id, text, system)
           VALUES ($1, $2, $3, true)
           RETURNING id, sender_id, text, photo_url, system, sent_at, read_at`,
          [chatId, SYSTEM_USER_ID, welcomeText]
        );
        sendTo(req.user.uid, { type: 'message', chatId, message: msgRows[0] });
      }
    } catch (e) {
      console.error('[telegram/onboard] welcome message error:', e);
      // не блокируем онбординг из-за этого
    }

    return res.json({ profile: rows[0] });
  } catch (e) {
    console.error('[telegram/onboard] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// ПРОФИЛЬ
// ────────────────────────────────────────────────────────────────

/** GET /api/telegram/profile — мой профиль */
router.get('/profile', requireAuth, async (req, res) => {
  try {
    const { rows } = await query(
      'SELECT user_id, display_name, handle, avatar_url, bio, onboarded FROM tg_profiles WHERE user_id = $1',
      [req.user.uid]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    return res.json({ profile: rows[0] });
  } catch (e) {
    console.error('[telegram/profile GET] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * GET /api/telegram/users/:userId — публичный профиль другого пользователя
 * Возвращает только публичные поля (без приватных данных).
 */
router.get('/users/:userId', requireAuth, async (req, res) => {
  const targetId = parseInt(req.params.userId, 10);
  if (!targetId) return res.status(400).json({ error: 'invalid_user_id' });
  try {
    const { rows } = await query(
      'SELECT user_id, display_name, handle, avatar_url, bio FROM tg_profiles WHERE user_id = $1',
      [targetId]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    return res.json({ profile: rows[0] });
  } catch (e) {
    console.error('[telegram/users GET] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * PATCH /api/telegram/profile
 * body: { displayName?, handle?, avatarUrl?, bio? }
 */
router.patch('/profile', requireAuth, async (req, res) => {
  const fields = [];
  const values = [];
  let idx = 2;

  if (req.body?.displayName !== undefined) {
    const v = req.body.displayName.trim().slice(0, 40);
    if (!v) return res.status(400).json({ error: 'display_name_required' });
    fields.push(`display_name = $${idx++}`);
    values.push(v);
  }
  if (req.body?.handle !== undefined) {
    const v = normalizeHandle(req.body.handle);
    if (!HANDLE_RE.test(v)) return res.status(400).json({ error: 'invalid_handle' });
    try {
      const taken = await query(
        'SELECT user_id FROM tg_profiles WHERE lower(handle) = lower($1) AND user_id != $2',
        [v, req.user.uid]
      );
      if (taken.rows.length > 0) return res.status(409).json({ error: 'handle_taken' });
    } catch (e) {
      console.error('[telegram/profile PATCH] handle check error:', e);
      return res.status(500).json({ error: 'server_error' });
    }
    fields.push(`handle = $${idx++}`);
    values.push(v);
  }
  if (req.body?.avatarUrl !== undefined) {
    const v = req.body.avatarUrl;
    if (v !== null && !isValidUploadUrl(v)) {
      return res.status(400).json({ error: 'invalid_avatar_url' });
    }
    fields.push(`avatar_url = $${idx++}`);
    values.push(v);
  }
  if (req.body?.bio !== undefined) {
    fields.push(`bio = $${idx++}`);
    values.push(String(req.body.bio).slice(0, 200));
  }

  if (fields.length === 0) return res.status(400).json({ error: 'nothing_to_update' });

  try {
    const { rows } = await query(
      `UPDATE tg_profiles SET ${fields.join(', ')} WHERE user_id = $1
       RETURNING user_id, display_name, handle, avatar_url, bio, onboarded`,
      [req.user.uid, ...values]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    return res.json({ profile: rows[0] });
  } catch (e) {
    console.error('[telegram/profile PATCH] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// ПОИСК
// ────────────────────────────────────────────────────────────────

/** GET /api/telegram/search?q=handle — поиск пользователей по @юзу (частичное совпадение) */
router.get('/search', requireAuth, async (req, res) => {
  const q = normalizeHandle(req.query.q || '');
  if (q.length < 1) return res.json({ results: [] });
  try {
    const { rows } = await query(
      `SELECT user_id, display_name, handle, avatar_url, is_online
       FROM tg_profiles
       WHERE handle ILIKE $1 AND user_id != $2 AND onboarded = true
       ORDER BY handle ASC
       LIMIT 20`,
      [`%${q}%`, req.user.uid]
    );
    return res.json({ results: rows });
  } catch (e) {
    console.error('[telegram/search] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// ЧАТЫ
// ────────────────────────────────────────────────────────────────

/** GET /api/telegram/chats — список моих чатов с последним сообщением и unread-счётчиком */
router.get('/chats', requireAuth, async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT
         c.id AS chat_id,
         other.user_id AS other_user_id,
         other.display_name AS other_name,
         other.handle AS other_handle,
         other.avatar_url AS other_avatar,
         other.is_online AS other_online,
         other.last_online_at AS other_last_online,
         lm.text AS last_text,
         lm.photo_url AS last_photo,
         lm.sender_id AS last_sender_id,
         lm.sent_at AS last_sent_at,
         lm.system AS last_system,
         (SELECT count(*) FROM tg_messages m
            WHERE m.chat_id = c.id AND m.sender_id != $1 AND m.read_at IS NULL) AS unread_count,
         (wn.id IS NOT NULL) AS other_has_nft,
         wn.model_slug AS other_nft_model_slug
       FROM tg_chats c
       JOIN tg_profiles other ON other.user_id = (CASE WHEN c.user_a = $1 THEN c.user_b ELSE c.user_a END)
       LEFT JOIN LATERAL (
         SELECT text, photo_url, sender_id, sent_at, system
         FROM tg_messages WHERE chat_id = c.id
         ORDER BY sent_at DESC LIMIT 1
       ) lm ON true
       LEFT JOIN LATERAL (
         SELECT id, model_slug FROM user_nfts
         WHERE user_id = other.user_id AND is_worn = true LIMIT 1
       ) wn ON true
       WHERE c.user_a = $1 OR c.user_b = $1
       ORDER BY COALESCE(lm.sent_at, c.created_at) DESC`,
      [req.user.uid]
    );
    return res.json({ chats: rows });
  } catch (e) {
    console.error('[telegram/chats] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * POST /api/telegram/chats/open
 * body: { handle: string }  — находит или создаёт чат с пользователем по его @юзу
 */
router.post('/chats/open', requireAuth, async (req, res) => {
  const handle = normalizeHandle(req.body?.handle);
  if (!handle) return res.status(400).json({ error: 'handle_required' });
  try {
    const { rows } = await query(
      'SELECT user_id FROM tg_profiles WHERE lower(handle) = lower($1)',
      [handle]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'user_not_found' });
    const otherId = rows[0].user_id;
    if (otherId === req.user.uid) return res.status(400).json({ error: 'cannot_chat_self' });

    const chatId = await chatIdFor(req.user.uid, otherId);
    return res.json({ chatId });
  } catch (e) {
    console.error('[telegram/chats/open] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** GET /api/telegram/chats/:chatId/messages?before=<id>&limit=50 — история (пагинация назад) */
router.get('/chats/:chatId/messages', requireAuth, async (req, res) => {
  const chatId = parseInt(req.params.chatId, 10);
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, 100);
  const before = req.query.before ? parseInt(req.query.before, 10) : null;

  try {
    const membership = await query(
      'SELECT id FROM tg_chats WHERE id = $1 AND (user_a = $2 OR user_b = $2)',
      [chatId, req.user.uid]
    );
    if (membership.rows.length === 0) return res.status(403).json({ error: 'not_a_member' });

    const params = [chatId];
    let sql = `SELECT id, sender_id, text, photo_url, system, sent_at, read_at
               FROM tg_messages WHERE chat_id = $1`;
    if (before) {
      sql += ` AND id < $2`;
      params.push(before);
    }
    // limit параметризован, а не вставлен в строку — раньше здесь была SQL-инъекция.
    params.push(limit);
    sql += ` ORDER BY id DESC LIMIT $${params.length}`;

    const { rows } = await query(sql, params);
    return res.json({ messages: rows.reverse() });
  } catch (e) {
    console.error('[telegram/messages] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * POST /api/telegram/chats/:chatId/messages
 * body: { text?: string, photoUrl?: string }
 */
router.post('/chats/:chatId/messages', requireAuth, async (req, res) => {
  const chatId = parseInt(req.params.chatId, 10);
  const text = (req.body?.text || '').trim().slice(0, 4000);
  const photoUrl = req.body?.photoUrl || null;

  if (!text && !photoUrl) return res.status(400).json({ error: 'empty_message' });
  if (photoUrl && !isValidUploadUrl(photoUrl)) {
    return res.status(400).json({ error: 'invalid_photo_url' });
  }

  try {
    const membership = await query(
      'SELECT user_a, user_b FROM tg_chats WHERE id = $1 AND (user_a = $2 OR user_b = $2)',
      [chatId, req.user.uid]
    );
    if (membership.rows.length === 0) return res.status(403).json({ error: 'not_a_member' });
    const { user_a, user_b } = membership.rows[0];
    const recipientId = user_a === req.user.uid ? user_b : user_a;

    const { rows } = await query(
      `INSERT INTO tg_messages (chat_id, sender_id, text, photo_url)
       VALUES ($1, $2, $3, $4)
       RETURNING id, sender_id, text, photo_url, system, sent_at, read_at`,
      [chatId, req.user.uid, text || null, photoUrl]
    );
    const message = rows[0];

    // excludeUserId = req.user.uid: отправитель уже получает своё сообщение как HTTP-ответ
    // этого запроса и рисует его оптимистично на клиенте. Если не исключить его здесь,
    // то следом прилетает то же самое сообщение ещё раз по WebSocket — на клиенте это даёт
    // задвоенный бабл (особенно заметно с фото) и лишний повторный "прыжок" анимации.
    broadcastToChatParticipants(chatId, { type: 'message', chatId, message }, req.user.uid);

    // Уведомление получателю в реальный Telegram через бота (как для переводов
    // в wallet.js) — после ответа, асинхронно, не блокируем отправку сообщения.
    // Не шлём служебному системному аккаунту (SYSTEM_USER_ID) — у него нет
    // настоящего пользователя за спиной.
    if (recipientId !== SYSTEM_USER_ID) {
      setImmediate(async () => {
        try {
          // Телефон получает уведомление всегда; флаг notify_telegram_dm
          // ограничивает только дубль в бота (раньше без строки настроек не было ничего).
          const notifRes = await query(
            `SELECT u.tg_id, ns.notify_telegram_dm
             FROM users u LEFT JOIN user_notification_settings ns ON ns.user_id = u.id
             WHERE u.id = $1`,
            [recipientId]
          );
          const nr = notifRes.rows[0];
          if (nr && nr.tg_id) {
            const senderRes = await query(
              'SELECT display_name, handle FROM tg_profiles WHERE user_id = $1',
              [req.user.uid]
            );
            const s = senderRes.rows[0] || {};
            await notifyTelegramDm({
              recipientTgId: nr.tg_id,
              senderDisplayName: s.display_name || s.handle || 'Пользователь',
              senderHandle: s.handle || '',
              messageText: text || '',
              hasPhoto: !!photoUrl,
              chatId,
              botAllowed: nr.notify_telegram_dm !== false,
            });
          }
        } catch (e) {
          console.error('[telegram/messages POST] notification error:', e.message);
        }
      });
    }

    return res.status(201).json({ message });
  } catch (e) {
    console.error('[telegram/messages POST] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

module.exports = router;
