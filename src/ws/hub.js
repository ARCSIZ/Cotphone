/**
 * WebSocket-хаб для Telegram-клона.
 *
 * Протокол (JSON-сообщения в обе стороны):
 *
 * Клиент → сервер:
 *   { type: 'auth', token: '<JWT>' }                         — обязательное первое сообщение
 *   { type: 'typing', chatId: 123 }                           — "я печатаю" (сервер сам гасит через 4с)
 *   { type: 'stop_typing', chatId: 123 }
 *   { type: 'read', chatId: 123 }                             — я прочитал все сообщения в чате
 *
 * Сервер → клиент:
 *   { type: 'auth_ok', userId: 1 }
 *   { type: 'auth_error' }
 *   { type: 'presence', userId: 5, online: true, lastOnlineAt: '...' }
 *   { type: 'typing', chatId: 123, userId: 5 }
 *   { type: 'stop_typing', chatId: 123, userId: 5 }
 *   { type: 'message', chatId: 123, message: {...} }          — новое сообщение (обеим сторонам)
 *   { type: 'read', chatId: 123, userId: 5, readAt: '...' }   — кто-то прочитал сообщения
 */
const { query } = require('../db/pool');
const jwt = require('jsonwebtoken');

// Тот же секрет, что и у HTTP-авторизации (вместе с её проверкой на старте) —
// раньше здесь был свой тихий фолбэк на общеизвестную строку.
const { SECRET: JWT_SECRET } = require('../middleware/auth');
const TYPING_TIMEOUT_MS = 4000;

// userId -> Set<WebSocket>  (пользователь может быть открыт в нескольких вкладках/устройствах)
const connections = new Map();
// userId -> Map<chatId, Timeout>  (авто-сброс "печатает" по таймауту)
const typingTimers = new Map();

function addConnection(userId, ws) {
  if (!connections.has(userId)) connections.set(userId, new Set());
  connections.get(userId).add(ws);
}

function removeConnection(userId, ws) {
  const set = connections.get(userId);
  if (!set) return;
  set.delete(ws);
  if (set.size === 0) connections.delete(userId);
}

function isOnline(userId) {
  return connections.has(userId) && connections.get(userId).size > 0;
}

// Системные соединения главного экрана телефона (уведомления). Хранятся отдельно,
// чтобы открытый телефон не делал игрока «в сети» в Telegram-клоне.
const phoneConnections = new Map();

function sendTo(userId, payload) {
  const str = JSON.stringify(payload);
  for (const map of [connections, phoneConnections]) {
    const set = map.get(userId);
    if (!set) continue;
    for (const ws of set) {
      if (ws.readyState === ws.OPEN) ws.send(str);
    }
  }
}

/**
 * Уведомляет собеседника(ов) конкретного чата, кроме самого отправителя, если excludeUserId задан.
 */
async function broadcastToChatParticipants(chatId, payload, excludeUserId = null) {
  try {
    // Участники чата (личного или группы) — tg_chat_members; для старых личных чатов — user_a/user_b.
    const { rows } = await query(
      `SELECT user_id FROM tg_chat_members WHERE chat_id = $1
       UNION SELECT user_a FROM tg_chats WHERE id = $1 AND user_a IS NOT NULL
       UNION SELECT user_b FROM tg_chats WHERE id = $1 AND user_b IS NOT NULL`,
      [chatId]
    );
    for (const r of rows) {
      const uid = Number(r.user_id);
      if (uid === Number(excludeUserId)) continue;
      sendTo(uid, payload);
    }
  } catch (e) {
    console.error('[ws] broadcastToChatParticipants error:', e);
  }
}

