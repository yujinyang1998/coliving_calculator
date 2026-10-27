import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { createBillingClient, createBillingDraftStore, prepareBillingCommand, createInvoiceComposer, invoiceCharge,
  composerCommand, invoiceComposerErrors, repeatInvoiceComposer, transferAllocations, historicalReceiptForms, historicalPublication, billingRoute,
  captureBillingFormReviews, acknowledgeBillingFormReviews, acknowledgeSavedBillingForm } from '../apps/client/src/billing-v3-client.js';
import { executeWorkflow, repeatSourceFingerprint } from '../packages/billing-v3/workflow.js';
import { emptyModel } from '../packages/billing-v3/storage-schema.js';
import { assertLocalUiTarget, uiHarnessOptions } from './e2e/billing-v3-ui.mjs';
import WebInput from '../apps/client/src/WebInput.js';

const members = [{ id: 'A', name: 'Owner', role: 'owner', active: true, current: true, roomId: 'room' },
  { id: 'B', name: 'Resident', role: 'resident', active: true, current: true, roomId: 'room' },
  { id: 'C', name: 'Former resident', role: 'historical', active: false, current: false, roomId: 'room', tenancyEnd: '2025-12-15' }];
const context = { apiVersion: 3, actor: 'A', household: { id: 'test-home', name: 'Test household', revision: 4, primaryOwnerId: 'A' }, members, environment: 'staging', scope: 'session', data: {} };
const ids = () => { let count = 0; return prefix => `${prefix}-${++count}`; };
const errorCode = code => error => error.code === code;

test('web inputs update financial values synchronously before an immediate Save', () => {
  const props = { modelValue: '1.00', type: 'text' }, events = [];
  const render = WebInput.setup(props, { attrs: { 'aria-label': 'Amount (SGD)', inputmode: 'decimal', disabled: false },
    emit: (event, value) => { events.push(event); if (event === 'update:modelValue') props.modelValue = value; } });
  const field = render();
  assert.equal(field.type, 'input'); assert.equal(field.props['aria-label'], 'Amount (SGD)');
  field.props.onInput({ target: { value: '2' } }); field.props.onInput({ target: { value: '20.75' } });
  assert.equal(props.modelValue, '20.75'); assert.equal(render().props.value, '20.75');
  field.props.onKeyup({ key: 'Enter', isComposing: true }); assert.ok(!events.includes('confirm'));
  field.props.onKeyup({ key: 'Enter', isComposing: false }); assert.equal(events.at(-1), 'confirm');
  const checkbox = { modelValue: false, type: 'checkbox' };
  const check = WebInput.setup(checkbox, { attrs: {}, emit: (event, value) => { if (event === 'update:modelValue') checkbox.modelValue = value; } });
  check().props.onChange({ target: { checked: true } }); assert.equal(checkbox.modelValue, true); assert.equal(check().props.checked, true);
});

test('synthetic browser harness refuses hosted targets, credentials and URL arguments', () => {
  assert.equal(assertLocalUiTarget('http://127.0.0.1:51799/'), 'http://127.0.0.1:51799');
  for (const address of ['https://household.workers.dev', 'http://localhost:51799', 'https://127.0.0.1:51799',
    'http://127.0.0.1', 'http://owner@127.0.0.1:51799', 'http://127.0.0.1:51799/api/commands', 'http://127.0.0.1:51799/?hosted=1']) {
    assert.throws(() => assertLocalUiTarget(address), /loopback/);
  }
  assert.throws(() => uiHarnessOptions(['https://household.workers.dev']), /no URL/);
  assert.deepEqual(uiHarnessOptions([], { BILLING_UI_PLAYWRIGHT_DIR: '/runtime with spaces/node_modules/playwright', BILLING_UI_BROWSER_EXECUTABLE: '/browser with spaces/chrome' }),
    { playwrightModuleDir: '/runtime with spaces/node_modules/playwright', executablePath: '/browser with spaces/chrome' });
});

