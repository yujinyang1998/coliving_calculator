import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { channel } from 'node:diagnostics_channel';
import { installHostedDiagnostics, startHostedRequest, startHostedDiagnosticOperation, diagnosticSnapshot,
  setHostedDiagnosticRequestHandler, safeResponseMetadata, safeTransportError, estimateHostedDiagnosticEvents } from '../tools/verification/hosted-diagnostics.js';
import { fetchHosted, readHostedJson } from '../tools/verification/hosted-http.js';

function fixture(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(),'hosted-diagnostics-'));
  const file = join(root,'.private/events.jsonl');
  const diagnostics = installHostedDiagnostics({root,output:file,env:{},...options});
  t.after(() => { diagnostics.close(); rmSync(root,{recursive:true,force:true}); });
  return {root,file,diagnostics,events:() => readFileSync(file,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)};
}

test('request registration is awaited, nonce is separate from server trace, terminals are unique and evidence stays private', async t => {
  const f = fixture(t), metadata = []; let release;
  const restore = setHostedDiagnosticRequestHandler(async value => { metadata.push(value); await new Promise(done => {release=done;}); }); t.after(restore);
  const secret = 'private-secret-sentinel@example.invalid';
  const operation = startHostedDiagnosticOperation('owner-baseline-backup',{allowanceMs:30000});
  const span = operation.run(() => startHostedRequest({url:`https://coliving-calculator-v3-staging.yujinyang1998.workers.dev/api/backup?token=${secret}`,role:'owner',transport:'playwright-api'}));
  let ready = false; const waiting = span.ready().then(() => {ready=true;}); await Promise.resolve();
  assert.equal(ready,false); assert.deepEqual(metadata,[{id:span.id,target:'staging'}]); release(); await waiting;
  const headers = span.headers({Authorization:secret,'X-Coliving-Trace':'server-authority-unchanged'});
  assert.equal(headers.get('X-Coliving-Trace'),'server-authority-unchanged'); assert.equal(headers.get('X-Coliving-Diagnostic-ID'),span.id);
  const err=Object.assign(new Error(secret),{code:'ECONNRESET',cause:Object.assign(new Error(secret),{code:'EPIPE'})});
  span.event('response-headers',{status:200,headersObserved:true,secret,rawHeaders:headers,body:secret});
  span.finish({error:err,bodyComplete:false}); span.finish({error:err}); operation.finish(err);
  const summary = f.diagnostics.close(), text=readFileSync(f.file,'utf8');
  assert.equal(text.includes(secret),false); assert.equal(text.includes('server-authority-unchanged'),false);
  assert.equal(f.events().filter(row=>row.kind==='request' && ['end','failure'].includes(row.stage)).length,1);
  assert.equal(f.events().find(row=>row.kind==='request'&&row.stage==='start').operationId,f.events().find(row=>row.kind==='operation').id);
  assert.deepEqual(summary.counts,{events:f.events().length,requests:1,failedRequests:1}); assert.equal(summary.complete,true);
  if(process.platform!=='win32') assert.equal(statSync(f.file).mode&0o777,0o600);
});

test('metadata headers have a strict allowlist and never save arbitrary server timings or trace strings', () => {
  const meta=safeResponseMetadata(new Headers({'X-Coliving-Trace':'12345678-1234-4234-9234-123456789abc','CF-Ray':'123456789abcdef0-SIN','Server-Timing':'auth;dur=12.50;desc="inclusive", email;dur=9, d1;dur=1.2','Authorization':'secret'}));
  assert.deepEqual(meta,{serverTrace:'12345678-1234-4234-9234-123456789abc',cfRay:'123456789abcdef0-SIN',serverTiming:{auth:12.5,d1:1.2}});
  assert.deepEqual(safeResponseMetadata({'x-coliving-trace':'private-token','cf-ray':'private-ip'}),{});
});

test('hostile error getters and invented prefixed codes cannot escape the sanitizer',()=>{
  let reads=0;const value={get name(){return ++reads===1?'Error':'private-secret';},code:'HTTP_PRIVATE_SECRET',get cause(){throw Error('private-secret');}};
  assert.deepEqual(safeTransportError(value),{errorName:'Error',errorCode:'UNCLASSIFIED',causeCodes:[]});assert.equal(reads,1);
});

