import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { operatorToken, runExportProcess, privateOutput } from './migration/billing-v3-operator.js';

export const RETIRED_STAGING = Object.freeze({ accountId: 'c9d3f72f5fb5c3a9a49c36259bfb50ae', worker: 'coliving-calculator-staging',
  databaseId: 'd2b4ab99-50ec-4d2d-990d-911abc7b870f', namespaceId: 'f713e3f77bed4acebd740070d2e28170', className: 'HouseholdApi' });
const RETIREMENT_TAG = 'retire-original-staging-v1';

export async function retireOriginalStaging({ apply = false, output, root = process.cwd(), env = process.env,
  fetchImpl = fetch, token = operatorToken, run = runExportProcess } = {}) {
  if (env.CLOUDFLARE_ENV || env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_ACCOUNT_ID !== RETIRED_STAGING.accountId) throw new Error('Conflicting Cloudflare environment.');
  const directory = privateOutput(output, root);
  // Reserve a new evidence directory before any external mutation.
  await mkdir(directory);
  const bearer = await token({ root, env }), target = RETIRED_STAGING;
  async function api(path, method = 'GET', { allowMissing = false, includeInfo = false } = {}) {
    const response = await fetchImpl(`https://api.cloudflare.com/client/v4/accounts/${target.accountId}${path}`, {
      method, redirect: 'error', signal: AbortSignal.timeout(30000), headers: { authorization: `Bearer ${bearer}` } });
    if (response.status === 404 && allowMissing) return null;
    const raw = await response.text();
    if (response.ok && method === 'DELETE' && !raw) return null;
    let body;
    try { body = JSON.parse(raw); } catch { throw new Error(`Cloudflare ${method} returned an unreadable response (HTTP ${response.status}).`); }
    if (!response.ok || body.success !== true) throw new Error(`Cloudflare ${method} failed (HTTP ${response.status}; codes ${body.errors?.map(row => row.code).join(',') || 'unknown'}).`);
    return includeInfo ? body : body.result;
  }
  async function listNamespaces() {
    const rows = [], ids = new Set();
    for (let page = 1; page <= 1000; page++) {
      const body = await api(`/workers/durable_objects/namespaces?per_page=100&page=${page}`, 'GET', { includeInfo: true });
      if (!Array.isArray(body.result) || body.result.some(row => typeof row.id !== 'string' || ids.has(row.id))
        || new Set(body.result.map(row => row.id)).size !== body.result.length) throw new Error('Incomplete or repeated namespace inventory.');
      for (const row of body.result) { rows.push(row); ids.add(row.id); }
      const info = body.result_info;
      if (info?.page !== undefined && info.page !== page) throw new Error('Namespace inventory page changed.');
      if (info?.total_pages !== undefined && (!Number.isSafeInteger(info.total_pages) || info.total_pages < 0 || Math.max(1, info.total_pages) < page)) throw new Error('Invalid namespace inventory pagination.');
      if (info?.total_count !== undefined && (!Number.isSafeInteger(info.total_count) || info.total_count < rows.length)) throw new Error('Invalid namespace inventory count.');
      const complete = info?.total_pages !== undefined ? page === Math.max(1, info.total_pages)
        : info?.total_count !== undefined ? rows.length === info.total_count : body.result.length < 100;
      if (complete) {
        if (info?.total_count !== undefined && rows.length !== info.total_count) throw new Error('Namespace inventory count changed.');
        return rows;
      }
      if (!body.result.length) throw new Error('Incomplete namespace inventory.');
    }
    throw new Error('Namespace inventory exceeds the reviewed page budget.');
  }
  const settings = await api(`/workers/scripts/${target.worker}/settings`, 'GET', { allowMissing: true });
  const namespaces = await listNamespaces();
  const namespace = namespaces?.find(row => row.id === target.namespaceId);
  const database = await api(`/d1/database/${target.databaseId}`, 'GET', { allowMissing: true });
  if (namespace && (namespace.script !== target.worker || namespace.class !== target.className)) throw new Error('Original staging namespace ownership changed.');
  if (namespaces.some(row => row.script === target.worker && row.id !== target.namespaceId)) throw new Error('Original staging owns an additional namespace; ownership review is required.');
  if (database && (database.name !== target.worker || database.uuid !== target.databaseId)) throw new Error('Original staging database identity changed.');
  const tombstone = Boolean(settings && settings.migration_tag === RETIREMENT_TAG
    && Array.isArray(settings.bindings) && settings.bindings.length === 0 && !namespace);
  if (settings && !tombstone) {
    const db = settings.bindings?.filter(row => row.type === 'd1'), objects = settings.bindings?.filter(row => row.type === 'durable_object_namespace');
    if (db?.length !== 1 || db[0].name !== 'DB' || db[0].id !== target.databaseId || objects?.length !== 1 || objects[0].name !== 'HOUSEHOLD_API' || objects[0].namespace_id !== target.namespaceId
      || objects[0].class_name !== target.className || objects[0].script_name && objects[0].script_name !== target.worker || !namespace) throw new Error('Original staging bindings changed.');
  } else if (!settings && namespace) throw new Error('An orphaned namespace needs ownership review; nothing was deleted.');
  const workers = await api('/workers/scripts');
  if (!Array.isArray(workers) || workers.some(worker => typeof worker.id !== 'string') || new Set(workers.map(worker => worker.id)).size !== workers.length) throw new Error('Incomplete Worker inventory.');
  for (const worker of workers) {
    if (worker.id === target.worker) continue;
    const other = await api(`/workers/scripts/${encodeURIComponent(worker.id)}/settings`);
    if (!Array.isArray(other?.bindings)) throw new Error('Incomplete Worker binding inventory.');
    if (other.bindings.some(row => row.namespace_id === target.namespaceId || row.script_name === target.worker
      || row.type === 'd1' && row.id === target.databaseId || row.type === 'service' && row.service === target.worker)) throw new Error('Another Worker references original staging resources.');
  }
  const before = { workerPresent: Boolean(settings), namespacePresent: Boolean(namespace), databasePresent: Boolean(database) };
  await writeFile(resolve(directory, 'before.json'), JSON.stringify({ target, before, retirementTombstone: tombstone, checkedAt: new Date().toISOString() }, null, 2), { flag: 'wx' });
  if (!apply) return { applied: false, target, before };
  if (settings) {
    if (!tombstone) {
      const source = resolve(directory, 'retire-worker.mjs'), configPath = resolve(directory, 'retire.jsonc');
      await writeFile(source, "export default { fetch() { return new Response('Retired', { status: 410 }); } };\n", { flag: 'wx' });
      await writeFile(configPath, JSON.stringify({ name: target.worker, account_id: target.accountId, main: source,
        compatibility_date: '2026-10-12', workers_dev: false, preview_urls: false, durable_objects: { bindings: [] },
        migrations: [{ tag: 'household-api-v1', new_sqlite_classes: [target.className] },
          { tag: RETIREMENT_TAG, deleted_classes: [target.className] }] }, null, 2), { flag: 'wx' });
      await run({ command: process.execPath, args: [resolve(root, 'node_modules/wrangler/bin/wrangler.js'), 'deploy', source, '--config', configPath, '--no-autoconfig'], cwd: root, env });
    }
    const afterMigration = await listNamespaces();
    if (afterMigration.some(row => row.id === target.namespaceId || row.script === target.worker)) throw new Error('Namespace deletion has not been confirmed; Worker and D1 deletion stopped.');
    await api(`/workers/scripts/${target.worker}`, 'DELETE', { allowMissing: true });
  }
  if (database) await api(`/d1/database/${target.databaseId}`, 'DELETE', { allowMissing: true });
  const final = { workerPresent: Boolean(await api(`/workers/scripts/${target.worker}/settings`, 'GET', { allowMissing: true })),
    namespacePresent: (await listNamespaces()).some(row => row.id === target.namespaceId),
    databasePresent: Boolean(await api(`/d1/database/${target.databaseId}`, 'GET', { allowMissing: true })) };
  if (Object.values(final).some(Boolean)) throw new Error('Original staging retirement is incomplete.');
  await writeFile(resolve(directory, 'after.json'), JSON.stringify({ target, final, checkedAt: new Date().toISOString() }, null, 2), { flag: 'wx' });
  return { applied: true, target, before, final };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, output] = process.argv.slice(2);
  try {
    if (!['--check', '--apply'].includes(mode) || !output || process.argv.length !== 4) throw new Error('Usage: retire-original-staging.js --check|--apply .private/NEW-EVIDENCE-DIRECTORY');
    console.log(JSON.stringify(await retireOriginalStaging({ apply: mode === '--apply', output })));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
