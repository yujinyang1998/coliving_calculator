import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, cpSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSetupArguments, checkDependencyInstall, runSetup, resolveSetupImportPath } from '../tools/setup.js';
import { readSetupTargets } from '../tools/setup-cloud.js';
import { readSetupEnv } from '../tools/setup-files.js';

const sourceRoot = fileURLToPath(new URL('../', import.meta.url));
const save = (file, value) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)); };
const firebase = target => ({ projectId: target.projectId, appId: '1:123:web:abcdef', apiKey: 'synthetic_firebase_key_123456', authDomain: target.projectId + '.firebaseapp.com', appOrigin: target.origin });
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'coliving-setup-'));
  t.after(() => { assert.ok(resolve(root).startsWith(resolve(tmpdir()) + sep + 'coliving-setup-')); rmSync(root, { recursive: true, force: true }); });
  for (const name of ['wrangler.billing-v3-staging.jsonc', 'wrangler.billing-v3-production.jsonc']) save(join(root, name), readFileSync(join(sourceRoot, name), 'utf8'));
  for (const directory of [root, join(root, 'apps/client')]) installFixture(directory);
  return root;
}
function installFixture(directory) {
  const dependencies = directory.endsWith('client') ? { '@dcloudio/vite-plugin-uni': '3.0.0' } : { wrangler: '4.149.0', 'firebase-tools': '15.35.0', playwright: '1.64.1' };
  const packages = { '': { devDependencies: dependencies } };
  for (const [name, version] of Object.entries(dependencies)) {
    packages['node_modules/' + name] = { version };
    save(join(directory, 'node_modules', name, 'package.json'), { name, version });
    const entries = { wrangler: 'bin/wrangler.js', 'firebase-tools': 'lib/bin/firebase.js', playwright: 'cli.js', '@dcloudio/vite-plugin-uni': 'bin/uni.js' };
    save(join(directory, 'node_modules', name, entries[name]), '// synthetic command');
  }
  save(join(directory, 'package.json'), { private: true, devDependencies: dependencies });
  save(join(directory, 'package-lock.json'), { lockfileVersion: 3, packages });
}
function snapshot(directory, prefix = '') {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? snapshot(join(directory, entry.name), prefix + entry.name + '/') : [[prefix + entry.name, readFileSync(join(directory, entry.name), 'utf8')]]);
}
function harness(root, overrides = {}) {
  const output = [], calls = [];
  const prompts = { ask: async () => '', password: async () => 'synthetic-password', choose: async (_label, choices) => choices[0].value, confirm: async () => false };
  return { output, calls, options: { root, env: {}, nodeVersion: '24.16.0', log: value => output.push(value), prompts,
    run: async (kind, args, options) => { calls.push({ kind, args, options }); if (kind === 'npm') installFixture(options.cwd); return { status: 0, stdout: JSON.stringify({ token: 'synthetic-operator-token' }) }; },
    resolveBrowser: () => ({ moduleDir: join(root, 'node_modules/playwright'), executablePath: join(root, 'chromium.exe') }),
    launchBrowser: async () => {},
    verifyCloudflare: async () => {}, discoverFirebase: async target => firebase(target),
    verifyAccount: async (target, _config, credential, options) => ({ actor: options.expectedRole, role: options.expectedRole, householdId: target.environment, subject: credential.email }),
    ...overrides } };
}

test('setup accepts only the documented mutually exclusive options', () => {
  assert.deepEqual(parseSetupArguments([]), {});
  assert.deepEqual(parseSetupArguments(['--check']), { check: true });
  assert.deepEqual(parseSetupArguments(['--help']), { help: true });
  for (const args of [['--check', '--check'], ['--check', '--help'], ['--production'], ['--reset'], ['anything']]) assert.throws(() => parseSetupArguments(args));
});

test('dependency checks use local manifests and installed versions without invoking npm', t => {
  const root = fixture(t);
  assert.equal(checkDependencyInstall(root).ready, true);
  save(join(root, 'node_modules/playwright/package.json'), { version: '0.0.1' });
  assert.equal(checkDependencyInstall(root).ready, false);
});

test('--check reports missing configuration without prompting, network, installation or file changes', async t => {
  const root = fixture(t), before = snapshot(root);
  const forbidden = () => { throw Error('A local check must not execute this boundary.'); };
  const h = harness(root, { run: forbidden, prompts: new Proxy({}, { get: () => forbidden }), launchBrowser: forbidden,
    verifyCloudflare: forbidden, discoverFirebase: forbidden, verifyAccount: forbidden });
  const result = await runSetup({ check: true }, h.options);
  assert.equal(result.exitCode, 1);
  assert.match(h.output.join('\n'), /local.only|local only/i);
  assert.match(h.output.join('\n'), /not checked/i);
  assert.deepEqual(snapshot(root), before);
});

