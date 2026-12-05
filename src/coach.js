// Finding where someone struggles with a song, across run-throughs.
//
// Each run-through gives, per tab note: how many tries it took, which wrong notes were
// heard, whether the listener had to be skipped past it, and when it was hit. From the
// hit times we get *hesitation*: a pause before a note that is much longer than the
// player's own pace. Hesitation doesn't depend on hearing every note right, so it still
// works when the listener misses a note now and then.
//
// A note becomes a trouble spot only when a problem shows up more than once: in two
// runs, or twice in the same run (e.g. two wrong tries, or a wrong note and a pause).
// One mis-hear never sends the player off to practise the wrong bit.

import { midiToName } from './notes.js';

export const COACH_DEFAULTS = {
  pauseFactor: 2.2,     // a gap this many times the player's usual gap is a hesitation...
  pauseMinSec: 1.0,     // ...and at least this long
  recentRuns: 3,        // look at the last few runs (older ones may be fixed by now)
  minEvidence: 2,       // problems needed at a note before it's a trouble spot
  before: 2,            // a spot includes this many notes before the trouble (the move into it)...
  after: 1,             // ...and this many after
  maxSpotNotes: 8,
};

/**
 * Summarise one run-through.
 * @param {Array} stats  TabFollower stats ({tries, wrong:[midi], missed, hitTime})
 * @param {Set<number>|number[]} skipped  note indices the player skipped because the listener missed them
 * @returns {{notes: Array<{index, tries, wrong:number[], missed:boolean, skipped:boolean, gap:number|null, pause:boolean}>, pace:number|null, firstTry:number, seconds:number}}
 */
export function summariseRun(stats, skipped = [], o = {}) {
  const c = { ...COACH_DEFAULTS, ...o };
  // o.beats (optional, by note index): how long each note lasts in beats. Then a gap is
  // judged against the length of the note before it (a held note isn't a hesitation), and
  // pace is seconds per beat.
  const beats = o.beats || null;
  const sk = new Set(skipped);
  const gaps = [];
  let prevT = null, prevI = null;
  const notes = stats.map((s) => {
    const gap = s.hitTime != null && prevT != null ? s.hitTime - prevT : null;
    const len = beats && prevI != null ? beats[prevI] || 1 : 1; // beats the gap should last
    // after a skip (the listener missed it) the time is unknown, so the next gap is too
    if (sk.has(s.index)) prevT = null; else if (s.hitTime != null) { prevT = s.hitTime; prevI = s.index; }
    if (gap != null && gap > 0) gaps.push(gap / len);
    return { index: s.index, tries: s.tries, wrong: [...(s.wrong || [])], partials: s.partials || 0, missed: !!s.missed, skipped: sk.has(s.index), gap, len, pause: false };
  });
  const sorted = [...gaps].sort((a, b) => a - b);
  const pace = sorted.length ? sorted[sorted.length >> 1] : null;
  if (pace != null) for (const n of notes) n.pause = n.gap != null && n.gap > Math.max(c.pauseMinSec, c.pauseFactor * pace * n.len);
  const hits = stats.filter((s) => s.hitTime != null).map((s) => s.hitTime);
  return {
    notes, pace,
    firstTry: notes.filter((n) => n.tries === 1 && !n.missed && !n.skipped && !n.wrong.length && !n.partials).length,
    seconds: hits.length > 1 ? hits[hits.length - 1] - hits[0] : 0,
  };
}

/** Problems at one note in one run: each wrong try counts, plus a pause, plus a miss. Skips don't (that was the listener). */
function problems(n) {
  return { wrong: n.wrong.length + (n.partials || 0), partial: n.partials || 0, pause: n.pause ? 1 : 0, missed: n.missed && !n.skipped ? 1 : 0 };
}

/**
 * Trouble spots from the recent runs, worst first.
 * @param {Array} runs  summariseRun() results, oldest first
 * @param {Array} tabNotes  parseTab notes (for names and positions)
 * @returns {Array<{start, end, notes:number[], score, reasons:string[]}>}  end exclusive
 */
export function findTroubleSpots(runs, tabNotes, o = {}) {
  const c = { ...COACH_DEFAULTS, ...o };
  const recent = runs.slice(-c.recentRuns);
  const per = new Map(); // note index -> {score, runsWith, wrong:Map(midi->count), pauses, misses}
  for (const r of recent) {
    for (const n of r.notes) {
      const p = problems(n);
      const total = p.wrong + p.pause + p.missed;
      if (!total) continue;
      const e = per.get(n.index) || { score: 0, runsWith: 0, wrong: new Map(), partials: 0, pauses: 0, misses: 0 };
      e.score += total; e.runsWith++; e.pauses += p.pause; e.misses += p.missed; e.partials += p.partial;
      for (const m of n.wrong) e.wrong.set(m, (e.wrong.get(m) || 0) + 1);
      per.set(n.index, e);
    }
  }
  const trouble = [...per.entries()].filter(([, e]) => e.score >= c.minEvidence).sort((a, b) => a[0] - b[0]);
  // group neighbouring trouble notes into spots, with the lead-in
  const spots = [];
  for (const [i, e] of trouble) {
    const start = Math.max(0, i - c.before), end = Math.min(tabNotes.length, i + c.after + 1);
    const last = spots[spots.length - 1];
    if (last && start <= last.end && Math.max(end, last.end) - last.start <= c.maxSpotNotes) {
      last.end = Math.max(last.end, end); last.notes.push(i); last.score += e.score; last.detail.push([i, e]);
    } else spots.push({ start, end, notes: [i], score: e.score, detail: [[i, e]] });
  }
  const name = (i) => `note ${i + 1} (${tabNotes[i].name})`;
  for (const s of spots) {
    s.reasons = s.detail.map(([i, e]) => {
      const bits = [];
      if (e.wrong.size) {
        const [m, k] = [...e.wrong.entries()].sort((a, b) => b[1] - a[1])[0];
        bits.push(`played ${midiToName(m)} instead${k > 1 ? ` (${k}×)` : ''}`);
      }
      if (e.partials) bits.push(`only some of the strings rang${e.partials > 1 ? ` (${e.partials}×)` : ''}`);
      if (e.pauses) bits.push(`paused before it${e.pauses > 1 ? ` in ${e.pauses} runs` : ''}`);
      if (e.misses) bits.push('skipped past it');
      return `${name(i)}: ${bits.join(', ')}`;
    });
    delete s.detail;
  }
  return spots.sort((a, b) => b.score - a.score);
}

