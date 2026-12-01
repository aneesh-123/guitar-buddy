// "Train on my guitar": a hands-on experiment in teaching the recogniser your guitar.
//
// 1. Basic Pitch (Spotify's note model, run in this tab) listens to every take of a tuning
//    recording and scores each note of the session: "how sure am I this note is sounding?"
// 2. Before: the app's current rule, "a note counts if its score is at least 0.4".
// 3. Train: a small model on top of Basic Pitch learns, from some of your takes, when a score
//    is really your note and when it's a ghost (an overtone, a string ringing on, your voice).
//    It is plain JavaScript, small enough to train in a second or two, so you can watch it.
// 4. After: it judges the takes it never saw, side by side with the old rule.
// Nothing leaves the browser.
import { decodeWav } from '../src/wav.js';
import { midiToName } from '../src/notes.js';
import { loadEar } from './secondear.js';

const $ = (id) => document.getElementById(id);
const SR = 22050, FRAME = 256 / SR, LOW = 21;
const PRE = 0.25, POST = 0.75;              // clip around each pluck
const fr = (sec) => Math.round((PRE + sec) / FRAME);
const TECH = /^(pulloff|hammer|slide)/;     // only the first (picked) note is labelled
const OLD_RULE = 0.4;

const FEATURES = [
  ['strength', 'How strongly Basic Pitch hears the note'],
  ['pluck', 'Whether it starts with a pluck'],
  ['rings on', 'Whether it keeps ringing instead of dying away'],
  ['octave below', 'Same note an octave lower is sounding (could be an overtone)'],
  ['fifth below', 'A note 19 steps lower is sounding (its overtone lands here)'],
  ['two octaves below', 'Same note two octaves lower is sounding'],
  ['octave above', 'Same note an octave higher is sounding'],
  ['loudest other', 'Loudest other note at that moment'],
];

let rec = null;        // { name, sr, samples, labels }
let clips = [];        // { label, kind:'take'|'noise', played:Set, ignore:Set, focus:[midis], maps:{note,onset}, empty }
let pitches = [];
let examples = [];     // { clip, midi, x:[...], y:0|1 }
let split = null;      // Set of clip indexes used for training
let seed = 1;
let trained = null;    // { model, mean, std }
let running = false;

// ---------- loading ----------
async function loadRecording(buf, name) {
  const d = decodeWav(new Uint8Array(buf));
  if (!d.labels || d.labels.kind !== 'guitar-buddy-tuning') throw new Error('This WAV has no tuning labels. Use a recording saved by the tuning page.');
  rec = { name, ...d };
  clips = []; examples = []; trained = null; split = null;
  $('results').hidden = true; $('trainPanel').hidden = true;
  const marks = d.labels.marks;
  const OLD = { 'both-E': [40, 64], 'only-lowE': [40, 64], 'only-highE': [40, 64], 'both-B': [47, 64], 'only-B2': [47, 64], 'both-DA': [50, 69], 'only-D': [50, 69], 'only-A4': [50, 69] };
  for (const m of marks) {
    if (m.until) { // talking / quiet room: cut into 1 s pieces, every note is "not played"
      for (let t = m.t; t + 1 <= m.until; t += 1) clips.push({ label: m.step === 'talk' ? 'Talking' : 'Quiet room', step: m.step, t: t + PRE, kind: 'noise', played: new Set(), ignore: new Set(), focus: [] });
      continue;
    }
    if (!m.midis || !m.midis.length) continue;
    const played = TECH.test(m.step) ? [m.midis[0]] : m.midis;
    const focus = m.test || OLD[m.step] || m.midis;
    clips.push({ label: describe(m), step: m.step, t: m.t, kind: 'take', played: new Set(played), ignore: new Set(m.midis.filter((x) => !played.includes(x))), focus });
  }
  pitches = [...new Set(marks.flatMap((m) => [...(m.midis || []), ...(m.test || []), ...(OLD[m.step] || [])]))].sort((a, b) => a - b);
  const noise = clips.filter((c) => c.kind === 'noise').length;
  $('recInfo').textContent = `${name}: ${clips.filter((c) => c.kind === 'take').length} takes, ${noise ? noise + ' seconds of talking/quiet, ' : ''}notes ${pitches.map(midiToName).join(' ')}`;
  await listen();
}

