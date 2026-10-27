// Explicit one-off cleanup. This module is never imported by the application.
export const retiredBrowserDatabases = Object.freeze(['coliving-monthly-preview', 'coliving-workbook-household']);
export async function purgeRetiredBrowserData({ indexedDB = globalThis.indexedDB,
  localStorage = globalThis.localStorage, sessionStorage = globalThis.sessionStorage } = {}) {
  const databases = [];
  for (const name of retiredBrowserDatabases) {
    if (!indexedDB) throw new Error('Browser database storage is unavailable.');
    await new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = resolve;
      request.onerror = () => reject(new Error(`Could not delete retired browser database ${name}.`));
      request.onblocked = () => reject(new Error(`Close older household tabs before deleting ${name}.`));
    });
    databases.push(name);
  }
  const keys = [];
  for (const storage of [localStorage, sessionStorage]) {
    if (!storage) continue;
    const matching = Array.from({ length: storage.length }, (_, index) => storage.key(index))
      .filter(key => key === 'coliving-preview-dataset' || key?.startsWith('coliving-unsubmitted-v1:'));
    for (const key of matching) { storage.removeItem(key); keys.push(key); }
  }
  return { databases, keys };
}
