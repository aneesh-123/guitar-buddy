// Run the detector over a recording:  node tools/analyze-wav.js take.wav [--tab riff.txt] [--debug]
import { readFileSync } from 'node:fs';
import { decodeWav } from '../src/wav.js';
import { NoteDetector, TuningEstimator, parseTab, compareToTab } from '../src/index.js';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
if (!file) { console.error('usage: node tools/analyze-wav.js <file.wav> [--tab tab.txt] [--debug]'); process.exit(1); }
const tabPath = args.includes('--tab') ? args[args.indexOf('--tab') + 1] : null;
const debug = args.includes('--debug');

const { sampleRate, samples } = decodeWav(readFileSync(file));
const tuning = new TuningEstimator();
const det = new NoteDetector({ sampleRate, tuning });
const events = [];
for (let i = 0; i < samples.length; i += 128) events.push(...det.process(samples.subarray(i, i + 128)));
events.push(...det.finish());
const cancelled = new Set(events.filter((e) => e.type === 'notecancel').map((e) => e.note));
const notes = events.filter((e) => e.type === 'noteon' && !cancelled.has(e.note)).map((e) => e.note);

console.log(`${file}: ${(samples.length / sampleRate).toFixed(1)} s at ${sampleRate} Hz, ${notes.length} notes`);
for (const e of events) {
  if (e.type === 'noteon' && !cancelled.has(e.note)) {
    const n = e.note;
    console.log(`  ${n.time.toFixed(3)}s  ${n.name.padEnd(4)} ${(n.cents >= 0 ? '+' : '') + n.cents}c  ${n.technique}${n.features.mode ? ' (' + n.features.mode + ')' : ''}  dur ${n.duration?.toFixed(2)}s`);
  } else if (debug && (e.type === 'rejected' || e.type === 'notecancel')) {
    console.log(`  ${(e.time).toFixed(3)}s  -- ${e.type}: ${e.reason}`);
  }
}
if (tabPath) {
  const { notes: expected, warnings } = parseTab(readFileSync(tabPath, 'utf8'));
  warnings.forEach((w) => console.log('tab warning:', w));
  const r = compareToTab(notes, expected, { tuning });
  console.log(r.pass ? 'PASS' : 'FAIL', '-', r.summary);
}
const snap = tuning.snapshot();
console.log('tuning:', `overall ${snap.globalCents}c`, snap.flags.map((f) => f.message).join(' '));
