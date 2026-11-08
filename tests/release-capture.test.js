import test from 'node:test';
import assert from 'node:assert/strict';
import { withNativeCapture } from '../tools/verification/release-capture.js';

test('native collection spans work and closes before returning its evidence paths', async () => {
  const events = [];
  const result = await withNativeCapture({ context: {}, output: 'native.json', work: async () => { events.push('work'); return 7; }, log() {} }, {
    attachMs: 1, settleMs: 1,
    capture: ({ signal }) => new Promise(resolve => signal.addEventListener('abort', () => { events.push('closed'); resolve({ exitCode: 0 }); }, { once: true })),
  });
  assert.deepEqual(events, ['work', 'closed']);
  assert.equal(result.result, 7); assert.deepEqual(result.outputs, ['native.json']);
});

test('a failed collector prevents work and always closes collectors', async () => {
  let worked = false;
  await assert.rejects(withNativeCapture({ context: {}, output: 'native.json', work: async () => { worked = true; } }, {
    attachMs: 10, settleMs: 0, capture: async () => ({ exitCode: 1 }),
  }), /collector failed/);
  assert.equal(worked, false);
});

test('work failure retains the failure and closes its native collector', async () => {
  let closed = false; const events = [];
  await assert.rejects(withNativeCapture({ context: {}, output: 'native.json', work: async () => { throw Error('Journey failed'); } }, {
    attachMs: 1, settleMs: 0,
    recordFailure: (code, phase) => events.push({ code, phase }),
    capture: ({ signal }) => new Promise(resolve => signal.addEventListener('abort', () => { closed = true; events.push('cleanup'); resolve({ exitCode: 0 }); }, { once: true })),
  }), /Journey failed/);
  assert.equal(closed, true);
  assert.deepEqual(events, [{ code: 'HOSTED_WORK_FAILED', phase: 'native-capture-work' }, 'cleanup']);
});

test('a collector that ignores cancellation cannot hold phase cleanup open', async () => {
  let worked = false, timer;
  const testDeadline = new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(Error('Test watchdog'), { code: 'TEST_WATCHDOG' })), 200); });
  const execution = withNativeCapture({ context: {}, output: 'native.json', work: async () => { worked = true; }, log() {} }, {
    attachMs: 1, settleMs: 0, cleanupMs: 20, capture: () => new Promise(() => {}),
  });
  try {
    await assert.rejects(Promise.race([execution, testDeadline]), error => error.code !== 'TEST_WATCHDOG' && error.evidenceFinalized === false);
    assert.equal(worked, true);
  } finally { clearTimeout(timer); }
});

test('a collector failure remains primary when another collector ignores cleanup', async () => {
  let calls = 0, timer;
  const testDeadline = new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Test watchdog')), 200); });
  const execution = withNativeCapture({ context: {}, output: 'native.json', work: () => new Promise(() => {}), log() {} }, {
    attachMs: 1, settleMs: 0, rotateMs: 3, cleanupMs: 20,
    capture: () => ++calls === 1 ? new Promise(() => {}) : Promise.resolve({ exitCode: 1 }),
  });
  try { await assert.rejects(Promise.race([execution, testDeadline]), /Native collector failed/); }
  finally { clearTimeout(timer); }
});

test('a child failure is recorded before native cleanup and retains unfinalized writer status', async () => {
  const events = [];
  await assert.rejects(withNativeCapture({ context: {}, output: 'native.json', work: async () => ({
    exitCode: 1, reason: 'HOSTED_CLEANUP_INCOMPLETE', evidenceFinalized: false,
  }), log() {} }, { attachMs: 1, settleMs: 0,
    recordFailure: (code, phase) => events.push({ code, phase }),
    capture: ({ signal }) => new Promise(resolve => signal.addEventListener('abort', () => {
      events.push('cleanup'); resolve({ exitCode: 0 });
    }, { once: true })),
  }), error => error.code === 'HOSTED_CLEANUP_INCOMPLETE' && error.evidenceFinalized === false);
  assert.deepEqual(events, [{ code: 'HOSTED_CLEANUP_INCOMPLETE', phase: 'native-capture-work' }, 'cleanup']);
});
