import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, mkdir, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArguments, runDeployment, runProcess, validateConfig, validateStagingConfig, verifyProtection,
  frozenDeploymentConfig, writeFrozenDeploymentConfig } from '../tools/deploy.js';
import { PROJECT_ROOT } from '../tools/deploy.js';

const expectedPaths = ['/', '/api/session', '/api/household', '/api/backup'];

function configFixture() {
  return {
    account_id: 'a'.repeat(32), name: 'household-test', main: 'apps/api/worker.js',
    workers_dev: true, preview_urls: false,
    vars: {
      APP_ORIGIN: 'https://household-test.example.workers.dev',
      ACCESS_ISSUER: 'https://household-test.cloudflareaccess.com', ACCESS_AUD: 'b'.repeat(64)
    },
    assets: {
      directory: 'apps/client/dist/build/h5', binding: 'ASSETS',
      not_found_handling: 'single-page-application', run_worker_first: ['/api', '/api/*']
    },
    d1_databases: [{ binding: 'DB', database_name: 'household-test', database_id: '11111111-2222-3333-4444-555555555555' }],
    durable_objects: { bindings: [{ name: 'HOUSEHOLD_API', class_name: 'HouseholdApi' }] },
    migrations: [{ tag: 'household-api-v1', new_sqlite_classes: ['HouseholdApi'] }]
  };
}

function stagingFixture() {
  const config = configFixture();
  config.name = 'coliving-calculator-staging';
  config.vars = { ...config.vars, APP_ENV: 'staging', APP_ORIGIN: 'https://coliving-calculator-staging.yujinyang1998.workers.dev', ACCESS_AUD: 'c'.repeat(64) };
  config.d1_databases = [{ binding: 'DB', database_name: 'household-staging', database_id: '22222222-3333-4444-5555-666666666666' }];
  return config;
}

function redirectResponse(issuer, options = {}) {
  const { status = 302, location = `${issuer}/cdn-cgi/access/login/household-test?token=do-not-log-this`, onCancel = () => {} } = options;
  return {
    status,
    headers: { get: key => { assert.equal(key, 'location'); return location; } },
    body: { cancel: async () => onCancel() },
    text: () => { throw new Error('Response bodies must not be read'); },
    json: () => { throw new Error('Response bodies must not be read'); }
  };
}

function harness(overrides = {}) {
  const config = configFixture(), root = resolve(tmpdir(), 'deployment tests with spaces & brackets [safe]');
  const npm = join(root, 'tooling with spaces', 'npm-cli.js');
  const runs = [], probes = [], logs = [], reads = [], frozen = [];
  const frozenPath = resolve(root, '.private/deploy-configs/reviewed.jsonc');
  const options = {
    root, nodeVersion: '24.0.0', env: { npm_execpath: npm },
    readText: path => { reads.push(path); return JSON.stringify(config); },
    fileExists: () => true,
    freezeConfig: async input => { frozen.push(input); return frozenPath; },
    run: async input => { runs.push(input); },
    fetchImpl: async (url, init) => {
      probes.push({ url, init }); return redirectResponse(config.vars.ACCESS_ISSUER);
    },
    log: line => logs.push(line), ...overrides
  };
  return { config, root, npm, options, runs, probes, logs, reads, frozen, frozenPath };
}

test('deployment arguments allow only fixed production/staging targets, check and help', () => {
  assert.deepEqual(parseArguments([]), { check: false });
  assert.deepEqual(parseArguments(['--check']), { check: true });
  assert.deepEqual(parseArguments(['--help']), { help: true });
  assert.deepEqual(parseArguments(['--staging']), { check: false, staging: true });
  assert.deepEqual(parseArguments(['--staging', '--check']), { check: true, staging: true });
  assert.deepEqual(parseArguments(['--check', '--staging']), { check: true, staging: true });
  for (const args of [['--env', 'staging'], ['--name', 'different-worker'], ['--check', '--check'], ['--staging', '--staging'], ['--help', '--staging'], ['--dry-run'], ['--check', '--env', 'production']]) {
    assert.throws(() => parseArguments(args), /Unknown deployment arguments/);
  }
});

