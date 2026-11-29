import { TabFollower, TuningEstimator, parseTab, SectionPlan, STRING_NAMES } from '../src/index.js';
import { playNotes } from './playback.js';
import { VideoPanel } from './video.js';
import { encodeWav } from '../src/wav.js';
import { SONGS } from './songs.js';
import { drawFretboard, likelyPosition, describeMiss } from './fretboard.js';

const $ = (id) => document.getElementById(id);
const ORD = { 1: '1st', 2: '2nd', 3: '3rd', 4: '4th', 5: '5th', 6: '6th' };
const tuning = new TuningEstimator();
let ctx = null, sampleRate = 48000, follower = null, tabText = '', notes = [], startT = null;
let rec = null, recPos = 0;
const wrongAt = new Map(); // note index -> wrong count
const skipped = new Set();
let played = null;          // last thing drawn as "you played" on the fretboard
let mode = 'sections';      // 'sections' (learn phrase by phrase) or 'song' (whole tab)
let plan = null;            // SectionPlan in sections mode
let slice = [];             // the notes being followed right now (whole song, or the current step)
let playback = null, playingIdx = -1, muted = false;
let selection = null;       // {a, b} selected notes in the tab (for the video)
let vidPos = -1, videoPlaying = false;
let lastWrongNote = null;   // detector note already shown as a wrong attempt

SONGS.forEach((s, i) => $('song').add(new Option(`${s.title} (${s.level})`, i)));

function esc(c) { return c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '&' ? '&amp;' : c; }

function renderTab() {
  const lines = tabText.replace(/\r/g, '').split('\n');
  const marks = new Map(); // "line:col" -> {i, len}
  notes.forEach((n, i) => n.at.forEach((a) => marks.set(`${a.line}:${a.col}`, { i, len: a.len })));
  const pos = new Map(slice.map((n, k) => [n.index, k]));
  const cur = follower ? follower.index : 0;
  $('tab').innerHTML = lines.map((l, li) => {
    let html = '';
    for (let c = 0; c < l.length; c++) {
      const m = marks.get(`${li}:${c}`);
      if (!m) { html += esc(l[c]); continue; }
      const cls = ['n'];
      const k = pos.get(m.i);
      if (k == null) cls.push('dim');
      else if (playingIdx >= 0) { if (m.i === playingIdx) cls.push('playing'); }
      else {
        if (k < cur) cls.push('done');
        if (k === cur) cls.push('cur');
      }
      if (wrongAt.get(m.i) || skipped.has(m.i)) cls.push('trouble');
      if (selection && m.i >= selection.a && m.i <= selection.b) cls.push('sel');
      if (m.i === vidPos) cls.push('vidpos');
      html += `<span data-i="${m.i}" class="${cls.join(' ')}">${esc(l.slice(c, c + m.len))}</span>`;
      c += m.len - 1;
    }
    return html;
  }).join('\n');
}

function drawBoard() {
  const n = playingIdx >= 0 ? notes[playingIdx] : follower && follower.current;
  if (playingIdx >= 0) { drawFretboard($('board'), { target: { string: n.string, fret: n.fret, label: n.name }, played: null }); return; }
  drawFretboard($('board'), { target: n ? { string: n.string, fret: n.fret, label: n.name } : null, played });
}

function showNext() {
  drawBoard();
  const n = follower && follower.current;
  if (playingIdx >= 0) { $('next').textContent = 'Listen…'; return; }
  if (!n) { $('next').textContent = notes.length ? 'Done!' : '–'; return; }
  const where = (s, f) => `${ORD[s]} string (${STRING_NAMES[s]}), ${f === 0 ? 'open' : 'fret ' + f}`;
  const count = mode === 'sections' ? `${follower.index + 1}/${slice.length}` : `${n.index + 1}/${notes.length}`;
  $('next').textContent = `${count}: ${where(n.string, n.fret)} · ${n.name}` +
    (n.technique === 'legato' ? ' · hammer-on/pull-off, no pick' : '');
}

function loadTab(text) {
  const r = parseTab(text);
  if (!r.notes.length) { $('heard').textContent = r.warnings.join(' '); return; }
  tabText = text; notes = r.notes;
  selection = null; vidPos = -1;
  video.setTab(tabText, notes);
  newRun();
}

