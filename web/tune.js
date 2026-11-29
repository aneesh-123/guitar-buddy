// Guided recording for tuning the recogniser on a real guitar. Each pluck is counted
// with the detector's onset, and its time is stored with what was asked for, inside the
// WAV (an extra chunk that audio players ignore). Nothing is sent anywhere by the page.
import { NoteDetector, midiToName, midiToFreq } from '../src/index.js';
import { Yin } from '../src/yin.js';
import { encodeWav } from '../src/wav.js';
import { drawFretboard } from './fretboard.js';

const $ = (id) => document.getElementById(id);
const P = (string, fret) => ({ string, fret, midi: [0, 64, 59, 55, 50, 45, 40][string] + fret });
const STEPS = [
  { id: 'both-E', say: 'Low E and high e together', how: 'Both open, struck at the same time.', at: [P(6, 0), P(1, 0)], n: 5 },
  { id: 'only-lowE', say: 'Only the low E', how: '6th string, open. Just that one string.', at: [P(6, 0)], n: 5 },
  { id: 'only-highE', say: 'Only the high e', how: '1st string, open. Just that one string.', at: [P(1, 0)], n: 5 },
  { id: 'both-B', say: 'A string fret 2 + high e, together', how: 'Both at the same time.', at: [P(5, 2), P(1, 0)], n: 4 },
  { id: 'only-B2', say: 'Only A string, fret 2', how: 'Just that one string.', at: [P(5, 2)], n: 3 },
  { id: 'both-DA', say: 'Open D + high e fret 5, together', how: 'Both at the same time.', at: [P(4, 0), P(1, 5)], n: 4 },
  { id: 'only-D', say: 'Only the open D', how: '4th string, open.', at: [P(4, 0)], n: 3 },
  { id: 'only-A4', say: 'Only high e, fret 5', how: '1st string.', at: [P(1, 5)], n: 3 },
  { id: 'single-D4', say: 'B string, fret 3', how: 'Single notes from here on.', at: [P(2, 3)], n: 3 },
  { id: 'single-Fs4', say: 'High e, fret 2', how: '', at: [P(1, 2)], n: 3 },
  { id: 'single-B3', say: 'B string, open', how: '', at: [P(2, 0)], n: 3 },
  { id: 'single-A2', say: 'A string, open', how: '', at: [P(5, 0)], n: 3 },
  { id: 'single-G2', say: 'Low E, fret 3', how: '', at: [P(6, 3)], n: 3 },
  { id: 'single-Fs2', say: 'Low E, fret 2', how: '', at: [P(6, 2)], n: 3 },
  { id: 'soft', say: 'High e fret 2, very softly', how: 'Barely pluck it, as quietly as you might in a song.', at: [P(1, 2)], n: 3 },
  { id: 'pulloff', say: 'High e: fret 5, pull off to fret 2', how: 'Pick fret 5, then pull off. Counts each pick.', at: [P(1, 5), P(1, 2)], n: 3 },
  { id: 'talk', say: "Don't play: just talk for 10 seconds", how: 'Say anything. This teaches it what a voice sounds like.', at: [], seconds: 10 },
];

let ctx = null, det = null, chunks = [], total = 0, sr = 48000;
let k = -1, count = 0, lastOnset = -9, stepStart = 0, marks = [], finished = false;

function show() {
  const s = STEPS[k];
  $('step').textContent = `Step ${k + 1} of ${STEPS.length}`;
  $('say').textContent = s.say;
  $('how').textContent = s.how;
  $('dots').innerHTML = s.seconds ? '' : Array.from({ length: s.n }, (_, i) => `<b class="${i < count ? 'full' : ''}"></b>`).join('');
  const [first, ...rest] = s.at;
  drawFretboard($('board'), { target: first ? { ...first, label: midiToName(first.midi), also: rest.map((p) => ({ ...p, label: midiToName(p.midi) })) } : null });
  $('barFill').style.width = `${(100 * k) / STEPS.length}%`;
}

function next() {
  k++; count = 0; stepStart = det ? det.time : 0;
  if (k >= STEPS.length) return finish();
  show();
  const s = STEPS[k];
  if (s.seconds) {
    marks.push({ step: s.id, t: stepStart, until: stepStart + s.seconds, midis: [] });
    let left = s.seconds;
    $('dots').textContent = `${left} s`;
    const iv = setInterval(() => { left--; $('dots').textContent = `${left} s`; if (left <= 0 || k !== STEPS.indexOf(s)) { clearInterval(iv); if (k === STEPS.indexOf(s)) next(); } }, 1000);
  }
}

