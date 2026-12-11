const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { query } = require('../db/pool');

const router = express.Router();

// Поле photo в анкете должно быть валидным путём, отданным нашим /api/upload
// (реальный фронт всегда грузит фото через POST /api/upload/image и кладёт в это
// поле именно такой URL). Любая другая строка (например, содержащая кавычки/onerror,
// или произвольный data:base64 в обход файлового лимита в 8MB на /api/upload)
// блокируется — иначе она без экранирования атрибута попадает в src="..." на
// фронте (в т.ч. в админ-панели), а также позволяла бы протащить огромный файл
// через JSON body в обход multer-лимита.
const UPLOAD_URL_RE = /^\/api\/upload\/\d+\.(jpg|jpeg|png|webp|gif)$/;
function isValidPhotoValue(v) {
  return typeof v === 'string' && UPLOAD_URL_RE.test(v);
}

function genCaseNumber() {
  const letter = String.fromCharCode(65 + Math.floor(Math.random() * 26));
  const p1 = Math.floor(100 + Math.random() * 900);
  const p2 = Math.floor(100 + Math.random() * 900);
  const p3 = Math.floor(100 + Math.random() * 900);
  return `${letter}${p1}-${p2}-${p3}`;
}

// Максимум персонажей (слотов) на один Telegram-аккаунт.
const MAX_CHARACTER_SLOTS = 3;

/**
 * Возвращает "живые" слоты пользователя: для каждого slot 1..MAX_CHARACTER_SLOTS —
 * последнюю НЕ удалённую анкету в этом слоте (если есть). Слот свободен, если в
 * нём либо вообще не было анкет, либо последняя анкета в нём была удалена
 * (deleted_at IS NOT NULL) — тогда слот можно занять новым персонажем.
 */
async function getLiveSlots(userId) {
  const { rows } = await query(
    `SELECT DISTINCT ON (a.slot) a.id, a.slot, a.case_number, a.full_name, a.form_data, a.status,
            a.passport_number, a.reviewed_at, a.submitted_at, a.deleted_at, a.reject_reason,
            r.tg_username AS reviewed_by_username, r.tg_first_name AS reviewed_by_name
     FROM gov_applications a
     LEFT JOIN users r ON r.id = a.reviewed_by
     WHERE a.user_id = $1
     ORDER BY a.slot ASC, a.submitted_at DESC`,
    [userId]
  );
  return rows;
}

/**
 * POST /api/gov/applications
 * body: { formData: {...весь state с анкеты...}, slot?: 1|2|3 }
 * Подаёт анкету нового персонажа в указанный (или первый свободный) слот.
 * Максимум MAX_CHARACTER_SLOTS "живых" персонажей на аккаунт одновременно —
 * если персонажа в слоте удалил админ, слот освобождается и его можно занять
 * заново. Переподача (повторная отправка в тот же слот, где уже есть
 * pending/rejected анкета) обновляет именно этот слот, а не плодит новый.
 */
