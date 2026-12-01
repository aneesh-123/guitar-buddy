// Guided recording for tuning the recogniser on a real guitar. Each pluck is counted
// with the detector's onset (and only if it really is the asked-for note), and its time is
// stored with what was asked for, inside the WAV (an extra chunk that audio players ignore,
// read with decodeWav(...).labels). Nothing is sent anywhere by the page.
//
// Label format (reusable as training clips: cut [t - 0.4 s, t + 0.8 s] around each mark):
//   { kind: 'guitar-buddy-tuning', layout: 2, version, sampleRate, steps: [{id, part, say, n, seconds, test}],
//     marks: [{ step, t, midis, shape: [{string, fret, midi}], test }] }   (seconds steps: {step, t, until})
//   midis = what was actually played; test = the full shape being checked (an 'only-…' step
//   plays one string of it), so the label for a clip is "these strings of `test` rang".
import { NoteDetector, midiToName, midiToFreq } from '../src/index.js';
import { Yin } from '../src/yin.js';
import { encodeWav } from '../src/wav.js';
import { chordPresence } from '../src/spectral.js';
import { drawFretboard } from './fretboard.js';

const $ = (id) => document.getElementById(id);
const P = (string, fret) => ({ string, fret, midi: [0, 64, 59, 55, 50, 45, 40][string] + fret });
const NAME = ['', 'high e', 'B', 'G', 'D', 'A', 'low E'];
const ORD = ['', '1st', '2nd', '3rd', '4th', '5th', '6th'];
const steps = [];
const part = (title, list) => list.forEach((x) => steps.push({ part: title, ...x }));
// 1. every open string
part('Open strings', [6, 5, 4, 3, 2, 1].map((st) => ({ id: `open-${st}`, say: `${NAME[st]} string, open`, how: `${ORD[st]} string. Just that one.`, at: [P(st, 0)], n: 3 })));
// 2. up the neck on every string
part('Up the neck', [6, 5, 4, 3, 2, 1].flatMap((st) => [5, 12].map((f) => ({ id: `fret-${st}-${f}`, say: `${NAME[st]} string, fret ${f}`, how: '', at: [P(st, f)], n: 2 }))));
// 3. two-string shapes (the ones in the songs, plus a power chord): both, then each string alone.
//    `test` = the shape being checked, so the one-string takes show what a lone string looks like.
const SHAPES = [
  { id: 'E', at: [P(6, 0), P(1, 0)], name: 'Low E + high e, both open' },
  { id: 'B', at: [P(5, 2), P(1, 0)], name: 'A string fret 2 + high e open' },
  { id: 'DA', at: [P(4, 0), P(1, 5)], name: 'Open D + high e fret 5' },
  { id: 'E5', at: [P(6, 0), P(5, 2)], name: 'Power chord: low E open + A string fret 2' },
];
const where = (p) => `${NAME[p.string]} string${p.fret ? `, fret ${p.fret}` : ', open'}`;
part('Two strings at once', SHAPES.flatMap((sh) => [
  { id: `both-${sh.id}`, say: sh.name, how: 'Both strings, struck together.', at: sh.at, test: sh.at.map((p) => p.midi), n: 4 },
  ...sh.at.map((p, i) => ({ id: `only-${sh.id}-${i}`, say: `Only the ${where(p)}`, how: 'Just that one string, as if you missed the other.', at: [p], test: sh.at.map((q) => q.midi), n: 3 })),
]));
// 4. strummed chords
const CHORDS = [
  ['Em', [P(6, 0), P(5, 2), P(4, 2), P(3, 0), P(2, 0), P(1, 0)]],
  ['G', [P(6, 3), P(5, 2), P(4, 0), P(3, 0), P(2, 0), P(1, 3)]],
  ['C', [P(5, 3), P(4, 2), P(3, 0), P(2, 1), P(1, 0)]],
  ['D', [P(4, 0), P(3, 2), P(2, 3), P(1, 2)]],
  ['Am', [P(5, 0), P(4, 2), P(3, 2), P(2, 1), P(1, 0)]],
];
part('Chords', CHORDS.map(([name, at]) => ({ id: `chord-${name}`, say: `${name} chord, one strum`, how: 'Strum down once and let it ring. Only the strings shown.', at, test: at.map((p) => p.midi), n: 3 })));
// 5. the harder cases
part('Techniques', [
  { id: 'soft', say: 'High e fret 2, very softly', how: 'Barely pluck it, as quietly as you might in a song.', at: [P(1, 2)], n: 3 },
  { id: 'pulloff', say: 'High e: fret 5, pull off to fret 2', how: 'Pick fret 5, then pull off. Counts each pick.', at: [P(1, 5), P(1, 2)], n: 3 },
  { id: 'hammer', say: 'B string: open, hammer on to fret 2', how: 'Pick the open B, then hammer on fret 2. Counts each pick.', at: [P(2, 0), P(2, 2)], n: 3 },
  { id: 'slide', say: 'G string: fret 2, slide up to fret 4', how: 'Pick fret 2, then slide. Counts each pick.', at: [P(3, 2), P(3, 4)], n: 3 },
]);
// 6. sounds that are not guitar
part('Not guitar', [
  { id: 'quiet', say: "Don't play: stay quiet for 5 seconds", how: 'Rest a hand on the strings. This teaches it what your room sounds like.', at: [], seconds: 5 },
  { id: 'talk', say: "Don't play: just talk for 10 seconds", how: 'Say anything. This teaches it what a voice sounds like.', at: [], seconds: 10 },
]);
// Quick (default, ~3 min): just the two-string shapes and the chords, fewer takes each.
// Full (?full=1, ~8 min): everything.
const FULL = new URLSearchParams(location.search).has('full');
const QUICK_TAKES = { 'Two strings at once': (s) => (s.id.startsWith('both') ? 3 : 2), Chords: () => 3 };
const STEPS = FULL ? steps : steps.filter((s) => QUICK_TAKES[s.part]).map((s) => ({ ...s, n: QUICK_TAKES[s.part](s) }));
const PARTS = [...new Set(STEPS.map((s) => s.part))];