function newRun() {
  wrongAt.clear(); skipped.clear(); startT = null;
  stopPlayback();
  plan = mode === 'sections' ? new SectionPlan(notes, tabText) : null;
  slice = plan ? plan.slice() : notes;
  $('sections').hidden = !plan;
  follower = new TabFollower({ sampleRate, expected: slice, tuning, onEvent, detector: { aboveNoiseDb: +$('gate').value } });
  follower.det.onEvent = onDetectorEvent; // every note it hears, for the live view
  played = null;
  $('summary').textContent = ''; $('heard').textContent = ''; $('now').textContent = '';
  renderTab(); showNext(); renderSteps();
  if (plan) stepIntro();
}

// ---- learn in sections ----

function stepIntro() {
  const st = plan.step;
  const isChain = st.from !== st.to;
  $('stepMsg').innerHTML = isChain
    ? `Now put them together: play ${st.label.toLowerCase()} in one go.`
    : (st.index === 0 ? 'Press ▶ Hear it to hear how it goes, then play it. It loops back to the start each time.' : `New phrase. Have a listen first if you like.`);
}

function renderSteps() {
  if (!plan) return;
  const st = plan.step;
  const n = st.end - st.start;
  $('stepTitle').textContent = `${st.label} · notes ${st.start + 1}-${st.end} of ${notes.length}`;
  const dots = Array.from({ length: plan.o.goodRunsNeeded }, (_, i) => `<b class="${i < st.goodRuns ? 'full' : ''}"></b>`).join('');
  const slips = plan.slipsAllowed(st);
  $('stepHow').innerHTML = `<span class="dots">${dots}</span> Play it through well ${plan.o.goodRunsNeeded} times to move on ` +
    `(${slips} slip${slips > 1 ? 's' : ''} allowed, ${n} notes).`;
  $('steps').innerHTML = 'Steps: ' + plan.steps.map((s) =>
    `<button data-step="${s.index}" class="${[s.passed ? 'passed' : '', s === st ? 'on' : ''].join(' ')}" title="${s.label}">${s.passed ? '✓' : ''}${s.short}</button>`).join('');
}

function startStep(sameStep) {
  wrongAt.clear(); skipped.clear();
  if (sameStep) follower.restart(0);
  else { slice = plan.slice(); follower.setExpected(slice); stepIntro(); }
  played = null;
  renderTab(); showNext(); renderSteps();
}

function runDone(forceGood = false) {
  const st = plan.step;
  const skippedPos = slice.map((n, k) => (skipped.has(n.index) ? k : -1)).filter((k) => k >= 0);
  const r = plan.recordRun(follower.stats, skippedPos, { forceGood });
  const slipList = r.slipNotes.map((i) => `${i + 1} (${notes[i].name})`).join(', ');
  if (r.finished) {
    const h = plan.hardest().filter((x) => x.bad > 0).slice(0, 2);
    $('stepMsg').innerHTML = `<b class="okc">You've learned the whole song! 🎉</b>` +
      (h.length ? ` The phrase${h.length > 1 ? 's' : ''} that took longest: ${h.map((x) => `phrase ${x.phrase + 1} (${x.runs} tries)`).join(', ')}.` : '') +
      ' Keep playing it, or pick any step below to practise again.';
    startStep(true);
    return;
  }
  if (r.advanced) {
    const next = plan.step;
    startStep(false);
    $('stepMsg').innerHTML = `<b class="okc">Got ${st.label.toLowerCase()}! ✓</b> ` +
      (next.from !== next.to ? `Now put them together: ${next.label.toLowerCase()}.` : `Next up: ${next.label.toLowerCase()}. Have a listen first if you like.`);
    return;
  }
  startStep(true);
  const left = plan.o.goodRunsNeeded - r.goodRuns;
  $('stepMsg').innerHTML = r.good
    ? `<span class="okc">${forceGood ? 'Counted ✓' : r.slips ? `Good enough ✓ (one slip on note ${slipList})` : 'Clean run ✓'}</span> ${left} more to go. From the top!`
    : `<span class="badc">${r.slips} slips (notes ${slipList}).</span> Again from the top. Slow down on those notes; speed comes later.`;
}

function stopPlayback() {
  if (playback) playback.stop();
  playback = null;
}

