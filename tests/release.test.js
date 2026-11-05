import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseReleaseArguments, readReleasePlan, runRelease, stagingStages, assessNative } from '../tools/verification/release.js';
import { schemaHash } from '../tools/migration/billing-v3-maintenance.js';

const sourceRoot = fileURLToPath(new URL('../', import.meta.url));
const uuid = n => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;
const artifact = { scriptEtag: 'a'.repeat(64), runtimeBindingsSha256: 'b'.repeat(64) };
const observation = { deploymentId: uuid(1), artifact, stateSha256: 'c'.repeat(64) };
const historicalTarget = { formatVersion: 1, kind: 'current-v3-historical-cohort-target', householdId: 'synthetic-household', settlementId: 'synthetic-settlement',
  periodId: 'synthetic-period', runId: 'synthetic-copy', settlementSha256: 'd'.repeat(64), sourceMarkersSha256: 'e'.repeat(64), invoiceIds: ['synthetic-invoice'], billIds: ['synthetic-bill'] };
const plan = { formatVersion: 1, allowStagingWrites: true, allowStagingDeployments: true, historicalTarget: '.private/historical.json', testPaidOn: '2026-10-29' };
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'coliving-release-cli-')); mkdirSync(join(root, '.private'));
  t.after(() => { assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep + 'coliving-release-cli-')); rmSync(root, { recursive: true, force: true }); });
  const planPath = join(root, '.private', 'plan.json'); writeFileSync(planPath, JSON.stringify(plan));
  writeFileSync(join(root, '.private', 'historical.json'), JSON.stringify(historicalTarget));
  return { root, planPath, context: { root, env: { COLIVING_FIREBASE_CONFIG: join(root, '.private', 'firebase.json') }, observe: async () => observation } };
}
const save = (path, value) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, JSON.stringify(value)); };

test('release CLI accepts only documented options and keeps local checks separate from resume', () => {
  assert.deepEqual(parseReleaseArguments([]), { plan: '.private/verification/release-plan.json' });
  assert.deepEqual(parseReleaseArguments(['--plan', '.private/once.json', '--check']), { plan: '.private/once.json', check: true });
  assert.deepEqual(parseReleaseArguments(['--resume', 'retained-run']), { plan: '.private/verification/release-plan.json', resume: 'retained-run' });
  assert.deepEqual(parseReleaseArguments(['--help']), { help: true });
  for (const args of [['--production'], ['--skip-tests'], ['--smoke'], ['--plan'], ['--resume'], ['--check', '--resume', 'one'],
    ['--check', '--check'], ['--plan', 'one', '--plan', 'two'], ['--help', '--check'], ['arbitrary']]) assert.throws(() => parseReleaseArguments(args));
});

test('release plans require explicit staging permissions, a private target and a valid calendar date', t => {
  const f = fixture(t); assert.deepEqual(readReleasePlan(f.root, f.planPath).plan, plan);
  for (const mutate of [value => delete value.allowStagingWrites, value => { value.allowStagingWrites = false; },
    value => delete value.allowStagingDeployments, value => { value.allowStagingDeployments = 'true'; },
    value => { value.production = true; }, value => { value.testPaidOn = '2026-02-30'; }, value => { value.testPaidOn = '2026-2-9'; },
    value => { value.historicalTarget = '../outside.json'; }, value => { value.historicalTarget = '.private/missing.json'; }]) {
    const changed = structuredClone(plan); mutate(changed); writeFileSync(f.planPath, JSON.stringify(changed)); assert.throws(() => readReleasePlan(f.root, f.planPath));
  }
  assert.throws(() => readReleasePlan(f.root, '../outside.json'));
});

