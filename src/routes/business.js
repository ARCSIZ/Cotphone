const express = require('express');
const { requireAuth, requireApprovedCharacter } = require('../middleware/auth');
const { query, pool } = require('../db/pool');
const { payoutBusiness } = require('../businessPayroll');
const { sendTelegramMessage } = require('../notifications');

const limits = require('../limits');
const router = express.Router();
router.use(requireAuth);
// Как и криминальные фракции/гос-фракции: приложением "Business" можно
// пользоваться только с хотя бы одним одобренным персонажем.
router.use(requireApprovedCharacter);

// Аватар грузится через POST /api/upload/image, та же валидация, что и у фракций.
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

/** Моя живая заявка/бизнес (любой статус, кроме давно удалённых). */
/** Все бизнесы персонажа (до limits.BUSINESS_PER_CHARACTER). */
async function getMyMemberships(userId) {
  const { rows } = await query(
    `SELECT m.id AS member_id, m.role, m.salary_amount, m.salary_interval_days,
            m.salary_debt, m.next_pay_at, m.last_paid_at, m.joined_at,
            b.id AS business_id, b.name, b.character_name, b.description, b.is_legal,
            b.location_text, b.avatar_url, b.balance, b.owner_id
     FROM business_members m
     JOIN businesses b ON b.id = m.business_id AND b.status = 'approved'
     WHERE m.user_id = $1
     ORDER BY (m.role = 'owner') DESC, m.joined_at ASC`,
    [userId]
  );
  return rows;
}
async function getMyBusinessApplication(userId) {
  const { rows } = await query(
    `SELECT b.id, b.name, b.character_name, b.description, b.is_legal, b.location_text,
            b.avatar_url, b.owner_id, b.status, b.balance, b.created_at, b.reviewed_at,
            b.reject_reason,
            r.tg_username AS reviewed_by_username, r.tg_first_name AS reviewed_by_name
     FROM businesses b
     LEFT JOIN users r ON r.id = b.reviewed_by
     WHERE b.owner_id = $1 AND b.status IN ('pending', 'approved', 'rejected')
     ORDER BY b.created_at DESC
     LIMIT 1`,
    [userId]
  );
  return rows[0] || null;
}

/** Моё членство в бизнесе (только одобренные). */
async function getMyMembership(userId) {
  const { rows } = await query(
    `SELECT m.id AS member_id, m.role, m.salary_amount, m.salary_interval_days,
            m.salary_debt, m.next_pay_at, m.last_paid_at, m.joined_at,
            b.id AS business_id, b.name, b.character_name, b.description, b.is_legal,
            b.location_text, b.avatar_url, b.balance, b.owner_id
     FROM business_members m
     JOIN businesses b ON b.id = m.business_id AND b.status = 'approved'
     WHERE m.user_id = $1
     ORDER BY (m.role = 'owner') DESC, m.joined_at DESC
     LIMIT 1`,
    [userId]
  );
  return rows[0] || null;
}

// ────────────────────────────────────────────────────────────────
// СОЗДАНИЕ ЗАЯВКИ НА БИЗНЕС
// ────────────────────────────────────────────────────────────────

/**
 * POST /api/business
 * body: { characterName, name, description, isLegal, locationText, groupUrl, avatarUrl }
 * Заявку может подать только игрок с одобренным персонажем (гейт выше).
 * Уходит админам на рассмотрение — точно как гос-фракции/банды.
 */
