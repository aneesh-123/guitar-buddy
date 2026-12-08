// Rhythm from a recording, and a forgiving on-beat check while you play.
//
// 1. Line the tab's notes up with the notes Basic Pitch heard in a recording of the song
//    (tools/audio-notes.py), part by part. The recording doesn't have to match the tab exactly:
//    extra notes (other instruments, ghost overtones) are skipped cheaply, tab notes it can't find
//    are filled in between their neighbours.
// 2. Turn the matched onset times into beat positions on the recording's beat grid, and store
//    one rhythm per part: {beats: [beat of each note from the part's first note], length}.
// 3. While you play, judge your timing against your OWN tempo (no metronome): on beat, rushing
//    (speeding up / notes early) or dragging (slowing down / notes late). Loose on purpose.

// ---------- 1. alignment ----------
/** Notes that start together (a chord, or an overtone ghost) become one onset group. */
export function onsetGroups(notes, { joinSec = 0.035, minAmp = 0.2 } = {}) {
  const groups = [];
  for (const n of [...notes].sort((a, b) => a.t - b.t)) {
    if (n.amp < minAmp) continue;
    const g = groups[groups.length - 1];
    if (g && n.t - g.t <= joinSec) { g.midis.push(n.midi); g.amp = Math.max(g.amp, n.amp); }
    else groups.push({ t: n.t, midis: [n.midi], amp: n.amp });
  }
  return groups;
}

const SCORE = { exact: 2, octave: 0.8, wrong: -1.5, extra: -0.35, missing: -1.2 };

function matchKind(e, g, shift) {
  const want = e.chord && e.chord.length ? e.chord : [e.midi];
  let oct = false;
  for (const w of want) for (const m of g.midis) {
    const d = m - (w + shift);
    if (d === 0) return 'exact';
    if (d % 12 === 0) oct = true;
  }
  return oct ? 'octave' : 'wrong';
}

/**
 * Best place for one part's notes in the recording (semi-global: the whole part, anywhere in the
 * recording). Returns {score, pairs:[group index | -1 per note], kinds, from, to} or null.
 */
export function alignPart(exp, groups, { shift = 0, usable = null, maxGapSec = 4 } = {}) {
  const n = exp.length, m = groups.length;
  if (!n || !m) return null;
  const W = m + 1;
  const S = new Float64Array((n + 1) * W), T = new Uint8Array((n + 1) * W); // 1 diag, 2 skip group, 3 skip note
  for (let i = 1; i <= n; i++) { S[i * W] = S[(i - 1) * W] + SCORE.missing; T[i * W] = 3; }
  const kinds = new Array(n);
  for (let i = 1; i <= n; i++) {
    const e = exp[i - 1];
    for (let j = 1; j <= m; j++) {
      const g = groups[j - 1];
      const ok = !usable || usable[j - 1];
      let k = ok ? matchKind(e, g, shift) : 'wrong';
      // a jump in time inside a part: don't bridge it with a match
      let diag = ok ? S[(i - 1) * W + j - 1] + SCORE[k] : -1e9;
      const skipG = S[i * W + j - 1] + SCORE.extra;
      const skipN = S[(i - 1) * W + j] + SCORE.missing;
      let best = diag, t = 1;
      if (skipG > best) { best = skipG; t = 2; }
      if (skipN > best) { best = skipN; t = 3; }
      S[i * W + j] = best; T[i * W + j] = t;
    }
  }
  let bj = 0, bs = -1e9;
  for (let j = 0; j <= m; j++) if (S[n * W + j] > bs) { bs = S[n * W + j]; bj = j; }
  const pairs = new Array(n).fill(-1);
  let i = n, j = bj;
  while (i > 0 && j >= 0) {
    const t = j === 0 ? 3 : T[i * W + j];
    if (t === 1) { const k = matchKind(exp[i - 1], groups[j - 1], shift); kinds[i - 1] = k; if (k !== 'wrong') pairs[i - 1] = j - 1; i--; j--; }
    else if (t === 2) j--;
    else { kinds[i - 1] = 'missing'; i--; }
  }
  const hit = pairs.filter((p) => p >= 0);
  if (!hit.length) return null;
  // matches across a long silence belong to another pass through the song: keep the bigger side
  const segs = [[]];
  let prevT = null;
  for (let k = 0; k < n; k++) {
    if (pairs[k] < 0) continue;
    const t = groups[pairs[k]].t;
    if (prevT != null && t - prevT > maxGapSec) segs.push([]);
    segs[segs.length - 1].push(k); prevT = t;
  }
  const keep = new Set(segs.reduce((a, b) => (b.length > a.length ? b : a)));
  for (let k = 0; k < n; k++) if (pairs[k] >= 0 && !keep.has(k)) pairs[k] = -1;
  const used = pairs.filter((p) => p >= 0);
  if (!used.length) return null;
  return { score: bs, pairs, kinds, from: used[0], to: used[used.length - 1],
    matched: used.length / n, exact: kinds.filter((k) => k === 'exact').length / n };
}

