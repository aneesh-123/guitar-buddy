// Riff capture: collects detector notes into a clean list with onset times.
export class RiffCapture {
  /** @param {{autoStopSilenceSec?:number, onDone?:(riff)=>void}} [o] */
  constructor({ autoStopSilenceSec = 0, onDone = null } = {}) {
    this.autoStop = autoStopSilenceSec;
    this.onDone = onDone;
    this.recording = false;
    this.notes = [];
    this.lastActivity = 0;
  }

  start(now = 0) { this.recording = true; this.notes = []; this.startTime = now; this.lastActivity = now; }

  /** Pass every detector event through here. `now` = detector time (s). */
  handle(ev, now) {
    if (!this.recording) return;
    if (ev && ev.type === 'noteon' && ev.note.time >= this.startTime) { this.notes.push(ev.note); this.lastActivity = now; }
    if (ev && ev.type === 'noteoff') this.lastActivity = now;
    if (ev && ev.type === 'notecancel') this.notes = this.notes.filter((n) => n !== ev.note);
    if (this.autoStop && this.notes.length && now - this.lastActivity > this.autoStop) this.stop();
  }

  tick(now) { this.handle(null, now); }

  stop() {
    if (!this.recording) return this.result();
    this.recording = false;
    const r = this.result();
    if (this.onDone) this.onDone(r);
    return r;
  }

  /** [{midi, name, time (s, from first note), duration, technique, midiFloat, cents}] */
  result() {
    const t0 = this.notes.length ? this.notes[0].time : 0;
    return this.notes.map((n) => ({ midi: n.midi, name: n.name, time: +(n.time - t0).toFixed(3),
      duration: n.duration == null ? null : +n.duration.toFixed(3), technique: n.technique,
      midiFloat: n.midiFloat, cents: n.cents, absTime: n.time }));
  }
}
