import test from 'node:test';
import assert from 'node:assert/strict';
import { allocationOptions, gstOptions, roleDescriptions, statusDescriptions, helpText } from '../apps/client/src/option-copy.js';
import { methods } from '../apps/client/src/verification-model.js';
import { manualMethods } from '../packages/calculation/manual-billing.js';

test('every supported allocation retains its ID with a distinct label and description', () => {
  assert.deepEqual(Object.keys(allocationOptions).sort(), [...methods].sort());
  for (const id of [...methods, ...manualMethods]) {
    assert.ok(allocationOptions[id].label.length > 5);
    assert.ok(allocationOptions[id].description.length > 40);
  }
  assert.equal(new Set(Object.values(allocationOptions).map(o => o.label)).size, methods.length);
  assert.match(allocationOptions['room-union-days'].description, /dates/);
  assert.match(allocationOptions['equal-people'].description, /zero/);
  assert.equal(allocationOptions['room-max-days'].label, 'By room — highest attendance count');
  assert.match(allocationOptions['room-max-days'].description, /20 room-days, not 30/);
  assert.match(allocationOptions['room-max-days'].description, /Excel leaves it combined/);
});
test('GST, roles, reimbursement states and data modes have literal help', () => {
  assert.match(gstOptions.inclusive.description, /No additional/);
  assert.match(gstOptions.exclusive.description, /9%/);
  for (const role of ['owner','resident']) assert.ok(roleDescriptions[role]);
  for (const status of ['pending','confirmed','reversed']) assert.ok(statusDescriptions[status]);
  for (const key of ['weights','rounding','corrected','original']) assert.ok(helpText[key]);
});