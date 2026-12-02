// Live single-note detector for guitar.
//
// Pipeline per 256-sample hop (~5 ms):
//   1. loudness of the hop (raw, and "pre-emphasised" which highlights the
//      bright click of a pick or fingernail)
//   2. YIN pitch on the last ~43 ms
//   3. onset = sudden jump in the bright loudness
//   4. a candidate onset only becomes a note if it looks like a pluck:
//        - fast attack (loudness peaks within ~25 ms)
//        - the pitch right after is steady (no glide, no vibrato wobble)
//        - loudness then decays instead of swelling
//      Speech fails these: vowels swell in over 30-80 ms and the pitch glides.
//   5. while a note rings we watch for a pitch change without a new pluck
//      (hammer-on, pull-off, slide) and report it as a "legato" note.
//
// Output events (also passed to onEvent):
//   {type:'noteon',  note}   note = see makeNote() below
//   {type:'noteoff', note}   same object with .duration filled in
//   {type:'notecancel', note, reason} a note named <250 ms ago turned out to be a voice
//   {type:'rejected', time, reason, features}   onsets judged not-a-pluck (debug)
//   {type:'onset', time, riseDb}   raw onset, before any judging (used by TabFollower)
import { Yin } from './yin.js';
import { onsetPitch, harmonicFit } from './spectral.js';
import { freqToMidiFloat, midiToName, fretPositions } from './notes.js';

const db = (x) => 10 * Math.log10(x + 1e-12);

export const DEFAULTS = {
  hop: 256,
  minFreq: 75,          // a bit below low E (82.4 Hz) to allow drop/flat tuning
  maxFreq: 1400,        // ~ high e string, 22nd fret
  yinThreshold: 0.15,
  gateDb: -60,          // absolute floor (dBFS) for anything to count
  aboveNoiseDb: 14,     // must also be this far above the running noise floor
  floorHoldSec: 1.5,    // the noise floor estimate doesn't creep up this soon after an onset
  onsetRiseDb: 9,       // bright-loudness jump that counts as an onset
  onsetRiseWhileRingingDb: 6, // lower bar while a note rings (new notes rise less over it)
  onsetLookbackMs: 30,
  onsetAboveRecentMaxDb: 3,
  refractoryMs: 50,     // ignore onsets this soon after the previous one
  peakWindowMs: 30,     // attack peak is searched for this long after the onset
  maxAttackMs: 15,      // pluck: within 2 dB of peak loudness this soon after the onset
  minPitchFrames: 7,    // clean pitch frames needed to confirm (~30 ms of data)
  maxConfirmMs: 180,    // give up on a candidate after this long
  maxAperiodicity: 0.2, // YIN "how unpitched": frames above this count as unvoiced
  minVoicedRatio: 0.55,
  maxPitchSpreadCents: 45, // max-min of pitch over the confirm window
  maxPitchMadCents: 12,
  maxGlideCentsPerSec: 200,
  maxSwellDb: 3,      // loudness must not climb above the attack peak by more
  releaseBelowPeakDb: 38,
  unvoicedReleaseMs: 70,
  verifyMs: 250,        // after naming a note, keep checking it really is a string for this long
  verifyDriftCents: 25, // ...pitch drifting this far (between semitones) means it was a voice
  verifySwellDb: 4.5,     // ...or loudness swelling this much above the attack
  minRiseDb: 2,         // the onset must make it at least this much louder
  repluckClearRiseDb: 12, // same note as the one ringing: a jump this big is clearly a re-pluck
  repluckMinHarmonicFit: 0.6, // ...otherwise the new energy must land on that note's harmonics
  recentNoteSec: 1.5,   // a note released this recently may still be ringing quietly
  mixedMinRiseDb: 5,    // fallback for loud background: the pluck must clearly stand out
  mixedMaxSpreadCents: 35,
  mixedMaxRiseDb: 30,   // ...and only if something was already sounding before the onset
  spectralAnchor: true,
  octaveUpMaxAp: 0.35,
  anchorMinRiseDb: 6,   // trust the onset spectrum over plain tracking only if the pluck clearly stood out // use the onset spectrum to pick which pitch to track
  anchoredApScale: 0.6, // anchored frames are allowed to be a bit noisier
  legato: true,         // report hammer-ons / pull-offs / slides
  legatoFrames: 5,
  legatoMaxRiseDb: 4,
  legatoMaxInterval: 7, // semitones; bigger jumps without a pick are treated as glitches
  legatoMaxAperiodicity: 0.12,
};

