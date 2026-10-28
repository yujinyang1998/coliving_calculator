import { ApiError } from '../../apps/api/errors.js';
import { MODEL_CONTRACT, COLLECTIONS, emptyModel, encodeRecord, decodeRecord, columnName } from './storage-schema.js';

const metadata = new WeakMap();
// Startup rows are reusable only alongside a fresh authorized primary snapshot.
// Keep raw detached rows, never authorization decisions, commands or backups.
const readCaches = new WeakMap();
const cacheEntryLimit = 64, cacheByteLimit = 16 * 1024 * 1024;
const canonical = value => JSON.stringify(sort(value));
function sort(value) { return Array.isArray(value) ? value.map(sort) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sort(value[key])])) : value; }
const same = (a, b) => canonical(a) === canonical(b);
const issue = (code, status, message) => new ApiError(message, status, code);
const unavailable = () => issue('STORAGE', 503, 'Shared storage is unavailable. Keep your draft and retry the same submission.');
const conflict = () => issue('CONFLICT', 409, 'Saved data changed. Reload and review your retained draft.');
const forbidden = () => issue('FORBIDDEN', 403, 'An active household account is required.');
const paused = () => issue('WRITES_PAUSED', 503, 'Saving is paused for maintenance. Keep your draft.');
const actorId = session => session.actor ?? session.memberId;
const table = collection => { if (!Object.hasOwn(MODEL_CONTRACT, collection)) throw new Error('Unknown billing collection'); return MODEL_CONTRACT[collection].table; };
const columns = collection => [...(collection === 'household' ? [] : ['household_id', 'ordinal']), ...Object.keys(MODEL_CONTRACT[collection].fields).map(columnName)];
const identitySQL = `EXISTS(SELECT 1 FROM bv3_login_identities i JOIN bv3_members m ON m.household_id=i.household_id AND m.id=i.member_id WHERE i.household_id=h.id AND i.id=? AND i.member_id=? AND i.active=1 AND m.active=1 AND i.provider=? AND i.issuer IS ? AND i.subject IS ?)`;
const identityParams = session => [session.identityId, actorId(session), session.provider, session.issuer ?? null, session.subject ?? null];
function writableScope(state) {
  // A projected or detached record must never turn omitted fields into NULLs,
  // including when a matching command receipt would otherwise replay early.
  const scope = metadata.get(state);
  if (!scope?.writable) throw issue('READ_ONLY_SCOPE', 500, 'Only an original full-field storage scope may be committed.');
  return scope;
}

/** Values are always bound. The caller is trusted server code, not HTTP input. */
export function modelInsert(collection, rows, { update = false } = {}) {
  if (!rows.length) return null;
  const fields = columns(collection), keys = collection === 'household' ? ['id'] : ['household_id', 'id'];
  return { sql: `INSERT INTO ${table(collection)} (${fields.join(',')}) SELECT ${fields.map(name => `json_extract(value,'$.${name}')`).join(',')} FROM json_each(?) WHERE 1${update ? ` ON CONFLICT(${keys.join(',')}) DO UPDATE SET ${fields.filter(name => !keys.includes(name)).map(name => `${name}=excluded.${name}`).join(',')}` : ''}`, params: [JSON.stringify(rows)] };
}

function verifyImmutable(collection, before, next) {
  if (!next) throw issue('IMMUTABLE', 422, 'Saved records and history are retained; use a correction.');
  if (['commandHistory', 'paymentAllocations'].includes(collection) && !same(before, next)) throw issue('IMMUTABLE', 422, 'Saved receipts and allocations cannot be replaced.');
  const locked = collection === 'settlements' ? Object.keys(before).filter(key => key !== 'status')
    : collection === 'obligations' ? ['id', 'rootId', 'settlementId', 'billId', 'invoiceId', 'fromId', 'toId', 'kind', 'amountCents', 'originalChargeCents']
      : collection === 'payments' ? ['id', 'kind', 'sourceKind', 'legacyId', 'fromId', 'toId', 'billId', 'invoiceId', 'amountCents', 'paidOn', 'recordedBy']
        : collection === 'bills' && before.snapshot ? ['snapshot'] : [];
  if (locked.some(key => !same(before[key] ?? null, next[key] ?? null))) throw issue('IMMUTABLE', 422, 'A saved financial record cannot be replaced; record a version or reversal.');
}

