// Learn the whole song, the same way as bars 26–27 (learn.html): small steps chained together.
// Two bars, the next two, join them ... the whole riff; every riff; then the whole song.
// The song map shows what's learned and what's learned from memory (Learn without looking).
// Pick any bars with ?bars=28-29 or the "Any bars" box.
// Hearing: SpotListener (src/spot.js). Teaching: SpotLesson (src/spot-lesson.js). Plan: src/song-plan.js.
import { buildSong, decodeSong } from '../src/practice.js';
import { SpotListener, passageFromSong } from '../src/spot.js';
import { SpotLesson, heardAs, playText } from '../src/spot-lesson.js';
import { Memory, MEMO_STYLES } from '../src/memorize.js';
import { songPlan, stepLabel, barsText, SongProgress, evenPieces } from '../src/song-plan.js';
import { StruggleTracker } from '../src/struggle.js';
import { jumpFollow, jumpVerdicts, LiveCursor } from '../src/jump-follow.js';
import { importTab } from '../src/import-tab.js';
import { playNotes } from './playback.js';
import { RHYTHMS } from './rhythms.js';
import { BUILTIN_SONGS } from './builtin-songs.js';

const $ = (id) => document.getElementById(id);
const STORE = 'gb-practice-songs';
const qs = new URLSearchParams(location.search);

// ---------- the song ----------
function installed() { try { return JSON.parse(localStorage.getItem(STORE)) || []; } catch { return []; } }
/** Your songs, then the ones that come with the page (Bella Ciao). */
function songs() { const mine = installed(); return [...mine, ...BUILTIN_SONGS.filter((b) => !mine.some((m) => m.title === b.title))]; }
if (location.hash.startsWith('#add=')) {
  try {
    const d = decodeSong(location.hash.slice(5));
    localStorage.setItem(STORE, JSON.stringify([d, ...installed().filter((s) => s.title !== d.title)]));
    history.replaceState(null, '', location.pathname + location.search);
  } catch (e) { console.warn('could not read the song in the link', e); }
}
const wantSong = qs.get('song') || 'Gerudo';
const def = songs().find((s) => s.title.toLowerCase().includes(wantSong.toLowerCase())) || (qs.get('song') ? null : songs()[0]);
const song = def ? buildSong(def.rhythm || !RHYTHMS[def.title] ? def : { ...def, rhythm: RHYTHMS[def.title] }) : null;
const plan = song ? songPlan(song) : null;
const progress = new SongProgress(def ? def.title : '', localStorage);
const short = def ? def.title.split(' – ')[0] : '';
document.title = `Guitar Buddy · ${def ? `Learn ${short}` : 'Learn the song'}`;

// ---------- state for the step being learned ----------
let cur = null;        // plan step {id, from, to, kind, part}
let passage = null, notes = [], lesson = null, memory = null;
let memo = false, wasAllHidden = false, fading = [], justWon = false;
let tracker = null, fromAlong = false, offerBar = null; // play-along: trouble spots, and whether you came from it
let memoStyle = MEMO_STYLES[localStorage.getItem('gb-memo-style')] ? localStorage.getItem('gb-memo-style') : 'gradual';

function stepFor(from, to) {
  const id = from === to ? `${from}` : `${from}-${to}`;
  return plan.steps.find((s) => s.id === id) || { id, from, to, kind: 'custom', part: null };
}
const ALONG = () => ({ id: 'along', from: plan.song ? plan.song.from : plan.steps[0].from, to: plan.song ? plan.song.to : plan.steps[plan.steps.length - 1].to, kind: 'along', part: null });
/** A step in words: "bars 26–27" for a new bit, else its label ("Join 26–29"). */
const said = (st) => (st.kind === 'new' || st.kind === 'custom' ? barsText(st.from, st.to) : stepLabel(st));
const KIND = { along: 'Play what you know. I’ll spot what trips you up.', new: 'New bit', join: 'Join them', part: 'Whole riff', song: 'Whole song, first time through (the rest repeats)', custom: 'Your pick' };

