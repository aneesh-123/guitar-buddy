import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTab } from '../src/tab.js';
import { VideoSync, youtubeId, youtubeStart } from '../src/videosync.js';
import { SONGS } from '../web/songs.js';

test('youtube links and start times are understood', () => {
  for (const u of ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://youtu.be/dQw4w9WgXcQ?t=42', 'youtube.com/shorts/dQw4w9WgXcQ',
    'https://www.youtube.com/watch?list=x&v=dQw4w9WgXcQ&t=1m5s', 'dQw4w9WgXcQ']) assert.equal(youtubeId(u), 'dQw4w9WgXcQ', u);
  assert.equal(youtubeId('https://example.com/video'), null);
  assert.equal(youtubeStart('https://youtu.be/dQw4w9WgXcQ?t=42'), 42);
  assert.equal(youtubeStart('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m5s'), 65);
});

test('two marks fill in every note in between, in order, and ranges cover the notes', () => {
  const { notes } = parseTab(SONGS[0].tab);
  const v = new VideoSync(notes);
  assert.equal(v.timeOf(3), null);
  v.mark(0, 12);
  assert.equal(v.timeOf(4), 14); // one mark: 0.5 s per note
  v.mark(notes.length - 1, 40);
  let prev = -1;
  for (let i = 0; i < notes.length; i++) { const t = v.timeOf(i); assert.ok(t >= prev, `note ${i} goes backwards`); prev = t; }
  assert.equal(v.timeOf(0), 12);
  assert.equal(v.timeOf(notes.length - 1), 40);
  const r = v.range(8, 14);
  assert.ok(r.start > 12 && r.end > r.start && r.end <= 40.5);
  assert.equal(v.noteAt(v.timeOf(10) + 0.01), 10);
  // a third mark in the middle pulls that note to the right time and leaves the ends alone
  v.mark(15, 30);
  assert.equal(v.timeOf(15), 30);
  assert.ok(v.timeOf(14) < 30 && v.timeOf(16) > 30);
  assert.equal(v.timeOf(0), 12);
  // round-trips through storage
  const w = new VideoSync(notes, { marks: JSON.parse(JSON.stringify(v.toJSON())) });
  assert.equal(w.timeOf(20), v.timeOf(20));
});
