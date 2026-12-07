// Practice assistant page: it follows you through the song, keeps score per part, and zooms in
// on a part when you ask (by voice) or when it notices one keeps tripping you up. It never
// talks over your playing: it only puts a short note or question on screen.
import { TabFollower, TuningEstimator } from '../src/index.js';
import { buildSong, buildPart, sectionAt, partRange, barRange, parseCommand, slipsIn, isClean,
  Progress, locate, troubleBars, decodeSong, PRACTICE_DEFAULTS } from '../src/practice.js';
import { SONGS } from './songs.js';
import { playNotes } from './playback.js';
import { listen } from './voice.js';

const $ = (id) => document.getElementById(id);
const STORE = 'gb-practice-songs';
const PAUSE_SEC = 4;          // this long without a note = you stopped; time to say something
const DRILL_SOLID = 3;        // clean loops in a row before it asks if you're ready to move on
const tuning = new TuningEstimator();

// ---------- songs ----------
function installed() { try { return JSON.parse(localStorage.getItem(STORE)) || []; } catch { return []; } }
function install(def) {
  const list = installed().filter((s) => s.title !== def.title);
  list.unshift(def);
  localStorage.setItem(STORE, JSON.stringify(list));
}
if (location.hash.startsWith('#add=')) {
  try {
    const def = decodeSong(location.hash.slice(5));
    install(def);
    history.replaceState(null, '', `?song=${encodeURIComponent(def.title)}`);
  } catch (e) { console.warn('could not read the song in the link', e); }
}
const DEFS = [...installed(), ...SONGS];
DEFS.forEach((s, i) => $('song').add(new Option(s.title, i)));
const qs = new URLSearchParams(location.search);
$('song').value = Math.max(0, DEFS.findIndex((s) => s.title === qs.get('song')));

// ---------- state ----------
let ctx = null, follower = null, listening = false, muted = false;
let song = null, progress = null;
let scope = null;        // {kind:'whole'|'part'|'bars', name, view (a built song), start, end, label}
let skipped = new Set();
let heard = [];          // recent clear plucks (midi), to find you after a jump
let wrongRun = 0;        // wrong notes since the last right one
let lastHitAt = 0, pausedTold = false;
let entered = null;      // whole song: {sec, clean:boolean} the section you're in and whether you started it from its first note
let passSlips = new Map(); // whole song: part -> slips since the last time it said something
let lastSlipAt = [];     // note indices that slipped most recently (for "that part")
let drill = { clean: 0, rough: 0, loops: 0 };
let question = null;     // {text, yes:()=>void, no:()=>void}
let playback = null, playingIdx = -1;
let lastPartPlayed = null;

const key = () => 'gb-practice:' + song.title;
function save() { localStorage.setItem(key(), JSON.stringify(progress)); }

function loadSong(i) {
  const def = DEFS[i];
  song = buildSong(def);
  let saved = null; try { saved = JSON.parse(localStorage.getItem('gb-practice:' + def.title)); } catch { /* fresh */ }
  progress = new Progress(saved);
  setScope({ kind: 'whole' }, true);
  say('', listening ? 'Play whenever you’re ready.' : `Let’s practise ${def.title.replace(/\s*[–(].*$/, '')}.`,
    listening ? '' : 'Press <b>Start listening</b>, then just play. I’ll follow along and keep track. Say “zoom in on riff 2” (or click a part) to drill one bit.');
}

// ---------- scope: whole song, a part, or some bars ----------
function setScope(s, quiet = false, from = 0) {
  stopPlayback();
  if (s.kind === 'whole') scope = { kind: 'whole', view: song, start: 0, end: song.notes.length, label: 'Whole song' };
  else if (s.kind === 'part') {
    const r = partRange(song, s.name);
    if (r) scope = { kind: 'part', name: s.name, view: song, ...r, label: s.name };
    else if (song.parts && song.parts[s.name]) { const v = buildPart(song, s.name); scope = { kind: 'part', name: s.name, view: v, start: 0, end: v.notes.length, label: `${s.name} (extra part)` }; }
    else return false;
  } else if (s.kind === 'bars') {
    const r = barRange(song, s.from, s.to);
    if (!r) return false;
    scope = { kind: 'bars', view: song, ...r, from: Math.min(s.from, s.to), to: Math.max(s.from, s.to), label: s.from === s.to ? `Bar ${s.from}` : `Bars ${Math.min(s.from, s.to)}–${Math.max(s.from, s.to)}` };
  } else if (s.kind === 'span') {
    scope = { kind: 'span', view: song, start: s.start, end: s.end, names: s.names, label: s.names.join(' + ') };
  }
  drill = { clean: 0, rough: 0, loops: 0 };
  skipped = new Set(); heard = []; wrongRun = 0; entered = null; passSlips = new Map(); pausedTold = false; lastHitAt = 0;
  question = null;
  if (follower) follower.setExpected(scope.view.notes.slice(scope.start, scope.end), Math.max(0, from));
  if (!quiet && scope.kind !== 'whole') say('', `Zoomed in on ${scope.label}.`, `It loops: play it through, and again. ${DRILL_SOLID} clean in a row and I’ll ask if you want to move on. Say “play it” to hear it first.`);
  else if (!quiet) say('', 'Whole song.', 'Play from wherever you like; I’ll find you.');
  redraw();
  return true;
}

