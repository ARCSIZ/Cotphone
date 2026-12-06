/**
 * "Живой" тикер цены для приложения-трейдинга (см. routes/trading.js).
 *
 * БЫЛО: курс брался из cryptoPrices.js (обновляется раз в 60с через REST
 * к CoinGecko) и поверх него достраивался искусственный шум (random walk),
 * чтобы за 5-60 секунд сделки цена вообще успевала шевелиться. Из-за этого
 * график выглядел "ненастоящим" — реальная цена почти не двигалась внутри
 * минутного окна, а видимое движение было полностью нарисовано сервером.
 *
 * СТАЛО: подключаемся напрямую к публичному Binance WebSocket
 * (wss://stream.binance.com:9443) и берём РЕАЛЬНЫЕ сделки биржи в реальном
 * времени — так же, как это делает Pocket Option и подобные сервисы.
 * Никакого API-ключа не нужно, лимитов на этот стрим нет (в отличие от REST).
 * Цена в state.live теперь ВСЕГДА равна последней реальной цене последней
 * сделки на Binance — искусственный шум больше не нужен и убран.
 *
 * На случай, если исходящие WebSocket-соединения заблокированы (некоторые
 * дешёвые хостинги/сети режут исходящий WS), есть fallback: REST-поллинг
 * Binance раз в 2 секунды. Это не тик-в-тик, но всё равно на порядок чаще
 * и честнее, чем прежние 60 секунд, и не требует ключа.
 */
const WebSocket = require('ws');

// Binance-символ для нашего внутреннего символа. Пока торгуется только BTC
// (см. routes/trading.js), но список сделан расширяемым.
const SYMBOL_TO_BINANCE = {
  BTC: 'btcusdt',
  ETH: 'ethusdt',
  SOL: 'solusdt',
  BNB: 'bnbusdt',
  DOGE: 'dogeusdt',
  XRP: 'xrpusdt',
  ADA: 'adausdt',
  TON: 'tonusdt',
};

// Публичные рыночные данные Binance. Основной api/stream.binance.com отвечает
// 451 «restricted location» на запросы из США (а сервер на Fly стоит в iad,
// Вирджиния), поэтому курсы залипали на FALLBACK_PRICES. Домены
// *.binance.vision — официальные «market data only» зеркала без гео-блокировки.
const WS_BASE = process.env.BINANCE_WS_BASE || 'wss://data-stream.binance.vision:443';
const REST_BASES = (process.env.BINANCE_REST_BASES || 'https://data-api.binance.vision,https://api.binance.com').split(',').map((x) => x.trim()).filter(Boolean);
let restBaseIdx = 0;
const WS_URL = WS_BASE + '/stream?streams=' +
  Object.values(SYMBOL_TO_BINANCE).map((s) => s + '@trade').join('/');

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
// Если ни одного тика (ни по WS, ни по REST-фолбэку) не было дольше этого —
// считаем поток "подвисшим" и на всякий случай тоже дёргаем REST, чтобы
// история не застывала на месте.
const STALE_AFTER_MS = 5000;

// symbol -> { live: number, history: [{t, p}], lastTick: number }
const state = new Map();

function ensureSymbolState(symbol, initialPrice) {
  if (!state.has(symbol)) {
    state.set(symbol, {
      live: initialPrice,
      history: [{ t: Date.now(), p: initialPrice }],
      lastTick: Date.now(),
    });
  }
  return state.get(symbol);
}

function pushTick(symbol, price) {
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) return;
  const s = ensureSymbolState(symbol, price);
  s.live = price;
  s.lastTick = Date.now();
  s.history.push({ t: s.lastTick, p: price });
  // Держим последний час истории — сделки могут длиться до 60 минут, и график
  // должен уметь зумиться на весь этот таймфрейм.
  const cutoff = s.lastTick - 60 * 60 * 1000;
  while (s.history.length > 2 && s.history[0].t < cutoff) s.history.shift();
}

const BINANCE_STREAM_TO_SYMBOL = Object.fromEntries(
  Object.entries(SYMBOL_TO_BINANCE).map(([sym, stream]) => [stream + '@trade', sym])
);

let ws = null;
let wsReconnectTimer = null;
let restFallbackTimer = null;

