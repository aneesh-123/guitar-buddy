// Song plan: the whole song as small steps (2 bars, next 2, join ... whole riff, whole song).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { songPlan, stepLabel, SongProgress } from '../src/song-plan.js';

// a song shaped like Gerudo Valley: Intro (bar 1), Riff A (bars 2–9), Riff B (10–17, last bar 1 note), then repeats
function fakeSong() {
  const bars = [], sections = [];
  const add = (name, perBar) => { const start = bars.length; perBar.forEach(([b, n]) => { for (let i = 0; i < n; i++) bars.push(b); }); sections.push({ name, start, end: bars.length }); };
  add('Intro', [[1, 10]]);
  add('Riff A', [[2, 8], [3, 8], [4, 8], [5, 4], [6, 8], [7, 8], [8, 8], [9, 4]]);
  add('Riff B', [[10, 5], [11, 5], [12, 5], [13, 5], [14, 5], [15, 6], [16, 4], [17, 1]]);
  add('Riff A', [[18, 8], [19, 8]]); // repeat: learned once, not planned again
  return { bars, sections };
}

test('each part becomes 2-bar chunks joined from the start, then the whole song', () => {
  const plan = songPlan(fakeSong());
  assert.deepEqual(plan.parts.map((p) => p.name), ['Intro', 'Riff A', 'Riff B']);
  assert.deepEqual(plan.parts[1].steps.map(stepLabel), ['2–3', '4–5', 'Join 2–5', '6–7', 'Join 2–7', '8–9', 'All of Riff A']);
  // the 1-note last bar joins the chunk before it
  assert.deepEqual(plan.parts[2].steps.map((s) => s.id), ['10-11', '12-13', '10-13', '14-15', '10-15', '16-17', '10-17']);
  assert.equal(plan.parts[0].steps[0].kind, 'part');
  assert.equal(stepLabel(plan.steps[plan.steps.length - 1]), 'Whole song');
  assert.deepEqual([plan.song.from, plan.song.to], [1, 17]);
});

test('progress: learned, by memory (never downgraded), next step, part status, saved', () => {
  const mem = new Map(); const store = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const plan = songPlan(fakeSong());
  const p = new SongProgress('Song', store);
  assert.equal(p.next(plan).id, '1');
  p.learned('1', true);
  p.learned('1', false);
  assert.equal(p.status('1'), 'memory');
  assert.equal(p.next(plan).id, '2-3');
  p.learned('2-3');
  assert.deepEqual(p.partStatus(plan.parts[1]), { done: 1, total: 7, status: 'some' });
  const again = new SongProgress('Song', store);
  assert.equal(again.status('2-3'), 'learned');
  assert.equal(again.next(plan, plan.steps.find((s) => s.id === '2-3')).id, '4-5');
  again.reset();
  assert.equal(new SongProgress('Song', store).status('1'), null);
});

test('dense bars are taught one at a time; no-rhythm bits get ~4-note phrases', async () => {
  const { evenPieces } = await import('../src/song-plan.js');
  const bars = [], sections = [{ name: 'A', start: 0, end: 0 }];
  for (const [b, n] of [[1, 11], [2, 11], [3, 6], [4, 6]]) for (let i = 0; i < n; i++) bars.push(b);
  sections[0].end = bars.length;
  assert.deepEqual(songPlan({ bars, sections }).parts[0].steps.map((s) => s.id), ['1', '2', '1-2', '3-4', '1-4']);
  assert.deepEqual(evenPieces(11).map((p) => `${p.start + 1}-${p.end}`), ['1-4', '5-7', '1-7', '8-11', '5-11', '1-11']);
  assert.equal(evenPieces(5).length, 1);
});