// absolute note index (in scope.view.notes) of the follower's current note
const curAbs = () => (follower && !follower.done ? scope.start + follower.index : -1);

// ---------- talking (on screen only) ----------
function say(mood, title, body = '') {
  $('say').className = mood;
  $('say1').innerHTML = title;
  $('say2').innerHTML = body;
  $('answers').innerHTML = '';
}
function ask(title, body, yes, no, yesLabel = 'Yes', noLabel = 'No') {
  question = { yes, no };
  say('ask', title, body);
  $('answers').innerHTML = `<button id="yes" class="primary">${yesLabel}</button><button id="no">${noLabel}</button> <span class="muted">(or say yes / no)</span>`;
}
function answer(yes) {
  const q = question; question = null;
  if (!q) return false;
  say('', '', '');
  (yes ? q.yes : q.no)();
  return true;
}

// ---------- drawing ----------
const esc = (c) => (c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '&' ? '&amp;' : c);
const isTabLine = (l) => /^\s*[A-Ga-g][#b]?\s*\|/.test(l);

function redraw() { renderTab(); renderParts(); renderMode(); }

function renderMode() {
  const where = scope.kind === 'whole' && follower && listening && !follower.done ? sectionAt(song, curAbs()) : null;
  const bar = listening && follower && !follower.done ? scope.view.bars[curAbs()] : null;
  $('mode').innerHTML = `<b>${scope.label}</b>` + (where ? ` · you’re in <b>${where.name}</b>` : '') + (bar ? ` · bar ${bar}` : '') +
    (scope.kind !== 'whole' ? ` · clean loops in a row: <b>${drill.clean}</b>` : '');
}

function renderParts() {
  const here = scope.kind === 'whole' && listening && follower && !follower.done ? sectionAt(song, curAbs()) : null;
  const btn = (name, extra) => {
    const p = progress.parts[name] || { streak: 0, learned: false };
    const n = PRACTICE_DEFAULTS.learnedAfter;
    const dots = p.learned ? '<span class="learned">✓ learned</span>' : `<span class="dots">${Array.from({ length: n }, (_, k) => `<b class="${k < p.streak ? 'full' : ''}"></b>`).join('')}</span>`;
    const cls = [scope.name === name ? 'on' : '', here && here.name === name ? 'here' : '', extra ? 'extra' : ''].join(' ');
    return `<button class="${cls}" data-part="${name}">${name} ${dots}</button>`;
  };
  $('parts').innerHTML = song.partNames.map((n) => btn(n, false)).join('') + (song.extra || []).map((n) => btn(n, true)).join('');
  const pct = Math.round(100 * progress.overall(song));
  $('overallFill').style.width = pct + '%';
  $('overallText').textContent = `${pct}% of the song learned`;
  const d = progress.today();
  $('today').textContent = d.runs ? `today: ${d.runs} passes, ${d.clean} clean` : '';
}

function renderTab() {
  const v = scope.view;
  const lines = v.tabText.split('\n');
  const marks = new Map();
  v.notes.forEach((n, i) => n.at.forEach((a) => marks.set(`${a.line}:${a.col}`, { i, len: a.len })));
  const cur = listening ? curAbs() : -1;
  const slipSet = new Set(follower && listening ? follower.stats.filter((s) => (s.wrong && s.wrong.length) || s.missed).map((s) => s.index) : []);
  // which lines to show: zoomed = only the blocks with notes in scope
  let show = null;
  if (scope.kind !== 'whole') {
    show = new Set();
    for (let i = scope.start; i < scope.end; i++) for (const a of v.notes[i].at) {
      let a0 = a.line; while (a0 > 0 && isTabLine(lines[a0 - 1])) a0--;
      for (let l = a0; l < lines.length && isTabLine(lines[l]); l++) show.add(l);
    }
  }
  // bar number above each block
  const barAt = new Map();
  v.notes.forEach((n, i) => { let a0 = n.at[0].line; while (a0 > 0 && isTabLine(lines[a0 - 1])) a0--; if (!barAt.has(a0)) barAt.set(a0, v.bars[i]); });
  const out = [];
  lines.forEach((l, li) => {
    if (show && !show.has(li)) return;
    if (/^\[.*\]$/.test(l)) { out.push(`<span class="head">${esc(l.slice(1, -1)).replace(/./g, (c) => c)}</span>`); return; }
    if (barAt.has(li)) out.push(`<span class="barno">bar ${barAt.get(li)}</span>`);
    let html = '';
    for (let c = 0; c < l.length; c++) {
      const m = marks.get(`${li}:${c}`);
      if (!m) { html += esc(l[c]); continue; }
      const i = m.i;
      const cls = ['n'];
      const inScope = i >= scope.start && i < scope.end;
      if (playingIdx >= 0) { if (i === playingIdx) cls.push('playing'); }
      else if (i === cur) cls.push('cur');
      else if (inScope && cur >= 0 && i < cur && follower.stats[i - scope.start] && follower.stats[i - scope.start].hitTime != null) cls.push('done');
      if (slipSet.has(i) && i !== cur) cls.push('slip');
      if (!inScope) cls.push('out');
      html += `<span class="${cls.join(' ')}">${l.slice(c, c + m.len)}</span>`;
      c += m.len - 1;
    }
    out.push(html);
  });
  $('tab').className = scope.kind === 'whole' ? '' : 'zoom';
  $('tab').innerHTML = out.join('\n');
  const el = $('tab').querySelector('.cur');
  if (el && scope.kind === 'whole') { const r = el.getBoundingClientRect(); if (r.top < 0 || r.bottom > innerHeight) el.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
}

// ---------- following ----------
function sectionPassed(sec) {
  // a pass through one section of the whole song (only counted if you started it at its first note)
  const { slips, at } = slipsIn(follower.stats, sec.start, sec.end, skipped);
  passSlips.set(sec.name, (passSlips.get(sec.name) || 0) + slips);
  if (at.length) lastSlipAt = at;
  if (entered && entered.clean) {
    const r = progress.record(sec.name, slips, sec.end - sec.start);
    if (r.learnedNow) say('win', `${sec.name} learned. 🎉`, 'Three clean passes in a row. Keep going.');
    save();
  }
  lastPartPlayed = sec.name;
}

/** Whole song: note `abs` was just played (or missed/skipped). Counts a section once its last note goes by. */
function trackSection(abs) {
  if (scope.kind !== 'whole' || abs < 0) return;
  const sec = sectionAt(song, abs);
  if (entered && entered.sec !== sec) entered = null;
  if (!entered && sec) entered = { sec, clean: abs === sec.start };
  if (entered && abs === entered.sec.end - 1) { sectionPassed(entered.sec); entered = null; }
}

function onFollow(ev) {
  if (ev.type === 'hit') {
    wrongRun = 0; lastHitAt = performance.now(); pausedTold = false;
    trackSection(scope.start + ev.index);
  } else if (ev.type === 'missed') {
    trackSection(scope.start + ev.index);
  } else if (ev.type === 'wrong') {
    wrongRun++;
    if (wrongRun >= 3) findMe();
  } else if (ev.type === 'done') {
    if (scope.kind === 'whole') wholeDone(); else loopDone();
    return;
  }
  redraw();
}

function onDetectorEvent(ev) {
  if (ev.type === 'noteon' && ev.note.technique === 'pick') { heard.push(ev.note.midi); if (heard.length > 12) heard.shift(); }
}

/** Several wrong notes in a row: maybe they jumped to another place. Look for it. */
function findMe() {
  const list = follower.expected;
  const k = locate(heard, list, follower.index);
  if (k < 0 || k === follower.index || k >= list.length) return;
  follower.restart(k);
  wrongRun = 0;
  entered = null; // jumped in mid-section: that section's pass doesn't count
  redraw();
}

function wholeDone() {
  progress.wholeRun(); save();
  const worst = worstPart();
  if (worst) troublePrompt(worst, 'That’s the end of the song.');
  else say('win', 'Whole song, done. 🎉', 'Play it again from the top whenever you like.');
  passSlips = new Map();
  follower.restart(0); entered = null; skipped = new Set();
  redraw();
}

function worstPart() {
  let worst = null;
  for (const [name, s] of passSlips) {
    const r = partRange(song, name);
    // a slip or two is forgiven (could be the mic); only suggest a drill when the pass wasn't clean
    if (s >= PRACTICE_DEFAULTS.troubleSlips && !isClean(s, r.end - r.start) && (!worst || s > worst.slips)) worst = { name, slips: s };
  }
  return worst;
}

function troublePrompt(w, lead = '') {
  ask(`${lead ? lead + ' ' : ''}${w.name} tripped you up a bit.`,
    `Want to zoom in and drill just ${w.name}?`,
    () => setScope({ kind: 'part', name: w.name }),
    () => say('', 'OK, carry on.', ''),
    `Drill ${w.name}`, 'Keep playing');
  passSlips = new Map();
}

/** You stopped playing for a few seconds mid-song: a good moment to say something. */
function onPause() {
  pausedTold = true;
  if (question) return;
  if (scope.kind === 'whole') {
    const w = worstPart();
    if (w) troublePrompt(w);
  }
}

function loopDone() {
  const n = scope.end - scope.start;
  const { slips, at } = slipsIn(follower.stats, scope.start, scope.end, skipped);
  if (at.length) lastSlipAt = at;
  const clean = isClean(slips, n);
  drill.loops++;
  if (clean) { drill.clean++; drill.rough = 0; } else { drill.clean = 0; drill.rough++; }
  if (scope.kind === 'part') {
    const r = progress.record(scope.name, slips, n);
    save();
    if (r.learnedNow) { say('win', `${scope.name} learned. 🎉`, ''); }
  }
  follower.restart(0); skipped = new Set();
  if (clean && drill.clean >= DRILL_SOLID) {
    const prev = prevSection();
    ask(`${drill.clean} clean in a row. That’s solid.`,
      prev ? `Ready to play it in the song? I’ll start you at ${prev.name} so you go into it. (Or say “add the part before” to drill both together.)` : 'Ready to try it in the whole song?',
      () => setScope({ kind: 'whole' }, false, prev ? prev.start : 0),
      () => { drill.clean = 0; say('', 'Keep drilling it, then.', ''); redraw(); },
      prev ? `Yes, from ${prev.name}` : 'Yes, whole song', 'Keep drilling');
  } else if (clean) say('win', `Clean. (${drill.clean} in a row)`, drill.clean === DRILL_SOLID - 1 ? 'One more.' : 'Again.');
  else if (drill.rough >= 2) {
    ask('Still a bit rough there.', 'Want to hear it slowly first, then play along?', () => hear(true), () => say('', 'OK. Again, nice and easy.', ''), 'Play it slowly', 'No, keep going');
  } else say('', 'Almost. Again.', slips ? `The dotted ${slips === 1 ? 'note was' : 'notes were'} the shaky bit.` : '');
  redraw();
}

/** The section before the one being drilled (first time the part appears), for "in context". */
function prevSection() {
  if (scope.view !== song) return null;
  const first = song.sections.findIndex((s) => s.start <= scope.start && scope.start < s.end);
  return first > 0 ? song.sections[first - 1] : null;
}

// ---------- voice ----------
function onSpeech(text, alts) {
  let c = null;
  for (const t of alts && alts.length ? alts : [text]) { c = parseCommand(t, song); if (c) { text = t; break; } }
  $('voice').innerHTML = `🎙 heard “${text.trim()}”` + (c ? ` → <b>${describe(c)}</b>` : ' <span class="muted">(not a command)</span>');
  if (c) run(c);
}
function describe(c) {
  return c.cmd === 'zoom' ? (c.part ? `zoom in on ${c.part}` : c.bars ? `bars ${c.bars[0]}–${c.bars[1]}` : 'zoom in on that part') : c.cmd;
}

function run(c) {
  switch (c.cmd) {
    case 'yes': if (!answer(true)) say('', 'Nothing to say yes to right now. Just play.', ''); break;
    case 'no': if (!answer(false)) say('', 'OK.', ''); break;
    case 'whole': setScope({ kind: 'whole' }); break;
    case 'top': if (follower) { follower.restart(0); entered = null; skipped = new Set(); } say('', 'From the top.', ''); redraw(); break;
    case 'again': if (follower) { follower.restart(0); skipped = new Set(); entered = null; } say('', 'Again.', ''); redraw(); break;
    case 'zoom': zoom(c); break;
    case 'hear': hear(false); break;
    case 'slow': hear(true); break;
    case 'stop': stopPlayback(); break;
    case 'progress': showProgress(); break;
    case 'next': case 'prev': step(c.cmd === 'next' ? 1 : -1); break;
    case 'build': buildUp(); break;
    case 'skip': skipNote(); break;
  }
}

function zoom(c) {
  if (c.part) { if (!setScope({ kind: 'part', name: c.part })) say('', `There’s no ${c.part} in this song.`, ''); return; }
  if (c.bars) { if (!setScope({ kind: 'bars', from: c.bars[0], to: c.bars[1] })) say('', `There’s no bar ${c.bars[0]}.`, `This song has ${song.bars[song.bars.length - 1]} bars.`); return; }
  // "that part": the bars that slipped most lately, else the part you're in
  const tb = scope.view === song ? troubleBars(song, lastSlipAt) : null;
  if (tb) { setScope({ kind: 'bars', from: tb[0], to: tb[1] }); return; }
  const here = scope.kind === 'whole' ? sectionAt(song, Math.max(0, curAbs())) : null;
  const name = here ? here.name : lastPartPlayed;
  if (name) setScope({ kind: 'part', name });
  else say('', 'Which part? Say “zoom in on riff 2”, or click a part.', '');
}

function step(dir) {
  const names = song.partNames;
  let k = names.indexOf(scope.kind === 'part' ? scope.name : (sectionAt(song, Math.max(0, curAbs())) || {}).name);
  k = Math.max(0, Math.min(names.length - 1, (k < 0 ? 0 : k + dir)));
  setScope({ kind: 'part', name: names[k] });
}

function buildUp() {
  // drill this part together with the one before it
  const prev = prevSection();
  if (!prev) { say('', 'This is already the start of the song.', ''); return; }
  const names = scope.kind === 'span' ? [prev.name, ...scope.names] : [prev.name, scope.label];
  setScope({ kind: 'span', start: prev.start, end: scope.end, names });
  say('', `Now ${names.join(' into ')}.`, 'Same loop: play it through, and again.');
}

function showProgress() {
  const pct = Math.round(100 * progress.overall(song));
  const learned = song.partNames.filter((n) => progress.parts[n] && progress.parts[n].learned);
  const tried = song.partNames.filter((n) => !learned.includes(n) && progress.parts[n] && progress.parts[n].runs);
  const shaky = tried.filter((n) => progress.parts[n].streak === 0);
  const going = tried.filter((n) => progress.parts[n].streak > 0);
  const notYet = song.partNames.filter((n) => !progress.parts[n] || !progress.parts[n].runs);
  const d = progress.today();
  say('', `${pct}% of the song learned.`,
    (learned.length ? `Learned: ${learned.join(', ')}. ` : 'Nothing fully learned yet. ') +
    (going.length ? `Getting there: ${going.join(', ')}. ` : '') +
    (shaky.length ? `Needs work: ${shaky.join(', ')}. ` : '') +
    (notYet.length ? `Not played yet: ${notYet.join(', ')}. ` : '') +
    (d.runs ? `Today: ${d.runs} passes through parts, ${d.clean} clean${d.wholeRuns ? `, ${d.wholeRuns} whole-song runs` : ''}.` : ''));
}

function skipNote() {
  if (!follower || !listening || follower.done) return;
  skipped.add(follower.current.index);
  const was = curAbs();
  follower.index++; follower.pending = []; follower.hold = null; follower.lastHitT = follower.det.time;
  trackSection(was);
  if (follower.done) { onFollow({ type: 'done' }); return; }
  redraw();
}

// ---------- hearing it ----------
function stopPlayback() { if (playback) { playback.stop(); playback = null; playingIdx = -1; muted = false; } }
async function hear(slow) {
  if (playback) { stopPlayback(); redraw(); return; }
  await audioCtx();
  // whole song: just the part you're in
  let a = scope.start, b = scope.end;
  if (scope.kind === 'whole') { const s = sectionAt(song, Math.max(0, curAbs())) || song.sections[0]; a = s.start; b = s.end; }
  const list = scope.view.notes.slice(a, b);
  muted = true; // the speakers aren't you playing
  playback = playNotes(ctx, list, {
    secPerNote: slow ? 0.6 : 0.3,
    onNote: (i) => { playingIdx = list[i].index; renderTab(); },
    onEnd: () => {
      playback = null; playingIdx = -1; muted = false;
      if (follower && listening) { follower.restart(scope.kind === 'whole' ? a - scope.start : 0); entered = null; }
      say('', 'Your turn.', '');
      redraw();
    },
  });
}

// ---------- mic ----------
let workletLoaded = null;
async function audioCtx() {
  if (!ctx) ctx = new AudioContext({ latencyHint: 'interactive' });
  if (ctx.state === 'suspended') await ctx.resume();
  if (!workletLoaded) workletLoaded = ctx.audioWorklet.addModule('mic-worklet.js');
  await workletLoaded;
  return ctx;
}

const hitLevels = [];
function noteLevel(t) {
  const x = follower.det.samplesAt(t + 0.01, 2048);
  if (!x) return;
  let e = 0; for (const v of x) e += v * v;
  hitLevels.push(10 * Math.log10(e / x.length + 1e-12));
  if (hitLevels.length > 25) hitLevels.shift();
  const sorted = [...hitLevels].sort((p, q) => p - q);
  follower.det.o.aboveNoiseDb = Math.max(6, Math.min(18, sorted[sorted.length >> 1] - follower.det.noiseFloor - 15));
}

async function startMic() {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
  } catch { say('ask', 'The microphone is blocked.', 'Allow it in the address bar and press Start again.'); return; }
  await audioCtx();
  const node = new AudioWorkletNode(ctx, 'mic-tap');
  ctx.createMediaStreamSource(stream).connect(node);
  let peak = 0;
  follower = new TabFollower({ sampleRate: ctx.sampleRate, expected: scope.view.notes.slice(scope.start, scope.end), tuning,
    onEvent: (ev) => { if (ev.type === 'hit') noteLevel(ev.time); onFollow(ev); }, detector: { aboveNoiseDb: 10 } });
  follower.det.onEvent = onDetectorEvent;
  node.port.onmessage = (e) => {
    const x = e.data;
    for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]));
    follower.process(muted ? new Float32Array(x.length) : x);
  };
  setInterval(() => { $('meterFill').style.width = Math.min(100, 100 * Math.sqrt(peak)) + '%'; peak *= 0.5; }, 150);
  setInterval(() => {
    if (listening && lastHitAt && !pausedTold && !playback && performance.now() - lastHitAt > PAUSE_SEC * 1000) onPause();
  }, 500);
  listening = true;
  $('start').textContent = '🎙 Listening';
  $('start').disabled = true;
  const v = listen(onSpeech, { onInterim: (t) => { $('voice').innerHTML = `🎙 <span class="muted">${t}</span>`; },
    onBlocked: () => { $('voice').textContent = 'Voice commands are off (speech recognition was blocked). Clicking works too.'; } });
  $('voice').textContent = v ? '🎙 Listening for your voice too: say “zoom in on riff 2”, “whole song”, “how am I doing?”…' : 'This browser has no speech recognition (use Chrome or Edge for voice). Clicking works.';
  entered = null;
  say('', 'Listening. Play whenever you’re ready.', 'I’ll follow along. Stop for a moment if you want me to suggest something.');
  redraw();
}

// ---------- buttons ----------
document.addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.id === 'yes') answer(true);
  else if (t.id === 'no') answer(false);
  else if (t.dataset.part) setScope({ kind: 'part', name: t.dataset.part });
});
$('start').onclick = startMic;
$('whole').onclick = () => run({ cmd: 'whole' });
$('hear').onclick = () => hear(false);
$('slow').onclick = () => hear(true);
$('top').onclick = () => run({ cmd: 'top' });
$('skip').onclick = skipNote;
$('song').onchange = () => { history.replaceState(null, '', `?song=${encodeURIComponent(DEFS[$('song').value].title)}`); loadSong(+$('song').value); };

loadSong(+$('song').value);
{ const v = document.querySelector('meta[name=version]'); if (v) $('ver').textContent = 'version ' + v.content; }

// for tests in the browser
window.__practice = { run, onSpeech, get scope() { return scope; }, get progress() { return progress; }, get follower() { return follower; }, get song() { return song; } };
