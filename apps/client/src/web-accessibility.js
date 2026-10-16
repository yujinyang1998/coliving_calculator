// uni-app's H5 buttons render as custom elements. Supply the native button
// semantics and keyboard activation that those elements do not provide.
export function installWebAccessibility() {
  if (typeof document === 'undefined') return () => {};
  const sync = button => {
    const disabled = button.hasAttribute('disabled');
    button.setAttribute('role', 'button');
    button.setAttribute('tabindex', disabled ? '-1' : '0');
    button.setAttribute('aria-disabled', String(disabled));
  };
  const scan = node => {
    if (node.nodeType !== 1) return;
    if (node.matches('uni-button')) sync(node);
    node.querySelectorAll('uni-button').forEach(sync);
  };
  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'attributes') sync(record.target);
      else record.addedNodes.forEach(scan);
    }
  });
  observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled'] });
  scan(document.documentElement);
  const keydown = event => {
    const button = event.target.closest?.('uni-button');
    if (!button || !['Enter', ' '].includes(event.key)) return;
    event.preventDefault();
    if (!event.repeat && !button.hasAttribute('disabled')) button.click();
  };
  document.addEventListener('keydown', keydown);
  return () => { observer.disconnect(); document.removeEventListener('keydown', keydown); };
}
