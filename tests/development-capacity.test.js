import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { reportFreePlatformCapacity, PLATFORM_LIMITS } from '../tools/verification/free-platform-capacity.js';
import { REQUIRED_V3_PAYMENT_ACTIONS } from '../tools/verification/cloud-cpu.js';
import { DEVELOPMENT_SCOPE } from '../tools/verification/capacity-meter.js';

const now=()=> '2026-10-26T10:10:00.000Z',observedAt='2026-10-26T10:05:00.000Z';
const digest=value=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
const artifact={scriptEtag:'1'.repeat(64),runtimeBindingsSha256:'2'.repeat(64),sourceSha256:'3'.repeat(64)};
const profile={id:'internal-development-v1',households:1,fullPassesPerDay:2,manualTesters:2,visitsPerTester:50,savesPerTester:20,headroom:5,storageHorizonDays:30};
const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
function syncMeters(cohort){for(const meter of Object.values(cohort.meters)){meter.window=cohort.window;meter.minutesComplete=true;meter.minutes=Array.from({length:(Date.parse(cohort.window.end)-Date.parse(cohort.window.start))/60000},(_,n)=>({start:new Date(Date.parse(cohort.window.start)+n*60000).toISOString(),end:new Date(Date.parse(cohort.window.start)+(n+1)*60000).toISOString(),present:n===0,sum:n===0?meter.sum:null,sampleInterval:n===0?meter.sampleInterval:null,confidence95:n===0?meter.confidence95:null}));const fingerprint=digest(canonical({sum:meter.sum,sampleInterval:meter.sampleInterval,confidence95:meter.confidence95,minutes:meter.minutes}));meter.stableReads=[{observedAt:'2026-10-26T10:02:00.000Z',sum:meter.sum,fingerprint},{observedAt:'2026-10-26T10:04:00.000Z',sum:meter.sum,fingerprint}];}return cohort;}
function fixture(){
  const scope={...DEVELOPMENT_SCOPE,objectId:'8'.repeat(64)};
  const rows=[['full-pass',1,10,100,50,1000],['full-pass',2,20,80,40,2000],['manual-paced',1,5,40,180,3000],['manual-burst',1,7,60,200,4000]];
  const cohorts=rows.map(([phase,repeat,duration,reads,requests,growth],index)=>{
    const start=`2026-10-26T0${index+1}:00:00.000Z`,end=`2026-10-26T0${index+1}:30:00.000Z`,sum={workerRequests:requests,durableObjectRequests:requests,d1RowsRead:reads,d1RowsWritten:phase==='full-pass'?0:10,durableObjectDurationGbSeconds:duration};
    return syncMeters({formatVersion:1,id:phase+'-'+repeat,phase,repeat,profileId:profile.id,status:'passed',complete:true,scope:{...scope},artifact:{...artifact},window:{start,end,settledAt:observedAt,complete:true},counts:{households:1,fullPasses:phase==='full-pass'?1:0,testers:phase==='full-pass'?0:2,visits:phase==='full-pass'?0:100,saves:phase==='full-pass'?0:40},resources:sum,
      meters:Object.fromEntries(Object.entries(sum).map(([resource,value])=>[resource,{complete:true,units:resource==='durableObjectDurationGbSeconds'?'GB*s':resource.startsWith('d1')?'rows':'requests',sum:value,sampleInterval:1,confidence95:{estimate:value,lower:value,upper:value,isValid:false,sampleSize:1},stableReads:[{observedAt:'2026-10-26T10:02:00.000Z',sum:value},{observedAt:'2026-10-26T10:04:00.000Z',sum:value}]}])),
      auth:{complete:true,authenticatedApiRequests:requests,serverAccountLookups:requests,sdkIdentityQueries:2,sdkTokenExchanges:1,passwordLogins:2},peaks:{firebaseIdentityQueriesPerMinute:requests+2,firebaseUserQueriesPerMinute:requests+2,firebaseTokenExchangesPerMinute:1},
      growthByDatabase:[{databaseId:scope.databaseId,beforeBytes:10000,afterBytes:10000+(phase==='full-pass'?0:growth),beforeObservedAt:start,afterObservedAt:end,complete:true,bytes:phase==='full-pass'?0:growth,readOnlyProven:phase==='full-pass'}],evidence:{runnerSha256:'4'.repeat(64),meterSha256:'5'.repeat(64),inventorySha256:'6'.repeat(64),sdkSha256:'7'.repeat(64)}});
  });
  const cohortEvidence={formatVersion:1,kind:'development-capacity-evidence',profile:structuredClone(profile),profileSha256:digest(canonical(profile)),scope,artifact,cohorts};
  const scriptContents=Object.fromEntries(['fixed/tools/verification/capacity-meter.js','fixed/tools/verification/development-capacity.js','fixed/private/run-full-pass.mjs','fixed/private/cohort-meter.mjs','fixed/tests/e2e/development-manual-cohort.mjs'].map((name,index)=>[name,'fixed-synthetic-script-'+index]));
  const manifest={kind:'fixed-development-cohort-scripts',profileId:profile.id,profileSha256:digest(canonical(profile)),pinnedAt:'2026-10-26T00:01:00.000Z',files:Object.fromEntries(Object.entries(scriptContents).map(([name,text])=>[name,digest(text)]))},fixedScriptsManifestText=JSON.stringify(manifest);
  cohortEvidence.fixedScriptsSha256=digest(fixedScriptsManifestText);for(const cohort of cohorts)cohort.fixedScriptsSha256=cohortEvidence.fixedScriptsSha256;
  const events=[];for(const kind of ['gateway','object'])for(let n=0;n<65;n++)events.push({id:kind+'-'+n,kind,phase:n<5?'cold':'warm',activationId:kind+'-'+n,cpuTime:kind==='gateway'?1:20,wallTime:4480,status:200,outcome:'ok',path:n<35?'/api/v3/startup':'/api/v3/commands',action:n<35?'read':REQUIRED_V3_PAYMENT_ACTIONS[(n-35)%REQUIRED_V3_PAYMENT_ACTIONS.length],deploymentId:'11111111-1111-4111-8111-111111111111'});
  for(const event of events)event.eventTimestamp=Date.parse('2026-10-26T00:00:00.000Z');
  const cpuEvidenceText=JSON.stringify({formatVersion:1,apiVersion:3,source:'cloudflare-native',environment:'staging',worker:scope.scriptName,deploymentId:'11111111-1111-4111-8111-111111111111',artifactByDeployment:{'11111111-1111-4111-8111-111111111111':{scriptEtag:artifact.scriptEtag,runtimeBindingsSha256:artifact.runtimeBindingsSha256}},events});
  const account={observedAt,freePlanConfirmed:true,accountUsage:['workerRequests','durableObjectRequests','d1RowsRead','d1RowsWritten'].map(resource=>({resource,used:100,period:'2026-10-26'}))};
  const platformUsage={formatVersion:2,observedAt,profileId:profile.id,plans:{workersFree:true,firebaseSpark:true,firebaseIdentityPlatform:false},scope:{cloudflareAccountComplete:true,firebaseProjectMatchesDeployment:true,projectQuotasReviewed:true,otherUsageReviewed:true,passwordProviderOnly:true,hibernationEligible:true,noObjectStorageCalls:true},workload:{peakApiRequestsPerMinute:60,peakAdditionalIdentityQueriesPerMinute:10,peakTokenExchangesPerMinute:10,dailyResetEmails:1,dailyVerificationEmails:1,dailyActiveUsers:4,monthlyActiveUsers:4},storageGrowth:{reviewed:true,horizonDays:30,d1BytesPerDay:100,objectBytesPerDay:0,plannedD1Bytes:1000,plannedObjectBytes:1000,d1Databases:[{id:'staging-db',plannedBytes:0,bytesPerDay:0,otherReserved:50000000},{id:'production-db',plannedBytes:1000,bytesPerDay:100,otherReserved:0}]},d1DatabaseInventory:{observedAt,measurement:'complete-inventory',completeAccount:true,databases:[{id:'staging-db',usedBytes:10000},{id:'production-db',usedBytes:10000}]},resources:Object.entries(PLATFORM_LIMITS).filter(([resource])=>!resource.includes('ActiveUsers')).map(([resource,limit])=>({resource,used:resource==='d1StorageBytes'?20000:resource.endsWith('StorageBytes')?0:100,otherReserved:resource==='d1StorageBytes'?50000000:0,measurement:'platform-meter',window:resource.endsWith('StorageBytes')?'stored':resource.endsWith('PerMinute')?'minute':'day',period:'2026-10-26',...(resource.startsWith('firebase')?{limit,quotaConfirmed:true}:{})}))};
  platformUsage.storageGrowth.d1Databases[0].id=scope.databaseId;
  platformUsage.d1DatabaseInventory.databases[0].id=scope.databaseId;
  return {cohortEvidence,cpuEvidenceText,account,platformUsage,fixedScriptsManifestText,scriptContents};
}
async function calculate(value=fixture()){const {reportDevelopmentCapacity}=await import('../tools/verification/development-capacity.js');return reportDevelopmentCapacity({cohortEvidenceText:JSON.stringify(value.cohortEvidence),cpuEvidenceText:value.cpuEvidenceText,fixedScriptsManifestText:value.fixedScriptsManifestText,...value.account},{now});}