function describe(m) {
  const names = (a) => a.map(midiToName).join(' + ');
  if (m.step.startsWith('only')) return `Only ${names(m.midis)} (of ${names(m.test || m.midis)})`;
  if (m.step.startsWith('both')) return `Both: ${names(m.midis)}`;
  if (m.step.startsWith('chord')) return `${m.step.slice(6)} chord`;
  if (TECH.test(m.step)) return `${m.step[0].toUpperCase() + m.step.slice(1)}: ${names(m.midis)}`;
  if (m.step === 'soft') return `Soft ${names(m.midis)}`;
  return names(m.midis);
}

async function resampleAll(samples, sr) {
  if (sr === SR) return samples;
  const len = Math.ceil((samples.length * SR) / sr);
  const off = new OfflineAudioContext(1, len, SR);
  const b = off.createBuffer(1, samples.length, sr);
  b.copyToChannel(samples, 0);
  const s = off.createBufferSource(); s.buffer = b; s.connect(off.destination); s.start();
  return (await off.startRendering()).getChannelData(0);
}

// ---------- 1. Basic Pitch listens ----------
async function listen() {
  status('Loading Basic Pitch (about 2 MB, first time only)…');
  const { bp, tf } = await loadEar();
  const x = await resampleAll(rec.samples, rec.sampleRate);
  const t0 = performance.now();
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i];
    const a = Math.round((c.t - PRE) * SR), n = Math.round((PRE + POST) * SR);
    const clip = new Float32Array(n);
    if (a >= 0) clip.set(x.subarray(a, Math.min(a + n, x.length)));
    const note = [], onset = [];
    await bp.evaluateModel(clip, (f, o) => { note.push(...f); onset.push(...o); }, () => {});
    c.maps = { note, onset };
    status(`Basic Pitch is listening to take ${i + 1} of ${clips.length}…`);
    await new Promise((r) => setTimeout(r, 0));
  }
  status(`Basic Pitch listened to ${clips.length} clips in ${((performance.now() - t0) / 1000).toFixed(1)} s (${tf.getBackend()}).`);
  buildExamples();
  newSplit();
  $('trainPanel').hidden = false;
}

const maxIn = (c, midi, a, b, map = 'note') => {
  if (midi < LOW || midi >= LOW + 88) return 0;
  const m = c.maps[map]; let v = 0;
  for (let i = fr(a); i <= fr(b) && i < m.length; i++) v = Math.max(v, m[i][midi - LOW]);
  return v;
};
const meanIn = (c, midi, a, b) => {
  const m = c.maps.note; let s = 0, n = 0;
  for (let i = fr(a); i <= fr(b) && i < m.length; i++) { s += m[i][midi - LOW]; n++; }
  return n ? s / n : 0;
};

function features(c, midi) {
  const A = 0.03, B = 0.35;
  const strength = maxIn(c, midi, A, B);
  const pluck = maxIn(c, midi, -0.05, 0.15, 'onset');
  const h1 = meanIn(c, midi, A, 0.19), h2 = meanIn(c, midi, 0.19, B);
  const ringsOn = Math.min(2, h2 / (h1 + 0.05)) / 2;
  let other = 0;
  for (let p = LOW; p < LOW + 88; p++) if (p !== midi) other = Math.max(other, maxIn(c, p, A, B));
  return [strength, pluck, ringsOn, maxIn(c, midi - 12, A, B), maxIn(c, midi - 19, A, B), maxIn(c, midi - 24, A, B), maxIn(c, midi + 12, A, B), other];
}

function buildExamples() {
  examples = [];
  clips.forEach((c, ci) => {
    if (c.kind === 'take') c.empty = Math.max(...[...c.played].map((m) => maxIn(c, m, 0.03, 0.6))) < 0.2;
    if (c.empty) return;
    for (const m of pitches) {
      if (c.ignore.has(m)) continue;
      examples.push({ clip: ci, midi: m, x: features(c, m), y: c.played.has(m) ? 1 : 0 });
    }
  });
  const empty = clips.filter((c) => c.empty).length;
  $('emptyNote').textContent = empty ? `${empty} take${empty > 1 ? 's' : ''} had no guitar in them (nothing was recorded), so they're left out.` : '';
}

