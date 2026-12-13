// Re-run the spot listener on a recording saved by web/spot.html ("Save recording"), and compare
// with what it said live and with your ✓/✗ answers.
//   node tools/spot-replay.js hearing-check.wav
import { readFileSync } from 'node:fs';
import { decodeWav } from '../src/wav.js';
import { SpotListener, heardMeant } from '../src/spot.js';

const file = process.argv[2];
if (!file) { console.error('usage: node tools/spot-replay.js <recording.wav>'); process.exit(1); }
const { samples, sampleRate, labels } = decodeWav(readFileSync(file));
if (!labels || !labels.notes) { console.error('no hearing-check labels in this WAV'); process.exit(1); }
const BEATS = { '26,27': [0, 0.25, 0.5, 2.5, 2.75, 3, 3.25, 3.5, 3.75, 4, 4.25, 4.5] }[labels.bars.join()]; // older recordings didn't store beats
const notes = labels.notes.map((n, index) => ({ ...n, index, technique: 'pick', chord: null, name: '', beat: n.beat ?? (BEATS ? BEATS[index] : undefined) }));
const l = new SpotListener({ sampleRate, notes });
const now = [];
for (let i = 0; i < samples.length; i += 128) { const t = l.process(samples.subarray(i, i + 128)); if (t) now.push(t); }
const code = (t) => t.verdicts.map((v) => (v.verdict === 'right' ? '●' : v.verdict === 'wrong' ? '✕' : v.verdict === 'skipped' ? '_' : '○')).join('');
console.log(`${labels.song} bars ${labels.bars.join('–')} · mic: ${labels.mic && labels.mic.label} · ${(samples.length / sampleRate).toFixed(0)} s`);
console.log(`live: ${labels.tries.length} tries · replay now: ${now.length} tries`);
for (const t of labels.tries) {
  const r = now.find((x) => x.heard.length && Math.abs(x.heard[0].time - t.at) < 0.5);
  const live = t.verdicts.map((v) => ({ r: '●', w: '✕', u: '○' }[v[0]])).join('');
  const meant = t.intent ? `meant ${t.intent.padEnd(11)} ${r ? (heardMeant(t.intent, r) ? '✓' : '✗') : '?'}` : `answer: ${t.answer || '-'}`;
  console.log(`try ${String(t.n).padStart(2)} @${t.at}s  live ${live}  now ${r ? code(r) : '(none)'}  ${meant}  heard: ${t.heard.map((h) => h[0]).join(' ')}`);
}
const withIntent = labels.tries.filter((t) => t.intent);
if (withIntent.length) {
  const score = (f) => { const a = withIntent.filter(f); const ok = a.filter((t) => { const r = now.find((x) => x.heard.length && Math.abs(x.heard[0].time - t.at) < 0.5); return r && heardMeant(t.intent, r); }); return `${ok.length}/${a.length}`; };
  console.log(`replay now: clean tries heard as clean ${score((t) => t.intent === 'clean')}, mistakes caught ${score((t) => t.intent !== 'clean')}`);
}
