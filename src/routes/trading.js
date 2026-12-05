const express = require('express');
const { requireAuth, requireApprovedCharacter } = require('../middleware/auth');
const { pool, query } = require('../db/pool');
const { startTicker, getLivePrice, getHistory, getPriceAt } = require('../tradingPrices');

const router = express.Router();
// Тот же гейт, что и в остальных приложениях — без одобренного персонажа
// трейдингом пользоваться нельзя (см. darknet.js/wallet.js для того же паттерна).
router.use(requireAuth);
router.use(requireApprovedCharacter);

startTicker();

// Три самых торгуемых у бинарных трейдеров пары: BTC — по объёму и волатильности
// №1 всегда, ETH — стабильно №2, SOL — самая волатильная из топ-10 (это отдельно
// ценится в коротких 5-60 секундных сделках, где нужна цена, которая ощутимо
// двигается за секунды). tradingPrices.js уже стримит все три с Binance — здесь
// оставалось только открыть их для торговли.
const SUPPORTED_SYMBOLS = ['BTC', 'ETH', 'SOL'];
// Ставка: минимум $1, максимум $10000 за одну сделку — защита от случайных
// опечаток (ставка $100000) и от бессмысленных микро-ставок ($0.0001).
const MIN_AMOUNT = 1;
const MAX_AMOUNT = 10000;
// Длительность сделки — теперь свободный ввод в секундах в диапазоне
// [MIN_DURATION, MAX_DURATION]. Верхняя граница — "реальный час" (3600с) по
// требованию; нижняя — 5с, чтобы не открывать сделки на 0-1 секунду, где
// live-тик почти гарантированно не успеет измениться (см. tradingPrices.js).
const MIN_DURATION = 5;
const MAX_DURATION = 3600;

function isSupportedSymbol(s) {
  return typeof s === 'string' && SUPPORTED_SYMBOLS.includes(s.toUpperCase());
}

/**
 * Закрывает одну просроченную позицию: сравнивает цену выхода с ценой входа,
 * начисляет выигрыш (x2 ставки) или ничего не начисляет при проигрыше, либо
 * возвращает ставку при "тае" (цена не изменилась вообще). Вызывается только
 * из closeDuePositions() ниже — НИКОГДА напрямую по запросу клиента, чтобы
 * нельзя было закрыть позицию раньше срока или в специально подгаданный момент.
 */
async function closeOnePosition(position) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Перечитываем и блокируем строку — вдруг она уже закрылась параллельным
    // проходом планировщика (не должно происходить при одном процессе, но
    // это дешёвая защита от гонки, если когда-нибудь появится второй воркер).
    const cur = await client.query(
      `SELECT id, user_id, amount, entry_price, direction, status, closes_at
       FROM trading_positions WHERE id = $1 FOR UPDATE`,
      [position.id]
    );
    if (cur.rows.length === 0 || cur.rows[0].status !== 'open') {
      await client.query('ROLLBACK');
      return;
    }
    const row = cur.rows[0];
    const entryPrice = Number(row.entry_price);
    const amount = Number(row.amount);

    // БАГФИКС: берём цену на момент истечения таймера (closes_at), а не
    // "текущую живую" цену — см. подробный комментарий в getPriceAt()
    // (tradingPrices.js). Если по какой-то причине истории ещё нет —
    // откладываем закрытие до следующего прохода планировщика.
    const closesAtMs = new Date(row.closes_at).getTime();
    const livePrice = getPriceAt(position.symbol, closesAtMs);
    if (livePrice == null) {
      await client.query('ROLLBACK');
      return;
    }

    let status;
    let payout;
    if (livePrice === entryPrice) {
      status = 'tie';
      payout = amount; // ничья — возвращаем ставку как есть
    } else {
      const wentUp = livePrice > entryPrice;
      const guessedUp = row.direction === 'up';
      const won = wentUp === guessedUp;
      status = won ? 'won' : 'lost';
      payout = won ? amount * 2 : 0;
    }

    await client.query(
      `UPDATE trading_positions
       SET status = $2, exit_price = $3, payout = $4, closed_at = now()
       WHERE id = $1`,
      [row.id, status, livePrice, payout]
    );

    if (payout > 0) {
      await client.query(
        `INSERT INTO wallets (user_id, usd_balance) VALUES ($1, $2)
         ON CONFLICT (user_id) DO UPDATE SET usd_balance = wallets.usd_balance + $2`,
        [row.user_id, payout]
      );
    }

    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('[trading] closeOnePosition error:', e.message);
  } finally {
    client.release();
  }
}

/** Раз в секунду проверяет, не пора ли закрыть чью-то открытую позицию. */
async function closeDuePositions() {
  try {
    const { rows } = await query(
      `SELECT id, symbol FROM trading_positions
       WHERE status = 'open' AND closes_at <= now()`
    );
    for (const row of rows) {
      await closeOnePosition(row);
    }
  } catch (e) {
    console.error('[trading] closeDuePositions error:', e.message);
  }
}
setInterval(closeDuePositions, 1000);

/**
 * GET /api/trading/limits
 * Отдаёт текущие лимиты ставки/длительности одним объектом, чтобы фронт не
 * дублировал константы руками и подстроился, если они когда-нибудь изменятся.
 */
router.get('/limits', (req, res) => {
  res.json({
    symbols: SUPPORTED_SYMBOLS,
    minAmount: MIN_AMOUNT,
    maxAmount: MAX_AMOUNT,
    minDurationSeconds: MIN_DURATION,
    maxDurationSeconds: MAX_DURATION,
  });
});

/**
 * GET /api/trading/price/:symbol
 * Текущая живая цена + история последних N секунд для графика.
 * ?window=300 — окно истории в секундах (по умолчанию 300 = 5 минут,
 * максимум 3600 = 1 час — для зума свечного графика на самый широкий таймфрейм).
 */
