// Play-along trouble spots: one-off slips ignored, repeats offered, unplayed bars never blamed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StruggleTracker } from '../src/struggle.js';

const notes = [1, 1, 1, 2, 2, 2, 3, 3, 3].map((bar, index) => ({ bar, index }));
const tryOf = (map) => ({ verdicts: notes.map((n, i) => ({ index: i, verdict: map[i] || 'unheard' })), stray: [] });

test('a one-off slip is ignored; the same bar slipping in 2 tries is offered', () => {
  const T = new StruggleTracker(notes);
  let r = T.tried(tryOf({ 0: 'right', 1: 'right', 2: 'right', 3: 'right', 4: 'wrong', 5: 'right' }));
  assert.deepEqual(r.slipped, [2]); assert.equal(r.offer, null); assert.equal(T.status(2), 'shaky'); assert.equal(T.status(1), 'ok');
  r = T.tried(tryOf({ 3: 'right', 4: 'right', 5: 'skipped' }));
  assert.equal(r.offer, 2); assert.equal(T.status(2), 'trouble');
  T.dismiss(2);
  assert.equal(T.offer(), null);
});

test('bars you did not play are never blamed', () => {
  const T = new StruggleTracker(notes);
  for (let k = 0; k < 3; k++) T.tried(tryOf({ 0: 'right', 1: 'right', 6: 'wrong', 7: 'wrong', 8: 'wrong' }));
  assert.equal(T.status(3), null); assert.equal(T.offer(), null); assert.equal(T.status(1), 'ok');
});
