import { createHouseholdDemo, execute, upgradeHouseholdState } from '../../../packages/application/household.js';

export const PREVIEW_FORMAT_VERSION = 1;
export const PREVIEW_DATABASE_NAME = 'coliving-monthly-preview';
const STORE = 'households';
const KEY = 'current';
const clone = value => JSON.parse(JSON.stringify(value));
const newGeneration = () => globalThis.crypto?.randomUUID?.() || `generation-${Date.now()}-${Math.random().toString(36).slice(2)}`;

export class PreviewStorageError extends Error {
  constructor(message, code = 'STORAGE') { super(message); this.name = 'PreviewStorageError'; this.code = code; }
}

function validState(state) {
  const record = value => !!value && typeof value === 'object' && !Array.isArray(value);
  const records = value => Array.isArray(value) && value.every(record);
  return record(state) && typeof state.id === 'string' && !!state.id
    && Number.isSafeInteger(state.revision) && state.revision >= 0
    && ['members', 'residents', 'bills', 'history'].every(key => records(state[key]))
    && record(state.policies) && Object.values(state.policies).every(record)
    && ['billPayments', 'reimbursements', 'appliedCommands'].every(key => state[key] === undefined || records(state[key]));
}

export function savedEnvelope(state, savedAt = new Date().toISOString(), generation = newGeneration()) {
  if (!validState(state)) throw new PreviewStorageError('The saved household is invalid. Existing browser data was not replaced.', 'FORMAT');
  return { formatVersion: PREVIEW_FORMAT_VERSION, generation, savedAt, state: clone(state) };
}

export function readSavedEnvelope(value) {
  if (!value || value.formatVersion !== PREVIEW_FORMAT_VERSION || !validState(value.state)
    || value.generation !== undefined && (typeof value.generation !== 'string' || !value.generation)) {
    throw new PreviewStorageError('This browser has an unsupported or damaged saved household. Existing data was not replaced.', 'FORMAT');
  }
  return clone(value.state);
}

export function resetRevision(previous, initial) {
  if (!validState(previous) || !validState(initial) || previous.revision === Number.MAX_SAFE_INTEGER) {
    throw new PreviewStorageError('Cannot reset an invalid saved household.', 'FORMAT');
  }
  return { ...clone(initial), revision: previous.revision + 1 };
}

export function recoveryState(rawEnvelope, initial) {
  const revision = rawEnvelope?.state?.revision;
  if (Number.isSafeInteger(revision) && revision >= 0) return resetRevision({ ...initial, revision }, initial);
  return resetRevision(initial, initial);
}

export function requireGeneration(expected, actual) {
  if (expected !== actual) throw new PreviewStorageError('Conflict: this saved household was reset or replaced. Reload saved data before making changes.', 'CONFLICT');
}

// A single read/write transaction reads the latest revision, executes the domain
// command, and writes the result. UI state changes only after transaction commit.
export function createPreviewRepository({
  indexedDB = globalThis.indexedDB,
  databaseName = PREVIEW_DATABASE_NAME,
  initialState = createHouseholdDemo,
  executeCommand = execute,
  upgradeState = upgradeHouseholdState,
} = {}) {
  let connection, loadedGeneration;
  function open() {
    if (connection) return connection;
    if (!indexedDB) return Promise.reject(new PreviewStorageError('Browser storage is unavailable. Changes cannot be saved.'));
    connection = new Promise((resolve, reject) => {
      let request, blocked = false;
      try { request = indexedDB.open(databaseName, 1); }
      catch { reject(new PreviewStorageError('Browser storage could not be opened. Changes cannot be saved.')); return; }
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
      };
      request.onerror = () => reject(new PreviewStorageError('Browser storage could not be opened. Changes cannot be saved.'));
      request.onblocked = () => { blocked = true; reject(new PreviewStorageError('Close older preview tabs, then retry opening saved data.')); };
      request.onsuccess = () => {
        const db = request.result;
        if (blocked) { db.close(); return; }
        db.onversionchange = () => { db.close(); connection = undefined; };
        resolve(db);
      };
    }).catch(error => { connection = undefined; throw error; });
    return connection;
  }

  async function transaction(operation, { checkGeneration = false, recover = false, replaceGeneration = false } = {}) {
    const expectedGeneration = loadedGeneration;
    const db = await open();
    return new Promise((resolve, reject) => {
      let result, resultGeneration, failure, tx;
      try { tx = db.transaction(STORE, 'readwrite'); }
      catch { reject(new PreviewStorageError('Browser storage is not available. Your changes have not been saved.')); return; }
      tx.oncomplete = () => { loadedGeneration = resultGeneration; resolve(clone(result)); };
      tx.onabort = () => reject(failure || new PreviewStorageError('Browser storage could not save your changes. Your draft is still available.'));
      tx.onerror = () => { /* onabort reports failure only after the transaction ends. */ };
      const store = tx.objectStore(STORE), request = store.get(KEY);
      request.onsuccess = () => {
        try {
          const raw = request.result;
          const generation = typeof raw?.generation === 'string' ? raw.generation : raw === undefined ? newGeneration() : 'legacy';
          if (checkGeneration) requireGeneration(expectedGeneration, generation);
          let current;
          try { current = recover ? recoveryState(raw, initialState()) : raw === undefined ? initialState() : upgradeState(readSavedEnvelope(raw)); }
          catch (cause) { throw cause instanceof PreviewStorageError ? cause : new PreviewStorageError(cause.message || 'The saved household could not be read.', 'FORMAT'); }
          const next = operation(current);
          result = next;
          resultGeneration = replaceGeneration ? newGeneration() : generation;
          store.put(savedEnvelope(next, new Date().toISOString(), resultGeneration), KEY);
        } catch (error) { failure = error; tx.abort(); }
      };
    });
  }

  return {
    // Source-backed imports and version upgrades join the same transaction as
    // hydration. A failed import never leaves a partly populated household.
    load: ({ prepare = state => state } = {}) => transaction(prepare),
    commit: (actor, command) => transaction(state => executeCommand(state, actor, command), { checkGeneration: true }),
    reset: expectedRevision => transaction(state => {
      if (state.revision !== expectedRevision) throw new PreviewStorageError('Conflict: saved data changed in another tab. Reload it before resetting.', 'CONFLICT');
      return resetRevision(state, initialState());
    }, { checkGeneration: true, replaceGeneration: true }),
    // Only an explicit, confirmed recovery action may replace unreadable data.
    recover: () => transaction(state => state, { recover: true, replaceGeneration: true }),
    close: async () => { if (connection) (await connection).close(); connection = undefined; },
  };
}
