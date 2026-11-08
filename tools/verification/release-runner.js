import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { privateEvidencePath } from './capture-cloud-cpu.js';
import { buildHostedBudget, composeHostedBudgets, releaseStageBudgets, CLEANUP_MS, DISCOVERY_MS } from './hosted-budget.js';
import { boundedHostedOperation, freezeHostedWorkload, hostedCheckpoint, hostedCleanup, runtimeSnapshot } from './hosted-runtime.js';

export const digest = value => createHash('sha256').update(typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest('hex');
export const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
export function saveNew(path, value) { writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); }
const sourceOnly = proof => digest({ files: proof.files, inputs: proof.inputs, runtime: proof.runtime });
const runIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,63}$/;

function lockRun(root, runId) {
  const file = privateEvidencePath(root, '.private/verification/release-lock.json');
  if (existsSync(file)) {
    const prior = readJson(file);
    if (!Number.isSafeInteger(prior.pid) || !runIdPattern.test(prior.runId || '')) throw Error('Inspect the existing release lock before continuing.');
    try { process.kill(prior.pid, 0); throw Error('Another release coordinator is running.'); }
    catch (error) { if (error.code !== 'ESRCH') throw error; }
    unlinkSync(file);
  }
  saveNew(file, { pid: process.pid, runId });
  return () => unlinkSync(file);
}

function evidence(root, paths) {
  return paths.map(path => {
    privateEvidencePath(root, path.endsWith('.json') ? path : path + '.json');
    const file = resolve(root, path);
    if (!lstatSync(file).isFile() || lstatSync(file).isSymbolicLink()) throw Error('Release evidence must be a regular private file.');
    return { path: relative(root, file).replaceAll('\\', '/'), sha256: digest(readFileSync(file)) };
  });
}

function attemptFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = join(directory, entry.name);
    if (entry.isDirectory()) return attemptFiles(file);
    if (entry.isFile() && entry.name !== 'completed.json') return [file];
    if (entry.isFile()) return [];
    throw Error('Linked release evidence is not supported.');
  });
}

/** Checkpoints are append-only. No financial command or upload is retried by
 * this driver, including when a process died before it saved its result. */
