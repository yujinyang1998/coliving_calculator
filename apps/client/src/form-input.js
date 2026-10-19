import { currentDateInputValue } from './date-field-state.js';

// uni-app may emit the final model update after a quick click on Save. Flush
// the visible text on blur so validation and command creation see that input.
export function currentFormInputValue(event, id, document = globalThis.document) {
  const direct = [event?.target, event?.currentTarget].find(element => element?.matches?.('input,textarea'));
  // Retained uni-app routes can contain the same field ID on a hidden page.
  const selector = '[id="' + id.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"]';
  const element = direct || [...(document?.querySelectorAll(selector) || [])].find(element => element.getClientRects().length)
    || document?.getElementById(id);
  const control = element?.matches?.('input,textarea') ? element : element?.querySelector?.('input,textarea');
  return currentDateInputValue(event, control);
}
