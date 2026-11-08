import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { acquireHostedPowerGuard, boundedHostedOperation, hostedCleanup, hostedProcessCensus, parseLinuxProcessStat, runSupervisedChild, sameHostedProcess } from '../tools/verification/hosted-runtime.js';
import { setHostedDiagnosticRequestHandler } from '../tools/verification/hosted-diagnostics.js';

const runtime = new URL('../tools/verification/hosted-runtime.js', import.meta.url).href;
const diagnosticsModule = new URL('../tools/verification/hosted-diagnostics.js', import.meta.url).href;
function fixture(t, source) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hosted-runtime-')));
  mkdirSync(join(root, '.private'));
  const file = join(root, 'worker.mjs'); writeFileSync(file, source);
  const output = join(root, '.private/process.log');
  const controller = new AbortController(), runs = new Set();
  t.after(async () => {
    controller.abort();
    await Promise.race([Promise.allSettled([...runs]), pause(2000, undefined, { ref: false })]);
    // A failed assertion must not leave its owned fixture processes behind.
    const report = read(output + '.supervision.json');
    let rows = []; try { rows = hostedProcessCensus(); } catch {}
    const owned = new Map();
    for (const identity of [report?.worker, ...(report?.ownedProcesses || [])].filter(Boolean)) {
      const row = rows.find(item => item.pid === identity.pid && item.birth === identity.birth
        && (identity.identitySource === 'linux-proc' ? item.identitySource === 'linux-proc'
          : createHash('sha256').update(item.executable).digest('hex') === identity.identitySha256));
      if (row) owned.set(row.pid, row);
    }
    let changed = true;
    while (changed) { changed = false; for (const row of rows) if (owned.has(row.ppid) && !owned.has(row.pid)) { owned.set(row.pid, row); changed = true; } }
    for (const row of [...owned.values()].reverse()) if (!row.state?.includes('Z')) try { process.kill(row.pid, 'SIGKILL'); } catch {}
    rmSync(root, { recursive: true, force: true });
  });
  return { root, file, output, sidecar: output + '.supervision.json',
    run: (signal, options = {}) => {
      const task = runSupervisedChild({ root, env: { ...process.env } }, [file], output, signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
        { acquirePower: async () => ({ onLost() {}, async close() {} }), heartbeatMs: 30, pollMs: 20, cleanupMs: 180, log() {}, ...options });
      runs.add(task); return task;
    } };
}
const worker = body => `import {superviseHostedCli,freezeHostedWorkload,hostedCheckpoint,boundedHostedOperation,registerHostedProcess,runSupervisedChild,hostedRuntime} from ${JSON.stringify(runtime)};
const result=await superviseHostedCli({name:'synthetic',root:process.cwd()},async()=>{${body}});
process.exitCode=result?.exitCode||0;`;
async function until(predicate, milliseconds = 2000) {
  const deadline = Date.now() + milliseconds;
  while (Date.now() < deadline) { if (predicate()) return; await pause(10); }
  assert.fail('Expected bounded synthetic condition did not occur');
}
function read(path) { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } }

test('Linux creation identity survives a legitimate executable or process-name change', () => {
  const registered = { identitySource: 'linux-proc', pid: 47, ppid: 12, birth: '11111111-1111-4111-8111-111111111111:1844674407370955', state: 'S', executable: '/usr/bin/node' };
  assert.equal(sameHostedProcess({ ...registered, executable: 'MainThread' }, registered), true);
  assert.equal(sameHostedProcess({ ...registered, executable: '/usr/bin/other-program' }, registered), true);
  assert.equal(sameHostedProcess({ ...registered, birth: '11111111-1111-4111-8111-111111111111:1844674407370956' }, registered), false);
  assert.equal(sameHostedProcess({ ...registered, birth: '22222222-2222-4222-8222-222222222222:1844674407370955' }, registered), false);
  assert.equal(sameHostedProcess({ ...registered, state: 'Z' }, registered), false);
  assert.equal(sameHostedProcess({ ...registered, identitySource: 'different-source' }, registered), false);
});

