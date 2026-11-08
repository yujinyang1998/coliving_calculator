import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { resolveBrowserRuntime } from '../tools/browser-runtime.js';

function fixture(t) {
  // macOS commonly exposes /var/folders through /private/var/folders. Node's
  // package resolver canonicalizes that alias, so compare actual paths.
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'coliving-browser-runtime-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (name, value) => {
    const file = join(root, name); mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)); return file;
  };
  const runtime = (prefix, executable) => {
    const moduleDir = join(root, prefix);
    write(prefix + '/package.json', { name: 'playwright', main: 'index.cjs' });
    write(prefix + '/index.cjs', `module.exports={chromium:{executablePath:()=>${JSON.stringify(executable)}}}`);
    return moduleDir;
  };
  return { root, write, runtime };
}

test('browser defaults resolve the repository package and its version-matched managed executable without installing it', t => {
  const f = fixture(t), executablePath = join(f.root, 'browser-cache', 'matching-chromium.exe');
  const moduleDir = f.runtime('node_modules/playwright', executablePath);
  assert.deepEqual(resolveBrowserRuntime({ root: f.root, env: {} }), { moduleDir, executablePath });
});

test('explicit runtime anchors and browser overrides remain supported without mutating the environment', t => {
  const f = fixture(t), managed = join(f.root, 'managed.exe');
  f.write('custom/package.json', { name: 'external-runtime' });
  f.runtime('custom/node_modules/playwright', managed);
  const env = { BILLING_UI_PLAYWRIGHT_DIR: 'custom', BILLING_UI_BROWSER_EXECUTABLE: 'custom-browser.exe', KEEP: 'unchanged' };
  assert.deepEqual(resolveBrowserRuntime({ root: f.root, env }), {
    moduleDir: join(f.root, 'custom'), executablePath: join(f.root, 'custom-browser.exe'),
  });
  assert.deepEqual(env, { BILLING_UI_PLAYWRIGHT_DIR: 'custom', BILLING_UI_BROWSER_EXECUTABLE: 'custom-browser.exe', KEEP: 'unchanged' });
});

test('browser discovery resolves a checkout reached through a directory alias', t => {
  const f = fixture(t), executablePath = join(f.root, 'managed-browser');
  const moduleDir = f.runtime('node_modules/playwright', executablePath), alias = join(f.root, 'checkout-alias');
  symlinkSync(f.root, alias, process.platform === 'win32' ? 'junction' : 'dir');
  assert.deepEqual(resolveBrowserRuntime({ root: alias, env: {} }), { moduleDir, executablePath });
});

test('missing Playwright gives setup guidance while pure imports can request unresolved paths', t => {
  const f = fixture(t);
  assert.throws(() => resolveBrowserRuntime({ root: f.root, env: {} }), /npm run setup/);
  assert.deepEqual(resolveBrowserRuntime({ root: f.root, env: {}, allowMissing: true }), {
    moduleDir: join(f.root, 'node_modules/playwright'), executablePath: '',
  });
  assert.throws(() => resolveBrowserRuntime({ root: f.root, env: { BILLING_UI_PLAYWRIGHT_DIR: 'missing' } }), /BILLING_UI_PLAYWRIGHT_DIR/);
});

test('a runtime that cannot identify Chromium is rejected with actionable guidance', t => {
  const f = fixture(t);
  f.write('node_modules/playwright/package.json', { name: 'playwright', main: 'index.cjs' });
  f.write('node_modules/playwright/index.cjs', 'module.exports={}');
  assert.throws(() => resolveBrowserRuntime({ root: f.root, env: {} }), /npm run setup/);
});

test('shared pure performance helpers import when a browser runtime override is unavailable', t => {
  const f = fixture(t), source = new URL('./e2e/performance-pass-shared.mjs', import.meta.url).href;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e',
    `const shared=await import(${JSON.stringify(source)});if(shared.hash('known').length!==64||shared.browserExecutable!=='')process.exit(2);`], {
    encoding: 'utf8', env: { ...process.env, BILLING_UI_PLAYWRIGHT_DIR: join(f.root, 'missing'), BILLING_UI_BROWSER_EXECUTABLE: '' }, windowsHide: true,
  });
  assert.equal(result.status, 0, result.stderr);
});

test('global NODE_PATH cannot satisfy a missing repository or explicit runtime', t => {
  const f = fixture(t), globalBrowser = join(f.root, 'global-browser');
  f.runtime('global/playwright', globalBrowser);
  f.write('custom/package.json', { name: 'unconfigured-anchor' });
  const source = new URL('../tools/browser-runtime.js', import.meta.url).href;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import {createRequire} from 'node:module';
    const {resolveBrowserRuntime}=await import(${JSON.stringify(source)});
    const root=${JSON.stringify(f.root)};
    assert.equal(createRequire(root+'/apps/client/package.json')('playwright').chromium.executablePath(),${JSON.stringify(globalBrowser)},'global fixture must actually be resolvable');
    assert.throws(()=>resolveBrowserRuntime({root,env:{}}),/npm run setup/);
    assert.equal(resolveBrowserRuntime({root,env:{},allowMissing:true}).executablePath,'');
    for(const anchor of ['missing','custom'])assert.throws(()=>resolveBrowserRuntime({root,env:{BILLING_UI_PLAYWRIGHT_DIR:anchor}}),/BILLING_UI_PLAYWRIGHT_DIR/);
  `], { encoding: 'utf8', env: { ...process.env, NODE_PATH: join(f.root, 'global') }, windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
});