// ---------- song map ----------
function drawMap() {
  // play order strip: every section of the song, coloured by how far its part is
  const order = $('order'); order.innerHTML = '';
  for (const sec of song.sections) {
    const part = plan.parts.find((p) => p.name === sec.name);
    const ps = progress.partStatus(part);
    const d = document.createElement('div');
    d.className = 'seg' + (ps.status === 'learned' || ps.status === 'memory' ? ' ' + ps.status : '') + (cur && cur.part === part.name ? ' here' : '');
    d.style.flex = String(sec.end - sec.start);
    d.title = `${sec.name}: ${ps.done} of ${ps.total} steps`;
    const f = document.createElement('div'); f.className = 'fill';
    f.style.width = (ps.status === 'learned' || ps.status === 'memory' ? 100 : (100 * ps.done) / ps.total) + '%';
    const s = document.createElement('span'); s.textContent = sec.name.replace('Riff ', 'R').replace('Intro', 'In');
    d.append(f, s);
    d.onclick = () => load(progress.next({ steps: part.steps }) || part.steps[part.steps.length - 1]);
    order.appendChild(d);
  }
  // one row per part: its chain of steps
  const rows = $('parts'); rows.innerHTML = '';
  const row = (name, sub, steps) => {
    const r = document.createElement('div'); r.className = 'prow';
    const n = document.createElement('div'); n.className = 'pn'; n.innerHTML = `${name}<small>${sub}</small>`;
    const c = document.createElement('div'); c.className = 'chain';
    steps.forEach((st, k) => {
      if (k) { const a = document.createElement('span'); a.className = 'arrow'; a.textContent = '›'; c.appendChild(a); }
      const b = document.createElement('button');
      const ss = progress.status(st.id);
      const spot = tracker && (st.kind === 'new' || (st.kind === 'part' && st.from === st.to)) && tracker.trouble().some((x) => x >= st.from && x <= st.to);
      b.className = `pill ${st.kind}` + (ss ? ' ' + ss : '') + (spot ? ' spot' : '') + (cur && cur.id === st.id ? ' here' : '');
      b.textContent = (ss === 'memory' ? '🧠 ' : ss ? '✓ ' : '') + stepLabel(st);
      b.title = barsText(st.from, st.to);
      b.onclick = () => load(st);
      c.appendChild(b);
    });
    r.append(n, c); rows.appendChild(r);
  };
  for (const p of plan.parts) row(p.name, barsText(p.from, p.to), p.steps);
  if (plan.song) row('Whole song', 'every riff, in order', [plan.song]);
  const all = plan.steps.length, got = plan.steps.filter((st) => progress.status(st.id)).length;
  $('progText').textContent = got ? `${got} of ${all} steps learned` : `${all} small steps to learn`;
}

// ---------- the passage: one line per 2 bars, wrapping ----------
let boxes = [];
function draw() {
  const strings = [...new Set(notes.map((n) => n.string))].sort((a, b) => a - b);
  const lines = [];
  notes.forEach((n, i) => {
    const key = cur.kind === 'along' ? n.bar : Math.floor((n.bar - cur.from) / 2); // play-along: one bar per line, packed
    if (!lines.length || lines[lines.length - 1].key !== key) lines.push({ key, idx: [] });
    lines[lines.length - 1].idx.push(i);
  });
  boxes = [];
  const wrap = $('lines'); wrap.innerHTML = '';
  for (const L of lines) {
    const line = document.createElement('div'); line.className = 'line';
    const bl = document.createElement('div'); bl.className = 'bl'; bl.textContent = `bar ${notes[L.idx[0]].bar}`;
    const cols = ['22px']; const place = []; let c = 2;
    L.idx.forEach((i, k) => {
      if (k > 0 && notes[i].bar !== notes[i - 1].bar) { cols.push('2px'); place.push({ bar: true, col: c++ }); }
      cols.push('46px'); place.push({ i, col: c++ });
    });
    const g = document.createElement('div'); g.className = 'strip'; g.style.gridTemplateColumns = cols.join(' ');
    // play-along: only the strings this bar uses (keeps the whole song short)
    const rows = cur.kind === 'along' ? strings.filter((x) => L.idx.some((i) => notes[i].string === x)) : strings;
    rows.forEach((s, r) => {
      const nm = document.createElement('div'); nm.className = 'sname'; nm.textContent = 'eBGDAE'[s - 1]; nm.style.gridRow = r + 1; nm.style.gridColumn = 1;
      g.appendChild(nm);
      for (const p of place) {
        const d = document.createElement('div'); d.style.gridRow = r + 1; d.style.gridColumn = p.col;
        if (p.bar) { d.className = 'barline'; g.appendChild(d); continue; }
        d.className = 'slot';
        if (notes[p.i].string === s) { const b = document.createElement('div'); b.className = 'note'; b.textContent = notes[p.i].fret; d.appendChild(b); boxes[p.i] = b; }
        g.appendChild(d);
      }
    });
    for (const p of place) {
      if (p.bar) continue;
      const d = document.createElement('div'); d.className = 'num'; d.textContent = p.i + 1; d.style.gridRow = rows.length + 1; d.style.gridColumn = p.col;
      g.appendChild(d);
    }
    line.append(bl, g); wrap.appendChild(line);
  }
}

