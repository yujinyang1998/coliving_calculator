import test from 'node:test';
import assert from 'node:assert/strict';
import { phoneViewport, installPhoneViewport } from '../apps/client/src/web-mobile.js';

test('phone keyboard geometry handles both resize and Safari viewport panning', () => {
  const base = { width: 390, layoutHeight: 844, height: 510, editing: true };
  assert.deepEqual(phoneViewport(base), { keyboard: true, inset: 334, height: 510, top: 0 });
  assert.deepEqual(phoneViewport({ ...base, offsetTop: 54 }), { keyboard: true, inset: 280, height: 510, top: 54 });
  assert.equal(phoneViewport({ ...base, width: 320 }).keyboard, true);
});

test('toolbar movement, pinch zoom, desktop resizing and non-editing do not hide navigation', () => {
  const base = { width: 390, layoutHeight: 844, height: 510, editing: true };
  for (const patch of [{height:780},{scale:1.5},{width:1440},{editing:false},{height:844}]) {
    assert.equal(phoneViewport({ ...base, ...patch }).keyboard, false);
    assert.equal(phoneViewport({ ...base, ...patch }).inset, 0);
  }
  assert.equal(phoneViewport({ ...base, height: undefined }).height, 844);
  assert.equal(phoneViewport({ ...base, offsetTop: -10 }).top, 0);
  assert.doesNotThrow(() => installPhoneViewport(undefined, undefined)());
});
