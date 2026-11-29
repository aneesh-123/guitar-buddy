// Prints accuracy numbers on synthetic audio: `npm run eval`
import { renderNotes, speech, singing, noise, mixInto, rng, rms } from '../test/synth.js';
import { runDetector, score } from '../test/helpers.js';
import { STANDARD_TUNING, midiToName } from '../src/notes.js';

const SR = 48000;
export function randomNotes(count, seed, { gap = [0.7, 1.4] } = {}) {
  const r = rng(seed);
  const notes = [];
  let t = 0.5;
  for (let i = 0; i < count; i++) {
    const s = 1 + Math.floor(r() * 6);
    const fret = Math.floor(r() * 13);
    notes.push({ time: +t.toFixed(3), midi: STANDARD_TUNING[s] + fret, string: s, fret, amp: 0.15 + 0.2 * r() });
    t += gap[0] + (gap[1] - gap[0]) * r();
  }
  return notes;
}

export function scene({ seed = 1, voiceDb = -6, voice = 'speech', count = 20, f0 = 120 } = {}) {
  const truth = randomNotes(count, seed);
  const g = renderNotes(truth, { sr: SR, seed: seed * 7 });
  const out = new Float32Array(g.length);
  mixInto(out, g, 0);
  if (voice) {
    const v = voice === 'speech' ? speech(g.length / SR, { sr: SR, f0, amp: 0.1, seed: seed * 13 })
      : singing(g.length / SR, { sr: SR, amp: 0.1, seed: seed * 13 });
    const gain = (rms(g) * Math.pow(10, voiceDb / 20)) / (rms(v) + 1e-9);
    mixInto(out, v, 0, gain);
  }
  mixInto(out, noise(out.length, 0.0005, seed), 0);
  return { truth, audio: out };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const rows = [];
  for (const [label, cfg] of [
    ['guitar only', { voice: null }],
    ['+ speech -12dB', { voiceDb: -12 }],
    ['+ speech -6dB', { voiceDb: -6 }],
    ['+ speech 0dB', { voiceDb: 0 }],
    ['+ high voice -6dB', { voiceDb: -6, f0: 210 }],
    ['+ singing -6dB', { voiceDb: -6, voice: 'singing' }],
  ]) {
    let c = 0, tot = 0, ex = 0, w = 0, mi = 0;
    for (let seed = 1; seed <= 5; seed++) {
      const { truth, audio } = scene({ seed, ...cfg });
      const s = score(truth, runDetector(audio).notes);
      c += s.correct; tot += truth.length; ex += s.extra; w += s.wrongPitch; mi += s.missed;
    }
    rows.push({ scene: label, correct: `${c}/${tot}`, wrongPitch: w, missed: mi, falseNotes: ex });
  }
  // voice alone
  for (const [label, gen] of [['speech alone 20s', speech], ['singing alone 20s', singing]]) {
    let ex = 0;
    const rejected = {};
    for (let seed = 1; seed <= 5; seed++) {
      const { events, notes } = runDetector(gen(20, { sr: SR, amp: 0.15, seed }));
      ex += notes.length;
      for (const e of events) if (e.type === 'rejected' || e.type === 'notecancel') rejected[e.reason] = (rejected[e.reason] || 0) + 1;
    }
    rows.push({ scene: label + ' x5', correct: '-', wrongPitch: '-', missed: '-', falseNotes: ex, rejected: JSON.stringify(rejected) });
  }
  console.table(rows);
}
