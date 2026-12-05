// Guided lesson: you play the first half while it quietly listens, it picks one thing to
// work on and you loop just that bit, then you play the second half and see how it went.
import { TabFollower, TuningEstimator, parseTab, summariseRun, STRING_NAMES, midiToName as midiName } from '../src/index.js';
import { barNumbers, halfway, pickFocus, cleanAt } from '../src/lesson.js';
import { SONGS } from './songs.js';
import { drawFretboard, likelyPosition } from './fretboard.js';
import { playNotes } from './playback.js';
import { startVoice, SAY } from './voice.js';

const $ = (id) => document.getElementById(id);
const ORD = { 1: '1st', 2: '2nd', 3: '3rd', 4: '4th', 5: '5th', 6: '6th' };
const CLEAN_NEEDED = 2;
const tuning = new TuningEstimator();

let ctx = null, follower = null, listening = false, muted = false;
let song = null, tabText = '', notes = [], bars = [], half = 0;
let phase = 'intro';          // intro | first | drill | second | done
let slice = [];
let skipped = new Set(), slips = new Set(), cleared = new Set();
let run1 = null, run2 = null, focus = null, clean = 0, drillTries = 0;
let played = null, playback = null, playingIdx = -1;
const hitLevels = [];

SONGS.forEach((s, i) => $('song').add(new Option(s.title, i)));
const qs = new URLSearchParams(location.search);
const pick = Math.max(0, SONGS.findIndex((s) => /ode to joy/i.test(s.title)));
$('song').value = qs.has('song') ? +qs.get('song') : pick;

// ---------- drawing ----------
function esc(c) { return c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '&' ? '&amp;' : c; }

function renderTab() {
  const lines = tabText.replace(/\r/g, '').split('\n');
  const marks = new Map();
  notes.forEach((n, i) => n.at.forEach((a) => marks.set(`${a.line}:${a.col}`, { i, len: a.len })));
  const pos = new Map(slice.map((n, k) => [n.index, k]));
  const cur = follower && listening ? follower.index : -1;
  const inFocus = (i) => focus && phase === 'drill' && i >= focus.start && i < focus.end;
  $('tab').innerHTML = lines.map((l, li) => {
    let html = '';
    for (let c = 0; c < l.length; c++) {
      const m = marks.get(`${li}:${c}`);
      if (!m) { html += esc(l[c]); continue; }
      const cls = ['n'];
      const k = pos.get(m.i);
      if (playingIdx >= 0) { if (m.i === playingIdx) cls.push('playing'); else if (k == null) cls.push('dim'); }
      else if (k == null && phase !== 'done' && phase !== 'intro') cls.push(phase === 'second' && cleared.has(m.i) ? (slips.has(m.i) ? 'slip' : 'done') : 'dim');
      else if (k != null && k === cur) cls.push('cur');
      else if (k != null && cur >= 0 && k < cur) cls.push(slips.has(m.i) ? 'slip' : 'done');
      else if (phase === 'done' && cleared.has(m.i)) cls.push(slips.has(m.i) ? 'slip' : 'done');
      if (inFocus(m.i) || (phase === 'second' && focus && focus.again.includes(m.i))) cls.push('focus');
      html += `<span class="${cls.join(' ')}">${esc(l.slice(c, c + m.len))}</span>`;
      c += m.len - 1;
    }
    return html;
  }).join('\n');
}

function drawBoard() {
  const n = playingIdx >= 0 ? notes[playingIdx] : listening && follower && follower.current;
  const also = n && n.shape ? n.shape.slice(1).map((p) => ({ string: p.string, fret: p.fret, label: midiName(p.midi) })) : [];
  drawFretboard($('board'), { target: n ? { string: n.string, fret: n.fret, label: n.shape ? midiName(n.shape[0].midi) : n.name, also } : null, played: playingIdx >= 0 ? null : played });
}

function showNext() {
  drawBoard();
  if (playingIdx >= 0) { $('next').textContent = 'Listen…'; return; }
  const n = listening && follower && follower.current;
  if (!n) { $('next').textContent = ''; return; }
  const one = (s, f) => `${ORD[s]} string (${STRING_NAMES[s]}), ${f === 0 ? 'open' : 'fret ' + f}`;
  const where = n.shape ? n.shape.map((p) => one(p.string, p.fret)).join(' + ') + ' together' : one(n.string, n.fret);
  $('next').textContent = `${where} · ${n.shape ? n.shape.map((p) => midiName(p.midi)).join(' + ') : n.name}`;
}

