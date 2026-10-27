import test from 'node:test';
import assert from 'node:assert/strict';
import { reportFreeCapacity, runFreeCapacity } from '../tools/verification/free-capacity.js';
import { normalizeInvocation } from '../tools/verification/cloud-cpu.js';

const record = (path,action,d1) => ({kind:'object',path,action,outcome:'ok',status:200,d1:{statements:10,rowsRead:20,rowsWritten:0,metadataComplete:true,...d1}});
const observedAt = '2026-10-25T03:00:00.000Z', now = () => '2026-10-25T03:05:00.000Z';
const report = value => reportFreeCapacity(value, { now });
function fixture() { return {apiVersion:3,freePlanConfirmed:true,observedAt,
  events:[...['home','bills','attendance','balances','household','notifications'].map(startupSection=>record('/api/v3/startup','read',{startupSection,startupPeriodMonthMax:2})),
    ...['period','preview'].map(route=>record('/api/v3/'+route,'read')),
    ...Array.from({length:30},()=>record('/api/v3/commands','updateBill',{rowsRead:100,rowsWritten:30}))].map((row,index)=>({...row,id:`invocation-${index}`})),
  accountUsage:['d1RowsRead','d1RowsWritten','workerRequests','durableObjectRequests'].map(resource=>({resource,used:1000,period:'2026-10-25'}))}; }

test('capacity separates observed account usage from explicit daily workload forecast',()=>{
  const result=report(fixture());assert.equal(result.status,'passed');
  assert.equal(result.forecast.d1RowsRead.used,92000);assert.equal(result.forecast.d1RowsWritten.used,3000);
  assert.equal(result.forecast.workerRequests.used,4200);assert.equal(result.account.d1RowsRead.used,1000);
});

test('capacity defaults to current v3 and rejects explicit v2 before either forecast path',()=>{
  const current=fixture();delete current.apiVersion;
  assert.equal(report(current).apiVersion,3);assert.equal(report(current).status,'passed');
  assert.throws(()=>report({...fixture(),apiVersion:2}),/current v3/);
  assert.throws(()=>report({apiVersion:2,developmentEvidenceText:'not parsed'}),/current v3/);
});
test('missing metrics, routes, samples or plan status are pending, never treated as zero',()=>{
  for(const change of [v=>v.freePlanConfirmed=false,v=>v.events[0].d1.metadataComplete=false,v=>v.events=v.events.slice(1),v=>v.events=v.events.slice(0,-1),v=>v.accountUsage=[]]){
    const value=fixture();change(value);assert.equal(report(value).status,'pending');
  }
});
test('expensive row writes, exhausted daily usage and normal query-budget violations fail',()=>{
  for(const change of [v=>v.events.at(-1).d1.rowsWritten=100000,v=>v.accountUsage[1].used=100000,v=>v.events[0].d1.statements=41]){
    const value=fixture();change(value);assert.equal(report(value).status,'failed');
  }
});

test('only distinct native invocation identities count; conflicting duplicates fail',()=>{
  const repeated=fixture();repeated.events=[...repeated.events.slice(0,8),...Array.from({length:30},()=>structuredClone(repeated.events[8]))];
  const insufficient=report(repeated);assert.equal(insufficient.status,'pending');assert.equal(insufficient.writeSamples,1);assert.equal(insufficient.duplicateSamples,29);
  const exact=fixture();exact.events.push(structuredClone(exact.events.at(-1)));
  assert.equal(report(exact).status,'passed');assert.equal(report(exact).writeSamples,30);
  const conflict=fixture();conflict.events.push({...structuredClone(conflict.events.at(-1)),d1:{...conflict.events.at(-1).d1,rowsWritten:400}});
  assert.equal(report(conflict).status,'failed');assert.equal(report(conflict).conflictingSamples,1);
});

test('missing invocation identity or unknown and read-only command labels cannot count as saves',()=>{
  for(const change of [row=>delete row.id,row=>row.action=null,row=>row.action='unknown',row=>row.action='backup',row=>row.action='health',row=>row.action='read']){
    const value=fixture();change(value.events.at(-1));const result=report(value);
    assert.equal(result.status,'pending');assert.equal(result.writeSamples,29);
  }
});

test('account usage requires a fresh observation and one current UTC date for every daily counter',()=>{
  for(const change of [v=>delete v.observedAt,v=>v.observedAt='2026-10-24T23:59:59Z',v=>v.observedAt='2026-10-25T03:06:00Z',v=>v.observedAt='not-a-date',
    v=>v.accountUsage[0].period='2026-10-24',v=>v.accountUsage[0].period='2026-10-26',v=>v.accountUsage[0].period='2026-99-99']){
    const value=fixture();change(value);assert.equal(report(value).status,'pending');
  }
  const duplicate=fixture();duplicate.accountUsage.push({...duplicate.accountUsage[0],used:5000000});
  assert.equal(report(duplicate).status,'failed');
});
test('native storage telemetry drops arbitrary SQL, values and credentials',()=>{
  const normalized=normalizeInvocation(record('/api/v3/commands','updateBill',{sql:'private-query',token:'private-token',person:'private-person'}));
  assert.deepEqual(normalized.d1,{statements:10,rowsRead:20,rowsWritten:0,metadataComplete:true});
  assert.ok(!JSON.stringify(normalized).includes('private-'));
});

