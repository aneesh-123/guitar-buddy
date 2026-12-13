// Spot lesson: teaches one small passage in pieces, with gentle feedback (no pass/fail grades).
// First passage: Gerudo Valley bars 26–27 (e5 4 5 | B7 e4 5 7 5 4 | e5 4 5).
//
// Pieces build up: the first phrase, the next, then joined, then the whole bit. For each piece:
//   - you play it; Buddy shows which notes it heard and says one short thing
//   - 2 good tries in a row -> next piece
//   - the same note slips twice -> a mini drill on just that note and its neighbours, slowly,
//     then back to the piece
//   - "didn't catch it" is never your fault: it just asks for one more
// Pure logic (no DOM): the page reports each try (from SpotListener) and does what the step says.
import { fretName } from './spot.js';
import { STANDARD_TUNING, midiToName } from './notes.js';

export const LESSON_DEFAULTS = {
  goodInARow: 2,   // good tries in a row to move on
  slipsToDrill: 2, // same note slipping this many tries in a row -> drill it
};

/**
 * Split a passage into learning pieces at its rests (a gap of a beat or more) and bar lines,
 * then build them up: A, B, A+B, C, B+C ... ending with the whole bit.
 * @param {Array} notes  passage notes (index 0..n-1)
 * @param {number[]|null} beats  beat of each note (from the song's rhythm), or null
 */
export function lessonPieces(notes, beats = null) {
  const n = notes.length;
  const cuts = [0];
  for (let i = 1; i < n; i++) {
    const rest = beats ? beats[i] - beats[i - 1] >= 1 : false;
    // cut at a rest; without rhythm, at a string change after 3+ notes
    const strChange = !beats && notes[i].string !== notes[i - 1].string && i - cuts[cuts.length - 1] >= 3;
    if ((rest || strChange) && i - cuts[cuts.length - 1] >= 2) cuts.push(i);
  }
  // keep pieces 2..8 notes: split long ones in half
  const phrases = [];
  for (let k = 0; k < cuts.length; k++) {
    const s = cuts[k], e = k + 1 < cuts.length ? cuts[k + 1] : n;
    if (e - s > 8) {
      // split a long phrase at a bar line if there is one with 2+ notes each side, else in half
      let m = -1;
      for (let i = s + 2; i <= e - 2; i++) if (notes[i].bar != null && notes[i].bar !== notes[i - 1].bar) { m = i; break; }
      if (m < 0) m = s + Math.ceil((e - s) / 2);
      phrases.push([s, m], [m, e]);
    } else phrases.push([s, e]);
  }
  const out = [];
  phrases.forEach(([s, e], k) => {
    out.push({ start: s, end: e, kind: 'new' });
    if (k > 0) out.push({ start: phrases[k - 1][0], end: e, kind: 'join' });
  });
  if (out[out.length - 1].start !== 0 || out[out.length - 1].end !== n) out.push({ start: 0, end: n, kind: 'whole' });
  else out[out.length - 1].kind = 'whole';
  // drop exact duplicates
  return out.filter((p, i) => out.findIndex((q) => q.start === p.start && q.end === p.end) === i);
}

/** "B7 → e4 5 7 5 4": notes as a player reads them (string letter only when it changes). */
export function playText(notes) {
  let last = null;
  return notes.map((n, i) => {
    const s = 'eBGDAE'[n.string - 1];
    const t = s === last ? `${n.fret}` : `${i ? '→ ' : ''}${s}${n.fret}`;
    last = s; return t;
  }).join(' ');
}

/** What a heard pitch is on the note's own string ("B8"), else its name. */
export function heardAs(n, midi) {
  const fret = midi - STANDARD_TUNING[n.string];
  return fret >= 0 && fret <= 20 ? `${'eBGDAE'[n.string - 1]}${fret}` : midiToName(midi);
}

const FINGER = (fret, low) => Math.min(4, Math.max(1, fret - low + 1));

export class SpotLesson {
  /** @param {{notes, beats}} passage  @param {object} o */
  constructor(passage, o = {}) {
    this.o = { ...LESSON_DEFAULTS, ...o };
    this.notes = passage.notes;
    this.pieces = lessonPieces(passage.notes, passage.beats);
    this.k = 0;           // piece index
    this.good = 0;        // good tries in a row on the current piece
    this.slips = new Map(); // note index -> tries in a row it slipped
    this.drill = null;    // {start,end,note,good}
    this.done = false;
    this.gate = null;      // optional (range) => may it move on? (memorize mode)
    this.low = Math.min(...this.notes.map((n) => n.fret));
  }

  /** The notes being worked on now: {start,end} in passage indexes. */
  get range() { return this.drill || this.pieces[this.k]; }

