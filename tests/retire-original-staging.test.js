import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join, sep } from 'node:path';
import { retireOriginalStaging, RETIRED_STAGING as target } from '../tools/retire-original-staging.js';

const accountPath = `/client/v4/accounts/${target.accountId}`;
const ok = (result, result_info) => Response.json({ success: true, result, ...(result_info ? { result_info } : {}) });
const absent = () => Response.json({ success: false, errors: [{ code: 10007 }] }, { status: 404 });
async function harness(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'coliving-retire-'));
  await mkdir(join(root, '.private'));
  t.after(async () => {
    const path = resolve(root), prefix = resolve(tmpdir()) + sep + 'coliving-retire-';
    assert.ok(path.startsWith(prefix)); await rm(path, { recursive: true, force: true });
  });
  const current = { worker: true, namespace: true, database: true };
  const calls = [], runs = [], mutations = [];
  const bindings = [{ name: 'DB', type: 'd1', id: target.databaseId },
    { name: 'HOUSEHOLD_API', type: 'durable_object_namespace', namespace_id: target.namespaceId, class_name: target.className }];
  const namespace = { id: target.namespaceId, script: target.worker, class: target.className };
  const database = { uuid: target.databaseId, name: target.worker };
  const otherWorkers = [{ id: 'coliving-calculator' }, { id: 'coliving-calculator-v3-staging' }];
  const otherBindings = new Map(otherWorkers.map(worker => [worker.id, [{ name: 'DB', type: 'd1', id: `current-${worker.id}` }]]));
  const extraNamespaces = options.manyNamespaces ? Array.from({ length: 101 }, (_, n) => ({ id: `unrelated-${n}`, script: `unrelated-${n}`, class: 'Other' })) : [];
  const state = { current, bindings, namespace, database, otherWorkers, otherBindings, extraNamespaces, migrationTag: 'household-api-v1' };
  options.change?.(state);
  async function fetchImpl(value, request) {
    const url = new URL(value), path = url.pathname.slice(accountPath.length), method = request.method;
    assert.equal(url.origin, 'https://api.cloudflare.com'); assert.ok(url.pathname.startsWith(accountPath));
    assert.equal(request.headers.authorization, 'Bearer synthetic-test-token'); assert.equal(request.redirect, 'error');
    calls.push({ method, path, page: url.searchParams.get('page') });
    if (options.response) { const response = options.response({ path, method, url, state }); if (response) return response; }
    if (method === 'GET' && path === '/workers/durable_objects/namespaces') {
      const rows = [...extraNamespaces, ...(current.namespace ? [namespace] : [])], page = Number(url.searchParams.get('page') || 1), perPage = Number(url.searchParams.get('per_page'));
      return ok(rows.slice((page - 1) * perPage, page * perPage), { page, per_page: perPage, total_count: rows.length, total_pages: Math.ceil(rows.length / perPage) });
    }
    if (method === 'GET' && path === '/workers/scripts') return ok([...otherWorkers, ...(current.worker ? [{ id: target.worker }] : [])]);
    if (method === 'GET' && path === `/workers/scripts/${target.worker}/settings`) return current.worker ? ok({ bindings, migration_tag: state.migrationTag }) : absent();
    if (method === 'GET' && path === `/d1/database/${target.databaseId}`) return current.database ? ok(database) : absent();
    const otherId = /^\/workers\/scripts\/([^/]+)\/settings$/.exec(path)?.[1];
    if (method === 'GET' && otherId && otherBindings.has(decodeURIComponent(otherId))) return ok({ bindings: otherBindings.get(decodeURIComponent(otherId)) });
    if (method === 'DELETE' && path === `/workers/scripts/${target.worker}`) {
      mutations.push('delete-worker'); if (!options.keepWorker) current.worker = false;
      return new Response(null, { status: 204 });
    }
    if (method === 'DELETE' && path === `/d1/database/${target.databaseId}`) {
      mutations.push('delete-database'); if (!options.keepDatabase) current.database = false;
      return ok(null);
    }
    assert.fail(`Unexpected request ${method} ${path}`);
  }
  async function run(command) {
    runs.push(command); mutations.push('delete-namespace');
    assert.equal(command.command, process.execPath); assert.equal(command.cwd, root);
    const configPath = command.args[command.args.indexOf('--config') + 1], config = JSON.parse(await readFile(configPath, 'utf8'));
    assert.equal(config.name, target.worker); assert.equal(config.account_id, target.accountId);
    assert.equal(config.workers_dev, false); assert.equal(config.preview_urls, false); assert.deepEqual(config.durable_objects.bindings, []);
    assert.deepEqual(config.migrations.at(-1), { tag: 'retire-original-staging-v1', deleted_classes: [target.className] });
    assert.equal(config.d1_databases, undefined); assert.equal(command.args.includes('--no-autoconfig'), true);
    const source = await readFile(config.main, 'utf8'); assert.match(source, /status: 410/); assert.doesNotMatch(source, /DurableObject|class HouseholdApi/);
    if (options.runFails) throw new Error('Synthetic deployment failure');
    bindings.splice(0); state.migrationTag = 'retire-original-staging-v1';
    if (!options.keepNamespace) current.namespace = false;
  }
  const operator = extra => retireOriginalStaging({ apply: true, output: '.private/evidence', root, env: {}, fetchImpl,
    token: async () => 'synthetic-test-token', run, ...extra });
  return { root, state, calls, runs, mutations, operator };
}

