// Single-note check ("show a string+fret, play it") and follow-the-tab mode.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { batch } from '../tools/eval-single.js';
import { RIFF_A, RIFF_LEGATO, playTab } from './riffs.js';
import { TabFollower } from '../src/follow.js';

test('right note is accepted (quiet room, and with a string 30 cents flat)', () => {
  assert.equal(batch(25, { play: 'right' }).hits, 25);
  assert.equal(batch(25, { play: 'right', detuneCents: -30 }, 100).hits, 25);
});

test('right note with talking 6 dB quieter is accepted at least 23/25', () => {
  const b = batch(25, { play: 'right', voiceDb: -6 }, 200);
  assert.ok(b.hits >= 23, `${b.hits}/25`);
});

test('one fret, two frets, or an octave off is never accepted (quiet room)', () => {
  for (const play of ['fret', 'two', 'octave']) {
    const b = batch(25, { play }, 300);
    assert.equal(b.hits, 0, `${play}: ${b.hits} false passes`);
    assert.ok(b.wrongs >= 23, `${play}: only ${b.wrongs}/25 reported as wrong`);
  }
});

test('follow mode walks through a whole riff, including hammer-ons and pull-offs', () => {
  for (const tab of [RIFF_A, RIFF_LEGATO]) {
    for (let seed = 1; seed <= 3; seed++) {
      const { audio, expected } = playTab(tab, { seed });
      const f = new TabFollower({ sampleRate: 48000, expected });
      const evs = [];
      for (let i = 0; i < audio.length; i += 128) evs.push(...f.process(audio.subarray(i, i + 128)));
      assert.ok(f.done, `seed ${seed}: stuck at note ${f.index + 1}`);
      assert.equal(evs.filter((e) => e.type === 'wrong').length, 0);
    }
  }
});

test('every built-in song can be followed start to finish (clean and with background noise)', async () => {
  const { SONGS } = await import('../web/songs.js');
  const { noise, mixInto } = await import('./synth.js');
  for (const s of SONGS) {
    for (const noisy of [false, true]) {
      const { audio, expected } = playTab(s.tab, { seed: 1, step: 0.45 });
      if (noisy) mixInto(audio, noise(audio.length, 0.01, 7), 0);
      const f = new TabFollower({ sampleRate: 48000, expected });
      const evs = [];
      for (let i = 0; i < audio.length; i += 128) evs.push(...f.process(audio.subarray(i, i + 128)));
      assert.ok(f.done, `${s.title}${noisy ? ' + noise' : ''}: stuck at note ${f.index + 1}`);
      assert.equal(evs.filter((e) => e.type === 'wrong' || e.type === 'missed').length, 0, s.title);
    }
  }
});

test('soft notes (12 dB quieter, no clear pluck) are still caught, without extra wrong notes', async () => {
  const { SONGS } = await import('../web/songs.js');
  const { parseTab } = await import('../src/tab.js');
  const { renderNotes, rng, noise, mixInto } = await import('./synth.js');
  let missed = 0, total = 0;
  for (const s of SONGS.slice(0, 3)) {
    const { notes } = parseTab(s.tab);
    const r = rng(5);
    const played = notes.map((n, i) => ({ time: 0.5 + i * 0.5, midi: n.midi, legato: n.technique === 'legato',
      amp: (0.18 + 0.12 * r()) * (r() < 0.4 ? 0.25 : 1) }));
    const audio = renderNotes(played, { tail: 1, seed: 3 });
    mixInto(audio, noise(audio.length, 0.002, 9), 0);
    const f = new TabFollower({ sampleRate: 48000, expected: notes, detector: { aboveNoiseDb: 14 } });
    const evs = [];
    for (let i = 0; i < audio.length; i += 128) evs.push(...f.process(audio.subarray(i, i + 128)));
    missed += evs.filter((e) => e.type === 'missed').length;
    total += notes.length;
    assert.equal(evs.filter((e) => e.type === 'wrong').length, 0, s.title);
  }
  assert.ok(missed <= 3, `${missed}/${total} notes missed`);
});

test('a note left ringing does not count as the next note, even when the tab repeats it', async () => {
  const { pluck, mixInto, noise } = await import('./synth.js');
  const { midiToFreq, midiToName } = await import('../src/notes.js');
  for (const [m1, m2] of [[64, 64], [52, 52], [45, 57], [57, 64], [40, 52]]) {
    const audio = new Float32Array(48000 * 4);
    mixInto(audio, pluck(midiToFreq(m1), { dur: 3.6, amp: 0.3, seed: m1 }), 24000);
    mixInto(audio, noise(audio.length, 0.0005, 3), 0);
    const exp = [m1, m2].map((m, i) => ({ index: i, string: 1, fret: 0, midi: m, name: midiToName(m), technique: 'pick', chord: null }));
    const f = new TabFollower({ sampleRate: 48000, expected: exp });
    for (let i = 0; i < audio.length; i += 128) f.process(audio.subarray(i, i + 128));
    assert.equal(f.index, 1, `${midiToName(m1)} ringing was taken as ${midiToName(m2)}`);
  }
});