test('configuration identifies the existing account, Worker, D1 and Access origins', () => {
  const config = configFixture();
  assert.deepEqual(validateConfig(config), {
    account: config.account_id, worker: config.name, database: 'household-test',
    databaseId: config.d1_databases[0].database_id,
    origin: config.vars.APP_ORIGIN, issuer: config.vars.ACCESS_ISSUER
  });
  assert.doesNotThrow(() => validateConfig(config, { CLOUDFLARE_ACCOUNT_ID: config.account_id }));
  assert.throws(() => validateConfig(config, { CLOUDFLARE_ACCOUNT_ID: 'c'.repeat(32) }), /differs from wrangler/);
  assert.throws(() => validateConfig(config, { CLOUDFLARE_ENV: 'production' }), /Unset CLOUDFLARE_ENV/);
});

test('invalid account, Worker entry, assets, D1 and protection configuration are rejected', () => {
  const invalid = [
    config => { delete config.account_id; },
    config => { config.account_id = 'not-an-account'; },
    config => { config.name = '../different-worker'; },
    config => { config.main = 'other/index.js'; },
    config => { config.main = 'apps/api/index.js'; },
    config => { delete config.durable_objects; },
    config => { config.durable_objects.bindings[0].script_name = 'production-worker'; },
    config => { config.durable_objects.bindings[0].class_name = 'Other'; },
    config => { config.migrations[0].new_sqlite_classes = []; },
    config => { config.migrations[0].tag = 'other'; },
    config => { config.assets.directory = 'apps/client/src'; },
    config => { config.assets.binding = 'PUBLIC'; },
    config => { config.assets.not_found_handling = 'none'; },
    config => { config.assets.run_worker_first = ['/api']; },
    config => { config.workers_dev = false; },
    config => { config.preview_urls = true; },
    config => { config.d1_databases = []; },
    config => { config.d1_databases.push({ ...config.d1_databases[0] }); },
    config => { config.d1_databases[0].binding = 'OTHER_DB'; },
    config => { config.d1_databases[0].database_id = 'invalid'; },
    config => { config.vars.ACCESS_AUD = 'invalid'; },
    config => { config.vars.ACCESS_ISSUER = 'https://cloudflareaccess.com.attacker.test'; }
  ];
  for (const change of invalid) {
    const config = configFixture(); change(config); assert.throws(() => validateConfig(config));
  }
});

test('staging validation rejects production resources and unmarked or redirected targets', () => {
  const production = configFixture();
  assert.equal(validateStagingConfig(stagingFixture(), production).worker, 'coliving-calculator-staging');
  for (const change of [
    config => { delete config.vars.APP_ENV; },
    config => { config.account_id = 'd'.repeat(32); },
    config => { config.name = production.name; },
    config => { config.name = 'other-staging'; },
    config => { config.vars.APP_ORIGIN = production.vars.APP_ORIGIN; },
    config => { config.vars.APP_ORIGIN = 'https://other-staging.example.workers.dev'; },
    config => { config.vars.ACCESS_AUD = production.vars.ACCESS_AUD; },
    config => { config.d1_databases[0].database_name = production.d1_databases[0].database_name; },
    config => { config.d1_databases[0].database_id = production.d1_databases[0].database_id; },
    config => { config.d1_databases[0].database_id = '6E2C8BAF-8468-4BFA-83E2-08313D52F41D'; },
    config => { config.durable_objects.bindings[0].script_name = production.name; }
  ]) {
    const config = stagingFixture(); change(config);
    assert.throws(() => validateStagingConfig(config, production));
  }
});

