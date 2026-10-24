import { createHash } from 'node:crypto';
import { readSavedEnvelope } from '../../apps/client/src/preview-repository.js';
import { upgradeHouseholdState } from '../../packages/application/household.js';
import { canonicalJSON, verifyBackupIntegrity } from './backup-format.js';
import { buildInitialImportStatements } from '../../packages/persistence-d1/repository.js';

const clone = value => JSON.parse(JSON.stringify(value));
const sha = value => createHash('sha256').update(canonicalJSON(value)).digest('hex');
const collections = ['members', 'residents', 'bills', 'invoices', 'entryPresets', 'billPayments', 'reimbursements', 'history', 'appliedCommands',
  'importedPeriods', 'importedClaims', 'importedProviderPayments', 'historicalReconciliations'];

function preserve(original, upgraded, path = 'state') {
  if (path === 'state.schemaVersion') return;
  if (Array.isArray(original)) {
    if (!Array.isArray(upgraded) || upgraded.length !== original.length) throw new Error(`Migration would change existing records (${path}).`);
    original.forEach((value, index) => preserve(value, upgraded[index], `${path}[${index}]`));
  } else if (original && typeof original === 'object') {
    if (!upgraded || typeof upgraded !== 'object') throw new Error(`Migration would remove existing data (${path}).`);
    for (const [key, value] of Object.entries(original)) preserve(value, upgraded[key], `${path}.${key}`);
  } else if (original !== upgraded) throw new Error(`Migration would change saved values (${path}).`);
}

export function stateEvidence(state) {
  const result = { id: state.id, schemaVersion: state.schemaVersion, revision: state.revision, checksum: sha(state), collections: {} };
  for (const key of collections) result.collections[key] = { count: state[key]?.length || 0, checksum: sha(state[key] || []),
    idsChecksum: sha((state[key] || []).map(row => row.id ?? null)) };
  result.importedCategories = (state.importedPeriods || []).reduce((sum, period) => sum + Object.keys(period.current.bills).length, 0);
  result.snapshotsChecksum = sha({ ordinary: state.bills.filter(bill => bill.snapshot).map(bill => ({ id: bill.id, snapshot: bill.snapshot })), imported: state.importedClaims });
  result.ledgerTotals = Object.fromEntries(['billPayments', 'reimbursements', 'importedProviderPayments', 'historicalReconciliations'].map(key => [key,
    (state[key] || []).reduce((totals, row) => {
      const status = row.status || 'recorded';
      const value = row.amountCents ?? (row.allocations || []).reduce((sum, allocation) => sum + allocation.amountCents, 0);
      if (!Number.isSafeInteger(value) || !Number.isSafeInteger((totals[status] || 0) + value)) throw new Error('Invalid financial ledger totals.');
      totals[status] = (totals[status] || 0) + value; return totals;
    }, {})]));
  return result;
}

export function validateIdentityMapping(mapping, state) {
  if (!mapping || !Array.isArray(mapping.identities) || !mapping.identities.length) throw new Error('An explicit private email-to-member mapping is required.');
  const active = state.members.filter(member => member.active), emails = new Set(), ids = new Set();
  const identities = mapping.identities.map(entry => {
    const email = String(entry.email || '').trim().toLowerCase(), issuer = entry.issuer || mapping.issuer;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || !active.some(member => member.id === entry.memberId)
      || emails.has(email) || ids.has(entry.memberId)) throw new Error('Identity mapping has an invalid, duplicate or inactive member.');
    if (typeof issuer !== 'string' || !/^https:\/\/[a-z0-9][a-z0-9-]*\.cloudflareaccess\.com$/.test(issuer)) throw new Error('Identity mapping must use the configured Cloudflare Access team issuer.');
    emails.add(email); ids.add(entry.memberId);
    return { email, memberId: entry.memberId, issuer };
  }).sort((a, b) => a.memberId.localeCompare(b.memberId));
  if (!ids.has(state.primaryOwnerId)) throw new Error('Map the existing primary owner to a verified email before migration.');
  // Unmapped residents remain in the financial roster but cannot authenticate.
  // The owner can invite them later without changing historical identities.
  return identities;
}

export async function prepareHouseholdMigration(backup, mapping, { expectedPeriods = 19, expectedCategories = 95, importedAt = new Date().toISOString() } = {}) {
  await verifyBackupIntegrity(backup);
  const original = readSavedEnvelope(backup.envelope), state = upgradeHouseholdState(original);
  preserve(original, state);
  if (state.importedPeriods.length !== expectedPeriods || stateEvidence(state).importedCategories !== expectedCategories) {
    throw new Error('Imported period/category counts differ from the reviewed source. Review the backup before migrating.');
  }
  const bytes = Buffer.byteLength(JSON.stringify(state));
  if (bytes > 1800000) throw new Error('Saved household exceeds the supported shared-storage record size. No records were discarded.');
  const identities = validateIdentityMapping(mapping, state), sourceChecksum = backup.integrity.envelope;
  const migrationId = `browser-${sha({ sourceChecksum, identities })}`;
  return { format: 'coliving-initial-import', version: 1, migrationId, sourceChecksum, importedAt, state, identities,
    evidence: stateEvidence(state), originalEnvelope: clone(backup.envelope), recoveryEntries: clone(backup.recoveryEntries),
    recoveryNotice: 'Draft recovery copies stay local. They are preserved here but must be reviewed and explicitly saved after migration.',
    backupChecksum: backup.integrity.payload };
}