// ---------- 2. split ----------
function rng() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }
function newSplit() {
  const frac = +$('frac').value;
  const usable = clips.map((c, i) => i).filter((i) => !clips[i].empty);
  // split each kind of take separately so both halves see every kind
  const groups = {};
  for (const i of usable) (groups[clips[i].step.replace(/-\d+$/, '')] ||= []).push(i);
  split = new Set();
  for (const g of Object.values(groups)) {
    const s = g.slice().sort(() => rng() - 0.5);
    const k = Math.max(1, Math.round(s.length * frac));
    s.slice(0, Math.min(k, s.length - 1 || 1)).forEach((i) => split.add(i));
  }
  trained = null;
  showResults(null);
}

// ---------- 3. the little model ----------
function makeModel(kind, nIn) {
  const H = kind === 'net' ? 8 : 0;
  const r = () => (rng() - 0.5) * 0.6;
  return H ? { H, W1: Array.from({ length: H }, () => Array.from({ length: nIn }, r)), b1: Array(H).fill(0), W2: Array.from({ length: H }, r), b2: 0 }
           : { H: 0, W: Array(nIn).fill(0), b: 0 };
}
const sig = (z) => 1 / (1 + Math.exp(-z));
function forward(M, x) {
  if (!M.H) return { p: sig(M.W.reduce((s, w, i) => s + w * x[i], M.b)) };
  const h = M.W1.map((row, j) => Math.tanh(row.reduce((s, w, i) => s + w * x[i], M.b1[j])));
  return { p: sig(h.reduce((s, v, j) => s + v * M.W2[j], M.b2)), h };
}
function lossOf(M, data, wPos) {
  let L = 0, W = 0;
  for (const e of data) { const p = Math.min(1 - 1e-6, Math.max(1e-6, forward(M, e.z).p)); const w = e.y ? wPos : 1; L -= w * (e.y ? Math.log(p) : Math.log(1 - p)); W += w; }
  return L / W;
}
// one full-batch Adam step
function step(M, data, wPos, opt) {
  const g = M.H ? { W1: M.W1.map((r) => r.map(() => 0)), b1: M.b1.map(() => 0), W2: M.W2.map(() => 0), b2: 0 } : { W: M.W.map(() => 0), b: 0 };
  let Wt = 0;
  for (const e of data) {
    const w = e.y ? wPos : 1; Wt += w;
    const f = forward(M, e.z), d = (f.p - e.y) * w;
    if (!M.H) { e.z.forEach((v, i) => { g.W[i] += d * v; }); g.b += d; continue; }
    for (let j = 0; j < M.H; j++) {
      g.W2[j] += d * f.h[j];
      const dh = d * M.W2[j] * (1 - f.h[j] * f.h[j]);
      e.z.forEach((v, i) => { g.W1[j][i] += dh * v; }); g.b1[j] += dh;
    }
    g.b2 += d;
  }
  opt.t++;
  const lr = 0.05, b1 = 0.9, b2 = 0.999;
  const upd = (obj, key, grad, path) => {
    const k = path; opt.m[k] = b1 * (opt.m[k] || 0) + (1 - b1) * grad; opt.v[k] = b2 * (opt.v[k] || 0) + (1 - b2) * grad * grad;
    const mh = opt.m[k] / (1 - b1 ** opt.t), vh = opt.v[k] / (1 - b2 ** opt.t);
    obj[key] -= (lr * mh) / (Math.sqrt(vh) + 1e-8);
  };
  if (!M.H) { M.W.forEach((_, i) => upd(M.W, i, g.W[i] / Wt, 'w' + i)); upd(M, 'b', g.b / Wt, 'b'); }
  else {
    M.W1.forEach((row, j) => row.forEach((_, i) => upd(row, i, g.W1[j][i] / Wt, `w1_${j}_${i}`)));
    M.b1.forEach((_, j) => upd(M.b1, j, g.b1[j] / Wt, 'b1' + j));
    M.W2.forEach((_, j) => upd(M.W2, j, g.W2[j] / Wt, 'w2' + j)); upd(M, 'b2', g.b2 / Wt, 'b2');
  }
}

