// Basic Pitch test bench: runs Spotify's Basic Pitch (polyphonic, TF.js) and the
// app's YIN NoteDetector on the same audio and shows both side by side.
import { NoteDetector, midiToName, midiToFreq, NOTE_NAMES } from '../src/index.js';
import { encodeWav } from '../src/wav.js';
import { pluck, mixInto } from '../test/synth.js';

const $ = (id) => document.getElementById(id);
const BP_SR = 22050;
const FRAME_SEC = 256 / BP_SR;               // Basic Pitch frame = 11.6 ms
const BP_WINDOW_HOP = 44100 - 256 - 30 * 256; // samples the model advances per 2 s window
const GROUP_SEC = 0.06;

let bp = null, tf = null;
let audio = null;      // { samples: Float32Array, sr, name, expected?: [{t, midi}] }
let model = null;      // { frames, onsets, contours, ms }
let yinNotes = [];
let ctx = null;

const status = (html) => { $('status').innerHTML = html; };

// ---------- model ----------
async function loadModel() {
  if (bp) return;
  status('Loading Basic Pitch model…');
  const mod = await import('./vendor/basic-pitch/basic-pitch.bundle.js');
  tf = mod.tf;
  try { await tf.setBackend('webgl'); } catch { await tf.setBackend('cpu'); }
  await tf.ready();
  bp = new mod.BasicPitch(tf.loadGraphModel(new URL('./vendor/basic-pitch/model.json', import.meta.url).href));
  bp.fns = mod;
}

async function resample(samples, sr, target) {
  if (sr === target) return samples;
  const len = Math.ceil(samples.length * target / sr);
  const off = new OfflineAudioContext(1, len, target);
  const buf = off.createBuffer(1, samples.length, sr);
  buf.copyToChannel(samples, 0);
  const src = off.createBufferSource();
  src.buffer = buf; src.connect(off.destination); src.start();
  return (await off.startRendering()).getChannelData(0);
}

async function runBasicPitch(samples, sr) {
  await loadModel();
  const x = await resample(samples, sr, BP_SR);
  const frames = [], onsets = [], contours = [];
  status('Basic Pitch is listening… 0%');
  const t0 = performance.now();
  await bp.evaluateModel(x, (f, o, c) => { frames.push(...f); onsets.push(...o); contours.push(...c); },
    (p) => status(`Basic Pitch is listening… ${Math.round(p * 100)}%`));
  const ms = performance.now() - t0;
  return { frames, onsets, contours, ms, windows: Math.max(1, Math.ceil(x.length / BP_WINDOW_HOP)), backend: tf.getBackend() };
}

function bpNotes() {
  if (!model) return [];
  const { outputToNotesPoly, addPitchBendsToNoteEvents, noteFramesToTime } = bp.fns;
  const onsetT = +$('onsetT').value, frameT = +$('frameT').value;
  const minLenFrames = Math.max(1, Math.round(+$('minLen').value / 1000 / FRAME_SEC));
  // limit to the guitar's range (drop-D low string to ~22nd fret high e)
  const poly = outputToNotesPoly(model.frames, model.onsets, onsetT, frameT, minLenFrames, true, 1500, 70);
  return noteFramesToTime(addPitchBendsToNoteEvents(model.contours, poly))
    .map((n) => ({ t: n.startTimeSeconds, dur: n.durationSeconds, midi: n.pitchMidi, amp: n.amplitude }))
    .sort((a, b) => a.t - b.t || a.midi - b.midi)
    .filter((n, _, all) => !$('hideOver').checked || !all.some((m) => m.midi === n.midi - 12 &&
      Math.abs(m.t - n.t) <= GROUP_SEC && n.amp < 0.6 * m.amp));
}

