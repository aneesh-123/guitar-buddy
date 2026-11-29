// Single-note check accuracy (the "show a string+fret, play it" test):  node tools/eval-single.js
import { TabFollower } from '../src/follow.js';
import { STANDARD_TUNING, midiToName } from '../src/notes.js';
import { pluck, speech, mixInto, rms, rng, noise } from '../test/synth.js';
import { midiToFreq } from '../src/notes.js';

const SR = 48000;
export function trial({ seed, play = 'right', voiceDb = null, detuneCents = 0 }) {
  const r = rng(seed);
  const s = 1 + Math.floor(r() * 6), fret = Math.floor(r() * 13);
  const midi = STANDARD_TUNING[s] + fret;
  const offsets = { right: 0, fret: r() < 0.5 ? -1 : 1, two: r() < 0.5 ? -2 : 2, octave: midi + 12 <= 88 ? 12 : -12 };
  const playedMidi = midi + offsets[play];
  const audio = new Float32Array(Math.round(1.6 * SR));
  const t = 0.4 + 0.3 * r();
  mixInto(audio, pluck(midiToFreq(playedMidi + detuneCents / 100), { dur: 1.1, amp: 0.15 + 0.2 * r(), seed: seed * 3 }), Math.round(t * SR));
  if (voiceDb != null) {
    const v = speech(1.6, { amp: 0.1, seed: seed + 900 });
    mixInto(audio, v, 0, (rms(audio) * 10 ** (voiceDb / 20)) / rms(v));
  }
  mixInto(audio, noise(audio.length, 0.0005, seed), 0);
  const f = new TabFollower({ sampleRate: SR, expected: [{ index: 0, string: s, fret, midi, name: midiToName(midi), technique: 'pick', chord: null }] });
  const evs = [];
  for (let i = 0; i < audio.length; i += 128) evs.push(...f.process(audio.subarray(i, i + 128)));
  return { hit: evs.some((e) => e.type === 'hit'), wrong: evs.find((e) => e.type === 'wrong'), latency: evs.find((e) => e.type === 'hit')?.latencyMs, midi, playedMidi };
}

export function batch(n, opts, seed0 = 1) {
  let hits = 0, wrongs = 0, lat = [];
  for (let i = 0; i < n; i++) {
    const r = trial({ seed: seed0 + i, ...opts });
    if (r.hit) { hits++; lat.push(r.latency); }
    if (r.wrong) wrongs++;
  }
  lat.sort((a, b) => a - b);
  return { hits, wrongs, n, medianLatencyMs: lat[lat.length >> 1] ?? null };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const N = +process.env.N || 100;
  const rows = [
    ['right note, quiet room', { play: 'right' }],
    ['right note, string 30c flat', { play: 'right', detuneCents: -30 }],
    ['right note, talking -12 dB', { play: 'right', voiceDb: -12 }],
    ['right note, talking -6 dB', { play: 'right', voiceDb: -6 }],
    ['right note, talking 0 dB', { play: 'right', voiceDb: 0 }],
    ['one fret off (should NOT pass)', { play: 'fret' }],
    ['two frets off (should NOT pass)', { play: 'two' }],
    ['octave off (should NOT pass)', { play: 'octave' }],
    ['one fret off + talking -6 dB', { play: 'fret', voiceDb: -6 }],
  ].map(([label, o]) => { const b = batch(N, o); return { scene: label, passed: `${b.hits}/${N}`, saidWrong: b.wrongs, latencyMs: b.medianLatencyMs }; });
  console.table(rows);
}
