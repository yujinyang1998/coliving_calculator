import test from 'node:test';
import assert from 'node:assert/strict';
import { createBillingUi } from '../apps/client/src/billing-v3-ui.js';

test('required controls share downloads, retry failures, and cancel idle warmup', async () => {
  const callbacks = new Map(), canceled = []; let next = 0, calls = 0, fail = true;
  const ui = createBillingUi({ imports: { date: async () => { calls++; if (fail) throw new Error('offline'); return { default: { name: 'DateControl' } }; } },
    idle: callback => { callbacks.set(++next, callback); return next; }, cancelIdle: id => canceled.push(id) });
  ui.warm();
  await assert.rejects(ui.ensure(['date', 'date']), /offline/);
  assert.deepEqual(canceled, [1]); assert.equal(calls, 1);
  fail = false;
  await Promise.all([ui.retry(['date']), ui.ensure(['date'])]);
  assert.equal(calls, 2);
  await ui.ensure(['date']); assert.equal(calls, 2);
  ui.warm(); ui.cancelWarmup(); assert.deepEqual(canceled, [1, 2]);
});

test('idle warming makes no synchronous import and unsupported controls fail closed', async () => {
  let callback, calls = 0;
  const ui = createBillingUi({ imports: { calendar: async () => { calls++; return { name: 'CalendarControl' }; } }, idle: run => { callback = run; return 1; } });
  ui.warm(); assert.equal(calls, 0);
  callback(); await ui.ensure(['calendar']); assert.equal(calls, 1);
  await assert.rejects(ui.ensure(['unknown']), /Unknown billing control/);
});

test('a failed stylesheet never becomes ready on an import retry', async () => {
  let failed = false, errorListener, removed = false;
  const document = { querySelector: () => failed ? {} : null,
    addEventListener: (_type, listener) => { errorListener = listener; }, removeEventListener: () => { removed = true; } };
  const ui = createBillingUi({ imports: { date: async () => ({ name: 'DateControl' }) }, document });
  await ui.ensure(['date']); assert.equal(ui.isReady(['date']), true);
  errorListener({ target: { tagName: 'LINK', rel: 'stylesheet', setAttribute: () => { failed = true; } } });
  assert.equal(ui.isReady(['date']), false);
  await assert.rejects(ui.retry(['date']), /stylesheet could not load/);
  assert.equal(ui.isReady([]), true); // A plain read-only page needs no controls.
  ui.dispose(); assert.equal(removed, true);
});