function showAlong(marks = []) {
  boxes.forEach((b, i) => {
    const st = tracker.status(notes[i].bar);
    const m = marks.find((x) => x.index === i);
    b.className = 'note' + (st === 'trouble' ? ' trouble' : st === 'ok' ? ' right' : '') + (m && m.verdict === 'wrong' && st === 'trouble' ? ' wrong' : '');
    b.querySelector('.got')?.remove();
    b.firstChild.textContent = notes[i].fret;
  });
  if (reader === 'new' && cursor.shown != null && boxes[cursor.shown]) boxes[cursor.shown].classList.add('cur'); // stay where you are
  $('pieces').innerHTML = '';
}

function showRange(marks = []) {
  if (!lesson) return showAlong(marks);
  const r = lesson.range;
  boxes.forEach((b, i) => {
    const m = marks.find((x) => x.index === i);
    const hide = memo && memory.hidden.has(i) && !m && !fading.includes(i);
    b.className = 'note' + (i < r.start || i >= r.end ? ' off' : '') + (m ? ' ' + m.verdict : '') + (hide ? ' hidden' : '');
    b.querySelector('.got')?.remove();
    b.firstChild.textContent = hide ? '?' : notes[i].fret;
    if (m && m.verdict === 'wrong') { const s = document.createElement('span'); s.className = 'got'; s.textContent = `heard ${heardAs(notes[i], m.heard)}`; b.appendChild(s); }
  });
  const pc = $('pieces'); pc.innerHTML = '';
  if (lesson.pieces.length < 2) return;
  lesson.pieces.forEach((p, k) => {
    const b = document.createElement('button');
    b.textContent = p.end - p.start === notes.length ? 'All' : `${p.start + 1}–${p.end}`;
    b.className = (k === lesson.k ? 'on' : '') + (k < lesson.k || lesson.done ? ' done' : '');
    if (k < lesson.k || lesson.done) b.textContent = '✓ ' + b.textContent;
    b.onclick = () => step(lesson.goTo(k));
    pc.appendChild(b);
  });
}

// ---------- talking ----------
let voice = localStorage.getItem('gb-learn-voice') !== 'off', speaking = false;
function setVoice(on) { voice = on; localStorage.setItem('gb-learn-voice', on ? 'on' : 'off'); $('talk').textContent = on ? '🔈 Voice on' : '🔇 Voice off'; }
setVoice(voice);
function say(text, mood = '') {
  $('coach').className = mood; $('coach').textContent = text;
  if (!voice || !window.speechSynthesis) return;
  const spoken = text.replace(/→/g, ' then ').replace(/›/g, '').replace(/\b([eBGDAE])(\d+)\b/g, (m, s, f) => `${s === 'e' ? 'high E' : s} ${f}`).replace(/[🎉✓🧠]/gu, '');
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(spoken); u.rate = 1.05;
  speaking = true; u.onend = u.onerror = () => { speaking = false; };
  speechSynthesis.speak(u);
}
function hush() { speaking = false; if (window.speechSynthesis) speechSynthesis.cancel(); }

