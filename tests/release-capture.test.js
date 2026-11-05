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
  let closed = false;
  await assert.rejects(withNativeCapture({ context: {}, output: 'native.json', work: async () => { throw Error('Journey failed'); } }, {
    attachMs: 1, settleMs: 0,
    capture: ({ signal }) => new Promise(resolve => signal.addEventListener('abort', () => { closed = true; resolve({ exitCode: 0 }); }, { once: true })),
  }), /Journey failed/);
  assert.equal(closed, true);
});
