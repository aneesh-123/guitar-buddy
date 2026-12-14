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

// ---------- prototype: "where am I?" as a search over the whole song (score following with jumps) ----------
// Every heard note asks: which note of the song is this most likely to be? Playing on to the next
// note is free, a note the mic missed costs a little, a slip costs a bit more, and jumping (starting
// mid-song, going back to retry, skipping ahead) costs a fixed amount. The cheapest story wins.
// Ideas from Nakamura et al., score following with errors and arbitrary repeats/skips.
export const JUMP_DEFAULTS = { unheard: 0.8, wrong: 1.5, extra: 1.0, jump: 3.0, start: 0.5, maxGap: 3, slipSemis: 4 };

export function jumpFollow(notes, heard, o = {}) {
  o = { ...JUMP_DEFAULTS, ...o };
  const N = notes.length;
  // a pitch far from the note (an open string ringing, an octave-low guess) is never a slip: only an extra
  const emit = (i, m) => (notes[i].midi === m || (notes[i].chord || []).includes(m) ? 0 : Math.abs(notes[i].midi - m) > o.slipSemis ? Infinity : o.wrong);
  let cost = new Float64Array(N).fill(o.start);
  const back = []; const live = [];
  for (let j = 0; j < heard.length; j++) {
    const m = heard[j].midi, next = new Float64Array(N).fill(Infinity), from = new Int32Array(N).fill(-1), kind = new Array(N);
    let best = 0; for (let i = 1; i < N; i++) if (cost[i] < cost[best]) best = i;
    for (let i = 0; i < N; i++) {
      // stay: this heard note is an extra (a ghost, a doubled pluck) — position doesn't move
      let c = cost[i] + o.extra, f = i, k = 'x';
      // step on 1..maxGap notes (gap-1 of them unheard)
      for (let g = 1; g <= o.maxGap && i - g >= 0; g++) { const v = cost[i - g] + (g - 1) * o.unheard + emit(i, m); if (v < c) { c = v; f = i - g; k = 's'; } }
      // jump from anywhere (start mid-song, go back and retry, skip ahead)
      const v = cost[best] + o.jump + emit(i, m); if (v < c) { c = v; f = best; k = 'j'; }
      if (j === 0) { const s = o.start + emit(i, m); if (s <= c) { c = s; f = -1; k = 'j'; } }
      next[i] = c; from[i] = f; kind[i] = k;
    }
    cost = next; back.push({ from, kind });
    let b = 0; for (let i = 1; i < N; i++) if (cost[i] < cost[b]) b = i;
    live.push(b); // the live cursor: best guess right now, no hindsight
  }
  // hindsight: trace the cheapest story back
  const path = new Array(heard.length);
  let i = 0; for (let k = 1; k < N; k++) if (cost[k] < cost[i]) i = k;
  for (let j = heard.length - 1; j >= 0; j--) {
    const { from, kind } = back[j];
    path[j] = { index: i, kind: kind[i], right: kind[i] !== 'x' && emit(i, heard[j].midi) === 0 };
    i = kind[i] === 'x' ? i : from[i];
  }
  return { path, live };
}

/** Same notes in the same place of a repeated part (e.g. Riff 4, first or second time) count as the same spot. */
export function sameSpot(notes, a, b, ctx = 3) {
  if (a === b) return true;
  for (let d = -ctx; d <= ctx; d++) { const x = notes[a + d], y = notes[b + d]; if (!x !== !y || (x && x.midi !== y.midi)) return false; }
  return true;
}
