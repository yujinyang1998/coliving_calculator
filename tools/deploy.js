import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROTECTED_PATHS = ['/', '/api', '/api/backup', '/api/v3/session', '/api/v3/startup', '/api/v3/periods', '/api/v3/period', '/api/v3/attendance', '/api/v3/balances', '/api/v3/notifications', '/api/v3/preview', '/api/v3/commands'];
const usage = 'Choose --production or --staging, optionally --check or --verify-protection. Both targets use the current Firebase application.';

export function parseArguments(args) {
  if (args.length === 1 && args[0] === '--help') return { help: true };
  const has = value => args.includes(value), production = has('--production'), staging = has('--staging');
  if (args.every(arg => ['--check', '--staging', '--production', '--billing-v3', '--verify-protection'].includes(arg)) && new Set(args).size === args.length
    && production !== staging && !(has('--check') && has('--verify-protection'))) {
    return { check: has('--check'), production, staging, verifyOnly: has('--verify-protection') };
  }
  throw new Error(`Unknown deployment arguments. ${usage}`);
}

function httpsOrigin(value, label) {
  let url;
  try { url = new URL(value); } catch { throw new Error(`${label} must be an HTTPS origin in the selected Wrangler configuration.`); }
  if (url.protocol !== 'https:' || url.origin !== value || url.username || url.password) {
    throw new Error(`${label} must be an HTTPS origin without credentials, a path or query in the selected Wrangler configuration.`);
  }
  return url;
}

export function validateConfig(config, env = {}) {
  if (env.CLOUDFLARE_ENV) {
    throw new Error('Unset CLOUDFLARE_ENV before deployment. Use the explicit production or staging command so a hidden Wrangler environment cannot replace the reviewed target.');
  }
  if (!config || typeof config !== 'object' || !/^[a-f\d]{32}$/i.test(config.account_id || '')) {
    throw new Error('Pin the existing Cloudflare account_id in the selected Wrangler configuration before deploying.');
  }
  if (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_ACCOUNT_ID !== config.account_id) {
    throw new Error('CLOUDFLARE_ACCOUNT_ID differs from the selected Wrangler configuration. Review the intended account before retrying.');
  }
  if (!/^[a-z\d][a-z\d-]*$/.test(config.name || '') || config.main !== 'apps/api/worker.js') {
    throw new Error('Review the Worker name and apps/api/worker.js gateway entry point in the Wrangler configuration.');
  }
  const objects = config.durable_objects?.bindings;
  if (!Array.isArray(objects) || objects.length !== 1 || objects[0].name !== 'HOUSEHOLD_API'
    || objects[0].class_name !== 'HouseholdApi' || objects[0].script_name
    || !config.migrations?.some(migration => migration.tag === 'household-api-v1'
      && migration.new_sqlite_classes?.includes('HouseholdApi'))) {
    throw new Error('Configure the local HOUSEHOLD_API binding and household-api-v1 SQLite Durable Object migration.');
  }
  if (config.assets?.directory !== 'apps/client/dist/build/h5' || config.assets.binding !== 'ASSETS'
    || config.assets.not_found_handling !== 'single-page-application'
    || !['/api', '/api/*'].every(path => config.assets.run_worker_first?.includes(path))) {
    throw new Error('Keep the compiled web assets and API routing configured in the selected Wrangler configuration; do not deploy the source directory.');
  }
  if (config.workers_dev !== true || config.preview_urls !== false) {
    throw new Error('Keep workers_dev enabled and preview_urls disabled for the existing protected deployment.');
  }
  const origin = httpsOrigin(config.vars?.APP_ORIGIN, 'APP_ORIGIN');
  if (config.vars.AUTH_PROVIDER !== 'firebase' || config.vars.BILLING_MODEL !== 'v3'
    || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(config.vars.FIREBASE_PROJECT_ID || '')
    || !/^[A-Za-z0-9_-]{20,128}$/.test(config.vars.FIREBASE_API_KEY || '')
    || config.vars.ACCESS_ISSUER || config.vars.ACCESS_AUD) throw new Error('Provide the reviewed Firebase-only v3 configuration before deployment.');
  const databases = config.d1_databases;
  if (!Array.isArray(databases) || databases.length !== 1 || databases[0].binding !== 'DB'
    || !databases[0].database_name || databases[0].migrations_dir !== 'database/billing-v3'
    || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(databases[0].database_id || '')) {
    throw new Error('Configure the existing D1 database as the DB binding in the selected Wrangler configuration.');
  }
  return { account: config.account_id, worker: config.name, database: databases[0].database_name,
    databaseId: databases[0].database_id, origin: origin.origin, authProvider: 'firebase' };
}

