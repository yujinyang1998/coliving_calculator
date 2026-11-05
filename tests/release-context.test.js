import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { localProvenance, soleStagingVersion, stagingContext } from '../tools/verification/release-context.js';

const firstId = '11111111-1111-4111-8111-111111111111', nextId = '22222222-2222-4222-8222-222222222222';
const deployment = id => ({ deployments: [{ created_on: '2026-10-29T01:00:00Z', versions: [{ version_id: id, percentage: 100 }] }] });
const version = id => ({ id, resources: { script: { etag: 'a'.repeat(64) }, script_runtime: { compatibility_date: '2026-10-12' },
  bindings: [{ name: 'PRIVATE_BINDING', type: 'plain_text', text: 'never-save-this-private-binding' }] } });

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'release-context-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function write(name, value) {
    const path = join(root, name); mkdirSync(resolve(path, '..'), { recursive: true });
    writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value)); return path;
  }
  const config = JSON.parse(readFileSync(new URL('../wrangler.billing-v3-staging.jsonc', import.meta.url), 'utf8'));
  const production = JSON.parse(readFileSync(new URL('../wrangler.billing-v3-production.jsonc', import.meta.url), 'utf8'));
  write('wrangler.billing-v3-staging.jsonc', config); write('wrangler.billing-v3-production.jsonc', production);
  write('.private/firebase/firebase-staging.json', { projectId: config.vars.FIREBASE_PROJECT_ID, appOrigin: config.vars.APP_ORIGIN,
    apiKey: 'synthetic-public-api-key', appId: '1:123:web:abc', authDomain: config.vars.FIREBASE_PROJECT_ID + '.firebaseapp.com' });
  write('.env', 'COLIVING_STAGING_OWNER_EMAIL=owner@example.test\nCOLIVING_STAGING_OWNER_PASSWORD=private-owner-password\nCOLIVING_STAGING_RESIDENT_EMAIL=resident@example.test\nCOLIVING_STAGING_RESIDENT_PASSWORD=private-resident-password\n');
  write('node_modules/wrangler/bin/wrangler.js', ''); write('apps/client/node_modules/@dcloudio/vite-plugin-uni/bin/uni.js', '');
  const reads = [], tokens = [];
  return { root, write, config, production, reads, tokens, options: { root, env: {}, checkBrowser: false,
    getToken: async value => { tokens.push(value); return 'private-cloud-bearer'; },
    inspect: async target => { assert.equal(target.environment, 'v3-staging'); return { billing: { tables: { household: [{ revision: 37, private: 'private-history-content' }] } } }; },
    readCloud: async path => { reads.push(path); return path.endsWith('/deployments') ? deployment(firstId) : version(firstId); },
  } };
}

test('staging preflight validates target before credentials and never mutates the process environment', async t => {
  const f = fixture(t), before = { ...process.env };
  const context = await stagingContext(f.options);
  assert.equal(context.target.environment, 'v3-staging');
  assert.equal(context.env.COLIVING_STAGING_OWNER_PASSWORD, 'private-owner-password');
  assert.equal(context.env.COLIVING_FIREBASE_CONFIG, join(f.root, '.private/firebase/firebase-staging.json'));
  assert.ok(JSON.stringify({ ...process.env }) === JSON.stringify(before), 'The process environment must remain unchanged.');
  f.write('wrangler.billing-v3-staging.jsonc', f.production); unlinkSync(join(f.root, '.env'));
  await assert.rejects(stagingContext(f.options), error => !error.message.includes('.env') && !error.message.includes('password'));
  assert.equal(f.tokens.length, 0); assert.equal(f.reads.length, 0);
});

