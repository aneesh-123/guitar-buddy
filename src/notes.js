// Pitch <-> note helpers and guitar fretboard mapping.
export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** Standard tuning, indexed by string number (1 = high e ... 6 = low E). */
export const STANDARD_TUNING = Object.freeze({ 1: 64, 2: 59, 3: 55, 4: 50, 5: 45, 6: 40 });
export const STRING_NAMES = Object.freeze({ 1: 'high e', 2: 'B', 3: 'G', 4: 'D', 5: 'A', 6: 'low E' });

export const freqToMidiFloat = (f) => 69 + 12 * Math.log2(f / 440);
export const midiToFreq = (m) => 440 * Math.pow(2, (m - 69) / 12);
export function midiToName(m) {
  const r = Math.round(m);
  return NOTE_NAMES[((r % 12) + 12) % 12] + (Math.floor(r / 12) - 1);
}
export function nameToMidi(name) {
  const m = /^([A-Ga-g])([#b]?)(-?\d+)$/.exec(name.trim());
  if (!m) throw new Error(`bad note name: ${name}`);
  let pc = NOTE_NAMES.indexOf(m[1].toUpperCase());
  if (m[2] === '#') pc += 1;
  if (m[2] === 'b') pc -= 1;
  return pc + 12 * (parseInt(m[3], 10) + 1);
}

/** All places a pitch can be played: [{string, fret}], low frets first. */
export function fretPositions(midi, tuning = STANDARD_TUNING, maxFret = 22) {
  const out = [];
  for (const s of [6, 5, 4, 3, 2, 1]) {
    const fret = midi - tuning[s];
    if (fret >= 0 && fret <= maxFret) out.push({ string: s, fret });
  }
  return out.sort((a, b) => a.fret - b.fret);
}
