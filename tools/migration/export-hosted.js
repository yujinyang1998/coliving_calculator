import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { DatabaseSync, constants as sqlite } from 'node:sqlite';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJSON } from './backup-format.js';
import { privateOutput } from './hosted-backup-cli.js';
import { createHostedBackup, hostedBackupSummary, PRODUCTION_ACCOUNT_ID, PRODUCTION_DATABASE_ID,
  PRODUCTION_DATABASE_NAME, PRODUCTION_WORKER } from './hosted-backup.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const origin = 'https://coliving-calculator.yujinyang1998.workers.dev';
const source = { accountId: PRODUCTION_ACCOUNT_ID, databaseId: PRODUCTION_DATABASE_ID,
  databaseName: PRODUCTION_DATABASE_NAME, worker: PRODUCTION_WORKER, origin };
const MAX_EXPORT_BYTES = 20_000_000;
const shaBytes = bytes => createHash('sha256').update(bytes).digest('hex');

// One statement captures financial state, identity mappings and receipt metadata
// together. It contains no interpolated input or write statements.
export const HOSTED_CAPTURE_SQL = `SELECT json_object(
  'databaseSchemaVersion',(SELECT version FROM schema_metadata WHERE id=1),
  'householdCount',(SELECT COUNT(*) FROM households),
  'household',json((SELECT json_object('id',id,'revision',revision,'state_json',state_json,'created_at',created_at,'updated_at',updated_at) FROM households LIMIT 1)),
  'identities',json((SELECT json_group_array(json_object('email',email,'household_id',household_id,'member_id',member_id,'issuer',issuer,'subject',subject,'active',active)) FROM (SELECT * FROM identity_memberships ORDER BY email COLLATE NOCASE))),
  'migrationReceipts',json((SELECT json_group_array(json_object('household_id',household_id,'migration_id',migration_id,'source_checksum',source_checksum,'imported_revision',imported_revision,'imported_at',imported_at)) FROM (SELECT * FROM migration_receipts ORDER BY household_id)))
) AS capture;`;

export function validateProductionExportConfig(config, env = {}) {
  const db = config?.d1_databases;
  if (config?.account_id !== PRODUCTION_ACCOUNT_ID || config.name !== PRODUCTION_WORKER || config.vars?.APP_ORIGIN !== origin
    || config.vars?.APP_ENV === 'staging' || !Array.isArray(db) || db.length !== 1 || db[0].binding !== 'DB'
    || db[0].database_id !== PRODUCTION_DATABASE_ID || db[0].database_name !== PRODUCTION_DATABASE_NAME
    || env.CLOUDFLARE_ENV
    || env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_ACCOUNT_ID !== PRODUCTION_ACCOUNT_ID) {
    throw new Error('Hosted export is pinned to the existing production account, Worker and D1 database. Review configuration; no export was attempted.');
  }
  return { ...source };
}

function validateCapture(capture) {
  if (capture?.databaseSchemaVersion !== 2 || capture.householdCount !== 1) throw new Error('Expected schema 2 with exactly one hosted household. Review database scope before continuing.');
  // Validation also checks the row/aggregate revision and every identity scope.
  createHostedBackup({ ...capture, source });
  return capture;
}

/** Loads only an operator export into transient memory, never a file-backed DB.
 * The authorizer denies attachments, filesystem escapes, triggers and unknown
 * tables/functions. The original SQL is retained regardless of validation. */
