// Bring your own tab: pasted UG-style text -> parts, repeats, and a song the tutor can build.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importTab, headerName } from '../src/import-tab.js';
import { buildSong } from '../src/practice.js';
import { songPlan } from '../src/song-plan.js';

const RIFF = `e|-----------------|-----------------|
B|-----------------|-----------------|
G|-----------------|-----------------|
D|-----------------|-----------------|
A|-----------------|-----------------|
E|-7--7-10-7-5-3-2-|-7--7-10-7-5-3-2-|`;
const LEAD = `e|---3-5-7---|-8-7-5----|
B|-5-------5-|-------8--|
G|-----------|----------|
D|-----------|----------|
A|-----------|----------|
E|-----------|----------|`;

const UG = `Song Title Tab by Someone
Tuning: E A D G B E

[Intro]
${RIFF}

[Verse 1]
Am                C
Some lyrics go here, la la
${LEAD}
x2

[Intro]
${RIFF}

Chorus:
${LEAD.replace('-3-5-7-', '-2-5-7-')}
`;

test('UG-style paste: headers become parts, lyrics and chords dropped, repeats kept', () => {
  const s = importTab(UG, 'Test song');
  assert.deepEqual(s.order, ['Intro', 'Verse 1', 'Intro', 'Chorus']);
  assert.equal(s.parts.Intro, RIFF);
  const song = buildSong(s);
  assert.ok(song.notes.length > 20);
  const plan = songPlan(song);
  assert.deepEqual(plan.parts.map((p) => p.name), ['Intro', 'Verse 1', 'Chorus']);
});

test('same header with a different tab becomes a new part; no headers = one part per line', () => {
  const s = importTab(`[Riff]\n${RIFF}\n\n[Riff]\n${LEAD}`);
  assert.deepEqual(s.order, ['Riff', 'Riff (2)']);
  const plain = importTab(`${RIFF}\n\n${LEAD}`);
  assert.deepEqual(plain.order, ['Line 1', 'Line 2']);
  assert.throws(() => importTab('just lyrics\nno tab here'), /No tab found/);
  assert.equal(headerName('[pre-chorus]'), 'Pre-chorus');
  assert.equal(headerName('Am     C'), null);
});
