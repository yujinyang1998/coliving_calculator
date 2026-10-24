import test from 'node:test';
import assert from 'node:assert/strict';
import { createHouseholdDemo, execute, upgradeHouseholdState, householdView } from '../packages/application/household.js';
import { createD1Repository, seedD1Household, buildInitialImportStatements, serializeHousehold, MAX_HOUSEHOLD_BYTES } from '../packages/persistence-d1/repository.js';
import { memoryD1 } from './helpers/d1.js';

const issuer = 'https://household-test.cloudflareaccess.com';
const claims = { email: 'owner@example.test', issuer, subject: 'verified-owner' };
const planFor = (state = createHouseholdDemo()) => ({ state, identities: [{ email: claims.email, memberId: 'A', issuer }], migrationId: 'initial-sha256-map', sourceChecksum: 'a'.repeat(64), importedAt: '2026-10-23T00:00:00Z' });
const commandFor = (state, commandId = 'edit-water') => ({ householdId: state.id, expectedRevision: state.revision, commandId, type: 'editBill', billId: 'water', patch: { amount: '101' } });
async function ready() { const db = memoryD1(), plan = planFor(); await seedD1Household(db, plan); const repo = createD1Repository(db), session = await repo.identity(claims); return { db, repo, session, plan }; }

test('D1 atomic seed preserves the complete aggregate and never replaces later saved work on retry', async () => {
  const { db, repo, session, plan } = await ready();
  assert.deepEqual(await repo.load(session), plan.state);
  const saved = await repo.commit(session, commandFor(plan.state));
  assert.equal(saved.revision, plan.state.revision + 1);
  assert.deepEqual(await seedD1Household(db, plan), { imported: false, householdId: plan.state.id });
  assert.deepEqual(await repo.load(session), saved);
  await assert.rejects(seedD1Household(db, { ...plan, sourceChecksum: 'b'.repeat(64) }), error => error.code === 'CONFLICT');
  assert.deepEqual(await repo.load(session), saved);
});

test('initial seed rolls back the household and identities if any identity insert fails', async () => {
  const db = memoryD1(), first = planFor(); await seedD1Household(db, first);
  const other = planFor({ ...first.state, id: 'different-household' }); other.migrationId = 'different-migration';
  await assert.rejects(seedD1Household(db, other));
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM households').get().n, 1);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM migration_receipts').get().n, 1);
});

test('identity is preallowlisted, bound once to verified Access subject and cannot change', async () => {
  const { db, repo } = await ready();
  await assert.rejects(repo.identity({ ...claims, email: 'stranger@example.test' }), error => error.status === 403);
  await assert.rejects(repo.identity({ ...claims, subject: 'different-subject' }), error => error.status === 403);
  await assert.rejects(repo.identity({ ...claims, issuer: 'https://elsewhere.cloudflareaccess.com' }), error => error.status === 403);
  assert.equal(db.sqlite.prepare('SELECT subject FROM identity_memberships').get().subject, claims.subject);
  db.sqlite.prepare('UPDATE identity_memberships SET active = 0').run();
  await assert.rejects(repo.identity(claims), error => error.status === 403);
});

