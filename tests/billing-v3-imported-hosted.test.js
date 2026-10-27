import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { importedHostedJourney, parseImportedArguments, runImportedVerification } from '../tools/verification/billing-v3-imported-hosted.js';
import { HOSTED_V3_TARGET } from '../tools/verification/billing-v3-hosted.js';
import { prepareImportedTestCopy } from '../tools/migration/billing-v3-test-copy.js';
import { BILLING_V3_CAPTURE_SQL } from '../tools/migration/billing-v3-operator.js';
import { emptyModel, modelSchemaSQL } from '../packages/billing-v3/storage-schema.js';
import { createBillingV3Repository } from '../packages/billing-v3/repository.js';
import { createBillingV3Api } from '../apps/api/billing-v3.js';
import { ApiError } from '../apps/api/errors.js';
import { nativeD1 } from './helpers/billing-v3.js';

const now = () => '2026-10-25T10:00:00.000Z', issuer = `https://securetoken.google.com/${HOSTED_V3_TARGET.projectId}`;
const settings = { ...HOSTED_V3_TARGET, apiKey: 'synthetic-firebase-test-api-key' };
const credentials = { owner: { email: 'owner@example.test', password: 'private-owner-password' }, resident: { email: 'resident@example.test', password: 'private-resident-password' } };
const identity = actor => ({ issuer, subject: `subject-${actor}`, email: actor === 'A' ? credentials.owner.email : credentials.resident.email });

function model() {
  const state = emptyModel({ id: 'synthetic-home', name: 'Synthetic original household', revision: 4, primaryOwnerId: 'A', currency: 'SGD', writesPaused: false,
    policies: {}, checklistTemplate: ['electricity', 'water', 'gas', 'refuse', 'internet'], roomNames: { shared: 'Shared', separate: 'Separate' }, entryPresets: [],
    sourceEvidence: { historicalAssertions: [{ kind: 'resident-repaid', memberId: 'B', recipientId: 'A', periodIds: ['original-period'], reason: 'Preserved synthetic assertion' }] } });
  state.members = ['A', 'B', 'C'].map(id => ({ id, name: `Synthetic ${id}`, role: id === 'A' ? 'owner' : 'resident', active: true, current: true, roomId: id === 'C' ? 'separate' : 'shared', tenancyStart: '2024-01-01' }));
  state.loginIdentities = ['A', 'B'].map(id => ({ id: `identity-${id}`, memberId: id, provider: 'firebase', ...identity(id), active: true }));
  const roster = state.members.map(row => ({ id: row.id, roomId: row.roomId, name: row.name, roomName: row.roomId }));
  const amounts = { electricity: '10.00', water: '5.00', gas: '-2.00', refuse: '3.00', internet: '4.00' };
  state.billingPeriods = [{ id: 'original-period', label: 'Synthetic statement', month: '2024-02', start: '2024-02-01', end: '2024-02-29', order: 0, status: 'historical-review',
    sourceEvidence: { baseline: { roster }, note: 'Original evidence unchanged' },
    checklist: Object.keys(amounts).map(category => ({ id: category, category, status: 'bill', billIds: [`original-${category}`], reason: '' })) }];
  state.invoices = [{ id: 'original-invoice', periodId: 'original-period', kind: 'imported', billingMonth: '2024-02', amountCents: 2000, amountSource: 'provider', reviewed: false, roomSplits: {}, sourceEvidence: { note: 'Original invoice evidence' } }];
  state.bills = Object.entries(amounts).map(([category, amount], position) => ({ id: `original-${category}`, category, amount, multiplier: '1', periodId: 'original-period', invoiceId: 'original-invoice', position,
    sourceKind: 'workbook', attendanceMode: 'count', status: 'draft', sourceEvidence: { note: 'Original signed line' } }));
  state.attendance = roster.map(row => ({ id: `original-count-${row.id}`, mode: 'count', periodId: 'original-period', memberId: row.id,
    days: row.id === 'B' ? 0 : 29, start: '2024-02-01', end: '2024-02-29', status: 'review', revision: 4, sourceEvidence: { note: 'Recorded counts, no dates' } }));
  return state;
}

