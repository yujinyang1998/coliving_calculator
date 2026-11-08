import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArguments, runDeployment, validateConfig, validateStagingConfig, validateProductionV3Config, verifyProtection, frozenDeploymentConfig, redactDeploymentOutput } from '../tools/deploy.js';

const production = JSON.parse(await readFile(new URL('../wrangler.billing-v3-production.jsonc', import.meta.url), 'utf8'));
const staging = JSON.parse(await readFile(new URL('../wrangler.billing-v3-staging.jsonc', import.meta.url), 'utf8'));
const configured = value => ({ ...structuredClone(value), vars: { ...value.vars, FIREBASE_API_KEY: 'synthetic-public-api-key' } });
const firebase = value => ({ projectId: value.vars.FIREBASE_PROJECT_ID, apiKey: 'synthetic-public-api-key', authDomain: value.vars.FIREBASE_PROJECT_ID + '.firebaseapp.com', appId: '1:123:web:abc', appOrigin: value.vars.APP_ORIGIN });
function harness(options = {}) {
  const runs = [], reads = [], frozen = [], probes = [], logs = [], root = resolve('test-deployment-root');
  const selected = options.production ? production : staging;
  return { runs, reads, frozen, probes, logs, options: { staging: true, check: true, ...options, root, nodeVersion: '24.16.0',
    env: { npm_execpath: resolve('synthetic-npm-cli.js') }, fileExists: () => true,
    readText: path => { reads.push(path); if (path.endsWith('wrangler.billing-v3-production.jsonc')) return JSON.stringify(production); if (path.endsWith('wrangler.billing-v3-staging.jsonc')) return JSON.stringify(staging); if (path.endsWith('firebase-production.json') || path.endsWith('firebase-staging.json')) return JSON.stringify(firebase(selected)); throw Error('Unexpected file'); },
    freezeConfig: async value => { frozen.push(value); return resolve(root, '.private/reviewed.jsonc'); },
    run: async value => { runs.push(value); },
    fetchImpl: async url => { probes.push(url.pathname); return new Response(null, { status: url.pathname === '/' ? 200 : 401 }); }, log: value => logs.push(value) } };
}

test('deployment requires exactly one explicit current environment', () => {
  assert.deepEqual(parseArguments(['--staging', '--check']), { check: true, production: false, staging: true, verifyOnly: false });
  assert.equal(parseArguments(['--production']).production, true);
  assert.equal(parseArguments(['--production', '--verify-protection']).verifyOnly, true);
  for (const args of [[], ['--production', '--staging'], ['--access-protected'], ['--production', '--billing-v3'], ['--production', '--check', '--verify-protection'], ['--staging', '--staging']]) assert.throws(() => parseArguments(args), /Unknown/);
});

test('canonical npm commands retain deployment behavior and expose a protection-only check', async () => {
  const { scripts } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(scripts).filter(name => name.startsWith('deploy:v3:')), []);
  assert.equal(scripts.deploy, 'node tools/deploy.js --production');
  assert.equal(scripts['deploy:check'], 'node tools/deploy.js --production --check');
  assert.equal(scripts['deploy:staging'], 'node tools/deploy.js --staging');
  assert.equal(scripts['deploy:staging:check'], 'node tools/deploy.js --staging --check');
  assert.equal(scripts['deploy:verify'], 'node tools/deploy.js --production --verify-protection');
  const h = harness(parseArguments(scripts['deploy:verify'].split(' ').slice(2)));
  assert.equal((await runDeployment(h.options)).verified, true);
  assert.equal(h.runs.length, 0); assert.equal(h.frozen.length, 0); assert(h.probes.length > 1);
  const suites = scripts.test.split(' ');
  assert(suites.includes('tests/billing-v3-historical-hosted.test.js'));
  assert(!suites.includes('tests/hosted-log-query.test.js'));
});

test('only reviewed Firebase v3 resources are deployable', () => {
  assert.equal(validateProductionV3Config(configured(production)).databaseId, '6e2c8baf-8468-4bfa-83e2-08313d52f41d');
  assert.equal(validateStagingConfig(configured(staging), production).databaseId, 'a715fda2-e2a5-4f2e-aa7b-ceeb8a9e1ebc');
  for (const mutate of [c => c.vars.AUTH_PROVIDER = 'access', c => c.vars.BILLING_MODEL = 'v2', c => c.vars.ACCESS_AUD = 'obsolete', c => c.d1_databases[0].migrations_dir = 'database/migrations', c => c.durable_objects.bindings[0].script_name = 'another-worker']) {
    const value = configured(staging); mutate(value); assert.throws(() => validateConfig(value));
  }
  assert.throws(() => validateStagingConfig(configured(production), production));
  assert.throws(() => validateProductionV3Config(configured(staging)));
  assert.throws(() => validateConfig(configured(staging), { CLOUDFLARE_ENV: 'hidden' }));
  assert.throws(() => validateConfig(configured(staging), { CLOUDFLARE_ACCOUNT_ID: 'f'.repeat(32) }));
});

