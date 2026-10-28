import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { readFile, writeFile, mkdir, open } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MODEL_CONTRACT } from '../../packages/billing-v3/storage-schema.js';
import { MAINTENANCE_TARGETS, BILLING_V3_CAPTURE_SQL, canonicalJSON, canonicalSchemaSQL, hash, quote, collectionNames, fields, decodeBillingV3Capture,
  assertMaintenanceTarget, operatorToken, queryMaintenance, privateOutput } from './billing-v3-operator.js';
export * from './billing-v3-operator.js';

export const BASE_MIGRATIONS = Object.freeze(['0001_model.sql', '0002_read_indexes.sql', '0003_preview_payment_index.sql']);
export const CLEANUP_MIGRATION = '0004_remove_legacy_storage.sql';
export const CURRENT_MIGRATIONS = Object.freeze([...BASE_MIGRATIONS, CLEANUP_MIGRATION]);
export const LEGACY_MIGRATIONS = Object.freeze(['0001_schema_metadata.sql', '0002_shared_households.sql', '0003_relational_storage.sql', '0004_balance_party_index.sql']);
const readMigration = name => readFileSync(new URL(`../../database/billing-v3/${name}`, import.meta.url), 'utf8');
const cleanupSQL = readMigration(CLEANUP_MIGRATION);
export const LEGACY_TABLES = Object.freeze([...cleanupSQL.matchAll(/DROP TABLE IF EXISTS ([a-z_]+);/g)].map(match => match[1]));
// Fingerprint of the reviewed legacy schema, not a retained legacy SQL/data archive.
const LEGACY_SCHEMA_HASH = '756d4c5397761eb313a87015dfa38a8ea78a93b40c4db81cf9ed092197419ab4';
export const MIGRATIONS_TABLE_SQL = 'CREATE TABLE IF NOT EXISTS d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT UNIQUE,applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL);';
export const SCHEMA_SQL = "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT IN ('_cf_KV','_cf_METADATA') ORDER BY name";
const schemaJSON = `(SELECT json_group_array(json_object('type',type,'name',name,'tbl_name',tbl_name,'sql',sql)) FROM (${SCHEMA_SQL}))`;
export const MAINTENANCE_CAPTURE_SQL = `SELECT json_object('billing',json((SELECT capture FROM (${BILLING_V3_CAPTURE_SQL}))), 'schema',json(${schemaJSON})) inspection`;
const clone = value => JSON.parse(JSON.stringify(value));
const normalizedSchema = rows => rows.map(row => ({ type: row.type, name: row.name, table: row.tbl_name, sql: canonicalSchemaSQL(row.sql) })).sort((a, b) => a.name.localeCompare(b.name));
export const schemaHash = rows => hash(normalizedSchema(rows));
export function splitSQL(source) {
  const statements = []; let buffer = '';
  for (const line of source.split(/\r?\n/)) {
    if (/^\s*--/.test(line) || !line.trim()) continue;
    buffer += `${line}\n`;
    if (/^\s*CREATE TRIGGER/.test(buffer) ? /END;\s*$/.test(buffer) : /;\s*$/.test(buffer)) { statements.push(buffer.trim()); buffer = ''; }
  }
  if (buffer.trim()) throw new Error('Migration contains an incomplete SQL statement.');
  return statements;
}
export const schemaStatements = () => BASE_MIGRATIONS.flatMap(name => splitSQL(readMigration(name)));
let expected;
export function expectedV3Schema() {
  if (!expected) {
    const db = new DatabaseSync(':memory:', { allowExtension: false });
    try { schemaStatements().forEach(sql => db.exec(sql)); expected = db.prepare(SCHEMA_SQL).all().map(row => ({ ...row })); } finally { db.close(); }
  }
  return clone(expected);
}
export function verifyCurrentSchema(schema, { allowLegacy = true } = {}) {
  const current = schema.filter(row => row.name.startsWith('bv3_') || row.tbl_name.startsWith('bv3_'));
  if (schemaHash(current) !== schemaHash(expectedV3Schema())) throw new Error('Current v3 schema differs from the reviewed 47 objects. No adoption or cleanup is allowed.');
  const legacy = schema.filter(row => !current.includes(row) && row.name !== 'd1_migrations');
  const bookkeeping = schema.find(row => row.name === 'd1_migrations');
  if (bookkeeping && (bookkeeping.type !== 'table' || canonicalSchemaSQL(bookkeeping.sql) !== canonicalSchemaSQL(MIGRATIONS_TABLE_SQL.replace(' IF NOT EXISTS', '')))) throw new Error('Migration bookkeeping schema differs.');
  if (legacy.length && (!allowLegacy || schemaHash(legacy) !== LEGACY_SCHEMA_HASH)) throw new Error(`Unexpected or changed legacy schema (${legacy.map(row => row.name).join(',')}); investigate without deleting it.`);
  return { currentObjects: current.length, legacyTables: legacy.filter(row => row.type === 'table').length, legacySchemaHash: legacy.length ? schemaHash(legacy) : null };
}
export function verifyInspection(inspection, options) {
  const result = verifyCurrentSchema(inspection.schema, options);
  decodeBillingV3Capture(inspection.billing);
  if (!Array.isArray(inspection.foreignKeyErrors) || inspection.foreignKeyErrors.length) throw new Error('Foreign-key verification failed.');
  const names = inspection.receipts || [];
  if (names.some(name => ![...CURRENT_MIGRATIONS, ...LEGACY_MIGRATIONS].includes(name)) || new Set(names).size !== names.length) throw new Error('Unknown migration receipt; no adoption or cleanup is allowed.');
  if (names.includes(CLEANUP_MIGRATION) && (result.legacyTables || LEGACY_MIGRATIONS.some(name => names.includes(name)))) throw new Error('Cleanup receipt contradicts retained legacy storage.');
  return result;
}
const rowCaptureStatements = () => collectionNames.map(name => ({
  sql: `SELECT ${fields(name).join(',')} FROM ${MODEL_CONTRACT[name].table} ORDER BY ${name === 'household' ? 'id' : 'household_id,ordinal,id'}`,
  params: [],
}));
function captureFromRowResults(results) {
  if (!Array.isArray(results) || results.length !== collectionNames.length || results.some(result => result?.success === false || !Array.isArray(result?.results))) throw new Error('Incomplete current v3 row capture.');
  return { format: 'coliving-billing-v3-capture', version: 1,
    tables: Object.fromEntries(collectionNames.map((name, index) => [name, results[index].results.map(row => ({ ...row }))])) };
}
export async function readRemoteInspection(target, bearer, query = queryMaintenance) {
  // Keep the thirteen ordered rowsets, schema and FK check in one D1 batch.
  // A household-sized json_object result can exceed D1's 2 MB value limit.
  const result = await query(target, bearer, [...rowCaptureStatements(), { sql: SCHEMA_SQL, params: [] }, { sql: 'PRAGMA foreign_key_check', params: [] }]);
  const count = collectionNames.length;
  if (!Array.isArray(result) || result.length !== count + 2 || !Array.isArray(result[count]?.results) || !Array.isArray(result[count + 1]?.results)) throw new Error('Incomplete consistent v3 inspection.');
  const inspection = { billing: captureFromRowResults(result.slice(0, count)), schema: result[count].results,
    foreignKeyErrors: result[count + 1].results, receipts: [] };
  if (inspection.schema.some(row => row.name === 'd1_migrations')) {
    const receipts = await query(target, bearer, 'SELECT name FROM d1_migrations ORDER BY name');
    if (receipts.length !== 1 || !Array.isArray(receipts[0].results)) throw new Error('Incomplete migration receipt inspection.');
    inspection.receipts = receipts[0].results.map(row => row.name);
  }
  verifyInspection(inspection); return inspection;
}
export function createV3Backup(inspection, target, ownerBackup, capturedAt = new Date().toISOString()) {
  verifyInspection(inspection);
  if (!Object.values(MAINTENANCE_TARGETS).some(value => canonicalJSON(value) === canonicalJSON(target)) || !Number.isFinite(Date.parse(capturedAt))) throw new Error('Backup target or capture time is invalid.');
  const model = decodeBillingV3Capture(inspection.billing);
  if (ownerBackup?.formatVersion !== 3 || ownerBackup.source !== 'shared-d1' || canonicalJSON(ownerBackup.state) !== canonicalJSON(model)) throw new Error('Current v3 SQL and authenticated owner API backup differ; repeat at one revision.');
  const payload = { source: clone(target), capturedAt, schema: expectedV3Schema(), capture: clone(inspection.billing), ownerCompared: true, revision: model.household.revision,
    migrationFiles: Object.fromEntries(CURRENT_MIGRATIONS.map(name => [name, hash(readMigration(name))])) };
  return { format: 'coliving-current-v3-backup', version: 1, ...payload, integrity: { algorithm: 'SHA-256', payload: hash(payload), rows: hash(payload.capture), model: hash(model) } };
}
export function verifyV3Backup(backup) {
  if (backup?.format !== 'coliving-current-v3-backup' || backup.version !== 1 || backup.integrity?.algorithm !== 'SHA-256') throw new Error('Unsupported current v3 backup.');
  const { format, version, integrity, ...payload } = backup;
  const model = decodeBillingV3Capture(backup.capture);
  if (hash(payload) !== integrity.payload || hash(backup.capture) !== integrity.rows || hash(model) !== integrity.model || backup.revision !== model.household.revision || backup.ownerCompared !== true
    || !Object.values(MAINTENANCE_TARGETS).some(value => canonicalJSON(value) === canonicalJSON(backup.source)) || !Number.isFinite(Date.parse(backup.capturedAt))
    || schemaHash(backup.schema) !== schemaHash(expectedV3Schema())
    || canonicalJSON(backup.migrationFiles) !== canonicalJSON(Object.fromEntries(CURRENT_MIGRATIONS.map(name => [name, hash(readMigration(name))])))) throw new Error('Current v3 backup integrity, schema or source proof differs.');
  return model;
}
const importOrder = ['household', 'members', 'billingPeriods', 'invoices', 'bills', 'settlements', 'obligations', 'payments', 'paymentAllocations', 'attendance', 'loginIdentities', 'notifications', 'commandHistory'];
function rowJSONChunks(rows, columns) {
  const chunks = []; let chunk = [];
  const flush = () => { if (chunk.length) chunks.push(JSON.stringify(columns ? chunk.map(row => columns.map(column => row[column])) : chunk)); chunk = []; };
  for (const row of rows) {
    if (Buffer.byteLength(JSON.stringify([row])) > 1800000) throw new Error('One current record exceeds the restore parameter budget.');
    if (chunk.length && Buffer.byteLength(JSON.stringify([...chunk, row])) > 750000) flush();
    chunk.push(row);
  }
  flush(); return chunks;
}
function parentFirst(rows, references) {
  const pending = [...rows], result = [], done = new Set();
  while (pending.length) {
    const ready = pending.filter(row => references.every(field => row[field] == null || row[field] === row.id || done.has(row[field])));
    if (!ready.length) throw new Error('Capture has a cyclic or missing self-reference; no restore was attempted.');
    for (const row of ready) { result.push(row); done.add(row.id); pending.splice(pending.indexOf(row), 1); }
  }
  return result;
}
export function restoreDataStatements(backup) {
  verifyV3Backup(backup);
  const result = [{ sql: `SELECT CASE WHEN ${collectionNames.map(name => `NOT EXISTS(SELECT 1 FROM ${MODEL_CONTRACT[name].table})`).join(' AND ')} THEN 1 ELSE json('RESTORE_TARGET_NOT_EMPTY') END checked`, params: [] }];
  for (const name of importOrder) {
    const raw = backup.capture.tables[name], rows = name === 'settlements' ? parentFirst(raw, ['supersedes_id', 'corrects_id']) : name === 'obligations' ? parentFirst(raw, ['root_id']) : raw;
    const columns = fields(name), sql = `INSERT INTO ${MODEL_CONTRACT[name].table} (${columns.join(',')}) SELECT ${columns.map(column => `json_extract(value,'$.${column}')`).join(',')} FROM json_each(?)`;
    for (const value of rowJSONChunks(rows)) result.push({ sql, params: [value] });
  }
  result.push(...CURRENT_MIGRATIONS.map(name => ({ sql: 'INSERT INTO d1_migrations(name) VALUES(?)', params: [name] })));
  if (result.length > 50) throw new Error('Current restore exceeds the atomic statement budget; do not split it.');
  return result;
}
function proveRestoredCapture(capture, backup) {
  if (hash(capture) !== backup.integrity.rows) throw new Error('Restored raw values or ordinals differ.');
  if (hash(decodeBillingV3Capture(capture)) !== backup.integrity.model) throw new Error('Restored current model differs.');
  return { restored: true, exactRows: true, exactModel: true, revision: backup.revision, backupChecksum: backup.integrity.payload, rowsChecksum: backup.integrity.rows, schemaChecksum: schemaHash(backup.schema) };
}
export function restoreBackupInMemory(backup) {
  verifyV3Backup(backup);
  const db = new DatabaseSync(':memory:', { allowExtension: false });
  try {
    db.exec('PRAGMA foreign_keys=ON'); schemaStatements().forEach(sql => db.exec(sql)); db.exec(MIGRATIONS_TABLE_SQL);
    db.exec('BEGIN');
    try { restoreDataStatements(backup).forEach(({ sql, params }) => db.prepare(sql).run(...params)); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; }
    if (db.prepare('PRAGMA foreign_key_check').all().length || db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('Restored current v3 integrity check failed.');
    verifyCurrentSchema(db.prepare(SCHEMA_SQL).all(), { allowLegacy: false });
    return { ...proveRestoredCapture(JSON.parse(db.prepare(BILLING_V3_CAPTURE_SQL).get().capture), backup), engine: 'sqlite-memory' };
  } finally { db.close(); }
}
export async function restoreIntoEmptyLocalD1(binding, backup) {
  restoreBackupInMemory(backup);
  const existing = await binding.prepare(SCHEMA_SQL).all();
  if (existing.results.length) throw new Error('Restore requires an empty isolated local database.');
  await binding.batch([...schemaStatements(), MIGRATIONS_TABLE_SQL].map(sql => binding.prepare(sql)));
  await binding.batch(restoreDataStatements(backup).map(({ sql, params }) => binding.prepare(sql).bind(...params)));
  const errors = await binding.prepare('PRAGMA foreign_key_check').all(); if (errors.results.length) throw new Error('Native D1 restored foreign keys differ.');
  // D1's authorizer rejects integrity_check. The offline SQLite proof above
  // runs it; native D1 separately proves exact rows, schema and foreign keys.
  verifyCurrentSchema((await binding.prepare(SCHEMA_SQL).all()).results, { allowLegacy: false });
  const captured = captureFromRowResults(await binding.batch(rowCaptureStatements().map(({ sql }) => binding.prepare(sql))));
  return { ...proveRestoredCapture(captured, backup), engine: 'native-local-d1' };
}
const guard = (expression, value, label) => ({ sql: `SELECT CASE WHEN (${expression}) IS ? THEN 1 ELSE json('${label}') END checked`, params: [value] });
function splitBoundText(value) {
  const pieces = []; let text = '', bytes = 0;
  for (const character of value) {
    const size = Buffer.byteLength(character);
    if (bytes + size > 750000) { pieces.push(text); text = ''; bytes = 0; }
    text += character; bytes += size;
  }
  if (text) pieces.push(text);
  return pieces;
}
function exactCaptureGuard(capture) {
  const params = [], clauses = [];
  for (const name of collectionNames) {
    const columns = fields(name), rows = capture.tables[name], table = MODEL_CONTRACT[name].table;
    if (columns.length > 32) throw new Error('Current capture exceeds the reviewed exact-guard function argument budget.');
    // Validated captures have unique IDs. Exact counts plus a full match for
    // every expected row reject both changed records and unexpected extra rows.
    clauses.push(`(SELECT COUNT(*) FROM ${table})=${rows.length}`);
    for (const chunk of rowJSONChunks(rows, columns)) {
      // Concatenate only one bounded row-array chunk, never the household.
      // Large individual records retain the existing <1.8 MB record budget.
      const pieces = splitBoundText(chunk); params.push(...pieces);
      const value = column => `json_extract(expected.value,${quote(`$[${columns.indexOf(column)}]`)})`;
      const keys = name === 'household' ? ['id'] : ['household_id', 'id'];
      const match = keys.map(column => `actual.${column} IS ${value(column)}`).join(' AND ');
      // All current columns are validated TEXT/INTEGER/NULL. Compare one JSON
      // scalar array rather than repeatedly extracting every large text field.
      clauses.push(`NOT EXISTS(SELECT 1 FROM json_each(${pieces.map(() => '?').join('||')}) expected LEFT JOIN ${table} actual ON ${match} WHERE actual.id IS NULL OR json_array(${columns.map(column => `actual.${column}`).join(',')}) IS NOT expected.value)`);
    }
  }
  if (params.length > 90) throw new Error('Current capture exceeds the reviewed exact-guard parameter budget.');
  const sql = `SELECT CASE WHEN ${clauses.join(' AND ')} THEN 1 ELSE json('V3_BASELINE_CHANGED') END checked`;
  if (Buffer.byteLength(sql) > 100000) throw new Error('Current capture exceeds the reviewed exact-guard SQL budget.');
  return { sql, params };
}
function baselineGuards(inspection) {
  return [exactCaptureGuard(inspection.billing), guard(`SELECT ${schemaJSON}`, JSON.stringify(inspection.schema), 'SCHEMA_BASELINE_CHANGED'),
    ...(inspection.schema.some(row => row.name === 'd1_migrations') ? [guard("SELECT json_group_array(name) FROM (SELECT name FROM d1_migrations ORDER BY name)", JSON.stringify(inspection.receipts), 'MIGRATION_RECEIPTS_CHANGED')] : [])];
}
export function adoptionStatements(inspection) {
  verifyInspection(inspection);
  return [...baselineGuards(inspection), { sql: MIGRATIONS_TABLE_SQL, params: [] }, ...BASE_MIGRATIONS.map(name => ({ sql: 'INSERT INTO d1_migrations(name) SELECT ? WHERE NOT EXISTS(SELECT 1 FROM d1_migrations WHERE name=?)', params: [name, name] }))];
}
function changedPause(capture, paused) { const result = clone(capture); result.tables.household[0].writes_paused = Number(paused); return result; }
function abortReady(inspection, schemaReport) {
  const expectedReceipts = schemaReport.legacyTables ? [...BASE_MIGRATIONS, ...LEGACY_MIGRATIONS] : [...BASE_MIGRATIONS];
  return canonicalJSON([...inspection.receipts].sort()) === canonicalJSON(expectedReceipts.sort());
}
export function verifyNativeRecoveryProof(proof, backup, now = Date.now()) {
  verifyV3Backup(backup);
  const age = now - Date.parse(backup.capturedAt);
  if (backup.capture.tables.household[0].writes_paused !== 1 || age < -120000 || age > 30 * 60000
    || proof?.engine !== 'native-local-d1' || proof.restored !== true || proof.exactRows !== true || proof.exactModel !== true
    || proof.revision !== backup.revision || proof.backupChecksum !== backup.integrity.payload || proof.rowsChecksum !== backup.integrity.rows || proof.schemaChecksum !== schemaHash(backup.schema)) {
    throw new Error('A fresh API-equal paused backup and its exact successful native D1 recovery proof are required.');
  }
  return true;
}
export function maintenanceStatements(phase, inspection, backup) {
  const schemaReport = verifyInspection(inspection); verifyV3Backup(backup);
  if (phase === 'adopt') return adoptionStatements(inspection);
  if (!['pause', 'cleanup', 'resume', 'abort-pause'].includes(phase)) throw new Error('Choose adopt, pause, cleanup, resume or abort-pause.');
  if (phase === 'abort-pause' && !abortReady(inspection, schemaReport)) throw new Error('Abort-pause requires the exact pre-cleanup baseline receipts and unchanged reviewed schema.');
  if (!BASE_MIGRATIONS.every(name => inspection.receipts.includes(name))) throw new Error('Adopt the verified current schema before maintenance.');
  const expectedBefore = phase === 'pause' ? backup.capture : changedPause(backup.capture, true);
  if (hash(inspection.billing) !== hash(expectedBefore)) throw new Error('Current v3 data changed since the reviewed backup.');
  const household = inspection.billing.tables.household[0];
  if (phase === 'pause' && household.writes_paused !== 0 || phase !== 'pause' && household.writes_paused !== 1) throw new Error('Unexpected current v3 pause state.');
  const statements = baselineGuards(inspection);
  if (phase === 'cleanup') {
    restoreBackupInMemory(backup);
    statements.push(...splitSQL(cleanupSQL).map(sql => ({ sql, params: [] })), { sql: 'INSERT INTO d1_migrations(name) SELECT ? WHERE NOT EXISTS(SELECT 1 FROM d1_migrations WHERE name=?)', params: [CLEANUP_MIGRATION, CLEANUP_MIGRATION] });
  } else {
    if (phase === 'resume' && (verifyCurrentSchema(inspection.schema).legacyTables || !inspection.receipts.includes(CLEANUP_MIGRATION))) throw new Error('Verify complete cleanup before resuming writes.');
    statements.push({ sql: 'UPDATE bv3_households SET writes_paused=? WHERE id=? AND revision=? AND writes_paused=?', params: [phase === 'pause' ? 1 : 0, household.id, household.revision, phase === 'pause' ? 0 : 1] });
  }
  if (statements.length > 50) throw new Error('Cleanup exceeds its reviewed atomic budget.');
  return statements;
}
function phaseComplete(phase, inspection, backup) {
  const report = verifyInspection(inspection), expected = phase === 'pause' ? changedPause(backup.capture, true) : ['resume', 'abort-pause'].includes(phase) ? changedPause(backup.capture, false) : backup.capture;
  if (hash(inspection.billing) !== hash(expected)) return false;
  if (!BASE_MIGRATIONS.every(name => inspection.receipts.includes(name))) return false;
  if (['cleanup', 'resume'].includes(phase) && (report.legacyTables || canonicalJSON([...inspection.receipts].sort()) !== canonicalJSON([...CURRENT_MIGRATIONS].sort()))) return false;
  if (phase === 'abort-pause' && !abortReady(inspection, report)) return false;
  return true;
}
export async function applyMaintenance({ phase, environment, backup, recoveryProof, root = process.cwd(), env = process.env, readText = path => readFile(path, 'utf8'), token = operatorToken, query = queryMaintenance } = {}) {
  verifyV3Backup(backup);
  if (!['adopt', 'pause', 'cleanup', 'resume', 'abort-pause'].includes(phase)) throw new Error('Choose adopt, pause, cleanup, resume or abort-pause.');
  if (phase === 'pause' && backup.capture.tables.household[0].writes_paused !== 0 || ['cleanup', 'resume', 'abort-pause'].includes(phase) && backup.capture.tables.household[0].writes_paused !== 1) throw new Error('Use a fresh API-equal backup in the required pause state.');
  if (['resume', 'abort-pause'].includes(phase)) verifyNativeRecoveryProof(recoveryProof, backup);
  const expectedTarget = MAINTENANCE_TARGETS[environment];
  if (!expectedTarget || canonicalJSON(backup.source) !== canonicalJSON(expectedTarget)) throw new Error('Backup belongs to a different pinned target.');
  const pinned = assertMaintenanceTarget(environment, JSON.parse(await readText(resolve(root, expectedTarget.config))), env);
  const bearer = await token({ root, env }), before = await readRemoteInspection(pinned, bearer, query);
  if (phaseComplete(phase, before, backup)) return { verified: true, phase, replayed: true, revision: backup.revision, v3RowsUnchanged: true };
  if (phase === 'adopt' && hash(before.billing) !== backup.integrity.rows) throw new Error('Current v3 data changed before schema adoption.');
  const statements = maintenanceStatements(phase, before, backup);
  let recoveredResponse = false;
  try { await query(pinned, bearer, statements); } catch { recoveredResponse = true; }
  const after = await readRemoteInspection(pinned, bearer, query);
  if (!phaseComplete(phase, after, backup)) throw new Error('Maintenance did not reach its exact verified state. Inspect current state; no automatic retry or restore was performed.');
  return { verified: true, phase, revision: backup.revision, v3RowsUnchanged: true, recoveredResponse, legacyTables: verifyCurrentSchema(after.schema).legacyTables, migrationNames: after.receipts };
}
async function writePrivate(path, value) { const output = privateOutput(path); await mkdir(dirname(output), { recursive: true }); await writeFile(output, JSON.stringify(value, null, 2), { flag: 'wx', mode: 0o600 }); }
const usage = `Current v3 only. Explicit targets: production or v3-staging.
  node tools/migration/billing-v3-maintenance.js capture TARGET OWNER_API_BACKUP.json .private/NEW-backup.json
  node tools/migration/billing-v3-maintenance.js drill BACKUP.json .private/NEW-recovery-proof.json
  node tools/migration/billing-v3-maintenance.js apply TARGET adopt|pause|cleanup|resume|abort-pause BACKUP.json .private/NEW-evidence.json [--recovery-proof NATIVE-D1-PROOF.json]
Capture requires a genuine current owner backup. No legacy data is exported. Recovery drills use an empty ephemeral local D1 only.`;
export async function runMaintenanceCLI(args) {
  const [command, ...paths] = args;
  if (command === 'capture' && paths.length === 3) {
    const [environment, ownerPath, output] = paths, expectedTarget = MAINTENANCE_TARGETS[environment];
    if (!expectedTarget) throw new Error('Choose an explicit current v3 target.');
    const pinned = assertMaintenanceTarget(environment, JSON.parse(await readFile(resolve(expectedTarget.config), 'utf8')), process.env), bearer = await operatorToken();
    const backup = createV3Backup(await readRemoteInspection(pinned, bearer), pinned, JSON.parse(await readFile(resolve(ownerPath), 'utf8')));
    const proof = restoreBackupInMemory(backup); await writePrivate(output, backup);
    return { captured: true, revision: backup.revision, checksum: backup.integrity.payload, recovery: proof };
  }
  if (command === 'drill' && paths.length === 2) {
    const backup = JSON.parse(await readFile(resolve(paths[0]), 'utf8'));
    const { Miniflare, convertV4MiniflareOptions } = await import('miniflare');
    const runtime = new Miniflare(convertV4MiniflareOptions({ name: 'current-v3-recovery-drill', compatibilityDate: '2026-10-12', modules: true, script: 'export default {fetch(){return new Response("local recovery")}}', d1Databases: { DB: 'current-v3-recovery-drill' } }));
    try { const proof = await restoreIntoEmptyLocalD1(await runtime.getD1Database('DB'), backup); await writePrivate(paths[1], proof); return proof; } finally { await runtime.dispose(); }
  }
  if (command === 'apply' && (paths.length === 4 || paths.length === 6 && paths[4] === '--recovery-proof')) {
    const [environment, phase, backupPath, output] = paths;
    if (['resume', 'abort-pause'].includes(phase) && paths.length !== 6) throw new Error('Resume and abort-pause require --recovery-proof from the exact paused backup native D1 drill.');
    const recoveryProof = paths.length === 6 ? JSON.parse(await readFile(resolve(paths[5]), 'utf8')) : undefined;
    const path = privateOutput(output); await mkdir(dirname(path), { recursive: true });
    // Reserve evidence before any live operation, so an existing output cannot
    // turn a committed operation into an apparently failed CLI invocation.
    const file = await open(path, 'wx', 0o600);
    try {
      const evidence = await applyMaintenance({ phase, environment, backup: JSON.parse(await readFile(resolve(backupPath), 'utf8')), recoveryProof });
      await file.writeFile(JSON.stringify(evidence, null, 2)); return evidence;
    } catch (error) { await file.writeFile(JSON.stringify({ verified: false, phase, environment, message: 'Maintenance failed verification; inspect current state before retrying.' })); throw error; }
    finally { await file.close(); }
  }
  throw new Error(usage);
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(await runMaintenanceCLI(process.argv.slice(2)), null, 2)); }
  catch (error) { console.error(error.code === 'EEXIST' ? 'Private output exists; choose a new path.' : error instanceof SyntaxError ? 'Private input is not valid JSON.' : error.message); process.exitCode = 1; }
}
