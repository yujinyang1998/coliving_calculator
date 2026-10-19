// RETIRED — October 19, 2026. Historical pre-login actor-picker prototype only.
// Its old privacy assertions and unisolated reset flow are superseded by the
// isolated monthly-workflow.js, invoice-workflow.js and attendance-groups.js.
// Keep this source as historical evidence; it is not a current acceptance test.
async (page) => {
  throw new Error('Retired household preview journey. Run tests/e2e/monthly-workflow.js, tests/e2e/invoice-workflow.js and tests/e2e/attendance-groups.js instead. No browser actions were performed.');
  const failures = [], passed = [];
  const check = (ok, label) => { if (!ok) failures.push(label); else passed.push(label); };
  const input = id => page.locator(`#${id} input`);
  const switchTo = async label => {
    await page.locator('#actor-picker').click();
    await page.getByText(label, { exact: true }).last().click();
    await page.waitForTimeout(250);
  };
  await page.goto('http://127.0.0.1:5173');
  await page.waitForSelector('#reset-household');
  await page.locator('#reset-household').click();
  check(await page.locator('#share-water-C').innerText() === 'C: 25.00', 'initial charge');
  await switchTo('B — owner');
  await input('house-amount-water').fill('110.00');
  await page.locator('#save-bill-water').click();
  await page.waitForTimeout(150);
  check((await page.locator('#attribution-water').innerText()).includes('Created by A · Paid by A · Last bill editor B · Provider paid 100.00'), 'co-owner edit preserves payer and funding');
  check(await page.locator('#funding-water').count() === 1, 'funding mismatch visible');
  await page.locator('#finalize-water').click();
  check((await page.locator('#household-error').innerText()).includes('funding'), 'mismatch prevents finalization');
  await switchTo('C — resident');
  check(await page.locator('#house-amount-water').count() === 0 && await page.locator('#owner-settings').count() === 0, 'resident bill and policy controls absent');
  check(await page.locator('#attendance-water-D').count() === 0 && await page.locator('#share-water-D').count() === 0, 'other resident attendance and charges excluded');
  await input('attendance-water-C').fill('32');
  await page.locator('#save-attendance-water-C').click();
  check((await page.locator('#household-error').innerText()).includes('days'), 'over-period attendance rejected');
  await input('attendance-water-C').fill('10');
  await page.locator('#save-attendance-water-C').click();
  await page.waitForFunction(() => document.querySelector('#share-water-C')?.textContent === 'C: 11.00');
  check(await page.locator('#share-water-C').innerText() === 'C: 11.00', 'own attendance recalculates exact charge');
  await switchTo('A — primary owner');
  await page.getByText('Explicit payment correction (does not change payer)', { exact: true }).click();
  await input('funded-water').fill('110.00');
  await input('payment-reason-water').fill('Synthetic receipt correction');
  await page.locator('#correct-payment-water').click();
  await page.waitForFunction(() => !document.querySelector('#funding-water'));
  check(await page.locator('#funding-water').count() === 0, 'explicit payment correction resolves funding');
  await input('house-end-water').fill('2026-01-05');
  await page.locator('#save-bill-water').click();
  await page.waitForSelector('#calculation-error-water');
  check(await page.locator('#calculation-error-water').count() === 1 && await page.locator('#charges-water').count() === 0, 'shortened period removes invalid calculation');
  await input('house-end-water').fill('2026-01-31');
  await page.locator('#save-bill-water').click();
  await page.waitForSelector('#charges-water');
  await page.locator('#finalize-water').click();
  await page.waitForFunction(() => document.querySelector('#house-bill-water')?.textContent.includes('finalized'));
  await switchTo('C — resident');
  check(await page.locator('#attendance-water-C').count() === 0 && (await page.locator('#house-bill-water').innerText()).includes('finalized'), 'finalized attendance locked');
  await page.locator('#reset-household').click();
  await page.locator('#role-B').click();
  check(await page.locator('#role-A').count() === 0, 'primary owner cannot be revoked without transfer');
  await input('new-resident-id').fill('E'); await input('new-resident-name').fill('Person E'); await input('new-resident-room').fill('room-e');
  await page.locator('#add-resident').click();
  check((await page.locator('body').innerText()).includes('Person E · room-e · not linked'), 'unlinked resident created');
  check(await page.locator('#attendance-water-E').count() === 0, 'adding resident does not rewrite old bill roster');
  await page.locator('#reset-household').click();
  await switchTo('B — owner');
  for (const [id, value] of Object.entries({ 'new-bill-id': 'new-water', 'new-bill-amount': '20', 'new-bill-start': '2026-02-01', 'new-bill-end': '2026-02-28', 'new-bill-paid': '2026-03-01' })) await input(id).fill(value);
  await page.locator('#add-house-bill').click();
  check((await page.locator('#attribution-new-water').innerText()).includes('Created by B · Paid by B'), 'new bill belongs to actual owner payer');
  for (const width of [1280,390,320]) {
    await page.setViewportSize({ width, height: 900 });
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no horizontal overflow ${width}`);
  }
  await page.setViewportSize({width:1280,height:900});
  await page.locator('#reset-household').click();
  if (failures.length) throw new Error(JSON.stringify({ passed, failures }));
  return { passed: passed.length, checks: passed, failures };
}
