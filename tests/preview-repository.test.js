import test from 'node:test';
import assert from 'node:assert/strict';
import { createHouseholdDemo } from '../packages/application/household.js';
import { savedEnvelope, readSavedEnvelope, resetRevision, recoveryState, requireGeneration, createPreviewRepository, PREVIEW_FORMAT_VERSION } from '../apps/client/src/preview-repository.js';

test('browser persistence envelope versions and clones household data', () => {
  const original = createHouseholdDemo();
  const envelope = savedEnvelope(original, '2026-10-15T00:00:00.000Z');
  assert.equal(envelope.formatVersion, PREVIEW_FORMAT_VERSION);
  assert.equal(envelope.savedAt, '2026-10-15T00:00:00.000Z');
  const restored = readSavedEnvelope(envelope);
  assert.deepEqual(restored, original);
  restored.bills[0].amount = '0';
  envelope.state.residents[0].name = 'Changed only in envelope';
  assert.notEqual(original.bills[0].amount, '0');
  assert.notEqual(original.residents[0].name, envelope.state.residents[0].name);
});

test('unsupported and malformed saved data is rejected, not silently reset', () => {
  const envelope = savedEnvelope(createHouseholdDemo());
  for (const invalid of [undefined, null, {}, { ...envelope, formatVersion: 999 },
    { ...envelope, state: { ...envelope.state, revision: -1 } },
    { ...envelope, state: { ...envelope.state, revision: 0.5 } },
    { ...envelope, state: { ...envelope.state, bills: null } }]) {
    assert.throws(() => readSavedEnvelope(invalid), { code: 'FORMAT' });
  }
  assert.throws(() => savedEnvelope({}), { code: 'FORMAT' });
});

test('malformed collection entries fail hydration before rendering can access them', () => {
  const envelope = savedEnvelope(createHouseholdDemo());
  for (const patch of [{ members: [null] }, { residents: ['A'] }, { history: [null] }, { policies: [] },
    { policies: { water: null } }, { reimbursements: {} }, { billPayments: [false] }, { appliedCommands: [null] }]) {
    assert.throws(() => readSavedEnvelope({ ...envelope, state: { ...envelope.state, ...patch } }), { code: 'FORMAT' });
  }
  assert.throws(() => readSavedEnvelope({ ...envelope, generation: {} }), { code: 'FORMAT' });
});

test('reset advances persisted revision so a stale tab cannot overwrite reset data', () => {
  const old = createHouseholdDemo();
  old.revision = 42;
  old.bills[0].amount = '200';
  const fresh = createHouseholdDemo();
  const reset = resetRevision(old, fresh);
  assert.equal(reset.revision, 43);
  assert.equal(reset.bills[0].amount, fresh.bills[0].amount);
  assert.equal(old.revision, 42);
  assert.equal(fresh.revision, 0);
  assert.equal(resetRevision(reset, fresh).revision, 44);
  assert.throws(() => resetRevision({ ...old, revision: Number.MAX_SAFE_INTEGER }, fresh), { code: 'FORMAT' });
});

test('unavailable browser storage fails explicitly without an in-memory success fallback', async () => {
  const repository = createPreviewRepository({ indexedDB: null });
  await assert.rejects(repository.load(), /storage is unavailable/i);
  await assert.rejects(repository.commit('A', { type: 'attendance' }), /storage is unavailable/i);
  await assert.rejects(repository.reset(0), /storage is unavailable/i);
});

test('explicit damaged-data recovery preserves readable revision and invalidates old generation', () => {
  const initial = createHouseholdDemo();
  assert.equal(recoveryState({ state: { revision: 72, bills: null } }, initial).revision, 73);
  assert.equal(recoveryState({ state: { revision: 'damaged' } }, initial).revision, 1);
  assert.throws(() => requireGeneration('before-reset', 'after-reset'), { code: 'CONFLICT' });
  assert.doesNotThrow(() => requireGeneration('same-household', 'same-household'));
});
