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
      // The synthetic low E has a much stronger 4th harmonic than a real one (on Aneesh's
      // guitar it sits 7-12 dB lower), so low-E-alone vs E2+E4 is tested on real audio
      // instead (realshapes.test.js), and by the second opinion (Basic Pitch) in the browser.
      if (play === 'low' && ch[1] - ch[0] === 24) continue;
      if (play === 'both') assert.ok(hits >= 5, `${name}: only ${hits}/6 accepted`);
      else { assert.equal(hits, 0, `${name}: accepted ${hits}/6`); assert.ok(partials >= 5, `${name}: only ${partials}/6 told which string is missing`); }
    }
  }
});

function shapeThenB3() {
  return import('./synth.js').then(async ({ pluck, mixInto, noise }) => {
    const { midiToFreq } = await import('../src/notes.js');
    const sr = 48000, audio = new Float32Array(sr * 4);
    // E2+E4 at 0.5 s, then B3 at 1.0 s (before the second opinion has answered)
    for (const m of [40, 64]) mixInto(audio, pluck(midiToFreq(m), { dur: 0.5, amp: 0.25, seed: m }), sr * 0.5);
    mixInto(audio, pluck(midiToFreq(59), { dur: 1.5, amp: 0.25, seed: 9 }), sr * 1.0);
    mixInto(audio, noise(audio.length, 0.0005, 3), 0);
    const exp = [
      { index: 0, string: 6, fret: 0, midi: 40, name: 'E2', technique: 'pick', chord: [40, 64], at: [] },
      { index: 1, string: 2, fret: 0, midi: 59, name: 'B3', technique: 'pick', at: [] },
    ];
    return { sr, audio, exp };
  });
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test('a borderline shape waits for the second opinion, then catches up', async () => {
  const { midiToName } = await import('../src/notes.js');
  const { sr, audio, exp } = await shapeThenB3();
  for (const verdict of [[true, true], [true, false]]) {
    const asked = [], evs = [];
    let answer;
    const f = new TabFollower({ sampleRate: sr, expected: exp, onEvent: (e) => evs.push(e), chordSureDb: 99, // nothing is clear-cut
      chordJudge: (clip, rate, midis) => { asked.push({ len: clip.length / rate, midis }); return new Promise((r) => { answer = () => r(midis.map((m, i) => ({ midi: m, present: verdict[i] }))); }); } });
    for (let i = 0; i < sr * 1.5; i += 128) f.process(audio.subarray(i, i + 128));
    await tick();
    assert.equal(asked.length, 1, 'asked once, about the shape');
    assert.deepEqual(asked[0].midis, [40, 64]);
    assert.equal(f.index, 0, 'waits for the answer');
    answer(); await tick();
    for (let i = sr * 1.5; i < audio.length; i += 128) f.process(audio.subarray(i, i + 128));
    if (verdict[1]) {
      assert.ok(evs.some((e) => e.type === 'hit' && e.index === 0), 'shape accepted');
      assert.ok(evs.some((e) => e.type === 'hit' && e.index === 1), 'the B3 played meanwhile is still caught');
    } else {
      const p = evs.find((e) => e.type === 'partial');
      assert.ok(p && p.missing[0] === midiToName(64), 'told which string is missing');
      assert.equal(f.index, 0);
    }
  }
});

test('a clear shape moves on at once; the second opinion can still flag it afterwards', async () => {
  const { sr, audio, exp } = await shapeThenB3();
  for (const agrees of [true, false]) {
    const evs = [];
    let answer = null;
    const f = new TabFollower({ sampleRate: sr, expected: exp, onEvent: (e) => evs.push(e),
      chordJudge: (clip, rate, midis) => new Promise((r) => { answer = () => r(midis.map((m) => ({ midi: m, present: agrees || m === 40 }))); }) });
    for (let i = 0; i < sr * 0.9; i += 128) f.process(audio.subarray(i, i + 128));
    assert.equal(f.index, 1, 'moved on without waiting');
    for (let i = sr * 0.9; i < sr * 1.5; i += 128) f.process(audio.subarray(i, i + 128));
    await tick();
    assert.ok(answer, 'asked in the background');
    answer(); await tick();
    const doubt = evs.find((e) => e.type === 'doubt');
    if (agrees) assert.ok(!doubt);
    else { assert.ok(doubt && doubt.index === 0 && doubt.missing[0] === 'E4'); assert.equal(f.stats[0].partials, 1); }
    assert.ok(evs.some((e) => e.type === 'hit' && e.index === 1), 'B3 caught either way');
  }
});

test('full chords always get the second opinion, and every event says which strings rang', async () => {
  const { pluck, mixInto, noise } = await import('./synth.js');
  const { midiToFreq } = await import('../src/notes.js');
  const sr = 48000, audio = new Float32Array(sr * 2);
  const C = [48, 52, 55, 60, 64]; // C chord, x32010
  C.forEach((m, i) => mixInto(audio, pluck(midiToFreq(m), { dur: 1.2, amp: 0.12, seed: m }), sr * 0.5 + i * 400));
  mixInto(audio, noise(audio.length, 0.0005, 3), 0);
  const shape = [[5, 3], [4, 2], [3, 0], [2, 1], [1, 0]].map(([string, fret], i) => ({ string, fret, midi: C[i] }));
  const exp = [{ index: 0, string: 5, fret: 3, midi: 48, name: 'C3', technique: 'pick', chord: C, shape, at: [] }];
  const evs = [];
  let asked = 0;
  const f = new TabFollower({ sampleRate: sr, expected: exp, onEvent: (e) => evs.push(e),
    chordJudge: async (clip, rate, midis) => { asked++; return midis.map((m) => ({ midi: m, present: m !== 64 })); } });
  for (let i = 0; i < audio.length; i += 128) { f.process(audio.subarray(i, i + 128)); if (i % 4096 === 0) await tick(); }
  await tick();
  assert.equal(asked, 1);
  const p = evs.find((e) => e.type === 'partial');
  assert.ok(p, 'the missing high e is reported');
  assert.deepEqual(p.strings.map((q) => q.present), [true, true, true, true, false]);
  assert.equal(f.index, 0, 'waits for the chord to be played again');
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

for (const name of ['Luma Theme', 'Dracula']) {
  test(`${name} (converted from Songsterr) parses cleanly and can be followed start to finish`, async () => {
    const { SONGS } = await import('../web/songs.js');
    const { parseTab } = await import('../src/tab.js');
    const { pluck, mixInto, noise } = await import('./synth.js');
    const { midiToFreq } = await import('../src/notes.js');
    const s = SONGS.find((x) => x.title.includes(name));
    assert.ok(s, `${name} is in the song list`);
    const { notes, warnings } = parseTab(s.tab);
    assert.deepEqual(warnings, []);
    assert.ok(notes.length > 50);
    const step = 0.4;
    const audio = new Float32Array(Math.round((notes.length * step + 3) * 48000));
    notes.forEach((n, i) => mixInto(audio, pluck(midiToFreq(n.midi), { dur: step * 1.5, amp: 0.2 * (n.technique === 'legato' ? 0.6 : 1), legato: n.technique === 'legato', seed: i + 1 }), Math.round((0.5 + i * step) * 48000)));
    mixInto(audio, noise(audio.length, 0.0005, 7), 0);
    const f = new TabFollower({ sampleRate: 48000, expected: notes });
    const evs = [];
    for (let i = 0; i < audio.length; i += 128) evs.push(...f.process(audio.subarray(i, i + 128)));
    assert.ok(f.done, `stuck at note ${f.index + 1} (${notes[f.index]?.name})`);
    const bad = evs.filter((e) => e.type === 'wrong' || e.type === 'partial');
    assert.equal(bad.length, 0, bad.map((e) => `${e.type} at ${e.index + 1}`).join(', '));
  });
}

test('glide: a note it never hears (misheard or skipped) is stepped over when the next one is played', () => {
  const { audio, expected } = playTab(RIFF_A, { seed: 2 });
  // the tab says one more note than was played, at position 3: nothing will match it
  const ghost = { ...expected[3], midi: expected[3].midi + 5, technique: 'pick' };
  const exp = [...expected.slice(0, 3), ghost, ...expected.slice(3)].map((n, index) => ({ ...n, index }));
  const f = new TabFollower({ sampleRate: 48000, expected: exp, judgeAhead: 2, resync: false });
  for (let i = 0; i < audio.length; i += 128) f.process(audio.subarray(i, i + 128));
  assert.ok(f.done, `stuck at note ${f.index + 1}`);
  assert.equal(f.stats[3].unheard, true);
  assert.equal(f.stats.filter((s) => s.unheard).length, 1);
  // without glide (and without the old resync) it waits on that note
  const g = new TabFollower({ sampleRate: 48000, expected: exp, resync: false });
  for (let i = 0; i < audio.length; i += 128) g.process(audio.subarray(i, i + 128));
  assert.equal(g.index, 3);
});

test('a note a bit quieter than the one still ringing is heard (Gerudo bars 26-27, fast)', async () => {
  const { renderNotes, rng, noise, mixInto } = await import('./synth.js');
  const { parseTab } = await import('../src/tab.js');
  const { notes } = parseTab(`e|-5-4-5-----4-5-7-5-4-|-5-4-5--|
B|---------7-----------|--------|
G|---------------------|--------|
D|---------------------|--------|
A|---------------------|--------|
E|---------------------|--------|`);
  const beats = [0, .25, .5, 2.5, 2.75, 3, 3.25, 3.5, 3.75, 4, 4.25, 4.5];
  let clean = 0, wrongs = 0;
  const N = 10, spb = 60 / 90;
  for (let s = 1; s <= N; s++) {
    const r = rng(s * 7);
    const played = notes.map((n, i) => ({ time: 0.5 + beats[i] * spb + (r() * 2 - 1) * 0.02, midi: n.midi, cents: (r() * 2 - 1) * 12, amp: 0.12 + 0.15 * r() }));
    const audio = renderNotes(played, { seed: s });
    mixInto(audio, noise(audio.length, 0.004, s), 0);
    const f = new TabFollower({ sampleRate: 48000, expected: notes, detector: { aboveNoiseDb: 10 } });
    const evs = [];
    for (let i = 0; i < audio.length; i += 128) evs.push(...f.process(audio.subarray(i, i + 128)));
    const w = evs.filter((e) => e.type === 'wrong').length, m = evs.filter((e) => e.type === 'missed').length;
    wrongs += w;
    if (f.done && !w && !m) clean++;
  }
  assert.equal(wrongs, 0);
  assert.ok(clean >= 8, `only ${clean}/${N} clean (was 0/10 before the fix)`);
});
