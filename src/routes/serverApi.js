/**
 * serverApi.js — API для игрового сервера (Lua-бот в Roblox).
 *
 * Аутентификация: заголовок x-server-key должен совпадать с переменной
 * окружения SERVER_API_KEY. Без неё роут полностью отключён (503) —
 * это защита от случайного открытого доступа.
 *
 * Эндпоинты:
 *  GET  /api/server/character?nick=... — проверка: есть ли у игрока одобренный персонаж
 *  POST /api/server/pay                — перевод денег между кошельками сайта
 *        body: { from: "ник отправителя", amount: 18000, target: "ник или айди паспорта" }
 */

const express = require('express');
const crypto = require('crypto');
const { pool, query } = require('../db/pool');
const { sendTelegramMessage } = require('../notifications');

const { requireAuth } = require('../middleware/auth');

const router = express.Router();

function genTxHash() {
  return '0x' + crypto.randomBytes(32).toString('hex');
}

// ── Проверка ключа сервера ───────────────────────────────────────
// Применяется только к роутам игрового сервера (Lua-бот шлёт x-server-key).
// GET /locations — исключение: его дёргает браузер (карта на сайте) с обычной
// авторизацией пользователя (Authorization: Bearer), поэтому у него нет и не
// должно быть заголовка x-server-key. Раньше эта проверка стояла на весь
// роутер через router.use(), из-за чего GET /locations всегда падал в 401
// ещё до собственного requireAuth — карта видела "0 игроков".
function requireServerKey(req, res, next) {
  const key = process.env.SERVER_API_KEY;
  if (!key) return res.status(503).json({ error: 'server_api_disabled' });
  // Сравнение за постоянное время (обычный !== выдаёт по времени ответа,
  // сколько первых символов ключа угадано). Хэшируем обе стороны, чтобы
  // буферы были одной длины — timingSafeEqual требует этого.
  const given = crypto.createHash('sha256').update(String(req.get('x-server-key') || '')).digest();
  const expected = crypto.createHash('sha256').update(key).digest();
  if (!crypto.timingSafeEqual(given, expected)) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  next();
}

/**
 * Нормализация ника для сравнения: убирает обычные пробелы по краям И
 * "невидимые" юникод-пробелы (неразрывный пробел \u00A0, zero-width space
 * \u200B/\u200C/\u200D/\uFEFF и т.п.), которые легко попадают в поле при
 * копипасте ника из Telegram/Roblox профиля, но визуально неотличимы от
 * обычного текста. Раньше это было главной причиной "анкета одобрена, а
 * человека всё равно кикает" — Lua сравнивал точный игровой ник (без мусора)
 * с тем, что реально лежит в form_data->>'robloxNick' (с мусором), и JS/SQL
 * TRIM() эти юникод-пробелы не считает пробелами и не убирает.
 * Также приводит несколько пробелов подряд к одному — на случай "Xx  Player Xx".
 */