test('--check performs only local prerequisite validation, with no observation or stage creation', async t => {
  const f = fixture(t), calls = [], logs = [];
  const result = await runRelease({ plan: f.planPath, check: true }, { root: f.root, env: {}, log: line => logs.push(line),
    contextFactory: async ({ root, env }) => { calls.push('context'); assert.equal(root, f.root); assert.deepEqual(env, {}); return { ...f.context, observe() { throw Error('Cloud observation must not run.'); } }; },
    makeStages() { throw Error('No stage may be constructed during a local check.'); },
    provenance: (root, paths) => { calls.push('local-inputs'); assert.equal(root, f.root); assert.ok(paths.includes(f.planPath)); return { sha256: 'synthetic' }; } });
  assert.equal(result.exitCode, 0); assert.deepEqual(calls, ['context', 'local-inputs']);
  assert.equal(existsSync(join(f.root, '.private/verification/releases')), false); assert.match(logs.join(''), /No authentication, cloud reads/);
});

test('invalid plans are rejected before credentials, cloud context or execution are requested', async t => {
  const f = fixture(t); writeFileSync(f.planPath, JSON.stringify({ ...plan, allowStagingWrites: false }));
  let contextCalls = 0;
  await assert.rejects(runRelease({ plan: f.planPath, check: true }, { root: f.root, contextFactory() { contextCalls++; return f.context; }, provenance: () => ({ sha256: 'unused' }) }));
  assert.equal(contextCalls, 0);
});

test('a malformed historical target fails locally before credentials or staging work are requested', async t => {
  const f = fixture(t);
  for (const value of [{}, { ...historicalTarget, kind: 'production' }, { ...historicalTarget, settlementSha256: 'invalid' },
    { ...historicalTarget, billIds: [] }, { ...historicalTarget, invoiceIds: ['duplicate', 'duplicate'] }]) {
    writeFileSync(join(f.root, '.private/historical.json'), JSON.stringify(value));
    let contextCalls = 0;
    await assert.rejects(runRelease({ plan: f.planPath, check: true }, { root: f.root, contextFactory() { contextCalls++; return f.context; }, provenance: () => ({ sha256: 'unused' }), log() {} }));
    assert.equal(contextCalls, 0);
  }
});

test('the staging graph retains every gate and runs one guarded staging deployment', async t => {
  const f = fixture(t), calls = [], captures = [], coldCalls = [];
  const stages = stagingStages(f.context, plan, { log() {},
    child: async (context, args, output, signal) => { calls.push({ context, args, output, signal }); const at = args.indexOf('--output'); if (at >= 0) save(args[at + 1], { status: 'passed' }); return { exitCode: 0 }; },
    capture: async options => { captures.push(options); return { result: await options.work(options.signal), outputs: [] }; },
    cold: async (...args) => { coldCalls.push(args); return { exitCode: 0, report: { status: 'passed' }, finalObservation: observation }; } });
  assert.deepEqual(stages.map(stage => stage.id), ['deploy', 'auth', 'historical-preflight', 'financial', 'historical', 'recovery', 'ui', 'performance', 'cold', 'native']);
  assert.equal(stages.find(stage => stage.id === 'financial').writesData, true); assert.equal(stages.find(stage => stage.id === 'historical').writesData, true);
  for (const name of ['deploy', 'auth', 'historical-preflight', 'financial', 'historical', 'ui', 'performance', 'cold']) {
    const directory = join(f.root, '.private', name); mkdirSync(directory); const assertUnchanged = () => {};
    const result = await stages.find(stage => stage.id === name).run({ directory, observation, runId: 'synthetic-run-1234567890', assertUnchanged });
    assert.equal(result.exitCode, 0);
  }
  assert.deepEqual(calls[0].args, [resolve(f.root, 'tools/deploy.js'), '--staging']);
  assert.equal(calls.filter(call => call.args.includes(resolve(f.root, 'tools/deploy.js'))).length, 1);
  assert.ok(calls.every(call => !call.args.includes('--production') && !call.args.includes('--smoke')));
  const invocation = script => calls.find(call => call.args.includes(resolve(f.root, script)));
  const financial = calls.find(call => call.args.includes('--writes') && call.args.includes(resolve(f.root, 'tools/verification/billing-v3-hosted.js')));
  assert.ok(financial.args.includes('--run-id')); assert.ok(financial.args[financial.args.indexOf('--run-id') + 1].length <= 20);
  const historicalPreflight = invocation('tools/verification/billing-v3-historical-hosted.js');
  assert.equal(historicalPreflight.args.includes('--writes'), false);
  assert.equal(historicalPreflight.args[historicalPreflight.args.indexOf('--target') + 1], resolve(f.root, plan.historicalTarget));
  const historical = calls.find(call => call.args.includes('--writes') && call.args.includes(resolve(f.root, 'tools/verification/billing-v3-historical-hosted.js')));
  assert.equal(historical.args[historical.args.indexOf('--target') + 1], resolve(f.root, plan.historicalTarget));
  assert.equal(historical.args[historical.args.indexOf('--test-paid-on') + 1], plan.testPaidOn);
  const performance = invocation('tests/e2e/performance-pass-hosted.mjs');
  assert.equal(performance.args[performance.args.indexOf('--deployment') + 1], observation.deploymentId);
  assert.equal(performance.args[performance.args.indexOf('--variant') + 1], 'candidate');
  assert.equal(captures.length, 6); assert.ok(captures.every(call => call.output.endsWith('native.json')));
  assert.equal(coldCalls.length, 1); assert.equal(coldCalls[0][0].expected, observation); assert.equal(coldCalls[0][1].withCapture instanceof Function, true);
});

