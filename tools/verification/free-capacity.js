import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { normalizeInvocation, parseCpuEvidence, measuredRead, measuredWrite } from './cloud-cpu.js';
import { STARTUP_SECTIONS } from '../../apps/api/telemetry.js';
import { reportDevelopmentCapacity } from './development-capacity.js';

const limits = Object.freeze({ d1RowsRead:5000000,d1RowsWritten:100000,workerRequests:100000,durableObjectRequests:100000 });
const v3Paths = names => names.map(name => '/api/v3/' + name);
const startupCostKey = section => '/api/v3/startup#' + section;
// Initial navigation and explicit action refreshes only; the client does not poll.
export const V3_PAGE_FLOWS = Object.freeze([
  ...STARTUP_SECTIONS.map(section => ({name:section === 'bills' ? 'invoice detail' : section, paths:[startupCostKey(section)]})),
  {name:'restored selection',paths:v3Paths(['startup','startup'])},
  {name:'new invoice from another period',paths:[startupCostKey('home'),...v3Paths(['period'])],matchingMonthPeriods:true},
  {name:'repeat invoice in another month',paths:[startupCostKey('bills')],matchingMonthPeriods:true},
  {name:'settlement review',paths:[startupCostKey('home'),...v3Paths(['preview'])]},
]);
export const V3_SAVE_REFRESH_FLOWS = Object.freeze([
  {name:'saved bill or settlement',paths:[startupCostKey('bills')]},
  {name:'saved payment',paths:[startupCostKey('balances')]},
  {name:'saved attendance',paths:[startupCostKey('attendance')]},
  {name:'dismissed notification',paths:[startupCostKey('notifications')]},
]);
const mean = rows => rows.reduce((sum,value) => sum+value,0)/rows.length;
const usage = 'node tools/verification/free-capacity.js <sanitized-cpu-evidence.json> <account-usage.json> (exit 0 passed, 2 pending, 1 failed)';

/** Native D1 result metadata only. No guesses from payload size or wall time.
 * The forecast is deliberately separate from observed account-wide usage. */
