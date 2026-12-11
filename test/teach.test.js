import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Lesson, passScore, isGood, chunks, copyPlan, struggleSpot } from '../src/teach.js';
import { parseCommand } from '../src/practice.js';

const good = (n = 8) => ({ right: n, total: n, slipAt: [] });
const bad = (n = 8) => ({ right: 3, total: n, slipAt: [2, 3, 4, 5, 6] });

test('passScore: right = heard with no wrong note first; mic leeway in isGood', () => {
  const stats = [
    { hitTime: 1, wrong: [] }, { hitTime: 2, wrong: [50] }, { hitTime: null, wrong: [], unheard: true }, { hitTime: 3, wrong: [] },
  ];
  const r = passScore(stats, 0, 4);
  assert.deepEqual(r, { right: 2, total: 4, slipAt: [1, 2] });
  assert.equal(isGood({ right: 7, total: 8 }), true);   // one mic miss is fine
  assert.equal(isGood({ right: 6, total: 8 }), true);   // 75%
  assert.equal(isGood({ right: 5, total: 8 }), false);
});

test('chunks and copy plan', () => {
  assert.deepEqual(chunks(0, 10, 4).map((c) => c.end - c.start), [3, 4, 3]);
  assert.deepEqual(chunks(0, 3, 4).length, 1);
  const plan = copyPlan(0, 12, 4);
  assert.deepEqual(plan.map((p) => [p.start, p.end, p.fresh]), [[0, 4, true], [4, 8, true], [0, 8, false], [8, 12, true], [0, 12, false]]);
});

test('struggleSpot: a one-off slip or one rough run is ignored; same bar in two runs is a struggle', () => {
  assert.equal(struggleSpot([{ run: 1, bars: [10], rough: true }]), null);
  // same run twice (riff repeats within a playthrough) is not enough
  assert.equal(struggleSpot([{ run: 1, bars: [10], rough: true }, { run: 1, bars: [10], rough: true }]), null);
  // a light slip (not rough) doesn't count
  assert.equal(struggleSpot([{ run: 1, bars: [10], rough: false }, { run: 2, bars: [10], rough: true }]), null);
  // different bars each time: just slips, not a spot
  assert.equal(struggleSpot([{ run: 1, bars: [4], rough: true }, { run: 2, bars: [10], rough: true }]), null);
  assert.deepEqual(struggleSpot([{ run: 1, bars: [10, 11], rough: true }, { run: 2, bars: [10, 11], rough: true }]), [10, 11]);
  // clean now = no offer
  assert.equal(struggleSpot([{ run: 1, bars: [10], rough: true }, { run: 2, bars: [], rough: false }]), null);
});

test('coach: right twice = got it', () => {
  const L = new Lesson({ start: 0, end: 8, label: 'Bars 9–10' }, 'coach');
  assert.match(L.begin().say, /your way/);
  assert.match(L.pass(good()).say, /Once more/);
  const s = L.pass(good());
  assert.equal(s.done, true);
});

test('coach: misses -> slow demo -> narrow -> whole bit -> speed -> got it', () => {
  const L = new Lesson({ start: 0, end: 8, label: 'x' }, 'coach', { pieceAround: () => ({ start: 2, end: 5 }) });
  L.begin();
  assert.equal(L.pass(bad()).demo, undefined); // your way
  const slow = L.pass(bad());                   // 2 misses in a row: slow it down
  assert.equal(slow.demo.slow, true);
  assert.equal(L.stage, 'slow');
  L.pass(bad());
  const nar = L.pass(bad());
  assert.deepEqual(nar.piece, { start: 2, end: 5 });
  const widen = L.pass(good(3));
  assert.deepEqual(widen.piece, { start: 0, end: 8 });
  assert.match(L.pass(good()).say, /speed/);
  assert.equal(L.pass(good()).done, undefined);
  assert.equal(L.pass(good()).done, true);
  assert.equal(L.pass(good()), null); // over
});

test('copy me: chunks, chaining, then the whole bit twice', () => {
  const L = new Lesson({ start: 0, end: 8, label: 'x' }, 'copy');
  const b = L.begin();
  assert.deepEqual(b.piece, { start: 0, end: 4 });
  assert.equal(b.demo.slow, true);
  assert.equal(L.pass({ right: 1, total: 4, slipAt: [1, 2, 3] }).say, "Again.");
  const s2 = L.pass(good(4));
  assert.deepEqual(s2.piece, { start: 4, end: 8 }); assert.ok(s2.demo);
  const s3 = L.pass(good(4));
  assert.deepEqual(s3.piece, { start: 0, end: 8 }); assert.match(s3.say, /together/);
  assert.equal(L.pass(good()).done, undefined);
  assert.equal(L.pass(good()).done, true);
});

test('wait for me: note by note, then slow cursor, then speed', () => {
  const L = new Lesson({ start: 0, end: 8, label: 'x' }, 'wait');
  const b = L.begin();
  assert.equal(b.wait, true);
  const s = L.pass(good());
  assert.equal(s.wait, false); assert.equal(s.cursor, 0.6);
  L.pass(bad());
  const back = L.pass(bad());
  assert.equal(back.wait, true); // two misses with the cursor: back to waiting
  L.pass(good());
  assert.equal(L.pass(good()).cursor, 1);
  L.pass(good());
  assert.equal(L.pass(good()).done, true);
});

test('voice: teach, move on, stop teaching', () => {
  const song = { partNames: ['Intro', 'Riff 1', 'Riff 2'], extra: [] };
  assert.deepEqual(parseCommand('teach me riff 2', song), { cmd: 'teach', part: 'Riff 2' });
  assert.deepEqual(parseCommand('teach me this part', song), { cmd: 'teach', that: true });
  assert.deepEqual(parseCommand('I want to learn this section more', song), { cmd: 'teach', that: true });
  assert.deepEqual(parseCommand("I'm lost", song), { cmd: 'teach', that: true });
  assert.deepEqual(parseCommand('teach me bars 9 to 10', song), { cmd: 'teach', bars: [9, 10] });
  assert.deepEqual(parseCommand("ok let's move on", song), { cmd: 'moveon' });
  assert.deepEqual(parseCommand('stop teaching', song), { cmd: 'whole' });
  assert.deepEqual(parseCommand('zoom in on riff 2', song), { cmd: 'zoom', part: 'Riff 2' });
});
