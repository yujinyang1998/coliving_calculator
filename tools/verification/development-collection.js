import { setTimeout as pause } from 'node:timers/promises';
import { DEVELOPMENT_SCOPE, assessCohortTraffic, conservativeValue, meterHash,
  networkSummary, stableMeterFingerprint } from './capacity-meter.js';

const minute = 60000;
const requiredMeters = ['workerRequests', 'durableObjectRequests', 'd1RowsRead', 'd1RowsWritten', 'durableObjectDurationGbSeconds'];
const meterUnits = { workerRequests: 'requests', durableObjectRequests: 'requests', d1RowsRead: 'rows', d1RowsWritten: 'rows',
  durableObjectDurationGbSeconds: 'GB*s', durableObjectRowsRead: 'rows', durableObjectRowsWritten: 'rows' };
const iso = value => new Date(value).toISOString();
function immutable(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(immutable); Object.freeze(value); }
  return value;
}
const snapshot = value => immutable(structuredClone(value));

/** Read-only orchestration; adapters supply parsed platform meters and a complete
 * D1 inventory. saveObservation must create new evidence files exclusively.
 * Both channels start at the same fixed end and retain independent evidence:
 * failed traffic attribution cannot discard stable costs or delay inventory. */
export function collectDevelopmentWindow({ window, readMeters, readInventory, saveObservation,
  events, workerFirstPaths, deliveredFailureProofs = [], databaseId = DEVELOPMENT_SCOPE.databaseId,
  now = Date.now, sleep = (ms, options) => pause(ms, undefined, options) } = {}) {
  if (![readMeters, readInventory, saveObservation].every(value => typeof value === 'function')) throw Error('Read adapters and an exclusive save callback are required.');
  const start = Date.parse(window?.start), end = Date.parse(window?.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start % minute || end % minute || end <= start || end - start > 6 * 3600000) throw Error('A fixed UTC-minute aligned cohort window is required.');
  if (typeof databaseId !== 'string' || !databaseId) throw Error('An explicit inventory database identity is required.');
  const fixedWindow = snapshot({ start: window.start, end: window.end }), deadline = end + 15 * minute;
  const networkEvents = structuredClone(events), network = networkSummary(networkEvents);
  const paths = structuredClone(workerFirstPaths), proofs = structuredClone(deliveredFailureProofs);
  const stopped = new AbortController();

  async function boundedRead(read) {
    if (now() > deadline) throw Object.assign(Error('Fixed settlement deadline expired.'), { code: 'DEADLINE' });
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, stopped.signal]);
    const expired = Object.assign(Error('Fixed settlement deadline expired.'), { code: 'DEADLINE' });
    const timeout = sleep(Math.max(0, deadline - now()), { signal }).then(() => { controller.abort(expired); throw expired; });
    try { return await Promise.race([Promise.resolve().then(() => read({ window: fixedWindow, signal })), timeout]); }
    finally { controller.abort(); }
  }

  function meterShape(value) {
    return value && typeof value === 'object' && !Array.isArray(value) && requiredMeters.every(key => Object.hasOwn(value, key))
      && Object.values(value).every(point => point && typeof point === 'object' && !Array.isArray(point));
  }
  function valid(kind, value) {
    if (kind === 'inventory') return value?.complete === true && value.databaseId === databaseId && Number.isSafeInteger(value.bytes) && value.bytes >= 0;
    return meterShape(value) && Object.entries(value).every(([key, point]) => {
      const resource = key.startsWith('account.') ? key.slice(8) : key;
      return Object.hasOwn(meterUnits, resource) && point.units === meterUnits[resource]
        && point.window?.start === fixedWindow.start && point.window?.end === fixedWindow.end
        && point.minutesComplete === true && Array.isArray(point.minutes) && point.minutes.length === (end - start) / minute
        && point.minutes.every((row, index) => Date.parse(row?.start) === start + index * minute
          && Date.parse(row?.end) === start + (index + 1) * minute && typeof row?.present === 'boolean'
          && (row.present ? Number.isFinite(row.sum) && row.sum >= 0 : row.sum === null));
    });
  }
  const fingerprint = (kind, value) => kind === 'inventory' ? meterHash({ databaseId: value.databaseId, bytes: value.bytes })
    : meterHash(Object.fromEntries(Object.entries(value).map(([key, point]) => [key, stableMeterFingerprint(point)])));

  async function settle(kind, read) {
    const observations = []; let previous, last, diagnostic, stableReads = [];
    if (now() < end) await sleep(end - now(), { signal: stopped.signal });
    for (let sequence = 1; now() <= deadline; sequence++) {
      const startedAt = iso(now()); let record;
      try {
        const value = await boundedRead(read), observedAt = iso(now());
        record = snapshot({ kind, sequence, startedAt, observedAt, window: fixedWindow,
          status: now() > deadline ? 'late' : valid(kind, value) ? 'observed' : 'invalid', value });
      } catch (error) {
        stopped.signal.throwIfAborted();
        record = snapshot({ kind, sequence, startedAt, observedAt: iso(now()), window: fixedWindow,
          status: 'read-failed', error: error?.code === 'DEADLINE' ? 'DEADLINE' : 'READ_FAILED' });
      }
      observations.push(record); await saveObservation(record);
      if (kind === 'meter' && record.status === 'invalid' && meterShape(record.value)) diagnostic = record;
      if (record.status === 'observed') {
        const current = { record, fingerprint: fingerprint(kind, record.value) };
        const usable = kind === 'inventory' || Object.values(record.value).every(point => conservativeValue(point) !== null);
        last = record;
        if (usable && previous?.fingerprint === current.fingerprint
          && Date.parse(record.observedAt) - Date.parse(previous.record.observedAt) >= minute) {
          stableReads = [previous.record, record]; break;
        }
        previous = current;
      } else previous = undefined;
      if (now() + minute > deadline) break;
      await sleep(minute, { signal: stopped.signal });
    }
    last ||= diagnostic;
    const complete = stableReads.length === 2;
    const common = { status: complete ? 'passed' : 'pending', complete, observedAt: last?.observedAt ?? null,
      settlementDeadline: iso(deadline), observations: Object.freeze(observations), stableReads: Object.freeze(stableReads) };
    if (kind === 'inventory') return { ...common, databaseId, bytes: last?.value.bytes ?? null };
    const meters = structuredClone(last?.value || {});
    for (const [key, point] of Object.entries(meters)) {
      point.complete = complete; point.fingerprint = stableMeterFingerprint(point);
      point.stableReads = stableReads.map(row => ({ observedAt: row.observedAt, sum: row.value[key].sum,
        sampleInterval: row.value[key].sampleInterval, confidence95: row.value[key].confidence95, fingerprint: stableMeterFingerprint(row.value[key]) }));
    }
    return { ...common, meters, resources: Object.fromEntries(Object.entries(meters).map(([key, point]) => [key, conservativeValue(point)])) };
  }

  const channel = (kind, read) => settle(kind, read).catch(error => { stopped.abort(error); throw error; });
  return Promise.allSettled([channel('meter', readMeters), channel('inventory', readInventory)]).then(results => {
    const failure = results.find(result => result.status === 'rejected'); if (failure) throw failure.reason;
    const [meter, inventory] = results.map(result => result.value);
    const traffic = assessCohortTraffic({ meters: meter.meters, events: networkEvents, workerFirstPaths: paths, deliveredFailureProofs: proofs });
    const outside = networkEvents.filter(event => Date.parse(event.startedAt) < start || Date.parse(event.endedAt) > end);
    const incomplete = networkEvents.filter(event => event.complete !== true && !(event.kind === 'application' && event.status === 0
      && traffic.complete && traffic.failedApplicationAttempts > 0 && traffic.explainedDeliveredFailures === traffic.failedApplicationAttempts));
    const authenticatedCovered = meter.resources.workerRequests !== null && Number.isFinite(meter.resources.workerRequests)
      && meter.resources.workerRequests >= network.auth.authenticatedApiRequests;
    const pending = [!meter.complete && 'METER_UNSETTLED', !inventory.complete && 'INVENTORY_UNSETTLED', !traffic.complete && 'TRAFFIC_ATTRIBUTION',
      !authenticatedCovered && 'AUTHENTICATED_REQUEST_COVERAGE', outside.length > 0 && 'NETWORK_OUTSIDE_WINDOW', incomplete.length > 0 && 'NETWORK_INCOMPLETE'].filter(Boolean);
    return { formatVersion: 1, kind: 'development-window-collection', window: fixedWindow, settlementDeadline: iso(deadline),
      status: pending.length ? 'pending' : 'passed', complete: !pending.length, releaseApproved: false, meter, inventory, traffic, network, pending };
  });
}
