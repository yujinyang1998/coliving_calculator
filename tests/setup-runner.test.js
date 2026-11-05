import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { createSetupRunner } from '../tools/setup.js';

const secret = 'synthetic-private-stderr-never-forward';
const cliSource = `
process.stderr.write(${JSON.stringify(secret)});
if (process.argv.includes('--cancel')) process.exit(130);
if (process.argv.includes('--oversize')) process.stdout.write('x'.repeat(4 * 1024 * 1024 + 1));
else console.log(JSON.stringify({
  entry: process.argv[1], args: process.argv.slice(2), cwd: process.cwd(),
  firebaseLog: process.env.FIREBASE_DEBUG_PATH, wranglerLog: process.env.WRANGLER_LOG_PATH,
  sanitize: process.env.WRANGLER_LOG_SANITIZE,
}));
`;

function fixture(t) {
  const parent = realpathSync(tmpdir()), prefix = join(parent, 'coliving-setup-runner-');
  const root = realpathSync(mkdtempSync(prefix));
  t.after(() => {
    assert.ok(resolve(root).startsWith(prefix), 'Only the generated setup-runner fixture may be removed');
    rmSync(root, { recursive: true, force: true });
  });
  const write = (name, source) => {
    const file = join(root, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, source);
    return file;
  };
  write('package.json', '{"type":"commonjs"}');
  const entries = Object.fromEntries(Object.entries({
    firebase: 'node_modules/firebase-tools/lib/bin/firebase.js',
    wrangler: 'node_modules/wrangler/bin/wrangler.js',
    playwright: 'node_modules/playwright/cli.js',
    npm: 'synthetic npm-cli.js',
  }).map(([kind, name]) => [kind, write(name, cliSource)]));
  return { root, write, entries, run: createSetupRunner({ root, env: { npm_execpath: entries.npm } }) };
}

test('the actual runner uses pinned absolute provider entries and private log paths', { timeout: 10000 }, async t => {
  const f = fixture(t), privateDirectory = join(f.root, '.private', 'setup');
  for (const [kind, args] of [['firebase', ['apps:list', 'WEB']], ['wrangler', ['auth', 'token', '--json']], ['playwright', ['install', 'chromium']]]) {
    const result = await f.run(kind, args), child = JSON.parse(result.stdout);
    assert.equal(result.status, 0);
    assert.ok(isAbsolute(child.entry));
    assert.equal(child.entry, f.entries[kind]);
    assert.deepEqual(child.args, args);
    assert.equal(child.cwd, kind === 'firebase' ? privateDirectory : f.root);
    if (kind === 'firebase') {
      assert.equal(dirname(child.firebaseLog), privateDirectory);
      assert.match(child.firebaseLog, /firebase-[\w-]+\.log$/);
    } else if (kind === 'wrangler') {
      assert.equal(dirname(child.wranglerLog), privateDirectory);
      assert.match(child.wranglerLog, /wrangler-[\w-]+\.log$/);
      assert.equal(child.sanitize, 'true');
    }
    assert.doesNotMatch(result.stdout, new RegExp(secret));
  }
});

test('npm runs its absolute entry in the client directory and preserves shell metacharacters as arguments', { timeout: 10000 }, async t => {
  const f = fixture(t), client = join(f.root, 'apps', 'client');
  mkdirSync(client, { recursive: true });
  const args = ['ci', 'two words', '$(echo harmless)', 'literal & echo SHELL_INTERPRETED'];
  const result = await f.run('npm', args, { cwd: client }), child = JSON.parse(result.stdout);
  assert.equal(result.status, 0);
  assert.equal(child.entry, f.entries.npm);
  assert.equal(child.cwd, client);
  assert.deepEqual(child.args, args);
});

test('provider stderr is suppressed by the actual child adapter, rather than reaching its parent terminal', { timeout: 10000 }, t => {
  const f = fixture(t), moduleUrl = new URL('../tools/setup.js', import.meta.url).href;
  const source = `import {createSetupRunner} from ${JSON.stringify(moduleUrl)};
const run=createSetupRunner({root:${JSON.stringify(f.root)},env:{}});
const result=await run('firebase',['apps:list','WEB']);
console.log(JSON.stringify(result));`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], {
    cwd: f.root, encoding: 'utf8', windowsHide: true, timeout: 5000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.ok(!result.stdout.includes(secret));
  assert.equal(JSON.parse(result.stdout).status, 0);
});

test('missing commands and a relative npm entry fail before any child can run', async t => {
  const f = fixture(t);
  await assert.rejects(f.run('not-a-command', []), /required command is unavailable/);
  const relative = createSetupRunner({ root: f.root, env: { npm_execpath: 'synthetic npm-cli.js' } });
  await assert.rejects(relative('npm', ['ci']), /required command is unavailable/);
  const missing = createSetupRunner({ root: f.root, env: { npm_execpath: join(f.root, 'missing.js') } });
  await assert.rejects(missing('npm', ['ci']), /required command is unavailable/);
  assert.ok(!readdirSync(f.root).includes('.private'));
});

test('actual child cancellation and oversized output produce bounded sanitized errors', { timeout: 10000 }, async t => {
  const f = fixture(t);
  await assert.rejects(f.run('playwright', ['--cancel']), error => error.code === 'SETUP_CANCELLED' && !error.message.includes(secret));
  await assert.rejects(f.run('playwright', ['--oversize']), error => /safe limit/.test(error.message) && !error.message.includes(secret));
});

test('linked private directories cannot redirect provider storage outside the workspace fixture', { timeout: 10000 }, async t => {
  for (const nested of [false, true]) {
    const f = fixture(t), outside = fixture(t);
    outside.write('sentinel', 'synthetic unchanged value');
    const before = readdirSync(outside.root).sort();
    if (nested) mkdirSync(join(f.root, '.private'));
    symlinkSync(outside.root, join(f.root, '.private', ...(nested ? ['setup'] : [])), 'junction');
    for (const kind of ['firebase', 'wrangler']) {
      await assert.rejects(f.run(kind, ['inspect']), /ordinary directory inside this workspace/);
    }
    assert.deepEqual(readdirSync(outside.root).sort(), before);
    assert.equal(readFileSync(join(outside.root, 'sentinel'), 'utf8'), 'synthetic unchanged value');
    assert.ok(resolve(outside.root).startsWith(dirname(resolve(f.root)) + sep));
  }
});