function connectWebSocket() {
  if (ws) return;
  try {
    ws = new WebSocket(WS_URL);
  } catch (e) {
    scheduleReconnect();
    return;
  }

  ws.on('open', () => {
    console.log('[tradingPrices] connected to Binance live trade stream');
    // Пока WS жив, REST-фолбэк не нужен.
    stopRestFallback();
  });

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw);
      const streamName = msg.stream; // например "btcusdt@trade"
      const symbol = BINANCE_STREAM_TO_SYMBOL[streamName];
      if (!symbol) return;
      const price = parseFloat(msg.data && msg.data.p);
      pushTick(symbol, price);
    } catch (e) {
      // Игнорируем отдельные битые сообщения — поток продолжает идти.
    }
  });

  ws.on('close', () => {
    ws = null;
    console.warn('[tradingPrices] Binance WS closed, reconnecting...');
    scheduleReconnect();
    startRestFallback(); // подстрахуемся REST-поллингом, пока WS не восстановится
  });

  ws.on('error', (e) => {
    console.error('[tradingPrices] Binance WS error:', e.message);
    // 'close' сработает следом и запустит переподключение/фолбэк.
  });
}

function scheduleReconnect() {
  if (wsReconnectTimer) return;
  wsReconnectTimer = setTimeout(() => {
    wsReconnectTimer = null;
    connectWebSocket();
  }, WS_RECONNECT_DELAY_MS);
}

/** REST-фолбэк на случай, если WS недоступен (исходящий WS заблокирован сетью). */
async function restFallbackTick() {
  try {
    const symbols = Object.keys(SYMBOL_TO_BINANCE);
    const binanceSymbols = symbols.map((s) => SYMBOL_TO_BINANCE[s].toUpperCase());
    const data = await binanceGet('/api/v3/ticker/price?symbols=' + encodeURIComponent(JSON.stringify(binanceSymbols))); // [{symbol:'BTCUSDT', price:'...'}, ...]
    const bySymbol = Object.fromEntries(data.map((d) => [d.symbol, parseFloat(d.price)]));
    for (const [symbol, binanceSymbol] of Object.entries(SYMBOL_TO_BINANCE)) {
      const price = bySymbol[binanceSymbol.toUpperCase()];
      pushTick(symbol, price);
    }
  } catch (e) {
    console.error('[tradingPrices] REST fallback error:', e.message);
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

// Если давно не было ни одного тика ни по одному из символов — подстрахуемся
// REST-запросом, даже если WS формально "открыт" (например, залип без ошибки).
function watchdog() {
  const now = Date.now();
  let stale = state.size === 0; // ещё ни одного тика не пришло вообще
  for (const s of state.values()) {
    if (now - s.lastTick > STALE_AFTER_MS) stale = true;
  }
  if (stale) startRestFallback();
}

let started = false;
function startTicker() {
  if (started) return;
  started = true;
  connectWebSocket();
  // Стартовый REST-запрос сразу, чтобы цена была готова с первого запроса
  // фронта, не дожидаясь первой сделки по WS (которая может прийти не сразу).
  restFallbackTick();
  setInterval(watchdog, 2000);
}

/** Текущая живая цена символа (например 'BTC'). Возвращает null, если ещё не готова. */
function getLivePrice(symbol) {
  const s = state.get(symbol);
  return s ? s.live : null;
}

/** Последние N миллисекунд истории тиков — для отрисовки графика на фронте. */
function getHistory(symbol, sinceMs) {
  const s = state.get(symbol);
  if (!s) return [];
  const cutoff = Date.now() - sinceMs;
  return s.history.filter((p) => p.t >= cutoff);
}

/**
 * Цена на конкретный момент времени targetMs (или ближайший к нему тик из истории).
 *
 * closeDuePositions() в routes/trading.js закрывает позицию по цене на момент
 * истечения таймера (closes_at), а не по цене в момент, когда сервер фактически
 * обработал закрытие — setInterval не гарантирует запуск ровно вовремя.
 * Находим в истории тик, ближайший по времени к targetMs, и считаем исход по нему.
 */
function getPriceAt(symbol, targetMs) {
  const s = state.get(symbol);
  if (!s || s.history.length === 0) return null;
  let best = s.history[0];
  let bestDiff = Math.abs(best.t - targetMs);
  for (let i = 1; i < s.history.length; i++) {
    const diff = Math.abs(s.history[i].t - targetMs);
    if (diff < bestDiff) {
      best = s.history[i];
      bestDiff = diff;
    }
    // история отсортирована по времени — как только начали удаляться, дальше только хуже
    if (s.history[i].t > targetMs && diff >= bestDiff) break;
  }
  return best.p;
}

module.exports = { startTicker, getLivePrice, getHistory, getPriceAt };
