import { spawn, execFileSync } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, openSync, closeSync, readFileSync, readdirSync, readlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { performance } from 'node:perf_hooks';
import { hostedProxyEnvironment, hostedBrowserProxy } from './hosted-proxy.js';
import { installHostedDiagnostics, diagnosticSnapshot, dispatchHostedDiagnosticRequest, startHostedDiagnosticOperation, recordHostedDiagnostic, estimateHostedDiagnosticEvents, MAX_DIAGNOSTIC_EVENTS } from './hosted-diagnostics.js';

const KEY = 'COLIVING_HOSTED_SUPERVISOR';
const DISCOVERY_MS = 120000, CLEANUP_MS = 15000, HEARTBEAT_MS = 15000;
let active;
const label = value => typeof value === 'string' && /^[\w][\w ./:-]{0,95}$/.test(value) ? value : 'hosted-operation';
const safeCode = value => typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(value) ? value : 'HOSTED_OPERATION_FAILED';
const failure = (code, name) => Object.assign(Error(`${label(name)}: ${safeCode(code)}`), { code: safeCode(code), name: 'HostedRuntimeError', evidenceFinalized: false });
const sleep = milliseconds => new Promise(done => setTimeout(done, milliseconds));
const positive = (value, fallback) => Number.isFinite(value) && value > 0 ? value : fallback;
const send = value => { if (process.connected && active?.id) { try { process.send?.({ hosted: active.id, ...value }, () => {}); } catch {} } };
const numbers = object => Object.fromEntries(Object.entries(object || {}).filter(([key, value]) => /^[\w-]{1,48}$/.test(key) && Number.isFinite(value) && value >= 0));
const safePlan = plan => ({ profileVersion: 1, phase: label(plan?.phase || 'hosted'),
  workMs: positive(plan?.workMs, positive(plan?.timeoutMs, 60000)), cleanupMs: Math.min(CLEANUP_MS, positive(plan?.cleanupMs, CLEANUP_MS)),
  workload: numbers(plan?.workload), ...numbers(Object.fromEntries(['fixedMs','variableMs','margin','timeoutMs','childMs'].map(key => [key, plan?.[key]]))),
  ...(plan?.counts ? { counts: numbers(plan.counts) } : {}),
  ...(Array.isArray(plan?.children) ? { children: plan.children.map(child => ({ phase: label(child.phase), timeoutMs: positive(child.timeoutMs, 60000) })) } : {}) });