// ---------- YIN ----------
function runYin(samples, sr) {
  const notes = [];
  const det = new NoteDetector({ sampleRate: sr, onEvent: (ev) => {
    if (ev.type === 'noteon') notes.push(ev.note);
    else if (ev.type === 'notecancel') { const i = notes.indexOf(ev.note); if (i >= 0) notes.splice(i, 1); }
  } });
  for (let i = 0; i < samples.length; i += 128) det.process(samples.subarray(i, i + 128));
  det.finish();
  return notes.map((n) => ({ t: n.time, dur: n.duration || 0.2, midi: n.midi, technique: n.technique }));
}

// ---------- chords ----------
const CHORDS = [
  ['', [0, 4, 7]], ['m', [0, 3, 7]], ['7', [0, 4, 7, 10]], ['m7', [0, 3, 7, 10]], ['maj7', [0, 4, 7, 11]],
  ['sus4', [0, 5, 7]], ['sus2', [0, 2, 7]], ['5', [0, 7]],
];
function chordName(midis) {
  const pcs = [...new Set(midis.map((m) => ((m % 12) + 12) % 12))];
  if (midis.length < 2) return '';
  if (pcs.length === 1) return `octave ${NOTE_NAMES[pcs[0]]}s`;
  const bass = ((Math.min(...midis) % 12) + 12) % 12;
  let best = null;
  for (const root of pcs) for (const [q, iv] of CHORDS) {
    const tones = iv.map((i) => (root + i) % 12);
    if (!tones.every((t) => pcs.includes(t))) continue;
    const extras = pcs.filter((p) => !tones.includes(p)).length;
    const score = tones.length * 2 - extras * 2.5 + (bass === root ? 0.6 : 0);
    if (!best || score > best.score) best = { score, name: NOTE_NAMES[root] + q, extras };
  }
  if (!best || best.score <= 0) return '–';
  return best.name + (best.extras ? ` (+${best.extras} stray)` : '');
}

function groupByOnset(notes) {
  const groups = [];
  for (const n of notes) {
    const g = groups[groups.length - 1];
    if (g && n.t - g.notes[g.notes.length - 1].t <= 0.045 && n.t - g.t <= 0.12) g.notes.push(n); else groups.push({ t: n.t, notes: [n] });
  }
  for (const g of groups) g.notes.sort((a, b) => a.midi - b.midi);
  return groups;
}

// ---------- render ----------
function css(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }

function render() {
  const notes = bpNotes();
  drawRoll(notes);
  fillTable(notes);
  const stats = [];
  if (audio) stats.push(`${audio.name}: ${(audio.samples.length / audio.sr).toFixed(1)} s of audio`);
  if (model) {
    const len = audio.samples.length / audio.sr;
    const rt = len / (model.ms / 1000);
    stats.push(`Basic Pitch took ${(model.ms / 1000).toFixed(1)} s for it (${rt >= 1 ? rt.toFixed(1) + '× faster' : (1 / rt).toFixed(1) + '× slower'} than real time, using ${model.backend === 'webgl' ? 'the graphics card' : model.backend})`,
      `about ${Math.round(model.ms / model.windows)} ms per 2-second chunk`,
      `heard ${notes.length} notes; YIN heard ${yinNotes.length}`);
  }
  $('stats').textContent = stats.join(' · ');
}

