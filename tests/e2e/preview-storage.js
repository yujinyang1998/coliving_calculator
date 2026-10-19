// Run through Playwright MCP against the local dev server. Uses a fresh context
// and randomly named database; never clears an existing user database.
async (page) => {
  const context = await page.context().browser().newContext();
  await context.addInitScript(() => sessionStorage.setItem('coliving-preview-dataset', 'synthetic'));
  try {
    const browserPage = await context.newPage();
    await browserPage.goto('http://127.0.0.1:5173/?dataset=synthetic');
    return await browserPage.evaluate(async () => {
      const { createPreviewRepository } = await import('/src/preview-repository.js');
      const databaseName = 'qa-repository-' + crypto.randomUUID();
      const a = createPreviewRepository({ databaseName }), b = createPreviewRepository({ databaseName });
      const checks = [], assert = (ok, label) => { if (!ok) throw Error(label); checks.push(label); };
      try {
        const initial = await a.load(); await b.load();
        const command = { householdId: initial.id, expectedRevision: initial.revision, commandId: 'qa-edit-one', type: 'editBill', billId: 'water', patch: { amount: '101.00' } };
        const next = await a.commit('A', command);
        assert(next.revision === initial.revision + 1, 'atomic saved revision');
        assert((await a.commit('A', command)).revision === next.revision, 'retry is idempotent');
        let conflict = false;
        try { await b.commit('B', { ...command, commandId: 'qa-edit-two', patch: { amount: '102.00' } }); } catch (e) { conflict = /Conflict/.test(e.message); }
        assert(conflict, 'stale writer rejected');
        const reloaded = await b.load();
        assert(reloaded.bills[0].amount === '101.00', 'saved changes reload');
        const competing = await Promise.allSettled([
          a.commit('A', { ...command, expectedRevision: reloaded.revision, commandId: 'qa-compete-a', patch: { amount: '103.00' } }),
          b.commit('B', { ...command, expectedRevision: reloaded.revision, commandId: 'qa-compete-b', patch: { amount: '104.00' } }),
        ]);
        assert(competing.filter(r => r.status === 'fulfilled').length === 1, 'concurrent writes serialize without lost updates');
        const current = await a.load();
        const originalPut = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function () { throw new DOMException('Simulated quota exhaustion', 'QuotaExceededError'); };
        let saveFailed = false;
        try { await a.commit('A', { ...command, commandId: 'qa-quota', expectedRevision: current.revision, patch: { amount: '999.00' } }); } catch { saveFailed = true; }
        finally { IDBObjectStore.prototype.put = originalPut; }
        assert(saveFailed, 'storage failure rejects save');
        assert((await a.load()).revision === current.revision, 'failed transaction keeps previous saved state');
        const bill = (id, category) => ({ id, category, amount: '10.00', taxBasis: 'inclusive', start: '2026-01-01', end: '2026-01-31', participantIds: ['A', 'B', 'C', 'D'] });
        const invoiceCommand = { householdId: current.id, expectedRevision: current.revision, commandId: 'qa-create-batch', type: 'createInvoice',
          invoice: { id: 'qa-invoice', billingMonth: '2026-01', bills: [bill('qa-internet', 'internet'), bill('qa-refuse', 'refuse')], paid: true, paidOn: '2026-02-01',
            entryPreset: { id: 'qa-preset', rows: [{ id: 'qa-net-row', billId: 'qa-internet', fixedAmount: true }, { id: 'qa-refuse-row', billId: 'qa-refuse', fixedAmount: false }] } } };
        IDBObjectStore.prototype.put = function () { throw new DOMException('Simulated batch storage failure', 'QuotaExceededError'); };
        let batchFailure = false;
        try { await a.commit('A', invoiceCommand); } catch { batchFailure = true; }
        finally { IDBObjectStore.prototype.put = originalPut; }
        assert(batchFailure, 'invoice storage failure rejects the whole batch');
        assert(JSON.stringify(await a.load()) === JSON.stringify(current), 'failed invoice saves no child, payment, entry preset, audit or command receipt');
        const invoiceState = await a.commit('A', invoiceCommand);
        assert(invoiceState.bills.length === current.bills.length + 2 && invoiceState.billPayments.length === current.billPayments.length + 2, 'retried invoice saves all charges and provider records atomically');
        assert(invoiceState.entryPresets.length === current.entryPresets.length + 1 && invoiceState.invoices.at(-1).entryPresetId === 'qa-preset'
          && invoiceState.entryPresets.at(-1).rows[0].fixedAmount === true, 'retry saves the invoice and its explicit repeat settings in one transaction');
        assert(JSON.stringify(await b.load()) === JSON.stringify(invoiceState), 'second repository sees complete invoice batch');
        assert(JSON.stringify(await a.commit('A', invoiceCommand)) === JSON.stringify(invoiceState), 'repeated invoice submission creates no duplicate charge or provider payment');
        const invalidFinalize = { householdId: current.id, expectedRevision: invoiceState.revision, commandId: 'qa-invalid-finalization', type: 'finalizeBills', billIds: ['qa-internet', 'water'] };
        let invalidBatch = false;
        try { await a.commit('A', invalidFinalize); } catch { invalidBatch = true; }
        assert(invalidBatch && JSON.stringify(await a.load()) === JSON.stringify(invoiceState), 'invalid second target rolls back first snapshot and audit');
        const finalCommand = { ...invalidFinalize, commandId: 'qa-finalize-batch', billIds: ['qa-internet', 'qa-refuse'] };
        IDBObjectStore.prototype.put = function () { throw new DOMException('Simulated snapshot storage failure', 'QuotaExceededError'); };
        let finalFailure = false;
        try { await a.commit('A', finalCommand); } catch { finalFailure = true; }
        finally { IDBObjectStore.prototype.put = originalPut; }
        assert(finalFailure && JSON.stringify(await a.load()) === JSON.stringify(invoiceState), 'failed finalization stores no partial snapshot');
        const finalized = await a.commit('A', finalCommand);
        assert(finalized.bills.filter(row => row.status === 'finalized').length === 2 && finalized.revision === invoiceState.revision + 1, 'finalization retry commits all selected snapshots once');
        assert(JSON.stringify(await a.commit('A', finalCommand)) === JSON.stringify(finalized), 'repeated finalization keeps immutable snapshots and revision');
        let staleBatch = false;
        try { await b.commit('B', { ...invoiceCommand, commandId: 'qa-stale-batch', expectedRevision: invoiceState.revision, invoice: { ...invoiceCommand.invoice, id: 'qa-other', bills: [bill('qa-third', 'internet')] } }); } catch (error) { staleBatch = /Conflict/.test(error.message); }
        assert(staleBatch && JSON.stringify(await a.load()) === JSON.stringify(finalized), 'stale batch cannot overwrite committed snapshots');
        await b.load();
        const reset = await a.reset(finalized.revision);
        let resetConflict = false;
        try { await b.commit('B', { ...command, commandId: 'qa-after-reset', expectedRevision: reset.revision }); } catch (e) { resetConflict = /Conflict/.test(e.message); }
        assert(resetConflict, 'reset rejects stale generation even with matching revision');
        assert(reset.revision > finalized.revision, 'reset revision advances');
        // A separate disposable database holds actual schema-v2 shape. Upgrading
        // through IndexedDB must preserve manual snapshots, funding and retries.
        const migrationName = 'qa-migration-' + crypto.randomUUID();
        let migration = createPreviewRepository({ databaseName: migrationName });
        const openRaw = () => new Promise((resolve, reject) => { const request = indexedDB.open(migrationName, 1); request.onsuccess = () => resolve(request.result); request.onerror = reject; });
        try {
          let old = await migration.load();
          old = await migration.commit('A', { householdId: old.id, expectedRevision: old.revision, commandId: 'old-finalize', type: 'finalize', billId: 'water' });
          old = await migration.commit('C', { householdId: old.id, expectedRevision: old.revision, commandId: 'old-transfer', type: 'submitReimbursement', id: 'old-transfer-row', toId: 'A', paidOn: '2026-02-03', allocations: [{ billId: 'water', amountCents: 500 }] });
          old = await migration.commit('A', { householdId: old.id, expectedRevision: old.revision, commandId: 'old-receipt', type: 'confirmReimbursement', reimbursementId: 'old-transfer-row' });
          await migration.close();
          const schemaTwo = structuredClone(old); schemaTwo.schemaVersion = 2; delete schemaTwo.invoices; delete schemaTwo.entryPresets; for (const field of ['importedPeriods','importedClaims','importedProviderPayments','historicalReconciliations','importedSourceFingerprint']) delete schemaTwo[field];
          const rawDb = await openRaw(); let generation;
          await new Promise((resolve, reject) => {
            const tx = rawDb.transaction('households', 'readwrite'), store = tx.objectStore('households'), request = store.get('current');
            request.onsuccess = () => { generation = request.result.generation; store.put({ ...request.result, state: schemaTwo }, 'current'); };
            tx.oncomplete = resolve; tx.onabort = reject;
          });
          rawDb.close();
          migration = createPreviewRepository({ databaseName: migrationName });
          const upgraded = await migration.load();
          const expected = { ...schemaTwo, schemaVersion: 5, invoices: [], entryPresets: [], importedPeriods: [], importedClaims: [], importedProviderPayments: [], historicalReconciliations: [], importedSourceFingerprint: '' };
          assert(JSON.stringify(upgraded) === JSON.stringify(expected), 'IndexedDB schema-v2 upgrade preserves manual counts, snapshot, funding, transfer history and command receipts');
          assert(upgraded.revision === schemaTwo.revision, 'schema upgrade does not impersonate a user action or advance revision');
          assert(upgraded.bills[0].attendanceMode === 'manual' && Object.keys(upgraded.bills[0].attendanceEntries).length === 0, 'migration invents no attendance dates or invoice groups');
          const persistedDb = await openRaw();
          const envelope = await new Promise((resolve, reject) => { const request = persistedDb.transaction('households').objectStore('households').get('current'); request.onsuccess = () => resolve(request.result); request.onerror = reject; });
          persistedDb.close();
          assert(envelope.state.schemaVersion === 5 && envelope.generation === generation, 'upgraded schema persists with the existing dataset generation');
          const retry = await migration.commit('A', { householdId: old.id, expectedRevision: 0, commandId: 'old-finalize', type: 'finalize', billId: 'water' });
          assert(JSON.stringify(retry) === JSON.stringify(upgraded), 'pre-upgrade command receipt remains retry-safe after migration');
          await migration.close(); migration = createPreviewRepository({ databaseName: migrationName });
          assert(JSON.stringify(await migration.load()) === JSON.stringify(upgraded), 'migrated household survives closing and reopening IndexedDB');
        } finally {
          await migration.close();
          await new Promise((resolve, reject) => { const request = indexedDB.deleteDatabase(migrationName); request.onsuccess = resolve; request.onerror = reject; });
        }
        return checks;
      } finally {
        await a.close(); await b.close();
        await new Promise((resolve, reject) => { const request = indexedDB.deleteDatabase(databaseName); request.onsuccess = resolve; request.onerror = reject; });
      }
    });
  } finally { await context.close(); }
}
