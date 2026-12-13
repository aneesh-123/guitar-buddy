// Practice assistant page. It's a passive listener: it always follows wherever you are in the
// song. Zooming in (by voice or click) only points at a spot: replay it and it counts the
// loops; play on and it moves on with you and zooms back out. It only brings up a problem once
// a part has gone wrong a couple of times, at a pause, and never makes you repeat anything.
// Everything said either way shows in the conversation panel, which is the whole right side.
// Buddy also says its replies aloud (browser speech), only when you're not playing, with the
// mic paused while it talks so it doesn't hear itself. When a part keeps slipping, a small
// bubble offers to focus on it; ignore it and it fades away.
import { TabFollower, TuningEstimator } from '../src/index.js';
import { notesText, TAB_NOTES_RE } from '../src/practice.js';
import { buildSong, buildPart, sectionAt, partRange, barRange, parseCommand, slipsIn, isClean,
  Progress, locate, relocate, troubleBars, decodeSong, PRACTICE_DEFAULTS, timingIn, catchUp, speakable } from '../src/practice.js';
import { timingWords } from '../src/rhythm.js';
import { SONGS } from './songs.js';
import { RHYTHMS } from './rhythms.js';
import { playNotes } from './playback.js';
import { startEars } from './ears.js';
import { think, hasKey, getKey, setKey, whyFailed } from './brain.js';
import { Lesson, TEACH_STYLES, passScore, struggleSpot } from '../src/teach.js';

const $ = (id) => document.getElementById(id);
const STORE = 'gb-practice-songs';
const PAUSE_SEC = 3;          // this long without a note = you stopped; a fine moment to mention something
const MOVE_ON_NOTES = 4;      // this many notes past the zoomed bit = you moved on
const NUDGE_EVERY_SEC = 180;  // don't bring up the same part more often than this
const PLAYING_SEC = 1.5;      // a note within this long = you're playing (Buddy keeps quiet)
const SAY_STALE_SEC = 8;      // a reply that waited this long for you to stop playing isn't said any more
// Silent tuning check: every note you play nudges what Buddy thinks each string is tuned to,
// and it listens for that pitch instead of concert pitch. Saved between visits as a head start.
const TUNING_KEY = 'gb-tuning';
const tuning = new TuningEstimator({ flagCents: 40 });
try { tuning.load(JSON.parse(localStorage.getItem(TUNING_KEY))); } catch { /* fresh */ }
const tuningTold = new Map(); // string -> cents we last mentioned, so we don't repeat ourselves
/** On a pause: remember the tuning, and mention (once) a string that's well out. Never a test or a session. */
function checkTuning() {
  try { localStorage.setItem(TUNING_KEY, JSON.stringify(tuning.save())); } catch { /* storage full or off */ }
  const f = tuning.flags().find((x) => !tuningTold.has(x.string) || Math.abs(x.cents - tuningTold.get(x.string)) >= 30);
  if (!f || question) return false; // never talk over a question Buddy is waiting on
  tuningTold.set(f.string, f.cents);
  bud(`Your ${f.name} string sounds a bit ${f.cents < 0 ? 'flat' : 'sharp'}.`,
    `About ${Math.abs(f.cents)} cents. I’m listening for it as it is, so carry on, or give it a quick retune whenever you like.`, '', { speak: false });
  return true;
}

// How the tab shows where you are (Aneesh is A/B testing these). Pick with the switch over the
// tab or ?follow=steps|glide|flash; remembered in localStorage.
//  steps: the old way. Waits on each note; the next note is lit and slips are marked.
//  glide: doesn't wait on a note it didn't hear: if you play one of the next few, it steps over.
//         The bar glows softly; correct notes flash; no slip marks.
//  flash: tracks like glide but shows no position at all; only a flash on each note you get right.
const FOLLOW_STYLES = {
  steps: { label: 'Note by note', judgeAhead: 0, catchNeed: 3, catchAhead: 8, next: true, glow: true, slips: true, done: true },
  glide: { label: 'Glide', judgeAhead: 2, catchNeed: 2, catchAhead: 6, next: false, glow: true, slips: false, done: true },
  flash: { label: 'Just flashes', judgeAhead: 2, catchNeed: 2, catchAhead: 6, next: false, glow: false, slips: false, done: false },
};
const FLASH_MS = 700;
let followStyle = (() => {
  const q = new URLSearchParams(location.search).get('follow');
  if (FOLLOW_STYLES[q]) { localStorage.setItem('gb-follow-style', q); return q; }
  return FOLLOW_STYLES[localStorage.getItem('gb-follow-style')] ? localStorage.getItem('gb-follow-style') : 'glide';
})();
const FS = () => (lesson && lesson.wait ? FOLLOW_STYLES.steps : FOLLOW_STYLES[followStyle]);

// How teaching mode teaches (Aneesh is trying these out): switch over the tab, ?teach=coach|copy|wait.
let teachStyle = (() => {
  const q = new URLSearchParams(location.search).get('teach');
  if (TEACH_STYLES[q]) { localStorage.setItem('gb-teach-style', q); return q; }
  return TEACH_STYLES[localStorage.getItem('gb-teach-style')] ? localStorage.getItem('gb-teach-style') : 'coach';
})();
let lesson = null;       // teaching mode (src/teach.js), or null
let ghost = null;        // wait-for-me's moving cursor: {tempo, t0, idx, raf}
let quietJobs = [];      // things that wait until you've stopped playing: {fn, quietMs}
let runNo = 0;           // counts runs (a pause or the end of the song starts a new one)
let partPasses = new Map(); // part -> [{run, bars, rough}] this session, for spotting a real struggle
let pendingOffer = null; // a focus offer waiting for a pause
const flashAt = new Map(); // note index -> when you got it right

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
// Progress starts fresh with each new version of the page (Aneesh is testing changes; 2026-12-09).
// Only progress is cleared: your songs (gb-practice-songs), Claude key and settings stay.
function clearProgress() {
  for (const k of Object.keys(localStorage)) if (k.startsWith('gb-practice:')) localStorage.removeItem(k);
}
{
  const v = (document.querySelector('meta[name=version]') || {}).content;
  if (v && localStorage.getItem('gb-progress-version') !== v) { clearProgress(); localStorage.setItem('gb-progress-version', v); }
}
// ask the browser to keep this site's storage (so the Claude key isn't cleared to free space)
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

const DEFS = [...installed(), ...SONGS].map((s) => (s.rhythm || !RHYTHMS[s.title] ? s : { ...s, rhythm: RHYTHMS[s.title] }));
DEFS.forEach((s, i) => $('song').add(new Option(s.title, i)));
const qs = new URLSearchParams(location.search);
$('song').value = Math.max(0, DEFS.findIndex((s) => s.title === qs.get('song')));

// ---------- state ----------
let ctx = null, follower = null, listening = false, muted = false;
let song = null, progress = null;
let view = null;         // the notes being followed: the whole song, or an extra part (e.g. Chords) on its own
let scope = null;        // what's highlighted: {kind:'whole'|'part'|'bars'|'span', start, end, label, name?}
let skipped = new Set();
let heard = [];          // recent clear plucks (midi), to find you after a jump
let wrongRun = 0;
let lastHitAt = 0, pausedSeen = false;
let entered = null;      // {sec, clean} the section you're in, and whether you started it at its first note
let focus = { entered: false, passes: 0, clean: 0, rough: 0 };
let recent = new Map();  // part -> recent passes this session (true = clean), newest last
let nudged = new Map();  // part -> when it last brought it up
let offer = null;        // the newest trouble-spot card (what "yes" means)
let lastNoteAt = 0;      // when the mic last heard any note
let checkCatch = false;
let ears = null;         // speech: browser spots it, Whisper transcribes it (web/ears.js)
let showEarsTick = null; // keeps the "hearing you" line in the chat header fresh
let lastSlipAt = [];
let slipBars = new Map();  // bar -> slips heard there this session (for Buddy's brain)
let transcript = [];       // the conversation as plain text (for Buddy's brain)
let question = null;     // {el, yes, no}
let playback = null, playingIdx = -1;
let timing = new Map();   // part -> how the timing went on its last pass (null = couldn't tell)

const key = () => 'gb-practice:' + song.title;
function save() { localStorage.setItem(key(), JSON.stringify(progress)); }
const zoomed = () => scope.kind !== 'whole';
const onSong = () => view === song;

function loadSong(i) {
  const def = DEFS[i];
  song = buildSong(def);
  let saved = null; try { saved = JSON.parse(localStorage.getItem('gb-practice:' + def.title)); } catch { /* fresh */ }
  progress = new Progress(saved);
  recent = new Map(); nudged = new Map(); clearSpots(); endLesson(); partPasses = new Map(); pendingOffer = null; slipBars = new Map(); transcript = []; timing = new Map(); $('rhythm').textContent = '';
  $('log').innerHTML = '';
  view = song;
  scope = { kind: 'whole', start: 0, end: song.notes.length, label: 'Whole song' };
  if (follower) follow(song.notes, 0);
  bud(listening ? 'Play whenever you’re ready.' : `Let’s practise ${def.title.replace(/\s*[–(].*$/, '')}.`,
    listening ? '' : 'Press <b>Start listening</b> and just play, from anywhere. I’ll follow along. Ask me to zoom in on a part whenever you like.');
  redraw();
}