test('concurrent commands compare-and-swap once; stale action cannot append any receipt or audit', async () => {
  const { db, repo, session, plan } = await ready();
  let arrived = 0, release; const barrier = new Promise(resolve => { release = resolve; });
  db.beforeUpdate = async () => { if (++arrived === 2) release(); await barrier; };
  const one = commandFor(plan.state, 'one'), two = { ...commandFor(plan.state, 'two'), patch: { amount: '102' } };
  const results = await Promise.allSettled([repo.commit(session, one), repo.commit(session, two)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.find(result => result.status === 'rejected').reason.code, 'CONFLICT');
  const saved = await repo.load(session); assert.equal(saved.revision, 1); assert.equal(saved.appliedCommands.length, 1); assert.equal(saved.history.length, 1);
});

test('concurrent exact retries return one commit and command ID reuse is rejected', async () => {
  const { db, repo, session, plan } = await ready();
  let arrived = 0, release; const barrier = new Promise(resolve => { release = resolve; });
  db.beforeUpdate = async () => { if (++arrived === 2) release(); await barrier; };
  const command = commandFor(plan.state);
  const results = await Promise.all([repo.commit(session, command), repo.commit(session, command)]);
  assert.deepEqual(results[0], results[1]); assert.equal(results[0].history.length, 1); assert.equal(results[0].revision, 1);
  await assert.rejects(repo.commit(session, { ...command, patch: { amount: '999' } }), error => error.code === 'CONFLICT');
});

test('revoked identity between load and CAS and storage failure leave financial state unchanged', async () => {
  const { db, repo, session, plan } = await ready();
  db.beforeUpdate = async () => { db.sqlite.prepare('UPDATE identity_memberships SET active = 0').run(); };
  await assert.rejects(repo.commit(session, commandFor(plan.state)), error => error.code === 'CONFLICT');
  assert.deepEqual(await repo.load(session), plan.state);
  db.beforeUpdate = null; db.sqlite.prepare('UPDATE identity_memberships SET active = 1').run(); db.failWrites = true;
  await assert.rejects(repo.commit(session, commandFor(plan.state)), error => error.code === 'STORAGE' && !/Private/.test(error.message));
  assert.deepEqual(await repo.load(session), plan.state);
});

test('command input is still fully validated before any CAS after removing duplicate hydration', async () => {
  const { db, repo, session, plan } = await ready();
  const damaged = structuredClone(plan.state); damaged.bills[0].attendance.C = -1;
  const stored = JSON.stringify(damaged); db.sqlite.prepare('UPDATE households SET state_json = ?').run(stored);
  const writes = db.writes;
  await assert.rejects(repo.commit(session, commandFor(plan.state)), error => error.code === 'INTEGRITY');
  assert.equal(db.writes, writes);
  const after = db.sqlite.prepare('SELECT revision, state_json FROM households').get();
  assert.equal(after.revision, plan.state.revision); assert.equal(after.state_json, stored);
  assert.deepEqual(JSON.parse(after.state_json).appliedCommands, plan.state.appliedCommands);
});

test('warm normalized-state cache isolates objects and revalidates changed roles, private inputs and revisions', () => {
  const original = createHouseholdDemo(), warmed = upgradeHouseholdState(original);
  warmed.bills[0].attendance.C = -1; warmed.members[0].role = 'resident';
  assert.deepEqual(upgradeHouseholdState(original), original);
  const roleChange = structuredClone(original); roleChange.members.find(member => member.id === 'B').role = 'resident';
  assert.equal(householdView(roleChange, 'B').role, 'resident');
  assert.throws(() => execute(roleChange, 'B', commandFor(roleChange)), /owners only/);
  const corrupted = structuredClone(original); corrupted.bills[0].attendance.C = -1;
  assert.throws(() => upgradeHouseholdState(corrupted), /Invalid saved/);
  const badReceipt = structuredClone(original); badReceipt.appliedCommands.push({ id: 'forged', actor: 'missing', payload: '{}', revision: 1 });
  assert.throws(() => upgradeHouseholdState(badReceipt), /Invalid saved/);
  const changedRevision = structuredClone(original); changedRevision.revision = 2;
  assert.equal(upgradeHouseholdState(changedRevision).revision, 2);
  assert.throws(() => execute(changedRevision, 'A', commandFor(original)), /Conflict/);
  const saved = execute(original, 'A', commandFor(original));
  assert.equal(upgradeHouseholdState(saved).bills[0].amount, '101');
  assert.equal(upgradeHouseholdState(original).bills[0].amount, '100.00');
  const privateChange = structuredClone(original); privateChange.bills[0].attendance.C = 0;
  assert.equal(householdView(privateChange, 'C').bills[0].attendance.C, 0);
  assert.equal(householdView(original, 'C').bills[0].attendance.C, 30);
});

test('oversized state is rejected before any write and preserves the D1 row limit margin', async () => {
  const state = createHouseholdDemo(); state.extra = 'x'.repeat(MAX_HOUSEHOLD_BYTES);
  assert.throws(() => serializeHousehold(state), error => error.code === 'SIZE_LIMIT');
  assert.throws(() => buildInitialImportStatements(planFor(state)), error => error.code === 'SIZE_LIMIT');
});

test('an uncertain network response after commit is resolved by the same retry ID without another financial write', async () => {
  const { db, repo, session, plan } = await ready(); db.failAfterWrite = true;
  const command = commandFor(plan.state);
  await assert.rejects(repo.commit(session, command), error => error.code === 'STORAGE');
  db.failAfterWrite = false;
  const result = await repo.commit(session, command);
  assert.equal(result.revision, 1); assert.equal(result.appliedCommands.length, 1); assert.equal(result.history.length, 1);
  assert.equal(db.sqlite.prepare('SELECT revision FROM households').get().revision, 1);
});

test('frozen snapshots and command receipts survive seed exactly and post-lock payments still work', async () => {
  const draft = createHouseholdDemo();
  const finalized = execute(draft, 'A', { householdId: draft.id, type: 'finalize', billId: 'water', commandId: 'finalize-once', expectedRevision: 0 });
  const db = memoryD1(), plan = planFor(finalized); await seedD1Household(db, plan);
  const repo = createD1Repository(db), session = await repo.identity(claims);
  assert.deepEqual(await repo.load(session), finalized);
  await assert.rejects(repo.commit(session, commandFor(finalized)), error => /finalized/.test(error.message));
  assert.deepEqual((await repo.load(session)).bills[0].snapshot, finalized.bills[0].snapshot);
});
