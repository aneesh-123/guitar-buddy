// "Where am I?" reader for play-along (score following with jumps).
// The old reader is a pointer that waits on one note and can only skip 2 ahead, so it can't find
// you mid-song or follow you back. This one asks, for every note it hears: which note of the whole
// song is this most likely to be? Playing on to the next note is free, a note the mic missed costs
// a little, a wrong note a bit more, a stray sound (ringing open string, doubled pluck) a bit, and a
// jump (starting mid-song, going back to retry, skipping ahead) a fixed amount. Cheapest story wins.
// Idea from Nakamura et al., score following for practice with errors, repeats and skips.
// Pure logic (no DOM). Bench: tools/along-bench.js, tools/along-compare.js.

/** Do spots a and b play the same notes around them (the same riff, repeated)? */
export function sameNotes(notes, a, b, ctx = 3) {
  if (a === b) return true;
  for (let d = -ctx; d <= ctx; d++) { const x = notes[a + d], y = notes[b + d]; if (!x !== !y || (x && x.midi !== y.midi)) return false; }
  return true;
}

export const JUMP_DEFAULTS = { unheard: 0.8, wrong: 1.5, extra: 1.0, jump: 3.0, start: 0.5, maxGap: 3, slipSemis: 4,
  backJump: 1.5, backWindow: 8,
  near: null, nearBack: 12, nearAhead: 20, farStart: 1.5 }; // going back a few notes to retry is common: cheaper than other jumps

/**
 * @param {Array<{midi:number, chord?:number[]}>} notes  the whole song
 * @param {Array<{midi:number}>} heard  notes heard so far, in time order
 * @returns {{path:Array<{index:number, kind:'s'|'j'|'x', right:boolean}>, live:number[]}}
 *   path: hindsight story, one entry per heard note (kind x = stray sound, j = jumped here)
 *   live: the best guess at each heard note with no hindsight (the cursor)
 */
export function jumpFollow(notes, heard, o = {}) {
  o = { ...JUMP_DEFAULTS, ...o };
  const N = notes.length;
  if (!N || !heard.length) return { path: [], live: [], margin: [] };
  // a pitch far from the note is never a slip there (an open string ringing, an octave-low guess)
  const emit = (i, m) => (notes[i].midi === m || (notes[i].chord || []).includes(m) ? 0 : Math.abs(notes[i].midi - m) > o.slipSemis ? Infinity : o.wrong);
  const same = (a, b) => sameNotes(notes, a, b);
  // where you were last (o.near): after a pause you usually carry on, or go back a little, from there
  const startAt = (i) => (o.near == null ? o.start : i >= o.near - o.nearBack && i <= o.near + o.nearAhead ? 0 : o.start + o.farStart);
  let cost = Float64Array.from({ length: N }, (_, i) => startAt(i));
  const back = [], live = [], margin = [];
  for (let j = 0; j < heard.length; j++) {
    const m = heard[j].midi, next = new Float64Array(N), from = new Int32Array(N), kind = new Array(N);
    let best = 0; for (let i = 1; i < N; i++) if (cost[i] < cost[best]) best = i;
    for (let i = 0; i < N; i++) {
      let c = cost[i] + o.extra, f = i, k = 'x';
      for (let g = 1; g <= o.maxGap && i - g >= 0; g++) { const v = cost[i - g] + (g - 1) * o.unheard + emit(i, m); if (v < c) { c = v; f = i - g; k = 's'; } }
      const v = cost[best] + o.jump + emit(i, m); if (v < c) { c = v; f = best; k = 'j'; }
      for (let b = i; b <= i + o.backWindow && b < N; b++) { const w = cost[b] + o.backJump + emit(i, m); if (w < c) { c = w; f = b; k = 'j'; } }
      if (j === 0) { const s = startAt(i) + emit(i, m); if (s <= c) { c = s; f = -1; k = 'j'; } }
      next[i] = c; from[i] = f; kind[i] = k;
    }
    cost = next; back.push({ from, kind });
    let b = 0; for (let i = 1; i < N; i++) if (cost[i] < cost[b]) b = i;
    // how sure: the best spot vs the best spot elsewhere that plays different notes (a repeat of the
    // same riff doesn't count against it: it looks and sounds the same)
    let other = Infinity;
    for (let i = 0; i < N; i++) if (Math.abs(i - b) > 4 && cost[i] < other && !same(i, b)) other = cost[i];
    live.push(b); margin.push(other - cost[b]);
  }
  const path = new Array(heard.length);
  let i = 0; for (let k = 1; k < N; k++) if (cost[k] < cost[i]) i = k;
  for (let j = heard.length - 1; j >= 0; j--) {
    const { from, kind } = back[j];
    path[j] = { index: i, kind: kind[i], right: kind[i] !== 'x' && emit(i, heard[j].midi) === 0, heard: heard[j].midi };
    if (kind[i] !== 'x') i = from[i];
  }
  // the first real note's "jump" is just where you started
  const first = path.find((q) => q.kind !== 'x'); if (first) first.start = true;
  return { path, live, margin };
}

