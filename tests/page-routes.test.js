import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const root = new URL('../apps/client/src/', import.meta.url);

test('current billing links remain registered and open the current authenticated entry', () => {
  const config = JSON.parse(fs.readFileSync(new URL('pages.json', root)));
  for (const name of ['index','bills','bill-add','bill-detail','invoice-detail','splitting','attendance','balances','people','settings','login','account','reimbursements']) {
    assert.ok(config.pages.some(page => page.path === 'pages/' + name + '/index'), name);
    const component = fs.readFileSync(new URL('pages/' + name + '/index.vue', root), 'utf8');
    assert.match(component, /import BillingV3Entry from/);
    assert.doesNotMatch(component, /PageShell|household-preview-store/);
  }
  assert.equal(config.pages.length, 13);
});
