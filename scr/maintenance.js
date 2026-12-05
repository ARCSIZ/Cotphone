/**
 * maintenance.js — режим "Тех. работы".
 *
 * Когда включён:
 *  - tech_admin и owner продолжают пользоваться сайтом как обычно (весь API
 *    для них не блокируется).
 *  - Все остальные (user, admin, неавторизованные) получают 503 с
 *    error: 'maintenance' на любой /api-запрос — фронт по этому коду красиво
 *    показывает полноэкранную заглушку "Ведутся технические работы" вместо
 *    контента приложения.
 *
 * Хранится в app_settings (простая KV-таблица, см. schema.sql) под ключом
 * 'maintenance', значение — { enabled: boolean, message: string|null,
 * updatedAt: string, updatedBy: number|null }. Читается из БД на каждый
 * запрос (лёгкий SELECT по PK, не файл/env — значит правило применяется сразу
 * на всех процессах/инстансах без рестарта).
 */

const { query } = require('./db/pool');
const { isStaff } = require('./roles');
const jwt = require('jsonwebtoken');
const { SECRET } = require('./middleware/auth');

const SETTINGS_KEY = 'maintenance';

const DEFAULT_STATE = {
  enabled: false,
  message: null,
  updatedAt: null,
  updatedBy: null,
};

/** Может ли роль пользоваться сайтом во время тех. работ (полный доступ). */
function isExemptFromMaintenance(role) {
  return role === 'tech_admin' || role === 'owner';
}

/** Читает текущее состояние режима тех. работ. Никогда не бросает — при ошибке считает, что режим выключен. */
async function getMaintenanceState() {
  try {
    const { rows } = await query('SELECT value FROM app_settings WHERE key = $1', [SETTINGS_KEY]);
    if (rows.length === 0) return { ...DEFAULT_STATE };
    const value = rows[0].value || {};
    return {
      enabled: !!value.enabled,
      message: value.message || null,
      updatedAt: value.updatedAt || null,
      updatedBy: value.updatedBy || null,
    };
  } catch (e) {
    console.error('[maintenance] failed to read state, defaulting to disabled:', e.message);
    return { ...DEFAULT_STATE };
  }
}

/** Включает/выключает режим тех. работ. actorId/actorUsername — кто изменил (для лога/подписи). */
async function setMaintenanceState(enabled, message, actorId) {
  const value = {
    enabled: !!enabled,
    message: message ? String(message).slice(0, 500) : null,
    updatedAt: new Date().toISOString(),
    updatedBy: actorId || null,
  };
  await query(
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES ($1, $2, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [SETTINGS_KEY, JSON.stringify(value)]
  );
  return value;
}

/**
 * Express middleware: блокирует API для всех, кроме tech_admin/owner, когда
 * включён режим тех. работ. Ставится глобально до роутов и не требует, чтобы
 * конкретный роут уже вызвал requireAuth — сам аккуратно пытается прочитать
 * и провалидировать JWT из заголовка (если он есть), чтобы понять роль.
 * Невалидный/отсутствующий токен трактуется как "не staff" (блокируется),
 * а не как ошибка авторизации — это не эндпоинт логина, тут только фильтр.
 */
async function maintenanceGate(req, res, next) {
  try {
    const state = await getMaintenanceState();
    if (!state.enabled) return next();

    let role = null;
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (token) {
      try {
        const decoded = jwt.verify(token, SECRET);
        const { rows } = await query('SELECT role FROM users WHERE id = $1', [decoded.uid]);
        role = rows[0]?.role || null;
        // Прокидываем на будущее — если гейт стоит перед requireAuth в цепочке,
        // следующим middleware не придётся делать этот SELECT повторно.
        req.user = req.user || decoded;
        if (req.user) req.user.role = role;
      } catch (e) {
        role = null; // невалидный/просроченный токен — как будто гостя
      }
    }

    if (isExemptFromMaintenance(role)) return next();

    return res.status(503).json({
      error: 'maintenance',
      message: state.message || null,
    });
  } catch (e) {
    console.error('[maintenance] gate check failed, failing open:', e.message);
    // Не роняем весь сайт из-за сбоя проверки режима тех. работ.
    return next();
  }
}

module.exports = {
  getMaintenanceState,
  setMaintenanceState,
  isExemptFromMaintenance,
  maintenanceGate,
  isStaff,
};