async function fixture(t, { verified = true, failAfterWrites = Infinity, alteredBaseline = false } = {}) {
  const sourceDb = nativeD1(); sourceDb.sqlite.exec(modelSchemaSQL()); t.after(() => sourceDb.sqlite.close());
  await createBillingV3Repository(sourceDb).importModel(model());
  const capture = JSON.parse((await sourceDb.prepare(BILLING_V3_CAPTURE_SQL).first()).capture);
  const plan = prepareImportedTestCopy(capture, { runId: 'imported-offline' }, 'v3-staging', now());
  const db = nativeD1(); db.sqlite.exec(modelSchemaSQL()); t.after(() => db.sqlite.close());
  const repository = createBillingV3Repository(db); await repository.importModel(plan.seedModel);
  if (alteredBaseline) db.sqlite.exec("UPDATE bv3_bills SET amount='99.00' WHERE id='original-water'");
  const tokens = new Map(), requests = []; let writes = 0;
  // Offline HTTP fixture only: the real API/repository/commands execute, but
  // these synthetic tokens are not evidence of genuine Firebase sign-in.
  const api = createBillingV3Api({ verifyIdentity: async request => {
    const actor = tokens.get(request.headers.get('Authorization')?.slice(7));
    if (!actor) throw new ApiError('Unauthenticated', 401, 'AUTH'); return identity(actor);
  } });
  const fetcher = async (url, options) => {
    const parsed = new URL(url); requests.push({ origin: parsed.origin, path: parsed.pathname });
    assert.equal(options.redirect, 'manual'); assert.equal(options.credentials, 'omit'); assert.ok(options.signal);
    if (parsed.origin === 'https://identitytoolkit.googleapis.com') {
      const body = JSON.parse(options.body);
      if (parsed.pathname === '/v1/accounts:signInWithPassword') {
        const actor = body.email === credentials.owner.email ? 'A' : 'B';
        assert.equal(body.password, actor === 'A' ? credentials.owner.password : credentials.resident.password);
        const claims = { iss: issuer, aud: settings.projectId, sub: `subject-${actor}`, email: body.email, email_verified: verified, exp: Date.parse(now()) / 1000 + 3600 };
        const idToken = 'header.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.synthetic'; tokens.set(idToken, actor);
        return Response.json({ idToken, localId: claims.sub, refreshToken: 'private-refresh-token' });
      }
      const actor = tokens.get(body.idToken); return Response.json({ users: [{ localId: `subject-${actor}`, email: identity(actor).email, emailVerified: verified, disabled: false }] });
    }
    assert.equal(parsed.origin, settings.origin);
    if (parsed.pathname === '/api/v3/commands') writes++;
    if (writes > failAfterWrites) return Response.json({ error: 'private remote error' }, { status: 503, headers: { 'X-Coliving-Trace': randomUUID() } });
    const response = await api.fetch(new Request(url, options), { DB: db, APP_ORIGIN: settings.origin, APP_ENV: 'staging', AUTH_PROVIDER: 'firebase' });
    const headers = new Headers(response.headers); headers.set('X-Coliving-Trace', randomUUID());
    return new Response(response.body, { status: response.status, headers });
  };
  const session = await repository.identity(identity('A'), { provider: 'firebase' });
  return { plan, db, repository, session, fetcher, requests, get writes() { return writes; } };
}
const execute = (app, options = {}) => importedHostedJourney({ plan: app.plan, settings, credentials, paceMs: 0, now, fetcher: app.fetcher, ...options });

test('imported runner defaults to read-only and requires an explicit test date for writes', () => {
  assert.equal(parseImportedArguments(['--plan', '.private/plan.json', '--output', '.private/out.json']).mode, 'preflight');
  assert.equal(parseImportedArguments(['--plan', '.private/plan.json', '--output', '.private/out.json', '--writes', '--test-paid-on', '2024-02-29']).mode, 'writes');
  assert.equal(parseImportedArguments(['--plan', 'x', '--output', 'y', '--receipts-only', '--run-id', 'receipt-03', '--test-paid-on', '2024-02-29']).mode, 'receipts-only');
  for (const args of [
    ['--plan', 'x', '--output', 'y', '--receipts-only', '--test-paid-on', '2024-02-29'],
    ['--plan', 'x', '--output', 'y', '--receipts-only', '--run-id', 'bad space', '--test-paid-on', '2024-02-29'],
    ['--plan', 'x', '--output', 'y', '--writes', '--receipts-only', '--run-id', 'one', '--test-paid-on', '2024-02-29'],
  ]) assert.throws(() => parseImportedArguments(args));
  for (const args of [[], ['--plan', 'x', '--output', 'y', '--writes'], ['--plan', 'x', '--output', 'y', '--writes', '--test-paid-on', '2025-02-29'], ['--plan', 'x', '--output', 'y', '--origin', 'https://production.test'], ['--plan', 'x', '--output', 'y', '--partial-cents', '0']]) assert.throws(() => parseImportedArguments(args));
});

