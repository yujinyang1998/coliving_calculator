import test from 'node:test';
import assert from 'node:assert/strict';
import { DATASET_PREFERENCE_KEY, resolveDatasetMode, rememberDatasetMode, loadWorkbookDataset } from '../apps/client/src/workbook-dataset-loader.js';

test('workbook is the default and synthetic mode requires an explicit development preference', () => {
  const storage = { getItem: key => key === DATASET_PREFERENCE_KEY ? 'synthetic' : null };
  assert.equal(resolveDatasetMode({ development: true }), 'workbook');
  assert.equal(resolveDatasetMode({ development: false, search: '?dataset=synthetic', storage }), 'workbook');
  assert.equal(resolveDatasetMode({ development: true, search: '?dataset=synthetic' }), 'synthetic');
  assert.equal(resolveDatasetMode({ development: true, hash: '#/pages/login/index?dataset=synthetic' }), 'synthetic');
  assert.equal(resolveDatasetMode({ development: true, storage }), 'synthetic');
  assert.equal(resolveDatasetMode({ development: true, search: '?dataset=workbook', storage }), 'workbook');
  assert.equal(resolveDatasetMode({ development: true, search: '?dataset=unknown' }), 'workbook');
  assert.equal(resolveDatasetMode({ development: true, storage: { getItem() { throw Error('blocked'); } } }), 'workbook');
});

test('dataset preference saving is optional and validates mode names', () => {
  const writes = [];
  rememberDatasetMode('workbook', { setItem: (...args) => writes.push(args) });
  assert.deepEqual(writes, [[DATASET_PREFERENCE_KEY, 'workbook']]);
  assert.doesNotThrow(() => rememberDatasetMode('synthetic', { setItem() { throw Error('blocked'); } }));
  assert.throws(() => rememberDatasetMode('unknown'), /choose workbook/i);
});

test('private history fetch uses the guarded local endpoint without caching', async () => {
  const dataset = { profile: { id: 'fixture-household' }, periods: [{ id: 'fixture-period' }] };
  const calls = [];
  const result = await loadWorkbookDataset({ development: true, hostname: '127.0.0.1', fetch: async (...args) => {
    calls.push(args); return { ok: true, json: async () => dataset };
  } });
  assert.equal(result, dataset);
  assert.deepEqual(calls, [['/__local/household-history', { headers: { 'X-Local-Verification': '1' }, cache: 'no-store' }]]);
});

test('unavailable, stale, or invalid workbook sources never fall back to synthetic data', async () => {
  for (const options of [{ development: false, hostname: 'localhost' }, { development: true, hostname: 'example.test' }]) {
    let called = false;
    await assert.rejects(loadWorkbookDataset({ ...options, fetch: async () => { called = true; } }), /local development preview/);
    assert.equal(called, false);
  }
  for (const [response, pattern] of [
    [{ ok: false, status: 404 }, /unavailable/], [{ ok: false, status: 409 }, /stale/],
    [{ ok: true, json: async () => { throw Error('invalid'); } }, /invalid/],
    ...[null, {}, { profile: {}, periods: [] }, { profile: [], periods: [{}] }].map(value => [{ ok: true, json: async () => value }, /invalid/]),
  ]) await assert.rejects(loadWorkbookDataset({ development: true, hostname: 'localhost', fetch: async () => response }), pattern);
  await assert.rejects(loadWorkbookDataset({ development: true, hostname: 'localhost', fetch: async () => { throw Error('network'); } }), /could not be loaded/);
});
