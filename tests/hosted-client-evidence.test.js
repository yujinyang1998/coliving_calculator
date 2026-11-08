import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readHostedClientEvidence } from '../tools/verification/hosted-client-evidence.js';

const id = '11111111-1111-4111-8111-111111111111';
const trace = '22222222-2222-4222-8222-222222222222';
const ray = '0123456789abcdef-SIN';
const secret = 'PRIVATE_CLIENT_EVIDENCE_SENTINEL';
const at = n => new Date(Date.UTC(2026, 10, 8, 0, 0, 0, n)).toISOString();
function records(status = 200) {
  return [
    { kind: 'environment', stage: 'start' },
    { kind: 'request', id, target: 'staging', method: 'GET', route: '/api/v3/startup', stage: 'start' },
    { kind: 'request', id, target: 'staging', method: 'GET', route: '/api/v3/startup', stage: 'response-headers', status,
      serverTrace: trace, cfRay: ray, headersObserved: true },
    { kind: 'request', id, target: 'staging', method: 'GET', route: '/api/v3/startup', stage: 'end', status, bodyComplete: true },
  ];
}
function fixture(t, rows = records()) {
  const root = mkdtempSync(join(tmpdir(), 'hosted-client-evidence-'));
  const directory = join(root, '.private'); mkdirSync(directory);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(directory, 'child.diagnostics.jsonl');
  const save = values => writeFileSync(file, values.map((row, i) => JSON.stringify({ schemaVersion: 1, sequence: i + 1,
    wallTime: at(i), monotonicMs: i, ...row })).join('\n') + '\n');
  save(rows);
  return { file, root, save };
}

test('reads exact files without changing them and returns only complete whitelisted request evidence', async t => {
  const rows = records();
  for (const row of rows) Object.assign(row, { rawUrl: 'https://' + secret, headers: { Authorization: secret }, body: secret,
    message: secret, stack: secret, identity: secret, cause: { message: secret } });
  const f = fixture(t, rows), before = readFileSync(f.file);
  const result = await readHostedClientEvidence([f.file]);
  assert.deepEqual(result.get(id), { id, target: 'staging', method: 'GET', path: '/api/v3/startup', status: 200,
    serverTrace: trace, cfRay: ray, startedAt: at(1), endedAt: at(3), complete: true });
  assert.doesNotMatch(JSON.stringify([...result]), new RegExp(secret + '|headers|rawUrl|identity|cause'));
  assert.deepEqual(readFileSync(f.file), before);
});

test('successful complete HTTP denial responses remain eligible', async t => {
  for (const status of [100, 204, 301, 401, 403, 500, 599]) {
    const f = fixture(t, records(status));
    assert.equal((await readHostedClientEvidence([f.file])).get(id)?.status, status);
  }
});

test('duplicate starts or terminals, errors, and incomplete bodies are never eligible', async t => {
  for (const kind of ['duplicate-start', 'duplicate-end', 'failure', 'body-incomplete', 'missing-end', 'missing-start', 'late-event', 'error-event']) {
    const rows = records();
    if (kind === 'duplicate-start') rows.splice(2, 0, { ...rows[1] });
    if (kind === 'duplicate-end') rows.push({ ...rows.at(-1) });
    if (kind === 'failure') Object.assign(rows.at(-1), { stage: 'failure', errorCode: 'ECONNRESET' });
    if (kind === 'body-incomplete') rows.at(-1).bodyComplete = false;
    if (kind === 'missing-end') rows.pop();
    if (kind === 'missing-start') rows.splice(1, 1);
    if (kind === 'late-event') rows.push({ ...rows[2] });
    if (kind === 'error-event') Object.assign(rows[2], { errorName: 'Error', errorCode: 'UNCLASSIFIED' });
    const f = fixture(t, rows);
    assert.equal((await readHostedClientEvidence([f.file])).has(id), false, kind);
  }
});

test('conflicting identities, responses and unsafe metadata are not eligible', async t => {
  const cases = [
    ['target', 'production'], ['method', 'POST'], ['route', '/api/v3/balances'], ['status', 201],
    ['serverTrace', '33333333-3333-4333-8333-333333333333'], ['cfRay', 'fedcba9876543210-SIN'],
    ['serverTrace', secret], ['cfRay', secret], ['route', '/api/v3/startup?token=' + secret], ['target', secret],
  ];
  for (const [key, value] of cases) {
    const rows = records(); rows.at(-1)[key] = value;
    const f = fixture(t, rows);
    assert.equal((await readHostedClientEvidence([f.file])).has(id), false, key + ':' + value);
  }
});

