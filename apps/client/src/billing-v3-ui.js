import { defineAsyncComponent, shallowReactive } from 'vue';

// Keep only local component imports here. The pinned uni compiler cannot emit
// browser-resolvable dynamic imports for bare Firebase/PrimeVue packages.
const loaders = {
  calendar: () => import('./CalendarAdapter.vue'),
  date: () => import('./DateField.vue'),
  month: () => import('./MonthField.vue'),
  service: () => import('./ServicePeriodField.vue'),
};

export function createBillingUi({ imports = loaders, idle = globalThis.requestIdleCallback,
  cancelIdle = globalThis.cancelIdleCallback, delay = setTimeout, cancelDelay = clearTimeout, document = globalThis.document } = {}) {
  const pending = new Map(), resolved = new Map(), retries = new Map();
  let warmup;
  // Vite 5 keeps failed CSS URLs in its preload cache. A second import may then
  // resolve without its stylesheet, so a real page reload is the safe recovery.
  const styleFailed = () => !!document?.querySelector('link[rel="stylesheet"][data-billing-style-error="true"]');
  const styleError = event => {
    const node = event.target;
    if (node?.tagName === 'LINK' && node.rel === 'stylesheet') node.setAttribute('data-billing-style-error', 'true');
  };
  document?.addEventListener('error', styleError, true);
  function load(name) {
    if (!imports[name]) return Promise.reject(new Error('Unknown billing control.'));
    if (styleFailed()) return Promise.reject(new Error('A controls stylesheet could not load. Reload controls to retry safely.'));
    if (resolved.has(name)) return Promise.resolve(resolved.get(name));
    if (!pending.has(name)) {
      const promise = Promise.resolve().then(imports[name]).then(module => {
        if (styleFailed()) throw new Error('A controls stylesheet could not load. Reload controls to retry safely.');
        const component = module.default || module;
        resolved.set(name, component);
        // Required controls render synchronously after ensure() resolves. This
        // avoids declaring readiness one Vue async-wrapper microtask too soon.
        components[name] = component;
        return component;
      }).catch(error => { if (pending.get(name) === promise) pending.delete(name); throw error; });
      pending.set(name, promise);
    }
    return pending.get(name);
  }
  const components = shallowReactive(Object.fromEntries(Object.keys(imports).map(name => [name, defineAsyncComponent({
    loader: () => load(name),
    // Keep the pending component intact until the visible page retry is used.
    // Calling retry resets Vue's own loader promise as well as our failed import.
    onError(_error, retry) { retries.set(name, retry); },
  })])));
  function cancelWarmup() {
    if (!warmup) return;
    if (warmup.kind === 'idle') cancelIdle?.(warmup.id); else cancelDelay(warmup.id);
    warmup = undefined;
  }
  return {
    components,
    isReady: names => (!names.length || !styleFailed()) && names.every(name => resolved.has(name)),
    async ensure(names) {
      cancelWarmup();
      await Promise.all([...new Set(names)].map(name => load(name)));
    },
    async retry(names) {
      for (const name of names) { const retry = retries.get(name); retries.delete(name); retry?.(); }
      await this.ensure(names);
    },
    warm() {
      cancelWarmup();
      const run = () => { warmup = undefined; Promise.all(Object.keys(imports).map(load)).catch(() => {}); };
      warmup = idle ? { kind: 'idle', id: idle(run) } : { kind: 'delay', id: delay(run, 1500) };
    },
    cancelWarmup,
    dispose() { cancelWarmup(); document?.removeEventListener('error', styleError, true); },
  };
}
