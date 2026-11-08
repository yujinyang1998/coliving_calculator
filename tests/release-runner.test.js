import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { digest, executeRelease, readJson, saveNew } from '../tools/verification/release-runner.js';
import { withNativeCapture } from '../tools/verification/release-capture.js';

const versionA = '11111111-1111-4111-8111-111111111111';
const versionB = '22222222-2222-4222-8222-222222222222';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'release-runner-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const plan = { formatVersion: 1, profile: 'staging', writes: true };
  const planPath = join(root, '.private/plan.json'); mkdirSync(join(root, '.private')); saveNew(planPath, plan);
  const f = { root, plan, planPath, calls: [],
    source: { files: { 'source.js': digest('application source') }, inputs: { '.private/plan.json': digest(plan) },
      assets: { 'index.html': digest('built application') }, runtime: { node: '24.16.0', platform: 'win32', arch: 'x64' } },
    observation: { deploymentId: versionA, artifact: { scriptEtag: digest('deployed artifact'), runtimeBindingsSha256: digest('bindings') },
      stateSha256: digest('initial state'), revision: 10, configSha256: digest('configuration') },
  };
  f.provenance = () => ({ ...structuredClone(f.source), sha256: digest(f.source) });
  f.context = { observe: async () => structuredClone(f.observation) };
  f.stage = (id, options = {}) => ({ id, mutates: false, writesData: false, ...options, run: async execution => {
    f.calls.push(id);
    const output = join(execution.directory, 'evidence.json'); saveNew(output, { status: 'passed', id });
    await options.work?.(execution);
    return { exitCode: 0, report: { status: 'passed' }, outputs: [output] };
  } });
  f.run = (stages, options = {}) => executeRelease({ root, context: f.context, plan: f.plan, planPath, provenance: f.provenance,
    stages, log() {}, ...options });
  return f;
}

const attempts = result => readdirSync(result.directory).filter(name => /^attempt-\d{4}$/.test(name)).sort();

test('a completed release resumes without executing stages or rewriting its original checkpoints', async t => {
  const f = fixture(t);
  const stages = [f.stage('preflight'), f.stage('financial', { mutates: true, writesData: true, work: () => {
    f.observation.stateSha256 = digest('financial state'); f.observation.revision++;
  } }), f.stage('ui')];
  const first = await f.run(stages);
  assert.equal(first.exitCode, 0); assert.equal(first.report.status, 'passed');
  assert.deepEqual(f.calls, ['preflight', 'financial', 'ui']);
  const retained = ['run.json', ...attempts(first).flatMap(name => [`${name}/started.json`, `${name}/completed.json`, `${name}/evidence.json`])]
    .map(name => ({ name, bytes: readFileSync(join(first.directory, name)) }));
  const resumed = await f.run(stages, { resume: first.report.runId });
  assert.equal(resumed.exitCode, 0); assert(resumed.report.steps.every(step => step.reused === true));
  assert.deepEqual(f.calls, ['preflight', 'financial', 'ui']); assert.equal(attempts(resumed).length, 3);
  for (const file of retained) assert.equal(Buffer.compare(readFileSync(join(first.directory, file.name)), file.bytes), 0);
  assert.equal(readdirSync(first.directory).filter(name => name.startsWith('summary-')).length, 2);
  assert.equal(existsSync(join(f.root, '.private/verification/release-lock.json')), false);
});

test('source, private plan inputs and runtime each invalidate resume independently', async t => {
  for (const [name, change] of [
    ['source', f => { f.source.files['source.js'] = digest('changed source'); }],
    ['private inputs', f => { f.source.inputs['.private/plan.json'] = digest('changed private input'); }],
    ['runtime', f => { f.source.runtime.node = '24.17.0'; }],
  ]) await t.test(name, async t => {
    const f = fixture(t), stages = [f.stage('preflight')], result = await f.run(stages);
    change(f);
    await assert.rejects(f.run(stages, { resume: result.report.runId }), /source, runtime or plan inputs changed/i);
    assert.deepEqual(f.calls, ['preflight']);
    assert.equal(existsSync(join(f.root, '.private/verification/release-lock.json')), false);
  });
});

test('a different release plan, emitted asset, deployment, artifact, configuration or data cannot reuse a checkpoint', async t => {
  for (const [name, change] of [
    ['plan', f => { f.plan = { ...f.plan, writes: false }; }],
    ['assets', f => { f.source.assets['index.html'] = digest('changed compiled application'); }],
    ['deployment', f => { f.observation.deploymentId = versionB; }],
    ['artifact', f => { f.observation.artifact.scriptEtag = digest('different deployed bytes'); }],
    ['configuration', f => { f.observation.configSha256 = digest('different configuration'); }],
    ['data', f => { f.observation.stateSha256 = digest('changed data'); }],
  ]) await t.test(name, async t => {
    const f = fixture(t), stages = [f.stage('preflight')], result = await f.run(stages);
    change(f);
    await assert.rejects(f.run(stages, { resume: result.report.runId }), /changed/i);
    assert.deepEqual(f.calls, ['preflight']);
  });
});

