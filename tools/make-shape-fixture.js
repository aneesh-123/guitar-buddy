// Cut the two-string takes out of a tuning recording into a small labelled WAV for tests.
//   node tools/make-shape-fixture.js tuning.wav out.wav 3.13,9.27,...|all [bp-scores.txt]
// (onset times of the takes to keep; bp-scores.txt: lines "step t score score ..." from Basic
// Pitch, see web/secondear.js earCheck with minActive 0, stored with each take for tests)
// Only keep takes that were really played as asked (the tune page used to count some
// takes where nothing, or the wrong note, was played).
import { readFileSync, writeFileSync } from 'node:fs';
import { decodeWav, encodeWav } from '../src/wav.js';
const [src, dst, keep, bpFile] = process.argv.slice(2);
const { sampleRate: sr, samples, labels } = decodeWav(readFileSync(src));
const times = keep === 'all' ? null : keep.split(',').map(Number);
const bp = new Map(bpFile ? readFileSync(bpFile, 'utf8').trim().split('\n').map((l) => { const p = l.trim().split(/\s+/); return [p[1], p.slice(2).map(Number)]; }) : []);
const SHAPES = { 'both-E': [40, 64], 'only-lowE': [40, 64], 'only-highE': [40, 64], 'both-B': [47, 64], 'only-B2': [47, 64], 'both-DA': [50, 69], 'only-D': [50, 69], 'only-A4': [50, 69] };
const BEFORE = 0.3, AFTER = 0.6;
const takes = [], parts = [];
let at = 0;
for (const m of labels.marks) {
  const shape = m.test || SHAPES[m.step];
  if (!shape || (times && !times.some((t) => Math.abs(t - m.t) < 0.01))) continue;
  const s = Math.round((m.t - BEFORE) * sr), n = Math.round((BEFORE + AFTER) * sr);
  parts.push(samples.subarray(s, s + n));
  takes.push({ step: m.step, t: +(at / sr + BEFORE).toFixed(5), shape, played: m.midis, both: /^(both|chord)/.test(m.step), bp: bp.get(m.t.toFixed(2)) || null });
  at += n;
}
const out = new Float32Array(at);
let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
writeFileSync(dst, Buffer.from(encodeWav(out, sr, { kind: 'guitar-buddy-shapes', from: labels.version || 'tuning recording', takes })));
console.log(`${takes.length} takes, ${(at / sr).toFixed(1)} s`);