/** The before scope defines exactly which existing records may change. A new
 * identifier is an INSERT, never an upsert of an unseen record. */
export function planModelChanges(before, next) {
  const scope = writableScope(before);
  if (before.modelVersion !== 3 || next.modelVersion !== 3 || before.household.id !== next.household.id || next.household.revision !== before.household.revision + 1) throw conflict();
  const original = scope.rows, statements = [];
  for (const collection of COLLECTIONS) {
    const prior = new Map(before[collection].map(row => [row.id, row]));
    const after = new Map(next[collection].map(row => [row.id, row]));
    if (after.size !== next[collection].length || prior.size !== before[collection].length) throw issue('VALIDATION', 422, 'Duplicate record identity.');
    for (const [id, row] of prior) verifyImmutable(collection, row, after.get(id));
    const oldRows = new Map((original[collection] || []).map(row => [row.id, row])), insert = [], update = [];
    let added = 0;
    for (const [id, row] of after) {
      if (prior.has(id) && same(prior.get(id), row)) continue;
      // Monotonic revision bands preserve append order across partial scopes;
      // invoices have their own explicit child position independent of this.
      const ordinal = oldRows.get(id)?.ordinal ?? (prior.has(id) ? before[collection].findIndex(item => item.id === id) : next.household.revision * 100000 + added++);
      if (!Number.isSafeInteger(ordinal) || added >= 100000) throw issue('VALIDATION', 422, 'Command is too large.');
      const encoded = encodeRecord(collection, row, next.household.id, ordinal);
      (prior.has(id) ? update : insert).push(encoded);
    }
    const changed = modelInsert(collection, update, { update: true }); if (changed) statements.push(changed);
    const created = modelInsert(collection, insert); if (created) statements.push(created);
  }
  return statements;
}