function follow(notes, from) {
  follower.setExpected(notes, from);
  skipped = new Set(); heard = []; wrongRun = 0; entered = null;
}

// ---------- conversation panel ----------
function addMsg(who, html, mood = '') {
  // your words replace the live bubble; Buddy's messages don't wipe what you're still saying
  if (who === 'you') dropLive();
  transcript.push({ who, text: html.replace(/<[^>]+>/g, ' ').replace(/&[a-z]+;/g, ' ').replace(/\s+/g, ' ').trim() });
  if (transcript.length > 40) transcript.shift();
  const el = document.createElement('div');
  el.className = `msg ${who} ${mood}`;
  el.innerHTML = html;
  // Buddy's messages in a row share one avatar
  const prev = $('log').lastElementChild;
  if (who === 'bud' && !(prev && prev.classList.contains('bud'))) el.classList.add('first');
  $('log').appendChild(el);
  const live = $('log').querySelector('.msg.live');
  if (live) $('log').appendChild(live);
  while ($('log').children.length > 30) $('log').firstChild.remove();
  $('log').scrollTop = $('log').scrollHeight;
  return el;
}
/** A Buddy message. It's said aloud too when it answers you, asks you something or cheers (o.speak overrides). */
function bud(title, body = '', mood = '', o = {}) {
  if (question) closeQuestion();
  // fewer words (Aneesh, 2026-12-11): the extra line shows only on questions and when asked for (o.keep)
  if (!o.keep && mood !== 'ask') body = '';
  const speakIt = o.speak ?? (replying || mood === 'ask' || mood === 'win');
  if (speakIt) say(title); // just the headline; the details are on screen
  return addMsg('bud', `${title}${body ? `<div class="sub">${body}</div>` : ''}`, mood);
}

// ---------- Buddy's voice ----------
let voiceReplies = localStorage.getItem('gb-voice-replies') !== 'off';
let speaking = false, quietUntil = 0, saidWords = new Set(), sayLater = null, replying = false, voicePick = null;
const playingNow = () => performance.now() - lastNoteAt < PLAYING_SEC * 1000;
function pickVoice() {
  const vs = speechSynthesis.getVoices().filter((v) => /^en/i.test(v.lang));
  const pref = [/natural/i, /google us english/i, /samantha/i, /aria|jenny|guy/i, /google uk english female/i, /daniel/i];
  for (const re of pref) { const v = vs.find((x) => re.test(x.name)); if (v) return v; }
  return vs.find((v) => v.lang === (navigator.language || 'en-US')) || vs[0] || null;
}
if ('speechSynthesis' in window) { voicePick = pickVoice(); speechSynthesis.onvoiceschanged = () => { voicePick = pickVoice(); }; }
/** Say something aloud. While you're playing it waits for a pause (and drops it if that takes too long). */
function say(text) {
  if (!voiceReplies || !('speechSynthesis' in window)) return;
  const t = speakable(text);
  if (!t) return;
  if (playingNow() && !replying) { sayLater = { t, at: performance.now() }; return; }
  speakNow(t);
}
function speakNow(t) {
  sayLater = null;
  speechSynthesis.cancel();
  saidWords = new Set(wordsOf(t));
  const u = new SpeechSynthesisUtterance(t);
  if (voicePick) u.voice = voicePick;
  u.rate = 1.03;
  let over = false;
  const end = () => { if (over) return; over = true; speaking = false; quietUntil = performance.now() + 700; $('talk').classList.remove('speaking'); };
  u.onend = end; u.onerror = end;
  setTimeout(end, 1500 + t.length * 90); // some browsers never send onend
  speaking = true; $('talk').classList.add('speaking');
  speechSynthesis.speak(u);
}
const wordsOf = (t) => String(t).toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).filter(Boolean);
/** Is this heard text just Buddy's own voice coming back through the mic? (Then it's not you.)
 *  Only while Buddy talks and a moment after; most of the words must be ones Buddy just said. */
function isEcho(text) {
  if (!speaking && performance.now() > quietUntil + 1500) return false;
  const w = wordsOf(text);
  if (!w.length) return true;
  const same = w.filter((x) => saidWords.has(x)).length;
  return same / w.length >= 0.6;
}
/** Something you did (said, typed, clicked) gets an answer out loud. */
function asReply(fn) { replying = true; try { return fn(); } finally { replying = false; } }
function hush() {
  sayLater = null;
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  if (speaking) { speaking = false; quietUntil = performance.now() + 500; $('talk').classList.remove('speaking'); }
}
function setVoiceReplies(on) {
  voiceReplies = on; localStorage.setItem('gb-voice-replies', on ? 'on' : 'off');
  $('mute').textContent = on ? '🔊' : '🔇'; $('mute').title = on ? 'Buddy reads replies aloud (click for text only)' : 'Text only (click to hear Buddy)';
  if (!on) hush();
}
setVoiceReplies(voiceReplies);
function ask(title, body, yes, no, yesLabel = 'Yes', noLabel = 'No') {
  const el = bud(title, body, 'ask');
  const y = document.createElement('button'); y.className = 'primary'; y.textContent = yesLabel;
  const n = document.createElement('button'); n.textContent = noLabel;
  y.onclick = () => asReply(() => answer(true, yesLabel)); n.onclick = () => asReply(() => answer(false, noLabel));
  el.append(y, ' ', n);
  question = { el, yes, no };
}
/** What you're saying right now, as a faint bubble that fills in; replaced by the final sentence. */
function showLive(text) {
  let el = $('log').querySelector('.msg.live');
  if (!el) { el = document.createElement('div'); el.className = 'msg you live'; $('log').appendChild(el); }
  el.textContent = text;
  $('log').scrollTop = $('log').scrollHeight;
}
function dropLive() { const el = $('log').querySelector('.msg.live'); if (el) el.remove(); }
function closeQuestion() { if (question) question.el.classList.add('answered'); question = null; }
function answer(yes, clickedLabel) {
  const q = question;
  if (!q) return false;
  closeQuestion();
  if (clickedLabel) addMsg('you', clickedLabel);
  (yes ? q.yes : q.no)();
  return true;
}

// ---------- scope (what's highlighted) ----------
function zoomTo(s, o = {}) {
  pendingOut = null;
  if (!o.keepLesson) endLesson();
  stopPlayback();
  let sc = null;
  if (s.kind === 'part') {
    const r = partRange(song, s.name);
    if (r) sc = { kind: 'part', name: s.name, ...r, label: s.name };
    else if (song.parts && song.parts[s.name]) {
      // a part that isn't in the play order (Chords): follow it on its own, looping
      const v = buildPart(song, s.name);
      view = v; scope = { kind: 'part', name: s.name, start: 0, end: v.notes.length, label: `${s.name} (extra part)` };
      if (follower) follow(v.notes, 0);
      resetFocus();
      bud(`Here’s ${s.name}.`, 'It isn’t in the play order, so I’ll loop it until you say “whole song”.');
      redraw();
      return true;
    } else return false;
  } else if (s.kind === 'bars') {
    const r = barRange(song, s.from, s.to);
    if (!r) return false;
    const a = Math.min(s.from, s.to), b = Math.max(s.from, s.to);
    sc = { kind: 'bars', ...r, label: a === b ? `Bar ${a}` : `Bars ${a}–${b}` };
  } else if (s.kind === 'span') sc = { kind: 'span', start: s.start, end: s.end, names: s.names, label: s.names.join(' + ') };
  if (!onSong()) { view = song; if (follower) follow(song.notes, sc.start); }
  else if (follower) { follower.restart(sc.start); entered = null; wrongRun = 0; heard = []; }
  scope = sc;
  resetFocus();
  hideOffer();
  if (!o.quiet) bud(`${sc.label}: ${tnDot(notesText(view.notes.slice(sc.start, sc.end), 8))} Play it.`);
  zoomAnimUntil = performance.now() + 700;
  redraw();
  $('sheet').scrollIntoView({ block: 'start', behavior: 'smooth' });
  return true;
}
/** Stretch the zoomed bit to include the bar of note `abs` (Aneesh: no sudden screen changes while he plays). */
function growZoom(abs) {
  const b = song.bars[abs];
  const a0 = Math.min(song.bars[scope.start], b), b0 = Math.max(song.bars[scope.end - 1], b);
  const r = barRange(song, a0, b0);
  if (!r) return;
  const sameStart = r.start === scope.start, wasIn = focus.entered;
  scope = { kind: 'bars', ...r, label: a0 === b0 ? `Bar ${a0}` : `Bars ${a0}–${b0}`, grown: true };
  resetFocus();
  // a pass through the new, bigger bit still counts if you started it at its first note
  focus.entered = sameStart && wasIn;
  redraw();
}
/** Big screen changes (zooming out, jumping elsewhere) wait until you stop playing for a moment. */
let pendingOut = null;
function zoomOutLater(msg) { pendingOut = msg; }
function onPause() {
  pausedSeen = true;
  runNo++;
  if (checkTuning()) return; // one thing at a time; anything else waits for the next pause
  if (pendingOut != null && zoomed()) { const m = pendingOut; pendingOut = null; zoomOut(m, ''); return; }
  pendingOut = null;
  // grown a long way past where you zoomed in: you're playing the song now, so show it all again
  if (zoomed() && scope.grown && song.bars[scope.end - 1] - song.bars[scope.start] >= 8) zoomOut('Whole song.', '');
}
function resetFocus() { focus = { entered: false, passes: 0, clean: 0, rough: 0 }; }

