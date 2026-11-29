// Links places in a tab to times in a video (e.g. a YouTube lesson).
//
// The player marks a few notes ("this note starts at 1:23") and the rest are filled in.
// Between marks, times are spread by the note's horizontal position in the tab, since
// tabs usually space notes roughly by rhythm. Beyond the outer marks it extrapolates
// at the same pace. One mark alone assumes `secPerNote`.

export class VideoSync {
  /** @param {Array} notes  parseTab(text).notes */
  constructor(notes, { secPerNote = 0.5, marks = {} } = {}) {
    this.notes = notes;
    this.secPerNote = secPerNote;
    this.marks = new Map(Object.entries(marks).map(([k, v]) => [+k, +v]));
    // horizontal position of each note, blocks of tab laid end to end
    const blocks = new Map();
    for (const n of notes) {
      const b = Math.floor(n.column / 100000), c = n.column % 100000;
      blocks.set(b, Math.max(blocks.get(b) ?? 0, c));
    }
    const offset = new Map();
    let acc = 0;
    for (const b of [...blocks.keys()].sort((x, y) => x - y)) { offset.set(b, acc); acc += blocks.get(b) + 2; }
    this.pos = notes.map((n) => offset.get(Math.floor(n.column / 100000)) + (n.column % 100000));
  }

  get size() { return this.marks.size; }

  mark(i, sec) { this.marks.set(i, Math.max(0, sec)); }
  unmark(i) { this.marks.delete(i); }
  clear() { this.marks.clear(); }
  toJSON() { return Object.fromEntries(this.marks); }

  /** Video time (s) where note i starts, or null with no marks. */
  timeOf(i) {
    if (!this.marks.size) return null;
    if (i <= 0 && this.marks.has(0)) return this.marks.get(0);
    if (this.marks.has(i)) return this.marks.get(i);
    const ks = [...this.marks.keys()].sort((a, b) => a - b);
    if (ks.length === 1) return Math.max(0, this.marks.get(ks[0]) + (i - ks[0]) * this.secPerNote);
    let a = ks[0], b = ks[1];
    if (i > ks[ks.length - 1]) { a = ks[ks.length - 2]; b = ks[ks.length - 1]; }
    else for (let k = 0; k < ks.length - 1; k++) if (ks[k] <= i && i <= ks[k + 1]) { a = ks[k]; b = ks[k + 1]; break; }
    const P = (j) => this.pos[Math.max(0, Math.min(this.pos.length - 1, j))];
    const ta = this.marks.get(a), tb = this.marks.get(b);
    const span = P(b) - P(a);
    const t = span > 0 ? ta + ((P(i) - P(a)) / span) * (tb - ta) : ta + ((i - a) / (b - a || 1)) * (tb - ta);
    return Math.max(0, t);
  }

  /** {start, end} in video seconds for notes a..b (inclusive): from note a to where note b+1 starts. */
  range(a, b) {
    const start = this.timeOf(a);
    if (start == null) return null;
    let end = b + 1 < this.notes.length ? this.timeOf(b + 1) : null;
    if (end == null || end <= start) {
      const per = b > a ? (this.timeOf(b) - start) / (b - a) : this.secPerNote;
      end = this.timeOf(b) + Math.max(0.3, per);
    }
    return { start, end };
  }

  /** The note being played at video time `sec` (the last one that started), or -1. */
  noteAt(sec) {
    if (!this.marks.size) return -1;
    let best = -1;
    for (let i = 0; i < this.notes.length; i++) { if (this.timeOf(i) <= sec + 0.02) best = i; else break; }
    return best;
  }
}

/** YouTube video id from a link (watch?v=, youtu.be/, shorts/, embed/) or a bare id; null if none. */
export function youtubeId(text) {
  const s = (text || '').trim();
  if (/^[\w-]{11}$/.test(s)) return s;
  const m = /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([\w-]{11})/.exec(s);
  return m ? m[1] : null;
}

/** Start time in a link (t=90, t=1m30s, start=90), in seconds, or 0. */
export function youtubeStart(text) {
  const m = /[?&#](?:t|start)=(\d+h)?(\d+m)?(\d+)s?/.exec(text || '');
  if (!m) return 0;
  return (parseInt(m[1] || '0', 10) * 3600) + (parseInt(m[2] || '0', 10) * 60) + parseInt(m[3], 10);
}

export function fmtTime(sec) {
  if (sec == null) return '–';
  const m = Math.floor(sec / 60), s = sec - m * 60;
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(1)}`;
}