test('an unsupported Node version stops before any setup side effect', async t => {
  const root = fixture(t), before = snapshot(root), h = harness(root, { nodeVersion: '22.0.0', run: () => { throw Error('must not run'); } });
  const result = await runSetup({}, h.options);
  assert.equal(result.exitCode, 1);
  assert.match(h.output.join(' '), /Node.js 24/);
  assert.deepEqual(snapshot(root), before);
});

test('configuration import accepts home-relative and quoted paths without shell expansion', t => {
  const root = fixture(t), home = join(root, 'home folder');
  assert.equal(resolveSetupImportPath('~/Downloads/firebase.json', { root, home }), join(home, 'Downloads/firebase.json'));
  assert.equal(resolveSetupImportPath('"~/Downloads/firebase config.json"', { root, home }), join(home, 'Downloads/firebase config.json'));
  const absolute = join(root, 'folder with spaces', 'firebase.json');
  assert.equal(resolveSetupImportPath("'" + absolute + "'", { root, home }), absolute);
  assert.equal(resolveSetupImportPath('$(echo literal).json', { root, home }), join(root, '$(echo literal).json'));
});

test('macOS browser requirements fail early without installing or changing configuration', async t => {
  const root = fixture(t), before = snapshot(root), h = harness(root, { platform: 'darwin', systemRelease: '22.6.0', architecture: 'arm64',
    run: () => { throw Error('No installation expected'); } });
  const result = await runSetup({}, h.options);
  assert.equal(result.exitCode, 1);
  assert.match(h.output.join(' '), /macOS 14/);
  assert.deepEqual(snapshot(root), before);
});

test('the host prerequisite gate accepts both supported Mac architectures', async t => {
  for (const architecture of ['arm64', 'x64']) {
    const root = fixture(t), h = harness(root, { platform: 'darwin', systemRelease: '23.6.0', architecture });
    completeLocal(root);
    assert.equal((await runSetup({ check: true }, h.options)).exitCode, 0);
  }
});

function savedAccounts(root) {
  const entries = { COLIVING_STAGING_OWNER_EMAIL: 'owner@example.invalid', COLIVING_STAGING_OWNER_PASSWORD: 'synthetic-owner',
    COLIVING_STAGING_RESIDENT_EMAIL: 'resident@example.invalid', COLIVING_STAGING_RESIDENT_PASSWORD: 'synthetic-resident',
    COLIVING_PRODUCTION_OWNER_EMAIL: 'production@example.invalid', COLIVING_PRODUCTION_OWNER_PASSWORD: 'synthetic-production' };
  save(join(root, '.env'), '# Keep this unrelated setting\nUNCHANGED=" keep # = "\n' + Object.entries(entries).map(([key, value]) => key + '=' + value).join('\n') + '\n');
  return entries;
}
function completeLocal(root) {
  for (const target of readSetupTargets(root)) save(join(root, '.private/firebase', 'firebase-' + target.environment + '.json'), firebase(target));
  save(join(root, 'chromium.exe'), 'synthetic browser');
  return savedAccounts(root);
}
function guidedPrompts(emails) {
  return { ask: async () => emails.shift() || '', password: async () => 'synthetic-#=$-密码-password',
    confirm: async () => true, choose: async (_label, choices) => choices[0].value };
}

test('--check accepts present local prerequisites without claiming cloud or sign-in verification', async t => {
  const root = fixture(t); completeLocal(root); const before = snapshot(root), h = harness(root);
  h.options.run = () => { throw Error('No child may run'); };
  const result = await runSetup({ check: true }, h.options);
  assert.equal(result.exitCode, 0);
  assert.equal(result.checks['Cloudflare access'], 'not checked (local-only)');
  assert.match(result.checks['Staging owner login'], /sign-in not checked/);
  assert.deepEqual(snapshot(root), before);
  assert.match(h.output.join('\n'), /release plan is missing/);
});

test('--check rejects a parsed existing Firebase file whose project is wrong', async t => {
  const root = fixture(t); completeLocal(root);
  const wrong = { ...firebase(readSetupTargets(root)[0]), projectId: 'wrong-project' };
  save(join(root, '.private/firebase/firebase-staging.json'), wrong);
  const before = snapshot(root), h = harness(root), result = await runSetup({ check: true }, h.options);
  assert.equal(result.exitCode, 1);
  assert.equal(result.checks['staging Firebase configuration'], 'missing or invalid');
  assert.deepEqual(snapshot(root), before);
});

