import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Yin } from '../src/yin.js';
import { onsetPitch } from '../src/spectral.js';
import { pluck } from './synth.js';
import { freqToMidiFloat, midiToName, nameToMidi, fretPositions } from '../src/notes.js';

const SR = 48000;
const cents = (a, b) => 1200 * Math.log2(a / b);

test('YIN is within 3 cents on sine waves across the guitar range', () => {
  const yin = new Yin({ sampleRate: SR, frameSize: 2048, minFreq: 75, maxFreq: 1400 });
  for (const f of [82.41, 110, 146.83, 196, 246.94, 329.63, 440, 659.26, 987.77, 1318.5]) {
    const x = new Float32Array(2048).map((_, i) => Math.sin((2 * Math.PI * f * i) / SR));
    const r = yin.detect(x);
    assert.ok(Math.abs(cents(r.freq, f)) < 3, `${f} Hz -> ${r.freq}`);
    assert.ok(r.aperiodicity < 0.05);
  }
});

test('YIN names plucked notes on every string correctly (no octave errors)', () => {
  const yin = new Yin({ sampleRate: SR, frameSize: 2048, minFreq: 75, maxFreq: 1400 });
  for (let midi = 40; midi <= 84; midi++) {
    const f = 440 * 2 ** ((midi - 69) / 12);
    const p = pluck(f, { sr: SR, dur: 0.15 });
    const r = yin.detect(p.subarray(2400, 2400 + 2048));
    assert.equal(Math.round(freqToMidiFloat(r.freq)), midi, `${midiToName(midi)} detected as ${r.freq.toFixed(1)} Hz`);
  }
});

test('onset spectrum finds the new note under a ringing one', () => {
  const a = pluck(110, { sr: SR, dur: 0.5, amp: 0.3 });
  const b = pluck(329.63, { sr: SR, dur: 0.25, amp: 0.3, seed: 9 });
  const mix = new Float32Array(a.length);
  mix.set(a);
  const at = 12000;
  for (let i = 0; i < b.length; i++) mix[at + i] += b[i];
  const r = onsetPitch(mix.subarray(at - 2048, at), mix.subarray(at + 200, at + 2248), SR);
  assert.ok(Math.abs(cents(r.freq, 329.63)) < 60, `got ${r.freq}`);
});

test('note helpers', () => {
  assert.equal(midiToName(40), 'E2');
  assert.equal(nameToMidi('A4'), 69);
  assert.equal(nameToMidi('Bb3'), 58);
  assert.deepEqual(fretPositions(45)[0], { string: 5, fret: 0 });
  assert.ok(fretPositions(64).some((p) => p.string === 2 && p.fret === 5));
});