const bootId = '11111111-1111-4111-8111-111111111111';
const linuxStat = '47 (fixture ) with spaces) S 12 47 47 0 -1 4194304 9 0 0 0 1 2 0 0 20 0 1 0 18446744073709551615 4096 2';
test('Linux stat parsing handles closing parentheses and retains kernel start ticks exactly', () => {
  const row = parseLinuxProcessStat(linuxStat, bootId, '/usr/bin/node');
  assert.equal(row.pid, 47); assert.equal(row.ppid, 12); assert.equal(row.comm, 'fixture ) with spaces');
  assert.equal(row.startTicks, '18446744073709551615'); assert.equal(row.birth, bootId + ':18446744073709551615');
  assert.equal(row.identitySource, 'linux-proc');
  const renamed = parseLinuxProcessStat(linuxStat.replace('(fixture ) with spaces)', '(MainThread)'), bootId, '/usr/bin/another-executable');
  assert.equal(sameHostedProcess(renamed, row), true);
  for (const invalid of ['47 (bad) S 12', linuxStat.replace(' S 12 ', ' S bad '), linuxStat.replace('18446744073709551615', 'not-ticks')]) {
    assert.throws(() => parseLinuxProcessStat(invalid, bootId), { code: 'LINUX_PROCESS_STAT_INVALID' });
  }
});

test('a simulated Linux proc census skips exit races without requiring an executable link', async t => {
  const f = fixture(t, ''), procRoot = join(f.root, 'proc');
  mkdirSync(join(procRoot, 'sys/kernel/random'), { recursive: true }); writeFileSync(join(procRoot, 'sys/kernel/random/boot_id'), bootId);
  mkdirSync(join(procRoot, '47')); mkdirSync(join(procRoot, '48')); // 48 exits before its stat can be read.
  writeFileSync(join(procRoot, '47/stat'), linuxStat);
  const [before] = hostedProcessCensus('linux', 2000, { procRoot });
  assert.equal(before.pid, 47); assert.equal(before.executable, 'fixture ) with spaces');
  writeFileSync(join(procRoot, '47/stat'), linuxStat.replace('(fixture ) with spaces)', '(MainThread)'));
  const [after] = hostedProcessCensus('linux', 2000, { procRoot });
  assert.equal(sameHostedProcess(after, before), true);
  writeFileSync(join(procRoot, '47/stat'), linuxStat.replace(') S ', ') Z '));
  assert.equal(sameHostedProcess(hostedProcessCensus('linux', 2000, { procRoot })[0], before), false);
  writeFileSync(join(procRoot, 'sys/kernel/random/boot_id'), 'invalid');
  assert.throws(() => hostedProcessCensus('linux', 2000, { procRoot }), { code: 'LINUX_BOOT_ID_INVALID' });
});

test('supervisor cleanup follows stable Linux birth identity after a controlled name change', { timeout: 5000 }, async t => {
  const sentinel = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
  t.after(() => sentinel.kill('SIGKILL'));
  const f = fixture(t, "process.on('SIGTERM',()=>{});setInterval(()=>{},1000);");
  const creations = new Map(), originals = new Map(); let sequence = 0, calls = 0, managed;
  const census = () => {
    const renamed = calls++ > 0;
    return hostedProcessCensus().map(row => {
      const key = `${row.pid}:${row.birth}`;
      if (!creations.has(key)) { creations.set(key, String(++sequence)); originals.set(row.pid, row); }
      return { ...row, identitySource: 'linux-proc', birth: `${bootId}:${creations.get(key)}`, executable: renamed ? 'MainThread' : row.executable };
    });
  };
  t.after(() => {
    const original = managed;
    if (original && hostedProcessCensus().some(row => row.pid === original.pid && row.birth === original.birth)) try { process.kill(original.pid, 'SIGKILL'); } catch {}
  });
  const result = await f.run(undefined, { census, discoveryMs: 180, cleanupMs: 700 });
  managed = originals.get(read(f.sidecar)?.worker?.pid);
  assert.ok(calls > 1);
  assert.equal(result.reason, 'HOSTED_DISCOVERY_DEADLINE');
  assert.equal(result.evidenceFinalized, true); assert.doesNotThrow(() => process.kill(sentinel.pid, 0));
  const pid = read(f.sidecar).worker.pid;
  await until(() => !hostedProcessCensus().some(row => row.pid === pid && !row.state?.includes('Z')));
});