export function createBillingV3Repository(binding, { cacheBinding = binding } = {}) {
  if (!binding?.prepare || !binding?.batch) throw unavailable();
  const db = binding.withSession ? binding.withSession('first-primary') : binding;
  const prepare = ({ sql, params = [] }) => db.prepare(sql).bind(...params);
  const headerQuery = session => ({ sql: `SELECT h.* FROM bv3_households h WHERE h.id=? AND ${identitySQL}`, params: [session.householdId, ...identityParams(session)] });
  const checkHeader = row => { if (!row) throw forbidden(); return decodeRecord('household', row); };
  async function header(session) { try { return checkHeader(await prepare(headerQuery(session)).first()); } catch (cause) { if (cause instanceof ApiError) throw cause; throw unavailable(); } }
  async function identity(claims) {
    if (typeof claims.email !== 'string' || !claims.email.trim() || typeof claims.issuer !== 'string' || !claims.issuer || typeof claims.subject !== 'string' || !claims.subject) throw forbidden();
    const email = claims.email.trim().toLowerCase();
    try {
      const matches = await db.prepare('SELECT i.*,m.role FROM bv3_login_identities i JOIN bv3_members m ON m.household_id=i.household_id AND m.id=i.member_id WHERE i.provider=? AND i.issuer=? AND i.email=? AND i.active=1 AND m.active=1 AND i.subject=?').bind('firebase', claims.issuer, email, claims.subject).all();
      if (matches.results.length !== 1) throw forbidden();
      const row = matches.results[0];
      return { householdId: row.household_id, actor: row.member_id, identityId: row.id, provider: 'firebase', issuer: claims.issuer, subject: claims.subject, email, role: row.role };
    } catch (cause) { if (cause instanceof ApiError) throw cause; throw unavailable(); }
  }
  async function readScope(session, selections = [], { cache = false } = {}) {
    if (selections.length > 30) throw issue('QUERY_BUDGET', 500, 'Read exceeds the bounded query budget.');
    // Only trusted server selections choose columns. Full records remain the
    // default, and every projected scope is read-only even if it selects all fields.
    const masks = new Map();
    for (const { collection, fields } of selections) {
      if (!COLLECTIONS.includes(collection)) throw new Error('Unknown scope collection');
      if (fields !== undefined && (!Array.isArray(fields) || !fields.length || new Set(fields).size !== fields.length
        || fields.some(field => typeof field !== 'string' || !Object.hasOwn(MODEL_CONTRACT[collection].fields, field)))) throw new Error('Invalid trusted scope fields');
      if (collection === 'members' && fields !== undefined) throw new Error('Authorized members must retain full fields');
      const mask = fields === undefined ? null : Object.keys(MODEL_CONTRACT[collection].fields).filter(field => field === 'id' || fields.includes(field));
      if (masks.has(collection) && !same(masks.get(collection), mask)) throw new Error('Use consistent scope fields for each collection');
      masks.set(collection, mask);
    }
    const selected = [{ collection: 'members' }, ...selections.filter(item => item.collection !== 'members')];
    const statements = selected.map(({ collection, whereSQL, params = [], orderBy, limit }) => {
      if (!COLLECTIONS.includes(collection)) throw new Error('Unknown scope collection');
      if (whereSQL && /;|--|\/\*/.test(whereSQL) || orderBy && !/^[a-z_,.\s]+$/i.test(orderBy)) throw new Error('Invalid trusted scope SQL');
      if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 10000)) throw new Error('Invalid scope limit');
      const mask = masks.get(collection), fields = mask ? ['household_id', 'ordinal', ...mask.map(columnName)].join(',') : '*';
      return { sql: `SELECT ${fields} FROM ${table(collection)} WHERE household_id=?${whereSQL ? ` AND (${whereSQL})` : ''}${orderBy ? ` ORDER BY ${orderBy}` : ''}${limit ? ` LIMIT ${limit}` : ''}`, params: [session.householdId, ...params] };
    });
    let result, costs = [];
    let store, key;
    const context = rows => canonical([rows[0].results[0], rows[1].results]);
    if (cache && statements.length > 1) {
      store = readCaches.get(cacheBinding);
      if (!store) { store = { entries: new Map(), bytes: 0 }; readCaches.set(cacheBinding, store); }
      key = canonical([headerQuery(session), statements]);
      const saved = store.entries.get(key);
      if (saved) {
        let fresh;
        try { fresh = await db.batch([headerQuery(session), statements[0]].map(prepare)); } catch { throw unavailable(); }
        checkHeader(fresh[0].results[0]);
        costs.push(...fresh);
        if (saved.context === context(fresh)) {
          // A hit still checks current identity, membership, settings and pause.
          // JSON decoding also prevents a projection from mutating future reads.
          result = [...fresh, ...JSON.parse(saved.json).map(results => ({ results }))];
          if (store.entries.get(key) === saved) { store.entries.delete(key); store.entries.set(key, saved); }
        }
      }
    }
    if (!result) {
      try { result = await db.batch([headerQuery(session), ...statements].map(prepare)); } catch { throw unavailable(); }
      checkHeader(result[0].results[0]);
      costs.push(...result);
      if (store) {
        const saved = { context: context(result), json: JSON.stringify(result.slice(2).map(row => row.results)) };
        saved.bytes = 2 * (key.length + saved.context.length + saved.json.length);
        const previous = store.entries.get(key);
        if (previous) { store.bytes -= previous.bytes; store.entries.delete(key); }
        if (saved.bytes <= cacheByteLimit) {
          store.entries.set(key, saved); store.bytes += saved.bytes;
          while (store.entries.size > cacheEntryLimit || store.bytes > cacheByteLimit) {
            const oldest = store.entries.keys().next().value;
            store.bytes -= store.entries.get(oldest).bytes; store.entries.delete(oldest);
          }
        }
      }
    }
    const household = checkHeader(result[0].results[0]), state = emptyModel(household), rows = {};
    for (const [index, selection] of selected.entries()) {
      const name = selection.collection;
      rows[name] = [...new Map([...(rows[name] || []), ...result[index + 1].results].map(row => [row.id, row])).values()].sort((a, b) => a.ordinal - b.ordinal || a.id.localeCompare(b.id));
      state[name] = rows[name].map(row => decodeRecord(name, row));
    }
    metadata.set(state, { rows, writable: ![...masks.values()].some(mask => mask !== null) });
    return { state, header: household, metrics: { statements: costs.length, rowsRead: costs.reduce((sum, row) => sum + (row.meta?.rows_read || 0), 0), rowsWritten: costs.reduce((sum, row) => sum + (row.meta?.rows_written || 0), 0) } };
  }
  async function load(session) {
    const result = await readScope(session, COLLECTIONS.filter(name => name !== 'members').map(collection => ({ collection })));
    const actor = result.state.members.find(row => row.id === actorId(session));
    if (actor?.role !== 'owner' && result.state.household.primaryOwnerId !== actorId(session)) throw forbidden();
    return result.state;
  }
  async function receipt(session, command) {
    let saved;
    try { saved = await db.prepare(`SELECT r.*,h.revision AS current_revision FROM bv3_households h LEFT JOIN bv3_command_history r ON r.household_id=h.id AND r.command_id=? WHERE h.id=? AND ${identitySQL}`).bind(command.commandId, session.householdId, ...identityParams(session)).first(); }
    catch { throw unavailable(); }
    if (!saved) throw forbidden();
    if (saved.id == null) return null;
    const row = decodeRecord('commandHistory', saved);
    if (row.kind !== 'command' || row.actorId !== actorId(session) || !same(row.requestJson, command)) throw conflict();
    return { result: structuredClone(row.resultJson), revision: row.revision, replayed: true };
  }
  async function commitScope(session, command, before, next) {
    writableScope(before);
    const replay = await receipt(session, command); if (replay) return replay;
    if (session.householdId !== before.household.id || command.householdId !== undefined && command.householdId !== session.householdId || command.expectedRevision !== before.household.revision) throw conflict();
    if (before.household.writesPaused) throw paused();
    const savedReceipt = next.commandHistory.find(row => row.kind === 'command' && row.commandId === command.commandId);
    if (!savedReceipt || savedReceipt.actorId !== actorId(session) || !same(savedReceipt.requestJson, command) || savedReceipt.revision !== next.household.revision) throw issue('VALIDATION', 422, 'A command must include its exact immutable receipt.');
    const changes = planModelChanges(before, next), encoded = encodeRecord('household', next.household);
    const set = Object.keys(encoded).filter(name => name !== 'id');
    const statements = [
      { sql: `SELECT CASE WHEN EXISTS(SELECT 1 FROM bv3_households h WHERE h.id=? AND h.revision=? AND h.writes_paused=0 AND ${identitySQL}) THEN 1 ELSE json('BILLING_GUARD_FAILED') END AS ok`, params: [session.householdId, before.household.revision, ...identityParams(session)] },
      { sql: `UPDATE bv3_households SET ${set.map(name => `${name}=?`).join(',')} WHERE id=?`, params: [...set.map(name => encoded[name]), session.householdId] }, ...changes,
    ];
    if (statements.length > 40) throw issue('QUERY_BUDGET', 500, 'Command exceeds the atomic query budget.');
    try {
      await db.batch(statements.map(prepare));
      return { result: structuredClone(savedReceipt.resultJson), revision: next.household.revision, replayed: false };
    } catch (cause) {
      // A committed command whose response was lost is recovered from the exact
      // receipt; a failed transaction never reports success.
      const committed = await receipt(session, command); if (committed) return committed;
      const current = await header(session);
      if (current.writesPaused) throw paused();
      if (current.revision !== before.household.revision) throw conflict();
      if (/UNIQUE constraint|PRIMARY KEY|FOREIGN KEY|IMMUTABLE|INVALID_PAYMENT_ALLOCATION|CHECK constraint/i.test(cause.message || '')) throw issue('VALIDATION', 422, 'The saved record conflicts with a protected identity, relationship or financial constraint.');
      throw unavailable();
    }
  }
  async function importModel(model) {
    if (model.modelVersion !== 3) throw new Error('Unsupported model version');
    const statements = [{ sql: "SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM bv3_households) THEN 1 ELSE json('TARGET_NOT_EMPTY') END AS ok", params: [] }, modelInsert('household', [encodeRecord('household', model.household)])];
    for (const collection of COLLECTIONS) {
      const statement = modelInsert(collection, model[collection].map((row, index) => encodeRecord(collection, row, model.household.id, index)));
      if (statement) statements.push(statement);
    }
    await db.batch(statements.map(prepare));
    return { householdId: model.household.id, revision: model.household.revision, counts: Object.fromEntries(COLLECTIONS.map(name => [name, model[name].length])) };
  }
  return { identity, header, readScope, load, receipt, commitScope, importModel };
}
