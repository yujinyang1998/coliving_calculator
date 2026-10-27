import test from 'node:test';
import assert from 'node:assert/strict';
import { uniButtonDisabled, billingFieldLabel } from '../apps/client/src/web-accessibility.js';

test('custom buttons inherit disabled fieldsets without changing their own disabled flag', () => {
  let own = false, inherited = false;
  const button = { hasAttribute: name => name === 'disabled' && own, closest: selector => selector === 'fieldset[disabled]' && inherited ? {} : null };
  assert.equal(uniButtonDisabled(button), false);
  inherited = true; assert.equal(uniButtonDisabled(button), true);
  inherited = false; assert.equal(uniButtonDisabled(button), false);
  own = true; assert.equal(uniButtonDisabled(button), true);
});

test('native field names use explicit wrapper names or direct label text, excluding options and actions', () => {
  const label = { childNodes: [{ nodeType: 3, textContent: ' Actual payer ' }, { nodeType: 1, textContent: 'All the option names' }, { nodeType: 3, textContent: '\n' }] };
  const control = { closest: selector => selector === 'uni-input,uni-textarea' ? null : label };
  assert.equal(billingFieldLabel(control), 'Actual payer');
  control.closest = selector => selector === 'uni-input,uni-textarea' ? { getAttribute: () => 'Amount (SGD)' } : label;
  assert.equal(billingFieldLabel(control), 'Amount (SGD)');
  control.closest = () => null; assert.equal(billingFieldLabel(control), '');
});