test('staging check mode freezes both validated target selection and path meanings without live requests', async () => {
  const h = harness({ check: true, staging: true }), staging = stagingFixture();
  h.options.readText = path => { h.reads.push(path); return JSON.stringify(path === resolve(h.root, 'wrangler.staging.jsonc') ? staging : h.config); };
  assert.deepEqual(await runDeployment(h.options), { deployed: false, origin: staging.vars.APP_ORIGIN });
  assert.deepEqual(h.reads, [resolve(h.root, 'wrangler.staging.jsonc'), resolve(h.root, 'wrangler.jsonc')]);
  assert.deepEqual(h.runs.map(run => run.stage), ['Application tests', 'Web build', 'Wrangler dry run']);
  assert.ok(h.runs[2].args.includes(h.frozenPath));
  assert.ok(!h.runs[2].args.includes(resolve(h.root, 'wrangler.staging.jsonc')));
  assert.equal(h.frozen[0].config.name, staging.name);
  assert.equal(h.frozen[0].config.d1_databases[0].database_id, staging.d1_databases[0].database_id);
  assert.equal(h.probes.length, 0);
});

test('staging deployment probes only the staging origin and does not mutate databases or Access', async () => {
  const h = harness({ staging: true }), staging = stagingFixture();
  h.options.readText = path => JSON.stringify(path === resolve(h.root, 'wrangler.staging.jsonc') ? staging : h.config);
  assert.deepEqual(await runDeployment(h.options), { deployed: true, origin: staging.vars.APP_ORIGIN });
  assert.deepEqual(h.probes.map(probe => probe.url.origin), expectedPaths.map(() => staging.vars.APP_ORIGIN));
  assert.ok(h.logs.some(line => line.includes('isolated staging test copy')));
  assert.ok(h.runs.every(run => !run.args.some(arg => ['migrations', 'execute', 'import', 'access', 'git'].includes(arg))));
});

test('staging resource overlap or missing staging configuration stops before any commands', async () => {
  const h = harness({ staging: true });
  await assert.rejects(runDeployment(h.options), /Production resources cannot be used/);
  assert.equal(h.runs.length, 0); assert.equal(h.probes.length, 0);
  h.options.readText = path => { if (path.endsWith('wrangler.staging.jsonc')) throw new Error('not configured'); return JSON.stringify(h.config); };
  await assert.rejects(runDeployment(h.options), /Cannot read wrangler.staging.jsonc/);
  assert.equal(h.runs.length, 0);
});

test('production deployment rejects an accidentally staging-marked production configuration', async () => {
  const h = harness(); h.config.vars.APP_ENV = 'staging';
  await assert.rejects(runDeployment(h.options), /production configuration is marked staging/);
  assert.equal(h.runs.length, 0);
});

test('configured origins require HTTPS and reject paths, credentials and query parameters', () => {
  for (const key of ['APP_ORIGIN', 'ACCESS_ISSUER']) {
    for (const value of ['not-a-url', 'http://example.test', 'https://example.test/', 'https://example.test/path', 'https://example.test?token=private', 'https://user:secret@example.test', 'https://example.test#fragment']) {
      const config = configFixture(); config.vars[key] = value;
      assert.throws(() => validateConfig(config), /HTTPS origin/);
    }
  }
});

test('check mode runs tests, web build and dry run in order without network or deployment', async () => {
  const h = harness({ check: true });
  assert.deepEqual(await runDeployment(h.options), { deployed: false, origin: h.config.vars.APP_ORIGIN });
  assert.deepEqual(h.runs.map(run => run.stage), ['Application tests', 'Web build', 'Wrangler dry run']);
  assert.equal(h.probes.length, 0);
  assert.deepEqual(h.reads, [resolve(h.root, 'wrangler.jsonc')]);
  assert.ok(h.logs.some(line => line.includes('Nothing will be deployed')));
});

