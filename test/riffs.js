// Example riffs (original, made up for testing) and a helper to "play" a tab.
import { parseTab } from '../src/tab.js';
import { renderNotes, rng, pluck, mixInto } from './synth.js';
import { midiToFreq } from '../src/notes.js';

export const RIFF_A = `
e|-----------------------------|
B|-----------------------------|
G|-----------------------------|
D|-----------2---2-4-----------|
A|-----0-3-----------3-0-------|
E|-0-3-------------------3-0---|
`;

export const RIFF_LEGATO = `
e|-------------------------|
B|-------------------------|
G|-------2h4-----4p2-------|
D|---2-4-------------4-2---|
A|-0-----------------------|
E|---------------------------|
`;

export const RIFF_HIGH = `
e|-------5-8-5---------------|
B|-5-8---------8-5-----------|
G|-----------------7-5-7-----|
D|---------------------------|
A|---------------------------|
E|---------------------------|
`;

/**
 * Render a tab as if played: one note per `step` seconds, human timing jitter,
 * per-string detune in cents (e.g. {3: -60} = G string 60 cents flat).
 */
export function playTab(tabText, { step = 0.28, jitter = 0.03, detune = {}, globalCents = 0, seed = 1, tail = 1 } = {}) {
  const { notes } = parseTab(tabText);
  const r = rng(seed);
  let t = 0.5;
  const played = notes.map((n) => {
    const time = t + (r() * 2 - 1) * jitter;
    t += step;
    return { time, midi: n.midi, cents: (detune[n.string] || 0) + globalCents, legato: n.technique === 'legato',
      amp: 0.18 + 0.12 * r() };
  });
  const audio = renderNotes(played, { tail, seed: seed * 31 });
  // chord shapes: the other strings ring along with the first one
  notes.forEach((n, i) => (n.chord || []).slice(1).forEach((m, j) => mixInto(audio,
    pluck(midiToFreq(m), { dur: step, amp: played[i].amp, seed: seed * 977 + i * 7 + j }), Math.round(played[i].time * 48000))));
  return { audio, expected: notes, played };
}
