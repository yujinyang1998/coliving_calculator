import test from 'node:test';
import assert from 'node:assert/strict';
import { createHouseholdDemo } from '../packages/application/household.js';
import { sessionProjection } from '../apps/api/projection.js';
import { memoryD1 } from './helpers/d1.js';
import { createD1Repository, seedD1Household } from '../packages/persistence-d1/repository.js';

test('cached projections separate verified actors and isolate returned private fields', () => {
  const state = createHouseholdDemo(); state.billPayments[0].reference = 'Only provider payer and owner';
  const owner = sessionProjection(state, 'A'); assert.deepEqual(Object.keys(owner.view.bills[0].attendance), ['A', 'B', 'C', 'D']);
  owner.view.bills[0].attendance.C = 999;
  assert.equal(sessionProjection(state, 'A').view.bills[0].attendance.C, 30);
  const resident = sessionProjection(state, 'C');
  assert.deepEqual(Object.keys(resident.view.bills[0].attendance), ['C']);
  assert.equal(resident.view.bills[0].paymentReference, ''); assert.deepEqual(resident.view.history, []);
  assert.equal(resident.view.policies.water.splitA, undefined);
  assert.throws(() => sessionProjection(state, { toJSON: () => 'A' }), /Forbidden/);
});

test('same-revision role, attendance and corrupted-source changes cannot use an older projection', () => {
  const state = createHouseholdDemo(); sessionProjection(state, 'B'); sessionProjection(state, 'C');
  const demoted = structuredClone(state); demoted.members.find(member => member.id === 'B').role = 'resident';
  const restricted = sessionProjection(demoted, 'B'); assert.equal(restricted.view.role, 'resident');
  assert.deepEqual(Object.keys(restricted.view.bills[0].attendance), ['B']);
  const changed = structuredClone(state); changed.bills[0].attendance.C = 0;
  assert.equal(sessionProjection(changed, 'C').view.bills[0].attendance.C, 0);
  const corrupted = structuredClone(state); corrupted.bills[0].attendance.C = -1;
  assert.throws(() => sessionProjection(corrupted, 'C'), /Invalid saved/);
  const disabled = structuredClone(state); disabled.members.find(member => member.id === 'C').active = false;
  assert.throws(() => sessionProjection(disabled, 'C'), /Forbidden/);
  assert.equal(sessionProjection(state, 'C').view.bills[0].attendance.C, 30);
});

test('warmed projections never replace the current D1 identity authorization check', async () => {
  const state = createHouseholdDemo(), db = memoryD1(), issuer = 'https://cache-test.cloudflareaccess.com';
  const claims = { email: 'owner@example.test', issuer, subject: 'owner-subject' };
  await seedD1Household(db, { state, identities: [{ email: claims.email, memberId: 'A', issuer }], migrationId: 'cache-test', sourceChecksum: 'c'.repeat(64), importedAt: '2026-10-23T00:00:00Z' });
  const repo = createD1Repository(db), session = await repo.identity(claims);
  sessionProjection(await repo.readForProjection(session), session.actor);
  db.sqlite.prepare('UPDATE identity_memberships SET active = 0').run();
  await assert.rejects(repo.identity(claims), error => error.status === 403);
});