test('a real Linux owned exec transition cannot evade cleanup or kill an unrelated sentinel', { skip: process.platform !== 'linux', timeout: 10000 }, async t => {
  const sentinel = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
  t.after(() => sentinel.kill('SIGKILL'));
  const f = fixture(t, worker(`const {spawn}=await import('node:child_process');const {writeFileSync}=await import('node:fs');
const child=spawn('/bin/sh',['-c',"trap '' TERM; while [ ! -f exec-now ]; do /bin/sleep 0.01; done; exec /bin/sleep 30"],{detached:true,stdio:'ignore'});
registerHostedProcess(child);writeFileSync('.private/exec-child.json',JSON.stringify({pid:child.pid}));
await boundedHostedOperation(async()=>{while(hostedRuntime().registrations.size)await new Promise(resolve=>setTimeout(resolve,10));},{timeoutMs:2000,name:'exec-registration'});
hostedCheckpoint('exec-ready',{completed:0,total:1});await new Promise(()=>{});`));
  const controller = new AbortController(); let settled = false, earlyResult;
  const task = f.run(controller.signal, { discoveryMs: 5000, cleanupMs: 1000 });
  task.then(result => { settled = true; earlyResult = result; }, error => { settled = true; earlyResult = { reason: error.code || 'FIXTURE_FAILED' }; });
  const waitFor = (predicate, phase) => until(() => {
    assert.equal(settled, false, `${phase}: worker exited early (${earlyResult?.reason || 'unknown'})`);
    assert.equal(read(f.sidecar)?.failure, undefined, `${phase}: supervisor failure (${read(f.sidecar)?.failure?.code || 'none'})`);
    return predicate();
  }, 2000);
  await waitFor(() => read(f.sidecar)?.phase === 'exec-ready', 'owned-registration');
  const workerIdentity = read(f.sidecar).worker, identity = read(join(f.root, '.private/exec-child.json'));
  const before = hostedProcessCensus().find(row => row.pid === identity.pid);
  assert.equal(before.identitySource, 'linux-proc');
  assert.notEqual(before.comm, 'sleep');
  writeFileSync(join(f.root, 'exec-now'), 'fixture');
  await waitFor(() => hostedProcessCensus().some(row => row.pid === identity.pid && row.comm === 'sleep' && row.executable.split('/').at(-1) === 'sleep'), 'owned-exec');
  const after = hostedProcessCensus().find(row => row.pid === identity.pid);
  assert.equal(after.birth, before.birth);
  assert.equal(sameHostedProcess(after, before), true);
  controller.abort();
  const result = await task;
  assert.equal(result.reason, 'HOSTED_CANCELLED'); assert.equal(result.evidenceFinalized, true);
  assert.ok(read(f.sidecar).cleanup.some(row => row.pid === identity.pid && row.action === 'force-stop'));
  assert.doesNotThrow(() => process.kill(sentinel.pid, 0));
  const remaining = hostedProcessCensus();
  assert.equal(remaining.some(row => sameHostedProcess(row, before)), false);
  assert.equal(remaining.some(row => row.pid === workerIdentity.pid && row.birth === workerIdentity.birth && !row.state?.includes('Z')), false);
});

