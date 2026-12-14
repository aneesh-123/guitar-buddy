// Same real playing, two settings: judged as a 2-bar exercise (learn.html) vs inside play-along
// on the whole song (learn-song.html). Uses a hearing-check recording from web/spot.html.
//   node tools/along-replay.js <recording.wav> <song.json>
import { readFileSync } from 'node:fs';
import { decodeWav } from '../src/wav.js';
import { SpotListener } from '../src/spot.js';
import { loadSong } from './along-bench.js';

const { samples, sampleRate, labels } = decodeWav(readFileSync(process.argv[2]));
const song = loadSong(process.argv[3]);
const BEATS = [0, 0.25, 0.5, 2.5, 2.75, 3, 3.25, 3.5, 3.75, 4, 4.25, 4.5];
const spotNotes = labels.notes.map((n, index) => ({ ...n, index, technique: 'pick', chord: null, name: '', beat: n.beat ?? BEATS[index] }));
const songNotes = song.notes.map((n, k) => ({ ...n, index: k, bar: song.bars[k], beat: song.beatAt[k] }));
const want = labels.tries.filter((t) => t.intent ? t.intent === 'clean' : t.answer === 'yes');
const sameIdx = []; // where bars 26–27's 12 notes occur in the whole song
for (let s = 0; s + 12 <= songNotes.length; s++) if (spotNotes.every((n, k) => songNotes[s + k].midi === n.midi)) sameIdx.push(s);

function run(notes) {
  const l = new SpotListener({ sampleRate, notes });
  const tries = [], pos = [];
  for (let i = 0; i < samples.length; i += 128) {
    const t = l.process(samples.subarray(i, i + 128)); if (t) tries.push(t);
    if (i % 2400 === 0) pos.push({ t: i / sampleRate, pos: l.position });
  }
  return { tries, pos };
}
const A = run(spotNotes), B = run(songNotes);
const near = (tries, t) => tries.find((x) => x.heard.length && Math.abs(x.heard[0].time - t.at) < 1.5);
let aGood = 0, bGood = 0, bBlame = 0, bFar = 0, bPlace = 0, cursorMoved = 0;
for (const t of want) {
  const a = near(A.tries, t), b = near(B.tries, t);
  if (a && a.good) aGood++;
  if (!b) continue;
  // in play-along, a try is clean when no bar was marked slipped
  const slipped = b.verdicts.filter((v) => v.verdict === 'wrong' || v.verdict === 'skipped').map((v) => songNotes[v.index].bar)
    .concat(b.stray.map((s) => songNotes[s.before].bar));
  if (!slipped.length) bGood++; else bBlame++;
  const rightAt = b.verdicts.filter((v) => v.verdict === 'right').map((v) => v.index);
  if (sameIdx.some((s) => rightAt.filter((i) => i >= s && i < s + 12).length >= 8)) bPlace++;
  bFar += b.heard.length;
  const p = B.pos.filter((x) => x.t >= t.at && x.t <= t.at + 6).map((x) => x.pos);
  if (p.some((x) => x > 0)) cursorMoved++;
}
console.log(`${want.length} clean tries of bars 26–27 (your real playing), bars 26–27's notes appear at song notes ${sameIdx.join(', ')}`);
console.log(`as a 2-bar exercise:  judged clean ${aGood}/${want.length}`);
console.log(`inside play-along:    no bar blamed ${bGood}/${want.length}, matched to a place where those notes are ${bPlace}/${want.length}, live cursor ever moved ${cursorMoved}/${want.length}`);

// the jump-follow prototype on the same real playing (detector notes only)
import { jumpFollow } from './along-bench.js';
{
  const l = new SpotListener({ sampleRate, notes: songNotes });
  const dets = []; const on = l.det.onEvent;
  l.det.onEvent = (ev) => { on(ev); if (ev.type === 'noteon') dets.push({ midi: ev.note.midi, time: ev.note.time, note: ev.note }); else if (ev.type === 'notecancel') { const k = dets.findIndex((d) => d.note === ev.note); if (k >= 0) dets.splice(k, 1); } };
  for (let i = 0; i < samples.length; i += 128) l.process(samples.subarray(i, i + 128));
  let placed = 0, clean = 0, liveOk = 0, liveN = 0;
  for (const t of want) {
    const end = labels.tries.find((x) => x.at > t.at + 0.5)?.at ?? t.at + 8;
    const hs = dets.filter((d) => d.time >= t.at - 0.5 && d.time < end - 0.3);
    const { path, live } = jumpFollow(songNotes, hs);
    const on = path.filter((q) => q.kind !== 'x');
    const inSpot = (i) => sameIdx.some((s) => i >= s && i < s + 12);
    if (on.length && on.filter((q) => inSpot(q.index)).length >= 0.8 * on.length) placed++;
    if (!on.some((q) => !q.right && inSpot(q.index))) clean++;
    live.forEach((i, k) => { if (k >= 3) { liveN++; if (inSpot(i)) liveOk++; } });
  }
  console.log(`jump-follow prototype: notes placed in bars 26–27 (or a repeat of them) ${placed}/${want.length}, nothing blamed ${clean}/${want.length}, live cursor inside those bars after the 3rd note ${Math.round(100 * liveOk / liveN)}%`);
}
