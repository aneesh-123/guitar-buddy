// Spot tutor: teaches one small passage (first: Gerudo Valley bars 26–27) and judges each try
// in a way that only blames you when it is sure.
//
// Hearing: two listeners run on the same mic.
//   - the general note detector names every pluck it hears (rejects voices)
//   - the tab follower checks "is this the note the tab expects?" (catches soft notes)
// After a try (you reach the last note, or pause), everything heard is lined up against the
// passage. Each note gets one verdict:
//   right    heard, right pitch
//   wrong    a clearly different pitch was heard in its place (says what)
//   unheard  nothing was heard for it: maybe skipped, maybe the mic missed it. Never blamed
//            on its own; only counts if a lot of notes go unheard.
// Pure logic (no DOM), so it can be tested on synthetic audio (tools/spot-bench.js).
import { TabFollower } from './follow.js';
import { midiToName } from './notes.js';

export const SPOT_DEFAULTS = {
  pauseSec: 3.2,       // no new note for this long = the try is over (bars 26–27 have a 2-beat rest: 2.4 s at 50 bpm)
  sameNoteSec: 0.07,   // follower hit and detector note this close, same pitch = one pluck
  minHeard: 2,         // fewer heard notes than this is noodling, not a try
  endPauseSec: 1.0,
  farSemis: 6,         // heard pitches further than this from every note of the bit are not trusted
                       // (on Aneesh's laptop mic, 2026-12-12: open strings ringing along, and the
                       // detector's octave-low guesses, e.g. A3/A2/D3/E2 while he plays A4 G#4)    // ...but if the last note of the bit was heard, this short a pause ends it
};

/** The notes of bars from..to (inclusive) of a built song, with their beats (if the song has rhythm). */
export function passageFromSong(song, from, to = from) {
  const idx = song.bars.map((b, i) => (b >= from && b <= to ? i : -1)).filter((i) => i >= 0);
  if (!idx.length) return null;
  const beats = song.beatAt ? idx.map((i) => song.beatAt[i] - song.beatAt[idx[0]]) : null;
  const notes = idx.map((i, k) => ({ ...song.notes[i], index: k, songIndex: i, bar: song.bars[i], ...(beats ? { beat: beats[k] } : {}) }));
  return { from, to, notes, beats, bpm: song.bpm || null };
}

/** Did the judge hear what you meant to play? intent: 'clean' | 'any' | 'wrong:<i>:<midi>' | 'skip:<i>' */
export function heardMeant(intent, t) {
  const blamed = t.wrong.length + t.stray.length + (t.skipped || []).length > 0;
  if (intent === 'clean') return t.good;
  if (intent === 'any') return !t.good && !t.unsure;
  const [kind, i, m] = intent.split(':');
  if (kind === 'wrong') return t.wrong.includes(+i) && t.verdicts[+i].heard === +m;
  if (kind === 'skip') return (t.skipped || []).includes(+i);
  return null;
}


/** Could this pitch be you playing (a slip included), or is it too far from every note of the bit? */
export function plausible(midi, notes, far = SPOT_DEFAULTS.farSemis) {
  return notes.some((n) => Math.abs(n.midi - midi) <= far);
}

/** "e5" / "B7" for a note. */
export function fretName(n) { return `${'eBGDAE'[n.string - 1]}${n.fret}`; }

/**
 * Line up what was heard [{midi, time}] against the expected notes.
 * Edit-distance alignment: a matched note costs 0, a different pitch in its place 1, a note
 * with nothing heard 1.1, an extra note 1. (Unheard costs a bit more than wrong, so A G# A A A
 * for A G# A G# A reads as "A instead of G#", not "G# unheard + an extra A".)
 * @returns {{verdicts:Array<{index, verdict:'right'|'wrong'|'unheard', heard?:number, time?:number}>, extras:Array}}
 */
