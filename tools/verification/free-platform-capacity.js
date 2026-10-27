import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { parseCpuEvidence, reportCpuEvidence } from './cloud-cpu.js';
import { DEVELOPMENT_PROFILE, developmentHash } from './development-capacity.js';

// Reviewed against the official pages below on 2026-10-25. Firebase console
// quotas may be lower; an observed project limit can never raise these bounds.
export const PLATFORM_LIMITS = Object.freeze({
  workerRequests: 100000, durableObjectRequests: 100000, d1RowsRead: 5000000, d1RowsWritten: 100000,
  durableObjectDurationGbSeconds: 13000, durableObjectRowsRead: 5000000, durableObjectRowsWritten: 100000,
  durableObjectStorageBytes: 5000000000, d1StorageBytes: 5000000000,
  firebaseIdentityQueriesPerMinute: 180000, firebaseUserQueriesPerMinute: 30000, firebaseTokenExchangesPerMinute: 18000,
  firebaseResetEmails: 150, firebaseVerificationEmails: 1000, firebaseResetLinks: 1500, firebaseVerificationLinks: 10000,
  firebaseDailyActiveUsers: 3000, firebaseMonthlyActiveUsers: 50000,
});
export const D1_DATABASE_LIMIT_BYTES = 500000000;
export const PLATFORM_SOURCES = Object.freeze([
  'https://developers.cloudflare.com/durable-objects/platform/pricing/',
  'https://developers.cloudflare.com/durable-objects/concepts/durable-object-lifecycle/',
  'https://developers.cloudflare.com/d1/platform/pricing/',
  'https://developers.cloudflare.com/d1/platform/limits/',
  'https://developers.cloudflare.com/workers/platform/limits/',
  'https://firebase.google.com/docs/auth/limits',
  'https://firebase.google.com/pricing',
  'https://docs.cloud.google.com/identity-platform/docs/quota-management',
  'https://docs.cloud.google.com/identity-platform/docs/reference/rest/v1/accounts/sendOobCode',
]);
const emailResources = new Set(['firebaseResetEmails','firebaseVerificationEmails','firebaseResetLinks','firebaseVerificationLinks']);
const hash = text => createHash('sha256').update(text).digest('hex');
const number = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const integer = value => Number.isSafeInteger(value) && value >= 0;
const fresh = (value, checkedAt) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === checkedAt.slice(0,10)
  && Date.parse(value) <= Date.parse(checkedAt);
const usage = 'node tools/verification/free-platform-capacity.js <native-cpu.json> <request-capacity-report.json> <platform-usage.json> (0 passed, 2 pending, 1 failed)';

/** Offline supplement. It reserves all observed usage, including this app's
 * usage already consumed, plus explicitly reserved other future activity. This
 * intentionally double-counts rather than silently subtracting test traffic. */
