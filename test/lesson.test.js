// Guided lesson: halfway split and picking one thing to work on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTab } from '../src/tab.js';
import { summariseRun } from '../src/coach.js';
import { barNumbers, halfway, pickFocus, cleanAt } from '../src/lesson.js';
import { SONGS } from '../web/songs.js';

const ode = SONGS.find((s) => /ode to joy/i.test(s.title));
const { notes } = parseTab(ode.tab);
const bars = barNumbers(ode.tab, notes);
const half = halfway(notes, bars);
function run({ wrong = {}, pauseBefore = [] } = {}, from = 0, to = half) {
  let t = 1;
  return summariseRun(notes.slice(from, to).map((n, k) => {
    if (k) t += pauseBefore.includes(n.index) ? 2.5 : 0.5;
    return { index: n.index, tries: 1 + (wrong[n.index] || []).length, wrong: wrong[n.index] || [], hitTime: t };
  }));
}

test('Ode to Joy splits at the second tab line, bars counted across lines', () => {
  assert.equal(notes.length, 30);
  assert.equal(half, 15);
  assert.equal(bars[0], 1); assert.equal(bars[14], 4); assert.equal(bars[15], 5); assert.equal(bars[29], 8);
});

test('a wrong note is what it points out, with fret advice and where it comes back', () => {
  const f = pickFocus(run({ wrong: { 9: [61] }, pauseBefore: [4] }), notes, bars, half);
  assert.equal(f.kind, 'wrong');
  assert.equal(f.index, 9);
  assert.match(f.title, /The C in bar 3/);
  assert.match(f.why, /C# .*fret 2 instead of fret 1/);
  assert.match(f.tip, /index finger/);
  assert.deepEqual([f.start, f.end], [7, 11]);
  assert.ok(f.again.includes(24));
});

test('a pause is next, and a clean half still gets one move to polish', () => {
  const p = pickFocus(run({ pauseBefore: [10] }), notes, bars, half);
  assert.equal(p.kind, 'pause'); assert.equal(p.index, 10);
  const c = pickFocus(run(), notes, bars, half);
  assert.equal(c.kind, 'clean');
  assert.ok(c.index > 0 && c.index < half && c.end <= half);
});

test('cleanAt reads a run', () => {
  const r = run({ wrong: { 24: [61] } }, half, 30);
  assert.equal(cleanAt(r, 24), false);
  assert.equal(cleanAt(r, 25), true);
});
