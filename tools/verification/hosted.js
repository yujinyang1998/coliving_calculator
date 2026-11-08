import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { apiBudget, cloudDiagnosticsBudget, cloudPreflightBudget, composeHostedBudgets, productionUiBudget, stagingUiBudget, CLOUD_DIAGNOSTIC_READINESS_MS, DISCOVERY_MS, PERSISTED_LOG_VISIBILITY_MS } from './hosted-budget.js';
import { boundedHostedOperation, hostedCheckpoint, hostedRuntime, recordHostedFailure, runSupervisedChild, superviseHostedCli } from './hosted-runtime.js';
import { privateEvidencePath } from './capture-cloud-cpu.js';
import { diagnosticSnapshot, setHostedDiagnosticRequestHandler } from './hosted-diagnostics.js';
import { startHostedCloudDiagnostics } from './hosted-cloud-diagnostics.js';
import { readHostedClientEvidence } from './hosted-client-evidence.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const usage = 'npm run verify:hosted -- [--target all|staging|production] [--diagnose [--preflight-only]]. Full read-only deployed account checks; diagnostics require a ready Cloudflare collector for each selected environment. Preflight-only checks collector readiness and cleanup without account journeys. No financial writes, deployments or automatic retries.';
const failureCode = (value, fallback = 'HOSTED_SUITE_STOPPED') => typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(value) ? value : fallback;
const collectorSummary = value => Object.fromEntries(['status', 'failureCode', 'ready', 'requestsRegistered', 'complete',
  'evidenceFinalized', 'journeyFailed', 'startedAt', 'readyAt', 'endedAt', 'remoteCleanup', 'failureDetails',
  'nativeCoverage', 'liveTailCoverage', 'reconciliation', 'ingress', 'shutdownMode', 'drainComplete', 'attachmentWaitMs', 'tailIdentitySha256'].filter(key => value?.[key] !== undefined).map(key => [key, value[key]]));
export function parseHostedSuiteArguments(args) {
  if (args.length === 1 && args[0] === '--help') return { help: true };
  const options = { target: 'all' }, seen = new Set();
  for (let index = 0; index < args.length; index++) {
    const key = args[index]; if (seen.has(key)) throw Error(usage); seen.add(key);
    if (key === '--diagnose') options.diagnose = true;
    else if (key === '--preflight-only') options.preflightOnly = true;
    else if (key === '--target' && ['all', 'staging', 'production'].includes(args[index + 1])) options.target = args[++index];
    else throw Error(usage);
  }
  if (options.preflightOnly && !options.diagnose) throw Error(usage);
  return options;
}

export function hostedSuitePlan(target, { diagnose = false, preflightOnly = false } = {}) {
  if (!['all', 'staging', 'production'].includes(target)) throw Error(usage);
  if (preflightOnly && !diagnose) throw Error(usage);
  const diagnosticTargets = target === 'all' ? ['staging', 'production'] : [target];
  if (preflightOnly) return { steps: [], diagnosticTargets, budget: cloudPreflightBudget(diagnosticTargets.length, { persistedAccess: true }) };
  const steps = [];
  if (target !== 'production') {
    // This coordinator ceiling is frozen before children start. The API child
    // freezes its exact workload using its existing inventory discovery reads.
    steps.push({ id: 'staging-api', script: 'tools/verification/billing-v3-hosted.js', budget: apiBudget({ periods: 100 }) });
    steps.push({ id: 'staging-ui', script: 'tests/e2e/billing-v3-hosted-ui.mjs', budget: stagingUiBudget() });
  }
  if (target !== 'staging') steps.push({ id: 'production-ui', script: 'tools/verification/production-hosted.mjs', budget: productionUiBudget() });
  const persistedRequests = steps.reduce((sum, step) => sum + (step.budget.counts?.requests ?? step.budget.workload.http + step.budget.workload.backup), 0);
  const diagnostics = diagnose ? cloudDiagnosticsBudget(diagnosticTargets.length, { persistedAccess: true, persistedRequests }) : null;
  const budget = composeHostedBudgets('hosted-account-suite', steps.map(step => step.budget), diagnostics?.workload || {},
    DISCOVERY_MS * steps.length + (diagnostics?.fixedMs || 0));
  return { steps, diagnosticTargets: diagnose ? diagnosticTargets : [], budget: { ...budget,
    ...(diagnostics ? { counts: diagnostics.counts } : {}), discoveryPeriodCeiling: target === 'production' ? undefined : 100 } };
}

