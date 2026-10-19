import test from 'node:test';
import assert from 'node:assert/strict';
import { createDialogHistory, DIALOG_HISTORY_KEY } from '../apps/client/src/dialog-history.js';

function browserFixture(initial = { position: 3, current: '/pages/bill-add/index', back: '/pages/bills/index', forward: null }) {
  const listeners = new Map(), queue = [];
  const items = [{ state: { position: 2 }, url: 'https://local.example/#/pages/bills/index' },
    { state: initial, url: 'https://local.example/#/pages/bill-add/index' }];
  let index = 1;
  const browser = {
    location: { href: items[index].url },
    addEventListener(name, handler) { listeners.set(name, handler); },
    removeEventListener(name) { listeners.delete(name); },
    history: {
      get state() { return items[index].state; },
      pushState(state, _, url) { items.splice(++index); items.push({ state, url }); browser.location.href = url; },
      replaceState(state, _, url) { items[index] = { state, url }; browser.location.href = url; },
      back() { queue.push(-1); },
      forward() { queue.push(1); },
    },
    flush() {
      let last;
      while (queue.length) {
        index += queue.shift();
        const previous = browser.location.href;
        browser.location.href = items[index].url;
        last = { state: items[index].state, stopped: false, stopImmediatePropagation() { this.stopped = true; } };
        listeners.get('popstate')?.(last);
        if (previous !== browser.location.href) listeners.get('hashchange')?.({});
      }
      return last;
    },
    navigate(url) { this.history.pushState({ position: this.history.state.position + 1, current: url }, '', url); listeners.get('hashchange')?.({}); },
  };
  return browser;
}

test('dialog Back dismisses only the dialog and preserves all router state', () => {
  const browser = browserFixture(), original = { ...browser.history.state }, events = [];
  const manager = createDialogHistory(browser);
  manager.open(reason => events.push(reason));
  const { [DIALOG_HISTORY_KEY]: marker, ...rest } = browser.history.state;
  assert.ok(marker);
  assert.deepEqual(rest, original);
  browser.history.back();
  assert.equal(browser.flush().stopped, true);
  assert.deepEqual(events, ['back']);
  assert.deepEqual(browser.history.state, original);
  assert.match(browser.location.href, /bill-add/);
});

test('explicit Close consumes its history step; Forward cleans the stale marker without reopening', () => {
  const browser = browserFixture(), manager = createDialogHistory(browser), events = [];
  manager.open(reason => events.push(reason)).close();
  assert.equal(browser.flush().stopped, true);
  assert.deepEqual(events, []);
  browser.history.forward();
  assert.equal(browser.flush().stopped, true);
  assert.equal(browser.history.state[DIALOG_HISTORY_KEY], undefined);
  assert.deepEqual(events, []);
});

test('nested calendar Back returns to its sheet and then Back closes the sheet', () => {
  const browser = browserFixture(), manager = createDialogHistory(browser), events = [];
  manager.open(reason => events.push('sheet:' + reason));
  const parent = browser.history.state[DIALOG_HISTORY_KEY];
  manager.open(reason => events.push('calendar:' + reason));
  browser.history.back();
  assert.equal(browser.flush().stopped, true);
  assert.equal(browser.history.state[DIALOG_HISTORY_KEY], parent);
  assert.deepEqual(events, ['calendar:back']);
  browser.history.back();
  assert.equal(browser.flush().stopped, true);
  assert.deepEqual(events, ['calendar:back', 'sheet:back']);
});

test('Forward into a closed nested calendar neither reopens it nor dismisses its parent sheet', () => {
  const browser = browserFixture(), manager = createDialogHistory(browser), events = [];
  const sheet = manager.open(reason => events.push('sheet:' + reason));
  manager.open(reason => events.push('calendar:' + reason));
  browser.history.back(); browser.flush();
  browser.history.forward();
  assert.equal(browser.flush().stopped, true);
  assert.deepEqual(events, ['calendar:back']);
  assert.equal(browser.history.state[DIALOG_HISTORY_KEY], undefined);
  sheet.close();
  browser.flush();
  assert.deepEqual(events, ['calendar:back']);
});

