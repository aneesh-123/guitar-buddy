// Guided lesson: you play the first half while it quietly listens, it picks one thing to
// work on and you loop just that bit, then you play the second half and see how it went.
import { TabFollower, TuningEstimator, parseTab, summariseRun, STRING_NAMES, midiToName as midiName } from '../src/index.js';
import { barNumbers, halfway, pickFocus, cleanAt, rhythmIssues, moveTip } from '../src/lesson.js';
import { SONGS } from './songs.js';
import { drawFretboard, likelyPosition } from './fretboard.js';
import { playNotes } from './playback.js';
import { startVoice, SAY } from './voice.js';

const $ = (id) => document.getElementById(id);
const ORD = { 1: '1st', 2: '2nd', 3: '3rd', 4: '4th', 5: '5th', 6: '6th' };
const CLEAN_NEEDED = 2;
const tuning = new TuningEstimator();

let ctx = null, follower = null, listening = false, muted = false;
let song = null, tabText = '', notes = [], bars = [], half = 0, beats = null;
let phase = 'intro';          // intro | first | drill | second | carry | learn | done
let slice = [];
let skipped = new Set(), cleared = new Set();
let run1 = null, run2 = null, focus = null, clean = 0, drillTries = 0, stage = 'check', speedMisses = 0;
let good = 0, fullRuns = 0, bumps = new Set(), heardWrong = [], checkedFine = false, back = null;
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
      else if (k == null && phase !== 'done' && phase !== 'intro') cls.push((phase === 'second' || phase === 'carry') && cleared.has(m.i) ? 'done' : 'dim');
      else if (k != null && k === cur) cls.push('cur');
      else if (k != null && cur >= 0 && k < cur) cls.push('done');
      else if (phase === 'done') cls.push('done');
      if (phase === 'learn' && bumps.has(m.i)) cls.push('bump');
      if (inFocus(m.i) || (phase === 'second' && focus && focus.kind !== 'clean' && focus.again.includes(m.i))) cls.push('focus');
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
  const order = ['first', 'drill', 'second', 'learn'];
  const at = phase === 'done' ? 4 : phase === 'carry' ? 2 : order.indexOf(phase);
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
  beats = song.beats && song.beats.length === notes.length ? song.beats : null;
  bars = barNumbers(tabText, notes);
  half = halfway(notes, bars);
  phase = 'intro'; run1 = run2 = focus = null; good = 0; fullRuns = 0; bumps = new Set(); checkedFine = false; back = null; stage = 'check';
  skipped = new Set(); cleared = new Set(); played = null;
  slice = notes.slice(0, half);
  if (follower) follower.setExpected(slice);
  listening = !!follower;
  if (follower) beginFirst();
  else coach('', `Let's learn ${songName()}.`,
    `<p>Play the first half at your own pace. I'll just listen, so don't stop if you slip.</p>` +
    `<p>Then we'll pick one thing to work on together.</p>`,
    `<button id="go" class="primary big">▶ Start the lesson</button> <span class="muted">(it will ask for the microphone)</span>`);
  redraw();
}