// ---------- demo ----------
let ctx = null, listener = null, demo = null, slow = false;
// Play-along reader: 'new' = "where am I?" (finds you anywhere, follows you back; src/jump-follow.js),
// 'old' = the note-by-note pointer. A switch so the two can be compared on real playing.
let reader = localStorage.getItem('gb-reader') === 'old' ? 'old' : 'new';
let alongHeard = [], alongDirty = false, tryHeard = [];
const cursor = new LiveCursor(null); // only moves the cursor when it's sure // notes heard in this play-along try (new reader)
function readerLabel() { $('readerBtn').textContent = reader === 'new' ? 'New (finds you)' : 'Old (note by note)'; }
function rangeNotes() { if (!lesson) return notes.map((n, k) => ({ ...n, index: k })); const r = lesson.range; return notes.slice(r.start, r.end).map((n, k) => ({ ...n, index: k })); }
async function hear() {
  if (!lesson) return;
  if (!ctx) ctx = new AudioContext({ latencyHint: 'interactive' });
  if (ctx.state === 'suspended') await ctx.resume();
  if (demo) demo.stop();
  hush();
  const r = lesson.range, ns = notes.slice(r.start, r.end);
  const bpm = slow ? 40 : 60;
  const beats = passage.beats ? ns.map((_, k) => { const a = passage.beats[r.start + k], b = passage.beats[r.start + k + 1]; return k + 1 < ns.length ? Math.min(1, b - a) : 1; }) : null;
  demo = playNotes(ctx, ns, { secPerNote: beats ? 60 / bpm : (slow ? 0.9 : 0.6), beats,
    onNote: (k) => { boxes.forEach((b, i) => b.classList.toggle('cur', i === r.start + k)); follow(r.start + k); },
    onEnd: () => { demo = null; boxes.forEach((b) => b.classList.remove('cur')); listener && listener.reset(); } });
}
/** Long bits wrap over several lines: keep the note being played in view (gently). */
/** Play-along: keep the bar you're playing near the middle of the screen. Only moves when it has
 *  drifted out of the middle band (so not on every note), and always smoothly. */
function centre(i) {
  const b = boxes[i]; if (!b) return;
  const line = b.closest('.line') || b, r = line.getBoundingClientRect(), h = window.innerHeight;
  const mid = r.top + r.height / 2;
  if (mid > h * 0.3 && mid < h * 0.7) return;
  window.scrollTo({ top: window.scrollY + mid - h / 2, behavior: 'smooth' });
}
function follow(i) { const b = boxes[i]; if (b && notes.length > 24) b.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }

function fadeOut() {
  const list = fading; if (!list.length) return;
  list.forEach((i) => boxes[i] && boxes[i].classList.add('fading'));
  setTimeout(() => { fading = []; if (!listener || !listener.heard().length) showRange(); }, 1600);
}

function memoLine() {
  if (!memo || !lesson) { $('memoNote').textContent = ''; return; }
  const r = lesson.range; const h = memory._in(r).length;
  $('memoNote').textContent = memory.warmingUp(r) ? '🧠 First, once with every note showing.'
    : `🧠 From memory: ${h} of ${r.end - r.start} notes hidden` + (h === r.end - r.start ? ' (all of them!)' : '');
}

function step(s) {
  if (!s) return;
  if (memo) memory.enter(lesson.range);
  memoLine();
  if (listener) listener.setNotes(rangeNotes());
  showRange(s.marks || []);
  fadeOut();
  say(s.say, s.mood || '');
  if (s.demo && ctx) {
    const wait = () => { if (speaking) return setTimeout(wait, 200); if (!listener || !listener.heard().length) hear(); };
    setTimeout(wait, 300);
  }
}

