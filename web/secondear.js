// A second opinion on two-string shapes and chords, from Spotify's Basic Pitch (a small
// neural network trained on real instruments, run in the browser with TF.js).
//
// YIN and the spectrum check are fast but can be fooled when one string's harmonics land on
// another string's note (low E alone "contains" the high e). Basic Pitch was trained to
// tell those apart. It is too slow to run on every note, so it only checks the moment
// of a pluck on a shape, and only for the notes the tab expects there.
//
// The model is loaded the first time a song with a shape is played (about 2 MB).

const BP_SR = 22050;
const FRAME_SEC = 256 / BP_SR; // one model frame = 11.6 ms
const LOWEST_MIDI = 21;        // frame columns are the 88 piano keys from A0

export const EAR_DEFAULTS = {
  beforeSec: 0.25,   // audio given to the model before the pluck...
  afterSec: 0.4,     // ...and after it
  fromSec: 0.03,     // a note counts if it is active between these times after the pluck
  toSec: 0.35,
  minActive: 0.4,    // model's "this note is sounding" level (0 to 1) needed. On Aneesh's guitar a
                     // string that was played mostly scored 0.55-0.88, one that wasn't 0.08-0.36
};

let loading = null;

/** Load Basic Pitch once. Resolves to the model wrapper, or throws if it can't run here. */
export function loadEar() {
  if (!loading) loading = (async () => {
    const mod = await import('./vendor/basic-pitch/basic-pitch.bundle.js');
    const tf = mod.tf;
    try { await tf.setBackend('webgl'); } catch { await tf.setBackend('cpu'); }
    await tf.ready();
    const bp = new mod.BasicPitch(tf.loadGraphModel(new URL('./vendor/basic-pitch/model.json', import.meta.url).href));
    // warm up (the first run compiles the graph and is slow)
    await bp.evaluateModel(new Float32Array(BP_SR), () => {}, () => {});
    return { bp, tf };
  })();
  loading.catch(() => { loading = null; });
  return loading;
}

async function resample(samples, sr) {
  if (sr === BP_SR) return samples;
  const len = Math.ceil((samples.length * BP_SR) / sr);
  const off = new OfflineAudioContext(1, len, BP_SR);
  const buf = off.createBuffer(1, samples.length, sr);
  buf.copyToChannel(samples, 0);
  const src = off.createBufferSource();
  src.buffer = buf; src.connect(off.destination); src.start();
  return (await off.startRendering()).getChannelData(0);
}

let queue = Promise.resolve();

/**
 * Which of `midis` does Basic Pitch hear starting at the pluck?
 * @param {Float32Array} clip  audio from `beforeSec` before the pluck to `afterSec` after
 * @returns {Promise<Array<{midi, score, present}>>}
 */
export function earCheck(clip, sr, midis, o = {}) {
  const c = { ...EAR_DEFAULTS, ...o };
  const run = async () => {
    const { bp } = await loadEar();
    const x = await resample(clip, sr);
    const frames = [];
    await bp.evaluateModel(x, (f) => { frames.push(...f); }, () => {});
    const a = Math.floor((c.beforeSec + c.fromSec) / FRAME_SEC), b = Math.ceil((c.beforeSec + c.toSec) / FRAME_SEC);
    return midis.map((m) => {
      let score = 0;
      for (let i = a; i <= b && i < frames.length; i++) score = Math.max(score, frames[i][m - LOWEST_MIDI] || 0);
      return { midi: m, score, present: score >= c.minActive };
    });
  };
  const p = queue.then(run, run);
  queue = p.catch(() => {});
  return p;
}
