// Compare a played note list against the tab's expected notes.
// Uses an edit-distance alignment so one missed or extra note doesn't make
// everything after it look wrong. Notes are compared by pitch, so the same
// note played on a different string still counts.
import { midiToName } from './notes.js';

const COST = { match: 0, detuned: 0.3, wrong: 1, missed: 1, extra: 1 };

function judge(exp, played, tuning) {
  const off = tuning ? tuning.offsetFor(exp.string) / 100 : 0;
  const pitches = exp.chord || [exp.midi];
  let best = null;
  for (const m of pitches) {
    const d = Math.abs(played.midiFloat - off - m);
    if (!best || d < best.d) best = { d, m };
  }
  const centsOff = Math.round((played.midiFloat - best.m) * 100);
  if (best.d < 0.5) return { type: 'match', centsOff };
  if (best.d < 0.8) return { type: 'detuned', centsOff };
  return { type: 'wrong', centsOff };
}

/**
 * @param {Array} played   notes from NoteDetector / RiffCapture (need midiFloat, time)
 * @param {Array} expected notes from parseTab()
 * @param {object} [o]
 * @param {import('./tuning.js').TuningEstimator} [o.tuning] used for correction, and learns from matches
 * @param {boolean} [o.learn=true]
 * @returns {{pass:boolean, correct:number, total:number, ops:Array, summary:string}}
 */
export function compareToTab(played, expected, { tuning = null, learn = true } = {}) {
  const n = expected.length, m = played.length;
  const D = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  const B = Array.from({ length: n + 1 }, () => new Array(m + 1));
  const J = Array.from({ length: n + 1 }, () => new Array(m + 1));
  for (let i = 1; i <= n; i++) { D[i][0] = i * COST.missed; B[i][0] = 'missed'; }
  for (let j = 1; j <= m; j++) { D[0][j] = j * COST.extra; B[0][j] = 'extra'; }
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const jd = judge(expected[i - 1], played[j - 1], tuning);
      J[i][j] = jd;
      const diag = D[i - 1][j - 1] + COST[jd.type];
      const up = D[i - 1][j] + COST.missed;
      const left = D[i][j - 1] + COST.extra;
      if (diag <= up && diag <= left) { D[i][j] = diag; B[i][j] = 'diag'; }
      else if (up <= left) { D[i][j] = up; B[i][j] = 'missed'; }
      else { D[i][j] = left; B[i][j] = 'extra'; }
    }
  }
  const ops = [];
  let i = n, j = m;
  while (i > 0 || j > 0) {
    const b = B[i][j];
    if (b === 'diag') { ops.push({ ...J[i][j], expected: expected[i - 1], played: played[j - 1] }); i--; j--; }
    else if (b === 'missed') { ops.push({ type: 'missed', expected: expected[i - 1], played: null }); i--; }
    else { ops.push({ type: 'extra', expected: null, played: played[j - 1] }); j--; }
  }
  ops.reverse();

  if (tuning && learn) {
    for (const op of ops) {
      if (op.type === 'match' || op.type === 'detuned') {
        const target = op.expected.chord ? op.expected.chord.reduce((a, b) =>
          Math.abs(op.played.midiFloat - a) < Math.abs(op.played.midiFloat - b) ? a : b) : op.expected.midi;
        tuning.observeOnString(op.expected.string, op.played.midiFloat, target);
      }
    }
  }
  const correct = ops.filter((o) => o.type === 'match' || o.type === 'detuned').length;
  const bad = ops.filter((o) => o.type !== 'match' && o.type !== 'detuned');
  const pass = bad.length === 0 && correct === n;
  const describe = (o) => {
    const e = o.expected, p = o.played;
    if (o.type === 'missed') return `missed note ${e.index + 1} (${e.name}, string ${e.string} fret ${e.fret})`;
    if (o.type === 'extra') return `extra ${midiToName(p.midi)} at ${p.time.toFixed(2)}s`;
    return `note ${e.index + 1}: expected ${e.name}, heard ${midiToName(Math.round(p.midiFloat))}`;
  };
  const summary = pass ? `All ${n} notes matched.` : `${correct}/${n} matched. ` + bad.map(describe).join('; ');
  return { pass, correct, total: n, ops, summary };
}
