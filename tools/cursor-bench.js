// Does the cursor jump to wrong places? Raw best guess vs LiveCursor (waits until sure).
//   node tools/cursor-bench.js <song.json> [how]
import { loadSong, perform, sameSpot } from './along-bench.js';
import { jumpFollow, LiveCursor } from '../src/jump-follow.js';
import { SpotListener } from '../src/spot.js';
import { renderNotes, noise, mixInto } from '../test/synth.js';

const song = loadSong(process.argv[2]);
const how = process.argv[3] || 'mix';
const notes = song.notes.map((n, k) => ({ ...n, index: k, bar: song.bars[k], beat: song.beatAt[k] }));
const near = (a, b) => a != null && [-1, 0, 1].some((d) => sameSpot(notes, a + d, b));
const tot = { raw: { ok: 0, badJumps: 0, jumps: 0 }, held: { ok: 0, badJumps: 0, blank: 0, jumps: 0 }, looks: 0 };
for (const [start, len] of [[1, 16], [26, 16], [40, 16]]) for (let s = 1; s <= (+process.env.N || 3); s++) {
  const perf = perform(song, start, start + len - 1, { how, seed: s });
  const audio = renderNotes(perf.plucks, { seed: s, tail: 4 }); mixInto(audio, noise(audio.length, 0.004, s), 0);
  const l = new SpotListener({ sampleRate: 48000, notes });
  const dets = []; const on = l.det.onEvent;
  l.det.onEvent = (ev) => { on(ev); if (ev.type === 'noteon') dets.push({ midi: ev.note.midi, time: ev.note.time, note: ev.note }); else if (ev.type === 'notecancel') { const k = dets.findIndex((d) => d.note === ev.note); if (k >= 0) dets.splice(k, 1); } };
  for (let i = 0; i < audio.length; i += 128) l.process(audio.subarray(i, i + 128));
  const real = perf.plucks.filter((p) => !p.ghost);
  const cur = new LiveCursor(process.env.PLAIN ? null : notes); let prevRaw = null, prevHeld = null;
  for (let k = 1; k <= dets.length; k++) {
    const { live, margin } = jumpFollow(notes, dets.slice(0, k), { near: process.env.PLAIN ? null : cur.shown });
    const raw = live[k - 1], held = cur.update(live, margin).index;
    const t = dets[k - 1].time; const done = real.filter((p) => p.time <= t + 0.03);
    if (!done.length) continue;
    const truth = done[done.length - 1].songIndex;
    tot.looks++;
    if (near(raw, truth)) tot.raw.ok++;
    if (near(held, truth)) tot.held.ok++; if (held == null) tot.held.blank++;
    const jumped = (a, b) => b != null && a != null && !(b - a >= 0 && b - a <= 3);
    if (jumped(prevRaw, raw)) tot.raw.jumps++; if (jumped(prevHeld, held)) tot.held.jumps++;
    if (jumped(prevRaw, raw) && !near(raw, truth)) tot.raw.badJumps++;
    if (jumped(prevHeld, held) && !near(held, truth)) tot.held.badJumps++;
    prevRaw = raw; prevHeld = held;
  }
}
const pc = (x) => `${Math.round(100 * x / tot.looks)}%`;
console.log(`${song.title} · ${how} · ${tot.looks} notes`);
console.log(`best guess shown at once:   on the right note ${pc(tot.raw.ok)}, jumps ${tot.raw.jumps} (to a wrong place ${tot.raw.badJumps})`);
console.log(`waits until sure (new):     on the right note ${pc(tot.held.ok)}, jumps ${tot.held.jumps} (to a wrong place ${tot.held.badJumps}), not shown yet ${pc(tot.held.blank)}`);