// A take only counts if it was really a pluck of the asked-for note: the sound got clearly
// louder, and the asked-for pitch (for a shape, its lowest string) is what rings. Otherwise
// a bump, a voice or a wrong string would be saved as an example of the right thing.
const CHECK_AFTER = 0.2, F = 4096;
let yin = null;
function realTake(t, s) {
  const midi = s.id === 'pulloff' ? s.at[0].midi : Math.min(...s.at.map((p) => p.midi));
  const pre = det.samplesAt(t - 0.01 - F / sr, F), post = det.samplesAt(t + CHECK_AFTER, F);
  if (!pre || !post) return { ok: false, midi };
  const db = (x) => 10 * Math.log10(x.reduce((a, v) => a + v * v, 0) / x.length + 1e-12);
  if (db(post) - db(pre) < 8) return { ok: false, midi, why: 'quiet' };
  yin = yin || new Yin({ sampleRate: sr, frameSize: F, minFreq: 70, maxFreq: 1500 });
  const near = yin.detectNear(post, midiToFreq(midi), 60);
  return { ok: near.aperiodicity < 0.35 && !near.noDip, midi, why: 'pitch' };
}

function onDet(ev) {
  if (ev.type !== 'onset' || finished || k < 0 || k >= STEPS.length) return;
  const s = STEPS[k];
  if (s.seconds || ev.time - lastOnset < 0.6) return; // a pluck rings a while; one count per pluck
  lastOnset = ev.time;
  const t = ev.time;
  // wait until there is enough sound after the pluck to check it
  const wait = setInterval(() => {
    if (det.time < t + CHECK_AFTER + F / sr + 0.01) return;
    clearInterval(wait);
    if (STEPS[k] !== s || finished) return;
    const r = realTake(t, s);
    if (!r.ok) {
      $('how').textContent = r.why === 'quiet' ? 'That one was too quiet to count. Pluck a bit firmer.' : `That didn't sound like ${midiToName(r.midi)}, so it wasn't counted. Try again.`;
      return;
    }
    $('how').textContent = s.how;
    marks.push({ step: s.id, t, midis: s.at.map((p) => p.midi), shape: s.at });
    count++;
    show();
    if (count >= s.n) setTimeout(() => { if (STEPS[k] === s) next(); }, 1200);
  }, 30);
}

$('redo').onclick = () => {
  const s = STEPS[k];
  if (!s) return;
  marks = marks.filter((m) => m.step !== s.id);
  count = 0; stepStart = det.time; show();
};
$('done').onclick = () => finish();

function finish() {
  if (finished) return;
  finished = true;
  $('barFill').style.width = '100%';
  $('say').textContent = 'All done, thank you!';
  $('step').textContent = '';
  $('how').textContent = '';
  $('dots').textContent = '';
  $('redo').hidden = true; $('done').hidden = true;
  const audio = new Float32Array(total);
  let o = 0;
  for (const c of chunks) { audio.set(c, o); o += c.length; }
  const labels = { kind: 'guitar-buddy-tuning', version: document.querySelector('meta[name=version]')?.content || null, sampleRate: sr, steps: STEPS.map(({ id, say, n, seconds }) => ({ id, say, n, seconds })), marks };
  const url = URL.createObjectURL(new Blob([encodeWav(audio, sr, labels)], { type: 'audio/wav' }));
  const name = `guitar-buddy-tuning-${new Date().toISOString().slice(0, 10)}.wav`;
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  $('result').innerHTML = `<div class="panel"><b>Saved ${name}</b> (${(audio.length / sr).toFixed(0)} s, ${marks.filter((m) => !m.until).length} plucks).<br>` +
    `Upload that file in the chat with Claude. If it didn't download, <a href="${url}" download="${name}">click here</a>.</div>`;
}

$('start').onclick = async () => {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
  } catch { $('step').textContent = 'The microphone is blocked. Allow it in the address bar and press Start again.'; return; }
  ctx = new AudioContext({ latencyHint: 'interactive' });
  sr = ctx.sampleRate;
  await ctx.audioWorklet.addModule('mic-worklet.js');
  const node = new AudioWorkletNode(ctx, 'mic-tap');
  ctx.createMediaStreamSource(stream).connect(node);
  det = new NoteDetector({ sampleRate: sr, aboveNoiseDb: 8, onsetRiseDb: 6, onsetRiseWhileRingingDb: 5 });
  det.onEvent = onDet;
  let peak = 0;
  node.port.onmessage = (e) => {
    if (finished) return;
    const x = e.data;
    chunks.push(x); total += x.length;
    for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]));
    det.process(x);
    if (total > sr * 600) finish(); // 10 minutes is plenty
  };
  setInterval(() => { $('meterFill').style.width = Math.min(100, 100 * Math.sqrt(peak)) + '%'; peak *= 0.5; }, 150);
  $('start').hidden = true; $('redo').hidden = false; $('done').hidden = false;
  next();
};

drawFretboard($('board'), {});