function redraw() { renderTab(); showNext(); }

function steps() {
  const order = ['first', 'drill', 'second', 'done'];
  const at = order.indexOf(phase);
  document.querySelectorAll('#steps li').forEach((li) => {
    const k = order.indexOf(li.dataset.step);
    li.className = k === at ? 'now' : k < at ? 'did' : '';
  });
}

function coach(mood, title, body, actions = '') {
  $('coach').className = mood || '';
  $('say1').innerHTML = title;
  $('say2').innerHTML = body;
  $('act').innerHTML = actions;
  steps();
}

// ---------- the lesson ----------
function loadSong(i) {
  song = SONGS[i];
  tabText = song.tab;
  notes = parseTab(tabText).notes;
  bars = barNumbers(tabText, notes);
  half = halfway(notes, bars);
  phase = 'intro'; run1 = run2 = focus = null;
  skipped = new Set(); slips = new Set(); cleared = new Set(); played = null;
  slice = notes.slice(0, half);
  if (follower) follower.setExpected(slice);
  listening = !!follower;
  if (follower) beginFirst();
  else coach('', `Let's learn ${song.title.replace(/\s*\(.*\)$/, '')}.`,
    `<p>Play the first half at your own pace. I'll just listen; don't stop if you slip.</p>` +
    `<p>Halfway through I'll point out one thing to work on.</p>`,
    `<button id="go" class="primary big">▶ Start the lesson</button> <span class="muted">(it will ask for the microphone)</span>`);
  redraw();
}

function beginFirst() {
  phase = 'first';
  coach('', `Play the first half, up to bar ${bars[half - 1]}.`,
    `<p class="muted">Start from the first note whenever you're ready. I'm listening.</p>`);
  slice = notes.slice(0, half);
  follower.setExpected(slice);
  redraw();
}

function noteName(i) { return notes[i].name.replace(/-?\d+$/, ''); }

function firstHalfDone() {
  run1 = summariseRun(follower.stats, skipped);
  slice.forEach((n) => cleared.add(n.index));
  focus = pickFocus(run1, notes, bars, half);
  startDrill();
}

function startDrill() {
  phase = 'drill'; clean = 0; drillTries = 0;
  slice = notes.slice(focus.start, focus.end);
  const n = focus.end - focus.start;
  coach('focus', focus.title,
    `<p>${focus.why}</p><p class="tip"><b>Tip:</b> ${focus.tip}</p>` +
    `<p>Let's loop just these ${n} notes (highlighted). <b>${CLEAN_NEEDED} clean in a row</b> and we'll move on. <span class="dots" id="dots"></span></p>`,
    `<button id="hear">▶ Hear it slowly</button> <button id="onwards" class="link">Skip to the second half</button> <span id="drillMsg"></span>`);
  dots();
  listenTo(slice);
}

function dots() { const d = $('dots'); if (d) d.innerHTML = Array.from({ length: CLEAN_NEEDED }, (_, i) => `<b class="${i < clean ? 'full' : ''}"></b>`).join(''); }

function drillRunDone() {
  const r = summariseRun(follower.stats, skipped);
  drillTries++;
  const bad = r.notes.filter((x) => x.wrong.length || x.partials || (x.missed && !x.skipped) || x.pause);
  if (!bad.length) {
    clean++;
    dots();
    if (clean >= CLEAN_NEEDED) { startSecond(); return; }
    $('drillMsg').innerHTML = `<span class="okc">Clean ✓ One more like that.</span>`;
  } else {
    clean = 0; dots();
    const x = bad[0];
    const what = x.partials ? 'A string didn’t ring' : x.wrong.length ? `That was ${midiName(x.wrong[0]).replace(/-?\d+$/, '')}, not ${noteName(x.index)}` : x.pause ? `A pause before the ${noteName(x.index)}` : `Missed the ${noteName(x.index)}`;
    $('drillMsg').innerHTML = `<span class="badc">${what}.</span> No worries, again from the start of the loop.`;
  }
  listenTo(slice);
}