export function hostedRuntime() { return active; }
/** A bounded observer drain may survive soft termination; hard cleanup is unchanged. */
export function allowHostedObservationDrain() {
  const runtime = active;
  if (!runtime) return () => {};
  runtime.observationDrains = (runtime.observationDrains || 0) + 1;
  let released = false;
  return () => { if (!released) { released = true; runtime.observationDrains--; } };
}
function registerParentDiagnosticRequest(metadata) {
  if (!active || !process.connected) return Promise.resolve();
  return boundedHostedOperation(() => new Promise(done => {
    active.diagnosticRegistrations.set(metadata.id, { done });
    send({ type:'diagnostic-register', request:metadata });
  }), { timeoutMs:3000, name:'diagnostic-register' });
}
export function runtimeSnapshot() {
  return active ? { phase: active.phase, deadline: active.deadline, cleanupDeadline: active.cleanupDeadline || null,
    progress: active.progress || null, primaryFailure: active.primaryFailure || null, diagnostics: diagnosticSnapshot() } : null;
}
export function hostedTimeout(maxMs = 60000) {
  const maximum = positive(maxMs, 60000);
  if (active && Date.now() >= active.deadline && !active.cleanupDeadline) { failRuntime('HOSTED_WORK_DEADLINE', active.phase); throw failure('HOSTED_WORK_DEADLINE', active.phase); }
  return Math.max(1, Math.min(maximum, active ? active.deadline - Date.now() : maximum));
}
function failRuntime(code, name) {
  if (active && !active.primaryFailure) {
    active.primaryFailure = { code: safeCode(code), phase: label(name || active.phase) };
    send({ type: 'failure', ...active.primaryFailure });
  }
}
export function recordHostedFailure(code, phase) { failRuntime(safeCode(code), phase); }
export function freezeHostedWorkload(budget) {
  const plan = safePlan(budget);
  if (estimateHostedDiagnosticEvents(plan) > MAX_DIAGNOSTIC_EVENTS) throw failure('HOSTED_DIAGNOSTICS_LIMIT', plan.phase);
  if (!active) return plan;
  if (active.frozen) {
    if (JSON.stringify(active.frozen) !== JSON.stringify(plan)) throw failure('WORKLOAD_ALREADY_FROZEN', plan.phase);
    return plan;
  }
  active.frozen = plan; active.phase = plan.phase;
  active.deadline = Math.min(active.parentDeadline || Infinity, Date.now() + plan.workMs);
  send({ type: 'freeze', plan, deadline: active.deadline });
  return plan;
}
export function hostedCheckpoint(name, progress = {}) {
  if (!active) return;
  active.phase = label(name);
  active.progress = Object.fromEntries(['completed', 'total'].filter(key => Number.isSafeInteger(progress[key]) && progress[key] >= 0).map(key => [key, progress[key]]));
  send({ type: 'checkpoint', phase: active.phase, progress: active.progress });
}
function cleanupDeadline() {
  if (!active) return Date.now() + CLEANUP_MS;
  if (!active.cleanupDeadline) {
    active.cleanupDeadline = Date.now() + CLEANUP_MS;
    send({ type: 'cleanup', deadline: active.cleanupDeadline });
  }
  return active.cleanupDeadline;
}
export async function boundedHostedOperation(work, { timeoutMs = 60000, name = 'hosted-operation', code = 'HOSTED_OPERATION_TIMEOUT', signal, cleanup = false } = {}) {
  if (active && !cleanup && Date.now() >= active.deadline) { failRuntime('HOSTED_WORK_DEADLINE', name); throw failure('HOSTED_WORK_DEADLINE', name); }
  const duration = Math.max(1, Math.min(positive(timeoutMs, 60000), (cleanup ? cleanupDeadline() : active?.deadline || Infinity) - Date.now()));
  const controller = new AbortController();
  const signals = [signal, cleanup ? null : active?.signal].filter(Boolean);
  const combined = AbortSignal.any([...signals, controller.signal]);
  const diagnostic = startHostedDiagnosticOperation(name, { allowanceMs: duration });
  let timer, abort, primaryError;
  try {
    combined.throwIfAborted();
    const stopped = new Promise((_, reject) => {
      abort = () => reject(failure(combined.reason?.code || 'HOSTED_CANCELLED', name));
      combined.addEventListener('abort', abort, { once: true });
      timer = setTimeout(() => { const error = failure(code, name); failRuntime(code, name); controller.abort(error); }, duration);
    });
    return await Promise.race([Promise.resolve().then(() => diagnostic.run(() => work(combined))), stopped]);
  } catch (error) {
    primaryError = error; failRuntime(error?.code || 'HOSTED_OPERATION_FAILED', name); throw error;
  } finally { clearTimeout(timer); if (abort) combined.removeEventListener('abort', abort); diagnostic.finish(primaryError); }
}
export function hostedCleanup(name, work, options = {}) {
  return boundedHostedOperation(work, { timeoutMs: 3000, ...options, name, cleanup: true, code: 'HOSTED_CLEANUP_TIMEOUT' });
}

/** comm may contain spaces and ')'. Fields after its final ')' start at field 3. */
export function parseLinuxProcessStat(source, bootId, executable = '') {
  const prefix = /^(\d+)\s+\(/.exec(source), closing = source.lastIndexOf(')');
  const fields = closing >= 0 ? source.slice(closing + 1).trim().split(/\s+/) : [];
  const pid = Number(prefix?.[1]), ppid = Number(fields[1]), startTicks = fields[19];
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(bootId)
    || !prefix || closing < prefix[0].length || !Number.isSafeInteger(pid) || pid < 1
    || !/^\d+$/.test(fields[1] || '') || !Number.isSafeInteger(ppid) || ppid < 0
    || !/^[A-Za-z]$/.test(fields[0] || '') || !/^\d+$/.test(startTicks || '')) throw failure('LINUX_PROCESS_STAT_INVALID', 'process-census');
  const comm = source.slice(prefix[0].length, closing);
  return { pid, ppid, state: fields[0], identitySource: 'linux-proc', birth: `${bootId.toLowerCase()}:${startTicks}`, bootId: bootId.toLowerCase(), startTicks,
    executable: executable || comm, comm };
}

/** Read kernel creation identity; process titles and executable paths are diagnostics only. */
function linuxProcessCensus(procRoot, timeoutMs) {
  const deadline = performance.now() + timeoutMs;
  const bootId = readFileSync(join(procRoot, 'sys/kernel/random/boot_id'), 'utf8').trim();
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(bootId)) throw failure('LINUX_BOOT_ID_INVALID', 'process-census');
  const result = [];
  for (const name of readdirSync(procRoot)) {
    if (!/^\d+$/.test(name)) continue;
    if (performance.now() >= deadline) throw failure('PROCESS_CENSUS_FAILED', 'process-census');
    let source;
    try { source = readFileSync(join(procRoot, name, 'stat'), 'utf8'); }
    catch (error) { if (['ENOENT', 'ESRCH', 'EACCES', 'EPERM'].includes(error.code)) continue; throw error; }
    let executable = '';
    try { executable = readlinkSync(join(procRoot, name, 'exe')); } catch { /* The link can disappear during exit/exec; birth identity remains valid. */ }
    const row = parseLinuxProcessStat(source, bootId, executable);
    if (row.pid !== Number(name)) throw failure('LINUX_PROCESS_STAT_INVALID', 'process-census');
    result.push(row);
  }
  return result;
}