test('preflight rejects unsupported runtime, absent dependencies and credentials that alias roles or targets', async t => {
  const f = fixture(t);
  await assert.rejects(stagingContext({ ...f.options, nodeVersion: '22.10.0' }), /Node.js 24/);
  await assert.rejects(stagingContext({ ...f.options, env: { COLIVING_STAGING_RESIDENT_EMAIL: 'OWNER@example.test' } }), /Distinct/);
  await assert.rejects(stagingContext({ ...f.options, env: { CLOUDFLARE_ENV: 'hidden' } }));
  await assert.rejects(stagingContext({ ...f.options, env: { COLIVING_STAGING_RESIDENT_PASSWORD: '' } }), /approved staging credentials/);
  unlinkSync(join(f.root, 'apps/client/node_modules/@dcloudio/vite-plugin-uni/bin/uni.js'));
  await assert.rejects(stagingContext(f.options), /npm ci --prefix apps\/client/);
});

test('browser preflight resolves an explicitly supplied runtime and passes the same settings to children', async t => {
  const f = fixture(t), executable = f.write('.private/runtime/browser.exe', 'synthetic browser');
  f.write('.private/runtime/package.json', { name: 'synthetic-runtime' });
  f.write('.private/runtime/node_modules/playwright/package.json', { name: 'playwright', main: 'index.cjs' });
  f.write('.private/runtime/node_modules/playwright/index.cjs', `module.exports={chromium:{executablePath:()=>${JSON.stringify(executable)}}}`);
  const context = await stagingContext({ ...f.options, checkBrowser: true, env: { BILLING_UI_PLAYWRIGHT_DIR: join(f.root, '.private/runtime') } });
  assert.deepEqual(context.browser, { moduleDir: join(f.root, '.private/runtime'), executablePath: executable });
  assert.equal(context.env.BILLING_UI_BROWSER_EXECUTABLE, executable);
  await assert.rejects(stagingContext({ ...f.options, checkBrowser: true, env: { BILLING_UI_PLAYWRIGHT_DIR: join(f.root, 'missing-runtime') } }), /BILLING_UI_PLAYWRIGHT_DIR/);
  await assert.rejects(stagingContext({ ...f.options, checkBrowser: true, env: { BILLING_UI_PLAYWRIGHT_DIR: join(f.root, '.private/runtime'), BILLING_UI_BROWSER_EXECUTABLE: join(f.root, 'missing.exe') } }), /BILLING_UI_BROWSER_EXECUTABLE/);
});

test('browser preflight uses repository Playwright and managed Chromium without machine-specific overrides', async t => {
  const f = fixture(t), executable = f.write('.private/browser-cache/chromium.exe', 'synthetic browser');
  f.write('node_modules/playwright/package.json', { name: 'playwright', main: 'index.cjs' });
  f.write('node_modules/playwright/index.cjs', `module.exports={chromium:{executablePath:()=>${JSON.stringify(executable)}}}`);
  const context = await stagingContext({ ...f.options, checkBrowser: true });
  assert.deepEqual(context.browser, { moduleDir: join(f.root, 'node_modules/playwright'), executablePath: executable });
  assert.equal(context.env.BILLING_UI_PLAYWRIGHT_DIR, context.browser.moduleDir);
  assert.equal(context.env.BILLING_UI_BROWSER_EXECUTABLE, executable);
  unlinkSync(executable);
  await assert.rejects(stagingContext({ ...f.options, checkBrowser: true }), /npm run setup/);
  assert.equal(f.reads.length, 0, 'Browser readiness must be checked before any cloud observation.');
});

test('fresh observations bind sole native deployment, artifact, configuration and exact current data without copying secrets', async t => {
  const f = fixture(t), context = await stagingContext(f.options), observed = await context.observe();
  assert.equal(observed.deploymentId, firstId); assert.equal(observed.revision, 37);
  assert.match(observed.artifact.scriptEtag, /^[a-f\d]{64}$/); assert.match(observed.stateSha256, /^[a-f\d]{64}$/);
  assert.equal(f.reads.length, 3); assert.equal(f.tokens.length, 1);
  assert.doesNotMatch(JSON.stringify(observed), /password|private-cloud|private-history|never-save|synthetic-public/);
  let calls = 0;
  const changed = await stagingContext({ ...f.options, readCloud: async path => path.endsWith('/deployments') ? deployment(++calls === 1 ? firstId : nextId) : version(firstId) });
  await assert.rejects(changed.observe(), /changed during inspection/);
  assert.throws(() => soleStagingVersion({ deployments: [{ versions: [{ version_id: firstId, percentage: 50 }, { version_id: nextId, percentage: 50 }] }] }), /single fully active/);
});

