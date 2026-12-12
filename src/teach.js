// Teaching mode: Buddy stays on one small bit of the song until you can play it, then lets go.
// Three ways to teach it (Aneesh wants to try them and pick, 2026-12-10):
//   coach  "Play it your way" -> "again" -> slow demo -> just the bar that slips -> back to the
//          whole bit -> up to speed -> "got it".
//   copy   Buddy plays a few notes, you copy them; the next few; then both together, and so on
//          until the whole bit is chained.
//   wait   The tab waits on each note until you play it; then a slow cursor to play along with;
//          then full speed.
// Pure logic (no DOM): the page reports each pass through the bit and does what the step says.

export const TEACH_STYLES = {
  coach: { label: 'Coach' },
  copy: { label: 'Copy me' },
  wait: { label: 'Wait for me' },
};

export const TEACH_DEFAULTS = {
  goodRatio: 0.75,  // share of notes heard right for a pass to count as good (the mic misses some)
  gotItAfter: 2,    // good passes in a row at full speed = learned
  chunk: 4,         // copy me: notes per chunk
  slowTempo: 0.6,   // wait: the play-along cursor's first speed
};

/**
 * How a pass through notes [start,end) went, from TabFollower stats.
 * A note is right if it was heard (or stepped over as heard) with no wrong note before it.
 */
export function passScore(stats, start, end, skipped = new Set()) {
  let right = 0, total = 0; const slipAt = [];
  for (let i = start; i < end; i++) {
    const s = stats[i];
    if (!s) continue;
    total++;
    if (skipped.has(i)) { right++; continue; }
    const ok = s.hitTime != null && !(s.wrong && s.wrong.length) && !s.missed;
    if (ok) right++; else slipAt.push(i);
  }
  return { right, total, slipAt };
}

/** Good enough? Most notes right, with room for a mic error or two. */
export function isGood({ right, total }, o = TEACH_DEFAULTS) {
  if (!total) return false;
  return right >= Math.ceil(o.goodRatio * total) || total - right <= 1;
}

/** Split [start,end) into chunks of about `size` notes (no chunk of 1 or 2 left over at the end). */
export function chunks(start, end, size = 4) {
  const n = end - start;
  const k = Math.max(1, Math.round(n / size));
  const out = [];
  for (let j = 0; j < k; j++) out.push({ start: start + Math.round((j * n) / k), end: start + Math.round(((j + 1) * n) / k) });
  return out.filter((c) => c.end > c.start);
}

/** Copy me: the order to learn chunks in: 1, 2, 1–2, 3, 1–3, ... ending on the whole bit. */
export function copyPlan(start, end, size = 4) {
  const cs = chunks(start, end, size);
  const plan = [{ ...cs[0], fresh: true }];
  for (let j = 1; j < cs.length; j++) {
    plan.push({ ...cs[j], fresh: true });
    plan.push({ start: cs[0].start, end: cs[j].end, fresh: false });
  }
  return plan;
}

/**
 * Was this spot a real struggle, not a one-off? Passes through one part, oldest first:
 * {run, bars:number[] (bars that slipped), rough:boolean}. It's a struggle when the latest pass was
 * rough and one of its slipping bars also slipped in a rough pass in a different run.
 * Returns [fromBar, toBar] to teach, or null.
 */
export function struggleSpot(passes, { window = 6 } = {}) {
  const last = passes[passes.length - 1];
  if (!last || !last.rough || !last.bars.length) return null;
  const earlier = passes.slice(-window, -1).filter((p) => p.rough && p.run !== last.run);
  const count = new Map();
  for (const b of last.bars) count.set(b, (count.get(b) || 0) + 1);
  const again = [...new Set(last.bars)].filter((b) => earlier.some((p) => p.bars.includes(b)));
  if (!again.length) return null;
  // the bar that slipped most now (ties: the earlier bar), plus the next one if it slipped too
  const worst = again.sort((a, b) => (count.get(b) || 0) - (count.get(a) || 0) || a - b)[0];
  const next = last.bars.includes(worst + 1) || earlier.some((p) => p.bars.includes(worst + 1)) ? worst + 1 : worst;
  return [worst, next];
}

/**
 * One teaching session on one bit. `pieceAround(slipAt)` (optional) gives a smaller range around
 * the notes that slip (coach narrows to it). Each method returns a step for the page:
 * {say, mood?, piece?:{start,end}, demo?:{slow}, cursor?:number|null, wait?:boolean, done?:true}
 *   piece   follow/judge just these notes now (screen changes wait for a pause)
 *   demo    Buddy plays the piece (when you've stopped playing)
 *   cursor  a moving cursor at this share of song tempo (null = none)
 *   wait    the tab waits on each note
 */
export class Lesson {
  constructor({ start, end, label }, style = 'coach', o = {}) {
    this.o = { ...TEACH_DEFAULTS, ...o };
    this.style = TEACH_STYLES[style] ? style : 'coach';
    this.full = { start, end, label };
    this.piece = { start, end };
    this.pieceAround = o.pieceAround || null;
    this.stage = 'first';
    this.good = 0; this.bad = 0; this.passes = 0;
    this.slowed = false; this.narrowed = false;
    this.plan = null; this.step = 0;
    this.cursor = null; this.wait = false;
    this.lastSlips = [];
    this.over = false;
  }

