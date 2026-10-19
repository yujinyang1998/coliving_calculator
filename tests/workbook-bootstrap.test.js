import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkbookDataset, createWorkbookHousehold } from '../packages/application/workbook-history.js';
import { execute, upgradeHouseholdState } from '../packages/application/household.js';
import { prepareWorkbookState, savedWorkbookAccounts, readBillingSelection, saveBillingSelection } from '../apps/client/src/workbook-bootstrap.js';

function fixture() {
  const input = { bills: Object.fromEntries(['electricity','water','gas','refuse','internet'].map(category => [category, { amount: '10', multiplier: '1' }])),
    rooms: [{ id: 'suite', residents: [{ id: 'p2', days: '20' }, { id: 'p3', days: '20' }] }] };
  return createWorkbookDataset({ sourceHash: 'e'.repeat(64), primaryOwnerName: 'Example Owner', rows: [{ sheet: 2, label: '14Jan-13Feb', input,
    roster: [{ slot: 'p2', name: 'Example Owner', room: 'Example Suite' }, { slot: 'p3', name: 'Example Resident', room: 'Example Suite' }],
    corrected: { input: structuredClone(input), invoices: [{ categories: ['electricity'], amountCents: 1000 }], changes: [], warnings: [] } }] });
}

test('source hydration imports all records and repeated loads preserve revision and work', () => {
  const data = fixture();
  const initial = createWorkbookHousehold(data.profile);
  const entered = execute(initial, initial.primaryOwnerId, { type: 'addBill', householdId: initial.id, expectedRevision: initial.revision,
    commandId: 'ordinary-before-import', bill: { id: 'ordinary-internet', billingMonth: '2026-10', category: 'internet', amount: '20',
      taxBasis: 'inclusive', start: '2026-10-01', end: '2026-10-31', participantIds: initial.residents.map(person => person.id), paid: false } });
  const loaded = prepareWorkbookState(entered, data);
  assert.equal(loaded.importedPeriods.length, 1);
  assert.equal(Object.keys(loaded.importedPeriods[0].current.bills).length, 5);
  assert.deepEqual(loaded.bills, entered.bills);
  assert.equal(loaded.importedClaims.length, 0);
  assert.equal(prepareWorkbookState(loaded, data), loaded);
  assert.equal(prepareWorkbookState(loaded, null), loaded);
  assert.deepEqual(savedWorkbookAccounts(loaded).map(account => account.id), data.profile.accounts.map(account => account.id));
});

test('saved v4 households upgrade without fabricating import or silently ignoring unavailable sources', () => {
  const data = fixture(), old = createWorkbookHousehold(data.profile);
  old.schemaVersion = 4;
  for (const key of ['importedPeriods','importedClaims','importedProviderPayments','historicalReconciliations','importedSourceFingerprint']) delete old[key];
  const upgraded = upgradeHouseholdState(old);
  assert.equal(upgraded.schemaVersion, 5);
  assert.deepEqual(upgraded.bills, old.bills);
  assert.throws(() => prepareWorkbookState(upgraded, null), /verified private workbook/);
  assert.equal(prepareWorkbookState(upgraded, data).importedPeriods.length, 1);
});

test('navigation preferences keep exact period selection separate from the entry month and dataset', () => {
  const entries = new Map(), storage = { getItem: key => entries.get(key), setItem: (key, value) => entries.set(key, value) };
  const selection = { mode: 'history', periodId: 'history-7', month: '2026-10' };
  saveBillingSelection(storage, 'workbook', selection);
  assert.deepEqual(readBillingSelection(storage, 'workbook'), selection);
  assert.equal(readBillingSelection(storage, 'synthetic'), null);
  assert.equal(readBillingSelection({ getItem() { throw Error('unavailable'); } }, 'workbook'), null);
  assert.doesNotThrow(() => saveBillingSelection({ setItem() { throw Error('unavailable'); } }, 'workbook', selection));
});
