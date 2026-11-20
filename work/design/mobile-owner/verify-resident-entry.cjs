const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'C:/Program Files/WindowsApps/OpenAI.CodexPrimaryRuntime.v26-1026-487-0_26.1026.487.0_x64__3k8sg7r9htsxt/dependencies/node/node_modules/playwright');

(async () => {
 const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE || 'C:/Users/lshar/AppData/Local/ms-playwright/chromium_headless_shell-1247/chrome-headless-shell-win64/chrome-headless-shell.exe' });
 try {
  const page = await browser.newPage({ viewport: { width: 390, height: 1100 }, isMobile: true, hasTouch: true });
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const style = [...fs.readFileSync(path.join(__dirname, 'owner-shell.html'), 'utf8').matchAll(/<style>([\s\S]*?)<\/style>/g)].map(match => match[0]).join('\n');
  await page.setContent('<style>body{margin:0}button,input{font:inherit}</style>' + style + fs.readFileSync(path.join(__dirname, 'period-strip.html'), 'utf8') + fs.readFileSync(path.join(__dirname, 'resident-entry.html'), 'utf8'));
  // Exercise UI through its public data boundary. The separate integrated joining check uses the real recipient data module.
  await page.evaluate(() => {
   const OriginalDate = Date, fixed = Date.UTC(2026, 10, 3, 4);
   window.Date = class extends OriginalDate { constructor(...args) { super(...(args.length ? args : [fixed])); } static now() { return fixed; } };
   window.changes = 0; window.creations = 0;
   const common = { ownerName: 'Alex', residentId: 'jay', residentName: 'Jay', roomName: 'Room 2', start: '2026-11-01', end: null, records: {}, guests: {}, balanceCents: 0, haveBills: false };
   window.sampleMemberships = { maple: { ...common, householdId: 'maple', householdName: 'Maple House', setupIncomplete: true }, cedar: { ...structuredClone(common), householdId: 'cedar', householdName: 'Cedar House', setupIncomplete: false } };
   window.ownerRecipientData = {
    memberships: accountId => accountId === 'jay-account' ? structuredClone(Object.values(window.sampleMemberships)) : [],
    getMembership: (accountId, id) => accountId === 'jay-account' && window.sampleMemberships[id] ? structuredClone(window.sampleMemberships[id]) : null,
    saveAttendance(accountId, id, changes) {
     if (accountId !== 'jay-account' || !window.sampleMemberships[id]) return { ok: false, status: 'forbidden' };
     const m = window.sampleMemberships[id];
     for (const [date, value] of Object.entries(changes.edits)) { if (value == null) delete m.records[date]; else m.records[date] = value; }
     for (const [date, value] of Object.entries(changes.guestEdits)) { if (!value) delete m.guests[date]; else m.guests[date] = value; }
     return { ok: true, status: 'saved' };
    }
   };
   window.ownerResidentEntry.open({ account: { accountId: 'jay-account', email: 'jay@example.invalid' }, householdId: 'maple', joined: true, onChange: () => window.changes++ });
  });
  const root = page.locator('#resident-entry');
  const inspect = () => page.evaluate(() => window.ownerResidentEntry.inspect());
  const cell = day => root.locator(`[data-re-date="2026-11-${String(day).padStart(2, '0')}"]`);
  assert.equal(await root.locator('h1').textContent(), 'Overview');
  assert.match(await root.locator('.ac-brand').textContent(), /Maple House/);
  assert.match(await root.locator('main').textContent(), /Financial setup in progress/);
  assert.doesNotMatch(await root.locator('main').textContent(), /\$0\.00|No bills yet/);
  assert.equal(await page.evaluate(() => window.changes), 0, 'Opening must not write saved state');
  await root.locator('[data-re-action="attendance"]').first().tap();
  assert.equal(await root.locator('[data-re-date="2026-10-31"]').isDisabled(), true);
  assert.equal(await root.locator('[data-re-period-strip] [data-strip-key="2027-01"]').count(), 0);
  await root.locator('[data-re-guests]').tap(); await root.locator('[data-re-count-more]').tap();
  await cell(2).tap(); assert.equal(await cell(2).getAttribute('data-guests'), '2');
  assert.deepEqual((await inspect()).membership.records, {});
  assert.deepEqual((await inspect()).membership.guests, {}, 'Guest changes are drafts until Save');
  await root.locator('[data-re-action="save"]').tap();
  assert.deepEqual((await inspect()).membership.guests, { '2026-11-02': 2 });
  assert.deepEqual((await inspect()).membership.records, {}, 'Guest-only Save must not auto-fill attendance');
  await root.locator('[data-re-count-more]').tap(); await cell(2).tap();
  assert.equal(await cell(2).getAttribute('data-guests'), '0', 'Any positive guest count clears with a different picker count');
  await root.locator('[data-re-action="undo"]').tap(); assert.equal(await cell(2).getAttribute('data-guests'), '2');
  await cell(2).tap(); await root.locator('[data-re-action="save"]').tap();
  assert.deepEqual((await inspect()).membership.guests, {});
  await root.locator('[data-re-guests]').tap(); await root.locator('[data-re-mode]').tap(); await cell(16).tap();
  assert.equal(await cell(15).getAttribute('data-state'), 'present'); assert.equal(await cell(16).getAttribute('data-state'), 'away');
  assert.equal(Object.keys((await inspect()).draft.edits).length, 16);
  await root.locator('[data-re-action="undo"]').tap(); assert.deepEqual((await inspect()).draft.edits, {});
  await root.locator('[data-re-guests]').tap();
  const drag = async (start, finish, backtrack, cancel = false) => {
   const point = async day => { const b = await cell(day).boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
   const a = await point(start), b = await point(finish); await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 5 });
   if (backtrack) { const c = await point(backtrack); await page.mouse.move(c.x, c.y, { steps: 5 }); }
   if (cancel) await page.keyboard.press('Escape'); await page.mouse.up();
  };
  await drag(25, 28, 26);
  assert.deepEqual((await inspect()).draft.guestEdits, { '2026-11-25': 3, '2026-11-26': 3 }, 'Backtracking shortens a gesture');
  await drag(26, 25); assert.deepEqual((await inspect()).draft.guestEdits, {}, 'Starting populated erases the full crossed range');
  await root.locator('[data-re-action="undo"]').tap();
  const beforeCancel = (await inspect()).draft; await drag(25, 28, null, true); assert.deepEqual((await inspect()).draft, beforeCancel);
  await cell(27).focus(); await page.keyboard.press('Enter'); assert.equal(await cell(27).getAttribute('data-guests'), '3');
  await page.keyboard.press('Space'); assert.equal(await cell(27).getAttribute('data-guests'), '0', 'Keyboard activation performs exactly one operation');
  await root.locator('[data-re-action="menu"]').tap();
  assert.equal(await root.locator('[data-re-action="create"]').count(), 0, 'No dead Create action without callback');
  await root.locator('[data-re-household="cedar"]').tap(); assert.equal((await inspect()).householdId, 'cedar');
  assert.deepEqual((await inspect()).draft.guestEdits, {}, 'Household drafts are isolated');
  await root.locator('[data-re-action="menu"]').tap(); await root.locator('[data-re-household="maple"]').tap();
  await root.locator('[data-re-action="attendance"]').first().tap(); assert.deepEqual((await inspect()).draft, beforeCancel);
  const snapshot = await page.evaluate(() => window.ownerResidentEntry.exportState());
  const changesBefore = await page.evaluate(() => window.changes);
  await page.evaluate(saved => window.ownerResidentEntry.restoreState(saved), snapshot);
  assert.equal(await page.evaluate(() => window.changes), changesBefore, 'Restore must not write');
  assert.deepEqual((await inspect()).draft, beforeCancel);
  await root.locator('[data-re-action="save"]').tap();
  assert.deepEqual((await inspect()).membership.guests, beforeCancel.guestEdits);
  await page.evaluate(() => { window.sampleMemberships.maple.setupIncomplete = false; window.ownerResidentEntry.restoreState(window.ownerResidentEntry.exportState()); });
  assert.deepEqual((await inspect()).membership.guests, beforeCancel.guestEdits, 'Finish setup must leave saved attendance data intact');
  for (const width of [320, 390, 736, 390]) {
   await page.setViewportSize({ width, height: 1100 }); await page.waitForTimeout(200);
   const b = await root.locator('.ac-main').evaluate(e => ({ client: e.clientWidth, scroll: e.scrollWidth })); assert.ok(b.scroll <= b.client + 1, JSON.stringify({ width, ...b }));
   assert.equal(await root.locator('[data-re-period-strip] [data-selected="true"]').getAttribute('data-strip-key'), (await inspect()).month);
  }
  await root.locator('[data-re-action="notifications"]').tap(); assert.match(await root.locator('.re-updates').textContent(), /Needs attention/);
  await root.locator('[data-re-action="attendance-reminder"]').tap(); assert.equal((await inspect()).page, 'attendance');
  assert.equal(await root.locator('.re-updates').isHidden(), true);
  assert.deepEqual(errors, []);
  console.log('PASS: resident-only Overview, saved-only independent guests, any-positive clearing, Present/Away backfill, tap/keyboard/drag/backtrack/cancel/Undo, membership draft isolation, restore without writes, setup retention, monthly bounds, grouped notification jump and 320/390/736px layouts.');
 } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
