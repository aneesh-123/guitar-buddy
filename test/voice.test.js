// Voice command phrases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchCommand, SAY } from '../web/voice.js';

const rules = Object.entries(SAY).map(([name, re]) => ({ name, re }));
const m = (t) => (matchCommand(t, rules) || {}).name;

test('everyday phrasings map to the right command', () => {
  assert.equal(m('OK'), 'next'); assert.equal(m('okay next'), 'next'); assert.equal(m("let's move on"), 'next');
  assert.equal(m('hear it'), 'hear'); assert.equal(m('can you play it'), 'hear');
  assert.equal(m('again'), 'again'); assert.equal(m('from the top'), 'again'); assert.equal(m('one more time'), 'again');
  assert.equal(m('you missed it'), 'missed'); assert.equal(m('I played it'), 'missed');
  assert.equal(m('stop'), 'stop');
});

test('ordinary talk and partial words do not trigger anything', () => {
  assert.equal(m('this guitar sounds nice'), undefined);
  assert.equal(m('tokay'), undefined);
  assert.equal(m('nextdoor'), undefined);
});