test('retained evidence is verified before resuming and modified bytes never receive reuse credit', async t => {
  const f = fixture(t), stages = [f.stage('preflight')], result = await f.run(stages);
  writeFileSync(join(result.directory, 'attempt-0001/evidence.json'), JSON.stringify({ status: 'passed', forged: true }));
  await assert.rejects(f.run(stages, { resume: result.report.runId }), /Retained release evidence changed/);
  assert.deepEqual(f.calls, ['preflight']);
});

test('non-JSON process logs can be retained and hashed without treating them as JSON reports', async t => {
  const f = fixture(t);
  const stage = { id: 'preflight', run: async ({ directory }) => {
    const log = join(directory, 'process.log'); writeFileSync(log, 'a plain process log\n');
    return { exitCode: 0, report: { status: 'passed' }, outputs: [log] };
  } };
  const result = await f.run([stage]);
  assert.equal(result.report.status, 'passed');
  const checkpoint = readJson(join(result.directory, 'attempt-0001/completed.json'));
  assert.equal(checkpoint.outputs[0].sha256, digest(Buffer.from('a plain process log\n')));
  assert.equal((await f.run([stage], { resume: result.report.runId })).exitCode, 0);
});

test('failed and interrupted mutating steps are never automatically replayed', async t => {
  for (const interrupted of [false, true]) await t.test(interrupted ? 'missing completion record' : 'recorded failure', async t => {
    const f = fixture(t);
    const stages = [f.stage('preflight'), f.stage('financial', { mutates: true, writesData: true, work: () => {
      f.observation.stateSha256 = digest('possibly committed financial state'); throw Error('Lost response after a save');
    } })];
    const result = await f.run(stages); assert.equal(result.report.status, 'failed');
    if (interrupted) unlinkSync(join(result.directory, 'attempt-0002/completed.json'));
    await assert.rejects(f.run(stages, { resume: result.report.runId }), /interrupted write or upload.*automatic replay is refused/i);
    assert.deepEqual(f.calls, ['preflight', 'financial']);
    assert.equal(attempts(result).length, 2);
  });
});

test('an interrupted first read-only step does not establish a new baseline when staging has drifted', async t => {
  const f = fixture(t);
  const stage = f.stage('preflight', { work: () => { throw Error('Process interruption'); } });
  const result = await f.run([stage]);
  unlinkSync(join(result.directory, 'attempt-0001/completed.json'));
  f.observation.stateSha256 = digest('data changed after interruption');
  await assert.rejects(f.run([stage], { resume: result.report.runId }), /changed|baseline|inspect/i);
  assert.deepEqual(f.calls, ['preflight']);
});

test('read-only data drift fails its stage and prevents later steps', async t => {
  const f = fixture(t);
  const result = await f.run([f.stage('preflight', { work: () => { f.observation.stateSha256 = digest('unexpected save'); } }), f.stage('ui')]);
  assert.equal(result.exitCode, 1); assert.equal(result.report.status, 'failed');
  assert.deepEqual(f.calls, ['preflight']);
  assert.equal(readJson(join(result.directory, 'attempt-0001/completed.json')).status, 'failed');
  assert.equal(existsSync(join(result.directory, 'attempt-0001/evidence.json')), true);
});

test('deployment drift during a non-deployment phase fails without accepting the otherwise successful report', async t => {
  const f = fixture(t);
  const result = await f.run([f.stage('ui', { work: () => { f.observation.deploymentId = versionB; } })]);
  assert.equal(result.report.status, 'failed');
  assert.equal(readJson(join(result.directory, 'attempt-0001/completed.json')).status, 'failed');
});

test('failed read-only attempts remain recorded after a successful retry and cannot turn the run green', async t => {
  const f = fixture(t); let fail = true;
  const stage = f.stage('preflight', { work: () => { if (fail) throw Error('Read failed'); } });
  const first = await f.run([stage]); fail = false;
  const resumed = await f.run([stage], { resume: first.report.runId });
  assert.equal(resumed.report.previousFailures, 1); assert.equal(resumed.report.status, 'failed');
  assert.equal(readJson(join(first.directory, 'attempt-0001/completed.json')).status, 'failed');
  assert.equal(readJson(join(first.directory, 'attempt-0002/completed.json')).status, 'passed');
});

