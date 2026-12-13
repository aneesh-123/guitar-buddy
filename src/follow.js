// "Follow the tab" mode: the way lesson apps listen.
//
// Instead of asking "what note is this?" (hard: any of ~45 notes, plus voices),
// it asks "is this the note the tab is waiting for?" (easy: one yes/no check
// against a couple of look-alikes). It waits on each note until it's played,
// and counts the tries, which is the "where do they struggle" data.
//
// For each onset it measures how periodic the sound is at exactly the expected
// note's period (YIN's difference function evaluated at that period), and
// compares with the neighbours: one or two frets off, and an octave up.
//
// Events (onEvent + returned from process()):
//   {type:'hit',   index, expected, time, tries, latencyMs, centsOff}
//   {type:'wrong', index, expected, heardMidi, heardName, time}   a clear pluck of a different note
//   {type:'missed', index, expected, time}  they moved on to the next note (resync)
//   {type:'partial', index, expected, time, heard:[names], missing:[names]}  only some strings of a chord shape rang
//   {type:'done',  stats}                                         reached the end of the tab
// `stats` = per expected note: {index, name, string, fret, tries, wrong:[midi...], hitTime}
import { NoteDetector } from './detector.js';
import { Yin } from './yin.js';
import { newSound, chordPresence } from './spectral.js';
import { midiToFreq, midiToName, freqToMidiFloat } from './notes.js';

export const FOLLOW_DEFAULTS = {
  windowSec: 0.085,      // analysis window after the onset (long = fine pitch resolution)
  skipAttackSec: 0.012,  // skip the pick click
  hitMaxAp: 0.45,        // periodicity needed at the expected period (0 = perfect, 1 = none)
  neighbourMargin: 0.1,  // expected must beat 1-2 frets off by this much...
  neighbourMarginRel: 0.4, // ...or by this fraction of its own aperiodicity, if larger
  octaveUpMargin: 0.08,  // if an octave up is about as periodic, they played the octave up
  octaveDownMargin: 0.1, // if an octave down is this much more periodic, they played the octave down
  rangeCents: 45,        // search ±this around each candidate period (absorbs mild detune)
  retryAfterSec: 0.06,   // if the first look is unclear, look once more a bit later
  chordLookSec: 0.2,     // two-string shapes: judge once, this long after the pluck (the pick's
                         // noise and the other strings' brief sympathetic ring have died down)
  // Optional second opinion on shapes: async (clip, sampleRate, midis, spectral) => [{midi, present}] or null.
  // If the spectrum check is clear either way it decides at once, and the second opinion
  // checks a hit in the background ('doubt' event if it disagrees). Only a borderline
  // shape waits for it; plucks meanwhile are kept and judged right after.
  chordJudge: null,
  chordSureDb: 3,        // spectrum scores this far from their threshold count as clear
  earBeforeSec: 0.25,    // the clip it gets starts this long before the pluck...
  earAfterSec: 0.4,      // ...and ends this long after (Basic Pitch scored the same as with 0.6)
  earTimeoutSec: 2,      // no answer by then: go with the spectrum check
  legatoPollSec: 0.03,   // for hammer-ons/pull-offs (no onset), check this often
  legatoMinHold: 3,      // ...and need this many good checks in a row
  // Soft notes: a quiet pluck may not make a clear onset. So it also keeps listening for
  // the expected pitch itself, every legatoPollSec, and accepts it when it appears and holds.
  soft: true,
  softAboveNoiseDb: 8,   // the window must be this far above the room's background
  softRiseDb: 3,         // ...and have got louder (vs the quietest look in the last softLookbackSec),
  softLookbackSec: 0.3,  //    or follow a quiet moment, so a note that was already ringing doesn't count
  softChangeDb: 4,       // ...or the pitch just appeared with a sudden level change (a new note damped the old one)
  softHold: 3,           // good looks in a row needed (with the poll, ~150 ms after the pluck)
  softMaxSpreadCents: 20, // pitch must stay this steady across them (a string does; a voice glides)
  noOnsetGapSec: 0.04,   // a clear new note with no onset within this of it: judge it as a pluck anyway
  wrongSettleSec: 0.26,  // only call a note wrong once the voice check had time to retract it
  resyncLookahead: 2,
  resync: true,          // if they clearly play the next note, mark this one missed and catch up
  // Glide: when a pluck isn't the note it's waiting on, also check it against the next few
  // notes with the same sensitive check. If it's one of those, the note(s) in between were
  // played but not heard (or skipped): step over them, flagged `unheard` (not counted as slips).
  judgeAhead: 0,
  detector: { onsetRiseDb: 7, onsetRiseWhileRingingDb: 5 },
};

