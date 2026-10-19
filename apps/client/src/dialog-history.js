// Keep a modal Back step separate from the router's state. Unknown/stale steps
// are cleaned when visited, so Forward and refresh never reopen an old dialog.
export const DIALOG_HISTORY_KEY = '__colivingDialog';

export function createDialogHistory(browser) {
  const entries = [];
  const known = new Map();
  let nextId = 0;
  let pendingClose;
  let previousUrl = browser.location.href;
  const cleanState = state => {
    const clean = { ...(state || {}) };
    delete clean[DIALOG_HISTORY_KEY];
    return clean;
  };
  function cleanCurrent() {
    if (browser.history.state?.[DIALOG_HISTORY_KEY]) {
      browser.history.replaceState(cleanState(browser.history.state), '', browser.location.href);
    }
  }
  // A browser refresh can leave our marker in history, but no dialog is open.
  cleanCurrent();
  function dismiss(entry, reason) {
    const index = entries.indexOf(entry);
    if (index !== -1) entries.splice(index, 1);
    entry.dismiss(reason);
  }
  function onPop(event) {
    const fromUrl = previousUrl;
    previousUrl = browser.location.href;
    if (pendingClose) {
      // A navigation can win the race with the asynchronous history.back()
      // used by Close. Preserve that destination instead of undoing it.
      if (!pendingClose.restoring && fromUrl !== pendingClose.url && browser.location.href === pendingClose.url) {
        pendingClose.url = fromUrl;
        pendingClose.restoring = true;
        event.stopImmediatePropagation?.();
        browser.history.forward();
        return;
      }
      const samePage = pendingClose.url === browser.location.href;
      const resolve = pendingClose.resolve;
      pendingClose = null;
      if (samePage) event.stopImmediatePropagation?.();
      if (browser.history.state?.[DIALOG_HISTORY_KEY] && !entries.some(entry => entry.token === browser.history.state[DIALOG_HISTORY_KEY])) cleanCurrent();
      for (const entry of entries.filter(item => item.queued)) {
        if (!samePage || entry.url !== browser.location.href) { dismiss(entry, 'navigation'); continue; }
        entry.queued = false;
        browser.history.pushState({ ...(browser.history.state || {}), [DIALOG_HISTORY_KEY]: entry.token }, '', entry.url);
      }
      resolve?.();
      return;
    }
    const token = event.state?.[DIALOG_HISTORY_KEY];
    const staleSamePage = token && !entries.some(entry => entry.token === token)
      && fromUrl === browser.location.href && known.get(token) === browser.location.href;
    if (staleSamePage) {
      cleanCurrent();
      event.stopImmediatePropagation?.();
      return;
    }
    const target = entries.findIndex(entry => entry.token === token);
    const leaving = entries.slice(target + 1);
    const samePage = fromUrl === browser.location.href && leaving.length && leaving.every(entry => entry.url === browser.location.href);
    for (const entry of leaving.reverse()) dismiss(entry, samePage ? 'back' : 'navigation');
    const stale = token && !entries.some(entry => entry.token === token);
    if (stale) cleanCurrent();
    // uni-app's router must not interpret an overlay-only Back as a route pop.
    if (samePage) event.stopImmediatePropagation?.();
  }
  function onRouteChange() {
    previousUrl = browser.location.href;
    for (const entry of [...entries].reverse()) {
      if (entry.url !== browser.location.href) dismiss(entry, 'navigation');
    }
    if (!entries.length) cleanCurrent();
  }
  // pushState/replaceState do not emit hashchange. Observe URL changes without
  // altering Vue Router's arguments/state, and undo these wrappers on disposal.
  const originalPush = browser.history.pushState, originalReplace = browser.history.replaceState;
  function observeNavigation(method) {
    return function (...args) {
      const before = browser.location.href;
      const result = method.apply(this, args);
      if (before !== browser.location.href) onRouteChange();
      return result;
    };
  }
  const observedPush = observeNavigation(originalPush), observedReplace = observeNavigation(originalReplace);
  browser.history.pushState = observedPush;
  browser.history.replaceState = observedReplace;
  browser.addEventListener('popstate', onPop, true);
  browser.addEventListener('hashchange', onRouteChange, true);
  return {
    open(dismissDialog) {
      previousUrl = browser.location.href;
      const token = `dialog-${Date.now().toString(36)}-${++nextId}`;
      const entry = { token, url: browser.location.href, dismiss: dismissDialog };
      entries.push(entry);
      known.set(token, entry.url);
      // Do not replace Vue Router's position/current/back/forward metadata.
      if (pendingClose) entry.queued = true;
      else browser.history.pushState({ ...(browser.history.state || {}), [DIALOG_HISTORY_KEY]: token }, '', entry.url);
      return {
        close() {
          const index = entries.indexOf(entry);
          if (index === -1) return;
          entries.splice(index, 1);
          if (browser.location.href === entry.url && browser.history.state?.[DIALOG_HISTORY_KEY] === token) {
            pendingClose = { ...entry, settled: new Promise(resolve => { entry.resolve = resolve; }) };
            pendingClose.resolve = entry.resolve;
            browser.history.back();
            return pendingClose.settled;
          }
          else if (!entries.length) cleanCurrent();
        },
        abandon() {
          previousUrl = browser.location.href;
          const index = entries.indexOf(entry);
          if (index !== -1) entries.splice(index, 1);
          if (browser.history.state?.[DIALOG_HISTORY_KEY] === entry.token) cleanCurrent();
        },
      };
    },
    whenSettled() { return pendingClose?.settled || Promise.resolve(); },
    dispose() {
      browser.removeEventListener('popstate', onPop, true);
      browser.removeEventListener('hashchange', onRouteChange, true);
      if (browser.history.pushState === observedPush) browser.history.pushState = originalPush;
      if (browser.history.replaceState === observedReplace) browser.history.replaceState = originalReplace;
      entries.length = 0;
      pendingClose?.resolve?.();
      pendingClose = null;
      cleanCurrent();
    },
  };
}

let browserHistory;
export function dialogHistory() {
  if (typeof window === 'undefined') return null;
  return browserHistory ||= createDialogHistory(window);
}
if (import.meta.hot) import.meta.hot.dispose(() => { browserHistory?.dispose(); browserHistory = null; });