/** Every pass through the part in the recording (best first, non-overlapping). */
export function findPasses(exp, groups, { shift = 0, max = 4, minMatched = 0.6, minExact = 0.7, maxGapSec = 4 } = {}) {
  const usable = new Array(groups.length).fill(true);
  const out = [];
  const span = (a) => groups[a.to].t - groups[a.from].t;
  for (let k = 0; k < max; k++) {
    const a = alignPart(exp, groups, { shift, usable, maxGapSec });
    if (!a || a.matched < minMatched || a.exact < minExact) break;
    // a weaker pass only counts if it's nearly as good as the best one and about as long
    // (otherwise it's stray notes picked from all over the song)
    if (out.length && (a.score < 0.75 * out[0].score || span(a) > 1.3 * span(out[0]) || span(a) < 0.7 * span(out[0]))) break;
    out.push(a);
    for (let j = a.from; j <= a.to; j++) usable[j] = false;
  }
  return out.sort((a, b) => groups[a.from].t - groups[b.from].t);
}

/** Which transposition (semitones) makes the recording match the tab best (a capo, or a different key). */
export function bestShift(parts, groups, range = 12) {
  let best = { shift: 0, score: -Infinity };
  for (let s = -range; s <= range; s++) {
    let sc = 0;
    for (const exp of parts) { const a = alignPart(exp, groups, { shift: s }); if (a) sc += a.score; }
    if (sc > best.score || (sc === best.score && Math.abs(s) < Math.abs(best.shift))) best = { shift: s, score: sc };
  }
  return best.shift;
}

// ---------- 2. beats ----------
/** Seconds -> position on a beat grid (beat times from a beat tracker), extrapolating at the ends. */
export function beatPosition(t, grid) {
  const g = grid, n = g.length;
  if (n < 2) return t;
  if (t <= g[0]) return (t - g[0]) / (g[1] - g[0]);
  if (t >= g[n - 1]) return n - 1 + (t - g[n - 1]) / (g[n - 1] - g[n - 2]);
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (g[mid] <= t) lo = mid; else hi = mid; }
  return lo + (t - g[lo]) / (g[hi] - g[lo]);
}

/**
 * Beat trackers often lock onto half or double the tempo. Re-space the grid so the usual gap
 * between notes in the tune is about half a beat (a melody mostly in eighth notes).
 */
export function fitGrid(grid, gapsSec) {
  if (grid.length < 2 || !gapsSec.length) return grid;
  const per = median(grid.slice(1).map((t, i) => t - grid[i]));
  const gap = median(gapsSec);
  let r = gap / per, g = grid;
  while (r < 0.3 && g.length > 3) { g = g.filter((_, i) => i % 2 === 0); r *= 2; }
  while (r > 0.75) { const h = []; g.forEach((t, i) => { h.push(t); if (i + 1 < g.length) h.push((t + g[i + 1]) / 2); }); g = h; r /= 2; }
  return g;
}