/** Census contains executable names and birth identity, never command arguments. */
export function hostedProcessCensus(platform = process.platform, timeoutMs = 2000, { procRoot = '/proc' } = {}) {
  if (platform === 'linux') return linuxProcessCensus(procRoot, timeoutMs);
  if (platform === 'win32') {
    const source = 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,@{n="Birth";e={$_.CreationDate.ToUniversalTime().ToString("o")}},ExecutablePath | ConvertTo-Json -Compress';
    const value = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', source], { encoding: 'utf8', timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }));
    return (Array.isArray(value) ? value : [value]).map(row => ({ pid: row.ProcessId, ppid: row.ParentProcessId, birth: row.Birth, executable: row.ExecutablePath || '' }))
      .filter(row => Number.isSafeInteger(row.pid) && typeof row.birth === 'string' && row.birth && row.executable);
  }
  return execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,stat=,lstart=,comm='], { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }).trim().split('\n').map(line => {
    const parts = line.trim().split(/\s+/);
    return { pid: Number(parts[0]), ppid: Number(parts[1]), state: parts[2], birth: parts.slice(3, 8).join(' '), executable: parts.slice(8).join(' ') };
  }).filter(row => Number.isSafeInteger(row.pid) && row.birth && row.executable);
}
export function sameHostedProcess(left, right) {
  if (!left || !right || !Number.isSafeInteger(left.pid) || left.pid < 1 || /^[ZX]/.test(left.state || '')
    || left.pid !== right.pid || !left.birth || left.birth !== right.birth) return false;
  if (left.identitySource === 'linux-proc' || right.identitySource === 'linux-proc') {
    return left.identitySource === 'linux-proc' && right.identitySource === 'linux-proc';
  }
  return left.executable === right.executable;
}
const sameProcess = sameHostedProcess;
export function registerHostedProcess(child) {
  if (!active || !Number.isSafeInteger(child?.pid)) return child;
  const identity = hostedProcessCensus().find(row => row.pid === child.pid);
  if (!identity || identity.ppid !== process.pid) throw failure('PROCESS_OWNERSHIP_UNVERIFIED', active.phase);
  active.owned?.set(identity.pid, identity);
  if (!active.registrations.has(identity.pid)) {
    let done; const promise = new Promise(resolve => { done = resolve; });
    active.registrations.set(identity.pid, { promise, done });
  }
  send({ type: 'owned-process', identity }); return child;
}
export function registerHostedBrowser(server) {
  const child = typeof server?.process === 'function' ? server.process() : null;
  if (!child) { if (active) throw failure('BROWSER_PID_REQUIRED', active.phase); return server; }
  registerHostedProcess(child); return server;
}
export async function launchHostedBrowser(browserType, options = {}) {
  if (active && !options.proxy) {
    const proxy = hostedBrowserProxy(process.env);
    if (proxy) options = { ...options, proxy };
  }
  if (typeof browserType.launchServer !== 'function') {
    if (active) throw failure('BROWSER_PID_REQUIRED', active.phase);
    return browserType.launch(options);
  }
  const server = await boundedHostedOperation(() => browserType.launchServer({ ...options, host: '127.0.0.1' }), { timeoutMs: options.timeout || 60000, name: 'browser-launch' });
  registerHostedBrowser(server);
  try {
    const browser = await boundedHostedOperation(() => browserType.connect(server.wsEndpoint()), { name: 'browser-connect' });
    recordHostedDiagnostic('browser-launched', {browserVersion:typeof browser.version === 'function' ? browser.version() : null});
    const close = browser.close.bind(browser);
    browser.close = async () => {
      let primary;
      try { await hostedCleanup('browser-disconnect', () => close()); } catch (error) { primary = error; }
      try { await hostedCleanup('browser-server-close', () => server.close()); } catch (error) { primary ||= error; }
      if (primary) throw primary;
    };
    return browser;
  } catch (error) { await hostedCleanup('browser-launch-cleanup', () => server.close()).catch(() => {}); throw error; }
}

