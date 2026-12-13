// Practice assistant: a tab reader that follows you through a song made of named parts
// (Intro, Riff 1, ...), keeps score per part, and zooms in on a part or a few bars when you
// ask for it (by voice) or when it notices a part keeps tripping you up.
//
// Pure logic (no DOM) so it can be tested: building the song, parsing what you said,
// judging a pass through a part, progress, and finding where you are after a jump.
import { parseTab } from './tab.js';
import { barNumbers } from './lesson.js';
import { songBeats, judgeTiming } from './rhythm.js';

export const PRACTICE_DEFAULTS = {
  learnedAfter: 3,     // clean runs in a row before a part counts as learned
  slipsPerNote: 1 / 14, // leeway: this many slips per note still counts as a clean run (min 1)
  troubleSlips: 2,     // slips in one pass before it suggests drilling a part
};

/**
 * A song as named parts played in an order. Built-in songs without parts get one part per tab line.
 * @param {{title:string, tab?:string, parts?:Record<string,string>, order?:string[], extra?:string[]}} s
 * @returns {{title, tabText, notes, bars, sections:Array<{name,start,end,headerLine,firstLine,lastLine}>, partNames:string[]}}
 */
export function buildSong(s) {
  let parts = s.parts, order = s.order;
  if (!parts) {
    const blocks = s.tab.replace(/\r/g, '').split(/\n\s*\n/).filter((b) => b.trim());
    parts = {}; order = [];
    blocks.forEach((b, i) => { const n = blocks.length > 1 ? `Line ${i + 1}` : 'Song'; parts[n] = b; order.push(n); });
  }
  const lines = [];
  const heads = [];
  for (const name of order) {
    heads.push({ name, headerLine: lines.length });
    lines.push(`[${name}]`);
    for (const l of parts[name].replace(/\r/g, '').split('\n')) lines.push(l);
    lines.push('');
  }
  const tabText = lines.join('\n');
  const { notes } = parseTab(tabText);
  const bars = notes.length ? barNumbers(tabText, notes) : [];
  const sections = heads.map((h, k) => {
    const lastLine = k + 1 < heads.length ? heads[k + 1].headerLine - 1 : lines.length - 1;
    const idx = notes.filter((n) => n.at[0].line > h.headerLine && n.at[0].line <= lastLine).map((n) => n.index);
    return { name: h.name, start: idx.length ? idx[0] : 0, end: idx.length ? idx[idx.length - 1] + 1 : 0, headerLine: h.headerLine, firstLine: h.headerLine + 1, lastLine };
  }).filter((x) => x.end > x.start);
  const partNames = [...new Set(sections.map((x) => x.name))];
  const extra = (s.extra || []).filter((n) => parts[n] && !partNames.includes(n));
  const song = { title: s.title, tabText, notes, bars, sections, partNames, extra, parts };
  // rhythm (tools/rhythm-from-audio.js): the beat each note falls on, and the song's tempo
  const sb = s.rhythm ? songBeats(song, s.rhythm) : null;
  if (sb) Object.assign(song, { rhythm: s.rhythm, bpm: s.rhythm.bpm, beatAt: sb.at, totalBeats: sb.total });
  return song;
}

/** A part on its own (for drilling a part that isn't in the play order, like Chords). */
export function buildPart(song, name) {
  return buildSong({ title: name, parts: { [name]: song.parts[name] }, order: [name], ...(song.rhythm && song.rhythm.parts[name] ? { rhythm: song.rhythm } : {}) });
}

/** Which section (in play order) a note index is in. */
export function sectionAt(song, index) {
  return song.sections.find((x) => index >= x.start && index < x.end) || null;
}

/** First occurrence of a part, as a note range. */
export function partRange(song, name) {
  const x = song.sections.find((s) => s.name === name);
  return x ? { start: x.start, end: x.end } : null;
}

/** Note range of bars from..to (inclusive), or null. */
export function barRange(song, from, to = from) {
  if (to < from) [from, to] = [to, from];
  const idx = song.bars.map((b, i) => (b >= from && b <= to ? i : -1)).filter((i) => i >= 0);
  return idx.length ? { start: idx[0], end: idx[idx.length - 1] + 1 } : null;
}

// ---------- what you said ----------
const NUM = { one: 1, won: 1, two: 2, to: 2, too: 2, three: 3, tree: 3, four: 4, for: 4, fore: 4, five: 5, six: 6, sex: 6, seven: 7,
  eight: 8, ate: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, last: -1 };

