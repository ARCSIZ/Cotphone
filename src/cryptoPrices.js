/**
 * Курсы криптовалют для кошелька/обменника (см. routes/wallet.js).
 *
 * БЫЛО: REST-поллинг CoinGecko с кэшем на CACHE_TTL_MS (сначала 10с, потом 60с,
 * чтобы не словить 429 от бесплатного лимита CoinGecko) — из-за этого курс
 * обновлялся рывками раз в 10-60 секунд, а не "живо".
 *
 * СТАЛО: берём курс напрямую из публичного Binance WebSocket-потока
 * (wss://stream.binance.com:9443), подписка на <symbol>@ticker — он даёт и
 * текущую цену, и 24ч изменение % в реальном времени, без REST-запросов и
 * без лимитов/КД. getPrices() теперь просто читает то, что уже лежит в
 * памяти — без похода наружу и без задержки.
 *
 * USDT и USDC — сами стейблкоины к доллару, у Binance нет прямой пары типа
 * USDTUSD/USDCUSD в этом потоке, поэтому они остаются фиксированными $1
 * (как и было по факту в CoinGecko — там курс тоже всегда ~1).
 *
 * Это ТОЛЬКО для антуража внутри RP-приложения (показать реалистичный движущийся курс).
 * Реальных покупок/выводов/приёма средств через это не происходит — всё происходит
 * внутри виртуального wallet (см. routes/wallet.js).
 */
const WebSocket = require('ws');

const SYMBOL_TO_BINANCE = {
  BTC: 'btcusdt',
  ETH: 'ethusdt',
  XRP: 'xrpusdt',
  SOL: 'solusdt',
  BNB: 'bnbusdt',
  DOGE: 'dogeusdt',
  ADA: 'adausdt',
  TON: 'tonusdt',
};
// USDT/USDC не торгуются на Binance против USD в этом потоке — фиксируем $1,
// изменение 0%, как и раньше по факту было в CoinGecko.
const STABLE_SYMBOLS = ['USDT', 'USDC'];

const SUPPORTED_SYMBOLS = [...Object.keys(SYMBOL_TO_BINANCE), ...STABLE_SYMBOLS];

// Оставлено для обратной совместимости — больше нигде не используется для
// живых котировок (только как id-словарь, если понадобится где-то ещё).
const SYMBOL_TO_ID = {
  BTC: 'bitcoin', ETH: 'ethereum', USDT: 'tether', USDC: 'usd-coin', XRP: 'ripple',
  SOL: 'solana', BNB: 'binancecoin', DOGE: 'dogecoin', ADA: 'cardano', TON: 'the-open-network',
};

// Публичные рыночные данные Binance. Основной api/stream.binance.com отвечает
// 451 «restricted location» на запросы из США (а сервер на Fly стоит в iad,
// Вирджиния), поэтому курсы залипали на FALLBACK_PRICES. Домены
// *.binance.vision — официальные «market data only» зеркала без гео-блокировки.
const WS_BASE = process.env.BINANCE_WS_BASE || 'wss://data-stream.binance.vision:443';
const REST_BASES = (process.env.BINANCE_REST_BASES || 'https://data-api.binance.vision,https://api.binance.com').split(',').map((x) => x.trim()).filter(Boolean);
let restBaseIdx = 0;
const WS_URL = WS_BASE + '/stream?streams=' +
  Object.values(SYMBOL_TO_BINANCE).map((s) => s + '@ticker').join('/');