function drawRoll(notes) {
  const cv = $('roll'), g = cv.getContext('2d');
  const W = cv.width;
  g.clearRect(0, 0, W, cv.height);
  const exp = audio && audio.expected || [];
  const all = [...notes, ...yinNotes, ...exp];
  if (!audio) return;
  const dur = Math.max(1, audio.samples.length / audio.sr);
  let lo = all.length ? Math.min(...all.map((n) => n.midi)) - 2 : 38;
  let hi = all.length ? Math.max(...all.map((n) => n.midi)) + 2 : 70;
  if (hi - lo < 14) { const m = (hi + lo) / 2; lo = Math.floor(m - 7); hi = Math.ceil(m + 7); }
  const L = 70, T = 10, B = 34, rowH = 22;
  const H = (cv.height = T + B + rowH * (hi - lo + 1));
  cv.style.height = Math.round(H * (cv.clientWidth || W / 2) / W) + 'px';
  g.clearRect(0, 0, W, H);
  const X = (t) => L + (t / dur) * (W - L - 10);
  const Y = (m) => T + (hi - m) * rowH;
  g.font = `${Math.min(20, Math.max(12, rowH * 0.8))}px system-ui`;
  g.textBaseline = 'middle';
  for (let m = lo; m <= hi; m++) {
    const black = [1, 3, 6, 8, 10].includes(m % 12);
    g.fillStyle = black ? css('--panel') : css('--bg');
    g.fillRect(L, Y(m), W - L, rowH);
    if (rowH >= 12 || m % 12 === 0 || m % 12 === 4) { g.fillStyle = css('--muted'); g.fillText(midiToName(m), 6, Y(m) + rowH / 2); }
  }
  g.strokeStyle = css('--line'); g.fillStyle = css('--muted'); g.lineWidth = 1;
  for (let s = 0; s <= dur; s += dur > 20 ? 5 : 1) {
    g.beginPath(); g.moveTo(X(s), T); g.lineTo(X(s), H - B); g.stroke();
    g.fillText(`${s}s`, X(s) - 8, H - B / 2);
  }
  // expected (dashed outline)
  g.setLineDash([6, 4]); g.strokeStyle = css('--exp'); g.lineWidth = 2;
  for (const n of exp) g.strokeRect(X(n.t), Y(n.midi) + 1, Math.max(6, X(n.t + (n.dur || 0.4)) - X(n.t)), rowH - 2);
  g.setLineDash([]);
  // Basic Pitch: top 60% of the row
  const bpC = css('--bp');
  for (const n of notes) {
    g.globalAlpha = 0.35 + 0.65 * Math.min(1, n.amp * 1.6);
    g.fillStyle = bpC;
    g.fillRect(X(n.t), Y(n.midi) + rowH * 0.12, Math.max(4, X(n.t + n.dur) - X(n.t)), rowH * 0.5);
  }
  g.globalAlpha = 1;
  // YIN: thin bar in the bottom of the row, with a dot at the onset
  g.fillStyle = css('--yin');
  for (const n of yinNotes) {
    const y = Y(n.midi) + rowH * 0.7;
    g.fillRect(X(n.t), y, Math.max(4, X(n.t + n.dur) - X(n.t)), Math.max(3, rowH * 0.18));
    g.beginPath(); g.arc(X(n.t), y + rowH * 0.09, Math.max(3, rowH * 0.2), 0, 7); g.fill();
  }
}

