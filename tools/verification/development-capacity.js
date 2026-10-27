import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCpuEvidence, reportCpuEvidence } from './cloud-cpu.js';
import { stableMeterFingerprint, DEVELOPMENT_SCOPE } from './capacity-meter.js';
export { stableMeterFingerprint } from './capacity-meter.js';

export const DEVELOPMENT_PROFILE=Object.freeze({id:'internal-development-v1',households:1,fullPassesPerDay:2,manualTesters:2,visitsPerTester:50,savesPerTester:20,headroom:5,storageHorizonDays:30});
const stable=value=>Array.isArray(value)?value.map(stable):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,stable(value[key])])):value;
export const developmentHash=value=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(stable(value))).digest('hex');
const hash=value=>typeof value==='string'&&/^[a-f\d]{64}$/.test(value),integer=value=>Number.isSafeInteger(value)&&value>=0,number=value=>typeof value==='number'&&Number.isFinite(value)&&value>=0;
const time=value=>typeof value==='string'&&/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value)?Date.parse(value):NaN;
const fresh=(value,checkedAt)=>Number.isFinite(time(value))&&new Date(value).toISOString().slice(0,10)===checkedAt.slice(0,10)&&time(value)<=time(checkedAt);
const keys=['workerRequests','durableObjectRequests','d1RowsRead','d1RowsWritten','durableObjectDurationGbSeconds'];
const peakKeys=['firebaseIdentityQueriesPerMinute','firebaseUserQueriesPerMinute','firebaseTokenExchangesPerMinute'];
const limits={workerRequests:100000,durableObjectRequests:100000,d1RowsRead:5000000,d1RowsWritten:100000,durableObjectDurationGbSeconds:13000};
const units={workerRequests:'requests',durableObjectRequests:'requests',d1RowsRead:'rows',d1RowsWritten:'rows',durableObjectDurationGbSeconds:'GB*s'};
const expected=['full-pass:1','full-pass:2','manual-paced:1','manual-burst:1'];
const same=(a,b)=>a!==undefined&&b!==undefined&&developmentHash(a)===developmentHash(b);
const confidence=value=>value&&typeof value==='object'?Object.fromEntries(['estimate','lower','upper','sampleSize'].map(key=>[key,number(value[key])?value[key]:null]).concat([['isValid',typeof value.isValid==='boolean'?value.isValid:null]])):null;
const requiredScripts=['/tools/verification/capacity-meter.js','/tools/verification/development-capacity.js','/run-full-pass.mjs','/cohort-meter.mjs','/tests/e2e/development-manual-cohort.mjs'];
function fixedScriptsProof(text,checkedAt){
  if(typeof text!=='string')return {error:'An independently supplied fixed scripts manifest is required.'};
  let manifest;try{manifest=JSON.parse(text);}catch{return {error:'The fixed scripts manifest must be readable JSON.'};}
  const files=manifest?.files,names=files&&typeof files==='object'&&!Array.isArray(files)?Object.keys(files):[];
  if(manifest?.kind!=='fixed-development-cohort-scripts'||manifest.profileId!==DEVELOPMENT_PROFILE.id||manifest.profileSha256!==developmentHash(DEVELOPMENT_PROFILE)||!fresh(manifest.pinnedAt,checkedAt)||!names.length||names.some(name=>!hash(files[name]))||requiredScripts.some(suffix=>!names.some(name=>name.replaceAll('\\','/').endsWith(suffix))))return {error:'A complete current fixed scripts manifest must identify the approved profile and every required script.'};
  return {manifest,sha256:developmentHash(text)};
}

/** Platform duration is already GB*s. Never reconstruct it from CPU, request
 * wall time, a per-request percentile or a second memory multiplier. */