test('fetch spans distinguish headers, complete body and malformed JSON without changing fetch attempts', async t => {
  const f=fixture(t); let calls=0;
  const response=await fetchHosted(async (_url, options)=>{calls++; assert.ok(new Headers(options.headers).get('X-Coliving-Diagnostic-ID')); return new Response('{bad-json',{status:200});},'https://coliving-calculator-v3-staging.yujinyang1998.workers.dev/api/backup',{},1000);
  await assert.rejects(readHostedJson(response),{code:'INVALID_JSON_RESPONSE'});
  f.diagnostics.close(); assert.equal(calls,1);
  const records=f.events().filter(row=>row.kind==='request');
  assert.equal(records.find(row=>row.stage==='response-headers').headersObserved,true);
  assert.equal(records.find(row=>row.stage==='body-complete').bodyComplete,true);
  assert.equal(records.at(-1).errorCode,'INVALID_JSON_RESPONSE');
  assert.equal(records.at(-1).bodyComplete,true);
});

test('hung response body produces one terminal failure before bounded cancellation', async t => {
  const f=fixture(t);
  const response=await fetchHosted(async()=>new Response(new ReadableStream({start(controller){controller.enqueue(new TextEncoder().encode('{'));},cancel(){return new Promise(()=>{});}})),
    'https://coliving-calculator-v3-staging.yujinyang1998.workers.dev/api/backup',{},60);
  await assert.rejects(readHostedJson(response),{code:'HOSTED_OPERATION_TIMEOUT'});
  f.diagnostics.close(); assert.equal(f.events().filter(row=>row.kind==='request'&&row.stage==='failure').length,1);
});

test('a hung fetch records its terminal timeout before diagnostic finalization',async t=>{
  const f=fixture(t);
  await assert.rejects(fetchHosted(()=>new Promise(()=>{}),'https://coliving-calculator-v3-staging.yujinyang1998.workers.dev/api/backup',{},30),{code:'HOSTED_OPERATION_TIMEOUT'});
  const request=f.events().filter(row=>row.kind==='request'); assert.equal(request.at(-1).stage,'failure');
  assert.equal(request.at(-1).errorCode,'HOSTED_OPERATION_TIMEOUT');assert.equal(f.diagnostics.close().complete,true);
});

test('resource exhaustion explicitly fails diagnostics and frozen event estimates retain full performance workloads', t => {
  const failures=[],f=fixture(t,{maxEvents:1,onFailure:code=>failures.push(code)});
  assert.throws(()=>startHostedRequest({url:'https://coliving-calculator-v3-staging.yujinyang1998.workers.dev/api/backup'}),{code:'HOSTED_DIAGNOSTICS_LIMIT'});
  assert.deepEqual(failures,['HOSTED_DIAGNOSTICS_LIMIT']); assert.equal(diagnosticSnapshot().primaryFailure,'HOSTED_DIAGNOSTICS_LIMIT');
  assert.ok(estimateHostedDiagnosticEvents({workload:{http:946,firebase:52,backup:2,dom:946,browser:1}})<30000);
  assert.ok(estimateHostedDiagnosticEvents({workload:{http:30000}})>30000);
  assert.equal(estimateHostedDiagnosticEvents({workload:{http:1,firebase:1,backup:1}}),128+24+24+36);
});

