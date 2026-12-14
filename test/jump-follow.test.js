import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jumpFollow, jumpVerdicts } from '../src/jump-follow.js';

// a song with a repeated riff: A B C D | E F G A | A B C D | X Y Z (as midi)
const mk = (ms) => ms.map((midi, index) => ({ midi, index }));
const song = mk([60, 62, 64, 65, 67, 69, 71, 72, 60, 62, 64, 65, 74, 76, 77, 79, 81, 83, 84, 86]);
const h = (ms) => ms.map((midi, k) => ({ midi, time: k * 0.3 }));

test('finds you when you start mid-song', () => {
  const { path, live } = jumpFollow(song, h([74, 76, 77, 79, 81]));
  assert.deepEqual(path.map((q) => q.index), [12, 13, 14, 15, 16]);
  assert.equal(live[live.length - 1], 16);
});

test('keeps played notes together (no scattering across the song)', () => {
  const { path } = jumpFollow(song, h([60, 62, 64, 65, 67, 69]));
  assert.deepEqual(path.map((q) => q.index), [0, 1, 2, 3, 4, 5]);
});

test('follows you back when you retry, and marks where you got stuck', () => {
  // play 67 69 71, slip (70 instead of 72), go back to 67 and play on
  const notes = h([67, 69, 71, 70, 67, 69, 71, 72, 60]);
  const { path } = jumpFollow(song, notes);
  assert.deepEqual(path.filter((q) => q.kind !== 'x').map((q) => q.index).slice(-5), [4, 5, 6, 7, 8]);
  const { verdicts } = jumpVerdicts(song, notes);
  const at7 = verdicts.find((v) => v.index === 7);
  assert.ok(at7 && at7.verdict !== 'right', 'the note you got stuck on is a slip');
  assert.equal(verdicts.find((v) => v.index === 4).verdict, 'right');
});

test('a ringing low string is a stray sound, never a wrong note', () => {
  const { verdicts } = jumpVerdicts(song, h([74, 40, 76, 77, 45, 79]));
  assert.ok(verdicts.every((v) => v.verdict === 'right'));
});

test('a wrong note in place is named', () => {
  const { verdicts } = jumpVerdicts(song, h([74, 76, 78, 79, 81]));
  assert.equal(verdicts.find((v) => v.index === 14).verdict, 'wrong');
});

import { LiveCursor } from '../src/jump-follow.js';
test('the cursor waits for a few agreeing notes before jumping', () => {
  const c = new LiveCursor();
  const all = h([74, 76, 77, 79, 60, 62, 64, 65, 67]);
  const shown = [];
  for (let k = 1; k <= all.length; k++) { const { live, margin } = jumpFollow(song, all.slice(0, k)); shown.push(c.update(live, margin).index); }
  // starts: waits for 3 agreeing notes, then follows; one surprise note doesn't move it
  assert.equal(shown[0], null);
  assert.equal(shown[2], 14);
  assert.equal(shown[3], 15);
  assert.equal(shown[4], 15);
});