async function train() {
  if (running) return;
  running = true; $('trainBtn').disabled = true;
  const tr = examples.filter((e) => split.has(e.clip)), te = examples.filter((e) => !split.has(e.clip));
  const n = FEATURES.length;
  const mean = Array(n).fill(0), std = Array(n).fill(0);
  tr.forEach((e) => e.x.forEach((v, i) => { mean[i] += v / tr.length; }));
  tr.forEach((e) => e.x.forEach((v, i) => { std[i] += (v - mean[i]) ** 2 / tr.length; }));
  std.forEach((v, i) => { std[i] = Math.sqrt(v) || 1; });
  for (const e of examples) e.z = e.x.map((v, i) => (v - mean[i]) / std[i]);
  const M = makeModel($('kind').value, n), wPos = +$('weight').value, steps = +$('steps').value;
  const opt = { t: 0, m: {}, v: {} }, hist = [];
  const perFrame = Math.max(1, Math.round(steps / 120));
  for (let s = 0; s < steps; s += perFrame) {
    for (let k = 0; k < perFrame && s + k < steps; k++) step(M, tr, wPos, opt);
    hist.push([Math.min(s + perFrame, steps), lossOf(M, tr, wPos), lossOf(M, te, wPos)]);
    drawLoss(hist, steps);
    $('stepInfo').textContent = `Step ${Math.min(s + perFrame, steps)} of ${steps}`;
    await new Promise((r) => requestAnimationFrame(r));
  }
  trained = { M, mean, std };
  showResults(trained);
  running = false; $('trainBtn').disabled = false;
}

// ---------- drawing ----------
function drawLoss(hist, steps) {
  const cv = $('loss'), ctx = cv.getContext('2d');
  const W = cv.width = cv.clientWidth * devicePixelRatio, H = cv.height = cv.clientHeight * devicePixelRatio;
  const css = getComputedStyle(document.documentElement);
  ctx.clearRect(0, 0, W, H);
  const top = Math.max(0.8, ...hist.map((h) => Math.max(h[1], h[2])));
  const X = (s) => 8 + ((W - 16) * s) / steps, Y = (v) => H - 8 - ((H - 16) * v) / top;
  ctx.strokeStyle = css.getPropertyValue('--line'); ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(8, H - 8); ctx.lineTo(W - 8, H - 8); ctx.stroke();
  [[1, '--train'], [2, '--test']].forEach(([k, col]) => {
    ctx.strokeStyle = css.getPropertyValue(col); ctx.lineWidth = 2 * devicePixelRatio; ctx.beginPath();
    hist.forEach((h, i) => (i ? ctx.lineTo(X(h[0]), Y(h[k])) : ctx.moveTo(X(h[0]), Y(h[k])))); ctx.stroke();
  });
}

function judgeOld(e) { return e.x[0] >= OLD_RULE; }
function judgeNew(e) { return trained && forward(trained.M, e.x.map((v, i) => (v - trained.mean[i]) / trained.std[i])).p >= 0.5; }

function score(list, judge) {
  let missed = 0, ghosts = 0, pos = 0, neg = 0;
  for (const e of list) { const j = judge(e); if (e.y) { pos++; if (!j) missed++; } else { neg++; if (j) ghosts++; } }
  return { missed, ghosts, pos, neg };
}