test('recovery only passes when restored raw rows, model, schema, revision and backup checksums all match', async t => {
  for (const drift of [null, 'backupChecksum', 'rowsChecksum', 'schemaChecksum', 'revision', 'exactRows', 'engine']) {
    const f = fixture(t), directory = join(f.root, '.private/recovery'); mkdirSync(directory);
    const backup = { integrity: { payload: 'a'.repeat(64), rows: 'b'.repeat(64) }, revision: 7,
      schema: [{ type: 'table', name: 'synthetic', tbl_name: 'synthetic', sql: 'CREATE TABLE synthetic(id TEXT)' }] };
    const proof = { engine: 'native-local-d1', restored: true, exactRows: true, exactModel: true, revision: 7,
      backupChecksum: backup.integrity.payload, rowsChecksum: backup.integrity.rows, schemaChecksum: schemaHash(backup.schema) };
    if (drift) proof[drift] = 'changed';
    let children = 0, collected = 0;
    const stage = stagingStages(f.context, plan, { capture: async ({ work, artifacts, output }) => {
      collected++; assert.equal(children, 0); assert.equal(output, join(directory, 'native.json'));
      assert.deepEqual(JSON.parse(readFileSync(artifacts, 'utf8')), { [observation.deploymentId]: observation.artifact });
      const result = await work(); assert.equal(children, 1, 'only the remote backup is inside native collection'); return { result, outputs: [] };
    }, child: async (context, args) => {
      children++; const captureIndex = args.findIndex(value => value.endsWith('capture-current-v3.js'));
      if (captureIndex >= 0) {
        assert.equal(args[0], '--import'); assert.equal(args[captureIndex + 1], 'v3-staging');
        assert.equal(context.env.CAPACITY_NETWORK_EVENTS_FILE, join(directory, 'network.jsonl'));
        save(join(args[captureIndex + 2], 'backup.json'), backup);
      } else { assert.equal(args[1], 'drill'); save(args[3], proof); } return { exitCode: 0 };
    } }).find(stage => stage.id === 'recovery');
    const result = await stage.run({ directory, observation }); assert.equal(collected, 1); assert.equal(children, 2); assert.equal(result.exitCode, drift ? 1 : 0, drift || 'matching proof');
    assert.equal(JSON.parse(readFileSync(join(directory, 'recovery.json'), 'utf8')).status, drift ? 'failed' : 'passed');
  }
});

const pair = (traceId, extra = {}) => ['gateway', 'object'].map(kind => ({ id: `${kind}-${traceId}`, kind, phase: 'warm', activationId: uuid(kind === 'gateway' ? 20 : 21),
  deploymentId: observation.deploymentId, traceId, path: '/api/v3/commands', action: 'createInvoice', status: 200, cpuTime: 1, wallTime: 20, outcome: 'ok', ...extra }));