test('offline CLI accepts literal paths, hashes evidence, keeps output sanitized and returns distinct acceptance codes',()=>{
  for(const expected of [0,2,1]){
    const input=fixture(),logs=[],paths=[];
    if(expected===2)input.observedAt='2026-10-24T23:59:59Z';
    if(expected===1)input.accountUsage[0].used=5000000;
    const {events,...account}=input;
    const sources={
      'private/cpu with spaces.json':JSON.stringify({formatVersion:1,source:'cloudflare-native',apiVersion:3,environment:'staging',worker:'staging-worker',deploymentId:'test-version',events,token:'never-print-private-token'}),
      'private/usage with spaces.json':JSON.stringify({...account,credentials:'never-print-private-token',now:'2026-10-24T23:59:59Z'}),
    };
    const result=runFreeCapacity(Object.keys(sources),{now,readText:path=>{paths.push(path);return sources[path];},log:value=>logs.push(value)});
    assert.equal(result.exitCode,expected);assert.deepEqual(paths,Object.keys(sources));
    assert.match(result.report.evidence.cpuSha256,/^[a-f\d]{64}$/);assert.match(result.report.evidence.usageSha256,/^[a-f\d]{64}$/);
    assert.doesNotMatch(logs.join(''),/never-print|credentials|private\/|staging-worker/);
  }
});

test('offline CLI rejects invalid files or non-native sources without printing their contents',()=>{
  for(const args of [[],['one'],['one','two','three'],['--config','two']])assert.throws(()=>runFreeCapacity(args),/free-capacity/);
  assert.throws(()=>runFreeCapacity(['one','two'],{readText:()=>'{private-token'}),error=>!/private-token/.test(error.message));
  assert.throws(()=>runFreeCapacity(['one','two'],{readText:path=>path==='one'?JSON.stringify({source:'browser-timing'}):'{}'}),/cloudflare-native/);
});

const v3Fixture = fixture;

test('v3 capacity includes actual initial pages, read-only previews and post-save refreshes',()=>{
  const result=report(v3Fixture()); assert.equal(result.status,'passed'); assert.equal(result.apiVersion,3);
  assert.equal(result.forecast.d1RowsRead.used,92000);
  assert.equal(result.forecast.d1RowsWritten.used,3000);
  assert.equal(result.forecast.workerRequests.used,4200);
  assert.equal(result.forecast.durableObjectRequests.used,4200);
  assert.deepEqual(result.saveRefreshes.find(row=>row.name==='saved payment'),{name:'saved payment',complete:true,requests:1,rowsRead:20,rowsWritten:0});
  assert.deepEqual(result.pages.find(row=>row.name==='new invoice from another period'),{name:'new invoice from another period',complete:true,requests:4,rowsRead:80,rowsWritten:0});
  assert.equal(result.startup.maxMatchingMonthPeriods,2);
  assert.equal(result.pages.find(row=>row.name==='settlement review').complete,true);
  assert.equal(result.writeSamples,30);
});

test('v3 missing read costs and mixed API writes stay pending rather than borrowing old capacity',()=>{
  const input=v3Fixture(); input.events.find(row=>row.d1.startupSection==='notifications').d1.metadataComplete=false;
  assert.equal(report(input).status,'pending');
  const mixed=v3Fixture(); mixed.events.at(-1).path='/api/v2/commands';
  const result=report(mixed); assert.equal(result.status,'pending'); assert.equal(result.writeSamples,29);
  assert.ok(result.pending.some(message=>message.includes('Unsupported API route labels')));
});

test('startup capacity requires all six measured page projections and an observed matching-month bound',()=>{
  for (const change of [v=>v.events=v.events.filter(row=>row.d1.startupSection!=='bills'),
    v=>v.events.forEach(row=>delete row.d1.startupPeriodMonthMax),
    v=>v.events.forEach(row=>{if(row.path==='/api/v3/startup')delete row.d1.startupSection;})]) {
    const input=v3Fixture();change(input);assert.equal(report(input).status,'pending');
  }
  const input=v3Fixture();input.events.find(row=>row.d1.startupSection==='home').d1.startupPeriodMonthMax=3;
  const result=report(input);assert.equal(result.status,'passed');assert.equal(result.startup.maxMatchingMonthPeriods,3);
  assert.equal(result.pages.find(row=>row.name==='new invoice from another period').requests,5);
  assert.equal(result.forecast.d1RowsRead.used,112000);
});

test('startup telemetry retains only fixed sections and nonnegative integral workload counts',()=>{
  const normalized=normalizeInvocation(record('/api/v3/startup','read',{startupSection:'balances',startupPeriodMonthMax:2,person:'never-copy'}));
  assert.equal(normalized.d1.startupSection,'balances');assert.equal(normalized.d1.startupPeriodMonthMax,2);
  assert.doesNotMatch(JSON.stringify(normalized),/never-copy/);
  for (const value of [-1,Infinity,'2',2.5]) assert.equal(normalizeInvocation(record('/api/v3/startup','read',{startupSection:'private-person',startupPeriodMonthMax:value})).d1.startupPeriodMonthMax,undefined);
  assert.equal(normalizeInvocation(record('/api/v3/startup','read',{startupSection:'private-person'})).d1.startupSection,undefined);
});

test('authentication stage diagnostics do not certify Firebase quota or replace native D1 costs',()=>{
  const input=v3Fixture(); input.events[0].authStages=[{stage:'firebase-account-lookup',wallTimeMs:100,outcome:'ok'}];
  const result=report(input); assert.equal(result.authentication.lookupSamples,1);
  assert.match(result.scope,/Firebase allowances/);
  delete input.events[0].d1;
  assert.equal(report(input).status,'pending');
});
