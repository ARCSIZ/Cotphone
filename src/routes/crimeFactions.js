const express = require('express');
const { requireAuth, requireApprovedCharacter } = require('../middleware/auth');
const { query, pool } = require('../db/pool');
const { payoutCrimeFaction } = require('../crimeFactionPayroll');
const { sendTelegramMessage } = require('../notifications');

const router = express.Router();
router.use(requireAuth);
// Криминальные фракции — часть даркнета: как и объявления, требуют
// одобренного персонажа (см. routes/darknet.js — тот же гейт).
router.use(requireApprovedCharacter);

// Аватар грузится через POST /api/upload/image, та же валидация, что у факций USA.gov.
const UPLOAD_URL_RE = /^\/api\/upload\/\d+\.(jpg|jpeg|png|webp|gif)$/;
function isValidAvatar(v) {
  return typeof v === 'string' && UPLOAD_URL_RE.test(v);
}

function isHttpUrl(v) {
  if (typeof v !== 'string') return false;
  try {
    const u = new URL(v);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch (e) {
    return false;
  }
}

/** Моя живая заявка/банда (любой статус, кроме давно удалённых). */
async function getMyCrimeFactionApplication(userId) {
  const { rows } = await query(
    `SELECT f.id, f.name, f.description, f.avatar_url, f.owner_id, f.status,
            f.balance, f.created_at, f.reviewed_at, f.reject_reason,
            r.tg_username AS reviewed_by_username, r.tg_first_name AS reviewed_by_name
     FROM crime_factions f
     LEFT JOIN users r ON r.id = f.reviewed_by
     WHERE f.owner_id = $1 AND f.status IN ('pending', 'approved', 'rejected')
     ORDER BY f.created_at DESC
     LIMIT 1`,
    [userId]
  );
  return rows[0] || null;
}

/** Моё членство в банде (только одобренные). */
async function getMyMembership(userId) {
  const { rows } = await query(
    `SELECT m.id AS member_id, m.role, m.salary_amount, m.salary_interval_days,
            m.salary_debt, m.next_pay_at, m.last_paid_at, m.joined_at,
            f.id AS faction_id, f.name, f.description, f.avatar_url,
            f.balance, f.owner_id
     FROM crime_faction_members m
     JOIN crime_factions f ON f.id = m.faction_id AND f.status = 'approved'
     WHERE m.user_id = $1
     ORDER BY (m.role = 'owner') DESC, m.joined_at DESC
     LIMIT 1`,
    [userId]
  );
  return rows[0] || null;
}

// ────────────────────────────────────────────────────────────────
// СОЗДАНИЕ ЗАЯВКИ НА БАНДУ
// ────────────────────────────────────────────────────────────────

/**
 * POST /api/crime-factions
 * body: { name, description, groupUrl, avatarUrl }
 * Заявку может подать только игрок с одобренным персонажем (гейт выше).
 * Уходит админам на рассмотрение — точно как гос-фракции.
 */
router.post('/', async (req, res) => {
  const name = String(req.body?.name || '').trim().replace(/\s+/g, ' ');
  const description = String(req.body?.description || '').trim();
  const groupUrl = String(req.body?.groupUrl || '').trim();
  const avatarUrl = req.body?.avatarUrl ? String(req.body.avatarUrl).trim() : null;

  if (name.length < 3 || name.length > 40) return res.status(400).json({ error: 'invalid_name' });
  if (!description) return res.status(400).json({ error: 'description_required' });
  if (description.length > 500) return res.status(400).json({ error: 'description_too_long' });
  if (!groupUrl) return res.status(400).json({ error: 'group_url_required' });
  if (!isHttpUrl(groupUrl)) return res.status(400).json({ error: 'invalid_group_url' });
  if (avatarUrl && !isValidAvatar(avatarUrl)) return res.status(400).json({ error: 'invalid_avatar' });

  try {
    // Игрок, уже состоящий участником (member) в чужой банде, не может
    // создать свою — иначе он окажется одновременно в двух бандах.
    const existingMembership = await query(
      'SELECT 1 FROM crime_faction_members WHERE user_id = $1',
      [req.user.uid]
    );
    if (existingMembership.rows.length > 0) {
      return res.status(409).json({ error: 'already_in_another_faction' });
    }

    const { rows } = await query(
      `INSERT INTO crime_factions (name, description, group_url, avatar_url, owner_id)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, name, description, avatar_url, status, created_at`,
      [name, description, groupUrl, avatarUrl, req.user.uid]
    ).catch((e) => { throw e; });

    const me = await query('SELECT tg_id FROM users WHERE id = $1', [req.user.uid]);
    if (me.rows[0]?.tg_id) {
      sendTelegramMessage(me.rows[0].tg_id,
        `💀 <b>Заявка на банду отправлена</b>\n\n` +
        `Банда «${escapeHtml(name)}» отправлена на рассмотрение администрации даркнета. ` +
        `О результате сообщим отдельно.`
      , { category: 'admin', app: 'darknet' }).catch(() => {});
    }
    return res.status(201).json({ faction: rows[0] });
  } catch (e) {
    if (e.code === '23505') {
      if (e.constraint === 'idx_crime_factions_name_live') return res.status(409).json({ error: 'name_taken' });
      if (e.constraint === 'idx_crime_factions_owner_live') return res.status(409).json({ error: 'already_own_faction' });
    }
    console.error('[crime-factions POST] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** GET /api/crime-factions — список всех одобренных банд (каталог) */
router.get('/', async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT f.id, f.name, f.description, f.avatar_url, f.created_at,
              (SELECT count(*)::int FROM crime_faction_members m WHERE m.faction_id = f.id) AS members_count
       FROM crime_factions f
       WHERE f.status = 'approved'
       ORDER BY members_count DESC, f.created_at ASC`
    );
    return res.json({ factions: rows });
  } catch (e) {
    console.error('[crime-factions GET] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** GET /api/crime-factions/mine — моя заявка (если подавал) + моё членство */
router.get('/mine', async (req, res) => {
  try {
    const application = await getMyCrimeFactionApplication(req.user.uid);
    const membership = await getMyMembership(req.user.uid);
    // Отклонённая заявка не мешает подать новую — блокируют только живая заявка
    // на рассмотрении, уже одобренная банда у этого владельца, или членство
    // (в т.ч. рядовое) в чужой банде — один игрок не может быть в двух сразу.
    const blocksNew = (application && application.status !== 'rejected') ||
                      !!membership;
    return res.json({
      application,
      membership,
      canCreate: !blocksNew,
    });
  } catch (e) {
    console.error('[crime-factions/mine] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// ПРИГЛАШЕНИЯ
// ────────────────────────────────────────────────────────────────

/** GET /api/crime-factions/invites — мои активные приглашения */
router.get('/invites', async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT i.id, i.created_at,
              f.id AS faction_id, f.name, f.description, f.avatar_url
       FROM crime_faction_invites i
       JOIN crime_factions f ON f.id = i.faction_id AND f.status = 'approved'
       WHERE i.user_id = $1 AND i.status = 'pending'
       ORDER BY i.created_at DESC`,
      [req.user.uid]
    );
    return res.json({ invites: rows });
  } catch (e) {
    console.error('[crime-factions/invites GET] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/crime-factions/invites/:id/accept */
router.post('/invites/:id/accept', async (req, res) => {
  const inviteId = parseInt(req.params.id, 10);
  if (!Number.isInteger(inviteId)) return res.status(400).json({ error: 'invalid_invite_id' });
  try {
    const invRes = await query(
      `SELECT i.*, f.status AS faction_status, f.name
       FROM crime_faction_invites i JOIN crime_factions f ON f.id = i.faction_id
       WHERE i.id = $1`,
      [inviteId]
    );
    if (invRes.rows.length === 0) return res.status(404).json({ error: 'not_found' });
    const invite = invRes.rows[0];
    if (invite.user_id !== req.user.uid) return res.status(403).json({ error: 'forbidden' });
    if (invite.status !== 'pending') return res.status(409).json({ error: 'invite_not_pending' });
    if (invite.faction_status !== 'approved') return res.status(409).json({ error: 'faction_not_approved' });

    const already = await query(
      'SELECT 1 FROM crime_faction_members WHERE faction_id = $1 AND user_id = $2',
      [invite.faction_id, req.user.uid]
    );
    if (already.rows.length === 0) {
      // Не даём принять приглашение, если игрок тем временем уже вступил
      // в ДРУГУЮ банду (например, принял более раннее приглашение).
      const elsewhere = await query(
        'SELECT 1 FROM crime_faction_members WHERE user_id = $1 AND faction_id != $2',
        [req.user.uid, invite.faction_id]
      );
      if (elsewhere.rows.length > 0) {
        return res.status(409).json({ error: 'already_in_another_faction' });
      }
      try {
        await query(
          `INSERT INTO crime_faction_members (faction_id, user_id, role) VALUES ($1, $2, 'member')
           ON CONFLICT (faction_id, user_id) DO NOTHING`,
          [invite.faction_id, req.user.uid]
        );
      } catch (e) {
        if (e.code === '23505' && e.constraint === 'idx_crime_faction_members_one_per_user') {
          return res.status(409).json({ error: 'already_in_another_faction' });
        }
        throw e;
      }
    }
    await query(`UPDATE crime_faction_invites SET status = 'accepted' WHERE id = $1`, [inviteId]);
    return res.json({ ok: true, factionId: invite.faction_id });
  } catch (e) {
    console.error('[crime-factions/invites/accept] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/crime-factions/invites/:id/decline */
router.post('/invites/:id/decline', async (req, res) => {
  const inviteId = parseInt(req.params.id, 10);
  if (!Number.isInteger(inviteId)) return res.status(400).json({ error: 'invalid_invite_id' });
  try {
    const { rows } = await query(
      `UPDATE crime_faction_invites SET status = 'declined'
       WHERE id = $1 AND user_id = $2 AND status = 'pending'
       RETURNING id`,
      [inviteId, req.user.uid]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    return res.json({ ok: true });
  } catch (e) {
    console.error('[crime-factions/invites/decline] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// ДЕТАЛИ БАНДЫ / УПРАВЛЕНИЕ
// ────────────────────────────────────────────────────────────────

/**
 * GET /api/crime-factions/:id — детали; полный состав и историю видят только участники.
 * group_url намеренно не отдаётся здесь (см. аналогичное примечание в routes/factions.js) —
 * ссылка на закрытую группу видна только в админ-панели.
 */
router.get('/:id(\\d+)', async (req, res) => {
  const factionId = parseInt(req.params.id, 10);
  if (!Number.isInteger(factionId)) return res.status(400).json({ error: 'invalid_faction_id' });
  try {
    const { rows } = await query(
      `SELECT f.id, f.name, f.description, f.avatar_url, f.balance,
              f.owner_id, f.created_at,
              u.tg_username AS owner_username,
              COALESCE(op.display_name, u.tg_first_name, 'Игрок') AS owner_name
       FROM crime_factions f
       JOIN users u ON u.id = f.owner_id
       LEFT JOIN tg_profiles op ON op.user_id = f.owner_id
       WHERE f.id = $1 AND f.status = 'approved'`,
      [factionId]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    const faction = rows[0];

    const memRes = await query(
      'SELECT id, role FROM crime_faction_members WHERE faction_id = $1 AND user_id = $2',
      [factionId, req.user.uid]
    );
    const myRole = memRes.rows.length ? memRes.rows[0].role : null;

    let members = null;
    let transactions = null;
    if (myRole) {
      const mRes = await query(
        `SELECT m.user_id, m.role, m.salary_amount, m.salary_interval_days,
                m.salary_debt, m.next_pay_at, m.last_paid_at, m.joined_at,
                COALESCE(p.display_name, u.tg_first_name, 'Игрок') AS display_name,
                g.full_name, g.passport_number
         FROM crime_faction_members m
         JOIN users u ON u.id = m.user_id
         LEFT JOIN tg_profiles p ON p.user_id = m.user_id
         LEFT JOIN LATERAL (
           SELECT full_name, passport_number FROM gov_applications
           WHERE persona_user_id = m.user_id AND status = 'approved' AND deleted_at IS NULL
           ORDER BY submitted_at DESC LIMIT 1
         ) g ON true
         WHERE m.faction_id = $1
         ORDER BY (m.role = 'owner') DESC, m.joined_at ASC`,
        [factionId]
      );
      members = mRes.rows;

      const tRes = await query(
        `SELECT t.id, t.kind, t.amount, t.note, t.created_at, t.user_id,
                COALESCE(p.display_name, u.tg_first_name, '—') AS actor_name
         FROM crime_faction_transactions t
         LEFT JOIN users u ON u.id = t.user_id
         LEFT JOIN tg_profiles p ON p.user_id = t.user_id
         WHERE t.faction_id = $1
         ORDER BY t.created_at DESC LIMIT 20`,
        [factionId]
      );
      transactions = tRes.rows;
    }

    return res.json({ faction, myRole, members, transactions });
  } catch (e) {
    console.error('[crime-factions/:id GET] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** Поиск игрока для приглашения: по № паспорта, имени персонажа или @username. */
router.get('/:id(\\d+)/search-users', async (req, res) => {
  const factionId = parseInt(req.params.id, 10);
  const q = String(req.query.q || '').trim();
  if (!Number.isInteger(factionId)) return res.status(400).json({ error: 'invalid_faction_id' });
  if (q.length < 1) return res.json({ users: [] });
  try {
    const facRes = await query('SELECT owner_id FROM crime_factions WHERE id = $1 AND status = $2', [factionId, 'approved']);
    if (facRes.rows.length === 0) return res.status(404).json({ error: 'not_found' });
    if (facRes.rows[0].owner_id !== req.user.uid) return res.status(403).json({ error: 'owner_only' });

    const { rows } = await query(
      `SELECT DISTINCT g.persona_user_id AS user_id, g.full_name, g.passport_number,
              COALESCE(p.display_name, u.tg_first_name, 'Игрок') AS display_name,
              u.tg_username
       FROM gov_applications g
       JOIN users u ON u.id = g.user_id AND u.is_banned = FALSE
       LEFT JOIN tg_profiles p ON p.user_id = g.persona_user_id
       WHERE g.status = 'approved' AND g.deleted_at IS NULL AND g.persona_user_id IS NOT NULL
         AND (
           g.passport_number::text LIKE $1
           OR lower(g.full_name) LIKE lower($2)
           OR lower(u.tg_username) LIKE lower($2)
         )
         AND NOT EXISTS (
           SELECT 1 FROM crime_faction_members m WHERE m.user_id = g.persona_user_id
         )
         AND NOT EXISTS (
           SELECT 1 FROM crime_faction_invites iv
           WHERE iv.faction_id = $3 AND iv.user_id = g.persona_user_id AND iv.status = 'pending'
         )
       ORDER BY g.full_name LIMIT 10`,
      [`${q}%`, `%${q}%`, factionId]
    );
    return res.json({ users: rows });
  } catch (e) {
    console.error('[crime-factions/search-users] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/crime-factions/:id/invite { userId } — пригласить игрока (владелец) */
router.post('/:id(\\d+)/invite', async (req, res) => {
  const factionId = parseInt(req.params.id, 10);
  const userId = parseInt(req.body?.userId, 10);
  if (!Number.isInteger(factionId) || !Number.isInteger(userId)) {
    return res.status(400).json({ error: 'invalid_params' });
  }
  try {
    const facRes = await query('SELECT id, name, owner_id FROM crime_factions WHERE id = $1 AND status = $2', [factionId, 'approved']);
    if (facRes.rows.length === 0) return res.status(404).json({ error: 'not_found' });
    if (facRes.rows[0].owner_id !== req.user.uid) return res.status(403).json({ error: 'owner_only' });
    if (userId === req.user.uid) return res.status(400).json({ error: 'cannot_invite_self' });

    const member = await query(
      'SELECT 1 FROM crime_faction_members WHERE faction_id = $1 AND user_id = $2',
      [factionId, userId]
    );
    if (member.rows.length > 0) return res.status(409).json({ error: 'already_member' });
    // Не тратим приглашение на игрока, который уже состоит в ДРУГОЙ банде —
    // accept всё равно защитит, но лучше дать понятную ошибку сразу.
    const elsewhere = await query(
      'SELECT 1 FROM crime_faction_members WHERE user_id = $1',
      [userId]
    );
    if (elsewhere.rows.length > 0) {
      return res.status(409).json({ error: 'user_in_another_faction' });
    }

    try {
      const { rows } = await query(
        `INSERT INTO crime_faction_invites (faction_id, user_id, invited_by)
         VALUES ($1, $2, $3) RETURNING id`,
        [factionId, userId, req.user.uid]
      );

      const tgt = await query('SELECT tg_id FROM users WHERE id = $1', [userId]);
      if (tgt.rows[0]?.tg_id) {
        sendTelegramMessage(tgt.rows[0].tg_id,
          `📨 <b>Приглашение в банду</b>\n\n` +
          `Банда «${escapeHtml(facRes.rows[0].name)}» зовёт вас в дело.\n` +
          `Откройте даркнет → «Фракции», чтобы принять или отклонить приглашение.`
        , { category: 'admin', app: 'darknet' }).catch(() => {});
      }
      return res.status(201).json({ ok: true, inviteId: rows[0].id });
    } catch (e) {
      if (e.code === '23505' && e.constraint === 'idx_crime_faction_invites_pending') {
        return res.status(409).json({ error: 'invite_already_sent' });
      }
      throw e;
    }
  } catch (e) {
    console.error('[crime-factions/invite] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/crime-factions/:id/kick { userId } — исключить участника (владелец) */
router.post('/:id(\\d+)/kick', async (req, res) => {
  const factionId = parseInt(req.params.id, 10);
  const userId = parseInt(req.body?.userId, 10);
  if (!Number.isInteger(factionId) || !Number.isInteger(userId)) {
    return res.status(400).json({ error: 'invalid_params' });
  }
  try {
    const facRes = await query('SELECT owner_id FROM crime_factions WHERE id = $1 AND status = $2', [factionId, 'approved']);
    if (facRes.rows.length === 0) return res.status(404).json({ error: 'not_found' });
    if (facRes.rows[0].owner_id !== req.user.uid) return res.status(403).json({ error: 'owner_only' });
    if (userId === req.user.uid) return res.status(400).json({ error: 'cannot_kick_owner' });

    // Если у участника есть непогашенный долг по доле, кик не должен молча
    // его списывать. Сначала пробуем погасить долг из общака (как обычная
    // выплата), и только если общак не может покрыть его — блокируем кик.
    const memberRes = await query(
      "SELECT salary_debt FROM crime_faction_members WHERE faction_id = $1 AND user_id = $2 AND role = 'member'",
      [factionId, userId]
    );
    if (memberRes.rows.length === 0) return res.status(404).json({ error: 'member_not_found' });
    if (Number(memberRes.rows[0].salary_debt) > 0) {
      await payoutCrimeFaction(factionId);
      const recheck = await query(
        "SELECT salary_debt FROM crime_faction_members WHERE faction_id = $1 AND user_id = $2 AND role = 'member'",
        [factionId, userId]
      );
      if (recheck.rows.length > 0 && Number(recheck.rows[0].salary_debt) > 0) {
        return res.status(409).json({ error: 'member_has_unpaid_debt' });
      }
    }

    const { rowCount } = await query(
      "DELETE FROM crime_faction_members WHERE faction_id = $1 AND user_id = $2 AND role = 'member'",
      [factionId, userId]
    );
    if (rowCount === 0) return res.status(404).json({ error: 'member_not_found' });
    await query(
      "UPDATE crime_faction_invites SET status = 'declined' WHERE faction_id = $1 AND user_id = $2 AND status = 'pending'",
      [factionId, userId]
    );
    return res.json({ ok: true });
  } catch (e) {
    console.error('[crime-factions/kick] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * PATCH /api/crime-factions/:id/members/:userId/salary
 * body: { amount: number>=0, intervalDays: 1..7 }
 */
router.patch('/:id(\\d+)/members/:userId/salary', async (req, res) => {
  const factionId = parseInt(req.params.id, 10);
  const userId = parseInt(req.params.userId, 10);
  if (!Number.isInteger(factionId) || !Number.isInteger(userId)) {
    return res.status(400).json({ error: 'invalid_params' });
  }
  // Округляем до центов заранее: колонка NUMERIC(18,2) всё равно округлит,
  // а без этого 0.004 включало бы выплату (amount > 0) с фактической суммой 0.00.
  const amount = Math.round(Number(req.body?.amount) * 100) / 100;
  const intervalDays = parseInt(req.body?.intervalDays, 10);
  if (!Number.isFinite(amount) || amount < 0 || amount >= 1e16) {
    return res.status(400).json({ error: 'invalid_amount' });
  }
  if (!Number.isInteger(intervalDays) || intervalDays < 1 || intervalDays > 7) {
    return res.status(400).json({ error: 'invalid_interval' });
  }
  try {
    const facRes = await query('SELECT owner_id FROM crime_factions WHERE id = $1 AND status = $2', [factionId, 'approved']);
    if (facRes.rows.length === 0) return res.status(404).json({ error: 'not_found' });
    if (facRes.rows[0].owner_id !== req.user.uid) return res.status(403).json({ error: 'owner_only' });

    const enabled = amount > 0;
    // next_pay_at пересчитываем на "now() + интервал" когда выплата
    // включается заново (была выключена) ИЛИ меняется периодичность —
    // иначе смена интервала не отражалась бы на дате следующей выплаты.
    // Если меняется только сумма при том же интервале, дату не трогаем,
    // иначе владелец мог бы бесконечно откладывать долю, просто
    // пересохраняя значения чаще, чем раз в intervalDays.
    const { rows } = await query(
      `UPDATE crime_faction_members
       SET salary_amount = $3::numeric,
           salary_interval_days = CASE WHEN $3::numeric > 0 THEN $4::smallint ELSE NULL END,
           next_pay_at = CASE
             WHEN $3::numeric > 0 AND (next_pay_at IS NULL OR salary_interval_days IS DISTINCT FROM $4::smallint)
               THEN now() + ($4 || ' days')::interval
             WHEN $3::numeric > 0 THEN next_pay_at
             ELSE NULL
           END
       WHERE faction_id = $1 AND user_id = $2 AND role = 'member'
       RETURNING id, salary_amount, salary_interval_days, next_pay_at`,
      [factionId, userId, enabled ? amount : null, intervalDays]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'member_not_found' });
    return res.json({ ok: true, member: rows[0] });
  } catch (e) {
    console.error('[crime-factions/salary PATCH] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/crime-factions/:id/deposit { amount } — пополнить общак (любой участник) */
router.post('/:id(\\d+)/deposit', async (req, res) => {
  const factionId = parseInt(req.params.id, 10);
  const amount = Math.round(Number(req.body?.amount) * 100) / 100;
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ error: 'invalid_amount' });
  }
  if (amount >= 1e16) {
    return res.status(400).json({ error: 'amount_too_large' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const memRes = await client.query('SELECT role FROM crime_faction_members WHERE faction_id = $1 AND user_id = $2', [factionId, req.user.uid]);
    if (memRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'not_a_member' });
    }

    const wRes = await client.query('SELECT usd_balance FROM wallets WHERE user_id = $1 FOR UPDATE', [req.user.uid]);
    if (wRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'wallet_not_found' });
    }
    if (Number(wRes.rows[0].usd_balance) < amount) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'insufficient_personal_funds' });
    }

    const facUpd = await client.query(
      `UPDATE crime_factions SET balance = balance + $2 WHERE id = $1 AND status = 'approved' RETURNING balance`,
      [factionId, amount]
    );
    if (facUpd.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'not_found' });
    }

    const upd = await client.query(
      'UPDATE wallets SET usd_balance = usd_balance - $2 WHERE user_id = $1 RETURNING usd_balance',
      [req.user.uid, amount]
    );

    await client.query(
      `INSERT INTO wallet_transactions (user_id, kind, asset, amount, note, tx_hash)
       VALUES ($1, 'transfer_out', 'USD', $2, $3, $4)`,
      [req.user.uid, amount, 'Пополнение общака банды', require('crypto').randomBytes(32).toString('hex')]
    );
    await client.query(
      `INSERT INTO crime_faction_transactions (faction_id, user_id, kind, amount, note)
       VALUES ($1, $2, 'deposit', $3, $4)`,
      [factionId, req.user.uid, amount, 'Пополнение общака']
    );

    await client.query('COMMIT');

    const payouts = await payoutCrimeFaction(factionId);

    return res.json({
      ok: true,
      newBalance: Number(upd.rows[0].usd_balance),
      factionBalance: Number(facUpd.rows[0].balance),
      payouts,
    });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[crime-factions/deposit] error:', e);
    return res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

/** POST /api/crime-factions/:id/withdraw { amount } — вывести из общака (только владелец) */
router.post('/:id(\\d+)/withdraw', async (req, res) => {
  const factionId = parseInt(req.params.id, 10);
  const amount = Math.round(Number(req.body?.amount) * 100) / 100;
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ error: 'invalid_amount' });
  }
  if (amount >= 1e16) {
    return res.status(400).json({ error: 'amount_too_large' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const facRes = await client.query('SELECT owner_id, name FROM crime_factions WHERE id = $1 AND status = $2', [factionId, 'approved']);
    if (facRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'not_found' });
    }
    if (facRes.rows[0].owner_id !== req.user.uid) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'owner_only' });
    }

    const walletRes = await client.query('SELECT usd_balance FROM wallets WHERE user_id = $1 FOR UPDATE', [req.user.uid]);
    if (walletRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'wallet_not_found' });
    }

    const upd = await client.query(
      'UPDATE crime_factions SET balance = balance - $2 WHERE id = $1 AND balance >= $2 RETURNING balance',
      [factionId, amount]
    );
    if (upd.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'insufficient_treasury' });
    }

    const walletUpd = await client.query(
      'UPDATE wallets SET usd_balance = usd_balance + $2 WHERE user_id = $1 RETURNING usd_balance',
      [req.user.uid, amount]
    );
    await client.query(
      `INSERT INTO wallet_transactions (user_id, kind, asset, amount, note, tx_hash)
       VALUES ($1, 'transfer_in', 'USD', $2, $3, $4)`,
      [req.user.uid, amount, `Вывод из общака банды «${facRes.rows[0].name}»`, require('crypto').randomBytes(32).toString('hex')]
    );
    await client.query(
      `INSERT INTO crime_faction_transactions (faction_id, user_id, kind, amount, note)
       VALUES ($1, $2, 'withdraw', $3, $4)`,
      [factionId, req.user.uid, amount, 'Вывод из общака']
    );

    await client.query('COMMIT');

    return res.json({
      ok: true,
      factionBalance: Number(upd.rows[0].balance),
      newBalance: Number(walletUpd.rows[0].usd_balance),
    });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[crime-factions/withdraw] error:', e);
    return res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

/** POST /api/crime-factions/:id/leave — выйти из банды (владелец выйти не может) */
router.post('/:id(\\d+)/leave', async (req, res) => {
  const factionId = parseInt(req.params.id, 10);
  if (!Number.isInteger(factionId)) return res.status(400).json({ error: 'invalid_faction_id' });
  try {
    const { rowCount } = await query(
      "DELETE FROM crime_faction_members WHERE faction_id = $1 AND user_id = $2 AND role = 'member'",
      [factionId, req.user.uid]
    );
    if (rowCount === 0) {
      const ownerCheck = await query(
        "SELECT 1 FROM crime_faction_members WHERE faction_id = $1 AND user_id = $2 AND role = 'owner'",
        [factionId, req.user.uid]
      );
      if (ownerCheck.rows.length > 0) return res.status(400).json({ error: 'owner_cannot_leave' });
      return res.status(404).json({ error: 'member_not_found' });
    }
    return res.json({ ok: true });
  } catch (e) {
    console.error('[crime-factions/leave] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * DELETE /api/crime-factions/:id — создатель расформировывает СВОЮ банду.
 * Остаток общака сгорает. Админы удаляют любые банды через /api/admin/crime-factions/:id.
 */
router.delete('/:id(\\d+)', async (req, res) => {
  const factionId = parseInt(req.params.id, 10);
  if (!Number.isInteger(factionId)) return res.status(400).json({ error: 'invalid_faction_id' });
  try {
    const facRes = await query('SELECT id, name, owner_id FROM crime_factions WHERE id = $1', [factionId]);
    if (facRes.rows.length === 0) return res.status(404).json({ error: 'not_found' });
    if (facRes.rows[0].owner_id !== req.user.uid) return res.status(403).json({ error: 'owner_only' });

    await query('DELETE FROM crime_factions WHERE id = $1', [factionId]);

    await query(
      `INSERT INTO admin_action_log (actor_id, target_id, action, details)
       VALUES ($1, $2, 'delete_crime_faction', $3)`,
      [req.user.uid, req.user.uid, JSON.stringify({ faction_id: factionId, name: facRes.rows[0].name, by_owner: true })]
    );
    return res.json({ ok: true });
  } catch (e) {
    console.error('[crime-factions DELETE] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

function escapeHtml(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

module.exports = router;
