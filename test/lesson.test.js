// Guided lesson: halfway split and picking one thing to work on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTab } from '../src/tab.js';
import { summariseRun } from '../src/coach.js';
import { barNumbers, halfway, pickFocus, cleanAt, rhythmIssues } from '../src/lesson.js';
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

// ---- rhythm ----
const beats = ode.beats;
/** a run at 0.5 s per beat (or evenly, 0.5 s per note, if even=true) */
function timedRun(even, from = 0, to = half) {
  let t = 1;
  return summariseRun(notes.slice(from, to).map((n, k) => {
    if (k) t += even.has?.(n.index - 1) || even === true ? 0.5 : 0.5 * beats[n.index - 1];
    return { index: n.index, tries: 1, wrong: [], hitTime: t };
  }), [], { beats });
}

test('Ode to Joy knows its rhythm: long-short-long at the end of each line', () => {
  assert.deepEqual(beats.slice(12, 15), [1.5, 0.5, 2]);
  assert.equal(beats.length, notes.length);
});

test('playing in rhythm (at any tempo) raises nothing; a held note is not a hesitation', () => {
  const r = timedRun(false);
  assert.ok(r.notes.every((n) => !n.pause));
  assert.equal(rhythmIssues(r, beats).length, 0);
  assert.equal(pickFocus(r, notes, bars, half, beats).kind, 'clean');
});

test('playing bar 4 evenly is pointed out as one long-then-quick slip, with a counting tip', () => {
  const r = timedRun(new Set([12, 13]));
  const f = pickFocus(r, notes, bars, half, beats);
  assert.equal(f.kind, 'rhythm');
  assert.equal(f.index, 12);
  assert.match(f.title, /bar 4: long, then quick/);
  assert.match(f.tip, /two-AND/);
  assert.deepEqual(f.again, [27]);
  assert.deepEqual([f.start, f.end], [11, 15]);
});

test('a wrong note still comes before rhythm', () => {
  const r = timedRun(new Set([12, 13]));
  r.notes.find((n) => n.index === 9).wrong = [61];
  assert.equal(pickFocus(r, notes, bars, half, beats).kind, 'wrong');
});
