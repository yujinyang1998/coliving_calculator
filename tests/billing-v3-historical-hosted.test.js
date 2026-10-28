import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { historicalHostedJourney, historicalTarget, validateHistoricalTarget, parseHistoricalArguments, runHistoricalVerification } from '../tools/verification/billing-v3-historical-hosted.js';
import { HOSTED_V3_TARGET } from '../tools/verification/billing-v3-hosted.js';
import { modelSchemaSQL, emptyModel } from '../packages/billing-v3/storage-schema.js';
import { createBillingV3Repository } from '../packages/billing-v3/repository.js';
import { createBillingV3Api } from '../apps/api/billing-v3.js';
import { outstandingObligations } from '../packages/billing-v3/workflow.js';
import { ApiError } from '../apps/api/errors.js';
import { nativeD1 } from './helpers/billing-v3.js';

const now = () => '2026-10-28T16:00:00.000Z';
const settings = { ...HOSTED_V3_TARGET, apiKey: 'synthetic-firebase-test-api-key' };
const credentials = { owner: { email: 'owner@example.test', password: 'private-owner-password' } };
const claims = { issuer: `https://securetoken.google.com/${settings.projectId}`, subject: 'fictional-owner-subject', email: credentials.owner.email };
function fictionalPublishedCopy() {
  const state = emptyModel({ id: 'fictional-household', name: 'Fictional unchanged household', revision: 5, primaryOwnerId: 'A', currency: 'SGD', writesPaused: false,
    roomNames: { room: 'Fictional room' }, policies: {}, entryPresets: [], checklistTemplate: [] });
  state.members = ['A', 'B'].map(id => ({ id, name: `Fictional ${id}`, role: id === 'A' ? 'owner' : 'resident', active: true, current: true, roomId: 'room' }));
  state.loginIdentities = [{ id: 'login-A', memberId: 'A', provider: 'firebase', active: true, ...claims }];
  const marker = { label: 'STAGING TEST COPY', runId: 'fictional-reviewed-copy' };
  state.billingPeriods = [{ id: 'original-period', label: 'Unchanged original', month: '2024-02', start: '2024-02-01', end: '2024-02-29', order: 0, status: 'published' },
    { id: 'copy-period', label: 'STAGING TEST COPY fictional', month: '2024-02', start: '2024-02-01', end: '2024-02-29', order: -1, status: 'published',
      sourceEvidence: { baseline: { roster: [{ id: 'A', roomId: 'room' }, { id: 'B', roomId: 'room' }] }, testOnly: marker } }];
  state.invoices = [{ id: 'copy-invoice', periodId: 'copy-period', kind: 'imported', billingMonth: '2024-02', amountCents: 1000, reviewed: true, sourceEvidence: { testOnly: marker } }];
  state.bills = [{ id: 'copy-bill', periodId: 'copy-period', invoiceId: 'copy-invoice', position: 0, category: 'internet', amount: '10', multiplier: '1', sourceKind: 'workbook', attendanceMode: 'count', status: 'published', sourceEvidence: { testOnly: marker } }];
  state.settlements = [{ id: 'copy-settlement', version: 1, periodIds: ['copy-period'], billIds: ['copy-bill'], revision: 5, status: 'published', createdBy: 'A',
    snapshot: { calculation: [{ invoiceId: 'copy-invoice', billIds: ['copy-bill'], amountCents: 1000, payerId: 'A', providerPaymentId: 'provider-payment', shares: { A: 400, B: 600 }, rooms: [{ id: 'room', amountCents: 1000 }] }] } }];
  state.obligations = [{ id: 'copy-charge', settlementId: 'copy-settlement', invoiceId: 'copy-invoice', fromId: 'B', toId: 'A', amountCents: 600, originalChargeCents: 600, kind: 'charge', status: 'active' }];
  state.payments = [{ id: 'provider-payment', kind: 'provider', status: 'confirmed', invoiceId: 'copy-invoice', fromId: 'A', amountCents: 1000, paidOn: '2024-03-01', history: [] }];
  state.notifications = [{ id: 'prior-notice', recipientId: 'A', type: 'prior', payload: { unchanged: true }, status: 'active', history: [] }];
  state.commandHistory = [{ id: 'prior-evidence', kind: 'evidence', actorId: 'A', type: 'retained', revision: 5, sourceEvidence: { unchanged: true } }];
  return state;
}
async function fixture(t, { verified = true, staleBeforeSave = false } = {}) {
  const db = nativeD1(); db.sqlite.exec(modelSchemaSQL()); t.after(() => db.sqlite.close());
  const repository = createBillingV3Repository(db); await repository.importModel(fictionalPublishedCopy());
  const session = await repository.identity(claims), baseline = await repository.load(session);
  const targetPlan = historicalTarget(baseline, 'copy-settlement'), tokens = new Set(), calls = [], commands = [];
  const api = createBillingV3Api({ verifyIdentity: async request => {
    if (!tokens.has(request.headers.get('Authorization')?.slice(7))) throw new ApiError('Sign in.', 401, 'AUTH');
    return claims;
  } });
  const fetcher = async (url, options) => {
    const parsed = new URL(url); calls.push({ origin: parsed.origin, path: parsed.pathname });
    assert.equal(options.redirect, 'manual'); assert.equal(options.credentials, 'omit'); assert.ok(options.signal);
    if (parsed.origin === 'https://identitytoolkit.googleapis.com') {
      const body = JSON.parse(options.body);
      if (parsed.pathname === '/v1/accounts:signInWithPassword') {
        assert.equal(body.email, credentials.owner.email); assert.equal(body.password, credentials.owner.password);
        const jwt = { iss: claims.issuer, aud: settings.projectId, sub: claims.subject, email: claims.email, email_verified: verified, exp: Date.parse(now()) / 1000 + 3600 };
        const idToken = 'header.' + Buffer.from(JSON.stringify(jwt)).toString('base64url') + '.fictional'; tokens.add(idToken);
        return Response.json({ idToken, localId: claims.subject, refreshToken: 'private-refresh-token' });
      }
      assert.ok(tokens.has(body.idToken));
      return Response.json({ users: [{ localId: claims.subject, email: claims.email, emailVerified: verified, disabled: false }] });
    }
    assert.equal(parsed.origin, settings.origin);
    if (parsed.pathname === '/api/v3/commands') {
      commands.push(JSON.parse(options.body));
      if (staleBeforeSave && commands.length === 1) db.sqlite.exec('UPDATE bv3_households SET revision=revision+1');
    }
    const response = await api.fetch(new Request(url, options), { DB: db, APP_ORIGIN: settings.origin, APP_ENV: 'staging', AUTH_PROVIDER: 'firebase' });
    const headers = new Headers(response.headers); headers.set('X-Coliving-Trace', randomUUID());
    return new Response(response.body, { status: response.status, headers });
  };
  return { db, repository, session, targetPlan, baseline, fetcher, calls, commands };
}
const execute = (app, options = {}) => historicalHostedJourney({ targetPlan: app.targetPlan, settings, credentials, runId: 'current-hist01', testPaidOn: '2026-10-28', paceMs: 0, now, fetcher: app.fetcher, ...options });

