export { todayInSingapore } from './singapore-date.js';
export const localId = prefix => `${prefix}-${globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + Math.random().toString(36).slice(2)}`;
export const categoryLabel = category => category ? category[0].toUpperCase() + category.slice(1) : 'Charge';
// An unchanged retry retains its identity, while an edited request is a new action.
export function retryFields(draft, type, fields) {
  draft.submissions ||= {};
  const signature = JSON.stringify(fields), saved = draft.submissions[type];
  if (!saved || saved.signature !== signature) draft.submissions[type] = { signature, id: localId('command') };
  return { ...fields, commandId: draft.submissions[type].id };
}
export function focusField(id) {
  const container = globalThis.document?.getElementById(id);
  const element = container?.matches('input,select,button,[tabindex]') ? container : container?.querySelector('input[aria-invalid="true"],select[aria-invalid="true"]') || container?.querySelector('input,select') || container?.querySelector('button,[tabindex]');
  container?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  element?.focus?.();
}
