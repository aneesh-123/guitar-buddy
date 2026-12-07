// What to *teach* for each phrase, before asking the player to play it.
//
// A lesson goes phrase by phrase: watch (it plays the phrase and shows each note and
// finger), one idea about it, then your turn. The idea is the one new or useful thing in
// that phrase: where the hand sits, a new note or string, a rhythm figure, or "you already
// know this" when a phrase repeats an earlier one.
import { STRING_NAMES, midiToName } from './notes.js';
import { countTip } from './lesson.js';

const FINGER = { 1: 'index', 2: 'middle', 3: 'ring', 4: 'pinky' };
export const fingerFor = (n) => (n.fret >= 1 && n.fret <= 4 ? FINGER[n.fret] : null);
const pc = (n) => midiToName(n.midi).replace(/-?\d+$/, '');
const fretWords = (n) => (n.fret === 0 ? `the open ${STRING_NAMES[n.string]} string` : `${STRING_NAMES[n.string]} string, fret ${n.fret}${fingerFor(n) ? ` (${fingerFor(n)} finger)` : ''}`);
const list = (a) => (a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1]);
const barsLabel = (bars, p) => (bars[p.start] === bars[p.end - 1] ? `Bar ${bars[p.start]}` : `Bars ${bars[p.start]}–${bars[p.end - 1]}`);

/** Notes going up or down by step: "walks up from E to G", or null. */
function contour(ns) {
  const m = ns.map((n) => n.midi);
  const moves = m.slice(1).map((v, i) => Math.sign(v - m[i])).filter((d) => d !== 0);
  if (moves.length < 2) return null;
  const steps = m.slice(1).every((v, i) => Math.abs(v - m[i]) <= 2);
  if (!steps) return null;
  const up = moves.filter((d) => d > 0).length, down = moves.length - up;
  const hi = ns.reduce((a, b) => (b.midi > a.midi ? b : a)), lo = ns.reduce((a, b) => (b.midi < a.midi ? b : a));
  if (!down) return `It walks up one step at a time, from ${pc(ns[0])} to ${pc(hi)}.`;
  if (!up) return `It walks down one step at a time, from ${pc(ns[0])} to ${pc(lo)}.`;
  const turn = m.indexOf(Math.max(...m)) > 0 && m.indexOf(Math.max(...m)) < m.length - 1;
  return turn ? `It climbs step by step up to ${pc(hi)}, then walks back down.` : `It moves in small steps between ${pc(lo)} and ${pc(hi)}, no jumps.`;
}

/**
 * @param {Array} notes  parseTab notes
 * @param {number[]|null} beats  note lengths
 * @param {number[]} bars  barNumbers()
 * @param {Array<{start,end}>} phrases
 * @param {number} k  which phrase
 * @returns {{label:string, points:string[], repeatOf:number|null, newNotes:number[]}}
 *   points: one to three short sentences; newNotes: indices to mark as new in the phrase
 */
export function teachPhrase(notes, beats, bars, phrases, k) {
  const p = phrases[k], ns = notes.slice(p.start, p.end);
  const key = (q) => notes.slice(q.start, q.end).map((n) => `${n.string}:${n.fret}`).join();
  const label = barsLabel(bars, p);
  const points = [];
  // a whole repeat, or the same start with a new ending
  for (let j = 0; j < k; j++) {
    if (key(phrases[j]) === key(p)) {
      return { label, repeatOf: j, newNotes: [], points: [`This is the same as ${barsLabel(bars, phrases[j]).toLowerCase()}, which you already know. Try it without looking at the tab.`] };
    }
  }
  for (let j = 0; j < k; j++) {
    const a = notes.slice(phrases[j].start, phrases[j].end);
    let same = 0; while (same < Math.min(a.length, ns.length) && a[same].midi === ns[same].midi) same++;
    if (same >= 3 && same < ns.length) {
      const diff = ns.slice(same);
      points.push(`It starts just like ${barsLabel(bars, phrases[j]).toLowerCase()}, but the ending changes: ${list(diff.map(pc))} instead of ${list(a.slice(same).map(pc))}. That ending is the part to watch.`);
      if (beats && diff.some((n) => beats[n.index] !== 1)) { const r = diff.find((n) => beats[n.index] > 1); if (r) points.push(countTip(notes, beats, r.index)); }
      return { label, repeatOf: null, newNotes: diff.map((n) => n.index), points };
    }
  }
  const before = notes.slice(0, p.start);
  const seen = new Set(before.map((n) => `${n.string}:${n.fret}`));
  const fresh = [];
  for (const n of ns) if (!seen.has(`${n.string}:${n.fret}`) && !fresh.some((f) => f.string === n.string && f.fret === n.fret)) fresh.push(n);
  if (k === 0) {
    // where the hand sits, for the whole song
    const frets = [...new Set(notes.filter((n) => n.fret >= 1 && n.fret <= 4).map((n) => n.fret))].sort((a, b) => a - b);
    if (frets.length) points.push(`Your hand stays in one spot for the whole song: ${list(frets.map((f) => `${FINGER[f]} finger over fret ${f}`))}. Each fret has its own finger, so you never have to hunt for a note.`);
    points.push(`The notes here: ${list(fresh.map((n) => `${pc(n)} is ${fretWords(n)}`))}.`);
  } else if (fresh.length) {
    const newString = fresh.find((n) => !before.some((b) => b.string === n.string));
    points.push(`New ${fresh.length > 1 ? 'notes' : 'note'}: ${list(fresh.map((n) => `${pc(n)}, ${fretWords(n)}`))}.` +
      (newString ? ` That's a new string for this song; let your pick land on the ${STRING_NAMES[newString.string]} string.` : ''));
  }
  const odd = beats ? ns.find((n, i) => i < ns.length - 1 && beats[n.index] !== 1 && beats[n.index] > 1) : null;
  if (odd) points.push(countTip(notes, beats, odd.index));
  else { const c = contour(ns); if (c && points.length < 2) points.push(c); }
  if (!points.length) points.push(`Nothing new here: ${list([...new Set(ns.map(pc))])}, all notes you've played already. Aim for an even, smooth flow.`);
  return { label, repeatOf: null, newNotes: fresh.map((n) => n.index), points };
}

/** The order of steps: phrase 1, phrase 2, join 1-2, phrase 3, phrase 4, join 3-4, ... then the whole song. */
export function lessonPlan(phrases) {
  const steps = [];
  for (let k = 0; k < phrases.length; k++) {
    steps.push({ kind: 'phrase', k, start: phrases[k].start, end: phrases[k].end });
    if (k % 2 === 1) steps.push({ kind: 'join', k, start: phrases[k - 1].start, end: phrases[k].end });
  }
  if (phrases.length > 2 || phrases.length % 2) steps.push({ kind: 'whole', start: 0, end: phrases[phrases.length - 1].end });
  return steps;
}
