const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { query, pool } = require('../db/pool');
const { payoutFaction } = require('../factionPayroll');
const { sendTelegramMessage } = require('../notifications');

const limits = require('../limits');
const router = express.Router();
router.use(requireAuth);

// Аватар фракции грузится через POST /api/upload/image и хранится как
// /api/upload/<id>.<ext> — та же валидация, что у фото персонажа (см. gov.js).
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

async function hasApprovedCharacter(userId) {
  const { rows } = await query(
    `SELECT 1 FROM gov_applications
     WHERE persona_user_id = $1 AND status = 'approved' AND deleted_at IS NULL
     LIMIT 1`,
    [userId]
  );
  return rows.length > 0;
}

/** Моя живая заявка/фракция (любой статус, кроме давно удалённых). */
async function getMyMemberships(userId) {
  const { rows } = await query(
    `SELECT m.id AS member_id, m.role, m.salary_amount, m.salary_interval_days,
            m.salary_debt, m.next_pay_at, m.last_paid_at, m.joined_at,
            f.id AS faction_id, f.name, f.description, f.avatar_url,
            f.balance, f.owner_id
     FROM faction_members m
     JOIN factions f ON f.id = m.faction_id AND f.status = 'approved'
     WHERE m.user_id = $1
     ORDER BY (m.role = 'owner') DESC, m.joined_at ASC`,
    [userId]
  );
  return rows;
}
async function getMyFactionApplication(userId) {
  const { rows } = await query(
    `SELECT f.id, f.name, f.description, f.avatar_url, f.owner_id, f.status,
            f.balance, f.created_at, f.reviewed_at, f.reject_reason,
            r.tg_username AS reviewed_by_username, r.tg_first_name AS reviewed_by_name
     FROM factions f
     LEFT JOIN users r ON r.id = f.reviewed_by
     WHERE f.owner_id = $1 AND f.status IN ('pending', 'approved', 'rejected')
     ORDER BY f.created_at DESC
     LIMIT 1`,
    [userId]
  );
  return rows[0] || null;
}

/** Моё членство во фракции (только одобренные фракции). */
async function getMyMembership(userId) {
  const { rows } = await query(
    `SELECT m.id AS member_id, m.role, m.salary_amount, m.salary_interval_days,
            m.salary_debt, m.next_pay_at, m.last_paid_at, m.joined_at,
            f.id AS faction_id, f.name, f.description, f.avatar_url,
            f.balance, f.owner_id
     FROM faction_members m
     JOIN factions f ON f.id = m.faction_id AND f.status = 'approved'
     WHERE m.user_id = $1
     ORDER BY (m.role = 'owner') DESC, m.joined_at DESC
     LIMIT 1`,
    [userId]
  );
  return rows[0] || null;
}

// ────────────────────────────────────────────────────────────────
// СОЗДАНИЕ ЗАЯВКИ НА ФРАКЦИЮ
// ────────────────────────────────────────────────────────────────

/**
 * POST /api/factions
 * body: { name, description, groupUrl, avatarUrl }
 * Создать заявку может только игрок с хотя бы одним одобренным персонажем.
 * Заявка уходит админам на рассмотрение.
 */