test('deployment uses literal argument paths containing spaces, then checks all protected routes', async () => {
  const h = harness();
  assert.deepEqual(await runDeployment(h.options), { deployed: true, origin: h.config.vars.APP_ORIGIN });
  const wrangler = resolve(h.root, 'node_modules/wrangler/bin/wrangler.js');
  const deployArgs = [wrangler, 'deploy', resolve(h.root, 'apps/api/worker.js'), '--config', h.frozenPath, '--no-autoconfig'];
  assert.deepEqual(h.runs.map(run => run.args), [[h.npm, 'test'], [h.npm, 'run', 'build:web'], [...deployArgs, '--dry-run'], deployArgs]);
  for (const run of h.runs) {
    assert.equal(run.command, process.execPath); assert.equal(run.cwd, h.root); assert.equal(run.env, h.options.env);
    assert.equal(run.args.includes('--env'), false); assert.equal(run.args.includes('--name'), false);
    assert.equal(run.args.some(arg => ['install', 'ci', 'd1', 'migrations', 'execute', 'login', 'git'].includes(arg)), false);
  }
  assert.deepEqual(h.probes.map(probe => probe.url.pathname), expectedPaths);
  assert.ok(h.logs.some(line => line.includes('Anonymous Access protection checks passed')));
  assert.ok(h.logs.some(line => line.includes('do not certify Free-plan CPU headroom')));
  assert.equal(h.logs.join('\n').includes('do-not-log-this'), false);
});

test('a staging config changed to production during build cannot redirect dry-run, deployment or protection checks', async () => {
  const h = harness({ staging: true }), staging = stagingFixture(), original = structuredClone(staging);
  h.options.readText = path => JSON.stringify(path.endsWith('wrangler.staging.jsonc') ? staging : h.config);
  h.options.run = async input => {
    h.runs.push(input);
    if (input.stage === 'Application tests') {
      staging.name = h.config.name;
      staging.d1_databases = structuredClone(h.config.d1_databases);
      staging.vars = structuredClone(h.config.vars);
    }
  };
  assert.deepEqual(await runDeployment(h.options), { deployed: true, origin: original.vars.APP_ORIGIN });
  const frozen = h.frozen[0].config;
  assert.equal(frozen.name, original.name); assert.deepEqual(frozen.vars, original.vars);
  assert.equal(frozen.d1_databases[0].database_id, original.d1_databases[0].database_id);
  assert.deepEqual(h.probes.map(probe => probe.url.origin), expectedPaths.map(() => original.vars.APP_ORIGIN));
  assert.ok(h.runs.slice(2).every(input => input.args.includes(h.frozenPath)));
  assert.ok(h.runs.slice(2).every(input => input.args[2] === h.frozen[0].config.main && input.cwd === h.root));
});

test('frozen deployment preserves runtime settings while resolving entry, assets, migrations and other relative paths', () => {
  const root = resolve(tmpdir(), 'repository with spaces'), config = configFixture();
  Object.assign(config, { $schema: 'node_modules/wrangler/config-schema.json', compatibility_date: '2026-10-12',
    observability: { enabled: true, redact_query_string: true }, base_dir: 'apps/api', tsconfig: 'tsconfig.json',
    build: { command: 'node tools/build.js', cwd: '.', watch_dir: ['apps/api', 'packages'] },
    text_blobs: { EXAMPLE: 'data/example.txt' } });
  config.d1_databases[0].migrations_dir = 'database/migrations';
  const before = structuredClone(config), frozen = frozenDeploymentConfig(config, root);
  assert.deepEqual(config, before);
  assert.equal(frozen.main, resolve(root, config.main));
  assert.equal(frozen.assets.directory, resolve(root, config.assets.directory));
  assert.equal(frozen.d1_databases[0].migrations_dir, resolve(root, 'database/migrations'));
  assert.equal(frozen.$schema, resolve(root, config.$schema));
  assert.equal(frozen.base_dir, resolve(root, config.base_dir)); assert.equal(frozen.tsconfig, resolve(root, config.tsconfig));
  assert.equal(frozen.build.cwd, root); assert.deepEqual(frozen.build.watch_dir, [resolve(root, 'apps/api'), resolve(root, 'packages')]);
  assert.equal(frozen.text_blobs.EXAMPLE, resolve(root, 'data/example.txt'));
  for (const key of ['account_id', 'name', 'vars', 'durable_objects', 'migrations', 'compatibility_date', 'observability']) assert.deepEqual(frozen[key], config[key]);
  config.vars.ACCESS_AUD = 'changed'; assert.notEqual(frozen.vars.ACCESS_AUD, config.vars.ACCESS_AUD);
});