/** Beat trackers wobble by a few tens of ms per beat: straighten the grid with a local line fit (±w beats). */
export function smoothGrid(g, w = 6) {
  if (g.length < 4) return g;
  return g.map((_, i) => {
    const a = Math.max(0, i - w), b = Math.min(g.length - 1, i + w);
    let sx = 0, sy = 0, sxx = 0, sxy = 0, n = 0;
    for (let k = a; k <= b; k++) { sx += k; sy += g[k]; sxx += k * k; sxy += k * g[k]; n++; }
    const d = n * sxx - sx * sx, slope = (n * sxy - sx * sy) / d;
    return (sy - slope * sx) / n + slope * i;
  });
}

export function median(a) {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y), k = s.length >> 1;
  return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2;
}

const q = (x, step) => Math.round(x / step) * step;

/**
 * One rhythm for a part from its passes in the recording: beat of each note from the part's first
 * note (median over passes, gaps filled in, rounded to a sixteenth), and the part's length in beats.
 */
export function partRhythm(passes, groups, grid, { step = 0.25, nextOnset = null } = {}) {
  const n = passes[0].pairs.length;
  const per = Array.from({ length: n }, () => []);
  const lengths = [];
  for (const p of passes) {
    const first = p.pairs.findIndex((x) => x >= 0);
    // beat of note 0, estimated from the first matched note and the notes it matched
    const pos = p.pairs.map((x) => (x >= 0 ? beatPosition(groups[x].t, grid) : null));
    const known = pos.map((v, i) => [i, v]).filter(([, v]) => v != null);
    if (known.length < 2) continue;
    const origin = first === 0 ? pos[0] : pos[first] - first * medianStep(known);
    pos.forEach((v, i) => { if (v != null) per[i].push(v - origin); });
    const lastI = known[known.length - 1][0];
    const lastT = groups[p.pairs[lastI]].t;
    const after = nextOnset ? nextOnset(lastT) : null;
    if (after != null && lastI === n - 1) lengths.push(beatPosition(after, grid) - origin);
  }
  let beats = per.map((v) => (v.length ? median(v) : null));
  beats[0] = 0;
  // fill in notes it never heard: evenly between their neighbours
  for (let i = 1; i < n; i++) if (beats[i] == null) {
    let k = i; while (k < n && beats[k] == null) k++;
    const a = beats[i - 1], b = k < n ? beats[k] : a + (k - i + 1) * 0.5;
    for (let j = i; j < k; j++) beats[j] = a + ((b - a) * (j - i + 1)) / (k - i + 1);
    i = k - 1;
  }
  // round to the grid, at the offset where the notes sit best on it (the first note may be a bit early or late)
  let phase = 0, bestErr = Infinity;
  for (let ph = 0; ph < step; ph += step / 25) {
    let e = 0; for (const b of beats) { const d = b - ph - q(b - ph, step); e += d * d; }
    if (e < bestErr) { bestErr = e; phase = ph; }
  }
  beats = beats.map((b) => q(b - phase, step));
  const b0 = beats[0]; beats = beats.map((b) => b - b0);
  // never two notes on the same spot (a fast hammer-on can round onto its neighbour)
  for (let i = 1; i < n; i++) if (beats[i] <= beats[i - 1]) beats[i] = beats[i - 1] + step / 2;
  const last = beats[n - 1];
  let length = lengths.length ? q(median(lengths), step) : NaN;
  const measured = length > last && length - last <= 8;
  // unknown (nothing heard right after it): round up to a whole bar of 4 beats
  if (!(length > last) || length - last > 8) length = Math.ceil((last + Math.max(0.5, gapAfter(beats))) / 4) * 4;
  return { beats, length, measured };
}
function medianStep(known) {
  const d = known.slice(1).map(([i, v], k) => (v - known[k][1]) / (i - known[k][0]));
  return median(d) || 0.5;
}
function gapAfter(beats) { const d = beats.slice(1).map((b, i) => b - beats[i]); return d.length ? median(d) : 1; }

/**
 * The whole job: tab parts + what Basic Pitch heard -> rhythm per part.
 * @param {Record<string, Array<{midi:number, chord?:number[]|null, technique?:string}>>} parts  notes of each part
 * @param {{notes:Array<{t,end,midi,amp}>, beats:number[], bpm:number}} heard  from tools/audio-notes.py
 * @returns {{bpm:number, shift:number, parts:Record<string,{beats:number[], length:number, passes:number, matched:number}>, passes:object}}
 */
