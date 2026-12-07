// Guided lesson, taught like a video tutorial: phrase by phrase it shows you the notes and
// fingers and plays the phrase, tells you the one idea in it, then listens while you copy it.
// Phrases are joined up, then the whole song, then 3 good run-throughs and it's learned.
// It listens quietly and gives the benefit of the doubt; a spot that keeps failing gets
// slowed down and built back up.
import { TabFollower, TuningEstimator, parseTab, summariseRun, STRING_NAMES, midiToName as midiName } from '../src/index.js';
import { barNumbers, pickFocus, rhythmIssues, moveTip } from '../src/lesson.js';
import { teachPhrase, lessonPlan, fingerFor } from '../src/teach.js';
import { splitPhrases } from '../src/sections.js';
import { SONGS } from './songs.js';
import { drawFretboard, likelyPosition } from './fretboard.js';
import { playNotes } from './playback.js';
import { startVoice, SAY } from './voice.js';

const $ = (id) => document.getElementById(id);
const ORD = { 1: '1st', 2: '2nd', 3: '3rd', 4: '4th', 5: '5th', 6: '6th' };
const CLEAN_NEEDED = 2;
const tuning = new TuningEstimator();

let ctx = null, follower = null, listening = false, muted = false;
let song = null, tabText = '', notes = [], bars = [], beats = null, phrases = [], plan = [], at = 0, tries = 0, taught = null;
let phase = 'intro';          // intro | teach | drill | carry | learn | done
let slice = [];
let skipped = new Set(), cleared = new Set();
let focus = null, clean = 0, stage = 'watch', speedMisses = 0, refPace = null;
let fullRuns = 0, bumps = new Set(), heardWrong = [], back = null;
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
      else if (k == null && phase !== 'done' && phase !== 'intro') cls.push(cleared.has(m.i) ? 'learnt' : 'dim');
      else if (k != null && k === cur) cls.push('cur');
      else if (k != null && cur >= 0 && k < cur) cls.push('done');
      else if (phase === 'done') cls.push('done');
      if (phase === 'learn' && bumps.has(m.i)) cls.push('bump');
      if (inFocus(m.i) || (phase === 'teach' && taught && taught.newNotes.includes(m.i))) cls.push('focus');
      html += `<span class="${cls.join(' ')}">${esc(l.slice(c, c + m.len))}</span>`;
      c += m.len - 1;
    }
    return html;
  }).join('\n');
}

function drawBoard() {
  const n = playingIdx >= 0 ? notes[playingIdx] : listening && follower && follower.current;
  const also = n && n.shape ? n.shape.slice(1).map((p) => ({ string: p.string, fret: p.fret, label: midiName(p.midi) })) : [];
  const showShape = phase === 'teach' || phase === 'drill';
  const ghosts = showShape ? slice.filter((x) => x !== n && !(n && x.string === n.string && x.fret === n.fret)).map((x) => ({ string: x.string, fret: x.fret, finger: x.fret >= 1 && x.fret <= 4 ? x.fret : null })) : [];
  drawFretboard($('board'), { ghosts, target: n ? { string: n.string, fret: n.fret, finger: n.fret >= 1 && n.fret <= 4 ? n.fret : null, label: n.shape ? midiName(n.shape[0].midi) : n.name.replace(/-?\d+$/, ''), also } : null, played: playingIdx >= 0 ? null : played });
}

function showNext() {
  drawBoard();
  if (playingIdx >= 0) { $('next').textContent = 'Listen…'; return; }
  const n = listening && follower && follower.current;
  if (!n) { $('next').textContent = ''; return; }
  const one = (s, f) => `${ORD[s]} string (${STRING_NAMES[s]}), ${f === 0 ? 'open' : 'fret ' + f}`;
  const where = n.shape ? n.shape.map((p) => one(p.string, p.fret)).join(' + ') + ' together' : one(n.string, n.fret);
  const f = fingerFor(n);
  $('next').textContent = `${where}${f ? ` · ${f} finger` : ''} · ${n.shape ? n.shape.map((p) => midiName(p.midi)).join(' + ') : n.name.replace(/-?\d+$/, '')}`;
}

function redraw() { renderTab(); showNext(); }

