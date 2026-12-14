// Why does the play-along reader get lost on long stretches? A song-agnostic test bench.
// Simulates a player on any song (clean, or with the things learners really do), runs the real
// play-along listener (SpotListener on the whole song, as web/learn-song.js does), and measures:
//   cursor  - % of the time the live cursor sits on the note you're actually at (what you SEE)
//   lostAt  - how many notes in the cursor first fell behind for good
//   judged  - % of notes you played right that the final verdict calls right
//   blamed  - bars marked as slipped that you played cleanly
//   node tools/along-bench.js <song.json> [scenario] [bars...]
import { readFileSync } from 'node:fs';
import { buildSong } from '../src/practice.js';
import { SpotListener } from '../src/spot.js';
import { renderNotes, rng, noise, mixInto } from '../test/synth.js';
import { RHYTHMS } from '../web/rhythms.js';
import { BUILTIN_SONGS } from '../web/builtin-songs.js';

const SR = 48000;

export function loadSong(arg) {
  const b = BUILTIN_SONGS.find((s) => s.title.toLowerCase().includes(arg.toLowerCase()));
  const def = b || JSON.parse(readFileSync(arg, 'utf8'));
  return buildSong(def.rhythm || !RHYTHMS[def.title] ? def : { ...def, rhythm: RHYTHMS[def.title] });
}

/**
 * What the player does: a list of {songIndex, midi, time, amp} plucks (+ the truth of where they are).
 * how: clean | slips (a wrong note every ~10) | restarts (after a slip, go back 3 notes and replay)
 *      | hesitate (a 1.5 s think every ~12 notes) | ghosts (open strings ring along quietly)
 */
export function perform(song, from, to, { bpm = 70, how = 'clean', seed = 1 } = {}) {
  const r = rng(seed * 13 + 5);
  const idx = song.bars.map((b, i) => (b >= from && b <= to ? i : -1)).filter((i) => i >= 0);
  const spb = 60 / bpm;
  const plucks = [];
  let t = 0.8, lastBeat = song.beatAt[idx[0]];
  const hit = (i, midi, extra = {}) => plucks.push({ songIndex: i, midi, time: t + (r() * 2 - 1) * 0.02, cents: (r() * 2 - 1) * 12, amp: 0.1 + 0.18 * r(), ...extra });
  for (let k = 0; k < idx.length; k++) {
    const i = idx[k];
    // rests squeeze when you practise: at most 1 beat between notes
    t += Math.min(1, Math.max(0, song.beatAt[i] - lastBeat)) * spb; lastBeat = song.beatAt[i];
    if (how === 'hesitate' && k && k % 12 === 0) t += 1.5;
    const slip = (how === 'slips' || how === 'restarts' || how === 'mix') && k > 2 && r() < 0.1;
    if (slip) {
      hit(i, song.notes[i].midi + (r() < 0.5 ? 1 : -1), { wrong: true });
      if (how === 'restarts' || how === 'mix') { // go back a few notes and play on from there
        t += 0.6;
        for (let b = Math.max(0, k - 3); b <= k; b++) { t += spb * 0.5; hit(idx[b], song.notes[idx[b]].midi, { replay: true }); }
        continue;
      }
      continue;
    }
    hit(i, song.notes[i].midi);
    if ((how === 'ghosts' || how === 'mix') && r() < 0.25) { // an open string rings along (low E/A/D)
      plucks.push({ songIndex: null, midi: [40, 45, 50][Math.floor(r() * 3)], time: t + 0.05, amp: 0.04 + 0.04 * r(), ghost: true });
    }
  }
  return { plucks: plucks.sort((a, b) => a.time - b.time), idx };
}

/** Run the real listener over it, sampling the live cursor every 50 ms. */
export function listenAlong(song, perf, { seed = 1, notes = null } = {}) {
  const all = notes || song.notes.map((n, k) => ({ ...n, index: k, bar: song.bars[k], ...(song.beatAt ? { beat: song.beatAt[k] } : {}) }));
  const audio = renderNotes(perf.plucks, { seed, tail: 5 });
  mixInto(audio, noise(audio.length, 0.004, seed), 0);
  const l = new SpotListener({ sampleRate: SR, notes: all });
  const tries = [], cursor = [];
  let nextLook = 0;
  for (let i = 0; i < audio.length; i += 128) {
    const tr = l.process(audio.subarray(i, i + 128));
    if (tr) tries.push(tr);
    const now = i / SR;
    if (now >= nextLook) { nextLook += 0.05; cursor.push({ t: now, pos: l.position, heard: l.heard().length }); }
  }
  return { tries, cursor, all };
}

