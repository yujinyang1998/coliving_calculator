import { createHash } from 'node:crypto';
import { canonicalJSON } from './backup-format.js';
import { stateEvidence, validateIdentityMapping } from './household-migration.js';
import { serializeHousehold } from '../../packages/persistence-d1/repository.js';

export const HOSTED_BACKUP_FORMAT = 'coliving-hosted-backup';
export const PRODUCTION_ACCOUNT_ID = 'c9d3f72f5fb5c3a9a49c36259bfb50ae';
export const PRODUCTION_DATABASE_ID = '6e2c8baf-8468-4bfa-83e2-08313d52f41d';
export const PRODUCTION_DATABASE_NAME = 'coliving-calculator-household';
export const PRODUCTION_WORKER = 'coliving-calculator';
const clone = value => JSON.parse(JSON.stringify(value));
const sha = value => createHash('sha256').update(canonicalJSON(value)).digest('hex');
const uuid = value => /^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/.test(value || '');
const date = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const issuer = value => /^https:\/\/[a-z0-9][a-z0-9-]*\.cloudflareaccess\.com$/.test(value || '');

function validateSource(source) {
  if (!source || !/^[a-f\d]{32}$/.test(source.accountId || '') || !uuid(source.databaseId)
    || !/^[a-z0-9][a-z0-9-]*$/.test(source.databaseName || '') || !/^[a-z0-9][a-z0-9-]*$/.test(source.worker || '')) {
    throw new Error('Hosted backup needs explicit Cloudflare account, D1 database and Worker provenance.');
  }
  let origin;
  try { origin = new URL(source.origin); } catch { throw new Error('Invalid hosted source origin.'); }
  if (origin.protocol !== 'https:' || origin.origin !== source.origin || !origin.hostname.startsWith(source.worker + '.')
    || !origin.hostname.endsWith('.workers.dev')) throw new Error('Invalid hosted source origin.');
}

function validateRows(payload) {
  validateSource(payload.source);
  if (!date(payload.exportedAt) || !payload.household || !date(payload.household.created_at) || !date(payload.household.updated_at)
    || typeof payload.household.state_json !== 'string') throw new Error('Hosted export row or capture timestamp is invalid.');
  let state;
  try { state = JSON.parse(payload.household.state_json); } catch { throw new Error('Hosted household state is not valid JSON.'); }
  const validated = serializeHousehold(state);
  if (sha(validated.state) !== sha(state)) throw new Error('Hosted restore requires an unchanged current-schema household; review any upgrade separately.');
  if (payload.household.id !== state.id || payload.household.revision !== state.revision) throw new Error('Hosted row identity/revision does not match its saved state.');
  if (!Array.isArray(payload.identities) || !payload.identities.length || !Array.isArray(payload.migrationReceipts)) throw new Error('Hosted export must include identity mappings and migration receipts.');
  const emails = new Set(), members = new Set(), subjects = new Set();
  for (const row of payload.identities) {
    if (typeof row.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email) || row.email.length > 254
      || row.household_id !== state.id || !state.members.some(member => member.id === row.member_id)
      || !issuer(row.issuer) || ![0, 1].includes(row.active)
      || row.subject !== null && (typeof row.subject !== 'string' || !row.subject.trim() || row.subject.length > 256)
      || emails.has(row.email.toLowerCase()) || members.has(row.member_id) || row.subject !== null && subjects.has(`${row.issuer}:${row.subject}`)) {
      throw new Error('Hosted identity mappings are invalid or do not belong to this household.');
    }
    emails.add(row.email.toLowerCase()); members.add(row.member_id);
    if (row.subject !== null) subjects.add(`${row.issuer}:${row.subject}`);
  }
  if (!payload.identities.some(row => row.member_id === state.primaryOwnerId && row.active === 1)) throw new Error('Hosted export has no active primary-owner mapping.');
  if (payload.migrationReceipts.length > 1 || payload.migrationReceipts.some(row => row.household_id !== state.id
    || !/^[\w-]{1,128}$/.test(row.migration_id || '') || !/^[a-f\d]{64}$/.test(row.source_checksum || '')
    || !Number.isSafeInteger(row.imported_revision) || row.imported_revision < 0 || row.imported_revision > state.revision || !date(row.imported_at))) {
    throw new Error('Hosted migration provenance is invalid.');
  }
  if (payload.databaseExport && (!/^[a-f\d]{64}$/.test(payload.databaseExport.sha256 || '')
    || !Number.isSafeInteger(payload.databaseExport.bytes) || payload.databaseExport.bytes <= 0)) throw new Error('Invalid database-export evidence.');
  if (payload.databaseSchemaVersion !== undefined && payload.databaseSchemaVersion !== 2) throw new Error('Hosted database schema requires separate migration review.');
  return state;
}

