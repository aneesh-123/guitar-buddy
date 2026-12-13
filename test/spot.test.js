// Spot tutor hearing: lining up what was heard against bars 26–27, and judging a try.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alignTry, judgeTry } from '../src/spot.js';
import { BARS_26_27, renderTry, listen } from '../tools/spot-bench.js';

const M = BARS_26_27.map((n) => n.midi);
const heard = (midis) => midis.map((midi, k) => ({ midi, time: k * 0.2 }));
const run = (midis) => { const a = alignTry(BARS_26_27, heard(midis)); return { ...a, ...judgeTry(a.verdicts, undefined, a.extras, BARS_26_27) }; };

test('a clean try is good', () => {
  const r = run(M);
  assert.ok(r.good); assert.deepEqual(r.wrong, []);
});

// heard at the song's rhythm (1 s per beat), leaving out some notes but keeping their time
const keep = (drop) => BARS_26_27.map((n, i) => ({ midi: n.midi, time: n.beat })).filter((_, i) => !drop(i));
const runH = (h) => { const a = alignTry(BARS_26_27, h); return { ...a, ...judgeTry(a.verdicts, undefined, a.extras, BARS_26_27) }; };

test('a note skipped (its neighbours came too close together) is a slip; a missed one is not', () => {
  const missed = runH(keep((i) => i === 4));
  assert.ok(missed.good); assert.deepEqual(missed.skipped, []);
  const h = keep((i) => i === 4); h.slice(4).forEach((x) => { x.time -= 0.25; }); // played on without it
  const sk = runH(h);
  assert.ok(!sk.good); assert.deepEqual(sk.skipped, [4]);
});

test('one note the mic missed is forgiven, many are "unsure" (never blamed)', () => {
  const one = runH(keep((i) => i === 4));
  assert.ok(one.good); assert.deepEqual(one.unheard, [4]);
  const many = runH(keep((i) => !(i % 3)));
  assert.ok(!many.good && many.unsure); assert.deepEqual(many.wrong, []);
});

test('a wrong pitch is named at its place; one that sounds like its neighbour is not blamed', () => {
  const g = [...M]; g[10] = 69; // A for G# next to an A: on a real mic usually a doubled A, so not blamed
  assert.deepEqual(run(g).wrong, []); assert.ok(run(g).unheard.includes(10));
  const b = [...M]; b[3] = 67;
  assert.deepEqual(run(b).wrong, [3]);
});

test('a stray string in the middle counts; a doubled note and warm-up notes before do not', () => {
  const s = [...M]; s.splice(6, 0, 64);
  const r = run(s);
  assert.ok(!r.good); assert.deepEqual(r.stray, [{ before: 6, midi: 64 }]);
  const d = [...M]; d.splice(6, 0, 71); // B4 heard twice
  assert.ok(run(d).good);
  assert.ok(run([40, 45, ...M]).good);
  assert.ok(run([...M, 68, 66]).good); // kept playing into the next bit
});

test('far-off pitches (open strings ringing, octave-low guesses) are not trusted', () => {
  const r = run([45, 69, 68, 57, 69, 66, 44, 68, 69, 71, 69, 68, 50, 69, 68, 69]);
  assert.ok(r.good); assert.deepEqual(r.wrong, []);
});

test('simulated clean tries at 50 and 110 bpm are judged good; B7 a fret high is named', () => {
  for (const bpm of [50, 110]) {
    const t = listen(renderTry({ bpm, seed: 3 }));
    assert.equal(t.length, 1, `${bpm} bpm: ${t.length} tries`);
    assert.ok(t[0].good, `${bpm} bpm: ${JSON.stringify(t[0].verdicts.map((v) => v.verdict))}`);
  }
  const t = listen(renderTry({ bpm: 70, seed: 4, mistake: { kind: 'wrong', at: 3, midi: 67 } }));
  assert.deepEqual(t[0].wrong, [3]);
});
