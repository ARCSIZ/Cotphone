const express = require('express');
const crypto = require('crypto');
const { requireAuth, requireApprovedCharacter } = require('../middleware/auth');
const { pool, query } = require('../db/pool');
const { getPrices, SUPPORTED_SYMBOLS } = require('../cryptoPrices');
const { notifyTransferIn } = require('../notifications');
const { rollUpgradeAttributes, getManifest } = require('../nftUpgradeManifest');

const router = express.Router();
// Кошельком нельзя пользоваться без хотя бы одного одобренного персонажа (анкета
// в USA.gov) — тот же гейт, что и в Даркнете (см. darknet.js) и на онбординге
// Telegram/Instagram-клонов. Ставим на уровне роутера, чтобы это действовало сразу
// на все эндпоинты ниже (включая те, что дальше по файлу ещё раз вызывают
// requireAuth в своей сигнатуре — это безвредно, просто вторая проверка токена).
router.use(requireAuth);
router.use(requireApprovedCharacter);

function normalizeHandle(h) {
  return (h || '').trim().replace(/^@/, '').toLowerCase();
}

// Округление ВНИЗ (в пользу системы) для всего, что начисляется игроку при
// покупке/продаже/обмене. Раньше использовалось обычное Math.round — в паре с
// тем, что usd_balance хранится в NUMERIC(18,2) (а значит Postgres сам
// округляет списание вроде 0.004$ до 0.00), это давало бесконечный "печатный
// станок": купить крипту на 0.004$ (списано 0, начислено >0), продать кусок
// на 0.005$ (округлилось вверх до 0.01$). Теперь: списываемая сумма в USD
// всегда округляется до центов ДО операции, а начисляемая — только вниз.
// +1e-9 гасит погрешность IEEE 754 (иначе 0.29*100 = 28.999999… → 0.28).
function floor2(n) {
  return Math.floor(n * 100 + 1e-9) / 100;
}
function floor8(n) {
  return Math.floor(n * 1e8 + 1e-6) / 1e8;
}
function round2(n) {
  return Math.round(n * 100) / 100;
}
const MIN_USD_TRADE = 0.01;
function round8(n) {
  return Math.round(n * 1e8) / 1e8;
}

// Внутриигровой "хэш транзакции" — чисто визуальный антураж для Activity (это RP-кошелёк,
// это не блокчейн). Генерируется детерминированно-случайно, 0x + 64 hex-символа, как у
// стандартного EVM tx hash, чтобы выглядело узнаваемо в дизайне.
function genTxHash() {
  return '0x' + crypto.randomBytes(32).toString('hex');
}

// ────────────────────────────────────────────────────────────────
// МОЙ ПРОФИЛЬ ДЛЯ ПЕРЕВОДОВ (реальный Telegram @username + ФИО персонажа)
// ────────────────────────────────────────────────────────────────

/** GET /api/wallet/my-transfer-id — данные, которые нужно показать/дать скопировать,
 *  чтобы ДРУГИЕ люди могли перевести мне деньги: настоящий Telegram @username и ФИО
 *  персонажа (если анкета одобрена), а не ник из клона-мессенджера. */