function fillTable(notes) {
  const tbody = $('rows');
  if (!audio) return;
  const exp = audio.expected || [];
  $('expHead').hidden = !exp.length; $('expLegend').hidden = !exp.length;
  // one row per onset group, merging YIN notes and expected notes that start within 90 ms
  const rows = groupByOnset(notes).map((g) => ({ t: g.t, bp: g.notes, yin: [], exp: [] }));
  const attach = (list, key) => {
    for (const n of list) {
      let r = null;
      for (const c of rows) if (Math.abs(c.t - n.t) < 0.09 && (key !== 'exp' || !c.exp.length || Math.abs(c.exp[0].t - n.t) < GROUP_SEC)
        && (key !== 'yin' || !c.yin.length) && (!r || Math.abs(c.t - n.t) < Math.abs(r.t - n.t))) r = c;
      if (!r) { r = { t: n.t, bp: [], yin: [], exp: [] }; rows.push(r); rows.sort((a, b) => a.t - b.t); }
      r[key].push(n);
    }
  };
  attach(yinNotes, 'yin');
  attach(groupByOnset(exp).flatMap((g) => g.notes.map((n) => ({ ...n, t: g.t }))), 'exp');
  if (!rows.length) { tbody.innerHTML = '<tr><td colspan="5" class="muted">Nothing heard. Try lowering the sensitivity sliders, or play louder.</td></tr>'; return; }
  const names = (ns) => ns.map((n) => midiToName(n.midi)).join(' + ');
  tbody.innerHTML = rows.map((r) => {
    const bpSet = r.bp.map((n) => n.midi).sort((a, b) => a - b).join(), expSet = [...new Set(r.exp.map((n) => n.midi))].sort((a, b) => a - b).join();
    const expChord = r.exp.length > 2 ? chordName(r.exp.map((n) => n.midi)) : '';
    const mark = !r.exp.length ? '' : bpSet === expSet ? ' <span class="ok">✓</span>'
      : expChord && chordName(r.bp.map((n) => n.midi)).split(' ')[0] === expChord ? ' <span class="ok">✓ right chord</span> <span class="muted">(not every string)</span>'
      : r.bp.length ? ' <span class="bad">≠</span>' : '';
    const yMark = !r.exp.length || !r.yin.length ? ''
      : !r.exp.some((e) => e.midi === r.yin[0].midi) ? ' <span class="bad">≠</span>'
      : expSet.includes(',') ? ' <span class="muted">(only one of the notes)</span>' : ' <span class="ok">✓</span>';
    return `<tr><td class="t">${r.t.toFixed(2)} s</td>
      <td>${r.bp.length ? names(r.bp) + mark : '<span class="muted">nothing</span>'}</td>
      <td>${chordName(r.bp.map((n) => n.midi))}</td>
      <td>${r.yin.length ? names(r.yin) + yMark : '<span class="muted">nothing</span>'}</td>
      ${exp.length ? `<td>${r.exp.length ? names(r.exp) + (r.exp.length > 1 ? ` <span class="muted">(${chordName(r.exp.map((n) => n.midi))})</span>` : '') : '<span class="muted">–</span>'}</td>` : ''}</tr>`;
  }).join('');
}

// ---------- analyse ----------
async function analyse(a) {
  audio = a; model = null; yinNotes = [];
  $('play').disabled = false; $('save').disabled = false;
  yinNotes = runYin(a.samples, a.sr);
  render();
  try {
    model = await runBasicPitch(a.samples, a.sr);
    status(`Done. Drag the sliders to see how sensitivity changes what Basic Pitch reports.`);
  } catch (e) {
    console.error(e);
    status(`<span class="bad">Basic Pitch failed: ${e.message}</span>`);
  }
  render();
}

// ---------- recording ----------
let rec = null;
$('rec').onclick = async () => {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
  } catch (e) { status(`<span class="bad">Mic blocked: ${e.message}</span>`); return; }
  ctx = ctx || new AudioContext({ latencyHint: 'interactive' });
  await ctx.resume();
  await ctx.audioWorklet.addModule('mic-worklet.js').catch(() => {});
  const node = new AudioWorkletNode(ctx, 'mic-tap');
  const src = ctx.createMediaStreamSource(stream);
  src.connect(node);
  const chunks = []; let n = 0, peak = 0;
  node.port.onmessage = (e) => { chunks.push(e.data); n += e.data.length; for (const v of e.data) peak = Math.max(peak, Math.abs(v)); };
  const t0 = performance.now();
  const tick = setInterval(() => {
    const s = (performance.now() - t0) / 1000;
    status(`Recording… ${s.toFixed(0)} s · level ${'▮'.repeat(Math.round(Math.min(1, Math.sqrt(peak)) * 12)).padEnd(12, '▯')}`);
    peak *= 0.5;
    if (s > 90) $('stop').click();
  }, 150);
  rec = { stream, node, src, chunks, get n() { return n; }, tick };
  $('rec').disabled = true; $('stop').disabled = false;
};
$('stop').onclick = () => {
  if (!rec) return;
  clearInterval(rec.tick);
  rec.src.disconnect(); rec.node.disconnect(); rec.stream.getTracks().forEach((t) => t.stop());
  const samples = new Float32Array(rec.n); let o = 0;
  for (const c of rec.chunks) { samples.set(c, o); o += c.length; }
  rec = null;
  $('rec').disabled = false; $('stop').disabled = true;
  analyse({ samples, sr: ctx.sampleRate, name: 'Your recording' });
};

