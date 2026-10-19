const layers = [];
const originalInert = new Map();
let scrollState;
let observer;

function applyInert() {
  const top = layers.at(-1)?.element;
  if (!top) return;
  for (const child of document.body.children) {
    if (!originalInert.has(child)) originalInert.set(child, child.inert);
    child.inert = !child.contains(top);
  }
}

export function registerDialogLayer(element) {
  if (!layers.length) {
    const html = document.documentElement, body = document.body;
    scrollState = { x: window.scrollX, y: window.scrollY, htmlOverflow: html.style.overflow,
      bodyOverflow: body.style.overflow, position: body.style.position, top: body.style.top, width: body.style.width };
    html.style.overflow = 'hidden';
    body.style.overflow = 'hidden';
    body.style.position = 'fixed';
    body.style.top = `-${scrollState.y}px`;
    body.style.width = '100%';
    html.classList.add('mobile-dialog-open');
    observer = new MutationObserver(applyInert);
    observer.observe(body, { childList: true });
  }
  const layer = { element };
  layers.push(layer);
  applyInert();
  return {
    isTop: () => layers.at(-1) === layer,
    release() {
      const index = layers.indexOf(layer);
      if (index === -1) return;
      layers.splice(index, 1);
      if (layers.length) { applyInert(); return; }
      observer?.disconnect();
      observer = null;
      for (const [node, inert] of originalInert) node.inert = inert;
      originalInert.clear();
      const html = document.documentElement, body = document.body;
      html.classList.remove('mobile-dialog-open');
      html.style.overflow = scrollState.htmlOverflow;
      body.style.overflow = scrollState.bodyOverflow;
      body.style.position = scrollState.position;
      body.style.top = scrollState.top;
      body.style.width = scrollState.width;
      window.scrollTo(scrollState.x, scrollState.y);
      scrollState = null;
    },
  };
}

export function dialogFocusTargets(element) {
  return [...element.querySelectorAll('button,input,select,textarea,a[href],[tabindex]')]
    .filter(node => !node.disabled && node.getAttribute('aria-disabled') !== 'true'
      && node.tabIndex >= 0 && !node.closest('[inert]') && node.getClientRects().length);
}