let nextId = 1;

export class NoteDetector {
  /**
   * @param {object} opts sampleRate required; others see DEFAULTS
   * @param {(ev:object)=>void} [opts.onEvent]
   * @param {import('./tuning.js').TuningEstimator} [opts.tuning]
   */
  constructor(opts) {
    this.o = { ...DEFAULTS, ...opts };
    const sr = (this.sr = opts.sampleRate);
    this.frameSize = this.o.frameSize || (sr >= 32000 ? 2048 : 1024);
    this.hop = this.o.hop;
    this.hopSec = this.hop / sr;
    this.yin = new Yin({ sampleRate: sr, frameSize: this.frameSize, minFreq: this.o.minFreq,
      maxFreq: this.o.maxFreq, threshold: this.o.yinThreshold });
    this.onEvent = opts.onEvent || null;
    this.tuning = opts.tuning || null;
    this.buf = new Float32Array(this.frameSize);
    this.histLen = 1 << Math.ceil(Math.log2(sr * 1.5));
    this.hist = new Float32Array(this.histLen); // last ~1.5-3 s of raw samples
    this.frame = new Float32Array(this.frameSize);
    this.bufFill = 0;      // samples written into buf (ring, but we shift per hop)
    this.pendingIn = new Float32Array(0);
    this.samplesDone = 0;  // samples fully processed
    this.prevSample = 0;
    this.levels = [];      // {t, raw, hf}
    this.pitches = [];     // {tStart, tEnd, freq, ap, raw}
    this.noiseFloor = -90;
    this.lastOnset = -1;
    this.cand = null;
    this.active = null;
    this.legatoRun = [];
  }

  get time() { return this.samplesDone / this.sr; }

  /** Feed any number of mono samples (Float32, -1..1). Returns events produced. */
  process(samples) {
    const out = [];
    let data = samples;
    if (this.pendingIn.length) {
      data = new Float32Array(this.pendingIn.length + samples.length);
      data.set(this.pendingIn); data.set(samples, this.pendingIn.length);
    }
    let i = 0;
    while (i + this.hop <= data.length) {
      this._hop(data.subarray(i, i + this.hop), out);
      i += this.hop;
    }
    this.pendingIn = data.slice(i);
    return out;
  }

  /** Flush: ends any ringing note. */
  finish() {
    const out = [];
    if (this.active) this._release(this.time, out);
    return out;
  }

  _emit(ev, out) { out.push(ev); if (this.onEvent) this.onEvent(ev); }

