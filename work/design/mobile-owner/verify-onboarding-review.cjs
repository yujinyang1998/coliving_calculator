const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

// Actual interactions with the saved local design. No real files, accounts,
// invitations or deployed households are imported or changed by this check.
function freeze() {
 const Original = Date, now = Date.UTC(2026, 10, 8, 4);
 window.Date = class extends Original { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } };
}

(async () => {
 const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_EXECUTABLE ? { executablePath: process.env.CHROMIUM_EXECUTABLE } : {}) });
 const errors = [], pages = []; let maxBytes = 0;
 async function create(name) {
  const page = await browser.newPage({ viewport: { width: 390, height: 1100 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce', acceptDownloads: true });
  pages.push(page); page.setDefaultTimeout(10000); page.on('pageerror', error => errors.push(error.message)); await page.addInitScript(freeze);
  await page.goto(pathToFileURL(path.join(__dirname, 'index.html')).href);
  const frame = page.frameLocator('iframe'), anchor = frame.locator('#owner-mobile-simple'), setup = frame.locator('#owner-household-setup'), resident = frame.locator('#resident-entry');
  await anchor.getByRole('heading', { name: 'Overview', exact: true }).waitFor();
  const a = (action, id) => setup.locator(`[data-hs-action="${action}"]${id ? `[data-id="${id}"]` : ''}`);
  const f = key => setup.locator(`[data-hi-field="${key}"]`);
  const state = () => anchor.evaluate(() => window.ownerMobileSetup.getState());
  const original = await anchor.evaluate(() => ({ main: window.ownerMobilePreview.getExportData(), fern: window.ownerFernPreview.getExportData() }));
  async function drawer() { await anchor.locator('[data-action="menu"]').tap(); const menu = frame.getByRole('dialog', { name: 'Household menu', exact: true }); await menu.waitFor(); return menu; }
  await (await drawer()).locator('[data-hw-action="create"]').tap();
  await setup.locator('[data-hs-field="name"]').fill(name); await a('continue').tap();
  async function sample(kind = 'hi-sample') { await a('hi-route', 'records').tap(); await a('hi-method', 'sample').tap(); await a(kind).tap(); await a('hi-import-review').tap(); await a('hi-review-roster').tap(); await a('continue').tap(); await a('continue').tap(); await setup.getByRole('heading', { name: 'Review past records', exact: true }).waitFor(); }
  async function fit(root, stem) {
   for (const width of [320, 390, 736]) {
    await page.setViewportSize({ width, height: 1100 });
    await root.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const bounds = await root.evaluate(element => { const main = element.querySelector('main'), phone = element.querySelector('.ac-phone').getBoundingClientRect(); return { left: phone.left, right: phone.right, viewport: innerWidth, scroll: main.scrollWidth, client: main.clientWidth }; });
    assert.ok(bounds.left >= -1 && bounds.right <= bounds.viewport + 1 && bounds.scroll <= bounds.client + 1, JSON.stringify({ width, ...bounds }));
    if (stem) await root.locator('.ac-phone').screenshot({ path: path.join(__dirname, `onboarding-review-${stem}-${width}.png`), animations: 'disabled' });
   }
   await page.setViewportSize({ width: 390, height: 1100 });
  }
  async function resume(id) { const menu = await drawer(); const toggle = menu.locator('[data-hw-action="toggle"]'); if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.tap(); await menu.locator(`[data-hw-action="resume"][data-hw-id="${id}"]`).tap(); }
  async function assertIsolated() { assert.deepEqual(await anchor.evaluate(() => ({ main: window.ownerMobilePreview.getExportData(), fern: window.ownerFernPreview.getExportData() })), original, 'Onboarding must preserve existing households'); }
  async function compact() { const size = await anchor.evaluate(() => { const store = window.ownerMobileHouseholdStore, current = store.inspect(), bytes = value => new TextEncoder().encode(JSON.stringify(value)).length, join = store.getJoinState(); return { bytes: current.bytes, contexts: Object.fromEntries(Object.entries(current.contexts).map(([key, value]) => [key, bytes(value)])), registry: bytes(current.registry), join: join ? Object.fromEntries(Object.entries(join).map(([key, value]) => [key, bytes(value)])) : {} }; }); maxBytes = Math.max(maxBytes, size.bytes); assert.ok(size.bytes <= 16000, `Complete sample draft exceeds the host persistence ceiling: ${JSON.stringify(size)}`); }
  return { page, frame, anchor, setup, resident, a, f, state, sample, fit, resume, assertIsolated, compact };
 }
 async function editBill(t, id, amount) { const current = (await t.state()).historical; const bill = current.bills.find(row => row.id === id); if (current.expandedPeriod !== bill.periodKey) await t.a('hi-expand-period', bill.periodKey).tap(); await t.a('hi-edit-bill', id).tap(); await t.f('bill-amount:' + id).fill(amount); await t.a('hi-save-bill', id).tap(); }
 try {
  if (!process.argv.includes('--resident-only')) {
  const t = await create('Review errors');
  assert.match(await t.a('hi-route', 'balances').innerText(), /credit/i); assert.match(await t.a('hi-route', 'records').innerText(), /starting balances/i); await t.fit(t.setup, 'opening');
  await t.sample('hi-sample-errors');
  assert.equal(await t.a('hi-confirm-history').isDisabled(), true); assert.equal(await t.setup.getByRole('button', { name: /exclude|skip bill/i }).count(), 0);
  await t.a('hi-period-handling', 'source-import-2026-09-electricity').filter({ hasText: 'Split after setup' }).tap(); assert.equal((await t.state()).historical.bills[0].handling, 'split', 'Unknown-period rows still support their group handling control'); await t.a('hi-period-handling', 'source-import-2026-09-electricity').filter({ hasText: 'Keep as history' }).tap();
  const issues = t.setup.locator('[data-hs-action="hi-fix-issue"]');
  assert.ok(await issues.count() >= 4, 'The error sample must expose dates, amount and required payer issues'); assert.match(await t.setup.innerText(), /source row/i); await t.fit(t.setup, 'errors');
  const pendingId = await t.anchor.evaluate(() => window.ownerMobileSetup.getContextId());
  let saved = false;
  while (await issues.count()) {
   const issue = issues.first(), id = await issue.getAttribute('data-id'), field = await issue.getAttribute('data-field'); await issue.tap();
   const focus = await t.setup.evaluate(() => ({ field: document.activeElement.dataset.hiField, action: document.activeElement.dataset.hsAction }));
   if (field === 'payerId') { assert.equal(focus.action, 'hi-payer:' + id); await t.a('hi-payer:' + id, 'setup-owner').tap(); }
   else { const key = { start: 'bill-start:', end: 'bill-end:', amountCents: 'bill-amount:' }[field]; assert.ok(key, `Unexpected essential issue field ${field}`); assert.equal(focus.field, key + id); await t.f(key + id).fill(field === 'start' ? '2026-08-16' : field === 'end' ? '2026-09-15' : '60.00'); }
   if (!saved) { await t.fit(t.setup, 'focused-error'); await t.compact(); await t.a('save-exit').tap(); await t.setup.waitFor({ state: 'hidden' }); await t.resume(pendingId); saved = true; }
   await t.a('hi-save-bill', id).tap();
  }
  assert.equal(await t.a('hi-confirm-history').isEnabled(), true); assert.equal((await t.state()).historical.counts.find(row => row.personId === 'setup-import-jay').confirmed, false, 'Unknown optional attendance is allowed through setup');
  await t.a('hi-confirm-history').tap(); await t.setup.getByRole('heading', { name: 'Starting balances', exact: true }).waitFor(); await t.assertIsolated(); await t.page.close();

  for (const choice of ['current', 'file']) {
   const r = await create('Replacement ' + choice); await r.sample();
   if (choice === 'current') {
    await r.a('hi-new-period').tap(); await r.f('manual-start').fill('2026-06-01'); await r.f('manual-end').fill('2026-06-30'); await r.setup.getByRole('spinbutton', { name: 'Refuse amount', exact: true }).fill('12.00'); await r.a('hi-save-period').tap();
   }
   await editBill(r, 'import-2026-09-electricity', '260.00');
   // Issue and use a real local invitation, then return to history before replacing.
   await r.a('hi-confirm-history').tap(); await r.a('hi-finish-balances').tap(); await r.a('invite', 'setup-import-jay').tap();
   const invitation = r.setup.locator('[data-hs-invitation-container]'); await invitation.locator('[data-pr-action="back"]').tap(); await r.a('back').tap(); await r.a('back').tap();
   const before = await r.state(), unchanged = value => ({ bills: value.historical.bills, balances: value.historical.balances, counts: value.historical.counts, rooms: value.rooms, residents: value.residents, accounts: value.accounts, invitations: value.invitations, name: value.name });
   await r.a('hi-replace').tap(); await r.a('hi-corrected-sample').tap();
   assert.match(await r.setup.innerText(), /added/i); assert.match(await r.setup.innerText(), /changed/i); assert.match(await r.setup.innerText(), /removed/i); assert.match(await r.setup.innerText(), /260\.00/); assert.match(await r.setup.innerText(), /250\.00/); assert.equal(await r.a('hi-confirm-replacement').isDisabled(), true); await r.compact();
   if (choice === 'current') {
    await r.fit(r.setup, 'replacement');
    const id = await r.anchor.evaluate(() => window.ownerMobileSetup.getContextId());
    await r.a('save-exit').tap(); await r.setup.waitFor({ state: 'hidden' });
    // Reload the actual renderer storage, rather than hydrating the same in-memory object.
    await r.page.waitForFunction(() => { const raw = localStorage.getItem('codex:visualization-widget-state-v2:' + JSON.stringify([location.pathname, location.search])); return raw && JSON.parse(raw).modelContent?.householdRegistry?.setups?.some(item => item.snapshot?.historical?.replacement); });
    await r.page.reload(); await r.anchor.getByRole('heading', { name: 'Overview', exact: true }).waitFor(); await r.resume(id);
    assert.equal(await r.a('hi-confirm-replacement').isDisabled(), true, 'Unresolved replacement conflict survives a real reload');
    await r.a('hi-cancel-replacement').tap(); assert.deepEqual(unchanged(await r.state()), unchanged(before), 'Cancel must preserve records, manual changes, identities and invitations');
    await r.a('hi-replace').tap(); await r.a('hi-corrected-sample').tap();
   }
   const conflicts = r.setup.locator(`[data-hs-action="hi-conflict"][data-choice="${choice}"]`); assert.ok(await conflicts.count() >= 1);
   while (await r.a('hi-confirm-replacement').isDisabled()) { const buttons = await conflicts.all(); let picked = false; for (const button of buttons) { if (await button.getAttribute('aria-pressed') !== 'true') { await button.tap(); picked = true; break; } } assert.ok(picked, 'Every blocking conflict must expose an explicit resolution'); }
   await r.a('hi-confirm-replacement').tap();
   const after = await r.state(), history = after.historical;
   assert.equal(history.bills.find(row => row.id === 'import-2026-09-electricity').amountCents, choice === 'current' ? 26000 : 25000);
   assert.equal(history.bills.some(row => row.id === 'import-2026-09-refuse'), false); assert.equal(history.bills.find(row => row.id === 'import-corrected-internet').amountCents, 4500); assert.equal(history.balances.find(row => row.id === 'opening-maya').amountCents, 9000);
   assert.equal(history.bills.filter(row => row.id === 'import-corrected-internet').length, 1); assert.equal(history.bills.length, choice === 'current' ? 11 : 10);
   if (choice === 'current') assert.equal(history.bills.find(row => row.id.startsWith('manual-')).amountCents, 1200);
   for (const key of ['name', 'rooms', 'residents', 'accounts', 'invitations']) assert.deepEqual(after[key], before[key], `Replacement must preserve ${key}`);
   if (choice === 'current') { await r.a('hi-replace').tap(); await r.a('hi-corrected-sample').tap(); assert.equal(await r.setup.locator('[data-hs-action="hi-conflict"]').count(), 0, 'An unchanged replacement does not conflict with the retained app edit'); await r.a('hi-confirm-replacement').tap(); assert.deepEqual((await r.state()).historical.bills, history.bills, 'Repeated corrected upload must preserve the retained edit and never append duplicate bills'); }
   assert.equal(await r.a('hi-confirm-history').isEnabled(), true, 'Missing optional recorded shares on the added history bill do not block setup'); await r.assertIsolated(); await r.page.close();
  }
  const b = await create('Balances replacement'); await b.a('hi-route', 'balances').tap(); await b.a('hi-method', 'sample').tap(); await b.a('hi-sample').tap(); await b.a('hi-import-review').tap(); await b.a('hi-review-roster').tap(); await b.a('continue').tap(); await b.a('continue').tap();
  await b.setup.getByRole('heading', { name: 'Starting balances', exact: true }).waitFor(); await b.a('hi-replace').tap(); await b.a('hi-corrected-sample').tap(); assert.equal((await b.state()).historical.balances[0].amountCents, 8000, 'Comparison does not commit the replacement early'); await b.a('hi-confirm-replacement').tap();
  await b.setup.getByRole('heading', { name: 'Starting balances', exact: true }).waitFor(); assert.equal((await b.state()).historical.balances[0].amountCents, 9000); assert.equal((await b.state()).historical.bills.length, 0, 'Balances-only replacement never imports the records-route bills'); await b.assertIsolated(); await b.page.close();
  }
  const v = await create('Linked resident review'); await v.sample();
  const setupId = await v.anchor.evaluate(() => window.ownerMobileSetup.getContextId());
  async function openResident(beforeFinish) {
   if (beforeFinish) await v.a('preview-resident').tap();
   else await v.frame.locator(`[data-onboarding-resident="${setupId}"]:visible`).tap();
   const join = v.frame.locator('#recipient-join');
   if (await join.isVisible() && await join.locator('[data-rj-action="join"]').isVisible()) await join.locator('[data-rj-action="join"]').tap();
   await v.resident.waitFor({ state: 'visible' });
  }
  const nav = name => v.resident.locator(`.re-bottom [data-re-action="${name}"]`).tap();
  const residentState = () => v.resident.evaluate(() => window.ownerResidentEntry.inspect());
  const returnOwner = () => v.frame.locator('[data-onboarding-return-owner]:visible').tap();
  async function settings() { await v.resident.locator('[data-re-action="menu"]').tap(); await v.resident.locator('.re-drawer [data-re-action="settings"]').tap(); await v.resident.getByRole('heading', { name: 'Settings', exact: true }).waitFor(); }
  await openResident(true);
  const joined = await residentState(); assert.equal(joined.householdId, 'onboarding-' + setupId); assert.equal(joined.membership.residentId, 'setup-import-maya'); assert.equal(joined.membership.setupIncomplete, true);
  for (const destination of ['overview', 'bills', 'payments']) {
   await nav(destination); await v.resident.locator('[data-re-financial-pending]').waitFor();
   assert.match(await v.resident.locator('main').innerText(), /Financial setup in progress/); assert.doesNotMatch(await v.resident.locator('main').innerText(), /\$\s*\d|No bills yet|All settled/);
  }
  await v.fit(v.resident, 'resident-pending');
  await settings(); await v.resident.locator('[data-rs-financial-pending]').waitFor();
  assert.equal(await v.resident.locator('[data-rs-action="export-full"]').isDisabled(), true); assert.equal(await v.resident.locator('[data-rs-action="export-workbook"]').isDisabled(), true);
  const exportError = await v.resident.evaluate(() => { const state = window.ownerResidentEntry.inspect(); try { window.ownerResidentSettingsExports.get(state.accountId, state.householdId); return ''; } catch (error) { return error.message; } }); assert.match(exportError, /setup.*progress/i, 'A direct export call must also respect the completion gate');
  await v.resident.locator('[data-re-action="notifications"]').tap(); assert.doesNotMatch(await v.resident.locator('.re-updates').innerText(), /\$\s*\d/); await v.resident.locator('[data-re-action="close-updates"]').tap();
  await nav('attendance'); await v.resident.locator('[data-re-date="2026-11-08"]').tap(); await v.resident.locator('[data-re-action="save"]').tap();
  const ownSaved = await residentState(); assert.equal(ownSaved.membership.records['2026-11-08'], true, 'Own attendance remains usable during setup'); await v.compact();
  await returnOwner(); await v.setup.getByRole('heading', { name: 'Review past records', exact: true }).waitFor();
  assert.equal((await v.state()).accounts['setup-import-maya'].accountId, joined.accountId, 'Actual joining links the same resident identity in the owner setup'); assert.ok((await v.state()).invitations.some(invitation => invitation.residentId === 'setup-import-maya' && invitation.status === 'used'));
  await editBill(v, 'import-2026-09-electricity', '260.00'); await v.a('hi-replace').tap(); await v.a('hi-corrected-sample').tap(); assert.equal(await v.a('hi-confirm-replacement').isDisabled(), true); await v.compact();
  await v.a('save-exit').tap(); await v.setup.waitFor({ state: 'hidden' });
  await v.page.waitForFunction(() => { const raw = localStorage.getItem('codex:visualization-widget-state-v2:' + JSON.stringify([location.pathname, location.search])), model = raw && JSON.parse(raw).modelContent; return model?.householdRegistry?.setups?.some(item => item.snapshot?.historical?.replacement) && model?.recipientJoin?.data?.households?.some(home => home.id.startsWith('onboarding-')); });
  await v.page.reload(); await v.anchor.getByRole('heading', { name: 'Overview', exact: true }).waitFor(); await v.resume(setupId); assert.equal(await v.a('hi-confirm-replacement').isDisabled(), true, 'A joined resident and saved own attendance must not crowd the staged conflict out of persisted setup');
  assert.deepEqual(await v.anchor.evaluate((_root, identity) => window.ownerRecipientData.getMembership(identity.accountId, identity.householdId).records, joined), ownSaved.membership.records);
  await v.a('hi-cancel-replacement').tap(); await editBill(v, 'import-2026-09-electricity', '240.00');
  assert.equal((await v.state()).historical.bills.length, 10); await v.a('hi-confirm-history').tap(); await v.a('hi-finish-balances').tap(); await v.a('finish').tap(); await v.setup.waitFor({ state: 'hidden' });
  await openResident(false); assert.equal((await residentState()).membership.setupIncomplete, false); assert.deepEqual((await residentState()).membership.records, ownSaved.membership.records);
  const activated = await v.resident.evaluate(() => { const { accountId, householdId } = window.ownerResidentEntry.inspect(); return { bills: window.ownerResidentBillsData.get(accountId, householdId), payments: window.ownerResidentPaymentsData.get(accountId, householdId) }; });
  assert.equal(activated.bills.periods.length, 2); assert.equal(activated.bills.periods.find(period => period.historyOnly).personalShareCents, 15000); assert.equal(activated.bills.periods.filter(period => period.settlement).length, 0); assert.equal(activated.payments.summary.outstandingCents, 8000); assert.equal(activated.payments.payments.length, 0, 'Starting debt and historical shares are not receipts');
  const frozen = await v.resident.evaluate((_root, id) => {
   const { accountId, householdId } = window.ownerResidentEntry.inspect(), app = window.ownerMobileAppFactory.get(id), bills = window[app.prefix + 'Bills'], original = bills.getExportData;
   try {
    const periods = original(), period = periods.find(row => row.key === '2026-10'), invoice = structuredClone(period.invoices[0]); invoice.id = 'frozen-electricity'; invoice.periodKey = period.key; invoice.rows = [{ ...invoice.rows[0], category: 'Electricity', cents: 10000, allocation: { shares: { 'setup-import-maya': 5000 } } }];
    const changed = structuredClone(invoice); changed.rows[0].cents = 99900; changed.rows[0].allocation.shares['setup-import-maya'] = 49950;
    const draft = structuredClone(invoice); draft.id = 'new-unissued-water'; draft.rows[0].category = 'Water'; draft.rows[0].cents = 20000;
    bills.getExportData = () => periods.map(row => row.key === period.key ? { ...row, published: true, version: 1, settlementOwner: period.key, invoices: [changed, draft], history: [{ periods: [{ key: period.key }], invoices: [invoice] }] } : row);
    const projection = window.ownerResidentBillsData.get(accountId, householdId); return { issued: projection.periods.find(row => row.key === period.key), history: projection.periods.find(row => row.historyOnly) };
   } finally { bills.getExportData = original; }
  }, setupId);
  assert.equal(frozen.issued.householdTotalCents, 10000); assert.equal(frozen.issued.personalShareCents, 5000); assert.equal(frozen.issued.bills.length, 1); assert.equal(frozen.issued.bills[0].id, 'frozen-electricity'); assert.equal(frozen.history.personalShareCents, 15000, 'A post-publication draft cannot replace frozen issued history or disturb kept history');
  const reversal = await v.resident.evaluate(() => {
   const { accountId, householdId } = window.ownerResidentEntry.inspect(), bills = window.ownerResidentBillsData, payments = window.ownerResidentPaymentsData, originalSource = bills.paymentSource, saved = payments.getState(), original = originalSource(householdId);
   const obligation = { id: 'fixture-issued-charge', fromId: 'setup-import-maya', toId: 'setup-owner', amountCents: 20000, periodKey: '2026-10', settlementId: 'fixture-settlement', label: 'Sep–Oct 2026', start: '2026-09-16', end: '2026-10-15', bills: [] };
   const receipt = { id: 'fixture-owner-receipt', kind: 'payment', fromId: 'setup-import-maya', toId: 'setup-owner', amountCents: 10000, paidOn: '2026-11-08', status: 'confirmed', recordedBy: 'setup-owner', allocations: [{ obligationId: obligation.id, amountCents: 10000, periodKey: obligation.periodKey, settlementId: obligation.settlementId }], creditCents: 0, creditApplications: [], history: [{ status: 'confirmed', actorId: 'setup-owner', at: '2026-11-08' }] };
   try {
    bills.paymentSource = id => id === householdId ? { people: original.people, obligations: [obligation], payments: [structuredClone(receipt)], ownerRecipientId: 'setup-owner' } : originalSource(id);
    const before = payments.get(accountId, householdId).summary.outstandingCents, report = payments.record(accountId, householdId, { direction: 'sent', personId: 'setup-owner', amountCents: 2500, paidOn: '2026-11-08' });
    if (!report.ok) throw new Error(report.error); receipt.status = 'reversed'; receipt.history.push({ status: 'reversed', actorId: 'setup-owner', at: '2026-11-08', reason: 'Owner corrected receipt' });
    const after = payments.get(accountId, householdId); return { before, after: after.summary.outstandingCents, pending: after.payments.find(row => row.id === report.paymentId)?.status, sourceStatus: after.payments.find(row => row.id === receipt.id)?.status };
   } finally { bills.paymentSource = originalSource; if (!payments.hydrate(saved)) throw new Error('Could not restore the independent fixture journal'); }
  });
  assert.deepEqual(reversal, { before: 10000, after: 20000, pending: 'pending', sourceStatus: 'reversed' }, 'Owner receipt reversals remain authoritative after a resident creates a local report');
  await nav('bills'); await v.resident.locator('[data-rb-period-strip] [data-strip-key="2026-09"] button').tap(); assert.equal(await v.resident.locator('[data-rb-period-personal]').getAttribute('data-cents'), '15000'); assert.equal(await v.resident.locator('[data-rb-outstanding]').getAttribute('data-cents'), '8000'); await v.fit(v.resident, 'resident-history');
  await nav('payments'); assert.match(await v.resident.locator('main').innerText(), /80\.00/); await v.fit(v.resident, 'resident-payments');
  await settings(); assert.equal(await v.resident.locator('[data-rs-action="export-full"]').isEnabled(), true);
  const downloadPromise = v.page.waitForEvent('download'); await v.resident.locator('[data-rs-action="export-full"]').tap(); const downloaded = await downloadPromise, stream = await downloaded.createReadStream(), chunks = []; for await (const chunk of stream) chunks.push(chunk); const exported = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  assert.equal(exported.periods.find(period => period.shareStatus === 'Recorded history').personalShareCents, 15000); assert.equal(exported.payments.length, 0); assert.ok(!/accounts|invitations|@example\.invalid/.test(JSON.stringify(exported)), 'Resident export must not include account/invitation state');
  assert.deepEqual(exported.startingBalances.map(row => [row.fromId, row.toId, row.amountCents, row.outstandingCents]), [['setup-import-maya', 'setup-owner', 8000, 8000]], 'Resident export must retain the directed starting debt without creating a receipt');
  const openingRows = await v.resident.evaluate((_root, data) => window.ownerResidentSettingsExports.buildWorkbookRows(data).Settlements.filter(row => row['Record type'] === 'Agreed starting balance'), exported); assert.equal(openingRows.length, 1); assert.equal(openingRows[0]['Original obligation SGD'], 80);
  await returnOwner();
  await v.anchor.evaluate(() => window.ownerMobileHouseholds.getActivePreview().navigate('attendance'));
  const ownerRootId = await v.anchor.evaluate(() => window.ownerMobileHouseholds.getActiveRootId()), owner = v.frame.locator('#' + ownerRootId);
  await owner.locator('[data-attendance-period-strip] [data-strip-key="2026-11"] button').tap(); await owner.locator('[data-action="resident"][data-person="setup-import-maya"]').tap(); await owner.locator('[data-mode-switch]').check(); await owner.locator('[data-action="date"][data-date="2026-11-08"]').tap(); await owner.locator('[name="reason"]').fill('Owner checked the saved date with Maya'); await owner.locator('[data-action="save"]').tap();
  const expectedRecords = { ...ownSaved.membership.records, '2026-11-08': false };
  assert.deepEqual(await v.anchor.evaluate(() => window.ownerMobileHouseholds.getActivePreview().getExportData().attendance.records['setup-import-maya']), expectedRecords);
  await openResident(false); assert.deepEqual((await residentState()).membership.records, expectedRecords, 'Reopening the resident cannot overwrite a later saved owner amendment with stale recipient data'); await returnOwner();
  const issuedBefore = await v.anchor.evaluate(() => window.ownerMobileHouseholds.getActivePreview().getExportData());
  await v.anchor.evaluate((_root, id) => { const snapshot = window.ownerMobileHouseholds.getState().setups.find(item => item.id === id).snapshot; window.ownerMobileOnboardingDemo.finish(id, snapshot); }, setupId);
  assert.deepEqual(await v.anchor.evaluate(() => window.ownerMobileHouseholds.getActivePreview().getExportData()), issuedBefore, 'Repeating Finish must not duplicate costs, debt or saved attendance');
  await openResident(false); await nav('payments'); assert.match(await v.resident.locator('main').innerText(), /80\.00/); await v.compact();
  await v.page.waitForFunction(() => { const raw = localStorage.getItem('codex:visualization-widget-state-v2:' + JSON.stringify([location.pathname, location.search])); return raw && JSON.parse(raw).modelContent?.householdRegistry?.setups?.some(item => item.snapshot?.finished); });
  await v.page.reload(); await v.resident.waitFor({ state: 'visible' }); await nav('payments'); assert.match(await v.resident.locator('main').innerText(), /80\.00/); assert.deepEqual((await residentState()).membership.records, expectedRecords, 'Activated membership and amended attendance survive renderer reload');
  await v.assertIsolated(); await v.page.close();
  assert.deepEqual(errors, []);
  console.log((process.argv.includes('--resident-only') ? 'PASS resident activation: pre-Finish joining/attendance and gated finance/exports; history/starting debt activation; frozen publication and owner receipt reversals; later owner attendance amendments; repeated Finish; actual activated reload; household isolation; 320/390/736px layouts.' : 'PASS onboarding review: route clarity; essential correction/focus; optional unknowns; Save/resume; replacement changes/both conflict choices/cancellation; real saved-state reload; preserved manual work/invitations/households; pre-Finish joining/attendance and gated finance/exports; Finish activation/history/starting debt; frozen publication/owner reversals; owner attendance amendments; repeated Finish/activated reload; 320/390/736px layouts.') + ` Maximum exercised snapshot: ${maxBytes} bytes.`);
 } finally { for (const page of pages) if (!page.isClosed()) await page.close(); await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