test('missing response trace or Ray and reversed wall time do not become invented evidence', async t => {
  for (const kind of ['trace', 'ray', 'time']) {
    const rows = records();
    if (kind === 'trace') delete rows[2].serverTrace;
    if (kind === 'ray') delete rows[2].cfRay;
    if (kind === 'time') rows.at(-1).wallTime = at(0);
    const f = fixture(t, rows);
    assert.equal((await readHostedClientEvidence([f.file])).has(id), false, kind);
  }
});

test('transport rows cannot supply authoritative logical response evidence', async t => {
  const rows = records(); rows[2].kind = 'transport';
  const f = fixture(t, rows);
  assert.equal((await readHostedClientEvidence([f.file])).has(id), false);
});

test('production requests retain supported normalized routes and canonical correlation metadata', async t => {
  for (const route of ['/api', '/api/other', '/api/backup', '/api/v3/session', '/api/v3/startup', '/api/v3/periods', '/api/v3/period',
    '/api/v3/attendance', '/api/v3/balances', '/api/v3/notifications', '/api/v3/commands', '/api/v3/preview', '/api/v3/health']) {
    const rows = records();
    for (const row of rows.filter(row => row.kind === 'request')) Object.assign(row, { target: 'production', route });
    rows[2].serverTrace = trace.toUpperCase(); rows[2].cfRay = ray.toUpperCase();
    const f = fixture(t, rows), value = (await readHostedClientEvidence([f.file])).get(id);
    assert.equal(value.target, 'production'); assert.equal(value.path, route); assert.equal(value.serverTrace, trace); assert.equal(value.cfRay, ray);
  }
});

test('multiple exact files combine evidence and repeated request IDs across files are ineligible', async t => {
  const f = fixture(t), second = join(f.root, '.private', 'second.diagnostics.jsonl');
  writeFileSync(second, readFileSync(f.file));
  assert.equal((await readHostedClientEvidence([f.file, second])).has(id), false);
  await assert.rejects(readHostedClientEvidence([f.file, f.file]), { code: 'HOSTED_CLIENT_EVIDENCE_INPUT_INVALID' });
});

test('malformed or truncated input, missing files, symlinks and resource caps fail with sanitized errors', async t => {
  const f = fixture(t);
  await assert.rejects(readHostedClientEvidence([f.file], { maxEvents: 3 }), { code: 'HOSTED_CLIENT_EVIDENCE_RESOURCE_LIMIT' });
  await assert.rejects(readHostedClientEvidence([f.file], { maxBytes: 100 }), { code: 'HOSTED_CLIENT_EVIDENCE_RESOURCE_LIMIT' });
  await assert.rejects(readHostedClientEvidence([join(f.root, secret)]), error => {
    assert.equal(error.code, 'HOSTED_CLIENT_EVIDENCE_READ_FAILED'); assert.doesNotMatch(error.message, new RegExp(secret)); return true;
  });
  const link = join(f.root, 'link.jsonl'); symlinkSync(f.file, link);
  await assert.rejects(readHostedClientEvidence([link]), { code: 'HOSTED_CLIENT_EVIDENCE_READ_FAILED' });
  for (const value of [secret, '{"schemaVersion":1}\n', readFileSync(f.file, 'utf8').trimEnd()]) {
    writeFileSync(f.file, value);
    await assert.rejects(readHostedClientEvidence([f.file]), error => {
      assert.equal(error.code, 'HOSTED_CLIENT_EVIDENCE_INPUT_INVALID'); assert.doesNotMatch(error.message, new RegExp(secret)); return true;
    });
  }
});

test('cancellation stops reads with a sanitized failure', async t => {
  const f = fixture(t), controller = new AbortController(); controller.abort(Error(secret));
  await assert.rejects(readHostedClientEvidence([f.file], { signal: controller.signal }), error => {
    assert.equal(error.code, 'HOSTED_CLIENT_EVIDENCE_CANCELLED'); assert.doesNotMatch(error.message, new RegExp(secret)); return true;
  });
});

test('unknown schema, missing sequence records, invalid UTF-8 and oversized lines fail explicitly', async t => {
  const f = fixture(t), source = readFileSync(f.file, 'utf8');
  for (const data of [source.replace('"schemaVersion":1', '"schemaVersion":2'),
    source.replace('"sequence":2', '"sequence":3'), Buffer.from([0xff, 10])]) {
    writeFileSync(f.file, data);
    await assert.rejects(readHostedClientEvidence([f.file]), { code: 'HOSTED_CLIENT_EVIDENCE_INPUT_INVALID' });
  }
  writeFileSync(f.file, 'a'.repeat(65537) + '\n');
  await assert.rejects(readHostedClientEvidence([f.file]), { code: 'HOSTED_CLIENT_EVIDENCE_RESOURCE_LIMIT' });
});