export function reportFreeCapacity({ events, accountUsage, freePlanConfirmed, observedAt, dailyPageLoads = 1000, dailySaves = 100,
  apiVersion, pageFlows, saveRefreshFlows, headroom = 5, developmentEvidenceText, cpuEvidenceText, fixedScriptsManifestText } = {}, { now = () => new Date().toISOString() } = {}) {
  if (apiVersion !== undefined && apiVersion !== 3) throw new Error('Only current v3 capacity evidence is supported.');
  if (developmentEvidenceText !== undefined) return reportDevelopmentCapacity({cohortEvidenceText:developmentEvidenceText,cpuEvidenceText,fixedScriptsManifestText,accountUsage,freePlanConfirmed,observedAt},{now});
  if (!Array.isArray(events) || !Number.isSafeInteger(dailyPageLoads) || dailyPageLoads < 1
    || !Number.isSafeInteger(dailySaves) || dailySaves < 1 || !Number.isFinite(headroom) || headroom < 1) throw new Error('Invalid capacity input.');
  apiVersion = 3;
  pageFlows ??= V3_PAGE_FLOWS;
  saveRefreshFlows ??= V3_SAVE_REFRESH_FLOWS;
  if (!Array.isArray(pageFlows) || !pageFlows.length || !Array.isArray(saveRefreshFlows)) throw new Error('Invalid capacity flow profile.');
  const isRead = row => measuredRead(row,apiVersion), isWrite = row => measuredWrite(row,apiVersion);
  const checkedAt = new Date(now()).toISOString(), currentPeriod = checkedAt.slice(0,10);
  const pending = [], failed = [], unique = new Map();
  if (events.some(row => normalizeInvocation(row).path === '/api/other')) pending.push('Unsupported API route labels were captured; only current v3 routes supply capacity.');
  let duplicateSamples = 0, conflictingSamples = 0, unidentifiedSamples = 0;
  for (const row of events.map(normalizeInvocation).filter(row => row.kind === 'object')) {
    if (!row.id) { unidentifiedSamples++; continue; }
    if (unique.has(row.id)) {
      duplicateSamples++;
      if (JSON.stringify(unique.get(row.id)) !== JSON.stringify(row)) conflictingSamples++;
    } else unique.set(row.id,row);
  }
  if (unidentifiedSamples) pending.push('Native invocation identity is missing for one or more object samples.');
  if (conflictingSamples) failed.push('Duplicate native invocation records disagree; review the capture.');
  const samples = [...unique.values()].filter(row => row.outcome === 'ok' && row.status >= 200 && row.status < 300);
  const complete = samples.filter(row => row.d1?.metadataComplete && (isRead(row) || isWrite(row)
    || row.path === '/api/backup' && row.action === 'backup')),
    reads = complete.filter(isRead), writes = complete.filter(isWrite);
  if (freePlanConfirmed !== true) pending.push('Current Free-plan status has not been confirmed.');
  if (!samples.length || complete.length !== samples.length) pending.push('Native D1 metadata or a valid route/action label is missing for one or more successful samples.');
  if (writes.length < 30) pending.push('At least thirty representative saves with native row costs are required.');
  const costs = new Map();
  let startupPeriodMonthMax;
  for (const row of reads) {
    const path = row.path;
    for (const key of [path, ...(path === '/api/v3/startup' && row.d1.startupSection ? [startupCostKey(row.d1.startupSection)] : [])]) {
      const previous = costs.get(key) || {rowsRead:0,rowsWritten:0,statements:0,count:0};
      costs.set(key,{rowsRead:Math.max(previous.rowsRead,row.d1.rowsRead),rowsWritten:Math.max(previous.rowsWritten,row.d1.rowsWritten),
        statements:Math.max(previous.statements,row.d1.statements),count:previous.count+1});
    }
    if (path === '/api/v3/startup' && row.d1.startupPeriodMonthMax !== undefined) startupPeriodMonthMax = Math.max(startupPeriodMonthMax || 0, row.d1.startupPeriodMonthMax);
  }
  const flowCost = page => {
    const extras = page.matchingMonthPeriods ? startupPeriodMonthMax : 0;
    if (!Array.isArray(page.paths) || !page.paths.length || page.paths.some(path => !costs.has(path))
      || extras === undefined || extras > 0 && !costs.has('/api/v3/period')) {
      pending.push(`Missing read costs for ${page.name}.`); return {name:page.name,complete:false};
    }
    return {name:page.name,complete:true,requests:page.paths.length + extras,
      rowsRead:page.paths.reduce((sum,path)=>sum+costs.get(path).rowsRead,0) + extras * (costs.get('/api/v3/period')?.rowsRead || 0),
      rowsWritten:page.paths.reduce((sum,path)=>sum+costs.get(path).rowsWritten,0) + extras * (costs.get('/api/v3/period')?.rowsWritten || 0)};
  };
  const pages = pageFlows.map(flowCost), saveRefreshes = saveRefreshFlows.map(flowCost);
  const completePages = pages.filter(page=>page.complete);
  const completeRefreshes = saveRefreshes.filter(page=>page.complete);
  const refreshCost = key => completeRefreshes.length ? Math.max(...completeRefreshes.map(page=>page[key])) : 0;
  const projection = completePages.length && writes.length ? {
    d1RowsRead:Math.ceil(dailyPageLoads*Math.max(...completePages.map(page=>page.rowsRead))+dailySaves*(mean(writes.map(row=>row.d1.rowsRead))+refreshCost('rowsRead'))),
    d1RowsWritten:Math.ceil(dailyPageLoads*Math.max(...completePages.map(page=>page.rowsWritten))+dailySaves*(mean(writes.map(row=>row.d1.rowsWritten))+refreshCost('rowsWritten'))),
    workerRequests:dailyPageLoads*Math.max(...completePages.map(page=>page.requests))+dailySaves*(1+refreshCost('requests')),
    durableObjectRequests:dailyPageLoads*Math.max(...completePages.map(page=>page.requests))+dailySaves*(1+refreshCost('requests')),
  } : null;
  const forecast = projection ? Object.fromEntries(Object.entries(projection).map(([resource,used])=>[resource,
    {used,limit:limits[resource],headroom:used ? limits[resource]/used : null}])) : null;
  if (forecast) for (const [resource,value] of Object.entries(forecast)) if (value.used*headroom > value.limit) failed.push(`${resource}: forecast misses ${headroom}x headroom.`);
  const account = {};
  const observedTime = typeof observedAt === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(observedAt) ? Date.parse(observedAt) : NaN;
  const fresh = Number.isFinite(observedTime) && observedAt.slice(0,10) === currentPeriod
    && new Date(observedTime).toISOString().slice(0,10) === currentPeriod && observedTime <= Date.parse(checkedAt);
  if (!fresh) pending.push('Account usage needs an observation from today in UTC, no later than this check.');
  for (const resource of Object.keys(limits)) {
    const observations = Array.isArray(accountUsage) ? accountUsage.filter(row=>row?.resource===resource) : [];
    if (!observations.length || observations.some(row=>row.period!==currentPeriod || !Number.isSafeInteger(row.used) || row.used<0)) pending.push(`Missing current account-wide ${resource} usage for ${currentPeriod}.`);
    const current = observations.filter(row=>row.period===currentPeriod && Number.isSafeInteger(row.used) && row.used>=0);
    if (new Set(current.map(row=>row.used)).size>1) failed.push(`${resource}: account observations disagree; retain and review the actual measurements.`);
    if (current.length) {
      const used = Math.max(...current.map(row=>row.used));
      account[resource]={used,limit:limits[resource],period:currentPeriod};
      if (used>=limits[resource]) failed.push(`${resource}: observed daily allowance is exhausted.`);
    }
  }
  if (complete.some(row=>row.path!=='/api/backup' && row.d1.statements>40)) failed.push('A normal request exceeded the reviewed 40-statement budget.');
  return {status:failed.length?'failed':pending.length?'pending':'passed',checkedAt,observedAt:fresh?new Date(observedTime).toISOString():null,
    apiVersion,dailyPageLoads,dailySaves,requiredHeadroom:headroom,duplicateSamples,conflictingSamples,unidentifiedSamples,
    ...(apiVersion === 3 ? { startup: { sectionsMeasured: STARTUP_SECTIONS.filter(section => costs.has(startupCostKey(section))),
      maxMatchingMonthPeriods: startupPeriodMonthMax ?? null, source: 'allowlisted-native-storage-summary' } } : {}),
    readSamples:reads.length,writeSamples:writes.length,pages,saveRefreshes,forecast,account,pending,failed,
    authentication:{lookupSamples:samples.flatMap(row=>row.authStages||[]).length,source:'application-wall-clock-diagnostic',
      note:'Authentication lookup time does not measure CPU or establish Firebase quota availability.'},
    assumption:'Worst observed read cost for each route; largest tested page and post-save refresh flows; mean of the recorded representative save mix. Actual future use can differ.',
    scope:'Daily Cloudflare request and D1 row capacity only. Native CPU, Durable Object duration/storage, D1 storage size, Firebase allowances and authenticated workflow correctness require separate current evidence.'};
}

