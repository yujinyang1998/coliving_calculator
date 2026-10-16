import test from 'node:test';
import assert from 'node:assert/strict';
test('client model isolates drafts and rejects blank attendance', async () => {
  const { createDraft, preview } = await import('../apps/client/src/model.js');
  const draft = createDraft();
  assert.equal(preview(draft).result.total.display, '167.00');
  draft.rooms[0].residents[0].days = '';
  assert.equal(preview(draft).result, null);
  assert.match(preview(draft).error, /Invalid days/);
  assert.equal(preview(createDraft()).result.total.display, '167.00');
  draft.rooms[0].residents[0].days = '10';
  assert.deepEqual(preview(draft).result.rooms.map(r => r.total.display), ['90.00','69.00','8.00']);
});