// Rhythm: lining a recording's notes up with the tab, beats per part, and the loose on-beat check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSong, buildPart, timingIn, parseCommand } from '../src/practice.js';
import { rhythmFromRecording, songBeats, judgeTiming, timingWords, onsetGroups, alignPart } from '../src/rhythm.js';
import { TabFollower } from '../src/index.js';
import { renderNotes, rng } from './synth.js';

// made-up song (not a real tab)
const DEF = {
  title: 'Rhythm test',
  parts: {
    A: 'e|-0-1-3-1-|-0-1-3-5-|\nB|---------|---------|\nG|---------|---------|\nD|---------|---------|\nA|---------|---------|\nE|---------|---------|',
    B: 'e|---------|---------|\nB|-1-3-5-3-|-1-0-1-3-|\nG|---------|---------|\nD|---------|---------|\nA|---------|---------|\nE|---------|---------|',
  },
  order: ['A', 'B', 'A'],
};
const TRUE = { A: [0, 0.5, 1, 1.5, 2, 3, 3.5, 3.75], B: [0, 0.25, 0.5, 1, 2, 2.5, 3, 3.5] };
const LEN = { A: 4, B: 4 };

function partNotes(song) { return Object.fromEntries(song.partNames.map((n) => [n, buildPart(song, n).notes])); }

/** A fake Basic Pitch result: the song in rhythm at `bpm`, with mess on top. */
function fakeHeard(song, bpm, { order = ['A', 'B', 'A'], seed = 3 } = {}) {
  const r = rng(seed), spb = 60 / bpm, notes = [];
  let beat = 2;
  const parts = partNotes(song);
  for (const name of order) {
    parts[name].forEach((n, k) => {
      const t = (beat + TRUE[name][k]) * spb + (r() - 0.5) * 0.02;
      if (name === 'B' && k === 3) return;                                 // a note it never heard
      notes.push({ t, end: t + 0.2, midi: n.midi, amp: 0.7 });
      if (k % 3 === 0) notes.push({ t: t + 0.004, end: t + 0.1, midi: n.midi + 12, amp: 0.3 }); // overtone ghost
      if (k === 5) notes.push({ t: t + spb * 0.12, end: t + 0.3, midi: 40, amp: 0.6 });        // another instrument
    });
    beat += LEN[name];
  }
  const beats = []; for (let b = 0; b < beat + 4; b++) beats.push(b * spb + (r() - 0.5) * 0.02);
  return { notes, beats, bpm, duration: beats[beats.length - 1] };
}

test('the tab is found in the recording despite ghosts, other instruments and a missing note', () => {
  const song = buildSong(DEF);
  const groups = onsetGroups(fakeHeard(song, 100).notes);
  const a = alignPart(partNotes(song).B, groups);
  assert.ok(a.matched >= 7 / 8, `matched ${a.matched}`);
});

test('rhythm per part comes out on the beat grid, and the song gets a beat per note', () => {
  const song = buildSong(DEF);
  for (const bpm of [90, 140]) {
    const r = rhythmFromRecording(partNotes(song), fakeHeard(song, bpm));
    assert.equal(r.shift, 0);
    assert.deepEqual(r.parts.A.beats, TRUE.A, `A at ${bpm}`);
    const b = r.parts.B.beats;
    assert.deepEqual([...b.slice(0, 3), ...b.slice(4)], [...TRUE.B.slice(0, 3), ...TRUE.B.slice(4)], `B at ${bpm}`);
    assert.ok(b[3] > b[2] && b[3] < b[4], 'the unheard note is filled in between its neighbours');
    assert.equal(r.parts.A.passes, 2);
    assert.ok(Math.abs(r.bpm - bpm) < 3, `bpm ${r.bpm}`);
    const withRhythm = buildSong({ ...DEF, rhythm: { bpm: r.bpm, parts: r.parts } });
    assert.equal(withRhythm.beatAt.length, withRhythm.notes.length);
    assert.equal(withRhythm.beatAt[8], r.parts.A.length);           // B starts when A ends
    assert.ok(withRhythm.beatAt.every((b, i) => i === 0 || b > withRhythm.beatAt[i - 1]));
  }
});

test('a recording in another key (or with a capo) still lines up', () => {
  const song = buildSong(DEF);
  const h = fakeHeard(song, 120);
  h.notes.forEach((n) => { n.midi += 2; });
  const r = rhythmFromRecording(partNotes(song), h);
  assert.equal(r.shift, 2);
  assert.deepEqual(r.parts.A.beats, TRUE.A);
});