test('retained forms keep their opening revision across navigation and require explicit review after a newer read', () => {
  const draft = { edit: { billId: 'bill', amount: '15.00', reason: 'Retained edit' }, composer: { id: 'stable-invoice', rows: [{ id: 'stable-charge', amount: '22.20' }] } };
  captureBillingFormReviews(draft, 4);
  const retained = JSON.parse(JSON.stringify(draft));
  captureBillingFormReviews(retained, 5, { restored: true });
  const fresh = { ...context, household: { ...context.household, revision: 5 } };
  const edit = { type: 'updateBill', billId: 'bill', patch: { amount: retained.edit.amount }, reason: retained.edit.reason };
  assert.equal(retained.edit.reviewedRevision, 4);
  assert.throws(() => prepareBillingCommand(retained, fresh, edit, ids()), errorCode('CONFLICT'));
  assert.equal(retained.pending, undefined); assert.equal(retained.edit.amount, '15.00');
  acknowledgeBillingFormReviews(retained, 5);
  const command = prepareBillingCommand(retained, fresh, edit, ids());
  assert.equal(command.expectedRevision, 5); assert.equal(retained.composer.id, 'stable-invoice');
  assert.deepEqual(retained.composer.rows, [{ id: 'stable-charge', amount: '22.20' }]);
  assert.deepEqual(prepareBillingCommand(retained, { ...fresh, household: { ...fresh.household, revision: 6 } }, edit), command);
  acknowledgeSavedBillingForm(retained, edit, 6);
  assert.equal(retained.edit.reviewedRevision, 6); assert.equal(retained.composer.reviewedRevision, 5);
});

test('older saved forms without revision evidence need review and are never silently rebased', () => {
  const draft = { attendance: { memberId: 'A', absentDates: ['2025-01-14'], edited: true }, checklist: ['internet'] };
  captureBillingFormReviews(draft, 4, { restored: true });
  assert.equal(draft.attendance.reviewedRevision, null); assert.equal(draft.checklistReviewedRevision, null);
  assert.throws(() => prepareBillingCommand(draft, context, { type: 'confirmAttendance', memberId: 'A' }), errorCode('CONFLICT'));
  assert.throws(() => prepareBillingCommand(draft, context, { type: 'setExpectedBills', categories: draft.checklist }), errorCode('CONFLICT'));
  assert.deepEqual(draft.attendance.absentDates, ['2025-01-14']);
  acknowledgeBillingFormReviews(draft, 4);
  assert.equal(prepareBillingCommand(draft, context, { type: 'setExpectedBills', categories: draft.checklist }, ids()).expectedRevision, 4);
});

test('v3 requests send Firebase bearer identity with reviewed actor on commands and verify receipts', async () => {
  const calls = [], client = createBillingClient({ getAccessToken: async () => 'synthetic-id-token', fetcher: async (path, options) => {
    calls.push({ path, options });
    return Response.json(path.endsWith('commands') ? { ...context, household: { ...context.household, revision: 5 }, receipt: { id: 'stable-save', revision: 5 } } : context);
  } });
  await client.session();
  await client.read('attendance', { memberId: 'B', start: '2024-02-28', end: '2024-02-29' });
  await client.commit('A', { commandId: 'stable-save', householdId: 'test-home', expectedRevision: 4, type: 'confirmAttendance' });
  assert.equal(calls[0].options.headers.Authorization, 'Bearer synthetic-id-token');
  assert.equal(calls[1].path, '/api/v3/attendance?memberId=B&start=2024-02-28&end=2024-02-29');
  assert.equal(calls[2].options.headers['X-Coliving-Actor'], 'A');
  assert.equal(calls[2].options.redirect, 'manual');
  assert.equal(calls[2].options.cache, 'no-store');
  assert.throws(() => client.read('https://attacker.test'), /Unknown/);
});