export async function runHostedSuite(options, { root = ROOT, env = process.env, child = runSupervisedChild, log = console.log,
  startDiagnostics = startHostedCloudDiagnostics, snapshot = diagnosticSnapshot, setRequestHandler = setHostedDiagnosticRequestHandler,
  readClients = readHostedClientEvidence, wait = pause, now = Date.now } = {}) {
  const { steps, budget, diagnosticTargets } = hostedSuitePlan(options.target, options);
  const output = privateEvidencePath(root, options.output), directory = dirname(output);
  const report = { formatVersion: 1, kind: options.preflightOnly ? 'hosted-cloud-preflight' : 'hosted-read-only-account-suite', target: options.target,
    ...(options.preflightOnly ? { scope: 'cloud-collector-preflight', accountVerification: 'not-run' } : {}),
    status: 'running', startedAt: new Date().toISOString(), verification: { budget }, steps: [],
    cloudDiagnostics: { requested: !!options.diagnose, status: options.diagnose ? 'running' : 'disabled', collectors: [] } };
  const save = () => writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { mode: 0o600, flag: 'w' });
  // Reserve once; subsequent progress updates belong only to this run.
  writeFileSync(output, '', { flag: 'wx', mode: 0o600 }); save();
  const collectors = new Map(); let disposeHandler, phase = 'hosted-suite';
  const fail = (code, phase) => {
    report.status = 'failed'; report.failure ||= failureCode(code); report.failurePhase ||= phase;
    recordHostedFailure(report.failure, report.failurePhase); save();
  };
  const collectorFailure = () => [...collectors.values()].map(({ handle }) => handle.snapshot()).find(value => value.status === 'failed');
  try {
    if (options.diagnose) {
      const prepareCollectors = async () => {
        disposeHandler = setRequestHandler(async request => {
          const entry = collectors.get(request.target);
          if (!entry) throw Object.assign(Error('CLOUD_DIAGNOSTIC_TARGET_UNAVAILABLE'), { code: 'CLOUD_DIAGNOSTIC_TARGET_UNAVAILABLE' });
          await entry.handle.registerRequest(request);
        });
        for (const target of diagnosticTargets) {
          phase = `${target}-diagnostic-readiness`;
          hostedCheckpoint(phase, { completed: collectors.size, total: diagnosticTargets.length });
          const file = join(directory, `${target}.cloud-diagnostics.json`);
          const handle = await startDiagnostics({ root, env, output: file, target, signal: hostedRuntime()?.signal, log, reconcilePersisted: true });
          const entry = { target, output: basename(file), handle }; collectors.set(target, entry);
          report.cloudDiagnostics.collectors.push({ target, output: entry.output, status: 'running', ready: false }); save();
          await boundedHostedOperation(() => handle.ready(), { timeoutMs: CLOUD_DIAGNOSTIC_READINESS_MS, name: `${target}-diagnostic-readiness` });
          const ready = handle.snapshot();
          if (ready.ready !== true || ready.status === 'failed') throw Object.assign(Error('HOSTED_CLOUD_READINESS_UNVERIFIED'),
            { code: ready.failureCode || 'HOSTED_CLOUD_READINESS_UNVERIFIED' });
          Object.assign(report.cloudDiagnostics.collectors.at(-1), collectorSummary(ready)); save();
        }
      };
      if (options.preflightOnly) await boundedHostedOperation(prepareCollectors,
        { timeoutMs: DISCOVERY_MS, name: 'cloud-preflight-discovery' });
      else await prepareCollectors();
    }
    for (const [index, step] of steps.entries()) {
      phase = step.id;
      hostedCheckpoint(step.id, { completed: index, total: steps.length });
      log(`[${index + 1}/${steps.length}] ${step.id}`);
      const file = join(directory, `${step.id}.json`);
      const signals = [hostedRuntime()?.signal, ...[...collectors.values()].map(({ handle }) => handle.signal)].filter(Boolean);
      const result = await child({ root, env }, [resolve(root, step.script), '--output', file],
        join(directory, `${step.id}.process.log`), signals.length ? AbortSignal.any(signals) : undefined,
        { budget: { ...step.budget, workMs: step.budget.workMs + DISCOVERY_MS, timeoutMs: step.budget.timeoutMs + DISCOVERY_MS } });
      let saved, reportUnavailable = false;
      try { saved = JSON.parse(readFileSync(file, 'utf8')); } catch { reportUnavailable = true; }
      const diagnosticFailure = collectorFailure();
      const passed = result.exitCode === 0 && result.evidenceFinalized !== false && saved?.status === 'passed' && !diagnosticFailure;
      const reason = passed ? undefined : failureCode(hostedRuntime()?.primaryFailure?.code || result.failure?.code || diagnosticFailure?.failureCode || result.reason || saved?.failure,
        reportUnavailable ? 'HOSTED_CHILD_REPORT_UNAVAILABLE' : result.evidenceFinalized === false ? 'HOSTED_EVIDENCE_INCOMPLETE' : 'HOSTED_CHILD_FAILED');
      report.steps.push({ id: step.id, status: passed ? 'passed' : 'failed', exitCode: result.exitCode,
        ...(reason ? { failure: reason } : {}), ...(result.evidenceFinalized === undefined ? {} : { evidenceFinalized: result.evidenceFinalized }),
        counts: saved?.counts || saved?.counters, preservationPassed: saved?.checks?.some(row =>
          /(?:no-ledger-changes|no-state-change|unchanged|preserved)/.test(row.id) && row.passed) || false });
      save();
      if (!passed) { fail(reason, step.id); break; }
    }
    if (report.status === 'running' && !options.preflightOnly && [...collectors.values()].some(({ handle }) => handle.missingRequestIds?.().length)) {
      phase = 'cloud-persisted-reconciliation';
      const clientSignals = [hostedRuntime()?.signal, ...[...collectors.values()].map(({ handle }) => handle.signal)].filter(Boolean);
      const clients = await boundedHostedOperation(activeSignal => readClients(steps.map(step => join(directory,
        `${step.id}.process.log.supervision.json.diagnostics.jsonl`)), { signal: activeSignal }), {
        name: 'cloud-client-evidence', timeoutMs: 10000, ...(clientSignals.length ? { signal: AbortSignal.any(clientSignals) } : {}) });
      const missing = [...collectors.values()].flatMap(({ handle }) => handle.missingRequestIds());
      if (missing.length > budget.counts.persistedMaximumQueries || missing.some(id => !clients.get(id)?.complete))
        throw Object.assign(Error('HOSTED_PERSISTED_CLIENT_INCOMPLETE'), { code: 'HOSTED_PERSISTED_CLIENT_INCOMPLETE' });
      const waitMs = Math.min(PERSISTED_LOG_VISIBILITY_MS, Math.max(0, ...missing.map(id => Date.parse(clients.get(id).endedAt) + PERSISTED_LOG_VISIBILITY_MS - now())));
      report.cloudDiagnostics.reconciliation = { status: 'waiting', liveMissing: missing.length, visibilityWaitMs: waitMs }; save();
      hostedCheckpoint(phase, { completed: 0, total: missing.length });
      const signals = [hostedRuntime()?.signal, ...[...collectors.values()].map(({ handle }) => handle.signal)].filter(Boolean);
      await boundedHostedOperation(activeSignal => wait(waitMs, undefined, { signal: activeSignal }), {
        name: phase, timeoutMs: PERSISTED_LOG_VISIBILITY_MS + 1000, ...(signals.length ? { signal: AbortSignal.any(signals) } : {}) });
      report.cloudDiagnostics.reconciliation.status = 'querying'; save();
      let completed = 0;
      for (const { handle } of collectors.values()) {
        const reconciled = await handle.reconcile(clients);
        completed += reconciled.reconciliation.recovered;
        hostedCheckpoint(phase, { completed, total: missing.length });
      }
      report.cloudDiagnostics.reconciliation.status = 'completed'; report.cloudDiagnostics.reconciliation.recovered = completed; save();
    }
    if (report.status === 'running') report.status = 'passed';
  } catch (error) { fail(hostedRuntime()?.primaryFailure?.code || collectorFailure()?.failureCode || error?.code, phase); }
  finally {
    if (collectors.size) {
      const results = await Promise.allSettled([...collectors.values()].map(async ({ target, handle }) => {
        const result = await boundedHostedOperation(() => handle.finalize({ failed: report.status === 'failed' }),
          { timeoutMs: 15000, name: `${target}-diagnostic-finalize`, cleanup: true });
        const entry = report.cloudDiagnostics.collectors.find(value => value.target === target);
        Object.assign(entry, collectorSummary(result.report), { evidenceFinalized: result.evidenceFinalized });
        if (result.exitCode !== 0 || !result.evidenceFinalized || result.report?.status !== 'passed'
          || options.preflightOnly && (result.report?.ready !== true || result.report?.complete !== true || result.report?.remoteCleanup !== 'deleted'))
          throw Object.assign(Error('CLOUD_DIAGNOSTIC_INCOMPLETE'), { code: result.report?.failureCode || 'CLOUD_DIAGNOSTIC_INCOMPLETE' });
      }));
      for (const [index, result] of results.entries()) if (result.status === 'rejected') {
        const target = [...collectors.keys()][index], code = failureCode(result.reason?.code, 'CLOUD_DIAGNOSTIC_FINALIZE_FAILED');
        report.cloudDiagnostics.collectors[index].status = 'failed';
        report.cloudDiagnostics.collectors[index].failureCode ||= code;
        report.cloudDiagnostics.collectors[index].evidenceFinalized ??= false;
        report.cleanupFailures ||= []; report.cleanupFailures.push({ target, code }); fail(code, `${target}-diagnostic-finalize`);
      }
    }
    if (options.diagnose) report.cloudDiagnostics.status = report.cloudDiagnostics.collectors.length === diagnosticTargets.length
      && report.cloudDiagnostics.collectors.every(value => value.status === 'passed' && value.ready === true && value.evidenceFinalized) ? 'passed' : 'failed';
    disposeHandler?.(); report.diagnostics = snapshot(); report.endedAt = new Date().toISOString(); save();
  }
  log(`${options.preflightOnly ? 'Cloud preflight' : 'Hosted accounts'} ${report.status}${report.failure ? ` (${report.failure})` : ''}. Private evidence: ${directory}`);
  return { exitCode: report.status === 'passed' ? 0 : 1, report, directory };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseHostedSuiteArguments(process.argv.slice(2));
    if (options.help) console.log(usage);
    else {
      // The supervisor's worker inherits this chosen output through the args so
      // parent and worker cannot accidentally reserve different evidence runs.
      options.output = process.env.COLIVING_HOSTED_SUITE_OUTPUT || `.private/verification/hosted/${randomUUID()}/summary.json`;
      process.env.COLIVING_HOSTED_SUITE_OUTPUT = options.output;
      process.exitCode = (await superviseHostedCli({ name: options.preflightOnly ? 'hosted-cloud-preflight' : 'hosted-accounts', root: ROOT, output: options.output,
        budget: hostedSuitePlan(options.target, options).budget }, () => runHostedSuite(options))).exitCode;
    }
  } catch { console.error('Hosted account verification stopped. Inspect private supervision evidence and local setup.'); process.exitCode = 1; }
}