function steps() {
  const names = plan.filter((x) => x.kind !== 'whole').map((x) => (x.kind === 'join' ? `${bars[x.start]}–${bars[x.end - 1]} together` : `Bars ${bars[x.start]}–${bars[x.end - 1]}`));
  names.push('3 good run-throughs');
  const now = phase === 'learn' || phase === 'carry' ? names.length - 1 : phase === 'done' ? names.length : phase === 'intro' ? -1 : Math.min(at, names.length - 1);
  $('steps').innerHTML = names.map((t, i) => `<li class="${i === now ? 'now' : i < now ? 'did' : ''}">${t}</li>`).join('');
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
  if (playback) playback.stop();
  song = SONGS[i];
  tabText = song.tab;
  notes = parseTab(tabText).notes;
  beats = song.beats && song.beats.length === notes.length ? song.beats : null;
  bars = barNumbers(tabText, notes);
  phrases = splitPhrases(notes, tabText);
  plan = lessonPlan(phrases);
  phase = 'intro'; at = 0; focus = null; taught = null; fullRuns = 0; bumps = new Set(); back = null; refPace = null;
  skipped = new Set(); cleared = new Set(); played = null;
  slice = [];
  if (follower) { startStep(0); return; }
  coach('', `Let's learn ${songName()}, a bit at a time.`,
    `<p>For each phrase I'll show you the notes and fingers and play it for you. Then it's your turn, and I'll just listen.</p>` +
    `<p class="muted">${phrases.length} phrases, then the whole song.</p>`,
    `<button id="go" class="primary big">▶ Start the lesson</button> <button id="know" class="link">I already know it, just listen</button>`);
  redraw();
}

