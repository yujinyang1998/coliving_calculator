import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { resolve, relative, isAbsolute } from 'node:path';
import { MODEL_CONTRACT, emptyModel, encodeRecord, decodeRecord, columnName } from '../../packages/billing-v3/storage-schema.js';

export const MAINTENANCE_TARGETS = Object.freeze({
  production: Object.freeze({ environment: 'production', accountId: 'c9d3f72f5fb5c3a9a49c36259bfb50ae', databaseId: '6e2c8baf-8468-4bfa-83e2-08313d52f41d', databaseName: 'coliving-calculator-household', worker: 'coliving-calculator', origin: 'https://coliving-calculator.yujinyang1998.workers.dev', config: 'wrangler.billing-v3-production.jsonc', firebaseProjectId: 'coliving-auth-production' }),
  'v3-staging': Object.freeze({ environment: 'v3-staging', accountId: 'c9d3f72f5fb5c3a9a49c36259bfb50ae', databaseId: 'a715fda2-e2a5-4f2e-aa7b-ceeb8a9e1ebc', databaseName: 'coliving-calculator-billing-v3-staging', worker: 'coliving-calculator-v3-staging', origin: 'https://coliving-calculator-v3-staging.yujinyang1998.workers.dev', config: 'wrangler.billing-v3-staging.jsonc', firebaseProjectId: 'coliving-auth-staging' }),
});
export const BILLING_V3_TARGET = MAINTENANCE_TARGETS['v3-staging'];
export const canonicalJSON = value => JSON.stringify((function sort(item) { return Array.isArray(item) ? item.map(sort) : item && typeof item === 'object' ? Object.fromEntries(Object.keys(item).sort().map(key => [key, sort(item[key])])) : item; })(value));
export const hash = value => createHash('sha256').update(canonicalJSON(value)).digest('hex');
export const quote = value => `'${String(value).replaceAll("'", "''")}'`;
export const collectionNames = Object.freeze(Object.keys(MODEL_CONTRACT));
export const fields = name => [...(name === 'household' ? [] : ['household_id', 'ordinal']), ...Object.keys(MODEL_CONTRACT[name].fields).map(columnName)];
export function privateOutput(path, root = process.cwd()) {
  const output = resolve(root, path), child = relative(resolve(root, '.private'), output);
  if (!child || child.startsWith('..') || isAbsolute(child)) throw new Error('Private operator files must be written inside .private/.');
  return output;
}
export function assertMaintenanceTarget(environment, config, env = {}) {
  const target = MAINTENANCE_TARGETS[environment], db = config?.d1_databases;
  if (!target || config?.name !== target.worker || config.account_id !== target.accountId || config.vars?.APP_ORIGIN !== target.origin
    || config.vars?.APP_ENV !== (environment === 'production' ? 'production' : 'staging')
    || config.vars?.AUTH_PROVIDER !== 'firebase' || config.vars?.BILLING_MODEL !== 'v3' || config.vars?.FIREBASE_PROJECT_ID !== target.firebaseProjectId
    || !Array.isArray(db) || db.length !== 1 || db[0].binding !== 'DB' || db[0].database_id !== target.databaseId || db[0].database_name !== target.databaseName
    || env.CLOUDFLARE_ENV || env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_ACCOUNT_ID !== target.accountId) throw new Error('Configuration does not match the pinned Firebase v3 database and Worker target.');
  return { ...target };
}
export function assertBillingV3Target(environment, config, env = {}) {
  if (environment !== 'v3-staging') throw new Error('Choose explicit v3-staging; production and original staging are forbidden.');
  return assertMaintenanceTarget(environment, config, env);
}
export function encodeModel(model) {
  return Object.fromEntries(collectionNames.map(name => [name, (name === 'household' ? [model.household] : model[name]).map((row, index) => encodeRecord(name, row, model.household.id, index))]));
}
function jsonObject(columns) {
  let result = "json('{}')";
  for (let offset = 0; offset < columns.length; offset += 12) result = `json_set(${result},${columns.slice(offset, offset + 12).flatMap(column => [quote(`$.${column}`), column]).join(',')})`;
  return result;
}
export const BILLING_V3_CAPTURE_SQL = `SELECT json_object('format','coliving-billing-v3-capture','version',1,'tables',json_object(${collectionNames.flatMap(name => [quote(name), `(SELECT json_group_array(json(row_json)) FROM (SELECT ${jsonObject(fields(name))} AS row_json FROM ${MODEL_CONTRACT[name].table} ORDER BY ${name === 'household' ? 'id' : 'household_id,ordinal,id'}))`]).join(',')})) AS capture`;
// Remote captures use ordered rows: a household-sized JSON value can exceed
// D1's 2 MB value limit even when every individual record is within its limits.
export const rowCaptureStatements = () => collectionNames.map(name => ({
  sql: `SELECT ${fields(name).join(',')} FROM ${MODEL_CONTRACT[name].table} ORDER BY ${name === 'household' ? 'id' : 'household_id,ordinal,id'}`,
  params: [],
}));
export function captureFromRowResults(results) {
  if (!Array.isArray(results) || results.length !== collectionNames.length || results.some(result => result?.success === false || !Array.isArray(result?.results))) throw new Error('Incomplete current v3 row capture.');
  return { format: 'coliving-billing-v3-capture', version: 1,
    tables: Object.fromEntries(collectionNames.map((name, index) => [name, results[index].results.map(row => ({ ...row }))])) };
}
export async function readBillingV3Capture(target, bearer, query = queryMaintenance) {
  return captureFromRowResults(await query(target, bearer, rowCaptureStatements()));
}
export function decodeBillingV3Capture(capture) {
  if (capture?.format !== 'coliving-billing-v3-capture' || capture.version !== 1 || canonicalJSON(Object.keys(capture.tables || {}).sort()) !== canonicalJSON([...collectionNames].sort()) || capture.tables.household?.length !== 1) throw new Error('Capture must contain one complete thirteen-table household.');
  const model = emptyModel(decodeRecord('household', capture.tables.household[0]));
  for (const name of collectionNames) {
    const rows = capture.tables[name];
    if (!Array.isArray(rows) || rows.some(row => canonicalJSON(Object.keys(row).sort()) !== canonicalJSON(fields(name).sort()) || name !== 'household' && (row.household_id !== model.household.id || !Number.isSafeInteger(row.ordinal) || row.ordinal < 0))) throw new Error('Capture contains missing columns or unrelated household records.');
    if (new Set(rows.map(row => row.id)).size !== rows.length) throw new Error('Capture contains duplicate record identities.');
    for (const row of rows) {
      const decoded = decodeRecord(name, row), encoded = encodeRecord(name, decoded, model.household.id, row.ordinal);
      // JSON whitespace is preserved in raw rows; validation checks decoded types.
      for (const [field, options] of Object.entries(MODEL_CONTRACT[name].fields)) if (!options.json && row[columnName(field)] !== encoded[columnName(field)]) throw new Error('Capture has an invalid typed value.');
    }
    if (name !== 'household') model[name] = [...rows].sort((a, b) => a.ordinal - b.ordinal || a.id.localeCompare(b.id)).map(row => decodeRecord(name, row));
  }
  return model;
}
export function canonicalSchemaSQL(sql) {
  const tokens = String(sql).match(/'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|--[^\r\n]*|\/\*[\s\S]*?\*\/|[A-Za-z_][A-Za-z_0-9]*|\d+(?:\.\d+)?|\S/g) || [];
  return JSON.stringify(tokens.filter(token => !token.startsWith('--') && !token.startsWith('/*') && token !== ';').map(token => token.startsWith("'") ? token : token.startsWith('"') ? token.slice(1, -1).replaceAll('""', '"').toLowerCase() : token.startsWith('`') ? token.slice(1, -1).replaceAll('``', '`').toLowerCase() : token.startsWith('[') ? token.slice(1, -1).toLowerCase() : token.toLowerCase()));
}
export function runExportProcess({ command, args, cwd, env, captureOutput = false }) {
  return new Promise((done, reject) => {
    let stdout = '', rejected = false;
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', captureOutput ? 'pipe' : 'ignore', 'ignore'], shell: false, windowsHide: true });
    child.stdout?.on('data', chunk => { stdout += chunk; if (Buffer.byteLength(stdout) > 32000) { rejected = true; child.kill(); reject(new Error('Operator output exceeded the safe capture size.')); } });
    child.once('error', () => reject(new Error('Wrangler could not start. Check dependencies and authorization.')));
    child.once('close', code => { if (!rejected) code === 0 ? done(stdout) : reject(new Error('Wrangler operation failed; private output was suppressed.')); });
  });
}
export async function operatorToken({ root = process.cwd(), env = process.env, run = runExportProcess } = {}) {
  let token;
  try { token = JSON.parse(await run({ command: process.execPath, args: [resolve(root, 'node_modules/wrangler/bin/wrangler.js'), 'auth', 'token', '--json'], cwd: root, env, captureOutput: true })).token; } catch { /* sanitized below */ }
  if (typeof token !== 'string' || token.length < 10 || /\s/.test(token)) throw new Error('Cloudflare authorization is unavailable. Run npx --no-install wrangler login.');
  return token;
}
export async function queryMaintenance(target, token, statements, { fetchImpl = fetch } = {}) {
  if (!Object.values(MAINTENANCE_TARGETS).some(value => canonicalJSON(value) === canonicalJSON(target))) throw new Error('Unpinned v3 operator target.');
  const batch = typeof statements === 'string' ? [{ sql: statements, params: [] }] : statements;
  if (!Array.isArray(batch) || !batch.length || batch.length > 50 || batch.some(row => typeof row.sql !== 'string' || Buffer.byteLength(row.sql) > 100000 || !Array.isArray(row.params || []) || (row.params || []).length > 100)
    || Buffer.byteLength(JSON.stringify(batch)) > 18000000) throw new Error('Operator request exceeds the reviewed atomic query budget.');
  let response;
  try {
    response = await fetchImpl(`https://api.cloudflare.com/client/v4/accounts/${target.accountId}/d1/database/${target.databaseId}/query`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000), headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(batch.length === 1 ? batch[0] : { batch }) });
    if (!response.ok) throw new Error();
    const raw = await response.text(); if (Buffer.byteLength(raw) > 20000000) throw new Error();
    const result = JSON.parse(raw);
    if (!result.success || !Array.isArray(result.result) || result.result.some(row => row.success === false)) throw new Error();
    return result.result;
  } catch { throw new Error('Pinned v3 database operation failed. Verify current state before retrying a write. Private response details were suppressed.'); }
  finally { await response?.body?.cancel().catch(() => {}); }
}
export async function queryBillingV3(target, token, sql, options) {
  if (canonicalJSON(target) !== canonicalJSON(BILLING_V3_TARGET)) throw new Error('Unpinned isolated v3 staging database.');
  return queryMaintenance(target, token, sql, options);
}