let ctx = null, det = null, chunks = [], total = 0, sr = 48000;
let k = -1, count = 0, lastOnset = -9, stepStart = 0, marks = [], finished = false, muteUntil = -1;

function show() {
  const s = STEPS[k];
  $('step').textContent = `Part ${PARTS.indexOf(s.part) + 1} of ${PARTS.length}: ${s.part} · step ${k + 1} of ${STEPS.length}`;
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
  // legato steps: check the picked note; shapes and chords: the lowest string
  const midi = ['pulloff', 'hammer', 'slide'].includes(s.id) ? s.at[0].midi : Math.min(...s.at.map((p) => p.midi));
  const pre = det.samplesAt(t - 0.01 - F / sr, F), post = det.samplesAt(t + CHECK_AFTER, F);
  if (!pre || !post) return { ok: false, midi };
  const db = (x) => 10 * Math.log10(x.reduce((a, v) => a + v * v, 0) / x.length + 1e-12);
  if (db(post) - db(pre) < 8) return { ok: false, midi, why: 'quiet' };
  if (s.at.length > 1 && !['pulloff', 'hammer', 'slide'].includes(s.id)) {
    // Several strings at once: the mix doesn't repeat at the low string's period (A fret 2 +
    // high e only repeats every 3 of them), so a pitch tracker can't check it. Instead the low
    // string's own harmonics must be part of what's new since the pluck. (Whether the other
    // strings rang is what this recording is for, so it isn't checked here.)
    const low = chordPresence(pre, post, sr, s.at.map((p) => p.midi)).find((r) => r.midi === midi);
    return { ok: !!(low && low.present), midi, why: 'pitch' };
  }
  yin = yin || new Yin({ sampleRate: sr, frameSize: F, minFreq: 70, maxFreq: 1500 });
  const f = midiToFreq(midi);
  const near = yin.detectNear(post, f, 60);
  if (!(near.aperiodicity < 0.35 && !near.noDip)) return { ok: false, midi, why: 'pitch' };
  // A higher note also repeats every 2, 3 or 4 of its own periods, so it can pass for a lower
  // one (open high e passed for the A string). If an octave/fifth above fits as well, it was that.
  if (s.at.length === 1) for (const h of [2, 3, 4]) {
    if (f * h > 1500) break;
    const up = yin.detectNear(post, f * h, 60);
    if (!up.noDip && up.aperiodicity < near.aperiodicity + 0.03) return { ok: false, midi, why: 'pitch' };
  }
  return { ok: true, midi };
}