  _hop(h, out) {
    const { hop, sr, frameSize } = this;
    // shift analysis buffer and append hop
    this.buf.copyWithin(0, hop);
    this.buf.set(h, frameSize - hop);
    for (let k = 0; k < hop; k++) this.hist[(this.samplesDone + k) & (this.histLen - 1)] = h[k];
    this.bufFill = Math.min(frameSize, this.bufFill + hop);

    let e = 0, ehf = 0, prev = this.prevSample;
    for (let k = 0; k < hop; k++) {
      const x = h[k];
      e += x * x;
      const y = x - 0.97 * prev;
      ehf += y * y;
      prev = x;
    }
    this.prevSample = prev;
    const tStart = this.samplesDone / sr;
    this.samplesDone += hop;
    const t = this.samplesDone / sr;
    const lvl = { t: tStart, tEnd: t, raw: db(e / hop), hf: db(ehf / hop) };
    this.levels.push(lvl);
    if (this.levels.length > 400) this.levels.shift();

    // noise floor: drops instantly, rises slowly (~3 dB/s), but only while nothing is being
    // played (no note ringing, no onset in the last floorHoldSec). Otherwise ~20 s of
    // non-stop playing (never a quiet gap between notes) walks the "floor" up to the
    // guitar's own level, and from then on every pluck is gated out as background.
    if (lvl.raw < this.noiseFloor) this.noiseFloor = lvl.raw;
    else if (!this.active && (this.lastOnset < 0 || tStart - this.lastOnset > this.o.floorHoldSec)) this.noiseFloor += 3 * this.hopSec;

    let p = null;
    if (this.bufFill >= frameSize) {
      const r = this.yin.detect(this.buf);
      p = { tStart: t - frameSize / sr, tEnd: t, freq: r.freq, ap: r.aperiodicity, raw: lvl.raw };
      this.pitches.push(p);
      if (this.pitches.length > 400) this.pitches.shift();
    }

    const loudEnough = lvl.raw > this.o.gateDb && lvl.raw > this.noiseFloor + this.o.aboveNoiseDb;
    if (this._isOnset(loudEnough)) {
      const onsetT = tStart;
      this.lastOnset = onsetT;
      // a ringing note keeps going until the candidate is confirmed as a new pluck
      const preRaw = this._minRaw(this.o.onsetLookbackMs);
      // remember what was (or very recently was) ringing, to tell re-plucks from noise on top of it
      const recent = this.active ? this.active.refMidi
        : this.lastNote && onsetT - this.lastNote.releaseT < this.o.recentNoteSec ? this.lastNote.midi : null;
      this.cand = { t: onsetT, peak: lvl.raw, peakT: tStart, preRaw, ringing: recent };
      this.legatoRun = [];
      this._emit({ type: 'onset', time: onsetT, riseDb: lvl.raw - preRaw }, out);
    }

    if (this.active) this._updateActive(lvl, p, out, !!this.cand);
    if (this.cand) this._updateCandidate(lvl, out);
  }

  /** Public: `len` samples starting at time t (s), or null if not (or no longer) available. */
  samplesAt(t, len) { return this._samples(t, len); }

  /** Copy `len` samples starting at time t (s) out of the history buffer. */
  _samples(t, len) {
    const start = Math.round(t * this.sr);
    const out = new Float32Array(len);
    if (start < 0 || start + len > this.samplesDone || start < this.samplesDone - this.histLen) return null;
    for (let i = 0; i < len; i++) out[i] = this.hist[(start + i) & (this.histLen - 1)];
    return out;
  }

  _minRaw(ms) {
    const n = Math.max(1, Math.round(ms / 1000 / this.hopSec));
    let m = Infinity;
    for (let i = Math.max(0, this.levels.length - 1 - n); i < this.levels.length - 1; i++) m = Math.min(m, this.levels[i].raw);
    return m === Infinity ? -120 : m;
  }

  _isOnset(loudEnough) {
    const L = this.levels;
    if (L.length < 3 || !loudEnough) return false;
    const cur = L[L.length - 1];
    if (this.lastOnset >= 0 && cur.t - this.lastOnset < this.o.refractoryMs / 1000) return false;
    const n = Math.max(1, Math.round(this.o.onsetLookbackMs / 1000 / this.hopSec));
    let m = Infinity;
    for (let i = Math.max(0, L.length - 1 - n); i < L.length - 1; i++) m = Math.min(m, L[i].hf);
    if (cur.hf - m < (this.active ? this.o.onsetRiseWhileRingingDb : this.o.onsetRiseDb)) return false;
    // ...and above the loudest of the previous ~16 ms too. Low notes make per-hop
    // loudness ripple up and down with their waveform; a ripple peak is not an onset.
    let mx = -Infinity;
    for (let i = Math.max(0, L.length - 5); i < L.length - 2; i++) mx = Math.max(mx, L[i].hf);
    return cur.hf - mx >= this.o.onsetAboveRecentMaxDb;
  }