export function rhythmFromRecording(parts, heard, o = {}) {
  const groups = onsetGroups(heard.notes, o);
  const names = Object.keys(parts);
  const shift = o.shift ?? bestShift(names.map((k) => parts[k]), groups, o.range ?? 12);
  const found = {};
  const gaps = [];
  for (const name of names) {
    found[name] = findPasses(parts[name], groups, { shift, max: o.maxPasses ?? 4, maxGapSec: o.maxGapSec ?? 4 });
    for (const p of found[name]) for (let i = 1; i < p.pairs.length; i++)
      if (p.pairs[i] >= 0 && p.pairs[i - 1] >= 0) gaps.push(groups[p.pairs[i]].t - groups[p.pairs[i - 1]].t);
  }
  const raw = heard.beats && heard.beats.length > 3 ? heard.beats : evenGrid(heard);
  const grid = o.fixedGrid ? raw : smoothGrid(fitGrid(raw, gaps));
  const per = median(grid.slice(1).map((t, i) => t - grid[i]));
  const nextOnset = (t) => { const g = groups.find((x) => x.t > t + 0.03); return g && g.t - t < (o.maxGapSec ?? 3) ? g.t : null; };
  const out = {};
  for (const name of names) {
    const ps = found[name];
    if (!ps.length) continue;
    const r = partRhythm(ps, groups, grid, { nextOnset });
    out[name] = { ...r, passes: ps.length, matched: +median(ps.map((p) => p.matched)).toFixed(2) };
  }
  return { bpm: +(60 / per).toFixed(1), shift, parts: out, found, groups, grid };
}
function evenGrid(heard) {
  const per = 60 / (heard.bpm || 120), end = heard.duration || Math.max(...heard.notes.map((n) => n.end));
  const g = []; for (let t = 0; t <= end + per; t += per) g.push(t);
  return g;
}

/** Beat of every note in the song (play order), from per-part rhythms. Null if a part has none. */
export function songBeats(song, rhythm) {
  if (!rhythm || !rhythm.parts) return null;
  const at = new Array(song.notes.length).fill(null);
  let t = 0;
  for (const sec of song.sections) {
    const r = rhythm.parts[sec.name];
    if (!r || r.beats.length !== sec.end - sec.start) return null;
    for (let i = sec.start; i < sec.end; i++) at[i] = t + r.beats[i - sec.start];
    t += r.length;
  }
  return { at, total: t };
}

// ---------- 3. are you on beat? ----------
export const TIMING_DEFAULTS = {
  minNotes: 6,        // need this many notes to say anything
  pauseFactor: 2.2,   // a gap this many times longer than it should be = you stopped; judge around it
  drift: 0.12,        // tempo change between first and second half that counts as speeding up / slowing down
  loose: 0.22,        // average distance from the beat (in beats) that still counts as on beat
  barOff: 0.25,       // a bar whose notes are on average this early/late gets named
};

function fit(pts) {
  const n = pts.length;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const p of pts) { sx += p.beat; sy += p.time; sxx += p.beat * p.beat; sxy += p.beat * p.time; }
  const d = n * sxx - sx * sx;
  if (!d) return null;
  const b = (n * sxy - sx * sy) / d;
  return { a: (sy - b * sx) / n, b };
}

/**
 * How was the timing of one pass? Judged against your own tempo: playing slower than the song is fine.
 * @param {Array<{beat:number, time:number, bar?:number}>} pts  expected beat and when you played it (seconds)
 * @param {{songBpm?:number}} o
 * @returns {null | {verdict:'steady'|'uneven'|'rushing'|'dragging', how:'tempo'|'notes'|null, bar:number|null, bpm:number, off:number, pace:number|null}}
 */