export function inspectHostedSQL(sqlText) {
  if (typeof sqlText !== 'string' || Buffer.byteLength(sqlText) > MAX_EXPORT_BYTES) throw new Error('Hosted SQL export is missing or exceeds the reviewed scope.');
  const db = new DatabaseSync(':memory:', { allowExtension: false });
  try {
    if (typeof db.setAuthorizer !== 'function') throw new Error('Use current Node.js 24 with SQLite authorizer support before validating a hosted SQL export.');
    const tables = new Set(['households', 'identity_memberships', 'migration_receipts', 'schema_metadata', 'd1_migrations', 'sqlite_sequence']);
    const safeFunctions = new Set(['json_valid', 'length', 'json_object', 'json', 'json_group_array', 'count', 'like']);
    db.setAuthorizer((action, first, second) => {
      if ([sqlite.SQLITE_SELECT, sqlite.SQLITE_READ, sqlite.SQLITE_TRANSACTION, sqlite.SQLITE_SAVEPOINT].includes(action)) return sqlite.SQLITE_OK;
      if (action === sqlite.SQLITE_PRAGMA && first === 'defer_foreign_keys' && ['TRUE', 'ON', '1'].includes(String(second).toUpperCase())) return sqlite.SQLITE_OK;
      if (action === sqlite.SQLITE_FUNCTION && safeFunctions.has(String(second || first).toLowerCase())) return sqlite.SQLITE_OK;
      if ([sqlite.SQLITE_CREATE_TABLE, sqlite.SQLITE_INSERT].includes(action) && (tables.has(first) || first === 'sqlite_master')) return sqlite.SQLITE_OK;
      if (action === sqlite.SQLITE_CREATE_INDEX && tables.has(second)) return sqlite.SQLITE_OK;
      if (action === sqlite.SQLITE_UPDATE && first === 'sqlite_master') return sqlite.SQLITE_OK;
      if (action === sqlite.SQLITE_DELETE && first === 'sqlite_sequence') return sqlite.SQLITE_OK;
      return sqlite.SQLITE_DENY;
    });
    db.exec(sqlText);
    const capture = JSON.parse(db.prepare(HOSTED_CAPTURE_SQL).get().capture);
    const objects = db.prepare("SELECT type,name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").all();
    if (objects.some(item => item.type !== 'table' || !tables.has(item.name))) throw new Error('Unexpected database objects in hosted SQL export.');
    return validateCapture(capture);
  } catch (error) {
    if (error.message?.startsWith('Use current Node.js')) throw error;
    throw new Error('Hosted SQL export failed scope or integrity validation. The private export is retained; no data was restored.');
  } finally { db.close(); }
}

export function runExportProcess({ command, args, cwd, env, captureOutput = false }) {
  return new Promise((resolveRun, reject) => {
    let stdout = '', rejected = false;
    const child = spawn(command, args, { cwd, env, stdio: ['ignore', captureOutput ? 'pipe' : 'ignore', 'ignore'], shell: false, windowsHide: true });
    child.stdout?.on('data', chunk => {
      stdout += chunk;
      if (Buffer.byteLength(stdout) > 32000) { rejected = true; child.kill(); reject(new Error('Wrangler authentication output exceeded its expected size. Nothing was logged.')); }
    });
    child.once('error', () => reject(new Error('Wrangler could not start. Run npm ci and check authorization.')));
    child.once('close', code => {
      if (rejected) return;
      if (code !== 0) reject(new Error('Wrangler export/authentication failed. Check npx --no-install wrangler login; private output was suppressed.'));
      else resolveRun(stdout);
    });
  });
}