function onDet(ev) {
  if (ev.type !== 'onset' || finished || k < 0 || k >= STEPS.length) return;
  const s = STEPS[k];
  if (s.seconds || ev.time - lastOnset < 0.6) return; // a pluck rings a while; one count per pluck
  if (ev.time < muteUntil) return; // that's the take being played back through the speakers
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
    marks.push({ step: s.id, t, midis: s.at.map((p) => p.midi), shape: s.at, test: s.test || null });
    count++;
    show();
    $('how').innerHTML = `Counted ${count} of ${s.n}. <span class="muted">Mistake? Press <b>Undo last take</b>.</span>`;
    $('undo').disabled = false; $('hear').disabled = false;
    // a moment to undo before moving on (undo also works after, it goes back a step)
    if (count >= s.n) setTimeout(() => { if (STEPS[k] === s && count >= s.n) next(); }, 2000);
  }, 30);
}

$('redo').onclick = () => {
  const s = STEPS[k];
  if (!s) return;
  marks = marks.filter((m) => m.step !== s.id);
  count = 0; stepStart = det.time; show();
};
$('done').onclick = () => finish();

// Undo the last counted take. If it was on an earlier prompt, go back to that prompt.
$('undo').onclick = () => {
  if (finished) return;
  const i = marks.findLastIndex((m) => !m.until);
  if (i < 0) return;
  const m = marks.splice(i, 1)[0];
  const back = STEPS.findIndex((x) => x.id === m.step);
  if (back !== k) {
    // drop timed steps (quiet/talk) that came after it; they are redone on the way forward
    marks = marks.filter((x) => !(x.until && x.t > m.t));
    k = back;
  }
  count = marks.filter((x) => x.step === STEPS[k].id).length;
  stepStart = det.time;
  show();
  $('how').textContent = `Undone. Play it again (${count} of ${STEPS[k].n} counted).`;
  $('undo').disabled = !marks.some((x) => !x.until);
  $('hear').disabled = $('undo').disabled;
};

// Play back the last counted take, to check it was right. The mic ignores plucks meanwhile.
$('hear').onclick = () => {
  const m = marks.findLast((x) => !x.until);
  if (!m || !ctx) return;
  const a = Math.max(0, Math.round((m.t - 0.05) * sr)), b = Math.min(total, a + Math.round(1.6 * sr));
  const clip = new Float32Array(b - a);
  let o = 0;
  for (const c of chunks) { // copy [a, b) out of the recorded chunks
    const s0 = Math.max(a, o), s1 = Math.min(b, o + c.length);
    if (s1 > s0) clip.set(c.subarray(s0 - o, s1 - o), s0 - a);
    o += c.length;
    if (o >= b) break;
  }
  const buf = ctx.createBuffer(1, clip.length, sr);
  buf.copyToChannel(clip, 0);
  const src = ctx.createBufferSource();
  src.buffer = buf; src.connect(ctx.destination); src.start();
  muteUntil = det.time + clip.length / sr + 0.4;
  $('how').textContent = `Playing back your last take (${STEPS.find((x) => x.id === m.step).say}).`;
};
// stuck on a step (it keeps refusing what you play): move on; whatever it did count is kept
$('skipStep').onclick = () => { if (k >= 0 && k < STEPS.length && !finished) next(); };

function finish() {
  if (finished) return;
  finished = true;
  $('barFill').style.width = '100%';
  $('say').textContent = 'All done, thank you!';
  $('step').textContent = '';
  $('how').textContent = '';
  $('dots').textContent = '';
  $('redo').hidden = true; $('done').hidden = true; $('skipStep').hidden = true; $('undo').hidden = true; $('hear').hidden = true;
  const audio = new Float32Array(total);
  let o = 0;
  for (const c of chunks) { audio.set(c, o); o += c.length; }
  const labels = { kind: 'guitar-buddy-tuning', layout: 2, mode: FULL ? 'full' : 'quick', version: document.querySelector('meta[name=version]')?.content || null, sampleRate: sr, steps: STEPS.map(({ id, part, say, n, seconds, test }) => ({ id, part, say, n, seconds, test })), marks };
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
  $('start').hidden = true; $('redo').hidden = false; $('done').hidden = false; $('skipStep').hidden = false; $('undo').hidden = false; $('hear').hidden = false;
  next();
};

drawFretboard($('board'), {});
$('intro').innerHTML = FULL
  ? 'About 8 minutes, in 6 short parts: every string, two-string shapes, a few chords and techniques. It records them and gives you one file to send to Claude. You can stop early and still save what you have. <a href="tune.html">Quick version (3 min)</a>'
  : 'About 3 minutes: a few two-string shapes (both strings, then each one alone) and five chords. It records them and gives you one file to send to Claude. <a href="tune.html?full=1">Full version (8 min)</a>';