function privateFile(root, filename) {
  root = resolve(root); const path = resolve(root, filename), child = relative(join(root, '.private'), path);
  if (!child || isAbsolute(child) || child.startsWith('..' + sep) || child === '..' || child.startsWith(sep)) throw failure('PRIVATE_EVIDENCE_REQUIRED', 'supervisor');
  let cursor = root;
  for (const part of relative(root, dirname(path)).split(sep)) {
    cursor = join(cursor, part);
    if (existsSync(cursor) && (lstatSync(cursor).isSymbolicLink() || !lstatSync(cursor).isDirectory())) throw failure('ORDINARY_PRIVATE_DIRECTORY_REQUIRED', 'supervisor');
    mkdirSync(cursor, { recursive: true, mode: 0o700 });
  }
  const descriptor = openSync(path, 'wx', 0o600); return { path, descriptor };
}

const windowsPowerScript = `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class HostedPower { [DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags); }';
$state=[HostedPower]::SetThreadExecutionState([uint32]2147483649); if($state -eq 0){exit 2};
try { [Console]::Out.WriteLine('HOSTED_POWER_READY'); while([Console]::In.ReadLine() -ne $null){} }
finally { [void][HostedPower]::SetThreadExecutionState([uint32]2147483648) }`;

/** Positive readiness is checked before a worker can make a provider request. */
export async function acquireHostedPowerGuard({ platform = process.platform, spawnImpl = spawn, exec = execFileSync, readyMs = 3000 } = {}) {
  let command, args;
  if (platform === 'darwin') { command = '/usr/bin/caffeinate'; args = ['-i', '-w', String(process.pid)]; }
  else if (platform === 'win32') { command = 'powershell.exe'; args = ['-NoProfile', '-NonInteractive', '-Command', windowsPowerScript]; }
  else if (platform === 'linux') {
    command = '/usr/bin/systemd-inhibit';
    args = ['--what=idle:sleep', '--mode=block', '--who=coliving-hosted-tests', '--why=Bounded hosted verification', process.execPath, '-e', "console.log('HOSTED_POWER_READY');process.stdin.resume();process.stdin.on('end',()=>process.exit(0));"];
  } else throw failure('POWER_GUARD_UNSUPPORTED', 'power-preflight');
  let expected = false, lost = false, notify = () => {}, ready = false, text = '';
  const child = spawnImpl(command, args, { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const guard = { pid: child.pid, onLost(callback) { notify = callback; if (lost) callback(); }, async close() {
    expected = true; child.stdin?.end(); if (!child.pid) return;
    for (const [signal, wait] of [[null, 150], ['SIGTERM', 200], ['SIGKILL', 200]]) {
      if (child.exitCode !== null || child.signalCode) return;
      if (signal) child.kill(signal); await sleep(wait);
    }
    if (child.exitCode === null && !child.signalCode) throw failure('POWER_GUARD_CLEANUP_FAILED', 'power-cleanup');
  } };
  child.on('error', () => { lost = true; if (!expected) notify(); });
  child.on('exit', () => { lost = true; if (!expected) notify(); });
  child.stdout?.on('data', chunk => { text = (text + chunk.toString()).slice(-100); if (text.includes('HOSTED_POWER_READY')) ready = true; });
  child.stderr?.on('data', () => {});
  const deadline = Date.now() + readyMs;
  while (!ready && !lost && Date.now() < deadline) {
    await sleep(25);
    if (platform === 'darwin' && child.pid) {
      try {
        const assertions = exec('/usr/bin/pmset', ['-g', 'assertions'], { encoding: 'utf8', timeout: 1000, maxBuffer: 1024 * 1024 });
        ready = assertions.split('\n').some(line => new RegExp(`pid\\s+${child.pid}\\(caffeinate\\)`).test(line) && line.includes('PreventUserIdleSystemSleep'));
      } catch { /* Keep preflight nonpassing until the owned assertion exists. */ }
    }
  }
  if (!ready || lost) { await guard.close().catch(() => {}); throw failure('POWER_GUARD_UNAVAILABLE', 'power-preflight'); }
  return guard;
}

function workerRuntime(configuration) {
  const controller = new AbortController();
  const runtime = { id: configuration.id, parentDeadline: configuration.parentDeadline || Infinity,
    deadline: Math.min(configuration.parentDeadline || Infinity, configuration.discoveryDeadline), phase: 'discovery', signal: controller.signal, owned: new Map(), registrations: new Map(),
    diagnosticRegistrations: new Map(),
    remainingMs() { return Math.max(0, runtime.deadline - Date.now()); } };
  const message = value => {
    if (value?.hosted !== runtime.id) return;
    if (value.type === 'owned-ack') { runtime.registrations.get(value.pid)?.done(); runtime.registrations.delete(value.pid); }
    if (value.type === 'diagnostic-ack') { runtime.diagnosticRegistrations.get(value.id)?.done(); runtime.diagnosticRegistrations.delete(value.id); }
    if (value.type === 'abort') { failRuntime(value.code || 'HOSTED_CANCELLED', runtime.phase); controller.abort(failure(value.code || 'HOSTED_CANCELLED', runtime.phase)); }
  };
  process.on('message', message);
  const interrupted = signal => {
    if (!controller.signal.aborted) { failRuntime('HOSTED_CANCELLED', runtime.phase); controller.abort(failure('HOSTED_CANCELLED', runtime.phase)); }
    if (!runtime.observationDrains && signal === 'SIGTERM') { process.off('SIGTERM', terminate); process.kill(process.pid, 'SIGTERM'); }
  };
  const terminate = () => interrupted('SIGTERM'), interrupt = () => interrupted('SIGINT');
  process.on('SIGTERM', terminate); process.on('SIGINT', interrupt);
  let lostParentStop, lostParentKill;
  const disconnected = () => {
    runtime.parentLost = true;
    const orphanCleanupDeadline = Date.now() + CLEANUP_MS;
    controller.abort(failure('HOSTED_PARENT_LOST', runtime.phase));
    try { writeFileSync(configuration.failurePath, JSON.stringify({ status: 'failed', code: 'HOSTED_PARENT_LOST', phase: runtime.phase, at: new Date().toISOString() }) + '\n', { flag: 'wx', mode: 0o600 }); } catch {}
    const terminate = hard => {
      if (Date.now() >= orphanCleanupDeadline) return;
      let rows; try { rows = hostedProcessCensus(process.platform, Math.max(1, Math.min(1000, orphanCleanupDeadline - Date.now()))); } catch { return; }
      const parents = new Set([process.pid]); let changed = true;
      while (changed) { changed = false; for (const row of rows) if (parents.has(row.ppid) && !parents.has(row.pid)) { runtime.owned.set(row.pid, row); parents.add(row.pid); changed = true; } }
      for (const identity of [...runtime.owned.values()].reverse()) if (rows.some(row => sameProcess(row, identity))) {
        if (Date.now() >= orphanCleanupDeadline) break;
        try {
          if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(identity.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true,
            timeout: Math.max(1, Math.min(1000, orphanCleanupDeadline - Date.now())) });
          else process.kill(identity.pid, hard ? 'SIGKILL' : 'SIGTERM');
        } catch {}
      }
    };
    lostParentStop = setTimeout(() => terminate(false), 1000);
    lostParentKill = setTimeout(() => { terminate(true); process.exit(1); }, 12000);
  };
  process.once('disconnect', disconnected);
  const timer = setInterval(() => {
    if (!runtime.cleanupDeadline && Date.now() >= runtime.deadline && !controller.signal.aborted) {
      failRuntime('HOSTED_WORK_DEADLINE', runtime.phase); controller.abort(failure('HOSTED_WORK_DEADLINE', runtime.phase));
    }
  }, 100);
  runtime.dispose = () => { clearInterval(timer); if (!runtime.parentLost) { clearTimeout(lostParentStop); clearTimeout(lostParentKill); } process.off('message', message); process.off('disconnect', disconnected); process.off('SIGTERM', terminate); process.off('SIGINT', interrupt); };
  return runtime;
}

/** Existing positional release-child adapter. Reports and raw private logs are distinct. */
export async function runSupervisedChild(context, args, output, signal, options = {}) {
  signal ||= active?.signal;
  signal?.throwIfAborted();
  const root = resolve(context.root), id = randomUUID(), inherited = active?.deadline || Infinity;
  const cleanupMs = Math.min(CLEANUP_MS, positive(options.cleanupMs, CLEANUP_MS));
  const discoveryMs = positive(options.discoveryMs, DISCOVERY_MS), heartbeatMs = positive(options.heartbeatMs, HEARTBEAT_MS);
  const evidence = privateFile(root, (options.evidenceOutput || output) + '.supervision.json');
  const log = privateFile(root, output);
  const report = { formatVersion: 1, kind: 'hosted-supervision', name: label(options.name || 'hosted-child'), status: 'running', phase: 'power-preflight',
    startedAt: new Date().toISOString(), deadline: Math.min(inherited, Date.now() + discoveryMs), progress: null, heartbeats: 0, ownedProcesses: [], cleanup: [], phases: [],
    sleepProtection: { platform: process.platform, scope: active ? 'ancestor-supervisor' : 'owned-supervisor', state: active ? 'inherited' : 'pending' } };
  const monotonicStart = performance.now();
  const persist = () => writeFileSync(evidence.path, JSON.stringify(report, null, 2) + '\n');
  let child, guard, finished = false, primary, cleanupAt, stopTimer, hardTimer, heartbeat, watch, childIdentity, result, finalizing = false;
  const owned = new Map();
  const census = options.census || (() => hostedProcessCensus(process.platform, Math.max(1, Math.min(2000, cleanupAt ? cleanupAt - Date.now() : 2000))));
  const collect = () => {
    const rows = census(), parents = new Set(); let changed = true;
    if (childIdentity && rows.some(row => sameProcess(row, childIdentity))) parents.add(childIdentity.pid);
    for (const identity of owned.values()) if (rows.some(row => sameProcess(row, identity))) parents.add(identity.pid);
    while (changed) { changed = false; for (const row of rows) if (parents.has(row.ppid) && !parents.has(row.pid)) { owned.set(row.pid, row); parents.add(row.pid); changed = true; } }
    return rows;
  };
  function terminate(hard = false) {
    let rows; try { rows = collect(); } catch { report.cleanup.push({ action: 'census-unavailable' }); return; }
    for (const identity of [...owned.values()].reverse().concat(childIdentity || [])) {
      if (cleanupAt && Date.now() >= cleanupAt) { report.cleanup.push({ action: 'cleanup-budget-exhausted' }); break; }
      if (!rows.some(row => sameProcess(row, identity))) continue;
      try {
        if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(identity.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: Math.max(1, Math.min(1000, cleanupAt ? cleanupAt - Date.now() : 1000)) });
        else process.kill(identity.pid, hard ? 'SIGKILL' : 'SIGTERM');
        report.cleanup.push({ pid: identity.pid, action: hard ? 'force-stop' : 'graceful-stop' });
      } catch { /* Exit races are checked by the following census. */ }
    }
    persist();
  }
  function beginCleanup() {
    if (cleanupAt) return;
    cleanupAt = Date.now() + cleanupMs; report.cleanupDeadline = cleanupAt;
    hardTimer = setTimeout(() => { fail('HOSTED_CLEANUP_DEADLINE', 'cleanup'); terminate(true); finished = true; }, Math.max(1, cleanupMs - Math.min(2000, cleanupMs / 2)));
  }
  function fail(code, phase = report.phase) {
    if (!primary) { primary = { code: safeCode(code), phase: label(phase), at: new Date().toISOString() }; report.failure = primary; report.status = 'failed'; persist(); failRuntime(primary.code, primary.phase); }
    if (finalizing) return;
    beginCleanup();
    if (!stopTimer) stopTimer = setTimeout(() => terminate(false), Math.min(3000, Math.max(1, cleanupMs / 3)));
    if (child?.connected) { try { child.send({ hosted: id, type: 'abort', code: primary.code }, () => {}); } catch {} }
  }
  const abort = () => fail('HOSTED_CANCELLED');
  persist();
  try {
    guard = active ? null : await (options.acquirePower || acquireHostedPowerGuard)();
    if (guard) {
      report.sleepProtection = { platform: process.platform, scope: 'owned-supervisor', state: 'acquired', guardPid: guard.pid || null, acquiredAt: new Date().toISOString() }; persist();
      guard.onLost(() => { report.sleepProtection.state = 'lost'; report.sleepProtection.lostAt = new Date().toISOString(); fail('POWER_GUARD_LOST', 'power-guard'); });
    }
    if (primary) throw failure(primary.code, primary.phase);
    report.phase = 'discovery';
    const ceiling = options.budget ? Math.min(inherited, Date.now() + safePlan(options.budget).workMs) : inherited;
    if (options.budget) report.budgetCeiling = safePlan(options.budget);
    report.deadline = Math.min(report.deadline, ceiling);
    const configuration = { id, discoveryDeadline: report.deadline, parentDeadline: Number.isFinite(ceiling) ? ceiling : null, failurePath: evidence.path + '.worker-failure.json', diagnosticsPath: evidence.path + '.diagnostics.jsonl', root };
    const childEnvironment = options.autoProxy ? hostedProxyEnvironment(context.env) : context.env;
    child = spawn(process.execPath, args, { cwd: root, env: { ...childEnvironment, [KEY]: JSON.stringify(configuration) },
      shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: [options.stdin === 'inherit' ? 'inherit' : 'ignore', log.descriptor, log.descriptor, 'ipc'] });
    childIdentity = census().find(row => row.pid === child.pid);
    if (!childIdentity) fail('PROCESS_OWNERSHIP_UNVERIFIED');
    else { report.worker = { pid: childIdentity.pid, birth: childIdentity.birth, ...(childIdentity.identitySource ? { identitySource: childIdentity.identitySource } : {}),
      identitySha256: createHash('sha256').update(childIdentity.executable).digest('hex') }; persist(); }
    child.on('message', value => {
      if (value?.hosted !== id) return;
      if (value.type === 'checkpoint') {
        const prior = report.phases.at(-1); if (prior && !prior.endedAt) { prior.endedAt = new Date().toISOString(); prior.elapsedMs = performance.now() - monotonicStart - prior.startedMs; }
        report.phase = label(value.phase); report.progress = numbers(value.progress);
        report.phases.push({ phase: report.phase, startedAt: new Date().toISOString(), startedMs: performance.now() - monotonicStart }); persist();
      }
      if (value.type === 'freeze') {
        const plan = safePlan(value.plan);
        if (report.frozenPlan) { fail('WORKLOAD_ALREADY_FROZEN'); return; }
        report.frozenPlan = plan; report.phase = plan.phase;
        report.deadline = Math.min(ceiling, Number(value.deadline), Date.now() + plan.workMs); persist();
      }
      if (value.type === 'failure') fail(value.code || 'HOSTED_CHILD_FAILED', value.phase);
      if (value.type === 'cleanup') { beginCleanup(); persist(); }
      if (value.type === 'diagnostic-summary') { report.diagnostics = value.summary; persist(); }
      if (value.type === 'diagnostic-register') {
        Promise.resolve().then(() => dispatchHostedDiagnosticRequest(value.request)).then(async handled => {
          if (!handled) await registerParentDiagnosticRequest(value.request);
          if (child.connected) child.send({ hosted: id, type: 'diagnostic-ack', id: value.request.id }, () => {});
        }).catch(() => fail('HOSTED_DIAGNOSTIC_REGISTRATION_FAILED', 'diagnostic-register'));
      }
      if (value.type === 'owned-process') {
        try { const rows = collect(), row = rows.find(item => sameProcess(item, value.identity));
          if (row && (row.ppid === child.pid || owned.has(row.ppid))) {
            owned.set(row.pid, row); persist();
            if (child.connected) child.send({ hosted: id, type: 'owned-ack', pid: row.pid }, () => {});
          }
          else fail('PROCESS_OWNERSHIP_UNVERIFIED');
        } catch { fail('PROCESS_OWNERSHIP_UNVERIFIED'); }
      }
    });
    let exitCode, childError = false;
    child.once('error', () => { childError = true; fail('HOSTED_CHILD_START_FAILED'); finished = true; });
    child.once('close', code => { exitCode = code ?? 1; finished = true; });
    signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort();
    if (options.budget) report.deadline = ceiling;
    heartbeat = setInterval(() => {
      report.heartbeats++; report.lastHeartbeatAt = new Date().toISOString(); persist();
      const remaining = Math.max(0, (cleanupAt || report.deadline) - Date.now());
      (options.log || console.log)(`${report.name}: ${report.phase}, ${report.progress?.completed ?? 0}/${report.progress?.total ?? '?'} completed, ${Math.round((Date.now() - Date.parse(report.startedAt)) / 1000)}s elapsed, ${Math.ceil(remaining / 1000)}s remaining, deadline ${new Date(cleanupAt || report.deadline).toISOString()}`);
    }, heartbeatMs);
    let lastPoll = Date.now(), lastCensus = 0;
    watch = setInterval(() => {
      const current = Date.now();
      if (current - lastPoll > positive(options.pauseThresholdMs, 5000)) { report.hostPause = { gapMs: current - lastPoll, observedAt: new Date(current).toISOString() }; fail('HOST_PAUSE_DETECTED', report.phase); }
      lastPoll = current;
      if (current - lastCensus >= 500) { try { collect(); } catch { fail('PROCESS_CENSUS_FAILED'); } lastCensus = current; }
      if (!cleanupAt && Date.now() >= report.deadline) fail(report.frozenPlan || report.budgetCeiling ? 'HOSTED_WORK_DEADLINE' : 'HOSTED_DISCOVERY_DEADLINE');
    }, Math.min(100, positive(options.pollMs, 100)));
    while (!finished) await sleep(10);
    if (childError || exitCode !== 0) fail(primary?.code || 'HOSTED_CHILD_FAILED');
    let rows = collect();
    const tracked = () => [...owned.values(), ...(childIdentity ? [childIdentity] : [])];
    if (tracked().some(identity => rows.some(row => sameProcess(row, identity)))) {
      fail('HOSTED_FORCED_CLEANUP', 'cleanup');
      beginCleanup(); terminate(false);
      while (Date.now() < cleanupAt && tracked().some(identity => rows.some(row => sameProcess(row, identity)))) { await sleep(25); rows = collect(); }
      terminate(true); rows = collect();
      if (tracked().some(identity => rows.some(row => sameProcess(row, identity)))) fail('HOSTED_CLEANUP_INCOMPLETE', 'cleanup');
    }
    report.status = primary ? 'failed' : 'passed';
    report.evidenceFinalized = !tracked().some(identity => rows.some(row => sameProcess(row, identity)));
    return result = { exitCode: primary ? 1 : 0, reason: primary?.code || null, failure: primary || null, supervisionPath: evidence.path, evidenceFinalized: report.evidenceFinalized };
  } catch (error) {
    if (report.sleepProtection.state === 'pending') report.sleepProtection.state = 'unavailable';
    fail(error?.code || 'HOSTED_SUPERVISOR_FAILED'); terminate(true);
    report.evidenceFinalized = false;
    return result = { exitCode: 1, reason: primary.code, supervisionPath: evidence.path, evidenceFinalized: false };
  } finally {
    finalizing = true;
    clearInterval(heartbeat); clearInterval(watch); clearTimeout(stopTimer); clearTimeout(hardTimer); signal?.removeEventListener('abort', abort);
    if (guard) {
      let timer;
      try {
        await Promise.race([guard.close(), new Promise((_, reject) => { timer = setTimeout(() => reject(failure('POWER_GUARD_CLEANUP_FAILED', 'cleanup')), Math.max(1, Math.min(cleanupMs, cleanupAt ? cleanupAt - Date.now() : cleanupMs))); })]);
        report.sleepProtection.state = report.sleepProtection.state === 'lost' ? 'lost-and-released' : 'released'; report.sleepProtection.releasedAt = new Date().toISOString();
      } catch { report.sleepProtection.state = 'release-failed'; fail('POWER_GUARD_CLEANUP_FAILED', 'cleanup'); } finally { clearTimeout(timer); }
    }
    report.ownedProcesses = [...owned.values()].map(row => ({ pid: row.pid, birth: row.birth, ...(row.identitySource ? { identitySource: row.identitySource } : {}),
      identitySha256: createHash('sha256').update(row.executable).digest('hex') }));
    report.status = primary ? 'failed' : report.status; report.endedAt = new Date().toISOString();
    report.wallElapsedMs = Date.now() - Date.parse(report.startedAt); report.monotonicElapsedMs = performance.now() - monotonicStart; persist();
    if (primary && result) { result.exitCode = 1; result.reason = primary.code; }
    closeSync(log.descriptor); closeSync(evidence.descriptor);
  }
}