test('cloud client fetches fresh credentials per GET and refuses unpinned paths before network access', async t => {
  const f = fixture(t), requests = [];
  const context = await stagingContext({ ...f.options, readCloud: undefined, fetchImpl: async (url, init) => {
    requests.push({ url, init }); return Response.json({ success: true, result: deployment(firstId) });
  } });
  const path = `/workers/scripts/${context.target.worker}/deployments`;
  await context.api(path); await context.api(path);
  assert.equal(f.tokens.length, 2); assert(requests.every(row => row.init.method === 'GET'));
  assert(requests.every(row => row.url.startsWith('https://api.cloudflare.com/client/v4/accounts/' + context.target.accountId + '/')));
  for (const invalid of ['/workers/scripts/coliving-calculator/deployments', path + '?secret', path + '/../versions/' + firstId, '/d1/database/private/query']) {
    await assert.rejects(context.api(invalid), /Only pinned staging/);
  }
  assert.equal(requests.length, 2);
  const failed = await stagingContext({ ...f.options, readCloud: undefined, fetchImpl: async () => new Response('private-cloud-response', { status: 403 }) });
  await assert.rejects(failed.api(path), error => /Wrangler authorization/.test(error.message) && !error.message.includes('private-cloud-response'));
});

test('local provenance changes for dirty source, deleted tracked files, assets and private plans while excluding original private data', t => {
  const f = fixture(t);
  execFileSync('git', ['init', '-q'], { cwd: f.root, windowsHide: true });
  f.write('.gitignore', '.private/\n.env\nnode_modules/\ndist/\n');
  f.write('source.js', 'export const value=1;'); f.write('original.xlsx', 'private-workbook');
  execFileSync('git', ['add', '.gitignore', 'source.js'], { cwd: f.root, windowsHide: true });
  const first = localProvenance(f.root);
  f.write('source.js', 'export const value=2;'); const dirty = localProvenance(f.root);
  assert.notEqual(first.sha256, dirty.sha256);
  unlinkSync(join(f.root, 'source.js')); const removed = localProvenance(f.root);
  assert.equal(removed.files['source.js'], 'deleted');
  f.write('apps/client/dist/build/h5/index.html', '<p>compiled</p>');
  f.write('.private/plan.json', { secret: 'private-plan-value' });
  const built = localProvenance(f.root, ['.private/plan.json']);
  assert.match(built.assets['index.html'], /^[a-f\d]{64}$/);
  assert.match(built.inputs['.private/plan.json'], /^[a-f\d]{64}$/);
  assert.doesNotMatch(JSON.stringify(built), /private-plan-value|private-workbook|private-owner-password|original.xlsx/);
  f.write('.private/plan.json', { secret: 'changed-plan' });
  assert.notEqual(built.sha256, localProvenance(f.root, ['.private/plan.json']).sha256);
  assert.throws(() => localProvenance(f.root, ['../outside.json']), /inside the workspace/);
});

test('release inputs reject directory links and emitted asset links that escape the workspace', async t => {
  const f = fixture(t), other = mkdtempSync(join(tmpdir(), 'release-context-outside-'));
  t.after(() => rmSync(other, { recursive: true, force: true }));
  writeFileSync(join(other, 'plan.json'), '{}');
  execFileSync('git', ['init', '-q'], { cwd: f.root, windowsHide: true });
  symlinkSync(other, join(f.root, '.private/linked'), 'junction');
  assert.throws(() => localProvenance(f.root, ['.private/linked/plan.json']), /Linked release inputs/);
  mkdirSync(join(f.root, 'apps/client/dist/build'), { recursive: true });
  symlinkSync(other, join(f.root, 'apps/client/dist/build/h5'), 'junction');
  assert.throws(() => localProvenance(f.root), /Linked release inputs/);
});