export function conservativeMeterValue(meter,window,checkedAt) {
  if(!meter||meter.complete!==true||meter.minutesComplete!==true||meter.window?.start!==window?.start||meter.window?.end!==window?.end||!number(meter.sum)||!number(meter.sampleInterval)||meter.sampleInterval<1||!Array.isArray(meter.minutes)||!meter.minutes.length)return null;
  const start=time(window.start),end=time(window.end),minutes=meter.minutes;
  if((end-start)%60000||minutes.length!==(end-start)/60000||minutes.some((row,n)=>time(row.start)!==start+n*60000||time(row.end)!==start+(n+1)*60000||typeof row.present!=='boolean'||row.present&&!number(row.sum)||!row.present&&row.sum!==null))return null;
  const observations=meter.stableReads;
  if(!Array.isArray(observations)||observations.length<2||observations.some(row=>!fresh(row.observedAt,checkedAt)||time(row.observedAt)<end||row.fingerprint!==stableMeterFingerprint(meter))||time(observations.at(-1).observedAt)-time(observations[0].observedAt)<60000)return null;
  if(meter.sampleInterval===1)return {value:meter.sum,method:'unsampled-stable-sum',confidence95:confidence(meter.confidence95)};
  const ci=meter.confidence95;
  return ci?.isValid===true&&[ci.estimate,ci.lower,ci.upper].every(number)&&integer(ci.sampleSize)&&ci.sampleSize>0&&ci.lower<=ci.estimate&&ci.estimate<=ci.upper&&ci.upper>=meter.sum?{value:ci.upper,method:'aggregate-95-percent-upper',confidence95:confidence(ci)}:null;
}