export function alignTry(expected, heardAll, far = SPOT_DEFAULTS.farSemis) {
  const heard = heardAll.filter((h) => plausible(h.midi, expected, far));
  const n = expected.length, m = heard.length;
  const C = { wrong: 1, unheard: 1.1, extra: 1 };
  const D = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  const B = Array.from({ length: n + 1 }, () => new Array(m + 1));
  for (let i = 1; i <= n; i++) { D[i][0] = i * C.unheard; B[i][0] = 'u'; }
  // extra notes before the first match are free (you warm up / noodle before starting)
  for (let j = 1; j <= m; j++) { D[0][j] = 0; B[0][j] = 'x'; }
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const same = expected[i - 1].midi === heard[j - 1].midi;
      const opts = [
        [D[i - 1][j - 1] + (same ? 0 : C.wrong), same ? 'm' : 'w'],
        [D[i - 1][j] + C.unheard, 'u'],
        // extras after the last note are free too (you kept playing into the next bit)
        [D[i][j - 1] + (i === n ? 0 : C.extra), 'x'],
      ];
      let best = opts[0];
      for (const o of opts) if (o[0] < best[0] - 1e-9) best = o;
      D[i][j] = best[0]; B[i][j] = best[1];
    }
  }
  const verdicts = new Array(n), extras = [];
  let i = n, j = m;
  while (i > 0 || j > 0) {
    const b = i === 0 ? 'x' : j === 0 ? 'u' : B[i][j];
    if (b === 'm' || b === 'w') {
      verdicts[i - 1] = { index: i - 1, verdict: b === 'm' ? 'right' : 'wrong', heard: heard[j - 1].midi, time: heard[j - 1].time };
      i--; j--;
    } else if (b === 'u') { verdicts[i - 1] = { index: i - 1, verdict: 'unheard' }; i--; }
    else { extras.unshift({ ...heard[j - 1], before: i < n && i > 0 ? i : null }); j--; }
  }
  // Not sure enough to blame: a "wrong" note that sounds like the note just before or after it.
  // On a real mic that is usually a missed pluck plus a doubled neighbour (A G# A heard as A A G#),
  // not a slip. Call it unheard instead. (Costs: a real "A instead of G#" next to an A isn't named.)
  for (const v of verdicts) {
    if (v.verdict !== 'wrong') continue;
    const near = [expected[v.index - 1], expected[v.index + 1]].filter(Boolean).map((e) => e.midi);
    if (near.includes(v.heard)) { v.verdict = 'unheard'; v.doubt = v.heard; delete v.heard; }
  }
  markSkips(verdicts, expected);
  return { verdicts, extras };
}

/**
 * A note nothing was heard for, between two notes that were heard, is called SKIPPED (a real
 * slip) when those two came too close together to fit it in: under 0.6 of the time the rhythm
 * says they should be apart (rests counted as half a beat), at your own tempo in this try. If the mic just missed it, the gap is
 * normal (you still took the time to play it). Needs each note's beat (n.beat).
 */
export function markSkips(verdicts, expected, ratio = 0.6) {
  if (expected.some((e) => e.beat == null)) return;
  const heard = verdicts.filter((v) => v.verdict === 'right' && v.time != null);
  // your tempo in this try: median seconds per beat between neighbouring heard notes
  const spb = [];
  for (let k = 1; k < heard.length; k++) {
    const db = expected[heard[k].index].beat - expected[heard[k - 1].index].beat;
    if (db > 0 && db <= 1) spb.push((heard[k].time - heard[k - 1].time) / db);
  }
  if (spb.length < 3) return;
  spb.sort((a, b) => a - b);
  const tempo = spb[spb.length >> 1];
  for (let i = 1; i < verdicts.length - 1; i++) {
    const v = verdicts[i], a = verdicts[i - 1], b = verdicts[i + 1];
    if (v.verdict !== 'unheard' || v.doubt != null || a.time == null || b.time == null) continue;
    // rests get squeezed when you practise slowly, so count at most half a beat per step
    const step = (x, y) => Math.min(0.5, expected[y].beat - expected[x].beat);
    const want = (step(i - 1, i) + step(i, i + 1)) * tempo;
    const gap = b.time - a.time;
    // under 0.15 s is two detections of one pluck, not a skip
    if (want > 0 && gap >= 0.15 && gap < ratio * want) v.verdict = 'skipped';
  }
}

/**
 * How a try went, from its verdicts.
 * good     every note right, apart from at most one unheard in 6 (mic leeway; fast playing)
 * unsure   nothing wrong, but too many notes unheard to judge: ask again, blame nothing
 * wrong    indexes of notes that were wrong (sure)
 * stray    extra notes in the middle of the bit that aren't a neighbour's pitch (a stray string),
 *          as {before: index of the note after it, midi}. A repeat of a neighbour's pitch is
 *          not counted: the mic can hear one pluck twice.
 */
export function judgeTry(verdicts, o = SPOT_DEFAULTS, extras = [], expected = null) {
  const n = verdicts.length;
  const wrong = verdicts.filter((v) => v.verdict === 'wrong').map((v) => v.index);
  const stray = expected ? extras.filter((x) => x.before != null
    && x.midi !== expected[x.before].midi && x.midi !== expected[x.before - 1].midi).map((x) => ({ before: x.before, midi: x.midi })) : [];
  const unheard = verdicts.filter((v) => v.verdict === 'unheard').map((v) => v.index);
  const skipped = verdicts.filter((v) => v.verdict === 'skipped').map((v) => v.index);
  const right = n - wrong.length - unheard.length - skipped.length;
  // no blame and at most 1 in 6 not caught = good; no blame but more not caught = can't tell
  const slip = wrong.length || stray.length || skipped.length;
  const good = !slip && unheard.length <= Math.max(1, Math.floor(n / 6));
  const unsure = !slip && !good;
  // stopped partway (3+ notes at the end not heard) or started partway: say so instead of "missed"
  let last = n - 1; while (last >= 0 && verdicts[last].verdict === 'unheard') last--;
  let first = 0; while (first < n && verdicts[first].verdict === 'unheard') first++;
  const stoppedAt = !good && n - 1 - last >= 3 && last >= 0 ? last + 1 : null;
  const startedAt = !good && first >= 3 && first < n ? first : null;
  return { good, unsure, right, total: n, wrong, unheard, skipped, stray, stoppedAt, startedAt };
}

