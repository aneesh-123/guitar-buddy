// Memorize mode: learn the bit without looking. Notes are hidden a few at a time; the ones you
// play right most reliably go first, the ones you slip on stay visible longest. A good try hides
// one more; a slip on a hidden note shows it again. You move on only once you can play the bit
// with every note hidden (Aneesh, 2026-12-13).
// Pure logic (no DOM).

export class Memory {
  /** @param {number} n  notes in the passage */
  constructor(n) {
    this.n = n;
    this.score = new Array(n).fill(0); // right tries in a row per note (from memory or not)
    this.hidden = new Set();
  }

  /** Start (or come back to) a range: hide about a third of it, the surest notes first. */
  enter(r) {
    const len = r.end - r.start;
    const already = this._in(r).length;
    this._hideMore(r, Math.max(0, Math.ceil(len / 3) - already));
  }

  _in(r) { return [...this.hidden].filter((i) => i >= r.start && i < r.end); }

  /** Which notes of the range to hide next: highest score first, then spread out (later notes first in a tie). */
  _hideMore(r, k) {
    const cand = [];
    for (let i = r.start; i < r.end; i++) if (!this.hidden.has(i)) cand.push(i);
    cand.sort((a, b) => this.score[b] - this.score[a] || this._spread(b) - this._spread(a) || b - a);
    for (const i of cand.slice(0, k)) this.hidden.add(i);
  }

  /** How far a note is from the nearest hidden one (prefer not to hide neighbours together early on). */
  _spread(i) {
    let d = this.n;
    for (const h of this.hidden) d = Math.min(d, Math.abs(h - i));
    return d;
  }

  /** All of the range hidden? */
  allHidden(r) { return this._in(r).length === r.end - r.start; }

  /**
   * After a try. marks: [{index, verdict}] (passage indexes).
   * @returns {{revealed:number[], hid:number[]}}
   */
  tried(r, marks, { good, unsure }) {
    for (const m of marks) {
      if (m.verdict === 'right') this.score[m.index]++;
      else if (m.verdict === 'wrong' || m.verdict === 'skipped') this.score[m.index] = 0;
    }
    if (unsure) return { revealed: [], hid: [] };
    const revealed = marks.filter((m) => (m.verdict === 'wrong' || m.verdict === 'skipped') && this.hidden.has(m.index)).map((m) => m.index);
    for (const i of revealed) this.hidden.delete(i);
    const before = new Set(this.hidden);
    if (good) this._hideMore(r, (r.end - r.start) > 6 ? 2 : 1);
    return { revealed, hid: [...this.hidden].filter((i) => !before.has(i)) };
  }
}
