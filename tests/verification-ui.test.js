import test from 'node:test';
import assert from 'node:assert/strict';
import { workbookRows, allowLocalRequest, localWorkbookPlugin } from '../tools/verification/local-workbook.js';
import { createBillingDraft, billingPreview, settlementPreview, compareWorkbook } from '../apps/client/src/verification-model.js';
import { createDraft } from '../apps/client/src/model.js';

test('workbook adapter selects only calculation cells and anonymous identities', () => {
  const cells = Object.fromEntries(['C2','C3','C4','C5','B9','D9','F9','H9','A11','J2','J4','J5','J10'].map(k => [k, { value: '10' }]));
  for (const k of ['C9','E9','G9','I9']) cells[k] = { formula: 'B9*1.09' };
  cells.A1 = { value: 'PRIVATE NAME' };
  cells.C2.value = '19.0';
  const rows = workbookRows({ sheets: [{ sheet: 1, cells }] });
  assert.equal(rows[0].input.rooms[0].residents.length, 2);
  assert.equal(rows[0].input.rooms[0].residents[0].days, '19');
  assert.equal(rows[0].input.bills.electricity.multiplier, '1.09');
  assert.equal(JSON.stringify(rows).includes('PRIVATE'), false);
});

test('local workbook access rejects cross-site, foreign host and writes', () => {
  const req = { method: 'GET', headers: { host: '127.0.0.1:5173', 'x-local-verification': '1' }, socket: { remoteAddress: '127.0.0.1' } };
  assert.equal(allowLocalRequest(req), true);
  for (const headers of [{ host: 'evil.test' }, { origin: 'https://evil.test' }, { 'sec-fetch-site': 'cross-site' }, { 'x-local-verification': '' }]) {
    assert.equal(allowLocalRequest({ ...req, headers: { ...req.headers, ...headers } }), false);
  }
  assert.equal(allowLocalRequest({ ...req, method: 'POST' }), false);
});

test('billing UI does not fabricate dates or split weights and clears invalid results', () => {
  const draft = createBillingDraft(createDraft());
  assert.equal(draft.members[0].stays.length, 0);
  assert.equal(draft.bills[0].start, '');
  assert.equal(draft.splitA, '');
  assert.equal(billingPreview(draft).result, null);
  draft.roundingAccepted = true; draft.splitA = '1'; draft.splitB = '1';
  for (const m of draft.members) m.stays = [{ start: '2026-01-01', end: '2026-01-10' }];
  for (const b of draft.bills) { b.start = '2026-01-01'; b.end = '2026-01-10'; b.amount = '1.00'; }
  const state = billingPreview(draft);
  assert.equal(state.result.totalCents, 500);
  const payment = { billId: 'electricity', payerId: draft.members[0].id, amount: '1.00', paidOn: '2026-01-12' };
  const settled = settlementPreview(state.result, [payment], []);
  assert.equal(settled.error, '');
  assert.ok(settled.result.obligations.length);
  draft.bills[0].amount = '';
  assert.equal(billingPreview(draft).result, null);
  assert.equal(settlementPreview(null, [payment], []).result, null);
});

test('comparison uses unrounded caches and does not label edited data as matching', () => {
  const source = { input: createDraft(), expected: { rooms: [109, 50, 8], total: 167 } };
  assert.equal(compareWorkbook(source.input, source).matches, true);
  source.input.bills.water.amount = '100';
  assert.equal(compareWorkbook(source.input, source).matches, false);
});

test('dev middleware denies private paths before static serving', () => {
  const handlers = [];
  const plugin = localWorkbookPlugin();
  assert.equal(plugin.apply, 'serve');
  plugin.configureServer({ middlewares: { use: (...args) => handlers.push(args.at(-1)) } });
  for (const url of ['/\.private/verification/workbook.json', '/@fs/c:/data/.private/file.json', '/Fees%20calculation%20(1).xlsx', '/lakeGrande.zip', '/.env.local']) {
    const res = { statusCode: 200, end() {} }; let next = false;
    handlers[0]({ url }, res, () => { next = true; });
    assert.equal(res.statusCode, 403); assert.equal(next, false);
  }
});