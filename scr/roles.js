/**
 * Иерархия ролей администрации.
 *
 * Роли (от старшей к младшей): tech_admin > owner > admin > user
 *
 * ─── Кто кому может выдавать роли ───────────────────────────────
 *  - tech_admin может выдать/забрать роль "owner" (владелец) любому пользователю.
 *  - tech_admin может выдать/забрать роль "admin" любому пользователю.
 *  - owner может выдать/забрать роль "admin" любому пользователю.
 *  - Роль "tech_admin" вообще нельзя выдать/забрать через админку — она жёстко
 *    прошита за конкретным tg_id (см. ADMIN_TG_ID в routes/auth.js) и
 *    восстанавливается автоматически при каждом логине этого аккаунта.
 *  - admin не может управлять ролями вообще.
 *
 * ─── Права по ролям (в точности как в ТЗ) ───────────────────────
 *  tech_admin: забирать/выдавать деньги, банить/разбанить, удалять чужого
 *              персонажа, выдавать/забирать owner, выдавать/забирать admin,
 *              выдавать/забирать роль президента.
 *  owner:      забирать/выдавать деньги, банить/разбанить, удалять чужого
 *              персонажа, выдавать/забирать admin, выдавать/забирать роль
 *              президента.
 *  admin:      удалять персонажа игроку. Деньгами НЕ управляет — эта операция
 *              слишком чувствительна (баланс кошелька/казны), доступна только
 *              owner и tech_admin.
 */

const ROLE_RANK = { user: 0, admin: 1, owner: 2, tech_admin: 3 };

function isStaff(role) {
  return ROLE_RANK[role] > 0;
}

// Управление деньгами игроков (выдать/забрать баланс кошелька) — намеренно
// НЕ доступно обычному admin, только owner и tech_admin.
function canManageMoney(role) {
  return role === 'tech_admin' || role === 'owner';
}

function canDeleteCharacter(role) {
  return role === 'tech_admin' || role === 'owner' || role === 'admin';
}

function canBan(role) {
  return role === 'tech_admin' || role === 'owner';
}

// Может ли actorRole выдавать/забирать игровую должность "президент"
// (users.is_president). Отдельная от staff-иерархии игровая роль, но право
// назначать её — только у owner и tech_admin, как и управление деньгами.
function canManagePresident(role) {
  return role === 'tech_admin' || role === 'owner';
}

// Может ли actorRole выдать/забрать конкретную roleToChange у кого-то.
function canGrantRole(actorRole, roleToChange) {
  if (roleToChange === 'tech_admin') return false; // никогда через админку
  if (actorRole === 'tech_admin') return roleToChange === 'owner' || roleToChange === 'admin';
  if (actorRole === 'owner') return roleToChange === 'admin';
  return false;
}

// Может ли actorRole вообще видеть/использовать раздел управления ролями
function canManageRoles(role) {
  return role === 'tech_admin' || role === 'owner';
}

// Список ролей, которые actorRole может назначать (для UI-подсказок)
function assignableRoles(actorRole) {
  if (actorRole === 'tech_admin') return ['owner', 'admin'];
  if (actorRole === 'owner') return ['admin'];
  return [];
}

module.exports = {
  ROLE_RANK,
  isStaff,
  canManageMoney,
  canDeleteCharacter,
  canBan,
  canGrantRole,
  canManageRoles,
  canManagePresident,
  assignableRoles,
};