/** GET к первому доступному REST-адресу Binance (запоминаем рабочий). */
async function binanceGet(pathAndQuery) {
  let lastErr = null;
  for (let i = 0; i < REST_BASES.length; i++) {
    const idx = (restBaseIdx + i) % REST_BASES.length;
    try {
      const res = await fetch(REST_BASES[idx] + pathAndQuery, { headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error('binance_rest_status_' + res.status);
      restBaseIdx = idx;
      return await res.json();
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('binance_rest_unavailable');
}

const REST_FALLBACK_INTERVAL_MS = 2000;
const WS_RECONNECT_DELAY_MS = 3000;
const STALE_AFTER_MS = 5000;

const FALLBACK_PRICES = {
  BTC: 60000, ETH: 3000, USDT: 1, USDC: 1, XRP: 0.6,
  SOL: 140, BNB: 550, DOGE: 0.15, ADA: 0.45, TON: 5.5,
};

// symbol -> { price, changePct24h, lastTick, hasRealTick }
const state = new Map();
for (const sym of STABLE_SYMBOLS) {
  // Стейблкоины — их "реальная" цена и есть фолбэк ($1), поэтому сразу считаем
  // их состояние настоящим (сравнивать 1↔1 в алертах безопасно — изменения не будет).
  state.set(sym, { price: 1, changePct24h: 0, lastTick: Date.now(), hasRealTick: true });
}

function pushTick(symbol, price, changePct24h) {
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) return;
  state.set(symbol, {
    price,
    changePct24h: Number.isFinite(changePct24h) ? changePct24h : (state.get(symbol)?.changePct24h || 0),
    lastTick: Date.now(),
    hasRealTick: true,
  });
}

const BINANCE_STREAM_TO_SYMBOL = Object.fromEntries(
  Object.entries(SYMBOL_TO_BINANCE).map(([sym, stream]) => [stream + '@ticker', sym])
);

let ws = null;
let wsReconnectTimer = null;
let restFallbackTimer = null;

function snapshotPrices() {
  const prices = {};
  for (const sym of SUPPORTED_SYMBOLS) {
    prices[sym] = state.get(sym)?.price ?? FALLBACK_PRICES[sym];
  }
  return prices;
}

// Сравнение "было → стало" для алертов имеет смысл только когда ОБА снимка —
// реальные тики с биржи. Если хоть одна монета ещё ни разу не получала
// реальную цену (т.е. в snapshot попал FALLBACK_PRICES, потому что сервер
// только что стартовал), сравнение с фолбэком даёт огромный фиктивный скачок
// курса (например BTC $60000 фолбэк → $78000 реальная цена = "+30%") — это
// баг, а не настоящее движение рынка. Поэтому шлём алерты только по тем
// монетам, у которых И до, И после уже стоит hasRealTick = true.
function symbolsWithRealTicks() {
  const set = new Set();
  for (const sym of SUPPORTED_SYMBOLS) {
    if (state.get(sym)?.hasRealTick) set.add(sym);
  }
  return set;
}

function connectWebSocket() {
  if (ws) return;
  try {
    ws = new WebSocket(WS_URL);
  } catch (e) {
    scheduleReconnect();
    return;
  }

  ws.on('open', () => {
    console.log('[cryptoPrices] connected to Binance live ticker stream');
    stopRestFallback();
  });

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw);
      const streamName = msg.stream; // например "btcusdt@ticker"
      const symbol = BINANCE_STREAM_TO_SYMBOL[streamName];
      if (!symbol) return;
      const d = msg.data;
      const wasReal = symbolsWithRealTicks();
      const prevPrices = snapshotPrices();
      const price = parseFloat(d && d.c); // c = последняя цена
      const changePct = parseFloat(d && d.P); // P = % изменения за 24ч
      pushTick(symbol, price, changePct);
      // Резкие движения курса → уведомления, асинхронно, не блокируя обработку потока.
      // Сравниваем только по монетам, у которых prevPrices тоже был реальным тиком —
      // иначе первый тик после старта сервера всегда выглядел бы как "резкий скачок"
      // (сравнение с FALLBACK_PRICES, а не с реальной предыдущей ценой).
      setImmediate(() => checkPriceAlerts(prevPrices, snapshotPrices(), wasReal));
    } catch (e) {
      // Игнорируем отдельные битые сообщения — поток продолжает идти.
    }
  });

  ws.on('close', () => {
    ws = null;
    console.warn('[cryptoPrices] Binance WS closed, reconnecting...');
    scheduleReconnect();
    startRestFallback();
  });

  ws.on('error', (e) => {
    console.error('[cryptoPrices] Binance WS error:', e.message);
  });
}

function scheduleReconnect() {
  if (wsReconnectTimer) return;
  wsReconnectTimer = setTimeout(() => {
    wsReconnectTimer = null;
    connectWebSocket();
  }, WS_RECONNECT_DELAY_MS);
}

