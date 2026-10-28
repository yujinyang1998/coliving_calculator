import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const root = fileURLToPath(new URL('../', import.meta.url));
const evidenceRoot = path.join(root, '.private/verification/unit-observer-' + randomUUID());
fs.mkdirSync(evidenceRoot, { recursive: true });
after(() => fs.rmdirSync(evidenceRoot));
const app = 'https://coliving-calculator-v3-staging.yujinyang1998.workers.dev';
const observerUrl = pathToFileURL(path.join(root, 'tools/verification/observe-development-traffic.js')).href;
function observed(t, scenario) {
  const output = path.join(evidenceRoot, 'unit-pending-' + randomUUID() + '.jsonl');
  t.after(() => { if (fs.existsSync(output)) fs.unlinkSync(output); });
  const source = `
    import { EventEmitter } from 'node:events';
    const validBody = {apiVersion:3,actor:'owner-id',environment:'staging',scope:'startup',household:{id:'household-id',revision:1},members:[{id:'owner-id',role:'owner',active:true}],data:{section:'home',selectedPeriodId:'',billingPeriods:[],page:{period:null,chargeCount:0,invoiceCount:0,historicalBreakdown:null}}};
    let fakeFetch = async () => Response.json(validBody, {headers:{'x-coliving-trace':'33333333-3333-4333-8333-333333333333'}});
    globalThis.fetch = (...args) => fakeFetch(...args);
    process.env.CAPACITY_NETWORK_EVENTS_FILE = process.argv[1];
    const {observeBrowserContext} = await import(${JSON.stringify(pathToFileURL(path.join(root, 'tools/verification/observe-development-traffic.js')).href)});
    const app = ${JSON.stringify(app)};
    const turn = () => new Promise(resolve => setImmediate(resolve));
    const request = (url=app+'/api/v3/startup?private-query=private-value', status=200, response) => { const req = {
      url:()=>url, method:()=> 'GET', headers:()=>({Authorization:'Bearer private-token'}),
      response:response || (async()=>({status:()=>status,request:()=>req,headers:()=>({'x-coliving-trace':'33333333-3333-4333-8333-333333333333'}),body:async()=>Buffer.from(JSON.stringify(validBody))})),
    }; return req; };
    await (${scenario.toString()})();
  `;
  execFileSync(process.execPath, ['--input-type=module', '-e', source, output], { cwd: root, windowsHide: true, stdio: 'pipe' });
  const text = fs.existsSync(output) ? fs.readFileSync(output, 'utf8') : '';
  assert.doesNotMatch(text, /private-query|private-value|private-token|private-body|private-key|authorization|Authorization/);
  return text.trim() ? text.trim().split('\n').map(line => JSON.parse(line)) : [];
}

test('finished and failed browser request events are recorded once with sanitized source and paths', t => {
  const rows = observed(t, async () => {
    const context = new EventEmitter(); observeBrowserContext(context, {role:'owner'}); observeBrowserContext(context, {role:'resident'});
    const finished = request(), failed = request(app+'/api/v3/period?private-query=private-value', 503);
    context.emit('request', finished); context.emit('request', finished); context.emit('requestfinished', finished); await turn();
    context.emit('request', failed); context.emit('requestfailed', failed); await turn();
    context.emit('close'); context.emit('requestfinished', finished); context.emit('requestfailed', failed);
  });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(row => [row.source, row.kind, row.role, row.path, row.status, row.complete, row.authenticated]), [
    ['browser','application','owner','/api/v3/startup',200,true,true], ['browser','application','owner','/api/v3/period',503,false,true],
  ]);
});

test('context close flushes only actual pending requests and retains requests arriving after close exactly once', t => {
  const rows = observed(t, async () => {
    const context = new EventEmitter(); observeBrowserContext(context, {role:'resident'});
    const pending = request(), late = request(app+'/api/v3/balances?private-query=private-value');
    context.emit('request', pending); context.emit('close'); context.emit('close'); context.emit('requestfailed', pending);
    context.emit('request', late); context.emit('request', late); context.emit('requestfinished', late);
    context.emit('requestfinished', request());
    context.emit('request', request('https://unrelated.example/api/v3/startup'));
    await turn();
  });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(row => [row.path,row.status,row.complete,row.role]), [['/api/v3/startup',0,false,'resident'],['/api/v3/balances',0,false,'resident']]);
});

