import { NoteDetector } from '../src/detector.js';

/** Run the detector over a buffer in 128-sample chunks (like an AudioWorklet). */
export function runDetector(audio, opts = {}) {
  const det = new NoteDetector({ sampleRate: 48000, ...opts });
  const events = [];
  for (let i = 0; i < audio.length; i += 128) events.push(...det.process(audio.subarray(i, i + 128)));
  events.push(...det.finish());
  const cancelled = new Set(events.filter((e) => e.type === 'notecancel').map((e) => e.note));
  return { det, events, notes: events.filter((e) => e.type === 'noteon' && !cancelled.has(e.note)).map((e) => e.note) };
}

/** Score detected notes against the truth list [{time, midi}]. */
export function score(truth, notes, tolSec = 0.06) {
  const used = new Set();
  let correct = 0, wrongPitch = 0, missed = 0;
  const details = [];
  for (const t of truth) {
    const cand = notes.filter((n) => !used.has(n) && Math.abs(n.time - t.time) <= tolSec);
    if (!cand.length) { missed++; details.push({ t, result: 'missed' }); continue; }
    const hit = cand.find((n) => n.midi === t.midi) || cand[0];
    used.add(hit);
    if (hit.midi === t.midi) correct++;
    else { wrongPitch++; details.push({ t, got: hit.name, result: 'wrong' }); }
  }
  const extra = notes.filter((n) => !used.has(n));
  return { correct, wrongPitch, missed, extra: extra.length, extraNotes: extra, details };
}