  // What to play is shown by the page ("Bars 2–3: B2 → e2 4 5."), so these just say what to do.
  begin() {
    if (this.style === 'copy') {
      this.plan = copyPlan(this.full.start, this.full.end, this.o.chunk);
      this.piece = { start: this.plan[0].start, end: this.plan[0].end };
      this.stage = 'copy';
      if (this.plan.length === 1) return { say: 'Listen, then play it back.', mood: 'ask', piece: this.piece, demo: { slow: true } };
      return { say: 'A few notes at a time. Listen, then play it back.', mood: 'ask', piece: this.piece, demo: { slow: true } };
    }
    if (this.style === 'wait') {
      this.stage = 'wait'; this.wait = true;
      return { say: 'Play it slowly. I’ll wait on each note.', mood: 'ask', piece: this.piece, wait: true, cursor: null };
    }
    this.stage = 'first';
    return { say: 'Play it your way.', mood: 'ask', piece: this.piece };
  }

  /** A pass through the current piece: {right,total,slipAt} from passScore. */
  pass(r) {
    if (this.over) return null;
    this.passes++;
    const good = isGood(r, this.o);
    this.lastSlips = good ? [] : r.slipAt;
    if (good) { this.good++; this.bad = 0; } else { this.bad++; this.good = 0; }
    return this.style === 'copy' ? this._copy(good) : this.style === 'wait' ? this._wait(good) : this._coach(good, r);
  }

  _done() {
    this.over = true;
    return { say: 'You’ve got it. 🎉', mood: 'win', done: true, cursor: null, wait: false };
  }
  _isFull() { return this.piece.start === this.full.start && this.piece.end === this.full.end; }

  _coach(good, r) {
    const s = this.stage;
    if (s === 'first') {
      this.stage = 'again';
      return good ? { say: 'Sounds right. Once more?' } : { say: 'Again.' };
    }
    if (s === 'again' || s === 'speed') {
      if (good) return this.good >= this.o.gotItAfter ? this._done() : { say: 'Good. Again.' };
      if (this.bad >= 2) {
        this.stage = 'slow'; this.slowed = true; this.bad = 0;
        return { say: 'Let’s slow it down. Listen.', demo: { slow: true } };
      }
      return { say: 'Again. Take your time.' };
    }
    // slow
    if (good) {
      if (!this._isFull()) {
        this.piece = { start: this.full.start, end: this.full.end };
        return { say: 'Nice. Now the whole bit, still slow.', piece: this.piece };
      }
      this.stage = 'speed'; this.good = 0;
      return { say: 'Nice. Now bring it up to speed.' };
    }
    if (this.bad >= 2 && !this.narrowed && this.pieceAround) {
      const p = this.pieceAround(r.slipAt);
      if (p && p.end - p.start < this.piece.end - this.piece.start) {
        this.narrowed = true; this.bad = 0; this.piece = p;
        return { say: 'Just these notes first.', piece: p, demo: { slow: true } };
      }
    }
    if (this.bad >= 3) { this.bad = 0; return { say: 'Listen once more.', demo: { slow: true } }; }
    return { say: 'Again, slowly.' };
  }

  _copy(good) {
    const last = this.step === this.plan.length - 1;
    if (!good) {
      if (this.bad >= 2) { this.bad = 0; return { say: 'Listen again.', demo: { slow: true } }; }
      return { say: 'Again.' };
    }
    if (!last) {
      this.step++; this.good = 0;
      const p = this.plan[this.step];
      this.piece = { start: p.start, end: p.end };
      if (p.fresh) return { say: 'Good. Next few. Listen.', piece: this.piece, demo: { slow: true } };
      return { say: this.step === this.plan.length - 1 ? 'Now the whole thing together.' : 'Now together.', piece: this.piece };
    }
    return this.good >= this.o.gotItAfter ? this._done() : { say: 'Good. Once more.' };
  }

  _wait(good) {
    const s = this.stage;
    if (s === 'wait') {
      if (!good) return { say: 'Again. I’ll wait.' };
      this.stage = 'slow'; this.wait = false; this.cursor = this.o.slowTempo; this.bad = 0; this.good = 0;
      return { say: 'Now follow the cursor, slowly.', wait: false, cursor: this.cursor };
    }
    if (s === 'slow') {
      if (good) { this.stage = 'speed'; this.cursor = 1; this.good = 0; return { say: 'Good. Now at full speed.', cursor: 1 }; }
      if (this.bad >= 2) { this.stage = 'wait'; this.wait = true; this.cursor = null; this.bad = 0; return { say: 'Back to one note at a time.', wait: true, cursor: null }; }
      return { say: 'Again. Follow the cursor.' };
    }
    // speed
    if (good) return this.good >= this.o.gotItAfter ? this._done() : { say: 'Good. Again.' };
    if (this.bad >= 2) { this.stage = 'slow'; this.cursor = this.o.slowTempo; this.bad = 0; return { say: 'Slower again.', cursor: this.cursor }; }
    return { say: 'Again.' };
  }

  /** For Buddy's brain. */
  summary() {
    return { style: TEACH_STYLES[this.style].label, bit: this.full.label, stage: this.stage, good_in_a_row: this.good, passes: this.passes };
  }
}