test('historical arguments default to read-only and require explicit labelled writes', () => {
  const base = ['--target', '.private/target.json', '--output', '.private/new.json', '--run-id', 'new-run'];
  assert.equal(parseHistoricalArguments(base).mode, 'preflight');
  assert.equal(parseHistoricalArguments([...base, '--writes', '--test-paid-on', '2026-10-28']).mode, 'writes');
  for (const args of [[...base, '--writes'], [...base, '--writes', '--test-paid-on', '2025-02-29'], [...base, '--partial-cents', '0'],
    [...base, '--origin', 'https://production.example.test'], [...base, '--writes', '--writes'], base.slice(0, 4)]) assert.throws(() => parseHistoricalArguments(args));
});

test('current-baseline preflight proves the published labelled target without saves', async t => {
  const app = await fixture(t), report = await execute(app);
  assert.equal(report.status, 'passed', report.failure); assert.equal(report.kind, 'billing-v3-current-baseline-historical-api');
  assert.equal(app.commands.length, 0); assert.deepEqual(await app.repository.load(app.session), app.baseline);
  assert.ok(report.preconditions.eligible); assert.deepEqual(report.after, report.baseline);
});

test('historical write journey retains all41 assertions, two commits, exact retry and reversal', async t => {
  const app = await fixture(t), report = await execute(app, { mode: 'writes' });
  assert.equal(report.status, 'passed', JSON.stringify({ failure: report.failure, failed: report.checks.filter(row => !row.passed) }));
  assert.equal(report.counts.checks, 41); assert.equal(report.counts.passedChecks, 41); assert.equal(report.counts.committedCommands, 2);
  assert.equal(report.requests.length, 8); assert.deepEqual(app.commands.map(row => row.type), ['recordHistoricalTransfer', 'recordHistoricalTransfer', 'reverseTransfer']);
  assert.deepEqual(app.commands[1], app.commands[0]);
  const after = await app.repository.load(app.session), added = name => after[name].filter(row => !app.baseline[name].some(old => old.id === row.id));
  for (const [name, rows] of Object.entries(app.baseline)) if (Array.isArray(rows)) for (const row of rows) assert.deepEqual(after[name].find(next => next.id === row.id), row);
  assert.equal(added('payments').length, 1); assert.equal(added('payments')[0].status, 'reversed'); assert.equal(added('payments')[0].history.length, 2);
  assert.equal(added('paymentAllocations').length, 1); assert.equal(added('commandHistory').length, 2);
  assert.deepEqual(outstandingObligations(after), outstandingObligations(app.baseline));
  assert.doesNotMatch(JSON.stringify(report), /owner@example|private-.*password|private-refresh|Bearer|idToken|"shares"|"amountCents"|fictional-household/);
});

test('reusing a completed historical label stops before another command', async t => {
  const app = await fixture(t); assert.equal((await execute(app, { mode: 'writes' })).status, 'passed');
  const commands = app.commands.length, report = await execute(app, { mode: 'writes' });
  assert.equal(report.status, 'failed'); assert.equal(report.failure, 'unique-cohort-no-overwrite'); assert.equal(app.commands.length, commands);
});

