// "Learn in sections": split a tab into short phrases and walk the player through them.
//
//   phrase 1, phrase 2, 1-2, phrase 3, 1-3, ...  (the last step is the whole song)
//
// Each step loops until it has been played well `goodRunsNeeded` times. "Well" is
// lenient on purpose (a slip or two is allowed), because the listener itself
// sometimes misses a right note, and a short phrase is cheap to repeat anyway.
//
// Pure logic, no audio: the page feeds it the per-note stats of each run-through
// from TabFollower and asks it what to play next.

export const SECTION_DEFAULTS = {
  minNotes: 4,        // a phrase is at least this long (unless the song is shorter)...
  maxNotes: 8,        // ...and at most this long; longer bars get split
  goodRunsNeeded: 2,  // good run-throughs before moving on
  slipsPerNotes: 8,   // one slip allowed per this many notes in the step (at least one)
};

/**
 * Split notes (from parseTab) into phrases, breaking at bar lines ("|") and between
 * blocks of tab. Never starts a phrase on a hammer-on/pull-off, which needs the note before it.
 * @param {Array} notes  parseTab(text).notes
 * @param {string} tabText  the same text (bar lines are read from it)
 * @returns {Array<{index:number, start:number, end:number}>}  end is exclusive, in note positions
 */
export function splitPhrases(notes, tabText, o = {}) {
  const { minNotes, maxNotes } = { ...SECTION_DEFAULTS, ...o };
  if (!notes.length) return [];
  const lines = tabText.replace(/\r/g, '').split('\n');
  // bar id of a note = (block, number of bar lines before it on its own line)
  const barOf = (n) => {
    const a = n.at[0];
    const l = lines[a.line] || '';
    const k = l.indexOf('|');
    const body = l.slice(k >= 0 && k < 4 ? k + 1 : 0, a.col);
    return Math.floor(n.column / 100000) * 1000 + (body.match(/\|/g) || []).length;
  };
  const block = (n) => Math.floor(n.column / 100000);
  // group into bars
  const bars = [];
  notes.forEach((n, i) => {
    const b = barOf(n);
    const last = bars[bars.length - 1];
    if (last && last.id === b) last.end = i + 1;
    else bars.push({ id: b, block: block(n), start: i, end: i + 1 });
  });
  // split bars that are too long on their own
  const pieces = [];
  for (const b of bars) {
    const len = b.end - b.start;
    if (len <= maxNotes) { pieces.push(b); continue; }
    const parts = Math.ceil(len / maxNotes);
    for (let p = 0; p < parts; p++) {
      pieces.push({ ...b, start: b.start + Math.round((p * len) / parts), end: b.start + Math.round(((p + 1) * len) / parts) });
    }
  }
  // merge bars into phrases
  const phrases = [];
  let cur = null;
  for (const p of pieces) {
    if (cur) {
      const len = cur.end - cur.start, add = p.end - p.start;
      const close = (len >= minNotes && (len + add > maxNotes || p.block !== cur.block));
      if (!close) { cur.end = p.end; continue; }
      phrases.push(cur);
    }
    cur = { start: p.start, end: p.end, block: p.block };
  }
  if (cur) {
    // a very short tail joins the phrase before it if it fits loosely
    const prev = phrases[phrases.length - 1];
    if (prev && cur.end - cur.start < Math.ceil(minNotes / 2) && cur.end - prev.start <= maxNotes + 2) prev.end = cur.end;
    else phrases.push(cur);
  }
  // don't start a phrase on a legato note: move the boundary back one note
  for (let i = 1; i < phrases.length; i++) {
    while (phrases[i].start > phrases[i - 1].start + 1 && notes[phrases[i].start].technique === 'legato') {
      phrases[i].start--; phrases[i - 1].end--;
    }
  }
  return phrases.map((p, i) => ({ index: i, start: p.start, end: p.end }));
}

/** Steps: phrase 1, phrase 2, 1-2, phrase 3, 1-3, ... (one-phrase songs: just that phrase). */
export function buildSteps(phrases) {
  const steps = [];
  phrases.forEach((p, k) => {
    steps.push({ from: k, to: k });
    if (k > 0) steps.push({ from: 0, to: k });
  });
  return steps.map((s, i) => ({
    index: i, from: s.from, to: s.to,
    start: phrases[s.from].start, end: phrases[s.to].end,
    label: s.from === s.to ? `Phrase ${s.from + 1}` : (s.to === phrases.length - 1 && s.from === 0 ? 'Whole song' : `Phrases 1-${s.to + 1}`),
    short: s.from === s.to ? String(s.from + 1) : `1-${s.to + 1}`,
  }));
}

export class SectionPlan {
  constructor(notes, tabText, o = {}) {
    this.o = { ...SECTION_DEFAULTS, ...o };
    this.notes = notes;
    this.phrases = splitPhrases(notes, tabText, this.o);
    this.steps = buildSteps(this.phrases).map((s) => ({ ...s, runs: [], goodRuns: 0, passed: false }));
    this.stepIndex = 0;
  }

  get step() { return this.steps[this.stepIndex] || null; }
  get finished() { return this.steps.length > 0 && this.steps.every((s) => s.passed); }

  /** The notes the player should play in the current step. */
  slice() { const s = this.step; return s ? this.notes.slice(s.start, s.end) : []; }

  slipsAllowed(step = this.step) { return Math.max(1, Math.floor((step.end - step.start) / this.o.slipsPerNotes)); }

  /**
   * Record one run-through of the current step.
   * @param {Array} stats  TabFollower stats for the slice ({tries, missed, ...} per note)
   * @param {Set<number>|number[]} [skipped]  positions in the slice the player skipped
   * @param {{forceGood?:boolean}} [opt]  forceGood: the player says it was right
   * @returns {{good, slips, slipNotes, goodRuns, passed, advanced, finished}}
   */
  recordRun(stats, skipped = [], { forceGood = false } = {}) {
    const step = this.step;
    const sk = new Set(skipped);
    const slipNotes = [];
    stats.forEach((s, k) => { if (s.tries > 1 || s.missed || sk.has(k)) slipNotes.push(step.start + k); });
    const good = forceGood || slipNotes.length <= this.slipsAllowed(step);
    step.runs.push({ good, slips: slipNotes.length, slipNotes, forced: forceGood });
    if (good) step.goodRuns++;
    let advanced = false;
    if (step.goodRuns >= this.o.goodRunsNeeded && !step.passed) {
      step.passed = true;
      advanced = this._advance();
    }
    return { good, slips: slipNotes.length, slipNotes, goodRuns: step.goodRuns, passed: step.passed, advanced, finished: this.finished };
  }

  /** Jump to a step (to practise it again, or skip ahead). */
  goTo(i) { if (i >= 0 && i < this.steps.length) { this.stepIndex = i; this.steps[i].goodRuns = 0; } }

  _advance() {
    for (let i = this.stepIndex + 1; i < this.steps.length; i++) if (!this.steps[i].passed) { this.stepIndex = i; return true; }
    for (let i = 0; i < this.steps.length; i++) if (!this.steps[i].passed) { this.stepIndex = i; return true; }
    return false;
  }

  /** Phrases ranked by how many run-throughs their own step took (a rough trouble-spot signal). */
  hardest() {
    return this.steps.filter((s) => s.from === s.to && s.runs.length)
      .map((s) => ({ phrase: s.from, runs: s.runs.length, bad: s.runs.filter((r) => !r.good).length }))
      .sort((a, b) => b.bad - a.bad || b.runs - a.runs);
  }
}