$('fileBtn').onclick = () => $('file').click();
$('file').onchange = async () => {
  const f = $('file').files[0]; if (!f) return;
  ctx = ctx || new AudioContext();
  status('Decoding file…');
  try {
    const buf = await ctx.decodeAudioData(await f.arrayBuffer());
    const mono = new Float32Array(buf.length);
    for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) mono[i] += d[i] / buf.numberOfChannels; }
    analyse({ samples: mono, sr: buf.sampleRate, name: f.name });
  } catch (e) { status(`<span class="bad">Couldn't read that file: ${e.message}</span>`); }
  $('file').value = '';
};

$('play').onclick = async () => {
  if (!audio) return;
  ctx = ctx || new AudioContext(); await ctx.resume();
  const b = ctx.createBuffer(1, audio.samples.length, audio.sr);
  b.copyToChannel(audio.samples, 0);
  const s = ctx.createBufferSource(); s.buffer = b; s.connect(ctx.destination); s.start();
};
$('save').onclick = () => {
  if (!audio) return;
  const url = URL.createObjectURL(new Blob([encodeWav(audio.samples, audio.sr)], { type: 'audio/wav' }));
  const a = document.createElement('a'); a.href = url; a.download = 'guitar-take.wav'; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
};

// ---------- built-in samples ----------
const SAMPLES = {
  single: [[0.3, [40]], [1.5, [55]], [2.7, [76]]],
  double: [[0.3, [40, 64]], [1.6, [64]], [2.9, [40, 64]], [4.2, [64]]],
  chords: [[0.3, [43, 47, 50, 55, 59, 67]], [1.8, [48, 52, 55, 60, 64]], [3.3, [50, 57, 62, 66]], [4.8, [40, 47, 52, 55, 59, 64]]],
  run: [55, 57, 59, 60, 62, 64, 66, 67, 66, 64, 62, 60, 59, 57, 55].map((m, i) => [0.3 + i * 0.125, [m]]),
};
const SAMPLE_NAMES = { single: 'Sample: single notes', double: 'Sample: double-stop', chords: 'Sample: G C D Em', run: 'Sample: fast run' };
function makeSample(key) {
  const sr = 44100, ev = SAMPLES[key];
  const end = ev[ev.length - 1][0] + 1.6;
  const out = new Float32Array(Math.round(end * sr));
  const expected = [];
  let seed = 3;
  for (const [t, midis] of ev) {
    const gap = midis.length > 2 ? 0.012 : 0; // a downstroke strum reaches each string ~12 ms later
    const next = ev.find((e) => e[0] > t);
    const dur = Math.min(1.5, (next ? next[0] : end) - t);
    midis.forEach((m, i) => {
      const amp = (midis.length > 2 ? 0.14 : 0.3) * (0.85 + 0.3 * ((seed * 7) % 10) / 10);
      mixInto(out, pluck(midiToFreq(m), { sr, dur, amp, seed: seed++, release: 0.03 }), Math.round((t + i * gap) * sr));
      expected.push({ t: t + i * gap, dur, midi: m });
    });
  }
  return { samples: out, sr, name: SAMPLE_NAMES[key], expected };
}
$('sample').onchange = () => { const k = $('sample').value; if (k) analyse(makeSample(k)); $('sample').value = ''; };

$('hideOver').onchange = () => { if (model) render(); };
for (const [id, fmt] of [['onsetT', (v) => (+v).toFixed(2)], ['frameT', (v) => (+v).toFixed(2)], ['minLen', (v) => `${v} ms`]]) {
  $(id).oninput = () => { $(id + 'V').textContent = fmt($(id).value); if (model) render(); };
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', render);

// test hook
window.__bp = { analyse, makeSample, get notes() { return bpNotes(); }, get yin() { return yinNotes; }, get model() { return model; } };