/** REST-фолбэк на случай, если WS недоступен (исходящий WS заблокирован сетью)
 *  или ещё не переподключился. Крутится сам по себе через setInterval — не
 *  зависит от того, заходит ли кто-то на сайт прямо сейчас, поэтому курс
 *  продолжает обновляться и тогда, когда игроков на сайте нет (при условии,
 *  что сам процесс сервера не "уснул" — см. предупреждение в шапке файла
 *  про бесплатные тарифы хостинга). */
async function restFallbackTick() {
  try {
    const symbols = Object.keys(SYMBOL_TO_BINANCE);
    const binanceSymbols = symbols.map((s) => SYMBOL_TO_BINANCE[s].toUpperCase());
    const data = await binanceGet('/api/v3/ticker/24hr?symbols=' + encodeURIComponent(JSON.stringify(binanceSymbols))); // [{symbol:'BTCUSDT', lastPrice:'...', priceChangePercent:'...'}, ...]
    const bySymbol = Object.fromEntries(data.map((d) => [d.symbol, d]));
    const wasReal = symbolsWithRealTicks();
    const prevPrices = snapshotPrices();
    for (const [symbol, binanceSymbol] of Object.entries(SYMBOL_TO_BINANCE)) {
      const entry = bySymbol[binanceSymbol.toUpperCase()];
      if (!entry) continue;
      pushTick(symbol, parseFloat(entry.lastPrice), parseFloat(entry.priceChangePercent));
    }
    setImmediate(() => checkPriceAlerts(prevPrices, snapshotPrices(), wasReal));
  } catch (e) {
    console.error('[cryptoPrices] REST fallback error:', e.message);
    await coingeckoTick();
  }
}

