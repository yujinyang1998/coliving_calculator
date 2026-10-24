import { execute, upgradeHouseholdState } from '../application/household.js';
import { ApiError } from '../../apps/api/errors.js';

export const MAX_HOUSEHOLD_BYTES = 1800000;
const encoder = new TextEncoder();
const conflict = () => new ApiError('Saved data changed. Reload and review your draft before saving again.', 409, 'CONFLICT');
const forbidden = () => new ApiError('This account does not have access to the household.', 403, 'FORBIDDEN');
const storage = () => new ApiError('Shared storage is unavailable. Your changes were not reported as saved; retry with the same submission.', 503, 'STORAGE');
const record = value => value && typeof value === 'object' && !Array.isArray(value);

export function serializeHousehold(input) {
  const state = upgradeHouseholdState(input), json = JSON.stringify(state);
  if (encoder.encode(json).byteLength > MAX_HOUSEHOLD_BYTES) throw new ApiError('The saved household has reached its storage size limit. Export a backup and contact the owner; nothing was replaced.', 413, 'SIZE_LIMIT');
  return { state, json };
}
function parsedHousehold(row, validate = true) {
  if (!row) throw new ApiError('The household has not been migrated yet. Existing browser work is unchanged.', 503, 'NOT_MIGRATED');
  try {
    const parsed = JSON.parse(row.state_json), state = validate ? upgradeHouseholdState(parsed) : parsed;
    if (state.id !== row.id || state.revision !== row.revision) throw new Error();
    return state;
  } catch { throw new ApiError('The saved household requires recovery from a verified backup. No data was replaced.', 503, 'INTEGRITY'); }
}
function domainError(error) {
  if (error instanceof ApiError) return error;
  const message = error.message || 'This action could not be validated.';
  if (message === 'Invalid saved household data; existing browser data was not replaced' || message === 'Unsupported or invalid saved household') {
    return new ApiError('The saved household requires recovery from a verified backup. No data was replaced.', 503, 'INTEGRITY');
  }
  if (message.startsWith('Forbidden:')) return new ApiError(message, 403, 'FORBIDDEN');
  if (message.startsWith('Conflict:') || message.includes('Command ID reused')) return new ApiError(message, 409, 'CONFLICT');
  return new ApiError(message, 422, 'VALIDATION');
}

export function createD1Repository(binding) {
  if (!binding?.prepare) throw storage();
  // A request begins at the primary; a returned revision can never regress due
  // to read replication. No global session is shared between requests.
  const db = binding.withSession ? binding.withSession('first-primary') : binding;
  async function query(sql, params) {
    try { return await db.prepare(sql).bind(...params).first(); }
    catch { throw storage(); }
  }
  async function load(householdId, validate = true) {
    return parsedHousehold(await query('SELECT id, revision, state_json FROM households WHERE id = ?', [householdId]), validate);
  }
  async function identity(claims) {
    const row = await query('SELECT email, household_id, member_id, issuer, subject, active FROM identity_memberships WHERE email = ? AND issuer = ? AND active = 1', [claims.email, claims.issuer]);
    if (!row || row.subject !== null && row.subject !== claims.subject) throw forbidden();
    if (row.subject === null) {
      const bound = await query('UPDATE identity_memberships SET subject = ? WHERE email = ? AND issuer = ? AND active = 1 AND (subject IS NULL OR subject = ?) RETURNING member_id', [claims.subject, claims.email, claims.issuer, claims.subject]);
      if (!bound) throw forbidden();
    }
    return { actor: row.member_id, householdId: row.household_id, ...claims };
  }
  function activeMember(state, session) {
    if (!Array.isArray(state.members)) throw new ApiError('The saved household requires recovery from a verified backup. No data was replaced.', 503, 'INTEGRITY');
    if (!state.members.some(member => member.id === session.actor && member.active && ['owner', 'resident'].includes(member.role))) throw forbidden();
  }
  return {
    identity,
    async load(session) { const state = await load(session.householdId); activeMember(state, session); return state; },
    // Private transport into sessionProjection only: householdView performs
    // the complete domain validation before any result reaches the browser.
    // Backups and commands continue using the fully validated load path.
    async readForProjection(session) { const state = await load(session.householdId, false); activeMember(state, session); return state; },
    async commit(session, command) {
      // execute begins with complete saved-state validation, before permission
      // decisions or mutation. Avoid validating/cloning the same input twice;
      // the output is still fully validated by serializeHousehold before CAS.
      const state = await load(session.householdId, false); activeMember(state, session);
      let next;
      try { next = execute(state, session.actor, command); } catch (error) { throw domainError(error); }
      // Retries already present in the aggregate never append history or write.
      if (next.revision === state.revision) return state;
      const { json } = serializeHousehold(next);
      const saved = await query(`UPDATE households SET revision = ?, state_json = ?, updated_at = ?
        WHERE id = ? AND revision = ? AND EXISTS (
          SELECT 1 FROM identity_memberships WHERE email = ? AND issuer = ? AND subject = ?
            AND household_id = households.id AND member_id = ? AND active = 1
        ) RETURNING revision`, [next.revision, json, new Date().toISOString(), state.id, state.revision,
        session.email, session.issuer, session.subject, session.actor]);
      if (saved) return next;
      // A simultaneous identical retry may have committed first. Only an exact
      // existing receipt may succeed; a new command is never auto-rebased.
      const current = await load(session.householdId);
      if (current.appliedCommands.some(receipt => receipt.id === command.commandId)) {
        try { return execute(current, session.actor, command); } catch (error) { throw domainError(error); }
      }
      throw conflict();
    },
  };
}