router.post('/', async (req, res) => {
  const name = String(req.body?.name || '').trim().replace(/\s+/g, ' ');
  const description = String(req.body?.description || '').trim();
  const groupUrl = String(req.body?.groupUrl || '').trim();
  const avatarUrl = req.body?.avatarUrl ? String(req.body.avatarUrl).trim() : null;

  if (name.length < 3 || name.length > 40) return res.status(400).json({ error: 'invalid_name' });
  if (!description) return res.status(400).json({ error: 'description_required' });
  if (description.length > 500) return res.status(400).json({ error: 'description_too_long' });
  // Ссылка на группу обязательна — фракция без точки входа для игроков не принимается
  if (!groupUrl) return res.status(400).json({ error: 'group_url_required' });
  if (!isHttpUrl(groupUrl)) return res.status(400).json({ error: 'invalid_group_url' });
  if (avatarUrl && !isValidAvatar(avatarUrl)) return res.status(400).json({ error: 'invalid_avatar' });

  try {
    if (!(await hasApprovedCharacter(req.user.uid))) {
      return res.status(403).json({ error: 'character_required' });
    }

    // Владеть: 1 фракция на персонажа (индекс idx_factions_owner_live) и не
    // больше 2 на весь аккаунт. Членство в чужих фракциях этому не мешает.
    if ((await limits.factionsOwnedByAccount(req.user.uid)) >= limits.FACTION_OWN_PER_ACCOUNT) {
      return res.status(409).json({ error: 'faction_limit_account', limit: limits.FACTION_OWN_PER_ACCOUNT });
    }

    try {
      const { rows } = await query(
        `INSERT INTO factions (name, description, group_url, avatar_url, owner_id)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, name, description, avatar_url, status, created_at`,
        [name, description, groupUrl, avatarUrl, req.user.uid]
      );
      // Уведомляем владельца, что заявка отправлена админам
      const me = await query('SELECT tg_id FROM users WHERE id = $1', [req.user.uid]);
      if (me.rows[0]?.tg_id) {
        sendTelegramMessage(me.rows[0].tg_id,
          `🏛 <b>Заявка на фракцию отправлена</b>\n\n` +
          `Фракция «${escapeHtml(name)}» отправлена на рассмотрение администрации. ` +
          `О результате сообщим отдельно.`
        , { category: 'admin', app: 'gov' }).catch(() => {});
      }
      return res.status(201).json({ faction: rows[0] });
    } catch (e) {
      if (e.code === '23505') {
        if (e.constraint === 'idx_factions_name_live') return res.status(409).json({ error: 'name_taken' });
        if (e.constraint === 'idx_factions_owner_live') return res.status(409).json({ error: 'already_own_faction' });
      }
      throw e;
    }
  } catch (e) {
    console.error('[factions POST] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** GET /api/factions — список всех одобренных фракций (для каталога) */
router.get('/', async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT f.id, f.name, f.description, f.avatar_url, f.created_at,
              (SELECT count(*)::int FROM faction_members m WHERE m.faction_id = f.id) AS members_count
       FROM factions f
       WHERE f.status = 'approved'
       ORDER BY members_count DESC, f.created_at ASC`
    );
    return res.json({ factions: rows });
  } catch (e) {
    console.error('[factions GET] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** GET /api/factions/mine — моя заявка (если подавал) + моё членство */
router.get('/mine', async (req, res) => {
  try {
    // Персонаж владеет максимум 1 фракцией и при этом может состоять в других
    // (до limits.FACTION_MEMBER_PER_CHARACTER); аккаунт владеет максимум 2.
    const application = await getMyFactionApplication(req.user.uid);
    const memberships = await getMyMemberships(req.user.uid);
    const wanted = parseInt(req.query.id, 10);
    const membership = memberships.find((m) => m.faction_id === wanted) || memberships[0] || null;
    const ownsLive = !!(application && application.status !== 'rejected');
    const accountOwned = await limits.factionsOwnedByAccount(req.user.uid);
    return res.json({
      application,
      membership,
      memberships: memberships.map((m) => ({ faction_id: m.faction_id, name: m.name, role: m.role, avatar_url: m.avatar_url })),
      accountOwned,
      accountOwnLimit: limits.FACTION_OWN_PER_ACCOUNT,
      canCreate: !ownsLive && accountOwned < limits.FACTION_OWN_PER_ACCOUNT,
    });
  } catch (e) {
    console.error('[factions/mine] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// ПРИГЛАШЕНИЯ
// ────────────────────────────────────────────────────────────────

/** GET /api/factions/invites — мои активные приглашения */
router.get('/invites', async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT i.id, i.created_at,
              f.id AS faction_id, f.name, f.description, f.avatar_url
       FROM faction_invites i
       JOIN factions f ON f.id = i.faction_id AND f.status = 'approved'
       WHERE i.user_id = $1 AND i.status = 'pending'
       ORDER BY i.created_at DESC`,
      [req.user.uid]
    );
    return res.json({ invites: rows });
  } catch (e) {
    console.error('[factions/invites GET] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/factions/invites/:id/accept — принять приглашение */
router.post('/invites/:id/accept', async (req, res) => {
  const inviteId = parseInt(req.params.id, 10);
  if (!Number.isInteger(inviteId)) return res.status(400).json({ error: 'invalid_invite_id' });
  try {
    const invRes = await query(
      `SELECT i.*, f.status AS faction_status, f.name
       FROM faction_invites i JOIN factions f ON f.id = i.faction_id
       WHERE i.id = $1`,
      [inviteId]
    );
    if (invRes.rows.length === 0) return res.status(404).json({ error: 'not_found' });
    const invite = invRes.rows[0];
    if (invite.user_id !== req.user.uid) return res.status(403).json({ error: 'forbidden' });
    if (invite.status !== 'pending') return res.status(409).json({ error: 'invite_not_pending' });
    if (invite.faction_status !== 'approved') return res.status(409).json({ error: 'faction_not_approved' });

    // Уже состоит в этой фракции?
    const already = await query(
      'SELECT 1 FROM faction_members WHERE faction_id = $1 AND user_id = $2',
      [invite.faction_id, req.user.uid]
    );
    if (already.rows.length === 0) {
      if ((await limits.factionMemberships(req.user.uid)) >= limits.FACTION_MEMBER_PER_CHARACTER) {
        return res.status(409).json({ error: 'faction_member_limit', limit: limits.FACTION_MEMBER_PER_CHARACTER });
      }
      try {
        await query(
          `INSERT INTO faction_members (faction_id, user_id, role) VALUES ($1, $2, 'member')
           ON CONFLICT (faction_id, user_id) DO NOTHING`,
          [invite.faction_id, req.user.uid]
        );
      } catch (e) {
        if (e.code === '23505' && e.constraint === 'idx_faction_members_one_per_user') {
          return res.status(409).json({ error: 'already_in_another_faction' });
        }
        throw e;
      }
    }
    await query(`UPDATE faction_invites SET status = 'accepted' WHERE id = $1`, [inviteId]);
    return res.json({ ok: true, factionId: invite.faction_id });
  } catch (e) {
    console.error('[factions/invites/accept] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/factions/invites/:id/decline — отклонить приглашение */
router.post('/invites/:id/decline', async (req, res) => {
  const inviteId = parseInt(req.params.id, 10);
  if (!Number.isInteger(inviteId)) return res.status(400).json({ error: 'invalid_invite_id' });
  try {
    const { rows } = await query(
      `UPDATE faction_invites SET status = 'declined'
       WHERE id = $1 AND user_id = $2 AND status = 'pending'
       RETURNING id`,
      [inviteId, req.user.uid]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    return res.json({ ok: true });
  } catch (e) {
    console.error('[factions/invites/decline] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// ДЕТАЛИ ФРАКЦИИ / УПРАВЛЕНИЕ
// ────────────────────────────────────────────────────────────────

/**
 * GET /api/factions/:id — детали; полный состав и историю видят только участники.
 *
 * ВАЖНО: group_url (ссылка на группу фракции) намеренно НЕ отдаётся здесь —
 * этот роутер (routes/factions.js) обслуживает игроцкое приложение USA.gov,
 * а ссылка на группу должна быть видна только в админ-панели (см. отдельный
 * SELECT с group_url в routes/admin.js). Обычные игроки/владельцы/участники
 * фракции ссылку через API вообще не получают, чтобы фронт не мог её показать
 * даже случайно.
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
       FROM factions f
       JOIN users u ON u.id = f.owner_id
       LEFT JOIN tg_profiles op ON op.user_id = f.owner_id
       WHERE f.id = $1 AND f.status = 'approved'`,
      [factionId]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    const faction = rows[0];

    const memRes = await query(
      'SELECT id, role FROM faction_members WHERE faction_id = $1 AND user_id = $2',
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
         FROM faction_members m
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
         FROM faction_transactions t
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
    console.error('[factions/:id GET] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** Поиск игрока для приглашения: по № паспорта, имени персонажа или
 *  настоящему Telegram @username (по нему ищем без учёта регистра). */
router.get('/:id(\\d+)/search-users', async (req, res) => {
  const factionId = parseInt(req.params.id, 10);
  const q = String(req.query.q || '').trim();
  if (!Number.isInteger(factionId)) return res.status(400).json({ error: 'invalid_faction_id' });
  if (q.length < 1) return res.json({ users: [] });
  try {
    const facRes = await query('SELECT owner_id FROM factions WHERE id = $1 AND status = $2', [factionId, 'approved']);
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
           SELECT 1 FROM faction_members m WHERE m.user_id = g.persona_user_id
         )
         AND NOT EXISTS (
           SELECT 1 FROM faction_invites iv
           WHERE iv.faction_id = $3 AND iv.user_id = g.persona_user_id AND iv.status = 'pending'
         )
       ORDER BY g.full_name LIMIT 10`,
      [`${q}%`, `%${q}%`, factionId]
    );
    return res.json({ users: rows });
  } catch (e) {
    console.error('[factions/search-users] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/factions/:id/invite { userId } — пригласить игрока (владелец) */
router.post('/:id(\\d+)/invite', async (req, res) => {
  const factionId = parseInt(req.params.id, 10);
  const userId = parseInt(req.body?.userId, 10);
  if (!Number.isInteger(factionId) || !Number.isInteger(userId)) {
    return res.status(400).json({ error: 'invalid_params' });
  }
  try {
    const facRes = await query('SELECT id, name, owner_id FROM factions WHERE id = $1 AND status = $2', [factionId, 'approved']);
    if (facRes.rows.length === 0) return res.status(404).json({ error: 'not_found' });
    if (facRes.rows[0].owner_id !== req.user.uid) return res.status(403).json({ error: 'owner_only' });
    if (userId === req.user.uid) return res.status(400).json({ error: 'cannot_invite_self' });

    if (!(await hasApprovedCharacter(userId))) {
      return res.status(400).json({ error: 'target_has_no_character' });
    }
    const member = await query(
      'SELECT 1 FROM faction_members WHERE user_id = $2 AND faction_id = $1',
      [factionId, userId]
    );
    if (member.rows.length > 0) return res.status(409).json({ error: 'already_member' });
    // Не тратим приглашение на игрока, который уже состоит в ДРУГОЙ фракции —
    // accept всё равно защитит, но лучше дать понятную ошибку сразу.
    const full = (await limits.factionMemberships(userId)) >= limits.FACTION_MEMBER_PER_CHARACTER;
    if (full) {
      return res.status(409).json({ error: 'user_in_another_faction' });
    }

    try {
      const { rows } = await query(
        `INSERT INTO faction_invites (faction_id, user_id, invited_by)
         VALUES ($1, $2, $3) RETURNING id`,
        [factionId, userId, req.user.uid]
      );

      // Уведомление приглашённому игроку в Telegram-бот
      const tgt = await query('SELECT tg_id FROM users WHERE id = $1', [userId]);
      if (tgt.rows[0]?.tg_id) {
        sendTelegramMessage(tgt.rows[0].tg_id,
          `📨 <b>Приглашение в фракцию</b>\n\n` +
          `Фракция «${escapeHtml(facRes.rows[0].name)}» пригласила вас вступить.\n` +
          `Откройте раздел «Фракции», чтобы принять или отклонить приглашение.`
        , { category: 'admin', app: 'gov' }).catch(() => {});
      }
      return res.status(201).json({ ok: true, inviteId: rows[0].id });
    } catch (e) {
      if (e.code === '23505' && e.constraint === 'idx_faction_invites_pending') {
        return res.status(409).json({ error: 'invite_already_sent' });
      }
      throw e;
    }
  } catch (e) {
    console.error('[factions/invite] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/factions/:id/kick { userId } — исключить участника (владелец) */
router.post('/:id(\\d+)/kick', async (req, res) => {
  const factionId = parseInt(req.params.id, 10);
  const userId = parseInt(req.body?.userId, 10);
  if (!Number.isInteger(factionId) || !Number.isInteger(userId)) {
    return res.status(400).json({ error: 'invalid_params' });
  }
  try {
    const facRes = await query('SELECT owner_id FROM factions WHERE id = $1 AND status = $2', [factionId, 'approved']);
    if (facRes.rows.length === 0) return res.status(404).json({ error: 'not_found' });
    if (facRes.rows[0].owner_id !== req.user.uid) return res.status(403).json({ error: 'owner_only' });
    if (userId === req.user.uid) return res.status(400).json({ error: 'cannot_kick_owner' });

    // Если у участника есть непогашенный долг по зп, кик не должен молча его
    // списывать. Сначала пробуем погасить долг из казны (как обычная
    // выплата), и только если казна не может покрыть его — блокируем кик,
    // чтобы владелец пополнил казну или разобрался с долгом сам.
    const memberRes = await query(
      "SELECT salary_debt FROM faction_members WHERE faction_id = $1 AND user_id = $2 AND role = 'member'",
      [factionId, userId]
    );
    if (memberRes.rows.length === 0) return res.status(404).json({ error: 'member_not_found' });
    if (Number(memberRes.rows[0].salary_debt) > 0) {
      await payoutFaction(factionId);
      const recheck = await query(
        "SELECT salary_debt FROM faction_members WHERE faction_id = $1 AND user_id = $2 AND role = 'member'",
        [factionId, userId]
      );
      if (recheck.rows.length > 0 && Number(recheck.rows[0].salary_debt) > 0) {
        return res.status(409).json({ error: 'member_has_unpaid_debt' });
      }
    }

    const { rowCount } = await query(
      "DELETE FROM faction_members WHERE faction_id = $1 AND user_id = $2 AND role = 'member'",
      [factionId, userId]
    );
    if (rowCount === 0) return res.status(404).json({ error: 'member_not_found' });
    // Отзываем и висящие приглашения, чтобы можно было пригласить заново чисто
    await query(
      "UPDATE faction_invites SET status = 'declined' WHERE faction_id = $1 AND user_id = $2 AND status = 'pending'",
      [factionId, userId]
    );
    return res.json({ ok: true });
  } catch (e) {
    console.error('[factions/kick] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * PATCH /api/factions/:id/members/:userId/salary
 * body: { amount: number>=0, intervalDays: 1..7 }
 * Владелец настраивает зарплату участника. amount=0 — отключить зп.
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
  // Убран искусственный потолок 1 000 000 — см. пояснение в treasury.js.
  // salary_amount хранится в NUMERIC(18,2), проверяем только переполнение.
  if (!Number.isFinite(amount) || amount < 0 || amount >= 1e16) {
    return res.status(400).json({ error: 'invalid_amount' });
  }
  if (!Number.isInteger(intervalDays) || intervalDays < 1 || intervalDays > 7) {
    return res.status(400).json({ error: 'invalid_interval' });
  }
  try {
    const facRes = await query('SELECT owner_id FROM factions WHERE id = $1 AND status = $2', [factionId, 'approved']);
    if (facRes.rows.length === 0) return res.status(404).json({ error: 'not_found' });
    if (facRes.rows[0].owner_id !== req.user.uid) return res.status(403).json({ error: 'owner_only' });

    const enabled = amount > 0;
    // next_pay_at пересчитываем на "now() + интервал" когда выплата
    // включается заново (была выключена) ИЛИ меняется периодичность —
    // иначе смена интервала не отражалась бы на дате следующей выплаты.
    // Если меняется только сумма при том же интервале, дату не трогаем,
    // иначе владелец мог бы бесконечно откладывать зарплату, просто
    // пересохраняя значения чаще, чем раз в intervalDays.
    const { rows } = await query(
      `UPDATE faction_members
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
    console.error('[factions/salary PATCH] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/factions/:id/deposit { amount } — пополнить казну (любой участник) */
router.post('/:id(\\d+)/deposit', async (req, res) => {
  const factionId = parseInt(req.params.id, 10);
  const amount = Math.round(Number(req.body?.amount) * 100) / 100;
  // Убран искусственный потолок 1 000 000 (см. treasury.js). factions.balance
  // и wallets.usd_balance — NUMERIC(18,2), защищаемся только от переполнения.
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ error: 'invalid_amount' });
  }
  if (amount >= 1e16) {
    return res.status(400).json({ error: 'amount_too_large' });
  }
  // Списание с личного кошелька и зачисление в казну фракции теперь одна
  // транзакция с FOR UPDATE (было — два отдельных query() без транзакции,
  // из-за чего при обрыве соединения между ними деньги списывались у игрока,
  // но не долетали до казны фракции и пропадали безвозвратно — тот же баг,
  // что чинили в treasury.js).
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const memRes = await client.query('SELECT role FROM faction_members WHERE faction_id = $1 AND user_id = $2', [factionId, req.user.uid]);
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
      `UPDATE factions SET balance = balance + $2 WHERE id = $1 AND status = 'approved' RETURNING balance`,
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
      [req.user.uid, amount, 'Пополнение казны фракции', require('crypto').randomBytes(32).toString('hex')]
    );
    await client.query(
      `INSERT INTO faction_transactions (faction_id, user_id, kind, amount, note)
       VALUES ($1, $2, 'deposit', $3, $4)`,
      [factionId, req.user.uid, amount, 'Пополнение казны']
    );

    await client.query('COMMIT');

    // Гасим долги/зарплаты из свежепополненной казны уже после коммита,
    // отдельным соединением — не держим блокировку кошелька игрока дольше нужного.
    const payouts = await payoutFaction(factionId);

    return res.json({
      ok: true,
      newBalance: Number(upd.rows[0].usd_balance),
      factionBalance: Number(facUpd.rows[0].balance),
      payouts,
    });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[factions/deposit] error:', e);
    return res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

/** POST /api/factions/:id/withdraw { amount } — вывести из казны (только владелец → себе в кошелёк) */
router.post('/:id(\\d+)/withdraw', async (req, res) => {
  const factionId = parseInt(req.params.id, 10);
  const amount = Math.round(Number(req.body?.amount) * 100) / 100;
  // Убран искусственный потолок 1 000 000 (см. treasury.js).
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ error: 'invalid_amount' });
  }
  if (amount >= 1e16) {
    return res.status(400).json({ error: 'amount_too_large' });
  }
  // То же исправление, что в /deposit выше и в treasury.js: списание из
  // казны фракции и зачисление в кошелёк владельца — одна транзакция с
  // FOR UPDATE, чтобы обрыв соединения между двумя UPDATE не приводил к
  // исчезновению денег (списаны из казны, но не зачислены владельцу).
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const facRes = await client.query('SELECT owner_id, name FROM factions WHERE id = $1 AND status = $2', [factionId, 'approved']);
    if (facRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'not_found' });
    }
    if (facRes.rows[0].owner_id !== req.user.uid) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'owner_only' });
    }

    // Блокируем строку кошелька владельца и убеждаемся, что она существует,
    // прежде чем трогать казну фракции.
    const walletRes = await client.query('SELECT usd_balance FROM wallets WHERE user_id = $1 FOR UPDATE', [req.user.uid]);
    if (walletRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'wallet_not_found' });
    }

    // Атомарное списание только при достаточном остатке казны
    const upd = await client.query(
      'UPDATE factions SET balance = balance - $2 WHERE id = $1 AND balance >= $2 RETURNING balance',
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
      [req.user.uid, amount, `Вывод из казны фракции «${facRes.rows[0].name}»`, require('crypto').randomBytes(32).toString('hex')]
    );
    await client.query(
      `INSERT INTO faction_transactions (faction_id, user_id, kind, amount, note)
       VALUES ($1, $2, 'withdraw', $3, $4)`,
      [factionId, req.user.uid, amount, 'Вывод из казны']
    );

    await client.query('COMMIT');

    return res.json({
      ok: true,
      factionBalance: Number(upd.rows[0].balance),
      newBalance: Number(walletUpd.rows[0].usd_balance),
    });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[factions/withdraw] error:', e);
    return res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

/** POST /api/factions/:id/leave — выйти из фракции (владелец выйти не может) */
router.post('/:id(\\d+)/leave', async (req, res) => {
  const factionId = parseInt(req.params.id, 10);
  if (!Number.isInteger(factionId)) return res.status(400).json({ error: 'invalid_faction_id' });
  try {
    const { rowCount } = await query(
      "DELETE FROM faction_members WHERE faction_id = $1 AND user_id = $2 AND role = 'member'",
      [factionId, req.user.uid]
    );
    if (rowCount === 0) {
      const ownerCheck = await query(
        "SELECT 1 FROM faction_members WHERE faction_id = $1 AND user_id = $2 AND role = 'owner'",
        [factionId, req.user.uid]
      );
      if (ownerCheck.rows.length > 0) return res.status(400).json({ error: 'owner_cannot_leave' });
      return res.status(404).json({ error: 'member_not_found' });
    }
    return res.json({ ok: true });
  } catch (e) {
    console.error('[factions/leave] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * DELETE /api/factions/:id — создатель расформирует СВОЮ фракцию.
 * Удаляются участники, приглашения и история казны (каскадом), остаток
 * казны сгорает — подтверждение на клиенте обязательно. Админы/тех-админ
 * удаляют любые фракции через /api/admin/factions/:id.
 */
router.delete('/:id(\\d+)', async (req, res) => {
  const factionId = parseInt(req.params.id, 10);
  if (!Number.isInteger(factionId)) return res.status(400).json({ error: 'invalid_faction_id' });
  try {
    const facRes = await query('SELECT id, name, owner_id FROM factions WHERE id = $1', [factionId]);
    if (facRes.rows.length === 0) return res.status(404).json({ error: 'not_found' });
    if (facRes.rows[0].owner_id !== req.user.uid) return res.status(403).json({ error: 'owner_only' });

    await query('DELETE FROM factions WHERE id = $1', [factionId]);

    // Пишем в общий журнал действий для прозрачности между админами
    await query(
      `INSERT INTO admin_action_log (actor_id, target_id, action, details)
       VALUES ($1, $2, 'delete_faction', $3)`,
      [req.user.uid, req.user.uid, JSON.stringify({ faction_id: factionId, name: facRes.rows[0].name, by_owner: true })]
    );
    return res.json({ ok: true });
  } catch (e) {
    console.error('[factions DELETE] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

function escapeHtml(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

module.exports = router;
