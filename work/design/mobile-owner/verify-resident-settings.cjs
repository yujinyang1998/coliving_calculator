const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1026-487-0_26.1026.487.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright');

// Prototype-only checks: these do not verify real authentication, push delivery,
// financial storage or production authorization. Full production E2E is required.
function freeze() {
 const Original = Date, now = Date.UTC(2026, 10, 3, 4);
 window.Date = class extends Original { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } };
 window.__residentSettingsPermissionCalls = 0;
 if (window.Notification) Object.defineProperty(window.Notification, 'requestPermission', { configurable: true, value() { window.__residentSettingsPermissionCalls++; throw new Error('A design prototype must not request real notification permission'); } });
}

// Parse the actual downloaded XLSX independently of the in-page exporter.
function readWorkbook(buffer) {
 const source = `import io,json,sys,zipfile,xml.etree.ElementTree as E
z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))
n={'s':'http://schemas.openxmlformats.org/spreadsheetml/2006/main','r':'http://schemas.openxmlformats.org/officeDocument/2006/relationships'}
rels={r.attrib['Id']:r.attrib['Target'] for r in E.fromstring(z.read('xl/_rels/workbook.xml.rels'))}
strings=[]
if 'xl/sharedStrings.xml' in z.namelist():
 strings=[''.join(s.itertext()) for s in E.fromstring(z.read('xl/sharedStrings.xml'))]
result={}
for sheet in E.fromstring(z.read('xl/workbook.xml')).find('s:sheets',n):
 target=rels[sheet.attrib['{'+n['r']+'}id']]
 target=target.lstrip('/') if target.startswith('/') else 'xl/'+target
 rows=[]
 xml=E.fromstring(z.read(target))
 assert not xml.findall('.//s:f',n), 'Exported user text must not become spreadsheet formulas'
 for row in xml.findall('.//s:sheetData/s:row',n):
  values=[]
  for cell in row:
   letters=''.join(c for c in cell.attrib['r'] if c.isalpha());index=0
   for letter in letters:index=index*26+ord(letter)-64
   while len(values)<index:values.append('')
   kind=cell.attrib.get('t');v=cell.find('s:v',n)
   if kind=='inlineStr':value=''.join(cell.find('s:is',n).itertext())
   elif kind=='s':value=strings[int(v.text)]
   elif v is None:value=''
   elif kind=='b':value=v.text=='1'
   else:
    try:value=float(v.text);value=int(value) if value.is_integer() else value
    except (TypeError,ValueError):value=v.text
   values[index-1]=value
  rows.append(values)
 result[sheet.attrib['name']]=[dict(zip(rows[0],row)) for row in rows[1:]] if rows else []
print(json.dumps(result))`;
 const result = spawnSync(process.env.PYTHON || 'python', ['-c', source], { input: buffer, maxBuffer: 8 * 1024 * 1024 });
 assert.equal(result.status, 0, result.stderr?.toString());
 return JSON.parse(result.stdout.toString());
}
async function downloadBytes(page, click) {
 const pending = page.waitForEvent('download', { timeout: 30000 });
 await click(); const download = await pending;
 assert.equal(await download.failure(), null);
 const stream = await download.createReadStream(), chunks = [];
 for await (const chunk of stream) chunks.push(chunk);
 return { name: download.suggestedFilename(), bytes: Buffer.concat(chunks) };
}
const cents = value => Math.round(Number(value || 0) * 100);
function assertPrivate(data, householdId, residentId) {
 assert.equal(data.household.id, householdId); assert.equal(data.resident.id, residentId);
 const forbidden = new Set(['accounts', 'invitations', 'invites', 'password', 'email', 'token', 'ownerState', 'recipientJoin', 'residentSessions']);
 function visit(value) { if (!value || typeof value !== 'object') return; for (const [key, child] of Object.entries(value)) { assert.ok(!forbidden.has(key), `Private persistence field leaked: ${key}`); visit(child); } }
 visit(data);
 assert.doesNotMatch(JSON.stringify(data), /@example\.invalid|sample-bills-|sample-maya/);
 for (const payment of data.payments) assert.ok(payment.fromId === residentId || payment.toId === residentId, `Unrelated payment ${payment.id}`);
 for (const settlement of data.settlements) for (const row of settlement.obligations) assert.ok(row.fromId === residentId || row.toId === residentId, `Unrelated obligation ${row.id}`);
}