test('version2 platform evidence supports the explicit development profile',()=>{
  const f=fixture();assert.doesNotThrow(()=>reportFreePlatformCapacity({cpuEvidenceText:f.cpuEvidenceText,capacityReport:{formatVersion:2,profileId:profile.id,status:'pending',evidence:{cpuSha256:digest(f.cpuEvidenceText)}},platformUsage:f.platformUsage},{now}));
});
test('development resources use 2 times full-pass maxima plus manual maxima independently',async()=>{
  const result=await calculate();assert.equal(result.status,'passed',JSON.stringify(result));assert.equal(result.formatVersion,2);
  assert.equal(result.forecast.durableObjectDurationGbSeconds.used,47);assert.equal(result.forecast.d1RowsRead.used,260);assert.equal(result.forecast.workerRequests.used,300);assert.equal(result.growthByDatabase[0].bytesPerDay,4000);
  assert.equal(result.forecast.firebaseIdentityQueriesPerMinute.used,306);assert.equal(result.requiredHeadroom,5);
});
test('sampled meters use the valid 95 percent upper bound, never multiply GB seconds by memory',async()=>{
  const f=fixture(),c=f.cohortEvidence.cohorts[0];Object.assign(c.meters.durableObjectDurationGbSeconds,{sampleInterval:2,confidence95:{estimate:10,lower:8,upper:30,isValid:true,sampleSize:100}});c.resources.durableObjectDurationGbSeconds=30;
  syncMeters(c);
  assert.equal((await calculate(f)).forecast.durableObjectDurationGbSeconds.used,67);
});
test('fractional sampled count bounds follow the exact resource formula and round upward once',async()=>{
  const f=fixture();for(const [index,upper]of [[0,100.2],[3,60.1]]){const c=f.cohortEvidence.cohorts[index],m=c.meters.d1RowsRead;Object.assign(m,{sampleInterval:2,confidence95:{estimate:m.sum,lower:0,upper,isValid:true,sampleSize:100}});c.resources.d1RowsRead=upper;syncMeters(c);}
  assert.equal((await calculate(f)).forecast.d1RowsRead.used,261);
});
test('missing, sampled-invalid, unstable, stale and partial cohorts remain pending',async()=>{
  for(const change of [f=>delete f.cohortEvidence.cohorts[0].meters.durableObjectDurationGbSeconds,
    f=>f.cohortEvidence.cohorts[0].meters.durableObjectDurationGbSeconds.sampleInterval=2,
    f=>f.cohortEvidence.cohorts[0].meters.durableObjectDurationGbSeconds.stableReads[1].fingerprint='9'.repeat(64),
    f=>f.cohortEvidence.cohorts[0].window.start='2026-10-25T01:00:00.000Z',
    f=>f.cohortEvidence.cohorts[0].complete=false,
    f=>f.cohortEvidence.cohorts.pop(),
    f=>f.cohortEvidence.cohorts[2].counts.saves=39,
    f=>f.cohortEvidence.cohorts[2].auth.complete=false]){const f=fixture();change(f);assert.equal((await calculate(f)).status,'pending');}
});
test('wrong artifact, conflicting resource and unauthorized production writes cannot pass',async()=>{
  for(const change of [f=>f.cohortEvidence.cohorts[0].artifact.scriptEtag='9'.repeat(64),f=>f.cohortEvidence.cohorts[0].resources.d1RowsRead=1,f=>f.cohortEvidence.cohorts[2].scope.environment='production']){const f=fixture();change(f);assert.notEqual((await calculate(f)).status,'passed');}
});
test('platform development gate uses metered forecast without stress minimum and adds staging growth to retained budgets',async()=>{
  const f=fixture(),capacityReport=await calculate(f),before=structuredClone(f.platformUsage),result=reportFreePlatformCapacity({cpuEvidenceText:f.cpuEvidenceText,capacityReport,platformUsage:f.platformUsage},{now});
  assert.equal(result.status,'passed',JSON.stringify(result));assert.equal(result.dailyApiRequests,300);assert.equal(result.resources.durableObjectDurationGbSeconds.forecast,47);assert.equal(result.resources.durableObjectDurationGbSeconds.requiredReserve,235);
  assert.equal(result.resources.d1StorageBytes.forecast,124000);assert.equal(result.d1Databases.forecasts[0].forecast,120000);assert.deepEqual(f.platformUsage,before);
});
test('measured staging growth still fails the independent 500MB limit',async()=>{
  const f=fixture();for(const c of f.cohortEvidence.cohorts.filter(c=>c.phase!=='full-pass')){c.growthByDatabase[0].bytes=4000000;c.growthByDatabase[0].afterBytes=4010000;}
  const capacityReport=await calculate(f),result=reportFreePlatformCapacity({cpuEvidenceText:f.cpuEvidenceText,capacityReport,platformUsage:f.platformUsage},{now});assert.equal(result.status,'failed');assert.ok(result.failed.some(x=>x.startsWith('D1 database 1:')));
});
test('incomplete outer scope and missing windows stay pending without inventing metrics',async()=>{
  for(const change of [f=>delete f.cohortEvidence.profile,f=>delete f.cohortEvidence.artifact,f=>delete f.cohortEvidence.scope,
    f=>delete f.cohortEvidence.cohorts[0].window,f=>f.cohortEvidence.cohorts[0]=null,
    f=>f.cohortEvidence.cohorts[2].growthByDatabase[0].bytes=null,
    f=>{const c=f.cohortEvidence.cohorts[2];c.growthByDatabase[0].bytes=0;c.growthByDatabase[0].afterBytes=c.growthByDatabase[0].beforeBytes;c.growthByDatabase[0].readOnlyProven=true;}]){const f=fixture();change(f);assert.equal((await calculate(f)).status,'pending');}
});
test('fixed minute coverage, stable CI fingerprints and SDK query inclusion are enforced',async()=>{
  for(const change of [f=>f.cohortEvidence.cohorts[0].meters.d1RowsRead.minutes.pop(),
    f=>f.cohortEvidence.cohorts[0].meters.d1RowsRead.confidence95.upper=500,
    f=>f.cohortEvidence.cohorts[0].auth.serverAccountLookups=0,
    f=>f.cohortEvidence.cohorts[0].peaks.firebaseIdentityQueriesPerMinute=0,
    f=>f.cohortEvidence.profile.headroom=1]){const f=fixture();change(f);assert.equal((await calculate(f)).status,'pending');}
});
test('development CLI hashes its cohort input and never echoes arbitrary evidence fields',async()=>{
  const {runDevelopmentCapacity}=await import('../tools/verification/development-capacity.js'),f=fixture(),logs=[];
  f.cohortEvidence.cohorts[0].meters.durableObjectDurationGbSeconds.confidence95.secret='never-print-this';syncMeters(f.cohortEvidence.cohorts[0]);
  const args=['native file','cohort file','account file','fixed scripts file'],files={'native file':f.cpuEvidenceText,'cohort file':JSON.stringify(f.cohortEvidence),'account file':JSON.stringify(f.account),'fixed scripts file':f.fixedScriptsManifestText,...f.scriptContents},result=runDevelopmentCapacity(args,{readText:path=>files[path],log:value=>logs.push(value),now});
  assert.equal(result.exitCode,0,JSON.stringify(result.report.pending));assert.equal(result.report.evidence.cohortEvidenceSha256,digest(files['cohort file']));assert.doesNotMatch(logs.join(''),/never-print-this/);
  assert.equal(result.report.evidence.usageSha256,digest(files['account file']));
});
test('development profile retains account exhaustion and actual usage plus other-use reserve failures',async()=>{
  const exhausted=fixture();exhausted.account.accountUsage[0].used=100000;assert.equal((await calculate(exhausted)).status,'failed');
  const f=fixture(),capacityReport=await calculate(f),row=f.platformUsage.resources.find(row=>row.resource==='durableObjectDurationGbSeconds');row.used=12800;row.otherReserved=100;
  const result=reportFreePlatformCapacity({cpuEvidenceText:f.cpuEvidenceText,capacityReport,platformUsage:f.platformUsage},{now});assert.equal(result.status,'failed');assert.equal(result.resources.durableObjectDurationGbSeconds.remaining,100);assert.ok(result.failed.some(x=>x.startsWith('durableObjectDuration')));
});
test('development gate requires current native invocation timestamps and pins raw meter units',async()=>{
  const f=fixture(),native=JSON.parse(f.cpuEvidenceText);native.events[0].eventTimestamp=Date.parse('2026-10-25T23:59:59.000Z');f.cpuEvidenceText=JSON.stringify(native);assert.equal((await calculate(f)).status,'pending');
  const changed=fixture();changed.cohortEvidence.cohorts[0].meters.durableObjectDurationGbSeconds.units='milliseconds';assert.equal((await calculate(changed)).status,'pending');
});
test('fixed scripts are independently bound before every cohort and stale or mismatched proof remains pending',async()=>{
  for(const change of [f=>delete f.fixedScriptsManifestText,f=>delete f.cohortEvidence.fixedScriptsSha256,
    f=>delete f.cohortEvidence.cohorts[0].fixedScriptsSha256,f=>f.cohortEvidence.cohorts[0].fixedScriptsSha256='9'.repeat(64),
    f=>{const m=JSON.parse(f.fixedScriptsManifestText);m.pinnedAt='2026-10-25T00:00:00.000Z';f.fixedScriptsManifestText=JSON.stringify(m);},
    f=>{const m=JSON.parse(f.fixedScriptsManifestText);m.files={};f.fixedScriptsManifestText=JSON.stringify(m);},
    f=>{const m=JSON.parse(f.fixedScriptsManifestText);m.profileId='unapproved';f.fixedScriptsManifestText=JSON.stringify(m);}]){const f=fixture();change(f);assert.equal((await calculate(f)).status,'pending');}
});
test('CLI verifies the actual fixed script files rather than only accepting digest strings',async()=>{
  const {runDevelopmentCapacity}=await import('../tools/verification/development-capacity.js'),f=fixture(),files={native:f.cpuEvidenceText,cohorts:JSON.stringify(f.cohortEvidence),account:JSON.stringify(f.account),scripts:f.fixedScriptsManifestText,...f.scriptContents};files[Object.keys(f.scriptContents)[0]]='tampered-after-pin';
  const result=runDevelopmentCapacity(['native','cohorts','account','scripts'],{readText:path=>files[path],log:()=>{},now});assert.equal(result.exitCode,2);assert.ok(result.report.pending.some(x=>x.includes('script files changed')));
});
test('authentication upper bounds may exceed object invocations but never observed Worker requests',async()=>{
  const f=fixture(),c=f.cohortEvidence.cohorts[0];c.resources.durableObjectRequests=30;c.meters.durableObjectRequests.sum=30;syncMeters(c);assert.equal((await calculate(f)).status,'passed');
  c.auth.authenticatedApiRequests=c.auth.serverAccountLookups=51;assert.equal((await calculate(f)).status,'pending');
});
