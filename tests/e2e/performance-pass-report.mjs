import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { summary } from './performance-pass-shared.mjs';
import { hash } from './performance-pass-shared.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const usage = 'node tests/e2e/performance-pass-report.mjs --baseline PRIVATE_JSON --candidate PRIVATE_JSON --output NEW_PRIVATE_MD';
const fmt = metric => metric.median === null ? '—' : `${metric.median.toFixed(1)} / ${metric.p90.toFixed(1)}`;
export function compareHosted(baseline, candidate) {
  if (baseline.kind !== 'genuine-staging-performance' || candidate.kind !== baseline.kind || baseline.variant !== 'baseline' || candidate.variant !== 'candidate') throw new Error('Matching hosted comparison inputs are required.');
  const comparable = baseline.status === 'passed' && candidate.status === 'passed' && baseline.before.sha256 === baseline.after.sha256
    && candidate.before.sha256 === candidate.after.sha256 && baseline.before.sha256 === candidate.before.sha256;
  const lines = ['# Genuine staging performance comparison', '',
    `Status: **${comparable ? 'comparable' : 'not comparable'}**. Baseline deployment ${baseline.deploymentId}; candidate ${candidate.deploymentId}.`, '',
    `${baseline.measurementProvenance ? 'Original baseline' : 'Baseline'} window: ${baseline.startedAt}–${baseline.endedAt}. Candidate window: ${candidate.startedAt}–${candidate.endedAt}.`, '',
    ...(baseline.measurementProvenance ? [`Baseline provenance: ${baseline.measurementProvenance.note}`, ''] : []),
    ...(baseline.measurementProvenance?.confirmationWindow ? [`Clean owner/1280px confirmation window: ${baseline.measurementProvenance.confirmationWindow.startedAt}–${baseline.measurementProvenance.confirmationWindow.endedAt}.`, ''] : []),
    'Real Firebase SDK password login and real hosted API/database execution. App API reads are protected by a GET-only request firewall; HTTP asset caching is disabled by that interception. SDK session restoration, same-tab data previews, and server cold activations are distinct. Native CPU/coldness evidence must be correlated separately.', '',
    'Values are median / p90 milliseconds. Password login starts at actual password-submit keydown; reload starts at document navigation; navigation starts at click/change. Visible content, fresh data, and enabled safe controls are distinct. The samples are sequential time windows, so network/time drift remains a limitation.', '',
    '| Role / viewport | Scenario | Samples before / after | Visible before → after | Fresh before → after | Ready before → after | Ready median saved | API reads before → after | JSON bytes before → after |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |'];
  const groups = [];
  for (const role of ['owner', 'resident']) for (const width of [1280, 390]) for (const name of [...new Set([...baseline.measurements, ...candidate.measurements].map(row => row.name))]) {
    const sides = [baseline, candidate].map(report => report.measurements.filter(row => row.role === role && row.width === width && row.name === name).map(row => ({ ...row,
      firebaseAccountMs: (row.requests || []).flatMap(request => request.serverTiming || []).filter(span => span.name === 'firebase_account').reduce((sum, span) => sum + span.duration, 0),
      databaseMs: (row.requests || []).flatMap(request => request.serverTiming || []).filter(span => span.name === 'd1').reduce((sum, span) => sum + span.duration, 0) })));
    if (!sides.some(rows => rows.length)) continue;
    const metrics = Object.fromEntries(['visibleMs', 'freshMs', 'readyMs', 'apiReads', 'apiBytes', 'firebaseAccountMs', 'databaseMs'].map(field => [field, sides.map(rows => summary(rows, field))]));
    const before = metrics.readyMs[0].median, after = metrics.readyMs[1].median;
    const saved = before !== null && after !== null ? before - after : null;
    const percent = saved !== null && before > 0 ? saved / before * 100 : null;
    lines.push(`| ${role} / ${width}px | ${name} | ${sides[0].length} / ${sides[1].length} | ${metrics.visibleMs.map(fmt).join(' → ')} | ${metrics.freshMs.map(fmt).join(' → ')} | ${metrics.readyMs.map(fmt).join(' → ')} | ${saved === null ? '—' : `${saved.toFixed(1)} ms (${percent.toFixed(1)}%)`} | ${metrics.apiReads.map(x => x.median).join(' → ')} | ${metrics.apiBytes.map(x => x.median).join(' → ')} |`);
    groups.push({ role, width, name, samples: sides.map(rows => rows.length), metrics, savedMs: saved, savedPercent: percent });
  }
  const change = (before, after, suffix = ' ms') => before === null || after === null ? '—' : `${(after - before).toFixed(1)}${suffix} (${before ? ((after - before) / before * 100).toFixed(1) + '%' : 'n/a'})`;
  lines.push('', '## Timing and traffic changes', '', 'Changes below are after minus before; positive values are regressions. Percentages use the matching baseline statistic. Raw distributions, including every failed run, remain in the source reports.', '',
    '| Role / viewport | Scenario | Visible median / p90 change | Fresh median / p90 change | Ready median / p90 change | API reads median change | JSON bytes median change |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: |');
  for (const row of groups) {
    const timing = field => ['median', 'p90'].map(stat => change(row.metrics[field][0][stat], row.metrics[field][1][stat])).join(' / ');
    lines.push(`| ${row.role} / ${row.width}px | ${row.name} | ${timing('visibleMs')} | ${timing('freshMs')} | ${timing('readyMs')} | ${change(row.metrics.apiReads[0].median, row.metrics.apiReads[1].median, '')} | ${change(row.metrics.apiBytes[0].median, row.metrics.apiBytes[1].median, ' B')} |`);
  }
  lines.push('', '## Initial asset delivery', '', 'Only password-login and document reload are shown here. Bytes count resources completed by the observed ready frame; optional resources may continue afterward. First API start is relative to document navigation, so password samples include the form fill interval before submission. Transfer sizes include Resource Timing protocol overhead, while encoded sizes count bodies. HTTP caching is disabled by the read-only route firewall. Original baseline rows predate post-readiness timestamp/asset-window metadata; absent values are shown as unavailable. The clean owner/1280 confirmation includes these fields. Core readiness and request observers are unchanged.', '',
    '| Role / viewport | Scenario | First API start before → after, median/p90 ms | JS encoded bytes before → after, median | CSS encoded bytes before → after, median | Asset transfer bytes before → after, median |', '| --- | --- | ---: | ---: | ---: | ---: |');
  for (const row of groups.filter(row => ['password-login', 'session-reload'].includes(row.name))) {
    const sides = [baseline, candidate].map(report => report.measurements.filter(item => item.role === row.role && item.width === row.width && item.name === row.name).map(item => ({
      firstApi: item.firstApiStartMs, transfer: item.assetsCompletedByReady?.transferBytes,
      js: (item.resources || []).some(resource => resource.phase) ? item.resources.filter(resource => resource.phase === 'completed-by-ready' && resource.path.endsWith('.js')).reduce((sum, resource) => sum + resource.encodedBytes, 0) : null,
      css: (item.resources || []).some(resource => resource.phase) ? item.resources.filter(resource => resource.phase === 'completed-by-ready' && resource.path.endsWith('.css')).reduce((sum, resource) => sum + resource.encodedBytes, 0) : null })));
    const medians = field => sides.map(items => summary(items, field).median?.toFixed(0) ?? '—').join(' → ');
    lines.push(`| ${row.role} / ${row.width}px | ${row.name} | ${sides.map(items => fmt(summary(items, 'firstApi'))).join(' → ')} | ${medians('js')} | ${medians('css')} | ${medians('transfer')} |`);
  }
  lines.push('', '## Server work per measured journey', '', 'These totals sum the same non-overlapping stage across the journey’s separate API requests. This avoids comparing differently weighted request mixes after consolidation.', '',
    '| Role / viewport | Scenario | Firebase account lookup total before → after, median/p90 ms | D1 total before → after, median/p90 ms |', '| --- | --- | ---: | ---: |');
  for (const row of groups.filter(row => ['password-login', 'session-reload', 'navigate-home', 'navigate-balances'].includes(row.name))) lines.push(`| ${row.role} / ${row.width}px | ${row.name} | ${row.metrics.firebaseAccountMs.map(fmt).join(' → ')} | ${row.metrics.databaseMs.map(fmt).join(' → ')} |`);
  lines.push('', '## Server stages per request', '', 'Spans are request-local milliseconds. `app`, `auth`, and `repo_identity` are inclusive; do not add nested spans together. These are application wall timers, not native invocation CPU. Per-request mixes differ between versions; journey totals above are the fairer comparison.', '',
    '| Stage | Request samples before / after | Median / p90 before → after (ms) |', '| --- | ---: | ---: |');
  const stages = ['app', 'auth', 'firebase_account', 'repo_identity', 'd1', 'projection', 'serialization'], stageSummary = {};
  for (const stage of stages) {
    const rows = [baseline, candidate].map(report => report.measurements.flatMap(row => (row.requests || []).flatMap(request => (request.serverTiming || []).filter(span => span.name === stage).map(span => ({ duration: span.duration })))));
    const metrics = rows.map(rows => summary(rows, 'duration')); stageSummary[stage] = metrics;
    lines.push(`| ${stage} | ${rows.map(rows => rows.length).join(' / ')} | ${metrics.map(fmt).join(' → ')} |`);
  }
  lines.push('', '## Regressions', '', 'Every scenario with a higher median or p90 readiness is listed. Small differences and tail changes are retained; sequential hosted windows cannot isolate code effects from network or D1 service variability.', '',
    '| Role / viewport | Scenario | Ready median change | Ready p90 change |', '| --- | --- | ---: | ---: |');
  for (const row of groups.filter(row => row.metrics.readyMs[1].median > row.metrics.readyMs[0].median || row.metrics.readyMs[1].p90 > row.metrics.readyMs[0].p90)) lines.push(`| ${row.role} / ${row.width}px | ${row.name} | ${change(row.metrics.readyMs[0].median, row.metrics.readyMs[1].median)} | ${change(row.metrics.readyMs[0].p90, row.metrics.readyMs[1].p90)} |`);
  lines.push('', '## Integrity and limits', '',
    `- Baseline household revision: ${baseline.before.revision} → ${baseline.after.revision}; candidate: ${candidate.before.revision} → ${candidate.after.revision}.`,
    `- Household hashes match across both windows: ${baseline.before.sha256 === candidate.before.sha256}.`,
    `- Baseline browser/read/privacy/mutation counters: ${JSON.stringify(baseline.counters)}.`,
    `- Candidate browser/read/privacy/mutation counters: ${JSON.stringify(candidate.counters)}.`,
    '- All measured failures remain in their original reports. Preflight/setup/preservation traffic is deliberately outside measured windows and still consumes quota.',
    '- The preflight owner backup warms the single shared object. A fresh browser profile is not proof of a cold server.',
    '- No artificial network delay is applied. Desktop phone-width rendering is not a physical phone measurement.', '');
  return { comparable, groups, stageSummary, markdown: lines.join('\n') };
}
export function useCleanConfirmation(original, confirmation, { originalPath, confirmationPath } = {}) {
  if (original.status !== 'passed' || confirmation.status !== 'passed' || original.variant !== 'baseline' || confirmation.variant !== 'baseline'
    || original.deploymentId !== confirmation.deploymentId || original.before.sha256 !== confirmation.before.sha256 || confirmation.before.sha256 !== confirmation.after.sha256
    || confirmation.measurements.some(row => row.role !== 'owner' || row.width !== 1280)) throw new Error('Clean owner/desktop confirmation does not match the retained baseline.');
  const oldRows = original.measurements.filter(row => row.role === 'owner' && row.width === 1280);
  for (const name of new Set(oldRows.map(row => row.name))) if (confirmation.measurements.filter(row => row.name === name).length !== oldRows.filter(row => row.name === name).length) throw new Error('Confirmation sample counts differ.');
  return { ...original, measurements: [...original.measurements.filter(row => row.role !== 'owner' || row.width !== 1280), ...confirmation.measurements],
    measurementProvenance: { originalPath, originalSha256: hash(original), confirmationPath, confirmationSha256: hash(confirmation),
      originalWindow: { startedAt: original.startedAt, endedAt: original.endedAt }, confirmationWindow: { startedAt: confirmation.startedAt, endedAt: confirmation.endedAt },
      note: 'The original baseline is preserved in full. Potential local CPU contention overlapped 2026-10-26T03:33:30Z–03:34:30Z; original per-sample wall timestamps were unavailable. The entire owner/1280px profile was repeated under idle conditions and replaces that profile only in this primary comparison. No original samples were deleted.' } };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = {}, args = process.argv.slice(2);
    for (let i = 0; i < args.length; i += 2) { if (!['--baseline', '--candidate', '--output', '--confirmation'].includes(args[i]) || !args[i + 1]) throw new Error(usage); options[args[i].slice(2)] = path.resolve(args[i + 1]); }
    if (!options.baseline || !options.candidate || !options.output?.startsWith(path.join(ROOT, '.private') + path.sep)) throw new Error(usage);
    const original = JSON.parse(fs.readFileSync(options.baseline));
    const baseline = options.confirmation ? useCleanConfirmation(original, JSON.parse(fs.readFileSync(options.confirmation)), { originalPath: options.baseline, confirmationPath: options.confirmation }) : original;
    const report = compareHosted(baseline, JSON.parse(fs.readFileSync(options.candidate)));
    fs.writeFileSync(options.output, report.markdown, { flag: 'wx' }); fs.writeFileSync(options.output.replace(/\.md$/, '') + '-summary.json', JSON.stringify({ comparable: report.comparable, groups: report.groups, stages: report.stageSummary }, null, 2), { flag: 'wx' });
    console.log(JSON.stringify({ comparable: report.comparable, groups: report.groups.length })); process.exitCode = report.comparable ? 0 : 1;
  } catch (cause) { console.error('Performance report stopped: ' + cause.message); process.exitCode = 1; }
}
