import { createHash } from 'node:crypto';

export const DEVELOPMENT_SCOPE = Object.freeze({ accountId: 'c9d3f72f5fb5c3a9a49c36259bfb50ae', environment: 'staging', scriptName: 'coliving-calculator-v3-staging', namespaceId: 'b883c8954acf43beaa19f2ce1dac4498', databaseId: 'a715fda2-e2a5-4f2e-aa7b-ceeb8a9e1ebc' });
const canonical = x => Array.isArray(x) ? x.map(canonical) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map(k => [k, canonical(x[k])])) : x;
export const meterHash = x => createHash('sha256').update(JSON.stringify(canonical(x))).digest('hex');
const minute = 60000, finite = x => typeof x === 'number' && Number.isFinite(x) && x >= 0;
const iso = x => new Date(x).toISOString();
export function fixedWindow(setupStartedAt, lastOperationAt) {
  const a = Date.parse(setupStartedAt), b = Date.parse(lastOperationAt);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) throw Error('Ordered setup/last-operation timestamps required.');
  return { start: iso(Math.floor(a / minute) * minute), end: iso(Math.ceil((b + 2 * minute) / minute) * minute) };
}
function checkWindow(window, { accountWide = false } = {}) {
  const a = Date.parse(window?.start), b = Date.parse(window?.end);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a % minute || b % minute || b <= a || b - a > (accountWide ? 24 : 6) * 3600000) throw Error('A fixed UTC-minute aligned cohort or account-day window is required.');
  return [a, b];
}
export function conservativeValue(value) {
  if (!finite(value?.sum) || !finite(value.sampleInterval) || value.sampleInterval < 1) return null;
  if (value.sampleInterval === 1) return value.sum;
  const c = value.confidence95;
  if (c?.isValid !== true || ![c.estimate, c.lower, c.upper, c.sampleSize].every(finite) || !Number.isSafeInteger(c.sampleSize) || c.sampleSize <= 0 || c.lower > c.estimate || c.estimate > c.upper || c.upper < value.sum) return null;
  return c.upper;
}
export const stableMeterFingerprint = value => meterHash({ sum: value.sum, sampleInterval: value.sampleInterval, confidence95: value.confidence95, minutes: value.minutes });
const datasets = [
  { alias: 'workers', dataset: 'workersInvocationsAdaptive', filter: s => `scriptName:${JSON.stringify(s.scriptName)}`, fields: { workerRequests: ['requests', 'requests'] } },
  { alias: 'objects', dataset: 'durableObjectsInvocationsAdaptiveGroups', filter: s => `namespaceId:${JSON.stringify(s.namespaceId)}`, fields: { durableObjectRequests: ['requests', 'requests'] } },
  { alias: 'duration', dataset: 'durableObjectsPeriodicGroups', filter: s => `namespaceId:${JSON.stringify(s.namespaceId)}`, fields: { durableObjectDurationGbSeconds: ['duration', 'GB*s'], durableObjectRowsRead: ['rowsRead', 'rows'], durableObjectRowsWritten: ['rowsWritten', 'rows'] }, auxiliary: ['activeTime', 'cpuTime'] },
  { alias: 'd1', dataset: 'd1AnalyticsAdaptiveGroups', filter: s => `databaseId:${JSON.stringify(s.databaseId)}`, fields: { d1RowsRead: ['rowsRead', 'rows'], d1RowsWritten: ['rowsWritten', 'rows'] } },
];
export function buildMeterQuery(window, { accountWide = false, objectId, scope = DEVELOPMENT_SCOPE } = {}) {
  checkWindow(window, { accountWide });
  for (const key of Object.keys(DEVELOPMENT_SCOPE)) if (scope[key] !== DEVELOPMENT_SCOPE[key]) throw Error('Pinned isolated staging meter scope required.');
  if (objectId !== undefined && !/^[a-f\d]{64}$/i.test(objectId)) throw Error('Native object ID required.');
  const fields = datasets.flatMap(item => ['aggregate', 'minutes'].map(mode => {
    const scoped = accountWide ? '' : item.filter(scope) + (objectId && ['objects', 'duration'].includes(item.alias) ? `,objectId:${JSON.stringify(objectId)}` : '');
    const filter = `datetime_geq:${JSON.stringify(window.start)},datetime_lt:${JSON.stringify(window.end)}${scoped ? ',' + scoped : ''}`;
    const sums = [...new Set([...Object.values(item.fields).map(x => x[0]), ...(item.auxiliary || [])])];
    const confidence = sums.map(field => `${field}{estimate lower upper isValid sampleSize}`).join(' ');
    return `${item.alias}_${mode}:${item.dataset}(limit:10000,filter:{${filter}}){${mode === 'minutes' ? 'dimensions{datetimeMinute}' : ''}avg{sampleInterval}sum{${sums.join(' ')}}confidence(level:0.95){sum{${confidence}}}}`;
  }));
  return `{viewer{accounts(filter:{accountTag:${JSON.stringify(scope.accountId)}}){${fields.join(' ')}}}}`;
}
export function parseMeterResponse(response, window, { accountWide = false } = {}) {
  const [start, end] = checkWindow(window, { accountWide }), rows = response?.data?.viewer?.accounts;
  if (response?.status !== 200 || response.errors?.length || rows?.length !== 1) throw Error('Complete successful account meter response required.');
  const result = {};
  for (const dataset of datasets) {
    const aggregate = rows[0][dataset.alias + '_aggregate'], series = rows[0][dataset.alias + '_minutes'];
    if (!Array.isArray(aggregate) || aggregate.length !== 1 || !Array.isArray(series) || series.length >= 10000) throw Error('Missing, truncated or ambiguous aggregate/minute data.');
    const byMinute = new Map();
    for (const row of series) {
      const stamp = Date.parse(row.dimensions?.datetimeMinute);
      if (!Number.isFinite(stamp) || stamp % minute || stamp < start || stamp >= end || byMinute.has(stamp)) throw Error('Minute series differs from fixed window.');
      byMinute.set(stamp, row);
    }
    for (const [resource, [field, units]] of Object.entries(dataset.fields)) {
      const point = row => ({ sum: row?.sum?.[field] ?? null, sampleInterval: row?.avg?.sampleInterval ?? null, confidence95: row?.confidence?.sum?.[field] ?? null });
      const minutes = []; for (let stamp = start; stamp < end; stamp += minute) minutes.push({ start: iso(stamp), end: iso(stamp + minute), present: byMinute.has(stamp), ...point(byMinute.get(stamp)) });
      result[resource] = { units, ...point(aggregate[0]), window: { ...window }, minutes, minutesComplete: true,
        auxiliary: dataset.auxiliary ? { activeTime: { units: 'microseconds', sum: aggregate[0].sum?.activeTime ?? null, confidence95: aggregate[0].confidence?.sum?.activeTime ?? null }, cpuTime: { units: 'microseconds', sum: aggregate[0].sum?.cpuTime ?? null, confidence95: aggregate[0].confidence?.sum?.cpuTime ?? null } } : undefined };
    }
  }
  return result;
}
export async function settleMeter({ window, query, accountWide = false, save = async () => {}, now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), maxWaitMs = 15 * minute, progress = () => {} }) {
  const [, end] = checkWindow(window, { accountWide }); if (!Number.isSafeInteger(maxWaitMs) || maxWaitMs < minute || maxWaitMs > 15 * minute) throw Error('Settlement timeout must be 60 seconds to fifteen minutes.');
  if (now() < end) await sleep(end - now());
  const deadline = now() + maxWaitMs; let prior, final, lastError;
  for (let poll = 1; ; poll++) {
    const observedAt = iso(now());
    try {
      const meters = await query(window), fingerprint = meterHash(Object.fromEntries(Object.entries(meters).map(([key, value]) => [key, stableMeterFingerprint(value)])));
      const stable = prior?.fingerprint === fingerprint && Date.parse(observedAt) - Date.parse(prior.observedAt) >= minute && now() <= deadline;
      final = { status: stable && Object.values(meters).every(value => conservativeValue(value) !== null) ? 'passed' : 'pending', meters,
        resources: Object.fromEntries(Object.entries(meters).map(([key, value]) => [key, conservativeValue(value)])), observedAt, poll, window: { ...window } };
      for (const [key, value] of Object.entries(meters)) { value.complete = stable; value.fingerprint = stableMeterFingerprint(value); value.stableReads = stable ? [prior.meters[key], { observedAt, sum: value.sum, sampleInterval: value.sampleInterval, confidence95: value.confidence95, fingerprint: value.fingerprint }] : []; }
      await save({ poll, observedAt, status: final.status, meters }); progress({ phase: 'meter-settlement', poll, status: final.status, observedAt });
      if (final.status === 'passed') return final;
      prior = { fingerprint, observedAt, meters: Object.fromEntries(Object.entries(meters).map(([key, value]) => [key, { observedAt, sum: value.sum, sampleInterval: value.sampleInterval, confidence95: value.confidence95, fingerprint: value.fingerprint }])) };
    } catch (error) { lastError = error.message; await save({ poll, observedAt, status: 'pending', error: lastError }); progress({ phase: 'meter-settlement', poll, status: 'pending' }); prior = null; }
    if (now() + minute > deadline) return { ...(final || { meters: {}, resources: {} }), status: 'pending', reason: lastError || 'Fixed-window meters did not settle with usable confidence within fifteen minutes.', window: { ...window } };
    await sleep(minute);
  }
}
export function networkSummary(events) {
  const auth = { complete: true, authenticatedApiRequests: 0, serverAccountLookups: 0, sdkIdentityQueries: 0, sdkTokenExchanges: 0, passwordLogins: 0 }, buckets = new Map();
  for (const event of events) {
    const start = Date.parse(event.startedAt), end = Date.parse(event.endedAt);
    if (!['application', 'identity', 'token'].includes(event.kind) || !Number.isFinite(start) || !Number.isFinite(end) || end < start) throw Error('Complete sanitized request intervals required.');
    const lookup = event.kind === 'application' && event.authenticated === true, identity = event.kind === 'identity', token = event.kind === 'token';
    auth.authenticatedApiRequests += Number(lookup); auth.serverAccountLookups += Number(lookup); auth.sdkIdentityQueries += Number(identity); auth.sdkTokenExchanges += Number(token); auth.passwordLogins += Number(identity && event.method === 'signInWithPassword');
    for (let time = Math.floor(start / minute) * minute; time <= Math.floor(end / minute) * minute; time += minute) { const row = buckets.get(time) || { identity: 0, token: 0 }; row.identity += Number(lookup || identity); row.token += Number(token); buckets.set(time, row); }
  }
  const peak = field => Math.max(0, ...[...buckets.values()].map(row => row[field]));
  return { auth, peaks: { firebaseIdentityQueriesPerMinute: peak('identity'), firebaseUserQueriesPerMinute: peak('identity'), firebaseTokenExchangesPerMinute: peak('token') }, minutes: [...buckets].sort((a, b) => a[0] - b[0]).map(([time, value]) => ({ start: iso(time), ...value })), note: 'All authenticated API requests conservatively count one server account lookup, including failed/retried requests; every request interval is charged to every intersecting UTC minute and all queries are assigned to one user.' };
}
export function retainedGrowth(before, after, { rowsWritten, stateHashBefore, stateHashAfter } = {}) {
  if (before.databaseId !== after.databaseId || ![before.bytes, after.bytes].every(finite) || Date.parse(after.observedAt) <= Date.parse(before.observedAt)) throw Error('Ordered matching database inventory observations required.');
  const delta = after.bytes - before.bytes, readOnlyProven = rowsWritten === 0 && typeof stateHashBefore === 'string' && stateHashBefore === stateHashAfter;
  return { databaseId: before.databaseId, beforeBytes: before.bytes, afterBytes: after.bytes, beforeObservedAt: before.observedAt, afterObservedAt: after.observedAt, complete: delta > 0 || delta === 0 && readOnlyProven, bytes: delta > 0 ? delta : delta === 0 && readOnlyProven ? 0 : null, readOnlyProven, observedDeltaBytes: delta, note: delta <= 0 && !readOnlyProven ? 'Physical size granularity/lag does not establish zero retained growth after writes.' : 'Physical metadata observations retained; background and index growth are not subtracted.' };
}

