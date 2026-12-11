require('dotenv').config();
const express = require('express');
const cors = require('cors');
const http = require('http');

const { initSchema } = require('./db/pool');
const { attachWebSocketServer } = require('./ws/hub');
const { startBotPolling } = require('./botPolling');
const { initNftUpgradeManifest } = require('./nftUpgradeManifest');
const { getMaintenanceState, maintenanceGate } = require('./maintenance');

const app = express();
const server = http.createServer(app);

// ── Базовые middleware ──────────────────────────────────────────
app.use(cors({ origin: true, credentials: false }));
// Лимит на JSON body. Файлы (аватарки/фото) сюда больше не попадают — они идут
// через multipart POST /api/upload/image со своим лимитом в 8MB (см. routes/upload.js).
// Здесь остаются только обычные текстовые поля (сообщения чата, анкеты, переводы и т.д.),
// поэтому лимит можно держать заметно меньше, чем раньше — это же не даёт протащить
// огромный файл в обход multer-лимита через какое-нибудь JSON-поле.
app.use(express.json({ limit: '256kb' }));

// ВАЖНО: файлы больше НЕ раздаются со статического диска (express.static на папке
// uploads/) — Render Free и подобные ephemeral-хостинги не дают постоянный диск,
// эта папка очищается при каждом редеплое/рестарте. Теперь содержимое файлов
// хранится в Postgres и отдаётся через GET /api/upload/:id (см. routes/upload.js),
// которая переживает редеплои так же, как и остальные данные приложения.

// ── Health check (Render использует это, чтобы понять, что сервис жив) ──
app.get('/health', (req, res) => res.json({ ok: true, time: new Date().toISOString() }));
app.get('/', (req, res) => res.json({ ok: true, service: 'usa-gov-suite-backend' }));

// Все /api-ответы — живые данные (ленты, сообщения, счётчики). Запрещаем любое
// кэширование: без этого WebView мог отдавать устаревший GET /api/instagram/feed,
// и только что опубликованный пост «пропадал» из ленты при возврате в приложение.
// GET /api/upload/:id выставляет свой заголовок уже ПОСЛЕ этого middleware и
// переопределяет его на immutable — загруженные файлы неизменяемы и кэшуются навсегда.
app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  next();
});

// ── Роуты ────────────────────────────────────────────────────────
// ── Ограничение частоты запросов ─────────────────────────────────
// rateLimit.js был написан, но нигде не подключался. Лимиты заданы с запасом:
// игроки из одной мобильной сети часто сидят за одним IP (CGNAT), поэтому
// ограничиваем только изменяющие запросы (POST/PUT/PATCH/DELETE) денежных и
// прочих роутов, а GET (ленты, балансы) не трогаем.
const { rateLimit } = require('./middleware/rateLimit');
const WRITE_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'];
// Каждое приложение телефона (iframe) входит само — это ~10 запросов на одно открытие,
// поэтому лимит щедрый: он защищает от перебора, а не от обычных перезаходов.
app.use('/api/auth', rateLimit({ windowMs: 60 * 1000, max: 200, keyPrefix: 'auth' }));
for (const prefix of ['/api/wallet', '/api/trading', '/api/treasury', '/api/darknet', '/api/business', '/api/factions', '/api/crime-factions', '/api/promo', '/api/mail', '/api/inventory', '/api/dn']) {
  app.use(prefix, rateLimit({ windowMs: 60 * 1000, max: 60, keyPrefix: 'money' + prefix, methods: WRITE_METHODS }));
}
// Общий лимит на остальные изменяющие запросы. /api/server (Lua-бот Roblox)
// исключён: он защищён ключом и шлёт все запросы с одного IP игрового сервера,
// так что IP-лимит резал бы оплаты всех игроков сразу.
const generalWriteLimit = rateLimit({ windowMs: 60 * 1000, max: 120, keyPrefix: 'write', methods: WRITE_METHODS });
app.use('/api', (req, res, next) => (req.path.startsWith('/server/') ? next() : generalWriteLimit(req, res, next)));

app.use('/api/auth', require('./routes/auth'));

// Раздача уже загруженных файлов (просмотр фото/аватарок) — это статический
// ресурс, а не функциональность сайта: <img src="..."> не может передать
// Authorization-заголовок, поэтому даже tech_admin/owner не смогли бы увидеть
// картинки, если бы GET /api/upload/:id проходил через maintenanceGate ниже.
// Ставим ЭТУ раздачу до гейта, чтобы фото продолжали открываться всем во время
// тех. работ — так же, как они продолжают отдаваться после любого редеплоя.
// Сама ЗАГРУЗКА новых файлов (POST) остаётся под гейтом (см. app.use('/api/upload', ...) ниже).
app.get('/api/upload/:idWithExt', require('./routes/upload').getFile);

// Режим "Тех. работы": блокирует все остальные /api-роуты для всех, кроме
// tech_admin/owner, когда включён (см. maintenance.js). Стоит ПОСЛЕ /api/auth
// намеренно — вход в аккаунт должен работать всегда (иначе владелец/тех-админ
// не смогут даже авторизоваться и подтвердить свою роль, если у них истёк
// или отсутствует токен), а публичный статус-эндпоинт ниже тоже должен быть
// доступен без авторизации, чтобы фронт мог показать заглушку до логина.
app.get('/api/maintenance-status', async (req, res) => {
  try {
    const state = await getMaintenanceState();
    res.json({ enabled: state.enabled, message: state.message || null });
  } catch (e) {
    res.json({ enabled: false, message: null });
  }
});
app.use('/api', maintenanceGate);

