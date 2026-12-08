// Give a song's tab its rhythm, from a recording (via Basic Pitch) or from a Songsterr track.
//
//   python3 tools/audio-notes.py song.mp3 > heard.json
//   node tools/rhythm-from-audio.js song.json heard.json [--out song-with-rhythm.json] [--wav check.wav] [--audio song.wav]
//   node tools/rhythm-from-audio.js song.json --songsterr notes.txt ...      (beat:midi.midi ... from a Songsterr track)
//
// song.json is a parts-format song ({title, parts, order}). The result adds
//   rhythm: {bpm, source, parts: {"Riff 1": {beats:[...], length}, ...}}
// --wav renders the tab, played in that rhythm, so you can listen and check it.
// With --audio (a 22.05 kHz mono wav of the recording) it's a stereo file: recording on the
// left, the tab played at the times it was matched on the right.
import fs from 'fs';
import { buildSong, buildPart } from '../src/practice.js';
import { rhythmFromRecording, songBeats } from '../src/rhythm.js';
import { encodeWav, decodeWav } from '../src/wav.js';
import { renderNotes } from '../test/synth.js';

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args.splice(i, 2)[1] : null; };
const out = opt('--out'), wav = opt('--wav'), audio = opt('--audio'), ss = opt('--songsterr'), shiftArg = opt('--shift');
const [songPath, heardPath] = args;
if (!songPath || (!heardPath && !ss)) { console.error('usage: rhythm-from-audio.js song.json heard.json|--songsterr notes.txt [--out f] [--wav f] [--audio f]'); process.exit(1); }

const def = JSON.parse(fs.readFileSync(songPath, 'utf8'));
const song = buildSong(def);
const parts = {};
for (const name of song.partNames) parts[name] = buildPart(song, name).notes;

function songsterrHeard(file) {
  // Songsterr: positions are already in beats. Treat them as seconds at 60 bpm, grid = every beat.
  const text = fs.readFileSync(file, 'utf8');
  const ev = text.split('\n').filter((l) => l.trim() && !l.startsWith('#')).join(' ').trim().split(/\s+/)
    .map((x) => { const [b, ms] = x.split(':'); return { b: +b, ms: ms.split('.').map(Number) }; });
  const notes = [];
  for (const e of ev) for (const m of e.ms) notes.push({ t: e.b, end: e.b + 0.25, midi: m, amp: 1 });
  const last = Math.ceil(ev[ev.length - 1].b) + 4;
  const m = /tempo=(\d+(?:\.\d+)?)/i.exec(text);
  return { notes, beats: Array.from({ length: last + 1 }, (_, i) => i), bpm: m ? +m[1] : 120, duration: last };
}

let r, bpm, source, heard;
const shiftOpt = shiftArg != null ? { shift: +shiftArg } : {};
if (ss) {
  // several Songsterr tabs (comma-separated): the first wins, others fill in parts it lacks or matches worse
  const runs = ss.split(',').map((f) => { const h = songsterrHeard(f); return { f, h, r: rhythmFromRecording(parts, h, { fixedGrid: true, maxGapSec: 8, ...shiftOpt }) }; });
  r = { ...runs[0].r, parts: {} };
  const used = {};
  for (const name of song.partNames) {
    let best = null;
    for (const x of runs) { const p = x.r.parts[name]; if (p && (!best || p.matched > best.p.matched + 0.02)) best = { p, f: x.f }; }
    if (best && !best.p.measured) { const o = runs.map((x) => x.r.parts[name]).find((p) => p && p.measured && p.beats.length === best.p.beats.length); if (o) best.p = { ...best.p, length: o.length, measured: true }; }
    if (best) { r.parts[name] = best.p; used[name] = best.f.replace(/^.*\//, '').replace(/\.txt$/, ''); }
  }
  bpm = runs[0].h.bpm;
  source = 'Songsterr: ' + Object.entries(used).map(([k, v]) => `${k} from ${v}`).join(', ');
} else {
  heard = JSON.parse(fs.readFileSync(heardPath, 'utf8'));
  r = rhythmFromRecording(parts, heard, shiftOpt);
  bpm = r.bpm;
  source = `recording ${heard.file || heardPath.replace(/^.*\//, '')} (Basic Pitch)`;
}
console.error(source);
console.error(`key shift: ${r.shift} semitones · tempo ≈ ${bpm} bpm`);
for (const name of song.partNames) {
  const p = r.parts[name];
  if (!p) { console.error(`  ${name}: NOT FOUND in the recording`); continue; }
  console.error(`  ${name}: found ${p.passes}× · ${Math.round(p.matched * 100)}% of notes matched · ${p.length} beats · ${p.beats.map((b) => +b.toFixed(3)).join(' ')}`);
}
const rhythm = { bpm, source, parts: Object.fromEntries(Object.entries(r.parts).map(([k, v]) => [k, { beats: v.beats.map((b) => +b.toFixed(3)), length: v.length, matched: v.matched }])) };
const sb = songBeats(song, rhythm);
if (!sb) console.error('  (some parts have no rhythm yet, so the whole-song timeline is incomplete)');
if (out) { fs.writeFileSync(out, JSON.stringify({ ...def, rhythm }, null, 1)); console.error(`wrote ${out}`); }
else process.stdout.write(JSON.stringify(rhythm));

if (wav) {
  const sr = 22050;
  if (audio && !ss) {
    // left: recording; right: the tab's notes at the times they were matched (unmatched notes left out)
    const rec = decodeWav(fs.readFileSync(audio));
    const notes = [];
    for (const name of Object.keys(r.found)) for (const p of r.found[name]) p.pairs.forEach((g, i) => {
      if (g < 0) return; const e = parts[name][i];
      for (const m of e.chord || [e.midi]) notes.push({ time: r.groups[g].t, midi: m });
    });
    notes.sort((a, b) => a.time - b.time);
    const syn = renderNotes(notes, { sr });
    const L = rec.samples || rec.channels?.[0] || rec;
    const n = Math.max(L.length, syn.length);
    const st = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) { st[2 * i] = (L[i] || 0) * 0.8; st[2 * i + 1] = (syn[i] || 0) * 1.4; }
    fs.writeFileSync(wav, Buffer.from(encodeStereo(st, sr)));
  } else if (sb) {
    const spb = 60 / bpm, notes = [];
    song.notes.forEach((n, i) => { for (const m of n.chord || [n.midi]) notes.push({ time: 0.3 + sb.at[i] * spb, midi: m, legato: n.technique === 'legato' }); });
    fs.writeFileSync(wav, Buffer.from(encodeWav(renderNotes(notes, { sr }), sr)));
  }
  console.error(`wrote ${wav}`);
}

function encodeStereo(inter, sr) {
  const n = inter.length, buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22); buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  let peak = 0; for (const v of inter) peak = Math.max(peak, Math.abs(v));
  const g = peak > 0.98 ? 0.98 / peak : 1;
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(inter[i] * g * 32767))), 44 + i * 2);
  return buf;
}
