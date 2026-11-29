// Proof 2 + 3 (synthetic version): riffs match the tab 5/5, also with a detuned string.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RIFF_A, RIFF_LEGATO, RIFF_HIGH, playTab } from './riffs.js';
import { runDetector } from './helpers.js';
import { compareToTab } from '../src/compare.js';
import { TuningEstimator } from '../src/tuning.js';
import { RiffCapture } from '../src/riff.js';
import { NoteDetector } from '../src/detector.js';
import { speech, mixInto, rms } from './synth.js';

function fiveTries(tab, opts = {}) {
  const tuning = new TuningEstimator();
  const results = [];
  for (let seed = 1; seed <= 5; seed++) {
    const { audio, expected } = playTab(tab, { seed, ...opts });
    const { notes } = runDetector(audio, { tuning });
    results.push(compareToTab(notes, expected, { tuning }));
  }
  return { results, tuning };
}

for (const [name, tab, opts] of [
  ['open-position riff', RIFF_A, {}],
  ['open-position riff, fast (150 ms per note)', RIFF_A, { step: 0.15 }],
  ['hammer-ons and pull-offs', RIFF_LEGATO, {}],
  ['high strings', RIFF_HIGH, {}],
]) {
  test(`riff capture matches the tab 5/5: ${name}`, () => {
    const { results } = fiveTries(tab, opts);
    results.forEach((r, i) => assert.ok(r.pass, `try ${i + 1}: ${r.summary}`));
  });
}

test('hammer-ons/pull-offs are reported as legato notes', () => {
  const { audio } = playTab(RIFF_LEGATO, { seed: 1 });
  const { notes } = runDetector(audio);
  assert.equal(notes.filter((n) => n.technique === 'legato').length, 2);
});

test('slightly detuned string (G 30 cents flat) does not break matching and is not flagged', () => {
  const { results, tuning } = fiveTries(RIFF_LEGATO, { detune: { 3: -30 } });
  results.forEach((r, i) => assert.ok(r.pass, `try ${i + 1}: ${r.summary}`));
  assert.equal(tuning.flags().length, 0);
});

test('badly detuned string (G 60 cents flat) still matches, and gets flagged', () => {
  const { results, tuning } = fiveTries(RIFF_LEGATO, { detune: { 3: -60 } });
  results.forEach((r, i) => assert.ok(r.pass, `try ${i + 1}: ${r.summary}`));
  const flags = tuning.flags();
  assert.equal(flags.length, 1);
  assert.equal(flags[0].string, 3);
  assert.ok(flags[0].cents < -45, `cents ${flags[0].cents}`);
});

test('whole guitar tuned 30 cents flat still matches', () => {
  const { results } = fiveTries(RIFF_A, { globalCents: -30 });
  results.forEach((r, i) => assert.ok(r.pass, `try ${i + 1}: ${r.summary}`));
});

// Known weak spot: talking right over a riff. Individual notes mostly survive, but a whole
// 11-note riff often has one slip (usually an octave error). This guards against regressions.
test('riff with quiet talking over it: at least 50 of 55 notes right across 5 tries', () => {
  let correct = 0;
  for (let seed = 1; seed <= 5; seed++) {
    const { audio, expected } = playTab(RIFF_A, { seed });
    const v = speech(audio.length / 48000, { amp: 0.1, seed: seed + 50 });
    mixInto(audio, v, 0, (rms(audio) * 10 ** (-12 / 20)) / rms(v));
    const r = compareToTab(runDetector(audio).notes, expected);
    correct += r.ops.filter((o) => o.type === 'match' || o.type === 'detuned').length;
  }
  assert.ok(correct >= 50, `${correct}/55`);
});

test('RiffCapture gives note list with times relative to the first note, and auto-stops', () => {
  const { audio } = playTab(RIFF_A, { seed: 1, tail: 2.5 });
  let done = null;
  const cap = new RiffCapture({ autoStopSilenceSec: 1.0, onDone: (r) => (done = r) });
  const det = new NoteDetector({ sampleRate: 48000, onEvent: (ev) => cap.handle(ev, det.time) });
  cap.start(0);
  for (let i = 0; i < audio.length; i += 128) { det.process(audio.subarray(i, i + 128)); cap.tick(det.time); }
  assert.ok(done, 'auto-stopped');
  assert.equal(done.length, 11);
  assert.equal(done[0].time, 0);
  assert.equal(done[0].name, 'E2');
  assert.ok(Math.abs(done[1].time - 0.28) < 0.08, `second note at ${done[1].time}`);
});
