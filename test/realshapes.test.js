// Two-string shapes and chords on a real guitar (Aneesh's, in his room), cut from his tuning
// recordings (only takes that were really played as asked). Each take carries Basic Pitch's
// scores (computed in the browser), so the whole decision can be checked here:
// a clear spectrum check decides at once; anything borderline, and every chord, goes to
// Basic Pitch combined with the spectrum check (earVerdict).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decodeWav } from '../src/wav.js';
import { chordPresence, earVerdict } from '../src/spectral.js';
import { FOLLOW_DEFAULTS } from '../src/follow.js';

for (const [file, count] of [['real-shapes.wav', 16], ['real-shapes-2.wav', 37]]) {
  test(`real guitar (${file}): every string that rang passes, a missing one is caught`, () => {
    const { sampleRate: sr, samples, labels } = decodeWav(readFileSync(new URL(`./fixtures/${file}`, import.meta.url)));
    let F = 1; while (F < FOLLOW_DEFAULTS.windowSec * sr) F <<= 1;
    const at = (t) => samples.subarray(Math.round(t * sr), Math.round(t * sr) + F);
    const wrong = [];
    for (const k of labels.takes) {
      const spec = chordPresence(at(k.t - 0.003 - F / sr), at(k.t + FOLLOW_DEFAULTS.chordLookSec), sr, k.shape);
      const sure = k.shape.length === 2 && spec.every((r) => Math.abs(r.score - r.min) >= FOLLOW_DEFAULTS.chordSureDb);
      assert.ok(sure || k.bp, `${k.step} needs Basic Pitch scores`);
      const present = sure ? spec.map((r) => r.present) : earVerdict(k.bp, spec);
      const pass = present.every(Boolean);
      if (pass !== k.both) wrong.push(`${k.step} @${k.t.toFixed(2)}: ${pass ? 'passed' : 'failed'} by ${sure ? 'spectrum' : 'Basic Pitch'}`);
    }
    assert.equal(labels.takes.length, count);
    assert.deepEqual(wrong, []);
  });
}
