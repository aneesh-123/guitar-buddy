// Learn in sections: phrase splitting, the step plan, and following a phrase on a loop.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTab } from '../src/tab.js';
import { SectionPlan, splitPhrases } from '../src/sections.js';
import { TabFollower } from '../src/follow.js';
import { renderNotes, rng, pluck, mixInto } from './synth.js';
import { midiToFreq } from '../src/notes.js';
import { SONGS } from '../web/songs.js';

test('every built-in song splits into short phrases that cover it in order', () => {
  for (const s of SONGS) {
    const { notes } = parseTab(s.tab);
    const ph = splitPhrases(notes, s.tab);
    assert.ok(ph.length >= 2, s.title);
    assert.equal(ph[0].start, 0);
    assert.equal(ph[ph.length - 1].end, notes.length);
    ph.forEach((p, i) => {
      if (i) assert.equal(p.start, ph[i - 1].end, `${s.title}: gap before phrase ${i + 1}`);
      const len = p.end - p.start;
      assert.ok(len >= 3 && len <= 9, `${s.title}: phrase ${i + 1} has ${len} notes`);
      assert.notEqual(notes[p.start].technique, 'legato', `${s.title}: phrase ${i + 1} starts on a hammer-on`);
    });
  }
});

test('steps go phrase 1, 2, 1-2, 3, 1-3 ... and end with the whole song', () => {
  const s = SONGS[0];
  const { notes } = parseTab(s.tab);
  const plan = new SectionPlan(notes, s.tab);
  assert.deepEqual(plan.steps.map((x) => x.short), ['1', '2', '1-2', '3', '1-3', '4', '1-4']);
  const last = plan.steps[plan.steps.length - 1];
  assert.equal(last.label, 'Whole song');
  assert.equal(last.end - last.start, notes.length);
});

test('a step needs 2 good runs; one slip is forgiven, three are not; "count it" counts', () => {
  const s = SONGS[0];
  const { notes } = parseTab(s.tab);
  const plan = new SectionPlan(notes, s.tab);
  const n = plan.slice().length;
  const stats = (bad) => Array.from({ length: n }, (_, k) => ({ tries: k < bad ? 2 : 1, missed: false }));
  assert.equal(plan.recordRun(stats(3)).good, false);
  assert.equal(plan.recordRun(stats(1)).good, true);
  assert.equal(plan.stepIndex, 0);
  const r = plan.recordRun(stats(4), [], { forceGood: true });
  assert.ok(r.passed && r.advanced);
  assert.equal(plan.stepIndex, 1);
});

/** Play a list of notes (one every `step` s), `times` times in a row, as one recording. */
function playLoop(list, times, { step = 0.45, seed = 1 } = {}) {
  const r = rng(seed);
  let t = 0.5;
  const played = [];
  for (let k = 0; k < times; k++) {
    for (const n of list) {
      played.push({ time: t + (r() * 2 - 1) * 0.03, midi: n.midi, cents: 0, legato: n.technique === 'legato', amp: 0.18 + 0.12 * r(), extra: (n.chord || []).slice(1) });
      t += step;
    }
    t += 0.4; // a short breath before going round again
  }
  const audio = renderNotes(played, { tail: 1, seed: seed * 31 });
  played.forEach((p, i) => p.extra.forEach((m, j) => mixInto(audio, pluck(midiToFreq(m), { dur: step + 0.3, amp: p.amp, seed: seed * 911 + i * 5 + j }), Math.round(p.time * 48000))));
  return audio;
}

test('looping a phrase and then moving on works with one listener (every built-in song, first 3 steps)', () => {
  for (const s of SONGS) {
    const { notes } = parseTab(s.tab);
    const plan = new SectionPlan(notes, s.tab);
    const f = new TabFollower({ sampleRate: 48000, expected: plan.slice() });
    let bad = 0;
    f.onEvent = (ev) => {
      if (ev.type === 'wrong' || ev.type === 'missed') bad++;
      if (ev.type === 'done') {
        const r = plan.recordRun(f.stats);
        if (r.advanced) f.setExpected(plan.slice()); else f.restart(0);
      }
    };
    for (let stepNo = 0; stepNo < 3; stepNo++) {
      const startStep = plan.stepIndex;
      const st = plan.steps[startStep];
      const audio = playLoop(plan.slice(), 2, { seed: stepNo + 1 });
      for (let i = 0; i < audio.length; i += 128) f.process(audio.subarray(i, i + 128));
      assert.ok(st.passed, `${s.title}: step ${st.label} didn't pass after 2 clean loops`);
      assert.equal(st.runs.length, 2, `${s.title}: step ${st.label} took ${st.runs.length} runs`);
    }
    assert.equal(bad, 0, `${s.title}: ${bad} wrong/missed notes on clean playing`);
  }
});