export function runFreeCapacity(args, { readText = path => readFileSync(resolve(path),'utf8'), log = console.log, now } = {}) {
  if (args.length !== 2 || args.some(value=>typeof value!=='string' || value.startsWith('-'))) throw new Error(usage);
  let evidenceText, usageText, account;
  try { evidenceText=readText(args[0]);usageText=readText(args[1]);account=JSON.parse(usageText); }
  catch { throw new Error('Capacity evidence and account usage must be readable JSON files. No input contents were printed.'); }
  if (!account || typeof account!=='object' || Array.isArray(account)) throw new Error('Account usage must be a JSON object.');
  const evidence = parseCpuEvidence(evidenceText);
  const report = reportFreeCapacity({ events:evidence.events,apiVersion:evidence.apiVersion,accountUsage:account.accountUsage,freePlanConfirmed:account.freePlanConfirmed,
    observedAt:account.observedAt,dailyPageLoads:account.dailyPageLoads,dailySaves:account.dailySaves,headroom:account.headroom },{now});
  const hash = text => createHash('sha256').update(text).digest('hex');
  report.evidence = {cpuSha256:hash(evidenceText),usageSha256:hash(usageText)};
  log(JSON.stringify(report,null,2));
  return {report,exitCode:report.status==='passed'?0:report.status==='pending'?2:1};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode=runFreeCapacity(process.argv.slice(2)).exitCode; }
  catch (error) { console.error(`Free capacity check stopped: ${error.message}`);process.exitCode=1; }
}