router.get('/price/:symbol', async (req, res) => {
  const symbol = String(req.params.symbol || '').toUpperCase();
  if (!isSupportedSymbol(symbol)) return res.status(400).json({ error: 'unsupported_symbol' });

  const price = getLivePrice(symbol);
  if (price == null) return res.status(503).json({ error: 'price_not_ready' });

  const windowSeconds = Math.min(3600, Math.max(30, Number(req.query.window) || 300));
  const history = getHistory(symbol, windowSeconds * 1000).map((p) => ({ t: p.t, p: p.p }));
  return res.json({ symbol, price, history });
});

/**
 * GET /api/trading/open-position
 * Активная (ещё не закрытая) позиция текущего пользователя, если есть — нужно,
 * чтобы при перезаходе в приложение фронт мог восстановить обратный отсчёт
 * вместо того чтобы "терять" открытую сделку из вида.
 */
router.get('/open-position', async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT id, symbol, direction, amount, entry_price, duration_seconds,
              opens_at, closes_at
       FROM trading_positions
       WHERE user_id = $1 AND status = 'open'
       LIMIT 1`,
      [req.user.uid]
    );
    if (rows.length === 0) return res.json({ position: null });
    return res.json({ position: rows[0] });
  } catch (e) {
    console.error('[trading] open-position error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * POST /api/trading/open
 * body: { symbol: 'BTC', amount: 5, direction: 'up'|'down', durationSeconds: 5 }
 * Списывает ставку из wallet сразу, фиксирует цену входа, создаёт открытую позицию.
 * Сервер сам закроет её через durationSeconds (см. closeDuePositions выше) —
 * клиент здесь ничего не подтверждает и не может повлиять на исход.
 */
router.post('/open', async (req, res) => {
  const symbol = String(req.body?.symbol || '').toUpperCase();
  const amount = Number(req.body?.amount);
  const direction = req.body?.direction;
  const durationSeconds = Number(req.body?.durationSeconds);

  if (!isSupportedSymbol(symbol)) return res.status(400).json({ error: 'unsupported_symbol' });
  if (direction !== 'up' && direction !== 'down') return res.status(400).json({ error: 'invalid_direction' });
  if (!Number.isInteger(durationSeconds) || durationSeconds < MIN_DURATION || durationSeconds > MAX_DURATION) {
    return res.status(400).json({ error: 'invalid_duration' });
  }
  if (!Number.isFinite(amount) || amount < MIN_AMOUNT || amount > MAX_AMOUNT) {
    return res.status(400).json({ error: 'invalid_amount' });
  }
  // Та же защита от погрешности плавающей точки, что и в wallet.js /send.
  if (Math.abs(Math.round(amount * 100) / 100 - amount) > 1e-9) {
    return res.status(400).json({ error: 'invalid_amount_precision' });
  }

  const entryPrice = getLivePrice(symbol);
  if (entryPrice == null) return res.status(503).json({ error: 'price_not_ready' });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const walletRes = await client.query(
      'SELECT usd_balance FROM wallets WHERE user_id = $1 FOR UPDATE',
      [req.user.uid]
    );
    const balance = walletRes.rows.length > 0 ? Number(walletRes.rows[0].usd_balance) : 0;
    if (balance < amount) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'insufficient_funds' });
    }

    // Уникальный частичный индекс idx_trading_positions_one_open_per_user не
    // даст вставить вторую открытую позицию тому же пользователю — ловим это
    // как понятную ошибку, а не как generic 500.
    //
    // БАГФИКС (после 2 неудачных попыток): $6 использовался в запросе дважды в
    // разных ролях — как integer (колонка duration_seconds) и как аргумент
    // интервала. Postgres выводит ОДИН тип для параметра на весь запрос (а не
    // по месту использования), поэтому что бы мы ни подставляли во вторую роль —
    // текстовую конкатенацию, make_interval(), CAST — риск конфликта с колонкой
    // duration_seconds оставался, если вторая роль просила другой тип, чем
    // integer. Настоящее решение: передать длительность ДВАЖДЫ, как два
    // отдельных параметра ($6 и $7) с одним и тем же JS-значением — тогда
    // каждому назначается свой независимый тип, и конфликтовать нечему.
    let inserted;
    try {
      inserted = await client.query(
        `INSERT INTO trading_positions
           (user_id, symbol, direction, amount, entry_price, duration_seconds, closes_at)
         VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(secs => $7))
         RETURNING id, symbol, direction, amount, entry_price, duration_seconds, opens_at, closes_at, status`,
        [req.user.uid, symbol, direction, amount, entryPrice, durationSeconds, durationSeconds]
      );
    } catch (e) {
      if (e.code === '23505') {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'position_already_open' });
      }
      throw e;
    }

    await client.query(
      'UPDATE wallets SET usd_balance = usd_balance - $2 WHERE user_id = $1',
      [req.user.uid, amount]
    );

    await client.query('COMMIT');
    return res.json({ ok: true, position: inserted.rows[0] });
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('[trading] open error:', e);
    return res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

/**
 * GET /api/trading/history?limit=30
 * Прошлые (закрытые) сделки пользователя, последние сверху.
 */
router.get('/history', async (req, res) => {
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
  try {
    const { rows } = await query(
      `SELECT id, symbol, direction, amount, entry_price, exit_price,
              duration_seconds, status, payout, opens_at, closed_at
       FROM trading_positions
       WHERE user_id = $1 AND status != 'open'
       ORDER BY closed_at DESC
       LIMIT $2`,
      [req.user.uid, limit]
    );
    return res.json({ history: rows });
  } catch (e) {
    console.error('[trading] history error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

module.exports = router;
