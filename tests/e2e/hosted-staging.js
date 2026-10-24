// Run only after the human has signed in through Cloudflare Access in two
// independent contexts. The runner never reads, exports or supplies cookies.
// browser_run_code_unsafe filename entry point. Before each call set:
// page.colivingVerificationOptions = { phase: 'preflight' };
// page.colivingTestBrowser must hold the visible browser with exactly two
// contexts, owner first and resident second. No test authentication bypass.
// Phases: preflight, owner-ui, fixed-payments, attendance-group, imported,
// layouts, drafts-and-conflict, logout-start, [human sign-in], logout-resume.
// Run warm-samples after owner-ui until warmCycles=5 (at most two cycles/call),
// optionally with paceMs: 3000 (0..5000) and extraReadSamples: 0 (0..10,
// default 10) for native telemetry collection. Pacing applies only to this
// operator harness's HTTP calls, never to the application or background work.
// then report. Private snapshots and frozen retry commands remain in the
// page.colivingVerification memory object; only sanitized evidence is returned.
async page => {
  const base = 'https://coliving-calculator-staging.yujinyang1998.workers.dev';
  const options = page.colivingVerificationOptions || { phase: 'preflight' };
  const phase = options.phase;
  const requestedPace = Number(options.paceMs);
  const paceMs = Number.isFinite(requestedPace) ? Math.min(5000, Math.max(0, Math.floor(requestedPace))) : 0;
  const browser = page.colivingTestBrowser;
  if (!browser) throw Error('Open the independent visible Access sign-in browser first.');
  const contexts = browser.contexts();
  if (contexts.length !== 2 || contexts[0] === contexts[1]) throw Error('Exactly two independent staging contexts are required: owner then resident.');
  const [ownerContext, residentContext] = contexts;
  const ownerPage = ownerContext.pages()[0], residentPage = residentContext.pages()[0];
  if (!ownerPage || !residentPage) throw Error('Keep one visible owner page and one visible resident page open.');
  const state = page.colivingVerification ||= {
    runId: `qa-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    completed: [], checks: [], commands: {}, ids: {}, requests: [], warmCycles: 0,
  };
  const checks = [], requestStart = state.requests.length;
  const check = (condition, label) => { if (!condition) throw Error(`Hosted staging check failed: ${label}`); if (!checks.includes(label)) checks.push(label); };
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  const id = suffix => `${state.runId}-${suffix}`;
  const reason = `STAGING TEST ONLY ${state.runId}`;
  const contextFor = role => role === 'owner' ? ownerContext : residentContext;
  const pageFor = role => role === 'owner' ? ownerPage : residentPage;
  const requirePhase = name => { if (!state.completed.includes(name)) throw Error(`Run phase ${name} first.`); };
  const knownPhases = ['preflight', 'owner-ui', 'fixed-payments', 'attendance-group', 'imported', 'layouts', 'drafts-and-conflict', 'logout-start', 'logout-resume', 'warm-samples', 'report'];
  if (!knownPhases.includes(phase)) throw Error('Choose a documented hosted staging phase.');
  if (state.completed.includes(phase) && !['report', 'layouts', 'warm-samples'].includes(phase)) return { phase, alreadyPassed: true, runId: state.runId };

  async function http(role, path, { body, action = 'read', expected = 200, discard = false } = {}) {
    if (!['/api/session', '/api/household', '/api/commands', '/api/backup'].includes(path)) throw Error('The harness only calls known staging API routes.');
    const url = new URL(path, base);
    if (url.origin !== base || !url.hostname.includes('-staging.')) throw Error('Production and unknown origins are forbidden.');
    if (paceMs && state.requests.length) {
      const elapsed = Math.max(0, Date.now() - Date.parse(state.requests.at(-1).finishedAt));
      const delay = Math.max(0, paceMs - elapsed);
      if (delay) await ownerPage.waitForTimeout(delay);
    }
    const startedAt = new Date().toISOString(), started = Date.now();
    const response = await contextFor(role).request.fetch(url.href, { method: body ? 'POST' : 'GET', maxRedirects: 0, timeout: 20000, failOnStatusCode: false,
      headers: { 'X-Coliving-Request': '1', Origin: base, ...(body ? { 'Content-Type': 'application/json', 'X-Coliving-Actor': state.actors[role] } : {}) },
      ...(body ? { data: body } : {}) });
    const status = response.status();
    state.requests.push({ phase, role, path, action, startedAt, finishedAt: new Date().toISOString(), clientWallMs: Date.now() - started, status });
    if ([301, 302, 303, 307, 308, 401].includes(status)) { await response.dispose(); throw Error(`The ${role} needs a genuine Access sign-in in its own browser window. No writes were retried or rebased.`); }
    if (status !== expected) { await response.dispose(); throw Error(`Staging ${action} returned HTTP ${status}; expected ${expected}. Input remains in the harness/browser draft; review before retry.`); }
    if (discard) { await response.dispose(); return null; }
    let value;
    try { value = await response.json(); } catch { throw Error('Staging returned a non-JSON response; sign in and review before continuing.'); }
    finally { await response.dispose(); }
    if (expected === 200 && path !== '/api/backup') {
      check(value.environment === 'staging', 'Successful API response identifies the isolated staging environment');
      if (!value.actor || !Number.isSafeInteger(value.state?.revision) || !value.view) throw Error('Incomplete authenticated staging session.');
    }
    return value;
  }
  async function session(role) {
    const result = await http(role, '/api/session');
    check(result.view.role === role, `Server authenticates the ${role} role`);
    if (state.actors) check(result.actor === state.actors[role] && result.state.id === state.householdId, 'Signed-in identity and household remain unchanged');
    return result;
  }
  async function bothSessions() {
    const owner = await session('owner'), resident = await session('resident');
    check(owner.actor !== resident.actor && owner.state.id === resident.state.id, 'Independent authenticated identities share the same staging household');
    state.actors ||= { owner: owner.actor, resident: resident.actor };
    state.householdId ||= owner.state.id;
    return { owner, resident };
  }
  async function backup() {
    await session('owner');
    const value = await http('owner', '/api/backup', { action: 'owner-backup-read' });
    check(value.source === 'shared-d1' && value.state?.id === state.householdId, 'Owner backup comes from the authenticated shared D1 household');
    return value.state; // Retained in memory only; never returned in the report.
  }
  async function command(role, key, type, fields, { expected = 200, expectedRevision, discard = false } = {}) {
    const reviewed = await session(role);
    const prepared = { householdId: state.householdId, expectedRevision: expectedRevision ?? reviewed.state.revision, commandId: id(key), type, ...fields };
    // Positive commands are frozen before first submission, including their
    // reviewed revision, so a lost response retries exactly the same command.
    if (expected === 200) state.commands[key] ||= { role, body: prepared };
    const body = expected === 200 ? state.commands[key].body : prepared;
    if (expected === 200 && state.commands[key].role !== role) throw Error('A prepared command belongs to another authenticated actor.');
    return http(role, '/api/commands', { body, action: type, expected, discard });
  }
  async function go(role, route, { reload = false } = {}) {
    const target = `${base}/#${route}`, p = pageFor(role);
    if (reload || new URL(p.url()).origin !== base) {
      await p.goto(target, { waitUntil: 'domcontentloaded', timeout: 25000 });
      if (reload) await p.reload({ waitUntil: 'domcontentloaded', timeout: 25000 });
    }
    else await p.evaluate(hash => { location.hash = hash; }, `#${route}`);
    await p.locator('.main-content:visible').waitFor({ timeout: 20000 });
    check(await p.locator('.staging-notice:visible').count() > 0, 'The webpage visibly labels the staging test copy');
  }
  const field = (p, fieldId) => p.locator(`#${fieldId}:visible`).locator('input,textarea').or(p.locator(`input#${fieldId}:visible,textarea#${fieldId}:visible`)).first();
  const amount = p => p.locator('[id^="charge-amount-"]:visible input').first();
  async function uiSave(p, selector, type, expected = 200) {
    const waiting = p.waitForResponse(response => response.url() === `${base}/api/commands` && response.request().method() === 'POST', { timeout: 20000 });
    await p.locator(`${selector}:visible`).click();
    const response = await waiting;
    check(response.status() === expected, `Visible ${type} action receives expected HTTP ${expected}`);
    const sent = response.request().postDataJSON();
    check(sent.type === type, 'Visible action submits its intended command');
    const value = await response.json();
    if (expected === 200) check(value.environment === 'staging', 'Visible save is acknowledged by staging');
    return { value, sent };
  }
  const obligation = (view, billId, fromId, toId) => [...view.settlement.obligations, ...(view.importedSettlement?.obligations || [])].find(row => row.billId === billId && row.fromId === fromId && row.toId === toId)?.remainingCents || 0;
  const bill = (sessionValue, billId) => sessionValue.view.bills.find(row => row.id === billId);
  async function ensureNoOtherDraft(p) {
    if (await p.locator('#restore-draft:visible').count()) throw Error('A retained owner draft already exists. Review it manually; this harness will not overwrite it.');
    check(await amount(p).inputValue() === '', 'Owner composer is pristine before the staged test entry');
    check(await p.locator('.charge-entry:visible').count() === 1, 'Fresh test entry begins with one charge');
  }

  if (phase === 'report') return { runId: state.runId, completed: state.completed, passed: state.checks.length,
    checks: state.checks, requestEvidence: state.requests, warmCycles: state.warmCycles,
    limits: ['Independent authenticated desktop browser contexts, not physical devices.', 'Only one owner login: different ordinary provider payers require another authorized owner and remain covered by local application tests.', 'No unrelated third authenticated login was provisioned; unrelated-user denial remains covered by native/API tests.', 'Client wall times are not CPU measurements; join native invocation telemetry separately.'] };
  if (phase !== 'preflight') requirePhase('preflight');
  await bothSessions();

  if (phase === 'preflight') {
    for (const p of [ownerPage, residentPage]) check(new URL(p.url()).origin === base, 'Visible browser is on the exact staging origin after genuine sign-in');
    const saved = await backup();
    state.baseline = { revision: saved.revision, importedPeriods: saved.importedPeriods.length, importedCategories: saved.importedPeriods.reduce((n, period) => n + Object.keys(period.current.bills).length, 0), originalBillIds: saved.bills.map(row => row.id) };
    check(state.baseline.importedPeriods === 19 && state.baseline.importedCategories === 95, 'Protected staging contains the nineteen imported periods and ninety-five categories');
    const ownerResident = saved.residents.find(row => row.accountId === state.actors.owner), resident = saved.residents.find(row => row.accountId === state.actors.resident);
    check(ownerResident && resident && ownerResident.id !== resident.id, 'Both authenticated accounts map to distinct current resident identities');
    state.residents = { owner: ownerResident.id, resident: resident.id };
    state.originalPolicies = saved.policies;
    await ownerPage.evaluate(value => sessionStorage.setItem('__coliving_staging_isolation', value), state.runId);
    check(await residentPage.evaluate(() => sessionStorage.getItem('__coliving_staging_isolation')) === null, 'Owner and resident draft storage are independent');
    await ownerPage.evaluate(() => sessionStorage.removeItem('__coliving_staging_isolation'));
    const restricted = await session('resident');
    check(restricted.view.privateInputsRestricted && restricted.view.history.length === 0, 'Resident receives restricted calculation inputs and no raw audit history');
    check(restricted.view.importedPeriods.every(period => period.roster.filter(row => row.days !== undefined).every(row => row.id === state.residents.resident)), 'Resident sees only their own imported attendance counts');
  }

  if (phase === 'owner-ui') {
    await command('owner', 'fixed-policy', 'setPolicy', { category: 'internet', method: 'equal-people', roomSplits: {} });
    await go('owner', '/pages/bill-add/index', { reload: true }); await ensureNoOtherDraft(ownerPage);
    await ownerPage.locator('.charge-entry:visible select').first().selectOption('4');
    await amount(ownerPage).fill('19.00'); await amount(ownerPage).blur();
    await field(ownerPage, 'invoice-period-start').fill('2028-02-01'); await field(ownerPage, 'invoice-period-end').fill('2028-02-29');
    await ownerPage.locator('#change-invoice-defaults:visible').click();
    const current = await session('owner');
    for (let index = 0; index < current.view.residents.length; index++) {
      const person = current.view.residents[index];
      if (![state.residents.owner, state.residents.resident].includes(person.id)) await ownerPage.locator('#invoice-participants:visible [role="checkbox"]').nth(index).click();
    }
    await ownerPage.locator('#invoice-defaults-dialog:visible').getByRole('button', { name: 'Done', exact: true }).click();
    const created = await uiSave(ownerPage, '#save-invoice', 'createInvoice');
    state.ids.fixedInvoice = created.sent.invoice.id; state.ids.fixedBill = created.sent.invoice.bills[0].id;
    check(same(created.sent.invoice.bills[0].participantIds.sort(), Object.values(state.residents).sort()), 'Visible composer saves exactly the two selected participants');
    await ownerPage.locator('.invoice-detail:visible').waitFor();
    await ownerPage.locator(`#edit-bill-${state.ids.fixedBill}:visible > summary`).click();
    await field(ownerPage, `house-amount-${state.ids.fixedBill}`).fill('20.00');
    await uiSave(ownerPage, `#save-bill-${state.ids.fixedBill}`, 'editBill');
    await go('resident', `/pages/invoice-detail/index?invoiceId=${state.ids.fixedInvoice}`, { reload: true });
    const saved = await session('resident');
    check(bill(saved, state.ids.fixedBill).amount === '20.00', 'Resident reload sees the owner’s saved and edited twenty-dollar bill');
    check(bill(saved, state.ids.fixedBill).calculation.shares[state.residents.resident] === 1000, 'Equal-person fixed charge allocates exactly ten dollars to the resident');
    check(await residentPage.locator('.charge-shares:visible').count() === 1, 'Resident webpage displays the shared charge breakdown');
    await residentPage.reload(); await residentPage.locator('.invoice-detail:visible').waitFor();
    check((await session('owner')).state.revision === (await session('resident')).state.revision, 'Independent sessions reload the same saved revision');
  }

  if (phase === 'fixed-payments') {
    requirePhase('owner-ui');
    await go('owner', `/pages/invoice-detail/index?invoiceId=${state.ids.fixedInvoice}`, { reload: true });
    await uiSave(ownerPage, '#finalize-invoice', 'finalizeBills');
    state.fixedSnapshot = (await backup()).bills.find(row => row.id === state.ids.fixedBill).snapshot;
    check(obligation((await session('resident')).view, state.ids.fixedBill, state.residents.resident, state.residents.owner) === 0, 'Unpaid finalized charges create no reimbursement debt');
    await ownerPage.locator(`#provider-payment-open-${state.ids.fixedInvoice}:visible`).click();
    await field(ownerPage, `provider-payment-date-${state.ids.fixedInvoice}`).fill('2026-10-24');
    await field(ownerPage, `provider-payment-reference-${state.ids.fixedInvoice}`).fill(reason);
    // Forward the real authenticated request, then discard only its response.
    // No fake success response, authentication interception or backend bypass.
    let intercepted = false, committedRevision, interceptedFailure;
    const intercept = async route => {
      const sent = route.request().postDataJSON();
      if (sent.type !== 'recordInvoicePayment' || intercepted) return route.continue();
      intercepted = true;
      try {
        const response = await route.fetch({ maxRedirects: 0, timeout: 20000 });
        const value = await response.json();
        check(response.status() === 200 && value.environment === 'staging', 'Provider payment commits on the genuine authenticated staging path before its response is lost');
        committedRevision = value.state.revision; state.lostPaymentCommand = sent;
        await response.dispose();
      } catch (error) { interceptedFailure = error; }
      finally { await route.abort('failed'); }
    };
    await ownerPage.route(`${base}/api/commands`, intercept);
    try { await ownerPage.locator(`#provider-payment-save-${state.ids.fixedInvoice}:visible`).click(); await ownerPage.locator('#household-error:visible').waitFor({ timeout: 20000 }); }
    finally { await ownerPage.unroute(`${base}/api/commands`, intercept); }
    if (interceptedFailure) throw interceptedFailure;
    check(intercepted && Number.isSafeInteger(committedRevision), 'Lost-response exercise reached a committed provider payment');
    const retried = await uiSave(ownerPage, `#provider-payment-save-${state.ids.fixedInvoice}`, 'recordInvoicePayment');
    check(same(retried.sent, state.lostPaymentCommand) && retried.value.state.revision === committedRevision, 'Visible retry retains its original command and creates no second commit');
    let saved = await backup();
    check(saved.billPayments.filter(row => row.billId === state.ids.fixedBill).length === 1, 'A committed payment with a lost response exists exactly once');
    check(same(saved.bills.find(row => row.id === state.ids.fixedBill).snapshot, state.fixedSnapshot), 'Later provider payment leaves the finalized charge snapshot unchanged');
    check(obligation((await session('resident')).view, state.ids.fixedBill, state.residents.resident, state.residents.owner) === 1000, 'Recorded provider payment creates the exact ten-dollar resident obligation');
    await go('resident', `/pages/balances/index?recipientId=${state.residents.owner}`, { reload: true });
    await residentPage.locator('#reimbursement-form:visible').waitFor();
    await residentPage.locator('.allocation-list:visible > summary').click();
    const recipientRows = (await session('resident')).view.settlement.obligations.filter(row => row.fromId === state.residents.resident && row.toId === state.residents.owner && row.remainingCents > 0);
    for (const row of recipientRows) await field(residentPage, `allocation-${row.billId}`).fill(row.billId === state.ids.fixedBill ? '4.00' : '0');
    await field(residentPage, 'reimbursement-date').fill('2026-10-24'); await field(residentPage, 'reimbursement-reference').fill(reason);
    const transfer = await uiSave(residentPage, '#submit-reimbursement', 'submitReimbursement'); state.ids.transfer = transfer.sent.id;
    check(obligation((await session('resident')).view, state.ids.fixedBill, state.residents.resident, state.residents.owner) === 1000, 'Four dollars pending leaves the full ten-dollar debt outstanding');
    await command('resident', 'sender-confirm-denied', 'confirmReimbursement', { reimbursementId: state.ids.transfer }, { expected: 403 });
    await go('owner', '/pages/balances/index', { reload: true }); await uiSave(ownerPage, `#confirm-${state.ids.transfer}`, 'confirmReimbursement');
    check(obligation((await session('resident')).view, state.ids.fixedBill, state.residents.resident, state.residents.owner) === 600, 'Only recipient confirmation reduces the debt to six dollars');
    await command('resident', 'overpayment-denied', 'submitReimbursement', { id: id('overpayment'), toId: state.residents.owner, paidOn: '2026-10-24', allocations: [{ billId: state.ids.fixedBill, amountCents: 601 }] }, { expected: 422 });
    await command('owner', 'historical-ordinary-denied', 'recordHistoricalReconciliation', { id: id('wrong-authority'), fromId: state.residents.resident, toId: state.residents.owner, paidOn: '2026-10-24', reason, allocations: [{ billId: state.ids.fixedBill, amountCents: 100 }] }, { expected: 422 });
    await command('owner', 'reverse-fixed-transfer', 'reverseReimbursement', { reimbursementId: state.ids.transfer, reason });
    check(obligation((await session('resident')).view, state.ids.fixedBill, state.residents.resident, state.residents.owner) === 1000, 'Reasoned reversal restores ten dollars outstanding');
    saved = await backup();
    check(same(saved.reimbursements.find(row => row.id === state.ids.transfer).history.map(row => row.status), ['pending', 'confirmed', 'reversed']), 'Receipt correction preserves pending, confirmed and reversed history');
    check(same(saved.bills.find(row => row.id === state.ids.fixedBill).snapshot, state.fixedSnapshot), 'All reimbursement actions preserve the finalized snapshot');
  }

  if (phase === 'attendance-group') {
    await command('owner', 'water-policy', 'setPolicy', { category: 'water', method: 'person-days', roomSplits: {} });
    await command('owner', 'gas-policy', 'setPolicy', { category: 'gas', method: 'person-days', roomSplits: {} });
    state.ids.attendanceInvoice ||= id('attendance-invoice'); state.ids.attendanceBills ||= [id('water'), id('gas')];
    await command('owner', 'create-attendance', 'createInvoice', { invoice: { id: state.ids.attendanceInvoice, billingMonth: '2028-02', paid: false,
      bills: state.ids.attendanceBills.map((billId, index) => ({ id: billId, category: index ? 'gas' : 'water', amount: index ? '6.00' : '12.00', taxBasis: 'inclusive', start: '2028-02-28', end: '2028-02-29', participantIds: Object.values(state.residents) })) } });
    await command('owner', 'missing-attendance-denied', 'finalizeBills', { billIds: state.ids.attendanceBills }, { expected: 422 });
    for (const role of ['owner', 'resident']) {
      await go(role, `/pages/attendance/index?billId=${state.ids.attendanceBills[0]}`, { reload: true });
      const p = pageFor(role); check(await p.locator('.bill-choice:visible').count() === 2, 'Matching service periods are shown in one attendance task');
      await p.locator(role === 'resident' ? '#attendance-no-days' : '#attendance-every-day').click();
      const submitted = await uiSave(p, '[id^="save-attendance-"]', 'submitAttendanceForBills');
      check(same([...submitted.sent.billIds].sort(), [...state.ids.attendanceBills].sort()), 'One attendance Save freezes exactly the two selected child bills');
    }
    let saved = await backup();
    for (const billId of state.ids.attendanceBills) {
      const item = saved.bills.find(row => row.id === billId);
      check(item.attendanceEntries[state.residents.resident].status === 'submitted' && item.attendanceEntries[state.residents.resident].presentDates.length === 0, 'Submitted zero is preserved separately from missing attendance');
      check(item.attendanceEntries[state.residents.owner].presentDates.includes('2028-02-29'), 'Attendance retains the inclusive leap day');
    }
    await command('owner', 'finalize-attendance', 'finalizeBills', { billIds: state.ids.attendanceBills });
    const frozen = (await backup()).bills.filter(row => state.ids.attendanceBills.includes(row.id)).map(row => row.snapshot);
    await command('resident', 'resident-provider-denied', 'recordInvoicePayment', { invoiceId: state.ids.attendanceInvoice, billIds: state.ids.attendanceBills, expectedTotalCents: 1800, paidOn: '2026-10-24' }, { expected: 403 });
    await command('owner', 'pay-attendance', 'recordInvoicePayment', { invoiceId: state.ids.attendanceInvoice, billIds: state.ids.attendanceBills, expectedTotalCents: 1800, paidOn: '2026-10-24', reference: reason });
    await command('owner', 'pay-attendance', 'recordInvoicePayment', {});
    saved = await backup();
    check(saved.billPayments.filter(row => state.ids.attendanceBills.includes(row.billId)).length === 2, 'Grouped provider payment and duplicate retry retain exactly one full payment per charge');
    check(same(saved.bills.filter(row => state.ids.attendanceBills.includes(row.id)).map(row => row.snapshot), frozen), 'Grouped payment preserves both finalized snapshots');
    const restricted = await session('resident');
    for (const billId of state.ids.attendanceBills) check(same(Object.keys(bill(restricted, billId).attendanceEntries), [state.residents.resident]), 'Resident calendar response contains only their own dates');
  }

  if (phase === 'imported') {
    const saved = await backup();
    if (!state.importedTarget) {
      const period = saved.importedPeriods.find(period => period.invoices.some(invoice => invoice.amountCents > 0 && !saved.importedClaims.some(claim => claim.id === invoice.id)) && period.baseline.roster.some(row => row.id === state.residents.owner) && period.baseline.roster.some(row => row.id === state.residents.resident));
      if (!period) throw Error('No eligible unfinalized imported invoice remains; do not alter an existing snapshot to run this check.');
      const invoice = period.invoices.find(invoice => invoice.amountCents > 0 && !saved.importedClaims.some(claim => claim.id === invoice.id));
      const rooms = {};
      for (const person of period.baseline.roster) (rooms[person.roomId] ||= []).push(person.id);
      state.importedTarget = { periodId: period.id, invoiceId: invoice.id, categories: invoice.categories, amountCents: invoice.amountCents,
        roomSplits: Object.fromEntries(Object.entries(rooms).filter(([, people]) => people.length > 1).map(([roomId, people]) => [roomId, Object.fromEntries(people.map(personId => [personId, 1]))])) };
    }
    const target = state.importedTarget;
    await command('owner', 'review-imported', 'reviewImportedInvoice', { ...target, reason });
    await command('owner', 'finalize-imported', 'finalizeImportedInvoices', { targets: [{ periodId: target.periodId, invoiceId: target.invoiceId }] });
    let raw = await backup(); const claim = raw.importedClaims.find(row => row.id === target.invoiceId), frozen = claim.snapshot;
    check(Object.values(claim.shares).reduce((n, cents) => n + cents, 0) === claim.amountCents, 'Imported member cents reconcile exactly with the reviewed provider invoice');
    check(claim.snapshot.calculation.rooms.reduce((n, room) => n + room.amountCents, 0) === claim.amountCents, 'Imported room cents reconcile exactly with the reviewed provider invoice');
    check(claim.shares[state.residents.owner] > 1, 'Chosen imported invoice has a positive owner charge for the reconciliation check');
    await command('owner', 'locked-count-denied', 'correctImportedAttendance', { periodId: target.periodId, counts: { [state.residents.owner]: 0 }, reason }, { expected: 422 });
    await command('owner', 'pay-imported', 'recordImportedPayment', { id: id('imported-payment'), claimId: claim.id, payerId: state.residents.resident, paidOn: '2025-03-01', reference: reason });
    const total = claim.shares[state.residents.owner], partial = Math.min(400, Math.floor(total / 2));
    if (state.completed.includes('fixed-payments')) {
      const balances = (await session('owner')).view;
      check(obligation(balances, claim.id, state.residents.owner, state.residents.resident) === total && obligation(balances, state.ids.fixedBill, state.residents.resident, state.residents.owner) === 1000, 'Opposite obligations with different recorded payers remain separate without automatic netting');
    }
    await command('resident', 'resident-reconcile-denied', 'recordHistoricalReconciliation', { id: id('resident-reconcile'), fromId: state.residents.owner, toId: state.residents.resident, paidOn: '2025-03-02', reason, allocations: [{ billId: claim.id, amountCents: partial }] }, { expected: 403 });
    await command('owner', 'historical-partial', 'recordHistoricalReconciliation', { id: id('historical-partial'), fromId: state.residents.owner, toId: state.residents.resident, paidOn: '2025-03-02', reason, allocations: [{ billId: claim.id, amountCents: partial }] });
    check(obligation((await session('owner')).view, claim.id, state.residents.owner, state.residents.resident) === total - partial, 'Owner-reconciled partial imported reimbursement reduces its direct obligation');
    await command('owner', 'reverse-historical', 'reverseHistoricalReconciliation', { id: id('historical-partial'), reason });
    check(obligation((await session('owner')).view, claim.id, state.residents.owner, state.residents.resident) === total, 'Historical reconciliation reversal restores the original direct obligation');
    raw = await backup();
    check(same(raw.importedClaims.find(row => row.id === claim.id).snapshot, frozen), 'Imported provider payment and correction leave the published snapshot immutable');
    const transfer = raw.historicalReconciliations.find(row => row.id === id('historical-partial'));
    check(transfer.source === 'owner-reconciled' && same(transfer.history.map(row => row.status), ['reconciled', 'reversed']), 'Imported correction retains owner-reconciled provenance and history');
  }

  if (phase === 'layouts') {
    requirePhase('owner-ui');
    for (const role of ['owner', 'resident']) {
      const p = pageFor(role);
      for (const width of [1440, 390, 320]) {
        await p.setViewportSize({ width, height: width === 1440 ? 1000 : 844 });
        for (const route of ['/pages/index/index', `/pages/invoice-detail/index?invoiceId=${state.ids.fixedInvoice}`, '/pages/balances/index']) {
          await go(role, route, { reload: true });
          check(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${role} ${route.split('?')[0]} has no document overflow at ${width}px`);
        }
        await go(role, '/pages/index/index');
        const picker = p.locator('#billing-period-picker:visible'); await picker.focus();
        check(await picker.evaluate(node => node === document.activeElement), `Period control accepts keyboard focus at ${width}px`);
        await p.keyboard.press('ArrowDown'); await p.keyboard.press('Enter');
        if (width === 320) { const style = await p.addStyleTag({ content: 'html{font-size:200% !important}' }); check(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${role} home fits enlarged text at 320px`); await style.evaluate(node => node.remove()); }
      }
    }
  }

  if (phase === 'drafts-and-conflict') {
    requirePhase('owner-ui');
    state.ids.conflictBill ||= id('conflict-draft');
    await command('owner', 'create-conflict-draft', 'createInvoice', { invoice: { id: id('conflict-invoice'), billingMonth: '2028-02', paid: false, bills: [{ id: state.ids.conflictBill, category: 'internet', amount: '1.00', taxBasis: 'inclusive', start: '2028-02-01', end: '2028-02-29', participantIds: Object.values(state.residents) }] } });
    await go('owner', '/pages/bill-add/index', { reload: true }); await ensureNoOtherDraft(ownerPage);
    await amount(ownerPage).fill('24.50'); await amount(ownerPage).blur();
    await field(ownerPage, 'invoice-period-start').fill('2028-02-01'); await field(ownerPage, 'invoice-period-end').fill('2028-02-29');
    await go('owner', '/pages/index/index'); await go('owner', '/pages/bill-add/index');
    check(await amount(ownerPage).inputValue() === '24.50', 'Unsaved owner composer survives navigation');
    await command('owner', 'concurrent-edit', 'editBill', { billId: state.ids.conflictBill, patch: { amount: '1.01' } });
    await uiSave(ownerPage, '#save-invoice', 'createInvoice', 409);
    check(await amount(ownerPage).inputValue() === '24.50', 'Concurrent stale save retains the entered amount');
    await ownerPage.locator('#household-error:visible').getByText('Reload saved changes and review drafts', { exact: true }).click();
    check(await amount(ownerPage).inputValue() === '24.50', 'Reloading a newer revision does not overwrite the retained draft');
    await ownerPage.reload(); await ownerPage.locator('#restore-draft:visible').waitFor(); await ownerPage.locator('#restore-draft:visible').click();
    check(await amount(ownerPage).inputValue() === '24.50', 'Refresh recovers the same actor-scoped unfinished draft');
    await go('resident', '/pages/index/index', { reload: true });
    check(await residentPage.locator('#restore-draft:visible').count() === 0, 'Independent resident session never receives the owner draft');
  }

  if (phase === 'logout-start') {
    requirePhase('drafts-and-conflict'); state.beforeLogout = JSON.stringify(await backup());
    await go('owner', '/pages/account/index');
    // Wait for the real Access logout response to clear its cookie before
    // testing API protection. A click alone can race location.assign().
    const [loggedOut] = await Promise.all([
      ownerPage.waitForResponse(response => new URL(response.url()).pathname === '/cdn-cgi/access/logout' && response.request().isNavigationRequest(), { timeout: 20000 }),
      ownerPage.getByRole('button', { name: 'Log out', exact: true }).last().click(),
    ]);
    await loggedOut.finished();
    const response = await ownerContext.request.get(`${base}/api/session`, { maxRedirects: 0, timeout: 20000 });
    check([301, 302, 303, 307, 308, 401].includes(response.status()), 'Real Access logout prevents another owner API read until sign-in'); await response.dispose();
    await session('resident'); check(true, 'Logging out the owner does not log out the independent resident context');
    state.checks.push(...checks); state.completed.push(phase);
    return { phase, passed: checks.length, awaitingHumanSignIn: 'owner', nextPhase: 'logout-resume', message: 'Sign in again through the owner browser’s genuine Access email code. The harness does not handle codes.' };
  }

  if (phase === 'logout-resume') {
    requirePhase('logout-start');
    check(JSON.stringify(await backup()) === state.beforeLogout, 'Logout and genuine re-login preserve the exact saved household state');
    await go('owner', '/pages/bill-add/index', { reload: true });
    await ownerPage.locator('#restore-draft:visible').waitFor(); await ownerPage.locator('#restore-draft:visible').click();
    check(await amount(ownerPage).inputValue() === '24.50', 'Genuine Access re-login restores the owner’s unsaved draft');
  }

  if (phase === 'warm-samples') {
    requirePhase('owner-ui');
    // Up to two cycles per invocation keeps tool calls bounded. Five cycles
    // produce thirty representative writes, plus independent-session reads.
    const count = Math.max(1, Math.min(2, Number(options.cycles) || 1));
    const endCycle = Math.min(5, state.warmCycles + count);
    for (let cycle = state.warmCycles; cycle < endCycle; cycle++) {
      const prefix = `warm-${cycle}`, billId = id(`${prefix}-bill`), invoiceId = id(`${prefix}-invoice`), transferId = id(`${prefix}-transfer`);
      await command('owner', `${prefix}-create`, 'createInvoice', { invoice: { id: invoiceId, billingMonth: '2028-02', paid: false, bills: [{ id: billId, category: 'internet', amount: '20.00', taxBasis: 'inclusive', start: '2028-02-01', end: '2028-02-29', participantIds: Object.values(state.residents) }] } });
      await command('owner', `${prefix}-finalize`, 'finalizeBills', { billIds: [billId] });
      await command('owner', `${prefix}-pay`, 'recordInvoicePayment', { invoiceId, billIds: [billId], expectedTotalCents: 2000, paidOn: '2026-10-24', reference: reason });
      await command('resident', `${prefix}-transfer`, 'submitReimbursement', { id: transferId, toId: state.residents.owner, paidOn: '2026-10-24', reference: reason, allocations: [{ billId, amountCents: 400 }] });
      await command('owner', `${prefix}-confirm`, 'confirmReimbursement', { reimbursementId: transferId });
      await command('owner', `${prefix}-reverse`, 'reverseReimbursement', { reimbursementId: transferId, reason });
      check(obligation((await session('resident')).view, billId, state.residents.resident, state.residents.owner) === 1000, 'Warm representative payment cycle preserves exact reversible balances');
      state.warmCycles = cycle + 1;
    }
    // Each write already performs an authenticated session read. These extra
    // reads make the requirement explicit and include the /household route.
    const requestedReads = Number(options.extraReadSamples);
    const extraReadSamples = Number.isFinite(requestedReads) ? Math.min(10, Math.max(0, Math.floor(requestedReads))) : 10;
    for (let sample = 0; sample < extraReadSamples; sample++) await http(sample % 2 ? 'resident' : 'owner', '/api/household', { action: 'warm-household-read' });
  }

  state.checks.push(...checks);
  if (!state.completed.includes(phase) && (phase !== 'warm-samples' || state.warmCycles === 5)) state.completed.push(phase);
  return { phase, passed: checks.length, checks, runId: state.runId, warmCycles: state.warmCycles,
    requestEvidence: state.requests.slice(requestStart), completed: state.completed };
}
