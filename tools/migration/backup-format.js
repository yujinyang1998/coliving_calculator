// This module is shared by the local-only export page and the offline validator.
// It performs no storage writes, network calls, or financial mutations.
export const BACKUP_FORMAT = 'coliving-browser-backup';
export const BACKUP_VERSION = 1;
export const WORKBOOK_DATABASE = 'coliving-workbook-household';
export const RECOVERY_PREFIX = 'coliving-unsubmitted-v1:workbook:';
const clone = value => JSON.parse(JSON.stringify(value));
export function canonicalJSON(value) {
  const sort = item => Array.isArray(item) ? item.map(sort) : item && typeof item === 'object'
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, sort(item[key])])) : item;
  return JSON.stringify(sort(value));
}
export async function checksum(value, crypto = globalThis.crypto) {
  if (!crypto?.subtle) throw new Error('SHA-256 is unavailable. The backup was not prepared.');
  const bytes = new TextEncoder().encode(canonicalJSON(value));
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
export function collectRecoveryStorage(storage, householdId) {
  const prefix = RECOVERY_PREFIX + encodeURIComponent(householdId) + ':';
  const entries = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (key?.startsWith(prefix)) entries.push({ key, value: storage.getItem(key) });
  }
  return entries.sort((a, b) => a.key.localeCompare(b.key));
}
export async function createBrowserBackup(envelope, recoveryEntries = [], { origin, exportedAt = new Date().toISOString(), crypto } = {}) {
  if (!envelope?.state?.id || envelope.formatVersion !== 1) throw new Error('No supported saved household was found. Nothing was changed.');
  const payload = { source: { database: WORKBOOK_DATABASE, store: 'households', key: 'current', origin },
    exportedAt, envelope: clone(envelope), recoveryEntries: clone(recoveryEntries) };
  return { format: BACKUP_FORMAT, version: BACKUP_VERSION, ...payload, integrity: {
    algorithm: 'SHA-256', canonicalization: 'sorted-object-keys-v1',
    payload: await checksum(payload, crypto), envelope: await checksum(payload.envelope, crypto),
    recoveryEntries: await checksum(payload.recoveryEntries, crypto),
  } };
}
export async function verifyBackupIntegrity(backup) {
  if (backup?.format !== BACKUP_FORMAT || backup.version !== BACKUP_VERSION || backup.integrity?.algorithm !== 'SHA-256'
    || backup.integrity.canonicalization !== 'sorted-object-keys-v1' || backup.source?.database !== WORKBOOK_DATABASE
    || backup.source?.store !== 'households' || backup.source?.key !== 'current' || !Array.isArray(backup.recoveryEntries)) {
    throw new Error('Unsupported or malformed browser backup.');
  }
  const { format, version, integrity, ...payload } = backup;
  for (const [key, value] of Object.entries({ payload, envelope: backup.envelope, recoveryEntries: backup.recoveryEntries })) {
    if (integrity[key] !== await checksum(value)) throw new Error(`Backup integrity check failed (${key}). No migration was prepared.`);
  }
  const prefix = RECOVERY_PREFIX + encodeURIComponent(backup.envelope?.state?.id) + ':';
  const keys = new Set();
  for (const entry of backup.recoveryEntries) {
    if (typeof entry?.key !== 'string' || !entry.key.startsWith(prefix) || typeof entry.value !== 'string' || keys.has(entry.key)) throw new Error('Invalid draft recovery scope.');
    keys.add(entry.key);
  }
  return true;
}
export async function readSavedHousehold(indexedDB = globalThis.indexedDB) {
  if (!indexedDB) throw new Error('Browser storage is unavailable.');
  if (indexedDB.databases && !(await indexedDB.databases()).some(db => db.name === WORKBOOK_DATABASE)) {
    throw new Error('No saved Excel household exists in this browser. Return to the original browser and address.');
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(WORKBOOK_DATABASE);
    // Aborting an upgrade also aborts creation when the database is absent.
    request.onupgradeneeded = () => request.transaction.abort();
    request.onerror = () => reject(new Error('The saved household could not be opened. Nothing was changed.'));
    request.onblocked = () => reject(new Error('The database is busy. Close older preview tabs and retry.'));
    request.onsuccess = () => {
      const db = request.result;
      try {
        const tx = db.transaction('households', 'readonly'), get = tx.objectStore('households').get('current');
        let envelope;
        get.onsuccess = () => { envelope = get.result; };
        tx.oncomplete = () => { db.close(); envelope ? resolve(envelope) : reject(new Error('There is no saved household to export.')); };
        tx.onabort = tx.onerror = () => { db.close(); reject(new Error('The saved household could not be read. Nothing was changed.')); };
      } catch { db.close(); reject(new Error('The saved household store is unavailable.')); }
    };
  });
}