test('parts missing from the recording get no rhythm, and then the song has none', () => {
  const song = buildSong(DEF);
  const r = rhythmFromRecording(partNotes(song), fakeHeard(song, 120, { order: ['A'] }));
  assert.ok(r.parts.A && !r.parts.B);
  assert.equal(songBeats(song, { parts: r.parts }), null);
});

// ---------- on beat? ----------
const pts = (beats, timeOf, bar = (b) => 1 + Math.floor(b / 4)) => beats.map((b) => ({ beat: b, time: timeOf(b), bar: bar(b) }));
const B16 = Array.from({ length: 16 }, (_, i) => i * 0.5);
const wobble = rng(9);

test('steady playing is on beat, even well below the song tempo', () => {
  const t = judgeTiming(pts(B16, (b) => 1 + b * 0.6 + (wobble() - 0.5) * 0.06), { songBpm: 140 });
  assert.equal(t.verdict, 'steady');
  assert.ok(Math.abs(t.bpm - 100) < 3);
  assert.match(timingWords(t), /on beat.*71% of song speed/);
});

test('speeding up is rushing, slowing down is dragging', () => {
  // seconds per beat shrinks / grows by 30% over the pass
  const accel = (k) => (b) => { let t = 0; for (let x = 0; x < b; x += 0.5) t += 0.5 * 0.6 * (1 + k * (x / 8)); return t; };
  assert.equal(judgeTiming(pts(B16, accel(-0.3))).verdict, 'rushing');
  assert.equal(judgeTiming(pts(B16, accel(-0.3))).how, 'tempo');
  assert.equal(judgeTiming(pts(B16, accel(0.3))).verdict, 'dragging');
});

test('one bar played early is rushing in that bar; late is dragging', () => {
  const early = judgeTiming(pts(B16, (b) => b * 0.5 - (b >= 4 && b < 6 ? 0.2 : 0), (b) => 1 + Math.floor(b / 2)));
  assert.deepEqual([early.verdict, early.bar], ['rushing', 3]);
  const late = judgeTiming(pts(B16, (b) => b * 0.5 + (b >= 4 && b < 6 ? 0.2 : 0), (b) => 1 + Math.floor(b / 2)));
  assert.deepEqual([late.verdict, late.bar], ['dragging', 3]);
});

test('a pause to think, or a stray mis-heard note, is not a timing problem', () => {
  const paused = judgeTiming(pts(B16, (b) => b * 0.5 + (b >= 4 ? 2.5 : 0)));
  assert.equal(paused.verdict, 'steady');
  const stray = pts(B16, (b) => b * 0.5); stray[7].time += 0.4;
  assert.equal(judgeTiming(stray).verdict, 'steady');
  assert.equal(judgeTiming(pts(B16.slice(0, 4), (b) => b)), null); // too few notes to say
});

test('“how’s my timing” asks for the timing', () => {
  const song = buildSong(DEF);
  assert.equal(parseCommand('how is my timing', song).cmd, 'timing');
  assert.equal(parseCommand('am I rushing', song).cmd, 'timing');
  assert.equal(parseCommand('how am I doing', song).cmd, 'progress');
});

// ---------- end to end: synthesized guitar -> follower -> timing ----------
function playThrough(song, secPerBeat, { drift = 0 } = {}) {
  const sr = 48000, notes = [];
  let t = 0.5;
  song.notes.forEach((n, i) => {
    notes.push({ time: t, midi: n.midi });
    if (i + 1 < song.notes.length) t += (song.beatAt[i + 1] - song.beatAt[i]) * secPerBeat * (1 + drift * (i / song.notes.length));
  });
  const audio = renderNotes(notes, { sr });
  const f = new TabFollower({ sampleRate: sr, expected: song.notes });
  for (let i = 0; i < audio.length; i += 128) f.process(audio.subarray(i, i + 128));
  return f;
}

test('played on beat through the mic path: on beat; speeding up: rushing', () => {
  const rhythm = { bpm: 120, parts: { A: { beats: TRUE.A, length: 4 }, B: { beats: TRUE.B, length: 4 } } };
  const song = buildSong({ ...DEF, order: ['A', 'B'], rhythm });
  const ok = playThrough(song, 0.55);
  const hits = ok.stats.filter((s) => s.hitTime != null).length;
  assert.ok(hits >= 14, `heard ${hits} of 16`);
  const t1 = timingIn(song, ok.stats, 0, song.notes.length);
  assert.equal(t1.verdict, 'steady', JSON.stringify(t1));
  const fast = playThrough(song, 0.55, { drift: -0.45 });
  const t2 = timingIn(song, fast.stats, 0, song.notes.length);
  assert.equal(t2.verdict, 'rushing', JSON.stringify(t2));
});