test('a running coordinator excludes another coordinator and releases its lock at completion', async t => {
  const f = fixture(t); let started, release;
  const entered = new Promise(resolve => { started = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const running = f.run([f.stage('preflight', { work: async () => { started(); await gate; } })]);
  try {
    await entered;
    await assert.rejects(f.run([f.stage('ui')]), /Another release coordinator is running/);
  } finally { release(); }
  assert.equal((await running).report.status, 'passed');
  assert.equal(existsSync(join(f.root, '.private/verification/release-lock.json')), false);
});

test('a hung stage stops at its frozen budget and cannot start a later stage or replay writes', async t => {
  const f = fixture(t); let release, timer;
  const gate = new Promise(resolve => { release = resolve; });
  const budget = { phase: 'financial', workMs: 20, cleanupMs: 15000, timeoutMs: 15020 };
  const stages = [f.stage('financial', { mutates: true, writesData: true, budget, work: () => gate }), f.stage('later')];
  const running = f.run(stages, { cleanupTimeoutMs: 20 });
  const testDeadline = new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Stage exceeded test watchdog')), 200); });
  try {
    const result = await Promise.race([running, testDeadline]);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(f.calls, ['financial']);
    const checkpoint = readJson(join(result.directory, 'attempt-0001/completed.json'));
    assert.equal(checkpoint.status, 'failed');
    assert.equal(checkpoint.budget.workMs, 20);
    assert.equal(checkpoint.evidenceFinalized, false);
    assert.deepEqual(checkpoint.outputs, [], 'unfinished writers never receive a reusable evidence hash');
    await assert.rejects(f.run(stages, { resume: result.report.runId }), /automatic replay is refused/i);
  } finally { clearTimeout(timer); release(); await running.catch(() => {}); }
});

test('planned period growth is rejected before a deployment or financial stage can start', async t => {
  const f = fixture(t); f.context.getWorkload = () => ({ periods: 99 });
  await assert.rejects(f.run([f.stage('deploy', { mutates: true }), f.stage('financial', { mutates: true })]), /capacity for its remaining labelled test periods/i);
  assert.deepEqual(f.calls, []);
  assert.equal(existsSync(join(f.root, '.private/verification/release-lock.json')), false);
});

test('a release that already created its labelled periods resumes at capacity without extra writes', async t => {
  const f = fixture(t); let periods = 98, failUi = true;
  f.context.getWorkload = () => ({ periods });
  const stages = [f.stage('financial', { mutates: true, writesData: true, work: () => {
    periods += 2; f.observation.stateSha256 = digest('state with two labelled periods');
  } }), f.stage('ui', { work: () => { if (failUi) throw Error('Read-only UI failure'); } })];
  const first = await f.run(stages);
  assert.equal(first.report.status, 'failed'); assert.equal(periods, 100);
  const financialBytes = readFileSync(join(first.directory, 'attempt-0001/completed.json'));
  failUi = false;
  const resumed = await f.run(stages, { resume: first.report.runId });
  assert.equal(resumed.report.status, 'failed', 'the original failure remains in the append-only report');
  assert.deepEqual(f.calls, ['financial', 'ui', 'ui']); assert.equal(periods, 100);
  assert.equal(resumed.report.steps[0].reused, true);
  assert.equal(Buffer.compare(readFileSync(join(first.directory, 'attempt-0001/completed.json')), financialBytes), 0);
  const final = await f.run(stages, { resume: first.report.runId });
  assert(final.report.steps.every(step => step.reused));
  assert.deepEqual(f.calls, ['financial', 'ui', 'ui']); assert.equal(periods, 100);
  assert(final.report.budget.workMs < resumed.report.budget.workMs, 'a completed no-op resume budgets no stage again');
});

test('a timed-out collector cannot leave mutable files with acceptance hashes', async t => {
  const f = fixture(t); let release, collectorTask;
  const gate = new Promise(resolve => { release = resolve; });
  const stage = f.stage('ui', { work: ({ directory }) => withNativeCapture({
    context: { root: f.root, env: {} }, output: join(directory, 'native.json'), work: async () => {}, log() {},
  }, { attachMs: 0, settleMs: 0, cleanupMs: 20, capture: async ({ output }) => {
    saveNew(output, { status: 'collecting' });
    collectorTask = gate.then(() => writeFileSync(output, JSON.stringify({ status: 'late finalization' })));
    await collectorTask; return { exitCode: 0 };
  } }) });
  try {
    const result = await f.run([stage, f.stage('later')], { cleanupTimeoutMs: 20 });
    const checkpoint = readJson(join(result.directory, 'attempt-0001/completed.json'));
    assert.equal(result.exitCode, 1); assert.deepEqual(f.calls, ['ui']);
    assert.equal(checkpoint.evidenceFinalized, false);
    assert.deepEqual(checkpoint.outputs, [], 'an exited wrapper does not prove that its collector finished writing');
    release(); await collectorTask;
    assert.deepEqual(readJson(join(result.directory, 'attempt-0001/completed.json')).outputs, []);
  } finally { release(); await collectorTask; }
});

test('a child exit without proved writer finalization cannot pass or receive evidence hashes', async t => {
  const f = fixture(t);
  const stage = { id: 'deploy', mutates: true, async run({ directory }) {
    saveNew(join(directory, 'child.json'), { status: 'passed' });
    return { exitCode: 0, evidenceFinalized: false };
  } };
  const result = await f.run([stage, f.stage('later')]);
  const checkpoint = readJson(join(result.directory, 'attempt-0001/completed.json'));
  assert.equal(result.exitCode, 1); assert.equal(checkpoint.evidenceFinalized, false);
  assert.deepEqual(checkpoint.outputs, []); assert.deepEqual(f.calls, []);
  await assert.rejects(f.run([stage], { resume: result.report.runId }), /automatic replay is refused/i);
});