test('an asynchronous response lookup cannot lose or double-record a request when its context closes', t => {
  const rows = observed(t, async () => {
    const context = new EventEmitter(); observeBrowserContext(context);
    let resolveResponse; const lookup = new Promise(resolve => {resolveResponse=resolve;});
    const pending = request(undefined,200,()=>lookup);
    context.emit('request', pending); context.emit('requestfinished', pending); context.emit('close');
    resolveResponse({status:()=>200}); await turn(); context.emit('requestfailed', pending);
  });
  assert.equal(rows.length, 1); assert.equal(rows[0].status, 0); assert.equal(rows[0].complete, false); assert.equal(rows[0].role, 'unknown');
});

test('process exit retains pending browser/node attempts and requests emitted by later exit listeners', t => {
  const rows = observed(t, async () => {
    const context = new EventEmitter(); observeBrowserContext(context, {role:'owner'});
    context.emit('request', request());
    fakeFetch = () => new Promise(()=>{});
    void fetch(app+'/api/v3/period?private-query=private-value', {headers:{Authorization:'Bearer private-token'}});
    process.once('exit', () => { context.emit('request', request(app+'/api/v3/balances')); });
  });
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map(row=>[row.source,row.path,row.status,row.complete]), [
    ['node','/api/v3/period',0,false],['browser','/api/v3/startup',0,false],['browser','/api/v3/balances',0,false],
  ]);
});

test('only exact HTTPS services are observed and unapproved application paths are redacted', t => {
  const rows = observed(t, async () => {
    const context = new EventEmitter(); observeBrowserContext(context, {role:'private-value'});
    for (const url of [
      'http://identitytoolkit.googleapis.com/v1/accounts:lookup', 'https://identitytoolkit.googleapis.com.evil.example/v1/accounts:lookup',
      'https://identitytoolkit.googleapis.com:444/v1/accounts:lookup', 'https://identitytoolkit.googleapis.com/unrelated:lookup',
      'http://securetoken.googleapis.com/v1/token', 'https://securetoken.googleapis.com/unrelated', app.replace('https:','http:')+'/api/v3/startup',
      'https://private-value@identitytoolkit.googleapis.com/v1/accounts:lookup',
    ]) { const req=request(url); context.emit('request',req); context.emit('requestfinished',req); }
    for (const url of ['https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=private-key', 'https://securetoken.googleapis.com/v1/token?private-query=private-value', app+'/api/private-value/secret']) {
      const req=request(url); context.emit('request',req); context.emit('requestfinished',req);
    }
    await turn(); context.emit('close');
  });
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map(row=>[row.kind,row.method,row.path,row.role]), [['identity','lookup',undefined,'unknown'],['token','grantToken',undefined,'unknown'],['application','GET','/api/other','unknown']]);
});

test('Node failures are incomplete and invalid output destinations fail before a fetch hook is installed', t => {
  const rows = observed(t, async () => {
    fakeFetch = async () => { throw Error('private-body'); };
    await fetch(app+'/api/v3/startup').catch(()=>{});
  });
  assert.equal(rows.length, 1); assert.equal(rows[0].status, 0); assert.equal(rows[0].complete, false);
  const observer = pathToFileURL(path.join(root,'tools/verification/observe-development-traffic.js')).href;
  const source = `const original=globalThis.fetch;process.env.CAPACITY_NETWORK_EVENTS_FILE=process.argv[1];try{await import(${JSON.stringify(observer)});process.exitCode=3;}catch{if(globalThis.fetch!==original)process.exitCode=4;}`;
  for (const invalid of [path.join(root,'..','outside.jsonl'),path.join(root,'invalid.txt')]) execFileSync(process.execPath,['--input-type=module','-e',source,invalid],{cwd:root,windowsHide:true,stdio:'pipe'});
});

test('an import without explicit output leaves fetch, browser globals and exit listeners unchanged', () => {
  const source = `delete process.env.CAPACITY_NETWORK_EVENTS_FILE;const original=globalThis.fetch,listeners=process.listenerCount('exit');
    await import(${JSON.stringify(observerUrl)});
    if(globalThis.fetch!==original||process.listenerCount('exit')!==listeners||globalThis.__capacityObserveBrowserContext||globalThis.__capacityDrainBrowserObservers)throw Error('unexpected observer installation');`;
  execFileSync(process.execPath, ['--input-type=module', '-e', source], { cwd: root, windowsHide: true, stdio: 'pipe' });
});