test('local operation and cleanup bounds reject an abort-insensitive promise', async () => {
  await assert.rejects(boundedHostedOperation(() => new Promise(() => {}), { timeoutMs: 20, name: 'synthetic-read' }), { code: 'HOSTED_OPERATION_TIMEOUT' });
  await assert.rejects(hostedCleanup('synthetic-close', () => new Promise(() => {}), { timeoutMs: 20 }), { code: 'HOSTED_CLEANUP_TIMEOUT' });
});

test('a real worker freezes full workload evidence and heartbeat without network', { timeout: 10000 }, async t => {
  const f = fixture(t, worker(`freezeHostedWorkload({phase:'synthetic-read',workMs:2000,cleanupMs:15000,fixedMs:50,variableMs:100,margin:3,timeoutMs:17000,workload:{http:2},counts:{periods:1}});
hostedCheckpoint('reading',{completed:1,total:2});await new Promise(r=>setTimeout(r,100));return {exitCode:0};`));
  const result = await f.run(); assert.equal(result.exitCode, 0);
  const report = read(f.sidecar);
  assert.equal(report.status, 'passed'); assert.equal(report.frozenPlan.fixedMs, 50); assert.equal(report.frozenPlan.counts.periods, 1);
  assert.deepEqual(report.progress, { completed: 1, total: 2 }); assert.ok(report.heartbeats >= 1);
  assert.ok(report.monotonicElapsedMs > 0); assert.ok(report.wallElapsedMs > 0);
});

test('a hung child is stopped within its discovery and one cleanup budget', { timeout: 10000 }, async t => {
  const f = fixture(t, "process.on('SIGTERM',()=>{});setInterval(()=>{},1000);");
  const start = Date.now(), result = await f.run(undefined, { discoveryMs: 120, cleanupMs: 180 });
  assert.equal(result.exitCode, 1); assert.equal(result.reason, 'HOSTED_DISCOVERY_DEADLINE');
  assert.ok(Date.now() - start < 1500); assert.equal(read(f.sidecar).failure.code, 'HOSTED_DISCOVERY_DEADLINE');
  const identity = read(f.sidecar).worker;
  await until(() => !hostedProcessCensus().some(row => row.pid === identity.pid && row.birth === identity.birth && !row.state?.includes('Z')));
});

test('cancellation persists primary failure before bounded cleanup', { timeout: 10000 }, async t => {
  const f = fixture(t, "process.on('SIGTERM',()=>{});setInterval(()=>{},1000);");
  const controller = new AbortController(), run = f.run(controller.signal, { cleanupMs: 300 });
  await until(() => read(f.sidecar)?.phase === 'discovery');
  controller.abort();
  const immediate = read(f.sidecar); assert.equal(immediate.failure.code, 'HOSTED_CANCELLED'); assert.equal(immediate.status, 'failed');
  assert.equal((await run).reason, 'HOSTED_CANCELLED');
});

test('detached owned descendants stop while an unrelated sentinel survives', { timeout: 15000 }, async t => {
  const sentinel = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
  t.after(() => sentinel.kill('SIGKILL'));
  const f = fixture(t, worker(`const {spawn}=await import('node:child_process');
const child=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],{detached:process.platform!=='win32',stdio:'ignore'});
registerHostedProcess(child);hostedCheckpoint('child-owned',{completed:0,total:1});await new Promise(()=>{});`));
  const result = await f.run(undefined, { discoveryMs: 500, cleanupMs: 1000 });
  assert.equal(result.exitCode, 1); assert.equal(result.reason, 'HOSTED_DISCOVERY_DEADLINE');
  assert.doesNotThrow(() => process.kill(sentinel.pid, 0));
  const report = read(f.sidecar); assert.ok(report.ownedProcesses.length >= 1);
  await until(() => {
    const rows = hostedProcessCensus();
    const live = report.ownedProcesses.filter(identity => rows.some(row => row.pid === identity.pid && row.birth === identity.birth && !row.state?.includes('Z')));
    if (live.length && Date.now() - Date.parse(report.endedAt) > 1500) assert.fail(JSON.stringify({ report, liveRows: rows.filter(row => live.some(identity => identity.pid === row.pid)) }));
    return live.length === 0;
  });
});

