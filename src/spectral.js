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

/**
 * Is each note of a chord actually sounding? Single-pitch methods can't tell: if the
 * shape is low E + high e, the low E's 4th harmonic *is* the high e, so the low E alone
 * looks like both. Per note:
 *  - if it has harmonics no other chord note shares (in its first few), the energy there
 *    must be a real part of what's new since the onset;
 *  - if all its harmonics are shared (it's an octave or a fifth-above-the-octave of a lower
 *    string), they must stand out above the lower string's own neighbouring harmonics.
 * Uses the onset difference (post minus pre) so notes that were already ringing don't count.
 * @returns {Array<{midi:number, present:boolean, score:number, min:number, how:'own'|'excess'}>}  (min = the threshold score was held to)
 */
// Thresholds were set on a real guitar (Aneesh's tuning recording, takes screened for a real
// pluck of the asked-for note), judged on a window about 0.2 s after the pluck.
// 2026-12-01: octave threshold raised -5 -> 0 after his second recording (low E alone scored
// -2 for the high e); anything within 3 dB of a threshold goes to Basic Pitch anyway.
export const CHORD_DEFAULTS = { ownMinDb: -16, excessMinDb: 1, excessOctaveMinDb: 0, maxHz: 4000 };

/**
 * Combine Basic Pitch's "is this note sounding" scores (0-1, one per expected note) with the
 * spectrum check. On Aneesh's guitar: strings that rang scored 0.27-0.88 (the low E and the
 * top strings of a strummed chord are the weak ones); strings that didn't, but whose pitch was
 * an overtone of one that did, scored up to 0.36. So: sure above `hi`; between `lo` and `hi`
 * only if the spectrum check agrees. Chords of 3+ strings get a lower `hi` (strums are uneven).
 * With no spectrum result (a background re-check), only a clear miss (< lo) counts as missing.
 */
export function earVerdict(scores, spectral = null, { lo = 0.2, hi2 = 0.4, hiChord = 0.3 } = {}) {
  const hi = scores.length > 2 ? hiChord : hi2;
  return scores.map((q, i) => q >= hi || (q >= lo && (!spectral || !!spectral[i].present)));
}

export function chordPresence(pre, post, sr, midis, o = {}) {
  const { ownMinDb, excessMinDb, excessOctaveMinDb, maxHz } = { ...CHORD_DEFAULTS, ...o };
  let nfft = 1;
  while (nfft < post.length * 2) nfft <<= 1;
  const A = magnitude(post, nfft);
  const B = pre ? magnitude(pre, nfft) : null;
  const binHz = sr / nfft;
  const P = (f) => { // new power near f (±1.5%)
    let m = 0;
    for (let k = Math.max(0, Math.floor((f * 0.985) / binHz)); k <= Math.min(A.length - 1, Math.ceil((f * 1.015) / binHz)); k++) {
      const r = A[k] * A[k] - (B ? B[k] * B[k] : 0);
      if (r > m) m = r;
    }
    return m;
  };
  const freqs = midis.map((m) => 440 * Math.pow(2, (m - 69) / 12));
  const isShared = (f, self) => freqs.some((g, j) => j !== self && (() => {
    const h = Math.round(f / g);
    return h >= 1 && Math.abs(1200 * Math.log2(f / (h * g))) < 30;
  })());
  // total new power on all the chord's harmonics, as the reference
  let total = 0;
  const seen = new Set();
  freqs.forEach((f) => { for (let h = 1; h * f < maxHz; h++) { const k = Math.round((h * f) / binHz / 2); if (!seen.has(k)) { seen.add(k); total += P(h * f); } } });
  const db = (x) => 10 * Math.log10(x + 1e-20);
  return freqs.map((f, i) => {
    const own = [];
    for (let h = 1; h <= 6 && h * f < maxHz; h++) if (!isShared(h * f, i)) own.push(h);
    if (own.some((h) => h <= 4)) {
      const e = own.reduce((s, h) => s + P(h * f), 0);
      const score = db(e) - db(total);
      return { midi: midis[i], present: score >= ownMinDb, score, min: ownMinDb, how: 'own' };
    }
    // every low harmonic is shared with a lower note: look for it standing out
    const lower = freqs.filter((g, j) => j !== i && g < f).sort((a, b) => a - b)[0];
    const ex = [];
    for (let h = 1; h <= 3 && h * f < maxHz; h++) {
      const F = h * f;
      const nb = Math.max(P(F - lower), P(F + lower));
      ex.push(db(P(F)) - db(nb));
    }
    const score = ex.length ? ex.reduce((s, v) => s + v, 0) / ex.length : -99;
    // An octave (or two) above a lower string sits on that string's even harmonics, which
    // are weak on a guitar; a fifth-type note sits on its strong 3rd/6th, so it needs more.
    const oct = Math.abs(Math.log2(f / lower) - Math.round(Math.log2(f / lower))) < 0.025;
    const min = oct ? excessOctaveMinDb : excessMinDb;
    return { midi: midis[i], present: score >= min, score, min, how: 'excess' };
  });
}