// String literals are quoted directly, never interpolated into a shell command.
const quote = value => "'" + String(value).replace(/'/g, "''") + "'";
function jsonChunks(value) {
  const chunks = []; let chunk = '', bytes = 0;
  for (const character of JSON.stringify(value)) {
    const size = Buffer.byteLength(character);
    if (bytes + size > 30000) { chunks.push(chunk); chunk = ''; bytes = 0; }
    chunk += character; bytes += size;
  }
  if (chunk) chunks.push(chunk);
  return chunks;
}
export function initialImportSQL(plan) {
  if (plan.format !== 'coliving-initial-import' || plan.version !== 1 || plan.evidence.checksum !== sha(plan.state)) throw new Error('Invalid prepared migration.');
  const identities = validateIdentityMapping({ identities: plan.identities }, plan.state);
  if (plan.sourceChecksum !== sha(plan.originalEnvelope) || plan.migrationId !== `browser-${sha({ sourceChecksum: plan.sourceChecksum, identities })}`) throw new Error('Prepared migration provenance changed.');
  buildInitialImportStatements(plan);
  const id = quote(plan.state.id), migration = quote(plan.migrationId), source = quote(plan.sourceChecksum), revision = plan.state.revision;
  const identityMatches = plan.identities.map(entry => `(email=${quote(entry.email)} COLLATE NOCASE AND household_id=${id} AND member_id=${quote(entry.memberId)} AND issuer=${quote(entry.issuer)} AND active=1)`).join(' OR ');
  const receiptMatches = `EXISTS(SELECT 1 FROM migration_receipts WHERE household_id=${id} AND migration_id=${migration} AND source_checksum=${source} AND imported_revision=${revision})`;
  const existingMatches = `(${receiptMatches} AND EXISTS(SELECT 1 FROM households WHERE id=${id} AND revision>=${revision}) AND (SELECT COUNT(*) FROM identity_memberships WHERE household_id=${id})=${plan.identities.length} AND (SELECT COUNT(*) FROM identity_memberships WHERE ${identityMatches})=${plan.identities.length})`;
  const emptyTarget = `(NOT EXISTS(SELECT 1 FROM households WHERE id=${id}) AND NOT EXISTS(SELECT 1 FROM migration_receipts WHERE household_id=${id} OR migration_id=${migration}) AND NOT EXISTS(SELECT 1 FROM identity_memberships WHERE household_id=${id} OR email IN (${plan.identities.map(entry => quote(entry.email)).join(',')})))`;
  const absentReceipt = `NOT EXISTS(SELECT 1 FROM migration_receipts WHERE household_id=${id})`;
  // D1 limits each statement to 100KB, including inline literals. Reassemble
  // ordered 30KB chunks inside the same atomic file import. This table is new,
  // migration-specific and removed before commit; existing tables are untouched.
  const staging = `migration_payload_${plan.migrationId.slice(-32)}`;
  const statements = [
    '-- PRIVATE: run as one D1 file import or one transactional batch. Never execute line-by-line.',
    '-- Any failed guard must roll back the complete file. Existing household data is never updated.',
    `SELECT CASE WHEN ${emptyTarget} OR ${existingMatches} THEN 1 ELSE json('migration conflict: existing household or identity differs') END AS migration_guard;`,
    `CREATE TABLE ${staging}(position INTEGER PRIMARY KEY, chunk TEXT NOT NULL);`,
    ...jsonChunks(plan.state).map((chunk, index) => `INSERT INTO ${staging}(position,chunk) VALUES(${index},${quote(chunk)});`),
    `INSERT INTO households(id,revision,state_json,created_at,updated_at) SELECT ${id},${revision},(SELECT group_concat(chunk,'') FROM (SELECT chunk FROM ${staging} ORDER BY position)),${quote(plan.importedAt)},${quote(plan.importedAt)} WHERE ${absentReceipt};`,
    ...plan.identities.map(entry => `INSERT INTO identity_memberships(email,household_id,member_id,issuer,subject,active) SELECT ${quote(entry.email)},${id},${quote(entry.memberId)},${quote(entry.issuer)},NULL,1 WHERE ${absentReceipt};`),
    `INSERT INTO migration_receipts(household_id,migration_id,source_checksum,imported_revision,imported_at) SELECT ${id},${migration},${source},${revision},${quote(plan.importedAt)} WHERE ${absentReceipt};`,
    `DROP TABLE ${staging};`,
  ];
  return statements.join('\n') + '\n';
}

export function safeMigrationSummary(plan) {
  return { migrationId: plan.migrationId, sourceChecksum: plan.sourceChecksum, schemaVersion: plan.state.schemaVersion, revision: plan.state.revision,
    importedPeriods: plan.state.importedPeriods.length, importedCategories: plan.evidence.importedCategories, ordinaryBills: plan.state.bills.length,
    finalizedSnapshots: plan.state.bills.filter(bill => bill.snapshot).length + plan.state.importedClaims.length,
    paymentRecords: plan.state.billPayments.length + plan.state.importedProviderPayments.length,
    transferRecords: plan.state.reimbursements.length + plan.state.historicalReconciliations.length,
    commandReceipts: plan.state.appliedCommands.length, mappedAccounts: plan.identities.length,
    unmappedAccounts: plan.state.members.filter(member => member.active).length - plan.identities.length, localDraftCopies: plan.recoveryEntries.length };
}