/** Score one run. */
export function score(song, perf, run) {
  const real = perf.plucks.filter((p) => !p.ghost);
  const lastT = real[real.length - 1].time;
  // truth: the note you're waiting to play next (song index) at each moment
  let onTrack = 0, looks = 0, lostAt = null;
  for (const c of run.cursor) {
    if (c.t < real[0].time + 0.3 || c.t > lastT + 0.3) continue;
    const done = real.filter((p) => p.time + 0.3 <= c.t);
    const want = done.length ? done[done.length - 1].songIndex + 1 : perf.idx[0];
    looks++;
    if (Math.abs(c.pos - want) <= 1) onTrack++;
    else if (lostAt == null) lostAt = perf.idx.indexOf(Math.min(want, perf.idx[perf.idx.length - 1]));
  }
  // final verdicts (all tries). Repeats in a song mean a right note can be matched to the same
  // notes elsewhere: count those as heard right, but say how many landed in the wrong place.
  const right = real.filter((p) => !p.wrong).length;
  const played = new Set(perf.idx);
  let rightV = 0, elsewhere = 0, wrongV = 0;
  const slippedBars = new Set();
  for (const t of run.tries) {
    for (const v of t.verdicts) {
      if (v.verdict === 'right') { rightV++; if (!played.has(v.index)) elsewhere++; }
      if (v.verdict === 'wrong' || v.verdict === 'skipped') { wrongV++; slippedBars.add(song.bars[v.index]); }
    }
    for (const s of t.stray || []) slippedBars.add(song.bars[s.before]);
  }
  const wrongBars = new Set(real.filter((p) => p.wrong).map((p) => song.bars[p.songIndex]));
  const blamed = [...slippedBars].filter((b) => !wrongBars.has(b));
  const caught = [...wrongBars].filter((b) => slippedBars.has(b)).length;
  return { cursor: looks ? onTrack / looks : 1, lostAt, notes: perf.idx.length, judged: right ? Math.min(1, rightV / right) : 1, elsewhere: rightV ? elsewhere / rightV : 0, blamed: blamed.length, slipBars: wrongBars.size, caught, bars: new Set(perf.idx.map((i) => song.bars[i])).size, tries: run.tries.length };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const song = loadSong(process.argv[2] || 'Bella');
  const how = process.argv[3] || 'clean';
  const bpm = +(process.env.BPM || 70);
  const N = +(process.env.N || 4);
  const maxBar = Math.max(...song.bars);
  console.log(`${song.title}: ${song.notes.length} notes, ${maxBar} bars. how=${how} bpm=${bpm}`);
  console.log('bars  start  notes  cursor-on-track  lost-after(notes)  judged-right (in wrong place)  slip-bars-caught  clean-bars-blamed');
  for (const len of [1, 2, 4, 8, 16]) {
    for (const start of process.env.STARTS ? process.env.STARTS.split(',').map(Number) : [1, Math.max(1, Math.floor(maxBar / 3))]) {
      if (start + len - 1 > maxBar) continue;
      const rs = [];
      for (let s = 1; s <= N; s++) {
        const perf = perform(song, start, start + len - 1, { bpm, how, seed: s });
        rs.push(score(song, perf, listenAlong(song, perf, { seed: s })));
      }
      const avg = (f) => rs.reduce((a, x) => a + f(x), 0) / rs.length;
      const lost = rs.map((x) => x.lostAt).filter((x) => x != null);
      console.log(`${String(len).padStart(4)}  ${String(start).padStart(5)}  ${String(rs[0].notes).padStart(5)}  ${(100 * avg((x) => x.cursor)).toFixed(0).padStart(14)}%  ${(lost.length ? `${lost.length}/${N} runs, ~${Math.round(lost.reduce((a, b) => a + b, 0) / lost.length)}` : 'never').padStart(17)}  ${(100 * avg((x) => x.judged)).toFixed(0).padStart(11)}% (${(100 * avg((x) => x.elsewhere)).toFixed(0)}%)  ${avg((x) => x.caught).toFixed(1)} of ${avg((x) => x.slipBars).toFixed(1)}  ${avg((x) => x.blamed).toFixed(1).padStart(8)} of ${rs[0].bars}`);
    }
  }
}

export { jumpFollow, JUMP_DEFAULTS } from '../src/jump-follow.js';

/** Same notes in the same place of a repeated part (e.g. Riff 4, first or second time) count as the same spot. */
export function sameSpot(notes, a, b, ctx = 3) {
  if (a === b) return true;
  for (let d = -ctx; d <= ctx; d++) { const x = notes[a + d], y = notes[b + d]; if (!x !== !y || (x && x.midi !== y.midi)) return false; }
  return true;
}