function writeNative(directory, events) {
  save(join(directory, 'artifacts.json'), { [observation.deploymentId]: observation.artifact });
  save(join(directory, 'native.json'), { formatVersion: 1, source: 'cloudflare-native', environment: 'staging', worker: 'coliving-calculator-v3-staging',
    deploymentId: observation.deploymentId, deploymentIds: [observation.deploymentId], events, capture: { invocationRecords: events.length } });
}

test('native assessment annotates only exact intentional rejections from passed genuine reports', t => {
  const f = fixture(t), directory = join(f.root, '.private/native'); mkdirSync(directory); const traceId = uuid(10);
  writeNative(directory, pair(traceId, { status: 403 }));
  const report = { formatVersion: 1, kind: 'billing-v3-genuine-auth-api', status: 'passed', requests: [{ traceId, path: '/api/v3/commands', action: 'createInvoice', status: 403, expectedStatus: 403 }] };
  save(join(directory, 'auth.json'), report);
  const accepted = assessNative([directory], observation, { root: f.root }); assert.ok(accepted.merged.events.every(event => event.status === 403 && event.expectedStatus === 403));
  assert.equal(accepted.merged.merge.expectedRejections.length, 1); assert.equal(accepted.merged.clientCancellations, undefined);
  save(join(directory, 'auth.json'), { ...report, status: 'failed' });
  const failed = assessNative([directory], observation, { root: f.root }); assert.ok(failed.merged.events.every(event => event.expectedStatus === null)); assert.equal(failed.report.status, 'failed');
});

test('a successful lost-response test receives no cancellation annotation unless native gateway evidence is canceled', t => {
  const f = fixture(t), directory = join(f.root, '.private/native'); mkdirSync(directory); const traceId = uuid(11);
  writeNative(directory, pair(traceId));
  save(join(directory, 'financial.json'), { kind: 'billing-v3-genuine-auth-api', status: 'passed', requests: [
    { traceId, phase: 'lost-success-response', path: '/api/v3/commands', action: 'createInvoice', status: 200, expectedStatus: 200 }] });
  const result = assessNative([directory], observation, { root: f.root }); assert.equal(result.merged.clientCancellations, undefined); assert.equal(result.merged.events.length, 2);
});

test('native canceled outcome remains retained and needs the exact passed retry proof', t => {
  const f = fixture(t), directory = join(f.root, '.private/native'); mkdirSync(directory); const traceId = uuid(12), events = pair(traceId); events[0].outcome = 'canceled'; writeNative(directory, events);
  const requests = ['lost-success-response', 'exact-retry-after-lost-response', 'duplicate-retry'].map((phase, index) => ({ traceId: uuid(12 + index), phase,
    method: 'POST', path: '/api/v3/commands', action: 'createInvoice', status: 200, expectedStatus: 200,
    startedAt: `2026-10-29T01:00:0${index + 1}.000Z`, endedAt: `2026-10-29T01:00:0${index + 2}.000Z` }));
  save(join(directory, 'financial.json'), { formatVersion: 1, kind: 'billing-v3-genuine-auth-api', environment: 'staging', mode: 'writes', status: 'passed',
    startedAt: '2026-10-29T01:00:00.000Z', endedAt: '2026-10-29T01:00:05.000Z', counts: { requests: 3, checks: 2, passedChecks: 2 },
    checks: [{ id: 'independent-firebase-identities', passed: true }, { id: 'lost-response-no-duplicate', passed: true }], requests });
  const result = assessNative([directory], observation, { root: f.root }); assert.equal(result.merged.events[0].outcome, 'canceled'); assert.equal(result.merged.clientCancellations.length, 1);
  assert.equal(result.report.measurements.gateway.warmWrites.count, 0);
});

test('release --help is an offline CLI entry point', () => {
  const result = spawnSync(process.execPath, [resolve(sourceRoot, 'tools/verification/release.js'), '--help'], { cwd: sourceRoot, encoding: 'utf8', windowsHide: true, timeout: 10000 });
  assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /verify:staging/); assert.match(result.stdout, /--check/); assert.equal(result.stderr, '');
});
