const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1026-487-0_26.1026.487.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright');

// Integrated local design verification; this does not exercise production
// authentication, financial persistence or real payments.
function freeze() {
 const Original = Date, now = Date.UTC(2026, 10, 3, 4);
 window.Date = class extends Original { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } };
}

(async () => {
 const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE || 'C:/Users/lshar/AppData/Local/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-win64/chrome-headless-shell.exe' });
 const errors = [];
 const create = async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 1050 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(8000); page.on('pageerror', error => errors.push(error.message)); await page.addInitScript(freeze);
  await page.goto(pathToFileURL(path.join(__dirname, 'resident-bills-preview-browser.html')).href);
  const frame = page.frameLocator('iframe'), resident = frame.locator('#resident-entry'), bills = resident.locator('[data-resident-bills]');
  await bills.getByRole('heading', { name: 'Bills', exact: true }).waitFor();
  const inspect = () => resident.evaluate(() => window.ownerResidentEntry.inspect());
  const saved = () => resident.evaluate(() => window.ownerRecipientData.getState());
  const state = () => resident.evaluate(() => window.ownerRecipientJoin.getState());
  const originals = await resident.evaluate(() => ({ main: window.ownerMobilePreview.getExportData(), fern: window.ownerFernPreview.getExportData() }));
  const unchangedOwner = async () => assert.deepEqual(await resident.evaluate(() => ({ main: window.ownerMobilePreview.getExportData(), fern: window.ownerFernPreview.getExportData() })), originals);
  const settle = () => resident.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const fit = async () => {
   for (const width of [320, 390, 736, 390]) {
    await page.setViewportSize({ width, height: 1050 }); await settle();
    const bounds = await resident.evaluate(element => { const main = element.querySelector('main'), phone = element.querySelector('.ac-phone').getBoundingClientRect(); return { client: main.clientWidth, scroll: main.scrollWidth, left: phone.left, right: phone.right, viewport: innerWidth }; });
    assert.ok(bounds.scroll <= bounds.client + 1, JSON.stringify({ width, ...bounds }));
    assert.ok(bounds.left >= -1 && bounds.right <= bounds.viewport + 1, JSON.stringify({ width, ...bounds }));
   }
  };
  const shot = async name => { await fit(); await resident.locator('.ac-phone').screenshot({ path: path.join(__dirname, name), animations: 'disabled' }); };
  const nativeBack = async () => { await resident.evaluate(() => history.back()); await resident.locator('[data-rb-sheet]').waitFor({ state: 'detached' }); await settle(); };
  return { page, frame, resident, bills, inspect, saved, state, unchangedOwner, settle, fit, shot, nativeBack };
 };
 try {
  const t = await create(), fixture = { accountId: 'sample-bills-jay', householdId: 'willow-house', residentId: 'willow-jay' };
  const projection = () => t.resident.evaluate((_element, ids) => window.ownerResidentBillsData.get(ids.accountId, ids.householdId), fixture);
  const select = async key => { await t.bills.locator(`[data-strip-key="${key}"] button`).tap(); await t.settle(); assert.equal((await t.inspect()).bills.periodKey, key); };
  const sheet = t.resident.locator('[data-rb-sheet]');
  const openBill = async (period, category) => { const id = `willow-${period}-${category}`; await t.bills.locator(`[data-rb-bill="${id}"]`).tap(); await sheet.waitFor(); assert.deepEqual((await t.inspect()).bills.overlay, { type: 'bill', billId: id }); return id; };
  const closeSheet = async () => { await sheet.locator('[data-rb-action="close-sheet"]').tap(); await t.settle(); assert.equal(await sheet.count(), 0); };
  const stableBalance = async () => { assert.equal(await t.bills.locator('[data-rb-outstanding]').getAttribute('data-cents'), '6510'); assert.match(await t.bills.locator('.rb-receivable').innerText(), /40\.00.*owed to you/i); };
  const hiddenShares = async () => { assert.equal(await t.bills.locator('[data-rb-personal]').count(), 5); assert.deepEqual(await t.bills.locator('[data-rb-personal]').evaluateAll(elements => elements.map(element => element.getAttribute('data-cents'))), [null, null, null, null, null]); assert.equal(await t.bills.locator('[data-rb-period-personal]').getAttribute('data-cents'), null); assert.match(await t.bills.innerText(), /Waiting for attendance/); };
  const initial = await projection(), initialSaved = await t.saved();
  assert.equal((await t.inspect()).householdId, fixture.householdId);
  assert.equal(initial.summary.outstandingCents, 6510); assert.equal(initial.summary.receivableCents, 4000);
  assert.deepEqual(initial.summary.byRecipient.map(row => [row.id, row.cents]), [['willow-alex', 6510]]);
  assert.deepEqual(initial.summary.byRecipient[0].periods.map(row => [row.key, row.cents]), [['2026-09', 6010], ['2026-10', 500]]);
  assert.equal((await t.inspect()).bills.periodKey, '2026-11'); await stableBalance(); await hiddenShares();
  assert.doesNotMatch(await t.resident.innerText(), /Request review|Add bill|Publish settlement|Edit bill|Review split rule/);
  assert.equal(await t.resident.locator('[data-rb-period-strip] select,[data-rb-action="payments"]').count(), 0, 'No period dropdown or unfinished payment destination');
  assert.ok((await t.bills.locator('[data-strip-key]').evaluateAll(elements => elements.map(element => element.dataset.stripKey))).every(key => key <= '2026-12'));
  await t.shot('resident-bills-waiting.png');

  // Period browsing changes the bill composition, never the accumulated debt.
  await select('2026-09'); await stableBalance(); assert.equal(await t.bills.locator('[data-rb-period-personal]').getAttribute('data-cents'), '9010');
  await select('2026-10'); await stableBalance(); assert.equal(await t.bills.locator('[data-rb-period-personal]').getAttribute('data-cents'), '2500');
  assert.deepEqual(await t.bills.locator('[data-rb-personal]').evaluateAll(elements => elements.map(element => Number(element.dataset.cents))), [0, 0, 0, 2000, 500], 'A genuine zero published usage share remains distinct from a hidden estimate');
  await t.bills.locator('[data-rb-action="balance"]').tap(); await sheet.waitFor(); assert.match(await sheet.innerText(), /65\.10/); assert.match(await sheet.innerText(), /60\.10/); assert.match(await sheet.innerText(), /5\.00/); assert.match(await sheet.innerText(), /Owed to you.*40\.00/s);
  await t.shot('resident-bills-balance.png'); await t.nativeBack(); assert.equal(await sheet.count(), 0); assert.equal((await t.inspect()).page, 'bills'); assert.equal((await t.inspect()).bills.periodKey, '2026-10'); await stableBalance();

  // The sheet retains exact service dates and restores its originating bill,
  // focus and scroll; Back closes it before navigating away from Bills.
  await select('2026-09'); const publishedBefore = (await projection()).periods.filter(period => period.status === 'published');
  const lastRow = t.bills.locator('[data-rb-bill="willow-2026-09-refuse"]'); await lastRow.scrollIntoViewIfNeeded(); await t.settle();
  const scroll = () => Promise.all([t.resident.evaluate(() => ({ x: scrollX, y: scrollY })), t.page.evaluate(() => ({ x: scrollX, y: scrollY }))]);
  const originScroll = await scroll();
  await openBill('2026-09', 'refuse'); await closeSheet();
  assert.equal(await lastRow.evaluate(element => document.activeElement === element), true, 'Closing returns focus to the exact originating bill');
  const returnedScroll = await scroll();
  returnedScroll.forEach((point, index) => assert.ok(Math.abs(point.y - originScroll[index].y) <= 1, 'Closing retains origin scroll'));
  await openBill('2026-09', 'water'); assert.match(await sheet.locator('.rb-sheet-date').innerText(), /16 Aug.*15 Sep.*2026/); assert.match(await sheet.innerText(), /retained as published/); await t.nativeBack(); assert.equal(await sheet.count(), 0); assert.equal((await t.inspect()).bills.periodKey, '2026-09'); assert.equal(await t.bills.locator('[data-rb-bill="willow-2026-09-water"]').evaluate(element => document.activeElement === element), true, 'Browser Back restores the bill trigger too');

  // Nov's usage service range crosses October/November. Draft attendance must
  // not unlock any personal estimate, including fixed Internet/Refuse shares.
  await select('2026-11'); await openBill('2026-11', 'electricity'); assert.match(await sheet.locator('.rb-sheet-date').innerText(), /17 Oct.*15 Nov.*2026/); assert.equal(await sheet.locator('[data-rb-detail-personal]').getAttribute('data-cents'), null);
  await sheet.locator('[data-rb-action="attendance"]').tap(); await t.resident.getByRole('heading', { name: 'Attendance', exact: true }).waitFor();
  assert.equal((await t.inspect()).month, '2026-11'); assert.equal((await t.inspect()).attendanceReturn.billId, 'willow-2026-11-electricity');
  assert.equal(await t.resident.locator('[data-re-date="2026-11-01"]').getAttribute('data-state'), 'unknown');
  assert.equal(await t.resident.locator('[data-re-date="2026-11-02"]').getAttribute('data-guests'), '2');
  await t.resident.locator('[data-re-date="2026-11-15"]').tap(); assert.equal(Object.keys((await t.inspect()).draft.edits).length, 15);
  assert.deepEqual(await t.saved(), initialSaved, 'An unsaved calendar change does not alter the saved source');
  await t.resident.locator('[data-re-action="back-bills"]').tap(); await sheet.waitFor(); assert.equal((await t.inspect()).bills.periodKey, '2026-11'); assert.equal(await sheet.locator('[data-rb-detail-personal]').getAttribute('data-cents'), null); assert.equal((await projection()).periods.find(period => period.key === '2026-11').estimateReady, false);
  await sheet.locator('[data-rb-action="attendance"]').tap(); await t.resident.getByRole('heading', { name: 'Attendance', exact: true }).waitFor(); assert.equal(Object.keys((await t.inspect()).draft.edits).length, 15);
  await t.resident.locator('[data-re-action="save"]').tap(); await t.resident.getByText('Attendance saved.', { exact: true }).waitFor(); await t.resident.locator('[data-re-action="back-bills"]').tap(); await sheet.waitFor();
  assert.equal(await sheet.locator('[data-rb-detail-personal]').getAttribute('data-cents'), '3200'); assert.match(await sheet.innerText(), /2 guest-days/); assert.match(await sheet.innerText(), /Not payable until/); await t.shot('resident-bill-detail.png'); await closeSheet();
  assert.equal(await t.bills.locator('[data-rb-period-personal]').getAttribute('data-cents'), '8100'); assert.deepEqual(await t.bills.locator('[data-rb-personal]').evaluateAll(elements => elements.map(element => Number(element.dataset.cents))), [3200, 1600, 800, 2000, 500]); const ownReady = (await t.inspect()).membership.records; assert.equal(ownReady['2026-10-16'], undefined); assert.equal(ownReady['2026-11-16'], undefined, 'Unknown dates outside actual usage service ranges do not block the estimate'); await stableBalance(); await t.shot('resident-bills-ready.png');

  // Readiness is collective over actual charge dates. A missing other-person
  // date hides all amounts without leaking that person's private dates.
  const readySaved = await t.saved(); await t.resident.evaluate(() => { const data = window.ownerRecipientData.getState(), maya = data.households.find(home => home.id === 'willow-house').residents.find(person => person.id === 'willow-maya'); delete maya.records['2026-11-03']; if (!window.ownerRecipientData.hydrate(data)) throw new Error('Could not prepare missing-attendance fixture'); });
  await t.resident.locator('.re-bottom [data-re-action="attendance"]').tap(); await t.resident.locator('.re-bottom [data-re-action="bills"]').tap(); await hiddenShares();
  const waiting = (await projection()).periods.find(period => period.key === '2026-11'); assert.equal(waiting.waitingForOthers, true); assert.deepEqual(waiting.missingOwnDates, []); assert.ok(waiting.bills.every(bill => bill.personalShareCents === null));
  assert.match(await t.bills.innerText(), /other residents/); assert.doesNotMatch(await t.bills.innerText(), /Maya.*(?:3 Nov|Nov 3)|2026-11-03/); assert.equal(await t.bills.locator('[data-rb-action="attendance"]').count(), 0);
  await openBill('2026-11', 'internet'); assert.equal(await sheet.locator('[data-rb-detail-personal]').getAttribute('data-cents'), null); assert.equal(await sheet.locator('[data-rb-action="attendance"]').count(), 0); await closeSheet();
  await t.resident.evaluate((_element, saved) => { if (!window.ownerRecipientData.hydrate(saved)) throw new Error('Could not restore sample attendance'); }, readySaved); await select('2026-10'); await select('2026-11'); assert.equal(await t.bills.locator('[data-rb-period-personal]').getAttribute('data-cents'), '8100');

  // Correcting saved dates/guests can update an unpublished estimate, while
  // issued shares, original evidence and directed balances remain immutable.
  await select('2026-09'); await openBill('2026-09', 'electricity'); assert.match(await sheet.innerText(), /Attendance changes do not alter this published share/); await sheet.locator('[data-rb-action="attendance"]').tap(); await t.resident.getByRole('heading', { name: 'Attendance', exact: true }).waitFor(); assert.equal((await t.inspect()).month, '2026-08', 'Published attendance opens its actual service month'); await t.resident.locator('[data-re-period-strip] [data-strip-key="2026-09"] button').tap(); await t.resident.locator('[data-re-mode]').check(); await t.resident.locator('[data-re-date="2026-09-10"]').tap(); await t.resident.locator('[data-re-guests]').check(); await t.resident.locator('[data-re-date="2026-09-10"]').tap(); await t.resident.locator('[data-re-action="save"]').tap(); await t.resident.getByText('Attendance saved.', { exact: true }).waitFor();
  assert.equal((await t.inspect()).membership.records['2026-09-10'], false); assert.equal((await t.inspect()).membership.guests['2026-09-10'], 1); assert.deepEqual((await projection()).periods.filter(period => period.status === 'published'), publishedBefore);
  await t.resident.locator('[data-re-action="back-bills"]').tap(); await sheet.waitFor(); assert.equal((await t.inspect()).bills.periodKey, '2026-09'); assert.equal(await sheet.locator('[data-rb-detail-personal]').getAttribute('data-cents'), '3100'); await closeSheet(); await stableBalance();

  // Restore the selected period and open sheet from the account-scoped host
  // snapshot, then prove another household/account cannot borrow that context.
  await select('2026-11'); await openBill('2026-11', 'gas'); const snapshot = await t.state(); await closeSheet();
  const restored = await create(); await restored.resident.evaluate((_element, saved) => window.dispatchEvent(new CustomEvent('openai:set_globals', { detail: { globals: { widgetState: { modelContent: { recipientJoin: saved } } } } })), snapshot); await restored.resident.locator('[data-rb-sheet]').waitFor(); assert.equal((await restored.inspect()).bills.periodKey, '2026-11'); assert.deepEqual((await restored.inspect()).bills.overlay, { type: 'bill', billId: 'willow-2026-11-gas' }); assert.equal(await restored.resident.locator('[data-rb-detail-personal]').getAttribute('data-cents'), '800'); await restored.unchangedOwner(); await restored.page.close();
  await t.resident.evaluate(() => { const fixtures = window.ownerRecipientData.fixtures(), current = window.ownerRecipientJoin.getState().account, result = window.ownerRecipientData.accept(fixtures.cedar.token, current); if (!result.ok) throw new Error(result.message); }); await t.resident.locator('[data-re-action="menu"]').tap(); await t.resident.locator('[data-re-household="cedar-house"]').tap(); await t.resident.locator('.re-bottom [data-re-action="bills"]').tap(); assert.match(await t.bills.innerText(), /No bills yet/); assert.equal(await t.bills.locator('[data-rb-outstanding]').getAttribute('data-cents'), '0'); assert.equal(await sheet.count(), 0);
  await t.resident.locator('[data-re-action="menu"]').tap(); await t.resident.locator('[data-re-household="willow-house"]').tap(); await t.resident.locator('.re-bottom [data-re-action="bills"]').tap(); assert.equal((await t.inspect()).bills.periodKey, '2026-11'); await stableBalance();
  await t.resident.locator('[data-re-action="menu"]').tap(); await t.resident.locator('[data-re-action="switch-account"]').tap(); const join = t.frame.locator('#recipient-join'); await join.locator('[name="email"]').fill('maya@example.invalid'); await join.locator('[name="password"]').fill('SampleOnly-Resident-Bills!'); await join.locator('[data-rj-action="auth-submit"]').tap(); await t.resident.getByRole('heading', { name: 'Overview', exact: true }).waitFor(); assert.equal((await t.inspect()).accountId, 'sample-maya'); assert.equal((await t.inspect()).householdId, 'maple-house'); await t.resident.locator('.re-bottom [data-re-action="bills"]').tap(); assert.match(await t.resident.locator('main').innerText(), /Financial setup in progress/); assert.equal(await t.resident.locator('[data-rb-outstanding]').count(), 0); assert.equal(await sheet.count(), 0); assert.equal(await t.resident.evaluate(() => window.ownerResidentBillsData.get('sample-maya', 'willow-house')), null);
  await t.unchangedOwner(); await t.page.close();
  assert.deepEqual(errors, []);
  console.log('PASS: Resident Bills accumulated directed balances, period navigation, collective saved-only estimates, cross-month attendance return, frozen published shares, sheet Back/focus/scroll, saved restoration, household/account isolation, preserved owner examples and 320/390/736px layouts without runtime errors.');
 } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
