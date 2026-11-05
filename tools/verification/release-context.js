import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseEnv } from 'node:util';
import { validateHostedTarget } from './billing-v3-hosted.js';
import { artifactManifestFromVersions } from './merge-cloud-cpu.js';
import { MAINTENANCE_TARGETS, hash, operatorToken, readRemoteInspection } from '../migration/billing-v3-maintenance.js';
import { runtimeDirectory, browserExecutable } from '../../tests/e2e/performance-pass-shared.mjs';

const uuid = value => typeof value === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const portable = name => name.split(sep).join('/');

function inside(root, name, { missing = false } = {}) {
  const file = resolve(root, name), child = relative(root, file);
  if (!child || isAbsolute(child) || child === '..' || child.startsWith(`..${sep}`)) throw Error('Release input must stay inside the workspace.');
  let current = root;
  for (const segment of child.split(sep)) {
    current = join(current, segment);
    let stat;
    try { stat = lstatSync(current); }
    catch (error) {
      if (error.code === 'ENOENT' && missing) return file;
      throw Error('A required release input is missing.');
    }
    if (stat.isSymbolicLink()) throw Error('Linked release inputs are not supported.');
  }
  if (relative(realpathSync(root), realpathSync(file)).startsWith(`..${sep}`)) throw Error('Release input resolves outside the workspace.');
  return file;
}

function jsonInput(root, name) {
  try { return JSON.parse(readFileSync(inside(root, name), 'utf8')); }
  catch { throw Error('Read the pinned staging, production and private Firebase configuration before verification.'); }
}

function requireFile(file, message) {
  if (!existsSync(file) || !lstatSync(file).isFile()) throw Error(message);
}

function browserSettings(root, env) {
  let moduleDir = env.BILLING_UI_PLAYWRIGHT_DIR;
  if (!moduleDir) {
    try { moduleDir = dirname(createRequire(resolve(root, 'apps/client/package.json')).resolve('playwright/package.json')); }
    catch { moduleDir = runtimeDirectory; }
  }
  moduleDir = resolve(moduleDir);
  let runtime;
  try { runtime = createRequire(join(moduleDir, 'package.json'))('playwright'); }
  catch { throw Error('Provide an installed Playwright runtime with BILLING_UI_PLAYWRIGHT_DIR.'); }
  const bundled = runtime.chromium?.executablePath?.();
  const executablePath = resolve(env.BILLING_UI_BROWSER_EXECUTABLE || (bundled && existsSync(bundled) ? bundled : browserExecutable));
  requireFile(executablePath, 'Provide an installed browser with BILLING_UI_BROWSER_EXECUTABLE.');
  return { moduleDir, executablePath };
}

export function soleStagingVersion(value) {
  const newest = [...(value?.deployments || [])].sort((a, b) => String(b.created_on).localeCompare(String(a.created_on)))[0];
  if (newest?.versions?.length !== 1 || newest.versions[0].percentage !== 100 || !uuid(newest.versions[0].version_id)) {
    throw Error('A single fully active staging deployment is required.');
  }
  return newest.versions[0].version_id;
}

async function boundedCloudJson(response) {
  const chunks = []; let length = 0;
  if (!response.body) throw Error();
  const reader = response.body.getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > 20 * 1024 * 1024) throw Error();
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } finally { await reader.cancel().catch(() => {}); }
}

/** Load secrets only after validating the explicit staging target. Returned
 * credentials stay in memory; observe() returns hashes and public target IDs. */