/** A try: memory first, then the lesson; a finished lesson marks the step learned on the map. */
function afterTry(t) {
  const r = lesson.range;
  wasAllHidden = memo && memory.allHidden(r);
  const marks = t.verdicts.map((v) => ({ index: r.start + v.index, verdict: v.verdict }));
  const mem = memo ? memory.tried(r, marks, t) : { revealed: [], hid: [] };
  const wasDone = lesson.done;
  const s = lesson.tried(t);
  if (s.mood === 'win') {
    if (!wasDone) {
      progress.learned(cur.id, memo && wasAllHidden);
      justWon = true;
      const nx = progress.next(plan, cur);
      const how = progress.status(cur.id) === 'memory' ? ' from memory' : '';
      s.say = `✓ ${said(cur).replace(/^b/, 'B')} learned${how}! 🎉` + (nx ? ` Next: ${said(nx)}.` : ' That’s the whole song.');
      showNext(nx);
      if (fromAlong) s.say = `✓ ${said(cur).replace(/^b/, 'B')} learned${how}! 🎉 Back to playing along?`;
      drawMap();
    } else s.say = `You’ve got ${said(cur)}. Play it again, or go on.`;
    return s;
  }
  if (memo && s.range === r) {
    const nm = (i) => `note ${i + 1} (${playText([notes[i]])})`;
    if (mem.revealed.length) s.say = s.say.replace(/ Again\.$/, '') + ` ${nm(mem.revealed[0]).replace(/^n/, 'N')} is back.`;
    else if (memory.style === 'gradual' && mem.hid.length) s.say = (mem.warmedUp ? 'Good. ' : 'Nice. ') + (mem.hid.length > 1 ? `You’ve got ${nm(mem.hid[0])} and ${nm(mem.hid[1])}. Hiding them.` : `You’ve got ${nm(mem.hid[0])}. Hiding it.`);
    else if (memory.style === 'gradual' && mem.warmedUp) s.say = 'Good. Keep going; I’ll hide notes once you’ve nailed them.';
    else if (mem.hid.length) s.say = s.say.replace(/ (Again|One more from memory)\.$/, '') + ` Hiding ${mem.hid.length > 1 ? 'two more notes' : 'another note'}.`;
    fading = mem.hid;
  }
  return s;
}

/** A play-along try: colour the bars, and maybe gently offer one spot (only now, at a pause). */
function alongTry(t) {
  const r = tracker.tried(t);
  showRange(t.verdicts.map((v) => ({ index: v.index, verdict: v.verdict })));
  drawMap();
  if (r.offer != null) return offer(r.offer);
  if (!r.played.length) return say('Didn’t catch that. Keep going.', 'again');
  say(r.slipped.length ? 'Keep going.' : 'Sounds good. Keep going.', r.slipped.length ? '' : 'good');
}

function chunkFor(bar) {
  return plan.steps.find((s) => (s.kind === 'new' || s.kind === 'part') && bar >= s.from && bar <= s.to && s.to - s.from <= 2)
    || plan.steps.find((s) => s.kind !== 'join' && s.kind !== 'song' && bar >= s.from && bar <= s.to) || stepFor(bar, bar);
}

function offer(bar) {
  offerBar = bar;
  const st = chunkFor(bar);
  $('offerText').textContent = `${barsText(st.from, st.to).replace(/^b/, 'B')} tripped you up a couple of times. Work on ${st.from === st.to ? 'it' : 'them'}?`;
  $('offer').classList.add('show');
  say(`Want to work on ${barsText(st.from, st.to)}?`);
}
function hideOffer() { $('offer').classList.remove('show'); }

function showNext(nx) {
  const b = $('nextBtn');
  b.classList.toggle('show', !!nx);
  if (nx) { b.textContent = `Next: ${said(nx)} →`; b.onclick = () => load(nx); }
}

/** Fingering tip: one finger per fret from the lowest fretted note; open strings just say open. */
function fingersText(ns) {
  const frets = [...new Set(ns.map((n) => n.fret).filter((f) => f > 0))].sort((a, b) => a - b);
  const open = [...new Set(ns.filter((n) => n.fret === 0).map((n) => 'eBGDAE'[n.string - 1]))];
  const parts = frets.map((f) => `finger ${Math.min(4, Math.max(1, f - frets[0] + 1))} on fret ${f}`);
  if (open.length) parts.push(`open ${open.join(', ')}`);
  return parts.length ? `Fingers: ${parts.join(', ')}.` : '';
}

