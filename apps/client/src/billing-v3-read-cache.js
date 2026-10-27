// Saved read models live only in this tab. Firebase owns authentication; these
// snapshots are display previews, never proof that a command is authorized.
const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const reads = new Set(['startup', 'session', 'periods', 'period', 'attendance', 'balances', 'notifications']);
const failure = (message, code, status = 0) => Object.assign(new Error(message), { code, status });
const obsolete = () => failure('This read belongs to an earlier page session.', 'OBSOLETE');
const keyFor = (scope, parameters = {}) => {
  if (!reads.has(scope)) throw failure('Unknown household read.', 'RESPONSE');
  return JSON.stringify([scope, Object.entries(parameters).filter(([, value]) => value !== undefined && value !== '')
    .map(([key, value]) => [key, String(value)]).sort(([left], [right]) => left.localeCompare(right))]);
};
function authorization(value, scope) {
  const member = Array.isArray(value?.members) ? value.members.find(row => row?.id === value.actor) : null;
  if (value?.apiVersion !== 3 || value.scope !== scope || !value.environment || typeof value.environment !== 'string'
    || !value.actor || typeof value.actor !== 'string' || !value.household?.id || typeof value.household.id !== 'string' || !Array.isArray(value.members)
    || !Number.isSafeInteger(value.household.revision) || value.household.revision < 0
    || !member || typeof member.role !== 'string' || !value.data || typeof value.data !== 'object' || Array.isArray(value.data)) {
    throw failure('This page did not finish loading. Retry loading saved records.', 'RESPONSE');
  }
  if (scope === 'startup' && (!['home', 'bills', 'attendance', 'balances', 'household', 'notifications'].includes(value.data.section)
    || !Array.isArray(value.data.billingPeriods) || typeof value.data.selectedPeriodId !== 'string'
    || !value.data.page || typeof value.data.page !== 'object' || Array.isArray(value.data.page))) {
    throw failure('This page did not finish loading. Retry loading saved records.', 'RESPONSE');
  }
  return JSON.stringify([value.environment, value.household.id, value.actor, member.role,
    member.active !== false, member.current !== false, value.household.primaryOwnerId || '']);
}

export function createBillingReadCache({ limit = 32, now = Date.now } = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Choose a positive read-cache limit.');
  const entries = new Map(), pending = new Map();
  let uid = '', identity = '', latest = null, generation = 0;
  function clear() {
    generation++; entries.clear(); pending.clear(); identity = ''; latest = null; uid = '';
  }
  function invalidate() {
    generation++; pending.clear();
    for (const entry of entries.values()) entry.stale = true;
  }
  function touch(key, entry) {
    entries.delete(key); entries.set(key, entry);
    while (entries.size > limit) entries.delete(entries.keys().next().value);
  }
  return {
    bindUser(nextUid) {
      const next = typeof nextUid === 'string' ? nextUid : '';
      if (next !== uid) { clear(); uid = next; }
    },
    clear,
    invalidate,
    context: () => clone(latest),
    peek(scope, parameters = {}) {
      const key = keyFor(scope, parameters), entry = entries.get(key);
      if (entry) touch(key, entry);
      return clone(entry);
    },
    async read(scope, parameters = {}, fetcher) {
      if (!uid) throw failure('Sign in to open your household.', 'UNAUTHENTICATED', 401);
      const key = keyFor(scope, parameters), epoch = generation;
      if (pending.has(key)) {
        const entry = await pending.get(key);
        if (epoch !== generation) throw obsolete();
        return clone(entry);
      }
      const existing = entries.get(key);
      if (existing) existing.stale = true;
      const job = Promise.resolve().then(async () => {
        if (epoch !== generation) throw obsolete();
        let value;
        try { value = await fetcher(); }
        catch (cause) {
          if (epoch !== generation) throw obsolete();
          if ([401, 403].includes(cause?.status) || ['AUTH', 'UNAUTHENTICATED', 'EMAIL_UNVERIFIED'].includes(cause?.code)) clear();
          throw cause;
        }
        if (epoch !== generation) throw obsolete();
        const nextIdentity = authorization(value, scope);
        if (scope === 'startup' && value.data.section !== parameters.section) throw failure('The requested page did not finish loading.', 'RESPONSE');
        if (identity && identity !== nextIdentity) {
          clear();
          throw failure('Your household access changed. Sign in again; your unfinished entries are kept.', 'SCOPE_CHANGED', 403);
        }
        if (latest && value.household.revision < latest.household.revision) {
          throw failure('A page returned an older saved revision. Retry loading before saving.', 'STALE_RESPONSE');
        }
        if (latest && value.household.revision > latest.household.revision) {
          for (const entry of entries.values()) if (entry.response.household.revision < value.household.revision) entry.stale = true;
        }
        identity = nextIdentity; latest = clone(value);
        const entry = { response: clone(value), fetchedAt: now(), stale: false };
        touch(key, entry);
        // The server resolves omitted/default selectors. Alias that exact page
        // snapshot under its effective selection for immediate return visits.
        if (scope === 'startup') {
          const effective = { ...parameters, section: value.data.section };
          delete effective.billId; delete effective.invoiceId;
          effective.periodId = value.data.selectedPeriodId || undefined;
          if (effective.section === 'attendance' && !effective.memberId) effective.memberId = value.actor;
          touch(keyFor(scope, effective), entry);
        }
        return entry;
      });
      pending.set(key, job);
      try {
        const entry = await job;
        if (epoch !== generation) throw obsolete();
        return clone(entry);
      }
      finally { if (pending.get(key) === job) pending.delete(key); }
    },
  };
}

// Shared by page instances, and discarded on reload. No browser storage or token
// participates in the cache key; the entry component binds the current UID.
export const billingReadCache = createBillingReadCache();
