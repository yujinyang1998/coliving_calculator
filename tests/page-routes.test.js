import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import './demo-login.test.js';
import './billing-month.test.js';
import './workbook-periods.test.js';
const root = new URL('../apps/client/src/', import.meta.url);
test('approved sections have registered pages, not a single view switch', () => {
  const config = JSON.parse(fs.readFileSync(new URL('pages.json', root)));
  for (const name of ['bills','bill-add','splitting','attendance','balances','people','settings','households','household-add','join','login','register','recovery','account']) {
    assert.ok(config.pages.some(p => p.path === `pages/${name}/index`), name);
    assert.ok(fs.existsSync(new URL(`pages/${name}/index.vue`, root)), name);
  }
});
test('household drafts are shared between route instances', () => {
  const component = fs.readFileSync(new URL('Household.vue', root), 'utf8');
  assert.match(component, /household-preview-store/);
  assert.doesNotMatch(component, /const state = ref\(createHouseholdDemo/);
});