test('imported preflight verifies the exact seeded copy and privacy without any writes', async t => {
  const app = await fixture(t), before = await app.repository.load(app.session), result = await execute(app);
  assert.equal(result.status, 'passed', result.failure); assert.equal(app.writes, 0);
  assert.deepEqual(await app.repository.load(app.session), before);
  assert.ok(result.checks.some(row => row.id === 'imported-charge-transparency-private-counts' && row.passed));
  assert.doesNotMatch(JSON.stringify(result), /owner@example|resident@example|private-.*password|private-refresh|Bearer|idToken|Synthetic original/);
});

test('imported preflight consumes both complete 8–16MiB backup bodies and verifies the unchanged model', async t => {
  const app = await fixture(t), before = await app.repository.load(app.session);
  let largeBackups = 0;
  const fetcher = async (url, options) => {
    const response = await app.fetcher(url, options);
    if (new URL(url).pathname !== '/api/backup' || response.status !== 200) return response;
    // Valid JSON whitespace keeps the real API model/plan intact and puts that
    // entire model after the old limit, so truncation cannot pass validation.
    const body = ' '.repeat(8 * 1024 * 1024) + await response.text(); largeBackups++;
    assert.ok(Buffer.byteLength(body) > 8 * 1024 * 1024 && Buffer.byteLength(body) < 16 * 1024 * 1024);
    return new Response(body, { status: response.status, headers: response.headers });
  };
  const result = await execute(app, { fetcher });
  assert.equal(result.status, 'passed', result.failure); assert.equal(largeBackups, 2); assert.equal(app.writes, 0);
  assert.ok(result.checks.some(row => row.id === 'imported-preflight-read-only' && row.passed));
  assert.deepEqual(await app.repository.load(app.session), before);
});

test('imported caller rejects backups above16MiB and keeps authentication/other responses limited to8MiB', async t => {
  for (const scenario of ['backup', 'session', 'authentication']) {
    const app = await fixture(t), before = await app.repository.load(app.session);
    const fetcher = async (url, options) => {
      const response = await app.fetcher(url, options), target = new URL(url);
      const selected = scenario === 'backup' ? target.pathname === '/api/backup'
        : scenario === 'session' ? target.pathname === '/api/v3/session'
          : target.origin === 'https://identitytoolkit.googleapis.com';
      if (!selected || response.status !== 200) return response;
      const size = (scenario === 'backup' ? 16 : 8) * 1024 * 1024;
      return new Response(' '.repeat(size) + await response.text(), { status: response.status, headers: response.headers });
    };
    const result = await execute(app, { fetcher });
    assert.equal(result.status, 'failed', scenario); assert.equal(result.failure, 'RESPONSE_TOO_LARGE', scenario);
    assert.equal(app.writes, 0); assert.deepEqual(await app.repository.load(app.session), before);
    if (scenario === 'authentication') assert.equal(app.requests.some(row => row.origin === settings.origin), false);
  }
});

test('imported JSON caller rejects malformed UTF8 without replacing bytes or exposing the response', async t => {
  const app = await fixture(t);
  const fetcher = async (url, options) => {
    const response = await app.fetcher(url, options);
    return new URL(url).pathname === '/api/backup' && response.status === 200
      ? new Response(Buffer.from([0xc3, 0x28]), { status: response.status, headers: response.headers }) : response;
  };
  const result = await execute(app, { fetcher });
  assert.equal(result.status, 'failed'); assert.equal(result.failure, 'INVALID_RESPONSE'); assert.equal(app.writes, 0);
});