/**
 * Listens for tries at a list of notes. Feed it mic samples; it returns a finished try
 * ({verdicts, extras, heard, ...judgeTry}) when you reach the end or pause.
 */
export class SpotListener {
  constructor({ sampleRate, notes, tuning = null, o = {}, detector = {} }) {
    this.o = { ...SPOT_DEFAULTS, ...o };
    this.sr = sampleRate;
    this.follower = new TabFollower({ sampleRate, expected: notes, tuning, detector: { aboveNoiseDb: 10, ...detector } });
    this.det = this.follower.det;
    // the general detector's own notes (it runs inside the follower)
    this.det.onEvent = (ev) => {
      if (ev.type === 'noteon') { this.dets.push({ midi: ev.note.midi, time: ev.note.time, note: ev.note }); this.lastAt = Math.max(this.lastAt, ev.note.time); }
      else if (ev.type === 'notecancel') this.dets = this.dets.filter((d) => d.note !== ev.note);
    };
    this.setNotes(notes);
  }

  /** Listen for a different bit (a step of the lesson). */
  setNotes(notes) {
    this.notes = notes;
    this.follower.setExpected(notes.map((n, k) => ({ ...n, index: k })));
    this._fresh();
  }

  _fresh() {
    this.dets = [];    // detector notes: {midi, time, note}
    this.hits = [];    // follower hits: {midi, time}
    this.lastAt = -1;
    this.follower.restart(0);
  }

  /** Throw away anything heard so far (e.g. while a demo plays). */
  reset() { this._fresh(); }

  get time() { return this.det.time; }

  /** Live position: how many notes of the bit you've got through (for the cursor). */
  get position() { return this.follower.index; }

  /** Heard notes in time order: detector notes (only plausible pitches), plus follower hits the detector didn't hear. */
  heard() {
    const out = this.dets.filter((d) => plausible(d.midi, this.notes, this.o.farSemis)).map((d) => ({ midi: d.midi, time: d.time, from: 'det' }));
    for (const h of this.hits) {
      if (!out.some((d) => d.midi === h.midi && Math.abs(d.time - h.time) <= this.o.sameNoteSec)) out.push({ midi: h.midi, time: h.time, from: 'follow' });
    }
    return out.sort((a, b) => a.time - b.time);
  }

  /** @param {Float32Array} samples  @param {boolean} muted  speakers are playing: hear nothing */
  process(samples, muted = false) {
    const evs = this.follower.process(muted ? new Float32Array(samples.length) : samples);
    if (muted) return null;
    for (const ev of evs) {
      if (ev.type === 'hit') { this.hits.push({ midi: ev.expected.midi, time: ev.time }); this.lastAt = Math.max(this.lastAt, ev.time); }
      if (ev.type === 'missed') this.lastAt = Math.max(this.lastAt, ev.time);
    }
    return this._maybeDone();
  }

  _maybeDone() {
    const now = this.det.time;
    const heard = this.heard();
    if (heard.length < 1) return null;
    const reachedEnd = this.follower.done;
    const quiet = this.lastAt >= 0 ? now - this.lastAt : 0;
    let paused = quiet >= this.o.pauseSec;
    // the last note was heard and you stopped: the try is over (no need to wait the long pause)
    if (!paused && quiet >= this.o.endPauseSec && (this.follower.index >= this.notes.length - 2 || heard.length >= this.notes.length)) {
      const v = alignTry(this.notes, heard).verdicts;
      paused = v[v.length - 1].verdict !== 'unheard';
    }
    // at the end, wait a moment so the last note's detector event arrives too
    if (!(paused || (reachedEnd && quiet >= 0.35))) return null;
    if (heard.length < this.o.minHeard && !reachedEnd) { this._fresh(); return null; }
    return this.finish();
  }

  /** End the try now and judge it. */
  finish() {
    const heard = this.heard();
    const { verdicts, extras } = alignTry(this.notes, heard);
    const j = judgeTry(verdicts, this.o, extras, this.notes);
    this._fresh();
    return { verdicts, extras, heard, ...j };
  }
}

export { midiToName };
