const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1026-487-0_26.1026.487.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright');

// Local, sample-data UI verification. Real authentication, durable financial
// persistence, delivery and end-to-end payment workflows remain release checks.
function freeze() { const Original = Date, now = Date.UTC(2026, 10, 3, 4); window.Date = class extends Original { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }; }

(async () => {
 const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE || 'C:/Users/lshar/AppData/Local/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-win64/chrome-headless-shell.exe' });
 const errors = [];
 async function create(model) {
  const page = await browser.newPage({ viewport: { width: 390, height: 1100 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  page.setDefaultTimeout(8000); page.on('pageerror', error => errors.push(error.message)); await page.addInitScript(freeze);
  if (model) await page.addInitScript(saved => { if (window !== window.top) return; const state = JSON.stringify({ modelContent: saved, privateContent: {} }); if (new TextEncoder().encode(state).length > 16 * 1024) throw new Error('Saved test snapshot exceeds renderer storage ceiling'); localStorage.setItem('codex:visualization-widget-state-v2:' + JSON.stringify([location.pathname, location.search]), state); }, model);
  await page.goto(pathToFileURL(path.join(__dirname, 'resident-payments-preview-browser.html')).href);
  const frame = page.frameLocator('iframe'), resident = frame.locator('#resident-entry'), main = resident.locator('main');
  await resident.locator('[data-resident-payments]').waitFor();
  const settle = () => resident.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const data = () => resident.evaluate(() => { const state = window.ownerResidentEntry.inspect(); return window.ownerResidentPaymentsData.get(state.accountId, state.householdId); });
  const inspect = () => resident.evaluate(() => window.ownerResidentEntry.inspect());
  async function fit() { for (const width of [320, 390, 736, 390]) { await page.setViewportSize({ width, height: 1100 }); await settle(); const bounds = await resident.evaluate(element => { const content = element.querySelector('main'), phone = element.querySelector('.ac-phone').getBoundingClientRect(); return { client: content.clientWidth, scroll: content.scrollWidth, left: phone.left, right: phone.right, viewport: innerWidth }; }); assert.ok(bounds.scroll <= bounds.client + 1, JSON.stringify({ width, ...bounds })); assert.ok(bounds.left >= -1 && bounds.right <= bounds.viewport + 1, JSON.stringify({ width, ...bounds })); } }
  async function shot(name) { await fit(); await resident.locator('.ac-phone').screenshot({ path: path.join(__dirname, name), animations: 'disabled' }); }
  const nav = name => resident.locator(`.re-bottom [data-re-action="${name}"]`).tap();
  const projection = () => resident.evaluate(() => { const state = window.ownerResidentEntry.inspect(); return window.ownerResidentBillsData.get(state.accountId, state.householdId); });
  const action = name => resident.locator(`[data-rp-action="${name}"]`);
  const nativeBack = async () => { await resident.evaluate(() => history.back()); await settle(); };
  const heading = name => resident.getByRole('heading', { name, exact: true }).waitFor();
  const form = resident.locator('[data-rp-form]');
  async function add({ received = false, personId, amount, paidOn = '2026-11-03' } = {}) { await nav('payments'); await action('add').tap(); await heading('Add payment'); if (received) await resident.locator('[data-rp-direction-switch]').check(); if (personId) await resident.locator(`[data-rp-person-picker] [data-strip-key="${personId}"] button`).tap(); if (amount !== undefined) await form.locator('[name="amount"]').fill(amount); await form.locator('[name="paidOn"]').fill(paidOn); }
  return { page, frame, resident, main, settle, data, inspect, fit, shot, nav, projection, action, nativeBack, heading, form, add };
 }
 try {
  const t = await create();
  assert.equal((await t.data()).summary.outstandingCents, 6510);
  assert.equal((await t.data()).summary.receivableCents, 4000);
  assert.match(await t.main.innerText(), /You owe/);
  assert.match(await t.main.innerText(), /Owed to you/);
  assert.equal(await t.resident.locator('.re-bottom button').count(), 4);
  const ownerBefore = await t.resident.evaluate(() => ({ main: window.ownerMobilePreview.getExportData(), fern: window.ownerFernPreview.getExportData() }));
  const shares = projection => projection.periods.map(period => ({ key: period.key, personal: period.personalShareCents, household: period.householdTotalCents, bills: period.bills }));
  const issuedBefore = shares(await t.projection());
  await t.shot('resident-payments.png');

  // The ordinary sender report is allocated over both periods but remains
  // outstanding. Published costs and incoming obligations are independent.
  await t.add(); assert.equal(await t.form.locator('[name="amount"]').inputValue(), '65.10');
  assert.equal(await t.resident.locator('[data-rp-direction-switch]').isChecked(), false);
  await t.form.locator('[name="amount"]').fill('62.00');
  assert.match(await t.resident.locator('[data-rp-preview]').innerText(), /60\.10/);
  assert.match(await t.resident.locator('[data-rp-preview]').innerText(), /1\.90/);
  await t.shot('resident-payments-add.png');
  await t.action('save').tap(); await t.heading('Payment details');
  const outgoingId = (await t.inspect()).payments.paymentId;
  let outgoing = (await t.data()).payments.find(payment => payment.id === outgoingId);
  assert.equal(outgoing.status, 'pending'); assert.equal(outgoing.amountCents, 6200);
  assert.deepEqual(outgoing.allocations.map(row => [row.periodKey, row.amountCents]), [['2026-09', 6010], ['2026-10', 190]]);
  assert.equal((await t.data()).summary.outstandingCents, 6510); assert.equal((await t.data()).summary.receivableCents, 4000);
  assert.equal(await t.action('confirm').count(), 0, 'A sender cannot confirm receipt on somebody else’s behalf');
  await t.nav('bills'); assert.equal(await t.resident.locator('[data-rb-outstanding]').getAttribute('data-cents'), '6510');
  assert.deepEqual(shares(await t.projection()), issuedBefore);
  await t.nav('payments'); await t.action('history').tap(); await t.action('payment').filter({ hasText: '62.00' }).tap();
  await t.action('cancel').tap(); assert.equal((await t.data()).payments.find(row => row.id === outgoing.id).status, 'cancelled');
  assert.equal((await t.data()).summary.outstandingCents, 6510);

  // Direct receipts belong to the signed-in recipient and immediately reduce
  // only the actual sender's incoming obligation. Reversal preserves history.
  await t.add({ received: true, personId: 'willow-maya' }); assert.equal(await t.form.locator('[name="amount"]').inputValue(), '20.00');
  await t.action('save').tap(); await t.heading('Payment details');
  const receivedId = (await t.inspect()).payments.paymentId; let received = (await t.data()).payments.find(row => row.id === receivedId);
  assert.equal(received.toId, 'willow-jay'); assert.equal(received.fromId, 'willow-maya'); assert.equal(received.recordedBy, 'willow-jay'); assert.equal(received.status, 'confirmed');
  assert.equal((await t.data()).summary.receivableCents, 2000); assert.equal((await t.data()).summary.outstandingCents, 6510);
  await t.nav('overview'); assert.equal((await t.projection()).summary.receivableCents, 2000); assert.deepEqual(shares(await t.projection()), issuedBefore);
  await t.nav('payments'); await t.action('history').tap(); await t.resident.locator(`[data-rp-action="payment"][data-rp-payment="${receivedId}"]`).tap();
  await t.action('reverse').tap(); await t.heading('Reverse payment'); assert.match(await t.main.innerText(), /20\.00 becomes outstanding again/);
  await t.form.locator('[name="reason"]').fill('Entered the wrong amount'); await t.action('save').tap();
  received = (await t.data()).payments.find(row => row.id === receivedId); assert.equal(received.status, 'reversed'); assert.equal(received.history.at(-1).reason, 'Entered the wrong amount');
  assert.equal((await t.data()).summary.receivableCents, 4000);

  // Unsaved values survive opening a source breakdown, an explicit Bills visit,
  // and the exact return path. Native Back dismisses the sheet first.
  await t.add({ amount: '17.43', paidOn: '2026-11-02' });
  const breakdown = t.resident.locator('[data-rp-preview] [data-rp-action="breakdown"]').first();
  await breakdown.tap(); const sheet = t.resident.locator('[data-rp-overlay]'); await sheet.waitFor();
  assert.match(await sheet.innerText(), /Aug–Sep 2026/); assert.match(await sheet.innerText(), /Original bill shares before payments/);
  await t.action('open-bills').tap(); await t.resident.locator('[data-resident-bills]').waitFor();
  assert.equal((await t.inspect()).bills.periodKey, '2026-09');
  await t.resident.locator('[data-re-action="back-payment"]').tap(); await sheet.waitFor();
  assert.equal((await t.inspect()).payments.screen, 'entry');
  await t.nativeBack(); await sheet.waitFor({ state: 'detached' });
  assert.equal(await t.form.locator('[name="amount"]').inputValue(), '17.43'); assert.equal(await t.form.locator('[name="paidOn"]').inputValue(), '2026-11-02');
  assert.equal(await breakdown.evaluate(element => element === document.activeElement), true);
  await breakdown.tap(); await t.page.keyboard.press('Escape'); await sheet.waitFor({ state: 'detached' }); assert.equal(await t.form.locator('[name="amount"]').inputValue(), '17.43');

  // Bills exposes each actual counterparty and returns to the same balance
  // sheet and selected period, including the opposing incoming obligation.
  await t.nav('bills'); await t.resident.locator('[data-rb-period-strip] [data-strip-key="2026-10"] button').tap();
  await t.resident.locator('[data-rb-action="balance"]').tap(); const billSheet = t.resident.locator('[data-rb-sheet]'); await billSheet.waitFor();
  await billSheet.locator('[data-rb-action="payments"][data-rb-recipient="willow-alex"][data-rb-direction="outgoing"]').tap();
  await t.heading('You owe Alex'); await t.action('back').tap(); await billSheet.waitFor();
  assert.equal((await t.inspect()).bills.periodKey, '2026-10'); assert.equal((await t.inspect()).bills.overlay.type, 'balance');
  await billSheet.locator('[data-rb-action="payments"][data-rb-recipient="willow-maya"][data-rb-direction="incoming"]').tap();
  await t.heading('Maya owes you'); await t.nativeBack(); await billSheet.waitFor(); await billSheet.getByRole('button', { name: 'Close', exact: true }).tap();

  // Real wrapper storage seeds restore the ledger plus an unfinished form.
  await t.nav('payments'); await t.action('add').tap(); await t.form.locator('[name="amount"]').fill('11.22');
  const saved = await t.resident.evaluate(() => window.ownerRecipientJoin.getState());
  const restored = await create({ recipientJoin: saved }); await restored.heading('Add payment');
  assert.equal(await restored.form.locator('[name="amount"]').inputValue(), '11.22');
  assert.equal((await restored.data()).payments.find(row => row.id === receivedId).status, 'reversed');
  assert.equal((await restored.data()).payments.find(row => row.id === outgoing.id).status, 'cancelled');
  await restored.page.close();
  assert.deepEqual(await t.resident.evaluate(() => ({ main: window.ownerMobilePreview.getExportData(), fern: window.ownerFernPreview.getExportData() })), ownerBefore);
  await t.page.close();

  // Excess received money becomes visible credit. A pending refund reserves
  // its amount; cancelling releases it, without altering published bill costs.
  const c = await create(); await c.add({ received: true, personId: 'willow-maya', amount: '100.00' });
  assert.match(await c.resident.locator('[data-rp-preview]').innerText(), /80\.00/); await c.action('save').tap(); await c.heading('Payment details');
  const creditId = (await c.inspect()).payments.paymentId; await c.action('credit').tap(); await c.heading('Maya’s credit');
  assert.equal((await c.data()).credits.find(row => row.id === creditId).availableCents, 8000);
  await c.action('refund').tap(); await c.heading('Record refund'); await c.form.locator('[name="amount"]').fill('30.00'); await c.action('save').tap(); await c.heading('Refund details');
  const refundId = (await c.inspect()).payments.paymentId; let credit = (await c.data()).credits.find(row => row.id === creditId);
  assert.equal(credit.remainingCents, 8000); assert.equal(credit.reservedCents, 3000); assert.equal(credit.availableCents, 5000);
  assert.equal((await c.data()).payments.find(row => row.id === refundId).status, 'pending');
  await c.shot('resident-payments-refund.png');
  await c.action('cancel').tap(); credit = (await c.data()).credits.find(row => row.id === creditId); assert.equal(credit.reservedCents, 0); assert.equal(credit.availableCents, 8000);
  await c.nav('payments'); await c.resident.locator(`[data-rp-action="credit"][data-rp-credit="${creditId}"]`).tap(); await c.shot('resident-payments-credit.png');
  await c.resident.locator(`[data-rp-action="payment"][data-rp-payment="${creditId}"]`).tap(); await c.action('reverse').tap();
  assert.match(await c.main.innerText(), /20\.00 becomes outstanding again/); assert.match(await c.main.innerText(), /80\.00 unused credit is removed/);
  await c.form.locator('[name="reason"]').fill('Receipt was entered in error'); await c.action('save').tap();
  assert.equal((await c.data()).summary.receivableCents, 4000); assert.equal((await c.data()).credits.some(row => row.id === creditId), false);
  await c.page.close();

  // Prepare another verified sample membership, then exercise the real
  // recipient's UI confirmation and both parties' grouped notification links.
  // This is not a substitute for real invitation/authentication E2E coverage.
  const n = await create();
  await n.resident.evaluate(() => { const saved = window.ownerRecipientData.getState(), home = saved.households.find(home => home.id === 'willow-house'); home.accounts['willow-alex'] = { accountId: 'sample-bills-alex', email: 'bills-alex@example.invalid', linkedAt: '2026-06-01T00:00:00.000Z', invitationId: null }; if (!window.ownerRecipientData.hydrate(saved)) throw new Error('Could not prepare the recipient sample membership'); });
  await n.add({ received: true, personId: 'willow-maya', amount: '1.00' }); await n.action('save').tap();
  const privateReceipt = (await n.inspect()).payments.paymentId;
  await n.add({ amount: '62.00' }); await n.action('save').tap(); const sentId = (await n.inspect()).payments.paymentId;
  await n.resident.evaluate(() => { if (!window.ownerRecipientJoin.openHousehold({ account: { accountId: 'sample-bills-alex', email: 'bills-alex@example.invalid', verified: true }, householdId: 'willow-house', page: 'payments' })) throw new Error('Could not open the prepared recipient session'); });
  await n.heading('Payments'); assert.equal((await n.inspect()).accountId, 'sample-bills-alex');
  assert.equal((await n.data()).payments.some(row => row.id === privateReceipt), false, 'Other residents’ unrelated transfers remain private');
  await n.resident.locator('[data-re-action="notifications"]').tap();
  await n.resident.locator(`.re-updates [data-re-payment="${sentId}"]`).tap(); await n.heading('Review payment');
  await n.action('confirm').tap(); assert.equal((await n.data()).payments.find(row => row.id === sentId).status, 'confirmed');
  await n.resident.evaluate(() => window.ownerRecipientJoin.openHousehold({ account: { accountId: 'sample-bills-jay', email: 'bills-jay@example.invalid', verified: true }, householdId: 'willow-house', page: 'payments' })); await n.nav('payments'); await n.heading('Payments');
  assert.equal((await n.data()).summary.outstandingCents, 310); assert.equal((await n.data()).summary.receivableCents, 3900);
  await n.nav('bills'); assert.equal(await n.resident.locator('[data-rb-outstanding]').getAttribute('data-cents'), '310');
  await n.nav('overview'); await n.resident.locator('[data-re-action="notifications"]').tap();
  await n.resident.locator(`.re-updates [data-re-payment="${sentId}"]`).tap(); await n.heading('Payment details');
  await n.action('back').tap(); await n.heading('Overview');

  await n.resident.evaluate(() => { const fixture = window.ownerRecipientData.fixtures(), account = window.ownerRecipientJoin.getState().account; if (!window.ownerRecipientData.accept(fixture.cedar.token, account).ok) throw new Error('Could not prepare second-household membership'); });
  await n.resident.locator('[data-re-action="menu"]').tap(); await n.resident.locator('[data-re-household="cedar-house"]').tap(); await n.nav('payments');
  assert.equal((await n.data()).summary.outstandingCents, 0); assert.equal((await n.data()).payments.length, 0); assert.equal(await n.resident.locator('[data-rp-receivable]').count(), 0);
  assert.doesNotMatch(await n.main.innerText(), /65\.10|62\.00|Willow/);
  await n.resident.locator('[data-re-action="menu"]').tap(); await n.resident.locator('[data-re-household="willow-house"]').tap(); await n.nav('payments'); assert.equal((await n.data()).summary.outstandingCents, 310);
  await n.add({ amount: '2.22' }); await n.resident.locator('[data-re-action="menu"]').tap(); await n.resident.locator('[data-re-action="switch-account"]').tap();
  const join = n.frame.locator('#recipient-join'); await join.locator('[name="email"]').fill('maya@example.invalid'); await join.locator('[name="password"]').fill('SampleOnly-Resident-Payments!'); await join.locator('[data-rj-action="auth-submit"]').tap(); await n.heading('Overview');
  assert.equal((await n.inspect()).householdId, 'maple-house'); await n.nav('payments'); assert.equal((await n.data()).payments.length, 0); assert.equal((await n.data()).summary.outstandingCents, null); assert.equal((await n.data()).financialPending, true); assert.match(await n.main.innerText(), /Financial setup in progress/);
  assert.equal(await n.resident.evaluate(() => window.ownerResidentPaymentsData.get('sample-maya', 'willow-house')), null);
  await n.resident.locator('[data-re-action="menu"]').tap(); await n.resident.locator('[data-re-action="sign-out"]').tap(); await join.getByRole('heading', { name: 'Welcome back', exact: true }).waitFor();
  await n.nativeBack(); assert.equal(await n.resident.isVisible(), false); assert.equal(await n.resident.evaluate(() => window.ownerRecipientJoin.getState().account), null);
  await n.page.close();
  assert.deepEqual(errors, []);
  console.log('PASS: Resident Payments balances, sent/received/FIFO/status history, credit/refund/reversal, unchanged published shares, contextual Bills/sheet Back and drafts, real saved-state restore, recipient confirmation/bell links, account/household/sign-out isolation, and 320/390/736px layouts without runtime errors.');
 } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
