const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1026-487-0_26.1026.487.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright');

// Local prototype behavior only, using the same isolated financial profile as
// Resident Bills. No production account, payment or publication is exercised.
function freeze() { const Original = Date, now = Date.UTC(2026, 10, 3, 4); window.Date = class extends Original { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }; }

(async () => {
 const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE || 'C:/Users/lshar/AppData/Local/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-win64/chrome-headless-shell.exe' });
 const errors = [];
 const create = async savedBoot => {
  const page = await browser.newPage({ viewport: { width: 390, height: 1050 }, isMobile: true, hasTouch: true }); page.setDefaultTimeout(8000); page.on('pageerror', error => errors.push(error.message)); await page.addInitScript(freeze);
  if (savedBoot) await page.addInitScript(saved => { window.openai = { ...(window.openai || {}), widgetState: { modelContent: { recipientJoin: saved } } }; }, savedBoot);
  await page.goto(pathToFileURL(path.join(__dirname, 'resident-overview-preview-browser.html')).href);
  const frame = page.frameLocator('iframe'), resident = frame.locator('#resident-entry'), overview = resident.locator('[data-resident-overview]'); await overview.getByRole('heading', { name: 'Overview', exact: true }).waitFor();
  const inspect = () => resident.evaluate(() => window.ownerResidentEntry.inspect());
  const state = () => resident.evaluate(() => window.ownerRecipientJoin.getState());
  const settle = () => resident.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const originals = await resident.evaluate(() => ({ main: window.ownerMobilePreview.getExportData(), fern: window.ownerFernPreview.getExportData() }));
  const unchangedOwner = async () => assert.deepEqual(await resident.evaluate(() => ({ main: window.ownerMobilePreview.getExportData(), fern: window.ownerFernPreview.getExportData() })), originals);
  const fit = async () => { for (const width of [320, 390, 736, 390]) { await page.setViewportSize({ width, height: 1050 }); await settle(); const b = await resident.evaluate(element => { const main = element.querySelector('main'), phone = element.querySelector('.ac-phone').getBoundingClientRect(); return { client: main.clientWidth, scroll: main.scrollWidth, left: phone.left, right: phone.right, width: innerWidth }; }); assert.ok(b.scroll <= b.client + 1, JSON.stringify({ width, ...b })); assert.ok(b.left >= -1 && b.right <= b.width + 1, JSON.stringify({ width, ...b })); } };
  const shot = async name => { await fit(); await resident.locator('.ac-phone').screenshot({ path: path.join(__dirname, name), animations: 'disabled' }); };
  return { page, frame, resident, overview, inspect, state, settle, unchangedOwner, fit, shot };
 };
 try {
  const t = await create(), rail = t.overview.locator('[data-ro-viewport]'), bar = t.overview.locator('[data-ro-scrollbar]'), chart = t.overview.locator('[data-ro-chart]');
  const selected = key => t.overview.locator(`[data-ro-period="${key}"][aria-pressed="true"]`);
  const select = async key => { await t.overview.locator(`[data-ro-period="${key}"]`).tap(); await selected(key).waitFor(); await t.settle(); };
  const breakdown = () => t.overview.locator('[data-ro-category]').evaluateAll(rows => Object.fromEntries(rows.map(row => [row.dataset.roCategory, row.querySelector('[data-ro-category-amount]').getAttribute('data-cents')])));
  const balance = async () => { assert.match(await t.overview.locator('[data-ro-action="balance"]').innerText(), /65\.10/); };
  const pending = async () => { await selected('2026-11').waitFor(); assert.equal(await t.overview.locator('[data-ro-total]').getAttribute('data-cents'), null); assert.doesNotMatch(await t.overview.locator('[data-ro-total]').innerText(), /\$?0\.00/); assert.ok(Object.values(await breakdown()).every(value => value === null)); await balance(); };
  const historyBack = async heading => { await t.resident.evaluate(() => history.back()); await t.resident.getByRole('heading', { name: heading, exact: true }).waitFor(); await t.settle(); };
  await pending(); assert.equal(await chart.count(), 1); assert.equal(await chart.locator('[data-ro-chart-period="2026-11"]').getAttribute('data-known'), 'false'); assert.equal(await chart.locator('[data-ro-point="2026-11"]').count(), 0, 'Unconfirmed period is a gap, never a zero-valued point'); assert.equal(await chart.locator('[data-ro-point]').count(), 2); assert.equal(await t.overview.locator('[data-ro-category]').count(), 5); assert.match(await t.overview.innerText(), /Your (?:estimated )?share/i); assert.doesNotMatch(await t.overview.innerText(), /Request review|Add bill|Publish settlement/);
  assert.equal(await t.overview.locator('select,[data-ro-action="previous"],[data-ro-action="next"]').count(), 0);
  assert.ok((await t.overview.locator('[data-ro-period]').evaluateAll(elements => elements.map(element => element.dataset.roPeriod))).every(key => key <= '2026-12'));
  assert.equal(await bar.isVisible(), true); assert.ok((await bar.boundingBox()).height >= 44);
  assert.equal(await rail.evaluate(element => Math.abs(element.scrollLeft - (element.scrollWidth - element.clientWidth)) < 2), true, 'Latest period starts at the trailing edge');
  assert.equal(await rail.evaluate(element => { const edge = element.getBoundingClientRect().left; return [...element.querySelectorAll('[data-ro-period]')].some(button => { const r = button.getBoundingClientRect(); return r.left < edge && r.right > edge; }); }), true, 'An older period peeks into the scroll viewport');
  await t.shot('resident-overview-pending.png');

  // Native keyboard controls and taps select real issued values, never the
  // outstanding balance or a household total in place of the personal share.
  await bar.focus(); await t.page.keyboard.press('Home'); await selected('2026-09').waitFor(); assert.equal(await t.overview.locator('[data-ro-total]').getAttribute('data-cents'), '9010');
  assert.deepEqual(await breakdown(), { Electricity: '3100', Water: '3100', Gas: '310', Internet: '2000', Refuse: '500' }); await balance();
  await t.page.keyboard.press('ArrowRight'); await selected('2026-10').waitFor(); assert.equal(await t.overview.locator('[data-ro-total]').getAttribute('data-cents'), '2500'); assert.deepEqual(await breakdown(), { Electricity: '0', Water: '0', Gas: '0', Internet: '2000', Refuse: '500' }); await balance();
  await t.page.keyboard.press('End'); await pending(); await select('2026-09');

  // The chart and period buttons are one continuously moving track. Check it
  // during a real pointer drag, before releasing or committing the selection.
  const beforeDrag = await rail.evaluate(element => { window.__residentOverviewTrack = element.querySelector('[data-ro-track]'); return { scroll: element.scrollLeft, chartX: element.querySelector('[data-ro-chart]').getBoundingClientRect().x, buttonX: element.querySelector('[data-ro-period]').getBoundingClientRect().x, max: element.scrollWidth - element.clientWidth }; });
  assert.ok(beforeDrag.max > 10); const box = await rail.boundingBox(), distance = Math.min(24, beforeDrag.max / 2);
  await t.page.mouse.move(box.x + box.width * 0.7, box.y + 50); await t.page.mouse.down(); await t.page.mouse.move(box.x + box.width * 0.7 - distance, box.y + 50, { steps: 5 });
  const duringDrag = await rail.evaluate(element => ({ sameTrack: element.querySelector('[data-ro-track]') === window.__residentOverviewTrack, scroll: element.scrollLeft, chartX: element.querySelector('[data-ro-chart]').getBoundingClientRect().x, buttonX: element.querySelector('[data-ro-period]').getBoundingClientRect().x }));
  assert.equal(duringDrag.sameTrack, true, 'Dragging keeps the same DOM track'); assert.ok(duringDrag.scroll > beforeDrag.scroll + 5); assert.ok(Math.abs((duringDrag.chartX - beforeDrag.chartX) - (duringDrag.buttonX - beforeDrag.buttonX)) < 1); assert.ok(Math.abs((beforeDrag.chartX - duringDrag.chartX) - (duringDrag.scroll - beforeDrag.scroll)) < 1);
  await t.page.mouse.up(); await t.settle(); await select('2026-09'); await t.shot('resident-overview-history.png');

  // Category and period links carry the displayed period. Native Back closes
  // the bill sheet first, then restores the exact Overview selection.
  await t.overview.locator('[data-ro-category="Electricity"]').tap(); const sheet = t.resident.locator('[data-rb-sheet]'); await sheet.waitFor(); assert.equal((await t.inspect()).bills.periodKey, '2026-09'); assert.equal(await sheet.locator('[data-rb-detail-personal]').getAttribute('data-cents'), '3100');
  await t.resident.evaluate(() => history.back()); await sheet.waitFor({ state: 'detached' }); assert.equal((await t.inspect()).page, 'bills'); await historyBack('Overview'); await selected('2026-09').waitFor(); assert.equal(await t.overview.locator('[data-ro-total]').getAttribute('data-cents'), '9010');
  await t.overview.locator('[data-ro-action="bills"]').tap(); await t.resident.getByRole('heading', { name: 'Bills', exact: true }).waitFor(); assert.equal((await t.inspect()).bills.periodKey, '2026-09'); assert.equal(await sheet.count(), 0); await historyBack('Overview'); await selected('2026-09').waitFor();
  const oldOverview = await t.state(); const reloaded = await create(oldOverview); await reloaded.overview.locator('[data-ro-period="2026-11"][aria-pressed="true"]').waitFor(); assert.equal(await reloaded.overview.locator('[data-ro-total]').getAttribute('data-cents'), null, 'Reload ignores an old selected Overview period'); await reloaded.unchangedOwner(); await reloaded.page.close();
  await t.resident.locator('.re-bottom [data-re-action="attendance"]').tap(); await t.resident.locator('.re-bottom [data-re-action="overview"]').tap(); await pending();

  // Only saved attendance can expose the provisional total; it never enters
  // the outstanding headline. Overview and Bills reconcile category for category.
  await t.overview.locator('[data-ro-action="attendance"]').tap(); await t.resident.getByRole('heading', { name: 'Attendance', exact: true }).waitFor(); assert.equal((await t.inspect()).month, '2026-11'); await t.resident.locator('[data-re-date="2026-11-15"]').tap();
  await t.resident.locator('.re-bottom [data-re-action="overview"]').tap(); await pending(); await t.overview.locator('[data-ro-action="attendance"]').tap(); await t.resident.getByRole('heading', { name: 'Attendance', exact: true }).waitFor(); assert.equal(Object.keys((await t.inspect()).draft.edits).length, 15); await t.resident.locator('[data-re-action="save"]').tap(); await t.resident.getByText('Attendance saved.', { exact: true }).waitFor(); await t.resident.locator('.re-bottom [data-re-action="overview"]').tap(); await selected('2026-11').waitFor(); assert.equal(await t.overview.locator('[data-ro-total]').getAttribute('data-cents'), '8100'); assert.match(await t.overview.innerText(), /Estimate/); await balance();
  assert.deepEqual(await breakdown(), { Electricity: '3200', Water: '1600', Gas: '800', Internet: '2000', Refuse: '500' }); await select('2026-09'); assert.match(await t.overview.locator('[data-ro-period="2026-11"]').innerText(), /2026 · Estimate/, 'An unselected ready estimate remains labelled provisional'); assert.equal(await t.overview.locator('[data-ro-total]').getAttribute('data-cents'), '9010'); await select('2026-11'); await t.shot('resident-overview-ready.png'); await t.overview.locator('[data-ro-action="bills"]').tap(); await t.resident.getByRole('heading', { name: 'Bills', exact: true }).waitFor(); assert.equal((await t.inspect()).bills.periodKey, '2026-11'); assert.equal(await t.resident.locator('[data-rb-period-personal]').getAttribute('data-cents'), '8100');

  // A different member sees their own unfinished household, not Willow's
  // history, dates, balance or another account's selected category.
  await t.resident.locator('[data-re-action="menu"]').tap(); await t.resident.locator('[data-re-action="switch-account"]').tap(); const join = t.frame.locator('#recipient-join'); await join.locator('[name="email"]').fill('maya@example.invalid'); await join.locator('[name="password"]').fill('SampleOnly-Overview!'); await join.locator('[data-rj-action="auth-submit"]').tap(); await t.resident.getByRole('heading', { name: 'Overview', exact: true }).waitFor(); assert.equal((await t.inspect()).householdId, 'maple-house'); assert.equal((await t.inspect()).accountId, 'sample-maya'); assert.match(await t.resident.locator('main').innerText(), /Financial setup in progress/); assert.equal(await t.resident.locator('[data-ro-chart],[data-ro-period],[data-ro-category]').count(), 0); assert.doesNotMatch(await t.resident.locator('main').innerText(), /65\.10|81\.00|90\.10|Willow|Jay/);
  await t.unchangedOwner(); await t.page.close(); assert.deepEqual(errors, []);
  console.log('PASS: personal Overview history/breakdown, pending gaps versus genuine zeros, separate outstanding, native keyboard/drag/peek/bar, contextual Bills Back, latest on entry/reload, saved-only estimates, empty-member isolation, preserved owner examples and 320/390/736px layouts without runtime errors.');
 } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