/**
 * Turn a try into verdicts for the play-along (StruggleTracker / showRange):
 * right or wrong per note you played, and going back to retry counts as a slip at the note
 * you didn't get past (it's the clearest sign of a struggle).
 */
export function jumpVerdicts(notes, heard, o = {}) {
  const { path } = jumpFollow(notes, heard, o);
  const v = new Map();
  let prev = null;
  for (const q of path) {
    if (q.kind === 'x') continue;
    if (prev != null && q.kind === 'j' && !q.start && q.index <= prev && prev + 1 < notes.length && !v.has(prev + 1)) {
      v.set(prev + 1, { index: prev + 1, verdict: 'skipped', wentBack: true });
    }
    // a note you got wrong (or got stuck before) stays marked, even if a retry got it right
    if (!v.has(q.index) || (v.get(q.index).verdict === 'right' && !q.right)) v.set(q.index, q.right ? { index: q.index, verdict: 'right' } : { index: q.index, verdict: 'wrong', heard: q.heard });
    prev = q.index;
  }
  return { verdicts: [...v.values()].sort((a, b) => a.index - b.index), stray: [], path };
}

export const CURSOR_DEFAULTS = { run: 3, margin: 1.5, firstMargin: 1.0, backMargin: 0.5, stepMax: 6, back: 12, ahead: 20 }; // far jumps: strict; playing on or going back a bar: quick // stepMax: the mic can miss a few notes, so playing on can look like a skip ahead

/**
 * What the screen shows. Playing on (the next 1-3 notes from where it shows you) moves it at once.
 * Anywhere else (a jump) moves it only when the last few guesses agree, step by step, on a run
 * ending there, and that spot clearly beats everywhere else. Otherwise it stays put.
 */
export class LiveCursor {
  /** @param {Array} [notes] the song: lets it stay put when the best guess is the same riff repeated elsewhere */
  constructor(notes = null, o = {}) { this.notes = notes; this.o = { ...CURSOR_DEFAULTS, ...o }; this.shown = null; }
  reset() { this.shown = null; }
  /** @param {number[]} live  @param {number[]} margin  from jumpFollow; returns {index, moved, jumped} */
  update(live, margin) {
    const r = this._update(live, margin);
    r.guess = live.length ? live[live.length - 1] : null; // the best guess right now (shown faintly)
    return r;
  }
  _update(live, margin) {
    const n = live.length; if (!n) return { index: this.shown, moved: false };
    const i = live[n - 1], d = this.shown == null ? null : i - this.shown, M = this.o.stepMax;
    if (d === 0) return { index: i, moved: false };
    // the best guess is a repeat of the riff you're on: carry on here instead of hopping to the copy
    if (d != null && this.notes && !(d >= 1 && d <= M)) {
      for (let k = 1; k <= 3; k++) if (sameNotes(this.notes, this.shown + k, i)) { this.shown += k; return { index: this.shown, moved: true, jumped: false }; }
      if (sameNotes(this.notes, this.shown, i)) return { index: this.shown, moved: false };
    }
    // going back a little to retry, or on to the next bar after a pause: move once two notes agree (one odd note doesn't drag it back)
    if (d != null && (d < 0 || d > M) && d >= -this.o.back && d <= this.o.ahead && n >= 2) {
      const s = i - live[n - 2];
      if (s >= 1 && s <= M && margin[n - 1] >= this.o.backMargin) { this.shown = i; return { index: i, moved: true, jumped: false }; }
      return { index: this.shown, moved: false };
    }
    if (d != null && d >= 1 && d <= M) { this.shown = i; return { index: i, moved: true, jumped: false }; }
    const k = this.o.run;
    if (n < k) return { index: this.shown, moved: false };
    for (let j = n - k + 1; j < n; j++) { const s = live[j] - live[j - 1]; if (s < 1 || s > M) return { index: this.shown, moved: false }; }
    if (margin[n - 1] < (this.shown == null ? this.o.firstMargin : this.o.margin)) return { index: this.shown, moved: false };
    this.shown = i; return { index: i, moved: true, jumped: true };
  }
}