function normalise(text) {
  let t = ' ' + text.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
  // speech recognition hears "riff" as all sorts of things
  t = t.replace(/ (riffs|rift|rifts|rif|reef|reefs|ref|ruff|rough|wrif|rhiff|rith|riff's) /g, ' riff ');
  t = t.replace(/ (bars|barre|bar's|ba|baa) /g, ' bar ');
  t = t.replace(/ (practise|practicing|practising) /g, ' practice ');
  return t;
}
const num = (w) => (w == null ? null : /^\d+$/.test(w) ? +w : NUM[w] ?? null);

/**
 * What a spoken phrase asks for.
 * @returns {null | {cmd:'zoom', part?:string, bars?:[number,number], that?:boolean}
 *   | {cmd:'teach', part?:string, bars?:[number,number], that?:boolean}
 *   | {cmd:'whole'|'moveon'|'top'|'yes'|'no'|'hear'|'slow'|'progress'|'timing'|'next'|'prev'|'skip'|'again'|'build'|'stop'|'mute'|'unmute'}}
 */
export function parseCommand(text, song) {
  const t = normalise(text);
  const has = (re) => re.test(t);
  // parts by name ("riff 2", "the intro", "chords")
  const names = [...song.partNames, ...(song.extra || [])];
  let part = null;
  const m = / riff (\w+) /.exec(t);
  if (m) {
    const k = num(m[1]);
    const riffs = names.filter((n) => /^riff \d+$/i.test(n));
    if (k === -1 && riffs.length) part = riffs[riffs.length - 1];
    else if (k != null) part = names.find((n) => n.toLowerCase() === `riff ${k}`) || null;
  }
  if (!part) for (const n of names) {
    const [, key, k] = /^(.*?)\s*(\d+)?$/.exec(n.toLowerCase());
    if (!k) { if (t.includes(` ${key} `) || (key === 'chords' && t.includes(' chord '))) { part = n; break; } continue; }
    const r = new RegExp(` ${key} (\\w+) `).exec(t);
    if (r && num(r[1]) === +k) { part = n; break; }
  }
  const b = / bar (\w+)(?: (?:to|through|and|till|until) (?:bar )?(\w+))? /.exec(t);
  const bars = b && num(b[1]) > 0 ? [num(b[1]), num(b[2]) > 0 ? num(b[2]) : num(b[1])] : null;
  // "bar to 5" etc: "to" read as two is fine, it's still a number

  if (has(/ (stop teaching|stop the lesson|end the lesson|enough teaching|let me play|i'm done|im done|i am done) /)) return { cmd: 'whole' };
  if (has(/ (move on|moving on|let's move on|lets move on) /)) return { cmd: 'moveon' };
  if (has(/ (zoom out|whole song|full song|entire song|whole thing|all of it|the song|back out) /)) return { cmd: 'whole' };
  // teaching mode: "teach me riff 2", "teach me this part", "I want to learn this section more", "I'm lost"
  if (has(/ (teach|teaching|learn|i'm lost|im lost|i am lost|help me with|walk me through|break it down|break this down|break that down) /))
    return { cmd: 'teach', ...(part ? { part } : bars ? { bars } : { that: true }) };
  if (part || bars) return { cmd: 'zoom', ...(part ? { part } : { bars }) };
  if (has(/ (that part|this part|that bit|this bit|that one|this one|that riff|this riff|that section|this section|hammer that|hammer this|drill that|drill this|practice that|practice this|work on that|work on this|zoom in) /)) return { cmd: 'zoom', that: true };
  if (has(/ (from the top|start over|from the beginning|restart) /)) return { cmd: 'top' };
  if (has(/ (slower|slow it down|slowly|slow down) /)) return { cmd: 'slow' };
  if (has(/ (play it|hear it|show me|let me hear|how does it go|demo|play that for me|play it for me) /)) return { cmd: 'hear' };
  if (has(/ (how's my timing|hows my timing|how is my timing|my timing|my rhythm|how's my rhythm|on beat|on the beat|in time|my tempo|am i rushing|am i dragging|timing) /)) return { cmd: 'timing' };
  if (has(/ (how am i doing|progress|how far|how much|my score|status) /)) return { cmd: 'progress' };
  if (has(/ (add the part before|add the one before|with the part before|build it up|build up|in context|connect it) /)) return { cmd: 'build' };
  if (has(/ (next part|next section|next riff) /)) return { cmd: 'next' };
  if (has(/ (previous part|last part|part before|go back) /)) return { cmd: 'prev' };
  if (has(/ (i played it|you missed|it missed|skip it|skip that|that was right) /)) return { cmd: 'skip' };
  if (has(/ (be quiet|stop talking|don't talk|dont talk|no talking|mute|shush|shut up|text only) /)) return { cmd: 'mute' };
  if (has(/ (talk to me|talk back|speak up|unmute|voice on|out loud) /)) return { cmd: 'unmute' };
  if (has(/ (stop|quiet|enough) /)) return { cmd: 'stop' };
  if (has(/ (again|one more time|retry|redo|once more) /)) return { cmd: 'again' };
  if (has(/ (yes|yeah|yep|yup|sure|ok|okay|i'm ready|im ready|ready|let's do it|lets do it|let's go|lets go|sounds good|do it) /)) return { cmd: 'yes' };
  if (has(/ (no|nope|nah|not yet|not really|keep going|keep drilling|not ready) /)) return { cmd: 'no' };
  return null;
}

// ---------- judging a pass ----------
/** Slips per note in [start,end) from TabFollower stats (stats indexed like the follower's expected list). */
export function slipsIn(stats, start, end, skipped = new Set()) {
  let slips = 0; const at = [];
  for (const s of stats) {
    if (s.index < start || s.index >= end || skipped.has(s.index)) continue;
    const n = (s.wrong ? s.wrong.length : 0) + (s.partials || 0) + (s.missed ? 1 : 0);
    if (n) { slips += n; at.push(s.index); }
  }
  return { slips, at };
}

/**
 * Timing of one pass through notes [start,end) of `view` (a built song with rhythm), from the follower's
 * hit times. Hammer-ons/pull-offs are left out (heard late), and so are notes it guessed after you jumped.
 */
export function timingIn(view, stats, start, end, skipped = new Set()) {
  if (!view.beatAt) return null;
  const pts = [];
  for (let i = start; i < end; i++) {
    const st = stats[i], n = view.notes[i];
    if (!st || st.hitTime == null || st.located || st.missed || skipped.has(i)) continue;
    if (n.technique === 'legato') continue;
    pts.push({ beat: view.beatAt[i], time: st.hitTime, bar: view.bars[i] });
  }
  return judgeTiming(pts, { songBpm: view.bpm });
}

/** Is a pass through `notes` notes with `slips` slips clean enough (with leeway for the mic)? */
export function isClean(slips, notes, o = PRACTICE_DEFAULTS) {
  return slips <= Math.max(1, Math.floor(notes * o.slipsPerNote));
}

// ---------- progress ----------
export class Progress {
  /** @param {object|null} saved  from toJSON() */
  constructor(saved, o = {}) {
    this.o = { ...PRACTICE_DEFAULTS, ...o };
    this.parts = (saved && saved.parts) || {};
    this.days = (saved && saved.days) || {};
  }
  part(name) { return (this.parts[name] ||= { streak: 0, best: 0, clean: 0, runs: 0, slips: 0, learned: false }); }
  _today() { const d = new Date().toISOString().slice(0, 10); return (this.days[d] ||= { runs: 0, clean: 0, learned: [], wholeRuns: 0, minutes: 0 }); }
  /** Record one pass through a part. Returns {clean, streak, learnedNow}. */
  record(name, slips, notes) {
    const p = this.part(name), day = this._today();
    const clean = isClean(slips, notes, this.o);
    p.runs++; day.runs++; p.slips += slips;
    if (clean) { p.clean++; p.streak++; day.clean++; } else p.streak = 0;
    p.best = Math.max(p.best, p.streak);
    let learnedNow = false;
    if (!p.learned && p.streak >= this.o.learnedAfter) { p.learned = true; learnedNow = true; day.learned.push(name); }
    return { clean, streak: p.streak, learnedNow };
  }
  wholeRun() { this._today().wholeRuns++; }
  /** 0..1 for one part: learned = 1, else best streak so far out of learnedAfter. */
  level(name) {
    const p = this.parts[name];
    if (!p) return 0;
    return p.learned ? 1 : Math.min(1, p.best / this.o.learnedAfter) * 0.9;
  }
  /** 0..1 for the song, weighted by how many notes each part has (first occurrence). */
  overall(song) {
    let tot = 0, got = 0;
    for (const name of song.partNames) {
      const r = partRange(song, name); const w = r.end - r.start;
      tot += w; got += w * this.level(name);
    }
    return tot ? got / tot : 0;
  }
  today() { return this._today(); }
  toJSON() { return { parts: this.parts, days: this.days }; }
}

// ---------- where am I? ----------
/**
 * After you jump somewhere else in the song, find where: the place whose notes best match the
 * last few notes heard (in order). Returns the index of the note after the match, or -1.
 * Prefers a match inside `prefer` {start,end} (the zoomed-in bit), then the one closest after `near` (songs repeat riffs).
 * @param {number[]} heard  midi numbers, oldest first
 */
export function locate(heard, notes, near = 0, { need = 4, minMatch = 4, prefer = null } = {}) {
  const h = heard.slice(-need);
  if (h.length < need) return -1;
  const fits = (n, m) => n.midi === m || (n.chord && n.chord.includes(m));
  const found = [];
  for (let end = need; end <= notes.length; end++) {
    let ok = 0;
    for (let k = 0; k < need; k++) if (fits(notes[end - need + k], h[k])) ok++;
    if (ok >= minMatch) found.push(end);
  }
  if (!found.length) return -1;
  // a match inside the bit you're focused on wins (you probably went back to it)
  const inside = prefer ? found.filter((e) => e > prefer.start && e <= prefer.end) : [];
  if (inside.length) return inside[0];
  const dist = (e) => (e >= near ? e - near : notes.length + near - e);
  return found.reduce((a, b) => (dist(b) < dist(a) ? b : a));
}

/**
 * Always-on "are you still where I think you are?" check, run on every clear pluck.
 * Compares the last few notes heard with the tab just around the follower (a little behind
 * to a little ahead) and with everywhere else. If they fit somewhere else clearly better,
 * you've jumped (usually back to an earlier bit): returns the index of the note after that
 * match, or -1. A dropped or extra note is fine (it lines the notes up loosely), and an octave
 * slip counts. Among equally good places it takes the one closest to where you were, either way.
 * @param {number[]} heard  midi numbers, oldest first
 * @param {number} index    the note the follower is waiting on
 */
export function relocate(heard, notes, index, { need = 6, minMatch = 5, margin = 2, behind = 2, ahead = 6, prefer = null } = {}) {
  const h = heard.slice(-need);
  if (h.length < need) return -1;
  const exact = (n, m) => n && (n.midi === m || (n.chord && n.chord.includes(m)));
  const loose = (n, m) => exact(n, m) || (n && Math.abs(n.midi - m) === 12); // octave slip
  // how many heard notes line up, in order, with the tab notes just before `end`
  // (one dropped or extra note allowed). Somewhere new must fit exactly and end on the last
  // note heard; where you were gets the benefit of the doubt (octave slips, any ending).
  const score = (end, fits, tight) => {
    if (end < 1 || (tight && !fits(notes[end - 1], h[need - 1]))) return 0;
    const w = notes.slice(Math.max(0, end - need - 1), end);
    const L = Array.from({ length: need + 1 }, () => new Array(w.length + 1).fill(0));
    for (let i = 1; i <= need; i++) for (let j = 1; j <= w.length; j++)
      L[i][j] = fits(w[j - 1], h[i - 1]) ? L[i - 1][j - 1] + 1 : Math.max(L[i - 1][j], L[i][j - 1]);
    return L[need][w.length];
  };
  const lo = index - behind, hi = index + ahead;
  let here = 0;
  for (let e = Math.max(1, lo); e <= Math.min(notes.length, hi); e++) here = Math.max(here, score(e, loose, false));
  let best = 0, found = [];
  for (let e = 1; e <= notes.length; e++) {
    if (e >= lo && e <= hi) continue;
    const s = score(e, exact, true);
    if (s > best) { best = s; found = [e]; } else if (s === best) found.push(e);
  }
  if (best < minMatch || best < here + margin) return -1;
  const inside = prefer ? found.filter((e) => e > prefer.start && e <= prefer.end) : [];
  const pool = inside.length ? inside : found;
  return pool.reduce((a, b) => (Math.abs(b - index) < Math.abs(a - index) ? b : a));
}

/** The few bars around the notes that slipped most in a pass ("that part"). */
export function troubleBars(song, slipAt) {
  if (!slipAt.length) return null;
  const count = new Map();
  for (const i of slipAt) { const b = song.bars[i]; count.set(b, (count.get(b) || 0) + 1); }
  const worst = [...count.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
  const next = count.has(worst + 1) ? worst + 1 : worst;
  return [worst, next];
}

/** Base64url <-> song JSON, for links that carry a song (practice.html#add=...). */
export function encodeSong(song) {
  const s = JSON.stringify(song);
  const b = typeof Buffer !== 'undefined' ? Buffer.from(s, 'utf8').toString('base64') : btoa(unescape(encodeURIComponent(s)));
  return b.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function decodeSong(code) {
  const b = code.replace(/-/g, '+').replace(/_/g, '/');
  const s = typeof Buffer !== 'undefined' ? Buffer.from(b, 'base64').toString('utf8') : decodeURIComponent(escape(atob(b)));
  return JSON.parse(s);
}

// ---------- looser following ----------
/**
 * Keeps up with you when the note-by-note check misses a note you did play: if the last few
 * notes heard match a run of notes a little further on, you're there. Returns the index of the
 * note after that run, or -1. Octave slips count as a match (the pitch tracker sometimes jumps one).
 * @param {number[]} heard  midi numbers, oldest first
 * @param {number} index    the note the follower is waiting on
 */
export function catchUp(heard, notes, index, { need = 3, ahead = 8 } = {}) {
  const h = heard.slice(-need);
  if (h.length < need) return -1;
  const fits = (n, m) => n && (n.midi === m || Math.abs(n.midi - m) === 12 || (n.chord && n.chord.includes(m)));
  const runEndsAt = (k) => k - need >= 0 && h.every((m, j) => fits(notes[k - need + j], m));
  // The mic's note and the follower's own check arrive in either order. Riffs repeat (2-4-5 2-4-5),
  // so the same few notes also fit a little further on: never jump ahead because of that.
  // Already explained by where the follower is (it just took the last note): stay.
  if (runEndsAt(index)) return -1;
  // The last note heard is the one it's waiting on: the follower is about to take it itself.
  const waiting = notes[index];
  if (waiting && fits(waiting, h[need - 1])) return runEndsAt(index + 1) ? index + 1 : -1;
  for (let k = index + 1; k <= Math.min(notes.length, index + ahead); k++) {
    if (k - need < 0) continue;
    let ok = true;
    for (let j = 0; j < need && ok; j++) ok = fits(notes[k - need + j], h[j]);
    if (ok) return k;
  }
  return -1;
}

const STRING_NAME = { 1: 'e', 2: 'B', 3: 'G', 4: 'D', 5: 'A', 6: 'E' };
/** Short tab notation for some notes, string letter then frets: "B2 → e2 4 5". Chords as "B1+G0". */
export function notesText(notes, max = 10) {
  const out = []; let cur = null;
  const list = notes.slice(0, max);
  for (const n of list) {
    if (n.shape) { cur = null; out.push(n.shape.map((x) => `${STRING_NAME[x.string]}${x.fret}`).join('+')); continue; }
    if (cur && cur.string === n.string) { cur.frets.push(n.fret); continue; }
    cur = { string: n.string, frets: [n.fret] }; out.push(cur);
  }
  const txt = out.map((g) => (typeof g === 'string' ? g : `${STRING_NAME[g.string]}${g.frets.join(' ')}`)).join(' → ');
  return notes.length > max ? `${txt} …` : txt;
}
/** Matches tab notation like "B2 → e2 4 5" or "B1+G0" in a sentence. */
export const TAB_NOTES_RE = /\b[eBGDAE]\d{1,2}(?:(?:\+[eBGDAE]\d{1,2})|(?: \d{1,2}\b))*(?:\s*(?:→|->)\s*[eBGDAE]\d{1,2}(?:(?:\+[eBGDAE]\d{1,2})|(?: \d{1,2}\b))*)*(?: …)?/g;

/** Text for speaking aloud: no markup, emoji, tab notation or symbols that sound odd read out. */
export function speakable(html) {
  return String(html).replace(/<br\s*\/?>/gi, '. ').replace(/<[^>]+>/g, '').replace(/&[a-z]+;/g, ' ')
    .replace(TAB_NOTES_RE, '').replace(/:\s*([.!?]|$)/g, '$1').replace(/\(\s*\)/g, '')
    .replace(/[\u{1F300}-\u{1FAFF}☀-➿️✓♩▶]/gu, '').replace(/–/g, ' to ').replace(/\s+([.,!?])/g, '$1').replace(/\s+/g, ' ').trim();
}
