import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArguments, runDeployment, runProcess, validateConfig, verifyProtection } from '../tools/deploy.js';

const expectedPaths = ['/', '/api/session', '/api/household', '/api/backup'];

function configFixture() {
  return {
    account_id: 'a'.repeat(32), name: 'household-test', main: 'apps/api/index.js',
    workers_dev: true, preview_urls: false,
    vars: {
      APP_ORIGIN: 'https://household-test.example.workers.dev',
      ACCESS_ISSUER: 'https://household-test.cloudflareaccess.com', ACCESS_AUD: 'b'.repeat(64)
    },
    assets: {
      directory: 'apps/client/dist/build/h5', binding: 'ASSETS',
      not_found_handling: 'single-page-application', run_worker_first: ['/api', '/api/*']
    },
    d1_databases: [{ binding: 'DB', database_name: 'household-test', database_id: '11111111-2222-3333-4444-555555555555' }]
  };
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
  const runs = [], probes = [], logs = [], reads = [];
  const options = {
    root, nodeVersion: '24.0.0', env: { npm_execpath: npm },
    readText: path => { reads.push(path); return JSON.stringify(config); },
    fileExists: () => true,
    run: async input => { runs.push(input); },
    fetchImpl: async (url, init) => {
      probes.push({ url, init }); return redirectResponse(config.vars.ACCESS_ISSUER);
    },
    log: line => logs.push(line), ...overrides
  };
  return { config, root, npm, options, runs, probes, logs, reads };
}

test('deployment arguments allow only normal deployment, check and help', () => {
  assert.deepEqual(parseArguments([]), { check: false });
  assert.deepEqual(parseArguments(['--check']), { check: true });
  assert.deepEqual(parseArguments(['--help']), { help: true });
  for (const args of [['--env', 'staging'], ['--name', 'different-worker'], ['--check', '--check'], ['--dry-run'], ['--check', '--env', 'production']]) {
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
});

test('invalid account, Worker entry, assets, D1 and protection configuration are rejected', () => {
  const invalid = [
    config => { delete config.account_id; },
    config => { config.account_id = 'not-an-account'; },
    config => { config.name = '../different-worker'; },
    config => { config.main = 'other/index.js'; },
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
  const deployArgs = [wrangler, 'deploy', '--config', resolve(h.root, 'wrangler.jsonc'), '--no-autoconfig'];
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
