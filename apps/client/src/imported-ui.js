import { amountCents } from '../../../packages/calculation/manual-billing.js';
import { retryFields } from './invoice-ui.js';
import { currentFormInputValue } from './form-input.js';

export const importedCategories = ['electricity', 'water', 'gas', 'refuse', 'internet'];
export const categoryName = value => value ? value[0].toUpperCase() + value.slice(1) : 'Charge';
export const money = cents => Number.isSafeInteger(cents) ? (cents / 100).toFixed(2) : '—';
export const displayed = (value, display) => typeof display === 'string' ? display : Number.isFinite(value) ? value.toFixed(2) : '—';
export const parseMoney = value => { try { return amountCents(String(value)); } catch { return NaN; } };
export const invoiceName = invoice => (invoice.categories || []).map(categoryName).join(' + ');
export const clone = value => JSON.parse(JSON.stringify(value));
export function syncImportedField(draft, target, key, event, id) {
  const value = currentFormInputValue(event, id);
  if (value === String(target[key] ?? '')) return;
  draft.edited = true;
  target[key] = value;
}
export function reviewed(draft, revision) {
  draft.reviewedRevision = revision;
  delete draft.submissions;
  draft.error = '';
}
export async function saveImported(props, draft, type, fields, success) {
  draft.error = '';
  try {
    const saved = await props.runCommand(type, retryFields(draft, type, fields), draft.reviewedRevision);
    if (saved) success?.();
    return saved;
  } catch (error) {
    draft.error = error?.message || 'This change could not be saved. Your entries are retained.';
    return false;
  }
}
