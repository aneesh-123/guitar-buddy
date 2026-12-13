// Practice assistant: song parts, what you said, judging passes, progress, finding you after a jump.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSong, buildPart, sectionAt, partRange, barRange, parseCommand, slipsIn, isClean, Progress, locate, troubleBars, encodeSong, decodeSong } from '../src/practice.js';
import { SONGS } from '../web/songs.js';

// a small made-up song in the parts format (not a real tab)
const DEF = {
  title: 'Test song',
  parts: {
    Intro: 'e|-0-1-3-|\nB|-------|\nG|-------|\nD|-------|\nA|-------|\nE|-------|',
    'Riff 1': 'e|-------|-------|\nB|-1-3-1-|-0-1-0-|\nG|-------|-------|\nD|-------|-------|\nA|-------|-------|\nE|-------|-------|',
    'Riff 2': 'e|-----------|\nB|-----------|\nG|-0h2p0-2-4-|\nD|-----------|\nA|-----------|\nE|-----------|',
    Chords: 'e|-0-0-|\nB|-1-1-|\nG|-0-0-|\nD|-----|\nA|-----|\nE|-----|',
  },
  order: ['Intro', 'Riff 1', 'Riff 2', 'Riff 1'],
  extra: ['Chords'],
};
const song = buildSong(DEF);

test('parts in play order become note ranges, repeats included, bars counted across the song', () => {
  assert.equal(song.notes.length, 3 + 6 + 5 + 6);
  assert.deepEqual(song.sections.map((s) => [s.name, s.start, s.end]), [['Intro', 0, 3], ['Riff 1', 3, 9], ['Riff 2', 9, 14], ['Riff 1', 14, 20]]);
  assert.deepEqual(song.partNames, ['Intro', 'Riff 1', 'Riff 2']);
  assert.deepEqual(song.extra, ['Chords']);
  assert.equal(sectionAt(song, 15).name, 'Riff 1');
  assert.deepEqual(partRange(song, 'Riff 1'), { start: 3, end: 9 });
  assert.deepEqual([song.bars[0], song.bars[3], song.bars[6], song.bars[9], song.bars[19]], [1, 2, 3, 4, 6]);
  assert.deepEqual(barRange(song, 2, 3), { start: 3, end: 9 });
  assert.equal(buildPart(song, 'Chords').notes.length, 2);
  assert.equal(song.notes[10].technique, 'legato');
});

test('built-in songs without parts get one part per tab line', () => {
  const ode = buildSong(SONGS.find((s) => /ode to joy/i.test(s.title)));
  assert.deepEqual(ode.partNames, ['Line 1', 'Line 2']);
  assert.equal(ode.notes.length, 30);
});

test('understands what you say, including the usual mishearings', () => {
  const c = (t) => parseCommand(t, song);
  assert.deepEqual(c('okay zoom in on riff two'), { cmd: 'zoom', part: 'Riff 2' });
  assert.deepEqual(c('let\'s practice rift 1'), { cmd: 'zoom', part: 'Riff 1' });
  assert.deepEqual(c('can we do the intro'), { cmd: 'zoom', part: 'Intro' });
  assert.deepEqual(c('the chords'), { cmd: 'zoom', part: 'Chords' });
  assert.deepEqual(c('practice bars 2 to 3'), { cmd: 'zoom', bars: [2, 3] });
  assert.deepEqual(c('just bar five'), { cmd: 'zoom', bars: [5, 5] });
  assert.deepEqual(c('let\'s hammer that in'), { cmd: 'zoom', that: true });
  assert.equal(c('zoom out').cmd, 'whole');
  assert.equal(c('let\'s try the whole song').cmd, 'whole');
  assert.equal(c('from the top').cmd, 'top');
  assert.equal(c('play it for me').cmd, 'hear');
  assert.equal(c('slow it down').cmd, 'slow');
  assert.equal(c('how am I doing').cmd, 'progress');
  assert.equal(c('yeah I think I\'m ready').cmd, 'yes');
  assert.equal(c('not yet').cmd, 'no');
  assert.equal(c('add the part before').cmd, 'build');
  assert.equal(c('uh what was that'), null);
});

