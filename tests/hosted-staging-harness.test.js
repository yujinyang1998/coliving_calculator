import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHouseholdDemo, execute } from '../packages/application/household.js';
import { createWorkbookDataset, createWorkbookHousehold } from '../packages/application/workbook-history.js';
import { sessionProjection } from '../apps/api/projection.js';

const source = await readFile(new URL('./e2e/hosted-staging.js', import.meta.url), 'utf8');
const run = new Function(`return (${source}\n)`)();
const stage = 'https://coliving-calculator-staging.yujinyang1998.workers.dev';
function page({ phase = 'preflight', responses = [], shared = false } = {}) {
  const requests = [], waits = [];
  const makeContext = () => ({ pages: () => [{ url: () => stage, waitForTimeout: async milliseconds => { waits.push(milliseconds); } }], request: { async fetch(url, options) {
    requests.push({ url, options }); const response = responses.shift();
    if (!response) throw Error('Unexpected network request in harness guard test');
    return { status: () => response.status, json: async () => response.body, dispose: async () => {} };
  } } });
  const owner = makeContext(), resident = shared ? owner : makeContext();
  return { requests, waits, colivingTestBrowser: { contexts: () => [owner, resident] }, colivingVerificationOptions: { phase } };
}

test('hosted harness refuses shared contexts before any network activity', async () => {
  const p = page({ shared: true }); await assert.rejects(run(p), /independent/); assert.equal(p.requests.length, 0);
});
test('hosted harness requires the genuine Access sign-in without following or exposing authentication redirects', async () => {
  const p = page({ responses: [{ status: 302 }] }); await assert.rejects(run(p), /genuine Access sign-in/);
  assert.equal(p.requests.length, 1); assert.equal(p.requests[0].url, `${stage}/api/session`);
  assert.equal(p.requests[0].options.maxRedirects, 0); assert.equal(p.requests[0].options.method, 'GET');
  assert.equal(p.requests[0].options.headers.Authorization, undefined); assert.equal(p.requests[0].options.headers.Cookie, undefined);
});
test('hosted harness rejects missing staging provenance before reading private backups or issuing writes', async () => {
  const p = page({ responses: [{ status: 200, body: { actor: 'synthetic-owner', state: { id: 'synthetic-household', revision: 1 }, view: { role: 'owner' } } }] });
  await assert.rejects(run(p), /isolated staging environment/); assert.equal(p.requests.length, 1);
  assert.equal(p.requests[0].options.method, 'GET');
});
test('optional telemetry pacing is disabled by default and bounded to five seconds between HTTP requests', async () => {
  for (const paceMs of [undefined, 0, -1, 'invalid', Infinity, 1200, 3000, 9000]) {
    const p = page({ responses: [{ status: 200, body: { environment: 'staging', actor: 'synthetic-owner', state: { id: 'synthetic-household', revision: 1 }, view: { role: 'owner' } } }, { status: 302 }] });
    p.colivingVerificationOptions.paceMs = paceMs;
    await assert.rejects(run(p), /genuine Access sign-in/);
    assert.equal(p.requests.length, 2);
    if (Number.isFinite(paceMs) && paceMs > 0) {
      assert.equal(p.waits.length, 1);
      assert.ok(p.waits[0] > 0 && p.waits[0] <= Math.min(paceMs, 5000));
    } else assert.equal(p.waits.length, 0);
  }
});
test('hosted harness blocks unknown phases and out-of-order financial journeys', async () => {
  for (const phase of ['arbitrary-command', 'fixed-payments']) {
    const p = page({ phase }); await assert.rejects(run(p), /documented|preflight/); assert.equal(p.requests.length, 0);
  }
});
test('hosted harness report omits private actor mappings, snapshots and prepared commands', async () => {
  const p = page({ phase: 'report' });
  p.colivingVerification = { runId: 'synthetic-run', completed: ['preflight'], checks: ['Synthetic evidence'], requests: [], warmCycles: 0,
    actors: { owner: 'private-owner' }, commands: { one: { private: 'private-command' } }, fixedSnapshot: { private: 'private-snapshot' } };
  const result = await run(p); assert.equal(result.passed, 1); assert.equal(p.requests.length, 0);
  assert.doesNotMatch(JSON.stringify(result), /private-owner|private-command|private-snapshot/);
});