function normalizeNick(v) {
  return String(v || '')
    .replace(/[\u00A0\u1680\u2000-\u200D\u2028\u2029\u202F\u205F\u3000\uFEFF]/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/**
 * Найти одобренную анкету по нику Roblox (form_data->>'robloxNick')
 * или по имени персонажа (full_name).
 *
 * ВАЖНО: сравнение делается в JS через normalizeNick(), а не в SQL через
 * простой LOWER(). Раньше сравнение было "LOWER(db_value) = LOWER(input)" —
 * это ловит только разницу в регистре. Если пользователь при заполнении
 * анкеты случайно вставил обычный пробел в начале/конце ника (или, что
 * особенно часто при копипасте ника из Telegram/Roblox, невидимый
 * неразрывный пробел \u00A0 / zero-width space), строка в базе визуально
 * выглядит как правильный ник, но НЕ равна точному игровому нику побайтово —
 * запрос ничего не находил, и человека кикало, хотя анкета была одобрена.
 * Таблица одобренных анкет на один RP-сервер не бывает большой, поэтому
 * дешевле и куда надёжнее вытащить все approved-анкеты и сравнить в JS
 * нормализованными строками, чем городить хрупкий regexp внутри SQL.
 */
async function findApprovedApplication(nick) {
  const clean = normalizeNick(nick);
  if (!clean) return null;
  const { rows } = await query(
    `SELECT id, COALESCE(persona_user_id, user_id) AS user_id, passport_number, full_name,
            form_data->>'robloxNick' AS roblox_nick,
            form_data->>'photo' AS form_data_photo
     FROM gov_applications
     WHERE status = 'approved' AND deleted_at IS NULL
     ORDER BY submitted_at DESC`
  );
  for (const row of rows) {
    if (normalizeNick(row.roblox_nick) === clean) return row;
    if (normalizeNick(row.full_name) === clean) return row;
  }
  return null;
}

/** GET /api/server/character?nick=xxx */
router.get('/character', requireServerKey, async (req, res) => {
  const rawNick = String(req.query.nick || '');
  const nick = rawNick.trim();
  if (!nick) return res.status(400).json({ error: 'nick_required' });
  try {
    const app = await findApprovedApplication(nick);
    if (!app) {
      // Различаем "анкеты нет вообще" и "есть, но не одобрена" — для логов бота.
      // Тоже через нормализованное сравнение в JS (см. findApprovedApplication),
      // а не через SQL LOWER(), по той же причине: невидимые/лишние пробелы в
      // form_data->>'robloxNick' не считаются SQL TRIM/LOWER "тем же самым".
      const clean = normalizeNick(nick);
      const { rows: allRows } = await query(
        `SELECT status, form_data->>'robloxNick' AS roblox_nick, full_name
         FROM gov_applications
         WHERE deleted_at IS NULL
         ORDER BY submitted_at DESC`
      );
      const match = allRows.find(
        r => normalizeNick(r.roblox_nick) === clean || normalizeNick(r.full_name) === clean
      );
      const status = match?.status || null;
      console.log(
        `[serverApi/character] MISS nick="${rawNick}" normalized="${clean}" ` +
        `anyMatchByOtherFields=${!!match} statusFound=${status || 'none'}`
      );
      return res.json({ registered: false, approved: false, applicationStatus: status, passportNumber: null });
    }
    console.log(`[serverApi/character] HIT nick="${rawNick}" -> passport=${app.passport_number} fullName="${app.full_name}"`);
    return res.json({
      registered: true,
      approved: true,
      applicationStatus: 'approved',
      passportNumber: app.passport_number,
      fullName: app.full_name,
    });
  } catch (e) {
    console.error('[serverApi/character] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/server/pay — { from, amount, target } */
router.post('/pay', requireServerKey, async (req, res) => {
  const from = String(req.body?.from || '').trim();
  const target = String(req.body?.target || '').trim();
  let amount = Number(req.body?.amount);

  if (!from) return res.status(400).json({ error: 'from_required' });
  if (!target) return res.status(400).json({ error: 'target_required' });
  if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: 'invalid_amount' });
  amount = Math.round(amount * 100) / 100;
  if (amount > 1e9) return res.status(400).json({ error: 'amount_too_large' });

  try {
    const senderApp = await findApprovedApplication(from);
    if (!senderApp) return res.status(404).json({ error: 'sender_not_registered' });

    // Получатель: чисто цифры = айди паспорта, иначе ник
    let recipientApp;
    if (/^\d+$/.test(target)) {
      const { rows } = await query(
        `SELECT id, COALESCE(persona_user_id, user_id) AS user_id, passport_number, full_name FROM gov_applications
         WHERE status = 'approved' AND deleted_at IS NULL AND passport_number = $1
         ORDER BY submitted_at DESC LIMIT 1`,
        [Number(target)]
      );
      recipientApp = rows[0] || null;
    } else {
      recipientApp = await findApprovedApplication(target);
    }
    if (!recipientApp) return res.status(404).json({ error: 'recipient_not_found' });

    const senderUserId = senderApp.user_id;
    const recipientUserId = recipientApp.user_id;
    if (senderUserId === recipientUserId) {
      return res.status(400).json({ error: 'cannot_pay_self' });
    }

    const client = await pool.connect();
    let newSenderBalance;
    try {
      await client.query('BEGIN');

      const senderWallet = await client.query(
        'SELECT usd_balance FROM wallets WHERE user_id = $1 FOR UPDATE',
        [senderUserId]
      );
      if (senderWallet.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'sender_wallet_not_found' });
      }
      newSenderBalance = Number(senderWallet.rows[0].usd_balance);
      if (newSenderBalance < amount) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'insufficient_funds', balance: newSenderBalance });
      }

      await client.query(
        'UPDATE wallets SET usd_balance = usd_balance - $2 WHERE user_id = $1',
        [senderUserId, amount]
      );
      await client.query(
        `INSERT INTO wallets (user_id, usd_balance) VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE SET usd_balance = wallets.usd_balance + $2`,
        [recipientUserId, amount]
      );
      newSenderBalance -= amount;

      const txHash = genTxHash();
      const note = `Перевод с игрового сервера от ${senderApp.roblox_nick || senderApp.full_name}`;
      await client.query(
        `INSERT INTO wallet_transactions (user_id, kind, counterparty_id, asset, amount, note, tx_hash)
         VALUES ($1, 'transfer_out', $2, 'USD', $3, $4, $5)`,
        [senderUserId, recipientUserId, amount, note, txHash]
      );
      await client.query(
        `INSERT INTO wallet_transactions (user_id, kind, counterparty_id, asset, amount, note, tx_hash)
         VALUES ($1, 'transfer_in', $2, 'USD', $3, $4, $5)`,
        [recipientUserId, senderUserId, amount, note, txHash]
      );

      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }

    // Уведомление получателю в личку Telegram (после COMMIT, не блокируем ответ)
    setImmediate(async () => {
      try {
        const tgRes = await query(
          `SELECT u.tg_id, COALESCE(tp.display_name, u.tg_first_name, 'Игрок') AS display_name,
                  COALESCE(tp.handle, '') AS handle
           FROM users u LEFT JOIN tg_profiles tp ON tp.user_id = u.id
           WHERE u.id = $1`,
          [recipientUserId]
        );
        const r = tgRes.rows[0];
        if (r && r.tg_id) {
          const text =
            `🎮 <b>Пополнение с игрового сервера</b>\n` +
            `\n` +
            `Вам пришло <b>$${amount.toFixed(2)}</b>\n` +
            `От игрока: <code>${escapeHtml(senderApp.roblox_nick || senderApp.full_name)}</code>` +
            `\n\nОткройте кошелёк, чтобы увидеть новый баланс.`;
          await sendTelegramMessage(r.tg_id, text, { category: 'money', app: 'wallet' });
        }
      } catch (e) {
        console.error('[serverApi/pay] notification error:', e.message);
      }
    });

    return res.json({
      ok: true,
      amount,
      senderBalance: newSenderBalance,
      recipient: {
        fullName: recipientApp.full_name,
        passportNumber: recipientApp.passport_number,
      },
    });
  } catch (e) {
    console.error('[serverApi/pay] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * POST /api/server/locations
 * Lua шлёт массив игроков с координатами каждые N секунд.
 * body: { players: [{ nick, x, z, rpName }] }
 * Данные хранятся в памяти (Map) — при рестарте сервера сбрасываются,
 * что нормально: Lua перешлёт их на следующем тике.
 */
let lastLocationUpdate = null;
const playerLocations = new Map(); // nick -> { nick, x, z, rpName, photo, updatedAt }
const LOCATION_TTL_MS = 15_000;   // игрок пропадает с карты через 15 сек без обновления
                                   // (Lua-бот шлёт координаты каждые 5 сек, так что
                                   // 15 сек — это ~3 пропущенных тика форы на сетевые
                                   // задержки, но игрок, реально вышедший с сервера,
                                   // больше не "висит призраком" на карте полминуты)
// Ник бота-аккаунта сервера — не настоящий игрок, не должен попадать ни в
// счётчик онлайна на карте, ни в список меток. Фильтруется и в Lua-скрипте
// на отправке, здесь — как защита второго уровня.
const MAP_EXCLUDE_NICKS = new Set(['cottavenalwaysbot']);

router.post('/locations', requireServerKey, async (req, res) => {
  const players = req.body?.players;
  if (!Array.isArray(players)) return res.status(400).json({ error: 'players_array_required' });

  const now = Date.now();
  lastLocationUpdate = now;
  for (const [key, value] of playerLocations) if (now - value.updatedAt >= LOCATION_TTL_MS) playerLocations.delete(key);
  for (const p of players.slice(0, 250)) {
    const nick = String(p?.nick || '').trim().slice(0, 32);
    if (!nick) continue;
    if (MAP_EXCLUDE_NICKS.has(nick.toLowerCase())) continue;
    const x = Number(p.x);
    const z = Number(p.z);
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue;

    // Подтягиваем фото из одобренной анкеты (кешируем — не делаем запрос каждый тик)
    const existing = playerLocations.get(nick.toLowerCase());
    let photo = existing?.photo ?? null;
    let rpName = String(p.rpName || existing?.rpName || '').trim();

    // Если фото ещё не загружали — пробуем найти в БД (через findApprovedApplication,
    // а не через LOWER()-сравнение — та же защита от невидимых пробелов в нике)
    if (photo === null) {
      try {
        const app = await findApprovedApplication(nick);
        if (app) {
          photo = app.form_data_photo || '';
          if (!rpName) rpName = app.full_name || '';
        } else {
          photo = ''; // не нашли — не спрашиваем снова (пустая строка ≠ null)
        }
      } catch (e) {
        photo = '';
      }
    }

    playerLocations.set(nick.toLowerCase(), { nick, x, z, rpName, photo, updatedAt: now });
  }

  return res.json({ ok: true });
});

/**
 * GET /api/server/locations
 * Фронт карты опрашивает каждые 5 сек. Требует обычной авторизации пользователя
 * (не server-key) — карту видят только залогиненные игроки.
 * Возвращает только свежие записи (TTL 30 сек).
 */
router.get('/locations', requireAuth, (req, res) => {
  const now = Date.now();
  const alive = [];
  for (const [, p] of playerLocations) {
    if (now - p.updatedAt < LOCATION_TTL_MS) alive.push(p);
  }
  return res.json({ players: alive, lastUpdatedAt: lastLocationUpdate, connected: lastLocationUpdate !== null && now-lastLocationUpdate < LOCATION_TTL_MS });
});

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

module.exports = router;