test('explicit output reserves a new private file before hooks and refuses existing evidence unchanged', t => {
  const output = path.join(evidenceRoot, 'reserved-' + randomUUID() + '.jsonl');
  t.after(() => { if (fs.existsSync(output)) fs.unlinkSync(output); });
  const source = `import fs from 'node:fs';process.env.CAPACITY_NETWORK_EVENTS_FILE=process.argv[1];
    const original=globalThis.fetch;await import(${JSON.stringify(observerUrl)});
    if(globalThis.fetch===original||!fs.existsSync(process.argv[1])||fs.statSync(process.argv[1]).size!==0)throw Error('output not reserved before work');`;
  execFileSync(process.execPath, ['--input-type=module', '-e', source, output], { cwd: root, windowsHide: true, stdio: 'pipe' });
  fs.writeFileSync(output, 'retained original evidence\n');
  const retry = `process.env.CAPACITY_NETWORK_EVENTS_FILE=process.argv[1];const original=globalThis.fetch;
    let refused=false;try{await import(${JSON.stringify(observerUrl)});}catch{refused=true;}
    if(!refused||globalThis.fetch!==original||globalThis.__capacityObserveBrowserContext)throw Error('existing output did not fail before hooks');`;
  execFileSync(process.execPath, ['--input-type=module', '-e', retry, output], { cwd: root, windowsHide: true, stdio: 'pipe' });
  assert.equal(fs.readFileSync(output, 'utf8'), 'retained original evidence\n');
});

test('private path validation rejects a linked parent escaping the evidence tree', t => {
  const link = path.join(evidenceRoot, 'external-link');
  fs.symlinkSync(root, link, process.platform === 'win32' ? 'junction' : 'dir');
  t.after(() => fs.unlinkSync(link));
  const source = `process.env.CAPACITY_NETWORK_EVENTS_FILE=process.argv[1];const original=globalThis.fetch;
    let refused=false;try{await import(${JSON.stringify(observerUrl)});}catch{refused=true;}
    if(!refused||globalThis.fetch!==original)throw Error('linked escape was accepted');`;
  execFileSync(process.execPath, ['--input-type=module', '-e', source, path.join(link, 'must-not-create.jsonl')], { cwd: root, windowsHide: true, stdio: 'pipe' });
  assert.equal(fs.existsSync(path.join(root, 'must-not-create.jsonl')), false);
});

test('browser records only actual cached same-origin server trace and retains it on incomplete close exactly once', t => {
  const rows = observed(t, async () => {
    const context = new EventEmitter(); observeBrowserContext(context, {role:'owner'});
    const pending = request(); context.emit('request', pending);
    context.emit('response', {request:()=>pending,headers:()=>({'x-coliving-trace':'22222222-2222-4222-8222-222222222222',authorization:'Bearer private-token'})});
    context.emit('close'); context.emit('requestfinished', pending); context.emit('requestfailed', pending); await turn();
  });
  assert.equal(rows.length,1); assert.equal(rows[0].traceId,'22222222-2222-4222-8222-222222222222'); assert.equal(rows[0].status,0); assert.equal(rows[0].complete,false);
});

test('browser invalid/missing trace is null and identity service response headers are never read', t => {
  const rows = observed(t, async () => {
    const context = new EventEmitter(); observeBrowserContext(context);
    for(const value of [null,'private-token']){
      const req=request(), response={request:()=>req,status:()=>200,headers:()=>value?{'x-coliving-trace':value}:{},body:async()=>Buffer.from(JSON.stringify(validBody))}; req.response=async()=>response;
      context.emit('request',req); context.emit('response',response); context.emit('requestfinished',req);
    }
    let sdkHeadersRead=0;const sdk=request('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=private-key');context.emit('request',sdk);
    context.emit('response',{request:()=>sdk,headers:()=>{sdkHeadersRead++;return {};}});context.emit('requestfinished',sdk);
    await turn();if(sdkHeadersRead!==0)throw Error('SDK response headers were read');context.emit('close');
  });
  assert.equal(rows.length,3); assert.deepEqual(rows.slice(0,2).map(row=>row.traceId),[null,null]); assert.equal(Object.hasOwn(rows[2],'traceId'),false);
  assert.ok(rows.slice(0,2).every(row=>row.complete===false&&row.status===200&&row.bodyFailure==='BODY_TRACE'));
});