export function reportFreePlatformCapacity({ cpuEvidenceText, capacityReport, platformUsage } = {}, { now = () => new Date().toISOString() } = {}) {
  if (typeof cpuEvidenceText !== 'string' || !capacityReport || !platformUsage || Array.isArray(platformUsage)
    || ![1,2].includes(platformUsage.formatVersion)) throw new Error('Readable native evidence, a request-capacity report and platform usage version 1 or 2 are required.');
  const checkedAt = new Date(now()).toISOString(), day = checkedAt.slice(0,10), month = day.slice(0,7);
  const native = reportCpuEvidence(parseCpuEvidence(cpuEvidenceText)), pending = [], failed = [], resources = {};
  const input = platformUsage, workload = input.workload || {}, scope = input.scope || {};
  const development = input.formatVersion === 2;
  const growth = development ? structuredClone(input.storageGrowth || {}) : input.storageGrowth || {};
  const headroom = 5;
  if (native.apiVersion !== 3 || capacityReport.apiVersion !== 3) pending.push('Only the current v3 workload qualifies for this supplement.');
  for (const [label, status] of [['Native CPU', native.status], ['Request/D1 capacity', capacityReport.status]]) {
    if (['failed','target-missed'].includes(status)) failed.push(`${label} gate has not passed.`);
    else if (status !== 'passed') pending.push(`${label} gate is incomplete.`);
  }
  if (capacityReport.evidence?.cpuSha256 !== hash(cpuEvidenceText)) failed.push('Request-capacity and native CPU evidence do not identify the same capture.');
  if (development) {
    if (capacityReport.formatVersion !== 2 || capacityReport.profileId !== DEVELOPMENT_PROFILE.id || input.profileId !== DEVELOPMENT_PROFILE.id
      || capacityReport.requiredHeadroom !== headroom || capacityReport.evidence?.profileSha256 !== developmentHash(DEVELOPMENT_PROFILE)
      || !/^[a-f\d]{64}$/.test(capacityReport.evidence?.cohortEvidenceSha256 || '')||!/^[a-f\d]{64}$/.test(capacityReport.evidence?.fixedScriptsSha256||'')) pending.push('The exact approved, hashed development profile, fixed scripts and cohort report are required.');
    const additions = capacityReport.growthByDatabase;
    if (growth.horizonDays !== 30 || !Array.isArray(additions) || !additions.length || new Set(additions.map(row=>row.databaseId)).size !== additions.length
      || additions.some(row=>typeof row.databaseId!=='string'||!integer(row.bytesPerDay))) pending.push('Complete measured development growth for the 30-day horizon is required.');
    else if (!Array.isArray(growth.d1Databases) || additions.some(row=>!growth.d1Databases.some(database=>database.id===row.databaseId))) pending.push('Development growth must identify an explicitly budgeted database.');
    else {
      for (const addition of additions) { const database=growth.d1Databases.find(row=>row.id===addition.databaseId); if(integer(database.bytesPerDay))database.bytesPerDay+=addition.bytesPerDay; }
      if(integer(growth.d1BytesPerDay))growth.d1BytesPerDay+=additions.reduce((sum,row)=>sum+row.bytesPerDay,0);
    }
  } else if (capacityReport.formatVersion === 2 || capacityReport.dailyPageLoads !== 1000 || capacityReport.dailySaves !== 100 || !number(capacityReport.requiredHeadroom) || capacityReport.requiredHeadroom < headroom) pending.push('The request forecast must cover 1000 page loads and 100 saves daily with at least fivefold headroom.');
  if (!fresh(input.observedAt, checkedAt) || !fresh(capacityReport.observedAt, checkedAt)) pending.push('Platform and account observations must be from today in UTC, no later than this check.');
  if (input.plans?.workersFree !== true || input.plans?.firebaseSpark !== true) pending.push('Current Workers Free and Firebase Spark plans must be observed.');
  const identityPlatform = input.plans?.firebaseIdentityPlatform;
  const userCapsRequired = identityPlatform === true || identityPlatform === 'unknown-conservative';
  const firebaseLimitMode = identityPlatform === true ? 'identity-platform' : identityPlatform === false ? 'standard'
    : identityPlatform === 'unknown-conservative' ? 'unknown-conservative' : null;
  if (!firebaseLimitMode) pending.push('Confirm the Firebase product or explicitly apply both sets of limits using unknown-conservative.');
  for (const key of ['cloudflareAccountComplete','firebaseProjectMatchesDeployment','projectQuotasReviewed','otherUsageReviewed','passwordProviderOnly']) {
    if (scope[key] !== true) pending.push(`Scope evidence is incomplete: ${key}.`);
  }
  if (scope.hibernationEligible !== true) pending.push('Review hibernation eligibility; request wall time cannot bound unmeasured idle duration.');
  if (scope.noObjectStorageCalls !== true) pending.push('Object SQL/KV/alarm activity needs its own measured workload; zero is not assumed.');

  const forecast = {};
  for (const key of ['workerRequests','durableObjectRequests','d1RowsRead','d1RowsWritten']) {
    const value = capacityReport.forecast?.[key]?.used;
    if (!number(value)) pending.push(`Missing request-capacity forecast: ${key}.`); else forecast[key] = value;
  }
  const dailyApiRequests = number(forecast.durableObjectRequests) ? development ? forecast.durableObjectRequests : Math.max(4500, forecast.durableObjectRequests) : development ? 0 : 4500;
  const maxObjectWallMs = native.measurements.object.all.wallMs.max;
  if (development) {
    const duration=capacityReport.forecast?.durableObjectDurationGbSeconds?.used;
    if(!number(duration))pending.push('Complete metered development duration in GB*s is required.');else forecast.durableObjectDurationGbSeconds=duration;
  } else if (!number(maxObjectWallMs)) pending.push('Native object wall time is missing.');
  else forecast.durableObjectDurationGbSeconds = dailyApiRequests * maxObjectWallMs / 1000 * 0.128;
  // This is a code-reviewed absence of application calls, never a substitute
  // for the account's observed SQL counters or billable storage inventory.
  if (scope.noObjectStorageCalls === true) { forecast.durableObjectRowsRead = 0; forecast.durableObjectRowsWritten = 0; }

  if (!integer(growth.horizonDays) || growth.horizonDays < 1 || growth.reviewed !== true) pending.push('Supply a reviewed storage growth horizon; unknown growth remains pending.');
  for (const [resource, rate, planned] of [['d1StorageBytes','d1BytesPerDay','plannedD1Bytes'], ['durableObjectStorageBytes','objectBytesPerDay','plannedObjectBytes']]) {
    if (![growth[rate],growth[planned]].every(integer) || !integer(growth.horizonDays) || growth.horizonDays < 1) pending.push(`Missing measured or conservatively bounded storage growth: ${resource}.`);
    else forecast[resource] = growth[planned] + growth[rate] * growth.horizonDays;
  }
  for (const key of ['peakApiRequestsPerMinute','peakAdditionalIdentityQueriesPerMinute','peakTokenExchangesPerMinute','dailyResetEmails','dailyVerificationEmails']) {
    if (!integer(workload[key])) pending.push(`Missing explicit Firebase workload: ${key}.`);
  }
  if (integer(workload.peakApiRequestsPerMinute) && workload.peakApiRequestsPerMinute < Math.ceil(dailyApiRequests / 1440)) failed.push('The declared API burst is below even the daily average request rate.');
  if (integer(workload.peakApiRequestsPerMinute) && integer(workload.peakAdditionalIdentityQueriesPerMinute)) {
    forecast.firebaseIdentityQueriesPerMinute = workload.peakApiRequestsPerMinute + workload.peakAdditionalIdentityQueriesPerMinute;
    forecast.firebaseUserQueriesPerMinute = forecast.firebaseIdentityQueriesPerMinute; // All traffic on one identity is conservative.
  }
  if (integer(workload.peakTokenExchangesPerMinute)) forecast.firebaseTokenExchangesPerMinute = workload.peakTokenExchangesPerMinute;
  if (development) for (const resource of ['firebaseIdentityQueriesPerMinute','firebaseUserQueriesPerMinute','firebaseTokenExchangesPerMinute']) {
    const peak=capacityReport.forecast?.[resource]?.used;if(!integer(peak))pending.push('Measured development authentication peak is required: '+resource+'.');else forecast[resource]=Math.max(peak,forecast[resource]||0);
  }
  if (integer(workload.dailyResetEmails)) forecast.firebaseResetEmails = forecast.firebaseResetLinks = workload.dailyResetEmails;
  if (integer(workload.dailyVerificationEmails)) forecast.firebaseVerificationEmails = forecast.firebaseVerificationLinks = workload.dailyVerificationEmails;
  if (userCapsRequired) {
    for (const [resource, field] of [['firebaseDailyActiveUsers','dailyActiveUsers'],['firebaseMonthlyActiveUsers','monthlyActiveUsers']]) {
      if (!integer(workload[field])) pending.push(`Missing Identity Platform workload: ${field}.`); else forecast[resource] = workload[field];
    }
  }
  // The public SDK sends reset/verification emails through this single method.
  // Assigning every whole-project call to each email/link type overcounts safely,
  // including setup/operator requests. It does not infer successful delivery.
  const oob = input.firebaseOobCodeObservation;
  const completeOobObservation = scope.firebaseEmailFlowReviewed === true && oob?.completeProject === true
    && oob.service === 'identitytoolkit.googleapis.com' && oob.method === 'accounts:sendOobCode'
    && oob.measurement === 'platform-meter' && oob.window === 'day' && oob.period === day && integer(oob.used);
  const required = Object.keys(PLATFORM_LIMITS).filter(key => userCapsRequired || !['firebaseDailyActiveUsers','firebaseMonthlyActiveUsers'].includes(key));
  for (const resource of required) {
    const matches = Array.isArray(input.resources) ? input.resources.filter(row => row?.resource === resource) : [];
    if (matches.length > 1) { failed.push(`Duplicate observations for ${resource}.`); continue; }
    const row = matches[0], storage = resource.endsWith('StorageBytes'), firebase = resource.startsWith('firebase');
    const window = storage ? 'stored' : resource.endsWith('PerMinute') ? 'minute' : resource === 'firebaseMonthlyActiveUsers' ? 'month' : 'day';
    const metric = resource === 'durableObjectDurationGbSeconds' ? number : integer;
    const boundedEmail = emailResources.has(resource) && row?.measurement === 'send-oob-code-upper-bound' && completeOobObservation;
    const used = boundedEmail ? Math.max(oob.used, row.used ?? 0) : row?.used;
    if (!row || !metric(used) || boundedEmail && row.used !== undefined && !integer(row.used)
      || !metric(row.otherReserved) || row.window !== window
      || row.period !== (window === 'month' ? month : day)
      || !boundedEmail && !['platform-meter', ...(storage ? ['complete-inventory'] : [])].includes(row.measurement)) {
      pending.push(`Missing complete current observation and future other-use reserve: ${resource}.`); continue;
    }
    let limit = PLATFORM_LIMITS[resource];
    if (firebase) {
      if (row.quotaConfirmed !== true || !number(row.limit) || row.limit === 0) { pending.push(`Missing effective project quota: ${resource}.`); continue; }
      limit = Math.min(limit, row.limit);
    }
    const app = forecast[resource], remaining = limit - used - row.otherReserved;
    resources[resource] = { used, otherReserved: row.otherReserved, limit, window, remaining, measurement: row.measurement,
      forecast: number(app) ? app : null, requiredReserve: number(app) ? app * headroom : null,
      availableHeadroom: number(app) && app > 0 ? Math.max(0, remaining) / app : null };
    if (remaining <= 0 || number(app) && app * headroom > remaining) failed.push(`${resource}: current usage and other reserved activity leave insufficient fivefold headroom.`);
    if (!number(app)) pending.push(`A forecast is unavailable for ${resource}.`);
    const previous = capacityReport.account?.[resource];
    if (previous && (previous.period !== day || used < previous.used)) failed.push(`${resource}: supplemental usage cannot be older or lower than the linked account observation.`);
  }
  // The 5GB account budget does not protect an individual Free database's
  // separate 500MB limit. Keep measured inventory and declared future growth
  // distinct, then reconcile both to the account figures without adding twice.
  const inventory = input.d1DatabaseInventory, databaseGrowth = growth.d1Databases, databaseForecasts = [];
  const databaseId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
  let inventoryValid = true, growthValid = true;
  if (!inventory || inventory.completeAccount !== true || inventory.measurement !== 'complete-inventory'
    || !fresh(inventory.observedAt, checkedAt) || Date.parse(inventory.observedAt) > Date.parse(input.observedAt)
    || !Array.isArray(inventory.databases) || !inventory.databases.length || inventory.databases.length > 100
    || inventory.databases.some(row => !databaseId(row?.id) || !integer(row.usedBytes))) {
    pending.push('Supply a complete, current measured D1 database inventory with explicit bytes for every database.'); inventoryValid = false;
  }
  if (!Array.isArray(databaseGrowth) || !databaseGrowth.length || databaseGrowth.length > 100
    || databaseGrowth.some(row => !databaseId(row?.id) || !['plannedBytes','bytesPerDay','otherReserved'].every(key => integer(row[key])))) {
    pending.push('Supply explicit planned bytes, daily growth and other-use reserve for every D1 database; missing values are not zero.'); growthValid = false;
  }
  if (inventoryValid && new Set(inventory.databases.map(row => row.id)).size !== inventory.databases.length) {
    failed.push('Duplicate D1 database identities in the measured inventory.'); inventoryValid = false;
  }
  if (inventoryValid) for (const [index, database] of inventory.databases.entries()) {
    if (database.usedBytes >= D1_DATABASE_LIMIT_BYTES) failed.push(`D1 database ${index + 1}: measured storage has reached the 500MB Free limit.`);
  }
  if (growthValid && new Set(databaseGrowth.map(row => row.id)).size !== databaseGrowth.length) {
    failed.push('Duplicate D1 database growth allocations.'); growthValid = false;
  }
  if (inventoryValid && growthValid) {
    if (databaseGrowth.some(row => !inventory.databases.some(database => database.id === row.id))) {
      failed.push('D1 growth is allocated to a database absent from the complete measured inventory.'); growthValid = false;
    }
    if (inventory.databases.some(row => !databaseGrowth.some(database => database.id === row.id))) {
      pending.push('At least one measured D1 database has no explicit future growth/reserve allocation.'); growthValid = false;
    }
  }
  const total = (rows, key) => rows.reduce((sum, row) => sum + row[key], 0);
  if (inventoryValid && resources.d1StorageBytes) {
    const used = total(inventory.databases, 'usedBytes');
    if (!integer(used) || used !== resources.d1StorageBytes.used) failed.push('The measured per-database bytes do not equal the complete D1 account storage observation.');
  }
  if (growthValid) {
    for (const [key, expected] of [['plannedBytes', growth.plannedD1Bytes], ['bytesPerDay', growth.d1BytesPerDay], ['otherReserved', resources.d1StorageBytes?.otherReserved]]) {
      const allocated = total(databaseGrowth, key);
      if (!integer(expected)) pending.push(`Account D1 ${key} must be explicit before reconciling database allocations.`);
      else if (!integer(allocated) || allocated !== expected) failed.push(`Per-database ${key} allocations do not equal the D1 account budget.`);
    }
  }
  if (inventoryValid && growthValid && integer(growth.horizonDays) && growth.horizonDays > 0) {
    for (const [index, database] of inventory.databases.entries()) {
      const assigned = databaseGrowth.find(row => row.id === database.id);
      const app = assigned.plannedBytes + assigned.bytesPerDay * growth.horizonDays, reserve = app * headroom;
      const remaining = D1_DATABASE_LIMIT_BYTES - database.usedBytes - assigned.otherReserved;
      databaseForecasts.push({ database: index + 1, used: database.usedBytes, plannedBytes: assigned.plannedBytes,
        bytesPerDay: assigned.bytesPerDay, otherReserved: assigned.otherReserved, limit: D1_DATABASE_LIMIT_BYTES,
        remaining, forecast: app, requiredReserve: reserve, availableHeadroom: app > 0 ? Math.max(0, remaining) / app : null });
      if (!integer(app) || !integer(reserve) || remaining <= 0 || reserve > remaining) failed.push(`D1 database ${index + 1}: current bytes and reserved growth exceed the 500MB Free limit or required fivefold headroom.`);
    }
  }
  return { formatVersion: development ? 2 : 1, ...(development ? {profileId:DEVELOPMENT_PROFILE.id,developmentGrowth:capacityReport.growthByDatabase} : {}), status: failed.length ? 'failed' : pending.length ? 'pending' : 'passed', checkedAt,
    observedAt: fresh(input.observedAt, checkedAt) ? input.observedAt : null, requiredHeadroom: headroom, firebaseLimitMode,
    dailyApiRequests, dailyAccountLookups: dailyApiRequests, fivefoldDailyAccountLookups: dailyApiRequests * headroom,
    duration: development ? {method:'Metered complete cohorts: twice the larger full-pass repeat plus the larger complete manual alternative. Already GB*s; no request-wall or memory multiplier.',cohortEvidenceSha256:capacityReport.evidence?.cohortEvidenceSha256} : { maxNativeObjectWallMs: maxObjectWallMs, allocatedMemoryGb: 0.128,
      method: 'Maximum native request wall time for every forecast request; includes lookup I/O and conservatively double-counts overlapping requests. Hibernation eligibility must be reviewed.' },
    storageHorizonDays: integer(growth.horizonDays) ? growth.horizonDays : null, resources,
    d1Databases: { limit: D1_DATABASE_LIMIT_BYTES, observedAt: inventoryValid ? inventory.observedAt : null,
      inventoryCount: inventoryValid ? inventory.databases.length : null, forecasts: databaseForecasts }, pending, failed,
    sources: PLATFORM_SOURCES, sourceReviewedOn: '2026-10-25',
    scope: 'Bounded forecast for the reviewed workload, project quotas and storage horizon. This does not certify financial correctness or guarantee future platform availability, abuse-protection behavior or unlimited data growth.' };
}

export function runFreePlatformCapacity(args, { readText = path => readFileSync(resolve(path),'utf8'), log = console.log, now } = {}) {
  if (args.length !== 3 || args.some(value => typeof value !== 'string' || value.startsWith('-'))) throw new Error(usage);
  let texts, capacityReport, platformUsage;
  try { texts = args.map(readText); capacityReport = JSON.parse(texts[1]); platformUsage = JSON.parse(texts[2]); }
  catch { throw new Error('All three inputs must be readable JSON evidence. No input contents were printed.'); }
  const report = reportFreePlatformCapacity({ cpuEvidenceText: texts[0], capacityReport, platformUsage }, { now });
  report.evidence = { cpuSha256: hash(texts[0]), requestCapacitySha256: hash(texts[1]), platformUsageSha256: hash(texts[2]) };
  log(JSON.stringify(report,null,2)); return { report, exitCode: report.status === 'passed' ? 0 : report.status === 'pending' ? 2 : 1 };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = runFreePlatformCapacity(process.argv.slice(2)).exitCode; }
  catch (error) { console.error(`Platform capacity check stopped: ${error.message}`); process.exitCode = 1; }
}
