// Packs the guitar takes from a tune.html recording into a small sample for web/train.html:
// each take is cut to [t - 0.25 s, t + 0.75 s], resampled to 22050 Hz (Basic Pitch's rate),
// and the labels are rewritten in the current layout (midis = played, test = shape checked).
// Spoken / room segments are left out on purpose (the repo is public).
//   node tools/make-train-sample.js <tuning.wav> web/data/train-sample.wav
import { readFileSync, writeFileSync } from 'node:fs';
import { decodeWav, encodeWav } from '../src/wav.js';

const [, , inp, out] = process.argv;
const { sampleRate: sr, samples, labels } = decodeWav(readFileSync(inp));
const OLD_SHAPES = { 'both-E': [40, 64], 'only-lowE': [40, 64], 'only-highE': [40, 64], 'both-B': [47, 64], 'only-B2': [47, 64], 'both-DA': [50, 69], 'only-D': [50, 69], 'only-A4': [50, 69] };
const SR = 22050, PRE = 0.25, POST = 0.75, GAP = 0.15;
const outS = [], marks = [];
let t = 0;
for (const m of labels.marks) {
  if (m.until) continue;
  const a = Math.round((m.t - PRE) * sr), n = Math.round((PRE + POST) * SR);
  if (a < 0) continue;
  for (let i = 0; i < n; i++) { // linear-interpolation resample (fine for this purpose)
    const p = a + (i * sr) / SR, k = Math.floor(p), f = p - k;
    outS.push((samples[k] || 0) * (1 - f) + (samples[k + 1] || 0) * f);
  }
  for (let i = 0; i < GAP * SR; i++) outS.push(0);
  marks.push({ step: m.step, t: +(t + PRE).toFixed(4), midis: m.midis, shape: m.shape, test: m.test || OLD_SHAPES[m.step] || null });
  t += PRE + POST + GAP;
}
writeFileSync(out, encodeWav(Float32Array.from(outS), SR, { kind: 'guitar-buddy-tuning', layout: 2, mode: 'sample', sampleRate: SR, source: 'packed takes', marks }));
console.log(marks.length, 'takes,', (outS.length / SR).toFixed(1), 's');
