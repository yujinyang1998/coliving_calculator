import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../apps/api/index.js';

test('API denies data access without querying storage', async () => {
  const env = { DB: { prepare() { throw new Error('Unexpected query'); } } };
  for (const method of ['GET', 'POST', 'DELETE']) {
    const response = await worker.fetch(new Request('https://example.test/api/households', { method }), env);
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
  }
});

test('readiness checks schema and hides database errors', async () => {
  const request = new Request('https://example.test/api/health');
  const healthy = { DB: { prepare(sql) {
    assert.match(sql, /schema_metadata/);
    return { first: async () => ({ version: 2 }) };
  } } };
  assert.equal((await worker.fetch(request, healthy)).status, 200);
  for (const env of [{}, { DB: { prepare() { throw new Error('secret details'); } } }]) {
    const response = await worker.fetch(request, env);
    assert.equal(response.status, 503);
    assert.doesNotMatch(await response.text(), /secret/);
  }
});