// Приложения телефона работают от имени активного персонажа (см. personas.js).
const { personaScope } = require('./middleware/auth');
app.use('/api/upload', require('./routes/upload').router);
app.use('/api/telegram', personaScope('strict'), require('./routes/telegramClone'));
app.use('/api/instagram', personaScope('strict'), require('./routes/instagram'));
app.use('/api/wallet', personaScope('strict'), require('./routes/wallet'));
app.use('/api/gov', require('./routes/gov'));
app.use('/api/factions', personaScope('strict'), require('./routes/factions'));
app.use('/api/crime-factions', personaScope('strict'), require('./routes/crimeFactions'));
app.use('/api/business', personaScope('strict'), require('./routes/business'));
app.use('/api/treasury', require('./routes/treasury'));
app.use('/api/darknet', personaScope('strict'), require('./routes/darknet'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api/server', require('./routes/serverApi'));
app.use('/api/phone', personaScope('soft'), require('./routes/phone'));
app.use('/api/promo', require('./routes/promo'));
app.use('/api/mail', personaScope('strict'), require('./routes/mail'));
app.use('/api/inventory', personaScope('strict'), require('./routes/inventory'));
// Админ-часть (/api/dn/admin) — от имени аккаунта, игровая — от имени персонажа
app.use('/api/dn', (req, res, next) => { if (!req.path.startsWith('/admin')) req.personaScope = 'strict'; next(); }, require('./routes/darknetPlus'));

// ── 404 для неизвестных API-роутов ─────────────────────────────
app.use('/api', (req, res) => res.status(404).json({ error: 'not_found' }));

// ── Обработка ошибок ─────────────────────────────────────────────
app.use((err, req, res, next) => {
  console.error('[server] unhandled error:', err);
  res.status(500).json({ error: 'server_error' });
});

const PORT = process.env.PORT || 3000;

async function start() {
  try {
    await initSchema();
  } catch (e) {
    console.error('[server] failed to init schema:', e);
    // Продолжаем запуск — health check должен отвечать даже если БД временно недоступна,
    // чтобы Render не считал деплой мёртвым во время ожидания подключения к БД.
  }
  try {
    await require('./adminIds').syncTechAdmins();
    await require('./personas').backfill().catch((e) => console.error('[personas] backfill error:', e.message));
  } catch (e) {
    console.error('[server] failed to sync main admin roles:', e);
  }
  try {
    await initNftUpgradeManifest();
  } catch (e) {
    console.error('[server] failed to init NFT upgrade manifest:', e);
    // Не блокируем старт сервера — без манифеста апгрейд просто вернёт ошибку по запросу,
    // остальной сайт продолжит работать.
  }
  server.listen(PORT, () => {
    console.log(`[server] listening on port ${PORT}`);
  });
  attachWebSocketServer(server);
  console.log('[server] websocket server attached at /ws');

  // Самопинг раз в 4 минуты (Render Free засыпает после ~15 минут БЕЗ ВХОДЯЩИХ
  // HTTP-запросов — это отдельно от долгоживущих исходящих соединений вроде
  // long-polling бота или Binance WS, которые сами по себе сон не предотвращают).
  // Без этого при отсутствии игроков сайт засыпает, и вместе с процессом
  // останавливаются вообще все таймеры — включая живые курсы криптовалют
  // (cryptoPrices.js), веб-сокет с Binance, и таймер зарплат
  // фракций. Первый запрос после сна поднимает процесс заново (30-50с), но
  // дальше самопинг не даёт снова заснуть, пока хостинг не перезапустят.
  // RENDER_EXTERNAL_URL — переменная, которую Render сам прописывает в
  // окружении сервиса; если её нет (локальный запуск, другой хостинг без
  // сна) — самопинг просто не запускается, он не нужен.
  const selfUrl = process.env.RENDER_EXTERNAL_URL || process.env.SELF_PING_URL;
  if (selfUrl) {
    const pingUrl = selfUrl.replace(/\/+$/, '') + '/health';
    setInterval(() => {
      fetch(pingUrl).catch((e) => console.warn('[server] self-ping failed:', e.message));
    }, 4 * 60 * 1000);
    console.log('[server] self-ping enabled →', pingUrl);
  } else {
    console.log('[server] self-ping disabled (no RENDER_EXTERNAL_URL/SELF_PING_URL set)');
  }

  // Таймер выплаты зарплат фракций: каждые 15 минут проверяет, у кого созрела зп,
  // и выплачивает её из казны (см. factionPayroll.js). Также выплаты запускаются
  // сразу после каждого пополнения казны.
  require('./factionPayroll').startFactionPayrollTimer();
  require('./crimeFactionPayroll').startCrimeFactionPayrollTimer();
  require('./businessPayroll').startBusinessPayrollTimer();

  // Запускаем бота (long polling) — он слушает /start и присылает кнопку
  // для открытия Mini App. Не блокирует остальной сервер.
  startBotPolling();

  // Автобэкап всей БД (включая файлы/фото из uploads.data) в личку тех-админа
  // (ADMIN_TG_ID) через бота: один раз сразу при старте сервера, и затем
  // повторно каждые 6 часов, пока процесс жив (см. dbBackup.js).
  require('./dbBackup').startDbBackupTimer();
}

start();

module.exports = { app, server };