(async () => {
 const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE || 'C:/Users/lshar/AppData/Local/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-win64/chrome-headless-shell.exe' });
 const errors = [];
 async function create(model) {
  const page = await browser.newPage({ viewport: { width: 390, height: 1100 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce', acceptDownloads: true, ignoreHTTPSErrors: true });
  page.setDefaultTimeout(8000); page.on('pageerror', error => errors.push(error.message)); await page.addInitScript(freeze);
  if (model) await page.addInitScript(saved => { if (window !== window.top) return; const state = JSON.stringify({ modelContent: saved, privateContent: {} }); if (new TextEncoder().encode(state).length > 16 * 1024) throw new Error('Saved test snapshot exceeds renderer storage ceiling'); localStorage.setItem('codex:visualization-widget-state-v2:' + JSON.stringify([location.pathname, location.search]), state); }, model);
  await page.goto(pathToFileURL(path.join(__dirname, 'resident-settings-preview-browser.html')).href);
  const frame = page.frameLocator('iframe'), resident = frame.locator('#resident-entry'), main = resident.locator('main');
  await resident.waitFor({ state: 'visible' });
  const settle = () => resident.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const inspect = () => resident.evaluate(() => window.ownerResidentEntry.inspect());
  const prefs = () => resident.evaluate(() => window.ownerResidentSettings.getPreferencesState());
  const nav = name => resident.locator(`.re-bottom [data-re-action="${name}"]`).tap();
  const action = name => resident.locator(`[data-rs-action="${name}"]`);
  const heading = name => resident.getByRole('heading', { name, exact: true }).waitFor();
  const settings = async () => { await resident.locator('[data-re-action="menu"]').tap(); await resident.locator('.re-drawer [data-re-action="settings"]').tap(); await resident.locator('[data-resident-settings]').waitFor(); };
  const nativeBack = async () => { await resident.evaluate(() => history.back()); await settle(); };
  const theme = () => resident.locator('.ac-product').evaluate(element => ({ preference: element.getAttribute('data-rs-appearance'), scheme: element.style.colorScheme, background: getComputedStyle(element).backgroundColor, color: getComputedStyle(element).color }));
  async function fitScreenshots(stem) {
   for (const width of [320, 390, 736]) {
    await page.setViewportSize({ width, height: 1100 }); await settle();
    const bounds = await resident.evaluate(element => { const main = element.querySelector('main'), phone = element.querySelector('.ac-phone').getBoundingClientRect(); return { client: main.clientWidth, scroll: main.scrollWidth, left: phone.left, right: phone.right, viewport: innerWidth }; });
    assert.ok(bounds.scroll <= bounds.client + 1, JSON.stringify({ width, ...bounds })); assert.ok(bounds.left >= -1 && bounds.right <= bounds.viewport + 1, JSON.stringify({ width, ...bounds }));
    await resident.locator('.ac-phone').screenshot({ path: path.join(__dirname, `${stem}-${width}.png`), animations: 'disabled' });
   }
   await page.setViewportSize({ width: 390, height: 1100 }); await settle();
  }
  const data = () => resident.evaluate(() => { const s = window.ownerResidentEntry.inspect(); return window.ownerResidentSettingsExports.get(s.accountId, s.householdId, { range: 'all' }); });
  return { page, frame, resident, main, settle, inspect, prefs, nav, action, heading, settings, nativeBack, theme, fitScreenshots, data };
 }
 try {
  const t = await create(); await t.resident.locator('[data-resident-settings]').waitFor();
  const ownerBefore = await t.resident.evaluate(() => ({ main: window.ownerMobilePreview.getExportData(), fern: window.ownerFernPreview.getExportData() }));
  assert.equal(await t.resident.locator('.re-bottom button').count(), 4, 'Settings does not add a fifth tab');
  assert.equal((await t.theme()).preference, 'system'); assert.equal(await t.resident.locator('[data-rs-phone]').isChecked(), false);
  assert.doesNotMatch(await t.main.innerText(), /Preview|Expected bills|Split rules|Switch account|Sign out/);
  await t.fitScreenshots('resident-settings');

  // Genuine switches and account preferences; phone permission is a safe fixture.
  const phone = t.resident.locator('[data-rs-phone]');
  assert.equal(await phone.getAttribute('type'), 'checkbox'); await phone.check(); assert.equal(await phone.isChecked(), true);
  await t.resident.locator('[data-rs-topic="attendance"]').uncheck();
  let preferences = await t.prefs(); assert.equal(preferences.accounts['sample-bills-jay'].topics.attendance, false); assert.equal(preferences.devices['sample-bills-jay'].enabled, true);
  await phone.uncheck(); await phone.check(); assert.equal(await t.resident.locator('[data-rs-topic="attendance"]').isChecked(), false, 'The master preserves chosen topics');

  // Back restores the exact source form, while native Back closes local overlays.
  await t.nav('payments'); await t.resident.locator('[data-rp-action="add"]').tap();
  const paymentForm = t.resident.locator('[data-rp-form]'); await paymentForm.locator('[name="amount"]').fill('17.43'); await paymentForm.locator('[name="paidOn"]').fill('2026-11-02');
  await t.resident.evaluate(() => { const p = window.ownerResidentSettings.getPreferencesState(); p.devices['sample-bills-jay'] = { enabled: false, permission: 'blocked' }; window.ownerResidentSettings.hydratePreferences(p); });
  await t.settings(); await t.action('phone-help').tap(); await t.resident.locator('.rs-dialog').waitFor(); await t.nativeBack(); await t.resident.locator('.rs-dialog').waitFor({ state: 'detached' });
  await t.action('export-workbook').tap(); await t.heading('Export Excel'); await t.nativeBack(); await t.heading('Settings');
  await t.nativeBack(); await t.heading('Add payment'); assert.equal(await paymentForm.locator('[name="amount"]').inputValue(), '17.43'); assert.equal(await paymentForm.locator('[name="paidOn"]').inputValue(), '2026-11-02');
  await t.settings(); await t.nativeBack(); await t.heading('Add payment'); assert.equal(await paymentForm.locator('[name="amount"]').inputValue(), '17.43');

  // Appearance applies throughout the resident shell and follows native System.
  await t.settings(); await t.resident.locator('[data-rs-appearance="light"]').tap(); const light = await t.theme();
  await t.resident.locator('[data-rs-appearance="dark"]').tap(); const dark = await t.theme();
  assert.equal(dark.scheme, 'dark'); assert.notDeepEqual([dark.background, dark.color], [light.background, light.color]);
  for (const page of ['overview', 'bills', 'attendance', 'payments']) { await t.nav(page); assert.equal((await t.theme()).scheme, 'dark', page); }
  await t.settings(); await t.resident.locator('[data-rs-appearance="system"]').tap(); await t.page.emulateMedia({ colorScheme: 'dark' }); await t.settle();
  const systemDark = await t.theme(); assert.equal(systemDark.scheme, 'light dark'); assert.deepEqual([systemDark.background, systemDark.color], [dark.background, dark.color]);
  await t.page.emulateMedia({ colorScheme: 'light' }); await t.resident.locator('[data-rs-appearance="dark"]').tap(); await t.fitScreenshots('resident-settings-dark');

  // Fresh real wrapper-storage hydration, including the unfinished export scope.
  await t.action('export-workbook').tap(); await t.resident.locator('[data-rs-range="selected"]').tap();
  await t.resident.locator('[data-rs-period="2026-10"]').tap();
  const saved = await t.resident.evaluate(() => window.ownerRecipientJoin.getState());
  const restored = await create({ recipientJoin: saved }); await restored.heading('Export Excel');
  assert.equal((await restored.theme()).scheme, 'dark'); assert.equal(await restored.resident.locator('[data-rs-range="selected"]').getAttribute('aria-pressed'), 'true'); assert.equal(await restored.resident.locator('[data-rs-period="2026-10"]').getAttribute('aria-pressed'), 'true');
  assert.equal((await restored.prefs()).accounts['sample-bills-jay'].topics.attendance, false); await restored.page.close();
  await t.action('back').tap();

  // Safe blocked-device fixture leaves the master Off and offers instructions.
  await t.resident.evaluate(() => { const p = window.ownerResidentSettings.getPreferencesState(); p.devices['sample-bills-jay'] = { enabled: false, permission: 'blocked' }; window.ownerResidentSettings.hydratePreferences(p); });
  await t.nav('overview'); await t.settings(); assert.equal(await phone.isChecked(), false); assert.equal(await phone.isDisabled(), true); await t.action('phone-help').tap();
  assert.match(await t.resident.locator('.rs-dialog').innerText(), /browser|settings|allow/i); await t.resident.locator('.rs-dialog [data-rs-action="close-dialog"]').tap();
  assert.equal(await t.resident.evaluate(() => window.__residentSettingsPermissionCalls), 0);

  // Preferences survive the household switch, while exports use only that home.
  await t.resident.evaluate(() => { const f = window.ownerRecipientData.fixtures(), a = window.ownerRecipientJoin.getState().account; if (!window.ownerRecipientData.accept(f.cedar.token, a).ok) throw new Error('Could not prepare the second household'); });
  await t.resident.locator('[data-re-action="menu"]').tap(); await t.resident.locator('[data-re-household="cedar-house"]').tap(); await t.settings();
  assert.equal((await t.theme()).scheme, 'dark'); assert.equal(await t.resident.locator('[data-rs-topic="attendance"]').isChecked(), false);
  assert.match(await t.main.innerText(), /Cedar/); assert.doesNotMatch(await t.main.innerText(), /Willow/);
  const cedarDownload = await downloadBytes(t.page, () => t.action('export-full').tap()), cedar = JSON.parse(cedarDownload.bytes);
  assert.equal(cedar.household.id, 'cedar-house'); assert.equal(cedar.payments.length, 0); assert.match(cedarDownload.name, /cedar/i);
  await t.resident.locator('[data-re-action="menu"]').tap(); await t.resident.locator('[data-re-household="willow-house"]').tap(); await t.settings();

  // Saved source remains untouched by preferences and exports.
  assert.deepEqual(await t.resident.evaluate(() => ({ main: window.ownerMobilePreview.getExportData(), fern: window.ownerFernPreview.getExportData() })), ownerBefore);
  await t.resident.locator('[data-re-action="menu"]').tap(); await t.resident.locator('[data-re-action="switch-account"]').tap();
  const join = t.frame.locator('#recipient-join'); await join.locator('[name="email"]').fill('maya@example.invalid'); await join.locator('[name="password"]').fill('SampleOnly-Resident-Settings!'); await join.locator('[data-rj-action="auth-submit"]').tap(); await t.heading('Overview'); await t.settings();
  assert.equal((await t.inspect()).accountId, 'sample-maya'); assert.equal((await t.theme()).preference, 'system'); assert.equal(await t.resident.locator('[data-rs-phone]').isChecked(), false); assert.equal(await t.resident.locator('[data-rs-topic="attendance"]').isChecked(), true);
  assert.equal(await t.resident.evaluate(() => { try { window.ownerResidentSettingsExports.get('sample-maya', 'willow-house', { range: 'all' }); return false; } catch { return true; } }), true);
  await t.page.close();

  // Financial exports use saved personal attendance and retain unknown estimates.
  const e = await create(); const jsonDownload = await downloadBytes(e.page, () => e.action('export-full').tap()), all = JSON.parse(jsonDownload.bytes);
  assert.match(jsonDownload.name, /willow.*\.json$/i); assertPrivate(all, 'willow-house', 'willow-jay');
  assert.equal(all.periods.find(p => p.key === '2026-11').personalShareCents, null); assert.equal(all.periods.find(p => p.key === '2026-10').personalShareCents, 2500);
  assert.equal(all.attendance.find(day => day.date === '2026-10-15').presence, 'Away'); assert.equal(all.attendance.find(day => day.date === '2026-11-02').guestCount, 2); assert.equal(all.attendance.find(day => day.date === '2026-11-02').presence, 'Unconfirmed');
  assert.equal(all.attendance.some(day => day.date === '2026-11-01' && day.presence === 'Present'), false);
  await e.action('export-workbook').tap(); await e.resident.locator('[data-rs-range="all"]').tap();
  const workbook = await downloadBytes(e.page, () => e.action('download-workbook').tap()), rows = readWorkbook(workbook.bytes);
  assert.match(workbook.name, /willow.*\.xlsx$/i); assert.deepEqual(Object.keys(rows), ['Bills', 'Attendance', 'Settlements', 'Payments']);
  // Detailed downloaded-row checks below use headers independently documented
  // by the resident export contract, rather than trusting its generated totals.
  assert.equal(rows.Bills.length, 15); assert.equal(rows.Attendance.length, all.attendance.length);
  assert.equal(rows.Bills.filter(row => row['Period key'] === '2026-09').reduce((sum, row) => sum + cents(row['Your share SGD']), 0), 9010);
  assert.equal(rows.Bills.filter(row => row['Period key'] === '2026-10').reduce((sum, row) => sum + cents(row['Your share SGD']), 0), 2500);
  const november = rows.Bills.filter(row => row['Period key'] === '2026-11'); assert.equal(november.length, 5);
  assert.ok(november.every(row => (row['Your share SGD'] === '' || row['Your share SGD'] === undefined) && row['Share status'] === 'Awaiting attendance'), 'Unknown shares must be blank cells, never zero');
  const ownTotals = rows.Settlements.filter(row => row['Record type'] === 'Your published share');
  assert.equal(ownTotals.reduce((sum, row) => sum + cents(row['Outstanding SGD']), 0), 6510); assert.equal(ownTotals.reduce((sum, row) => sum + cents(row['Receivable SGD']), 0), 4000);
  assert.ok(rows.Attendance.every(row => row.Resident === 'Jay'), 'Only the signed-in resident attendance is exported');
  assert.deepEqual(rows.Attendance.find(row => row.Date === '2026-11-02'), { Household: 'Willow House', Resident: 'Jay', Date: '2026-11-02', Attendance: 'Unconfirmed', Guests: 2 });
  const originalReceipts = rows.Payments.filter(row => row['Record type'] === 'Payment'); assert.equal(originalReceipts.length, 1); assert.equal(cents(originalReceipts[0]['Payment amount SGD']), 3000);
  assert.doesNotMatch(JSON.stringify(rows), /@example\.invalid|sample-bills-/);
  await e.action('back').tap();

  // One real report can span two periods. Selected scope keeps one receipt and
  // both allocations so the unselected portion does not disappear or double.
  await e.nav('payments'); await e.resident.locator('[data-rp-action="add"]').tap(); await e.resident.locator('[data-rp-form] [name="amount"]').fill('62.00'); await e.resident.locator('[data-rp-action="save"]').tap(); await e.heading('Payment details');
  const receiptId = (await e.inspect()).payments.paymentId;
  // Prepare the other party's sample membership and add an unrelated transfer;
  // Jay's export must exclude it even though both records share a household.
  await e.resident.evaluate(() => { const saved = window.ownerRecipientData.getState(), home = saved.households.find(home => home.id === 'willow-house'); home.accounts['willow-alex'] = { accountId: 'sample-bills-alex', email: 'bills-alex@example.invalid', linkedAt: '2026-06-01T00:00:00.000Z', invitationId: null }; if (!window.ownerRecipientData.hydrate(saved)) throw new Error('Could not prepare recipient membership'); window.ownerRecipientJoin.openHousehold({ account: { accountId: 'sample-bills-alex', email: 'bills-alex@example.invalid', verified: true }, householdId: 'willow-house', page: 'payments' }); });
  await e.resident.locator('[data-rp-action="add"]').tap(); await e.resident.locator('[data-rp-direction-switch]').check(); await e.resident.locator('[data-rp-person-picker] [data-strip-key="willow-maya"] button').tap(); await e.resident.locator('[data-rp-form] [name="amount"]').fill('3.00'); await e.resident.locator('[data-rp-action="save"]').tap(); await e.heading('Payment details');
  const unrelatedId = (await e.inspect()).payments.paymentId;
  await e.resident.evaluate(() => window.ownerRecipientJoin.openHousehold({ account: { accountId: 'sample-bills-jay', email: 'bills-jay@example.invalid', verified: true }, householdId: 'willow-house', page: 'payments' }));
  await e.settings(); await e.action('export-workbook').tap(); await e.resident.locator('[data-rs-range="selected"]').tap();
  const periods = e.resident.locator('[data-rs-period]'); for (let i = 0; i < await periods.count(); i++) if (await periods.nth(i).getAttribute('aria-pressed') === 'true') await periods.nth(i).tap(); await e.resident.locator('[data-rs-period="2026-10"]').tap();
  await e.fitScreenshots('resident-settings-export');
  const selectedWorkbook = await downloadBytes(e.page, () => e.action('download-workbook').tap()), selectedRows = readWorkbook(selectedWorkbook.bytes);
  assert.equal(selectedRows.Payments.some(row => row['Payment ID'] === unrelatedId), false);
  assert.equal(selectedRows.Bills.length, 5); assert.ok(selectedRows.Bills.every(row => row['Period key'] === '2026-10'));
  const receiptRows = selectedRows.Payments.filter(row => row['Payment ID'] === receiptId && row['Record type'] === 'Payment');
  assert.equal(receiptRows.length, 1); assert.equal(cents(receiptRows[0]['Payment amount SGD']), 6200); assert.equal(receiptRows[0].Status, 'pending');
  const allocations = selectedRows.Payments.filter(row => row['Payment ID'] === receiptId && row['Record type'] === 'Allocation');
  assert.equal(allocations.length, 2); assert.deepEqual(allocations.map(row => [row['Period key'], cents(row['Allocation SGD'])]), [['2026-09', 6010], ['2026-10', 190]]);
  assert.deepEqual(allocations.map(row => row.Scope), ['Outside selected periods', 'Selected period']);
  assert.ok(allocations.every(row => !row['Payment amount SGD']), 'Allocations must not repeat the receipt');
  await e.action('back').tap(); const updated = JSON.parse((await downloadBytes(e.page, () => e.action('export-full').tap())).bytes); assertPrivate(updated, 'willow-house', 'willow-jay');
  assert.equal(updated.payments.filter(row => row.id === receiptId).length, 1); assert.equal(updated.payments.find(row => row.id === receiptId).amountCents, 6200);
  assert.equal(updated.payments.some(row => row.id === unrelatedId), false);
  // An actual downloaded workbook must preserve formula-like names literally.
  await e.resident.evaluate(() => { const original = window.ownerRecipientData.getMembership; window.__settingsOriginalMembership = original; window.ownerRecipientData.getMembership = (...args) => { const member = original(...args); return member && args[0] === 'sample-bills-jay' && args[1] === 'willow-house' ? { ...member, householdName: '=1+1', residentName: '+2+2' } : member; }; });
  await e.action('export-workbook').tap(); const literalWorkbook = readWorkbook((await downloadBytes(e.page, () => e.action('download-workbook').tap())).bytes);
  assert.equal(literalWorkbook.Bills[0].Household, '=1+1'); assert.equal(literalWorkbook.Bills[0].Resident, '+2+2');
  await e.resident.evaluate(() => { window.ownerRecipientData.getMembership = window.__settingsOriginalMembership; delete window.__settingsOriginalMembership; });
  assert.equal(await e.resident.evaluate(() => window.__residentSettingsPermissionCalls), 0); await e.page.close();
  assert.deepEqual(errors, []);
  console.log('PASS: Resident Settings drawer and contextual Back, native toggles/topic persistence, safe blocked-device fixture, all-page appearance/System and account/household isolation, genuine saved-state restore, actual XLSX/JSON downloads and private/unknown attendance handling, cross-period receipt allocation, and 320/390/736px layouts. Prototype checks only; production E2E remains required.');
 } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