export async function exportHosted({ outputDirectory, rootPath = root, env = process.env, fetchImpl = fetch,
  readText = path => readFile(path, 'utf8'), fileExists = existsSync, run = runExportProcess,
  createDirectory = async path => { await mkdir(dirname(path), { recursive: true }); await mkdir(path); },
  writePrivate = (path, text) => writeFile(path, text, { flag: 'wx', mode: 0o600 }), now = () => new Date().toISOString() } = {}) {
  const configPath = resolve(rootPath, 'wrangler.jsonc'), config = JSON.parse(await readText(configPath));
  validateProductionExportConfig(config, env);
  const output = privateOutput(outputDirectory || `.private/hosted-backups/${now().replace(/[:.]/g, '-')}`, rootPath);
  const wrangler = resolve(rootPath, 'node_modules/wrangler/bin/wrangler.js');
  if (!fileExists(wrangler)) throw new Error('Install root dependencies with npm ci before exporting.');
  // mkdir without recursive on the final directory refuses every existing backup.
  await createDirectory(output);
  const sqlPath = resolve(output, 'production-d1.sql');
  const frozenConfigPath = resolve(output, 'production-target.jsonc');
  // Freeze the exact reviewed binding so an asynchronous or concurrent edit
  // to the repository config cannot change the export's claimed provenance.
  await writePrivate(frozenConfigPath, JSON.stringify({ name: source.worker, account_id: source.accountId,
    d1_databases: [{ binding: 'DB', database_name: source.databaseName, database_id: source.databaseId }] }, null, 2) + '\n');
  await run({ command: process.execPath, args: [wrangler, 'd1', 'export', 'DB', '--remote', '--config', frozenConfigPath, '--output', sqlPath], cwd: rootPath, env });
  const sqlText = await readText(sqlPath), exported = inspectHostedSQL(sqlText);
  const databaseExport = { sha256: shaBytes(Buffer.from(sqlText)), bytes: Buffer.byteLength(sqlText) };
  let token;
  try {
    const result = JSON.parse(await run({ command: process.execPath, args: [wrangler, 'auth', 'token', '--json'], cwd: rootPath, env, captureOutput: true }));
    if (typeof result.token !== 'string' || result.token.length < 10 || /\s/.test(result.token)) throw new Error();
    token = result.token;
  } catch { throw new Error('Wrangler token could not be obtained safely. Run npx --no-install wrangler login and retry with a new output directory.'); }
  let response, capture;
  try {
    response = await fetchImpl(`https://api.cloudflare.com/client/v4/accounts/${PRODUCTION_ACCOUNT_ID}/d1/database/${PRODUCTION_DATABASE_ID}/query`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000), headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ sql: HOSTED_CAPTURE_SQL }),
    });
    if (!response.ok) throw new Error();
    const text = await response.text(); if (Buffer.byteLength(text) > MAX_EXPORT_BYTES) throw new Error();
    const result = JSON.parse(text);
    if (result.success !== true || result.result?.length !== 1 || result.result[0].results?.length !== 1) throw new Error();
    capture = validateCapture(JSON.parse(result.result[0].results[0].capture));
  } catch { throw new Error('Consistent production read failed. Private SQL export is retained; no household data changed.'); }
  finally { token = undefined; await response?.body?.cancel().catch(() => {}); }
  const capturedAt = now();
  const raw = { source, ...capture, exportedAt: capturedAt, databaseExport };
  await writePrivate(resolve(output, 'production-rows.json'), JSON.stringify(raw, null, 2) + '\n');
  if (canonicalJSON(exported) !== canonicalJSON(capture)) {
    throw new Error('Production changed between SQL export and the consistent read. Both private captures are retained. Investigate and make a new backup; never restore over newer saves.');
  }
  const backup = createHostedBackup(raw), summary = { ...hostedBackupSummary(backup), databaseExport, databaseSchemaVersion: 2, sqlMatchesHostedRead: true };
  await writePrivate(resolve(output, 'production-backup.json'), JSON.stringify(backup, null, 2) + '\n');
  await writePrivate(resolve(output, 'production-summary.json'), JSON.stringify(summary, null, 2) + '\n');
  return { directory: output, ...summary };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length > 3) throw new Error('Usage: node tools/migration/export-hosted.js [new-.private/output-directory]');
    console.log(JSON.stringify(await exportHosted({ outputDirectory: process.argv[2] }), null, 2));
  } catch (error) {
    console.error(error instanceof SyntaxError ? 'A configuration or private capture is not valid JSON.'
      : error.code === 'EEXIST' ? 'Backup directory already exists; preserve it and choose a new output directory.'
        : error.code === 'ENOENT' ? 'Required configuration, tooling or private export file was not found.' : error.message);
    process.exitCode = 1;
  }
}
