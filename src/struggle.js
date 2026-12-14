// Play-along: you play as much of the song as you know; this notes which bars trip you up.
// Forgiving (Aneesh's rules): a one-off slip is ignored; a bar becomes a trouble spot only when it
// slips in 2 separate tries. Nothing is said while you play: after a try (you pause) it may
// gently offer one spot to work on. "Not now" quiets that spot until it slips twice more.
// Only bars you actually played in a try count (at least one note heard right there), so the
// parts you didn't play are never blamed.
// Pure logic (no DOM).

export const STRUGGLE_DEFAULTS = { triesToFlag: 2 };

export class StruggleTracker {
  /** @param {Array<{bar:number}>} notes  the passage being played along to (index = verdict index) */
  constructor(notes, o = {}) {
    this.o = { ...STRUGGLE_DEFAULTS, ...o };
    this.notes = notes;
    this.slips = new Map();   // bar -> tries it slipped in (since last offer / "not now")
    this.clean = new Map();   // bar -> clean tries in a row
    this.played = new Set();  // bars you've played at least once
    this.last = new Map();    // bar -> 'clean' | 'slip' (latest try)
  }

  /**
   * A finished try (SpotListener).
   * @returns {{played:number[], slipped:number[], offer:number|null}} offer = the bar to offer, if any
   */
  tried(t) {
    const byBar = new Map(); // bar -> {right, slip}
    const at = (i) => { const b = this.notes[i].bar; if (!byBar.has(b)) byBar.set(b, { right: 0, slip: 0 }); return byBar.get(b); };
    for (const v of t.verdicts) {
      if (v.verdict === 'right') at(v.index).right++;
      else if (v.verdict === 'wrong' || v.verdict === 'skipped') at(v.index).slip++;
    }
    for (const s of t.stray || []) if (s.before != null && this.notes[s.before]) at(s.before).slip++;
    const played = [], slipped = [];
    for (const [bar, c] of byBar) {
      if (!c.right) continue; // you didn't play here this time
      played.push(bar); this.played.add(bar);
      if (c.slip) {
        slipped.push(bar); this.last.set(bar, 'slip'); this.clean.set(bar, 0);
        this.slips.set(bar, (this.slips.get(bar) || 0) + 1);
      } else {
        this.last.set(bar, 'clean'); this.clean.set(bar, (this.clean.get(bar) || 0) + 1);
      }
    }
    return { played: played.sort((a, b) => a - b), slipped: slipped.sort((a, b) => a - b), offer: this.offer() };
  }

  /** Bars that slipped in enough separate tries, worst first. */
  trouble() {
    return [...this.slips].filter(([, n]) => n >= this.o.triesToFlag).sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([b]) => b);
  }

  offer() { return this.trouble()[0] ?? null; }

  /** You said no (or worked on it): quiet until it slips twice more. */
  dismiss(bar) { this.slips.set(bar, 0); }

  /** 'trouble' | 'shaky' (slipped last time, once) | 'ok' (clean last time) | null (not played) */
  status(bar) {
    if ((this.slips.get(bar) || 0) >= this.o.triesToFlag) return 'trouble';
    const l = this.last.get(bar);
    return l === 'slip' ? 'shaky' : l === 'clean' ? 'ok' : null;
  }
}
