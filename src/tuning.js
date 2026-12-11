// Silent auto-tuning: learns how far the guitar (and each string) is from
// concert pitch while the person plays, so slightly-off strings don't get
// scored as wrong notes. Only flags a string when it is way off.
import { STRING_NAMES } from './notes.js';

const median = (a) => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export class TuningEstimator {
  constructor({ history = 25, flagCents = 50, minSamples = 3 } = {}) {
    this.history = history;
    this.flagCents = flagCents;
    this.minSamples = minSamples;
    this.global = [];       // cents vs nearest semitone, any note
    this.strings = {};      // string -> cents vs the note the tab expected
  }

  /** Overall offset in cents (e.g. a whole guitar tuned to A=435 gives about -20). */
  get globalOffset() {
    return this.global.length >= 5 ? median(this.global) : 0;
  }

  /** Learned offset for one string in cents, or null if not enough data yet. */
  stringOffset(s) {
    const a = this.strings[s];
    return a && a.length >= this.minSamples ? median(a) : null;
  }

  /** Offset used when judging a note that the tab says is on string s. */
  offsetFor(s) {
    const o = s != null ? this.stringOffset(s) : null;
    if (o != null) return o;
    // no reading for this string yet: a guitar tends to drift as a whole, so go with the
    // strings we have heard, if at least two of them agree (one odd string mustn't drag the rest)
    const known = [1, 2, 3, 4, 5, 6].map((k) => this.stringOffset(k)).filter((v) => v != null);
    if (known.length >= 2 && Math.max(...known) - Math.min(...known) <= 25) return median(known);
    return this.globalOffset;
  }

  /** Feed every detected note (no tab needed). */
  observe(note) {
    const dev = (note.midiFloat - Math.round(note.midiFloat)) * 100;
    this.global.push(dev);
    if (this.global.length > this.history) this.global.shift();
  }

  /** Undo observe() for a note that was cancelled. */
  unobserve(note) {
    const dev = (note.midiFloat - Math.round(note.midiFloat)) * 100;
    const k = this.global.lastIndexOf(dev);
    if (k >= 0) this.global.splice(k, 1);
  }

  /** Feed a detected note together with the tab note it was matched to. */
  observeOnString(string, playedMidiFloat, expectedMidi) {
    const dev = (playedMidiFloat - expectedMidi) * 100;
    if (Math.abs(dev) > 95) return; // that's a different note, not a tuning issue
    (this.strings[string] ||= []).push(dev);
    if (this.strings[string].length > this.history) this.strings[string].shift();
  }

  /** Strings that are way off, e.g. [{string:3, name:'G', cents:-62}] */
  flags() {
    const out = [];
    for (const s of Object.keys(this.strings)) {
      const o = this.stringOffset(+s);
      if (o != null && Math.abs(o) > this.flagCents) {
        out.push({ string: +s, name: STRING_NAMES[s], cents: Math.round(o),
          message: `Your ${STRING_NAMES[s]} string sounds about ${Math.abs(Math.round(o))} cents ${o < 0 ? 'flat' : 'sharp'}. Worth a quick retune.` });
      }
    }
    return out;
  }

  snapshot() {
    const per = {};
    for (const s of [1, 2, 3, 4, 5, 6]) {
      const o = this.stringOffset(s);
      per[s] = { name: STRING_NAMES[s], cents: o == null ? null : Math.round(o), samples: (this.strings[s] || []).length };
    }
    return { globalCents: Math.round(this.globalOffset), strings: per, flags: this.flags() };
  }

  /** What to remember between visits: the last few readings per string. */
  save(keep = 8) {
    const strings = {};
    for (const [k, a] of Object.entries(this.strings)) if (a.length) strings[k] = a.slice(-keep).map((c) => Math.round(c));
    return { strings, at: Date.now() };
  }

  /**
   * Start from a saved reading (from save()). Only a few readings per string are kept, so
   * fresh playing outweighs them within a handful of notes: if you've retuned (or picked up
   * another guitar), the old numbers fade out on their own.
   */
  load(saved, keep = 3) {
    if (!saved || !saved.strings) return;
    for (const [k, a] of Object.entries(saved.strings)) {
      if (!Array.isArray(a)) continue;
      const vals = a.filter((c) => Number.isFinite(c) && Math.abs(c) <= 95).slice(-keep);
      if (vals.length) this.strings[k] = [...vals, ...(this.strings[k] || [])].slice(-this.history);
    }
  }

  reset() { this.global = []; this.strings = {}; }
}