  _updateCandidate(lvl, out) {
    const c = this.cand;
    const o = this.o;
    if (lvl.t - c.t <= o.peakWindowMs / 1000) {
      if (lvl.raw > c.peak) { c.peak = lvl.raw; c.peakT = lvl.t; }
      if (c.peakHf == null || lvl.hf > c.peakHf) { c.peakHf = lvl.hf; c.peakHfT = lvl.t; }
    }
    const frames = this.pitches.filter((p) => p.tStart >= c.t + 0.004);
    const age = lvl.tEnd - c.t;
    if (frames.length < o.minPitchFrames && age < o.maxConfirmMs / 1000) return;

    // 1) plain pitch tracking; 2) if that can't find a steady pitch, re-track anchored on
    // the pitch that appeared at the onset; 3) failing that, the mixed-background fallback.
    let f = this._features(c, frames);
    let reason = this._judge(f);
    const sp = this._anchor(c);
    const anchorTrusted = sp && sp.freq && f.riseDb >= o.anchorMinRiseDb;
    const disagrees = anchorTrusted && f.freq && Math.abs(1200 * Math.log2(f.freq / sp.freq)) > 60;
    if (this._isPitchReason(reason) || disagrees) {
      const fa = this._features(c, this._refineFrames(c, frames));
      const ra = this._judge(fa);
      if (!this._isPitchReason(ra)) { f = fa; f.mode = 'anchored'; reason = ra; }
      else if (fa.voicedRatio >= f.voicedRatio) { f = fa; reason = ra; }
    }
    // octave check: the onset spectrum says the new energy is an octave above what the
    // tracker locked onto. If the signal really repeats at the shorter period, use it.
    if (!reason && anchorTrusted && Math.abs(1200 * Math.log2(sp.freq / f.freq) - 1200) < 60) {
      const x = this._samples(c.t + 0.004, this.frameSize);
      const r = x ? this.yin.detectNear(x, f.freq * 2, 50) : null;
      if (r && r.aperiodicity < o.octaveUpMaxAp) { f.freq = r.freq; f.octaveFixed = true; }
    }
    if (reason === 'no steady pitch') {
      // Something else (usually a voice) is mixed in so strongly that frame-by-frame
      // pitch tracking fails. Fall back to "what's new since the onset" spectra.
      // Only when there *was* a background before the onset; from silence, no
      // steady pitch just means the sound itself isn't a note (e.g. "s", "sh", a tap).
      const mixed = f.riseDb < o.mixedMaxRiseDb && f.attackMs <= o.maxAttackMs ? this._mixedPitch(c) : null;
      if (mixed) {
        f.mode = 'mixed';
        f.freq = mixed.freq;
        f.spreadCents = mixed.spread;
        reason = f.riseDb < o.mixedMinRiseDb ? 'too quiet to separate from background'
          : f.swellDb > o.maxSwellDb ? 'loudness swells after attack (voice-like)' : null;
      }
    }
    // re-detecting the note that is already ringing (e.g. a "t" or "k" sound on top of it)
    // only counts as a re-pluck if the loudness actually jumped
    if (!reason && c.ringing != null && Math.abs(this._corrMidi(f.freq) - c.ringing) < 0.5 && f.riseDb < o.repluckClearRiseDb) {
      const F = this.frameSize;
      const pre = this._samples(c.t - F / this.sr, F), post = this._samples(c.t + 0.004, F);
      f.harmonicFit = pre && post ? harmonicFit(pre, post, this.sr, f.freq) : 0;
      if (f.harmonicFit < o.repluckMinHarmonicFit) reason = 'same note still ringing, no real re-pluck';
    }
    if (!reason && f.riseDb < o.minRiseDb) reason = 'loudness barely changed';
    if (reason) {
      this.cand = null;
      this._emit({ type: 'rejected', time: c.t, reason, features: f }, out);
      return;
    }
    if (this.active) this._release(c.t, out);
    const note = this._makeNote(c.t, f.freq, 'pick', f, lvl.tEnd);
    this.active = { note, peak: c.peak, refMidi: note.midi, refCents: 1200 * Math.log2(f.freq), lastVoicedT: lvl.tEnd, lastRaw: lvl.raw, drift: 0 };
    this.legatoRun = [];
    this.cand = null;
    if (this.tuning) this.tuning.observe(note);
    this._emit({ type: 'noteon', note }, out);
  }

