import { lookup as dnsLookup } from 'node:dns/promises';
import { connect as tcpConnect } from 'node:net';
import { connect as secureConnect } from 'node:tls';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHostedBudget, DISCOVERY_MS } from './hosted-budget.js';
import { boundedHostedOperation, freezeHostedWorkload, hostedCheckpoint, hostedCleanup, recordHostedFailure, superviseHostedCli } from './hosted-runtime.js';
import { safeTransportError } from './hosted-diagnostics.js';
import { readHostedDiagnosticTarget } from './hosted-cloud-diagnostics.js';
import { privateEvidencePath } from './capture-cloud-cpu.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const failure = code => Object.assign(Error(code), { code });
const bytes = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const curveProfiles = { classical: 'X25519:P-256:P-384', compact: '?X25519MLKEM768:DEFAULT', 'without-hybrid': 'DEFAULT:-X25519MLKEM768' };
const groups = new Set(['X25519MLKEM768','X25519','X448','prime256v1','secp384r1','secp521r1']);
export function parseHostedTlsArguments(args) {
  const options = { target: 'all', profile: 'default' }, seen = new Set();
  for (let index = 0; index < args.length; index++) {
    const key = args[index], value = args[++index];
    if (seen.has(key) || !(key === '--target' && ['all','staging','production','control'].includes(value)
      || key === '--profile' && ['default','classical','compact','without-hybrid'].includes(value))) throw failure('HOSTED_TLS_ARGUMENTS_INVALID');
    seen.add(key); options[key.slice(2)] = value;
  }
  return options;
}
export function hostedTlsPlan(target, profile) {
  if (!['all','staging','production','control'].includes(target) || !['default','classical','compact','without-hybrid'].includes(profile)) throw failure('HOSTED_TLS_ARGUMENTS_INVALID');
  const targets = target === 'all' ? ['staging','production','control'] : [target];
  return { targets, ...buildHostedBudget('hosted-tls-check', { http: targets.length * 2 }) };
}