export function validateStagingConfig(config, productionConfig, env = {}) {
  const staging = validateConfig(config, env);
  if (config.vars.APP_ENV !== 'staging' || staging.worker !== 'coliving-calculator-v3-staging'
    || staging.origin !== 'https://coliving-calculator-v3-staging.yujinyang1998.workers.dev'
    || staging.account !== 'c9d3f72f5fb5c3a9a49c36259bfb50ae'
    || staging.databaseId !== 'a715fda2-e2a5-4f2e-aa7b-ceeb8a9e1ebc'
    || staging.database !== 'coliving-calculator-billing-v3-staging'
    || config.vars.FIREBASE_PROJECT_ID !== 'coliving-auth-staging'
    || productionConfig && (staging.databaseId === productionConfig.d1_databases?.[0]?.database_id
      || staging.worker === productionConfig.name)) throw new Error('Staging must use its pinned isolated Worker, Firebase project and D1 database.');
  return staging;
}

export function validateProductionV3Config(config, env = {}) {
  const target = validateConfig(config, env);
  if (target.account !== 'c9d3f72f5fb5c3a9a49c36259bfb50ae' || target.worker !== 'coliving-calculator'
    || target.database !== 'coliving-calculator-household' || target.databaseId !== '6e2c8baf-8468-4bfa-83e2-08313d52f41d'
    || target.origin !== 'https://coliving-calculator.yujinyang1998.workers.dev'
    || config.vars.APP_ENV !== 'production' || config.vars.FIREBASE_PROJECT_ID !== 'coliving-auth-production') {
    throw new Error('Production must reuse the pinned existing Worker, D1, SQLite Durable Object and production Firebase project.');
  }
  return target;
}

export function frozenDeploymentConfig(config, root) {
  const frozen = structuredClone(config);
  // Wrangler resolves these paths relative to its configuration file. The
  // frozen file lives under .private, so preserve their original meaning.
  for (const key of ['$schema', 'main', 'base_dir', 'tsconfig']) {
    if (typeof frozen[key] === 'string') frozen[key] = resolve(root, frozen[key]);
  }
  frozen.assets.directory = resolve(root, frozen.assets.directory);
  frozen.d1_databases = frozen.d1_databases.map(database => ({ ...database,
    migrations_dir: resolve(root, database.migrations_dir || 'migrations') }));
  if (frozen.build) {
    frozen.build.cwd = resolve(root, frozen.build.cwd || '.');
    if (typeof frozen.build.watch_dir === 'string') frozen.build.watch_dir = resolve(root, frozen.build.watch_dir);
    else if (Array.isArray(frozen.build.watch_dir)) frozen.build.watch_dir = frozen.build.watch_dir.map(path => resolve(root, path));
  }
  if (frozen.site?.bucket) frozen.site.bucket = resolve(root, frozen.site.bucket);
  for (const key of ['wasm_modules', 'text_blobs', 'data_blobs']) {
    if (frozen[key]) frozen[key] = Object.fromEntries(Object.entries(frozen[key]).map(([name, path]) => [name, resolve(root, path)]));
  }
  return frozen;
}

export async function writeFrozenDeploymentConfig({ config, root }) {
  const directory = resolve(root, '.private/deploy-configs');
  const path = resolve(directory, `${config.name}-${randomUUID()}.jsonc`);
  try {
    await mkdir(directory, { recursive: true });
    await writeFile(path, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  } catch {
    throw new Error('Could not save the reviewed deployment configuration under .private/deploy-configs. Check local storage before retrying; nothing was deployed.');
  }
  return path;
}

export function redactDeploymentOutput(line, env = {}) {
  let output = line.replace(/(FIREBASE_API_KEY\s+\()"[^"]*"(\))/, '$1"[redacted]"$2');
  for (const value of [env.VITE_FIREBASE_API_KEY, env.FIREBASE_API_KEY]) if (typeof value === 'string' && value.length >= 8) output = output.split(value).join('[redacted]');
  return output;
}

export function runProcess({ stage, command, args, cwd, env }) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: ['inherit', 'pipe', 'pipe'], shell: false, windowsHide: true });
    for (const [stream, output] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
      createInterface({ input: stream }).on('line', line => output.write(redactDeploymentOutput(line, env) + '\n'));
    }
    child.once('error', () => reject(new Error(`${stage} could not start. Check the installed dependencies and executable paths.`)));
    child.once('close', (code, signal) => code === 0 ? resolveRun() : reject(new Error(
      `${stage} failed (${signal ? `signal ${signal}` : `exit ${code}`}). Fix the reported error before retrying.`)));
  });
}