test('imported journey confirms counts, reviews invoices, records funding, reconciles partially and reverses without changing originals', async t => {
  const app = await fixture(t), result = await execute(app, { mode: 'writes', testPaidOn: '2026-10-25', partialCents: 100 });
  assert.equal(result.status, 'passed', JSON.stringify({ failure: result.failure, last: result.requests.at(-1), checks: result.checks.filter(row => !row.passed) }));
  for (const id of ['unreviewed-imported-copy-blocked', 'imported-provider-funding-required', 'imported-review-only-frozen-test-targets', 'exact-imported-member-room-invoice-cents',
    'owner-reconciled-partial-once', 'historical-reversal-restores-outstanding', 'historical-receipt-reversal-history-retained', 'imported-snapshot-immutable-after-payment',
    'every-original-record-unchanged', 'test-copy-source-and-count-values-retained', 'no-invented-calendar-dates', 'independent-imported-saved-revision']) assert.ok(result.checks.some(row => row.id === id && row.passed), id);
  const after = await app.repository.load(app.session);
  assert.equal(after.payments.filter(row => row.kind === 'owner-reconciled').length, 1);
  assert.equal(after.billingPeriods.find(row => row.id === 'original-period').status, 'historical-review');
  assert.equal(after.attendance.find(row => row.id === 'original-count-B').status, 'review');
  assert.equal(after.household.sourceEvidence.historicalAssertions.length, 1);
  assert.doesNotMatch(JSON.stringify(result), /private-owner-password|private-resident-password|owner@example|resident@example|"shares"|"allocations"|"amountCents"/);
});

test('wrong target, invalid baseline or unverified credentials stop before test-copy writes', async t => {
  for (const options of [{ verified: false }, { alteredBaseline: true }]) {
    const app = await fixture(t, options), result = await execute(app, { mode: 'writes', testPaidOn: '2026-10-25' });
    assert.equal(result.status, 'failed'); assert.equal(app.writes, 0);
    if (!options.verified && options.verified !== undefined) assert.equal(app.requests.some(row => row.origin === settings.origin), false);
  }
  const app = await fixture(t), result = await execute(app, { settings: { ...settings, databaseId: 'production' } });
  assert.equal(result.failure, 'PINNED_STAGING_TARGET_REQUIRED'); assert.equal(app.requests.length, 0);
});

test('receipts-only followup retains every earlier record and appends one retry-safe partial receipt with reversal', async t => {
  const app = await fixture(t);
  assert.equal((await execute(app, { mode: 'writes', testPaidOn: '2026-10-25' })).status, 'passed');
  const before = await app.repository.load(app.session), requestsBefore = app.requests.length;
  const result = await execute(app, { mode: 'receipts-only', runId: 'receipt-followup', testPaidOn: '2026-10-25' });
  assert.equal(result.status, 'passed', JSON.stringify({ failure: result.failure, last: result.requests.at(-1), checks: result.checks.filter(row => !row.passed) }));
  assert.equal(result.counts.committedCommands, 2); assert.equal(result.counts.finalRevision, before.household.revision + 2);
  for (const id of ['existing-published-test-snapshot-only', 'existing-imported-snapshot-exact-cents', 'existing-full-provider-funding-unchanged',
    'receipt-target-is-exact-labelled-copy-charge', 'owner-reconciled-partial-once', 'historical-reversal-restores-outstanding',
    'every-existing-receipt-and-financial-record-unchanged', 'receipt-only-append-scope-exact']) assert.ok(result.checks.some(row => row.id === id && row.passed), id);
  assert.ok(result.requests.every(row => !['publishSettlement', 'recordProviderPayment', 'reviewImportedInvoice', 'confirmHistoricalCount', 'setPeriodChecklist'].includes(row.action)));
  const after = await app.repository.load(app.session);
  for (const [name, rows] of Object.entries(before)) if (Array.isArray(rows)) for (const row of rows) assert.deepEqual(after[name].find(current => current.id === row.id), row);
  assert.equal(after.payments.length, before.payments.length + 1); assert.equal(after.settlements.length, before.settlements.length);
  assert.ok(app.requests.length > requestsBefore);
  assert.doesNotMatch(JSON.stringify(result), /owner@example|resident@example|private-.*password|private-refresh|"shares"|"amountCents"/);
  const writes = app.writes, duplicate = await execute(app, { mode: 'receipts-only', runId: 'receipt-followup', testPaidOn: '2026-10-25' });
  assert.equal(duplicate.status, 'failed'); assert.equal(duplicate.failure, 'fresh-receipt-run-no-overwrite'); assert.equal(app.writes, writes);
});