// Последний запасной источник — CoinGecko (без ключа, лимит ~30 запросов/мин,
// поэтому не чаще раза в 30 секунд). Срабатывает, только если Binance недоступен
// ни по WebSocket, ни по REST.
let lastCoingeckoAt = 0;
async function coingeckoTick() {
  if (Date.now() - lastCoingeckoAt < 30000) return;
  lastCoingeckoAt = Date.now();
  try {
    const ids = Object.values(SYMBOL_TO_ID).join(',');
    const res = await fetch('https://api.coingecko.com/api/v3/simple/price?vs_currencies=usd&include_24hr_change=true&ids=' + ids,
      { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error('coingecko_status_' + res.status);
    const data = await res.json();
    const wasReal = symbolsWithRealTicks();
    const prevPrices = snapshotPrices();
    for (const [symbol, id] of Object.entries(SYMBOL_TO_ID)) {
      if (!SYMBOL_TO_BINANCE[symbol] || !data[id]) continue;
      pushTick(symbol, Number(data[id].usd), Number(data[id].usd_24h_change) || 0);
    }
    setImmediate(() => checkPriceAlerts(prevPrices, snapshotPrices(), wasReal));
  } catch (e) {
    console.error('[cryptoPrices] CoinGecko fallback error:', e.message);
  }
}

function startRestFallback() {
  if (restFallbackTimer) return;
  restFallbackTick();
  restFallbackTimer = setInterval(restFallbackTick, REST_FALLBACK_INTERVAL_MS);
}

function stopRestFallback() {
  if (restFallbackTimer) {
    clearInterval(restFallbackTimer);
    restFallbackTimer = null;
  }
}

function watchdog() {
  const now = Date.now();
  let stale = false;
  for (const sym of Object.keys(SYMBOL_TO_BINANCE)) {
    const s = state.get(sym);
    if (!s || now - s.lastTick > STALE_AFTER_MS) stale = true;
  }
  if (stale) startRestFallback();
}

let started = false;
function startTicker() {
  if (started) return;
  started = true;
  connectWebSocket();
  // Стартовый REST-запрос сразу, чтобы курс был готов с первого запроса
  // фронта, не дожидаясь первого тика по WS.
  restFallbackTick();
  // watchdog и REST-фолбэк (если запущен) держатся на setInterval, который
  // тикает сам по себе независимо от HTTP-запросов фронта — курс обновляется,
  // даже если на сайте прямо сейчас никого нет, пока жив сам процесс Node.
  setInterval(watchdog, 2000);
}
startTicker();

/**
 * Возвращает { prices: {BTC: 60000, ...}, changes: {BTC: 1.23, ...} } —
 * читает уже накопленное в памяти состояние, без похода наружу и без задержки.
 */
async function getPrices() {
  const prices = {};
  const changes = {};
  for (const sym of SUPPORTED_SYMBOLS) {
    const s = state.get(sym);
    prices[sym] = s ? s.price : FALLBACK_PRICES[sym];
    changes[sym] = s ? s.changePct24h : 0;
  }
  return { prices, changes };
}

/**
 * Сравниваем старые и новые цены. Для каждой монеты, у которой изменение
 * превышает персональный порог пользователя, шлём TG-уведомление.
 * Вызывается асинхронно, ошибки не пробрасываются наверх.
 *
 * eligibleSymbols — Set символов, для которых prevPrices ТОЧНО реальная цена
 * с биржи (а не FALLBACK_PRICES). Монеты не из этого набора пропускаем —
 * иначе самый первый тик после старта сервера сравнивается с захардкоженной
 * заглушкой и выглядит как гигантский фиктивный скачок курса.
 */
async function checkPriceAlerts(prevPrices, newPrices, eligibleSymbols) {
  try {
    // Lazy import — чтобы избежать циклических зависимостей при старте сервера
    const { query } = require('./db/pool');
    const { notifyPriceAlert } = require('./notifications');

    // Вычисляем % изменения для каждой монеты
    const alerts = []; // { symbol, changePercent, currentPrice, prevPrice }
    for (const sym of SUPPORTED_SYMBOLS) {
      if (eligibleSymbols && !eligibleSymbols.has(sym)) continue;
      const prev = prevPrices[sym];
      const curr = newPrices[sym];
      if (!prev || !curr) continue;
      const changePct = ((curr - prev) / prev) * 100;
      if (Math.abs(changePct) >= 1) { // минимум 1% — меньше не интересно ни для кого
        alerts.push({ symbol: sym, changePercent: changePct, currentPrice: curr, previousPrice: prev });
      }
    }
    if (alerts.length === 0) return;

    // Загружаем пользователей с включёнными price alerts
    const { rows: users } = await query(
      `SELECT ns.user_id, ns.price_alert_threshold, u.tg_id
       FROM user_notification_settings ns
       JOIN users u ON u.id = ns.user_id
       WHERE ns.notify_price_alert = TRUE AND u.tg_id IS NOT NULL AND u.tg_id != 0`
    );
    if (users.length === 0) return;

    // Антиспам: не шлём одно и то же уведомление чаще раза в 5 минут
    const now = Date.now();
    for (const user of users) {
      const threshold = Number(user.price_alert_threshold) || 5;
      for (const alert of alerts) {
        if (Math.abs(alert.changePercent) < threshold) continue;

        // Дедупликация через кэш в памяти
        const key = `${user.user_id}:${alert.symbol}`;
        const lastSent = alertCooldowns.get(key) || 0;
        if (now - lastSent < ALERT_COOLDOWN_MS) continue;

        alertCooldowns.set(key, now);
        // Отправляем асинхронно и не ждём
        notifyPriceAlert({
          tgId: user.tg_id,
          symbol: alert.symbol,
          changePercent: alert.changePercent,
          currentPrice: alert.currentPrice,
          previousPrice: alert.previousPrice,
        }).catch(e => console.error('[cryptoPrices] notifyPriceAlert error:', e.message));
      }
    }
  } catch (e) {
    console.error('[cryptoPrices] checkPriceAlerts error:', e.message);
  }
}

// Кэш последних отправленных алертов: "userId:symbol" → timestamp
const alertCooldowns = new Map();
// Не шлём одинаковое уведомление чаще раза в 5 минут (5 * 60 * 1000 ms)
const ALERT_COOLDOWN_MS = 5 * 60 * 1000;

module.exports = { getPrices, SUPPORTED_SYMBOLS, SYMBOL_TO_ID };
