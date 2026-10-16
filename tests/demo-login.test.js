import test from 'node:test';
import assert from 'node:assert/strict';
import { identifyDemo, demoEmails } from '../apps/client/src/demo-login.js';
test('demo identities require explicit dev enablement and correct synthetic credentials', () => {
  for (const [i,email] of demoEmails.entries()) {
    assert.equal(identifyDemo(email,'demo-only',true), ['A','B','C','D','new'][i]);
    assert.equal(identifyDemo(email,'demo-only',false), null);
    assert.equal(identifyDemo(email,'wrong',true), null);
  }
  assert.equal(identifyDemo('unknown@example.test','demo-only',true),null);
});