// Engineering estimates, not latency acceptance thresholds. Keep the profile
// in evidence so a future estimate change cannot silently reinterpret a run.
export const HOSTED_ESTIMATES = Object.freeze({ http: 750, backup: 2000, firebase: 1000,
  browser: 5000, dom: 250, screenshot: 500, build: 60000, test: 120000, upload: 60000 });
export const DISCOVERY_MS = 120000;
export const CLEANUP_MS = 15000;
export const CLOUD_DIAGNOSTIC_ATTACH_MS = 12000;
export const CLOUD_DIAGNOSTIC_READINESS_MS = 30000 + CLOUD_DIAGNOSTIC_ATTACH_MS;
export const CLOUD_DIAGNOSTIC_FLUSH_MS = 5000;
export const PERSISTED_LOG_VISIBILITY_MS = 120000;
const count = (value, max = Number.MAX_SAFE_INTEGER) => {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) throw Error('Unsupported hosted verification workload.');
  return value;
};

export function buildHostedBudget(phase, workload = {}, fixedMs = 0) {
  count(fixedMs);
  let variableMs = 0;
  for (const [unit, amount] of Object.entries(workload)) {
    if (!Object.hasOwn(HOSTED_ESTIMATES, unit)) throw Error('Unknown hosted workload unit.');
    variableMs += count(amount) * HOSTED_ESTIMATES[unit];
  }
  const workMs = fixedMs + 3 * variableMs;
  count(workMs);
  return Object.freeze({ profileVersion: 1, phase, workload: Object.freeze({ ...workload }), fixedMs,
    variableMs, margin: 3, workMs, cleanupMs: CLEANUP_MS, timeoutMs: workMs + CLEANUP_MS });
}

export function composeHostedBudgets(phase, children, workload = {}, fixedMs = 0) {
  const own = buildHostedBudget(phase, workload, fixedMs);
  const childMs = children.reduce((sum, child) => sum + count(child.timeoutMs), 0);
  const workMs = own.workMs + childMs;
  count(workMs);
  return Object.freeze({ ...own, children: children.map(child => ({ phase: child.phase, timeoutMs: child.timeoutMs })),
    childMs, workMs, timeoutMs: workMs + CLEANUP_MS });
}

/** Each target creates/deletes one tail and makes one anonymous readiness
 * request. Attachment propagation is fixed per target; terminal flush is shared. */
export function cloudDiagnosticsBudget(targets, { persistedRequests = 0, persistedAccess = false } = {}) {
  if (![1, 2].includes(targets)) throw Error('Unsupported diagnostic target selection.');
  count(persistedRequests, 100000);
  const access = persistedAccess ? targets : 0;
  return { ...buildHostedBudget('cloud-diagnostics', { http: targets * 3 + access + persistedRequests },
    CLOUD_DIAGNOSTIC_FLUSH_MS + targets * CLOUD_DIAGNOSTIC_ATTACH_MS + (persistedRequests ? PERSISTED_LOG_VISIBILITY_MS : 0)),
    counts: { diagnosticProbes: targets, diagnosticCollectors: targets, diagnosticControlRequests: targets * 2,
      ...(persistedAccess ? { persistedAccessChecks: access, persistedMaximumQueries: persistedRequests } : {}) } };
}

/** Collector-only discovery has its own allowance; it cannot borrow account
 * journeys or shrink a readiness operation to an HTTP estimate. */
export function cloudPreflightBudget(targets, options) {
  const lifecycle = cloudDiagnosticsBudget(targets, options);
  return { ...lifecycle, phase: 'hosted-cloud-preflight', discoveryMs: DISCOVERY_MS,
    workMs: DISCOVERY_MS + lifecycle.workMs, timeoutMs: DISCOVERY_MS + lifecycle.timeoutMs };
}

export function apiBudget({ periods, mode = 'preflight', paceMs = 1100, completedRequests = 0, firebaseRequests = 4 } = {}) {
  if (!['preflight', 'writes'].includes(mode) || count(periods, 100) < 1) throw Error('Unsupported hosted API workload.');
  count(paceMs, 2000);
  const requests = 2 * periods + (mode === 'writes' ? 113 : 13);
  count(completedRequests, requests);
  // The denied resident backup is an ordinary error response. Successful full
  // backups: two in preflight, three additional in the financial journey.
  const backups = mode === 'writes' ? 5 : 2;
  const completedBackups = completedRequests >= 5 ? 1 : 0;
  const remainingBackups = backups - completedBackups;
  const remaining = requests - completedRequests;
  const plan = buildHostedBudget(`api-${mode}`, { http: remaining - remainingBackups, backup: remainingBackups,
    firebase: count(firebaseRequests, 4) }, Math.max(0, requests - 1 - Math.max(0, completedRequests - 1)) * paceMs);
  return { ...plan, counts: { periods, requests, remainingRequests: remaining } };
}

export function historicalBudget({ mode = 'preflight', paceMs = 1100 } = {}) {
  if (!['preflight', 'writes'].includes(mode)) throw Error('Unsupported historical workload.');
  count(paceMs, 2000);
  const requests = mode === 'writes' ? 8 : 3, backups = mode === 'writes' ? 4 : 2;
  return { ...buildHostedBudget(`historical-${mode}`, { http: requests - backups, backup: backups, firebase: 2 }, (requests - 1) * paceMs), counts: { requests } };
}