function startSecond() {
  if (playback) playback.stop();
  phase = 'second';
  slips = new Set([...slips].filter((i) => i < half));
  const watch = focus.again.length ? ` The same move comes back in bar ${bars[focus.again[0]]} (highlighted), so watch for it.` : '';
  coach('win', `Nice, that's sorted. Now the second half, from bar ${bars[half]}.`,
    `<p>${drillTries <= CLEAN_NEEDED ? 'Clean on the first go!' : `Got it after ${drillTries} tries.`}${watch}</p>` +
    `<p class="muted">Play it through; I'm listening.</p>`);
  listenTo(notes.slice(half));
}

function secondHalfDone() {
  run2 = summariseRun(follower.stats, skipped);
  slice.forEach((n) => cleared.add(n.index));
  phase = 'done'; listening = false;
  const ft = (r, len) => `${r.firstTry} of ${len} notes first try`;
  const fixed = focus.again.length ? cleanAt(run2, focus.again[0]) : null;
  const total = run1.firstTry + run2.firstTry;
  let headline;
  if (fixed === true) headline = `You fixed it: the ${noteName(focus.index)} in bar ${bars[focus.again[0]]} went clean this time.`;
  else if (fixed === false) headline = `Good run! The ${noteName(focus.index)} in bar ${bars[focus.again[0]]} still caught you; that's the one to keep looping.`;
  else headline = `Whole song done: ${total} of ${notes.length} notes on the first try.`;
  coach(fixed === false ? 'focus' : 'win', headline,
    `<table class="sum"><tr><td>First half</td><td>${ft(run1, half)}</td></tr>` +
    `<tr><td>The loop (bar ${focus.bar})</td><td>${!drillTries ? 'skipped' : drillTries <= CLEAN_NEEDED ? 'clean straight away' : `clean after ${drillTries} tries`}</td></tr>` +
    `<tr><td>Second half</td><td>${ft(run2, notes.length - half)}</td></tr></table>` +
    `<p class="muted">Next time, try it start to finish without the stop in the middle.</p>`,
    `<button id="redo" class="primary">Do the lesson again</button> <a href="play.html">Play the whole song freely</a>`);
  redraw();
}

function listenTo(list) {
  slice = list;
  skipped = new Set(); played = null;
  for (const n of list) slips.delete(n.index);
  follower.setExpected(slice);
  listening = true;
  redraw();
}

function onFollow(ev) {
  if (window.__log) console.log('EV', ev.type, ev.index, ev.expected && ev.expected.name, ev.heardName || '', (ev.time||0).toFixed(2));
  if (ev.type === 'hit') {
    played = { string: ev.expected.string, fret: ev.expected.fret, label: ev.expected.name, state: 'ok', at: performance.now() };
    $('heard').innerHTML = `<span class="okc">✓ ${ev.expected.name}</span>`;
    noteLevel(ev.time);
  } else if (ev.type === 'wrong' || ev.type === 'partial') {
    // passive: mark it, show the dot, but don't lecture mid-song
    slips.add(ev.expected.index);
    if (ev.type === 'wrong') {
      const pos = likelyPosition(ev.heardMidi, ev.expected);
      played = pos ? { ...pos, label: ev.heardName, state: 'bad', at: performance.now() } : null;
    }
    $('heard').innerHTML = phase === 'drill' ? `<span class="badc">That was ${ev.heardName || 'not all strings'}.</span>` : '';
  } else if (ev.type === 'missed') {
    slips.add(ev.expected.index);
  } else if (ev.type === 'done') {
    if (phase === 'first') firstHalfDone();
    else if (phase === 'drill') drillRunDone();
    else if (phase === 'second') secondHalfDone();
    return;
  }
  redraw();
}