export function assessCohortTraffic({ meters, events, workerFirstPaths, deliveredFailureProofs = [] }) {
  const applications = events.filter(event => event.kind === 'application'), failed = applications.filter(event => event.status === 0), used = new Set();
  const explained = failed.filter(event => {
    const index = deliveredFailureProofs.findIndex((proof, index) => !used.has(index) && proof.status === 200 && /^[a-f\d-]{36}$/.test(proof.traceId || '') && /^[a-f\d]{64}$/.test(proof.reportSha256 || '') && proof.role === event.role
      && Date.parse(proof.startedAt) <= Date.parse(event.endedAt) && Date.parse(proof.endedAt) >= Date.parse(event.startedAt));
    if (index < 0) return false; used.add(index); return true;
  });
  const mappingConfirmed = Array.isArray(workerFirstPaths) && workerFirstPaths.length === 2 && new Set(workerFirstPaths).size === 2 && workerFirstPaths.includes('/api') && workerFirstPaths.includes('/api/*');
  const bounds = meter => conservativeValue(meter) === null ? null : meter.sampleInterval === 1 ? [meter.sum, meter.sum] : [meter.confidence95.lower, meter.confidence95.upper];
  const worker = meters.workerRequests, object = meters.durableObjectRequests, workerBounds = bounds(worker), objectBounds = bounds(object), expected = applications.length;
  const workerConsistent = !!workerBounds && expected >= workerBounds[0] && expected <= workerBounds[1], objectConsistent = !!workerBounds && !!objectBounds && objectBounds[0] <= workerBounds[1];
  const complete = mappingConfirmed && workerConsistent && objectConsistent && explained.length === failed.length;
  return { status: complete ? 'passed' : 'pending', complete, contaminationFlag: !complete, mappingConfirmed, expectedWorkerRequests: expected,
    observedWorkerSum: worker?.sum ?? null, workerDelta: finite(worker?.sum) ? worker.sum - expected : null, workerBounds, objectBounds,
    failedApplicationAttempts: failed.length, explainedDeliveredFailures: explained.length, deliveredFailureProofs,
    sampledAttributionUncertainty: worker?.sampleInterval !== 1 || object?.sampleInterval !== 1,
    interpretation: 'Unsampled API-only Worker totals must equal all observed app attempts. Sampled bounds must contain that count; sampling uncertainty is explicit. DO counts may be lower after pre-object denials and are not equated to authenticated requests. Unknown failures or unexplained excess remain pending; no traffic is subtracted.' };
}
