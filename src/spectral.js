// "What's new" pitch: compares the spectrum just after an onset with the one just
// before it, and finds the note whose harmonics appeared. Whatever was already
// sounding (someone talking, the previous note still ringing) mostly cancels out.
import { fft } from './fft.js';

const hannCache = new Map();
function hann(n) {
  let w = hannCache.get(n);
  if (!w) {
    w = new Float64Array(n);
    for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
    hannCache.set(n, w);
  }
  return w;
}

function magnitude(x, nfft) {
  const re = new Float64Array(nfft), im = new Float64Array(nfft);
  const w = hann(x.length);
  for (let i = 0; i < x.length; i++) re[i] = x[i] * w[i];
  fft(re, im);
  const m = new Float64Array(nfft / 2);
  for (let k = 0; k < nfft / 2; k++) m[k] = Math.hypot(re[k], im[k]);
  return m;
}

/**
 * @param {Float32Array} pre  window ending at the onset
 * @param {Float32Array} post window starting just after the onset (same length)
 * @returns {{freq:number, salience:number, newEnergy:number}}
 *   salience: 0..1, how clearly one harmonic series explains the new energy
 */
export function onsetPitch(pre, post, sr, { minFreq = 75, maxFreq = 1400, harmonics = 12 } = {}) {
  let nfft = 1;
  while (nfft < post.length * 4) nfft <<= 1;
  const A = magnitude(post, nfft);
  const B = pre ? magnitude(pre, nfft) : null;
  const R = new Float64Array(A.length);
  let total = 0, post2 = 0;
  for (let k = 0; k < A.length; k++) {
    const r = B ? Math.max(0, A[k] - B[k]) : A[k];
    R[k] = Math.sqrt(r); // compress so one loud harmonic doesn't dominate
    total += R[k];
    post2 += A[k] * A[k];
  }
  const newEnergy = B ? R.reduce((s, v) => s + v ** 4, 0) / (post2 + 1e-12) : 1;
  if (total <= 0) return { freq: 0, salience: 0, newEnergy: 0 };
  const binHz = sr / nfft;
  const peakAt = (f) => {
    const c = f / binHz;
    const lo = Math.max(0, Math.floor(c - 2)), hi = Math.min(R.length - 1, Math.ceil(c + 2));
    let m = 0;
    for (let k = lo; k <= hi; k++) if (R[k] > m) m = R[k];
    return m;
  };
  let best = 0, bestF = 0;
  const scores = [];
  for (let c = 1200 * Math.log2(minFreq); c <= 1200 * Math.log2(maxFreq); c += 10) {
    const f = Math.pow(2, c / 1200);
    let s = 0;
    for (let h = 1; h <= harmonics && h * f < Math.min(5000, sr / 2); h++) s += peakAt(h * f) * Math.pow(0.86, h - 1);
    scores.push([f, s]);
    if (s > best) { best = s; bestF = f; }
  }
  // octave-up check: if the note an octave higher explains nearly as much, prefer it
  const scoreNear = (f) => {
    let m = 0;
    for (const [g, s] of scores) if (Math.abs(1200 * Math.log2(g / f)) <= 15) m = Math.max(m, s);
    return m;
  };
  if (bestF * 2 <= maxFreq && scoreNear(bestF * 2) > 0.95 * best) bestF *= 2;
  // salience: fraction of the residual explained by this series
  let explained = 0;
  for (let h = 1; h <= harmonics && h * bestF < Math.min(5000, sr / 2); h++) explained += peakAt(h * bestF);
  let inBand = 0;
  for (let k = Math.floor(minFreq / binHz); k < Math.min(R.length, Math.ceil(5000 / binHz)); k++) inBand += R[k];
  return { freq: bestF, salience: explained / (inBand / 5 + 1e-12), newEnergy };
}

/**
 * How much of the energy that appeared at an onset sits on the harmonics of f0
 * (0..1). A real re-pluck of a ringing note brings its harmonics back; a "t" or
 * "k" sound on top of it adds noise between them.
 */