test('receipts-only rejects an unfunded seed and changed test-copy source without ledger writes', async t => {
  const fresh = await fixture(t), seedResult = await execute(fresh, { mode: 'receipts-only', runId: 'missing-publication', testPaidOn: '2026-10-25' });
  assert.equal(seedResult.failure, 'existing-published-test-snapshot-only'); assert.equal(fresh.writes, 0);
  const app = await fixture(t);
  assert.equal((await execute(app, { mode: 'writes', testPaidOn: '2026-10-25' })).status, 'passed');
  const writes = app.writes;
  app.db.sqlite.prepare('UPDATE bv3_bills SET source_evidence=? WHERE id=?').run('{}', app.plan.manifest.billIds[0]);
  const changed = await execute(app, { mode: 'receipts-only', runId: 'changed-source', testPaidOn: '2026-10-25' });
  assert.equal(changed.failure, 'reviewed-test-copy-source-markers-retained'); assert.equal(app.writes, writes);
});

test('interrupted imported journey retains earlier test-only saves and never resets the original period', async t => {
  const app = await fixture(t, { failAfterWrites: 3 }), result = await execute(app, { mode: 'writes', testPaidOn: '2026-10-25' });
  assert.equal(result.status, 'failed'); assert.equal(result.failure, 'UNEXPECTED_HTTP_STATUS');
  const after = await app.repository.load(app.session);
  assert.ok(after.household.revision > app.plan.seedModel.household.revision);
  assert.equal(after.billingPeriods.find(row => row.id === 'original-period').status, 'historical-review');
  assert.equal(after.attendance.find(row => row.id === 'original-count-A').status, 'review');
  assert.doesNotMatch(JSON.stringify(result), /private remote error/);
});

test('imported CLI validates private plan and pinned config before credentials and never overwrites evidence', async t => {
  const app = await fixture(t), root = mkdtempSync(join(tmpdir(), 'imported hosted spaces '));
  t.after(() => { assert.ok(root.startsWith(resolve(tmpdir()) + sep)); rmSync(root, { recursive: true, force: true }); });
  mkdirSync(join(root, '.private'));
  for (const name of ['wrangler.billing-v3-staging.jsonc', 'wrangler.billing-v3-production.jsonc']) writeFileSync(join(root, name), readFileSync(new URL(`../${name}`, import.meta.url)));
  writeFileSync(join(root, '.private/plan.json'), JSON.stringify(app.plan));
  writeFileSync(join(root, '.private/firebase.json'), JSON.stringify({ projectId: settings.projectId, apiKey: settings.apiKey, appOrigin: settings.origin,
    authDomain: `${settings.projectId}.firebaseapp.com`, appId: '1:123:web:abc' }));
  const env = { COLIVING_FIREBASE_CONFIG: '.private/firebase.json' }, logs = []; let loaded = 0;
  const dependencies = { root, env, fetcher: app.fetcher, now, pause: async () => {}, log: value => logs.push(value), loadEnv: path => {
    loaded++; assert.equal(path, join(root, '.env'));
    Object.assign(env, { COLIVING_STAGING_OWNER_EMAIL: credentials.owner.email, COLIVING_STAGING_OWNER_PASSWORD: credentials.owner.password,
      COLIVING_STAGING_RESIDENT_EMAIL: credentials.resident.email, COLIVING_STAGING_RESIDENT_PASSWORD: credentials.resident.password });
  } };
  const options = { mode: 'preflight', paceMs: 0, planPath: '.private/plan.json', output: '.private/evidence.json' };
  assert.equal((await runImportedVerification(options, dependencies)).exitCode, 0);
  assert.equal(loaded, 1); assert.equal(app.writes, 0);
  assert.doesNotMatch(readFileSync(join(root, options.output), 'utf8') + logs.join(''), /private-owner-password|private-resident-password|owner@example|resident@example|idToken/);
  await assert.rejects(runImportedVerification(options, dependencies), /not overwritten/); assert.equal(loaded, 1);
  const changed = JSON.parse(readFileSync(join(root, 'wrangler.billing-v3-staging.jsonc'), 'utf8')); changed.d1_databases[0].database_id = '6e2c8baf-8468-4bfa-83e2-08313d52f41d';
  writeFileSync(join(root, 'wrangler.billing-v3-staging.jsonc'), JSON.stringify(changed));
  await assert.rejects(runImportedVerification({ ...options, output: '.private/rejected.json' }, dependencies)); assert.equal(loaded, 1);
});
