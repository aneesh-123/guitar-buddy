// Synthetic audio for automated tests: plucked guitar notes, speech, singing.
// Not studio-realistic, but it has the properties the detector relies on
// (pluck = fast attack + steady decaying pitch; speech = slow swell + gliding pitch).
import { midiToFreq } from '../src/notes.js';

export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Add `src` into `dst` starting at sample `at`. */
export function mixInto(dst, src, at, gain = 1) {
  for (let i = 0; i < src.length && at + i < dst.length; i++) if (at + i >= 0) dst[at + i] += src[i] * gain;
}

/**
 * Plucked string, additive synthesis.
 * @param {number} freq
 * @param {object} o {sr, dur, amp, legato (no pick click, soft start), seed, pickNoise}
 */
export function pluck(freq, { sr = 48000, dur = 1.0, amp = 0.3, legato = false, seed = 7, pickNoise = 0.25, release = 0.01 } = {}) {
  const r = rng(seed);
  const n = Math.round(dur * sr);
  const out = new Float32Array(n);
  const B = 4e-5;
  const tau1 = 2.2 * Math.pow(82.4 / freq, 0.4);
  const pos = 0.12 + 0.1 * r();
  const harm = [];
  for (let k = 1; k * freq * Math.sqrt(1 + B * k * k) < 0.45 * sr && k <= 40; k++) {
    // low strings have a weak fundamental on real guitars
    const fundBoost = k === 1 ? (freq < 120 ? 0.5 : 1) : 1;
    harm.push({ k, a: (fundBoost * Math.abs(Math.sin(Math.PI * k * pos))) / Math.pow(k, 1.1),
      f: k * freq * Math.sqrt(1 + B * k * k), tau: tau1 / (1 + 0.25 * (k - 1)), ph: r() * 2 * Math.PI });
  }
  const norm = harm.reduce((s, h) => s + h.a * h.a, 0) ** 0.5;
  const attack = legato ? 0.003 * sr : 0.001 * sr;
  for (const h of harm) {
    const w = (2 * Math.PI * h.f) / sr;
    let ph = h.ph;
    let env = h.a / norm, bend = 0.002;
    const dEnv = Math.exp(-1 / (h.tau * sr)), dBend = Math.exp(-1 / (0.05 * sr));
    for (let i = 0; i < n; i++) {
      // tension modulation: pitch starts a few cents sharp and settles
      ph += w * (1 + bend);
      bend *= dBend;
      out[i] += env * Math.sin(ph);
      env *= dEnv;
    }
  }
  for (let i = 0; i < n; i++) {
    const env = i < attack ? i / attack : 1;
    const rel = i > n - release * sr ? (n - i) / (release * sr) : 1;
    out[i] *= amp * env * rel * 1.4;
  }
  if (!legato && pickNoise > 0) {
    const len = Math.round(0.004 * sr);
    let prev = 0;
    for (let i = 0; i < len; i++) {
      const w = r() * 2 - 1;
      out[i] += amp * pickNoise * (w - prev) * (1 - i / len);
      prev = w;
    }
  }
  return out;
}

const VOWELS = [
  [730, 1090, 2440], [270, 2290, 3010], [300, 870, 2240], [530, 1840, 2480], [570, 840, 2410], [660, 1720, 2410],
];

function resonator(fc, bw, sr) {
  const R = Math.exp((-Math.PI * bw) / sr);
  const a1 = -2 * R * Math.cos((2 * Math.PI * fc) / sr);
  const a2 = R * R;
  const g = 1 - R;
  let y1 = 0, y2 = 0;
  return (x) => { const y = g * x - a1 * y1 - a2 * y2; y2 = y1; y1 = y; return y; };
}

/** One voiced segment (vowel) with an f0 contour function cents(t). */
function vowel(dur, sr, f0, centsAt, { attack = 0.04, release = 0.05, amp = 0.2, vowelIdx = 0, r }) {
  const n = Math.round(dur * sr);
  const out = new Float32Array(n);
  const [F1, F2, F3] = VOWELS[vowelIdx % VOWELS.length];
  const r1 = resonator(F1, 90, sr), r2 = resonator(F2, 110, sr), r3 = resonator(F3, 160, sr);
  let ph = 0, jit = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    jit += (r() - 0.5) * 0.6; jit *= 0.995; // small random-walk jitter in cents
    const f = f0 * Math.pow(2, (centsAt(t) + jit) / 1200);
    ph += f / sr;
    if (ph >= 1) ph -= 1;
    const src = 2 * ph - 1 + (r() - 0.5) * 0.05; // sawtooth-ish glottal source + breath
    const y = r1(src) * 1.0 + r2(src) * 0.6 + r3(src) * 0.3;
    const a = t < attack ? 0.5 - 0.5 * Math.cos((Math.PI * t) / attack) : 1;
    const rl = t > dur - release ? Math.max(0, (dur - t) / release) : 1;
    out[i] = y * a * rl;
  }
  let e = 0; for (const x of out) e += x * x;
  const g = amp / Math.sqrt(e / n + 1e-12);
  for (let i = 0; i < n; i++) out[i] *= g;
  return out;
}