export async function stagingContext({ root, env = process.env, fetchImpl = fetch, getToken = operatorToken,
  inspect = readRemoteInspection, checkBrowser = true, readCloud, nodeVersion = process.versions.node } = {}) {
  root = resolve(root);
  if (!/^\d+\./.test(nodeVersion) || Number(nodeVersion.split('.')[0]) < 24) throw Error('Use Node.js 24 or newer for release verification.');
  const config = jsonInput(root, 'wrangler.billing-v3-staging.jsonc');
  const production = jsonInput(root, 'wrangler.billing-v3-production.jsonc');
  const firebasePath = resolve(root, env.COLIVING_FIREBASE_CONFIG || '.private/firebase/firebase-staging.json');
  const firebase = jsonInput(root, firebasePath);
  validateHostedTarget(config, production, firebase, env);
  let secrets;
  try { secrets = parseEnv(readFileSync(inside(root, '.env'), 'utf8')); }
  catch { throw Error('Provide the authorized staging owner and resident credentials in the ignored .env file.'); }
  const settingsEnv = { ...secrets, ...env, COLIVING_FIREBASE_CONFIG: firebasePath };
  validateHostedTarget(config, production, firebase, settingsEnv);
  for (const role of ['OWNER', 'RESIDENT']) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(settingsEnv[`COLIVING_STAGING_${role}_EMAIL`] || '')
      || !settingsEnv[`COLIVING_STAGING_${role}_PASSWORD`]) throw Error('Provide both approved staging credentials in .env.');
  }
  if (settingsEnv.COLIVING_STAGING_OWNER_EMAIL.toLowerCase() === settingsEnv.COLIVING_STAGING_RESIDENT_EMAIL.toLowerCase()) {
    throw Error('Distinct staging owner and resident credentials are required.');
  }
  requireFile(resolve(root, 'node_modules/wrangler/bin/wrangler.js'), 'Run npm ci in the repository before verification.');
  requireFile(resolve(root, 'apps/client/node_modules/@dcloudio/vite-plugin-uni/bin/uni.js'), 'Run npm ci --prefix apps/client before verification.');
  const browser = checkBrowser ? browserSettings(root, settingsEnv) : null;
  if (browser) {
    settingsEnv.BILLING_UI_PLAYWRIGHT_DIR = browser.moduleDir;
    settingsEnv.BILLING_UI_BROWSER_EXECUTABLE = browser.executablePath;
  }
  const target = MAINTENANCE_TARGETS['v3-staging'];
  async function api(path) {
    const prefix = `/workers/scripts/${target.worker}/`;
    if (path !== `${prefix}deployments` && !(path?.startsWith(`${prefix}versions/`) && uuid(path.slice(`${prefix}versions/`.length)))) {
      throw Error('Only pinned staging deployment and version reads are supported.');
    }
    let response;
    try {
      if (readCloud) return await readCloud(path);
      const token = await getToken({ root, env: settingsEnv });
      response = await fetchImpl(`https://api.cloudflare.com/client/v4/accounts/${target.accountId}${path}`, {
        method: 'GET', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(30000), headers: { authorization: `Bearer ${token}` },
      });
      if (!response.ok) throw Error();
      const body = await boundedCloudJson(response);
      if (body.success !== true || !body.result || typeof body.result !== 'object') throw Error();
      return body.result;
    } catch { throw Error('Staging deployment read failed. Check current Wrangler authorization; private details were suppressed.'); }
    finally { await response?.body?.cancel().catch(() => {}); }
  }
  async function observe() {
    const path = `/workers/scripts/${target.worker}/deployments`, deploymentId = soleStagingVersion(await api(path));
    const version = await api(`/workers/scripts/${target.worker}/versions/${deploymentId}`);
    const artifact = artifactManifestFromVersions([version])[deploymentId];
    if (!artifact) throw Error('The active native version export does not match staging.');
    const inspection = await inspect(target, await getToken({ root, env: settingsEnv }));
    const revision = inspection?.billing?.tables?.household?.[0]?.revision;
    if (!Number.isSafeInteger(revision) || revision < 0) throw Error('A complete current staging data inspection is required.');
    if (soleStagingVersion(await api(path)) !== deploymentId) throw Error('Staging deployment changed during inspection.');
    return { deploymentId, artifact, stateSha256: hash(inspection), revision, configSha256: hash({ config, firebase }) };
  }
  return { root, env: settingsEnv, firebase, target, config: { ...config, vars: { ...config.vars, FIREBASE_API_KEY: firebase.apiKey } }, browser, api, observe };
}

/** Hash source, emitted assets and private plans without copying their content. */
export function localProvenance(root, planPaths = []) {
  root = resolve(root);
  let names;
  try {
    names = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
      cwd: root, windowsHide: true, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
    }).split('\0').filter(Boolean);
  } catch { throw Error('Source provenance requires the current Git workspace.'); }
  const files = {};
  for (const name of [...new Set(names)].sort()) {
    if (/^(?:\.private|\.git|node_modules|\.wrangler)(?:\/|$)|(?:^|\/)\.env(?:\.|$)|\.(?:xlsx?|zip)$/i.test(name)) continue;
    const file = inside(root, name, { missing: true });
    if (!existsSync(file)) { files[portable(name)] = 'deleted'; continue; }
    if (!lstatSync(file).isFile()) throw Error('Source provenance supports regular files only.');
    files[portable(name)] = sha256(readFileSync(file));
  }
  const inputs = {};
  for (const name of planPaths) {
    const file = inside(root, name);
    if (!lstatSync(file).isFile()) throw Error('Release plans must be regular files.');
    inputs[portable(relative(root, file))] = sha256(readFileSync(file));
  }
  const assets = {};
  const assetRoot = resolve(root, 'apps/client/dist/build/h5');
  function walk(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = inside(root, join(directory, entry.name));
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile()) assets[portable(relative(assetRoot, file))] = sha256(readFileSync(file));
      else throw Error('Linked emitted assets are not supported.');
    }
  }
  if (existsSync(assetRoot)) { inside(root, assetRoot); walk(assetRoot); }
  const result = { files, assets: existsSync(assetRoot) ? assets : null, inputs,
    runtime: { node: process.versions.node, platform: process.platform, arch: process.arch } };
  return { ...result, sha256: hash(result) };
}
