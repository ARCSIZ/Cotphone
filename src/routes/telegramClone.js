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
const AUDIO_URL_RE = /^\/api\/upload\/\d+\.(webm|ogg|m4a|mp3|aac)$/;

/** Журнал сообщений для администрации (не блокирует основное действие). */
function logMsg(chatId, messageId, actorId, action, before, after, meta) {
  query(
    `INSERT INTO tg_message_log (chat_id, message_id, actor_id, action, text_before, text_after, meta) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [chatId || null, messageId || null, actorId || null, action, before || null, after || null, meta ? JSON.stringify(meta) : null]
  ).catch((e) => console.error('[telegram] log failed:', e.message));
}

/** Участник ли пользователь чата. Возвращает строку участника + чат или null. */
async function membership(chatId, userId) {
  const { rows } = await query(
    `SELECT m.*, c.kind, c.title, c.owner_id, c.user_a, c.user_b
     FROM tg_chat_members m JOIN tg_chats c ON c.id = m.chat_id
     WHERE m.chat_id = $1 AND m.user_id = $2`,
    [chatId, userId]
  );
  return rows[0] || null;
}

async function chatIdFor(userA, userB) {
  const id = await chatIdForRaw(userA, userB);
  await query(
    `INSERT INTO tg_chat_members (chat_id, user_id) VALUES ($1, $2), ($1, $3) ON CONFLICT DO NOTHING`,
    [id, userA, userB]
  );
  return id;
}
async function chatIdForRaw(userA, userB) {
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
         c.id AS chat_id, c.kind, m.archived, c.owner_id,
         other.user_id AS other_user_id,
         CASE WHEN c.kind = 'group' THEN c.title ELSE other.display_name END AS other_name,
         other.handle AS other_handle,
         CASE WHEN c.kind = 'group' THEN c.avatar_url ELSE other.avatar_url END AS other_avatar,
         other.is_online AS other_online,
         other.last_online_at AS other_last_online,
         (SELECT count(*)::int FROM tg_chat_members mm WHERE mm.chat_id = c.id) AS members_count,
         lm.text AS last_text,
         lm.photo_url AS last_photo,
         (lm.voice_url IS NOT NULL) AS last_voice,
         lm.sender_id AS last_sender_id,
         sp.display_name AS last_sender_name,
         lm.sent_at AS last_sent_at,
         lm.system AS last_system,
         (SELECT count(*) FROM tg_messages x
            WHERE x.chat_id = c.id AND x.sender_id != $1 AND x.id > m.last_read_id AND x.id > m.cleared_before_id
              AND x.deleted_at IS NULL
              AND (c.kind = 'group' OR x.read_at IS NULL)
              AND NOT EXISTS (SELECT 1 FROM tg_message_hidden h WHERE h.message_id = x.id AND h.user_id = $1)) AS unread_count,
         (wn.id IS NOT NULL) AS other_has_nft,
         wn.model_slug AS other_nft_model_slug
       FROM tg_chat_members m
       JOIN tg_chats c ON c.id = m.chat_id
       LEFT JOIN tg_profiles other ON c.kind = 'dm'
         AND other.user_id = (CASE WHEN c.user_a = $1 THEN c.user_b ELSE c.user_a END)
       LEFT JOIN LATERAL (
         SELECT text, photo_url, voice_url, sender_id, sent_at, system
         FROM tg_messages x WHERE x.chat_id = c.id AND x.deleted_at IS NULL AND x.id > m.cleared_before_id
           AND NOT EXISTS (SELECT 1 FROM tg_message_hidden h WHERE h.message_id = x.id AND h.user_id = $1)
         ORDER BY x.id DESC LIMIT 1
       ) lm ON true
       LEFT JOIN tg_profiles sp ON sp.user_id = lm.sender_id
       LEFT JOIN LATERAL (
         SELECT id, model_slug FROM user_nfts
         WHERE user_id = other.user_id AND is_worn = true LIMIT 1
       ) wn ON true
       WHERE m.user_id = $1 AND m.hidden = FALSE AND (c.kind = 'group' OR other.user_id IS NOT NULL)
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
    await query('UPDATE tg_chat_members SET hidden = FALSE WHERE chat_id = $1 AND user_id = $2', [chatId, req.user.uid]);
    return res.json({ chatId });
  } catch (e) {
    console.error('[telegram/chats/open] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

const MSG_COLS = `m.id, m.sender_id, m.text, m.photo_url, m.system, m.sent_at, m.read_at,
  m.reply_to_id, m.fwd_name, m.fwd_handle, m.voice_url, m.voice_duration, m.edited_at,
  sp.display_name AS sender_name, sp.handle AS sender_handle, sp.avatar_url AS sender_avatar,
  r.text AS reply_text, r.photo_url AS reply_photo, (r.voice_url IS NOT NULL) AS reply_voice, rp.display_name AS reply_sender_name,
  (r.deleted_at IS NOT NULL) AS reply_deleted`;
const MSG_JOINS = `LEFT JOIN tg_profiles sp ON sp.user_id = m.sender_id
  LEFT JOIN tg_messages r ON r.id = m.reply_to_id
  LEFT JOIN tg_profiles rp ON rp.user_id = r.sender_id`;

/** Одно сообщение в полном виде (для ответа клиенту и рассылки по WS). */
async function fullMessage(id) {
  const { rows } = await query(`SELECT ${MSG_COLS} FROM tg_messages m ${MSG_JOINS} WHERE m.id = $1`, [id]);
  return rows[0] || null;
}

/** GET /api/telegram/chats/:chatId/messages?before=<id>&limit=50 — история (пагинация назад) */
router.get('/chats/:chatId/messages', requireAuth, async (req, res) => {
  const chatId = parseInt(req.params.chatId, 10);
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, 100);
  const before = req.query.before ? parseInt(req.query.before, 10) : null;

  try {
    const mem = await membership(chatId, req.user.uid);
    if (!mem) return res.status(403).json({ error: 'not_a_member' });

    const params = [chatId, req.user.uid, mem.cleared_before_id];
    let sql = `SELECT ${MSG_COLS},
                 CASE WHEN m.read_at IS NOT NULL THEN m.read_at
                      WHEN EXISTS (SELECT 1 FROM tg_chat_members o WHERE o.chat_id = m.chat_id AND o.user_id <> m.sender_id AND o.last_read_id >= m.id) THEN m.sent_at
                 END AS read_at
               FROM tg_messages m ${MSG_JOINS}
               WHERE m.chat_id = $1 AND m.deleted_at IS NULL AND m.id > $3
                 AND NOT EXISTS (SELECT 1 FROM tg_message_hidden h WHERE h.message_id = m.id AND h.user_id = $2)`;
    if (before) {
      params.push(before);
      sql += ` AND m.id < $${params.length}`;
    }
    params.push(limit);
    sql += ` ORDER BY m.id DESC LIMIT $${params.length}`;

    const { rows } = await query(sql, params);
    return res.json({ messages: rows.reverse(), chat: { kind: mem.kind, title: mem.title, ownerId: mem.owner_id } });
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
  const voiceUrl = req.body?.voiceUrl || null;
  const voiceDuration = Math.max(1, Math.min(600, parseInt(req.body?.voiceDuration, 10) || 1));
  const replyToId = req.body?.replyToId ? parseInt(req.body.replyToId, 10) : null;

  if (!text && !photoUrl && !voiceUrl) return res.status(400).json({ error: 'empty_message' });
  if (photoUrl && !isValidUploadUrl(photoUrl)) {
    return res.status(400).json({ error: 'invalid_photo_url' });
  }
  if (voiceUrl && !AUDIO_URL_RE.test(String(voiceUrl))) return res.status(400).json({ error: 'invalid_voice_url' });

  try {
    const mem = await membership(chatId, req.user.uid);
    if (!mem) return res.status(403).json({ error: 'not_a_member' });
    const recipientId = mem.kind === 'dm' ? (Number(mem.user_a) === Number(req.user.uid) ? mem.user_b : mem.user_a) : null;
    let validReply = null;
    if (replyToId) {
      const r = await query('SELECT id FROM tg_messages WHERE id = $1 AND chat_id = $2', [replyToId, chatId]);
      validReply = r.rows.length ? replyToId : null;
    }

    const ins = await query(
      `INSERT INTO tg_messages (chat_id, sender_id, text, photo_url, voice_url, voice_duration, reply_to_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id`,
      [chatId, req.user.uid, text || null, photoUrl, voiceUrl, voiceUrl ? voiceDuration : null, validReply]
    );
    // Чат снова виден у всех, кто его удалил из списка
    await query('UPDATE tg_chat_members SET hidden = FALSE WHERE chat_id = $1 AND hidden = TRUE', [chatId]);
    await query('UPDATE tg_chat_members SET last_read_id = $3 WHERE chat_id = $1 AND user_id = $2', [chatId, req.user.uid, ins.rows[0].id]);
    const message = await fullMessage(ins.rows[0].id);
    logMsg(chatId, message.id, req.user.uid, 'send', null, text || (photoUrl ? '[фото]' : '[голосовое]'), { photoUrl, voiceUrl, replyToId: validReply });

    broadcastToChatParticipants(chatId, { type: 'message', chatId, message }, req.user.uid);

    if (mem.kind === 'group') {
      setImmediate(() => notifyGroupMembers(chatId, req.user.uid, mem.title, text, !!photoUrl, !!voiceUrl).catch(() => {}));
      return res.status(201).json({ message });
    }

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


// ════════════════════════════════════════════════════════════════
// Группы, пересылка, правка/удаление, архив, «прочитать все»
// ════════════════════════════════════════════════════════════════
async function notifyGroupMembers(chatId, senderId, title, text, hasPhoto, hasVoice) {
  const { rows } = await query(
    `SELECT m.user_id, u.tg_id, ns.notify_telegram_dm
     FROM tg_chat_members m JOIN users u ON u.id = m.user_id
     LEFT JOIN user_notification_settings ns ON ns.user_id = m.user_id
     WHERE m.chat_id = $1 AND m.user_id <> $2 AND m.user_id <> $3`,
    [chatId, senderId, SYSTEM_USER_ID]
  );
  if (!rows.length) return;
  const sp = await query('SELECT display_name, handle FROM tg_profiles WHERE user_id = $1', [senderId]);
  const s = sp.rows[0] || {};
  for (const r of rows) {
    if (!r.tg_id) continue;
    await notifyTelegramDm({
      recipientTgId: r.tg_id,
      senderDisplayName: `${title || 'Группа'} · ${s.display_name || s.handle || 'Участник'}`,
      senderHandle: s.handle || '',
      messageText: text || (hasVoice ? 'Голосовое сообщение' : ''),
      hasPhoto,
      chatId,
      botAllowed: r.notify_telegram_dm !== false,
    }).catch(() => {});
  }
}

async function systemMessage(chatId, text) {
  const ins = await query(
    `INSERT INTO tg_messages (chat_id, sender_id, text, system) VALUES ($1, $2, $3, TRUE) RETURNING id`,
    [chatId, SYSTEM_USER_ID, text]
  );
  const message = await fullMessage(ins.rows[0].id);
  broadcastToChatParticipants(chatId, { type: 'message', chatId, message });
  return message;
}

async function profileName(userId) {
  const r = await query('SELECT display_name, handle FROM tg_profiles WHERE user_id = $1', [userId]);
  return r.rows[0] ? (r.rows[0].display_name || '@' + r.rows[0].handle) : 'Участник';
}

/** POST /api/telegram/groups { title, handles: ["nick", ...] } — новая группа */
router.post('/groups', requireAuth, async (req, res) => {
  const title = String(req.body?.title || '').trim().slice(0, 64);
  const handles = Array.isArray(req.body?.handles) ? req.body.handles.map(normalizeHandle).filter(Boolean).slice(0, 50) : [];
  if (title.length < 1) return res.status(400).json({ error: 'title_required' });
  try {
    const found = handles.length
      ? (await query(`SELECT user_id FROM tg_profiles WHERE lower(handle) = ANY($1::text[]) AND user_id <> $2`, [handles.map((h) => h.toLowerCase()), req.user.uid])).rows.map((r) => Number(r.user_id))
      : [];
    if (!found.length) return res.status(400).json({ error: 'members_required' });
    const c = await query(`INSERT INTO tg_chats (kind, title, owner_id) VALUES ('group', $1, $2) RETURNING id`, [title, req.user.uid]);
    const chatId = Number(c.rows[0].id);
    await query(`INSERT INTO tg_chat_members (chat_id, user_id, role) VALUES ($1, $2, 'owner')`, [chatId, req.user.uid]);
    for (const uid of found) await query(`INSERT INTO tg_chat_members (chat_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [chatId, uid]);
    logMsg(chatId, null, req.user.uid, 'group_create', null, title, { members: found });
    await systemMessage(chatId, `${await profileName(req.user.uid)} создал(а) группу «${title}»`);
    return res.status(201).json({ chatId });
  } catch (e) {
    console.error('[telegram/groups] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** GET /api/telegram/chats/:chatId/info — участники группы / собеседник */
router.get('/chats/:chatId/info', requireAuth, async (req, res) => {
  const chatId = parseInt(req.params.chatId, 10);
  try {
    const mem = await membership(chatId, req.user.uid);
    if (!mem) return res.status(403).json({ error: 'not_a_member' });
    const { rows } = await query(
      `SELECT m.user_id, m.role, p.display_name, p.handle, p.avatar_url, p.is_online
       FROM tg_chat_members m LEFT JOIN tg_profiles p ON p.user_id = m.user_id
       WHERE m.chat_id = $1 ORDER BY (m.role = 'owner') DESC, p.display_name`,
      [chatId]
    );
    return res.json({ kind: mem.kind, title: mem.title, ownerId: mem.owner_id, myRole: mem.role, members: rows });
  } catch (e) {
    console.error('[telegram/info] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/telegram/chats/:chatId/members { handle } — добавить в группу (владелец) */
router.post('/chats/:chatId/members', requireAuth, async (req, res) => {
  const chatId = parseInt(req.params.chatId, 10);
  try {
    const mem = await membership(chatId, req.user.uid);
    if (!mem || mem.kind !== 'group') return res.status(403).json({ error: 'not_a_member' });
    if (mem.role !== 'owner') return res.status(403).json({ error: 'owner_only' });
    const u = await query('SELECT user_id FROM tg_profiles WHERE lower(handle) = lower($1)', [normalizeHandle(req.body?.handle)]);
    if (!u.rows.length) return res.status(404).json({ error: 'user_not_found' });
    const uid = Number(u.rows[0].user_id);
    const ins = await query(`INSERT INTO tg_chat_members (chat_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING user_id`, [chatId, uid]);
    if (!ins.rows.length) return res.status(409).json({ error: 'already_member' });
    logMsg(chatId, null, req.user.uid, 'group_add', null, null, { userId: uid });
    await systemMessage(chatId, `${await profileName(req.user.uid)} добавил(а) ${await profileName(uid)}`);
    return res.json({ ok: true });
  } catch (e) {
    console.error('[telegram/members] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** PATCH /api/telegram/chats/:chatId { title } — переименовать группу (владелец) */
router.patch('/chats/:chatId', requireAuth, async (req, res) => {
  const chatId = parseInt(req.params.chatId, 10);
  const title = String(req.body?.title || '').trim().slice(0, 64);
  if (!title) return res.status(400).json({ error: 'title_required' });
  try {
    const mem = await membership(chatId, req.user.uid);
    if (!mem || mem.kind !== 'group') return res.status(403).json({ error: 'not_a_member' });
    if (mem.role !== 'owner') return res.status(403).json({ error: 'owner_only' });
    await query('UPDATE tg_chats SET title = $2 WHERE id = $1', [chatId, title]);
    logMsg(chatId, null, req.user.uid, 'group_rename', mem.title, title);
    await systemMessage(chatId, `Группа переименована в «${title}»`);
    return res.json({ ok: true });
  } catch (e) {
    console.error('[telegram/rename] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/telegram/messages/forward { messageIds: [], toChatIds: [] } */
router.post('/messages/forward', requireAuth, async (req, res) => {
  const ids = (Array.isArray(req.body?.messageIds) ? req.body.messageIds : []).map((x) => parseInt(x, 10)).filter(Number.isInteger).slice(0, 50);
  const targets = (Array.isArray(req.body?.toChatIds) ? req.body.toChatIds : [req.body?.toChatId]).map((x) => parseInt(x, 10)).filter(Number.isInteger).slice(0, 10);
  if (!ids.length || !targets.length) return res.status(400).json({ error: 'invalid_params' });
  try {
    const src = await query(
      `SELECT m.*, p.display_name, p.handle FROM tg_messages m LEFT JOIN tg_profiles p ON p.user_id = m.sender_id
       WHERE m.id = ANY($1::bigint[]) AND m.deleted_at IS NULL ORDER BY m.id`,
      [ids]
    );
    // Переслать можно только из чатов, где ты участник
    const okChats = new Set();
    for (const m of src.rows) {
      if (!okChats.has(Number(m.chat_id)) && await membership(m.chat_id, req.user.uid)) okChats.add(Number(m.chat_id));
    }
    const msgs = src.rows.filter((m) => okChats.has(Number(m.chat_id)) && !m.system);
    if (!msgs.length) return res.status(404).json({ error: 'not_found' });
    let sent = 0;
    for (const chatId of targets) {
      if (!(await membership(chatId, req.user.uid))) continue;
      for (const m of msgs) {
        const ins = await query(
          `INSERT INTO tg_messages (chat_id, sender_id, text, photo_url, voice_url, voice_duration, fwd_name, fwd_handle)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
          [chatId, req.user.uid, m.text, m.photo_url, m.voice_url, m.voice_duration, m.fwd_name || m.display_name || 'Пользователь', m.fwd_handle || m.handle || null]
        );
        const message = await fullMessage(ins.rows[0].id);
        logMsg(chatId, message.id, req.user.uid, 'forward', null, m.text, { fromMessageId: m.id, fromChatId: m.chat_id });
        broadcastToChatParticipants(chatId, { type: 'message', chatId, message });
        sent++;
      }
      await query('UPDATE tg_chat_members SET hidden = FALSE WHERE chat_id = $1', [chatId]);
    }
    return res.json({ ok: true, sent });
  } catch (e) {
    console.error('[telegram/forward] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** PATCH /api/telegram/messages/:id { text } — изменить своё сообщение (48 часов) */
router.patch('/messages/:id(\\d+)', requireAuth, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const text = String(req.body?.text || '').trim().slice(0, 4000);
  if (!text) return res.status(400).json({ error: 'empty_message' });
  try {
    const { rows } = await query('SELECT * FROM tg_messages WHERE id = $1', [id]);
    const m = rows[0];
    if (!m || m.deleted_at) return res.status(404).json({ error: 'not_found' });
    if (Number(m.sender_id) !== Number(req.user.uid) || m.system) return res.status(403).json({ error: 'not_yours' });
    if (m.fwd_name) return res.status(409).json({ error: 'forwarded_not_editable' });
    if (Date.now() - new Date(m.sent_at).getTime() > 48 * 3600 * 1000) return res.status(409).json({ error: 'edit_window_passed' });
    if (!m.text && !m.photo_url) return res.status(409).json({ error: 'not_editable' });
    await query('UPDATE tg_messages SET text = $2, edited_at = now() WHERE id = $1', [id, text]);
    logMsg(m.chat_id, id, req.user.uid, 'edit', m.text, text);
    const message = await fullMessage(id);
    broadcastToChatParticipants(m.chat_id, { type: 'message_edited', chatId: Number(m.chat_id), message });
    return res.json({ message });
  } catch (e) {
    console.error('[telegram/edit] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/telegram/messages/delete { messageIds: [], forAll: bool } */
router.post('/messages/delete', requireAuth, async (req, res) => {
  const ids = (Array.isArray(req.body?.messageIds) ? req.body.messageIds : []).map((x) => parseInt(x, 10)).filter(Number.isInteger).slice(0, 100);
  const forAll = !!req.body?.forAll;
  if (!ids.length) return res.status(400).json({ error: 'invalid_params' });
  try {
    const { rows } = await query('SELECT id, chat_id, sender_id, text, system FROM tg_messages WHERE id = ANY($1::bigint[]) AND deleted_at IS NULL', [ids]);
    const deletedAll = [];
    for (const m of rows) {
      if (!(await membership(m.chat_id, req.user.uid))) continue;
      if (forAll && Number(m.sender_id) === Number(req.user.uid) && !m.system) {
        await query('UPDATE tg_messages SET deleted_at = now() WHERE id = $1', [m.id]);
        logMsg(m.chat_id, m.id, req.user.uid, 'delete_all', m.text, null);
        deletedAll.push(m);
      } else {
        await query('INSERT INTO tg_message_hidden (message_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [m.id, req.user.uid]);
        logMsg(m.chat_id, m.id, req.user.uid, 'delete_me', m.text, null);
      }
    }
    const byChat = new Map();
    deletedAll.forEach((m) => { const k = Number(m.chat_id); if (!byChat.has(k)) byChat.set(k, []); byChat.get(k).push(Number(m.id)); });
    for (const [chatId, mids] of byChat) broadcastToChatParticipants(chatId, { type: 'message_deleted', chatId, messageIds: mids });
    return res.json({ ok: true, deletedForAll: deletedAll.map((m) => Number(m.id)) });
  } catch (e) {
    console.error('[telegram/delete] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/telegram/chats/read-all — отметить все чаты прочитанными */
router.post('/chats/read-all', requireAuth, async (req, res) => {
  try {
    await query(
      `UPDATE tg_chat_members m SET last_read_id = GREATEST(m.last_read_id, COALESCE((SELECT max(id) FROM tg_messages x WHERE x.chat_id = m.chat_id), 0))
       WHERE m.user_id = $1`,
      [req.user.uid]
    );
    const chats = await query(
      `UPDATE tg_messages x SET read_at = now() FROM tg_chat_members m
       WHERE m.user_id = $1 AND x.chat_id = m.chat_id AND x.sender_id <> $1 AND x.read_at IS NULL
       RETURNING x.chat_id`,
      [req.user.uid]
    ).catch(() => ({ rows: [] }));
    for (const r of [...new Map((chats.rows || []).map((x) => [String(x.chat_id), x])).values()]) broadcastToChatParticipants(r.chat_id, { type: 'read', chatId: Number(r.chat_id), userId: req.user.uid }, req.user.uid);
    return res.json({ ok: true });
  } catch (e) {
    console.error('[telegram/read-all] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/telegram/chats/archive { chatIds: [], archived: bool } */
router.post('/chats/archive', requireAuth, async (req, res) => {
  const ids = (Array.isArray(req.body?.chatIds) ? req.body.chatIds : []).map((x) => parseInt(x, 10)).filter(Number.isInteger);
  if (!ids.length) return res.status(400).json({ error: 'invalid_params' });
  try {
    await query('UPDATE tg_chat_members SET archived = $3 WHERE user_id = $1 AND chat_id = ANY($2::bigint[])', [req.user.uid, ids, req.body?.archived !== false]);
    return res.json({ ok: true });
  } catch (e) {
    console.error('[telegram/archive] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/telegram/chats/delete { chatIds: [] } — удалить чат у себя (группу — выйти) */
router.post('/chats/delete', requireAuth, async (req, res) => {
  const ids = (Array.isArray(req.body?.chatIds) ? req.body.chatIds : []).map((x) => parseInt(x, 10)).filter(Number.isInteger).slice(0, 50);
  if (!ids.length) return res.status(400).json({ error: 'invalid_params' });
  try {
    for (const chatId of ids) {
      const mem = await membership(chatId, req.user.uid);
      if (!mem) continue;
      if (mem.kind === 'group') {
        await query('DELETE FROM tg_chat_members WHERE chat_id = $1 AND user_id = $2', [chatId, req.user.uid]);
        logMsg(chatId, null, req.user.uid, 'group_leave');
        await systemMessage(chatId, `${await profileName(req.user.uid)} покинул(а) группу`);
        if (mem.role === 'owner') {
          // Права владельца переходят самому старому участнику
          await query(`UPDATE tg_chat_members SET role = 'owner' WHERE (chat_id, user_id) = (SELECT chat_id, user_id FROM tg_chat_members WHERE chat_id = $1 ORDER BY joined_at LIMIT 1)`, [chatId]);
          await query(`UPDATE tg_chats SET owner_id = (SELECT user_id FROM tg_chat_members WHERE chat_id = $1 AND role = 'owner' LIMIT 1) WHERE id = $1`, [chatId]);
        }
      } else {
        await query(
          `UPDATE tg_chat_members SET hidden = TRUE, archived = FALSE,
             cleared_before_id = COALESCE((SELECT max(id) FROM tg_messages WHERE chat_id = $1), 0)
           WHERE chat_id = $1 AND user_id = $2`,
          [chatId, req.user.uid]
        );
        logMsg(chatId, null, req.user.uid, 'chat_delete');
      }
    }
    return res.json({ ok: true });
  } catch (e) {
    console.error('[telegram/chats/delete] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

module.exports = router;
