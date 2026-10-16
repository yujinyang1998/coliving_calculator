import test from 'node:test';
import assert from 'node:assert/strict';

test('local preview serves only explicit public assets and rejects writes', async t => {
  const { createPreviewServer } = await import('../tools/dev-server.js');
  const server = createPreviewServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const page = await fetch(base);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Workbook-compatible preview/);
  assert.ok(page.headers.get('content-security-policy'));
  for (const path of ['/.private/verification/workbook.json', '/lakeGrande.zip', '/package.json', '/%2e%2e/package.json']) {
    assert.equal((await fetch(base + path)).status, 404);
  }
  assert.equal((await fetch(base, { method: 'POST' })).status, 405);
  assert.equal((await fetch(base + '/engine.js')).status, 200);
});