test('startup requests retain section and explicit route or attendance selectors', async () => {
  const calls = [], client = createBillingClient({ getAccessToken: async () => 'token', fetcher: async path => { calls.push(path); return Response.json(context); } });
  await client.read('startup', { section: 'bills', invoiceId: 'invoice-1', ignored: undefined });
  await client.read('startup', { section: 'attendance', memberId: 'B', start: '2026-10-01', end: '2026-10-26' });
  assert.equal(calls[0], '/api/v3/startup?section=bills&invoiceId=invoice-1');
  assert.equal(calls[1], '/api/v3/startup?section=attendance&memberId=B&start=2026-10-01&end=2026-10-26');
});

test('v3 refuses missing authentication, malformed pages and mismatched save receipts', async () => {
  let fetched = false;
  await assert.rejects(createBillingClient({ getAccessToken: async () => null, fetcher: () => { fetched = true; } }).session(), errorCode('UNAUTHENTICATED'));
  assert.equal(fetched, false);
  const make = value => createBillingClient({ getAccessToken: async () => 'token', fetcher: async () => Response.json(value) });
  await assert.rejects(make({}).session(), errorCode('RESPONSE'));
  await assert.rejects(make({ ...context, receipt: { id: 'another-command', revision: 4 } }).commit('A', { commandId: 'stable', householdId: 'test-home' }), errorCode('RESPONSE'));
  await assert.rejects(make({ ...context, actor: 'B', receipt: { id: 'stable', revision: 4 } }).commit('A', { commandId: 'stable', householdId: 'test-home' }), errorCode('RESPONSE'));
});

test('v3 keeps actionable conflict and auth errors while sanitizing network errors', async () => {
  const client = createBillingClient({ getAccessToken: async () => 'token', fetcher: async () => Response.json({ code: 'CONFLICT', error: 'Reload and review.' }, { status: 409 }) });
  await assert.rejects(client.commit('A', {}), error => error.code === 'CONFLICT' && error.status === 409 && error.message === 'Reload and review.');
  const offline = createBillingClient({ getAccessToken: async () => 'token', fetcher: async () => { throw new Error('secret token'); } });
  await assert.rejects(offline.session(), error => error.code === 'NETWORK' && !error.message.includes('secret'));
  const loggedOut = createBillingClient({ getAccessToken: async () => { throw Object.assign(new Error('Sign in again'), { code: 'UNAUTHENTICATED' }); } });
  await assert.rejects(loggedOut.session(), errorCode('UNAUTHENTICATED'));
});

test('draft storage is isolated by environment, household and actor and never replaces corrupted data', () => {
  const saved = new Map(), storage = { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) };
  const store = createBillingDraftStore({ storage }), scope = { environment: 'staging', householdId: 'home', actor: 'A' };
  store.save(scope, { composer: { amount: '12.30' }, pending: { commandId: 'same-on-retry' } });
  assert.equal(store.load(scope).pending.commandId, 'same-on-retry');
  for (const other of [{ ...scope, actor: 'B' }, { ...scope, environment: 'production' }, { ...scope, householdId: 'other' }]) assert.equal(store.load(other), null);
  const [key] = saved.keys(); saved.set(key, '{corrupt');
  assert.throws(() => store.load(scope), errorCode('DRAFT_STORAGE')); assert.equal(saved.get(key), '{corrupt');
  assert.throws(() => store.save(scope, { replacement: true }), errorCode('DRAFT_STORAGE')); assert.equal(saved.get(key), '{corrupt');
  storage.setItem = () => { throw new Error('Quota'); };
  assert.throws(() => store.save(scope, {}), errorCode('DRAFT_STORAGE'));
});

test('existing bill, invoice, recipient and attendance links resolve to scoped targets without losing IDs', () => {
  assert.deepEqual(billingRoute({ section: 'bill-detail', billId: 'legacy-bill', action: 'room-shares' }), {
    section: 'bills', addBill: false, periodQuery: { billId: 'legacy-bill' }, memberId: '', recipientId: '', action: 'room-shares' });
  assert.deepEqual(billingRoute({ section: 'invoice-detail', invoiceId: 'saved-invoice' }).periodQuery, { invoiceId: 'saved-invoice' });
  assert.equal(billingRoute({ section: 'bill-add' }).addBill, true);
  assert.equal(billingRoute({ section: 'attendance', residentId: 'former-resident' }).memberId, 'former-resident');
  assert.equal(billingRoute({ section: 'reimbursements', recipientId: 'payer', action: 'pending' }).section, 'balances');
});

