import { createHash } from 'node:crypto';
import { hostedTimeout, boundedHostedOperation } from '../../tools/verification/hosted-runtime.js';
import { resolveBrowserRuntime } from '../../tools/browser-runtime.js';
export const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
export const hash = value => createHash('sha256').update(typeof value === 'string' || ArrayBuffer.isView(value) ? value : JSON.stringify(canonical(value))).digest('hex');
const browserRuntime = resolveBrowserRuntime({ allowMissing: true });
export const runtimeDirectory = browserRuntime.moduleDir;
export const browserExecutable = browserRuntime.executablePath;
export const safePath = value => {
  const url = new URL(value), path = url.pathname;
  if (path.startsWith('/api/')) return /^\/api\/v3\/(session|startup|periods|period|attendance|balances|notifications)$/.test(path) || path === '/api/backup' ? path : '/api/other';
  return path.startsWith('/assets/') ? path : '/';
};
export function summary(rows, field) {
  const values = rows.map(row => row[field]).filter(Number.isFinite).sort((a, b) => a - b);
  if (!values.length) return { count: 0, median: null, p90: null, min: null, max: null };
  const n = values.length;
  return { count: n, median: (values[(n - 1) >> 1] + values[n >> 1]) / 2,
    p90: values[Math.max(0, Math.ceil(n * .9) - 1)], min: values[0], max: values[n - 1] };
}
// Runs unchanged in both full builds. Only fixed labels and numeric timings are
// returned; DOM text, account information and response bodies remain in memory.
export function installPerformanceObserver({ freezeTime } = {}) {
  if (freezeTime) {
    const OriginalDate = Date, instant = OriginalDate.parse(freezeTime);
    globalThis.Date = class extends OriginalDate { constructor(...args) { super(...(args.length ? args : [instant])); } static now() { return instant; } };
  }
  const originalFetch = globalThis.fetch, api = [], current = { value: null };
  const visible = element => !!element && element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0 && getComputedStyle(element).visibility !== 'hidden';
  const usable = element => visible(element) && !element.matches(':disabled') && !element.closest('[inert],fieldset[disabled]') && element.getAttribute('aria-disabled') !== 'true';
  const controls = () => [...document.querySelectorAll('.v3-main button,.v3-main uni-button,.v3-main input,.v3-main select,.v3-main textarea')];
  const timingNames = new Set(['auth', 'firebase_lookup', 'identity', 'repo_identity', 'd1', 'projection', 'serialize', 'app', 'jwt', 'certificates', 'firebase-account-lookup', 'repository_identity', 'd1_read', 'calculation', 'serialization', 'authentication', 'application', 'firebase_account']);
  const parsedTiming = header => (header || '').split(',').flatMap(part => {
    const match = part.trim().match(/^([A-Za-z_][A-Za-z0-9_-]*)(?:;[^,]*)?$/), duration = part.match(/(?:^|;)\s*dur=([\d.]+)/);
    return match && duration && timingNames.has(match[1]) && Number.isFinite(Number(duration[1])) ? [{ name: match[1], duration: Number(duration[1]) }] : [];
  });
  globalThis.__performancePass = { api, current, begin(spec) {
    current.value = { ...spec, start: spec.navigationStart ? 0 : spec.startNow ? performance.now() : null, from: api.length,
      visibleMs: null, freshMs: null, readyMs: null, emptyFrames: 0, prematureFrames: 0, done: false };
  } };
  const eventStart = () => { const m = current.value; if (m && m.start === null && !m.fromFirstApi) m.start = performance.now(); };
  document.addEventListener('click', eventStart, true); document.addEventListener('change', eventStart, true);
  document.addEventListener('submit', eventStart, true); document.addEventListener('keydown', event => { if (event.key === 'Enter') eventStart(); }, true);
  globalThis.fetch = async (...args) => {
    const url = new URL(typeof args[0] === 'string' ? args[0] : args[0].url, location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return originalFetch(...args);
    const record = { scope: url.pathname.split('/').at(-1), startedMs: performance.now(), completedMs: null, status: null, bytes: 0 };
    api.push(record); const m = current.value;
    if (m && m.start === null && m.fromFirstApi) m.start = record.startedMs;
    try {
      const response = await originalFetch(...args), text = await response.clone().text();
      record.bytes = new TextEncoder().encode(text).length; record.status = response.status; record.completedMs = performance.now();
      const trace = response.headers.get('X-Coliving-Trace'); record.traceId = /^[a-f\d-]{36}$/i.test(trace || '') ? trace : null;
      record.serverTiming = parsedTiming(response.headers.get('Server-Timing'));
      record.cacheStatus = response.headers.get('CF-Cache-Status') || null;
      return response;
    } catch { record.completedMs = performance.now(); record.status = 0; throw new Error('Household read failed during timing.'); }
  };
  function frame() {
    const m = current.value;
    if (m && !m.done && m.start !== null) {
      const shell = document.querySelector('.v3-shell'), main = shell?.querySelector('.v3-main'), content = main?.querySelector('.v3-content');
      const section = main?.querySelector('h1')?.textContent.trim().toLowerCase(), body = content?.textContent || '';
      const expected = m.section || 'home';
      let correct = section === expected && visible(content) && shell?.getAttribute('data-content-ready') !== 'false';
      // The fixed local fixture is deliberately nonempty. A page title alone
      // cannot prove that the previous period or temporary zeroes were replaced.
      if (m.requireNonempty && expected === 'home') correct = correct && body.includes('Benchmark September') && body.includes('1 charges · 1 invoices');
      if (m.requireNonempty && expected === 'bills') {
        const selected = main?.querySelector('select[aria-label="Billing period"]')?.selectedOptions?.[0]?.textContent;
        const invoice = selected?.includes('Benchmark October') ? 'bill-b' : 'bill-a';
        correct = correct && visible(document.getElementById('v3-bill-' + invoice));
      }
      if (m.requireNonempty && expected === 'balances') correct = correct && body.includes('Benchmark Resident') && body.includes('12.34');
      if (m.requireNonempty && expected === 'attendance') correct = correct && body.includes('24 present days in this range.');
      if (m.billId) correct = correct && visible(document.getElementById('v3-bill-' + m.billId));
      if (m.periodId) correct = correct && main?.querySelector('select[aria-label="Billing period"]')?.value === m.periodId;
      const elapsed = performance.now() - m.start, requests = api.slice(m.from), pending = requests.some(row => row.completedMs === null);
      const apiSucceeded = requests.every(row => row.status === 200);
      const actions = controls();
      const action = actions.find(node => /^(Add bill|Save and confirm attendance|Record transfer|Save expected bills)$/.test(node.textContent.trim()));
      const editable = actions.some(node => usable(node) && ((node.matches('input,textarea,select') && node.getAttribute('aria-label') !== 'Billing period') || /^(Save|Record transfer|Confirm receipt|Edit$|Calculate split|Publish settlement)/.test(node.textContent.trim())));
      if (correct && m.visibleMs === null) m.visibleMs = elapsed;
      const ready = correct && !pending && apiSucceeded && shell.getAttribute('data-load-state') === 'ready' && !content.disabled;
      if (ready && m.freshMs === null) m.freshMs = elapsed;
      if (ready && (!action || usable(action)) && m.readyMs === null) m.readyMs = elapsed;
      if (m.requireNonempty && !correct && /Start your first bill|0 charges · 0 invoices/.test(body)) m.emptyFrames++;
      if ((!correct || pending || shell?.getAttribute('data-load-state') !== 'ready') && editable) m.prematureFrames++;
      if (m.readyMs !== null) m.done = true;
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
export async function begin(page, spec) { await page.evaluate(spec => __performancePass.begin(spec), spec); }
export async function finish(page) { return boundedHostedOperation(() => finishWork(page), { timeoutMs: 60000, name: 'browser-measurement' }); }
async function finishWork(page) {
  await page.waitForFunction(() => __performancePass.current.value?.done, null, { timeout: hostedTimeout(60000), polling: 'raf' });
  return page.evaluate(() => {
    const m = __performancePass.current.value, reads = __performancePass.api.slice(m.from);
    const readyCutoff = m.start + m.readyMs;
    const assets = performance.getEntriesByType('resource').filter(row => new URL(row.name).origin === location.origin && new URL(row.name).pathname.startsWith('/assets/'));
    return { name: m.name, startedAt: new Date(performance.timeOrigin + m.start).toISOString(), observedAt: new Date().toISOString(), firstApiStartMs: reads[0]?.startedMs ?? null,
      visibleMs: m.visibleMs, freshMs: reads.length ? m.freshMs : null, readyMs: m.readyMs,
      assetsCompletedByReady: { count: assets.filter(row => row.responseEnd <= readyCutoff).length,
        transferBytes: assets.filter(row => row.responseEnd <= readyCutoff).reduce((sum, row) => sum + row.transferSize, 0),
        encodedBytes: assets.filter(row => row.responseEnd <= readyCutoff).reduce((sum, row) => sum + row.encodedBodySize, 0),
        decodedBytes: assets.filter(row => row.responseEnd <= readyCutoff).reduce((sum, row) => sum + row.decodedBodySize, 0) },
      apiReads: reads.length, apiBytes: reads.reduce((sum, row) => sum + row.bytes, 0),
      emptyFrames: m.emptyFrames, prematureFrames: m.prematureFrames,
      requests: reads.map(row => ({ ...row, startedMs: row.startedMs - m.start, completedMs: row.completedMs - m.start })),
      resources: performance.getEntriesByType('resource').map(row => { const url = new URL(row.name); return {
        origin: url.origin === location.origin ? 'application' : url.hostname,
        path: url.origin === location.origin && url.pathname.startsWith('/assets/') ? url.pathname : url.origin === location.origin && url.pathname.startsWith('/api/') ? url.pathname : '/',
        type: row.initiatorType, phase: row.startTime > readyCutoff ? 'started-after-ready' : row.responseEnd > readyCutoff ? 'overlapped-ready' : 'completed-by-ready', startMs: row.startTime, durationMs: row.duration, transferBytes: row.transferSize,
        encodedBytes: row.encodedBodySize, decodedBytes: row.decodedBodySize,
        serverTiming: (row.serverTiming || []).map(item => ({ name: item.name, duration: item.duration })) }; }) };
  });
}
export async function navigate(page, section) {
  const selector = await page.locator('.v3-bottom').isVisible() ? '.v3-bottom' : '.v3-sidebar';
  if (section === 'notifications') await page.getByRole('button', { name: 'Open notifications', exact: true }).filter({ visible: true }).click();
  else if (section === 'household') await page.locator('.v3-header').getByRole('button', { name: 'Household', exact: true }).click();
  else await page.locator(selector).getByRole('button', { name: section[0].toUpperCase() + section.slice(1), exact: true }).click();
}
export async function measure(page, spec, action) { return boundedHostedOperation(async () => { await begin(page, spec); await action(); return finish(page); }, { timeoutMs: 60000, name: 'browser-action' }); }
