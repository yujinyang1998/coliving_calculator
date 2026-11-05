import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCapacityArguments, runCapacity } from '../tools/verification/release-capacity.js';

const sourceRoot = fileURLToPath(new URL('../', import.meta.url));
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'coliving-release-capacity-')); mkdirSync(join(root, '.private'));
  t.after(() => { assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep + 'coliving-release-capacity-')); rmSync(root, { recursive: true, force: true }); });
  const plan = { formatVersion: 1, ...Object.fromEntries(['cpu', 'cohorts', 'accountUsage', 'fixedScripts', 'platformUsage'].map(key => [key, `.private/${key}.json`])) };
  for (const [key, file] of Object.entries(plan)) if (key !== 'formatVersion') writeFileSync(join(root, file), JSON.stringify({ fixture: key, original: 'private-synthetic-value' }));
  const planPath = join(root, '.private/plan.json'); writeFileSync(planPath, JSON.stringify(plan));
  return { root, plan, planPath, originals: Object.fromEntries(Object.values(plan).filter(value => typeof value === 'string').map(file => [file, readFileSync(join(root, file), 'utf8')])) };
}

test('capacity CLI requires the documented private plan option only', () => {
  assert.deepEqual(parseCapacityArguments([]), { plan: '.private/verification/capacity-plan.json' });
  assert.deepEqual(parseCapacityArguments(['--plan', '.private/custom.json']), { plan: '.private/custom.json' });
  assert.deepEqual(parseCapacityArguments(['--help']), { help: true });
  for (const args of [['--plan'], ['--collect'], ['--production'], ['--plan', '--help'], ['--plan', 'one', '--plan', 'two'], ['--help', 'extra']]) assert.throws(() => parseCapacityArguments(args));
});

test('capacity assessment passes exact declared inputs to existing verifiers and preserves original files', t => {
  const f = fixture(t), calls = [], logs = [];
  const result = runCapacity({ plan: f.planPath }, { root: f.root, log: line => logs.push(line),
    cpu: ({ path }) => { calls.push(['cpu', path]); assert.equal(path, join(f.root, f.plan.cpu)); return { report: { status: 'passed' }, exitCode: 0 }; },
    development: args => { calls.push(['development', ...args]); assert.deepEqual(args, ['cpu', 'cohorts', 'accountUsage', 'fixedScripts'].map(key => join(f.root, f.plan[key]))); return { report: { status: 'passed', synthetic: 'measured' }, exitCode: 0 }; },
    platform: args => { calls.push(['platform', ...args]); assert.equal(args[0], join(f.root, f.plan.cpu)); assert.equal(args[2], join(f.root, f.plan.platformUsage));
      assert.deepEqual(JSON.parse(readFileSync(args[1], 'utf8')), { status: 'passed', synthetic: 'measured' }); return { report: { status: 'passed' }, exitCode: 0 }; } });
  assert.equal(result.exitCode, 0); assert.equal(result.report.status, 'passed'); assert.deepEqual(calls.map(call => call[0]), ['cpu', 'development', 'platform']);
  assert.deepEqual(readdirSync(result.directory).sort(), ['development-report.json', 'native-report.json', 'platform-report.json', 'summary.json']);
  assert.deepEqual(Object.keys(result.report.inputs).sort(), ['accountUsage', 'cohorts', 'cpu', 'fixedScripts', 'platformUsage']);
  assert.ok(Object.values(result.report.inputs).every(value => /^[a-f\d]{64}$/.test(value.sha256)));
  for (const [path, text] of Object.entries(f.originals)) assert.equal(readFileSync(join(f.root, path), 'utf8'), text);
  assert.doesNotMatch(JSON.stringify(result.report) + logs.join(''), /private-synthetic-value/);
});

test('missing evidence stays pending and failed or missed CPU requirements take precedence', t => {
  const f = fixture(t);
  for (const [statuses, expected, exitCode] of [[['passed', 'passed', 'pending'], 'pending', 2], [['pending', 'pending', 'pending'], 'pending', 2],
    [['passed', 'failed', 'pending'], 'failed', 1], [['target-missed', 'passed', 'passed'], 'failed', 1], [['passed', 'passed', 'passed'], 'passed', 0]]) {
    const adapter = status => () => ({ report: { status }, exitCode: status === 'passed' ? 0 : status === 'pending' ? 2 : 1 });
    const result = runCapacity({ plan: f.planPath }, { root: f.root, log() {}, cpu: adapter(statuses[0]), development: adapter(statuses[1]), platform: adapter(statuses[2]) });
    assert.equal(result.report.status, expected); assert.equal(result.exitCode, exitCode);
  }
});

test('each capacity attempt creates new outputs without overwriting earlier evidence', t => {
  const f = fixture(t), adapter = () => ({ report: { status: 'pending' }, exitCode: 2 });
  const options = { root: f.root, log() {}, cpu: adapter, development: adapter, platform: adapter };
  const first = runCapacity({ plan: f.planPath }, options), saved = readFileSync(join(first.directory, 'summary.json'), 'utf8');
  const second = runCapacity({ plan: f.planPath }, options);
  assert.notEqual(first.directory, second.directory); assert.equal(readFileSync(join(first.directory, 'summary.json'), 'utf8'), saved);
});

test('changing an input while reports are produced cannot save a passing summary', t => {
  const f = fixture(t), passed = () => ({ report: { status: 'passed' }, exitCode: 0 });
  assert.throws(() => runCapacity({ plan: f.planPath }, { root: f.root, log() {}, cpu: passed, development: passed,
    platform: () => { writeFileSync(join(f.root, f.plan.cpu), '{}'); return passed(); } }), /changed during assessment/);
});

test('unknown keys, escaped paths and missing inputs stop before any verifier starts', t => {
  const f = fixture(t), unavailable = () => assert.fail('Invalid plans cannot start a verifier.');
  for (const mutate of [value => { value.extra = 'arbitrary'; }, value => { value.formatVersion = 2; }, value => { value.cpu = '../outside.json'; },
    value => { value.cohorts = '.private/missing.json'; }, value => delete value.platformUsage]) {
    const changed = structuredClone(f.plan); mutate(changed); writeFileSync(f.planPath, JSON.stringify(changed));
    assert.throws(() => runCapacity({ plan: f.planPath }, { root: f.root, cpu: unavailable, development: unavailable, platform: unavailable }));
  }
});

test('capacity --help runs offline without loading a private plan', () => {
  const result = spawnSync(process.execPath, [resolve(sourceRoot, 'tools/verification/release-capacity.js'), '--help'], { cwd: sourceRoot, encoding: 'utf8', windowsHide: true, timeout: 10000 });
  assert.equal(result.status, 0, result.stderr); assert.match(result.stdout, /verify:capacity/); assert.match(result.stdout, /Offline assessment/); assert.equal(result.stderr, '');
});
