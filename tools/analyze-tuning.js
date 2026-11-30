// Reads a recording from web/tune.html and shows how the recogniser sees each take.
//   node tools/analyze-tuning.js guitar-buddy-tuning-....wav
// For two-string steps (and the single strings of those shapes) it prints the per-string
// scores from chordPresence; for single notes it runs the note follower on each pluck.
import { readFileSync } from 'node:fs';
import { decodeWav } from '../src/wav.js';
import { chordPresence } from '../src/spectral.js';
import { TabFollower } from '../src/follow.js';
import { midiToName } from '../src/notes.js';

const file = process.argv[2];
if (!file) { console.error('usage: node tools/analyze-tuning.js <tuning.wav>'); process.exit(1); }
const { sampleRate: sr, samples, labels } = decodeWav(readFileSync(file));
if (!labels || labels.kind !== 'guitar-buddy-tuning') { console.error('No tuning labels in this file.'); process.exit(1); }
const F = 4096;
const win = (t, n = F) => { const s = Math.round(t * sr); return s >= 0 && s + n <= samples.length ? samples.subarray(s, s + n) : null; };
const SHAPES = { 'both-E': [40, 64], 'only-lowE': [40, 64], 'only-highE': [40, 64], 'both-B': [47, 64], 'only-B2': [47, 64], 'both-DA': [50, 69], 'only-D': [50, 69], 'only-A4': [50, 69] };
const rows = [];
for (const m of labels.marks) {
  if (m.until) continue;
  const shape = m.test || SHAPES[m.step]; // newer recordings label the shape being tested
  if (shape) {
    const pre = win(m.t - 0.003 - F / sr), post = win(m.t + 0.2); // as the follower does (FOLLOW_DEFAULTS.chordLookSec)
    if (!post) continue;
    const res = chordPresence(pre, post, sr, shape);
    const want = /^(both|chord)/.test(m.step) ? 'pass' : 'fail';
    const got = res.every((r) => r.present) ? 'pass' : 'fail';
    rows.push({ step: m.step, t: m.t.toFixed(2), want, got: got === want ? got : got + ' ✗', scores: res.map((r) => `${midiToName(r.midi)} ${r.score.toFixed(1)}${r.how === 'excess' ? 'x' : ''}`).join('  ') });
  } else {
    const expected = m.midis.slice(0, 1).map((midi, i) => ({ index: i, string: m.shape[0].string, fret: m.shape[0].fret, midi, name: midiToName(midi), technique: 'pick', chord: null }));
    const f = new TabFollower({ sampleRate: sr, expected });
    const x = win(m.t - 0.3, Math.round(sr * 1.2));
    if (!x) continue;
    const evs = [];
    for (let i = 0; i < x.length; i += 128) evs.push(...f.process(x.subarray(i, i + 128)));
    const hit = evs.find((e) => e.type === 'hit'), wrong = evs.find((e) => e.type === 'wrong');
    rows.push({ step: m.step, t: m.t.toFixed(2), want: 'hit', got: hit ? `hit (${hit.centsOff}c, ${hit.latencyMs} ms)` : `miss ✗${wrong ? ' heard ' + wrong.heardName : ''}`, scores: '' });
  }
}
console.table(rows);