  /**
   * Re-measure the pitch frames after an onset, anchored on the pitch of whatever
   * *started* at the onset. Keeps a voice or a still-ringing note from pulling the
   * pitch tracker onto the wrong thing.
   */
  _anchor(c) {
    if (c.spectral !== undefined) return c.spectral;
    const F = this.frameSize;
    const pre = this._samples(c.t - F / this.sr, F);
    const post = this._samples(c.t + 0.004, F);
    c.spectral = post && this.o.spectralAnchor ? onsetPitch(pre, post, this.sr, { minFreq: this.o.minFreq, maxFreq: this.o.maxFreq }) : null;
    return c.spectral;
  }

  _refineFrames(c, frames) {
    const F = this.frameSize;
    const sp = this._anchor(c);
    if (!sp || !sp.freq) return frames;
    return frames.map((p) => {
      const x = this._samples(p.tStart, F);
      if (!x) return p;
      const r = this.yin.detectNear(x, sp.freq, 80);
      return { ...p, freq: r.freq, ap: r.aperiodicity * this.o.anchoredApScale };
    });
  }

  _mixedPitch(c) {
    const F = this.frameSize, sr = this.sr;
    const pre = this._samples(c.t - F / sr, F);
    if (!pre) return null;
    const ests = [];
    for (const off of [0.004, 0.004 + 3 * this.hopSec, 0.004 + 6 * this.hopSec]) {
      const post = this._samples(c.t + off, F);
      if (!post) return null;
      const sp = onsetPitch(pre, post, sr, { minFreq: this.o.minFreq, maxFreq: this.o.maxFreq });
      if (!sp.freq) return null;
      const r = this.yin.detectNear(post, sp.freq, 70);
      ests.push(r.freq && Math.abs(1200 * Math.log2(r.freq / sp.freq)) < 40 ? r.freq : sp.freq);
    }
    // all three windows must agree: the voice keeps moving, the string doesn't
    const cents = ests.map((f) => 1200 * Math.log2(f));
    const spread = Math.max(...cents) - Math.min(...cents);
    if (spread > this.o.mixedMaxSpreadCents) return null;
    const freq = [...ests].sort((a, b) => a - b)[1];
    if (freq < this.o.minFreq * 1.03 || freq > this.o.maxFreq * 0.97) return null;
    return { freq, spread };
  }

