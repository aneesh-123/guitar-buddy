// Song plan: the whole song as a chain of small steps, taught the same way as bars 26–27.
//
// Each part (Intro, Riff 1 ...) is learned once, even if the song repeats it:
//   two bars, the next two bars, join them, the next two, join from the start ... until the
//   whole riff; then, once every part is learned, the whole song (first time through).
// A step is "learned" when its lesson is done; "by memory" when it was done with every note
// hidden (Learn without looking). Progress lives in localStorage (see SongProgress).
// Pure logic (no DOM).

export const PLAN_DEFAULTS = {
  chunkBars: 2,   // bars per new chunk
  tinyBar: 3,     // a leftover last bar with fewer notes than this joins the chunk before it
  maxNotes: 16,   // two bars with more notes than this are taught one bar at a time
};

const span = (from, to) => (from === to ? `${from}` : `${from}-${to}`);
export const barsText = (from, to) => (from === to ? `bar ${from}` : `bars ${from}–${to}`);

/**
 * @param {{sections:Array<{name,start,end}>, bars:number[]}} song  built song (practice.js buildSong)
 * @returns {{parts:Array<{name, from, to, steps:Array}>, steps:Array, song:{from,to,id,kind}|null}}
 *   every step: {id:'26-27', from, to, kind:'new'|'join'|'part'|'song', part}
 */
export function songPlan(song, o = {}) {
  const O = { ...PLAN_DEFAULTS, ...o };
  const seen = new Set();
  const parts = [];
  for (const sec of song.sections) {
    if (seen.has(sec.name)) continue;
    seen.add(sec.name);
    const barList = [...new Set(song.bars.slice(sec.start, sec.end))];
    const count = (b) => song.bars.slice(sec.start, sec.end).filter((x) => x === b).length;
    // chunks of chunkBars bars; a tiny leftover bar joins the chunk before it
    const chunks = [];
    for (let i = 0; i < barList.length;) {
      let c = barList.slice(i, i + O.chunkBars);
      if (c.length > 1 && c.reduce((t, b) => t + count(b), 0) > O.maxNotes) c = c.slice(0, 1);
      chunks.push(c); i += c.length;
    }
    const last = chunks[chunks.length - 1];
    if (chunks.length > 1 && last.length === 1 && count(last[0]) < O.tinyBar) chunks[chunks.length - 2].push(...chunks.pop());
    const from = barList[0], to = barList[barList.length - 1];
    const steps = [];
    chunks.forEach((c, k) => {
      const a = c[0], b = c[c.length - 1];
      const whole = a === from && b === to;
      steps.push({ id: span(a, b), from: a, to: b, kind: whole ? 'part' : 'new', part: sec.name });
      if (k > 0) steps.push({ id: span(from, b), from, to: b, kind: b === to ? 'part' : 'join', part: sec.name });
    });
    parts.push({ name: sec.name, from, to, steps });
  }
  const all = parts.flatMap((p) => p.steps);
  let songStep = null;
  if (parts.length > 1) {
    const from = Math.min(...parts.map((p) => p.from)), to = Math.max(...parts.map((p) => p.to));
    songStep = { id: span(from, to), from, to, kind: 'song', part: null };
    all.push(songStep);
  }
  return { parts, steps: all, song: songStep };
}

/** Short label for a step button: "26–27", "Join 26–29", "All of Riff 4", "Whole song". */
export function stepLabel(s) {
  const b = s.from === s.to ? `${s.from}` : `${s.from}–${s.to}`;
  if (s.kind === 'join') return `Join ${b}`;
  if (s.kind === 'part') return `All of ${s.part}`;
  if (s.kind === 'song') return 'Whole song';
  return b;
}

/** Saved progress for one song: step id -> {learned:true, memory:boolean, at}. */
export class SongProgress {
  /** @param {string} title  @param {Storage|null} store */
  constructor(title, store = null, key = 'gb-song-progress') {
    this.title = title; this.store = store; this.key = key;
    let all = {};
    try { all = JSON.parse(store?.getItem(key)) || {}; } catch {}
    this.steps = (all[title] && all[title].steps) || {};
    this.last = (all[title] && all[title].last) || null;
  }

  _save() {
    if (!this.store) return;
    let all = {};
    try { all = JSON.parse(this.store.getItem(this.key)) || {}; } catch {}
    all[this.title] = { steps: this.steps, last: this.last };
    this.store.setItem(this.key, JSON.stringify(all));
  }

  /** 'memory' | 'learned' | null */
  status(id) { const s = this.steps[id]; return s ? (s.memory ? 'memory' : 'learned') : null; }

  /** A step's lesson is done. Memory never gets downgraded by a later run with notes showing. */
  learned(id, memory = false) {
    const was = this.steps[id];
    this.steps[id] = { learned: true, memory: !!(memory || (was && was.memory)), at: Date.now() };
    this._save();
  }

  setLast(id) { this.last = id; this._save(); }

  reset() { this.steps = {}; this.last = null; this._save(); }

  /** The first step of the plan not learned yet (or null when the whole song is). */
  next(plan, after = null) {
    const i = after ? plan.steps.findIndex((s) => s.id === after.id) : -1;
    return plan.steps.slice(i + 1).find((s) => !this.status(s.id)) || plan.steps.find((s) => !this.status(s.id)) || null;
  }

  /** How far a part is: {done, total, status:'memory'|'learned'|'some'|null}. */
  partStatus(part) {
    const total = part.steps.length;
    const done = part.steps.filter((s) => this.status(s.id)).length;
    const whole = part.steps[part.steps.length - 1];
    const st = this.status(whole.id);
    return { done, total, status: st || (done ? 'some' : null) };
  }
}

/**
 * Learning pieces for a bit with no rhythm (imported tabs): phrases of about 4 notes, built up
 * like the bars 26–27 lesson (A, B, A+B, C, B+C ... all of it).
 */
export function evenPieces(n, size = 4) {
  if (n <= size + 1) return [{ start: 0, end: n, kind: 'whole' }];
  const k = Math.ceil(n / size), phrases = [];
  for (let j = 0; j < k; j++) phrases.push([Math.round((j * n) / k), Math.round(((j + 1) * n) / k)]);
  const out = [];
  phrases.forEach(([s, e], j) => {
    out.push({ start: s, end: e, kind: 'new' });
    if (j > 0) out.push({ start: phrases[j - 1][0], end: e, kind: 'join' });
  });
  out.push({ start: 0, end: n, kind: 'whole' });
  return out;
}