export class TabFollower {
  /**
   * @param {object} o
   * @param {number} o.sampleRate
   * @param {Array}  o.expected  notes from parseTab()
   * @param {import('./tuning.js').TuningEstimator} [o.tuning]
   * @param {(ev)=>void} [o.onEvent]
   */
  constructor(o) {
    this.o = { ...FOLLOW_DEFAULTS, ...o, detector: { ...FOLLOW_DEFAULTS.detector, ...(o.detector || {}) } };
    this.sr = o.sampleRate;
    this.expected = o.expected;
    this.tuning = o.tuning || null;
    this.onEvent = o.onEvent || null;
    let F = 1;
    while (F < this.o.windowSec * this.sr) F <<= 1;
    this.F = F;
    this.yin = new Yin({ sampleRate: this.sr, frameSize: F, minFreq: 70, maxFreq: 1500 });
    this.det = new NoteDetector({ sampleRate: this.sr, ...this.o.detector });
    this.index = 0;
    this.pending = [];   // onsets waiting for enough audio: {t, evalAt, attempt}
    this.stats = this.expected.map((e) => ({ index: e.index, name: e.name, string: e.string, fret: e.fret, tries: 0, wrong: [], partials: 0, hitTime: null, missed: false }));
    this.legatoHold = 0;
    this.nextPoll = 0;
    this.lastHitT = -1;
    this.lastOnsetT = -1;
    this.recentPlucks = [];
    this.missedOnsets = [];
    this.confirms = [];
    this.epoch = 0;
    this._softReset();
  }

  _queueOnset(t) {
    // a new pluck replaces anything still waiting to be judged
    const look = this.current && this.current.chord ? this.o.chordLookSec : this.o.skipAttackSec;
    const chord = !!(this.current && this.current.chord);
    this.pending = [{ t, evalAt: t + look + this.F / this.sr, attempt: 0, chord, later: [] }];
  }

  _softReset() { this.soft = { forIndex: this.index, looks: [], holds: [], quietBefore: false, absentBefore: false }; }

  get current() { return this.expected[this.index] || null; }
  get done() { return this.index >= this.expected.length; }

