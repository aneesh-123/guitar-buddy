// Trouble-spot finding across run-throughs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTab } from '../src/tab.js';
import { summariseRun, findTroubleSpots } from '../src/coach.js';
import { SONGS } from '../web/songs.js';

const { notes } = parseTab(SONGS[0].tab);
/** stats for a run at 0.5 s/note; extra: {pauseBefore:[i], wrong:{i:[midi..]}, missed:[i]} */
function run({ pauseBefore = [], wrong = {}, missed = [] } = {}) {
  let t = 1;
  return notes.map((n, i) => {
    if (i) t += pauseBefore.includes(i) ? 2.5 : 0.5;
    const w = wrong[i] || [];
    return { index: i, tries: 1 + w.length + (missed.includes(i) ? 0 : 0), wrong: w, missed: missed.includes(i), hitTime: missed.includes(i) ? null : t };
  });
}

test('a clean run has no trouble spots and a sensible pace', () => {
  const r = summariseRun(run());
  assert.equal(r.pace, 0.5);
  assert.equal(r.firstTry, notes.length);
  assert.deepEqual(findTroubleSpots([r, r], notes), []);
});

test('one pause or one wrong note, once, is not a trouble spot (could be a mis-hear)', () => {
  const runs = [summariseRun(run({ pauseBefore: [10] })), summariseRun(run({ wrong: { 20: [70] } }))];
  assert.deepEqual(findTroubleSpots(runs, notes), []);
});

test('the same pause in two runs becomes a spot that includes the move into it', () => {
  const runs = [summariseRun(run({ pauseBefore: [10] })), summariseRun(run()), summariseRun(run({ pauseBefore: [10] }))];
  const spots = findTroubleSpots(runs, notes);
  assert.equal(spots.length, 1);
  assert.equal(spots[0].start, 8);
  assert.equal(spots[0].end, 12);
  assert.match(spots[0].reasons[0], /note 11 .*paused before it in 2 runs/);
});

test('two wrong tries in one run count, and say what was played; skips (the listener missing) never count', () => {
  const r = summariseRun(run({ wrong: { 5: [62, 62] } }), [12, 13]);
  const spots = findTroubleSpots([r], notes);
  assert.equal(spots.length, 1);
  assert.match(spots[0].reasons[0], /note 6 .*played D4 instead \(2×\)/);
  const sk = summariseRun(run({ missed: [12] }), [12]);
  assert.deepEqual(findTroubleSpots([sk, sk], notes), []);
});

test('worst spot first; only the last 3 runs matter', () => {
  const old = summariseRun(run({ pauseBefore: [25] }));
  const runs = [old, old, summariseRun(run({ wrong: { 5: [62] }, pauseBefore: [16] })), summariseRun(run({ wrong: { 5: [62, 64] }, pauseBefore: [16] })), summariseRun(run())];
  const spots = findTroubleSpots(runs, notes);
  assert.deepEqual(spots.map((s) => s.notes), [[5], [16]]);
});