export async function superviseHostedCli({ name, root, output, budget, signal, stdin } = {}, work) {
  if (active) { if (budget) freezeHostedWorkload(budget); return work(active); }
  let configuration;
  try { if (process.env[KEY] && process.send) configuration = JSON.parse(process.env[KEY]); } catch { throw failure('INVALID_SUPERVISOR_CONTEXT', name); }
  if (configuration) {
    active = workerRuntime(configuration);
    let diagnostics;
    try { diagnostics = installHostedDiagnostics({root: configuration.root || root || process.cwd(), output: configuration.diagnosticsPath,
      runtime: () => active, onFailure: code => failRuntime(code, 'diagnostics'), registerRequest:registerParentDiagnosticRequest }); }
    catch (error) { failRuntime(error.code || 'HOSTED_DIAGNOSTICS_INITIALIZATION_FAILED', 'diagnostics'); active.dispose(); active = undefined; throw error; }
    try { if (budget) freezeHostedWorkload(budget); return await work(active); }
    catch (error) { failRuntime(error?.code || 'HOSTED_CHILD_FAILED', name); throw error; }
    finally {
      try {
        if (!active.parentLost && active.registrations.size) await hostedCleanup('ownership-registration', () => Promise.all([...active.registrations.values()].map(value => value.promise)));
      } finally {
        try { const summary = diagnostics.close(); send({type:'diagnostic-summary',summary}); }
        finally { active.dispose(); active = undefined; if (process.connected) process.disconnect(); }
      }
    }
  }
  const actualRoot = resolve(root || process.cwd());
  const evidence = output || join(actualRoot, '.private/verification/supervision', randomUUID() + '.json');
  const controller = new AbortController(), interrupt = () => controller.abort();
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt);
  try {
    const result = await runSupervisedChild({ root: actualRoot, env: process.env }, [...process.execArgv, ...process.argv.slice(1)], evidence + '.process.log', combined,
      { name, evidenceOutput: evidence, budget, stdin, autoProxy: true });
    console.log(`${label(name)}: ${result.exitCode === 0 ? 'passed' : 'failed'}${result.reason ? ` (${safeCode(result.reason)})` : ''}; evidence ${result.supervisionPath}`);
    return result;
  }
  finally { process.off('SIGINT', interrupt); process.off('SIGTERM', interrupt); }
}