export function importedBudget({ mode = 'preflight', invoices = 0, attendance = 0, paceMs = 1100 } = {}) {
  count(invoices); count(attendance); count(paceMs, 2000);
  if (!['preflight', 'writes', 'receipts-only'].includes(mode)) throw Error('Unsupported imported workload.');
  const requests = mode === 'preflight' ? 7 : mode === 'receipts-only' ? 16 : 23 + attendance + 2 * invoices;
  if (requests > 160) throw Error('Reviewed imported workload exceeds its existing request ceiling.');
  const backup = mode === 'writes' ? 3 : 2;
  return { ...buildHostedBudget(`imported-${mode}`, { http: requests - backup, backup, firebase: 4 }, (requests - 1) * paceMs), counts: { requests, invoices, attendance } };
}

export function stagingUiBudget() {
  // Includes drafts, calendar/keyboard checks, reloads and logout isolation.
  return { ...buildHostedBudget('staging-ui', { http: 70, backup: 2, firebase: 6, browser: 1, dom: 180, screenshot: 36 }, 5 * 1500),
    counts: { sections: 30, composers: 6, screenshots: 36, signins: 3, reloads: 2 } };
}

export function productionUiBudget() {
  return { ...buildHostedBudget('production-ui', { http: 44, backup: 2, firebase: 4, browser: 1, dom: 100 }, 26 * 1500),
    counts: { sections: 18, widths: 3, signins: 2, reloads: 1 } };
}

export function performanceBudget({ roles = 2, widths = 2, logins = 10, warmups = 3, repetitions = 20, periods = 2 } = {}) {
  if (![1, 2].includes(roles) || ![1, 2].includes(widths)) throw Error('Unsupported performance selection.');
  count(logins, 10); count(warmups, 3); count(repetitions, 20); count(periods, 100);
  if (!logins || !repetitions || !periods) throw Error('Empty performance workload.');
  const contexts = roles * logins + roles * widths + 2, rounds = roles * widths * (repetitions + warmups);
  const perRound = 7 + (periods >= 2 ? 2 : 0), timedExecutions = contexts + rounds * perRound;
  const reportedSamples = roles * logins + roles * widths * repetitions * perRound;
  const readinessOperations = timedExecutions + rounds, settles = rounds + contexts;
  const fixedMs = settles * 1500 + (contexts - 1) * 3000;
  return { ...buildHostedBudget('performance', { http: readinessOperations, backup: 2, firebase: contexts * 2,
    browser: 1, dom: readinessOperations }, fixedMs),
    counts: { contexts, rounds, timedExecutions, reportedSamples, readinessOperations, settles } };
}

export function nativeCaptureBudget(seconds) {
  if (!count(seconds, 600)) throw Error('Unsupported capture duration.');
  return buildHostedBudget('native-capture', { http: 2 }, seconds * 1000);
}

export function releaseStageBudgets({ periods = 100, periodGrowth = 2, sourceFiles = 0, assetFiles = 0, rows = 0, bytes = 0, paceMs = 1100 } = {}) {
  count(periods, 100); count(sourceFiles); count(assetFiles); count(rows); count(bytes);
  // The financial journey creates exactly two periods. Reject before deployment
  // rather than run a later phase against an unsupported expanded inventory.
  if (![0, 2].includes(periodGrowth) || periods < 1 || periods + periodGrowth > 100) throw Error('Release requires capacity for its remaining labelled test periods.');
  const laterPeriods = periods + periodGrowth;
  const capture = plan => ({ ...plan, fixedMs: plan.fixedMs + 17000, workMs: plan.workMs + 17000, timeoutMs: plan.timeoutMs + 17000 });
  const hashWork = sourceFiles + assetFiles + Math.ceil(rows / 500) + Math.ceil(bytes / (1024 * 1024));
  const stages = {
    deploy: buildHostedBudget('deploy', { test: 1, build: 1, upload: 1, http: 10, dom: hashWork }),
    auth: capture(apiBudget({ periods, paceMs })),
    'historical-preflight': capture(historicalBudget({ paceMs })),
    financial: capture(apiBudget({ periods, mode: 'writes', paceMs })),
    historical: capture(historicalBudget({ mode: 'writes', paceMs })),
    recovery: capture(buildHostedBudget('recovery', { firebase: 2, backup: 1, http: 2, test: 1, dom: Math.ceil(rows / 500) })),
    ui: capture(stagingUiBudget()),
    performance: capture(performanceBudget({ periods: laterPeriods })),
    cold: buildHostedBudget('cold', { upload: 5, firebase: 10, http: 66, dom: hashWork * 5 }, 85000),
    native: buildHostedBudget('native', { dom: 64 + hashWork }),
  };
  for (const plan of Object.values(stages)) {
    if (1 + Math.floor(plan.workMs / 540000) > 64) throw Error('Release phase exceeds the native capture file ceiling.');
  }
  return stages;
}