test('failure to save frozen config stops before tests, deployment or network access', async () => {
  const h = harness({ freezeConfig: async () => { throw new Error('local storage unavailable'); } });
  await assert.rejects(runDeployment(h.options), /local storage unavailable/);
  assert.equal(h.runs.length, 0); assert.equal(h.probes.length, 0);
});

test('frozen config writer creates distinct private files without replacing prior snapshots', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deploy frozen paths with spaces '));
  try {
    const first = frozenDeploymentConfig(configFixture(), root);
    const firstPath = await writeFrozenDeploymentConfig({ config: first, root });
    const second = structuredClone(first); second.vars.ACCESS_AUD = 'c'.repeat(64);
    const secondPath = await writeFrozenDeploymentConfig({ config: second, root });
    assert.notEqual(firstPath, secondPath);
    assert.ok(firstPath.startsWith(resolve(root, '.private/deploy-configs')));
    assert.deepEqual(JSON.parse(await readFile(firstPath, 'utf8')), first);
    assert.deepEqual(JSON.parse(await readFile(secondPath, 'utf8')), second);
  } finally {
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + (process.platform === 'win32' ? '\\' : '/')));
    await rm(root, { recursive: true, force: true });
  }
});

test('real Wrangler dry runs produce byte-identical Worker artifacts with the frozen config and explicit entry', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deploy artifact identity '));
  try {
    const config = { ...configFixture(), compatibility_date: '2026-10-12' };
    await mkdir(resolve(root, 'apps/api'), { recursive: true });
    await mkdir(resolve(root, config.assets.directory), { recursive: true });
    await writeFile(resolve(root, 'apps/api/helper.js'), 'export const message = "synthetic build identity";\n');
    await writeFile(resolve(root, config.main), 'import { message } from "./helper.js";\nexport class HouseholdApi {}\nexport default { fetch() { return new Response(message); } };\n');
    await writeFile(resolve(root, config.assets.directory, 'index.html'), '<p>synthetic asset</p>');
    const originalPath = resolve(root, 'wrangler.jsonc');
    await writeFile(originalPath, JSON.stringify(config));
    const frozen = frozenDeploymentConfig(config, root), frozenPath = await writeFrozenDeploymentConfig({ config: frozen, root });
    const output = resolve(root, '.private/bundle-comparison'), wrangler = resolve(PROJECT_ROOT, 'node_modules/wrangler/bin/wrangler.js');
    const run = args => promisify(execFile)(process.execPath, [wrangler, ...args, '--no-autoconfig', '--dry-run', '--outdir', output], {
      cwd: root, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_ENV: '' }, windowsHide: true, maxBuffer: 1024 * 1024,
    });
    await run(['deploy', '--config', originalPath]);
    const before = await Promise.all(['worker.js', 'worker.js.map'].map(file => readFile(resolve(output, file))));
    await run(['deploy', frozen.main, '--config', frozenPath]);
    const after = await Promise.all(['worker.js', 'worker.js.map'].map(file => readFile(resolve(output, file))));
    assert.deepEqual(after[0], before[0], 'Worker code must remain identical');
    assert.deepEqual(after[1], before[1], 'Source map must remain identical with the same output directory');
  } finally {
    assert.ok(resolve(root).startsWith(resolve(tmpdir()) + (process.platform === 'win32' ? '\\' : '/')));
    await rm(root, { recursive: true, force: true });
  }
});

for (const failedStage of ['Application tests', 'Web build', 'Wrangler dry run', 'Cloudflare deployment']) {
  test(`failure at ${failedStage} stops later steps and never probes the live site`, async () => {
    const h = harness();
    h.options.run = async input => { h.runs.push(input); if (input.stage === failedStage) throw new Error(`${failedStage}: intentional failure`); };
    await assert.rejects(runDeployment(h.options), error => {
      assert.match(error.message, /intentional failure/);
      assert.equal(error.message.includes('Deployment succeeded'), false);
      if (failedStage === 'Cloudflare deployment') assert.match(error.message, /Check Cloudflare deployment status/);
      return true;
    });
    assert.equal(h.runs.at(-1).stage, failedStage); assert.equal(h.probes.length, 0);
  });
}