$('hear').onclick = async () => {
  if (playback) { stopPlayback(); return; }
  if (!ctx) ctx = new AudioContext({ latencyHint: 'interactive' });
  if (ctx.state === 'suspended') await ctx.resume();
  const list = slice;
  muted = true; // the mic would hear the speakers; don't let it count the playback as playing
  $('hear').textContent = '■ Stop';
  playback = playNotes(ctx, list, {
    secPerNote: +$('speed').value,
    onNote: (i) => { playingIdx = list[i].index; renderTab(); showNext(); drawBoard(); },
    onEnd: () => {
      playback = null; playingIdx = -1; muted = false;
      $('hear').textContent = '▶ Hear it';
      wrongAt.clear(); skipped.clear();
      if (follower) follower.restart(0);
      played = null;
      renderTab(); showNext();
    },
  });
};
$('countIt').onclick = () => { if (plan && follower) runDone(true); };
$('nextStep').onclick = () => {
  if (!plan) return;
  plan.goTo((plan.stepIndex + 1) % plan.steps.length);
  startStep(false);
};
$('steps').onclick = (e) => {
  const b = e.target.closest('button[data-step]');
  if (!b || !plan) return;
  plan.goTo(+b.dataset.step);
  startStep(false);
};
$('mode').onchange = () => { mode = $('mode').value; newRun(); };

// one AudioContext for the mic, ▶ Hear it and auto-linking
let workletLoaded = null;
async function audioCtx() {
  if (!ctx) ctx = new AudioContext({ latencyHint: 'interactive' });
  if (ctx.state === 'suspended') await ctx.resume();
  if (!workletLoaded) workletLoaded = ctx.audioWorklet.addModule('mic-worklet.js');
  await workletLoaded;
  return ctx;
}

// ---- video lesson ----
const video = new VideoPanel({
  getSelection: () => selection,
  getAudio: audioCtx,
  onPlaying: (p) => { videoPlaying = p; $('now').textContent = p ? 'Video playing: not listening to the mic right now.' : ''; if (!p && follower) follower.restart(follower.index); },
  onPosition: (i) => { vidPos = i; renderTab(); },
  onChange: () => renderTab(),
});

// select notes in the tab: click one, drag across several, or shift-click to extend
let dragFrom = null;
$('tab').addEventListener('mousedown', (e) => {
  const sp = e.target.closest('span[data-i]');
  if (!sp) return;
  const i = +sp.dataset.i;
  if (e.shiftKey && selection) selection = { a: Math.min(selection.a, i), b: Math.max(selection.b, i) };
  else { selection = { a: i, b: i }; dragFrom = i; }
  renderTab();
});
$('tab').addEventListener('mouseover', (e) => {
  if (dragFrom == null) return;
  const sp = e.target.closest('span[data-i]');
  if (!sp) return;
  const i = +sp.dataset.i;
  selection = { a: Math.min(dragFrom, i), b: Math.max(dragFrom, i) };
  renderTab();
});
document.addEventListener('mouseup', () => {
  if (dragFrom == null && !selection) return;
  const wasDrag = dragFrom != null;
  dragFrom = null;
  if (wasDrag && selection && video.sync && video.sync.size >= 2) video.playNotes(selection.a, selection.b);
});
$('watchStep').onclick = () => {
  if (!plan) return;
  const st = plan.step;
  selection = { a: st.start, b: st.end - 1 };
  renderTab();
  if (!video.playNotes(selection.a, selection.b)) $('stepMsg').textContent = 'Load a video and link it to the tab first (see Video lesson below the tab).';
};

// Live: whatever the general detector names, shown grey until it's judged right or wrong.
function onDetectorEvent(ev) {
  const target = follower && follower.current;
  if (ev.type === 'noteon') {
    const pos = likelyPosition(ev.note.midi, target);
    $('now').textContent = `Hearing: ${ev.note.name}` + (pos ? ` (string ${pos.string}, ${pos.fret === 0 ? 'open' : 'fret ' + pos.fret})` : '');
    if (pos && !(played && played.state !== 'live' && performance.now() - played.at < 600)) {
      played = { ...pos, label: ev.note.name, state: 'live', at: performance.now() };
      drawBoard();
    }
  } else if (ev.type === 'notecancel') {
    if (played && played.state === 'live') { played = null; drawBoard(); }
    $('now').textContent = '';
  }
}