router.get('/my-transfer-id', requireAuth, async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT u.tg_username,
              g.full_name, g.passport_number
       FROM users u
       LEFT JOIN LATERAL (
         SELECT full_name, passport_number FROM gov_applications
         WHERE persona_user_id = u.id AND status = 'approved' AND deleted_at IS NULL
         ORDER BY submitted_at DESC LIMIT 1
       ) g ON true
       WHERE u.id = $1`,
      [req.user.uid]
    );
    const r = rows[0] || {};
    return res.json({
      username: r.tg_username || null,
      fullName: r.full_name || null,
      passportNumber: r.passport_number || null,
    });
  } catch (e) {
    console.error('[wallet/my-transfer-id] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// СВОДКА КОШЕЛЬКА (баланс + холдинги + текущие цены)
// ────────────────────────────────────────────────────────────────

/** GET /api/wallet/summary — баланс USD, крипто-холдинги (с текущей стоимостью), 24ч изменение */
router.get('/summary', requireAuth, async (req, res) => {
  try {
    const [{ rows: walletRows }, { rows: holdingRows }, { prices, changes }] = await Promise.all([
      query('SELECT usd_balance, stars_balance FROM wallets WHERE user_id = $1', [req.user.uid]),
      query('SELECT symbol, amount FROM crypto_holdings WHERE user_id = $1', [req.user.uid]),
      getPrices(),
    ]);

    if (walletRows.length === 0) return res.status(404).json({ error: 'wallet_not_found' });

    const holdingsBySymbol = Object.fromEntries(holdingRows.map(r => [r.symbol, Number(r.amount)]));

    // Раньше в список попадали только основные 4 монеты (BTC/ETH/USDT/USDC) плюс
    // те, что уже куплены — то есть остальные 6 из SUPPORTED_SYMBOLS (XRP, SOL,
    // BNB, DOGE, ADA, TON) были доступны для покупки в Buy&Sell, но не появлялись
    // в списке на главном экране, пока их не купишь хотя бы раз. Показываем теперь
    // весь список поддерживаемых монет всегда — ровно то же множество, что можно
    // купить в Buy&Sell.
    const holdings = SUPPORTED_SYMBOLS.map(symbol => {
      const amount = holdingsBySymbol[symbol] || 0;
      const price = prices[symbol] || 0;
      return {
        symbol,
        amount,
        price,
        change24h: changes[symbol] || 0,
        valueUsd: round8(amount * price),
      };
    }); // без .filter() — показываем все SUPPORTED_SYMBOLS, а не только 4 основные + купленные

    const cryptoValueUsd = holdings.reduce((sum, h) => sum + h.valueUsd, 0);

    return res.json({
      usdBalance: Number(walletRows[0].usd_balance),
      starsBalance: Number(walletRows[0].stars_balance || 0),
      cryptoValueUsd: round8(cryptoValueUsd),
      totalValueUsd: round8(Number(walletRows[0].usd_balance) + cryptoValueUsd),
      holdings,
    });
  } catch (e) {
    console.error('[wallet/summary] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** GET /api/wallet/prices — текущие курсы всех поддерживаемых монет (для экрана Buy/Swap) */
router.get('/prices', requireAuth, async (req, res) => {
  try {
    const { prices, changes } = await getPrices();
    const list = SUPPORTED_SYMBOLS.map(symbol => ({
      symbol,
      price: prices[symbol] || 0,
      change24h: changes[symbol] || 0,
    }));
    return res.json({ prices: list });
  } catch (e) {
    console.error('[wallet/prices] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// FORBES — топ-10 богатейших (для отдельного приложения forbes-app.html)
// Считаем usd_balance + стоимость всех крипто-холдингов по текущему курсу.
// Показываем персонажа (ФИО одобренной анкеты) и его аватар, если он есть;
// если персонажа нет — просто настоящее имя/@username из Telegram, без аватарки
// (так и просили: без персонажа показываем "как обычно ник", без фото).
// ────────────────────────────────────────────────────────────────

/**
 * GET /api/wallet/forbes-orgs?kind=factions|businesses — топ-10 фракций или
 * бизнесов по балансу (казна/касса) + владелец (персонаж и @username аккаунта).
 */
router.get('/forbes-orgs', requireAuth, async (req, res) => {
  const kind = req.query.kind === 'businesses' ? 'businesses' : 'factions';
  const table = kind === 'businesses' ? 'businesses' : 'factions';
  const members = kind === 'businesses' ? 'business_members' : 'faction_members';
  const fk = kind === 'businesses' ? 'business_id' : 'faction_id';
  try {
    const { rows } = await query(
      `SELECT t.id, t.name, t.avatar_url, t.balance,
              (SELECT count(*)::int FROM ${members} m WHERE m.${fk} = t.id) AS members,
              g.full_name AS owner_character,
              COALESCE(o.tg_username, u.tg_username) AS owner_username
       FROM ${table} t
       JOIN users u ON u.id = t.owner_id
       LEFT JOIN users o ON o.id = u.owner_user_id
       LEFT JOIN LATERAL (
         SELECT full_name FROM gov_applications WHERE persona_user_id = u.id AND status = 'approved' AND deleted_at IS NULL LIMIT 1
       ) g ON true
       WHERE t.status = 'approved'
       ORDER BY t.balance DESC, t.id ASC
       LIMIT 10`
    );
    return res.json({
      kind,
      top: rows.map((r, i) => ({
        rank: i + 1, id: Number(r.id), name: r.name, avatarUrl: r.avatar_url || null,
        balance: Number(r.balance), members: r.members,
        ownerCharacter: r.owner_character || null, ownerUsername: r.owner_username || null,
      })),
      updatedAt: new Date().toISOString(),
    });
  } catch (e) {
    console.error('[wallet/forbes-orgs] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** GET /api/wallet/forbes-top10 — топ-10 по суммарному состоянию (USD + крипта в USD) */
router.get('/forbes-top10', requireAuth, async (req, res) => {
  try {
    const [{ rows }, { prices }] = await Promise.all([
      query(
        `SELECT u.id AS user_id, u.tg_username, u.tg_first_name, u.tg_last_name,
                COALESCE(o.tg_username, u.tg_username) AS owner_username,
                w.usd_balance,
                g.full_name, g.passport_number, g.photo_url,
                COALESCE(
                  (SELECT json_agg(json_build_object('symbol', ch.symbol, 'amount', ch.amount))
                   FROM crypto_holdings ch WHERE ch.user_id = u.id AND ch.amount > 0),
                  '[]'
                ) AS holdings
         FROM users u
         JOIN wallets w ON w.user_id = u.id
         LEFT JOIN LATERAL (
           SELECT full_name, passport_number, form_data->>'photo' AS photo_url FROM gov_applications
           WHERE persona_user_id = u.id AND status = 'approved' AND deleted_at IS NULL
           ORDER BY submitted_at DESC LIMIT 1
         ) g ON true
         LEFT JOIN users o ON o.id = u.owner_user_id
         WHERE u.is_banned = FALSE AND COALESCE(o.is_banned, FALSE) = FALSE
           AND g.full_name IS NOT NULL`  // в рейтинге только персонажи (у каждого свой кошелёк)
      ),
      getPrices(),
    ]);

    const ranked = rows.map(r => {
      const holdings = r.holdings || [];
      const cryptoValueUsd = holdings.reduce((sum, h) => {
        const price = prices[h.symbol] || 0;
        return sum + Number(h.amount) * price;
      }, 0);
      const totalUsd = Number(r.usd_balance) + cryptoValueUsd;
      // Если персонаж одобрен — показываем ФИО персонажа и его аватар.
      // Если персонажа нет — обычное имя/ник из настоящего Telegram, БЕЗ аватарки
      // (как и попросили: "без аватарки, а просто как обычно ник").
      const hasCharacter = !!r.full_name;
      const displayName = hasCharacter
        ? r.full_name
        : (r.tg_username ? '@' + r.tg_username : [r.tg_first_name, r.tg_last_name].filter(Boolean).join(' ') || 'Пользователь');
      return {
        userId: r.user_id,
        totalUsd: round8(totalUsd),
        usdBalance: Number(r.usd_balance),
        cryptoValueUsd: round8(cryptoValueUsd),
        hasCharacter,
        displayName,
        passportNumber: r.passport_number || null,
        avatarUrl: hasCharacter ? (r.photo_url || null) : null, // без персонажа — без аватарки
        username: r.owner_username || null, // @username владельца аккаунта (чей это персонаж)
        ownerUsername: r.owner_username || null,
      };
    });

    ranked.sort((a, b) => b.totalUsd - a.totalUsd);
    const top10 = ranked.slice(0, 10).map((r, i) => ({ rank: i + 1, ...r }));

    return res.json({ top: top10, updatedAt: new Date().toISOString() });
  } catch (e) {
    console.error('[wallet/forbes-top10] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * GET /api/wallet/user-activity/:userId?range=day|week|month
 * Публичная (для любого авторизованного юзера) статистика игрока по бакетам
 * времени — используется в Forbes при клике на строку рейтинга.
 *
 * Показываем ДИНАМИКУ САМОГО БАЛАНСА (сколько было USD-состояния в каждой
 * точке времени), а не только суммы переводов.
 *
 * Алгоритм: берём ТЕКУЩИЙ баланс как опорную точку и, идя НАЗАД по всем
 * событиям баланса (переводы + admin_adjust) в пределах выбранного окна,
 * восстанавливаем баланс на конец каждого бакета. income/expense по бакету
 * считаем отдельно и отдаём в totals для карточек "Заработал / Потратил".
 */
router.get('/user-activity/:userId', requireAuth, async (req, res) => {
  const userId = parseInt(req.params.userId, 10);
  if (!Number.isFinite(userId)) return res.status(400).json({ error: 'invalid_user_id' });

  const range = ['day', 'week', 'month'].includes(req.query.range) ? req.query.range : 'week';
  // day   -> последние 24 часа, по часам
  // week  -> последние 7 дней, по дням
  // month -> последние 30 дней, по дням
  const bucketUnit = range === 'day' ? 'hour' : 'day';
  const bucketCount = range === 'day' ? 24 : (range === 'week' ? 7 : 30);
  const intervalStr = range === 'day' ? '24 hours' : (range === 'week' ? '7 days' : '30 days');

  try {
    const target = await query(
      `SELECT w.usd_balance FROM users u JOIN wallets w ON w.user_id = u.id
       WHERE u.id = $1 AND u.is_banned = FALSE`,
      [userId]
    );
    if (target.rows.length === 0) return res.status(404).json({ error: 'not_found' });
    const currentBalance = Number(target.rows[0].usd_balance);

    const { prices } = await getPrices();
    function toUsd(asset, amount) {
      if (asset === 'USD') return Number(amount);
      const price = (prices && prices[asset]) || 0;
      return Number(amount) * price;
    }

    // Все события переводов/корректировок в окне
    const txRows = (await query(
      `SELECT t.created_at, t.asset, t.kind, t.amount
       FROM wallet_transactions t
       WHERE t.user_id = $1
         AND t.created_at >= now() - $2::interval
         AND t.status = 'completed'`,
      [userId, intervalStr]
    )).rows;

    // Единая хронология событий: { at, delta, isIncome }
    const events = [];
    for (const r of txRows) {
      const usd = Math.abs(toUsd(r.asset, r.amount));
      const isIncome = r.kind === 'transfer_in' || r.kind === 'crypto_receive' ||
        (r.kind === 'admin_adjust' && Number(r.amount) > 0);
      events.push({ at: new Date(r.created_at), delta: isIncome ? usd : -usd, isIncome });
    }

    // Границы бакетов (от старого к новому), плюс "конец окна" = сейчас
    const now = new Date();
    const bucketStarts = [];
    for (let i = bucketCount - 1; i >= 0; i--) {
      const d = new Date(now);
      if (bucketUnit === 'hour') { d.setMinutes(0, 0, 0); d.setHours(d.getHours() - i); }
      else { d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - i); }
      bucketStarts.push(d);
    }
    const windowStart = bucketStarts[0];

    // Баланс ДО начала окна = текущий баланс минус сумма всех событий внутри окна
    const sumInWindow = events.reduce((s, e) => s + (e.at >= windowStart ? e.delta : 0), 0);
    let runningBalance = currentBalance - sumInWindow;

    // Идём по бакетам от старого к новому, применяя события, попавшие в каждый бакет,
    // и записываем баланс НА КОНЕЦ бакета — это и есть линия графика.
    const points = [];
    for (let i = 0; i < bucketStarts.length; i++) {
      const bucketStart = bucketStarts[i];
      const bucketEnd = i + 1 < bucketStarts.length ? bucketStarts[i + 1] : now;
      let income = 0, expense = 0;
      for (const e of events) {
        if (e.at >= bucketStart && e.at < bucketEnd) {
          runningBalance += e.delta;
          if (e.isIncome) income += e.delta; else expense += -e.delta;
        }
      }
      points.push({
        bucket: bucketStart.toISOString(),
        balance: round8(runningBalance),
        income: round8(income),
        expense: round8(expense),
      });
    }

    const totals = points.reduce((acc, p) => {
      acc.income += p.income; acc.expense += p.expense; return acc;
    }, { income: 0, expense: 0 });

    return res.json({
      userId,
      range,
      points,
      currentBalance: round8(currentBalance),
      totals: { income: round8(totals.income), expense: round8(totals.expense), net: round8(totals.income - totals.expense) },
    });
  } catch (e) {
    console.error('[wallet/user-activity] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// ПОИСК ПОЛУЧАТЕЛЯ (для экрана Send)
// Ищем и по реальному Telegram @username (users.tg_username — тот, что в
// самом Telegram, а НЕ ник из клона-мессенджера tg_profiles), и по ФИО
// персонажа (gov_applications.full_name, только среди одобренных анкет —
// переводить можно только зарегистрированному персонажу). Возвращает
// короткий список кандидатов, как автокомплит в поиске Telegram, а не
// один точный матч — раньше нужно было ввести @username целиком и без
// ошибок, теперь можно начать печатать username, имя, фамилию или
// отчество и выбрать нужного человека из списка.
// ────────────────────────────────────────────────────────────────

/** GET /api/wallet/search?q=xxx — список кандидатов в получатели (до 8 штук) */
router.get('/search', requireAuth, async (req, res) => {
  const raw = String(req.query.q || '').trim();
  if (!raw || raw.length < 2) return res.json({ results: [] });
  const q = raw.replace(/^@/, '');
  const likeParam = `%${q.toLowerCase()}%`;
  try {
    // users.tg_username — реальный ник из Telegram. Персонаж (если есть
    // одобренная анкета) подтягивается тем же запросом, чтобы в списке
    // сразу было видно и юзернейм, и ФИО, и номер паспорта.
    const { rows } = await query(
      `SELECT u.id AS user_id, u.tg_username, u.tg_first_name, u.tg_last_name,
              g.full_name, g.passport_number, g.photo_url
       FROM users u
       LEFT JOIN LATERAL (
         SELECT full_name, passport_number, form_data->>'photo' AS photo_url FROM gov_applications
         WHERE persona_user_id = u.id AND status = 'approved' AND deleted_at IS NULL
         ORDER BY submitted_at DESC LIMIT 1
       ) g ON true
       WHERE u.id != $2
         AND (
           lower(u.tg_username) LIKE $1
           OR lower(COALESCE(g.full_name, '')) LIKE $1
         )
       ORDER BY
         (lower(u.tg_username) = lower($3)) DESC,
         (lower(COALESCE(g.full_name,'')) = lower($3)) DESC,
         u.tg_username NULLS LAST
       LIMIT 8`,
      [likeParam, req.user.uid, q]
    );
    const results = rows.map(r => ({
      userId: r.user_id,
      username: r.tg_username || null,
      fullName: r.full_name || null,
      passportNumber: r.passport_number || null,
      avatarUrl: r.photo_url || null,
      displayName: r.full_name || r.tg_username || [r.tg_first_name, r.tg_last_name].filter(Boolean).join(' ') || 'Пользователь',
    }));
    return res.json({ results });
  } catch (e) {
    console.error('[wallet/search] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** GET /api/wallet/resolve?userId=123 — данные конкретного получателя (после выбора из списка search) */
router.get('/resolve', requireAuth, async (req, res) => {
  const userId = Number(req.query.userId);
  if (!Number.isFinite(userId)) return res.status(400).json({ error: 'user_id_required' });
  if (userId === req.user.uid) return res.status(400).json({ error: 'cannot_send_self' });
  try {
    const { rows } = await query(
      `SELECT u.id AS user_id, u.tg_username, u.tg_first_name, u.tg_last_name,
              g.full_name, g.passport_number, g.photo_url
       FROM users u
       LEFT JOIN LATERAL (
         SELECT full_name, passport_number, form_data->>'photo' AS photo_url FROM gov_applications
         WHERE persona_user_id = u.id AND status = 'approved' AND deleted_at IS NULL
         ORDER BY submitted_at DESC LIMIT 1
       ) g ON true
       WHERE u.id = $1`,
      [userId]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'user_not_found' });
    const r = rows[0];
    return res.json({
      user: {
        userId: r.user_id,
        username: r.tg_username || null,
        fullName: r.full_name || null,
        passportNumber: r.passport_number || null,
        avatarUrl: r.photo_url || null,
        displayName: r.full_name || r.tg_username || [r.tg_first_name, r.tg_last_name].filter(Boolean).join(' ') || 'Пользователь',
      }
    });
  } catch (e) {
    console.error('[wallet/resolve] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// SEND — перевод USD другому пользователю по его user_id
// (user_id получается через /search или /resolve — это единственный
// однозначный идентификатор; юзернейм или ФИО могут быть неточными или
// принадлежать нескольким людям, поэтому сам перевод всегда идёт по id)
// ────────────────────────────────────────────────────────────────

/**
 * POST /api/wallet/send
 * body: { recipientUserId: number, amount: number, note?: string }
 * Переводит USD с моего баланса на баланс получателя. Атомарно (в транзакции БД).
 */
router.post('/send', requireAuth, async (req, res) => {
  const recipientUserId = Number(req.body?.recipientUserId);
  const amount = Number(req.body?.amount);
  const note = req.body?.note ? String(req.body.note).slice(0, 200) : null;

  if (!Number.isFinite(recipientUserId)) return res.status(400).json({ error: 'recipient_required' });
  if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: 'invalid_amount' });
  // Сравнение через Math.abs с эпсилон-допуском вместо строгого !==, потому что
  // IEEE 754 даёт погрешность на некоторых десятичных суммах (например 10.1),
  // из-за чего Math.round(amount*100)/100 !== amount ложно срабатывало.
  if (Math.abs(Math.round(amount * 100) / 100 - amount) > 1e-9) {
    return res.status(400).json({ error: 'invalid_amount_precision' });
  }
  if (recipientUserId === req.user.uid) {
    return res.status(400).json({ error: 'cannot_send_self' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const recipientRes = await client.query(
      `SELECT u.id AS user_id, u.tg_username,
              (SELECT full_name FROM gov_applications WHERE persona_user_id = u.id AND status = 'approved' ORDER BY submitted_at DESC LIMIT 1) AS full_name
       FROM users u WHERE u.id = $1`,
      [recipientUserId]
    );
    if (recipientRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'user_not_found' });
    }
    const recipientId = recipientRes.rows[0].user_id;

    // Блокируем строку моего кошелька, проверяем баланс
    const senderWallet = await client.query(
      'SELECT usd_balance FROM wallets WHERE user_id = $1 FOR UPDATE',
      [req.user.uid]
    );
    if (senderWallet.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'wallet_not_found' });
    }
    const senderBalance = Number(senderWallet.rows[0].usd_balance);
    if (senderBalance < amount) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'insufficient_funds' });
    }

    await client.query('UPDATE wallets SET usd_balance = usd_balance - $2 WHERE user_id = $1', [req.user.uid, amount]);
    await client.query(
      `INSERT INTO wallets (user_id, usd_balance) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET usd_balance = wallets.usd_balance + $2`,
      [recipientId, amount]
    );

    // Общий хэш для обеих сторон одного перевода — как у реального ончейн-перевода,
    // где и отправитель, и получатель видят один и тот же tx hash.
    const txHash = genTxHash();

    const txOut = await client.query(
      `INSERT INTO wallet_transactions (user_id, kind, counterparty_id, asset, amount, note, tx_hash)
       VALUES ($1, 'transfer_out', $2, 'USD', $3, $4, $5) RETURNING id, created_at, tx_hash`,
      [req.user.uid, recipientId, amount, note, txHash]
    );
    await client.query(
      `INSERT INTO wallet_transactions (user_id, kind, counterparty_id, asset, amount, note, tx_hash)
       VALUES ($1, 'transfer_in', $2, 'USD', $3, $4, $5)`,
      [recipientId, req.user.uid, amount, note, txHash]
    );

    await client.query('COMMIT');

    // Уведомление получателю — после COMMIT, асинхронно, не блокируем ответ
    // Проверяем настройку notify_transfer_in получателя
    setImmediate(async () => {
      try {
        // На телефон уведомление приходит всегда; старый флаг notify_transfer_in
        // (настройки в Wallet) теперь ограничивает только бота. Раньше без строки
        // в user_notification_settings не приходило вообще ничего.
        const notifRes = await query(
          `SELECT u.tg_id, ns.notify_transfer_in
           FROM users u LEFT JOIN user_notification_settings ns ON ns.user_id = u.id
           WHERE u.id = $1`,
          [recipientId]
        );
        const nr = notifRes.rows[0];
        if (nr && nr.tg_id) {
          const senderRes = await query(
            `SELECT u.tg_username, u.tg_first_name, u.tg_last_name,
                    (SELECT full_name FROM gov_applications WHERE persona_user_id = u.id AND status = 'approved' ORDER BY submitted_at DESC LIMIT 1) AS full_name
             FROM users u WHERE u.id = $1`,
            [req.user.uid]
          );
          const s = senderRes.rows[0] || {};
          const senderDisplayName = s.full_name || s.tg_username || [s.tg_first_name, s.tg_last_name].filter(Boolean).join(' ') || 'Пользователь';
          await notifyTransferIn({
            recipientTgId: nr.tg_id,
            recipientHandle: recipientRes.rows[0].tg_username || recipientRes.rows[0].full_name || '',
            senderDisplayName,
            senderHandle: s.tg_username || '',
            amount,
            note,
            botAllowed: nr.notify_transfer_in !== false,
          });
        }
      } catch (e) {
        console.error('[wallet/send] notification error:', e.message);
      }
    });

    return res.json({
      ok: true,
      transaction: {
        id: txOut.rows[0].id,
        kind: 'transfer_out',
        amount,
        asset: 'USD',
        counterparty: {
          user_id: recipientRes.rows[0].user_id,
          display_name: recipientRes.rows[0].full_name || recipientRes.rows[0].tg_username || 'Пользователь',
          handle: recipientRes.rows[0].tg_username || null,
        },
        note,
        txHash: txOut.rows[0].tx_hash,
        status: 'completed',
        createdAt: txOut.rows[0].created_at,
      },
    });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('[wallet/send] error:', e);
    return res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

// ────────────────────────────────────────────────────────────────
// BUY / SELL — покупка и продажа крипты за виртуальные USD (по текущему курсу)
// ────────────────────────────────────────────────────────────────

/**
 * POST /api/wallet/buy
 * body: { symbol: 'BTC', usdAmount: number }  — тратим usdAmount долларов, получаем крипту по курсу
 */
router.post('/buy', requireAuth, async (req, res) => {
  const symbol = String(req.body?.symbol || '').toUpperCase();
  const rawUsd = Number(req.body?.usdAmount);

  if (!SUPPORTED_SYMBOLS.includes(symbol)) return res.status(400).json({ error: 'unsupported_symbol' });
  if (!Number.isFinite(rawUsd) || rawUsd <= 0) return res.status(400).json({ error: 'invalid_amount' });
  // Списываем ровно столько центов, сколько реально будет списано в БД.
  const usdAmount = round2(rawUsd);
  if (usdAmount < MIN_USD_TRADE) return res.status(400).json({ error: 'amount_too_small' });
  if (usdAmount >= 1e16) return res.status(400).json({ error: 'amount_too_large' });

  const client = await pool.connect();
  try {
    const { prices } = await getPrices();
    const price = prices[symbol];
    if (!price) throw new Error('no_price');
    const cryptoAmount = floor8(usdAmount / price);
    // До BEGIN — откатывать нечего; client освободится в finally.
    if (cryptoAmount <= 0) return res.status(400).json({ error: 'amount_too_small' });

    await client.query('BEGIN');

    const walletRes = await client.query('SELECT usd_balance FROM wallets WHERE user_id = $1 FOR UPDATE', [req.user.uid]);
    if (walletRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'wallet_not_found' });
    }
    if (Number(walletRes.rows[0].usd_balance) < usdAmount) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'insufficient_funds' });
    }

    await client.query('UPDATE wallets SET usd_balance = usd_balance - $2 WHERE user_id = $1', [req.user.uid, usdAmount]);
    await client.query(
      `INSERT INTO crypto_holdings (user_id, symbol, amount) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, symbol) DO UPDATE SET amount = crypto_holdings.amount + $3`,
      [req.user.uid, symbol, cryptoAmount]
    );
    const txHash = genTxHash();
    const tx = await client.query(
      `INSERT INTO wallet_transactions (user_id, kind, asset, amount, note, tx_hash)
       VALUES ($1, 'swap', $2, $3, $4, $5) RETURNING id, created_at, tx_hash`,
      [req.user.uid, symbol, cryptoAmount, `Buy ${symbol} for $${usdAmount.toFixed(2)}`, txHash]
    );

    await client.query('COMMIT');
    return res.json({ ok: true, symbol, cryptoAmount, usdSpent: usdAmount, price, txId: tx.rows[0].id, txHash: tx.rows[0].tx_hash });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('[wallet/buy] error:', e);
    return res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

/**
 * POST /api/wallet/sell
 * body: { symbol: 'BTC', cryptoAmount: number }  — продаём cryptoAmount монет по курсу, получаем USD
 */
router.post('/sell', requireAuth, async (req, res) => {
  const symbol = String(req.body?.symbol || '').toUpperCase();
  const cryptoAmount = floor8(Number(req.body?.cryptoAmount));

  if (!SUPPORTED_SYMBOLS.includes(symbol)) return res.status(400).json({ error: 'unsupported_symbol' });
  if (!Number.isFinite(cryptoAmount) || cryptoAmount <= 0) return res.status(400).json({ error: 'invalid_amount' });

  const client = await pool.connect();
  try {
    const { prices } = await getPrices();
    const price = prices[symbol];
    if (!price) throw new Error('no_price');

    await client.query('BEGIN');

    const holdingRes = await client.query(
      'SELECT amount FROM crypto_holdings WHERE user_id = $1 AND symbol = $2 FOR UPDATE',
      [req.user.uid, symbol]
    );
    const currentAmount = holdingRes.rows.length ? Number(holdingRes.rows[0].amount) : 0;
    // Небольшой epsilon вместо точного сравнения: кнопка "All" на фронте подставляет
    // amount.toFixed(8) от текущего баланса, а number-арифметика (JS ⇄ Postgres numeric)
    // может дать разницу в последнем знаке (например, currentAmount=0.12345678 придёт как
    // 0.123456780000000X). Без epsilon "Продать всё" иногда падало бы с insufficient_crypto
    // ровно в том случае, для которого кнопку и делали.
    if (currentAmount < cryptoAmount - 1e-8) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'insufficient_crypto' });
    }
    // Если после epsilon-допуска запрошено чуть больше, чем реально есть (currentAmount
    // на волосок меньше cryptoAmount) — списываем ровно то, что есть, а не уходим в минус.
    const sellAmount = Math.min(cryptoAmount, currentAmount);
    // Выручка округляется ВНИЗ до центов (см. floor2 выше).
    const usdAmount = floor2(sellAmount * price);
    if (usdAmount < MIN_USD_TRADE) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'amount_too_small' });
    }

    await client.query(
      'UPDATE crypto_holdings SET amount = amount - $3 WHERE user_id = $1 AND symbol = $2',
      [req.user.uid, symbol, sellAmount]
    );
    // Если после продажи остаток стал (практически) нулевым — удаляем строку,
    // иначе она навсегда остаётся висеть с "0.00000000" вместо того чтобы исчезнуть.
    await client.query(
      `DELETE FROM crypto_holdings WHERE user_id = $1 AND symbol = $2 AND amount <= 0.00000001`,
      [req.user.uid, symbol]
    );
    await client.query(
      `INSERT INTO wallets (user_id, usd_balance) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET usd_balance = wallets.usd_balance + $2`,
      [req.user.uid, usdAmount]
    );
    const txHash = genTxHash();
    const tx = await client.query(
      `INSERT INTO wallet_transactions (user_id, kind, asset, amount, note, tx_hash)
       VALUES ($1, 'swap', $2, $3, $4, $5) RETURNING id, created_at, tx_hash`,
      [req.user.uid, symbol, sellAmount, `Sell ${symbol} for $${usdAmount.toFixed(2)}`, txHash]
    );

    await client.query('COMMIT');
    return res.json({ ok: true, symbol, cryptoAmount: sellAmount, usdReceived: usdAmount, price, txId: tx.rows[0].id, txHash: tx.rows[0].tx_hash });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('[wallet/sell] error:', e);
    return res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

// ────────────────────────────────────────────────────────────────
// SWAP — обмен одной крипты на другую (по текущим курсам, через USD как промежуточную единицу)
// ────────────────────────────────────────────────────────────────

/**
 * POST /api/wallet/swap
 * body: { fromSymbol: 'BTC', toSymbol: 'ETH', fromAmount: number }
 */
router.post('/swap', requireAuth, async (req, res) => {
  const fromSymbol = String(req.body?.fromSymbol || '').toUpperCase();
  const toSymbol = String(req.body?.toSymbol || '').toUpperCase();
  const fromAmount = floor8(Number(req.body?.fromAmount));

  if (!SUPPORTED_SYMBOLS.includes(fromSymbol) || !SUPPORTED_SYMBOLS.includes(toSymbol)) {
    return res.status(400).json({ error: 'unsupported_symbol' });
  }
  if (fromSymbol === toSymbol) return res.status(400).json({ error: 'same_symbol' });
  if (!Number.isFinite(fromAmount) || fromAmount <= 0) return res.status(400).json({ error: 'invalid_amount' });

  const client = await pool.connect();
  try {
    const { prices } = await getPrices();
    const fromPrice = prices[fromSymbol];
    const toPrice = prices[toSymbol];
    if (!fromPrice || !toPrice) throw new Error('no_price');

    await client.query('BEGIN');

    const holdingRes = await client.query(
      'SELECT amount FROM crypto_holdings WHERE user_id = $1 AND symbol = $2 FOR UPDATE',
      [req.user.uid, fromSymbol]
    );
    const currentAmount = holdingRes.rows.length ? Number(holdingRes.rows[0].amount) : 0;
    // Тот же epsilon-допуск, что и в /sell — на случай, если фронт когда-нибудь
    // тоже подставит сюда "максимум" через toFixed(8).
    if (currentAmount < fromAmount - 1e-8) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'insufficient_crypto' });
    }
    const swapFromAmount = Math.min(fromAmount, currentAmount);
    const usdValue = swapFromAmount * fromPrice;
    // Начисление — только вниз, иначе мелкие обмены туда-обратно накручивали бы монеты.
    const toAmount = floor8(usdValue / toPrice);
    if (toAmount <= 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'amount_too_small' });
    }

    await client.query(
      'UPDATE crypto_holdings SET amount = amount - $3 WHERE user_id = $1 AND symbol = $2',
      [req.user.uid, fromSymbol, swapFromAmount]
    );
    // Тот же фикс, что и в /sell — не оставляем висящую нулевую строку.
    await client.query(
      `DELETE FROM crypto_holdings WHERE user_id = $1 AND symbol = $2 AND amount <= 0.00000001`,
      [req.user.uid, fromSymbol]
    );
    await client.query(
      `INSERT INTO crypto_holdings (user_id, symbol, amount) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, symbol) DO UPDATE SET amount = crypto_holdings.amount + $3`,
      [req.user.uid, toSymbol, toAmount]
    );

    const txHash = genTxHash();
    const tx = await client.query(
      `INSERT INTO wallet_transactions (user_id, kind, asset, amount, note, tx_hash)
       VALUES ($1, 'swap', $2, $3, $4, $5) RETURNING id, created_at, tx_hash`,
      [req.user.uid, fromSymbol, swapFromAmount, `Swap ${swapFromAmount} ${fromSymbol} → ${toAmount} ${toSymbol}`, txHash]
    );

    await client.query('COMMIT');
    return res.json({ ok: true, fromSymbol, toSymbol, fromAmount: swapFromAmount, toAmount, txId: tx.rows[0].id, txHash: tx.rows[0].tx_hash });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('[wallet/swap] error:', e);
    return res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

// ────────────────────────────────────────────────────────────────
// ИСТОРИЯ ТРАНЗАКЦИЙ
// ────────────────────────────────────────────────────────────────

/** GET /api/wallet/history?limit=50 */
router.get('/history', requireAuth, async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, 100);
  try {
    const { rows } = await query(
      `SELECT t.id, t.kind, t.asset, t.amount, t.note, t.created_at, t.tx_hash, t.status,
              t.counterparty_id,
              COALESCE(g.full_name, u.tg_username, 'Пользователь') AS counterparty_name,
              u.tg_username AS counterparty_handle,
              g.photo_url AS counterparty_avatar
       FROM wallet_transactions t
       LEFT JOIN users u ON u.id = t.counterparty_id
       LEFT JOIN LATERAL (
         SELECT full_name, form_data->>'photo' AS photo_url FROM gov_applications
         WHERE persona_user_id = t.counterparty_id AND status = 'approved' AND deleted_at IS NULL
         ORDER BY submitted_at DESC LIMIT 1
       ) g ON true
       WHERE t.user_id = $1
       ORDER BY t.created_at DESC
       LIMIT $2`,
      [req.user.uid, limit]
    );
    return res.json({ transactions: rows });
  } catch (e) {
    console.error('[wallet/history] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * GET /api/wallet/transactions/:id — детали одной транзакции (для модалки в Activity:
 * хэш, сумма, получатель/отправитель, время, статус). Доступно только владельцу записи —
 * у перевода это ОТДЕЛЬНАЯ строка на каждую сторону (см. /send), поэтому ownership
 * проверяется по user_id, а не по общему tx_hash.
 */
router.get('/transactions/:id', requireAuth, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) return res.status(400).json({ error: 'invalid_id' });
  try {
    const { rows } = await query(
      `SELECT t.id, t.kind, t.asset, t.amount, t.note, t.created_at, t.tx_hash, t.status,
              t.counterparty_id,
              COALESCE(g.full_name, u.tg_username, 'Пользователь') AS counterparty_name,
              u.tg_username AS counterparty_handle,
              g.photo_url AS counterparty_avatar
       FROM wallet_transactions t
       LEFT JOIN users u ON u.id = t.counterparty_id
       LEFT JOIN LATERAL (
         SELECT full_name, form_data->>'photo' AS photo_url FROM gov_applications
         WHERE persona_user_id = t.counterparty_id AND status = 'approved' AND deleted_at IS NULL
         ORDER BY submitted_at DESC LIMIT 1
       ) g ON true
       WHERE t.id = $1 AND t.user_id = $2`,
      [id, req.user.uid]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    return res.json({ transaction: rows[0] });
  } catch (e) {
    console.error('[wallet/transactions/:id] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// NFT — каталог, покупка за Stars, список своих NFT, "надеть"/"снять"/"передать"
// ────────────────────────────────────────────────────────────────

/** GET /api/wallet/nft/catalog — список доступных к покупке NFT (сейчас только Plush Pepe), с учётом лимита выпуска */
router.get('/nft/catalog', requireAuth, async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT c.id, c.name, c.price_stars, c.max_supply, c.image_url, c.animation_url,
              (SELECT COUNT(*)::int FROM user_nfts WHERE nft_id = c.id) AS sold_count
       FROM nft_catalog c WHERE c.is_active = true ORDER BY c.price_stars ASC`
    );
    return res.json({
      items: rows.map(r => ({
        id: r.id,
        name: r.name,
        priceStars: Number(r.price_stars),
        maxSupply: r.max_supply,
        soldCount: r.sold_count,
        remaining: r.max_supply != null ? Math.max(0, r.max_supply - r.sold_count) : null,
        soldOut: r.max_supply != null && r.sold_count >= r.max_supply,
        imageUrl: r.image_url,
        animationUrl: r.animation_url,
      })),
    });
  } catch (e) {
    console.error('[wallet/nft/catalog] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** GET /api/wallet/nft/list — мои купленные NFT (для раздела "Подарки" профиля и кошелька) */
router.get('/nft/list', requireAuth, async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT n.id, n.edition_number, n.is_worn, n.purchased_at,
              n.is_upgraded, n.model_slug, n.pattern_slug, n.background_slug, n.upgraded_at,
              c.id AS nft_id, c.name, c.price_stars, c.max_supply, c.image_url, c.animation_url
       FROM user_nfts n
       JOIN nft_catalog c ON c.id = n.nft_id
       WHERE n.user_id = $1
       ORDER BY n.purchased_at DESC`,
      [req.user.uid]
    );
    return res.json({
      items: rows.map(r => ({
        id: r.id,
        nftId: r.nft_id,
        name: r.name,
        editionNumber: r.edition_number,
        isWorn: r.is_worn,
        priceStars: Number(r.price_stars),
        maxSupply: r.max_supply,
        imageUrl: r.image_url,
        animationUrl: r.animation_url,
        purchasedAt: r.purchased_at,
        isUpgraded: r.is_upgraded,
        modelSlug: r.model_slug,
        patternSlug: r.pattern_slug,
        backgroundSlug: r.background_slug,
        upgradedAt: r.upgraded_at,
      })),
    });
  } catch (e) {
    console.error('[wallet/nft/list] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** GET /api/wallet/nft/list/:userId — подарки другого пользователя (для сетки подарков в чужом профиле) */
router.get('/nft/list/:userId', requireAuth, async (req, res) => {
  const userId = parseInt(req.params.userId, 10);
  if (!Number.isFinite(userId)) return res.status(400).json({ error: 'invalid_id' });
  try {
    const { rows } = await query(
      `SELECT n.id, n.edition_number, n.is_worn, n.purchased_at,
              n.is_upgraded, n.model_slug, n.pattern_slug, n.background_slug, n.upgraded_at,
              c.id AS nft_id, c.name, c.price_stars, c.max_supply, c.image_url, c.animation_url
       FROM user_nfts n
       JOIN nft_catalog c ON c.id = n.nft_id
       WHERE n.user_id = $1
       ORDER BY n.purchased_at DESC`,
      [userId]
    );
    return res.json({
      items: rows.map(r => ({
        id: r.id,
        nftId: r.nft_id,
        name: r.name,
        editionNumber: r.edition_number,
        isWorn: r.is_worn,
        priceStars: Number(r.price_stars),
        maxSupply: r.max_supply,
        imageUrl: r.image_url,
        animationUrl: r.animation_url,
        purchasedAt: r.purchased_at,
        isUpgraded: r.is_upgraded,
        modelSlug: r.model_slug,
        patternSlug: r.pattern_slug,
        backgroundSlug: r.background_slug,
        upgradedAt: r.upgraded_at,
      })),
    });
  } catch (e) {
    console.error('[wallet/nft/list/:userId] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * POST /api/wallet/nft/buy
 * body: { nftId: 'plush_pepe', recipientHandle?: string }
 * Списывает цену NFT со Stars-баланса покупателя и создаёт запись владения. Атомарно.
 * Если передан recipientHandle — NFT покупается для этого пользователя (дарится),
 * списание звёзд всё равно происходит с баланса того, кто вызвал ручку (req.user.uid).
 * Уважает лимит выпуска (max_supply): если весь тираж распродан — 'sold_out'.
 */
router.post('/nft/buy', requireAuth, async (req, res) => {
  const nftId = String(req.body?.nftId || '').trim();
  const recipientHandle = normalizeHandle(req.body?.recipientHandle || '');
  if (!nftId) return res.status(400).json({ error: 'nft_id_required' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    let ownerUserId = req.user.uid;
    if (recipientHandle) {
      const recipientRes = await client.query(
        `SELECT user_id FROM tg_profiles WHERE lower(handle) = $1`,
        [recipientHandle]
      );
      if (recipientRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'user_not_found' });
      }
      ownerUserId = recipientRes.rows[0].user_id;
    }

    const catalogRes = await client.query(
      'SELECT id, name, price_stars, max_supply FROM nft_catalog WHERE id = $1 AND is_active = true FOR UPDATE',
      [nftId]
    );
    if (catalogRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'nft_not_found' });
    }
    const priceStars = Number(catalogRes.rows[0].price_stars);
    const maxSupply = catalogRes.rows[0].max_supply;

    // Порядковый номер экземпляра = count(этой модели у всех) + 1, как нумерация подарков в реальном Telegram
    const countRes = await client.query('SELECT COUNT(*)::int AS c FROM user_nfts WHERE nft_id = $1', [nftId]);
    const soldCount = countRes.rows[0].c;
    if (maxSupply != null && soldCount >= maxSupply) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'sold_out' });
    }
    const editionNumber = soldCount + 1;

    // Звёзды всегда списываются с того, кто платит (req.user.uid), даже если дарим другому.
    const walletRes = await client.query('SELECT stars_balance FROM wallets WHERE user_id = $1 FOR UPDATE', [req.user.uid]);
    if (walletRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'wallet_not_found' });
    }
    if (Number(walletRes.rows[0].stars_balance) < priceStars) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'insufficient_funds' });
    }

    await client.query('UPDATE wallets SET stars_balance = stars_balance - $2 WHERE user_id = $1', [req.user.uid, priceStars]);

    // Если это первый NFT владельца — сразу "надеваем" его в профиль,
    // иначе оставляем как есть (владелец сам решит, что носить, в разделе "Подарки").
    const hasAnyRes = await client.query('SELECT 1 FROM user_nfts WHERE user_id = $1 LIMIT 1', [ownerUserId]);
    const shouldWear = hasAnyRes.rows.length === 0;

    const insertRes = await client.query(
      `INSERT INTO user_nfts (user_id, nft_id, edition_number, is_worn)
       VALUES ($1, $2, $3, $4) RETURNING id, purchased_at`,
      [ownerUserId, nftId, editionNumber, shouldWear]
    );

    const txHash = genTxHash();
    await client.query(
      `INSERT INTO wallet_transactions (user_id, kind, asset, amount, note, tx_hash)
       VALUES ($1, 'nft_buy', 'STARS', $2, $3, $4)`,
      [req.user.uid, priceStars, recipientHandle ? `Gift NFT ${catalogRes.rows[0].name} #${editionNumber} to @${recipientHandle}` : `Buy NFT ${catalogRes.rows[0].name} #${editionNumber}`, txHash]
    );

    await client.query('COMMIT');
    return res.json({
      ok: true,
      nft: {
        id: insertRes.rows[0].id,
        nftId,
        name: catalogRes.rows[0].name,
        editionNumber,
        isWorn: shouldWear,
        priceStars,
        purchasedAt: insertRes.rows[0].purchased_at,
      },
    });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('[wallet/nft/buy] error:', e);
    return res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

/**
 * GET /api/wallet/nft/upgrade-manifest
 * Отдаёт полный список возможных моделей/фонов/узоров с их шансами и файлами —
 * фронту это нужно, чтобы отрисовать "рулетку" с вариантами до того, как известен
 * итог (итог фронт узнаёт только из ответа POST /nft/upgrade).
 */
router.get('/nft/upgrade-manifest', requireAuth, async (req, res) => {
  try {
    const m = getManifest();
    return res.json({
      models: m.models,
      backgrounds: m.backgrounds,
      patterns: m.patterns,
    });
  } catch (e) {
    console.error('[wallet/nft/upgrade-manifest] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * POST /api/wallet/nft/upgrade
 * body: { userNftId: number }
 * Превращает обычный (неулучшенный) подарок в коллекционный: случайно (взвешенно,
 * по rarityPercent) выбирает Модель / Фон / Узор и сохраняет их на экземпляре.
 * Можно вызвать только один раз на подарок — повторный апгрейд уже улучшенного
 * подарка не даёт перевыпасть атрибутам (как и в настоящем Telegram Gifts).
 */
router.post('/nft/upgrade', requireAuth, async (req, res) => {
  const userNftId = parseInt(req.body?.userNftId, 10);
  if (!Number.isFinite(userNftId)) return res.status(400).json({ error: 'invalid_id' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const ownRes = await client.query(
      `SELECT n.id, n.is_upgraded, c.name
       FROM user_nfts n JOIN nft_catalog c ON c.id = n.nft_id
       WHERE n.id = $1 AND n.user_id = $2 FOR UPDATE`,
      [userNftId, req.user.uid]
    );
    if (ownRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'nft_not_found' });
    }
    if (ownRes.rows[0].is_upgraded) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'already_upgraded' });
    }

    const { model, background, pattern } = rollUpgradeAttributes();
    if (!model || !background || !pattern) {
      await client.query('ROLLBACK');
      return res.status(500).json({ error: 'manifest_unavailable' });
    }

    await client.query(
      `UPDATE user_nfts
       SET is_upgraded = true, model_slug = $2, background_slug = $3, pattern_slug = $4, upgraded_at = now()
       WHERE id = $1`,
      [userNftId, model.slug, background.slug, pattern.slug]
    );

    await client.query('COMMIT');
    return res.json({
      ok: true,
      result: { model, background, pattern },
    });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('[wallet/nft/upgrade] error:', e);
    return res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

/**
 * POST /api/wallet/nft/transfer
 * body: { userNftId: number, handle: string }
 * Передаёт NFT другому пользователю Telegram-clone (по его @handle). Снимает "надето", если было.
 */
router.post('/nft/transfer', requireAuth, async (req, res) => {
  const userNftId = parseInt(req.body?.userNftId, 10);
  const handle = normalizeHandle(req.body?.handle);
  if (!Number.isFinite(userNftId)) return res.status(400).json({ error: 'invalid_id' });
  if (!handle) return res.status(400).json({ error: 'handle_required' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const ownRes = await client.query('SELECT id FROM user_nfts WHERE id = $1 AND user_id = $2', [userNftId, req.user.uid]);
    if (ownRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'not_found' });
    }
    const targetRes = await client.query(
      `SELECT p.user_id FROM tg_profiles p WHERE lower(p.handle) = $1`,
      [handle]
    );
    if (targetRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'user_not_found' });
    }
    const targetUserId = targetRes.rows[0].user_id;
    if (targetUserId === req.user.uid) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'cannot_transfer_to_self' });
    }
    await client.query(
      'UPDATE user_nfts SET user_id = $1, is_worn = false WHERE id = $2',
      [targetUserId, userNftId]
    );
    await client.query('COMMIT');
    return res.json({ ok: true });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('[wallet/nft/transfer] error:', e);
    return res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

/**
 * POST /api/wallet/nft/wear
 * body: { userNftId: number }
 * Помечает выбранный NFT как "надетый" (показывается в профиле рядом с именем),
 * снимая этот статус со всех остальных NFT пользователя (носить можно только один — как в Telegram).
 */
router.post('/nft/wear', requireAuth, async (req, res) => {
  const userNftId = parseInt(req.body?.userNftId, 10);
  if (!Number.isFinite(userNftId)) return res.status(400).json({ error: 'invalid_id' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const ownRes = await client.query('SELECT id FROM user_nfts WHERE id = $1 AND user_id = $2', [userNftId, req.user.uid]);
    if (ownRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'not_found' });
    }
    await client.query('UPDATE user_nfts SET is_worn = false WHERE user_id = $1', [req.user.uid]);
    await client.query('UPDATE user_nfts SET is_worn = true WHERE id = $1', [userNftId]);
    await client.query('COMMIT');
    return res.json({ ok: true });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('[wallet/nft/wear] error:', e);
    return res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

/** POST /api/wallet/nft/unwear — снять текущий "надетый" NFT (в профиле ничего не показывается) */
router.post('/nft/unwear', requireAuth, async (req, res) => {
  try {
    await query('UPDATE user_nfts SET is_worn = false WHERE user_id = $1', [req.user.uid]);
    return res.json({ ok: true });
  } catch (e) {
    console.error('[wallet/nft/unwear] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** GET /api/wallet/nft/worn/:userId — какой NFT "надет" у пользователя (для отображения в чужом профиле Telegram-clone) */
router.get('/nft/worn/:userId', requireAuth, async (req, res) => {
  const userId = parseInt(req.params.userId, 10);
  if (!Number.isFinite(userId)) return res.status(400).json({ error: 'invalid_id' });
  try {
    const { rows } = await query(
      `SELECT n.id, n.edition_number, n.model_slug, c.id AS nft_id, c.name, c.image_url, c.animation_url
       FROM user_nfts n JOIN nft_catalog c ON c.id = n.nft_id
       WHERE n.user_id = $1 AND n.is_worn = true LIMIT 1`,
      [userId]
    );
    if (rows.length === 0) return res.json({ nft: null });
    const r = rows[0];
    return res.json({ nft: { id: r.id, nftId: r.nft_id, name: r.name, editionNumber: r.edition_number, imageUrl: r.image_url, animationUrl: r.animation_url, modelSlug: r.model_slug } });
  } catch (e) {
    console.error('[wallet/nft/worn] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// TELEGRAM STARS — покупка звёзд пакетами (эмуляция; в реальном Telegram это
// покупается через официальный Bot API / App Store-Google Play billing)
// ────────────────────────────────────────────────────────────────

const STAR_PACKS = {
  '100': { stars: 100, usd: 50 },
  '500': { stars: 500, usd: 250 },
  '1000': { stars: 1000, usd: 500 },
  '5000': { stars: 5000, usd: 2000 },
};

/** GET /api/wallet/stars/packs — доступные пакеты звёзд для покупки */
router.get('/stars/packs', requireAuth, async (req, res) => {
  return res.json({
    packs: Object.entries(STAR_PACKS).map(([id, p]) => ({ id, stars: p.stars, usd: p.usd })),
  });
});

/**
 * POST /api/wallet/stars/buy
 * body: { packId: '100' | '500' | '1000' | '5000' }
 * Списывает USD со счёта кошелька и зачисляет звёзды. Атомарно.
 */
router.post('/stars/buy', requireAuth, async (req, res) => {
  const packId = String(req.body?.packId || '').trim();
  const pack = STAR_PACKS[packId];
  if (!pack) return res.status(400).json({ error: 'invalid_pack' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const walletRes = await client.query('SELECT usd_balance FROM wallets WHERE user_id = $1 FOR UPDATE', [req.user.uid]);
    if (walletRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'wallet_not_found' });
    }
    if (Number(walletRes.rows[0].usd_balance) < pack.usd) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'insufficient_funds' });
    }
    await client.query(
      'UPDATE wallets SET usd_balance = usd_balance - $2, stars_balance = stars_balance + $3 WHERE user_id = $1',
      [req.user.uid, pack.usd, pack.stars]
    );
    const txHash = genTxHash();
    await client.query(
      `INSERT INTO wallet_transactions (user_id, kind, asset, amount, note, tx_hash)
       VALUES ($1, 'stars_buy', 'USD', $2, $3, $4)`,
      [req.user.uid, pack.usd, `Buy ${pack.stars} Stars`, txHash]
    );
    await client.query('COMMIT');
    return res.json({ ok: true, stars: pack.stars });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('[wallet/stars/buy] error:', e);
    return res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});



/**
 * GET /api/wallet/notification-settings
 * Возвращает текущие настройки уведомлений пользователя.
 */
router.get('/notification-settings', requireAuth, async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT notify_transfer_in, notify_price_alert, notify_telegram_dm, price_alert_threshold
       FROM user_notification_settings WHERE user_id = $1`,
      [req.user.uid]
    );
    if (rows.length === 0) {
      // Ещё не создавались — дефолты
      return res.json({ notifyTransferIn: true, notifyPriceAlert: false, notifyTelegramDm: true, priceAlertThreshold: 5 });
    }
    const r = rows[0];
    return res.json({
      notifyTransferIn: r.notify_transfer_in,
      notifyPriceAlert: r.notify_price_alert,
      notifyTelegramDm: r.notify_telegram_dm,
      priceAlertThreshold: Number(r.price_alert_threshold),
    });
  } catch (e) {
    console.error('[wallet/notification-settings GET] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * POST /api/wallet/notification-settings
 * body: { notifyTransferIn?: bool, notifyPriceAlert?: bool, priceAlertThreshold?: number }
 * Сохраняет настройки уведомлений. Неуказанные поля остаются без изменений.
 */
router.post('/notification-settings', requireAuth, async (req, res) => {
  const { notifyTransferIn, notifyPriceAlert, notifyTelegramDm, priceAlertThreshold } = req.body || {};

  // Собираем только переданные поля
  const updates = [];
  const values = [];
  let idx = 1;

  if (typeof notifyTransferIn === 'boolean') {
    updates.push(`notify_transfer_in = $${idx++}`);
    values.push(notifyTransferIn);
  }
  if (typeof notifyPriceAlert === 'boolean') {
    updates.push(`notify_price_alert = $${idx++}`);
    values.push(notifyPriceAlert);
  }
  if (typeof notifyTelegramDm === 'boolean') {
    updates.push(`notify_telegram_dm = $${idx++}`);
    values.push(notifyTelegramDm);
  }
  if (typeof priceAlertThreshold === 'number' && priceAlertThreshold > 0 && priceAlertThreshold <= 100) {
    updates.push(`price_alert_threshold = $${idx++}`);
    values.push(priceAlertThreshold);
  }

  try {
    // Upsert: создаём запись с дефолтами если её нет, потом обновляем нужные поля
    await query(
      `INSERT INTO user_notification_settings (user_id) VALUES ($1)
       ON CONFLICT (user_id) DO NOTHING`,
      [req.user.uid]
    );

    if (updates.length > 0) {
      values.push(req.user.uid);
      await query(
        `UPDATE user_notification_settings SET ${updates.join(', ')}, updated_at = now()
         WHERE user_id = $${idx}`,
        values
      );
    }

    return res.json({ ok: true });
  } catch (e) {
    console.error('[wallet/notification-settings POST] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

module.exports = router;