export async function executeRelease({ root, context, plan, planPath, resume, stages, provenance, log = console.log, signal,
  cleanupTimeoutMs = CLEANUP_MS }) {
  const runId = resume || `${new Date().toISOString().replace(/[-:.TZ]/g, '')}-${randomUUID().slice(0, 8)}`;
  if (!runIdPattern.test(runId)) throw Error('Choose a release run ID from this workspace.');
  const marker = privateEvidencePath(root, `.private/verification/releases/${runId}/run.json`), directory = dirname(marker);
  const unlock = lockRun(root, runId);
  let report, attemptDirectory;
  try {
    hostedCheckpoint('release-discovery');
    let proof = provenance(), observation = await boundedHostedOperation(() => context.observe(), {
      timeoutMs: DISCOVERY_MS, name: 'release-discovery', signal,
    });
    const workload = context.getWorkload ? await context.getWorkload() : { periods: 1 };
    const sourceFiles = Object.keys(proof.files || {}).length, assetFiles = Object.keys(proof.assets || {}).length;
    const original = resume ? readJson(marker) : { formatVersion: 1, runId, createdAt: new Date().toISOString(), planSha256: digest(plan), sourceSha256: sourceOnly(proof) };
    if (original.planSha256 !== digest(plan) || original.sourceSha256 !== sourceOnly(proof)) throw Error('Release source, runtime or plan inputs changed. Start a new run.');
    const records = readdirSync(directory).filter(name => /^attempt-\d{4}$/.test(name)).sort().map(name => {
      const dir = join(directory, name), started = readJson(join(dir, 'started.json'));
      return { dir, started, completed: existsSync(join(dir, 'completed.json')) ? readJson(join(dir, 'completed.json')) : null };
    });
    const completed = [];
    for (const entry of records) {
      for (const item of entry.completed?.outputs || []) {
        if (evidence(root, [item.path])[0].sha256 !== item.sha256) throw Error('Retained release evidence changed. Inspect the original run.');
      }
      if (entry.completed?.status === 'passed') {
        if (stages[completed.length]?.id !== entry.started.stage) throw Error('Release checkpoint order is invalid.');
        completed.push(entry);
      } else if (stages.find(stage => stage.id === entry.started.stage)?.mutates) {
        throw Error('An interrupted write or upload requires state and receipt review; automatic replay is refused. Start a reviewed new run.');
      }
    }
    const last = completed.at(-1)?.completed;
    const interrupted = records.find(entry => !entry.completed);
    if (!last && interrupted && (interrupted.started.provenance !== proof.sha256 || digest(interrupted.started.observation) !== digest(observation))) {
      throw Error('Staging or release inputs changed during the interrupted step. Start a new run.');
    }
    if (last && (last.provenance !== proof.sha256 || digest(last.observation) !== digest(observation))) {
      throw Error('Source, assets, deployment or staging data changed since the checkpoint. Start a new run.');
    }
    const remaining = stages.slice(completed.length);
    const periodGrowth = remaining.some(stage => stage.id === 'financial') ? 2 : 0;
    const budgets = releaseStageBudgets({ ...workload, periodGrowth, sourceFiles, assetFiles });
    stages = stages.map(stage => ({ ...stage, budget: stage.budget || budgets[stage.id] || buildHostedBudget(`release-${stage.id}`, { http: 8 }) }));
    const budget = composeHostedBudgets('release', stages.slice(completed.length).map(stage => stage.budget), {
      http: 5 * (1 + 2 * remaining.length), dom: (sourceFiles + assetFiles) * (1 + 3 * remaining.length),
    });
    freezeHostedWorkload(budget);
    if (!resume) saveNew(marker, original);
    // Failed/incomplete captures are never dropped from the final CPU assessment.
    const retainedDirectories = records.map(entry => entry.dir);
    let number = records.length;
    const previousFailures = records.filter(entry => entry.completed?.status === 'failed').length;
    report = { formatVersion: 1, runId, status: 'running', scope: 'Pinned staging acceptance. Free capacity, physical devices and production promotion are separate.',
      planPath: relative(root, planPath), previousFailures, budget, steps: completed.map(entry => ({ id: entry.started.stage, status: 'passed', reused: true })) };
    for (const stage of stages.slice(completed.length)) {
      signal?.throwIfAborted();
      hostedCheckpoint(`release-${stage.id}-precheck`);
      const current = provenance();
      if (current.sha256 !== proof.sha256 || digest(await boundedHostedOperation(() => context.observe(), {
        name: `release-${stage.id}-precheck`, signal,
      })) !== digest(observation)) throw Error('Release inputs or staging changed between steps.');
      attemptDirectory = join(directory, `attempt-${String(++number).padStart(4, '0')}`);
      mkdirSync(attemptDirectory);
      saveNew(join(attemptDirectory, 'started.json'), { stage: stage.id, startedAt: new Date().toISOString(), provenance: proof.sha256, observation, budget: stage.budget });
      retainedDirectories.push(attemptDirectory);
      log(`[${completed.length + 1}/${stages.length}] ${stage.id}`);
      const heartbeat = setInterval(() => log(`${stage.id}: running (${Math.round((Date.now() - began) / 1000)}s)`), 30000), began = Date.now();
      let result, workTask;
      const assertUnchanged = () => {
        const after = provenance();
        if ((stage.id === 'deploy' ? sourceOnly(after) !== sourceOnly(proof) : after.sha256 !== proof.sha256)) throw Error('Release source, assets or private inputs changed during a step.');
      };
      try {
        hostedCheckpoint(`release-${stage.id}-work`);
        result = await boundedHostedOperation(activeSignal => {
          workTask = Promise.resolve().then(() => stage.run({ directory: attemptDirectory, observation, assertUnchanged,
            retainedDirectories, signal: activeSignal, runId, budget: stage.budget }));
          return workTask;
        }, { timeoutMs: stage.budget.workMs, name: `release-${stage.id}-work`, signal });
        if (result?.evidenceFinalized === false || result?.report?.evidenceFinalized === false) throw Error('Release evidence finalization could not be proved.');
        assertUnchanged();
        const after = await boundedHostedOperation(() => context.observe(), { name: `release-${stage.id}-postcheck`, signal });
        if (stage.id !== 'deploy' && stage.id !== 'cold' && (after.deploymentId !== observation.deploymentId || digest(after.artifact) !== digest(observation.artifact))) throw Error('Staging deployment changed during a step.');
        if (!stage.writesData && after.stateSha256 !== observation.stateSha256) throw Error('Staging data changed during a read-only step.');
        if (result.exitCode !== 0 || result.report?.status && result.report.status !== 'passed') throw Error('Step did not pass. Inspect the retained private evidence.');
        observation = after; proof = provenance();
        hostedCheckpoint(`release-${stage.id}-evidence-finalized`);
        const record = { stage: stage.id, status: 'passed', endedAt: new Date().toISOString(), provenance: proof.sha256, observation, budget: stage.budget,
          evidenceFinalized: true,
          outputs: evidence(root, [...new Set([...attemptFiles(attemptDirectory), ...(result.outputs || [])])]) };
        saveNew(join(attemptDirectory, 'completed.json'), record);
        completed.push({ completed: record }); report.steps.push({ id: stage.id, status: 'passed', elapsedMs: Date.now() - began });
      } catch (error) {
        let evidenceFinalized = error?.evidenceFinalized !== false && result?.evidenceFinalized !== false && result?.report?.evidenceFinalized !== false, cleanupFailure;
        try { await hostedCleanup(`release-${stage.id}-finalize`, () => Promise.allSettled(workTask ? [workTask] : []), { timeoutMs: cleanupTimeoutMs }); }
        catch (failure) { evidenceFinalized = false; cleanupFailure = failure?.code || 'RELEASE_CLEANUP_FAILED'; }
        saveNew(join(attemptDirectory, 'completed.json'), { stage: stage.id, status: 'failed', endedAt: new Date().toISOString(),
          budget: stage.budget, evidenceFinalized, failure: /^HOSTED_[A-Z_]+$/.test(error?.code || '') ? error.code : 'RELEASE_STAGE_FAILED',
          ...(cleanupFailure ? { cleanupFailure } : {}), runtime: runtimeSnapshot(),
          outputs: evidenceFinalized ? evidence(root, [...new Set([...attemptFiles(attemptDirectory), ...(result?.outputs || []).filter(existsSync)])]) : [] });
        report.steps.push({ id: stage.id, status: 'failed', elapsedMs: Date.now() - began });
        report.status = 'failed'; break;
      } finally { clearInterval(heartbeat); }
    }
    report.status = report.status === 'failed' || previousFailures ? 'failed' : 'passed';
    report.observation = observation; report.endedAt = new Date().toISOString(); report.runtime = runtimeSnapshot();
    const summary = join(directory, `summary-${randomUUID()}.json`); saveNew(summary, report);
    log(`Staging ${report.status}. Run ${runId}; report ${relative(root, summary)}.`);
    return { report, exitCode: report.status === 'passed' ? 0 : 1, directory };
  } finally { unlock(); }
}