test('a failed post-deployment probe explicitly reports successful deployment and no rollback', async () => {
  const h = harness({ fetchImpl: async () => redirectResponse('https://unexpected.test') });
  await assert.rejects(runDeployment(h.options), error => {
    assert.match(error.message, /Deployment succeeded, but protection verification failed/);
    assert.match(error.message, /no automatic rollback/); assert.doesNotMatch(error.message, /unexpected|do-not-log-this/); return true;
  });
  assert.equal(h.runs.at(-1).stage, 'Cloudflare deployment');
});

test('prerequisites reject unsupported Node versions before any file access or subprocess', async () => {
  for (const nodeVersion of ['18.20.0', '22.16.0', '23.0.0', 'unknown', 'v24.0.0']) {
    const h = harness({ nodeVersion }); await assert.rejects(runDeployment(h.options), /Node.js 24 or newer/);
    assert.equal(h.reads.length, 0); assert.equal(h.runs.length, 0);
  }
});

test('missing root, web or npm dependencies stop before tests with installation instructions', async () => {
  for (const [missing, message] of [
    ['node_modules/wrangler/bin/wrangler.js', /Run npm ci from the repository root/],
    ['apps/client/node_modules/@dcloudio/vite-plugin-uni/bin/uni.js', /npm ci --prefix apps\/client/],
    ['tooling with spaces/npm-cli.js', /npm CLI could not be found/]
  ]) {
    const h = harness(); h.options.fileExists = path => path !== resolve(h.root, missing);
    await assert.rejects(runDeployment(h.options), message); assert.equal(h.runs.length, 0); assert.equal(h.probes.length, 0);
  }
  for (const npm_execpath of [undefined, 'npm-cli.js']) {
    const h = harness({ env: { npm_execpath } }); await assert.rejects(runDeployment(h.options), /npm CLI could not be found/);
    assert.equal(h.runs.length, 0);
  }
});

test('unreadable or invalid configuration and account mismatch fail before subprocess execution', async () => {
  for (const readText of [() => { throw new Error('private file path'); }, () => '{broken json']) {
    const h = harness({ readText }); await assert.rejects(runDeployment(h.options), /Cannot read wrangler.jsonc/); assert.equal(h.runs.length, 0);
  }
  const h = harness(); h.options.env.CLOUDFLARE_ACCOUNT_ID = 'c'.repeat(32);
  await assert.rejects(runDeployment(h.options), /differs from wrangler/); assert.equal(h.runs.length, 0);
  const implicit = harness(); implicit.options.env.CLOUDFLARE_ENV = 'production';
  await assert.rejects(runDeployment(implicit.options), /Unset CLOUDFLARE_ENV/);
  assert.equal(implicit.runs.length, 0); assert.equal(implicit.frozen.length, 0);
});

test('protection probes are anonymous, bounded, manual redirects and cancel bodies without reading them', async () => {
  const config = configFixture(), calls = []; let cancelled = 0;
  await verifyProtection({ origin: config.vars.APP_ORIGIN, issuer: config.vars.ACCESS_ISSUER, fetchImpl: async (url, init) => {
    calls.push(url.pathname);
    assert.equal(url.origin, config.vars.APP_ORIGIN); assert.equal(url.search, '');
    assert.equal(init.method, 'GET'); assert.equal(init.redirect, 'manual'); assert.equal(init.credentials, 'omit');
    assert.equal(init.cache, 'no-store'); assert.equal(init.headers, undefined); assert.ok(init.signal instanceof AbortSignal);
    assert.equal(init.signal.aborted, false);
    return redirectResponse(config.vars.ACCESS_ISSUER, { onCancel: () => cancelled++ });
  } });
  assert.deepEqual(calls, expectedPaths); assert.equal(cancelled, 4);
});

test('valid temporary Access redirect statuses are accepted', async () => {
  const config = configFixture(); let index = 0;
  await verifyProtection({ origin: config.vars.APP_ORIGIN, issuer: config.vars.ACCESS_ISSUER,
    fetchImpl: async () => redirectResponse(config.vars.ACCESS_ISSUER, { status: [302, 303, 307, 308][index++] }) });
  assert.equal(index, 4);
});