function onEvent(ev) {
  if (ev.type === 'hit') {
    if (startT == null) startT = ev.time;
    $('heard').innerHTML = `<span class="okc">✓ ${ev.expected.name}</span>`;
    played = { string: ev.expected.string, fret: ev.expected.fret, label: ev.expected.name, state: 'ok', at: performance.now() };
  } else if (ev.type === 'wrong') {
    wrongAt.set(ev.expected.index, (wrongAt.get(ev.expected.index) || 0) + 1);
    const pos = likelyPosition(ev.heardMidi, ev.expected);
    played = pos ? { ...pos, label: ev.heardName, state: 'bad', at: performance.now() } : null;
    $('heard').innerHTML = `<span class="badc">You played ${ev.heardName}, the tab wants ${ev.expected.name}.</span> ` +
      (pos ? describeMiss(pos, ev.expected) : '');
  } else if (ev.type === 'missed') {
    wrongAt.set(ev.expected.index, (wrongAt.get(ev.expected.index) || 0) + 1);
    $('heard').innerHTML = `<span class="badc">looks like you moved on past ${ev.expected.name}</span>`;
  } else if (ev.type === 'done') {
    if (plan) { runDone(); return; }
    summary(ev.stats);
  }
  renderTab(); showNext();
}

function summary(stats) {
  const first = stats.filter((s) => s.tries === 1 && !s.missed && !skipped.has(s.index)).length;
  const trouble = stats.filter((s) => s.tries > 1 || s.missed || skipped.has(s.index));
  const secs = startT != null ? follower.det.time - startT : 0;
  const t = tuning.snapshot();
  $('summary').innerHTML = `<b>Finished.</b> ${first}/${stats.length} notes on the first try` +
    (skipped.size ? `, ${skipped.size} skipped because it missed them` : '') + `, ${secs.toFixed(0)} s.` +
    (trouble.length ? `<br>Trouble spots: ` + trouble.map((s) => `note ${s.index + 1} (${s.name}, string ${s.string} fret ${s.fret}` +
      (s.wrong.length ? `, heard ${[...new Set(s.wrong)].length} other note(s)` : '') + (s.missed ? ', not caught' : '') + (skipped.has(s.index) ? ', skipped' : '') + ')').join('; ') : '') +
    (t.flags.length ? `<br>${t.flags.map((f) => f.message).join(' ')}` : '');
}

$('song').onchange = () => loadTab(SONGS[+$('song').value].tab);
$('loadOwn').onclick = () => loadTab($('own').value);
$('restart').onclick = () => newRun();
$('skip').onclick = () => {
  if (!follower || follower.done) return;
  skipped.add(follower.current.index);
  follower.stats[follower.index].tries++;
  const at = follower.index + 1;
  follower.index = at; follower.pending = []; follower.lastHitT = follower.det.time;
  if (follower.done) { if (plan) { runDone(); return; } summary(follower.stats); }
  renderTab(); showNext();
};
const gateLabel = () => { $('gateVal').textContent = `${$('gate').value} dB above background`; };
$('gate').oninput = gateLabel;
$('gate').onchange = () => { if (follower) follower.det.o.aboveNoiseDb = +$('gate').value; };
gateLabel();

$('start').onclick = async () => {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
  } catch (e) { $('heard').textContent = 'Mic blocked: ' + e.message; return; }
  await audioCtx();
  sampleRate = ctx.sampleRate;
  const node = new AudioWorkletNode(ctx, 'mic-tap');
  ctx.createMediaStreamSource(stream).connect(node);
  rec = new Float32Array(sampleRate * 120); recPos = 0;
  let peak = 0;
  node.port.onmessage = (e) => {
    const x = e.data;
    for (let i = 0; i < x.length; i++) { rec[recPos++ % rec.length] = x[i]; peak = Math.max(peak, Math.abs(x[i])); }
    if (follower) follower.process(muted || videoPlaying ? new Float32Array(x.length) : x); // keeps listening after the end, for the live view
  };
  setInterval(() => {
    $('meterFill').style.width = Math.min(100, 100 * Math.sqrt(peak)) + '%'; peak *= 0.5;
    if (follower) $('level').textContent = `background noise: ${follower.det.noiseFloor.toFixed(0)} dB`;
  }, 200);
  $('start').disabled = true; $('countIt').disabled = false; $('restart').disabled = false; $('skip').disabled = false; $('save').disabled = false;
  newRun(); // rebuild with the real sample rate
};

$('save').onclick = () => {
  const n = Math.min(recPos, rec.length), out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = rec[(recPos - n + i) % rec.length];
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([encodeWav(out, sampleRate)], { type: 'audio/wav' }));
  a.download = `follow-take-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.wav`;
  a.click();
};

loadTab(SONGS[0].tab);