test('stale target markers, settlement hash and missing funding stop before writes', async t => {
  for (const change of ['marker', 'snapshot', 'funding']) {
    const app = await fixture(t);
    if (change === 'marker') app.db.sqlite.exec("UPDATE bv3_invoices SET source_evidence='{}'");
    if (change === 'snapshot') app.targetPlan.settlementSha256 = '0'.repeat(64);
    if (change === 'funding') app.db.sqlite.exec("UPDATE bv3_payments SET status='reversed'");
    const report = await execute(app, { mode: 'writes' });
    assert.equal(report.status, 'failed'); assert.equal(app.commands.length, 0);
  }
});

test('wrong hosting target and unverified owner stop before application writes', async t => {
  const app = await fixture(t), wrong = await execute(app, { mode: 'writes', settings: { ...settings, databaseId: 'production' } });
  assert.equal(wrong.failure, 'PINNED_STAGING_TARGET_REQUIRED'); assert.equal(app.calls.length, 0);
  const unverified = await fixture(t, { verified: false }), report = await execute(unverified, { mode: 'writes' });
  assert.equal(report.status, 'failed'); assert.equal(unverified.commands.length, 0);
  assert.equal(unverified.calls.some(row => row.origin === settings.origin), false);
});

test('a concurrent revision change rejects the first save without replaying or reversing anything', async t => {
  const app = await fixture(t, { staleBeforeSave: true }), report = await execute(app, { mode: 'writes' });
  assert.equal(report.status, 'failed'); assert.equal(app.commands.length, 1);
  assert.equal(report.requests.at(-1).status, 409);
  const after = await app.repository.load(app.session);
  assert.equal(after.payments.length, app.baseline.payments.length); assert.equal(after.commandHistory.length, app.baseline.commandHistory.length);
});

test('current target pins are independent of the obsolete initial import baseline', async t => {
  const app = await fixture(t);
  app.db.sqlite.exec("UPDATE bv3_households SET name='Legitimate current settings'; UPDATE bv3_billing_periods SET label='Legitimate original revision' WHERE id='original-period'");
  const current = await app.repository.load(app.session);
  assert.ok(validateHistoricalTarget(app.targetPlan, current).eligible);
  assert.equal((await execute(app, { mode: 'writes' })).status, 'passed');
});

test('CLI validates staging before credentials, hashes the unchanged target and never overwrites evidence', async t => {
  const app = await fixture(t), root = mkdtempSync(join(tmpdir(), 'historical hosted spaces '));
  t.after(() => { assert.ok(root.startsWith(resolve(tmpdir()) + sep)); rmSync(root, { recursive: true, force: true }); });
  mkdirSync(join(root, '.private'));
  for (const name of ['wrangler.billing-v3-staging.jsonc', 'wrangler.billing-v3-production.jsonc']) writeFileSync(join(root, name), readFileSync(new URL('../' + name, import.meta.url)));
  const text = JSON.stringify(app.targetPlan, null, 2) + '\n'; writeFileSync(join(root, '.private/target.json'), text);
  writeFileSync(join(root, '.private/firebase.json'), JSON.stringify({ projectId: settings.projectId, apiKey: settings.apiKey, appOrigin: settings.origin,
    authDomain: `${settings.projectId}.firebaseapp.com`, appId: '1:123:web:abc' }));
  const env = { COLIVING_FIREBASE_CONFIG: '.private/firebase.json' }, logs = []; let loaded = 0;
  const dependencies = { root, env, fetcher: app.fetcher, now, pause: async () => {}, log: value => logs.push(value), loadEnv: path => {
    loaded++; assert.equal(path, join(root, '.env')); Object.assign(env, { COLIVING_STAGING_OWNER_EMAIL: credentials.owner.email, COLIVING_STAGING_OWNER_PASSWORD: credentials.owner.password });
  } };
  const options = { mode: 'preflight', targetPath: '.private/target.json', output: '.private/evidence.json', runId: 'cli-hist01', paceMs: 0 };
  const result = await runHistoricalVerification(options, dependencies);
  assert.equal(result.exitCode, 0); assert.equal(result.report.planSha256, createHash('sha256').update(text).digest('hex')); assert.equal(loaded, 1);
  assert.equal(readFileSync(join(root, '.private/target.json'), 'utf8'), text); assert.equal(app.commands.length, 0);
  assert.doesNotMatch(readFileSync(join(root, options.output), 'utf8') + logs.join(''), /owner@example|private-owner-password|private-refresh|idToken/);
  await assert.rejects(runHistoricalVerification(options, dependencies), /not overwritten/); assert.equal(loaded, 1);
  const wrong = JSON.parse(readFileSync(join(root, 'wrangler.billing-v3-staging.jsonc'), 'utf8')); wrong.name = 'coliving-calculator';
  writeFileSync(join(root, 'wrangler.billing-v3-staging.jsonc'), JSON.stringify(wrong));
  await assert.rejects(runHistoricalVerification({ ...options, output: '.private/rejected.json' }, dependencies)); assert.equal(loaded, 1);
});