test('Node uses actual response Headers trace only and preserves it on nonzero-status incomplete body and exit flush', t => {
  const rows = observed(t, async () => {
    fakeFetch = async () => Response.json(validBody,{status:200,headers:{'x-coliving-trace':'33333333-3333-4333-8333-333333333333'}});
    await fetch(app+'/api/v3/startup',{headers:{Authorization:'Bearer private-token','X-Coliving-Trace':'11111111-1111-4111-8111-111111111111'}}); await turn();
    await fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=private-key'); await turn();
    fakeFetch = async () => ({status:200,headers:new Headers({'x-coliving-trace':'44444444-4444-4444-8444-444444444444'}),clone:()=>({arrayBuffer:async()=>{throw Error('private-body');}})});
    await fetch(app+'/api/v3/period'); await turn();
    fakeFetch = async () => ({status:200,headers:new Headers({'x-coliving-trace':'55555555-5555-4555-8555-555555555555'}),clone:()=>({arrayBuffer:()=>new Promise(()=>{})})});
    await fetch(app+'/api/v3/balances');
  });
  assert.equal(rows.length,4); assert.equal(rows[0].traceId,'33333333-3333-4333-8333-333333333333'); assert.equal(Object.hasOwn(rows[1],'traceId'),false);
  assert.deepEqual(rows.slice(2).map(row=>[row.traceId,row.status,row.complete]),[['44444444-4444-4444-8444-444444444444',200,false],['55555555-5555-4555-8555-555555555555',0,false]]);
});

function observedBody(t, scenario) {
  const output = path.join(evidenceRoot, 'unit-body-' + randomUUID() + '.jsonl');
  t.after(() => { if (fs.existsSync(output)) fs.unlinkSync(output); });
  const source = `import {EventEmitter} from 'node:events';
    const origin='https://coliving-calculator-v3-staging.yujinyang1998.workers.dev', url=origin+'/api/v3/session?private-query=private-value';
    const trace='33333333-3333-4333-8333-333333333333';
    const value={apiVersion:3,actor:'private-actor',environment:'staging',scope:'session',household:{id:'private-household',revision:1},members:[{id:'private-actor',role:'owner',active:true}],data:{}};
    let fakeFetch=async()=>Response.json(value,{headers:{'x-coliving-trace':trace}});globalThis.fetch=(...args)=>fakeFetch(...args);
    process.env.CAPACITY_NETWORK_EVENTS_FILE=process.argv[1];
    const {observeBrowserContext,drainNodeObserver,drainBrowserObservers}=await import(${JSON.stringify(pathToFileURL(path.join(root,'tools/verification/observe-development-traffic.js')).href)});
    const turn=()=>new Promise(resolve=>setImmediate(resolve));
    const request=(body=async()=>Buffer.from(JSON.stringify(value)),status=200)=>{const req={url:()=>url,method:()=> 'GET',headers:()=>({Authorization:'Bearer private-token'})}; const response={status:()=>status,request:()=>req,headers:()=>({'x-coliving-trace':trace}),body};req.response=async()=>response;return {req,response};};
    await(${scenario.toString()})();`;
  execFileSync(process.execPath, ['--input-type=module','-e',source,output], {cwd:root,windowsHide:true,stdio:'pipe'});
  const text=fs.readFileSync(output,'utf8');assert.doesNotMatch(text,/private-query|private-value|private-actor|private-household|private-token|private-body|private-error/);
  return text.trim().split(/\r?\n/).map(JSON.parse);
}

test('actual HTTP200 gets a trace-bound raw-byte and strictJSON proof; first and repeated stableGET differ', t => {
  const rows=observedBody(t,async()=>{
    for(let n=0;n<2;n++){const response=await fetch(url,{headers:{Authorization:'Bearer private-token'}});if(response.status!==200)throw Error('status replaced');await response.json();await drainNodeObserver();}
  });
  assert.equal(rows.length,2);assert.ok(rows.every(row=>row.complete&&row.status===200&&row.traceId==='33333333-3333-4333-8333-333333333333'));
  for(const {bodyProof:p}of rows){assert.equal(p.strictUtf8,true);assert.equal(p.jsonParsed,true);assert.equal(p.routeShapeValidated,true);assert.equal(p.actorShapeValidated,true);assert.equal(p.actorSource,'response-actor-record');assert.equal(p.bodyReadMode,'bounded-node-stream');assert.ok(p.bytes>100);assert.match(p.bodySha256,/^[a-f0-9]{64}$/);assert.match(p.projectionSha256,/^[a-f0-9]{64}$/);}
  assert.deepEqual(rows.map(row=>[row.bodyProof.stableBaseline,row.bodyProof.stableCompared,row.bodyProof.stableMatched]),[[true,false,null],[false,true,true]]);
});

