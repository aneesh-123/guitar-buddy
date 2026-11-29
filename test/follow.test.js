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

test('two-string shapes need every string: both pass, either one alone does not', async () => {
  const { pluck, mixInto, noise, rng } = await import('./synth.js');
  const { midiToFreq, midiToName } = await import('../src/notes.js');
  for (const ch of [[40, 64], [47, 64], [50, 69], [45, 52]]) {
    for (const play of ['both', 'low', 'high']) {
      let hits = 0, partials = 0;
      for (let seed = 1; seed <= 6; seed++) {
        const r = rng(seed);
        const audio = new Float32Array(48000 * 2);
        const ms = play === 'both' ? ch : play === 'low' ? [ch[0]] : [ch[1]];
        ms.forEach((m, j) => mixInto(audio, pluck(midiToFreq(m), { dur: 1.4, amp: 0.15 + 0.2 * r(), seed: seed * 5 + j }), 24000 + Math.round(r() * 150)));
        mixInto(audio, noise(audio.length, 0.0005, seed), 0);
        const exp = [{ index: 0, string: 6, fret: 0, midi: ch[0], name: midiToName(ch[0]), technique: 'pick', chord: ch, at: [] }];
        const f = new TabFollower({ sampleRate: 48000, expected: exp });
        const evs = [];
        for (let i = 0; i < audio.length; i += 128) evs.push(...f.process(audio.subarray(i, i + 128)));
        if (evs.some((e) => e.type === 'hit')) hits++;
        if (evs.some((e) => e.type === 'partial')) partials++;
      }
      const name = ch.map(midiToName).join('+') + ' playing ' + play;
      if (play === 'both') assert.ok(hits >= 5, `${name}: only ${hits}/6 accepted`);
      else { assert.equal(hits, 0, `${name}: accepted ${hits}/6`); assert.ok(partials >= 5, `${name}: only ${partials}/6 told which string is missing`); }
    }
  }
});

test('Blinding Lights excerpt (two-string shapes, pull-offs) can be followed start to finish', async () => {
  const { SONGS } = await import('../web/songs.js');
  const { parseTab } = await import('../src/tab.js');
  const { pluck, mixInto, noise, rng } = await import('./synth.js');
  const { midiToFreq } = await import('../src/notes.js');
  const s = SONGS.find((x) => /Blinding/.test(x.title));
  if (!s) return;
  const { notes } = parseTab(s.tab);
  for (let seed = 1; seed <= 2; seed++) {
    const r = rng(seed);
    const step = 0.45;
    const audio = new Float32Array(Math.round((notes.length * step + 4) * 48000));
    // like a real guitar: each string rings on (up to 2 s) until that string is played again,
    // so e.g. the open D keeps ringing under the pull-off after the D + A shape
    const evs0 = [];
    notes.forEach((n, i) => (n.shape || [{ string: n.string, midi: n.midi }]).forEach((p) =>
      evs0.push({ t: 0.5 + i * step, string: p.string, midi: p.midi, legato: n.technique === 'legato' })));
    evs0.forEach((e, k) => {
      const next = evs0.slice(k + 1).find((x) => x.string === e.string);
      const dur = Math.min(2, (next ? next.t : e.t + 2) - e.t);
      mixInto(audio, pluck(midiToFreq(e.midi), { dur: Math.max(0.05, dur), amp: (0.18 + 0.1 * r()) * (e.legato ? 0.6 : 1), legato: e.legato, seed: seed * 100 + k }), Math.round(e.t * 48000));
    });
    mixInto(audio, noise(audio.length, 0.0005, seed), 0);
    const f = new TabFollower({ sampleRate: 48000, expected: notes });
    const evs = [];
    for (let i = 0; i < audio.length; i += 128) evs.push(...f.process(audio.subarray(i, i + 128)));
    assert.ok(f.done, `seed ${seed}: stuck at note ${f.index + 1} (${notes[f.index]?.name})`);
    assert.equal(evs.filter((e) => e.type === 'wrong' || e.type === 'partial').length, 0, evs.filter((e) => e.type === 'wrong' || e.type === 'partial').map((e) => `${e.type} at ${e.index + 1}`).join(', '));
  }
});