const songName = () => song.title.replace(/\s*[(–].*$/, '').trim();
function noteName(i) { return notes[i].name.replace(/-?\d+$/, ''); }
const fingerOf = (n) => fingerFor(n) || '';
const span = (st) => `bars ${bars[st.start]}–${bars[st.end - 1]}`;

function chipsFor(list, keys = []) {
  return list.map((x) => `<span class="chip${keys.includes(x.index) ? ' key' : ''}"><b>${noteName(x.index)}</b> ${STRING_NAMES[x.string]} ${x.fret === 0 ? 'open' : 'fret ' + x.fret}${fingerOf(x) ? ` · ${fingerOf(x)}` : ''}${beats && beats[x.index] !== 1 ? ` · ${beatsLabel(beats[x.index])}` : ''}</span>`).join('<span class="arrow">→</span>');
}

// --- Teach a step: watch (it shows and plays it), then your turn
function startStep(i, lead = '') {
  if (playback) playback.stop();
  at = i; tries = 0; focus = null; back = null;
  const st = plan[i];
  if (!st) return;
  if (st.kind === 'whole') { startLearn(`${lead ? lead + ' ' : ''}Now the whole song, start to finish.`); return; }
  phase = 'teach';
  slice = notes.slice(st.start, st.end);
  if (st.kind === 'join') {
    taught = { label: span(st), points: [], newNotes: [], repeatOf: null };
    stage = 'copy';
    coach('', `${lead ? lead + ' ' : ''}Now join them: ${span(st)} together.`,
      `<p>Same notes you just learned, back to back. Don't stop between the two bits; if you slip, just keep going.</p>`,
      `<button id="show">▶ Show me</button> <button id="onwards" class="link">Skip ahead</button> <span id="drillMsg"></span>`);
    listenTo(slice);
    return;
  }
  taught = teachPhrase(notes, beats, bars, phrases, st.k);
  const repeat = taught.repeatOf != null;
  coach('', `${lead ? lead + ' ' : ''}${taught.label}: ${repeat ? 'you know this one' : 'watch first'}.`,
    taught.points.map((t) => `<p>${t}</p>`).join('') + (repeat ? '' : `<p class="notes">${chipsFor(slice, taught.newNotes)}</p>`),
    `<button id="show">▶ Show me${repeat ? '' : ' again'}</button> <button id="onwards" class="link">Skip ahead</button> <span id="drillMsg"></span>`);
  if (repeat) { yourTurn(); return; }
  stage = 'watch';
  demo(slice, yourTurn);
}

function yourTurn() {
  stage = 'copy';
  msg(`<b>Your turn.</b> Play ${taught ? taught.label.toLowerCase() : 'it'} at your own pace. I'm listening.`);
  listenTo(slice);
}

// play a list of notes in rhythm while the neck shows each note and finger
function demo(list, then) {
  if (playback) playback.stop();
  listening = false;
  audioCtx().then(() => {
    muted = true;
    playback = playNotes(ctx, list, {
      secPerNote: beats ? 0.62 : 0.8,
      beats: beats ? list.map((n) => beats[n.index]) : null,
      onNote: (i) => { playingIdx = list[i].index; redraw(); },
      onEnd: () => { playback = null; playingIdx = -1; muted = false; redraw(); if (then) then(); },
    });
  });
}

function stepRunDone() {
  const st = plan[at];
  const r = summariseRun(follower.stats, skipped, { beats });
  const probs = r.notes.filter((x) => x.wrong.length || x.partials || (x.missed && !x.skipped) || x.pause);
  const off = rhythmIssues(r, beats);
  const slips = new Set([...probs.map((x) => x.index), ...off.map((x) => x.index)]);
  const leeway = st.kind === 'join' ? 2 : 1; // the mic isn't perfect: a slip or two is fine
  if (slips.size <= leeway) {
    slice.forEach((n) => cleared.add(n.index));
    if (r.pace) refPace = refPace ? Math.min(refPace, r.pace) : r.pace;
    const praise = slips.size ? 'Good.' : tries ? 'There it is.' : 'Nice.';
    startStep(at + 1, praise);
    return;
  }
  tries++;
  if (tries === 1) {
    const x = probs[0] || r.notes.find((n) => n.index === off[0].index);
    const hint = off.length && !probs.length ? `Close. Mind the rhythm: let the ${noteName(off[0].index)} ring ${off[0].kind === 'short' ? 'a little longer' : 'only briefly'}.`
      : `Close. Watch the ${noteName(x.index)}: ${notes[x.index].fret === 0 ? 'open string' : `fret ${notes[x.index].fret}${fingerOf(notes[x.index]) ? `, ${fingerOf(notes[x.index])} finger` : ''}`}.`;
    msg(`${hint} Once more, and take your time.`);
    listenTo(slice);
    return;
  }
  // keeps tripping on the same bit: zoom in, slow down, build back up
  focus = pickFocus(r, notes, bars, st.end, beats);
  focus.start = Math.max(focus.start, st.start); focus.end = Math.min(focus.end, st.end);
  back = 'step'; phase = 'drill';
  startSlow(true);
}

// --- One thing to work on: hear it again first (it may have been the mic), then slow it down and build back up.
// Each loop is "good" with a little leeway: the focus note itself must be right, one other slip is forgiven.
function loopGood(r) {
  const probs = r.notes.filter((x) => x.wrong.length || x.partials || (x.missed && !x.skipped) || x.pause);
  const off = focus.kind === 'rhythm' ? rhythmIssues(r, beats).filter((x) => x.index === focus.index || x.index === focus.index + 1) : [];
  const atFocus = probs.some((x) => x.index === focus.index) || off.length > 0;
  return { ok: !atFocus && probs.length <= 1, atFocus, off, probs };
}

function startSlow(first) {
  stage = 'slow'; clean = 0;
  const list = notes.slice(focus.start, focus.end);
  const chips = chipsFor(list, [focus.index]);
  coach('focus', first ? `This bit keeps tripping you up. Let's slow it right down.` : focus.title,
    `<p class="notes">${chips}</p>${first && focus.why ? `<p>${focus.why.replace(/^I heard/, 'I keep hearing')}</p>` : ''}<p class="tip">${focus.tip}</p>` +
    `<p>Play it <b>slowly</b>, one note at a time, letting each one ring. Speed doesn't matter yet. ${CLEAN_NEEDED} good ones and we'll build it back up. <span class="dots" id="dots"></span></p>`,
    `<button id="hear">▶ Hear it slowly</button> <button id="onwards" class="link">Skip this</button> <span id="drillMsg"></span>`);
  dots();
  listenTo(list);
}

function startSpeed() {
  stage = 'speed'; clean = 0;
  coach('focus', `Good. Now a bit closer to your normal speed.`,
    `<p>Same ${focus.end - focus.start} notes, at about your normal pace. One good one and we're done here. <span class="dots" id="dots"></span></p>`,
    `<button id="hear">▶ Hear it</button> <button id="onwards" class="link">Skip this</button> <span id="drillMsg"></span>`);
  dots(1);
  listenTo(notes.slice(focus.start, focus.end));
}
const beatsLabel = (b) => ({ 0.5: '½ beat', 1: '1 beat', 1.5: '1½ beats', 2: '2 beats' }[b] || `${b} beats`);

function dots(need = CLEAN_NEEDED) { const d = $('dots'); if (d) d.innerHTML = Array.from({ length: need }, (_, i) => `<b class="${i < clean ? 'full' : ''}"></b>`).join(''); }
function msg(html) { const m = $('drillMsg'); if (m) m.innerHTML = html; }

function drillRunDone() {
  const r = summariseRun(follower.stats, skipped, { beats });
  const g = loopGood(r);
  if (stage === 'slow') {
    if (g.ok) { clean++; dots(); if (clean >= CLEAN_NEEDED) { startSpeed(); return; } msg(`<span class="okc">That's it.</span> One more like that.`); }
    else msg(gentle(g));
  } else if (stage === 'speed') {
    const quickEnough = !refPace || !r.pace || r.pace <= 1.35 * refPace;
    if (g.ok && quickEnough) { clean = 1; dots(1); drillDone(); return; }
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

function drillDone() {
  const wasLearn = back === 'learn';
  back = null;
  if (wasLearn) startLearn(`Nice, bar ${focus.bar} is sorted. Back to the whole song.`);
  else { slice = notes.slice(plan[at].start, plan[at].end); slice.forEach((n) => cleared.add(n.index)); startStep(at + 1, `Nice, that's sorted.`); }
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
    `<p>Three good run-throughs in a row${fullRuns > 3 ? ` (${fullRuns} runs in all)` : ''}.` + (focus && focus.kind !== 'clean' ? ` And bar ${focus.bar}, the part we worked on, held up.` : '') + `</p>`,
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
  if (phase !== 'drill' && phase !== 'teach') return false;
  const zone = phase === 'teach' ? plan[at] : focus;
  const N = 4; // four notes in a row that are the song, not the loop
  heardWrong.push(midi); if (heardWrong.length > N) heardWrong.shift();
  if (heardWrong.length < N) return false;
  const loopStart = notes.slice(zone.start, zone.start + N).map((n) => n.midi).join();
  for (const k of [zone.end, 0]) {
    if (k + N > notes.length || k === zone.start) continue;
    const seq = notes.slice(k, k + N).map((n) => n.midi);
    if (seq.join() === loopStart) continue;
    if (seq.every((m, j) => m === heardWrong[j])) {
      if (playback) playback.stop();
      phase = back === 'learn' ? 'learn' : 'carry';
      coach('', `Carrying on? Go for it, I'm following.`, `<p class="muted">We can come back to bar ${bars[zone.start]} any time.</p>`, `<span id="drillMsg"></span>`);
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
    if (phase === 'teach') stepRunDone();
    else if (phase === 'drill') drillRunDone();
    else if (phase === 'carry') { notes.forEach((n) => cleared.add(n.index)); startLearn('That\u2019s the whole song.'); }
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
  else if (id === 'onwards') { if (back === 'learn') { back = null; startLearn('Back to the whole song.'); } else if (phase === 'drill' || phase === 'teach') startStep(at + 1); }
  else if (id === 'show') { const then = phase === 'teach' ? yourTurn : () => listenTo(slice); demo(slice, then); }
  else if (id === 'know') { await startMic(true); startLearn(`Go ahead and play it start to finish. I'll listen.`); }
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

async function startMic(justListen = false) {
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
    { name: 'show me', re: SAY.hear, press: ['#show', '#hear'], hint: 'show me' },
    { name: 'it missed', re: SAY.missed, press: ['#skip'], hint: 'I played it' },
    { name: 'again', re: SAY.again, press: ['#redo', '#again'], hint: 'again' },
    { name: 'next', re: SAY.next, press: ['#onwards'], hint: 'next' },
    { name: 'practise', re: SAY.practise, press: ['#loopBar'] },
  ], { hint: $('voice') });
  if (!justListen) startStep(0);
}

loadSong(+$('song').value);
{ const v = document.querySelector('meta[name=version]'); if (v) $('ver').textContent = 'version ' + v.content; }