  process(samples) {
    const out = [];
    for (const ev of this.det.process(samples)) {
      if (this.done) break;
      if (ev.type === 'onset') {
        if (this.hold) { this.hold.later.push(ev.time); continue; } // judged once the shape is settled
        const w = this.pending[0];
        if (w && w.chord && ev.time - w.t >= this.o.chordLookSec) { w.later.push(ev.time); continue; } // shape first
        this.lastOnsetT = ev.time;
        this._queueOnset(ev.time);
      } else if (ev.type === 'notecancel') {
        this.recentPlucks = this.recentPlucks.filter((n) => n !== ev.note);
      } else if (ev.type === 'noteon' && ev.note.technique !== 'pick') {
        // No onset, just a new pitch: the detector calls it legato. A softer pluck while the last
        // note still rings looks the same, so if it's the note it's waiting on (or one of the next
        // few, when gliding), judge it like a pluck, with the same checks.
        const t = ev.note.time, ahead = this.o.judgeAhead || 0;
        // (the same pitch as the note just taken is that note still ringing, never a new pluck)
        const prev = this.expected[this.index - 1];
        const next = this.expected.slice(this.index, this.index + 1 + ahead)
          .filter((e) => !e.chord && e.technique !== 'legato' && !(prev && (prev.chord || [prev.midi]).includes(e.midi)));
        if (!this.hold && !this.pending.length && t - this.lastOnsetT > this.o.noOnsetGapSec && t > this.lastHitT + this.o.noOnsetGapSec
          && next.some((e) => e.midi === ev.note.midi)) this._queueOnset(t);
      } else if (ev.type === 'noteon' && ev.note.technique === 'pick') {
        // The general detector (which rejects voices) heard a clear pluck. If that
        // onset didn't turn out to be the expected note, it's a wrong note.
        this.recentPlucks.push(ev.note);
        // A note a bit softer than the one still ringing can make no onset of its own, though the
        // detector clearly hears its new pitch. Judge it like an onset then (same checks), so a
        // right note isn't lost and the follower doesn't fall behind.
        const t = ev.note.time;
        if (!this.hold && !this.pending.length && t - this.lastOnsetT > this.o.noOnsetGapSec && t > this.lastHitT + this.o.noOnsetGapSec) this._queueOnset(t);
        this._checkWrong(out);
      }
    }
    const now = this.det.time;
    this._askEar();
    if (this.hold) {
      if (now - this.hold.since < this.o.earTimeoutSec) return out;
      this._settleChord(this.hold.spectral, this.hold.token, out); // second opinion too slow
    }
    while (this.pending.length && now >= this.pending[0].evalAt && !this.done && !this.hold) {
      const p = this.pending.shift();
      this._judge(p, out);
    }
    if (this.hold) return out;
    this._checkWrong(out);
    // soft plucks that made no clear onset: poll for the expected pitch
    if (!this.done && this.o.soft && this.current.technique !== 'legato' && !this.current.chord && now >= this.nextPoll) {
      this.nextPoll = now + this.o.legatoPollSec;
      this._softPoll(now, out);
    }
    // hammer-ons / pull-offs / slides make no onset: poll for the expected pitch
    if (!this.done && this.current.technique === 'legato' && this.lastHitT >= 0 && now >= this.nextPoll) {
      this.nextPoll = now + this.o.legatoPollSec;
      const x = this.det.samplesAt(now - this.F / this.sr, this.F);
      if (x) {
        const v = this._verdict(x, this.current);
        this.legatoHold = v.kind === 'hit' ? this.legatoHold + 1 : 0;
        if (this.legatoHold >= this.o.legatoMinHold) {
          this.legatoHold = 0;
          this._hit(now - this.o.legatoMinHold * this.o.legatoPollSec - this.F / this.sr / 2, v, now, out);
        }
      }
    }
    return out;
  }

  /** Reset to the start (or a given position in `expected`) for another run-through.
   *  Anything heard before this moment is ignored. The detector keeps running, so a
   *  note that is still ringing doesn't look like a new pluck. */
  restart(index = 0) {
    this.index = index;
    this.pending = [];
    this.hold = null;
    this.confirms = [];
    this.epoch = (this.epoch || 0) + 1;
    this.recentPlucks = [];
    this.missedOnsets = [];
    this.legatoHold = 0;
    this.lastHitT = this.det.time > 0 ? this.det.time : -1;
    this.stats.forEach((s, k) => { if (k >= index) { s.tries = 0; s.wrong = []; s.partials = 0; s.hitTime = null; s.missed = false; s.unheard = false; } });
  }

  /** Follow a different list of notes (e.g. the next phrase) without restarting the listener. */
  setExpected(expected, index = 0) {
    this.expected = expected;
    this.stats = expected.map((e) => ({ index: e.index, name: e.name, string: e.string, fret: e.fret, tries: 0, wrong: [], partials: 0, hitTime: null, missed: false }));
    this.restart(index);
  }

  _softPoll(now, out) {
    const o = this.o, F = this.F;
    if (this.soft.forIndex !== this.index) this._softReset();
    const st = this.soft;
    const x = this.det.samplesAt(now - F / this.sr, F);
    if (!x) return;
    let e = 0;
    for (let i = 0; i < F; i++) e += x[i] * x[i];
    const lvl = 10 * Math.log10(e / F + 1e-12);
    const loud = lvl > this.det.o.gateDb && lvl > this.det.noiseFloor + o.softAboveNoiseDb;
    st.looks = st.looks.filter((l) => now - l.t <= o.softLookbackSec);
    const recentMin = st.looks.length ? Math.min(...st.looks.map((l) => l.lvl)) : Infinity;
    const back = st.looks.find((l) => now - l.t <= 0.075);
    // A sudden level change means something happened on the strings. For a new pitch, it
    // must have just appeared. For the same note again (still ringing from the last one),
    // it must have been ringing clearly all along: a voice stopping over it doesn't count.
    const prev = this.expected[this.index - 1];
    const repeat = prev && (prev.chord || [prev.midi]).includes(this.current.midi);
    const sudden = back && Math.abs(lvl - back.lvl) >= o.softChangeDb;
    const suddenChange = sudden && (repeat ? !st.absentBefore && !st.quietBefore : st.absentBefore);
    const armed = st.quietBefore || lvl >= recentMin + o.softRiseDb || suddenChange;
    st.looks.push({ t: now, lvl });
    if (!loud) { st.quietBefore = true; st.absentBefore = true; st.holds = []; return; }
    const v = this._verdict(x, this.current);
    if (v.kind !== 'hit' || !v.freq) { st.holds = []; st.quietBefore = false; st.absentBefore = true; return; }
    if (!st.holds.length && !armed) { st.quietBefore = false; st.absentBefore = false; return; }
    st.holds.push({ t: now, freq: v.freq, v });
    if (st.holds.length < o.softHold) return;
    const c = st.holds.slice(-o.softHold).map((h) => 1200 * Math.log2(h.freq));
    if (Math.max(...c) - Math.min(...c) > o.softMaxSpreadCents) { st.holds.shift(); return; }
    // onset estimate: the first good look's window started a little before the pluck
    this._hit(st.holds[0].t - F / this.sr, v, now, out);
  }