test('a pass is clean with a little leeway for the mic', () => {
  const stats = [{ index: 3, wrong: [], missed: false }, { index: 4, wrong: [60], missed: false }, { index: 5, wrong: [], missed: true }, { index: 6, wrong: [61], missed: false }];
  assert.deepEqual(slipsIn(stats, 3, 7), { slips: 3, at: [4, 5, 6] });
  assert.equal(slipsIn(stats, 3, 7, new Set([5])).slips, 2);
  assert.equal(isClean(1, 6), true);
  assert.equal(isClean(2, 6), false);
  assert.equal(isClean(2, 36), true);
});

test('a part is learned after 3 clean passes in a row; progress is saved and weighted by notes', () => {
  const p = new Progress(null);
  p.record('Intro', 0, 3); p.record('Intro', 3, 3);
  assert.equal(p.parts.Intro.streak, 0);
  p.record('Intro', 0, 3); p.record('Intro', 1, 3);
  const r = p.record('Intro', 0, 3);
  assert.equal(r.learnedNow, true);
  p.record('Riff 1', 0, 6);
  const q = new Progress(JSON.parse(JSON.stringify(p)));
  assert.equal(q.parts.Intro.learned, true);
  // Intro (3 notes) learned, Riff 1 (6) 1/3 of the way (x0.9), Riff 2 (5) nothing
  assert.ok(Math.abs(q.overall(song) - (3 + 6 * 0.3) / 14) < 1e-9);
});

test('finds where you are after jumping, preferring the next repeat', () => {
  const heard = song.notes.slice(3, 7).map((n) => n.midi); // first notes of Riff 1
  assert.equal(locate(heard, song.notes, 0), 7);
  assert.equal(locate(heard, song.notes, 12), 18); // the second Riff 1
  assert.equal(locate([40, 41, 42, 43], song.notes, 0), -1);
});

test('"that part" = the bars where the slips were', () => {
  assert.deepEqual(troubleBars(song, [6, 7, 8, 9]), [3, 4]);
  assert.equal(troubleBars(song, []), null);
});

test('songs travel in a link', () => {
  assert.deepEqual(decodeSong(encodeSong(DEF)), DEF);
  assert.match(encodeSong({ title: 'Gerudo Valley – x' }), /^[A-Za-z0-9_-]+$/);
});

test('when zoomed in, a match inside the zoomed bit wins over the nearest one', () => {
  const heard = song.notes.slice(3, 7).map((n) => n.midi);
  assert.equal(locate(heard, song.notes, 12, { prefer: { start: 3, end: 9 } }), 7);
});

test('looser following: catches up when the last few notes heard are a little further on', async () => {
  const { catchUp, speakable } = await import('../src/practice.js');
  const notes = [60, 62, 64, 65, 67, 69, 71, 72].map((midi, index) => ({ midi, index }));
  // waiting on note 2 (64), but heard 64 65 67: it's at note 5 next
  assert.equal(catchUp([60, 64, 65, 67], notes, 2), 5);
  // missed 64 entirely, played 65 67 69
  assert.equal(catchUp([62, 65, 67, 69], notes, 2), 6);
  // octave slip still counts
  assert.equal(catchUp([65, 79, 69], notes, 2), 6);
  // nothing matching ahead, or too few notes heard: stay put
  assert.equal(catchUp([50, 51, 52], notes, 2), -1);
  assert.equal(catchUp([64, 65], notes, 2), -1);
  // too far ahead is a jump, not a catch-up (that's locate's job)
  assert.equal(catchUp([69, 71, 72], notes, 0, { ahead: 4 }), -1);
  assert.equal(speakable('✓ Clean pass through <b>Bars 5–6</b>. 🎉'), 'Clean pass through Bars 5 to 6.');
});