export function judgeTiming(pts, o = {}) {
  const c = { ...TIMING_DEFAULTS, ...o };
  pts = pts.filter((p) => p.beat != null && p.time != null).sort((a, b) => a.beat - b.beat);
  if (pts.length < c.minNotes) return null;
  // split at pauses (you stopped to think): judge the longest stretch without one
  const f0 = fit(pts);
  if (!f0 || f0.b <= 0) return null;
  const runs = [[pts[0]]];
  for (let i = 1; i < pts.length; i++) {
    const want = (pts[i].beat - pts[i - 1].beat) * f0.b, got = pts[i].time - pts[i - 1].time;
    if (got > want * c.pauseFactor + 0.4) runs.push([]);
    runs[runs.length - 1].push(pts[i]);
  }
  let use = runs.reduce((a, b) => (b.length > a.length ? b : a));
  if (use.length < c.minNotes) return null;
  // robust fit: drop notes far off the line (mic slips), refit
  let f = fit(use);
  for (let k = 0; k < 2 && f; k++) {
    const keep = use.filter((p) => Math.abs((p.time - (f.a + f.b * p.beat)) / f.b) < 0.6);
    if (keep.length >= c.minNotes) { use = keep; f = fit(use); }
  }
  if (!f || f.b <= 0) return null;
  const bpm = 60 / f.b;
  const pace = c.songBpm ? bpm / c.songBpm : null;
  // speeding up or slowing down over the pass? Compare the usual note-to-note pace (median, so one
  // early or late bar doesn't count as a tempo change) in the first and second half.
  const paces = use.slice(1).map((p, i) => ({ beat: p.beat, spb: (p.time - use[i].time) / (p.beat - use[i].beat) })).filter((x) => isFinite(x.spb) && x.spb > 0);
  const mid = use[Math.floor(use.length / 2)].beat;
  const p1 = paces.filter((x) => x.beat <= mid).map((x) => x.spb), p2 = paces.filter((x) => x.beat > mid).map((x) => x.spb);
  const res = use.map((p) => ({ p, r: (p.time - (f.a + f.b * p.beat)) / f.b }));
  const off = res.reduce((s, x) => s + Math.abs(x.r), 0) / res.length;
  if (p1.length >= 3 && p2.length >= 3) {
    const ratio = median(p2) / median(p1);
    if (ratio < 1 - c.drift) return { verdict: 'rushing', how: 'tempo', bar: null, bpm, off, pace, ratio };
    if (ratio > 1 + c.drift) return { verdict: 'dragging', how: 'tempo', bar: null, bpm, off, pace, ratio };
  }
  // a bar whose notes were all early (rushing) or all late (dragging)? Needs 2+ notes, so one
  // mis-timed detection doesn't name a bar.
  const bars = new Map();
  for (const x of res) { if (x.p.bar == null) continue; const b = bars.get(x.p.bar) || []; b.push(x.r); bars.set(x.p.bar, b); }
  let worst = null;
  for (const [bar, rs] of bars) {
    if (rs.length < 2) continue;
    const m = rs.reduce((s, v) => s + v, 0) / rs.length;
    if (Math.abs(m) >= c.barOff && (!worst || Math.abs(m) > Math.abs(worst.m))) worst = { bar, m };
  }
  if (worst) return { verdict: worst.m < 0 ? 'rushing' : 'dragging', how: 'notes', bar: worst.bar, bpm, off, pace };
  return { verdict: off <= c.loose ? 'steady' : 'uneven', how: null, bar: null, bpm, off, pace };
}

/** A short, friendly line for a timing result. */
export function timingWords(t) {
  if (!t) return '';
  const pace = t.pace && t.pace < 0.85 ? ` (you’re at about ${Math.round(t.pace * 100)}% of song speed, which is fine)` : '';
  if (t.verdict === 'steady') return `on beat ✓${pace}`;
  if (t.verdict === 'uneven') return `a bit uneven, no one spot in particular${pace}`;
  if (t.how === 'tempo') return t.verdict === 'rushing' ? `speeding up as you go (rushing)${pace}` : `slowing down as you go (dragging)${pace}`;
  return t.verdict === 'rushing' ? `rushing a little in bar ${t.bar}${pace}` : `dragging a little in bar ${t.bar}${pace}`;
}
