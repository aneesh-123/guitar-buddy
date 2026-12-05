// "Hear it": plays notes with a simple synthesized plucked string (Karplus-Strong).
import { midiToFreq } from '../src/index.js';

const cache = new Map();

function pluckBuffer(ctx, midi) {
  const key = `${ctx.sampleRate}:${midi}`;
  if (cache.has(key)) return cache.get(key);
  const sr = ctx.sampleRate, dur = 1.8, n = Math.round(sr * dur);
  const buf = ctx.createBuffer(1, n, sr);
  const out = buf.getChannelData(0);
  const f = midiToFreq(midi);
  // y[i] = decay * average of the sample one period ago and the one before it.
  // The averaging adds half a sample of delay, so the period used is N - 0.5.
  const D = sr / f - 0.5;
  const at = (t) => { const k = Math.floor(t), fr = t - k; return out[k] + fr * (out[k + 1] - out[k]); };
  const decay = Math.pow(0.5, 1 / (f * (0.35 + 1.2 * Math.pow(110 / f, 0.5)))); // per period; low notes ring longer
  const start = Math.ceil(D) + 2;
  let prev = 0;
  for (let i = 0; i < start; i++) { prev = 0.6 * prev + 0.4 * (Math.random() * 2 - 1); out[i] = prev; }
  for (let i = start; i < n; i++) out[i] = decay * 0.5 * (at(i - D) + at(i - D - 1));
  // tiny fade in/out to avoid clicks
  for (let i = 0; i < 64; i++) out[i] *= i / 64;
  for (let i = 0; i < 2000; i++) out[n - 1 - i] *= i / 2000;
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  for (let i = 0; i < n; i++) out[i] *= 0.5 / (peak || 1);
  cache.set(key, buf);
  return buf;
}

/**
 * Play notes one after another.
 * @param {AudioContext} ctx
 * @param {Array<{midi:number, chord?:number[]|null}>} notes
 * @param {{secPerNote?:number, onNote?:(i:number)=>void, onEnd?:()=>void}} o
 * @returns {{stop:()=>void, endsAt:number}}  endsAt in ctx.currentTime seconds (incl. ring-out)
 */
export function playNotes(ctx, notes, { secPerNote = 0.6, beats = null, onNote, onEnd } = {}) {
  // beats (optional, one per note): play in rhythm, secPerNote = seconds per beat
  const at = []; let acc = 0;
  for (let i = 0; i < notes.length; i++) { at.push(acc); acc += beats ? beats[i] || 1 : 1; }
  const t0 = ctx.currentTime + 0.1;
  const gain = ctx.createGain();
  gain.gain.value = 0.8;
  gain.connect(ctx.destination);
  const srcs = [], timers = [];
  notes.forEach((n, i) => {
    for (const m of n.chord || [n.midi]) {
      const s = ctx.createBufferSource();
      s.buffer = pluckBuffer(ctx, m);
      s.connect(gain);
      s.start(t0 + at[i] * secPerNote);
      srcs.push(s);
    }
    if (onNote) timers.push(setTimeout(() => onNote(i), (0.1 + at[i] * secPerNote) * 1000));
  });
  const ring = 0.9;
  const endsAt = t0 + (beats ? acc : notes.length) * secPerNote + ring;
  timers.push(setTimeout(() => { gain.disconnect(); if (onEnd) onEnd(); }, (endsAt - ctx.currentTime) * 1000));
  let stopped = false;
  return {
    endsAt,
    stop() {
      if (stopped) return; stopped = true;
      timers.forEach(clearTimeout);
      const now = ctx.currentTime;
      gain.gain.setTargetAtTime(0, now, 0.03);
      srcs.forEach((s) => { try { s.stop(now + 0.15); } catch {} });
      setTimeout(() => { gain.disconnect(); if (onEnd) onEnd(); }, 200);
    },
  };
}