test('notesText writes short tab notation; speakable skips it', async () => {
  const { notesText, speakable } = await import('../src/practice.js');
  const t = notesText([{ string: 2, fret: 2 }, { string: 1, fret: 2 }, { string: 1, fret: 4 }, { string: 1, fret: 5 }]);
  assert.equal(t, 'B2 → e2 4 5');
  assert.equal(notesText([{ shape: [{ string: 2, fret: 1 }, { string: 3, fret: 0 }] }, { string: 4, fret: 2 }]), 'B1+G0 → D2');
  assert.equal(speakable(`Bars 2–3: <span class="tn">${t}</span>. Play it again.`), 'Bars 2 to 3. Play it again.');
  assert.equal(speakable('Missed e2 4 5. Again.'), 'Missed. Again.');
});

test('always-on check: follows you back to an earlier bit after a few notes, but not on a slip', async () => {
  const { relocate } = await import('../src/practice.js');
  // a made-up 32-note line with no repeats
  const mids = [52, 55, 57, 59, 60, 59, 57, 55, 64, 62, 60, 59, 57, 59, 60, 62, 64, 65, 67, 65, 64, 62, 60, 62, 69, 67, 65, 64, 62, 64, 65, 67];
  const notes = mids.map((midi, index) => ({ midi, index }));
  const played = (a, b) => mids.slice(a, b);
  // playing along at note 24, then going back to note 8 and playing 6 notes from there
  assert.equal(relocate([...played(18, 24), ...played(8, 14)], notes, 24), 14);
  // ...also with one note the mic missed
  assert.equal(relocate([...played(18, 24), ...played(8, 10), ...played(11, 15)], notes, 24), 15);
  // too few notes in yet: wait
  assert.equal(relocate([...played(18, 24), ...played(8, 11)], notes, 24), -1);
  // playing along with one wrong note and an octave slip: stay put
  assert.equal(relocate([...played(16, 20), 70, mids[21], mids[22] + 12, mids[23]], notes, 24), -1);
  // the follower a note or two behind or ahead of you: not a jump
  assert.equal(relocate(played(14, 22), notes, 20), -1);
  assert.equal(relocate(played(14, 22), notes, 24), -1);
  // jumped ahead works too
  assert.equal(relocate([...played(2, 6), ...played(20, 26)], notes, 6), 26);
});

test('always-on check: in a riff that repeats right after itself, playing the second copy is not a jump back', async () => {
  const { relocate } = await import('../src/practice.js');
  const riff = [64, 66, 68, 69, 71, 69, 68, 66];
  const outro = [59, 61, 62, 64, 57, 59, 61, 52];
  const notes = [...riff, ...riff, ...outro].map((midi, index) => ({ midi, index }));
  assert.equal(relocate([...riff.slice(2), ...riff.slice(0, 6)], notes, 14), -1);
  // back to the riff from the end: goes to the nearest copy (the second one)
  assert.equal(relocate([...outro, ...riff.slice(0, 6)], notes, 24), 14);
});

test('looser following: a repeating riff never makes it skip ahead', async () => {
  const { catchUp } = await import('../src/practice.js');
  // Gerudo-style cell played twice: 66 68 69 62 | 66 68 69 62
  const notes = [66, 68, 69, 62, 66, 68, 69, 62, 59].map((midi, index) => ({ midi, index }));
  // the follower already took 68 (waiting on note 2): 66 68 also fits notes 4-5, but stay
  assert.equal(catchUp([66, 68], notes, 2, { need: 2 }), -1);
  // the mic heard 68 before the follower took it (still waiting on note 1): go to 2, not 6
  assert.equal(catchUp([66, 68], notes, 1, { need: 2 }), 2);
  // ...even if the note before was misheard
  assert.equal(catchUp([60, 68], notes, 1, { need: 2 }), -1);
  // a real catch-up still works: waiting on 69 (note 2), heard 62 66 -> at note 5
  assert.equal(catchUp([62, 66], notes, 2, { need: 2 }), 5);
});
