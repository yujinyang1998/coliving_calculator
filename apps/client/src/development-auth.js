import { developmentAccounts } from './development-accounts.js';

const storageKey = 'coliving-development-actor';
const listeners = new Set();
let session = null, opening, initialized = false, generation = 0;
const user = () => session?.user || null;
const changed = () => { for (const listener of listeners) listener(user()); };
const unavailable = () => new Error('Start the local fictional household with npm run dev from the repository root.');

async function select(actor) {
  if (globalThis.location?.origin !== 'http://127.0.0.1:5173'
    || !developmentAccounts.some(account => account.id === actor)) throw unavailable();
  const current = ++generation;
  try {
    const response = await fetch('/__dev/session', { method: 'POST', cache: 'no-store', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Coliving-Request': '1' }, body: JSON.stringify({ actor }) });
    const value = await response.json();
    if (!response.ok || !value.user?.emailVerified || !value.token) throw unavailable();
    if (current !== generation) return user();
    session = value; initialized = true; sessionStorage.setItem(storageKey, actor); changed();
    return user();
  } catch { throw unavailable(); }
}
async function ready() {
  if (initialized) return user();
  if (!opening) opening = (async () => {
    const actor = sessionStorage.getItem(storageKey);
    if (developmentAccounts.some(account => account.id === actor)) return select(actor);
    initialized = true; return null;
  })().finally(() => { opening = null; });
  return opening;
}

export const firebaseAuthConfigured = true;
export const firebaseAuth = {
  ready, currentUser: user, signIn: select,
  subscribe(next, failure = () => {}) {
    listeners.add(next); ready().then(next, failure); return () => listeners.delete(next);
  },
  async getIdToken() { await ready(); if (!session) throw new Error('Choose a fictional local account.'); return session.token; },
  async signOut() { generation++; session = null; initialized = true; sessionStorage.removeItem(storageKey); changed(); },
};
