import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createSharedRepository, SharedRepositoryError } from '../apps/client/src/shared-repository.js';
import { usesSharedBackend, controlledCommand } from '../apps/client/src/runtime-mode.js';
import { createDraftRecoveryCache } from '../apps/client/src/draft-recovery.js';

const session = () => ({ actor: 'member-a', state: { id: 'house', revision: 4, members: [{ id: 'member-a', active: true }], residents: [] },
  view: { role: 'resident', bills: [], residents: [], members: [], policies: {}, importedPeriods: [] } });
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });

test('production always uses the shared backend; development requires explicit opt-in', () => {
  assert.equal(usesSharedBackend({ DEV: false, VITE_SHARED_BACKEND: 'false' }), true);
  assert.equal(usesSharedBackend({ DEV: true }), false);
  assert.equal(usesSharedBackend({ DEV: true, VITE_SHARED_BACKEND: 'true' }), true);
  assert.equal(usesSharedBackend({}), true);
});

test('shared requests use the same origin and never send selected preview actors', async () => {
  const calls = [], repo = createSharedRepository({ fetcher: async (...args) => { calls.push(args); return json(session()); } });
  assert.deepEqual(await repo.load(), session());
  const command = controlledCommand('attendance', { actor: 'other', actorId: 'other', userId: 'other', identity: 'other', type: 'reset', householdId: 'other', expectedRevision: 900, days: 0 }, 'house', 4, 'retry-stable');
  await repo.commit('not-trusted', { ...command, actor: 'other' });
  assert.equal(calls[0][0], '/api/session');
  assert.equal(calls[1][0], '/api/commands');
  assert.equal(calls[1][1].credentials, 'same-origin');
  assert.equal(calls[1][1].redirect, 'manual');
  assert.equal(calls[1][1].cache, 'no-store');
  assert.equal(calls[1][1].headers['X-Coliving-Request'], '1');
  assert.equal(calls[1][1].headers['X-Coliving-Actor'], 'not-trusted');
  assert.deepEqual(JSON.parse(calls[1][1].body), { type: 'attendance', householdId: 'house', expectedRevision: 4, days: 0, commandId: 'retry-stable' });
});

test('stale revisions, storage failures and forbidden actions never return successful saves', async () => {
  for (const [status, code] of [[409, 'CONFLICT'], [409, 'SESSION_CHANGED'], [503, 'STORAGE'], [403, 'FORBIDDEN'], [422, 'VALIDATION']]) {
    const repo = createSharedRepository({ fetcher: async () => json({ error: 'Entries retained', code }, status) });
    const command = { type: 'attendance', commandId: 'same-id', expectedRevision: 4, days: 0 };
    await assert.rejects(() => repo.commit('member-a', command), error => error instanceof SharedRepositoryError && error.code === code && error.status === status);
    assert.deepEqual(command, { type: 'attendance', commandId: 'same-id', expectedRevision: 4, days: 0 });
  }
});

test('expired Access redirects and offline/invalid responses require recovery, never fictional fallback', async () => {
  const cases = [
    [async () => ({ type: 'opaqueredirect', status: 0 }), 'UNAUTHENTICATED'],
    [async () => json({}, 401), 'UNAUTHENTICATED'],
    [async () => { throw new TypeError('offline'); }, 'NETWORK'],
    [async () => new Response('<html>Login</html>'), 'RESPONSE'],
    [async () => json({ state: session().state }), 'RESPONSE'],
    [async () => json({ ...session(), actor: 'outsider' }), 'RESPONSE'],
  ];
  for (const [fetcher, code] of cases) await assert.rejects(() => createSharedRepository({ fetcher }).load(), error => error.code === code);
});

test('repeated submission retries preserve command identity and reviewed revision', async () => {
  const calls = [], command = { type: 'submitReimbursement', commandId: 'retry-one', expectedRevision: 4, amountCents: 25 };
  let count = 0;
  const repo = createSharedRepository({ fetcher: async (_path, options) => { calls.push(options.body); if (++count === 1) throw Error('lost reply'); return json(session()); } });
  await assert.rejects(() => repo.commit('member-a', command));
  await repo.commit('member-a', command);
  assert.equal(calls[0], calls[1]);
});

test('staging identity comes from authenticated server responses and survives reloads and saves', async () => {
  const saved = { ...session(), environment: 'staging' };
  const repo = createSharedRepository({ fetcher: async () => json(saved) });
  assert.equal((await repo.load()).environment, 'staging');
  assert.equal((await repo.commit('member-a', { type: 'attendance', commandId: 'stage-one', expectedRevision: 4 })).environment, 'staging');
  const production = createSharedRepository({ fetcher: async () => json(session()) });
  assert.equal((await production.load()).environment, undefined);
});

test('shared recovery scope preserves local datasets and separates household and actor drafts', () => {
  const entries = new Map(), storage = { getItem: key => entries.get(key) ?? null, setItem: (key, value) => entries.set(key, value), removeItem: key => entries.delete(key) };
  const cache = createDraftRecoveryCache({ storage }), scope = { dataset: 'shared', householdId: 'house', actorId: 'member-a' };
  const draft = { editorDrafts: { 'imported-charge:history-one:water': { amount: '12', reason: 'Retained', reviewedRevision: 4 } }, billDrafts: {}, attendanceDrafts: {} };
  cache.write(scope, 4, draft);
  assert.equal(cache.read(scope).payload.editorDrafts['imported-charge:history-one:water'].amount, '12');
  for (const other of [{ ...scope, dataset: 'workbook' }, { ...scope, actorId: 'member-b' }, { ...scope, householdId: 'other' }]) assert.equal(cache.read(other), null);
});

test('shared store consumes server projections and hosted shell excludes reset and simulated login', () => {
  const source = file => fs.readFileSync(new URL('../apps/client/src/' + file, import.meta.url), 'utf8');
  assert.match(source('household-preview-store.js'), /sharedBackend \? sharedView\.value/);
  assert.match(source('household-preview-store.js'), /if \(sharedBackend\) \{ error\.value = 'Shared household records cannot be reset/);
  assert.match(source('household-preview-store.js'), /if \(sharedBackend \|\| !ready/);
  assert.match(source('PageShell.vue'), /!sharedBackend && \(isPublic \|\| !allowed\)/);
  assert.match(source('ProtectedShell.vue'), /owner&&!sharedBackend" id="reset-household/);
  assert.match(source('ProtectedShell.vue'), /sourceReviewAllowed: !sharedBackend/);
});