test('rapid Close and opening another sheet waits for the pending history Back', () => {
  const browser = browserFixture(), manager = createDialogHistory(browser), events = [];
  manager.open(reason => events.push('first:' + reason)).close();
  manager.open(reason => events.push('second:' + reason));
  assert.equal(browser.flush().stopped, true);
  assert.deepEqual(events, []);
  assert.ok(browser.history.state[DIALOG_HISTORY_KEY]);
  browser.history.back();
  browser.flush();
  assert.deepEqual(events, ['second:back']);
});

test('route changes release open dialogs without undoing navigation', () => {
  const browser = browserFixture(), manager = createDialogHistory(browser), events = [];
  const dialog = manager.open(reason => events.push(reason));
  browser.navigate('https://local.example/#/pages/balances/index');
  dialog.close();
  browser.flush();
  assert.deepEqual(events, ['navigation']);
  assert.match(browser.location.href, /balances/);
  assert.equal(browser.history.state[DIALOG_HISTORY_KEY], undefined);
  browser.history.back();
  assert.equal(browser.flush().stopped, false, 'Back to the old route must reach the router');
  assert.match(browser.location.href, /bill-add/);
  assert.equal(browser.history.state[DIALOG_HISTORY_KEY], undefined);
});

test('navigation immediately after Close wins over its pending asynchronous Back', async () => {
  const browser = browserFixture(), manager = createDialogHistory(browser);
  const settled = manager.open(() => {}).close();
  browser.history.pushState({ position: 4, current: '/pages/balances/index' }, '', 'https://local.example/#/pages/balances/index');
  browser.flush();
  await settled;
  assert.match(browser.location.href, /balances/);
  assert.equal(browser.history.state[DIALOG_HISTORY_KEY], undefined);
});

test('hiding a cached page abandons its dialog without starting a Back navigation', () => {
  const browser = browserFixture(), manager = createDialogHistory(browser), events = [];
  manager.open(reason => events.push(reason)).abandon();
  assert.equal(browser.flush(), undefined);
  assert.equal(browser.history.state[DIALOG_HISTORY_KEY], undefined);
  assert.deepEqual(events, []);
  browser.navigate('https://local.example/#/pages/balances/index');
  assert.match(browser.location.href, /balances/);
});

test('disposing the manager removes listeners and settles a pending Close', async () => {
  const browser = browserFixture(), originalPush = browser.history.pushState, originalReplace = browser.history.replaceState;
  const manager = createDialogHistory(browser), events = [];
  const settled = manager.open(reason => events.push(reason)).close();
  manager.dispose();
  await settled;
  assert.equal(browser.flush().stopped, false);
  assert.deepEqual(events, []);
  assert.equal(browser.history.pushState, originalPush);
  assert.equal(browser.history.replaceState, originalReplace);
});

test('router pushState closes overlays and Back to their former route reaches the router', () => {
  const browser = browserFixture(), manager = createDialogHistory(browser), events = [];
  manager.open(reason => events.push(reason));
  browser.history.pushState({ position: 4, current: '/pages/balances/index' }, '', 'https://local.example/#/pages/balances/index');
  assert.deepEqual(events, ['navigation']);
  browser.history.back();
  assert.equal(browser.flush().stopped, false);
  assert.match(browser.location.href, /bill-add/);
  assert.equal(browser.history.state[DIALOG_HISTORY_KEY], undefined);
});

test('refresh discards an old dialog marker while preserving router metadata', () => {
  const browser = browserFixture({ position: 8, current: '/pages/bill-add/index', [DIALOG_HISTORY_KEY]: 'old' });
  const manager = createDialogHistory(browser);
  assert.deepEqual(browser.history.state, { position: 8, current: '/pages/bill-add/index' });
  manager.dispose();
  assert.equal(browser.history.state.position, 8);
});