router.post('/', async (req, res) => {
  const characterName = String(req.body?.characterName || '').trim().replace(/\s+/g, ' ');
  const name = String(req.body?.name || '').trim().replace(/\s+/g, ' ');
  const description = String(req.body?.description || '').trim();
  const isLegal = req.body?.isLegal !== false; // по умолчанию легальный
  const locationText = String(req.body?.locationText || '').trim();
  const groupUrl = String(req.body?.groupUrl || '').trim();
  const avatarUrl = req.body?.avatarUrl ? String(req.body.avatarUrl).trim() : null;

  if (characterName.length < 2 || characterName.length > 60) return res.status(400).json({ error: 'invalid_character_name' });
  if (name.length < 3 || name.length > 40) return res.status(400).json({ error: 'invalid_name' });
  if (!description) return res.status(400).json({ error: 'description_required' });
  if (description.length > 500) return res.status(400).json({ error: 'description_too_long' });
  if (!locationText) return res.status(400).json({ error: 'location_required' });
  if (locationText.length > 300) return res.status(400).json({ error: 'location_too_long' });
  if (!groupUrl) return res.status(400).json({ error: 'group_url_required' });
  if (!isHttpUrl(groupUrl)) return res.status(400).json({ error: 'invalid_group_url' });
  if (avatarUrl && !isValidAvatar(avatarUrl)) return res.status(400).json({ error: 'invalid_avatar' });

  try {
    // Лимит: до 2 бизнесов на персонажа (вместе с заявками на рассмотрении).
    if (!(await limits.canHoldAnotherBusiness(req.user.uid))) {
      return res.status(409).json({ error: 'business_limit', limit: limits.BUSINESS_PER_CHARACTER });
    }

    const { rows } = await query(
      `INSERT INTO businesses (name, character_name, description, is_legal, location_text, group_url, avatar_url, owner_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, name, character_name, description, is_legal, location_text, avatar_url, status, created_at`,
      [name, characterName, description, isLegal, locationText, groupUrl, avatarUrl, req.user.uid]
    );

    const me = await query('SELECT tg_id FROM users WHERE id = $1', [req.user.uid]);
    if (me.rows[0]?.tg_id) {
      sendTelegramMessage(me.rows[0].tg_id,
        `💼 <b>Заявка на бизнес отправлена</b>\n\n` +
        `Бизнес «${escapeHtml(name)}» отправлен на рассмотрение администрации. ` +
        `О результате сообщим отдельно.`
      , { category: 'admin', app: 'business' }).catch(() => {});
    }
    return res.status(201).json({ business: rows[0] });
  } catch (e) {
    if (e.code === '23505') {
      if (e.constraint === 'idx_businesses_name_live') return res.status(409).json({ error: 'name_taken' });
      if (e.constraint === 'idx_businesses_owner_live') return res.status(409).json({ error: 'already_own_business' });
    }
    console.error('[business POST] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** GET /api/business — список всех одобренных бизнесов (каталог) */
router.get('/', async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT b.id, b.name, b.character_name, b.description, b.is_legal, b.location_text,
              b.avatar_url, b.created_at,
              (SELECT count(*)::int FROM business_members m WHERE m.business_id = b.id) AS members_count
       FROM businesses b
       WHERE b.status = 'approved'
       ORDER BY members_count DESC, b.created_at ASC`
    );
    return res.json({ businesses: rows });
  } catch (e) {
    console.error('[business GET] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** GET /api/business/mine — моя заявка (если подавал) + моё членство */
router.get('/mine', async (req, res) => {
  try {
    // У персонажа может быть до 2 бизнесов (свои + где он сотрудник).
    // ?id=<businessId> выбирает, какой из них показать в «Моём бизнесе».
    const application = await getMyBusinessApplication(req.user.uid);
    const memberships = await getMyMemberships(req.user.uid);
    const wanted = parseInt(req.query.id, 10);
    const membership = memberships.find((m) => m.business_id === wanted) || memberships[0] || null;
    const used = await limits.businessSlotsUsed(req.user.uid);
    return res.json({
      application,
      membership,
      memberships: memberships.map((m) => ({ business_id: m.business_id, name: m.name, role: m.role, avatar_url: m.avatar_url })),
      limit: limits.BUSINESS_PER_CHARACTER,
      used,
      canCreate: used < limits.BUSINESS_PER_CHARACTER,
    });
  } catch (e) {
    console.error('[business/mine] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// ПРИГЛАШЕНИЯ
// ────────────────────────────────────────────────────────────────

/** GET /api/business/invites — мои активные приглашения */
router.get('/invites', async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT i.id, i.created_at,
              b.id AS business_id, b.name, b.description, b.avatar_url, b.is_legal
       FROM business_invites i
       JOIN businesses b ON b.id = i.business_id AND b.status = 'approved'
       WHERE i.user_id = $1 AND i.status = 'pending'
       ORDER BY i.created_at DESC`,
      [req.user.uid]
    );
    return res.json({ invites: rows });
  } catch (e) {
    console.error('[business/invites GET] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/business/invites/:id/accept */
router.post('/invites/:id/accept', async (req, res) => {
  const inviteId = parseInt(req.params.id, 10);
  if (!Number.isInteger(inviteId)) return res.status(400).json({ error: 'invalid_invite_id' });
  try {
    const invRes = await query(
      `SELECT i.*, b.status AS business_status, b.name
       FROM business_invites i JOIN businesses b ON b.id = i.business_id
       WHERE i.id = $1`,
      [inviteId]
    );
    if (invRes.rows.length === 0) return res.status(404).json({ error: 'not_found' });
    const invite = invRes.rows[0];
    if (invite.user_id !== req.user.uid) return res.status(403).json({ error: 'forbidden' });
    if (invite.status !== 'pending') return res.status(409).json({ error: 'invite_not_pending' });
    if (invite.business_status !== 'approved') return res.status(409).json({ error: 'business_not_approved' });

    const already = await query(
      'SELECT 1 FROM business_members WHERE business_id = $1 AND user_id = $2',
      [invite.business_id, req.user.uid]
    );
    if (already.rows.length === 0) {
      // Лимит бизнесов на персонажа.
      if (!(await limits.canHoldAnotherBusiness(req.user.uid))) {
        return res.status(409).json({ error: 'business_limit', limit: limits.BUSINESS_PER_CHARACTER });
      }
      try {
        await query(
          `INSERT INTO business_members (business_id, user_id, role) VALUES ($1, $2, 'member')
           ON CONFLICT (business_id, user_id) DO NOTHING`,
          [invite.business_id, req.user.uid]
        );
      } catch (e) {
        if (e.code === '23505' && e.constraint === 'idx_business_members_one_per_user') {
          return res.status(409).json({ error: 'already_in_another_business' });
        }
        throw e;
      }
    }
    await query(`UPDATE business_invites SET status = 'accepted' WHERE id = $1`, [inviteId]);
    return res.json({ ok: true, businessId: invite.business_id });
  } catch (e) {
    console.error('[business/invites/accept] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/business/invites/:id/decline */
router.post('/invites/:id/decline', async (req, res) => {
  const inviteId = parseInt(req.params.id, 10);
  if (!Number.isInteger(inviteId)) return res.status(400).json({ error: 'invalid_invite_id' });
  try {
    const { rows } = await query(
      `UPDATE business_invites SET status = 'declined'
       WHERE id = $1 AND user_id = $2 AND status = 'pending'
       RETURNING id`,
      [inviteId, req.user.uid]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    return res.json({ ok: true });
  } catch (e) {
    console.error('[business/invites/decline] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

// ────────────────────────────────────────────────────────────────
// ДЕТАЛИ БИЗНЕСА / УПРАВЛЕНИЕ
// ────────────────────────────────────────────────────────────────

/**
 * GET /api/business/:id — детали. Полный состав и историю кассы видят только
 * сотрудники. Реальный tg-username владельца (для связи "кому писать") отдаём
 * всем — это то самое требование "показать ЮЗ владельца из реального Telegram".
 */
router.get('/:id(\\d+)', async (req, res) => {
  const businessId = parseInt(req.params.id, 10);
  if (!Number.isInteger(businessId)) return res.status(400).json({ error: 'invalid_business_id' });
  try {
    const { rows } = await query(
      `SELECT b.id, b.name, b.character_name, b.description, b.is_legal, b.location_text,
              b.avatar_url, b.balance, b.owner_id, b.created_at,
              u.tg_username AS owner_username,
              COALESCE(op.display_name, u.tg_first_name, 'Игрок') AS owner_name
       FROM businesses b
       JOIN users u ON u.id = b.owner_id
       LEFT JOIN tg_profiles op ON op.user_id = b.owner_id
       WHERE b.id = $1 AND b.status = 'approved'`,
      [businessId]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'not_found' });
    const business = rows[0];

    const memRes = await query(
      'SELECT id, role FROM business_members WHERE business_id = $1 AND user_id = $2',
      [businessId, req.user.uid]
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
         FROM business_members m
         JOIN users u ON u.id = m.user_id
         LEFT JOIN tg_profiles p ON p.user_id = m.user_id
         LEFT JOIN LATERAL (
           SELECT full_name, passport_number FROM gov_applications
           WHERE persona_user_id = m.user_id AND status = 'approved' AND deleted_at IS NULL
           ORDER BY submitted_at DESC LIMIT 1
         ) g ON true
         WHERE m.business_id = $1
         ORDER BY (m.role = 'owner') DESC, m.joined_at ASC`,
        [businessId]
      );
      members = mRes.rows;

      const tRes = await query(
        `SELECT t.id, t.kind, t.amount, t.note, t.created_at, t.user_id,
                COALESCE(p.display_name, u.tg_first_name, '—') AS actor_name
         FROM business_transactions t
         LEFT JOIN users u ON u.id = t.user_id
         LEFT JOIN tg_profiles p ON p.user_id = t.user_id
         WHERE t.business_id = $1
         ORDER BY t.created_at DESC LIMIT 20`,
        [businessId]
      );
      transactions = tRes.rows;
    }

    return res.json({ business, myRole, members, transactions });
  } catch (e) {
    console.error('[business/:id GET] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** Поиск игрока для приглашения: по № паспорта, имени персонажа или @username. */
router.get('/:id(\\d+)/search-users', async (req, res) => {
  const businessId = parseInt(req.params.id, 10);
  const q = String(req.query.q || '').trim();
  if (!Number.isInteger(businessId)) return res.status(400).json({ error: 'invalid_business_id' });
  if (q.length < 1) return res.json({ users: [] });
  try {
    const bizRes = await query('SELECT owner_id FROM businesses WHERE id = $1 AND status = $2', [businessId, 'approved']);
    if (bizRes.rows.length === 0) return res.status(404).json({ error: 'not_found' });
    if (bizRes.rows[0].owner_id !== req.user.uid) return res.status(403).json({ error: 'owner_only' });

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
           SELECT 1 FROM business_members m WHERE m.user_id = g.persona_user_id
         )
         AND NOT EXISTS (
           SELECT 1 FROM business_invites iv
           WHERE iv.business_id = $3 AND iv.user_id = g.persona_user_id AND iv.status = 'pending'
         )
       ORDER BY g.full_name LIMIT 10`,
      [`${q}%`, `%${q}%`, businessId]
    );
    return res.json({ users: rows });
  } catch (e) {
    console.error('[business/search-users] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/business/:id/invite { userId } — пригласить игрока (владелец) */
router.post('/:id(\\d+)/invite', async (req, res) => {
  const businessId = parseInt(req.params.id, 10);
  const userId = parseInt(req.body?.userId, 10);
  if (!Number.isInteger(businessId) || !Number.isInteger(userId)) {
    return res.status(400).json({ error: 'invalid_params' });
  }
  try {
    const bizRes = await query('SELECT id, name, owner_id FROM businesses WHERE id = $1 AND status = $2', [businessId, 'approved']);
    if (bizRes.rows.length === 0) return res.status(404).json({ error: 'not_found' });
    if (bizRes.rows[0].owner_id !== req.user.uid) return res.status(403).json({ error: 'owner_only' });
    if (userId === req.user.uid) return res.status(400).json({ error: 'cannot_invite_self' });

    const member = await query(
      'SELECT 1 FROM business_members WHERE business_id = $1 AND user_id = $2',
      [businessId, userId]
    );
    if (member.rows.length > 0) return res.status(409).json({ error: 'already_member' });
    const full = !(await limits.canHoldAnotherBusiness(userId));
    if (full) {
      return res.status(409).json({ error: 'user_in_another_business' });
    }

    try {
      const { rows } = await query(
        `INSERT INTO business_invites (business_id, user_id, invited_by)
         VALUES ($1, $2, $3) RETURNING id`,
        [businessId, userId, req.user.uid]
      );

      const tgt = await query('SELECT tg_id FROM users WHERE id = $1', [userId]);
      if (tgt.rows[0]?.tg_id) {
        sendTelegramMessage(tgt.rows[0].tg_id,
          `📨 <b>Приглашение в бизнес</b>\n\n` +
          `Бизнес «${escapeHtml(bizRes.rows[0].name)}» зовёт вас в команду.\n` +
          `Откройте Business, чтобы принять или отклонить приглашение.`
        , { category: 'admin', app: 'business' }).catch(() => {});
      }
      return res.status(201).json({ ok: true, inviteId: rows[0].id });
    } catch (e) {
      if (e.code === '23505' && e.constraint === 'idx_business_invites_pending') {
        return res.status(409).json({ error: 'invite_already_sent' });
      }
      throw e;
    }
  } catch (e) {
    console.error('[business/invite] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/business/:id/kick { userId } — уволить сотрудника (владелец) */
router.post('/:id(\\d+)/kick', async (req, res) => {
  const businessId = parseInt(req.params.id, 10);
  const userId = parseInt(req.body?.userId, 10);
  if (!Number.isInteger(businessId) || !Number.isInteger(userId)) {
    return res.status(400).json({ error: 'invalid_params' });
  }
  try {
    const bizRes = await query('SELECT owner_id FROM businesses WHERE id = $1 AND status = $2', [businessId, 'approved']);
    if (bizRes.rows.length === 0) return res.status(404).json({ error: 'not_found' });
    if (bizRes.rows[0].owner_id !== req.user.uid) return res.status(403).json({ error: 'owner_only' });
    if (userId === req.user.uid) return res.status(400).json({ error: 'cannot_kick_owner' });

    // Если у сотрудника есть непогашенный долг по зп, увольнение не должно
    // молча его списывать. Сначала пробуем погасить долг из кассы, и только
    // если касса не может покрыть его — блокируем увольнение.
    const memberRes = await query(
      "SELECT salary_debt FROM business_members WHERE business_id = $1 AND user_id = $2 AND role = 'member'",
      [businessId, userId]
    );
    if (memberRes.rows.length === 0) return res.status(404).json({ error: 'member_not_found' });
    if (Number(memberRes.rows[0].salary_debt) > 0) {
      await payoutBusiness(businessId);
      const recheck = await query(
        "SELECT salary_debt FROM business_members WHERE business_id = $1 AND user_id = $2 AND role = 'member'",
        [businessId, userId]
      );
      if (recheck.rows.length > 0 && Number(recheck.rows[0].salary_debt) > 0) {
        return res.status(409).json({ error: 'member_has_unpaid_debt' });
      }
    }

    const { rowCount } = await query(
      "DELETE FROM business_members WHERE business_id = $1 AND user_id = $2 AND role = 'member'",
      [businessId, userId]
    );
    if (rowCount === 0) return res.status(404).json({ error: 'member_not_found' });
    await query(
      "UPDATE business_invites SET status = 'declined' WHERE business_id = $1 AND user_id = $2 AND status = 'pending'",
      [businessId, userId]
    );
    return res.json({ ok: true });
  } catch (e) {
    console.error('[business/kick] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * PATCH /api/business/:id/members/:userId/salary
 * body: { amount: number>=0, intervalDays: 1..7 }
 * "Выдавать зп" — владелец настраивает сумму и периодичность выплаты сотруднику.
 */
router.patch('/:id(\\d+)/members/:userId/salary', async (req, res) => {
  const businessId = parseInt(req.params.id, 10);
  const userId = parseInt(req.params.userId, 10);
  if (!Number.isInteger(businessId) || !Number.isInteger(userId)) {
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
    const bizRes = await query('SELECT owner_id FROM businesses WHERE id = $1 AND status = $2', [businessId, 'approved']);
    if (bizRes.rows.length === 0) return res.status(404).json({ error: 'not_found' });
    if (bizRes.rows[0].owner_id !== req.user.uid) return res.status(403).json({ error: 'owner_only' });

    const enabled = amount > 0;
    // next_pay_at пересчитываем на "now() + интервал" когда:
    //  а) зарплата включается заново (была выключена/не настроена), или
    //  б) владелец меняет периодичность выплаты (иначе смена 4 дн. → 1 дн.
    //     не отражалась бы на дате следующей выплаты, и сотрудник ждал бы
    //     по старому графику).
    // Если сумма меняется, а интервал остаётся тем же — дату не трогаем,
    // иначе владелец мог бы бесконечно откладывать зарплату, просто
    // пересохраняя одну и ту же периодичность чаще, чем раз в intervalDays.
    const { rows } = await query(
      `UPDATE business_members
       SET salary_amount = $3::numeric,
           salary_interval_days = CASE WHEN $3::numeric > 0 THEN $4::smallint ELSE NULL END,
           next_pay_at = CASE
             WHEN $3::numeric > 0 AND (next_pay_at IS NULL OR salary_interval_days IS DISTINCT FROM $4::smallint)
               THEN now() + ($4 || ' days')::interval
             WHEN $3::numeric > 0 THEN next_pay_at
             ELSE NULL
           END
       WHERE business_id = $1 AND user_id = $2 AND role = 'member'
       RETURNING id, salary_amount, salary_interval_days, next_pay_at`,
      [businessId, userId, enabled ? amount : null, intervalDays]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'member_not_found' });
    return res.json({ ok: true, member: rows[0] });
  } catch (e) {
    console.error('[business/salary PATCH] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/** POST /api/business/:id/deposit { amount } — пополнить кассу (любой, даже не сотрудник) */
router.post('/:id(\\d+)/deposit', async (req, res) => {
  const businessId = parseInt(req.params.id, 10);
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

    const wRes = await client.query('SELECT usd_balance FROM wallets WHERE user_id = $1 FOR UPDATE', [req.user.uid]);
    if (wRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'wallet_not_found' });
    }
    if (Number(wRes.rows[0].usd_balance) < amount) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'insufficient_personal_funds' });
    }

    const bizUpd = await client.query(
      `UPDATE businesses SET balance = balance + $2 WHERE id = $1 AND status = 'approved' RETURNING balance`,
      [businessId, amount]
    );
    if (bizUpd.rows.length === 0) {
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
      [req.user.uid, amount, 'Пополнение кассы бизнеса', require('crypto').randomBytes(32).toString('hex')]
    );
    await client.query(
      `INSERT INTO business_transactions (business_id, user_id, kind, amount, note)
       VALUES ($1, $2, 'deposit', $3, $4)`,
      [businessId, req.user.uid, amount, 'Пополнение кассы']
    );

    await client.query('COMMIT');

    const payouts = await payoutBusiness(businessId);

    return res.json({
      ok: true,
      newBalance: Number(upd.rows[0].usd_balance),
      businessBalance: Number(bizUpd.rows[0].balance),
      payouts,
    });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[business/deposit] error:', e);
    return res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

/** POST /api/business/:id/withdraw { amount } — вывести из кассы (только владелец) */
router.post('/:id(\\d+)/withdraw', async (req, res) => {
  const businessId = parseInt(req.params.id, 10);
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

    const bizRes = await client.query('SELECT owner_id, name FROM businesses WHERE id = $1 AND status = $2', [businessId, 'approved']);
    if (bizRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'not_found' });
    }
    if (bizRes.rows[0].owner_id !== req.user.uid) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'owner_only' });
    }

    const walletRes = await client.query('SELECT usd_balance FROM wallets WHERE user_id = $1 FOR UPDATE', [req.user.uid]);
    if (walletRes.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'wallet_not_found' });
    }

    const upd = await client.query(
      'UPDATE businesses SET balance = balance - $2 WHERE id = $1 AND balance >= $2 RETURNING balance',
      [businessId, amount]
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
      [req.user.uid, amount, `Вывод из кассы бизнеса «${bizRes.rows[0].name}»`, require('crypto').randomBytes(32).toString('hex')]
    );
    await client.query(
      `INSERT INTO business_transactions (business_id, user_id, kind, amount, note)
       VALUES ($1, $2, 'withdraw', $3, $4)`,
      [businessId, req.user.uid, amount, 'Вывод из кассы']
    );

    await client.query('COMMIT');

    return res.json({
      ok: true,
      businessBalance: Number(upd.rows[0].balance),
      newBalance: Number(walletUpd.rows[0].usd_balance),
    });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[business/withdraw] error:', e);
    return res.status(500).json({ error: 'server_error' });
  } finally {
    client.release();
  }
});

/** POST /api/business/:id/leave — уйти из бизнеса (владелец уйти не может) */
router.post('/:id(\\d+)/leave', async (req, res) => {
  const businessId = parseInt(req.params.id, 10);
  if (!Number.isInteger(businessId)) return res.status(400).json({ error: 'invalid_business_id' });
  try {
    const { rowCount } = await query(
      "DELETE FROM business_members WHERE business_id = $1 AND user_id = $2 AND role = 'member'",
      [businessId, req.user.uid]
    );
    if (rowCount === 0) {
      const ownerCheck = await query(
        "SELECT 1 FROM business_members WHERE business_id = $1 AND user_id = $2 AND role = 'owner'",
        [businessId, req.user.uid]
      );
      if (ownerCheck.rows.length > 0) return res.status(400).json({ error: 'owner_cannot_leave' });
      return res.status(404).json({ error: 'member_not_found' });
    }
    return res.json({ ok: true });
  } catch (e) {
    console.error('[business/leave] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

/**
 * DELETE /api/business/:id — владелец закрывает СВОЙ бизнес.
 * Остаток кассы сгорает. Админы удаляют любой бизнес через /api/admin/business/:id.
 */
router.delete('/:id(\\d+)', async (req, res) => {
  const businessId = parseInt(req.params.id, 10);
  if (!Number.isInteger(businessId)) return res.status(400).json({ error: 'invalid_business_id' });
  try {
    const bizRes = await query('SELECT id, name, owner_id FROM businesses WHERE id = $1', [businessId]);
    if (bizRes.rows.length === 0) return res.status(404).json({ error: 'not_found' });
    if (bizRes.rows[0].owner_id !== req.user.uid) return res.status(403).json({ error: 'owner_only' });

    await query('DELETE FROM businesses WHERE id = $1', [businessId]);

    await query(
      `INSERT INTO admin_action_log (actor_id, target_id, action, details)
       VALUES ($1, $2, 'delete_business', $3)`,
      [req.user.uid, req.user.uid, JSON.stringify({ business_id: businessId, name: bizRes.rows[0].name, by_owner: true })]
    );
    return res.json({ ok: true });
  } catch (e) {
    console.error('[business DELETE] error:', e);
    return res.status(500).json({ error: 'server_error' });
  }
});

function escapeHtml(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

module.exports = router;
