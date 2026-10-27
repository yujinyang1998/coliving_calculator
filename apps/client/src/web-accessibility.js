const billingScope = '.v3-shell,.v3-dialog';
const fieldSelector = 'input,select,textarea';
const feedbackAttributes = ['aria-label', 'aria-describedby', 'aria-invalid', 'aria-required'];

export function uniButtonDisabled(button) {
  return button.hasAttribute('disabled') || !!button.closest('fieldset[disabled]');
}
export function billingFieldLabel(control) {
  const wrapper = control.closest('uni-input,uni-textarea');
  if (wrapper?.getAttribute('aria-label')) return wrapper.getAttribute('aria-label');
  const label = control.closest('uni-label,label,.field');
  // Options, error messages and shortcut buttons are not part of the name.
  return [...(label?.childNodes || [])].filter(node => node.nodeType === 3).map(node => node.textContent.trim()).filter(Boolean).join(' ');
}

// H5 uses custom elements for buttons, labels and input wrappers. Give their
// real controls the semantics that browsers do not inherit from those wrappers.
export function installWebAccessibility() {
  if (typeof document === 'undefined') return () => {};
  const managed = new WeakMap();
  const attribute = (node, name, value) => {
    if (value == null) { if (node.hasAttribute(name)) node.removeAttribute(name); }
    else if (node.getAttribute(name) !== value) node.setAttribute(name, value);
  };
  const sync = button => {
    const disabled = uniButtonDisabled(button);
    button.setAttribute('role', 'button');
    button.setAttribute('tabindex', disabled ? '-1' : '0');
    button.setAttribute('aria-disabled', String(disabled));
  };
  const syncField = control => {
    if (!control.closest(billingScope)) return;
    const wrapper = control.closest('uni-input,uni-textarea'), previous = managed.get(control) || {};
    for (const name of feedbackAttributes) {
      const value = name === 'aria-label' ? billingFieldLabel(control) || null : wrapper?.getAttribute(name) ?? null;
      const current = control.getAttribute(name);
      // DateField and PrimeVue already name their native inputs. Keep explicit
      // control attributes unless this bridge supplied the previous value.
      if (current !== null && current !== previous[name]) continue;
      attribute(control, name, value);
      previous[name] = value;
    }
    managed.set(control, previous);
  };
  const scan = node => {
    if (node.nodeType !== 1) node = node.parentElement;
    if (!node) return;
    if (node.matches('uni-button')) sync(node);
    node.querySelectorAll('uni-button').forEach(sync);
    if (node.matches(fieldSelector)) syncField(node);
    node.querySelectorAll(fieldSelector).forEach(syncField);
  };
  const observer = new MutationObserver(records => {
    for (const record of records) {
      scan(record.target);
    }
  });
  observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['disabled', ...feedbackAttributes] });
  scan(document.documentElement);
  const click = event => {
    const button = event.target.closest?.('uni-button');
    if (button && uniButtonDisabled(button)) { event.preventDefault(); event.stopImmediatePropagation(); return; }
    const label = event.target.closest?.('uni-label');
    if (label?.closest(billingScope) && !event.target.closest('input,select,textarea,button,uni-button,a,summary,[role="button"]')) {
      const control = label.querySelector(fieldSelector);
      if (control && !control.matches(':disabled')) control.focus();
    }
  };
  const keydown = event => {
    const button = event.target.closest?.('uni-button');
    if (!button || !['Enter', ' '].includes(event.key)) return;
    event.preventDefault();
    if (!event.repeat && !uniButtonDisabled(button)) button.click();
  };
  document.addEventListener('click', click, true);
  document.addEventListener('keydown', keydown);
  return () => { observer.disconnect(); document.removeEventListener('click', click, true); document.removeEventListener('keydown', keydown); };
}
