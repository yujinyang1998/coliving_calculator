import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { createServer as createTlsServer, connect as connectTls } from 'node:tls';
import { createServer as createTcpServer } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { hostedTlsPlan, parseHostedTlsArguments, runHostedTlsCheck } from '../tools/verification/hosted-tls-check.js';

function fixture(t, target = 'all', profile = 'default') {
  const root = mkdtempSync(join(tmpdir(), 'tls-check-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const f = { root, sockets: [], tlsOptions: [], tcpOptions: [], lookups: [], secret: 'private-tls-sentinel' };
  f.options = { target, profile, output: '.private/result.json' };
  f.saved = () => JSON.parse(readFileSync(join(root, f.options.output), 'utf8'));
  class Socket extends EventEmitter {
    bytesRead = 64; bytesWritten = 512;
    getProtocol() { return 'TLSv1.3'; }
    getEphemeralKeyInfo() { return { name: f.groupName || 'X25519', privateValue: f.secret }; }
    destroy() { f.beforeDestroy?.(); this.destroyed = true; if (!f.ignoreClose) queueMicrotask(() => this.emit('close')); }
  }
  f.dependencies = { root, env: {}, log() {}, operationMs: 100, closeMs: 25, cleanupMs: 25,
    readTarget: () => ({ origin: 'https://' + f.secret + '.invalid' }),
    async lookup(host, options) {
      f.lookups.push(host); assert.deepEqual(options, { all: true });
      return [{ address: '198.18.9.9', family: 4 }, { address: '2001:db8::9999', family: 6 }];
    },
    connectTcp(options) {
      f.tcpOptions.push(options); const socket = new Socket(); f.sockets.push(socket);
      if (!f.hangTcp) queueMicrotask(() => { socket.emit('lookup', null, 'private-address', 4); socket.emit('connect'); });
      return socket;
    },
    connectTls(options) {
      f.tlsOptions.push(options); const socket = new Socket(); f.sockets.push(socket);
      const destroy=socket.destroy.bind(socket);socket.destroy=()=>{options.socket.destroy();destroy();};
      queueMicrotask(() => f.tlsError ? socket.emit('error', f.tlsError) : socket.emit('secureConnect'));
      return socket;
    },
  };
  f.run = () => runHostedTlsCheck(f.options, f.dependencies);
  return f;
}

test('TLS diagnostic arguments and frozen budget retain every target without adding HTTP traffic', () => {
  assert.deepEqual(parseHostedTlsArguments([]), { target: 'all', profile: 'default' });
  assert.deepEqual(parseHostedTlsArguments(['--profile','classical','--target','control']), { target: 'control', profile: 'classical' });
  assert.deepEqual(parseHostedTlsArguments(['--profile','compact']), { target: 'all', profile: 'compact' });
  assert.deepEqual(parseHostedTlsArguments(['--profile','without-hybrid']), { target: 'all', profile: 'without-hybrid' });
  for (const args of [['--target','unknown'],['--profile','unsafe'],['--profile'],['--target','all','--target','staging']]) assert.throws(() => parseHostedTlsArguments(args));
  const plan = hostedTlsPlan('all','default');
  assert.deepEqual(plan.targets,['staging','production','control']); assert.deepEqual(plan.workload,{ http: 6 });
  assert.equal(plan.workMs,3*6*750); assert.equal(plan.cleanupMs,15000);
});

test('TLS profiles differ only in groups, with verification and standard host lookup retained', async t => {
  for (const profile of ['default','classical','compact','without-hybrid']) await t.test(profile, async t => {
    const f=fixture(t,'all',profile), result=await f.run();
    assert.equal(result.exitCode,0); assert.equal(result.report.cleanup.complete,true);
    assert.equal(f.tcpOptions.length,3); assert.equal(f.tlsOptions.length,3); assert.equal(f.lookups.length,3);
    for (const options of f.tlsOptions) {
      assert.equal(options.rejectUnauthorized,true); assert.deepEqual(options.ALPNProtocols,['http/1.1']);
      assert.equal(options.ecdhCurve,profile==='classical'?'X25519:P-256:P-384':profile==='compact'?'?X25519MLKEM768:DEFAULT':profile==='without-hybrid'?'DEFAULT:-X25519MLKEM768':undefined);
      assert.equal(options.minVersion,undefined); assert.equal(options.maxVersion,undefined);
      assert.deepEqual(Object.keys(options).sort(),['socket','servername','rejectUnauthorized','ALPNProtocols',...(profile!=='default'?['ecdhCurve']:[])].sort());
    }
    for(const row of result.report.targets) {
      assert.equal(row.status,'passed'); assert.equal(row.tlsProtocol,'TLSv1.3');
      assert.equal(row.negotiatedGroup,'X25519');
      assert.deepEqual(row.dns,{count:2,ipv4:1,ipv6:1,fakeIpPresent:true});
      assert.deepEqual(row.events.map(item=>item.stage),['tcp-start','dns-resolved','tcp-connected','tls-start','tls-established']);
    }
    assert(f.sockets.every(socket=>socket.destroyed));
    assert.doesNotMatch(JSON.stringify(result.report),/private-tls|198\.18|2001:db8|https:|\.invalid/);
    if(process.platform!=='win32') assert.equal(statSync(join(f.root,f.options.output)).mode&0o777,0o600);
    await assert.rejects(f.run(),{code:'EEXIST'});
  });
});

// Consume only loopback test traffic. Retain numeric extension metadata, never
// the ClientHello, names, random values or other payload bytes.
async function helloMetadata(ecdhCurve) {
  const result=Promise.withResolvers(), peers=new Set(); let timer;
  const server=createTcpServer(socket=>{
    peers.add(socket);socket.on('error',()=>{});socket.once('close',()=>peers.delete(socket));
    let data=Buffer.alloc(0);
    socket.on('data',chunk=>{
      data=Buffer.concat([data,chunk]);if(data.length<5||data.length<5+data.readUInt16BE(3))return;
      try {
        assert.equal(data[0],22);assert.equal(data[5],1);
        let cursor=5+4+2+32;cursor+=1+data[cursor];cursor+=2+data.readUInt16BE(cursor);cursor+=1+data[cursor];
        const end=cursor+2+data.readUInt16BE(cursor), groups=[], shares=[];cursor+=2;
        while(cursor+4<=end) {
          const type=data.readUInt16BE(cursor),length=data.readUInt16BE(cursor+2);cursor+=4;
          if(type===10)for(let index=cursor+2;index<cursor+length;index+=2)groups.push(data.readUInt16BE(index));
          if(type===51)for(let index=cursor+2;index+4<=cursor+length;) {
            const bytes=data.readUInt16BE(index+2);shares.push({group:data.readUInt16BE(index),bytes});index+=4+bytes;
          }
          cursor+=length;
        }
        result.resolve({groups,shares});
      } catch(error) {result.reject(error);}
      socket.destroy();
    });
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  let client,closed;
  try {
    timer=setTimeout(()=>result.reject(Error('Local ClientHello deadline.')),1000);
    client=connectTls({host:'127.0.0.1',port:server.address().port,servername:'localhost',
      ALPNProtocols:['http/1.1'],rejectUnauthorized:true,ecdhCurve});
    client.on('error',()=>{});closed=new Promise(done=>client.once('close',done));
    return await result.promise;
  } finally {
    clearTimeout(timer);client?.destroy();if(closed)await closed;
    for(const peer of peers)peer.destroy();await new Promise(done=>server.close(done));
  }
}

test('without-hybrid removes only group 4588 from compact while retaining the same predicted key share', async t=>{
  const hellos={};
  for(const profile of ['compact','without-hybrid']) {
    const f=fixture(t,'staging',profile);assert.equal((await f.run()).exitCode,0);
    hellos[profile]=await helloMetadata(f.tlsOptions[0].ecdhCurve);
  }
  assert(hellos.compact.groups.includes(4588));
  assert.deepEqual(hellos['without-hybrid'].groups,hellos.compact.groups.filter(group=>group!==4588));
  assert.deepEqual(hellos['without-hybrid'].shares,hellos.compact.shares);
  assert.deepEqual(hellos['without-hybrid'].shares,[{group:29,bytes:32}]);
});

test('negotiated group uses an exact allowlist and unknown names never enter the report', async t => {
  const f=fixture(t,'staging','compact');f.groupName=f.secret;
  const result=await f.run();assert.equal(result.exitCode,0);assert.equal(result.report.targets[0].negotiatedGroup,null);
  assert.doesNotMatch(JSON.stringify(result.report),/private-tls/);
});

test('first TLS failure is persisted before cleanup, stops remaining connections and redacts all error content', async t => {
  const f=fixture(t); f.tlsError=Object.assign(new Error(f.secret),{code:'ECONNRESET',stack:f.secret,cause:Object.assign(Error(f.secret),{code:f.secret})});
  const original=f.dependencies.connectTls;
  f.dependencies.connectTls=options=>{
    const socket=original(options),emit=socket.emit.bind(socket);
    socket.emit=(name,...args)=>{
      const result=emit(name,...args);
      if(name==='error') {
        assert.equal(f.saved().primaryFailure.errorCode,'ECONNRESET','persist inside callback before promise rejection is handled');
        emit('secureConnect'); assert.equal(f.saved().targets[0].phase,'tls-start','late success cannot change the failed phase');
      }
      return result;
    };
    return socket;
  };
  f.beforeDestroy=()=>{const saved=f.saved();assert.equal(saved.status,'failed');assert.equal(saved.primaryFailure.errorCode,'ECONNRESET');};
  const result=await f.run();
  assert.equal(result.exitCode,1); assert.equal(f.tcpOptions.length,1); assert.equal(f.tlsOptions.length,1);
  assert.equal(result.report.targets[0].failure.phase,'tls-start'); assert.equal(result.report.targets[1].status,'discovered');
  assert.equal(result.report.cleanup.complete,true); assert(f.sockets.every(socket=>socket.destroyed));
  assert.doesNotMatch(JSON.stringify(result.report),/private-tls|198\.18|2001:db8|https:|\.invalid|stack|message/);
});

test('hung TCP establishment times out once and still closes its owned socket', async t => {
  const f=fixture(t,'staging');f.hangTcp=true;f.dependencies.operationMs=20;
  const result=await f.run();
  assert.equal(result.exitCode,1);assert.equal(result.report.primaryFailure.code,'HOSTED_OPERATION_TIMEOUT');
  assert.equal(f.tcpOptions.length,1);assert.equal(f.tlsOptions.length,0);assert.equal(result.report.cleanup.complete,true);
  assert(f.sockets.every(socket=>socket.destroyed));
});

test('ignored socket close is bounded and cleanup cannot erase the first failure', async t => {
  const f=fixture(t,'staging');f.ignoreClose=true;f.tlsError=Object.assign(Error(f.secret),{code:'ECONNRESET'});
  const result=await f.run();
  assert.equal(result.exitCode,1);assert.equal(result.report.cleanup.complete,false);
  assert.equal(result.report.primaryFailure.errorCode,'ECONNRESET');assert.equal(result.report.targets[0].failure.phase,'tls-start');
  assert.equal(f.tcpOptions.length,1);assert(f.sockets.every(socket=>socket.destroyed));
});

test('real trusted local TLS closes one transferred transport owner without crashing its isolated client', { timeout: 10000 }, async t => {
  try { execFileSync('openssl',['version'],{stdio:'ignore'}); }
  catch { t.skip('OpenSSL command unavailable for the ephemeral local TLS fixture.'); return; }
  const root=mkdtempSync(join(tmpdir(),'tls-close-real-')), key=join(root,'key.pem'), cert=join(root,'cert.pem');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const config=join(root,'openssl.cnf');
  writeFileSync(config,'[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=DNS:localhost,DNS:api.cloudflare.com\nbasicConstraints=critical,CA:TRUE\n');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-config',config,'-keyout',key,'-out',cert],{stdio:'ignore'});
  const peers=new Set(), server=createTlsServer({key:readFileSync(key),cert:readFileSync(cert),minVersion:'TLSv1.3'},socket=>{
    peers.add(socket);socket.on('error',()=>{});socket.once('close',()=>peers.delete(socket));
    // Exercise incoming records during shutdown, as a real TLS peer may do.
    socket.write(Buffer.alloc(65536));
  });
  server.on('tlsClientError',()=>{});await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(async()=>{for(const socket of peers)socket.destroy();await new Promise(done=>server.close(done));});
  const file=join(root,'client.mjs');
  writeFileSync(file,`import {readFileSync} from 'node:fs';import {connect as tcp} from 'node:net';import {connect as tls} from 'node:tls';
import {runHostedTlsCheck} from ${JSON.stringify(new URL('../tools/verification/hosted-tls-check.js',import.meta.url).href)};
for(const profile of ['default','without-hybrid']) {
const result=await runHostedTlsCheck({target:'all',profile,output:'.private/'+profile+'.json'}, {root:process.cwd(),log(){},readTarget:()=>({origin:'https://localhost'}),lookup:async()=>[{address:'127.0.0.1',family:4}],connectTcp:()=>tcp({host:'127.0.0.1',port:${server.address().port}}),connectTls:options=>tls({...options,ca:readFileSync(${JSON.stringify(cert)})})});
if(result.exitCode){process.exitCode=result.exitCode;break;}
}`);
  const child=spawn(process.execPath,[file],{cwd:root,env:process.env,stdio:'ignore'});
  const result=await new Promise((done,reject)=>{child.once('error',reject);child.once('close',(code,signal)=>done({code,signal}));});
  assert.deepEqual(result,{code:0,signal:null});
  for(const profile of ['default','without-hybrid']) {
    const saved=JSON.parse(readFileSync(join(root,'.private/'+profile+'.json'),'utf8'));
    assert.equal(saved.status,'passed');assert.equal(saved.targets.length,3);assert.equal(saved.cleanup.complete,true);
    assert(saved.targets.every(row=>row.status==='passed'&&row.tlsProtocol==='TLSv1.3'));
  }
});
