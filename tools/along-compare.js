// Old reader vs the jump-follow prototype, on the same simulated playing.
//   node tools/along-compare.js <song.json|Bella> <how>
import { loadSong, perform, jumpFollow, sameSpot } from './along-bench.js';
import { SpotListener } from '../src/spot.js';
import { renderNotes, noise, mixInto } from '../test/synth.js';

const song = loadSong(process.argv[2] || 'Bella');
const how = process.argv[3] || 'clean';
const N = +(process.env.N || 3);
const notes = song.notes.map((n, k) => ({ ...n, index: k, bar: song.bars[k], beat: song.beatAt[k] }));
const maxBar = Math.max(...song.bars);
console.log(`${song.title} · ${how} · cursor on the right note (old -> new) · clean bars blamed (old -> new)`);
for (const len of [2, 8, 16]) for (const start of (process.env.STARTS || '1,26').split(',').map(Number)) {
  if (start + len - 1 > maxBar) continue;
  let oc = 0, nc = 0, looks = 0, ob = 0, nb = 0, slips = 0, oCaught = 0, nCaught = 0;
  for (let s = 1; s <= N; s++) {
    const perf = perform(song, start, start + len - 1, { how, seed: s });
    const audio = renderNotes(perf.plucks, { seed: s, tail: 5 }); mixInto(audio, noise(audio.length, 0.004, s), 0);
    const l = new SpotListener({ sampleRate: 48000, notes });
    const dets = []; const on = l.det.onEvent;
    l.det.onEvent = (ev) => { on(ev); if (ev.type === 'noteon') dets.push({ midi: ev.note.midi, time: ev.note.time, note: ev.note }); else if (ev.type === 'notecancel') { const k = dets.findIndex((d) => d.note === ev.note); if (k >= 0) dets.splice(k, 1); } };
    const oldAt = []; const tries = [];
    for (let i = 0; i < audio.length; i += 128) { const t = l.process(audio.subarray(i, i + 128)); if (t) tries.push(t); oldAt.push(l.position); }
    const real = perf.plucks.filter((p) => !p.ghost);
    const { path, live } = jumpFollow(notes, dets);
    // cursor: just after each real pluck is heard, is the reader on that note?
    for (const p of real) {
      const k = dets.findIndex((d) => Math.abs(d.time - p.time) < 0.06); if (k < 0) continue;
      looks++;
      const op = oldAt[Math.min(oldAt.length - 1, Math.floor((p.time + 0.3) * 48000 / 128))] - 1;
      if (sameSpot(notes, op, p.songIndex) || sameSpot(notes, op + 1, p.songIndex)) oc++;
      if (sameSpot(notes, live[k], p.songIndex)) nc++;
    }
    const wrongBars = new Set(real.filter((p) => p.wrong).map((p) => song.bars[p.songIndex]));
    const oldB = new Set(); for (const t of tries) { for (const v of t.verdicts) if (v.verdict === 'wrong' || v.verdict === 'skipped') oldB.add(song.bars[v.index]); for (const x of t.stray) oldB.add(song.bars[x.before]); }
    const newB = new Set(path.filter((q) => q.kind !== 'x' && !q.right).map((q) => song.bars[q.index]));
    // going back to retry is itself the clearest sign of a struggle: the bar you stopped in counts
    let prev = null; for (const q of path) { if (q.kind === 'x') continue; if (prev != null && q.kind === 'j' && q.index <= prev) newB.add(song.bars[Math.min(notes.length - 1, prev + 1)]); prev = q.index; }
    slips += wrongBars.size; oCaught += [...wrongBars].filter((b) => oldB.has(b)).length; nCaught += [...wrongBars].filter((b) => newB.has(b)).length;
    ob += [...oldB].filter((b) => !wrongBars.has(b)).length; nb += [...newB].filter((b) => !wrongBars.has(b)).length;
  }
  console.log(`${String(len).padStart(3)} bars from bar ${String(start).padStart(2)}: cursor ${Math.round(100 * oc / looks)}% -> ${Math.round(100 * nc / looks)}%   blamed ${(ob / N).toFixed(1)} -> ${(nb / N).toFixed(1)} bars   real slip bars caught ${oCaught}/${slips} -> ${nCaught}/${slips}`);
}