test('a retry preserves exact reviewed revision, target IDs and payload after navigation', () => {
  const draft = {}, fields = { type: 'publishSettlement', review: { revision: 4, billIds: ['one', 'two'] } };
  const prepared = prepareBillingCommand(draft, context, fields, ids());
  const restored = JSON.parse(JSON.stringify(draft));
  assert.deepEqual(prepareBillingCommand(restored, { ...context, household: { ...context.household, revision: 9 } }, fields), prepared);
  assert.throws(() => prepareBillingCommand(restored, context, { ...fields, review: { revision: 9, billIds: ['one', 'two', 'new'] } }), errorCode('PENDING_SAVE'));
  assert.equal(prepared.expectedRevision, 4);
});

test('fresh composer reuses only unique operational periods and current residents', () => {
  const periods = [{ id: 'period', month: '2026-10' }];
  const bills = [{ id: 'one', periodId: 'period', category: 'water', sourceKind: 'ordinary', start: '2026-09-14', end: '2026-10-13' },
    { id: 'old', periodId: 'period', category: 'internet', sourceKind: 'workbook', start: '2025-01-14', end: '2025-02-13' }];
  const form = createInvoiceComposer({ actor: 'A', members, bills, periods, month: '2026-10', makeId: ids() });
  assert.equal(form.start, '2026-09-14'); assert.deepEqual(form.periodSource.categories, ['water']);
  assert.deepEqual(form.participantIds, ['A', 'B']); assert.equal(form.payerId, 'A'); assert.equal(form.taxBasis, 'inclusive');
  const conflict = createInvoiceComposer({ actor: 'A', members, bills: [...bills, { ...bills[0], id: 'two', start: '2026-10-01', end: '2026-10-31' }], periods, month: '2026-10', makeId: ids() });
  assert.equal(conflict.start, ''); assert.equal(conflict.end, '');
});

test('composer validates each charge and preserves mixed GST/per-charge details in one command', () => {
  const form = createInvoiceComposer({ actor: 'A', members, month: '2024-02', makeId: ids() });
  form.start = '2024-02-01'; form.end = '2024-02-29'; form.paidOn = '2024-03-01';
  form.rows[0].amount = '0.05'; form.rows[0].category = 'internet'; form.rows[0].fixedAmount = true;
  form.rows.push({ ...invoiceCharge(ids()), id: 'other-bill', presetRowId: 'other-row', category: 'gas', amount: '0.06', useShared: false,
    details: { start: '2024-02-28', end: '2024-02-29', taxBasis: 'exclusive', participantIds: ['B'] } });
  assert.deepEqual(invoiceComposerErrors(form), {});
  const command = composerCommand(form);
  assert.equal(command.invoice.bills[0].taxBasis, 'inclusive'); assert.equal(command.invoice.bills[1].taxBasis, 'exclusive');
  assert.deepEqual(command.invoice.bills[1].participantIds, ['B']);
  assert.deepEqual(command.invoice.entryPreset.rows[0], { id: form.rows[0].presetRowId, billId: form.rows[0].id, fixedAmount: true });
  form.rows[1].amount = ''; assert.ok(invoiceComposerErrors(form)['other-bill-amount']);
  assert.throws(() => composerCommand(form), errorCode('VALIDATION'));
});