function showResults(t) {
  $('results').hidden = false;
  const te = examples.filter((e) => !split.has(e.clip));
  const testClips = [...new Set(te.map((e) => e.clip))];
  const nTrain = new Set(examples.filter((e) => split.has(e.clip)).map((e) => e.clip)).size;
  $('splitInfo').textContent = `Learning from ${nTrain} clips, testing on ${testClips.length} it never sees.`;
  const before = score(te, judgeOld), after = t ? score(te, judgeNew) : null;
  const cell = (b, a) => (a == null ? `<b>${b}</b>` : `<b>${b}</b> → <b class="${a < b ? 'ok' : a > b ? 'bad' : ''}">${a}</b>`);
  $('summary').innerHTML = `
    <div class="stat"><div class="big">${cell(before.missed, after && after.missed)}</div>real notes missed <span class="muted">(of ${before.pos})</span></div>
    <div class="stat"><div class="big">${cell(before.ghosts, after && after.ghosts)}</div>ghost notes let through <span class="muted">(of ${before.neg} checks)</span></div>
    <div class="muted" style="align-self:center">${t ? 'Before (old rule) → after (trained), on clips it never saw.' : 'Old rule only. Press Train to compare.'}</div>`;
  // per-clip table
  const rows = testClips.map((ci) => {
    const c = clips[ci], es = te.filter((e) => e.clip === ci);
    const show = (judge) => {
      const focus = es.filter((e) => c.focus.includes(e.midi)).map((e) => {
        const j = judge(e), ok = j === !!e.y;
        return `<span class="pill ${ok ? 'good' : 'wrong'}">${midiToName(e.midi)} ${j ? 'heard' : 'not heard'}</span>`;
      }).join(' ');
      const g = es.filter((e) => !c.focus.includes(e.midi) && !e.y && judge(e));
      const gh = g.length ? ` <span class="pill wrong" title="${g.map((e) => midiToName(e.midi)).join(', ')}">+${g.length} ghost${g.length > 1 ? 's' : ''}: ${g.map((e) => midiToName(e.midi)).join(' ')}</span>` : '';
      return (focus || (c.kind === 'noise' ? '' : '')) + gh || '<span class="pill good">nothing heard</span>';
    };
    return `<tr><td>${c.label}</td><td>${show(judgeOld)}</td><td>${t ? show(judgeNew) : '<span class="muted">train first</span>'}</td></tr>`;
  });
  $('table').innerHTML = `<tr><th>Clip it never saw</th><th>Old rule (score ≥ ${OLD_RULE})</th><th>Trained</th></tr>${rows.join('')}`;
  // what it learned (simple model only)
  if (t && !t.M.H) {
    const ws = t.M.W.map((w, i) => [FEATURES[i], w]).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
    const mx = Math.max(...ws.map((w) => Math.abs(w[1])));
    $('learned').innerHTML = '<h2>What it learned</h2><p class="muted">Green pushes towards "you played it", red towards "that\'s a ghost". Longer bar = matters more.</p>' +
      ws.map(([[name, help], w]) => `<div class="wrow" title="${help}"><span class="wname">${name}</span><span class="wbar ${w >= 0 ? 'plus' : 'minus'}" style="width:${(70 * Math.abs(w)) / mx}%"></span></div>`).join('');
  } else $('learned').innerHTML = t ? '<p class="muted">The bigger model mixes its clues in ways that are hard to show as bars. Switch to "Simple" to see what it relies on.</p>' : '';
}

function status(s) { $('status').textContent = s; }

// ---------- wiring ----------
$('trainBtn').onclick = () => train().catch((e) => { status('Training failed: ' + e.message); running = false; $('trainBtn').disabled = false; });
$('splitBtn').onclick = () => { seed = (seed * 48271) % 2147483647 || 7; newSplit(); };
$('frac').onchange = () => newSplit();
for (const id of ['steps', 'weight']) $(id).oninput = () => { $(id + 'Val').textContent = $(id).value + (id === 'weight' ? '×' : ''); };
$('file').onchange = async (ev) => {
  const f = ev.target.files[0]; if (!f) return;
  try { await loadRecording(await f.arrayBuffer(), f.name); } catch (e) { status(e.message); }
};
$('sampleBtn').onclick = () => loadSample();
async function loadSample() {
  try {
    status('Loading the sample recording…');
    const r = await fetch(new URL('./data/train-sample.wav', import.meta.url));
    await loadRecording(await r.arrayBuffer(), 'Your tuning takes (29 Nov)');
  } catch (e) { status('Could not load: ' + e.message); }
}
loadSample();