test('local checks reject staging logins using the same email', async t => {
  const root = fixture(t); completeLocal(root);
  const envPath = join(root, '.env'); save(envPath, readFileSync(envPath, 'utf8').replace('resident@example.invalid', 'OWNER@example.invalid'));
  const h = harness(root), result = await runSetup({ check: true }, h.options);
  assert.equal(result.exitCode, 1);
  assert.equal(result.checks['Staging resident login'], 'missing or conflicting');
});

test('fresh guided setup installs missing dependencies sequentially and saves only verified account entries', async t => {
  const root = fixture(t); rmSync(join(root, 'node_modules'), { recursive: true }); rmSync(join(root, 'apps/client/node_modules'), { recursive: true });
  save(join(root, '.env'), '# Preserve this comment\nUNCHANGED=" keep # = "\n');
  const h = harness(root, { prompts: guidedPrompts(['owner@example.invalid', 'resident@example.invalid', 'production@example.invalid']) });
  const result = await runSetup({}, h.options);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(h.calls.filter(call => call.kind === 'npm').map(call => call.options.cwd), [root, join(root, 'apps/client')]);
  const entries = readSetupEnv(root);
  assert.equal(entries.values.UNCHANGED, ' keep # = ');
  assert.equal(entries.values.COLIVING_STAGING_OWNER_EMAIL, 'owner@example.invalid');
  assert.equal(entries.values.COLIVING_STAGING_RESIDENT_EMAIL, 'resident@example.invalid');
  assert.equal(entries.values.COLIVING_PRODUCTION_OWNER_PASSWORD, 'synthetic-#=$-密码-password');
  assert.match(entries.source, /^# Preserve this comment/);
  assert.doesNotMatch(h.output.join('\n'), /synthetic-#|owner@example|resident@example|production@example/);
  assert.ok(h.calls.every(call => !call.args.some(arg => /deploy|create|reset|migrat|password/.test(arg))));
});

test('a rerun reuses saved logins without asking for passwords or reinstalling dependencies', async t => {
  const root = fixture(t), prior = completeLocal(root);
  const h = harness(root, { prompts: { ...guidedPrompts([]), ask: () => { throw Error('No email prompt expected'); }, password: () => { throw Error('No password prompt expected'); } } });
  const result = await runSetup({}, h.options);
  assert.equal(result.exitCode, 0);
  assert.equal(h.calls.some(call => call.kind === 'npm'), false);
  for (const [key, value] of Object.entries(prior)) assert.equal(readSetupEnv(root).values[key], value);
});

test('cancelled setup preserves a completed account and reruns can continue with the remaining accounts', async t => {
  const root = fixture(t), answers = ['owner@example.invalid'];
  const h = harness(root, { prompts: { ...guidedPrompts(answers), ask: async () => { if (answers.length) return answers.shift(); throw Object.assign(Error('cancel'), { code: 'SETUP_CANCELLED' }); } } });
  const first = await runSetup({}, h.options);
  assert.equal(first.exitCode, 130);
  assert.equal(readSetupEnv(root).values.COLIVING_STAGING_OWNER_EMAIL, 'owner@example.invalid');
  assert.equal(readSetupEnv(root).values.COLIVING_STAGING_RESIDENT_EMAIL, undefined);
  const again = harness(root, { prompts: guidedPrompts(['resident@example.invalid', 'production@example.invalid']) });
  assert.equal((await runSetup({}, again.options)).exitCode, 0);
});

test('a resident from another household is not saved and cannot make setup pass', async t => {
  const root = fixture(t), h = harness(root, { prompts: { ...guidedPrompts(['owner@example.invalid', 'resident@example.invalid', 'production@example.invalid']), confirm: async () => false },
    verifyAccount: async (target, _config, credential, options) => ({ actor: options.expectedRole, subject: credential.email, role: options.expectedRole,
      householdId: options.expectedRole === 'resident' ? 'different-household' : target.environment }) });
  const result = await runSetup({}, h.options);
  assert.equal(result.exitCode, 1);
  assert.equal(readSetupEnv(root).values.COLIVING_STAGING_RESIDENT_PASSWORD, undefined);
  assert.equal(result.checks['Staging resident login'], 'not verified');
});

test('discovery denial offers validated private-file import rather than creating a project', async t => {
  const root = fixture(t), targets = readSetupTargets(root), imports = targets.map(target => { const file = join(root, target.environment + '-import.json'); save(file, firebase(target)); return file; });
  const h = harness(root, { discoverFirebase: async () => { throw Error('private-provider-error'); }, prompts: { ...guidedPrompts([...imports, 'owner@example.invalid', 'resident@example.invalid', 'production@example.invalid']), confirm: async () => false } });
  const result = await runSetup({}, h.options);
  assert.equal(result.exitCode, 0);
  assert.doesNotMatch(h.output.join(' '), /private-provider-error/);
  assert.equal(h.calls.some(call => call.args.includes('login')), false);
});

test('cancelled provider commands stop without opening another login or asking for configuration', async t => {
  for (const at of ['cloudflare', 'firebase']) {
    const root = fixture(t), cancellation = Object.assign(Error('secret-output'), { code: 'SETUP_CANCELLED' });
    const h = harness(root, { run: async (kind, args) => { if (at === 'cloudflare') throw cancellation; return { status: 0, stdout: JSON.stringify({ token: 'synthetic-operator-token' }) }; },
      discoverFirebase: async () => { throw cancellation; }, prompts: new Proxy({}, { get: () => () => { throw Error('No more prompt may run'); } }) });
    const result = await runSetup({}, h.options);
    assert.equal(result.exitCode, 130, at);
    assert.doesNotMatch(h.output.join(' '), /secret-output/);
  }
});

test('a failed dependency install stops before provider calls and preserves existing credentials', async t => {
  const root = fixture(t), values = savedAccounts(root); rmSync(join(root, 'node_modules'), { recursive: true });
  const h = harness(root, { run: async kind => { assert.equal(kind, 'npm'); return { status: 1, stdout: 'private-details' }; } });
  const result = await runSetup({}, h.options);
  assert.equal(result.exitCode, 1);
  assert.doesNotMatch(h.output.join(' '), /private-details/);
  for (const [key, value] of Object.entries(values)) assert.equal(readSetupEnv(root).values[key], value);
});

test('the real CLI bootstraps and checks a clean checkout with no node_modules or private files', t => {
  const root = fixture(t);
  rmSync(join(root, 'node_modules'), { recursive: true }); rmSync(join(root, 'apps/client/node_modules'), { recursive: true });
  for (const directory of ['tools', 'packages']) cpSync(join(sourceRoot, directory), join(root, directory), { recursive: true });
  const before = snapshot(root);
  const result = spawnSync(process.execPath, [join(root, 'tools/setup.js'), '--check'], { cwd: root, encoding: 'utf8', timeout: 15000,
    env: { ...process.env, CLOUDFLARE_ENV: '', CLOUDFLARE_ACCOUNT_ID: '', BILLING_UI_PLAYWRIGHT_DIR: '', BILLING_UI_BROWSER_EXECUTABLE: '' } });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /Root dependencies: missing or inconsistent/);
  assert.match(result.stdout, /local.only|local only/i);
  assert.doesNotMatch(result.stderr, /ERR_MODULE_NOT_FOUND|ReferenceError|TypeError/);
  assert.deepEqual(snapshot(root), before);
});

test('a missing Chromium launch triggers its pinned installer once and then rechecks the browser', async t => {
  const root = fixture(t); let launches = 0;
  const h = harness(root, { prompts: guidedPrompts(['owner@example.invalid', 'resident@example.invalid', 'production@example.invalid']),
    launchBrowser: async () => { if (++launches === 1) throw Error('missing browser'); } });
  assert.equal((await runSetup({}, h.options)).exitCode, 0);
  assert.equal(launches, 2);
  assert.deepEqual(h.calls.filter(call => call.kind === 'playwright').map(call => call.args), [['install', 'chromium']]);
});

test('invalid existing Firebase configuration is not retained when discovery and import are unavailable', async t => {
  const root = fixture(t), file = join(root, '.private/firebase/firebase-staging.json'), invalid = { projectId: 'wrong-project' };
  save(file, invalid);
  const h = harness(root, { discoverFirebase: async () => { throw Error('unavailable'); }, prompts: { ...guidedPrompts([]), confirm: async () => false } });
  const result = await runSetup({}, h.options);
  assert.equal(result.exitCode, 1);
  assert.equal(result.checks['staging Firebase configuration'], 'missing or invalid');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), invalid);
  assert.doesNotMatch(h.output.join(' '), /retaining the valid existing/);
});