async function localServer(t, handler) {
  const server = createServer(handler), sockets = new Set();
  server.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(async () => { for (const socket of sockets) socket.destroy(); await new Promise(done => server.close(done)); });
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

test('native fetch distinguishes resets before headers and during a body without extra attempts or consumers', async t => {
  for (const stage of ['before-headers','mid-body']) await t.test(stage, async t => {
    let attempts = 0;
    const secret = 'native-fetch-private-secret@example.invalid';
    const {origin} = await localServer(t, (request,response) => {
      attempts++;
      if (stage === 'before-headers') request.socket.destroy();
      else { response.writeHead(200, {'Content-Length':1000, 'X-Private':secret}); response.write('{"secret":"'+secret+'"'); setTimeout(() => response.destroy(), 10); }
    });
    const f = fixture(t, {origins:new Map([[origin,'staging']])});
    const attempt = async () => { const response = await fetchHosted(fetch,origin+'/api/backup?secret='+secret,{headers:{Authorization:secret}},1000); await readHostedJson(response); };
    await assert.rejects(attempt()); f.diagnostics.close();
    const transport = f.events().filter(row => row.kind === 'transport');
    assert.equal(attempts,1); assert.equal(transport.filter(row=>row.stage==='request-created').length,1);
    assert(transport.some(row=>row.stage==='headers-send-start')); assert(transport.some(row=>row.stage==='request-sent'));
    assert.equal(transport.some(row=>row.stage==='response-headers'),stage==='mid-body');
    assert(transport.some(row=>row.stage==='request-error')); assert.equal(transport.some(row=>row.stage==='body-complete'),false);
    assert.equal(f.events().filter(row=>row.kind==='request'&&row.stage==='failure').length,1);
    for (const row of f.events().filter(row=>row.kind==='transport-connection')) assert.equal(row.requestAssociation,'unknown');
    assert.doesNotMatch(readFileSync(f.file,'utf8'),/native-fetch-private|127\.0\.0\.1|Authorization|X-Private|secret=|"headers":/);
  });
});

test('native fetch proves socket reuse by identity and leaves normal response consumption unchanged', async t => {
  let attempts = 0;
  const {origin} = await localServer(t, (_request,response) => { attempts++; response.end('{"ok":true}'); });
  const f = fixture(t,{origins:new Map([[origin,'staging']])});
  for (let index=0;index<3;index++) {
    const response=await fetchHosted(fetch,origin+'/api/backup',{},1000);
    assert.deepEqual(await readHostedJson(response),{ok:true});
    await new Promise(done=>setImmediate(done));
  }
  f.diagnostics.close(); assert.equal(attempts,3);
  const rows=f.events().filter(row=>row.kind==='transport'&&row.stage==='socket-assigned');
  assert.equal(rows.length,3); assert(rows.some(row=>row.socketReused===true));
  for(const row of rows.filter(row=>row.socketReused===true)) assert(rows.some(prior=>prior.sequence<row.sequence&&prior.id!==row.id&&prior.connectionId===row.connectionId));
  assert.equal(f.events().filter(row=>row.kind==='transport'&&row.stage==='body-complete').length,3);
  assert.equal(f.events().filter(row=>row.kind==='request'&&row.stage==='end').length,3);
});

test('native connect failures remain unassociated connection evidence before request sending', async t => {
  const server=createServer(); await new Promise(done=>server.listen(0,'127.0.0.1',done));
  const origin=`http://127.0.0.1:${server.address().port}`; await new Promise(done=>server.close(done));
  const f=fixture(t,{origins:new Map([[origin,'staging']])});
  await assert.rejects(fetchHosted(fetch,origin+'/api/backup',{},1000)); f.diagnostics.close();
  const events=f.events();
  assert(events.some(row=>row.kind==='transport-connection'&&row.stage==='connection-error'&&row.errorCode==='ECONNREFUSED'&&row.requestAssociation==='unknown'));
  assert.equal(events.some(row=>row.kind==='transport'&&row.stage==='request-sent'),false);
  assert.equal(events.filter(row=>row.kind==='transport'&&row.stage==='request-created').length,1);
});

test('scoped Cloudflare control observations redact raw channels and detach from all publications', t => {
  const f=fixture(t), secret='undici-private-sentinel@example.invalid';
  const operation=startHostedDiagnosticOperation('cloud-tail-create'), request={origin:'https://api.cloudflare.com',
    path:'/client/v4/accounts/'+secret+'/workers/scripts/'+secret+'/tails?secret='+secret,method:'POST',headers:['Authorization',secret]};
  const connection={getProtocol:()=> 'TLSv1.3'}, emit=(name,value)=>channel('undici:'+name).publish(value);
  operation.run(()=>{
    emit('request:create',{request});
    emit('client:beforeConnect',{connectParams:{host:secret,servername:secret}});
    emit('client:connected',{socket:connection,connectParams:{host:secret}});
    emit('client:sendHeaders',{request,socket:connection,headers:secret});
    emit('request:bodySent',{request}); emit('request:headers',{request,response:{statusCode:403,headers:[secret]}});
    emit('request:error',{request,error:Object.assign(Error(secret),{stack:secret,code:'ECONNRESET',cause:Object.assign(Error(secret),{code:secret})})});
  }); operation.finish();
  const rows=f.events().filter(row=>row.kind==='transport');
  assert(rows.length>=5); assert(rows.every(row=>row.target==='cloudflare-control'&&row.route==='/workers/tails'&&row.operationId===operationId(f.events())));
  assert.equal(rows.find(row=>row.stage==='request-error').errorCode,'ECONNRESET');
  const before=f.events().length; f.diagnostics.close();
  operation.run(()=>{emit('request:create',{request});emit('client:connected',{socket:connection});emit('request:error',{request,error:Error(secret)});});
  assert.equal(f.events().length,before); assert.doesNotMatch(readFileSync(f.file,'utf8'),/undici-private|Authorization|secret=|cloudflare\.com|accounts\/|scripts\//);
  function operationId(events){return events.find(row=>row.kind==='operation').id;}
});

test('native observations keep first-use reuse unknown and never leak subscriber write failures', t => {
  const f=fixture(t), operation=startHostedDiagnosticOperation('cloud-tail-create');
  const request={origin:'https://api.cloudflare.com',path:'/client/v4/accounts/private/workers/scripts/private/tails',method:'POST',headers:[]};
  const socket={}, publish=(name,value)=>channel('undici:'+name).publish(value);
  operation.run(()=>{
    publish('client:connected',{socket});
    publish('client:sendHeaders',{request:{},socket,headers:'private-untracked'});
    publish('request:create',{request}); publish('client:sendHeaders',{request,socket});
    publish('client:sendHeaders',{request,socket});
  }); operation.finish();
  assert(f.events().filter(row=>row.stage==='socket-assigned').every(row=>row.socketReused===null));
  f.diagnostics.close();
  const failures=[],limited=fixture(t,{maxEvents:2,onFailure:code=>failures.push(code)}), constrained=startHostedDiagnosticOperation('cloud-tail-create');
  assert.doesNotThrow(()=>constrained.run(()=>publish('request:create',{request})));
  assert.deepEqual(failures,['HOSTED_DIAGNOSTICS_LIMIT']); assert.equal(limited.diagnostics.snapshot().primaryFailure,'HOSTED_DIAGNOSTICS_LIMIT');
  constrained.finish(); limited.diagnostics.close();
});

test('CONNECT observations retain only exact pinned authorities and do not register logical requests', t => {
  const f=fixture(t), operation=startHostedDiagnosticOperation('proxy-fixture'), secret='connect-private-sentinel';
  const publish=(name,value)=>channel('undici:'+name).publish(value);
  const accepted=[];
  operation.run(()=>{
    for(const [authority,target] of [
      ['coliving-calculator-v3-staging.yujinyang1998.workers.dev:443','staging'],
      ['coliving-calculator.yujinyang1998.workers.dev:443','production'],['api.cloudflare.com:443','cloudflare-control'],
    ]) {
      const request={method:'CONNECT',path:authority,origin:'http://'+secret+'.invalid',headers:['Proxy-Authorization',secret]};
      accepted.push({request,target});publish('request:create',{request});
      publish('request:headers',{request,response:{statusCode:200,headers:[secret]}});
      publish('request:error',{request,error:Object.assign(Error(secret),{code:'ECONNRESET',stack:secret})});
    }
    for(const path of [secret+':443',secret+'@api.cloudflare.com:443','api.cloudflare.com:443?'+secret,'api.cloudflare.com:443/'+secret,'api.cloudflare.com:8443'])
      publish('request:create',{request:{method:'CONNECT',path,origin:'http://'+secret+'.invalid',headers:[secret]}});
  });operation.finish();
  const events=f.events().filter(row=>row.kind==='transport');
  assert.equal(events.length,9);assert.equal(new Set(events.map(row=>row.id)).size,3);
  assert(events.every(row=>row.method==='CONNECT'&&row.route==='/proxy/connect'&&row.requestAssociation==='unknown'));
  assert.deepEqual(events.filter(row=>row.stage==='request-created').map(row=>row.target),accepted.map(row=>row.target));
  const summary=f.diagnostics.close();assert.equal(summary.counts.requests,0);assert.equal(summary.counts.failedRequests,0);
  const before=f.events().length;operation.run(()=>{for(const {request} of accepted)publish('request:error',{request,error:Error(secret)});});
  assert.equal(f.events().length,before);assert.doesNotMatch(readFileSync(f.file,'utf8'),/connect-private|Proxy-Authorization|\.workers\.dev|cloudflare\.com|"headers":/);
});

test('real native CONNECT observations distinguish denial, pre-response reset and post-200 TLS reset', {timeout:10000}, async t=>{
  for(const mode of ['denied','before-200','after-200']) await t.test(mode,async t=>{
    const root=mkdtempSync(join(tmpdir(),'connect-milestones-')),sockets=new Set();
    t.after(()=>rmSync(root,{recursive:true,force:true}));
    let attempts=0;
    const proxy=createServer();proxy.on('connection',socket=>{sockets.add(socket);socket.on('error',()=>{});socket.once('close',()=>sockets.delete(socket));});
    proxy.on('connect',(_request,socket)=>{
      attempts++;
      if(mode==='denied')socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
      else if(mode==='before-200')socket.resetAndDestroy();
      else {socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');socket.once('data',()=>socket.destroy());}
    });
    await new Promise(done=>proxy.listen(0,'127.0.0.1',done));
    t.after(async()=>{for(const socket of sockets)socket.destroy();await new Promise(done=>proxy.close(done));});
    const file=join(root,'client.mjs');
    writeFileSync(file,`import {installHostedDiagnostics} from ${JSON.stringify(new URL('../tools/verification/hosted-diagnostics.js',import.meta.url).href)};
import {fetchHosted} from ${JSON.stringify(new URL('../tools/verification/hosted-http.js',import.meta.url).href)};
const diagnostics=installHostedDiagnostics({root:process.cwd(),output:'.private/events.jsonl'});
try{await fetchHosted(fetch,'https://coliving-calculator-v3-staging.yujinyang1998.workers.dev/api/v3/session',{},1000)}catch{}
process.stdout.write(JSON.stringify(diagnostics.close().counts));`);
    const proxyUrl='http://127.0.0.1:'+proxy.address().port;
    const env={...process.env,NODE_USE_ENV_PROXY:'1',HTTP_PROXY:proxyUrl,HTTPS_PROXY:proxyUrl,http_proxy:proxyUrl,https_proxy:proxyUrl,NO_PROXY:'',no_proxy:''};
    const processChild=spawn(process.execPath,[file],{cwd:root,env,stdio:['ignore','pipe','pipe']});let stdout='',stderr='';
    const timeout=setTimeout(()=>processChild.kill(),2000);t.after(()=>{clearTimeout(timeout);if(processChild.exitCode===null)processChild.kill();});
    processChild.stdout.on('data',value=>stdout+=value);processChild.stderr.on('data',value=>stderr+=value);
    const result=await new Promise((done,reject)=>{processChild.once('error',reject);processChild.once('close',(code,signal)=>done({code,signal}));});
    assert.deepEqual(result,{code:0,signal:null});assert.equal(stderr,'');assert.equal(attempts,1);
    const events=readFileSync(join(root,'.private/events.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
    const tunnel=events.filter(row=>row.kind==='transport'&&row.method==='CONNECT');
    assert.equal(tunnel.filter(row=>row.stage==='request-created').length,1);assert.equal(new Set(tunnel.map(row=>row.id)).size,1);
    assert(tunnel.some(row=>row.stage==='headers-send-start'));assert(tunnel.every(row=>row.route==='/proxy/connect'&&row.target==='staging'&&row.requestAssociation==='unknown'));
    const response=tunnel.find(row=>row.stage==='response-headers');
    assert.equal(response?.status,mode==='denied'?403:mode==='after-200'?200:undefined);
    if(mode==='before-200')assert(tunnel.some(row=>row.stage==='request-error'));
    if(mode==='after-200') {
      const failure=events.find(row=>row.kind==='request'&&row.stage==='failure');
      assert(failure&&failure.sequence>response.sequence);assert.notEqual(failure.id,tunnel[0].id);
    }
    const counts=JSON.parse(stdout);assert.equal(counts.requests,1);assert.equal(counts.failedRequests,1);
    assert.doesNotMatch(JSON.stringify(events),/127\.0\.0\.1|\.workers\.dev|"headers":|Proxy-Authorization/);
  });
});
