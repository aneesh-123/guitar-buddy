// "Where am I?" reader for play-along (score following with jumps).
// The old reader is a pointer that waits on one note and can only skip 2 ahead, so it can't find
// you mid-song or follow you back. This one asks, for every note it hears: which note of the whole
// song is this most likely to be? Playing on to the next note is free, a note the mic missed costs
// a little, a wrong note a bit more, a stray sound (ringing open string, doubled pluck) a bit, and a
// jump (starting mid-song, going back to retry, skipping ahead) a fixed amount. Cheapest story wins.
// Idea from Nakamura et al., score following for practice with errors, repeats and skips.
// Pure logic (no DOM). Bench: tools/along-bench.js, tools/along-compare.js.

export const JUMP_DEFAULTS = { unheard: 0.8, wrong: 1.5, extra: 1.0, jump: 3.0, start: 0.5, maxGap: 3, slipSemis: 4,
  backJump: 1.5, backWindow: 8 }; // going back a few notes to retry is common: cheaper than other jumps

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
  if (!N || !heard.length) return { path: [], live: [] };
  // a pitch far from the note is never a slip there (an open string ringing, an octave-low guess)
  const emit = (i, m) => (notes[i].midi === m || (notes[i].chord || []).includes(m) ? 0 : Math.abs(notes[i].midi - m) > o.slipSemis ? Infinity : o.wrong);
  let cost = new Float64Array(N).fill(o.start);
  const back = [], live = [];
  for (let j = 0; j < heard.length; j++) {
    const m = heard[j].midi, next = new Float64Array(N), from = new Int32Array(N), kind = new Array(N);
    let best = 0; for (let i = 1; i < N; i++) if (cost[i] < cost[best]) best = i;
    for (let i = 0; i < N; i++) {
      let c = cost[i] + o.extra, f = i, k = 'x';
      for (let g = 1; g <= o.maxGap && i - g >= 0; g++) { const v = cost[i - g] + (g - 1) * o.unheard + emit(i, m); if (v < c) { c = v; f = i - g; k = 's'; } }
      const v = cost[best] + o.jump + emit(i, m); if (v < c) { c = v; f = best; k = 'j'; }
      for (let b = i; b <= i + o.backWindow && b < N; b++) { const w = cost[b] + o.backJump + emit(i, m); if (w < c) { c = w; f = b; k = 'j'; } }
      if (j === 0) { const s = o.start + emit(i, m); if (s <= c) { c = s; f = -1; k = 'j'; } }
      next[i] = c; from[i] = f; kind[i] = k;
    }
    cost = next; back.push({ from, kind });
    let b = 0; for (let i = 1; i < N; i++) if (cost[i] < cost[b]) b = i;
    live.push(b);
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
  return { path, live };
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