/** TLS-only comparison: no HTTP writes, credentials, proxy changes or retries. */
export async function runHostedTlsCheck(options, { root = ROOT, env = process.env, lookup = dnsLookup,
  connectTcp = tcpConnect, connectTls = secureConnect, readTarget = readHostedDiagnosticTarget,
  operationMs = 10000, closeMs = 3000, cleanupMs = 15000, log = console.log } = {}) {
  const plan = hostedTlsPlan(options.target, options.profile), path = privateEvidencePath(root, options.output);
  const report = { formatVersion: 1, kind: 'hosted-tls-only', status: 'running', profile: options.profile,
    route: 'raw-tcp-with-host-resolution', node: process.versions.node, openssl: process.versions.openssl,
    startedAt: new Date().toISOString(), workload: plan, targets: [], cleanup: { complete: false } };
  writeFileSync(path, '', { flag: 'wx', mode: 0o600 });
  const owned = new Set(), hosts = new Map(), save = () => writeFileSync(path, JSON.stringify(report, null, 2) + '\n');
  const fail = (error, row) => {
    const code = ['HOSTED_OPERATION_TIMEOUT','HOSTED_CANCELLED','HOSTED_WORK_DEADLINE'].includes(error?.code) ? error.code : 'HOSTED_TLS_CONNECTION_FAILED';
    report.status = 'failed'; report.primaryFailure ||= { code, target: row?.target || 'discovery', ...safeTransportError(error) };
    if (row) { row.status = 'failed'; row.failure ||= { phase: row.phase, ...safeTransportError(error) }; }
    save(); recordHostedFailure(code, 'tls-check');
  };
  const closeOwned = async sockets => {
    await Promise.all(sockets.map(socket => new Promise(done => {
      if (!owned.has(socket)) return done();
      socket.once('close', () => { owned.delete(socket); done(); }); socket.destroy();
    })));
  };
  save();
  try {
    await boundedHostedOperation(async () => {
      for (const target of plan.targets) {
        hostedCheckpoint('tls-dns-discovery', { completed: report.targets.length, total: plan.targets.length });
        const host = target === 'control' ? 'api.cloudflare.com' : new URL(readTarget(root, target, env).origin).hostname;
        hosts.set(target, host);
        const row = { target, status: 'discovered', phase: 'dns', events: [] }; report.targets.push(row); save();
        try {
          const answers = await lookup(host, { all: true });
          if (!answers.length || answers.length > 32) throw failure('HOSTED_TLS_DNS_INVALID');
          row.dns = { count: answers.length, ipv4: answers.filter(item => item.family === 4).length,
            ipv6: answers.filter(item => item.family === 6).length, fakeIpPresent: answers.some(item => /^198\.(?:18|19)\./.test(item.address)) };
          save();
        } catch (error) { fail(error, row); throw error; }
      }
    }, { name: 'tls-dns-discovery', timeoutMs: DISCOVERY_MS });
    freezeHostedWorkload(plan);
    for (const [index, row] of report.targets.entries()) {
      hostedCheckpoint('tls-handshake', { completed: index, total: plan.targets.length });
      const began = performance.now(), sockets = []; let tcp, secure;
      const event = stage => { row.phase = stage; row.events.push({ stage, elapsedMs: performance.now() - began }); save(); };
      const own = socket => { sockets.push(socket); owned.add(socket); socket.once('close', () => owned.delete(socket)); return socket; };
      try {
        await boundedHostedOperation(async signal => {
          await new Promise((done, reject) => {
            let settled = false;
            const abort = () => finish(signal.reason || failure('HOSTED_CANCELLED'));
            const finish = error => {
              if (settled) return; settled = true; signal.removeEventListener('abort', abort);
              if (error) { fail(error, row); reject(error); } else done();
            };
            signal.addEventListener('abort', abort, { once: true });
            if (signal.aborted) { abort(); return; }
            try { event('tcp-start'); tcp = own(connectTcp({ host: hosts.get(row.target), port: 443 })); }
            catch (error) { finish(error); return; }
            tcp.on('error', finish);
            tcp.once('lookup', error => { if (!settled && !signal.aborted && !error) event('dns-resolved'); });
            tcp.once('connect', () => {
              if (settled) return; if (signal.aborted) { abort(); return; }
              event('tcp-connected');
              try {
                event('tls-start');
                secure = own(connectTls({ socket: tcp, servername: hosts.get(row.target), rejectUnauthorized: true,
                  ALPNProtocols: ['http/1.1'], ...(curveProfiles[options.profile] ? { ecdhCurve: curveProfiles[options.profile] } : {}) }));
                // The TLS wrapper now owns the transport handle. Destroying
                // both wrappers races native TLS reads against the raw close.
                owned.delete(tcp);
                secure.on('error', finish);
                secure.once('secureConnect', () => { if (settled) return; if (signal.aborted) { abort(); return; } event('tls-established');
                  const protocol = secure.getProtocol?.(); if (['TLSv1.2','TLSv1.3'].includes(protocol)) row.tlsProtocol = protocol;
                  let group; try { group = secure.getEphemeralKeyInfo?.()?.name; } catch { /* Unavailable group remains unknown. */ }
                  row.negotiatedGroup = groups.has(group) ? group : null; finish(); });
                secure.once('close', () => { if (row.phase !== 'tls-established') finish(failure('HOSTED_TLS_EARLY_CLOSE')); });
              } catch (error) { finish(error); }
            });
          });
          await boundedHostedOperation(() => closeOwned(sockets), { name: 'tls-socket-close', timeoutMs: closeMs });
        }, { name: 'tls-handshake', timeoutMs: operationMs });
        row.status = 'passed'; row.elapsedMs = performance.now() - began;
      } catch (error) { fail(error, row); break; }
      finally { row.bytesRead = bytes(tcp?.bytesRead); row.bytesWritten = bytes(tcp?.bytesWritten); save(); }
    }
    if (report.status === 'running') report.status = 'passed';
  } catch (error) { if (!report.primaryFailure) fail(error); }
  finally {
    try { await hostedCleanup('tls-owned-sockets', () => closeOwned([...owned]), { timeoutMs: Math.min(15000, cleanupMs) }); report.cleanup.complete = true; }
    catch (error) { fail(error); report.cleanup.complete = false; }
    report.endedAt = new Date().toISOString(); save();
  }
  log(`TLS-only ${report.status}; profile ${options.profile}.`);
  return { exitCode: report.status === 'passed' ? 0 : 1, report };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseHostedTlsArguments(process.argv.slice(2));
    options.output = process.env.COLIVING_HOSTED_TLS_OUTPUT || `.private/verification/tls/${randomUUID()}/summary.json`;
    process.env.COLIVING_HOSTED_TLS_OUTPUT = options.output;
    process.exitCode = (await superviseHostedCli({ root: ROOT, name: 'hosted-tls-only', output: options.output }, () => runHostedTlsCheck(options))).exitCode;
  } catch { console.error('TLS-only check stopped; inspect private supervision evidence.'); process.exitCode = 1; }
}