export function harmonicFit(pre, post, sr, f0, { maxHz = 6000 } = {}) {
  let nfft = 1;
  while (nfft < post.length * 4) nfft <<= 1;
  const A = magnitude(post, nfft);
  const B = magnitude(pre, nfft);
  const binHz = sr / nfft;
  const lo = Math.floor((f0 * 0.5) / binHz), hi = Math.min(A.length - 1, Math.ceil(maxHz / binHz));
  const onHarm = new Uint8Array(A.length);
  for (let h = 1; h * f0 < maxHz; h++) {
    const c = Math.round((h * f0) / binHz);
    for (let k = c - 3; k <= c + 3; k++) if (k >= 0 && k < A.length) onHarm[k] = 1;
  }
  let on = 0, all = 0;
  for (let k = lo; k <= hi; k++) {
    const r = Math.max(0, A[k] * A[k] - B[k] * B[k]);
    all += r;
    if (onHarm[k]) on += r;
  }
  return all > 0 ? on / all : 0;
}

/**
 * Evidence for specific notes in what appeared at an onset. Returns a function
 * score(freq) = weighted energy on that frequency's harmonics in the
 * post-minus-pre spectrum, as a fraction of all new energy (0..1).
 */
export function noteEvidence(pre, post, sr, { harmonics = 10, tolCents = 25, maxHz = 5000 } = {}) {
  let nfft = 1;
  while (nfft < post.length * 2) nfft <<= 1;
  const A = magnitude(post, nfft);
  const B = pre ? magnitude(pre, nfft) : null;
  const R = new Float64Array(A.length);
  const binHz = sr / nfft;
  let total = 0;
  for (let k = 0; k < A.length; k++) {
    const p = B ? A[k] * A[k] - B[k] * B[k] : A[k] * A[k];
    R[k] = p > 0 ? Math.sqrt(p) : 0;
    if (k * binHz > 60 && k * binHz < maxHz) total += R[k];
  }
  const peak = (f) => {
    const r = Math.pow(2, tolCents / 1200);
    const lo = Math.max(0, Math.floor(f / r / binHz)), hi = Math.min(R.length - 1, Math.ceil((f * r) / binHz));
    let m = 0, mk = lo;
    for (let k = lo; k <= hi; k++) if (R[k] > m) { m = R[k]; mk = k; }
    // sum the main lobe around the peak so wide and narrow windows compare fairly
    return m + 0.5 * ((R[mk - 1] || 0) + (R[mk + 1] || 0));
  };
  const score = (f, { odd = false } = {}) => {
    let s = 0;
    for (let h = 1; h <= harmonics && h * f < maxHz; h++) {
      if (odd && h % 2 === 0) continue;
      s += peak(h * f) * Math.pow(0.9, h - 1);
    }
    return total > 0 ? s / total : 0;
  };
  return { score, total };
}

/**
 * "What's new" as audio: removes from `post` the spectrum that was already there in
 * `pre` (spectral subtraction, keeps post's phase). Helps judge a pluck that lands
 * while someone is talking. Both windows must have the same length (power of two).
 */
export function newSound(pre, post, { overSub = 1.0 } = {}) {
  const n = post.length;
  const aRe = new Float64Array(n), aIm = new Float64Array(n), bRe = new Float64Array(n), bIm = new Float64Array(n);
  for (let i = 0; i < n; i++) { aRe[i] = post[i]; bRe[i] = pre[i]; }
  fft(aRe, aIm); fft(bRe, bIm);
  for (let k = 0; k < n; k++) {
    const pa = aRe[k] * aRe[k] + aIm[k] * aIm[k], pb = bRe[k] * bRe[k] + bIm[k] * bIm[k];
    const g = pa > 0 ? Math.sqrt(Math.max(0, 1 - (overSub * pb) / pa)) : 0;
    aRe[k] *= g; aIm[k] *= g;
  }
  fft(aRe, aIm, true);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = aRe[i] / n;
  return out;
}
