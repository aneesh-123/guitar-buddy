// Spot lesson: pieces build up, gentle feedback, drill on a note that keeps slipping.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lessonPieces, SpotLesson, playText } from '../src/spot-lesson.js';
import { BARS_26_27, BEATS_26_27 } from '../tools/spot-bench.js';

const P = { notes: BARS_26_27, beats: BEATS_26_27 };
const tryOf = (L, { wrongAt = null, heard = 67, unsure = false } = {}) => {
  const n = L.range.end - L.range.start;
  const verdicts = Array.from({ length: n }, (_, i) => (i === wrongAt ? { index: i, verdict: 'wrong', heard } : { index: i, verdict: unsure && i > 1 ? 'unheard' : 'right' }));
  return { verdicts, good: wrongAt == null && !unsure, unsure, wrong: wrongAt == null ? [] : [wrongAt], stray: [], unheard: [], stoppedAt: null };
};

test('bars 26–27 are taught as wiggle, run, joined, wiggle, run+wiggle, all', () => {
  assert.deepEqual(lessonPieces(BARS_26_27, BEATS_26_27).map((p) => `${p.start + 1}-${p.end}`), ['1-3', '4-9', '1-9', '10-12', '4-12', '1-12']);
  assert.equal(playText(BARS_26_27.slice(3, 9)), 'B7 → e4 5 7 5 4');
});

test('two good tries move on; a slip is named gently; "didn’t catch it" is never blamed', () => {
  const L = new SpotLesson(P);
  L.begin();
  assert.match(L.tried(tryOf(L)).say, /Again/);
  assert.match(L.tried(tryOf(L)).say, /Next bit/);
  assert.equal(L.range.start, 3);
  const u = L.tried(tryOf(L, { unsure: true }));
  assert.equal(u.mood, 'again'); assert.doesNotMatch(u.say, /Note/);
  const s = L.tried(tryOf(L, { wrongAt: 0 }));
  assert.equal(s.mood, 'nudge'); assert.match(s.say, /Note 4 is B7.*heard B8/);
});

test('the same note slipping twice gets a slow mini drill, then back to the piece', () => {
  const L = new SpotLesson(P);
  L.goTo(1); // notes 4–9
  L.tried(tryOf(L, { wrongAt: 0 }));
  const d = L.tried(tryOf(L, { wrongAt: 0 }));
  assert.ok(d.demo); assert.match(d.say, /keeps slipping/);
  assert.deepEqual([L.range.start, L.range.end], [2, 5]);
  L.tried(tryOf(L)); const back = L.tried(tryOf(L));
  assert.match(back.say, /Back to/); assert.deepEqual([L.range.start, L.range.end], [3, 9]);
});

test('finishing the last piece twice = learned', () => {
  const L = new SpotLesson(P);
  L.goTo(L.pieces.length - 1);
  L.tried(tryOf(L));
  const w = L.tried(tryOf(L));
  assert.equal(w.mood, 'win'); assert.ok(L.done);
});