function burst(sr, amp, r) {
  const n = Math.round((0.006 + 0.008 * r()) * sr);
  const out = new Float32Array(n);
  let prev = 0;
  for (let i = 0; i < n; i++) { const w = r() * 2 - 1; out[i] = amp * (w - prev) * Math.exp(-i / (0.004 * sr)); prev = w; }
  return out;
}

/**
 * Talking: syllables with gliding pitch, slow swells, some plosive bursts.
 * @returns {Float32Array}
 */
export function speech(dur, { sr = 48000, f0 = 120, amp = 0.1, seed = 3 } = {}) {
  const r = rng(seed);
  const out = new Float32Array(Math.round(dur * sr));
  let t = 0.05 + 0.1 * r();
  while (t < dur - 0.3) {
    const sylDur = 0.12 + 0.2 * r();
    if (r() < 0.5) mixInto(out, burst(sr, amp * (0.4 + 0.8 * r()), r), Math.round(t * sr));
    const start = t + (r() < 0.5 ? 0.015 + 0.02 * r() : 0);
    const base = (r() * 5 - 2) * 100;
    const glide = (r() * 8 - 4) * 100; // cents over the syllable
    const v = vowel(sylDur, sr, f0, (tt) => base + (glide * tt) / sylDur, {
      attack: 0.03 + 0.04 * r(), release: 0.03 + 0.04 * r(), amp: amp * (0.6 + 0.6 * r()), vowelIdx: Math.floor(r() * 6), r });
    mixInto(out, v, Math.round(start * sr));
    t = start + sylDur + 0.02 + (r() < 0.15 ? 0.3 * r() : 0.08 * r());
  }
  return out;
}

/** Singing / humming: held notes with vibrato. */
export function singing(dur, { sr = 48000, amp = 0.1, seed = 5, f0 = 196 } = {}) {
  const r = rng(seed);
  const out = new Float32Array(Math.round(dur * sr));
  let t = 0.1;
  while (t < dur - 0.6) {
    const d = 0.4 + 0.6 * r();
    const step = Math.floor(r() * 12) - 5;
    const depth = 25 + 35 * r();
    const rate = 4.5 + 2 * r();
    const v = vowel(d, sr, f0 * Math.pow(2, step / 12),
      (tt) => depth * Math.min(1, tt / 0.15) * Math.sin(2 * Math.PI * rate * tt), {
        attack: 0.03 + 0.05 * r(), release: 0.05, amp: amp * (0.7 + 0.5 * r()), vowelIdx: Math.floor(r() * 6), r });
    if (r() < 0.4) mixInto(out, burst(sr, amp * 0.6, r), Math.round(t * sr));
    mixInto(out, v, Math.round((t + 0.01) * sr));
    t += d + 0.1 + 0.2 * r();
  }
  return out;
}

export function noise(n, amp, seed = 11) {
  const r = rng(seed);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = (r() * 2 - 1) * amp;
  return out;
}

/**
 * Render a list of guitar notes. Each {time, midi, legato?, cents?, amp?}.
 * A new note on the timeline cuts the previous one (like a single melody line).
 */
export function renderNotes(notes, { sr = 48000, tail = 1.0, seed = 21 } = {}) {
  const end = Math.max(...notes.map((n) => n.time)) + tail;
  const out = new Float32Array(Math.round(end * sr));
  const r = rng(seed);
  notes.forEach((n, i) => {
    const next = notes[i + 1];
    const dur = (next ? next.time : end) - n.time;
    const freq = midiToFreq(n.midi + (n.cents || 0) / 100);
    const amp = (n.amp ?? 0.25) * (n.legato ? 0.6 : 1);
    // before a hammer-on/pull-off the string keeps vibrating: short crossfade, no gap
    const release = next && next.legato ? 0.003 : 0.01;
    const p = pluck(freq, { sr, dur: Math.max(0.03, dur + (next && next.legato ? 0.003 : 0)), amp, legato: !!n.legato, release, seed: Math.floor(r() * 1e9) });
    mixInto(out, p, Math.round(n.time * sr));
  });
  return out;
}

export function rms(x) { let e = 0; for (const v of x) e += v * v; return Math.sqrt(e / x.length); }