  _features(c, frames) {
    const o = this.o;
    // rise time: onset -> first hop within 2 dB of the attack peak
    // (measured on both the plain and the "bright" loudness; the plain one ripples
    // with the period of low notes, the bright one is smoother there)
    const reach = (key, peak, peakT) => {
      for (const l of this.levels) if (l.t >= c.t && l.t <= peakT && l[key] >= peak - 2) return l.t;
      return peakT;
    };
    const attackMs = Math.min(reach('raw', c.peak, c.peakT) - c.t, c.peakHf == null ? Infinity : reach('hf', c.peakHf, c.peakHfT) - c.t) * 1000;
    const voiced = frames.filter((p) => p.ap < o.maxAperiodicity && p.freq > 0);
    const voicedRatio = frames.length ? voiced.length / frames.length : 0;
    let freq = 0, spread = Infinity, mad = Infinity, glide = Infinity;
    if (voiced.length >= 3) {
      const cents = voiced.map((p) => 1200 * Math.log2(p.freq));
      const sorted = [...cents].sort((a, b) => a - b);
      const med = sorted[sorted.length >> 1];
      // drop at most one outlier (octave blips etc.)
      const dev = cents.map((x) => Math.abs(x - med));
      const keepIdx = cents.map((_, i) => i);
      if (cents.length >= 5) {
        const worst = dev.indexOf(Math.max(...dev));
        keepIdx.splice(worst, 1);
      }
      const kept = keepIdx.map((i) => cents[i]);
      const ts = keepIdx.map((i) => voiced[i].tEnd);
      spread = Math.max(...kept) - Math.min(...kept);
      const absd = kept.map((x) => Math.abs(x - med)).sort((a, b) => a - b);
      mad = absd[absd.length >> 1];
      // least-squares slope (cents / s)
      const mt = ts.reduce((a, b) => a + b, 0) / ts.length;
      const mc = kept.reduce((a, b) => a + b, 0) / kept.length;
      let num = 0, den = 0;
      for (let i = 0; i < ts.length; i++) { num += (ts[i] - mt) * (kept[i] - mc); den += (ts[i] - mt) ** 2; }
      glide = den > 0 ? Math.abs(num / den) : 0;
      freq = Math.pow(2, med / 1200);
    }
    // swell: did loudness climb well above the attack peak after the attack?
    let swell = -Infinity;
    for (const l of this.levels) if (l.t > c.peakT && l.t > c.t + o.maxAttackMs / 1000) swell = Math.max(swell, l.raw - c.peak);
    // re-swell: after the attack, did loudness dip and then climb back up?
    // (a plosive "t"/"k" followed by a vowel does this; a string just decays)
    let minAfter = Infinity, reswell = 0;
    const post = this.levels.filter((l) => l.t > c.peakT);
    for (let i = 1; i < post.length; i++) {
      const v = (post[i].raw + post[i - 1].raw) / 2;
      minAfter = Math.min(minAfter, v);
      reswell = Math.max(reswell, v - minAfter);
    }
    return { reswellDb: reswell, attackMs, voicedRatio, frames: frames.length, freq, spreadCents: spread, madCents: mad,
      spectralFreq: this._anchor(c) ? this._anchor(c).freq : null,
      glideCentsPerSec: glide, swellDb: swell === -Infinity ? 0 : swell, peakDb: c.peak, riseDb: c.peak - c.preRaw };
  }

  _isPitchReason(r) { return r === 'no steady pitch' || r === 'pitch wobbles (voice/vibrato-like)' || r === 'pitch glides (voice-like)'; }

  _judge(f) {
    const o = this.o;
    if (f.voicedRatio < o.minVoicedRatio || !f.freq) return 'no steady pitch';
    if (f.attackMs > o.maxAttackMs) return 'slow attack (voice-like)';
    if (f.swellDb > o.maxSwellDb) return 'loudness swells after attack (voice-like)';
    if (f.spreadCents > o.maxPitchSpreadCents || f.madCents > o.maxPitchMadCents) return 'pitch wobbles (voice/vibrato-like)';
    if (f.glideCentsPerSec > o.maxGlideCentsPerSec) return 'pitch glides (voice-like)';
    return null;
  }

  _makeNote(t, freq, technique, features, confirmT) {
    let midiFloat = freqToMidiFloat(freq);
    const off = this.tuning ? this.tuning.globalOffset : 0;
    const corrected = midiFloat - off / 100;
    const midi = Math.round(corrected);
    return {
      id: nextId++,
      midi,                       // nearest note after global tuning correction
      name: midiToName(midi),
      freq,
      midiFloat,                  // raw, uncorrected (used by tuning + matching)
      cents: Math.round((corrected - midi) * 100),
      time: t,                    // onset, seconds since stream start
      latencyMs: Math.round((confirmT - t) * 1000),
      duration: null,
      technique,                  // 'pick' | 'legato'
      positions: fretPositions(midi),
      features,
    };
  }

  _corrMidi(freq) { return freqToMidiFloat(freq) - (this.tuning ? this.tuning.globalOffset / 100 : 0); }

  /** Retract a note we named that turned out to be a voice. */
  _cancel(t, reason, out) {
    const a = this.active;
    this.active = null;
    this.legatoRun = [];
    if (this.tuning) this.tuning.unobserve(a.note);
    this._emit({ type: 'notecancel', note: a.note, time: t, reason }, out);
  }

