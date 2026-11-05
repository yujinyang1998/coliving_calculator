import { setTimeout as pause } from 'node:timers/promises';
import { captureCloudCpu } from './capture-cloud-cpu.js';

/** Keep each measured phase inside complete, overlapping native captures.
 * Attachment delay is not proof of coverage: the strict CPU reporter still
 * decides whether the saved native samples establish the required coverage. */
export async function withNativeCapture({ context, output, artifacts, work, signal, log = console.log }, {
  capture = captureCloudCpu, wait = pause, attachMs = 12000, settleMs = 5000, rotateMs = 540000,
} = {}) {
  const active = new Set(), tasks = [], outputs = [];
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
  function begin() {
    if (stopping) return;
    // A merge is bounded to 64 files. Never silently stop observing a long run.
    if (sequence >= 64) { stopFailure(); return; }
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
  signal?.addEventListener('abort', abort, { once: true });
  begin();
  try {
    await Promise.race([wait(attachMs, undefined, { signal }), failed]);
    workTask = Promise.resolve().then(() => work(phase.signal));
    const result = await Promise.race([workTask, failed]);
    await Promise.race([wait(settleMs, undefined, { signal }), failed]);
    if (failure) throw failure;
    return { result, outputs };
  } finally {
    stopping = true; clearTimeout(timer); abort();
    await Promise.all(tasks);
    if (workTask) await Promise.allSettled([workTask]);
    signal?.removeEventListener('abort', abort);
    if (failure) throw failure;
  }
}
