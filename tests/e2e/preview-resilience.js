// Run with Playwright MCP against the local dev server. All UI mutations and
// fault injection occur in this fresh, disposable browser context.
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

  const context = await page.context().browser().newContext({ viewport: { width: 1440, height: 1000 } });
  await context.addInitScript(() => sessionStorage.setItem('coliving-preview-dataset', 'synthetic'));
  const p = await context.newPage(), q = await context.newPage(), checks = [], errors = [];
  for (const tab of [p, q]) tab.on('pageerror', error => errors.push(error.message));
  const check = (ok, message) => { if (!ok) throw Error(message); checks.push(message); };
  const read = (tab, expression) => tab.evaluate(async expression => {
    const url = performance.getEntriesByType('resource').filter(r => /\/src\/household-preview-store\.js(?:\?|$)/.test(r.name)).at(-1)?.name;
    const store = await import(url || '/src/household-preview-store.js');
    return Function('s', 'return (' + expression + ')')(store);
  }, expression);
  const settled = (tab, revision) => waitForState(tab, revision=>{ const s=window.__billingQaStore;
    return !s.saving.value && (revision === undefined || s.state.value.revision > revision);
  }, revision);
  const login = async (tab, id) => {
    await tab.locator('#login-email input').fill(id.toLowerCase() + '@example.test');
    await tab.locator('#login-password input').fill('demo-only');
    await tab.locator('#login-submit').click();
    await tab.locator('.main-content:visible').waitFor();
  };
  const go = async (tab, url) => {
    await tab.evaluate(url => new Promise((resolve, reject) => uni.reLaunch({ url, success: resolve, fail: reject })), url);
    await tab.locator('.main-content:visible').waitFor();
  };
  const amount = tab => tab.locator('#house-amount-water:visible input');
  const saved = tab => tab.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('coliving-monthly-preview', 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result, tx = db.transaction('households', 'readonly'), request = tx.objectStore('households').get('current');
      request.onsuccess = () => resolve(request.result.state);
      request.onerror = () => reject(request.error);
      tx.oncomplete = () => db.close();
    };
  }));
  try {
    await p.goto('http://127.0.0.1:5173/?dataset=synthetic'); await login(p, 'A');
    await q.goto('http://127.0.0.1:5173/?dataset=synthetic'); await login(q, 'B');
    for (const tab of [p, q]) { await go(tab, '/pages/bill-detail/index?billId=water'); await tab.locator('#edit-bill-water > summary:visible').click(); }
    await amount(p).fill('120.00'); await amount(q).fill('110.00');
    let revision = await read(q, 's.state.value.revision');
    await q.locator('#save-bill-water:visible').click(); await settled(q, revision);
    await p.locator('#save-bill-water:visible').click();
    await p.locator('#household-error:visible').filter({ hasText: 'Conflict' }).waitFor();
    check(await p.locator('#edit-bill-water .action-feedback .error:visible').count() === 1, 'conflict is shown beside the bill save action');
    check(await amount(p).inputValue() === '120.00', 'stale-save error retains dirty bill form');
    check((await saved(p)).bills[0].amount === '110.00', 'stale UI save leaves other tab’s committed amount intact');
    await p.locator('#household-error').getByText('Reload saved changes and review drafts', { exact: true }).click();
    await p.getByText('Saved data reloaded. Your unsaved edits are kept; review them before saving.', { exact: true }).first().waitFor();
    check(await amount(p).inputValue() === '120.00', 'reload preserves unsaved form values');
    check(!!(await read(p, 's.drafts.value.water.reviewMessage')), 'changed saved bill flags retained edits for review');
    check(await read(p, 's.drafts.value.water.revision===s.state.value.revision'), 'reloaded draft uses current saved revision');
    revision = await read(p, 's.state.value.revision');
    await p.locator('#save-bill-water:visible').click(); await settled(p, revision);
    check((await saved(p)).bills[0].amount === '120.00', 'reviewed draft can save after reload');

    await p.locator('#edit-bill-water > summary:visible').click(); await amount(p).fill('130.00');
    revision = await read(p, 's.state.value.revision');
    await p.evaluate(() => {
      window.__qaOriginalPut = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        if (this.name === 'households') throw new DOMException('Simulated quota exhaustion', 'QuotaExceededError');
        return window.__qaOriginalPut.apply(this, args);
      };
    });
    await p.locator('#save-bill-water:visible').click();
    await p.locator('#household-error:visible').filter({ hasText: 'Simulated quota exhaustion' }).waitFor();
    await settled(p);
    check(await amount(p).inputValue() === '130.00', 'storage failure retains dirty form');
    check(await read(p, 's.state.value.revision') === revision && await read(p, 's.state.value.bills[0].amount') === '120.00', 'storage failure does not adopt unsaved state');
    check((await saved(q)).bills[0].amount === '120.00', 'storage failure leaves persisted amount intact');
    check(await read(p, 's.notice.value') === '', 'failed save does not announce success');
    check(await p.locator('#edit-bill-water .action-feedback .error:visible').count() === 1, 'storage failure is shown beside the bill save action');
    await p.evaluate(() => { IDBObjectStore.prototype.put = window.__qaOriginalPut; delete window.__qaOriginalPut; });
    await p.locator('#save-bill-water:visible').click(); await settled(p, revision);
    check((await saved(p)).bills[0].amount === '130.00', 'retained draft saves after storage recovers');

    // Hold only the completion callback, after IndexedDB commits. This exercises
    // the UI race without delaying/invalidating the actual transaction itself.
    await p.locator('#edit-bill-water > summary:visible').click(); await amount(p).fill('135.00');
    await p.evaluate(() => {
      window.__qaOriginalPut = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        if (this.name === 'households') {
          const tx = this.transaction, done = tx.oncomplete;
          tx.oncomplete = event => { window.__qaReleaseSave = () => done.call(tx, event); };
          IDBObjectStore.prototype.put = window.__qaOriginalPut;
        }
        return window.__qaOriginalPut.apply(this, args);
      };
    });
    await p.locator('#save-bill-water:visible').click();
    await p.waitForFunction(() => typeof window.__qaReleaseSave === 'function');
    await p.locator('#logout:visible').click();
    await p.locator('#login-email input').fill('c@example.test');
    await p.locator('#login-password input').fill('demo-only');
    await p.locator('#login-submit').click();
    await p.locator('#login-error:visible').waitFor();
    check(await read(p, 's.actor.value') === null, 'new login is blocked while previous save is pending');
    await p.evaluate(() => { window.__qaReleaseSave(); delete window.__qaReleaseSave; delete window.__qaOriginalPut; });
    await settled(p);
    check(await read(p, 's.actor.value') === null && await p.locator('#login-submit:visible').count() === 1, 'old save completion does not navigate after logout');
    check(await read(p, 's.notice.value') === '', 'old session save does not display a stale success notice');
    await login(p, 'C');
    check(await read(p, 's.actor.value') === 'C', 'resident can log in after pending save settles');
    await go(p, '/pages/bill-detail/index?billId=water');
    check(await p.locator('#house-amount-water:visible').count() === 0, 'new resident session cannot edit owner bill form');
    check((await saved(p)).bills[0].amount === '135.00', 'authorized pending save remains durable after logout');

    await p.reload(); await p.locator('#login-submit:visible').waitFor();
    check(await read(p, 's.actor.value') === null, 'page refresh clears actor session');
    await login(p, 'A'); await go(p, '/pages/bill-detail/index?billId=water'); await p.locator('#edit-bill-water > summary:visible').click();
    check(await amount(p).inputValue() === '135.00', 'saved data survives refresh and another login');
    revision = await read(p, 's.state.value.revision');
    await go(p, '/pages/account/index');
    await p.locator('#reset-household:visible').click();
    await p.getByText('Reset records', { exact: true }).click();
    await p.locator('#login-submit:visible').waitFor();
    const reset = await saved(p);
    check(reset.revision > revision && reset.bills[0].amount === '100.00', 'confirmed reset restores sample data with advanced revision');
    check(await read(p, 's.actor.value') === null, 'confirmed reset signs out');
    await q.locator('#edit-bill-water > summary:visible').click(); await amount(q).fill('140.00');
    await q.locator('#save-bill-water:visible').click();
    await q.locator('#household-error:visible').filter({ hasText: 'reset or replaced' }).waitFor();
    check(await amount(q).inputValue() === '140.00', 'stale tab after reset retains draft and shows conflict');
    check((await saved(q)).bills[0].amount === '100.00', 'stale tab cannot overwrite reset data');
    check(errors.length === 0, 'no browser page errors during resilience scenarios');
    return checks;
  } catch(error){throw Error(error.message+'\nLast checks: '+checks.slice(-4).join('; ')+'\nURLs: '+p.url()+' | '+q.url()+'\nLogin errors: '+await p.locator('#login-error').allTextContents()+' | '+await q.locator('#login-error').allTextContents());} finally { await context.close(); }
}