export function reportDevelopmentCapacity({cohortEvidenceText,cpuEvidenceText,fixedScriptsManifestText,accountUsage,freePlanConfirmed,observedAt}={}, {now=()=>new Date().toISOString()}={}) {
  if(typeof cohortEvidenceText!=='string'||typeof cpuEvidenceText!=='string')throw Error('Versioned development cohorts and native CPU evidence are required.');
  let input;try{input=JSON.parse(cohortEvidenceText);}catch{throw Error('Development evidence must be readable JSON; contents were not printed.');}
  if(input?.formatVersion!==1||input.kind!=='development-capacity-evidence')throw Error('Development cohort evidence version 1 is required.');
  const checkedAt=new Date(now()).toISOString(),pending=[],failed=[],nativeSource=parseCpuEvidence(cpuEvidenceText),native=reportCpuEvidence(nativeSource);
  const scripts=fixedScriptsProof(fixedScriptsManifestText,checkedAt);if(scripts.error)pending.push(scripts.error);
  if(!scripts.sha256||input.fixedScriptsSha256!==scripts.sha256)pending.push('The cohort bundle must match the independently supplied fixed scripts manifest hash.');
  if(native.status!=='passed') (['failed','target-missed'].includes(native.status)?failed:pending).push('Native CPU acceptance has not passed.');
  if(nativeSource.events.some(row=>!Number.isSafeInteger(row.eventTimestamp)||row.eventTimestamp<0||row.eventTimestamp>time(checkedAt)||new Date(row.eventTimestamp).toISOString().slice(0,10)!==checkedAt.slice(0,10)))pending.push('Native CPU invocation evidence must be from the current UTC day.');
  if(!same(input.profile,DEVELOPMENT_PROFILE)||input.profileSha256!==developmentHash(DEVELOPMENT_PROFILE))pending.push('The exact approved development profile and its hash are required.');
  const scope=input.scope||{},artifact=input.artifact||{};
  if(Object.entries(DEVELOPMENT_SCOPE).some(([key,value])=>scope[key]!==value)||typeof scope.objectId!=='string'||!/^[a-f\d]{64}$/.test(scope.objectId))pending.push('One explicitly identified pinned staging account, namespace, database and object are required.');
  if(!['scriptEtag','runtimeBindingsSha256','sourceSha256'].every(key=>hash(artifact[key]))||Object.values(native.artifactByDeployment).length===0||Object.values(native.artifactByDeployment).some(row=>row.scriptEtag!==artifact.scriptEtag||row.runtimeBindingsSha256!==artifact.runtimeBindingsSha256))pending.push('Cohorts must identify the verified native artifact and frozen source hash.');
  if(native.worker!==scope.scriptName||native.apiVersion!==3)pending.push('The native capture must match this staging V3 script.');
  const cohorts=Array.isArray(input.cohorts)?input.cohorts:[],seen=new Set(),costs=[],quality=[];
  if(cohorts.length!==4)pending.push('Two full-pass repeats and both complete manual alternatives are required.');
  for(const entry of cohorts){
    const cohort=entry||{};
    const label=cohort.phase+':'+cohort.repeat,start=time(cohort.window?.start),end=time(cohort.window?.end);
    if(!expected.includes(label)||seen.has(label)){pending.push('Cohort identities are missing, duplicated or unknown.');continue;}seen.add(label);
    if(cohort.formatVersion!==1||cohort.profileId!==DEVELOPMENT_PROFILE.id||cohort.status!=='passed'||cohort.complete!==true||!same(cohort.scope,scope)||!same(cohort.artifact,artifact)||cohort.window?.complete!==true||!fresh(cohort.window?.start,checkedAt)||!fresh(cohort.window?.end,checkedAt)||!fresh(cohort.window?.settledAt,checkedAt)||end<=start||time(cohort.window.settledAt)<end)pending.push(label+': complete current fixed-window scope/artifact proof is required.');
    if(!scripts.sha256||cohort.fixedScriptsSha256!==scripts.sha256||time(scripts.manifest?.pinnedAt)>start)pending.push(label+': fixed script hashes were not independently pinned before this cohort.');
    if(cohort.counts?.households!==1||cohort.phase==='full-pass'&&cohort.counts.fullPasses!==1||cohort.phase!=='full-pass'&&(cohort.counts.testers!==2||cohort.counts.visits!==100||cohort.counts.saves!==40))pending.push(label+': operation counts do not match the complete approved cohort.');
    if(!['runnerSha256','meterSha256','inventorySha256','sdkSha256'].every(key=>hash(cohort.evidence?.[key])))pending.push(label+': runner, meter, inventory and SDK evidence hashes are required.');
    const values={};
    for(const resource of keys){const meter=cohort.meters?.[resource],chosen=conservativeMeterValue(meter,cohort.window,checkedAt),duration=resource==='durableObjectDurationGbSeconds';
      if(!chosen||meter.units!==units[resource]){pending.push(label+': missing, sampled-invalid, unstable or partial '+resource+' meter.');continue;}
      values[resource]=chosen.value;if(cohort.resources?.[resource]!==chosen.value)pending.push(label+': claimed '+resource+' differs from conservative raw meter.');quality.push({cohort:label,resource,method:chosen.method,confidence95:chosen.confidence95});
    }
    const auth=cohort.auth||{},peaks=cohort.peaks||{};
    if(auth.complete!==true||!['authenticatedApiRequests','serverAccountLookups','sdkIdentityQueries','sdkTokenExchanges','passwordLogins'].every(key=>integer(auth[key]))||auth.serverAccountLookups!==auth.authenticatedApiRequests||auth.authenticatedApiRequests>values.workerRequests||auth.passwordLogins>auth.sdkIdentityQueries||!peakKeys.every(key=>integer(peaks[key])))pending.push(label+': complete API and browser SDK authentication overhead is required.');
    const durationMinutes=Math.max(1,Math.ceil((end-start)/60000));
    if(peaks.firebaseIdentityQueriesPerMinute<Math.ceil((auth.serverAccountLookups+auth.sdkIdentityQueries)/durationMinutes)||peaks.firebaseUserQueriesPerMinute<peaks.firebaseIdentityQueriesPerMinute||peaks.firebaseTokenExchangesPerMinute<Math.ceil(auth.sdkTokenExchanges/durationMinutes))pending.push(label+': declared authentication peaks are below their measured totals.');
    const growth=cohort.growthByDatabase;
    if(!Array.isArray(growth)||!growth.length||new Set(growth.map(row=>row.databaseId)).size!==growth.length||growth.some(row=>row.databaseId!==scope.databaseId||!['beforeBytes','afterBytes','bytes'].every(key=>integer(row[key]))||row.complete!==true||!fresh(row.beforeObservedAt,checkedAt)||!fresh(row.afterObservedAt,checkedAt)||time(row.beforeObservedAt)>start||time(row.afterObservedAt)<end||row.bytes<Math.max(0,row.afterBytes-row.beforeBytes)||row.bytes===0&&!(row.readOnlyProven===true&&values.d1RowsWritten===0)))pending.push(label+': complete per-database retained growth is required; unchanged physical bytes with writes are not zero growth.');
    costs.push({label,phase:cohort.phase,values,peaks,growth:growth||[],start,end});
  }
  for(let n=0;n<costs.length;n++)for(let m=0;m<n;m++)if(costs[n].start<costs[m].end&&costs[m].start<costs[n].end)pending.push('Independent cohort meter windows overlap.');
  const combine=read=>2*Math.max(...costs.filter(row=>row.phase==='full-pass').map(read))+Math.max(...costs.filter(row=>row.phase!=='full-pass').map(read));
  const complete=costs.length===4&&keys.every(key=>costs.every(row=>number(row.values[key])));
  const forecast=complete?Object.fromEntries([...keys,...peakKeys].map(key=>{const raw=combine(row=>(row.values[key]??row.peaks[key])),used=key==='durableObjectDurationGbSeconds'?raw:Math.ceil(raw);return [key,{used,...(limits[key]?{limit:limits[key],headroom:used?limits[key]/used:null}:{})}];})):null;
  const databaseIds=[...new Set(costs.flatMap(row=>row.growth.map(item=>item.databaseId)))];
  if(costs.some(row=>databaseIds.some(id=>!row.growth.some(item=>item.databaseId===id))))pending.push('Every cohort must explicitly account for each tested database.');
  const growthByDatabase=complete?databaseIds.map(databaseId=>({databaseId,bytesPerDay:combine(row=>row.growth.find(item=>item.databaseId===databaseId)?.bytes??NaN)})):[];
  const account={};if(freePlanConfirmed!==true)pending.push('Current Free-plan status is required.');if(!fresh(observedAt,checkedAt))pending.push('Current UTC-day account observations are required.');
  for(const resource of keys.filter(key=>key!=='durableObjectDurationGbSeconds')){const rows=Array.isArray(accountUsage)?accountUsage.filter(row=>row.resource===resource):[];if(rows.length!==1||!integer(rows[0].used)||rows[0].period!==checkedAt.slice(0,10))pending.push('One current account observation is required for '+resource+'.');else {account[resource]={used:rows[0].used,limit:limits[resource],period:rows[0].period};if(rows[0].used>=limits[resource])failed.push(resource+': observed daily allowance is exhausted.');}}
  if(forecast)for(const resource of keys)if(forecast[resource].used*5>limits[resource])failed.push(resource+': development forecast misses fivefold headroom.');
  return {formatVersion:2,apiVersion:3,profileId:DEVELOPMENT_PROFILE.id,profile:DEVELOPMENT_PROFILE,status:failed.length?'failed':pending.length?'pending':'passed',checkedAt,observedAt:fresh(observedAt,checkedAt)?observedAt:null,requiredHeadroom:5,forecast,account,growthByDatabase,quality,pending,failed,
    measurementScope:{accountId:scope.accountId,environment:scope.environment,scriptName:scope.scriptName,namespaceId:scope.namespaceId,databaseId:scope.databaseId,objectId:scope.objectId},artifact:{scriptEtag:artifact.scriptEtag,runtimeBindingsSha256:artifact.runtimeBindingsSha256,sourceSha256:artifact.sourceSha256},
    evidence:{cpuSha256:developmentHash(cpuEvidenceText),cohortEvidenceSha256:developmentHash(cohortEvidenceText),profileSha256:developmentHash(DEVELOPMENT_PROFILE),fixedScriptsSha256:scripts.sha256??null},
    scope:'One-household internal development only: two full hosted passes plus the larger complete paced or burst manual cohort. Actual account usage and other reserves are separate; legacy stress evidence is unchanged.'};
}