/** Back to the whole song, staying wherever you are (you can start anywhere). */
function zoomOut(msg = 'Whole song.', body = 'Play from wherever you like; I’ll find you.') {
  endLesson();
  if (!onSong()) { view = song; if (follower) follow(song.notes, 0); }
  scope = { kind: 'whole', start: 0, end: song.notes.length, label: 'Whole song' };
  resetFocus();
  if (msg) bud(msg, body);
  redraw();
}

let zoomAnimUntil = 0;
const curAbs = () => (follower && !follower.done ? follower.index : -1);

// ---------- drawing ----------
const esc = (c) => (c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '&' ? '&amp;' : c);
const isTabLine = (l) => /^\s*[A-Ga-g][#b]?\s*\|/.test(l);

function redraw() { renderTab(); renderParts(); renderMode(); }

function renderMode() {
  const at = listening ? curAbs() : -1;
  const where = onSong() && at >= 0 ? sectionAt(song, at) : null;
  const bar = at >= 0 ? view.bars[at] : null;
  const stageWords = { first: 'your way', again: 'again', slow: 'slowly', speed: 'up to speed', copy: 'copy me', wait: 'note by note' };
  $('mode').innerHTML = [
    lesson ? `<span class="teaching">Teaching</span> <b>${lesson.full.label}</b>` : zoomed() ? `Zoomed in on <b>${scope.label}</b>` : '',
    lesson ? (lesson.over ? 'got it ✓' : stageWords[lesson.stage] || '') : '',
    where ? `you’re in <b>${where.name}</b>` : '', bar ? `bar ${bar}` : '',
    zoomed() && !lesson && focus.passes ? `clean passes in a row: <b>${focus.clean}</b>` : '',
    view.bpm ? `<span class="muted">♩ ${Math.round(view.bpm)} bpm</span>` : '',
  ].filter(Boolean).join(' · ');
}

function renderParts() {
  const here = onSong() && listening && curAbs() >= 0 ? sectionAt(song, curAbs()) : null;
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
  const v = view;
  const lines = v.tabText.split('\n');
  const marks = new Map();
  v.notes.forEach((n, i) => n.at.forEach((a) => marks.set(`${a.line}:${a.col}`, { i, len: a.len })));
  const cur = listening ? curAbs() : -1;
  const fs = FS(), now = performance.now();
  const lessonSlips = new Set(lesson ? lesson.lastSlips : []);
  const slipSet = new Set(fs.slips && follower && listening ? follower.stats.filter((s) => (s.wrong && s.wrong.length) || s.missed).map((s) => s.index) : []);
  let show = null;
  if (zoomed() && onSong()) {
    show = new Set();
    for (let i = scope.start; i < scope.end; i++) for (const a of v.notes[i].at) {
      let a0 = a.line; while (a0 > 0 && isTabLine(lines[a0 - 1])) a0--;
      for (let l = a0; l < lines.length && isTabLine(lines[l]); l++) show.add(l);
    }
  }
  const barAt = new Map();
  v.notes.forEach((n, i) => { let a0 = n.at[0].line; while (a0 > 0 && isTabLine(lines[a0 - 1])) a0--; if (!barAt.has(a0)) barAt.set(a0, v.bars[i]); });
  // the bar you're in glows softly: the columns between its bar lines, on every string of that line
  let glow = null;
  if (fs.glow && cur >= 0 && playingIdx < 0 && v.notes[cur]) {
    const { line, col } = v.notes[cur].at[0];
    let a0 = line; while (a0 > 0 && isTabLine(lines[a0 - 1])) a0--;
    let a1 = line; while (a1 + 1 < lines.length && isTabLine(lines[a1 + 1])) a1++;
    const L = lines[line], c0 = L.lastIndexOf('|', col) + 1, e = L.indexOf('|', col);
    glow = { a0, a1, c0, c1: e < 0 ? L.length - 1 : e - 1 };
  }
  const out = [];
  lines.forEach((l, li) => {
    if (show && !show.has(li)) return;
    if (/^\[.*\]$/.test(l)) { out.push(`<span class="head">${l.slice(1, -1).replace(/[<>&]/g, esc)}</span>`); return; }
    if (barAt.has(li)) out.push(`<span class="barno">bar ${barAt.get(li)}</span>`);
    let html = '';
    const g = glow && li >= glow.a0 && li <= glow.a1 ? glow : null;
    let open = false;
    for (let c = 0; c < l.length; c++) {
      if (g && c === g.c0) { html += '<span class="glow">'; open = true; }
      if (open && c > g.c1) { html += '</span>'; open = false; }
      const m = marks.get(`${li}:${c}`);
      if (!m) { html += esc(l[c]); continue; }
      const i = m.i;
      const cls = ['n'];
      const inScope = !zoomed() || !onSong() || (i >= scope.start && i < scope.end);
      if (playingIdx >= 0) { if (i === playingIdx) cls.push('playing'); }
      else if (i === cur && fs.next) cls.push('cur');
      else if (fs.done && cur >= 0 && i < cur && follower.stats[i] && follower.stats[i].hitTime != null) cls.push('done');
      if ((slipSet.has(i) || (lesson && lessonSlips.has(i))) && i !== cur) cls.push('slip');
      if (ghost && i === ghost.idx) cls.push('ghost');
      if (!inScope) cls.push('out');
      // "got it": a short flash on a note you just played right (the delay keeps it going across redraws)
      const age = playingIdx < 0 && flashAt.has(i) ? now - flashAt.get(i) : Infinity;
      const st = age < FLASH_MS ? ` style="animation-delay:-${Math.round(age)}ms"` : '';
      if (age < FLASH_MS) cls.push('flash');
      html += `<span class="${cls.join(' ')}"${st}>${l.slice(c, c + m.len)}</span>`;
      c += m.len - 1;
    }
    if (open) html += '</span>';
    out.push(html);
  });
  $('tab').className = [zoomed() ? 'zoom' : '', performance.now() < zoomAnimUntil ? 'zoomin' : ''].join(' ').trim();
  $('tab').innerHTML = out.join('\n');
  const el = $('tab').querySelector('.cur') || $('tab').querySelector('.glow') || $('tab').querySelector('.playing');
  if (el && !zoomed()) { const r = el.getBoundingClientRect(); if (r.top < 0 || r.bottom > innerHeight) el.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
}

// ---------- following ----------
/** Note `abs` was just played (or missed/skipped): keep score per section and for the zoomed bit. */
function played(abs) {
  if (onSong()) {
    const sec = sectionAt(song, abs);
    if (entered && entered.sec !== sec) entered = null;
    if (!entered && sec) entered = { sec, clean: abs === sec.start };
    if (entered && abs === entered.sec.end - 1) { sectionPassed(entered.sec, entered.clean); entered = null; }
  }
  if (zoomed()) {
    if (abs === scope.start) focus.entered = true;
    if (abs === scope.end - 1 && focus.entered) { focus.entered = false; focusPassed(); }
    // played on past the zoomed bit (or back before it): don't yank the screen away while
    // you play; gently grow the zoom to take in the bar you're in. Anything bigger waits for a pause.
    if (lesson) {
      if (abs === scope.start && lesson.cursor) startGhost();
      if (onSong() && !pendingOut && (abs >= lesson.full.end + 2 * MOVE_ON_NOTES || abs < lesson.full.start - MOVE_ON_NOTES))
        zoomOutLater('You moved on, so I stopped teaching.');
    } else if (onSong() && (abs >= scope.end || abs < scope.start - MOVE_ON_NOTES)) growZoom(abs);
  }
}

function sectionPassed(sec, fromStart) {
  const { slips, at } = slipsIn(follower.stats, sec.start, sec.end, skipped);
  if (at.length) { lastSlipAt = at; noteSlips(at); }
  if (!fromStart) return; // you jumped in part-way: doesn't count either way
  noteTiming(sec.name, timingIn(song, follower.stats, sec.start, sec.end, skipped));
  const r = progress.record(sec.name, slips, sec.end - sec.start);
  save();
  const list = recent.get(sec.name) || [];
  list.push(r.clean); if (list.length > 3) list.shift();
  recent.set(sec.name, list);
  if (r.learnedNow) bud(`${sec.name}: that’s 3 clean passes in a row. Learned. 🎉`, '', 'win');
  // only bring something up when the same spot slips in two separate runs (a one-off slip is ignored)
  const log = partPasses.get(sec.name) || [];
  log.push({ run: runNo, bars: [...new Set(at.map((i) => song.bars[i]))], rough: !r.clean && slips >= PRACTICE_DEFAULTS.troubleSlips });
  if (log.length > 8) log.shift();
  partPasses.set(sec.name, log);
  const spot = struggleSpot(log);
  const last = nudged.get(sec.name);
  if (spot && !zoomed() && !lesson && !offer && (last == null || performance.now() - last > NUDGE_EVERY_SEC * 1000)) {
    nudged.set(sec.name, performance.now());
    offerFocus(sec, at, spot);
  }
}

// ---------- trouble-spot cards ----------
// Aneesh (2026-12-12): as Buddy finds spots you keep messing up, a little card shakes in on the
// side ("Hey, let's look at this") and they pile up. Nothing on the tab moves; tap one to work on it.
const MAX_CARDS = 4;
let spots = [];               // [{from, to, part, slips, el}] newest last
let barPasses = new Map();    // bar -> how many separate passes it slipped in this session
/** Notes in tab font, then a full stop (none after a trailing "…"). */
const tnDot = (t) => `<span class="tn">${t}</span>${t.endsWith('…') ? '' : '.'}`;
const barsLabel = (a, b) => (a === b ? `Bar ${a}` : `Bars ${a}–${b}`);
function spotNotes(from, to) { const r = barRange(song, from, to); return r ? notesText(song.notes.slice(r.start, r.end), 8) : ''; }

/** Slips from one pass: a bar that slips in a second separate pass gets a card (or shakes its card). */
function spotSlips(at) {
  const bars = [...new Set(at.map((i) => song.bars[i]).filter(Boolean))];
  for (const b of bars) barPasses.set(b, (barPasses.get(b) || 0) + 1);
  const ready = bars.filter((b) => barPasses.get(b) >= 2).sort((x, y) => barPasses.get(y) - barPasses.get(x) || x - y);
  if (!ready.length) return;
  const b = ready[0], b2 = bars.includes(b + 1) ? b + 1 : b;
  const sec = sectionAt(song, song.bars.indexOf(b));
  addSpot(b, b2, sec ? sec.name : '');
}
function offerFocus(sec, slipAt, spot = null) {
  const tb = spot || troubleBars(song, slipAt.filter((i) => i >= sec.start && i < sec.end));
  if (tb) addSpot(tb[0], tb[1], sec.name);
}
function addSpot(from, to, part) {
  // you're already working on it
  if (lesson && song.bars[lesson.full.start] <= from && to <= song.bars[lesson.full.end - 1]) return;
  const have = spots.find((s) => s.from <= to && from <= s.to);
  if (have) {
    have.slips++; have.from = Math.min(have.from, from); have.to = Math.max(have.to, to);
    fillSpot(have); shake(have.el);
    $('spots').appendChild(have.el); spots = [...spots.filter((s) => s !== have), have];
    return;
  }
  const sp = { from, to, part, slips: 2, el: document.createElement('div') };
  sp.el.className = 'spot';
  sp.el.onclick = (e) => {
    if (e.target.closest('.x')) { removeSpot(sp); return; }
    if (e.target.closest('button')) { addMsg('you', `Let’s look at ${barsLabel(sp.from, sp.to).toLowerCase()}`); asReply(() => takeSpot(sp)); }
  };
  fillSpot(sp);
  spots.push(sp); $('spots').appendChild(sp.el);
  while (spots.length > MAX_CARDS) removeSpot(spots[0]);
  shake(sp.el);
  offer = sp;
  say(`Hey, let’s look at ${barsLabel(from, to)}.`);
}
function fillSpot(sp) {
  sp.el.innerHTML = `<button class="x" aria-label="Dismiss">×</button><div class="hey">Hey, let’s look at this</div>` +
    `<div class="where">${barsLabel(sp.from, sp.to)}${sp.part ? ` <span>· ${sp.part}</span>` : ''}</div>` +
    `<div class="tn">${spotNotes(sp.from, sp.to)}</div>` +
    `<div class="row"><button class="primary">Let’s look</button><span class="count">slipped ${sp.slips}×</span></div>`;
}
function shake(el) { el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake'); }
function removeSpot(sp) { sp.el.remove(); spots = spots.filter((s) => s !== sp); if (offer === sp) offer = spots[spots.length - 1] || null; }
function hideOffer() { /* cards stay until you take or dismiss them */ }
function clearSpots() { for (const sp of [...spots]) removeSpot(sp); barPasses = new Map(); offer = null; }
/** Work on a card's spot: teaching mode on those bars, with what to play. */
function takeSpot(sp) { removeSpot(sp); return teach({ kind: 'bars', from: sp.from, to: sp.to }); }
function takeOffer() { const sp = spots[spots.length - 1]; return sp ? takeSpot(sp) : false; }

// ---------- teaching mode ----------
// Buddy stays on one bit until you can play it (src/teach.js has the three ways it can teach).
// It starts when you say yes to the bubble or ask ("teach me riff 2", "I'm lost"), and ends when
// you've got it, say "whole song" / "move on", or play on into the rest of the song.
// Anything that changes the screen or makes a sound waits until you've stopped playing.

/** Teach a part or some bars: {kind:'part', name} | {kind:'bars', from, to}. */
function teach(z) {
  let r, label;
  if (z.kind === 'bars') {
    r = barRange(song, z.from, z.to);
    if (!r) return false;
    const a = Math.min(z.from, z.to), b = Math.max(z.from, z.to);
    label = a === b ? `Bar ${a}` : `Bars ${a}–${b}`;
  } else {
    r = partRange(song, z.name); label = z.name;
    if (!r) {
      if (!(song.parts && song.parts[z.name])) return false;
      zoomTo({ kind: 'part', name: z.name }, { quiet: true }); // an extra part (Chords): follow it on its own
      r = { start: 0, end: view.notes.length };
    }
  }
  if (r.end <= r.start) return false;
  if (!onSong() && z.kind === 'bars') { view = song; if (follower) follow(song.notes, r.start); }
  hideOffer(); pendingOffer = null; pendingOut = null;
  startLesson({ ...r, label });
  return true;
}

function teachCmd(c) {
  if (c.part) { if (!teach({ kind: 'part', name: c.part })) bud(`There’s no ${c.part} in this song.`); return; }
  if (c.bars) { if (!teach({ kind: 'bars', from: c.bars[0], to: c.bars[1] })) bud(`There’s no bar ${c.bars[0]}.`); return; }
  if (lesson && !lesson.over) { bud(`We’re on ${lesson.full.label}. Keep going.`); return; }
  if (zoomed()) { startLesson({ start: scope.start, end: scope.end, label: scope.label }); return; }
  const tb = troubleBars(song, lastSlipAt);
  if (tb) { teach({ kind: 'bars', from: tb[0], to: tb[1] }); return; }
  const here = onSong() && curAbs() >= 0 ? sectionAt(song, curAbs()) : null;
  if (here) { teach({ kind: 'part', name: here.name }); return; }
  bud('Which part? Say “teach me riff 2”.');
}

function startLesson({ start, end, label }) {
  stopGhost(); quietJobs = [];
  for (const sp of [...spots]) if (sp.from <= song.bars[end - 1] && song.bars[start] <= sp.to) removeSpot(sp); // working on it now
  lesson = new Lesson({ start, end, label }, teachStyle, { pieceAround });
  const st = lesson.begin();
  setPiece(lesson.piece);
  applyStep(st);
}

/** Coach's "just these notes first": the bar inside the bit where most slips were. */
function pieceAround(slipAt) {
  const f = lesson.full;
  const inside = slipAt.filter((i) => i >= f.start && i < f.end);
  if (!inside.length) return null;
  const count = new Map();
  for (const i of inside) count.set(view.bars[i], (count.get(view.bars[i]) || 0) + 1);
  const worst = [...count.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
  const idx = []; for (let i = f.start; i < f.end; i++) if (view.bars[i] === worst) idx.push(i);
  let p = { start: idx[0], end: idx[idx.length - 1] + 1 };
  // a bar with lots of notes: just the few around the slips
  if (p.end - p.start > 8) { const m = inside.filter((i) => view.bars[i] === worst); p = { start: Math.max(p.start, m[0] - 2), end: Math.min(p.end, m[m.length - 1] + 3) }; }
  return p;
}

/** Follow and judge just these notes (part of the bit, or all of it). */
function setPiece(piece) {
  scope = { kind: 'teach', start: piece.start, end: piece.end, label: lesson ? lesson.full.label : 'this bit' };
  if (follower) { follower.restart(piece.start); entered = null; wrongRun = 0; heard = []; }
  resetFocus();
  zoomAnimUntil = performance.now() + 700;
  redraw();
  $('sheet').scrollIntoView({ block: 'start', behavior: 'smooth' });
}

function lessonPassed() {
  const r = passScore(follower.stats, scope.start, scope.end, skipped);
  if (r.slipAt.length) { lastSlipAt = r.slipAt; noteSlips(r.slipAt); }
  stopGhost();
  const st = lesson.pass(r);
  // say exactly which notes to fix (Aneesh: direct, what to play again)
  if (st && !st.done && !st.piece && r.slipAt.length && r.slipAt.length < r.total) st.say = `Missed ${tnDot(notesText(r.slipAt.slice().sort((a, b) => a - b).map((i) => view.notes[i]), 6))} ${st.say}`;
  // the bit repeats in the song, so wait at its start for the next go (if you play on instead,
  // the wrong notes find you and teaching stops at the next pause)
  if (!lesson.over || !onSong()) { follower.restart(scope.start); skipped = new Set(); entered = null; wrongRun = 0; heard = []; }
  applyStep(st);
}

/** Do what the lesson says: talk, switch how the tab follows, then (once you stop) change the piece or play a demo. */
function applyStep(st) {
  if (!st) { redraw(); return; }
  // a new bit to play: lead with where it is and its notes ("Bars 2–3: B2 → e2 4 5. Play it your way.")
  if (st.piece) st = { ...st, say: `${barsLabel(view.bars[st.piece.start], view.bars[st.piece.end - 1])}: ${tnDot(notesText(view.notes.slice(st.piece.start, st.piece.end), 8))} ${st.say}` };
  bud(st.say, '', st.mood || '', { speak: true });
  if ('wait' in st) applyFollowMode();
  if ('cursor' in st) stopGhost();
  if (st.piece && (st.piece.start !== scope.start || st.piece.end !== scope.end)) whenQuiet(() => { if (lesson) setPiece(lesson.piece); }, 1500);
  if (st.demo) whenQuiet(() => { if (lesson) hear(st.demo.slow); }, 1500);
  if (st.done) whenQuiet(() => { if (lesson && lesson.over) zoomOut('Back to the whole song.', ''); }, PAUSE_SEC * 1000);
  redraw();
  runQuietJobs();
}

function endLesson() {
  if (!lesson) return;
  lesson = null; quietJobs = [];
  stopGhost(); applyFollowMode();
}
function applyFollowMode() { if (follower) follower.o.judgeAhead = FS().judgeAhead; }

/** Run fn once you haven't played for quietMs (and Buddy isn't talking or playing). */
function whenQuiet(fn, quietMs) { quietJobs.push({ fn, quietMs }); }
function runQuietJobs() {
  while (quietJobs.length && !playback && !speaking && performance.now() - lastNoteAt >= quietJobs[0].quietMs) quietJobs.shift().fn();
}

/** Wait for me: a cursor that moves through the piece at lesson.cursor × song tempo, from your first note. */
function startGhost() {
  stopGhost();
  if (!lesson || !lesson.cursor) return;
  const a = scope.start, b = scope.end, at = view.beatAt, tempo = lesson.cursor;
  const msAt = (i) => (at ? (at[i] - at[a]) * (60 / view.bpm) : (i - a) * 0.45) * 1000 / tempo;
  const endMs = msAt(b - 1) + (at ? 60 / view.bpm : 0.45) * 1000 / tempo;
  const g = ghost = { idx: a, t0: performance.now(), raf: 0 };
  const tick = () => {
    if (ghost !== g) return;
    const t = performance.now() - g.t0;
    if (t > endMs) { ghost = null; renderTab(); return; }
    let i = g.idx; while (i + 1 < b && msAt(i + 1) <= t) i++;
    if (i !== g.idx) { g.idx = i; renderTab(); }
    g.raf = requestAnimationFrame(tick);
  };
  renderTab();
  g.raf = requestAnimationFrame(tick);
}
function stopGhost() { if (ghost) { cancelAnimationFrame(ghost.raf); ghost = null; } }

function focusPassed() {
  if (lesson) { lessonPassed(); return; }
  const { slips, at } = slipsIn(follower.stats, scope.start, scope.end, skipped);
  if (at.length) { lastSlipAt = at; noteSlips(at); }
  const clean = isClean(slips, scope.end - scope.start);
  focus.passes++;
  if (clean) { focus.clean++; focus.rough = 0; } else { focus.clean = 0; focus.rough++; }
  const tm = timingIn(view, follower.stats, scope.start, scope.end, skipped);
  noteTiming(scope.label, tm);
  const tw = tm ? `Timing: ${timingWords(tm)}.` : '';
  const missed = at.length ? notesText(at.slice().sort((a, b) => a - b).map((i) => view.notes[i]), 6) : '';
  if (clean) bud(`✓ Clean${focus.clean > 1 ? ` (${focus.clean} in a row)` : ''}.`, tw, 'win', { speak: focus.clean === 3 });
  else if (focus.rough === 2) ask(missed ? `Missed ${tnDot(missed)} Hear it slowly?` : 'Still shaky. Hear it slowly?', '', () => hear(true), () => bud('OK.'), 'Play it slowly', 'No thanks');
  else bud(missed ? `Missed ${tnDot(missed)} Again.` : 'A bit shaky. Again.', tw);
  if (!onSong()) { follower.restart(0); skipped = new Set(); }
}

/** Timing of the last pass: a quiet line under the tab, never a message on its own (you asked for loose). */
function noteTiming(label, tm) {
  if (!tm) return;
  timing.set(label, tm);
  $('rhythm').innerHTML = `🥁 Timing in <b>${label}</b>: ${timingWords(tm)}`;
}

function onFollow(ev) {
  if (ev.type === 'hit') {
    if (speaking) hush(); // you're playing: Buddy stops talking at once
    wrongRun = 0; lastHitAt = performance.now(); pausedSeen = false;
    flashAt.set(ev.index, lastHitAt);
    played(ev.index);
  } else if (ev.type === 'missed') {
    played(ev.index);
  } else if (ev.type === 'wrong') {
    // while Buddy talks the mic stays on, but its voice isn't you playing a wrong note
    if (speaking || performance.now() < quietUntil) { const st = follower.stats[ev.index]; if (st && st.wrong.length) st.wrong.pop(); return; }
    // went back to the start of the zoomed bit? pick it up there right away
    const first = zoomed() ? view.notes[scope.start] : null;
    if (first && curAbs() !== scope.start && (first.midi === ev.heardMidi || (first.chord && first.chord.includes(ev.heardMidi)))) {
      // keep any pluck still waiting to be judged (the second note may already be in), and
      // only ignore sounds from before this first note
      const pending = follower.pending;
      follower.restart(scope.start + 1);
      follower.pending = pending; follower.lastHitT = ev.time;
      entered = null; wrongRun = 0;
      played(scope.start);
    } else if (++wrongRun >= 3) findMe();
  } else if (ev.type === 'done') {
    if (onSong()) wholeDone(); else focusPassed();
    return;
  }
  redraw();
}

function onDetectorEvent(ev) {
  if (ev.type !== 'noteon') return;
  if (speaking) {
    // Buddy's voice comes through the mic too: only a note that fits what's next in the tab is you
    const m = ev.note.midi, next = follower ? follower.expected.slice(follower.index, follower.index + 4) : [];
    if (!next.some((n) => n.midi === m || Math.abs(n.midi - m) === 12 || (n.chord && n.chord.includes(m)))) return;
    hush();
  }
  lastNoteAt = performance.now();
  if (ev.note.technique === 'pick') { heard.push(ev.note.midi); if (heard.length > 12) heard.shift(); checkCatch = true; }
}

/** Several wrong notes in a row: they probably jumped somewhere else. Find where. */
function findMe() {
  const list = follower.expected;
  const prefer = zoomed() ? { start: scope.start, end: scope.end } : null;
  // 5 of the last 6 notes is safer (a wrong note among them is fine); 4 in a row if that finds nothing
  let k = locate(heard, list, follower.index, { need: 6, minMatch: 5, prefer });
  if (k < 0) k = locate(heard, list, follower.index, { prefer });
  if (k < 0 || k === follower.index || k >= list.length) return;
  // while teaching, a few fumbled notes shouldn't throw you out of the bit: only leave it
  // when the last 8 notes clearly match somewhere else
  if (lesson && onSong() && (k <= lesson.full.start - MOVE_ON_NOTES || k > lesson.full.end + MOVE_ON_NOTES)) {
    const sure = locate(heard, list, follower.index, { need: 8, minMatch: 8 });
    if (sure < 0 || (sure > lesson.full.start - MOVE_ON_NOTES && sure <= lesson.full.end + MOVE_ON_NOTES)) { wrongRun = 0; return; }
    k = sure;
  }
  moveTo(k);
}

/**
 * On every clear pluck: do the last few notes fit somewhere else much better than where I think
 * you are? Then you jumped (usually back to an earlier bit, to have another go): follow you there
 * at once, without waiting for wrong notes to pile up. Returns true if it moved.
 */
function stillHere() {
  if (!follower || follower.done || playback) return false;
  const list = follower.expected;
  const prefer = zoomed() ? { start: scope.start, end: scope.end } : null;
  let k = relocate(heard, list, follower.index, { need: 6, minMatch: 5, prefer });
  if (k < 0 || k >= list.length) return false;
  // while teaching, stay in the bit unless the notes clearly say you left it (as in findMe)
  if (lesson && onSong() && (k <= lesson.full.start - MOVE_ON_NOTES || k > lesson.full.end + MOVE_ON_NOTES)) {
    const sure = relocate(heard, list, follower.index, { need: 8, minMatch: 8, prefer });
    if (sure < 0 || (sure > lesson.full.start - MOVE_ON_NOTES && sure <= lesson.full.end + MOVE_ON_NOTES)) return false;
    k = sure;
  }
  moveTo(k);
  lastHitAt = performance.now(); pausedSeen = false;
  return true;
}

/** Follow you from note k on (you just played the few notes before it). */
function moveTo(k) {
  follower.restart(k);
  wrongRun = 0;
  entered = null; // jumped in mid-section: that section's pass doesn't count...
  // ...unless the notes it matched on were the start of a section (you went back to the top of it)
  // (it takes a few notes to be sure, so "the start" = within the last few notes)
  const near = (start) => start >= k - 8 && start <= k - 4;
  const sec = onSong() ? sectionAt(song, k - 4) : null;
  const s0 = sec && near(sec.start) ? sec.start : zoomed() && near(scope.start) ? scope.start : k - 4;
  for (let i = Math.max(0, s0); i < k; i++) Object.assign(follower.stats[i], { tries: 1, wrong: [], partials: 0, missed: false, hitTime: follower.det.time, located: true });
  if (sec && sec.start === s0) entered = { sec, clean: true };
  if (zoomed() && s0 === scope.start) focus.entered = true;
  const zr = lesson ? lesson.full : scope;
  if (zoomed() && onSong() && (k < zr.start - MOVE_ON_NOTES || k > zr.end + MOVE_ON_NOTES)) {
    const to = sectionAt(song, k);
    zoomOutLater(`Looks like you moved${to ? ` to ${to.name}` : ''}, so I zoomed back out.`);
  }
  redraw();
}

function wholeDone() {
  progress.wholeRun(); save(); runNo++;
  bud('End of the song. 🎉', '', 'win', { speak: false });
  follower.restart(0); entered = null; skipped = new Set(); heard = [];
  redraw();
}

/** Fell behind: the note-by-note check missed notes you did play. Catch up to where the last few notes say you are. */
function tryCatchUp() {
  if (!follower || follower.done || playback) return;
  const i = follower.index;
  const fs = FS();
  const k = catchUp(heard, follower.expected, i, { need: fs.catchNeed, ahead: fs.catchAhead });
  if (k < 0) return;
  const from = k - fs.catchNeed; // the notes it matched on: you played these
  for (let j = i; j < k; j++) {
    const st = follower.stats[j];
    st.tries++;
    if (j >= from) { Object.assign(st, { hitTime: follower.det.time, located: true }); flashAt.set(j, performance.now()); }
    else if (fs.slips) st.missed = true; else st.unheard = true;
  }
  follower.restart(k);
  wrongRun = 0; lastHitAt = performance.now(); pausedSeen = false;
  for (let j = i; j < k; j++) played(j);
  if (follower.done) { onFollow({ type: 'done' }); return; }
  redraw();
}

// ---------- voice ----------
function onSpeech(text, alts, typed = false) {
  const heardAs = alts && alts.length ? alts : [text];
  // what the best transcript says, as a plain command (no guessing from the other versions yet)
  const cBest = parseCommand(heardAs[0], song);
  let c = null;
  for (const t of heardAs) { c = parseCommand(t, song); if (c) { text = t; break; } }
  const shown = text.trim().replace(/[<>&]/g, esc);
  // with Claude connected: questions, anything it doesn't know, and progress/timing go to Claude;
  // plain commands ("zoom in on riff 2", "whole song", "stop") still run at once
  const words = text.trim().split(/\s+/).length;
  const question = /\?\s*$/.test(text) || /^(why|what|how|which|where|when|can|could|should|would|is|are|do|does|did|explain|help|tell|i'm lost|im lost|i am lost)\b/i.test(text.trim());
  // Spoken phrases are often half-heard over the guitar: with Claude connected, only a short phrase
  // that clearly is a command runs on its own; anything else goes to Claude with every version heard.
  const fuzzyVoice = !typed && (!cBest || words > 6);
  if (hasKey() && (!c || fuzzyVoice || ['progress', 'timing'].includes(c.cmd) || (question && words >= 4))) {
    if (!c && !typed && words < 2) { dropLive(); return; }
    $('hearing').textContent = '';
    const said = (typed ? text : heardAs[0]).trim();
    addMsg('you', typed ? shown : said.replace(/[<>&]/g, esc));
    hush();
    askBrain(said, !typed, typed ? [] : heardAs.slice(1));
    return;
  }
  if (!c) {
    if (!typed) {
      // shown, faded: not a command (with Claude connected it would have gone to Claude)
      const el = addMsg('you', shown, 'unknown');
      el.title = hasKey() ? 'Not a command' : 'Not a command I know. Connect Claude (🧠) so I can understand anything.';
      return;
    }
    addMsg('you', shown);
    replying = true;
    bud('Sorry, I didn’t get that.', 'Try “zoom in on riff 2”, “bars 5 to 8”, “whole song” or “how am I doing?”. Or connect Claude (🧠 above) so I can understand anything.');
    replying = false;
    return;
  }
  $('hearing').textContent = '';
  addMsg('you', shown);
  hush();
  asReply(() => run(c));
}

// ---------- Buddy's brain (Claude) ----------
function noteSlips(at) { for (const i of at) { const b = song.bars[i]; if (b) slipBars.set(b, (slipBars.get(b) || 0) + 1); } if (!lesson) spotSlips(at); }

/** What Claude gets to see about the session right now. */
function brainState() {
  const at = listening ? curAbs() : -1;
  const sec = onSong() && at >= 0 ? sectionAt(song, at) : null;
  const parts = song.partNames.map((n) => {
    const p = progress.parts[n] || {};
    const rec = recent.get(n) || [];
    return { name: n, passes: p.runs || 0, clean_passes: p.clean || 0, clean_in_a_row: p.streak || 0, learned: !!p.learned,
      last_passes_this_session: rec.map((c) => (c ? 'clean' : 'shaky')) };
  });
  const slips = [...slipBars.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([bar, n]) => ({ bar, part: (sectionAt(song, song.bars.indexOf(bar)) || {}).name, slips: n }));
  return {
    listening, playing_right_now: playingNow(),
    where_he_is: at >= 0 ? { part: sec ? sec.name : null, bar: view.bars[at], next_note: view.notes[at] ? `${view.notes[at].string} string fret ${view.notes[at].fret}` : null } : 'not listening yet',
    zoomed_in_on: zoomed() ? scope.label : null,
    teaching: lesson ? lesson.summary() : null,
    zoomed_passes: zoomed() ? { passes: focus.passes, clean_in_a_row: focus.clean } : null,
    parts, bars_that_slipped_most_this_session: slips,
    timing_last_pass: [...timing.entries()].map(([k, t]) => ({ part: k, timing: t ? timingWords(t) : 'unclear' })),
    today: progress.today(),
  };
}

let brainBusy = false;
async function askBrain(said, voice, otherHearings = []) {
  if (brainBusy) { $('hearing').textContent = 'still thinking about your last question…'; return; }
  brainBusy = true;
  const wait = addMsg('bud', '<span class="typing" aria-label="thinking"><i></i><i></i><i></i></span>', 'wait');
  transcript.pop(); // the placeholder isn't part of the conversation
  let r;
  try { r = await think({ song, state: brainState(), transcript: transcript.slice(0, -1), said, voice, otherHearings }); }
  catch (e) { wait.remove(); brainBusy = false; bud(whyFailed(e), '', '', { speak: false }); if (e && e.status === 401) showKeyForm(); return; }
  wait.remove(); brainBusy = false;
  const acts = { zoom_part: { cmd: 'zoom', part: r.part }, zoom_bars: { cmd: 'zoom', bars: [r.bar_from, r.bar_to || r.bar_from] }, whole_song: { cmd: 'whole' },
    from_top: { cmd: 'top' }, again: { cmd: 'again' }, play_demo: { cmd: 'hear' }, play_slow: { cmd: 'slow' }, next_part: { cmd: 'next' }, prev_part: { cmd: 'prev' }, add_part_before: { cmd: 'build' },
    teach_part: { cmd: 'teach', part: r.part }, teach_bars: { cmd: 'teach', bars: [r.bar_from, r.bar_to || r.bar_from] } };
  // the guitar wins: if he started playing while Claude thought, the reply is shown but not said
  const speakIt = !playingNow();
  // teaching starts with its own "Bars 2–3: notes. Play it." line, so don't say it twice
  if (r.say && !/^teach_/.test(r.action)) bud(esc2(r.say).replace(TAB_NOTES_RE, (m) => `<span class="tn">${m}</span>`), '', '', { speak: speakIt });
  const a = acts[r.action];
  if (a && !((a.cmd === 'zoom' || a.cmd === 'teach') && a.part && !song.partNames.includes(a.part) && !(song.extra || []).includes(a.part))) {
    // a demo waits until Buddy has finished talking (or 8 s)
    const go = () => run(a);
    if (a.cmd === 'hear' || a.cmd === 'slow') { const t0 = performance.now(); const tick = () => (speaking && performance.now() - t0 < 8000 ? setTimeout(tick, 200) : go()); tick(); } else go();
  }
}
const esc2 = (t) => String(t).replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c]);

function showKeyForm() {
  if (document.getElementById('keyForm')) return;
  const el = addMsg('bud', `Connect Claude to make me smarter.<div class="sub">Paste your Anthropic API key (from console.anthropic.com → API keys). It stays in this browser only and is sent only to Anthropic. Each question costs a fraction of a cent.</div>
    <form id="keyForm" class="keyform"><input id="keyIn" type="password" placeholder="sk-ant-…" autocomplete="off" aria-label="Anthropic API key"><button class="primary">Save</button>${hasKey() ? '<button type="button" id="keyOff">Disconnect</button>' : ''}</form>`, 'ask');
  transcript.pop();
  el.querySelector('#keyForm').onsubmit = (e) => {
    e.preventDefault();
    const k = el.querySelector('#keyIn').value.trim();
    if (!/^sk-ant-/.test(k)) { el.querySelector('#keyIn').value = ''; el.querySelector('#keyIn').placeholder = 'That doesn’t look like a key (sk-ant-…)'; return; }
    setKey(k); el.classList.add('answered'); el.querySelector('#keyForm').remove(); brainBadge();
    bud('Claude is connected. Ask me anything about the song.', 'Try “I’m lost in riff 2” or “what should I work on?”.', '', { speak: false });
  };
  const off = el.querySelector('#keyOff');
  if (off) off.onclick = () => { setKey(''); el.querySelector('#keyForm').remove(); brainBadge(); bud('Claude disconnected. Your key is removed from this browser.', '', '', { speak: false }); };
}
function brainBadge() { $('brain').textContent = hasKey() ? '🧠 Claude ✓' : '🧠 Connect Claude'; $('brain').classList.toggle('on', hasKey()); }

function sectionStart() { return (sectionAt(song, Math.max(0, curAbs())) || { start: 0 }).start; }

function run(c) {
  switch (c.cmd) {
    case 'yes': if (!takeOffer() && !answer(true)) { if (hasKey()) askBrain(transcript[transcript.length - 1]?.text || 'yes', true); else bud('Nothing to say yes to right now. Just play.'); } break;
    case 'no': if (offer && spots.includes(offer)) { removeSpot(offer); bud('OK. Carry on.'); } else if (!answer(false)) { if (hasKey()) askBrain(transcript[transcript.length - 1]?.text || 'no', true); else bud('OK.'); } break;
    case 'mute': hush(); setVoiceReplies(false); bud('OK, text only from now on.', 'Say “talk to me” to hear me again.'); break;
    case 'unmute': setVoiceReplies(true); bud('Sure, I’ll talk.', 'Only when you’re not playing.'); break;
    case 'whole': if (lesson) zoomOut('OK, whole song.', ''); else zoomOut(); break;
    case 'moveon': if (lesson || zoomed()) zoomOut('OK, moving on.', ''); else step(1); break;
    case 'teach': teachCmd(c); break;
    case 'top':
      if (follower) { if (!onSong()) follow(view.notes, 0); else { follower.restart(zoomed() ? scope.start : 0); entered = null; skipped = new Set(); } }
      bud(zoomed() ? `From the start of ${scope.label}.` : 'From the top.'); redraw(); break;
    case 'again':
      if (follower) { follower.restart(zoomed() ? scope.start : onSong() ? sectionStart() : 0); entered = null; skipped = new Set(); }
      bud('Again.'); redraw(); break;
    case 'zoom': zoom(c); break;
    case 'hear': hear(false); break;
    case 'slow': hear(true); break;
    case 'stop': hush(); stopPlayback(); bud('Stopped.', '', '', { speak: false }); redraw(); break;
    case 'progress': showProgress(); break;
    case 'timing': showTiming(); break;
    case 'next': case 'prev': endLesson(); step(c.cmd === 'next' ? 1 : -1); break;
    case 'build': buildUp(); break;
    case 'skip': skipNote(); bud('Counted.'); break;
  }
}

function zoom(c) {
  if (c.part) { if (!zoomTo({ kind: 'part', name: c.part })) bud(`There’s no ${c.part} in this song.`); return; }
  if (c.bars) { if (!zoomTo({ kind: 'bars', from: c.bars[0], to: c.bars[1] })) bud(`There’s no bar ${c.bars[0]}.`, `This song has ${song.bars[song.bars.length - 1]} bars.`); return; }
  // "that part": the bars that slipped most lately, else the part you're in
  const tb = troubleBars(song, lastSlipAt);
  if (tb) { zoomTo({ kind: 'bars', from: tb[0], to: tb[1] }); return; }
  const here = onSong() ? sectionAt(song, Math.max(0, curAbs())) : null;
  if (here) zoomTo({ kind: 'part', name: here.name });
  else bud('Which part? Say “zoom in on riff 2”, or click a part.');
}

function step(dir) {
  const names = song.partNames;
  let k = names.indexOf(scope.kind === 'part' ? scope.name : (sectionAt(song, Math.max(0, curAbs())) || {}).name);
  k = Math.max(0, Math.min(names.length - 1, (k < 0 ? 0 : k + dir)));
  zoomTo({ kind: 'part', name: names[k] });
}

function buildUp() {
  if (!onSong()) { bud('That part isn’t in the song order, so there’s no part before it.'); return; }
  const at = zoomed() ? scope.start : Math.max(0, curAbs());
  const first = song.sections.findIndex((s) => s.start <= at && at < s.end);
  const prev = first > 0 ? song.sections[first - 1] : null;
  if (!prev) { bud('This is already the start of the song.'); return; }
  const cur = song.sections[first];
  const names = zoomed() && scope.kind === 'span' ? [prev.name, ...scope.names] : [prev.name, zoomed() ? scope.label : cur.name];
  zoomTo({ kind: 'span', start: prev.start, end: zoomed() ? scope.end : cur.end, names });
}

function showProgress() {
  const pct = Math.round(100 * progress.overall(song));
  const learned = song.partNames.filter((n) => progress.parts[n] && progress.parts[n].learned);
  const tried = song.partNames.filter((n) => !learned.includes(n) && progress.parts[n] && progress.parts[n].runs);
  const shaky = tried.filter((n) => progress.parts[n].streak === 0);
  const going = tried.filter((n) => progress.parts[n].streak > 0);
  const notYet = song.partNames.filter((n) => !progress.parts[n] || !progress.parts[n].runs);
  const d = progress.today();
  bud(`${pct}% of the song learned.`,
    (learned.length ? `Learned: ${learned.join(', ')}. ` : 'Nothing fully learned yet. ') +
    (going.length ? `Getting there: ${going.join(', ')}. ` : '') +
    (shaky.length ? `Needs work: ${shaky.join(', ')}. ` : '') +
    (notYet.length ? `Not played yet: ${notYet.join(', ')}. ` : '') +
    (d.runs ? `Today: ${d.runs} passes through parts, ${d.clean} clean${d.wholeRuns ? `, ${d.wholeRuns} whole-song runs` : ''}.` : ''), '', { keep: true });
}

function showTiming() {
  if (!song.beatAt) { bud('This song has no rhythm yet, so I can’t check your timing.', 'Give it a recording or a Songsterr tab to get one.'); return; }
  if (!timing.size) { bud('Nothing to say about timing yet.', `Play a part from its start and I’ll tell you if you’re on beat. The song is about ${Math.round(song.bpm)} bpm; slower is fine, I judge against your own speed.`); return; }
  const lines = [...timing.entries()].map(([k, t]) => `${k}: ${timingWords(t)}`);
  bud('Your timing so far:', lines.join('<br>'), '', { keep: true });
}

function skipNote() {
  if (!follower || !listening || follower.done) return;
  skipped.add(follower.current.index);
  const was = curAbs();
  follower.index++; follower.pending = []; follower.hold = null; follower.lastHitT = follower.det.time;
  played(was);
  if (follower.done) { onFollow({ type: 'done' }); return; }
  redraw();
}

// ---------- hearing it ----------
function stopPlayback() { if (playback) { playback.stop(); playback = null; playingIdx = -1; muted = false; } }
async function hear(slow, whole = false) {
  if (playback) { stopPlayback(); redraw(); return; }
  await audioCtx();
  let a = scope.start, b = scope.end;
  if (whole) { if (!onSong()) zoomOut(''); a = 0; b = song.notes.length; }
  else if (!zoomed()) { const s = sectionAt(song, Math.max(0, curAbs())) || song.sections[0]; a = s.start; b = s.end; }
  const list = view.notes.slice(a, b);
  // in rhythm when the song has one: each note lasts until the next note's beat
  const at = view.beatAt;
  let beats = null, sec = slow ? 0.6 : 0.3;
  if (at) {
    const endBeat = b < at.length ? at[b] : view.totalBeats;
    beats = list.map((_, k) => (k + 1 < list.length ? at[a + k + 1] : endBeat) - at[a + k]);
    sec = (60 / view.bpm) * (slow ? 1 / 0.6 : 1);
  }
  const what = whole ? 'the whole song' : lesson && (a !== lesson.full.start || b !== lesson.full.end) ? 'these notes' : zoomed() ? scope.label : (sectionAt(song, a) || {}).name || 'it';
  hush();
  bud(`Playing ${what}${slow ? ' slowly' : ''}${at ? ` in rhythm (${Math.round(60 / sec)} bpm)` : ''}…`, 'Say “stop” to stop.', '', { speak: false });
  muted = true; // the speakers aren't you playing
  playback = playNotes(ctx, list, {
    secPerNote: sec, beats,
    onNote: (i) => { playingIdx = list[i].index; renderTab(); },
    onEnd: () => {
      playback = null; playingIdx = -1; muted = false;
      if (follower && listening) { follower.restart(a); entered = null; }
      bud('Your turn.', '', '', { speak: false });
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
  } catch { bud('The microphone is blocked.', 'Allow it in the address bar and press Start again.', 'ask'); return; }
  await audioCtx();
  const node = new AudioWorkletNode(ctx, 'mic-tap');
  ctx.createMediaStreamSource(stream).connect(node);
  let peak = 0;
  follower = new TabFollower({ sampleRate: ctx.sampleRate, expected: view.notes, tuning,
    onEvent: (ev) => { if (ev.type === 'hit') noteLevel(ev.time); onFollow(ev); }, detector: { aboveNoiseDb: 10 }, judgeAhead: FS().judgeAhead });
  follower.det.onEvent = onDetectorEvent;
  if (zoomed()) follower.restart(scope.start);
  node.port.onmessage = (e) => {
    const x = e.data;
    for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]));
    // nothing goes in while the speakers play a demo. While Buddy talks the mic stays on, so
    // you can cut in by playing (it stops talking); its voice is kept out in onFollow/onDetectorEvent.
    follower.process(muted ? new Float32Array(x.length) : x);
    if (checkCatch) { checkCatch = false; if (!stillHere()) tryCatchUp(); }
    if (ears) ears.feed(x);
  };
  setInterval(() => { $('meterFill').style.width = Math.min(100, 100 * Math.sqrt(peak)) + '%'; peak *= 0.5; }, 150);
  setInterval(() => {
    if (showEarsTick) showEarsTick();
    runQuietJobs();
    if (listening && lastHitAt && !pausedSeen && !playback && performance.now() - lastHitAt > PAUSE_SEC * 1000) onPause();
    // a reply that waited for you to stop playing
    if (sayLater && !playingNow() && !speaking && !playback) {
      if (performance.now() - sayLater.at < SAY_STALE_SEC * 1000) speakNow(sayLater.t); else sayLater = null;
    }
  }, 300);
  listening = true;
  $('start').textContent = '🎙 Listening';
  $('start').disabled = true;
  let earState = '', srState = '', srAt = 0;
  const SR_ERR = { network: 'can’t reach the speech service', 'audio-capture': 'can’t get the mic for voice', 'language-not-supported': 'language not supported' };
  const showEars = () => {
    const err = srState.startsWith('error:') ? srState.slice(6) : '';
    if (ears && err) { $('voiceState').innerHTML = `<span class="warn">· voice: ${SR_ERR[err] || err}, retrying</span>`; return; }
    if (ears && srState === 'speech' && performance.now() - srAt < 4000) { $('voiceState').innerHTML = '<span class="on">· 🎙 hearing you…</span>'; return; }
    $('voiceState').innerHTML = !ears ? '· no voice in this browser (use Chrome or Edge), type instead'
      : earState.startsWith('loading') ? `<span class="on">· 🎙 listening</span> <span class="muted">(Whisper ${earState.replace("loading", "").trim() || "loading"})</span>`
      : earState === 'ready' ? '<span class="on">· 🎙 listening</span> <span class="muted">(Whisper)</span>' : '<span class="on">· 🎙 listening</span>';
  };
  ears = startEars({
    sampleRate: ctx.sampleRate,
    onText: (t, alts) => onSpeech(t, alts),
    // you talking over Buddy: Buddy stops (its own voice coming back is filtered by isEcho)
    onInterim: (t) => { if (t) { if (speaking && !isEcho(t)) hush(); showLive(t); } },
    onBlocked: () => { $('voiceState').textContent = '· voice blocked, type instead'; },
    ignore: isEcho,
    onStatus: (st) => { earState = st; if (ears) showEars(); },
    onState: (st) => { srState = st; srAt = performance.now(); if (ears) showEars(); },
  });
  showEars();
  showEarsTick = () => { if (srState === 'speech' && performance.now() - srAt >= 4000) { srState = 'on'; showEars(); } };
  bud('Listening. Play from anywhere.', '', '', { speak: true });
  if (!hasKey()) showKeyForm();
  redraw();
}

// ---------- buttons ----------
document.addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (t && t.dataset.part) { addMsg('you', `(clicked ${t.dataset.part})`); asReply(() => zoomTo({ kind: 'part', name: t.dataset.part })); }
});
$('start').onclick = startMic;
$('mute').onclick = () => setVoiceReplies(!voiceReplies);
$('brain').onclick = showKeyForm;
$('resetProgress').onclick = () => {
  clearProgress(); clearSpots(); progress = new Progress(null); recent = new Map(); focus = { entered: false, passes: 0, clean: 0, rough: 0 }; slipBars = new Map(); partPasses = new Map();
  bud('Progress reset. Fresh start.', '', '', { speak: false }); redraw();
};
brainBadge();
function setFollowStyle(k) {
  followStyle = k; localStorage.setItem('gb-follow-style', k);
  if (follower) follower.o.judgeAhead = FS().judgeAhead;
  for (const b of $('followStyle').querySelectorAll('button')) b.classList.toggle('on', b.dataset.style === k);
  if (song) redraw();
}
$('followStyle').innerHTML = Object.entries(FOLLOW_STYLES).map(([k, v]) => `<button data-style="${k}">${v.label}</button>`).join('');
$('followStyle').onclick = (e) => { const b = e.target.closest('button'); if (b) setFollowStyle(b.dataset.style); };
setFollowStyle(followStyle);
$('say').onsubmit = (e) => { e.preventDefault(); const t = $('sayText').value.trim(); if (!t) return; $('sayText').value = ''; onSpeech(t, null, true); };
function setTeachStyle(k) {
  teachStyle = k; localStorage.setItem('gb-teach-style', k);
  for (const b of $('teachStyle').querySelectorAll('button')) b.classList.toggle('on', b.dataset.style === k);
}
$('teachStyle').innerHTML = '<span class="seglabel">Teach</span>' + Object.entries(TEACH_STYLES).map(([k, v]) => `<button data-style="${k}">${v.label}</button>`).join('');
$('teachStyle').onclick = (e) => {
  const b = e.target.closest('button'); if (!b) return;
  setTeachStyle(b.dataset.style);
  // switching mid-lesson restarts the lesson on the same bit in the new style
  if (lesson) { const f = lesson.full; asReply(() => startLesson({ start: f.start, end: f.end, label: f.label })); }
};
setTeachStyle(teachStyle);
$('song').onchange = () => { history.replaceState(null, '', `?song=${encodeURIComponent(DEFS[$('song').value].title)}`); loadSong(+$('song').value); };

loadSong(+$('song').value);
{ const v = document.querySelector('meta[name=version]'); if (v) $('ver').textContent = 'version ' + v.content; }

// for tests in the browser
window.__practice = { get heard() { return heard; }, noteSlips, get spots() { return spots; }, teach, get lesson() { return lesson; }, get partPasses() { return partPasses; }, get pendingOffer() { return pendingOffer; }, get runNo() { return runNo; }, get teachStyle() { return teachStyle; }, setTeachStyle, run, onSpeech, setFollowStyle, get followStyle() { return followStyle; }, offerFocus, get offer() { return offer; }, get speaking() { return speaking; }, get scope() { return scope; }, get progress() { return progress; }, get follower() { return follower; }, get song() { return song; } };