// ---------- switch to a step ----------
function load(st) {
  if (!st) return;
  if (demo) { demo.stop(); demo = null; }
  hush();
  const p = passageFromSong(song, st.from, st.to);
  if (!p) { say(`This song has no ${barsText(st.from, st.to)}.`); return; }
  cur = st; passage = p; notes = p.notes; justWon = false;
  $('mapMore').classList.remove('show'); // picked a step: get the map out of the way
  hideOffer();
  const along = st.kind === 'along';
  if (along) fromAlong = false;
  document.body.classList.toggle('along', along);
  $('alongBtn').classList.toggle('on', along); $('learnBtn').classList.toggle('on', !along);
  $('backBtn').classList.toggle('show', fromAlong && !along);
  if (along) {
    lesson = null;
    if (!tracker || tracker.notes.length !== notes.length) tracker = new StruggleTracker(notes);
    $('stepName').textContent = 'Play along';
    $('stepKind').textContent = KIND.along;
    showNext(null);
    draw(); showRange(); drawMap();
    $('fingers').textContent = '';
    if (listener) { listener.setNotes(rangeNotes()); say('Play what you know, from anywhere. I’ll just listen.'); }
    else say('Press Start, then play what you know, from anywhere. I’ll just listen.');
    history.replaceState(null, '', `${location.pathname}?bars=along${qs.get('song') ? `&song=${encodeURIComponent(qs.get('song'))}` : ''}`);
    return;
  }
  lesson = new SpotLesson(passage);
  // joins, whole riffs and the whole song: you've learned the pieces, so it's one run
  if (st.kind === 'join' || st.kind === 'song' || (st.kind === 'part' && st.from !== st.to && notes.length > 14)) lesson.pieces = [{ start: 0, end: notes.length, kind: 'whole' }];
  // no rhythm (an imported tab): phrases of about 4 notes instead of cutting at every string change
  // a short bit (6 notes or fewer) is learned in one go
  else if (notes.length <= 6) lesson.pieces = [{ start: 0, end: notes.length, kind: 'whole' }];
  else if (!passage.beats) lesson.pieces = evenPieces(notes.length);
  lesson.gate = () => !memo || wasAllHidden;
  memory = new Memory(notes.length, memoStyle);
  progress.setLast(st.id);
  history.replaceState(null, '', `${location.pathname}?bars=${st.from === st.to ? st.from : `${st.from}-${st.to}`}${qs.get('song') ? `&song=${encodeURIComponent(qs.get('song'))}` : ''}`);
  $('stepName').textContent = (st.part ? `${st.part} · ` : '') + barsText(st.from, st.to).replace(/^b/, 'B');
  $('stepKind').textContent = KIND[st.kind] + (progress.status(st.id) === 'memory' ? ' · 🧠 learned from memory' : progress.status(st.id) ? ' · ✓ learned' : '');
  showNext(progress.status(st.id) ? progress.next(plan, st) : null);
  draw(); showRange(); drawMap();
  $('fingers').textContent = st.kind === 'new' || notes.length <= 12 ? fingersText(notes) : '';
  memoLine();
  if (listener) { listener.setNotes(rangeNotes()); step(lesson.begin()); }
  else {
    const n = lesson.pieces.length > 1 ? 'a few notes at a time' : 'in one go';
    say(st.kind === 'join' || st.kind === 'song' || lesson.pieces.length === 1 ? `Press Start. You know the pieces; now play ${barsText(st.from, st.to)} ${n}.` : `Press Start. Buddy teaches ${barsText(st.from, st.to)} ${n}.`);
  }
}