test('dry run inventories only the pinned original staging resources and writes reviewable evidence', async t => {
  const h = await harness(t), result = await h.operator({ apply: false });
  assert.equal(result.applied, false); assert.deepEqual(result.before, { workerPresent: true, namespacePresent: true, databasePresent: true });
  assert.deepEqual(h.mutations, []); assert.equal(h.runs.length, 0); assert.ok(h.calls.every(row => row.method === 'GET'));
  const evidence = JSON.parse(await readFile(join(h.root, '.private/evidence/before.json'), 'utf8'));
  assert.deepEqual(evidence.target, target); assert.deepEqual(evidence.before, result.before);
});

test('binding, database, namespace and additional-class ownership drift stop before any mutation', async t => {
  for (const change of [
    s => s.bindings[0].id = 'current-production-id', s => s.bindings[0].name = 'ANOTHER_DB',
    s => s.bindings[1].namespace_id = 'current-namespace', s => s.bindings[1].name = 'ANOTHER_OBJECT',
    s => s.bindings[1].class_name = 'AnotherClass', s => s.bindings[1].script_name = 'another-worker',
    s => s.database.name = 'coliving-calculator-household', s => s.database.uuid = 'current-production-id',
    s => s.namespace.script = 'coliving-calculator', s => s.namespace.class = 'OtherClass',
    s => s.extraNamespaces.push({ id: 'new-owned-namespace', script: target.worker, class: 'NewClass' }),
  ]) {
    const h = await harness(t, { change }); await assert.rejects(h.operator(), /changed|additional namespace/);
    assert.deepEqual(h.mutations, []); assert.ok(h.calls.every(row => row.method === 'GET'));
  }
});

test('other Worker references by D1 ID, namespace ID, script name or service binding block retirement', async t => {
  for (const binding of [{ type: 'd1', id: target.databaseId }, { type: 'durable_object_namespace', namespace_id: target.namespaceId },
    { type: 'durable_object_namespace', script_name: target.worker, class_name: target.className }, { type: 'service', service: target.worker }]) {
    const h = await harness(t, { change: s => s.otherBindings.get('coliving-calculator').push(binding) });
    await assert.rejects(h.operator(), /Another Worker references/); assert.deepEqual(h.mutations, []);
  }
});

test('complete namespace pagination precedes class deletion, then exact Worker and D1 deletion and confirmed absence', async t => {
  const h = await harness(t, { manyNamespaces: true }), result = await h.operator();
  assert.equal(result.applied, true); assert.deepEqual(result.final, { workerPresent: false, namespacePresent: false, databasePresent: false });
  assert.deepEqual(h.mutations, ['delete-namespace', 'delete-worker', 'delete-database']);
  assert.ok(h.calls.some(row => row.path === '/workers/durable_objects/namespaces' && row.page === '2'));
  assert.equal(h.calls.filter(row => row.method === 'DELETE').length, 2);
  assert.deepEqual(h.state.otherWorkers.map(row => row.id), ['coliving-calculator', 'coliving-calculator-v3-staging']);
  const evidence = JSON.parse(await readFile(join(h.root, '.private/evidence/after.json'), 'utf8')); assert.deepEqual(evidence.final, result.final);
});

test('a namespace remaining on a later page stops Worker and D1 deletion after the retirement migration', async t => {
  const h = await harness(t, { manyNamespaces: true, keepNamespace: true });
  await assert.rejects(h.operator(), /Namespace deletion has not been confirmed/);
  assert.deepEqual(h.mutations, ['delete-namespace']); assert.equal(h.state.current.worker, true); assert.equal(h.state.current.database, true);
});

test('failed namespace migration and unconfirmed final absence are never reported as success', async t => {
  const failed = await harness(t, { runFails: true }); await assert.rejects(failed.operator(), /deployment failure/); assert.deepEqual(failed.mutations, ['delete-namespace']);
  for (const option of ['keepWorker', 'keepDatabase']) {
    const h = await harness(t, { [option]: true }); await assert.rejects(h.operator(), /retirement is incomplete/);
    await assert.rejects(readFile(join(h.root, '.private/evidence/after.json')), /ENOENT/);
  }
});