const songName = () => song.title.replace(/\s*[(–].*$/, '').trim();
function noteName(i) { return notes[i].name.replace(/-?\d+$/, ''); }
const fingerOf = (n) => ({ 1: 'index', 2: 'middle', 3: 'ring', 4: 'pinky' }[n.fret] || '');

function beginFirst() {
  phase = 'first';
  coach('', `Play the first half, up to bar ${bars[half - 1]}.`,
    `<p class="muted">Start from the first note whenever you're ready. I'm listening.</p>`);
  listenTo(notes.slice(0, half));
}

function firstHalfDone() {
  run1 = summariseRun(follower.stats, skipped, { beats });
  slice.forEach((n) => cleared.add(n.index));
  focus = pickFocus(run1, notes, bars, half, beats);
  if (focus.kind === 'clean') { startSecond(true); return; }
  startCheck();
}

// --- One thing to work on: hear it again first (it may have been the mic), then slow it down and build back up.
// Each loop is "good" with a little leeway: the focus note itself must be right, one other slip is forgiven.
function loopGood(r) {
  const probs = r.notes.filter((x) => x.wrong.length || x.partials || (x.missed && !x.skipped) || x.pause);
  const off = focus.kind === 'rhythm' ? rhythmIssues(r, beats).filter((x) => x.index === focus.index || x.index === focus.index + 1) : [];
  const atFocus = probs.some((x) => x.index === focus.index) || off.length > 0;
  return { ok: !atFocus && probs.length <= 1, atFocus, off, probs };
}

function startCheck() {
  phase = 'drill'; stage = 'check'; clean = 0; drillTries = 0;
  const r = run1.notes.find((x) => x.index === focus.index);
  const once = focus.kind === 'wrong' && r && r.wrong.length + (r.partials || 0) === 1;
  const n = focus.end - focus.start;
  coach('focus', once ? `Quick check on bar ${focus.bar}.` : focus.title,
    once ? `<p>The ${noteName(focus.index)} there sounded a little off to me, but it may just have been my ears.</p>` : `<p>${focus.why}</p>`,
    `<p><b>Play these ${n} notes once more for me</b> (highlighted), your normal way.</p>` +
    `<button id="hear">▶ Hear it</button> <button id="onwards" class="link">Skip, go to the second half</button> <span id="drillMsg"></span>`);
  listenTo(notes.slice(focus.start, focus.end));
}

function startSlow(first) {
  stage = 'slow'; clean = 0;
  const list = notes.slice(focus.start, focus.end);
  const chips = list.map((x) => `<span class="chip${x.index === focus.index ? ' key' : ''}"><b>${noteName(x.index)}</b> ${STRING_NAMES[x.string]} ${x.fret === 0 ? 'open' : 'fret ' + x.fret}${fingerOf(x) ? ` · ${fingerOf(x)}` : ''}${beats ? ` · ${beatsLabel(beats[x.index])}` : ''}</span>`).join('<span class="arrow">→</span>');
  coach('focus', first ? `Yep, that's the spot. Let's take it slowly.` : focus.title,
    `<p class="notes">${chips}</p><p class="tip">${focus.tip}</p>` +
    `<p>Play it <b>slowly</b>, one note at a time, letting each one ring. Speed doesn't matter yet. ${CLEAN_NEEDED} good ones and we'll build it back up. <span class="dots" id="dots"></span></p>`,
    `<button id="hear">▶ Hear it slowly</button> <button id="onwards" class="link">Skip, go to the second half</button> <span id="drillMsg"></span>`);
  dots();
  listenTo(list);
}

function startSpeed() {
  stage = 'speed'; clean = 0;
  coach('focus', `Good. Now a bit closer to your normal speed.`,
    `<p>Same ${focus.end - focus.start} notes, at about the pace you played the first half. One good one and we're done here. <span class="dots" id="dots"></span></p>`,
    `<button id="hear">▶ Hear it</button> <button id="onwards" class="link">Skip, go to the second half</button> <span id="drillMsg"></span>`);
  dots(1);
  listenTo(notes.slice(focus.start, focus.end));
}
const beatsLabel = (b) => ({ 0.5: '½ beat', 1: '1 beat', 1.5: '1½ beats', 2: '2 beats' }[b] || `${b} beats`);

function dots(need = CLEAN_NEEDED) { const d = $('dots'); if (d) d.innerHTML = Array.from({ length: need }, (_, i) => `<b class="${i < clean ? 'full' : ''}"></b>`).join(''); }
function msg(html) { const m = $('drillMsg'); if (m) m.innerHTML = html; }

function drillRunDone() {
  const r = summariseRun(follower.stats, skipped, { beats });
  drillTries++;
  const g = loopGood(r);
  if (stage === 'check') {
    if (g.ok) { checkedFine = true; startSecond(false, `That sounded right to me, so it was probably my ears.`); return; }
    startSlow(true); return;
  }
  if (stage === 'slow') {
    if (g.ok) { clean++; dots(); if (clean >= CLEAN_NEEDED) { startSpeed(); return; } msg(`<span class="okc">That's it.</span> One more like that.`); }
    else msg(gentle(g));
  } else if (stage === 'speed') {
    const quickEnough = !run1.pace || !r.pace || r.pace <= 1.35 * run1.pace;
    if (g.ok && quickEnough) { clean = 1; dots(1); if (back === 'learn') { back = null; startLearn(`Nice, bar ${focus.bar} is sorted. Back to the whole song.`); } else startSecond(false, `Nice, that's sorted.`); return; }
    if (g.ok) msg(`<span class="okc">Clean.</span> A little quicker if you can; no rush though.`);
    else { speedMisses++; msg(gentle(g) + (speedMisses >= 2 ? ' Slowing it back down for a couple.' : '')); if (speedMisses >= 2) { speedMisses = 0; startSlow(false); return; } }
  }
  listenTo(slice);
}

// calm, no red: what to listen for next time
function gentle(g) {
  if (g.off.length) return `Close. Let the ${noteName(focus.index)} ring a little longer this time.`;
  const x = g.probs.find((p) => p.index === focus.index) || g.probs[0];
  return x ? `Almost. Watch the ${noteName(x.index)} (${notes[x.index].fret === 0 ? 'open string' : 'fret ' + notes[x.index].fret}). Take your time.` : 'Once more.';
}

function startSecond(cleanHalf = false, lead = '') {
  if (playback) playback.stop();
  phase = 'second';
  const watch = focus && focus.kind !== 'clean' && !checkedFine && focus.again.length ? ` The same ${focus.kind === 'rhythm' ? 'rhythm' : 'move'} comes back in bar ${bars[focus.again[0]]}, so watch for it.` : '';
  coach('win', cleanHalf ? `That first half sounded good. On to the second half, from bar ${bars[half]}.` : `${lead || 'Nice.'} Now the second half, from bar ${bars[half]}.`,
    `<p>${watch}</p><p class="muted">Play it through; I'm listening.</p>`);
  listenTo(notes.slice(half));
}

function secondHalfDone() {
  run2 = summariseRun(follower.stats, skipped, { beats });
  slice.forEach((n) => cleared.add(n.index));
  const fixed = focus && focus.kind !== 'clean' && focus.again.length ? cleanAt(run2, focus.again[0], focus.kind === 'rhythm' ? beats : null) : null;
  let head = 'That’s the whole song.';
  if (fixed === true && !checkedFine) head = focus.kind === 'rhythm' ? `The rhythm in bar ${bars[focus.again[0]]} was spot on this time.` : `The ${noteName(focus.index)} in bar ${bars[focus.again[0]]} was right this time.`;
  startLearn(head);
}

// --- Learned = 3 good run-throughs in a row, start to finish. A few slips per run are fine.
const LEEWAY = () => Math.max(2, Math.round(notes.length * 0.08));
function startLearn(head) {
  if (playback) playback.stop();
  phase = 'learn'; clean = 0;
  coach('win', head,
    `<p><b>Last step: play it start to finish, 3 good times in a row</b> and we'll call it learned. ` +
    `A slip or two per run is fine. <span class="dots" id="dots"></span></p>`,
    `<button id="hear">▶ Hear the whole song</button> <span id="drillMsg"></span>`);
  dots(3);
  listenTo(notes);
}

function fullRunDone() {
  const r = summariseRun(follower.stats, skipped, { beats });
  fullRuns++;
  const rough = new Set(r.notes.filter((x) => x.wrong.length || x.partials || (x.missed && !x.skipped) || x.pause).map((x) => x.index));
  for (const x of rhythmIssues(r, beats)) rough.add(x.index);
  bumps = rough; // shown softly in the tab until the next run
  if (rough.size <= LEEWAY()) {
    clean++; dots(3);
    if (clean >= 3) { learned(); return; }
    msg(`<span class="okc">Good run ✓</span> ${clean === 1 ? 'Two more.' : 'One more!'}`);
  } else {
    clean = 0; dots(3);
    // one thing at a time: offer the bumpiest bar, don't force it
    const byBar = new Map(); for (const i of rough) byBar.set(bars[i], (byBar.get(bars[i]) || 0) + 1);
    const [bar] = [...byBar.entries()].sort((a, b) => b[1] - a[1])[0];
    msg(`A few bumps that time, mostly around bar ${bar} (underlined). No pressure; go again whenever you're ready, or <button id="loopBar" data-bar="${bar}" class="link">loop bar ${bar}</button>.`);
  }
  listenTo(notes);
}

function learned() {
  phase = 'done'; listening = false;
  try { const L = JSON.parse(localStorage.getItem('gb-learned') || '{}'); L[song.title] = Date.now(); localStorage.setItem('gb-learned', JSON.stringify(L)); } catch { /* private mode */ }
  coach('win', `🎉 ${songName()}: learned!`,
    `<p>Three good run-throughs in a row${fullRuns > 3 ? ` (${fullRuns} runs in all)` : ''}.` + (focus && focus.kind !== 'clean' && !checkedFine ? ` And bar ${focus.bar}, the part we worked on, held up.` : '') + `</p>`,
    `<button id="redo" class="primary">Do the lesson again</button> <a href="play.html">Play freely</a>`);
  redraw();
}

// they asked to loop a bar after a bumpy run
function loopBar(bar) {
  const idx = notes.filter((n) => bars[n.index] === bar).map((n) => n.index);
  const i = idx.find((k) => bumps.has(k)) ?? idx[0];
  focus = { index: i, kind: 'wrong', start: Math.max(0, idx[0] - 1), end: Math.min(notes.length, idx[idx.length - 1] + 1), bar, again: [], title: `Bar ${bar}`, why: '', tip: '' };
  focus.tip = moveTip(notes[i - 1] || null, notes[i], notes);
  phase = 'drill'; back = 'learn';
  startSlow(false);
}

// "steady in the first half" / "off in bar 4" (a long-quick pair counts once)
function rhythmLine(r, which) {
  const off = [...new Set(rhythmIssues(r, beats).map((x) => bars[x.index]))];
  return off.length ? `off in bar${off.length > 1 ? 's' : ''} ${off.join(', ')} in the ${which} half` : `steady in the ${which} half`;
}

function listenTo(list) {
  slice = list;
  skipped = new Set(); played = null; heardWrong = [];
  follower.setExpected(slice);
  listening = true;
  redraw();
}

// "Go with it": if, during the loop, they carry on with the song (or start it from the top),
// follow them instead of insisting on the loop.
function carryingOn(midi) {
  if (phase !== 'drill') return false;
  const N = 4; // four notes in a row that are the song, not the loop
  heardWrong.push(midi); if (heardWrong.length > N) heardWrong.shift();
  if (heardWrong.length < N) return false;
  const loopStart = notes.slice(focus.start, focus.start + N).map((n) => n.midi).join();
  for (const k of [focus.end, 0, half]) {
    if (k + N > notes.length || k === focus.start) continue;
    const seq = notes.slice(k, k + N).map((n) => n.midi);
    if (seq.join() === loopStart) continue;
    if (seq.every((m, j) => m === heardWrong[j])) {
      phase = back === 'learn' ? 'learn' : k >= half ? 'second' : 'carry';
      coach('', `Carrying on? Go for it, I'm following.`, `<p class="muted">We can come back to bar ${focus.bar} any time.</p>`, `<span id="drillMsg"></span>`);
      if (phase === 'learn') dots(3);
      listenTo(notes.slice(k + N));
      return true;
    }
  }
  return false;
}

function onFollow(ev) {
  if (window.__log) console.log('EV', ev.type, ev.index, ev.expected && ev.expected.name, ev.heardName || '', (ev.time||0).toFixed(2));
  if (ev.type === 'hit') {
    played = { string: ev.expected.string, fret: ev.expected.fret, label: ev.expected.name, state: 'ok', at: performance.now() };
    $('heard').innerHTML = `<span class="okc">✓ ${ev.expected.name}</span>`;
    noteLevel(ev.time);
    if (phase === 'learn' && follower.index === 1) { bumps = new Set(); }
  } else if (ev.type === 'wrong' || ev.type === 'partial') {
    // passive and soft: no red marks or text mid-song; the dot on the neck just shows what it heard
    if (ev.type === 'wrong') {
      const pos = likelyPosition(ev.heardMidi, ev.expected);
      played = pos ? { ...pos, label: ev.heardName, state: 'live', at: performance.now() } : null;
    }
    $('heard').innerHTML = '';
  } else if (ev.type === 'done') {
    if (phase === 'first') firstHalfDone();
    else if (phase === 'drill') drillRunDone();
    else if (phase === 'second') secondHalfDone();
    else if (phase === 'carry') { run1 = run1 || summariseRun(follower.stats, skipped, { beats }); startLearn('That’s the whole song.'); }
    else if (phase === 'learn') fullRunDone();
    return;
  }
  redraw();
}

// ---------- buttons ----------
document.addEventListener('click', async (e) => {
  const id = e.target.id;
  if (id === 'go') await startMic();
  else if (id === 'hear') hear();
  else if (id === 'onwards') { drillTries = 0; if (back === 'learn') { back = null; startLearn('Back to the whole song.'); } else startSecond(); }
  else if (id === 'loopBar') loopBar(+e.target.dataset.bar);
  else if (id === 'redo') loadSong(+$('song').value);
});
$('song').onchange = () => { history.replaceState(null, '', `?song=${$('song').value}`); loadSong(+$('song').value); };
$('again').onclick = () => { if (follower && listening) { follower.restart(0); skipped = new Set(); played = null; redraw(); } };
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
    secPerNote: beats ? 0.6 : 0.8,
    beats: beats ? list.map((n) => beats[n.index]) : null,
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
  if (carryingOn(ev.note.midi)) return;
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
    { name: 'practise', re: SAY.practise, press: ['#loopBar'] },
  ], { hint: $('voice') });
  beginFirst();
}

loadSong(+$('song').value);
{ const v = document.querySelector('meta[name=version]'); if (v) $('ver').textContent = 'version ' + v.content; }