test('strict power preflight failure prevents the worker from starting', { timeout: 5000 }, async t => {
  const f = fixture(t, "import{writeFileSync}from'node:fs';writeFileSync('network-would-start','forbidden');");
  const result = await f.run(undefined, { acquirePower: async () => { throw Object.assign(Error('unavailable'), { code: 'POWER_GUARD_UNAVAILABLE' }); } });
  assert.equal(result.reason, 'POWER_GUARD_UNAVAILABLE'); assert.equal(existsSync(join(f.root, 'network-would-start')), false);
});

test('missing and early-exiting power helpers fail positive readiness', { timeout: 5000 }, async () => {
  await assert.rejects(acquireHostedPowerGuard({ platform: 'linux', readyMs: 100,
    spawnImpl: () => spawn('/not-a-hosted-test-command', [], { stdio: ['pipe','pipe','pipe'] }) }), { code: 'POWER_GUARD_UNAVAILABLE' });
  await assert.rejects(acquireHostedPowerGuard({ platform: 'linux', readyMs: 200,
    spawnImpl: () => spawn(process.execPath, ['-e','process.exit(0)'], { stdio: ['pipe','pipe','pipe'] }) }), { code: 'POWER_GUARD_UNAVAILABLE' });
});

test('an acquired power helper exiting unexpectedly fails the active worker', { timeout: 5000 }, async t => {
  const f = fixture(t, 'setInterval(()=>{},1000);');
  const result = await f.run(undefined, { acquirePower: async () => ({ onLost(callback) { setTimeout(callback, 80); }, async close() {} }) });
  assert.equal(result.reason, 'POWER_GUARD_LOST');
});

test('guard adapters request native acquisition and Windows finally resets its thread state', { timeout: 5000 }, async () => {
  const seen = [];
  for (const platform of ['linux', 'win32']) {
    const guard = await acquireHostedPowerGuard({ platform, spawnImpl(command, args) {
      seen.push({ platform, command, args });
      return spawn(process.execPath, ['-e', "console.log('HOSTED_POWER_READY');process.stdin.resume();process.stdin.on('end',()=>process.exit(0));"], { stdio: ['pipe','pipe','pipe'] });
    } });
    await guard.close();
  }
  assert.ok(seen[0].args.includes('--what=idle:sleep'));
  const script = seen[1].args.at(-1); assert.match(script, /2147483649/); assert.match(script, /finally.*2147483648/);
});

test('the actual Mac helper proves its owned assertion and releases the guard', { skip: process.platform !== 'darwin', timeout: 10000 }, async () => {
  const guard = await acquireHostedPowerGuard();
  assert.ok(Number.isSafeInteger(guard.pid)); await guard.close();
  await until(() => !hostedProcessCensus().some(row => row.pid === guard.pid && !row.state?.includes('Z')));
});

test('nested supervision cannot extend its inherited absolute work deadline', { timeout: 10000 }, async t => {
  const f = fixture(t, worker(`freezeHostedWorkload({phase:'outer',workMs:700,workload:{http:1}});
return await runSupervisedChild({root:process.cwd(),env:process.env},['inner.mjs'],'.private/inner.log',undefined,{budget:{workMs:5000},cleanupMs:600,log(){}});`));
  writeFileSync(join(f.root, 'inner.mjs'), worker(`freezeHostedWorkload({phase:'inner',workMs:5000,workload:{http:1}});await new Promise(()=>{});`));
  const start = Date.now(), result = await f.run(undefined, { discoveryMs: 2000, cleanupMs: 1500 });
  assert.equal(result.exitCode, 1); assert.ok(Date.now() - start < 4000);
  const outer = read(f.sidecar), inner = read(join(f.root, '.private/inner.log.supervision.json'));
  assert.ok(inner.deadline <= outer.deadline); assert.equal(inner.frozenPlan.phase, 'inner');
});