test('new invoice and repeat commands pass the actual workflow preset validator without copied payments or attendance', () => {
  const state = emptyModel({ id: 'test-home', revision: 0, primaryOwnerId: 'A', name: 'Test household', currency: 'SGD', writesPaused: false,
    policies: { internet: { method: 'equal-people' } }, roomNames: { room: 'Room' }, checklistTemplate: ['internet'], entryPresets: [] });
  state.members = members;
  const makeId = ids(), form = createInvoiceComposer({ actor: 'A', members, month: '2024-01', makeId });
  Object.assign(form, { start: '2024-01-01', end: '2024-01-31', paidOn: '2024-02-01' });
  Object.assign(form.rows[0], { category: 'internet', amount: '20.00', fixedAmount: true });
  const first = executeWorkflow(state, 'A', { ...composerCommand(form), commandId: 'first-save', expectedRevision: 0 }).state;
  const invoice = { ...first.invoices[0], repeatFingerprint: repeatSourceFingerprint(first, first.invoices[0].id) };
  const repeated = repeatInvoiceComposer({ invoice, bills: first.bills, presets: first.household.entryPresets, actor: 'A', members, periods: first.billingPeriods, makeId });
  assert.equal(repeated.billingMonth, '2024-02'); assert.equal(repeated.rows[0].amount, '20.00'); assert.equal(repeated.rows[0].useShared, false);
  assert.deepEqual(repeated.rows[0].suggestedPeriod, { start: '2024-02-01', end: '2024-02-29' });
  assert.equal(repeated.rows[0].details.start, ''); assert.equal(repeated.reference, ''); assert.notEqual(repeated.id, invoice.id);
  Object.assign(repeated.rows[0].details, repeated.rows[0].suggestedPeriod); repeated.paidOn = '2024-03-01';
  const second = executeWorkflow(first, 'A', { ...composerCommand(repeated), commandId: 'repeat-save', expectedRevision: 1 }).state;
  assert.equal(second.invoices.length, 2); assert.equal(second.payments.length, 2); assert.equal(second.attendance.length, 0); assert.equal(second.settlements.length, 0);
  assert.notEqual(second.payments[0].id, second.payments[1].id);
});

test('variable repeats leave amount blank, preserve previous amount shortcut and flag roster changes', () => {
  const invoice = { id: 'source', kind: 'ordinary', billingMonth: '2026-09', repeatFingerprint: 'reviewed-source' };
  const bills = [{ id: 'bill', invoiceId: 'source', sourceKind: 'ordinary', category: 'water', amount: '44.80', taxBasis: 'inclusive', start: '2026-09-01', end: '2026-09-30', participantIds: ['A', 'C'] }];
  const form = repeatInvoiceComposer({ invoice, bills, actor: 'A', members, periods: [], makeId: ids() });
  assert.equal(form.rows[0].amount, ''); assert.equal(form.rows[0].previousAmount, '44.80'); assert.equal(form.rosterReviewRequired, true);
  assert.deepEqual(form.rows[0].details.participantIds, ['A']);
  assert.equal(form.rows[0].fixedAmount, false);
});

test('partial transfers calculate one exact total and reject overpayment or missing remaining balance', () => {
  assert.deepEqual(transferAllocations([{ id: 'one', amount: '4.00', remainingCents: 1000 }, { id: 'two', amount: '1.23', remainingCents: 123 }, { id: 'skip', amount: '', remainingCents: 100 }]),
    { amountCents: 523, allocations: [{ obligationId: 'one', amountCents: 400 }, { obligationId: 'two', amountCents: 123 }] });
  for (const rows of [[{ id: 'one', amount: '10.01', remainingCents: 1000 }], [{ id: 'one', amount: '1.00' }], []]) assert.throws(() => transferAllocations(rows), errorCode('VALIDATION'));
});

