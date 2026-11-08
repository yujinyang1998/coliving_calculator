import { setTimeout as pause } from 'node:timers/promises';
import { captureCloudCpu } from './capture-cloud-cpu.js';
import { boundedHostedOperation, hostedCheckpoint, hostedCleanup, recordHostedFailure } from './hosted-runtime.js';

/** Keep each measured phase inside complete, overlapping native captures.
 * Attachment delay is not proof of coverage: the strict CPU reporter still
 * decides whether the saved native samples establish the required coverage. */
export async function withNativeCapture({ context, output, artifacts, work, signal, log = console.log }, {
  capture = captureCloudCpu, wait = pause, attachMs = 12000, settleMs = 5000, rotateMs = 540000, cleanupMs = 15000,
  recordFailure = recordHostedFailure,
} = {}) {
  const active = new Set(), tasks = [], outputs = [];
  const maxCaptures = context.hostedBudget ? 1 + Math.floor(context.hostedBudget.workMs / rotateMs) : 64;
  if (!Number.isSafeInteger(maxCaptures) || maxCaptures < 1 || maxCaptures > 64) throw Error('Native capture workload exceeds its frozen file ceiling.');
  let sequence = 0, stopping = false, timer, failure, workTask;
  const phase = new AbortController();
  let rejectFailure;
  const failed = new Promise((_, reject) => { rejectFailure = reject; });
  failed.catch(() => {});
  const abort = () => { phase.abort(); for (const record of active) record.controller.abort(); };
  const stopFailure = () => {
    failure ||= Error('Native collector failed; this phase has no acceptance.');
    abort();
    rejectFailure(failure);
  };
  const canceled = () => {
    failure ||= signal.reason || Error('Native collection canceled.');
    abort(); rejectFailure(failure);
  };
  function begin() {
    if (stopping) return;
    // A merge is bounded to 64 files. Never silently stop observing a long run.
    if (sequence >= maxCaptures) { stopFailure(); return; }
    const path = sequence++ ? output.replace(/\.json$/, `-${sequence}.json`) : output;
    outputs.push(path);
    const record = { controller: new AbortController(), startedAt: Date.now() };
    active.add(record);
    const task = Promise.resolve().then(() => capture({ root: context.root, env: context.env, output: path,
      artifacts, seconds: 600, signal: record.controller.signal, stdin: null, log })).then(result => {
      if (result.exitCode !== 0 || !stopping && !record.controller.signal.aborted && Date.now() - record.startedAt < 599000) stopFailure();
      return result;
    }, () => { stopFailure(); }).finally(() => active.delete(record));
    tasks.push(task);
    timer = setTimeout(begin, rotateMs);
  }
  signal?.throwIfAborted();
  signal?.addEventListener('abort', canceled, { once: true });
  begin();
  let result, workError, cleanupError;
  try {
    hostedCheckpoint('native-capture-attach');
    await Promise.race([wait(attachMs, undefined, { signal }), failed]);
    hostedCheckpoint('native-capture-work');
    workTask = Promise.resolve().then(() => work(phase.signal));
    result = await Promise.race([workTask, failed]);
    if (result?.evidenceFinalized === false || Number.isInteger(result?.exitCode) && result.exitCode !== 0) {
      throw Object.assign(Error('Hosted phase did not complete successfully.'), {
        code: /^HOSTED_[A-Z_]+$/.test(result?.reason || '') ? result.reason : 'HOSTED_WORK_FAILED',
        ...(result?.evidenceFinalized === false ? { evidenceFinalized: false } : {}),
      });
    }
    hostedCheckpoint('native-capture-flush');
    await Promise.race([wait(settleMs, undefined, { signal }), failed]);
    if (failure) throw failure;
  } catch (error) {
    workError = error;
    recordFailure(/^HOSTED_[A-Z_]+$/.test(error?.code || '') ? error.code : 'HOSTED_WORK_FAILED', 'native-capture-work');
  } finally {
    stopping = true; clearTimeout(timer); abort();
    const terminal = !!(workError || failure || signal?.aborted);
    const finalize = () => Promise.allSettled([...tasks, ...(workTask ? [workTask] : [])]);
    try { await boundedHostedOperation(finalize, {
      timeoutMs: cleanupMs, name: 'native-capture-finalize', cleanup: terminal, code: 'HOSTED_CLEANUP_TIMEOUT',
    }); }
    catch (error) {
      cleanupError = error;
      if (!terminal) try { await hostedCleanup('native-capture-aborted-finalize', finalize, { timeoutMs: cleanupMs }); } catch { /* Preserve the first cleanup failure. */ }
    }
    signal?.removeEventListener('abort', canceled);
  }
  const error = workError || failure || cleanupError;
  if (error) {
    const primary = error instanceof Error ? error : Error('Native collection failed.');
    if (cleanupError) primary.evidenceFinalized = false;
    throw primary;
  }
  return { result, outputs };
}
