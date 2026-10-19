// VisualViewport describes the part of the page above a phone keyboard. Keep
// this adapter independent of browser brands and of billing/persistence state.
export function phoneViewport({ width, layoutHeight, height, offsetTop = 0, scale = 1, editing = false }) {
  const visibleHeight = Math.max(0, Number.isFinite(height) ? height : layoutHeight);
  const top = Math.max(0, Number.isFinite(offsetTop) ? offsetTop : 0);
  const inset = Math.max(0, layoutHeight - visibleHeight - top);
  const keyboard = width <= 959 && editing && Math.abs(scale - 1) < 0.05
    && inset > Math.max(120, layoutHeight * 0.18);
  return { keyboard, inset: keyboard ? inset : 0, height: visibleHeight, top };
}

export function installPhoneViewport(win = globalThis.window, doc = globalThis.document) {
  if (!win || !doc) return () => {};
  const root = doc.documentElement, viewport = win.visualViewport;
  let frame = 0, lastEditing = false, nav, observer, mutation;
  const editable = element => !!element && !element.disabled && !element.readOnly
    && (element.matches?.('textarea,input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="range"])') || element.isContentEditable);
  function measureNavigation() {
    const next = [...doc.querySelectorAll('.bottom-nav')].find(element => element.getBoundingClientRect().height > 0);
    if (next && next !== nav) { observer?.disconnect(); nav = next; observer?.observe(nav); }
    const height = nav?.getBoundingClientRect().height;
    if (height > 0) root.style.setProperty('--phone-nav-height', `${Math.ceil(height)}px`);
  }
  function update() {
    frame = 0;
    const active = doc.activeElement, editing = editable(active);
    lastEditing ||= editing;
    const value = phoneViewport({ width: root.clientWidth, layoutHeight: root.clientHeight || win.innerHeight,
      height: viewport?.height ?? win.innerHeight, offsetTop: viewport?.offsetTop ?? 0,
      scale: viewport?.scale ?? 1, editing: editing || lastEditing });
    root.dataset.phoneKeyboard = value.keyboard ? 'open' : 'closed';
    root.style.setProperty('--phone-keyboard-inset', `${Math.round(value.inset)}px`);
    root.style.setProperty('--phone-visible-height', `${Math.round(value.height)}px`);
    root.style.setProperty('--phone-visible-top', `${Math.round(value.top)}px`);
    measureNavigation();
    if (!value.keyboard) { lastEditing = editing; return; }
    if (!editing) return;
    const rect = active.getBoundingClientRect(), dialog = active.closest('[role="dialog"]');
    const save = !dialog && [...doc.querySelectorAll('.composer-save')].find(element => element.getBoundingClientRect().height > 0);
    const content = dialog?.querySelector('.mobile-dialog-content')?.getBoundingClientRect();
    const bottom = Math.min(value.top + value.height - (save?.getBoundingClientRect().height || 0) - 20, content ? content.bottom - 12 : Infinity);
    const top = Math.max(value.top + 12, content ? content.top + 12 : 0);
    const delta = rect.bottom > bottom ? rect.bottom - bottom : rect.top < top ? rect.top - top : 0;
    if (Math.abs(delta) > 1) {
      // Centering in the layout viewport can leave the field behind the keyboard.
      // Move by the actual visual overlap, using the dialog's own scroller first.
      let scroller = active.parentElement;
      while (scroller && scroller !== doc.body && scroller !== root) {
        if (/(auto|scroll)/.test(win.getComputedStyle(scroller).overflowY) && scroller.scrollHeight > scroller.clientHeight) break;
        scroller = scroller.parentElement;
      }
      if (scroller && scroller !== doc.body && scroller !== root) scroller.scrollBy({ top: delta, behavior: 'auto' });
      else if (!dialog) win.scrollBy({ top: delta, behavior: 'auto' });
    }
  }
  function schedule() { if (!frame) frame = win.requestAnimationFrame(update); }
  if (win.ResizeObserver) observer = new win.ResizeObserver(schedule);
  if (win.MutationObserver) { mutation = new win.MutationObserver(schedule); mutation.observe(doc.body, { childList: true, subtree: true }); }
  viewport?.addEventListener('resize', schedule);
  viewport?.addEventListener('scroll', schedule);
  win.addEventListener('resize', schedule);
  win.addEventListener('orientationchange', schedule);
  doc.addEventListener('focusin', schedule);
  doc.addEventListener('focusout', schedule);
  schedule();
  return () => {
    if (frame) win.cancelAnimationFrame(frame);
    observer?.disconnect(); mutation?.disconnect();
    viewport?.removeEventListener('resize', schedule); viewport?.removeEventListener('scroll', schedule);
    win.removeEventListener('resize', schedule); win.removeEventListener('orientationchange', schedule);
    doc.removeEventListener('focusin', schedule); doc.removeEventListener('focusout', schedule);
    delete root.dataset.phoneKeyboard;
    for (const name of ['--phone-keyboard-inset','--phone-visible-height','--phone-visible-top','--phone-nav-height']) root.style.removeProperty(name);
  };
}