// Local command-contract checks only. This is not hosted/authentication
// evidence and never changes the real runner's context.request implementation.
function localModelPage(initial, actors, residentIds, phase) {
  let household = initial; const posts = [];
  const make = role => ({ pages: () => [{ url: () => stage }], request: { async fetch(url, options) {
    let status = 200, body;
    if (new URL(url).pathname === '/api/backup') body = { source: 'shared-d1', state: household };
    else {
      if (options.method === 'POST') {
        posts.push(options.data);
        assert.equal(options.headers['X-Coliving-Actor'], actors[role]);
        try { household = execute(household, actors[role], options.data); }
        catch (error) { status = /Forbidden:/.test(error.message) ? 403 : /Conflict:/.test(error.message) ? 409 : 422; body = { code: 'EXPECTED_TEST_FAILURE' }; }
      }
      body ||= { ...sessionProjection(household, actors[role]), environment: 'staging' };
    }
    return { status: () => status, json: async () => body, dispose: async () => {} };
  } } });
  const contexts = [make('owner'), make('resident')];
  return { posts, saved: () => household, colivingTestBrowser: { contexts: () => contexts }, colivingVerificationOptions: { phase },
    colivingVerification: { runId: 'qa-local-contract', completed: ['preflight', 'owner-ui'], checks: [], commands: {}, ids: {}, requests: [], warmCycles: 0,
      actors, residents: residentIds, householdId: household.id } };
}
test('warm-sample runner bounds each invocation and uses real application commands for thirty representative writes', async () => {
  const p = localModelPage(createHouseholdDemo(), { owner: 'A', resident: 'C' }, { owner: 'A', resident: 'C' }, 'warm-samples');
  p.colivingVerificationOptions.cycles = 2;
  assert.equal((await run(p)).warmCycles, 2); assert.equal(p.posts.length, 12);
  assert.equal((await run(p)).warmCycles, 4); assert.equal(p.posts.length, 24);
  assert.equal((await run(p)).warmCycles, 5); assert.equal(p.posts.length, 30);
  assert.equal(p.saved().reimbursements.length, 5); assert.ok(p.saved().reimbursements.every(row => row.status === 'reversed'));
  assert.equal(p.saved().bills.filter(row => row.status === 'finalized').length, 5);
});
test('warm-sample extra reads default to ten and clamp explicit operator settings without changing writes', async () => {
  for (const [extraReadSamples, expectedReads] of [[undefined, 10], [0, 0], [-1, 0], [3, 3], [99, 10], ['invalid', 10]]) {
    const p = localModelPage(createHouseholdDemo(), { owner: 'A', resident: 'C' }, { owner: 'A', resident: 'C' }, 'warm-samples');
    p.colivingVerificationOptions.extraReadSamples = extraReadSamples;
    const result = await run(p);
    assert.equal(p.posts.length, 6);
    assert.equal(result.warmCycles, 1);
    assert.equal(result.requestEvidence.filter(row => row.action === 'warm-household-read').length, expectedReads);
    assert.ok(result.requestEvidence.filter(row => row.path === '/api/session').length >= 6);
  }
});
test('imported runner command shapes match reviewed allocation, payment and correction contracts', async () => {
  const categories = ['electricity', 'water', 'gas', 'refuse', 'internet'];
  const input = { bills: Object.fromEntries(categories.map(category => [category, { amount: '30', multiplier: '1' }])),
    rooms: [[2, 3], [4], [5]].map((slots, index) => ({ id: `room-${index}`, residents: slots.map(slot => ({ id: `p${slot}`, days: 20 })) })) };
  const dataset = createWorkbookDataset({ sourceHash: 'e'.repeat(64), primaryOwnerName: 'Primary', rows: [{ sheet: 2, label: '14Jan-15Feb', input,
    roster: ['Primary', 'Second', 'Third', 'Fourth'].map((name, index) => ({ slot: `p${index + 2}`, name, room: ['Shared', 'Shared', 'Third room', 'Fourth room'][index] })),
    corrected: { input: structuredClone(input), invoices: [{ categories, amountCents: 15000 }], changes: [], warnings: [] } }] });
  let household = createWorkbookHousehold(dataset.profile), owner = household.primaryOwnerId;
  household = execute(household, owner, { type: 'importWorkbook', source: dataset, householdId: household.id, expectedRevision: household.revision, commandId: 'local-source' });
  const resident = household.members.find(row => row.role === 'resident').id;
  const p = localModelPage(household, { owner, resident }, { owner, resident }, 'imported');
  const result = await run(p);
  assert.ok(result.completed.includes('imported')); assert.equal(p.saved().importedClaims.length, 1);
  assert.equal(p.saved().importedProviderPayments.length, 1);
  assert.equal(p.saved().historicalReconciliations[0].status, 'reversed');
  assert.equal(p.saved().importedProviderPayments[0].payerId, resident);
  assert.deepEqual(p.saved().importedPeriods[0].current.counts, household.importedPeriods[0].current.counts);
});