// ---------- buttons ----------
document.addEventListener('click', async (e) => {
  const id = e.target.id;
  if (id === 'go') await startMic();
  else if (id === 'hear') hear();
  else if (id === 'onwards') { drillTries = 0; startSecond(); }
  else if (id === 'redo') loadSong(+$('song').value);
});
$('song').onchange = () => { history.replaceState(null, '', `?song=${$('song').value}`); loadSong(+$('song').value); };
$('again').onclick = () => { if (follower && listening) { for (const n of slice) slips.delete(n.index); follower.restart(0); skipped = new Set(); played = null; redraw(); } };
$('skip').onclick = () => {
  if (!follower || !listening || follower.done) return;
  skipped.add(follower.current.index);
  follower.index++; follower.pending = []; follower.hold = null; follower.lastHitT = follower.det.time;
  if (follower.done) { onFollow({ type: 'done' }); return; }
  redraw();
};

async function hear() {
  if (playback) { playback.stop(); return; }
  await audioCtx();
  const list = slice;
  muted = true; // don't let the mic count the speakers as playing
  $('hear').textContent = '■ Stop'; $('hear').classList.add('playing');
  playback = playNotes(ctx, list, {
    secPerNote: 0.8,
    onNote: (i) => { playingIdx = list[i].index; redraw(); },
    onEnd: () => {
      playback = null; playingIdx = -1; muted = false;
      const b = $('hear'); if (b) { b.textContent = '▶ Hear it slowly'; b.classList.remove('playing'); }
      if (follower && listening) follower.restart(0);
      redraw();
    },
  });
}

// ---------- listening ----------
let workletLoaded = null;
async function audioCtx() {
  if (!ctx) ctx = new AudioContext({ latencyHint: 'interactive' });
  if (ctx.state === 'suspended') await ctx.resume();
  if (!workletLoaded) workletLoaded = ctx.audioWorklet.addModule('mic-worklet.js');
  await workletLoaded;
  return ctx;
}

function noteLevel(t) {
  const x = follower.det.samplesAt(t + 0.01, 2048);
  if (!x) return;
  let e = 0; for (const v of x) e += v * v;
  hitLevels.push(10 * Math.log10(e / x.length + 1e-12));
  if (hitLevels.length > 25) hitLevels.shift();
  const sorted = [...hitLevels].sort((a, b) => a - b);
  follower.det.o.aboveNoiseDb = Math.max(6, Math.min(18, sorted[sorted.length >> 1] - follower.det.noiseFloor - 15));
}

function onDetectorEvent(ev) {
  if (ev.type !== 'noteon' || !listening) return;
  const pos = likelyPosition(ev.note.midi, follower.current);
  if (pos && !(played && played.state !== 'live' && performance.now() - played.at < 600)) {
    played = { ...pos, label: ev.note.name, state: 'live', at: performance.now() };
    drawBoard();
  }
}

async function startMic() {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
  } catch { $('say2').innerHTML = '<p class="badc">The microphone is blocked. Allow it in the address bar and press Start again.</p>'; return; }
  await audioCtx();
  const node = new AudioWorkletNode(ctx, 'mic-tap');
  ctx.createMediaStreamSource(stream).connect(node);
  let peak = 0;
  follower = new TabFollower({ sampleRate: ctx.sampleRate, expected: slice, tuning, onEvent: onFollow, detector: { aboveNoiseDb: 10 } });
  follower.det.onEvent = onDetectorEvent;
  node.port.onmessage = (e) => {
    const x = e.data;
    for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]));
    follower.process(muted ? new Float32Array(x.length) : x);
  };
  setInterval(() => { $('meterFill').style.width = Math.min(100, 100 * Math.sqrt(peak)) + '%'; peak *= 0.5; }, 150);
  $('tools').hidden = false;
  listening = true;
  // hands stay on the guitar: say it instead of clicking (starts by itself, nothing to set up)
  startVoice([
    { name: 'stop', re: SAY.stop, press: ['#hear.playing'] },
    { name: 'hear it', re: SAY.hear, press: ['#hear'], hint: 'hear it' },
    { name: 'it missed', re: SAY.missed, press: ['#skip'], hint: 'I played it' },
    { name: 'again', re: SAY.again, press: ['#redo', '#again'], hint: 'again' },
    { name: 'next', re: SAY.next, press: ['#onwards'], hint: 'next' },
  ], { hint: $('voice') });
  beginFirst();
}

loadSong(+$('song').value);
{ const v = document.querySelector('meta[name=version]'); if (v) $('ver').textContent = 'version ' + v.content; }