// ---------- mic ----------
async function start() {
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } }); }
  catch { say('The microphone is blocked. Allow it in the address bar and press Start again.'); return; }
  if (!ctx) ctx = new AudioContext({ latencyHint: 'interactive' });
  if (ctx.state === 'suspended') await ctx.resume();
  await ctx.audioWorklet.addModule('mic-worklet.js');
  listener = new SpotListener({ sampleRate: ctx.sampleRate, notes: rangeNotes() });
  { // the new reader listens to the same detector notes
    const on = listener.det.onEvent, fresh = listener._fresh.bind(listener);
    listener.det.onEvent = (ev) => {
      on(ev);
      if (ev.type === 'noteon') { alongHeard.push({ midi: ev.note.midi, time: ev.note.time, note: ev.note }); alongDirty = true; }
      else if (ev.type === 'notecancel') { alongHeard = alongHeard.filter((h) => h.note !== ev.note); alongDirty = true; }
    };
    listener._fresh = () => { fresh(); tryHeard = alongHeard; alongHeard = []; alongDirty = false; };
  }
  const node = new AudioWorkletNode(ctx, 'mic-tap');
  ctx.createMediaStreamSource(stream).connect(node);
  let peak = 0, lastPos = -1;
  node.port.onmessage = (e) => {
    const x = e.data;
    for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]));
    const muted = !!demo;
    const t = listener.process(x, muted);
    if (speaking && listener.heard().length) hush();
    if (t) {
      lastPos = -1;
      if (lesson) step(afterTry(t));
      else alongTry(reader === 'new' ? { ...t, ...jumpVerdicts(notes, tryHeard) } : t);
      return;
    }
    if (!lesson && reader === 'new') {
      if (!muted && alongDirty && alongHeard.length) {
        alongDirty = false;
        const { live, margin } = jumpFollow(notes, alongHeard, { near: cursor.shown });
        cursor.notes = notes;
        const c = cursor.update(live, margin), i = c.index;
        if (lastPos === -1) showRange();
        // faint outline right away on the best guess; solid (and scroll) once it's sure
        boxes.forEach((b, k) => { b.classList.toggle('cur', k === i); b.classList.toggle('guess', k === c.guess && k !== i); });
        // every note heard: a quick pulse, so you can see it's listening (on the cursor, or the guess)
        const pb = boxes[c.guess === i || c.guess == null ? i : c.guess];
        if (pb) { pb.classList.remove('pulse'); void pb.offsetWidth; pb.classList.add('pulse'); }
        if (c.moved) centre(i);
        lastPos = i;
      }
      return;
    }
    const pos = listener.position;
    if (!muted && pos !== lastPos && listener.heard().length) {
      const r = lesson ? lesson.range : { start: 0, end: notes.length };
      if (lastPos === -1) showRange();
      boxes.forEach((b, i) => b.classList.toggle('cur', i === r.start + pos));
      follow(r.start + pos);
      lastPos = pos;
    }
  };
  setInterval(() => { $('meterFill').style.width = Math.min(100, 100 * Math.sqrt(peak)) + '%'; peak *= 0.5; }, 150);
  $('start').textContent = '🎙 Listening'; $('start').disabled = true;
  document.body.classList.add('live');
  if (lesson) step(lesson.begin()); else say('Listening. Play what you know, from anywhere.');
}

// ---------- go ----------
if (!song || !plan || !plan.steps.length) {
  $('coach').textContent = 'Add a song: paste its tab above.';
  $('start').disabled = true; $('mapCard').style.display = 'none';
  openAdd();
} else {
  const want = (qs.get('bars') || '').match(/^(\d+)(?:-(\d+))?$/);
  // no bars asked for: play along to the whole song first (it finds what to work on)
  const first = want ? stepFor(+want[1], +(want[2] || want[1])) : ALONG();
  load(first);
}
$('start').onclick = start;
// ---------- songs: pick one, or bring your own tab ----------
for (const s of songs()) {
  const o = document.createElement('option'); o.value = s.title; o.textContent = s.title.split(' – ')[0];
  if (def && s.title === def.title) o.selected = true;
  $('songPick').appendChild(o);
}
{ const o = document.createElement('option'); o.value = '__add'; o.textContent = '＋ Add a new tab…'; $('songPick').appendChild(o); }
$('songPick').onchange = () => {
  if ($('songPick').value === '__add') { $('songPick').value = def ? def.title : ''; openAdd(); return; }
  location.href = `${location.pathname}?song=${encodeURIComponent($('songPick').value)}`; };