  _emit(ev, out) { out.push(ev); if (this.onEvent) this.onEvent(ev); }

  _judge(p, out) {
    const exp = this.current;
    if (exp.chord) {
      const x = this.det.samplesAt(p.t + this.o.chordLookSec, this.F);
      return x ? this._judgeChord(p, x, exp, out) : undefined;
    }
    const t0 = p.t + this.o.skipAttackSec + p.attempt * this.o.retryAfterSec;
    const x = this.det.samplesAt(t0, this.F);
    if (!x) return;
    let v = this._verdict(x, exp);
    if (v.kind !== 'hit') {
      // try again on "what's new since the onset" (strips a voice that was already going)
      const pre = this.det.samplesAt(p.t - 0.003 - this.F / this.sr, this.F);
      if (pre) v = this._verdict(newSound(pre, x), exp);
    }
    if (v.kind === 'hit') return this._hit(p.t, v, this.det.time, out);
    if (p.attempt === 0) {
      // maybe the click or a voice was still in the way: look once more, later
      this.pending.unshift({ t: p.t, evalAt: p.evalAt + this.o.retryAfterSec, attempt: 1 });
      return;
    }
    if (this.o.judgeAhead && this._glide(p, x, out)) return;
    this.missedOnsets.push(p.t);
  }

  /** Is this pluck one of the next few notes? Then step over the ones before it. */
  _glide(p, x, out) {
    for (let k = 1; k <= this.o.judgeAhead; k++) {
      const nx = this.expected[this.index + k];
      if (!nx) return false;
      if (nx.chord) continue;
      const v = this._verdict(x, nx);
      if (v.kind !== 'hit') continue;
      for (let j = 0; j < k; j++) {
        const st = this.stats[this.index];
        st.unheard = true;
        const mi = this.index, me = this.current;
        this.index++;
        this._emit({ type: 'missed', index: mi, expected: me, time: p.t, unheard: true }, out);
      }
      this._hit(p.t, v, this.det.time, out);
      return true;
    }
    return false;
  }

  /** Two or more strings at once: every one of them has to be sounding. */
  _judgeChord(p, x, exp, out) {
    const pre = this.det.samplesAt(p.t - 0.003 - this.F / this.sr, this.F);
    const spectral = chordPresence(pre, x, this.sr, exp.chord);
    // the spectrum check was only tuned on two strings: a fuller chord always gets the second opinion
    const sure = exp.chord.length === 2 && spectral.every((r) => Math.abs(r.score - r.min) >= this.o.chordSureDb);
    if (!this.o.chordJudge || sure) {
      const hit = spectral.every((r) => r.present);
      if (hit && this.o.chordJudge) (this.confirms ||= []).push({ t: p.t, index: this.index, exp, epoch: this.epoch, asked: false });
      this._chordVerdict(p, spectral, out);
      for (const t of p.later || []) this._queueOnset(t);
      return;
    }
    // borderline: wait for the second opinion (asked once there is enough audio after the pluck)
    this.hold = { p, exp, spectral, token: {}, since: this.det.time, later: [...(p.later || [])], asked: false };
    this._askEar();
  }

  _clip(t) {
    return this.det.samplesAt(t - this.o.earBeforeSec, Math.round((this.o.earBeforeSec + this.o.earAfterSec) * this.sr));
  }