test('standalone CLI SIGINT reaches its worker cleanup and private failure evidence', { skip: process.platform !== 'darwin', timeout: 15000 }, async t => {
  const source = worker("hostedCheckpoint('steady',{completed:0,total:1});await new Promise(()=>{});")
    .replace("root:process.cwd()", "root:process.cwd(),output:process.cwd()+'/.private/cli.json'");
  const f = fixture(t, source), sidecar = join(f.root, '.private/cli.json.supervision.json');
  const child = spawn(process.execPath, [f.file], { cwd: f.root, env: { ...process.env }, stdio: 'ignore' });
  t.after(() => { if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL'); });
  await until(() => read(sidecar)?.phase === 'steady', 5000);
  child.kill('SIGINT'); await until(() => child.exitCode !== null || !!child.signalCode, 10000);
  const report = read(sidecar);
  assert.equal(report.failure.code, 'HOSTED_CANCELLED');
  assert.equal(report.sleepProtection.state, 'released'); assert.ok(Number.isSafeInteger(report.sleepProtection.guardPid));
  assert.ok(report.sleepProtection.acquiredAt); assert.ok(report.sleepProtection.releasedAt);
});

test('parent death preserves evidence and stops detached children even when work returns on abort', { skip: process.platform !== 'darwin', timeout: 20000 }, async t => {
  const source = worker(`const {spawn}=await import('node:child_process');
const child=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],{detached:true,stdio:'ignore'});
registerHostedProcess(child);child.unref();hostedCheckpoint('child-owned',{completed:0,total:1});
await new Promise(resolve=>{const signal=hostedRuntime().signal;if(signal.aborted)resolve();else signal.addEventListener('abort',resolve,{once:true});});return {exitCode:0};`)
    .replace("root:process.cwd()", "root:process.cwd(),output:process.cwd()+'/.private/orphan.json'");
  const f = fixture(t, source), sidecar = join(f.root, '.private/orphan.json.supervision.json');
  const child = spawn(process.execPath, [f.file], { cwd: f.root, env: { ...process.env }, stdio: 'ignore' });
  t.after(() => { if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL'); });
  await until(() => read(sidecar)?.phase === 'child-owned', 5000);
  const identity = read(sidecar).worker;
  const descendants = hostedProcessCensus().filter(row => row.ppid === identity.pid);
  assert.ok(descendants.length >= 1);
  child.kill('SIGKILL');
  await until(() => read(sidecar + '.worker-failure.json')?.code === 'HOSTED_PARENT_LOST', 3000);
  await until(() => {
    const rows = hostedProcessCensus();
    return [identity, ...descendants].every(item => !rows.some(row => row.pid === item.pid && row.birth === item.birth && !row.state?.includes('Z')));
  }, 14000);
});

test('heartbeats and checkpoints cannot extend a frozen work deadline', { timeout: 5000 }, async t => {
  const f = fixture(t, worker(`freezeHostedWorkload({phase:'fixed-work',workMs:160,workload:{http:1}});
setInterval(()=>hostedCheckpoint('still-working',{completed:1,total:2}),15);await new Promise(()=>{});`));
  const start = Date.now(), result = await f.run(undefined, { discoveryMs: 2000, cleanupMs: 700, heartbeatMs: 20 });
  const report = read(f.sidecar);
  assert.equal(result.reason, 'HOSTED_WORK_DEADLINE'); assert.ok(report.heartbeats > 1); assert.ok(Date.now() - start < 1800);
});

test('a supervisor scheduling pause invalidates timing instead of granting more time', { timeout: 5000 }, async t => {
  let calls = 0;
  const f = fixture(t, 'setInterval(()=>{},1000);');
  const result = await f.run(undefined, { discoveryMs: 2000, cleanupMs: 700, pauseThresholdMs: 70,
    census() { if (++calls === 2) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120); return hostedProcessCensus(); } });
  assert.equal(result.reason, 'HOST_PAUSE_DETECTED'); assert.ok(read(f.sidecar).hostPause.gapMs >= 70);
});

test('an otherwise successful worker cannot pass after leaving forced cleanup', { timeout: 5000 }, async t => {
  const f = fixture(t, worker(`const {spawn}=await import('node:child_process');
const child=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],{detached:process.platform!=='win32',stdio:'ignore'});
registerHostedProcess(child);child.unref();return {exitCode:0};`));
  const result = await f.run(undefined, { discoveryMs: 2000, cleanupMs: 1000 });
  assert.equal(result.reason, 'HOSTED_FORCED_CLEANUP'); assert.equal(result.exitCode, 1);
  assert.equal(read(f.sidecar).status, 'failed'); assert.equal(result.evidenceFinalized, true);
});

test('nested diagnostic registration is acknowledged only after the top collector has registered it', { timeout:6000 }, async t => {
  const registered=[];
  const restore=setHostedDiagnosticRequestHandler(async metadata=>{await pause(35);registered.push(metadata);}); t.after(restore);
  const f=fixture(t,worker(`return await runSupervisedChild({root:process.cwd(),env:process.env},['inner.mjs'],'.private/inner.log',undefined,{budget:{workMs:3000},cleanupMs:600,log(){}});`));
  writeFileSync(join(f.root,'inner.mjs'),worker(`const {startHostedRequest}=await import(${JSON.stringify(diagnosticsModule)});
const span=startHostedRequest({url:'https://coliving-calculator-v3-staging.yujinyang1998.workers.dev/api/backup'});
await span.ready();span.finish({status:200,bodyComplete:true});return {exitCode:0};`));
  const result=await f.run(undefined,{discoveryMs:4000,cleanupMs:1000});
  assert.equal(result.exitCode,0); assert.equal(registered.length,1); assert.equal(registered[0].target,'staging');
  assert.equal(read(f.sidecar).diagnostics.complete,true);
  assert.equal(read(join(f.root,'.private/inner.log.supervision.json')).diagnostics.complete,true);
});

test('an explicit observation drain survives soft termination without extending the cleanup deadline', {timeout:7000}, async t=>{
  const f=fixture(t,worker(`const {allowHostedObservationDrain,recordHostedFailure}=await import(${JSON.stringify(runtime)});
const {writeFileSync}=await import('node:fs');const release=allowHostedObservationDrain();
hostedCheckpoint('ready',{completed:0,total:1});recordHostedFailure('ECONNRESET','synthetic-read');
await new Promise(resolve=>setTimeout(resolve,1150));writeFileSync('.private/drained','done');release();return {exitCode:1};`));
  const start=Date.now(), result=await f.run(undefined,{discoveryMs:3000,cleanupMs:3000});
  const report=read(f.sidecar);
  assert.equal(result.reason,'ECONNRESET');assert.equal(readFileSync(join(f.root,'.private/drained'),'utf8'),'done');
  assert.ok(report.cleanupDeadline-Date.parse(report.failure.at)<=3000);assert.ok(Date.now()-start<4000);
  assert.equal(report.evidenceFinalized,true);
});

test('unfinished diagnostic responses fail an otherwise successful supervised attempt', {timeout:4000},async t=>{
  const f=fixture(t,worker(`const {startHostedRequest}=await import(${JSON.stringify(diagnosticsModule)});
const span=startHostedRequest({url:'https://coliving-calculator-v3-staging.yujinyang1998.workers.dev/api/backup'});await span.ready();return {exitCode:0};`));
  const result=await f.run(undefined,{discoveryMs:2000,cleanupMs:600});
  assert.equal(result.reason,'HOSTED_DIAGNOSTICS_INCOMPLETE');assert.equal(result.exitCode,1);
  assert.equal(read(f.sidecar).diagnostics.complete,false);
});