export async function verifyProtection({ origin, authProvider = 'firebase', fetchImpl = fetch, timeoutMs = 10_000 }) {
  if (authProvider !== 'firebase') throw new Error('Only Firebase application protection is supported.');
  for (const path of PROTECTED_PATHS) {
    let response;
    try {
      response = await fetchImpl(new URL(path, origin), { method: 'GET', redirect: 'manual', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
      const expected = path === '/' ? 200 : 401;
      if (response.status !== expected) throw new Error('expected HTTP ' + expected + ' (HTTP ' + response.status + ')');
    } catch (error) { throw new Error('Anonymous protection check failed for ' + path + ': ' + error.message); }
    finally { await response?.body?.cancel().catch(() => {}); }
  }
}

export async function runDeployment({ check = false, staging = false, production = false, verifyOnly = false, root = PROJECT_ROOT, nodeVersion = process.versions.node,
  env = process.env, readText = path => readFileSync(path, 'utf8'), fileExists = existsSync,
  run = runProcess, fetchImpl = fetch, log = console.log, probeTimeoutMs = 10_000,
  freezeConfig = writeFrozenDeploymentConfig } = {}) {
  if (Number(nodeVersion.split('.')[0]) < 24 || !/^\d+\./.test(nodeVersion)) throw new Error('Use Node.js 24 or newer.');
  if (production === staging || check && verifyOnly) throw new Error(usage);
  const configFile = production ? 'wrangler.billing-v3-production.jsonc' : 'wrangler.billing-v3-staging.jsonc';
  let config, firebase;
  try { config = JSON.parse(readText(resolve(root, configFile))); }
  catch { throw new Error('Cannot read ' + configFile + '. Keep the selected configuration in valid JSON syntax.'); }
  try { firebase = JSON.parse(readText(resolve(root, env.COLIVING_FIREBASE_CONFIG || '.private/firebase/firebase-' + (production ? 'production' : 'staging') + '.json'))); }
  catch { throw new Error('Provide the private target Firebase configuration using COLIVING_FIREBASE_CONFIG.'); }
  if (firebase.projectId !== config.vars?.FIREBASE_PROJECT_ID || firebase.appOrigin !== config.vars?.APP_ORIGIN
    || firebase.authDomain !== firebase.projectId + '.firebaseapp.com' || !/^1:\d+:web:[a-zA-Z0-9]+$/.test(firebase.appId || '')) throw new Error('Firebase configuration does not match the selected application.');
  config.vars.FIREBASE_API_KEY = firebase.apiKey;
  env = { ...env, VITE_FIREBASE_PROJECT_ID: firebase.projectId, VITE_FIREBASE_API_KEY: firebase.apiKey,
    VITE_FIREBASE_APP_ID: firebase.appId, VITE_FIREBASE_AUTH_DOMAIN: firebase.authDomain };
  const target = production ? validateProductionV3Config(config, env) : validateStagingConfig(config, null, env);
  if (verifyOnly) {
    await verifyProtection({ ...target, fetchImpl, timeoutMs: probeTimeoutMs });
    log('Anonymous Firebase API protection checks passed: ' + target.origin);
    return { deployed: false, verified: true, origin: target.origin };
  }

  const wrangler = resolve(root, 'node_modules/wrangler/bin/wrangler.js');
  if (!fileExists(wrangler)) throw new Error('Root dependencies are missing. Run npm ci from the repository root.');
  if (!fileExists(resolve(root, 'apps/client/node_modules/@dcloudio/vite-plugin-uni/bin/uni.js'))) {
    throw new Error('Web dependencies are missing. Run npm ci --prefix apps/client from the repository root.');
  }
  const npm = env.npm_execpath;
  if (!npm || !isAbsolute(npm) || !fileExists(npm)) throw new Error(`The npm CLI could not be found. ${usage}`);
  // Keep dry-run and deployment on the same reviewed resource binding even if
  // the repository config changes while application tests or the build run.
  const reviewedConfig = frozenDeploymentConfig(config, root), entryPoint = reviewedConfig.main;
  const configPath = await freezeConfig({ config: reviewedConfig, root });
  log(`Target: ${target.worker} | account ${target.account} | D1 ${target.database} (${target.databaseId})`);
  log(`Website: ${target.origin}`);
  log(check ? 'Check only: tests, build and Wrangler dry run. Nothing will be deployed.'
    : staging ? 'Deploying to the isolated staging test copy after checks pass.' : 'Deploying to the existing protected household after checks pass.');
  const stage = async (name, args) => {
    log(`\n${name}`);
    await run({ stage: name, command: process.execPath, args, cwd: root, env });
  };
  await stage('Application tests', [npm, 'test']);
  await stage('Web build', [npm, 'run', 'build:web']);
  // A positional entry makes Wrangler use our repository cwd as its build
  // root. Otherwise the private config directory changes bundled module names
  // and sourcemaps despite unchanged source, invalidating artifact comparisons.
  const deployArgs = [wrangler, 'deploy', entryPoint, '--config', configPath, '--no-autoconfig'];
  await stage('Wrangler dry run', [...deployArgs, '--dry-run']);
  if (check) {
    log('\nChecks passed. No deployment or live-site request was made.');
    return { deployed: false, origin: target.origin };
  }
  try { await stage('Cloudflare deployment', deployArgs); } catch (error) {
    throw new Error(`${error.message} Check Cloudflare deployment status before retrying; authorization may need npx --no-install wrangler login.`);
  }
  try { await verifyProtection({ ...target, fetchImpl, timeoutMs: probeTimeoutMs }); } catch (error) {
    throw new Error(`Deployment succeeded, but protection verification failed. ${error.message} Review authentication before using the site; no automatic rollback was attempted.`);
  }
  log('Deployed: ' + target.origin + '. Anonymous API protection checks passed; authenticated and capacity verification remain separate.');
  return { deployed: true, origin: target.origin };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseArguments(process.argv.slice(2));
    if (options.help) console.log(usage);
    else await runDeployment(options);
  } catch (error) {
    console.error(`Deployment stopped: ${error.message}`);
    process.exitCode = 1;
  }
}