  _release(t, out) {
    const a = this.active;
    if (!a) return;
    a.note.duration = Math.max(0, t - a.note.time);
    this.lastNote = { midi: a.refMidi, releaseT: t };
    this.active = null;
    this._emit({ type: 'noteoff', note: a.note }, out);
  }

  _updateActive(lvl, p, out, candidatePending) {
    const a = this.active;
    const o = this.o;
    if (lvl.raw < a.peak - o.releaseBelowPeakDb || lvl.raw < o.gateDb) { this._release(lvl.t, out); return; }
    if (!p) return;
    const voiced = p.ap < o.maxAperiodicity && p.freq > 0;
    if (voiced) a.lastVoicedT = lvl.tEnd;
    else if (lvl.tEnd - a.lastVoicedT > o.unvoicedReleaseMs / 1000) { this._release(a.lastVoicedT, out); return; }
    if (p.tStart < a.note.time + 0.004) return;

    // verification window: a string holds its pitch and decays; a voice drifts or swells
    if (lvl.t - a.note.time < o.verifyMs / 1000) {
      // median of the last few clearly-pitched frames vs. the pitch we named
      if (p.ap < 0.15) { (a.recent ||= []).push(1200 * Math.log2(p.freq)); if (a.recent.length > 5) a.recent.shift(); }
      const rc = a.recent && a.recent.length >= 3 ? [...a.recent].sort((x, y) => x - y)[a.recent.length >> 1] : a.refCents;
      const dev = Math.abs(rc - a.refCents);
      // 25-75 cents away = sliding between notes (voice). ~100 = a legato note change.
      a.drift = p.ap < 0.15 && dev > o.verifyDriftCents && dev < 75 ? a.drift + 1 : 0;
      const swell = lvl.raw - a.peak > o.verifySwellDb;
      if (a.drift >= 3 || swell) { this._cancel(lvl.t, swell ? 'loudness swelled (voice-like)' : 'pitch drifted (voice-like)', out); return; }
    }
    if (candidatePending || !o.legato || p.ap > o.legatoMaxAperiodicity) return;

    // legato (hammer-on / pull-off / slide) detection: steady new semitone, no pick attack.
    // Octave-type jumps are almost always detection glitches, so they're ignored.
    // Measured relative to the note's own pitch, so it works on a detuned string too.
    const rel = (1200 * Math.log2(p.freq) - a.refCents) / 100;
    const step = Math.round(rel);
    const m = a.refMidi + step;
    if (step !== 0 && Math.abs(rel - step) < 0.3 && Math.abs(step) <= o.legatoMaxInterval) {
      if (this.legatoRun.length && this.legatoRun[0].m !== m) this.legatoRun = [];
      this.legatoRun.push({ m, p });
      if (this.legatoRun.length >= o.legatoFrames && lvl.raw - a.lastRaw < o.legatoMaxRiseDb) {
        const run = this.legatoRun;
        const ms = run.map((r) => 1200 * Math.log2(r.p.freq)).sort((x, y) => x - y);
        const spread = ms[ms.length - 1] - ms[0];
        if (spread < 15) {
          const freq = Math.pow(2, ms[ms.length >> 1] / 1200);
          const changeT = Math.max(a.note.time + 0.02, run[0].p.tEnd - this.frameSize / this.sr / 2);
          const peak = a.peak;
          this._release(changeT, out);
          const note = this._makeNote(changeT, freq, 'legato', { fromMidi: a.refMidi }, lvl.tEnd);
          this.active = { note, peak, refMidi: note.midi, refCents: 1200 * Math.log2(freq), lastVoicedT: lvl.tEnd, lastRaw: lvl.raw, drift: 0 };
          this.legatoRun = [];
          if (this.tuning) this.tuning.observe(note);
          this._emit({ type: 'noteon', note }, out);
        }
      }
    } else {
      this.legatoRun = [];
      a.lastRaw = Math.min(a.lastRaw, lvl.raw);
    }
  }
}
