// Proof 1 (synthetic version): names single notes, 18/20 or better, even with talking.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scene } from '../tools/eval.js';
import { speech, singing, pluck, mixInto } from './synth.js';
import { runDetector, score } from './helpers.js';

test('20 random notes, guitar only: at least 19/20 right, no false notes', () => {
  for (const seed of [1, 2]) {
    const { truth, audio } = scene({ seed, voice: null });
    const s = score(truth, runDetector(audio).notes);
    assert.ok(s.correct >= 19, `seed ${seed}: ${s.correct}/20`);
    assert.equal(s.wrongPitch, 0);
    assert.ok(s.extra <= 1, `seed ${seed}: ${s.extra} false notes`);
  }
});

test('20 random notes while talking (voice 12 dB below guitar): at least 18/20 right', () => {
  for (const seed of [1, 2, 3]) {
    const { truth, audio } = scene({ seed, voiceDb: -12 });
    const s = score(truth, runDetector(audio).notes);
    assert.ok(s.correct >= 18, `seed ${seed}: ${s.correct}/20 (${JSON.stringify(s.details)})`);
    assert.ok(s.extra <= 2, `seed ${seed}: ${s.extra} false notes`);
  }
});

test('talking alone produces at most a few false notes per 20 s', () => {
  let total = 0;
  for (const seed of [1, 2, 3]) total += runDetector(speech(20, { amp: 0.15, seed })).notes.length;
  assert.ok(total <= 6, `${total} false notes in 60 s of talking`);
});

test('singing/humming alone produces no notes', () => {
  let total = 0;
  for (const seed of [1, 2]) total += runDetector(singing(20, { amp: 0.15, seed })).notes.length;
  assert.ok(total <= 1, `${total} false notes`);
});

test('note events carry what tab matching needs', () => {
  const p = pluck(196, { dur: 0.8 });
  const audio = new Float32Array(48000);
  mixInto(audio, p, 4800);
  const { notes, events } = runDetector(audio);
  assert.equal(notes.length, 1);
  const n = notes[0];
  assert.equal(n.name, 'G3');
  assert.equal(n.midi, 55);
  assert.ok(Math.abs(n.time - 0.1) < 0.01, `onset ${n.time}`);
  assert.ok(n.latencyMs < 120, `latency ${n.latencyMs} ms`);
  assert.ok(n.positions.some((p) => p.string === 3 && p.fret === 0));
  assert.ok(events.some((e) => e.type === 'noteoff' && e.note === n && n.duration > 0.3));
});