test('protection probes reject exposed content, wrong destinations and sign-in paths without leaking URLs', async () => {
  const config = configFixture();
  const invalid = [
    { status: 200 }, { status: 401 }, { status: 301 },
    { location: null }, { location: '/cdn-cgi/access/login/test' },
    { location: 'http://household-test.cloudflareaccess.com/cdn-cgi/access/login/test?secret=private' },
    { location: 'https://household-test.cloudflareaccess.com.attacker.test/cdn-cgi/access/login/test?secret=private' },
    { location: `${config.vars.ACCESS_ISSUER}/some-other-page?secret=private` },
    { location: `${config.vars.ACCESS_ISSUER}/cdn-cgi/access/login-wrong/test?secret=private` },
    { location: 'https://user:private@household-test.cloudflareaccess.com/cdn-cgi/access/login/test' }
  ];
  for (const options of invalid) {
    let called = 0, cancelled = 0;
    await assert.rejects(verifyProtection({ origin: config.vars.APP_ORIGIN, issuer: config.vars.ACCESS_ISSUER, fetchImpl: async () => {
      called++; return redirectResponse(config.vars.ACCESS_ISSUER, { ...options, onCancel: () => cancelled++ });
    } }), error => {
      assert.match(error.message, /expected the configured Access sign-in redirect/);
      assert.doesNotMatch(error.message, /private|secret=|do-not-log-this|https:\/\//); return true;
    });
    assert.equal(called, 1); assert.equal(cancelled, 1);
  }
});

test('network failures reveal only the checked route and stop subsequent probes', async () => {
  const config = configFixture(); let called = 0;
  await assert.rejects(verifyProtection({ origin: config.vars.APP_ORIGIN, issuer: config.vars.ACCESS_ISSUER,
    fetchImpl: async () => { called++; throw new Error('https://private.test/?token=never-display'); }
  }), error => {
    assert.match(error.message, /check failed for \/: request unavailable or timed out/);
    assert.doesNotMatch(error.message, /never-display|private.test/); return true;
  });
  assert.equal(called, 1);
});

test('the protection request timeout aborts a stalled fetch', async () => {
  const config = configFixture(); let aborted = false;
  await assert.rejects(verifyProtection({ origin: config.vars.APP_ORIGIN, issuer: config.vars.ACCESS_ISSUER, timeoutMs: 5,
    fetchImpl: async (_url, { signal }) => new Promise((resolveFetch, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout was not enforced')), 1_000);
      signal.addEventListener('abort', () => { aborted = true; clearTimeout(timer); reject(signal.reason); }, { once: true });
    })
  }), /request unavailable or timed out/);
  assert.equal(aborted, true);
});

test('a rejected body cancellation does not expose its error or fail a valid protection check', async () => {
  const config = configFixture();
  await verifyProtection({ origin: config.vars.APP_ORIGIN, issuer: config.vars.ACCESS_ISSUER, fetchImpl: async () => {
    const response = redirectResponse(config.vars.ACCESS_ISSUER);
    response.body.cancel = async () => { throw new Error('private response body cleanup error'); }; return response;
  } });
});

test('the real process runner preserves literal arguments and reports child failures', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'deploy process paths with spaces '));
  try {
    const argument = 'literal value & (not a shell command) [with spaces]';
    await runProcess({ stage: 'Safe child check', command: process.execPath,
      args: ['-e', 'process.exit(process.argv[1] === process.env.EXPECT_LITERAL && process.cwd() === process.env.EXPECT_CWD ? 0 : 9)', argument],
      cwd, env: { ...process.env, EXPECT_LITERAL: argument, EXPECT_CWD: cwd } });
    await assert.rejects(runProcess({ stage: 'Expected child failure', command: process.execPath,
      args: ['-e', 'process.exit(7)'], cwd, env: process.env }), /Expected child failure failed \(exit 7\)/);
    await assert.rejects(runProcess({ stage: 'Missing executable', command: join(cwd, 'does-not-exist'),
      args: [], cwd, env: process.env }), /Missing executable could not start/);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