test('dry run reads current configuration only, freezes it, builds and never contacts live systems', async () => {
  const h = harness(); const result = await runDeployment(h.options);
  assert.equal(result.deployed, false);
  assert.deepEqual(h.runs.map(row => row.stage), ['Application tests', 'Web build', 'Wrangler dry run']);
  assert.equal(h.probes.length, 0); assert.equal(h.frozen.length, 1);
  assert(h.reads.every(path => /wrangler\.billing-v3-staging\.jsonc|firebase-staging\.json/.test(path)));
  assert.equal(h.runs[1].env.VITE_FIREBASE_PROJECT_ID, 'coliving-auth-staging');
  assert.equal(h.runs[1].env.VITE_BILLING_V3, undefined);
  assert.equal(h.logs.join('').includes('synthetic-public-api-key'), false);
  assert(h.runs[2].args.includes('--dry-run')); assert(h.runs[2].args.includes('--no-autoconfig'));
});

test('production deploy uses the same frozen target for dry run and deployment', async () => {
  const h = harness({ production: true, staging: false, check: false });
  assert.equal((await runDeployment(h.options)).deployed, true);
  assert.equal(h.runs.length, 4); assert(h.probes.includes('/api/v3/startup'));
  assert.equal(h.runs[2].args[h.runs[2].args.indexOf('--config') + 1], h.runs[3].args[h.runs[3].args.indexOf('--config') + 1]);
  assert.equal(h.frozen[0].config.d1_databases[0].database_id, production.d1_databases[0].database_id);
});

test('wrong Firebase configuration and failed prerequisites prevent deployment', async () => {
  const h = harness(); const read = h.options.readText;
  h.options.readText = path => path.endsWith('firebase-staging.json') ? JSON.stringify(firebase(production)) : read(path);
  await assert.rejects(runDeployment(h.options), /does not match/); assert.equal(h.runs.length, 0);
  const failed = harness({ check: false }); failed.options.run = async value => { failed.runs.push(value); throw Error('Expected test failure'); };
  await assert.rejects(runDeployment(failed.options), /Expected test failure/); assert.equal(failed.runs.length, 1); assert.equal(failed.probes.length, 0);
});

test('anonymous protection requires a public shell and 401 for every private route', async () => {
  const seen = [];
  await verifyProtection({ origin: production.vars.APP_ORIGIN, fetchImpl: async (url, options) => { assert.equal(options.redirect, 'manual'); assert.equal(options.credentials, 'omit'); seen.push(url.pathname); return new Response(null, { status: url.pathname === '/' ? 200 : 401 }); } });
  assert(seen.includes('/api/backup')); assert(seen.includes('/api/v3/commands'));
  for (const status of [200, 302, 403, 500]) await assert.rejects(verifyProtection({ origin: production.vars.APP_ORIGIN, fetchImpl: async url => new Response(null, { status: url.pathname === '/' ? 200 : status }) }), /protection check failed/);
});

test('verification-only neither builds nor deploys', async () => {
  const h = harness({ check: false, verifyOnly: true });
  assert.equal((await runDeployment(h.options)).verified, true); assert.equal(h.runs.length, 0); assert.equal(h.frozen.length, 0); assert(h.probes.length > 1);
});

test('frozen configuration keeps absolute source, assets and migration paths', () => {
  const root = resolve('synthetic-root'), result = frozenDeploymentConfig(production, root);
  assert.equal(result.main, resolve(root, 'apps/api/worker.js'));
  assert.equal(result.assets.directory, resolve(root, 'apps/client/dist/build/h5'));
  assert.equal(result.d1_databases[0].migrations_dir, resolve(root, 'database/billing-v3'));
  assert.equal(production.main, 'apps/api/worker.js');
});

test('child output redacts actual Firebase values and truncated binding displays', () => {
  const value = 'synthetic-firebase-api-key';
  assert.equal(redactDeploymentOutput('env.FIREBASE_API_KEY ("truncated-value...") Variable'), 'env.FIREBASE_API_KEY ("[redacted]") Variable');
  assert(!redactDeploymentOutput('build emitted ' + value, { VITE_FIREBASE_API_KEY: value }).includes(value));
  assert.equal(redactDeploymentOutput('Current Version ID: exact-id'), 'Current Version ID: exact-id');
});
