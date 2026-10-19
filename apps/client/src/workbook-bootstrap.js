import { execute } from '../../../packages/application/household.js';
import { workbookImportPayload } from '../../../packages/application/imported-history.js';
import { WorkbookSourceError } from './workbook-dataset-loader.js';

/** Runs inside the repository's single hydration/import transaction. */
export function prepareWorkbookState(state, dataset) {
  if (!dataset) {
    if (state.importedPeriods?.length) return state;
    throw new WorkbookSourceError('Restore the verified private workbook extracts, then retry to populate this household.');
  }
  const source = workbookImportPayload(dataset);
  if (state.importedSourceFingerprint === source.fingerprint) return state;
  return execute(state, state.primaryOwnerId, {
    type: 'importWorkbook', householdId: state.id, expectedRevision: state.revision,
    commandId: `import-${source.fingerprint.slice(0, 32)}-${state.revision}`, source,
  });
}

// Reconstruct only local sign-in choices from saved current identities. Former
// residents remain historical parties, never current accounts or defaults.
export function savedWorkbookAccounts(state) {
  return state.residents.filter(person => person.accountId && state.members.some(member => member.id === person.accountId && member.active))
    .map(person => ({ id: person.accountId, name: person.name,
      email: `${person.name.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]/g, '') || person.id}@example.test`,
      role: person.accountId === state.primaryOwnerId ? 'primary owner' : state.members.find(member => member.id === person.accountId).role,
    }));
}

export function readBillingSelection(storage, dataset) {
  try {
    const value = JSON.parse(storage?.getItem(`coliving-billing-selection:${dataset}`) || 'null');
    if (!value || !['history', 'new'].includes(value.mode)) return null;
    return { mode: value.mode, periodId: /^history-\d+$/.test(value.periodId) ? value.periodId : '',
      month: /^(19|20|21)\d{2}-(0[1-9]|1[0-2])$/.test(value.month) ? value.month : '' };
  } catch { return null; }
}

export function saveBillingSelection(storage, dataset, value) {
  try { storage?.setItem(`coliving-billing-selection:${dataset}`, JSON.stringify(value)); } catch { /* Optional navigation preference. */ }
}
