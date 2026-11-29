// Two-string shapes on a real guitar (Aneesh's, in his room): cut from his tuning recording,
// keeping only takes that were really played as asked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decodeWav } from '../src/wav.js';
import { chordPresence } from '../src/spectral.js';
import { FOLLOW_DEFAULTS } from '../src/follow.js';

test('real guitar: both strings pass, one string alone does not', () => {
  const { sampleRate: sr, samples, labels } = decodeWav(readFileSync(new URL('./fixtures/real-shapes.wav', import.meta.url)));
  let F = 1; while (F < FOLLOW_DEFAULTS.windowSec * sr) F <<= 1;
  const at = (t) => samples.subarray(Math.round(t * sr), Math.round(t * sr) + F);
  const wrong = [];
  for (const k of labels.takes) {
    const r = chordPresence(at(k.t - 0.003 - F / sr), at(k.t + FOLLOW_DEFAULTS.chordLookSec), sr, k.shape);
    const pass = r.every((q) => q.present);
    if (pass !== k.both) wrong.push(`${k.step} @${k.t.toFixed(2)}: ${pass ? 'passed' : 'failed'} (${r.map((q) => q.score.toFixed(1)).join(', ')})`);
  }
  assert.equal(labels.takes.length, 17);
  assert.deepEqual(wrong, []);
});