/** Input is a private, consistent D1 read of one household plus its mappings.
 * This format deliberately never claims browser/IndexedDB provenance. */
export function createHostedBackup(input) {
  const payload = clone({ source: input.source, exportedAt: input.exportedAt || new Date().toISOString(), household: input.household,
    identities: input.identities, migrationReceipts: input.migrationReceipts, ...(input.databaseExport ? { databaseExport: input.databaseExport } : {}),
    ...(input.databaseSchemaVersion !== undefined ? { databaseSchemaVersion: input.databaseSchemaVersion } : {}) });
  const state = validateRows(payload), evidence = stateEvidence(state);
  return { format: HOSTED_BACKUP_FORMAT, version: 1, ...payload, evidence, integrity: {
    algorithm: 'SHA-256', canonicalization: 'sorted-object-keys-v1', payload: sha(payload), household: sha(payload.household),
    state: evidence.checksum, identities: sha(payload.identities), migrationReceipts: sha(payload.migrationReceipts), evidence: sha(evidence),
  } };
}

export function verifyHostedBackup(backup) {
  if (backup?.format !== HOSTED_BACKUP_FORMAT || backup.version !== 1 || backup.integrity?.algorithm !== 'SHA-256'
    || backup.integrity.canonicalization !== 'sorted-object-keys-v1') throw new Error('Unsupported hosted backup. Browser backups require their original migration workflow.');
  const { format, version, integrity, evidence, ...payload } = backup;
  for (const [key, value] of Object.entries({ payload, household: backup.household, identities: backup.identities,
    migrationReceipts: backup.migrationReceipts, evidence })) {
    if (sha(value) !== integrity[key]) throw new Error(`Hosted backup integrity check failed (${key}). Nothing was changed.`);
  }
  const state = validateRows(payload);
  if (sha(state) !== integrity.state || sha(stateEvidence(state)) !== sha(evidence)) throw new Error('Hosted financial evidence does not match its saved state.');
  return state;
}

/** This is intentionally staging-only. No option permits a production target. */
export function validateStagingTarget(target, source) {
  validateSource(target);
  if (target.environment !== 'staging' || target.accountId !== PRODUCTION_ACCOUNT_ID
    || !target.worker.endsWith('-staging') || !target.databaseName.endsWith('-staging')
    || target.databaseId === PRODUCTION_DATABASE_ID || target.databaseName === PRODUCTION_DATABASE_NAME || target.worker === PRODUCTION_WORKER
    || source && (target.databaseId === source.databaseId || target.worker === source.worker || target.origin === source.origin)) {
    throw new Error('Staging tools reject production, source or unlabelled target resources.');
  }
  return target;
}

export function prepareStagingRestore(backup, mapping, { target, importedAt = new Date().toISOString() } = {}) {
  const state = verifyHostedBackup(backup);
  validateStagingTarget(target, backup.source);
  if (!date(importedAt)) throw new Error('Invalid staging import timestamp.');
  const identities = validateIdentityMapping(mapping, state).map(row => ({ ...row, subject: null }));
  // An explicit staging map grants no other production accounts access.
  if (identities.length !== 2 || !identities.some(row => row.memberId !== state.primaryOwnerId
    && state.members.some(member => member.id === row.memberId && member.role === 'resident'))) {
    throw new Error('Staging needs exactly the primary owner and one current resident mapping.');
  }
  const sourceChecksum = backup.integrity.payload;
  const migrationId = `hosted-${sha({ sourceChecksum, target, identities })}`;
  return { format: 'coliving-staging-restore', version: 1, target: clone(target), migrationId, sourceChecksum, importedAt,
    state: clone(state), identities, evidence: stateEvidence(state), sourceBackup: clone(backup) };
}

function validatePlan(plan) {
  if (plan?.format !== 'coliving-staging-restore' || plan.version !== 1) throw new Error('Unsupported staging restore plan.');
  const rebuilt = prepareStagingRestore(plan.sourceBackup, { identities: plan.identities }, { target: plan.target, importedAt: plan.importedAt });
  if (sha(rebuilt) !== sha(plan)) throw new Error('Staging restore plan or provenance changed. Prepare it again.');
}

