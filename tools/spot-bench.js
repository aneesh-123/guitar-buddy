// Test bench for the spot tutor's hearing: simulated tries at Gerudo Valley bars 26–27
// (clean, and with the mistakes people make there), judged by SpotListener.
//   node tools/spot-bench.js [takesPerCase=20]
// Goal: clean tries judged good >= 98%, a wrong note named at the right place, nothing blamed
// on a clean try.
import { SpotListener, alignTry } from '../src/spot.js';
import { renderNotes, rng, noise, mixInto } from '../test/synth.js';

// bars 26–27: e5 4 5 | B7 e4 5 7 5 4 | e5 4 5  (string, fret, midi), beats from the song's rhythm
export const BARS_26_27 = [
  [1, 5, 69], [1, 4, 68], [1, 5, 69], [2, 7, 66], [1, 4, 68], [1, 5, 69],
  [1, 7, 71], [1, 5, 69], [1, 4, 68], [1, 5, 69], [1, 4, 68], [1, 5, 69],
].map(([string, fret, midi], index) => ({ index, string, fret, midi, technique: 'pick', chord: null, name: '', bar: index < 9 ? 26 : 27, beat: [0, 0.25, 0.5, 2.5, 2.75, 3, 3.25, 3.5, 3.75, 4, 4.25, 4.5][index] }));
export const BEATS_26_27 = [0, 0.25, 0.5, 2.5, 2.75, 3, 3.25, 3.5, 3.75, 4, 4.25, 4.5];

/** Render one try. mistake: {kind:'wrong', at, midi} | {kind:'skip', at} | {kind:'extra', at, midi} */
export function renderTry({ bpm = 80, seed = 1, mistake = null, loud = [0.12, 0.27], jitter = 0.02, cents = 12, noiseAmp = 0.004, notes = BARS_26_27, beats = BEATS_26_27 } = {}) {
  const r = rng(seed * 7 + 3);
  const spb = 60 / bpm;
  let played = notes.map((n, i) => ({ time: 0.6 + beats[i] * spb + (r() * 2 - 1) * jitter, midi: n.midi, cents: (r() * 2 - 1) * cents, amp: loud[0] + (loud[1] - loud[0]) * r() }));
  if (mistake && mistake.kind === 'wrong') played[mistake.at].midi = mistake.midi;
  if (mistake && mistake.kind === 'skip') played = played.filter((_, i) => i !== mistake.at);
  if (mistake && mistake.kind === 'extra') {
    const a = played[mistake.at], b = played[mistake.at + 1];
    played.splice(mistake.at + 1, 0, { ...a, time: (a.time + b.time) / 2, midi: mistake.midi });
  }
  const audio = renderNotes(played, { seed, tail: 4 });
  if (noiseAmp) mixInto(audio, noise(audio.length, noiseAmp, seed), 0);
  return audio;
}

/** Run a listener over audio; returns the tries it finished. */
export function listen(audio, notes = BARS_26_27, o = {}) {
  const l = new SpotListener({ sampleRate: 48000, notes, ...(process.env.DET ? { detector: JSON.parse(process.env.DET) } : {}), ...o });
  const tries = [];
  for (let i = 0; i < audio.length; i += 128) { const t = l.process(audio.subarray(i, i + 128)); if (t) tries.push(t); }
  return tries;
}

const MISTAKES = [
  { name: 'G# for A (note 3)', m: { kind: 'wrong', at: 2, midi: 68 } },
  { name: 'B7 a fret high (B8)', m: { kind: 'wrong', at: 3, midi: 67 } },
  { name: 'B7 a fret low (B6)', m: { kind: 'wrong', at: 3, midi: 65 } },
  { name: 'e7 as e6 (note 7)', m: { kind: 'wrong', at: 6, midi: 70 } },
  { name: 'A for G# (note 11)', m: { kind: 'wrong', at: 10, midi: 69 } },
  { name: 'stray open E string after note 6', m: { kind: 'extra', at: 5, midi: 64 } },
  { name: 'skipped note 5', m: { kind: 'skip', at: 4 } },
];

export function bench(N = 20, bpms = [50, 70, 90, 110, 130]) {
  const rows = [];
  for (const bpm of bpms) {
    let good = 0, blamed = 0, unsure = 0, one = 0;
    for (let s = 1; s <= N; s++) {
      const tries = listen(renderTry({ bpm, seed: s }));
      const t = tries[0];
      if (tries.length === 1) one++;
      if (t && t.good) good++;
      if (t && t.wrong.length) blamed++;
      if (t && !t.good && process.env.V) console.log(bpm, s, JSON.stringify(t.verdicts.map(v=>v.verdict[0]+(v.heard??'')).join(' ')), t.heard.map(h=>h.midi+h.from[0]).join(' '));
      if (t && t.unsure) unsure++;
    }
    rows.push({ case: `clean ${bpm} bpm`, judgedGood: `${good}/${N}`, blamedSomething: blamed, unsure, oneTry: `${one}/${N}` });
  }
  for (const { name, m } of MISTAKES) {
    for (const bpm of [60, 100]) {
      let caught = 0, exact = 0, falseBlame = 0;
      for (let s = 1; s <= N; s++) {
        const t = listen(renderTry({ bpm, seed: 100 + s, mistake: m }))[0];
        if (!t) continue;
        if (!t.good) caught++;
        if (m.kind === 'wrong' && t.wrong.includes(m.at)) exact++;
        if (m.kind === 'wrong' && t.wrong.some((k) => k !== m.at)) falseBlame++;
        if (m.kind === 'extra' && t.wrong.length) falseBlame++;
        if (m.kind === 'extra' && t.stray.some((x) => x.before === m.at + 1)) exact++;
      }
      rows.push({ case: `${name}, ${bpm} bpm`, notGood: `${caught}/${N}`, namedRightNote: m.kind !== 'skip' ? `${exact}/${N}` : '- (forgiven: could be the mic)', blamedOtherNote: falseBlame });
    }
  }
  return rows;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const N = +process.argv[2] || 20;
  console.table(bench(N));
}
