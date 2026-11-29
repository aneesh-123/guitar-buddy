import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTab } from '../src/tab.js';
import { compareToTab } from '../src/compare.js';
import { TuningEstimator } from '../src/tuning.js';

test('parses a simple tab, low E on the bottom', () => {
  const { notes } = parseTab(`
e|----------|
B|----------|
G|------2h4-|
D|---2------|
A|-0--------|
E|----------|`);
  assert.deepEqual(notes.map((n) => n.name), ['A2', 'E3', 'A3', 'B3']);
  assert.deepEqual(notes.map((n) => n.technique), ['pick', 'pick', 'pick', 'legato']);
  assert.deepEqual(notes.map((n) => n.string), [5, 4, 3, 3]);
});

test('two-digit frets, chords, multiple systems, no labels', () => {
  const { notes } = parseTab(`
|-12-----|
|-----10-|
|--------|
|--------|
|--------|
|--------|

Verse:
|--------|
|--------|
|--------|
|--2-----|
|--2-----|
|--0-----|`);
  assert.equal(notes.length, 3);
  assert.equal(notes[0].midi, 76);
  assert.equal(notes[1].midi, 69);
  assert.deepEqual(notes[2].chord.sort(), [40, 47, 52]);
});

const n = (midi, time = 0) => ({ midi, midiFloat: midi, time, name: '' });
const tab = parseTab(`
e|-0-1-3-|
B|-------|
G|-------|
D|-------|
A|-------|
E|-------|`).notes;

test('compare: exact, missed, extra, wrong', () => {
  assert.ok(compareToTab([n(64), n(65), n(67)], tab).pass);
  const missed = compareToTab([n(64), n(67)], tab);
  assert.ok(!missed.pass);
  assert.equal(missed.ops.filter((o) => o.type === 'missed').length, 1);
  const extra = compareToTab([n(64), n(64), n(65), n(67)], tab);
  assert.equal(extra.ops.filter((o) => o.type === 'extra').length, 1);
  assert.equal(extra.correct, 3);
  const wrong = compareToTab([n(64), n(66), n(67)], tab);
  assert.equal(wrong.ops.filter((o) => o.type === 'wrong').length, 1);
});

test('compare: 60 cents flat counts (as detuned) and teaches the tuner', () => {
  const t = new TuningEstimator();
  const flat = (m) => ({ midi: m - 1, midiFloat: m - 0.6, time: 0 });
  for (let i = 0; i < 2; i++) assert.ok(compareToTab([flat(64), flat(65), flat(67)], tab, { tuning: t }).pass);
  assert.equal(Math.round(t.stringOffset(1)), -60);
  assert.equal(t.flags()[0].string, 1);
  // once learned, the same playing is a clean match
  const r = compareToTab([flat(64), flat(65), flat(67)], tab, { tuning: t });
  assert.ok(r.ops.every((o) => o.type === 'match'));
});
