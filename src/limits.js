/**
 * limits.js — лимиты на персонажа/аккаунт (бизнесы и фракции).
 *
 *  - Бизнесы: персонаж может состоять (владелец или сотрудник) максимум
 *    в BUSINESS_PER_CHARACTER бизнесах; живые заявки на открытие тоже считаются.
 *  - Гос-фракции: персонаж владеет максимум 1 фракцией (индекс
 *    idx_factions_owner_live), аккаунт — максимум FACTION_OWN_PER_ACCOUNT на всех
 *    персонажей. Владелец фракции может состоять и в других фракциях
 *    (до FACTION_MEMBER_PER_CHARACTER членств на персонажа).
 */
const { query } = require('./db/pool');

const BUSINESS_PER_CHARACTER = 2;
const FACTION_OWN_PER_ACCOUNT = 2;
const FACTION_MEMBER_PER_CHARACTER = 3;

async function businessSlotsUsed(personaId, { excludeBusinessId = null, run = query } = {}) {
  const { rows } = await run(
    `SELECT
       (SELECT count(*) FROM business_members m JOIN businesses b ON b.id = m.business_id AND b.status = 'approved'
         WHERE m.user_id = $1 AND ($2::bigint IS NULL OR m.business_id <> $2)) +
       (SELECT count(*) FROM businesses WHERE owner_id = $1 AND status = 'pending' AND ($2::bigint IS NULL OR id <> $2)) +
       -- криминальные бизнесы (даркнет) считаются в тот же лимит
       (SELECT count(*) FROM crime_business_members m JOIN crime_businesses b ON b.id = m.business_id AND b.status = 'approved' WHERE m.user_id = $1) +
       (SELECT count(*) FROM crime_businesses WHERE owner_id = $1 AND status = 'pending')
       AS used`,
    [personaId, excludeBusinessId]
  );
  return Number(rows[0].used);
}

async function canHoldAnotherBusiness(personaId, opts) {
  return (await businessSlotsUsed(personaId, opts)) < BUSINESS_PER_CHARACTER;
}

/** Сколько живых (pending/approved) фракций принадлежит персонажам аккаунта этой персоны. */
async function factionsOwnedByAccount(personaId, { excludeFactionId = null, run = query } = {}) {
  const { rows } = await run(
    `SELECT count(*)::int AS n FROM factions f
     JOIN users u ON u.id = f.owner_id
     WHERE COALESCE(u.owner_user_id, u.id) = (SELECT COALESCE(owner_user_id, id) FROM users WHERE id = $1)
       AND f.status IN ('pending', 'approved')
       AND ($2::bigint IS NULL OR f.id <> $2)`,
    [personaId, excludeFactionId]
  );
  return rows[0].n;
}

async function factionMemberships(personaId, run = query) {
  const { rows } = await run(
    `SELECT count(*)::int AS n FROM faction_members m JOIN factions f ON f.id = m.faction_id AND f.status = 'approved'
     WHERE m.user_id = $1`,
    [personaId]
  );
  return rows[0].n;
}

module.exports = {
  BUSINESS_PER_CHARACTER, FACTION_OWN_PER_ACCOUNT, FACTION_MEMBER_PER_CHARACTER,
  businessSlotsUsed, canHoldAnotherBusiness, factionsOwnedByAccount, factionMemberships,
};