test('historical receipts start with unknown amounts/dates and sum actual invoice allocations without invented payment', () => {
  const receipts = historicalReceiptForms({ historicalReconciliationTasks: [
    { memberId: 'B', toId: 'A', invoiceId: 'one', periodId: 'first', chargeCents: 1000 },
    { memberId: 'B', toId: 'A', invoiceId: 'two', periodId: 'second', chargeCents: 500 },
  ] }, ids());
  assert.equal(receipts.length, 1); assert.equal(receipts[0].paidOn, ''); assert.equal(receipts[0].rows[0].amount, '');
  assert.deepEqual(historicalPublication(receipts), { historicalTransfers: [], historicalReviews: [] });
  receipts[0].rows[0].amount = '4.00'; receipts[0].rows[1].amount = '2.30';
  assert.throws(() => historicalPublication(receipts), /actual date/);
  receipts[0].paidOn = '2024-03-15'; receipts[0].reason = 'Reviewed actual receipt';
  const result = historicalPublication(receipts);
  assert.equal(result.historicalTransfers[0].amountCents, 630);
  assert.deepEqual(result.historicalTransfers[0].allocations, [{ invoiceId: 'one', amountCents: 400 }, { invoiceId: 'two', amountCents: 230 }]);
});

test('historical overpayments need explicit acknowledgment and existing receipts retain their IDs', () => {
  const receipts = historicalReceiptForms({ historicalReconciliationTasks: [{ memberId: 'B', toId: 'A', invoiceId: 'one', chargeCents: 600 }] }, ids());
  Object.assign(receipts[0], { paidOn: '2024-03-15', reason: 'Actual original payment' }); receipts[0].rows[0].amount = '10.00';
  assert.throws(() => historicalPublication(receipts), /separate refund/);
  receipts[0].acknowledgeHistoricalExcess = true;
  const reviews = [{ memberId: 'B', invoiceId: 'earlier', receiptIds: ['preserved-receipt'], reason: 'Matched bank record' }];
  const result = historicalPublication(receipts, reviews);
  assert.equal(result.historicalTransfers[0].amountCents, 1000); assert.deepEqual(result.historicalReviews, reviews);
});

test('BillingV3Shell script and template compile without unsupported template globals', () => {
  const require = createRequire(new URL('../apps/client/package.json', import.meta.url));
  const compiler = require('@vue/compiler-sfc'), filename = 'BillingV3Shell.vue';
  const parsed = compiler.parse(readFileSync(new URL('../apps/client/src/BillingV3Shell.vue', import.meta.url), 'utf8'), { filename });
  assert.deepEqual(parsed.errors, []);
  const script = compiler.compileScript(parsed.descriptor, { id: 'billing-v3' });
  const template = compiler.compileTemplate({ source: parsed.descriptor.template.content, filename, id: 'billing-v3', compilerOptions: { bindingMetadata: script.bindings } });
  assert.deepEqual(template.errors, []); assert.doesNotMatch(template.code, /_ctx\.document/);
});

test('password login retains the uni-app form-type submission contract in its compiled template', () => {
  const require = createRequire(new URL('../apps/client/package.json', import.meta.url));
  const compiler = require('@vue/compiler-sfc'), filename = 'PasswordLogin.vue';
  const source = readFileSync(new URL('../apps/client/src/PasswordLogin.vue', import.meta.url), 'utf8');
  const parsed = compiler.parse(source, { filename });
  const script = compiler.compileScript(parsed.descriptor, { id: 'password-login' });
  const template = compiler.compileTemplate({ source: parsed.descriptor.template.content, filename, id: 'password-login', compilerOptions: { bindingMetadata: script.bindings } });
  assert.deepEqual(template.errors, []);
  assert.match(template.code, /"form-type":\s*"submit"/);
  assert.match(template.code, /onSubmit:.*signIn/);
  assert.match(template.code, /"password-sign-in"/);
  // A native type alone does not submit a UNI-BUTTON inside UNI-FORM.
  assert.match(parsed.descriptor.template.content, /<button[^>]*id="password-sign-in"[^>]*type="submit"[^>]*form-type="submit"/);
  assert.match(parsed.descriptor.scriptSetup.content, /function signIn\(\)\s*\{\s*if \(busy\.value\) return;/);
  assert.match(parsed.descriptor.scriptSetup.content, /email\.value = latestEmail; password\.value = latestPassword;/);
});