export function runDevelopmentCapacity(args,{readText=path=>readFileSync(resolve(path),'utf8'),log=console.log,now}={}){
  if(args.length!==4||args.some(value=>value.startsWith('-')))throw Error('Usage: development-capacity.js <native-cpu.json> <cohorts.json> <account-usage.json> <fixed-scripts-manifest.json>');
  let cpuEvidenceText,cohortEvidenceText,account,accountText,fixedScriptsManifestText;try{cpuEvidenceText=readText(args[0]);cohortEvidenceText=readText(args[1]);accountText=readText(args[2]);fixedScriptsManifestText=readText(args[3]);account=JSON.parse(accountText);}catch{throw Error('Readable private evidence inputs are required; contents were not printed.');}
  const report=reportDevelopmentCapacity({...account,cpuEvidenceText,cohortEvidenceText,fixedScriptsManifestText},{now}),scripts=fixedScriptsProof(fixedScriptsManifestText,report.checkedAt);
  if(scripts.manifest){let matching=true;try{matching=Object.entries(scripts.manifest.files).every(([path,expected])=>developmentHash(readText(path))===expected);}catch{matching=false;}if(!matching){report.pending.push('Pinned fixed script files changed or are unreadable.');if(report.status!=='failed')report.status='pending';}}
  report.evidence.usageSha256=developmentHash(accountText);log(JSON.stringify(report,null,2));return {report,exitCode:report.status==='passed'?0:report.status==='pending'?2:1};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){try{process.exitCode=runDevelopmentCapacity(process.argv.slice(2)).exitCode;}catch(error){console.error(error.message);process.exitCode=1;}}