  _askEar() {
    const judge = this.o.chordJudge;
    const h = this.hold;
    if (h && !h.asked) {
      const clip = judge && this._clip(h.p.t);
      if (!judge) { this._settleChord(h.spectral, h.token); }
      else if (clip) {
        h.asked = true;
        Promise.resolve()
          .then(() => judge(clip, this.sr, h.exp.chord, h.spectral))
          .then((r) => this._settleChord(Array.isArray(r) && r.length === h.exp.chord.length ? r : h.spectral, h.token),
            () => this._settleChord(h.spectral, h.token));
      }
    }
    for (const c of this.confirms || []) {
      if (c.asked) continue;
      const clip = judge && this._clip(c.t);
      if (!judge) { c.asked = true; continue; }
      if (!clip) continue;
      c.asked = true;
      Promise.resolve().then(() => judge(clip, this.sr, c.exp.chord, null)).then((r) => this._confirmed(c, r), () => {});
    }
    if (this.confirms) this.confirms = this.confirms.filter((c) => !c.asked);
  }

  /** Background check of a shape already accepted: if it disagrees, say so (and count it). */
  _confirmed(c, r) {
    if (c.epoch !== this.epoch || !Array.isArray(r) || r.length !== c.exp.chord.length || r.every((q) => q.present)) return;
    const st = this.stats.find((s) => s.index === c.exp.index);
    if (st) st.partials++;
    this._emit({ type: 'doubt', index: c.index, expected: c.exp, time: c.t,
      heard: r.filter((q) => q.present).map((q) => midiToName(q.midi)), missing: r.filter((q) => !q.present).map((q) => midiToName(q.midi)),
      strings: r.map((q) => ({ midi: q.midi, present: !!q.present })) }, []);
  }

  _settleChord(res, token, out = []) {
    const h = this.hold;
    if (!h || h.token !== token) return; // restarted meanwhile, or already settled
    this.hold = null;
    this._chordVerdict(h.p, res, out);
    for (const t of h.later) this._queueOnset(t); // the newest pluck since is judged next
  }

  _chordVerdict(p, res, out) {
    const exp = this.current;
    // the tab is the answer key: report every expected string, rung or not
    const strings = res.map((r) => ({ midi: r.midi, present: !!r.present }));
    if (res.every((r) => r.present)) return this._hit(p.t, { kind: 'hit', strings }, this.det.time, out);
    // one look only: a second chance mostly lets a lone string through
    const got = res.filter((r) => r.present).map((r) => r.midi);
    if (got.length) {
      // part of the shape rang: tell them which string is missing (not a wrong note)
      const st = this.stats[this.index];
      st.tries++; st.partials++;
      this.lastHitT = p.t; // this pluck is dealt with; don't also call it a wrong note
      this._emit({ type: 'partial', index: this.index, expected: exp, time: p.t,
        heard: got.map(midiToName), missing: res.filter((r) => !r.present).map((r) => midiToName(r.midi)), strings }, out);
    } else this.missedOnsets.push(p.t);
  }

  _checkWrong(out) {
    // a clear pluck (per the general detector) whose onset wasn't a hit
    const keep = [];
    for (const n of this.recentPlucks) {
      if (this.done || n.time < this.lastHitT + 0.02) continue;          // belongs to an earlier note
      const judgedMiss = this.missedOnsets.some((t) => Math.abs(t - n.time) < 0.03);
      // wait until the detector's voice check (first 250 ms) has had its say
      const settled = this.det.time - n.time >= this.o.wrongSettleSec;
      if (!judgedMiss || !settled) { if (this.det.time - n.time < 0.8) keep.push(n); continue; }
      const exp = this.current;
      const targets = exp.chord || [exp.midi];
      if (targets.includes(n.midi)) continue;
      const st = this.stats[this.index];
      // Player moved on: this clear pluck is the *next* note in the tab. Mark the current
      // one as missed (the listener didn't catch it, or they skipped it) and catch up.
      let ahead = 0;
      for (let k = 1; k <= this.o.resyncLookahead && this.o.resync; k++) {
        const nx = this.expected[this.index + k];
        if (nx && (nx.chord || [nx.midi]).includes(n.midi)) { ahead = k; break; }
      }
      if (ahead) {
        for (let k = 0; k < ahead; k++) {
          const sk = this.stats[this.index];
          sk.tries++;
          sk.missed = true;
          const mi = this.index, me = this.current;
          this.index++;
          this._emit({ type: 'missed', index: mi, expected: me, time: n.time }, out);
        }
        this._hit(n.time, { freq: n.freq }, this.det.time, out);
        continue;
      }
      st.tries++;
      st.wrong.push(n.midi);
      // A string that's well out of tune puts the right fret closer to the next semitone, so it
      // reads as "wrong" and never as a hit. If the pitch sits within 3/4 of a semitone of the
      // expected note, count it towards that string's tuning, so the next ones get judged right.
      if (this.tuning && !exp.chord && Math.abs(n.midiFloat - exp.midi) < 0.75) this.tuning.observeOnString(exp.string, n.midiFloat, exp.midi);
      this._emit({ type: 'wrong', index: this.index, expected: exp, heardMidi: n.midi, heardName: n.name, heardMidiFloat: n.midiFloat, time: n.time }, out);
    }
    this.recentPlucks = keep;
    this.missedOnsets = this.missedOnsets.filter((t) => this.det.time - t < 1);
  }