/** Internal operator-only initial migration. There is deliberately no HTTP
 * endpoint accepting these statements or arbitrary household state. */
export function buildInitialImportStatements({ state: input, identities, migrationId, sourceChecksum, importedAt }) {
  const { state, json } = serializeHousehold(input);
  if (!Array.isArray(identities) || !identities.length || identities.length > 50
    || typeof migrationId !== 'string' || !/^[\w-]{1,128}$/.test(migrationId)
    || !/^[a-f0-9]{64}$/.test(sourceChecksum || '') || !Number.isFinite(Date.parse(importedAt))) throw new ApiError('Invalid migration plan.', 422, 'VALIDATION');
  const active = state.members.filter(member => member.active), emails = new Set(), members = new Set();
  for (const row of identities) {
    if (!record(row) || !active.some(member => member.id === row.memberId)
      || typeof row.email !== 'string' || row.email !== row.email.toLowerCase() || row.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email)
      || !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(row.issuer || '')
      || row.subject !== undefined && row.subject !== null && (typeof row.subject !== 'string' || !row.subject.trim() || row.subject.length > 256)
      || emails.has(row.email) || members.has(row.memberId)) throw new ApiError('Invalid migration identity mapping.', 422, 'VALIDATION');
    emails.add(row.email); members.add(row.memberId);
  }
  if (!members.has(state.primaryOwnerId)) throw new ApiError('Map the primary owner before migration.', 422, 'VALIDATION');
  return [
    { sql: 'INSERT INTO households (id, revision, state_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', params: [state.id, state.revision, json, importedAt, importedAt] },
    ...identities.map(row => ({ sql: 'INSERT INTO identity_memberships (email, household_id, member_id, issuer, subject, active) VALUES (?, ?, ?, ?, ?, 1)', params: [row.email, state.id, row.memberId, row.issuer, row.subject || null] })),
    { sql: 'INSERT INTO migration_receipts (household_id, migration_id, source_checksum, imported_revision, imported_at) VALUES (?, ?, ?, ?, ?)', params: [state.id, migrationId, sourceChecksum, state.revision, importedAt] },
  ];
}

export async function seedD1Household(binding, plan) {
  const statements = buildInitialImportStatements(plan), db = binding.withSession ? binding.withSession('first-primary') : binding;
  async function alreadyImported() {
    const receipt = await db.prepare('SELECT migration_id, source_checksum, imported_revision FROM migration_receipts WHERE household_id = ?').bind(plan.state.id).first();
    if (!receipt) return false;
    if (receipt.migration_id !== plan.migrationId || receipt.source_checksum !== plan.sourceChecksum || receipt.imported_revision !== plan.state.revision) throw conflict();
    const household = await db.prepare('SELECT id, revision, state_json FROM households WHERE id = ?').bind(plan.state.id).first();
    parsedHousehold(household);
    for (const row of plan.identities) {
      const saved = await db.prepare('SELECT household_id, member_id, issuer FROM identity_memberships WHERE email = ?').bind(row.email).first();
      if (!saved || saved.household_id !== plan.state.id || saved.member_id !== row.memberId || saved.issuer !== row.issuer) throw conflict();
    }
    return true;
  }
  if (await alreadyImported()) return { imported: false, householdId: plan.state.id };
  try { await db.batch(statements.map(({ sql, params }) => db.prepare(sql).bind(...params))); }
  catch (error) { if (await alreadyImported()) return { imported: false, householdId: plan.state.id }; throw storage(); }
  return { imported: true, householdId: plan.state.id };
}
