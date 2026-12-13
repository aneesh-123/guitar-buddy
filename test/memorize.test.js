// Memorize mode: notes hidden a few at a time, surest first; slips bring them back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Memory } from '../src/memorize.js';
import { SpotLesson } from '../src/spot-lesson.js';
import { BARS_26_27, BEATS_26_27 } from '../tools/spot-bench.js';

const marks = (r, bad = {}) => Array.from({ length: r.end - r.start }, (_, k) => ({ index: r.start + k, verdict: bad[r.start + k] || 'right' }));

test('hides a third first, one more per good try, all of it in the end', () => {
  const m = new Memory(12, 'quick'); const r = { start: 3, end: 9 };
  m.enter(r);
  assert.equal(m._in(r).length, 2);
  m.tried(r, marks(r), { good: true }); assert.equal(m._in(r).length, 3);
  for (let i = 0; i < 5; i++) m.tried(r, marks(r), { good: true });
  assert.ok(m.allHidden(r));
});

test('a slip on a hidden note shows it again and it is hidden last', () => {
  const m = new Memory(12, 'quick'); const r = { start: 3, end: 9 };
  m.enter(r);
  const h = [...m.hidden][0];
  const out = m.tried(r, marks(r, { [h]: 'wrong' }), { good: false });
  assert.deepEqual(out.revealed, [h]); assert.ok(!m.hidden.has(h));
  for (let i = 0; i < 3; i++) m.tried(r, marks(r), { good: true });
  assert.ok(!m.hidden.has(h) || m._in(r).length === 6, 'the slipped note is the last to go');
  // "didn't catch it" changes nothing
  const before = [...m.hidden];
  m.tried(r, marks(r, { 4: 'unheard' }), { good: false, unsure: true });
  assert.deepEqual([...m.hidden], before);
});

test('in memorize mode the lesson moves on only after a good try with every note hidden', () => {
  const L = new SpotLesson({ notes: BARS_26_27, beats: BEATS_26_27 });
  let allHidden = false; L.gate = () => allHidden;
  const t = () => ({ verdicts: [0, 1, 2].map((i) => ({ index: i, verdict: 'right' })), good: true, unsure: false, wrong: [], stray: [], unheard: [] });
  L.tried(t()); assert.match(L.tried(t()).say, /from memory/); assert.equal(L.k, 0);
  allHidden = true; assert.match(L.tried(t()).say, /Next bit/); assert.equal(L.k, 1);
});

test('gradual: nothing hidden until one good try with all notes; then only notes right 2 tries running, one at a time', () => {
  const m = new Memory(12, 'gradual'); const r = { start: 0, end: 3 };
  m.enter(r);
  assert.equal(m.hidden.size, 0); assert.ok(m.warmingUp(r));
  const a = m.tried(r, marks(r, { 1: 'wrong' }), { good: false });
  assert.ok(m.warmingUp(r)); assert.deepEqual(a.hid, []);
  const b = m.tried(r, marks(r), { good: true }); // warm-up done; notes 0 and 2 have 2 right in a row, note 1 only 1
  assert.ok(b.warmedUp && !m.warmingUp(r)); assert.equal(b.hid.length, 1); assert.notEqual(b.hid[0], 1);
  const c = m.tried(r, marks(r), { good: true });
  assert.equal(c.hid.length, 1);
  const d = m.tried(r, marks(r), { good: true });
  assert.ok(m.allHidden(r), JSON.stringify([...m.hidden]));
});
