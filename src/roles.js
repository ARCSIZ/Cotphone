const ROLE_RANK = Object.freeze({
  user: 0, reviewer: 1, admin: 2, economy: 3, curator: 4,
  supervisor: 5, owner: 6, tech_admin: 7,
});

function atLeast(role, minimum) {
  return Object.hasOwn(ROLE_RANK, role) && ROLE_RANK[role] >= ROLE_RANK[minimum];
}

const isStaff = (role) => atLeast(role, 'reviewer');
const canManageMoney = (role) => atLeast(role, 'economy');
const canDeleteCharacter = (role) => atLeast(role, 'curator');
const canBan = canDeleteCharacter;
const canManageRoles = (role) => atLeast(role, 'supervisor');
const canManagePresident = canManageRoles;

function canGrantRole(actor, target) {
  return canManageRoles(actor) && isStaff(target) && ROLE_RANK[actor] > ROLE_RANK[target];
}

function assignableRoles(actor) {
  return Object.keys(ROLE_RANK).filter((role) => canGrantRole(actor, role));
}

function requireRank(minimum) {
  return (req, res, next) => atLeast(req.user.role, minimum)
    ? next()
    : res.status(403).json({ error: 'insufficient_role' });
}

module.exports = {
  ROLE_RANK, atLeast, isStaff, requireRank, canManageMoney, canDeleteCharacter, canBan,
  canGrantRole, canManageRoles, canManagePresident, assignableRoles,
};