function openAdd() { $('addCard').classList.add('show'); $('addTitle').focus(); }
$('addCancel').onclick = () => $('addCard').classList.remove('show');
$('addGo').onclick = () => {
  const title = $('addTitle').value.trim() || 'My song';
  try {
    const d = importTab($('addText').value, title);
    const s = buildSong(d);
    localStorage.setItem(STORE, JSON.stringify([d, ...installed().filter((x) => x.title !== d.title)]));
    $('addErr').textContent = `Got ${s.notes.length} notes in ${s.partNames.length} part${s.partNames.length > 1 ? 's' : ''}.`;
    location.href = `${location.pathname}?song=${encodeURIComponent(d.title)}`;
  } catch (e) { $('addErr').textContent = e.message; }
};
$('alongBtn').onclick = () => load(ALONG());
// bit by bit: pick up where you left off, else the first step not learned yet
$('learnBtn').onclick = () => { if (cur && cur.kind !== 'along') return; load(plan.steps.find((s) => s.id === progress.last) || progress.next(plan) || plan.steps[0]); };
// the full chain of steps stays tucked away unless you open it
function setMap(open) { $('mapMore').classList.toggle('show', open); }
$('mapToggle').onclick = (e) => { e.stopPropagation(); setMap(!$('mapMore').classList.contains('show')); };
$('mapClose').onclick = () => setMap(false);
$('order').onclick = (e) => e.stopPropagation();
// settings (voice, reader, hiding style, any bars, reset) live behind the gear
$('gear').onclick = (e) => { e.stopPropagation(); $('settings').classList.toggle('show'); };
$('more').onclick = (e) => { e.stopPropagation(); $('moreMenu').classList.toggle('show'); };
document.addEventListener('click', (e) => {
  if (!$('settings').contains(e.target)) $('settings').classList.remove('show');
  if (e.target.closest('#moreMenu button') || !$('moreMenu').contains(e.target)) $('moreMenu').classList.remove('show');
  if (!$('mapMore').contains(e.target)) setMap(false);
});
readerLabel();
$('readerBtn').onclick = () => { reader = reader === 'new' ? 'old' : 'new'; localStorage.setItem('gb-reader', reader); readerLabel(); if (listener) listener.reset(); say(reader === 'new' ? 'New reader: start anywhere, go back whenever you like.' : 'Old reader: note by note from the start.'); };
$('backBtn').onclick = () => load(ALONG());
$('offerYes').onclick = () => { const st = chunkFor(offerBar); tracker.dismiss(offerBar); hideOffer(); fromAlong = true; load(st); };
$('offerNo').onclick = () => { tracker.dismiss(offerBar); hideOffer(); drawMap(); showRange(); say('Okay. Keep playing.'); };
$('hear').onclick = hear;
$('slow').onclick = () => { slow = !slow; $('slow').textContent = slow ? '🐇 Normal speed' : '🐢 Slower'; hear(); };
$('talk').onclick = () => setVoice(!voice);
$('barsGo').onclick = () => {
  const m = $('barsIn').value.trim().match(/^(\d+)\s*(?:[-–]\s*(\d+))?$/);
  if (!m) { $('barsIn').focus(); return; }
  let a = +m[1], b = +(m[2] || m[1]); if (b < a) [a, b] = [b, a];
  load(stepFor(a, b));
};
$('barsIn').onkeydown = (e) => { if (e.key === 'Enter') $('barsGo').click(); };
$('reset').onclick = () => { progress.reset(); drawMap(); load(cur); };
$('memoStyle').value = memoStyle;
$('memoStyle').onchange = () => {
  memoStyle = $('memoStyle').value; localStorage.setItem('gb-memo-style', memoStyle);
  const old = memory; memory = new Memory(notes.length, memoStyle); memory.score = old.score;
  if (memo) memory.enter(lesson.range);
  memoLine(); showRange();
};
$('memo').onclick = () => {
  memo = !memo;
  $('memo').textContent = memo ? '👀 Show all notes' : '🧠 Learn without looking';
  $('memo').classList.toggle('primary', !memo);
  if (memo) memory.enter(lesson.range);
  memoLine(); showRange();
  say(!memo ? 'All notes back on screen.' : memory.style === 'gradual' ? 'Learn without looking. First, play it once with all the notes.' : 'Learn without looking. Notes turn into question marks as you get them right.', '');
};
// for tests and demo recordings
window.__learnSong = { plan, progress, alongTry, get tracker() { return tracker; }, load: (id) => load(plan.steps.find((s) => s.id === id)), get cur() { return cur; }, get lesson() { return lesson; }, afterTry, step };