  _hit(t, v, now, out) {
    const exp = this.current;
    const st = this.stats[this.index];
    st.tries++;
    st.hitTime = t;
    if (this.tuning && v.freq) this.tuning.observeOnString(exp.string, freqToMidiFloat(v.freq), exp.midi);
    const index = this.index;
    // advance first, so anything reacting to the event already sees the next note
    this.index++;
    this.lastHitT = t;
    this.legatoHold = 0;
    this.pending = [];
    this._emit({ type: 'hit', index, expected: exp, time: t, tries: st.tries,
      latencyMs: Math.round((now - t) * 1000), centsOff: v.freq ? Math.round((freqToMidiFloat(v.freq) - exp.midi) * 100) : null,
      ...(v.strings ? { strings: v.strings } : {}) }, out);
    if (this.done) this._emit({ type: 'done', stats: this.stats }, out);
  }

  /** Periodicity (0 best .. 1 none) at a note's period, and the exact frequency found. */
  _period(midi, offCents) {
    const f = midiToFreq(midi + offCents / 100);
    const r = this.yin.detectNear(null, f, this.o.rangeCents, true);
    return r;
  }

  _verdict(x, exp) {
    if (!this.yin._cmndf(x)) return { kind: 'unclear' };
    // (verdict is 'hit' or 'unclear'; wrong notes are decided from validated plucks)
    const off = this.tuning ? this.tuning.offsetFor(exp.string) : 0;
    const targets = exp.chord || [exp.midi];
    // chords: a single-note listener can only check that one of the chord's notes rings
    let best = null;
    for (const m of targets) {
      const r = this._period(m, off);
      const ap = r.noDip ? 1 : r.aperiodicity;
      if (!best || ap < best.ap) best = { m, ap, freq: r.freq };
    }
    const m = best.m;
    // (no dip at all near a neighbour's period = clearly not that neighbour)
    const neighbours = [-2, -1, 1, 2].map((d) => { const r = this._period(m + d, off); return r.noDip ? 1 : r.aperiodicity; });
    const o = this.o;
    // A higher note repeats every 2, 3 or 4 of its periods, so it also fits a note an octave,
    // an octave + fifth, or two octaves below. If one of those fits about as well, it was that.
    // (On Aneesh's guitar, open B passed for low E and D4 for G2 this way.)
    const ap = (mm) => { const r = this._period(mm, off); return r.noDip ? 1 : r.aperiodicity; };
    const octaveUp = [12, 19, 24].some((d) => m + d <= 88 && (() => { const u = ap(m + d); return u < 0.3 && u < best.ap + o.octaveUpMargin; })());
    // A lower note with a strong 2nd harmonic can pass for an octave up: if an octave down
    // fits clearly better, it was that.
    const down = m - 12 >= 38 ? ap(m - 12) : 1;
    if (down < best.ap - o.octaveDownMargin) return { kind: 'unclear' };
    const margin = Math.max(o.neighbourMargin, o.neighbourMarginRel * best.ap);
    if (best.ap <= o.hitMaxAp && !octaveUp && best.ap + margin <= Math.min(...neighbours)) {
      return { kind: 'hit', freq: best.freq, ap: best.ap };
    }
    return { kind: 'unclear' };
  }
}
