// Run this function through Playwright MCP against the local Vite server.
// A disposable synthetic context keeps user accounts, workbook data and saves untouched.
// Viewport/keyboard/text simulations verify web behavior; they do not replace
// physical iOS Safari, Android Chrome, VoiceOver or TalkBack testing.
async (page) => {
  // Import before polling a synchronous predicate; asynchronous module-loading
  // predicates did not wait for actual model/transaction completion in this harness.
  const waitForState = async (tab, predicate, argument) => {
    await tab.evaluate(async () => {
      const url = performance.getEntriesByType('resource').filter(row => /\/src\/household-preview-store\.js(?:\?|$)/.test(row.name)).at(-1)?.name;
      window.__billingQaStore = await import(url || '/src/household-preview-store.js');
    });
    return tab.waitForFunction(predicate, argument);
  };

  const context = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  await context.addInitScript(() => sessionStorage.setItem('coliving-preview-dataset', 'synthetic'));
  const p = await context.newPage(), checks = [], errors = [];
  p.on('pageerror', error => errors.push(error.message));
  const check = (ok, label) => { if (!ok) throw Error(label); checks.push(label); };
  const fits = () => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
  const read = expression => p.evaluate(async expression => {
    const url = performance.getEntriesByType('resource').filter(row => /\/src\/household-preview-store\.js(?:\?|$)/.test(row.name)).at(-1)?.name;
    return Function('s', 'return (' + expression + ')')(await import(url || '/src/household-preview-store.js'));
  }, expression);
  const go = async url => {
    await p.evaluate(url => new Promise((resolve, reject) => uni.reLaunch({ url, success: resolve, fail: reject })), url);
    await p.locator('.main-content:visible').waitFor();
  };
  const login = async id => {
    await p.locator('#login-email input').fill(id.toLowerCase() + '@example.test');
    await p.locator('#login-password input').fill('demo-only');
    await p.locator('#login-submit').click();
    await p.locator('.main-content:visible').waitFor();
  };
  const logout = async () => {
    await p.setViewportSize({ width: 1440, height: 1000 });
    await p.locator('#logout:visible').click();
    await p.locator('#login-submit').waitFor();
  };
  const rows = () => p.locator('.charge-entry:visible');
  const amount = () => rows().first().locator('[id^="charge-amount-"] input');
  const dialog = () => p.locator('[data-mobile-dialog]:visible');
  const commit = async selector => {
    const revision = await read('s.state.value.revision');
    await p.locator(selector + ':visible').click();
    await waitForState(p, revision=>{ const s=window.__billingQaStore;
      if (s.error.value) throw Error(s.error.value);
      return s.state.value.revision > revision && !s.saving.value;
    }, revision);
  };
  const fontAudit = async label => {
    const failures = await p.locator('input:visible:not([type="checkbox"]):not([type="radio"]), textarea:visible, select:visible').evaluateAll(nodes =>
      nodes.filter(node => parseFloat(getComputedStyle(node).fontSize) < 16).map(node => node.id || node.getAttribute('aria-label') || node.tagName));
    check(failures.length === 0, label + ' editable controls use at least 16px text: ' + failures.join(', '));
  };
  const focusInside = () => p.evaluate(() => !!document.activeElement?.closest('[data-mobile-dialog]'));
  try {
    await p.goto('http://127.0.0.1:5173/?dataset=synthetic');
    await p.locator('#login-submit').waitFor();
    await fontAudit('Phone login');
    const viewport = await p.locator('meta[name="viewport"]').getAttribute('content');
    check(!/user-scalable\s*=\s*no|maximum-scale\s*=\s*1(?:\D|$)/i.test(viewport), 'Viewport allows user zoom');
    await login('A');
    await go('/pages/bill-add/index');
    await amount().fill('42.50');
    await rows().first().locator('select').selectOption('4');
    await p.locator('#invoice-period-use-month').click();
    const composerIdentity = await read('s.editorDrafts.value["invoice-composer"].id');
    const baseState = await read('JSON.stringify({revision:s.state.value.revision,bills:s.state.value.bills,reimbursements:s.state.value.reimbursements})');
    check(await amount().getAttribute('inputmode') === 'decimal', 'Amount requests a decimal keyboard');
    await p.locator('#save-invoice').scrollIntoViewIfNeeded();

    for (const width of [1440, 390, 320]) {
      await p.setViewportSize({ width, height: width === 1440 ? 1000 : 844 });
      check(await fits(), 'Composer has no horizontal overflow at ' + width + 'px');
      if (width < 960) await fontAudit(width + 'px composer');
      const saveBox = await p.locator('#save-invoice').boundingBox();
      check(saveBox.width >= 44 && saveBox.height >= (width < 960 ? 48 : 44), 'Primary Save has a generous target at ' + width + 'px');
      if (width < 960) {
        const navBox = await p.locator('.bottom-nav:visible').boundingBox();
        check(saveBox.y + saveBox.height <= navBox.y + 1, 'Save remains above bottom navigation at ' + width + 'px');
        const navTargets = await p.locator('.bottom-nav:visible uni-navigator').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height));
        check(navTargets.length === 4 && navTargets.every(height => height >= 44), 'All four phone navigation targets are at least 44px at ' + width + 'px');
      }
      await p.locator('#change-invoice-defaults').click();
      await dialog().waitFor();
      check(await dialog().getAttribute('aria-modal') === 'true', 'Shared settings announce a modal at ' + width + 'px');
      check(await focusInside(), 'Shared settings receive focus at ' + width + 'px');
      if (width < 960) await fontAudit(width + 'px shared settings');
      check(await fits(), 'Shared settings fit at ' + width + 'px');
      for (let index = 0; index < 12; index++) {
        await p.keyboard.press(index % 3 === 0 ? 'Shift+Tab' : 'Tab');
        check(await focusInside(), 'Keyboard focus stays within shared settings at ' + width + 'px, step ' + index);
      }
      await p.keyboard.press('Escape');
      await dialog().waitFor({ state: 'hidden' });
      check(await p.evaluate(() => document.activeElement?.id === 'change-invoice-defaults'), 'Escape restores shared-settings trigger focus at ' + width + 'px');
      await p.locator('#invoice-period-calendar').click();
      await dialog().waitFor();
      const dayBoxes = await p.locator('.period-calendar .p-datepicker-calendar td>span').evaluateAll(nodes => nodes.map(node => {
        const r = node.getBoundingClientRect(); return { x: r.x, right: r.right, width: r.width, height: r.height };
      }));
      check(dayBoxes.length >= 28 && dayBoxes.every(r => r.width >= 44 && r.height >= 44 && r.x >= -1 && r.right <= width + 1), 'Calendar has visible 44px day targets at ' + width + 'px');
      await p.keyboard.press('Escape');
      await dialog().waitFor({ state: 'hidden' });
    }

    await p.setViewportSize({ width: 390, height: 844 });
    await p.locator('#change-invoice-defaults').click();
    await p.locator('#invoice-gst').selectOption('exclusive');
    const participantLabel = p.locator('#invoice-participants .participant-option').nth(3);
    await participantLabel.click();
    const composerRoute = p.url();
    await p.goBack();
    await dialog().waitFor({ state: 'hidden' });
    check(p.url() === composerRoute, 'Browser Back closes the sheet without leaving the composer');
    check(await amount().inputValue() === '42.50', 'Browser Back preserves entered bill amount');
    check(await p.evaluate(() => document.activeElement?.id === 'change-invoice-defaults'), 'Browser Back returns focus to its trigger');
    await p.locator('#change-invoice-defaults').click();
    check(await p.locator('#invoice-gst').inputValue() === 'exclusive' && await read('s.editorDrafts.value["invoice-composer"].participantIds.length') === 3, 'Short settings edits remain in the unsubmitted draft');
    await p.locator('#invoice-gst').selectOption('inclusive');
    await participantLabel.click();
    await dialog().getByRole('button', { name: 'Done', exact: true }).click();
    await dialog().waitFor({ state: 'hidden' });

    await p.locator('#invoice-paid').click();
    await p.getByRole('button', { name: /^Open Payment date calendar/ }).click();
    await dialog().waitFor();
    check(await p.locator('.calendar-adapter:visible').count() === 1 && await fits(), 'Payment date uses the same phone calendar surface');
    await p.goBack();
    await dialog().waitFor({ state: 'hidden' });
    check(await p.locator('#invoice-paid-on:visible').count() === 1, 'Closing the payment calendar preserves paid selection');
    await p.locator('#invoice-unpaid').click();

    await rows().first().getByRole('button', { name: /^Change details/ }).click();
    await dialog().locator('.check-option').click();
    const firstChargeId = await rows().first().getAttribute('data-charge-id');
    await p.locator('#' + firstChargeId + '-period-calendar').click();
    check(await dialog().count() === 2, 'A charge-details sheet can open its own nested service calendar');
    await p.goBack();
    await p.locator('#' + firstChargeId + '-period-dialog').waitFor({ state: 'hidden' });
    check(await dialog().count() === 1, 'Back closes only the nested calendar');
    await p.goForward();
    check(await dialog().count() === 1 && await p.locator('#' + firstChargeId + '-details:visible').count() === 1, 'Forward through a closed calendar preserves the parent sheet without reopening the calendar');
    await dialog().locator('.check-option').click();
    await dialog().getByRole('button', { name: 'Done', exact: true }).click();
    await dialog().waitFor({ state: 'hidden' });
    await p.locator('#invoice-period-calendar:visible').click();
    const beforeNavigationRoute = p.url();
    await p.evaluate(() => new Promise((resolve, reject) => uni.navigateTo({ url: '/pages/bills/index', success: resolve, fail: reject })));
    await p.locator('.invoice-composer:visible').waitFor({ state: 'hidden' });
    check(await dialog().count() === 0, 'Route navigation dismisses an open calendar and releases its modal layer');
    await p.goBack();
    await p.locator('.invoice-composer:visible').waitFor();
    check(p.url() === beforeNavigationRoute && await dialog().count() === 0 && await amount().inputValue() === '42.50', 'Browser Back returns to matching composer route and content with preserved input and no stale calendar');

    // Override the observable viewport geometry, never app state. This models
    // Safari/Chrome keyboards that shrink only the visual viewport.
    await amount().focus();
    await p.evaluate(() => {
      window.__mobileQaViewport = { height: Object.getOwnPropertyDescriptor(visualViewport, 'height'), offsetTop: Object.getOwnPropertyDescriptor(visualViewport, 'offsetTop') };
      Object.defineProperty(visualViewport, 'height', { configurable: true, get: () => 480 });
      Object.defineProperty(visualViewport, 'offsetTop', { configurable: true, get: () => 0 });
      visualViewport.dispatchEvent(new Event('resize'));
    });
    await p.waitForFunction(() => document.documentElement.dataset.phoneKeyboard === 'open');
    check(await p.locator('.bottom-nav:visible').count() === 0, 'Phone navigation hides while the simulated keyboard occupies the lower screen');
    const keyboardSave = await p.locator('#save-invoice').boundingBox(), keyboardField = await amount().boundingBox();
    check(keyboardSave.y >= 0 && keyboardSave.y + keyboardSave.height <= 481, 'Save stays inside the visible area above the simulated keyboard');
    check(keyboardField.y >= 0 && keyboardField.y + keyboardField.height <= keyboardSave.y, 'Focused amount remains visible above Save with the simulated keyboard');
    await amount().fill('43.50');
    await p.evaluate(() => {
      for (const [key, descriptor] of Object.entries(window.__mobileQaViewport)) {
        if (descriptor) Object.defineProperty(visualViewport, key, descriptor); else delete visualViewport[key];
      }
      delete window.__mobileQaViewport;
      visualViewport.dispatchEvent(new Event('resize'));
      document.activeElement?.blur();
    });
    await p.waitForFunction(() => document.documentElement.dataset.phoneKeyboard !== 'open');
    check(await p.locator('.bottom-nav:visible').count() === 1, 'Navigation returns after the keyboard closes');

    await p.setViewportSize({ width: 320, height: 844 });
    await p.evaluate(() => {
      window.__mobileQaText = Array.from(document.querySelectorAll('body *')).map(node => [node, node.style.fontSize, getComputedStyle(node).fontSize, node.style.getPropertyPriority('font-size')]);
      for (const [node, , size] of window.__mobileQaText) node.style.setProperty('font-size', (parseFloat(size) * 2) + 'px', 'important');
    });
    await p.locator('#save-invoice').scrollIntoViewIfNeeded();
    check(await fits(), 'Composer reflows without horizontal page overflow with 200% text at 320px');
    check(await amount().evaluate(node => node.clientHeight >= parseFloat(getComputedStyle(node).fontSize)), 'Enlarged editable text has enough field height without vertical clipping');
    const enlargedSave = await p.locator('#save-invoice').boundingBox(), enlargedNav = await p.locator('.bottom-nav:visible').boundingBox();
    check(enlargedSave.y + enlargedSave.height <= enlargedNav.y + 1, 'Enlarged text keeps Save above the measured navigation height');
    await p.evaluate(() => { for (const [node, original, , priority] of window.__mobileQaText) node.style.setProperty('font-size', original, priority); delete window.__mobileQaText; });
    await p.locator('#add-invoice-charge').click();
    await rows().nth(1).locator('select').selectOption('3');
    await rows().nth(1).locator('[id^="charge-amount-"] input').fill('8.50');
    await go('/pages/bills/index');
    await go('/pages/bill-add/index');
    check(await rows().count() === 2 && await amount().inputValue() === '43.50', 'Navigation preserves every unsaved invoice row');
    await p.locator('#change-invoice-defaults:visible').click();
    await p.locator('#invoice-defaults-dialog').waitFor();
    check(await dialog().count() === 1, 'Returning to a retained page opens exactly one shared-settings dialog');
    await p.keyboard.press('Escape');
    await dialog().waitFor({ state: 'hidden' });
    await p.reload();
    await p.locator('#login-submit').waitFor();
    await login('B');
    check(await p.locator('#draft-recovery:visible').count() === 0, 'Another account cannot see the original account’s recovery offer');
    await go('/pages/bill-add/index');
    check(await amount().inputValue() === '', 'Another owner starts with a separate empty composer');
    await logout();
    await login('A');
    await p.locator('#restore-draft:visible').waitFor();
    check((await p.locator('#draft-recovery').innerText()).toLowerCase().includes('draft'), 'Recovery is labelled as unsubmitted draft work');
    check(await read('JSON.stringify({revision:s.state.value.revision,bills:s.state.value.bills,reimbursements:s.state.value.reimbursements})') === baseState, 'Recoverable drafts have created no billing records or debts');
    await p.locator('#restore-draft').click();
    await go('/pages/bill-add/index');
    check(await rows().count() === 2 && await amount().inputValue() === '43.50', 'Explicit Restore recovers the original account’s invoice');
    check(await read('s.editorDrafts.value["invoice-composer"].id') === composerIdentity, 'Restoring preserves stable invoice identity for retry safety');
    await p.setViewportSize({ width: 390, height: 844 });
    await commit('#save-invoice');
    await p.locator('#invoice-detail-total:visible').waitFor();
    check((await p.locator('#invoice-detail-total').innerText()).includes('52.00'), 'Recovered invoice saves the exact combined amount once');
    const invoiceId = await read('s.state.value.invoices.at(-1).id');
    check(invoiceId === composerIdentity, 'The explicit save uses the recovered invoice identity');
    await commit('#finalize-invoice');
    check(await read('s.state.value.bills.filter(b=>s.state.value.invoices.at(-1).billIds.includes(b.id)).every(b=>b.status==="finalized")'), 'Recovered fixed charges finalize without attendance');
    check(await read('s.view.value.settlement.obligations.length') === 0, 'Unpaid finalized charges do not create reimbursement debts');
    await p.reload();
    await p.locator('#login-submit').waitFor();
    await login('A');
    await go('/pages/bill-add/index');
    check(await amount().inputValue() === '', 'A successfully saved composer is not recovered as a duplicate bill');
    check(await read('s.state.value.invoices.filter(i=>i.id==='+JSON.stringify(invoiceId)+').length') === 1, 'Refresh retains exactly one explicitly saved invoice');

    // Corrupted or unavailable recovery storage must not masquerade as a saved
    // household command. Fault injection is confined to this disposable context.
    const beforeRecoveryFault = await read('JSON.stringify(s.state.value)');
    await amount().fill('9.00');
    await p.waitForFunction(() => Object.keys(sessionStorage).some(key => key.startsWith('coliving-unsubmitted-v1:')));
    await p.addInitScript(() => {
      if (!sessionStorage.getItem('__mobileQaCorruptRecoveryOnce')) return;
      sessionStorage.removeItem('__mobileQaCorruptRecoveryOnce');
      const key = Object.keys(sessionStorage).find(key => key.startsWith('coliving-unsubmitted-v1:'));
      if (key) sessionStorage.setItem(key, '{broken');
    });
    await p.evaluate(() => sessionStorage.setItem('__mobileQaCorruptRecoveryOnce', '1'));
    await p.reload();
    await p.locator('#login-submit').waitFor();
    await login('A');
    await p.locator('#draft-recovery .draft-recovery-error').waitFor();
    check(await p.locator('#restore-draft:visible').count() === 0, 'Malformed recovery has an actionable error and cannot be restored');
    await p.locator('#discard-draft').click();
    check(await p.locator('#draft-recovery .draft-recovery-error').count() === 0, 'Discard clears only the malformed recovery copy');
    check(await read('JSON.stringify(s.state.value)') === beforeRecoveryFault, 'Malformed recovery and discard preserve saved household records');
    await go('/pages/bill-add/index');
    await p.evaluate(() => {
      window.__mobileQaSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function(key, value) {
        if (this === sessionStorage && key.startsWith('coliving-unsubmitted-v1:')) throw new DOMException('Simulated draft storage full', 'QuotaExceededError');
        return window.__mobileQaSetItem.call(this, key, value);
      };
    });
    await amount().fill('10.00');
    await p.locator('#draft-recovery .draft-recovery-error').waitFor();
    check(await amount().inputValue() === '10.00', 'Draft cache failure retains entered data in the current form');
    check(await read('JSON.stringify(s.state.value)') === beforeRecoveryFault, 'Draft cache failure never reports or commits a household save');
    await p.evaluate(() => { Storage.prototype.setItem = window.__mobileQaSetItem; delete window.__mobileQaSetItem; });
    await amount().fill('10.01');
    await p.waitForFunction(() => !document.querySelector('#draft-recovery .draft-recovery-error'));
    await logout();
    await login('A');

    // A recovered payment keeps its reviewed revision and exact target IDs.
    // Another owner changes the household in a second tab before restoration.
    await go('/pages/invoice-detail/index?invoiceId=' + invoiceId);
    await p.locator('#provider-payment-open-' + invoiceId).click();
    await p.locator('#provider-payment-reference-' + invoiceId + ' input').fill('Review recovered payment');
    const paymentBefore = await read('JSON.stringify(s.editorDrafts.value["provider-payment:'+invoiceId+'"]?.billIds)');
    const snapshotBefore = await read('JSON.stringify(s.state.value.bills.filter(b=>s.state.value.invoices.find(i=>i.id==='+JSON.stringify(invoiceId)+').billIds.includes(b.id)).map(b=>b.snapshot))');
    const other = await context.newPage();
    await other.goto('http://127.0.0.1:5173/?dataset=synthetic');
    await other.locator('#login-submit').waitFor();
    await other.locator('#login-email input').fill('b@example.test');
    await other.locator('#login-password input').fill('demo-only');
    await other.locator('#login-submit').click();
    await other.locator('.main-content:visible').waitFor();
    await other.evaluate(() => new Promise((resolve, reject) => uni.reLaunch({ url: '/pages/bill-detail/index?billId=water', success: resolve, fail: reject })));
    await other.locator('#edit-bill-water > summary:visible').click();
    await other.locator('#house-amount-water input').fill('101.00');
    await other.locator('#save-bill-water:visible').click();
    await other.locator('#edit-bill-water:not([open])').waitFor();
    await other.close();
    await p.reload();
    await p.locator('#login-submit').waitFor();
    await login('A');
    await p.locator('#restore-draft').click();
    await go('/pages/invoice-detail/index?invoiceId=' + invoiceId);
    check(await p.locator('#provider-payment-reference-' + invoiceId + ' input').inputValue() === 'Review recovered payment', 'Stale recovered provider payment preserves its typed reference');
    check(await p.locator('#provider-payment-save-' + invoiceId).getAttribute('disabled') !== null, 'Changed household revision blocks recovered payment submission');
    check(await read('JSON.stringify(s.editorDrafts.value["provider-payment:'+invoiceId+'"]?.billIds)') === paymentBefore, 'Recovery does not silently change reviewed payment targets');
    await p.locator('#review-recovered-draft').click();
    check(await p.locator('#provider-payment-save-' + invoiceId).getAttribute('disabled') !== null, 'Generic recovered-input review cannot approve a stale payment batch');
    await p.getByText('Review current unpaid charges', { exact: true }).click();
    check(await p.locator('#provider-payment-save-' + invoiceId).getAttribute('disabled') === null, 'Explicit payment review enables the current exact unpaid targets');
    await commit('#provider-payment-save-' + invoiceId);
    check(await read('JSON.stringify(s.state.value.bills.filter(b=>s.state.value.invoices.find(i=>i.id==='+JSON.stringify(invoiceId)+').billIds.includes(b.id)).map(b=>b.snapshot))') === snapshotBefore, 'Recovered provider payment preserves all finalized charge snapshots');
    check(errors.length === 0, 'No uncaught browser errors during mobile usability and recovery checks');
    return { passed: checks.length, checks, limitations: ['Chromium viewport and visualViewport simulation; no physical iPhone/Android or screen-reader claim.'] };
  } finally { await context.close(); }
}