async function setPresence(userId, online) {
  try {
    await query(
      `UPDATE tg_profiles SET is_online = $2, last_online_at = now() WHERE user_id = $1`,
      [userId, online]
    );
  } catch (e) {
    console.error('[ws] setPresence db error:', e);
  }

  // Уведомляем всех, у кого с этим пользователем есть чат
  try {
    const { rows } = await query(
      `SELECT id, user_a, user_b FROM tg_chats WHERE user_a = $1 OR user_b = $1`,
      [userId]
    );
    const now = new Date().toISOString();
    for (const chat of rows) {
      const other = chat.user_a === userId ? chat.user_b : chat.user_a;
      sendTo(other, { type: 'presence', userId, online, lastOnlineAt: now });
    }
  } catch (e) {
    console.error('[ws] setPresence broadcast error:', e);
  }
}

function attachWebSocketServer(server) {
  const { WebSocketServer } = require('ws');
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 });

  // ── Heartbeat (ping/pong) ───────────────────────────────────────
  // Без этого "полумёртвые" соединения (TCP тихо оборван мобильной сетью/NAT,
  // либо Render Free ушёл в сон и поднял прокси заново) остаются в состоянии
  // readyState === OPEN на клиенте НАВСЕГДА — ws.onclose не срабатывает,
  // поэтому клиентский реконнект (setTimeout в connectWS) никогда не запускается,
  // и новые сообщения просто не долетают, пока пользователь не перезайдёт вручную.
  // Раз в 30с сервер пингует все соединения; если клиент не ответил pong с
  // прошлого раза — считаем его мёртвым и рвём принудительно, тем самым
  // запуская normal close → клиентский reconnect.
  const HEARTBEAT_INTERVAL_MS = 30000;
  const heartbeatTimer = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      try { ws.ping(); } catch (e) { /* соединение уже закрывается, игнорируем */ }
    }
  }, HEARTBEAT_INTERVAL_MS);
  wss.on('close', () => clearInterval(heartbeatTimer));

  wss.on('connection', (ws) => {
    let userId = null;
    let authenticated = false;
    let authenticating = false;
    const authDeadline = setTimeout(() => { if (!authenticated) ws.terminate(); }, 10000);
    ws.once('close', () => clearTimeout(authDeadline));
    ws.on('error', () => ws.terminate());

    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });

    ws.on('message', async (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch (e) {
        return; // игнорируем мусор
      }


      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'auth') {
        if (authenticated || authenticating) return;
        authenticating = true;
        try {
          const decoded = jwt.verify(msg.token, JWT_SECRET);
          // Токен живёт до 30 дней и несёт только снимок бан-статуса на момент выдачи.
          // HTTP requireAuth (middleware/auth.js) перепроверяет актуальный is_banned на
          // каждый запрос — здесь та же проверка была пропущена, поэтому забаненный
          // игрок с ещё не истёкшим токеном мог продолжать подключаться по WebSocket
          // и писать сообщения в обход бана, пока не перевыпустится JWT.
          const { rows } = await query('SELECT is_banned FROM users WHERE id = $1', [decoded.uid]);
          if (!rows.length || rows[0].is_banned) {
            ws.send(JSON.stringify({ type: 'auth_error', reason: 'banned' }));
            ws.close();
            return;
          }
          // Сокет работает от имени АКТИВНОГО персонажа аккаунта (см. personas.js):
          // уведомления, presence и сообщения Telegram-клона — у каждого персонажа свои.
          // Без одобренного активного персонажа — остаётся аккаунт (телефон заблокирован).
          userId = decoded.uid;
          try {
            const active = await require('../personas').resolveActive(decoded.uid);
            if (active.personaUserId) userId = active.personaUserId;
          } catch (e) { console.error('[ws] persona resolve failed:', e.message); }
          if (ws.readyState !== 1) return;
          ws.accountId = decoded.uid;
          authenticated = true;
          clearTimeout(authDeadline);
          if (msg.client === 'phone') {
            ws.isPhone = true;
            if (!phoneConnections.has(userId)) phoneConnections.set(userId, new Set());
            phoneConnections.get(userId).add(ws);
            ws.send(JSON.stringify({ type: 'auth_ok', userId }));
            return;
          }
          addConnection(userId, ws);
          ws.send(JSON.stringify({ type: 'auth_ok', userId }));
          setPresence(userId, true);
        } catch (e) {
          ws.send(JSON.stringify({ type: 'auth_error' }));
          ws.close();
        }
        return;
      }

      if (!authenticated) return; // игнорируем всё до успешной аутентификации
      if (ws.isPhone) return;     // телефонное соединение только слушает уведомления

      // typing/stop_typing/read все требуют членства в чате — иначе можно было бы
      // разослать "печатает"/подделать read-события в чужой чат, просто зная его id.
      if (['typing', 'stop_typing', 'read'].includes(msg.type)) {
        const chatId = String(msg.chatId || '');
        if (!/^[1-9]\d{0,14}$/.test(chatId)) return;
        msg.chatId = Number(chatId);
        try {
          const membership = await query(
            `SELECT m.chat_id FROM tg_chat_members m
             JOIN users a ON a.id=$3 AND a.is_banned=false
             WHERE m.chat_id=$1 AND m.user_id=$2`,
            [msg.chatId, userId, ws.accountId]
          );
          if (!membership.rows.length) return;
        } catch (err) {
          console.error('[ws] membership check failed:', err.message);
          return;
        }
      }

      if (msg.type === 'typing' && msg.chatId) {
        broadcastToChatParticipants(msg.chatId, { type: 'typing', chatId: msg.chatId, userId }, userId);

        if (!typingTimers.has(userId)) typingTimers.set(userId, new Map());
        const userTimers = typingTimers.get(userId);
        if (userTimers.has(msg.chatId)) clearTimeout(userTimers.get(msg.chatId));
        const t = setTimeout(() => {
          broadcastToChatParticipants(msg.chatId, { type: 'stop_typing', chatId: msg.chatId, userId }, userId);
          userTimers.delete(msg.chatId);
        }, TYPING_TIMEOUT_MS);
        userTimers.set(msg.chatId, t);
        return;
      }

      if (msg.type === 'stop_typing' && msg.chatId) {
        broadcastToChatParticipants(msg.chatId, { type: 'stop_typing', chatId: msg.chatId, userId }, userId);
        const userTimers = typingTimers.get(userId);
        if (userTimers && userTimers.has(msg.chatId)) {
          clearTimeout(userTimers.get(msg.chatId));
          userTimers.delete(msg.chatId);
        }
        return;
      }

      if (msg.type === 'read' && msg.chatId) {
        try {
          const nowIso = new Date().toISOString();
          await query(
            `UPDATE tg_messages SET read_at = now()
             WHERE chat_id = $1 AND sender_id != $2 AND read_at IS NULL`,
            [msg.chatId, userId]
          );
          await query(
            `UPDATE tg_chat_members SET last_read_id = GREATEST(last_read_id, COALESCE((SELECT max(id) FROM tg_messages WHERE chat_id = $1), 0))
             WHERE chat_id = $1 AND user_id = $2`,
            [msg.chatId, userId]
          );
          broadcastToChatParticipants(msg.chatId, { type: 'read', chatId: msg.chatId, userId, readAt: nowIso }, userId);
        } catch (e) {
          console.error('[ws] read handling error:', e);
        }
        return;
      }
    });

    ws.on('close', () => {
      if (userId && ws.isPhone) {
        const set = phoneConnections.get(userId);
        if (set) { set.delete(ws); if (!set.size) phoneConnections.delete(userId); }
        return;
      }
      if (userId) {
        removeConnection(userId, ws);
        if (!isOnline(userId)) {
          setPresence(userId, false);
          const userTimers = typingTimers.get(userId);
          if (userTimers) {
            for (const t of userTimers.values()) clearTimeout(t);
            typingTimers.delete(userId);
          }
        }
      }
    });

    ws.on('error', () => {
      // close будет вызван следом — ничего дополнительно делать не нужно
    });
  });

  return wss;
}

module.exports = {
  attachWebSocketServer,
  sendTo,
  broadcastToChatParticipants,
  isOnline,
};
