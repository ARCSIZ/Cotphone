const assert = require('node:assert/strict');
const { test } = require('node:test');
const roles = require('../src/roles');

test('economy, bans, and supervisory operations start at their agreed ranks', () => {
  assert.equal(roles.canManageMoney('admin'), false);
  assert.equal(roles.canManageMoney('economy'), true);
  assert.equal(roles.canBan('economy'), false);
  assert.equal(roles.canBan('curator'), true);
  assert.equal(roles.canManagePresident('curator'), false);
  assert.equal(roles.canManagePresident('supervisor'), true);
  assert.equal(roles.canManagePresident('owner'), true);
  assert.equal(roles.isStaff('reviewer'), true);
  assert.equal(roles.isStaff('user'), false);
});

test('supervisors can appoint junior staff and cannot assign peers or higher roles', () => {
  assert.deepEqual(roles.assignableRoles('supervisor'), ['reviewer', 'admin', 'economy', 'curator']);
  assert.deepEqual(roles.assignableRoles('curator'), []);
  assert.equal(roles.canGrantRole('owner', 'supervisor'), true);
  assert.equal(roles.canGrantRole('owner', 'owner'), false);
  assert.equal(roles.canGrantRole('tech_admin', 'owner'), true);
  assert.equal(roles.canGrantRole('tech_admin', 'tech_admin'), false);
});