const quote = value => "'" + String(value).replace(/'/g, "''") + "'";
function textChunks(text) {
  const chunks = []; let chunk = '', bytes = 0;
  for (const character of text) {
    const size = Buffer.byteLength(character);
    if (bytes + size > 30000) { chunks.push(chunk); chunk = ''; bytes = 0; }
    chunk += character; bytes += size;
  }
  if (chunk) chunks.push(chunk);
  return chunks;
}

export function stagingRestoreSQL(plan) {
  validatePlan(plan);
  const id = quote(plan.state.id), migration = quote(plan.migrationId), source = quote(plan.sourceChecksum), revision = plan.state.revision;
  const receipt = `EXISTS(SELECT 1 FROM migration_receipts WHERE household_id=${id} AND migration_id=${migration} AND source_checksum=${source} AND imported_revision=${revision})`;
  const identities = plan.identities.map(row => `(email=${quote(row.email)} COLLATE NOCASE AND household_id=${id} AND member_id=${quote(row.memberId)} AND issuer=${quote(row.issuer)} AND active=1)`).join(' OR ');
  const empty = '(NOT EXISTS(SELECT 1 FROM households) AND NOT EXISTS(SELECT 1 FROM identity_memberships) AND NOT EXISTS(SELECT 1 FROM migration_receipts))';
  const retry = `(${receipt} AND (SELECT COUNT(*) FROM households)=1 AND EXISTS(SELECT 1 FROM households WHERE id=${id} AND revision>=${revision}) AND (SELECT COUNT(*) FROM migration_receipts)=1 AND (SELECT COUNT(*) FROM identity_memberships)=${plan.identities.length} AND (SELECT COUNT(*) FROM identity_memberships WHERE ${identities})=${plan.identities.length})`;
  const absent = `NOT EXISTS(SELECT 1 FROM migration_receipts WHERE household_id=${id})`;
  const staging = `hosted_restore_${plan.migrationId.slice(-32)}`;
  return [
    '-- PRIVATE: STAGING ONLY. Verify the target ID against the prepared plan before execution.',
    '-- Execute the complete file as one atomic D1 import/transaction. Never execute line by line.',
    '-- Financial rows are only inserted into an empty target; identical retries never overwrite later work.',
    `SELECT CASE WHEN ${empty} OR ${retry} THEN 1 ELSE json('staging restore conflict: target is not empty') END AS restore_guard;`,
    `CREATE TABLE ${staging}(position INTEGER PRIMARY KEY, chunk TEXT NOT NULL);`,
    ...textChunks(plan.sourceBackup.household.state_json).map((chunk, index) => `INSERT INTO ${staging}(position,chunk) VALUES(${index},${quote(chunk)});`),
    `INSERT INTO households(id,revision,state_json,created_at,updated_at) SELECT ${id},${revision},(SELECT group_concat(chunk,'') FROM (SELECT chunk FROM ${staging} ORDER BY position)),${quote(plan.sourceBackup.household.created_at)},${quote(plan.sourceBackup.household.updated_at)} WHERE ${absent};`,
    ...plan.identities.map(row => `INSERT INTO identity_memberships(email,household_id,member_id,issuer,subject,active) SELECT ${quote(row.email)},${id},${quote(row.memberId)},${quote(row.issuer)},NULL,1 WHERE ${absent};`),
    `INSERT INTO migration_receipts(household_id,migration_id,source_checksum,imported_revision,imported_at) SELECT ${id},${migration},${source},${revision},${quote(plan.importedAt)} WHERE ${absent};`,
    `DROP TABLE ${staging};`, '',
  ].join('\n');
}

export function verifyStagingCopy(backup, capture, target) {
  const expected = verifyHostedBackup(backup);
  validateStagingTarget(target, backup.source);
  validateStagingTarget(capture.source, backup.source);
  for (const key of ['accountId', 'databaseId', 'databaseName', 'worker', 'origin']) {
    if (capture.source[key] !== target[key]) throw new Error('Staging verification read came from a different resource.');
  }
  let actual;
  try { actual = JSON.parse(capture.household.state_json); } catch { throw new Error('Staging verification requires an exported D1 household row.'); }
  if (capture.household.id !== expected.id || capture.household.revision !== expected.revision || sha(actual) !== sha(expected)) {
    throw new Error('Staging financial state differs from the fresh hosted backup. Investigate; do not overwrite saved work.');
  }
  return { equal: true, sourceChecksum: backup.integrity.payload, stateChecksum: sha(actual), revision: actual.revision, evidence: stateEvidence(actual) };
}

export function hostedBackupSummary(backup) {
  const state = verifyHostedBackup(backup), evidence = stateEvidence(state);
  const { ledgerTotals, ...safeEvidence } = evidence;
  return { verified: true, source: backup.source, exportedAt: backup.exportedAt, backupChecksum: backup.integrity.payload,
    stateBytes: Buffer.byteLength(backup.household.state_json), mappedAccounts: backup.identities.length,
    migrationReceipts: backup.migrationReceipts.length, ...safeEvidence };
}