router.post('/applications', requireAuth, async (req, res) => {
  const formData = req.body?.formData;
  if (!formData || typeof formData !== 'object') return res.status(400).json({ error: 'form_data_required' });
  if (formData.photo !== undefined && formData.photo !== null && formData.photo !== '' && !isValidPhotoValue(formData.photo)) {
    return res.status(400).json({ error: 'invalid_photo' });
  }

  let requestedSlot = req.body?.slot !== undefined ? parseInt(req.body.slot, 10) : null;
  if (requestedSlot !== null && (!Number.isInteger(requestedSlot) || requestedSlot < 1 || requestedSlot > MAX_CHARACTER_SLOTS)) {
    return res.status(400).json({ error: 'invalid_slot' });
  }

  const fullName = [formData.firstName, formData.lastName].filter(Boolean).join(' ').trim() || 'Без имени';
  let chosenSlot = null; // нужен и в ветке повтора после конфликта номера паспорта

  try {
    const liveSlots = await getLiveSlots(req.user.uid);
    // Слот считается занятым, если последняя анкета в нём НЕ удалена И НЕ отклонена.
    // Отклонённые (rejected) анкеты не занимают слот навсегда — игрок может
    // переподать нового персонажа в тот же слот после отказа.
    const occupied = new Map();
    for (const r of liveSlots) {
      if (!r.deleted_at && r.status !== 'rejected') occupied.set(r.slot, r);
    }

    let slot = requestedSlot;
    if (slot !== null && occupied.has(slot)) {
      return res.status(409).json({ error: 'slot_occupied' });
    }
    if (slot === null) {
      // Автовыбор: первый свободный слот, либо (если это переподача после
      // отказа) тот же слот, где лежит последняя rejected/deleted анкета этого
      // пользователя — просто чтобы не плодить лишние слоты зря.
      const reusable = liveSlots.find(r => !occupied.has(r.slot));
      for (let s = 1; s <= MAX_CHARACTER_SLOTS; s++) {
        if (!occupied.has(s)) { slot = s; break; }
      }
      if (slot === null) return res.status(409).json({ error: 'slot_limit_reached', limit: MAX_CHARACTER_SLOTS });
    }

    let caseNumber = genCaseNumber();
    for (let i = 0; i < 5; i++) {
      const clash = await query('SELECT id FROM gov_applications WHERE case_number = $1', [caseNumber]);
      if (clash.rows.length === 0) break;
      caseNumber = genCaseNumber();
    }

    // Номер паспорта теперь выдаётся НЕ на пользователя, а на слот/персонажа —
    // у каждого из трёх персонажей одного аккаунта свой отдельный номер паспорта,
    // так как это отдельные RP-личности с общим только кошельком (см. wallet).
    // Если в этом слоте раньше уже был персонаж (например, отклонённый) —
    // переиспользуем его номер паспорта, а не выдаём новый на каждую переподачу.
    const slotHistory = liveSlots.find(r => r.slot === slot);
    let passportNumber = slotHistory?.passport_number || null;
    chosenSlot = slot;
    if (passportNumber) {
      // Номер паспорта уникален во всей таблице, поэтому раньше переподача в слот после
      // отказа ВСЕГДА падала в ветку «конфликт», а та молча клала анкету в слот 1 —
      // поверх одобренного персонажа игрока. Забираем номер у старой (отклонённой/удалённой)
      // анкеты этого же слота, чтобы новая могла его занять.
      await query(
        `UPDATE gov_applications SET passport_number = NULL
         WHERE user_id = $1 AND slot = $2 AND passport_number = $3 AND (status = 'rejected' OR deleted_at IS NOT NULL)`,
        [req.user.uid, slot, passportNumber]
      );
    }
    if (!passportNumber) {
      const seqRes = await query('SELECT COALESCE(MAX(passport_number), 0) + 1 AS next FROM gov_applications');
      passportNumber = Number(seqRes.rows[0].next) || null;
    }

    const { rows } = await query(
      `INSERT INTO gov_applications (user_id, slot, case_number, full_name, form_data, status, passport_number)
       VALUES ($1, $2, $3, $4, $5, 'pending', $6)
       RETURNING id, slot, case_number, full_name, form_data, status, passport_number, submitted_at`,
      [req.user.uid, slot, caseNumber, fullName, JSON.stringify(formData), passportNumber]
    );

    return res.status(201).json({ application: rows[0] });
  } catch (e) {
    if (e.code === '23505' && e.constraint === 'idx_gov_apps_passport') {
      // Гонка редчайшая: две почти одновременные подачи не увидели номер друг
      // друга. Одна попытка молча повторяется с уже актуальным номером вместо
      // жёсткого 500 в лицо пользователю.
      try {
        const seqRes = await query('SELECT COALESCE(MAX(passport_number), 0) + 1 AS next FROM gov_applications');
        const retryPassport = Number(seqRes.rows[0].next) || null;
        let retryCase = genCaseNumber();
        for (let i = 0; i < 5; i++) {
          const clash = await query('SELECT id FROM gov_applications WHERE case_number = $1', [retryCase]);
          if (clash.rows.length === 0) break;
          retryCase = genCaseNumber();
        }
        const slot = chosenSlot || requestedSlot;
        if (!slot) return res.status(409).json({ error: 'slot_conflict' });
        const { rows: retryRows } = await query(
          `INSERT INTO gov_applications (user_id, slot, case_number, full_name, form_data, status, passport_number)
           VALUES ($1, $2, $3, $4, $5, 'pending', $6)
           RETURNING id, slot, case_number, full_name, form_data, status, passport_number, submitted_at`,
          [req.user.uid, slot, retryCase, fullName, JSON.stringify(formData), retryPassport]
        );
        return res.status(201).json({ application: retryRows[0] });
      } catch (retryErr) {
        console.error('[gov/applications POST] retry after conflict failed:', retryErr);
        return res.status(500).json({ error: 'server_error' });
      }
    }
    console.error('[gov/applications POST] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * GET /api/gov/applications/mine — все МОИ персонажи (по одному на слот,
 * последняя актуальная анкета каждого), плюс сколько слотов свободно.
 * Используется для меню "мои персонажи" в шапке приложения.
 */
router.get('/applications/mine', requireAuth, async (req, res) => {
  try {
    const rows = await getLiveSlots(req.user.uid);
    const characters = rows.filter(r => !r.deleted_at);
    return res.json({
      applications: characters, // оставлено для обратной совместимости со старым фронтом
      characters,
      slotsUsed: characters.length,
      slotsMax: MAX_CHARACTER_SLOTS,
      slotsFree: MAX_CHARACTER_SLOTS - characters.length,
    });
  } catch (e) {
    console.error('[gov/applications/mine] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** GET /api/gov/applications/:caseNumber — одна анкета по номеру дела (только своя, если не админ) */
router.get('/applications/:caseNumber', requireAuth, async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT a.id, a.user_id, a.case_number, a.full_name, a.form_data, a.status, a.passport_number,
              a.reviewed_at, a.submitted_at, a.reject_reason,
              r.tg_username AS reviewed_by_username, r.tg_first_name AS reviewed_by_name
       FROM gov_applications a
       LEFT JOIN users r ON r.id = a.reviewed_by
       WHERE a.case_number = $1`,
      [req.params.caseNumber]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    if (rows[0].user_id !== req.user.uid) {
      // Не доверяем is_admin из JWT напрямую (токен живёт до 30 дней и может быть устаревшим) —
      // перепроверяем актуальный статус в БД.
      const adminCheck = await query('SELECT is_admin FROM users WHERE id = $1', [req.user.uid]);
      if (!adminCheck.rows.length || !adminCheck.rows[0].is_admin) {
        return res.status(403).json({ error: 'forbidden' });
      }
    }
    return res.json({ application: rows[0] });
  } catch (e) {
    console.error('[gov/applications/:caseNumber] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * DELETE /api/gov/applications/:caseNumber — игрок сам удаляет СВОЕГО персонажа
 * (approved или rejected), чтобы освободить слот и подать нового, не дожидаясь,
 * пока это сделает администратор. Разрешено для status = 'approved' и
 * 'rejected' — pending трогать нельзя (ожидающую анкету нужно просто дождаться,
 * решение по ней ещё не принято).
 */
router.delete('/applications/:caseNumber', requireAuth, async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT id, user_id, slot, status, deleted_at FROM gov_applications WHERE case_number = $1`,
      [req.params.caseNumber]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    const app = rows[0];
    if (app.user_id !== req.user.uid) return res.status(403).json({ error: 'forbidden' });
    if (app.deleted_at) return res.status(404).json({ error: 'not_found' });
    if (app.status !== 'rejected' && app.status !== 'approved') {
      return res.status(409).json({ error: 'not_deletable' });
    }

    const { rows: updated } = await query(
      `UPDATE gov_applications SET deleted_at = now(), deleted_by = $2
       WHERE id = $1
       RETURNING id, slot, case_number, full_name`,
      [app.id, req.user.uid]
    );
    require('../personas').invalidate(req.user.uid);
    return res.json({ ok: true, deleted: updated[0] });
  } catch (e) {
    console.error('[gov/applications DELETE] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** GET /api/gov/stats — счётчики approved/pending/rejected (для интро-экрана) */
router.get('/stats', requireAuth, async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT status, count(*)::int AS count FROM gov_applications GROUP BY status`
    );
    const stats = { approved: 0, pending: 0, rejected: 0 };
    for (const r of rows) stats[r.status] = r.count;
    return res.json(stats);
  } catch (e) {
    console.error('[gov/stats] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// ЛИЦЕНЗИИ (оружие / броня)
// ────────────────────────────────────────────────────────────────

const LICENSE_TYPES = ['weapon', 'armor'];

// Анкета на лицензию — те же 4 вопроса для обоих типов, но третий/четвёртый
// вопрос по смыслу зависит от license_type (класс брони либо вид оружия).
// Валидируем на бэкенде, чтобы не доверять свободной форме с фронта.
function validateLicenseFormData(licenseType, formData) {
  if (!formData || typeof formData !== 'object') return 'form_data_required';
  const hasCriminalRecord = formData.hasCriminalRecord;
  if (hasCriminalRecord !== 'Да' && hasCriminalRecord !== 'Нет') return 'invalid_criminal_record';

  const purpose = typeof formData.purpose === 'string' ? formData.purpose.trim() : '';
  if (!purpose || purpose.length < 5 || purpose.length > 500) return 'invalid_purpose';

  if (licenseType === 'armor') {
    const cls = formData.armorClass;
    if (typeof cls !== 'string' || !cls.trim() || cls.length > 50) return 'invalid_armor_class';
  } else if (licenseType === 'weapon') {
    const kind = formData.weaponType;
    if (typeof kind !== 'string' || !kind.trim() || kind.length > 100) return 'invalid_weapon_type';
  }
  return null;
}

function cleanLicenseFormData(licenseType, formData) {
  const clean = {
    hasCriminalRecord: formData.hasCriminalRecord,
    purpose: String(formData.purpose).trim().slice(0, 500),
  };
  if (licenseType === 'armor') clean.armorClass = String(formData.armorClass).trim().slice(0, 50);
  if (licenseType === 'weapon') clean.weaponType = String(formData.weaponType).trim().slice(0, 100);
  return clean;
}

/**
 * POST /api/gov/licenses
 * body: { characterCaseNumber, licenseType: 'weapon'|'armor', formData: {...} }
 * Подать заявку на лицензию от лица одного из СВОИХ одобренных персонажей.
 */
router.post('/licenses', requireAuth, async (req, res) => {
  const licenseType = req.body?.licenseType;
  const caseNumber = req.body?.characterCaseNumber;
  if (!LICENSE_TYPES.includes(licenseType)) return res.status(400).json({ error: 'invalid_license_type' });
  if (!caseNumber || typeof caseNumber !== 'string') return res.status(400).json({ error: 'character_required' });

  const formErr = validateLicenseFormData(licenseType, req.body?.formData);
  if (formErr) return res.status(400).json({ error: formErr });

  try {
    const charRes = await query(
      `SELECT id, user_id, status, full_name FROM gov_applications
       WHERE case_number = $1 AND deleted_at IS NULL`,
      [caseNumber]
    );
    if (charRes.rows.length === 0) return res.status(404).json({ error: 'character_not_found' });
    const character = charRes.rows[0];
    if (character.user_id !== req.user.uid) return res.status(403).json({ error: 'forbidden' });
    if (character.status !== 'approved') return res.status(409).json({ error: 'character_not_approved' });

    const cleanData = cleanLicenseFormData(licenseType, req.body.formData);

    const { rows } = await query(
      `INSERT INTO gov_licenses (user_id, character_id, license_type, form_data, status)
       VALUES ($1, $2, $3, $4, 'pending')
       RETURNING id, character_id, license_type, form_data, status, submitted_at`,
      [req.user.uid, character.id, licenseType, JSON.stringify(cleanData)]
    );
    return res.status(201).json({ license: rows[0] });
  } catch (e) {
    if (e.code === '23505' && String(e.constraint || '').startsWith('idx_gov_licenses_active_unique')) {
      return res.status(409).json({ error: 'license_already_active' });
    }
    console.error('[gov/licenses POST] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * GET /api/gov/licenses/mine — все лицензии всех МОИХ персонажей.
 */
router.get('/licenses/mine', requireAuth, async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT l.id, l.character_id, l.license_type, l.category, l.license_number, l.form_data, l.status,
              l.reject_reason, l.reviewed_at, l.submitted_at,
              a.case_number AS character_case_number, a.full_name AS character_name, a.slot AS character_slot
       FROM gov_licenses l
       JOIN gov_applications a ON a.id = l.character_id
       WHERE l.user_id = $1
       ORDER BY l.submitted_at DESC`,
      [req.user.uid]
    );
    return res.json({ licenses: rows });
  } catch (e) {
    console.error('[gov/licenses/mine] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * DELETE /api/gov/licenses/:id — игрок удаляет свою отклонённую заявку
 * (чтобы можно было переподать заново — активный уникальный индекс не мешает
 * это сделать сразу после отказа, но старую отклонённую запись стоит убрать
 * из истории по желанию игрока).
 */
router.delete('/licenses/:id', requireAuth, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'invalid_id' });
  try {
    const { rows } = await query('SELECT id, user_id, status FROM gov_licenses WHERE id = $1', [id]);
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    if (rows[0].user_id !== req.user.uid) return res.status(403).json({ error: 'forbidden' });
    if (rows[0].status !== 'rejected') return res.status(409).json({ error: 'not_deletable' });
    await query('DELETE FROM gov_licenses WHERE id = $1', [id]);
    return res.json({ ok: true });
  } catch (e) {
    console.error('[gov/licenses DELETE] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});


// ────────────────────────────────────────────────────────────────
// ВОДИТЕЛЬСКИЕ ПРАВА — теоретический тест (src/driverTest.js)
// ────────────────────────────────────────────────────────────────
const driver = require('../driverTest');

async function myApprovedCharacter(accountId, caseNumber) {
  const { rows } = await query(
    `SELECT id, user_id, status, full_name, persona_user_id FROM gov_applications WHERE case_number = $1 AND deleted_at IS NULL`,
    [String(caseNumber || '')]
  );
  const c = rows[0];
  if (!c) return { error: 'character_not_found', status: 404 };
  if (Number(c.user_id) !== Number(accountId)) return { error: 'forbidden', status: 403 };
  if (c.status !== 'approved') return { error: 'character_not_approved', status: 409 };
  return { character: c };
}

/** GET /api/gov/driver?character=<caseNumber> — категории и их статус для персонажа */
router.get('/driver', requireAuth, async (req, res) => {
  try {
    const r = await myApprovedCharacter(req.user.uid, req.query.character);
    if (r.error) return res.status(r.status).json({ error: r.error });
    const charId = r.character.id;
    const [lic, tests] = await Promise.all([
      query(`SELECT category, status, license_number, reviewed_at FROM gov_licenses WHERE character_id = $1 AND license_type = 'driver' AND status IN ('pending','approved')`, [charId]),
      query(`SELECT DISTINCT ON (category) category, started_at, finished_at, score, passed FROM driver_tests WHERE character_id = $1 ORDER BY category, started_at DESC`, [charId]),
    ]);
    const has = new Map(lic.rows.map((l) => [l.category, l]));
    const last = new Map(tests.rows.map((t) => [t.category, t]));
    const now = Date.now();
    const categories = driver.CATEGORIES.map((c) => {
      const l = has.get(c.id);
      const t = last.get(c.id);
      let state = 'available', retryAt = null;
      if (l && l.status === 'approved') state = 'owned';
      else if (c.requires && !(has.get(c.requires) && has.get(c.requires).status === 'approved')) state = 'locked';
      else if (t && t.finished_at && t.passed === false && now - new Date(t.finished_at).getTime() < driver.RETRY_COOLDOWN_MS) {
        state = 'cooldown'; retryAt = new Date(new Date(t.finished_at).getTime() + driver.RETRY_COOLDOWN_MS).toISOString();
      }
      return { id: c.id, title: c.title, requires: c.requires, state, retryAt,
        licenseNumber: l ? l.license_number : null, issuedAt: l ? l.reviewed_at : null,
        lastScore: t && t.finished_at ? t.score : null };
    });
    return res.json({ categories, passScore: driver.PASS_SCORE, testSize: driver.TEST_SIZE, timeLimitSec: driver.TIME_LIMIT_MS / 1000 });
  } catch (e) {
    console.error('[gov/driver] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/gov/driver/test { characterCaseNumber, category } — начать тест */
router.post('/driver/test', requireAuth, async (req, res) => {
  const category = String(req.body?.category || '');
  const cat = driver.CATEGORIES.find((c) => c.id === category);
  if (!cat) return res.status(400).json({ error: 'invalid_category' });
  try {
    const r = await myApprovedCharacter(req.user.uid, req.body?.characterCaseNumber);
    if (r.error) return res.status(r.status).json({ error: r.error });
    const charId = r.character.id;
    const owned = await query(`SELECT category FROM gov_licenses WHERE character_id = $1 AND license_type = 'driver' AND status = 'approved'`, [charId]);
    const ownedSet = new Set(owned.rows.map((x) => x.category));
    if (ownedSet.has(category)) return res.status(409).json({ error: 'already_owned' });
    if (cat.requires && !ownedSet.has(cat.requires)) return res.status(409).json({ error: 'requires_category', requires: cat.requires });
    const last = await query(`SELECT finished_at, passed FROM driver_tests WHERE character_id = $1 AND category = $2 ORDER BY started_at DESC LIMIT 1`, [charId, category]);
    const t = last.rows[0];
    if (t && t.finished_at && t.passed === false && Date.now() - new Date(t.finished_at).getTime() < driver.RETRY_COOLDOWN_MS) {
      return res.status(429).json({ error: 'retry_cooldown', retryAt: new Date(new Date(t.finished_at).getTime() + driver.RETRY_COOLDOWN_MS).toISOString() });
    }
    const ids = driver.pickQuestions(category);
    const { rows } = await query(
      `INSERT INTO driver_tests (user_id, character_id, category, question_ids) VALUES ($1, $2, $3, $4) RETURNING id, started_at`,
      [req.user.uid, charId, category, JSON.stringify(ids)]
    );
    return res.status(201).json({
      testId: Number(rows[0].id), category, questions: driver.publicQuestions(ids),
      passScore: driver.PASS_SCORE, expiresAt: new Date(new Date(rows[0].started_at).getTime() + driver.TIME_LIMIT_MS).toISOString(),
    });
  } catch (e) {
    console.error('[gov/driver/test] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/gov/driver/test/:id/submit { answers: { qid: optionIndex } } — сдать тест */
router.post('/driver/test/:id(\\d+)/submit', requireAuth, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const { pool } = require('../db/pool');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query('SELECT * FROM driver_tests WHERE id = $1 FOR UPDATE', [id]);
    const t = rows[0];
    if (!t || Number(t.user_id) !== Number(req.user.uid)) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'not_found' }); }
    if (t.finished_at) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'already_submitted' }); }
    const expired = Date.now() - new Date(t.started_at).getTime() > driver.TIME_LIMIT_MS + 15000;
    const result = expired ? { score: 0, total: t.question_ids.length, passed: false, mistakes: [] } : driver.grade(t.question_ids, req.body?.answers || {});
    await client.query('UPDATE driver_tests SET finished_at = now(), score = $2, passed = $3 WHERE id = $1', [id, result.score, result.passed]);
    let license = null;
    if (result.passed) {
      const number = driver.licenseNumber();
      const ins = await client.query(
        `INSERT INTO gov_licenses (user_id, character_id, license_type, category, license_number, form_data, status, reviewed_at)
         VALUES ($1, $2, 'driver', $3, $4, $5, 'approved', now())
         ON CONFLICT DO NOTHING
         RETURNING id, category, license_number, reviewed_at`,
        [t.user_id, t.character_id, t.category, number, JSON.stringify({ testScore: result.score, testTotal: result.total })]
      );
      license = ins.rows[0] || null;
    }
    await client.query('COMMIT');
    if (license) {
      const ch = await query('SELECT full_name, persona_user_id FROM gov_applications WHERE id = $1', [t.character_id]);
      const c = ch.rows[0] || {};
      require('../phoneNotify').deliver({
        userId: c.persona_user_id || t.user_id, category: 'admin', app: 'gov',
        title: 'Права категории ' + t.category + ' выданы',
        body: `${c.full_name || 'Персонаж'} сдал тест ${result.score}/${result.total}. Номер: ${license.license_number}`,
        botText: `<b>Водительские права выданы</b>\nКатегория ${t.category} · ${license.license_number}`,
      }).catch(() => {});
    }
    return res.json(Object.assign({ expired }, result, { license, retryAfterSec: result.passed ? 0 : driver.RETRY_COOLDOWN_MS / 1000 }));
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[gov/driver/submit] error:', e);
    return res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

module.exports = router;