test('missing or malformed inventories and unreadable other Worker settings fail closed', async t => {
  for (const response of [
    ({ path }) => path === '/workers/durable_objects/namespaces' ? absent() : null,
    ({ path }) => path === '/workers/durable_objects/namespaces' ? ok(null) : null,
    ({ path }) => path === '/workers/scripts' ? ok(null) : null,
    ({ path }) => path === '/workers/scripts/coliving-calculator/settings' ? absent() : null,
    ({ path }) => path === '/workers/scripts/coliving-calculator/settings' ? ok({}) : null,
  ]) {
    const h = await harness(t, { response }); await assert.rejects(h.operator()); assert.deepEqual(h.mutations, []);
  }
});

test('an already absent target is verified without deletion and conflicting account selection never makes requests', async t => {
  const absentTarget = await harness(t, { change: s => Object.assign(s.current, { worker: false, namespace: false, database: false }) });
  assert.deepEqual((await absentTarget.operator()).final, { workerPresent: false, namespacePresent: false, databasePresent: false }); assert.deepEqual(absentTarget.mutations, []);
  const conflicting = await harness(t); await assert.rejects(conflicting.operator({ env: { CLOUDFLARE_ACCOUNT_ID: 'wrong-account' } }), /Conflicting/);
  assert.deepEqual(conflicting.calls, []); assert.deepEqual(conflicting.mutations, []);
});

test('a failed Worker deletion resumes from the exact retirement tombstone without reapplying its class migration', async t => {
  let failWorkerDeletion = true;
  const h = await harness(t, { response: ({ path, method }) => {
    if (method === 'DELETE' && path === `/workers/scripts/${target.worker}` && failWorkerDeletion) {
      failWorkerDeletion = false;
      return Response.json({ success: false, errors: [{ code: 10000 }] }, { status: 503 });
    }
  } });
  await assert.rejects(h.operator(), /Cloudflare DELETE failed/);
  assert.equal(h.state.current.namespace, false); assert.equal(h.state.current.worker, true); assert.equal(h.state.current.database, true);
  assert.equal(h.state.migrationTag, 'retire-original-staging-v1'); assert.deepEqual(h.state.bindings, []);
  const replay = await h.operator({ output: '.private/replay' });
  assert.deepEqual(replay.final, { workerPresent: false, namespacePresent: false, databasePresent: false });
  assert.equal(h.runs.length, 1); assert.deepEqual(h.mutations, ['delete-namespace', 'delete-worker', 'delete-database']);
  const evidence = JSON.parse(await readFile(join(h.root, '.private/replay/before.json'), 'utf8'));
  assert.equal(evidence.retirementTombstone, true);
});

test('eventual namespace deletion can be confirmed on a later run before deleting the tombstone Worker and D1', async t => {
  const h = await harness(t, { keepNamespace: true });
  await assert.rejects(h.operator(), /Namespace deletion has not been confirmed/);
  assert.equal(h.state.migrationTag, 'retire-original-staging-v1'); assert.deepEqual(h.state.bindings, []);
  await assert.rejects(h.operator({ output: '.private/still-pending' }), /bindings changed/);
  assert.deepEqual(h.mutations, ['delete-namespace'], 'a visible owned namespace still blocks deletion');
  h.state.current.namespace = false;
  const replay = await h.operator({ output: '.private/confirmed' });
  assert.deepEqual(replay.final, { workerPresent: false, namespacePresent: false, databasePresent: false });
  assert.equal(h.runs.length, 1);
});

test('an absent Worker and namespace with the pinned D1 remaining finish by deleting only that database', async t => {
  const h = await harness(t, { change: state => Object.assign(state.current, { worker: false, namespace: false }) });
  const replay = await h.operator();
  assert.deepEqual(replay.final, { workerPresent: false, namespacePresent: false, databasePresent: false });
  assert.equal(h.runs.length, 0); assert.deepEqual(h.mutations, ['delete-database']);
});

test('tombstone replay still rejects unknown settings, database identities and other Worker references', async t => {
  const changes = [
    state => { state.migrationTag = 'unrecognized-retirement'; },
    state => { state.bindings.push({ type: 'plain_text', name: 'UNREVIEWED', text: 'changed' }); },
    state => { state.current.namespace = true; },
    state => { state.extraNamespaces.push({ id: 'another-namespace', script: target.worker, class: 'Other' }); },
    state => { state.database.uuid = 'wrong-database'; },
    state => { state.otherBindings.get('coliving-calculator').push({ type: 'd1', id: target.databaseId }); },
    state => { state.otherBindings.get('coliving-calculator-v3-staging').push({ type: 'service', service: target.worker }); },
  ];
  for (const change of changes) {
    const h = await harness(t, { change: state => {
      state.current.namespace = false; state.bindings.splice(0); state.migrationTag = 'retire-original-staging-v1'; change(state);
    } });
    await assert.rejects(h.operator()); assert.deepEqual(h.mutations, []); assert.equal(h.runs.length, 0);
  }
});
