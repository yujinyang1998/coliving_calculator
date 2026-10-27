import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArguments } from './e2e/performance-pass-hosted.mjs';
import { compareHosted, useCleanConfirmation } from './e2e/performance-pass-report.mjs';
import { hash, summary } from './e2e/performance-pass-shared.mjs';

test('hosted performance arguments accept fixed profiles and refuse target overrides', () => {
  const args = ['--variant', 'baseline', '--output', '.private/example.json', '--deployment', '11111111-1111-4111-8111-111111111111'];
  assert.equal(parseArguments(args).variant, 'baseline');
  assert.equal(parseArguments([...args, '--role', 'owner', '--width', '1280']).role, 'owner');
  for (const extra of [['--url', 'https://production.example'], ['--role', 'admin'], ['--width', '900'], ['--variant', 'candidate']]) assert.throws(() => parseArguments([...args, ...extra]));
  assert.throws(() => parseArguments(['--variant', 'production']));
});
const row = (role, readyMs) => ({ role, width: 1280, name: 'session-reload', visibleMs: 10, freshMs: readyMs, readyMs, apiReads: 1, apiBytes: 100, requests: [] });
const report = (variant, measurements) => ({ kind: 'genuine-staging-performance', status: 'passed', variant,
  deploymentId: '11111111-1111-4111-8111-111111111111', startedAt: '2026-10-26T00:00:00Z', endedAt: '2026-10-26T00:01:00Z',
  before: { sha256: 'same-household', revision: 1 }, after: { sha256: 'same-household', revision: 1 },
  counters: { blockedWrites: 0, apiErrors: 0, privacyFailures: 0, javascriptErrors: 0 }, measurements });
test('hosted comparison cannot call changed household or failed runs comparable', () => {
  const before = report('baseline', [row('owner', 100)]), after = report('candidate', [row('owner', 75)]);
  assert.equal(compareHosted(before, after).comparable, true);
  assert.equal(compareHosted(before, { ...after, status: 'failed' }).comparable, false);
  assert.equal(compareHosted(before, { ...after, before: { sha256: 'changed', revision: 2 } }).comparable, false);
  assert.equal(compareHosted(before, after).groups[0].savedMs, 25);
});
test('clean confirmation replaces only its complete owner profile and retains provenance', () => {
  const before = report('baseline', [row('owner', 200), row('resident', 120)]), clean = report('baseline', [row('owner', 100)]);
  const original = JSON.stringify(before), primary = useCleanConfirmation(before, clean, { originalPath: 'before.json', confirmationPath: 'clean.json' });
  assert.equal(JSON.stringify(before), original);
  assert.equal(primary.measurements.find(item => item.role === 'owner').readyMs, 100);
  assert.equal(primary.measurements.find(item => item.role === 'resident').readyMs, 120);
  assert.ok(primary.measurementProvenance.originalSha256);
  assert.throws(() => useCleanConfirmation(before, report('baseline', [])));
  assert.throws(() => useCleanConfirmation(before, { ...clean, deploymentId: 'another' }));
});
test('performance summaries expose sample count and real SHA256 over artifact bytes', () => {
  assert.deepEqual(summary([1, 2, 3, 4].map(value => ({ value })), 'value'), { count: 4, median: 2.5, p90: 4, min: 1, max: 4 });
  assert.equal(hash(Buffer.from('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('historical missing asset-window metadata is unavailable rather than a zero-byte improvement', () => {
  const old = { ...row('owner', 100), resources: [{ path: '/assets/app.js', encodedBytes: 900 }] };
  const current = { ...row('owner', 75), firstApiStartMs: 123, assetsCompletedByReady: { transferBytes: 830 }, resources: [
    { path: '/assets/app.js', phase: 'completed-by-ready', encodedBytes: 800 },
    { path: '/assets/app.css', phase: 'completed-by-ready', encodedBytes: 30 },
  ] };
  const result = compareHosted(report('baseline', [old]), report('candidate', [current]));
  const table = result.markdown.split('## Initial asset delivery')[1].split('## Server work')[0];
  assert.match(table, /— → 123\.0 \/ 123\.0/);
  assert.match(table, /— → 800 \| — → 30 \| — → 830/);
  assert.doesNotMatch(table, /\| 0 →/);
});