  /** Fingering tip, one finger per fret from the lowest fret used. */
  fingers() {
    const frets = [...new Set(this.notes.map((n) => n.fret))].sort((a, b) => a - b);
    return frets.map((f) => `finger ${FINGER(f, this.low)} on fret ${f}`).join(', ');
  }

  _label(r = this.range) {
    const ns = this.notes.slice(r.start, r.end);
    return `${r.end - r.start === this.notes.length ? 'All of it' : `Notes ${r.start + 1}–${r.end}`}: ${playText(ns)}`;
  }

  /** First instruction. */
  begin() {
    return { say: `Start small. ${this._label()}. Play it slowly.`, range: this.range, demo: true };
  }

  /** Jump to a piece (you tapped it). */
  goTo(k) {
    if (k < 0 || k >= this.pieces.length) return null;
    this.k = k; this.good = 0; this.slips = new Map(); this.drill = null; this.done = false;
    return { say: `${this._label()}.`, range: this.range, demo: true };
  }

  /**
   * A try at the current range. t = SpotListener try (verdicts relative to the range).
   * @returns {{say, range, mood:'good'|'nudge'|'again'|'win', demo?:boolean, marks:Array}}
   */
  tried(t) {
    const r = this.range;
    const marks = t.verdicts.map((v) => ({ index: r.start + v.index, verdict: v.verdict, heard: v.heard }));
    if (this.done) return { say: 'You’ve got bars 26–27. Play it again any time.', range: r, mood: 'win', marks };
    // didn't hear enough: never your fault
    if (t.unsure) {
      if (t.stoppedAt != null) return { say: `You stopped after note ${r.start + t.stoppedAt}. Once more from the start.`, range: r, mood: 'again', marks };
      return { say: 'I didn’t catch all of that. Once more?', range: r, mood: 'again', marks };
    }
    if (t.good) {
      this.slips = new Map();
      this.good++;
      if (this.drill) {
        if (this.good >= this.o.goodInARow) {
          this.drill = null; this.good = 0;
          return { say: `That’s it. Back to ${this._label().replace(/^Notes/, 'notes').replace(/^All/, 'all')}.`, range: this.range, mood: 'good', marks };
        }
        return { say: 'Good. Once more.', range: r, mood: 'good', marks };
      }
      // memorize mode: you move on only once you've played it with every note hidden
      if (this.good >= this.o.goodInARow && this.gate && !this.gate(r)) {
        this.good = this.o.goodInARow - 1;
        return { say: 'Good. One more from memory.', range: r, mood: 'good', marks };
      }
      if (this.good >= this.o.goodInARow) {
        if (this.k === this.pieces.length - 1) { this.done = true; return { say: 'You’ve got bars 26–27! 🎉', range: r, mood: 'win', marks }; }
        this.k++; this.good = 0;
        const p = this.pieces[this.k];
        const lead = p.kind === 'new' ? 'Nice. Next bit' : p.kind === 'whole' ? 'Nice. Now all of it' : 'Nice. Now join them';
        return { say: `${lead}. ${this._label()}.`, range: this.range, mood: 'good', marks, demo: p.kind === 'new' };
      }
      return { say: 'Sounds right. Again.', range: r, mood: 'good', marks };
    }
    // something slipped: name the first slip, gently
    this.good = 0;
    const slipped = [...t.wrong.map((i) => r.start + i), ...(t.skipped || []).map((i) => r.start + i), ...t.stray.map((s) => r.start + s.before)];
    for (const i of [...this.slips.keys()]) if (!slipped.includes(i)) this.slips.delete(i);
    for (const i of slipped) this.slips.set(i, (this.slips.get(i) || 0) + 1);
    const first = Math.min(...slipped);
    const n = this.notes[first];
    const v = t.verdicts[first - r.start];
    const what = v && v.verdict === 'wrong' ? `I heard ${heardAs(n, v.heard)}` : v && v.verdict === 'skipped' ? 'it got skipped' : 'there was an extra note before it';
    const tip = n.string !== (this.notes[first - 1] || n).string ? ` (${n.string === 2 ? 'B string' : `${'eBGDAE'[n.string - 1]} string`}, fret ${n.fret}, finger ${FINGER(n.fret, this.low)})` : ` (finger ${FINGER(n.fret, this.low)})`;
    if (!this.drill && (this.slips.get(first) || 0) >= this.o.slipsToDrill && r.end - r.start > 3) {
      this.drill = { start: Math.max(0, first - 1), end: Math.min(this.notes.length, first + 2), note: first };
      this.slips = new Map();
      return { say: `Note ${first + 1} keeps slipping. Just these, slowly: ${playText(this.notes.slice(this.drill.start, this.drill.end))}.`, range: this.range, mood: 'nudge', marks, demo: true };
    }
    return { say: `Close. Note ${first + 1} is ${fretName(n)}${tip}; ${what}. Again.`, range: r, mood: 'nudge', marks };
  }
}