test('malformed UTF8, invalidJSON and changed same-revision bodies keep actualHTTP200 but incomplete proof, without changing caller response', t => {
  const rows=observedBody(t,async()=>{
    await fetch(url);await drainNodeObserver();
    const bodies=[Buffer.from([0xc3,0x28]),Buffer.from('{"unfinished":'),Buffer.from(JSON.stringify({...value,data:{changed:true}}))];
    for(const body of bodies){const response=new Response(body,{status:200,headers:{'x-coliving-trace':trace}});fakeFetch=async()=>response;if(await fetch(url)!==response)throw Error('response identity changed');await drainNodeObserver();}
  });
  assert.equal(rows.length,4);assert.deepEqual(rows.map(row=>[row.status,row.complete]),[[200,true],[200,false],[200,false],[200,false]]);
  assert.deepEqual(rows.slice(1).map(row=>row.bodyFailure),['BODY_UTF8','BODY_JSON','BODY_SHAPE']);
  assert.ok(rows.slice(1).every(row=>row.failurePhase==='body-proof'&&!row.bodyProof));
});

test('background browser reads await fullbodyproof before existing close and record exactly once despite duplicate events', t => {
  const rows=observedBody(t,async()=>{
    const context=new EventEmitter(),observer=observeBrowserContext(context,{role:'owner'});let release;
    const body=new Promise(resolve=>{release=resolve});const {req,response}=request(()=>body);
    context.emit('request',req);context.emit('response',response);context.emit('requestfinished',req);context.emit('requestfinished',req);await turn();
    const before=await observer.drain(0);if(before.complete||before.pending!==1)throw Error('body not pending');
    release(Buffer.from(JSON.stringify(value)));const after=await drainBrowserObservers();if(!after.complete)throw Error('body did not drain');
    context.emit('close');context.emit('requestfailed',req);context.emit('requestfinished',req);await turn();
  });
  assert.equal(rows.length,1);assert.equal(rows[0].complete,true);assert.equal(rows[0].bodyProof.strictUtf8,true);assert.equal(rows[0].role,'owner');
});

test('browser premature close and failure during delayedbody cannot gain successful proof', t => {
  const rows=observedBody(t,async()=>{
    for(const close of [true,false]){
      const context=new EventEmitter(),observer=observeBrowserContext(context,{role:'owner'});let release;const body=new Promise(resolve=>{release=resolve});const {req,response}=request(()=>body);
      context.emit('request',req);context.emit('response',response);context.emit('requestfinished',req);await turn();
      if(close)context.emit('close');else context.emit('requestfailed',req);
      release(Buffer.from(JSON.stringify(value)));await observer.drain();context.emit('close');
    }
  });
  assert.equal(rows.length,2);assert.deepEqual(rows.map(row=>[row.status,row.complete]),[[0,false],[200,false]]);
});

test('browser drain waits requests before their finished event and keeps timeout pending honest', t => {
  const rows=observedBody(t,async()=>{
    const context=new EventEmitter(),observer=observeBrowserContext(context,{role:'owner'}),{req,response}=request();
    context.emit('request',req);context.emit('response',response);
    const pending=await observer.drain(0);if(pending.complete||pending.pending!==1)throw Error('unfinished request ignored');
    setTimeout(()=>context.emit('requestfinished',req),25);
    const completed=await observer.drain();if(!completed.complete||completed.pending!==0)throw Error('request not drained');
    context.emit('close');
  });
  assert.equal(rows.length,1);assert.equal(rows[0].status,200);assert.equal(rows[0].complete,true);assert.equal(rows[0].bodyProof.bodyReadMode,'playwright-complete-buffer-size-checked');
});

test('browser invalid body and unknown200routes block; non200 retains actual completion without success proof', t => {
  const rows=observedBody(t,async()=>{
    const context=new EventEmitter(),observer=observeBrowserContext(context,{role:'owner'});
    for(const [bytes,status]of [[Buffer.from([0xc3,0x28]),200],[Buffer.from('not json'),200],[Buffer.from('{}'),409]]){
      const {req,response}=request(async()=>bytes,status);context.emit('request',req);context.emit('response',response);context.emit('requestfinished',req);await observer.drain();
    }
    const {req,response}=request();req.url=()=>origin+'/api/private-body';context.emit('request',req);context.emit('response',response);context.emit('requestfinished',req);await observer.drain();context.emit('close');
  });
  assert.equal(rows.length,4);assert.deepEqual(rows.map(row=>[row.status,row.complete]),[[200,false],[200,false],[409,true],[200,false]]);
  assert.deepEqual(rows.filter(row=>row.status===200).map(row=>row.bodyFailure),['BODY_UTF8','BODY_JSON','BODY_SHAPE']);
  assert.ok(rows.every(row=>!row.bodyProof));
});
