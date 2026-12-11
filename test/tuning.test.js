// Silent tuning check: the follower learns what each string is tuned to while you play.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RIFF_HIGH, RIFF_A, playTab } from './riffs.js';
import { TabFollower } from '../src/follow.js';
import { TuningEstimator } from '../src/tuning.js';

function runLoops(tab, opts, loops, tuning) {
  const { audio, expected } = playTab(tab, opts);
  const f = new TabFollower({ sampleRate: 48000, expected: Array.from({ length: loops }, () => expected).flat(), tuning });
  const evs = [];
  for (let r = 0; r < loops; r++) for (let i = 0; i < audio.length; i += 128) evs.push(...f.process(audio.subarray(i, i + 128)));
  return { f, evs, total: expected.length * loops };
}

test('a string 65 cents out: without the tuning check you get stuck, with it you get through', () => {
  for (const cents of [-65, 60]) {
    const off = runLoops(RIFF_HIGH, { seed: 1, detune: { 3: cents } }, 4, null);
    const on = runLoops(RIFF_HIGH, { seed: 1, detune: { 3: cents } }, 4, new TuningEstimator());
    assert.ok(off.f.index < off.total / 2, `without: got to ${off.f.index}`);
    assert.ok(on.f.index >= on.total * 0.7, `with: only got to ${on.f.index}/${on.total}`);
  }
});

test('the out-of-tune string is named, and in-tune strings are not', () => {
  const t = new TuningEstimator({ flagCents: 40 });
  runLoops(RIFF_HIGH, { seed: 2, detune: { 3: -65 } }, 4, t);
  const flags = t.flags();
  assert.deepEqual(flags.map((x) => x.string), [3]);
  assert.ok(flags[0].cents < -40);
});

test('playing a wrong fret on an in-tune guitar does not change the tuning', () => {
  const t = new TuningEstimator();
  const { audio, expected } = playTab(RIFF_A, { seed: 3 });
  // tab says one fret higher than what was played: every pluck is a semitone "flat"
  const wrongTab = expected.map((n) => ({ ...n, midi: n.midi + 1 }));
  const f = new TabFollower({ sampleRate: 48000, expected: wrongTab, tuning: t });
  for (let i = 0; i < audio.length; i += 128) f.process(audio.subarray(i, i + 128));
  for (const s of [1, 2, 3, 4, 5, 6]) assert.ok(Math.abs(t.offsetFor(s)) < 20, `string ${s}: ${t.offsetFor(s)}`);
});

test('the tuning is remembered between visits, and fresh playing soon outweighs it', () => {
  const a = new TuningEstimator();
  for (let i = 0; i < 10; i++) a.observeOnString(3, 55 - 0.6, 55);
  const b = new TuningEstimator();
  b.load(JSON.parse(JSON.stringify(a.save())));
  assert.equal(Math.round(b.stringOffset(3)), -60);
  // retuned since: a few in-tune notes win
  for (let i = 0; i < 5; i++) b.observeOnString(3, 55, 55);
  assert.equal(Math.round(b.stringOffset(3)), 0);
  b.load(null); b.load({ strings: { 3: ['x', 500] } }); // junk is ignored
});
