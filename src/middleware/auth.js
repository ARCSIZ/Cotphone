const jwt = require('jsonwebtoken');
const { query } = require('../db/pool');
const { isStaff } = require('../roles');

const JWT_SECRET = process.env.JWT_SECRET;
// В production никогда не тихо-падаем на предсказуемый дефолтный секрет — это
// позволило бы кому угодно самому подписать себе JWT с любым uid/is_admin и
// полностью обойти авторизацию (в т.ч. выдать себе tech_admin). Раньше сервер
// просто логировал warning и продолжал работать с общеизвестной строкой-фолбэком,
// что легко пропустить при деплое. Вне production (локальная разработка) фолбэк
// оставляем ради удобства, но громко предупреждаем.
//
// Фолбэк разрешён ТОЛЬКО при явном NODE_ENV=development. Раньше проверка была
// "падать, если NODE_ENV=production" — но ни Dockerfile, ни fly.toml NODE_ENV
// не выставляли, так что на проде с забытым JWT_SECRET сервер молча стартовал
// с общеизвестным секретом.
if (!JWT_SECRET) {
  if (process.env.NODE_ENV !== 'development') {
    throw new Error('[auth] JWT_SECRET is not set — refusing to start. Set JWT_SECRET (or NODE_ENV=development for local runs).');
  }
  console.warn('[auth] JWT_SECRET is not set — using an insecure dev-only fallback (NODE_ENV=development).');
}
const SECRET = JWT_SECRET || 'insecure-dev-secret-change-me';

const TOKEN_TTL = '30d';

function issueToken(payload) {
  // payload: { uid: <internal user id>, tg_id: <telegram id>, is_admin: bool }
  return jwt.sign(payload, SECRET, { expiresIn: TOKEN_TTL });
}

// requireAuth проверяет токен И (важно) актуальный бан-статус на каждый запрос —
// иначе забаненный игрок с ещё не истёкшим 30-дневным токеном мог бы продолжать
// пользоваться сайтом до истечения токена, хотя администратор его уже забанил.
// Единственное исключение — GET /api/auth/me (см. routes/auth.js), которому
// самому нужно уметь ответить "ты забанен", а не тихо словить общий 401/403.
async function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'no_token' });
  let decoded;
  try {
    decoded = jwt.verify(token, SECRET);
  } catch (e) {
    return res.status(401).json({ error: 'invalid_token' });
  }
  req.user = decoded; // { uid, tg_id, is_admin }
  req.user.accountId = decoded.uid;
  try {
    const { rows } = await query('SELECT is_banned, ban_reason, role, is_admin, tg_id FROM users WHERE id = $1', [decoded.uid]);
    if (!rows.length) return res.status(401).json({ error: 'unknown_account' });
    req.user.role = rows[0].role;
    if (rows[0].is_banned) {
      return res.status(403).json({ error: 'banned', reason: rows[0].ban_reason || null });
    }
    // Обязательная подписка на канал/группу проекта (src/subscription.js).
    // Сотрудники не проверяются; /api/phone/subscription — сама перепроверка.
    if (!req.subscriptionChecked && !isStaff(rows[0].role)
        && !String(req.originalUrl || '').startsWith('/api/phone/subscription')) {
      const sub = await require('../subscription').check(rows[0].tg_id);
      if (!sub.ok) return res.status(403).json({ error: 'subscription_required', missing: sub.missing });
    }
    req.subscriptionChecked = true;
    // Приложения «телефона» (кошелёк, Telegram, Instagram, бизнесы…) работают от
    // имени АКТИВНОГО персонажа: req.user.uid подменяется на его persona-ряд.
    // Аккаунтные маршруты (USA.gov, админка, auth) остаются на аккаунте.
    // personaScope ставится в server.js перед монтированием таких роутеров.
    if (req.personaResolved) {
      // requireAuth вызван повторно (router.use + на маршруте) — повторяем подмену.
      if (req.personaUid) { req.user.uid = req.personaUid; req.user.characterId = req.personaCharId; }
      req.user.personaLocked = req.personaLocked;
    } else if (req.personaScope) {
      const { resolveActive } = require('../personas');
      const active = await resolveActive(decoded.uid);
      req.user.personaLocked = active.locked;
      req.personaLocked = active.locked;
      if (!active.personaUserId) {
        if (req.personaScope === 'strict') {
          return res.status(403).json({ error: 'character_locked', reason: active.locked });
        }
      } else {
        req.user.uid = active.personaUserId;
        req.user.characterId = active.character.id;
        req.personaUid = active.personaUserId;
        req.personaCharId = active.character.id;
      }
      req.personaResolved = true;
    }
  } catch (e) {
    console.error('[auth] ban check failed:', e);
    return res.status(500).json({ error: 'server_error' });
  }
  next();
}

// Токен живёт до 30 дней и несёт is_admin как снимок на момент выдачи. Если у пользователя
// когда-либо отзовут права (сейчас это не предусмотрено UI, но это защита на будущее),
// старый токен иначе продолжал бы работать как админский до истечения TTL. Поэтому здесь
// всегда перепроверяем актуальное значение is_admin в БД, а не доверяем только payload.
async function requireAdmin(req, res, next) {
  if (!req.user) return res.status(403).json({ error: 'admin_only' });
  try {
    const { rows } = await query('SELECT role, is_admin, is_banned FROM users WHERE id = $1', [req.user.accountId || req.user.uid]);
    if (rows.length === 0 || rows[0].is_banned || !isStaff(rows[0].role)) {
      return res.status(403).json({ error: 'admin_only' });
    }
    // Прокидываем актуальную роль дальше по цепочке роутов, чтобы не делать
    // повторный SELECT в каждом отдельном обработчике admin.js.
    req.user.role = rows[0].role;
    next();
  } catch (e) {
    console.error('[auth] requireAdmin db check failed:', e);
    return res.status(500).json({ error: 'server_error' });
  }
}

// requireApprovedCharacter — гейт "нужен хотя бы один одобренный персонаж (анкета
// в USA.gov, gov_applications.status = 'approved')", чтобы пользоваться приложением.
// Уже применяется как разовая проверка на онбординге в telegramClone.js/instagram.js
// (там дальше есть свой профиль клона, регать который можно только с персонажем).
// У Wallet и Darknet нет отдельного онбординга — там это должен быть общий гейт на
// ВСЕ эндпоинты роутера, иначе можно пользоваться кошельком/даркнетом вообще без
// персонажа. Ставится после requireAuth (нужен req.user.uid).
async function requireApprovedCharacter(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'no_token' });
  try {
    const { rows } = await query(
      `SELECT id FROM gov_applications
       WHERE (persona_user_id = $1::bigint OR user_id = $2::bigint) AND status = 'approved' AND deleted_at IS NULL LIMIT 1`,
      [req.user.uid, req.user.accountId || req.user.uid]
    );
    if (rows.length === 0) {
      return res.status(403).json({ error: 'no_approved_character' });
    }
    next();
  } catch (e) {
    console.error('[auth] requireApprovedCharacter db check failed:', e);
    return res.status(500).json({ error: 'server_error' });
  }
}

/** Ставится в server.js перед роутерами «телефона»: см. requireAuth. */
function personaScope(mode = 'strict') {
  return (req, res, next) => { req.personaScope = mode; next(); };
}

module.exports = { personaScope, issueToken, requireAuth, requireAdmin, requireApprovedCharacter, SECRET };
