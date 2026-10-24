import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROTECTED_PATHS = ['/', '/api/session', '/api/household', '/api/backup'];
const usage = 'Use npm run deploy or npm run deploy:check for production; use npm run deploy:staging or npm run deploy:staging:check for the isolated test site.';

export function parseArguments(args) {
  if (args.length === 1 && args[0] === '--help') return { help: true };
  if (args.every(arg => ['--check', '--staging'].includes(arg)) && new Set(args).size === args.length) {
    return { check: args.includes('--check'), ...(args.includes('--staging') ? { staging: true } : {}) };
  }
  throw new Error(`Unknown deployment arguments. ${usage}`);
}

function httpsOrigin(value, label) {
  let url;
  try { url = new URL(value); } catch { throw new Error(`${label} must be an HTTPS origin in wrangler.jsonc.`); }
  if (url.protocol !== 'https:' || url.origin !== value || url.username || url.password) {
    throw new Error(`${label} must be an HTTPS origin without credentials, a path or query in wrangler.jsonc.`);
  }
  return url;
}

export function validateConfig(config, env = {}) {
  if (env.CLOUDFLARE_ENV) {
    throw new Error('Unset CLOUDFLARE_ENV before deployment. Use the explicit production or staging command so a hidden Wrangler environment cannot replace the reviewed target.');
  }
  if (!config || typeof config !== 'object' || !/^[a-f\d]{32}$/i.test(config.account_id || '')) {
    throw new Error('Pin the existing Cloudflare account_id in wrangler.jsonc before deploying.');
  }
  if (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_ACCOUNT_ID !== config.account_id) {
    throw new Error('CLOUDFLARE_ACCOUNT_ID differs from wrangler.jsonc. Review the intended account before retrying.');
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
    throw new Error('Keep the compiled web assets and API routing configured in wrangler.jsonc; do not deploy the source directory.');
  }
  if (config.workers_dev !== true || config.preview_urls !== false) {
    throw new Error('Keep workers_dev enabled and preview_urls disabled for the existing protected deployment.');
  }
  const origin = httpsOrigin(config.vars?.APP_ORIGIN, 'APP_ORIGIN');
  const issuer = httpsOrigin(config.vars?.ACCESS_ISSUER, 'ACCESS_ISSUER');
  if (!issuer.hostname.endsWith('.cloudflareaccess.com') || !/^[a-f\d]{64}$/i.test(config.vars?.ACCESS_AUD || '')) {
    throw new Error('Set the existing Cloudflare Access issuer and application audience in wrangler.jsonc.');
  }
  const databases = config.d1_databases;
  if (!Array.isArray(databases) || databases.length !== 1 || databases[0].binding !== 'DB'
    || !databases[0].database_name || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(databases[0].database_id || '')) {
    throw new Error('Configure the existing D1 database as the DB binding in wrangler.jsonc.');
  }
  return { account: config.account_id, worker: config.name, database: databases[0].database_name,
    databaseId: databases[0].database_id, origin: origin.origin, issuer: issuer.origin };
}

export function validateStagingConfig(config, productionConfig, env = {}) {
  const production = validateConfig(productionConfig, env), staging = validateConfig(config, env);
  const productionDatabaseId = '6e2c8baf-8468-4bfa-83e2-08313d52f41d';
  if (config.vars.APP_ENV !== 'staging' || staging.worker !== 'coliving-calculator-staging'
    || staging.origin !== 'https://coliving-calculator-staging.yujinyang1998.workers.dev'
    || staging.account !== production.account || staging.worker === production.worker
    || staging.origin === production.origin || staging.databaseId.toLowerCase() === productionDatabaseId
    || staging.databaseId.toLowerCase() === production.databaseId.toLowerCase()
    || staging.database === production.database || config.vars.ACCESS_AUD === productionConfig.vars.ACCESS_AUD) {
    throw new Error('Staging requires its own Worker, D1 database and Access audience in the production account. Production resources cannot be used as a staging target.');
  }
  return staging;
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

export function runProcess({ stage, command, args, cwd, env }) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: 'inherit', shell: false, windowsHide: true });
    child.once('error', () => reject(new Error(`${stage} could not start. Check the installed dependencies and executable paths.`)));
    child.once('close', (code, signal) => code === 0 ? resolveRun() : reject(new Error(
      `${stage} failed (${signal ? `signal ${signal}` : `exit ${code}`}). Fix the reported error before retrying.`)));
  });
}

export async function verifyProtection({ origin, issuer, fetchImpl = fetch, timeoutMs = 10_000 }) {
  for (const path of PROTECTED_PATHS) {
    let response;
    try {
      response = await fetchImpl(new URL(path, origin), { method: 'GET', redirect: 'manual',
        credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      throw new Error(`Anonymous protection check failed for ${path}: request unavailable or timed out.`);
    }
    try {
      let destination;
      try { destination = new URL(response.headers.get('location')); } catch { /* Reject absent or invalid redirects. */ }
      if (![302, 303, 307, 308].includes(response.status) || !destination || destination.origin !== issuer
        || destination.username || destination.password || !destination.pathname.startsWith('/cdn-cgi/access/login/')) {
        throw new Error(`Anonymous protection check failed for ${path}: expected the configured Access sign-in redirect (HTTP ${response.status}).`);
      }
    } finally {
      // Do not read or log bodies, cookies or the sign-in URL's authentication parameters.
      await response.body?.cancel().catch(() => {});
    }
  }
}

export async function runDeployment({ check = false, staging = false, root = PROJECT_ROOT, nodeVersion = process.versions.node,
  env = process.env, readText = path => readFileSync(path, 'utf8'), fileExists = existsSync,
  run = runProcess, fetchImpl = fetch, log = console.log, probeTimeoutMs = 10_000,
  freezeConfig = writeFrozenDeploymentConfig } = {}) {
  if (Number(nodeVersion.split('.')[0]) < 24 || !/^\d+\./.test(nodeVersion)) throw new Error('Use Node.js 24 or newer.');
  const configFile = staging ? 'wrangler.staging.jsonc' : 'wrangler.jsonc';
  const readConfig = file => {
    try { return JSON.parse(readText(resolve(root, file))); } catch {
      throw new Error(`Cannot read ${file}. Keep this deployment configuration in valid JSON syntax.`);
    }
  };
  const config = readConfig(configFile);
  if (!staging && config.vars?.APP_ENV === 'staging') throw new Error('The production configuration is marked staging. Review wrangler.jsonc before deploying.');
  const target = staging ? validateStagingConfig(config, readConfig('wrangler.jsonc'), env) : validateConfig(config, env);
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
    throw new Error(`Deployment succeeded, but protection verification failed. ${error.message} Review Cloudflare Access before using the site; no automatic rollback was attempted.`);
  }
  log(`\nDeployed: ${target.origin}\nAnonymous Access protection checks passed. Sign in to verify shared data and saves; these checks do not certify Free-plan CPU headroom.`);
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
