// Learn one small passage (first: Gerudo Valley bars 26–27) a few notes at a time.
// Gentle feedback: after each try it shows which notes it heard and says one short thing.
// Hearing: SpotListener (src/spot.js). Teaching: SpotLesson (src/spot-lesson.js).
import { buildSong, decodeSong } from '../src/practice.js';
import { SpotListener, passageFromSong } from '../src/spot.js';
import { SpotLesson, heardAs, playText } from '../src/spot-lesson.js';
import { Memory, MEMO_STYLES } from '../src/memorize.js';
import { playNotes } from './playback.js';
import { RHYTHMS } from './rhythms.js';

const $ = (id) => document.getElementById(id);
const STORE = 'gb-practice-songs';
const qs = new URLSearchParams(location.search);

// ---------- the passage ----------
function installed() { try { return JSON.parse(localStorage.getItem(STORE)) || []; } catch { return []; } }
if (location.hash.startsWith('#add=')) {
  try {
    const def = decodeSong(location.hash.slice(5));
    localStorage.setItem(STORE, JSON.stringify([def, ...installed().filter((s) => s.title !== def.title)]));
    history.replaceState(null, '', location.pathname + location.search);
  } catch (e) { console.warn('could not read the song in the link', e); }
}
const wantSong = qs.get('song') || 'Gerudo';
const [from, to] = (qs.get('bars') || '26-27').split('-').map(Number);
const def = installed().find((s) => s.title.toLowerCase().includes(wantSong.toLowerCase()));
let passage = null;
if (def) passage = passageFromSong(buildSong(def.rhythm || !RHYTHMS[def.title] ? def : { ...def, rhythm: RHYTHMS[def.title] }), from, to || from);
const BAR_TXT = to && to !== from ? `bars ${from}–${to}` : `bar ${from}`;
$('title').textContent = `Learn ${def ? def.title.split(' – ')[0] : ''} ${BAR_TXT}`;
if (!passage) {
  $('coach').textContent = def ? `That song has no ${BAR_TXT}.` : 'This browser doesn’t have Gerudo Valley yet. Open your Gerudo link (the one for the practice page) once, then come back here.';
  $('start').disabled = true;
}
const notes = passage ? passage.notes : [];
const lesson = passage ? new SpotLesson(passage) : null;
// memorize mode (learn without looking): notes turn into ? as you get them right
let memoStyle = MEMO_STYLES[localStorage.getItem('gb-memo-style')] ? localStorage.getItem('gb-memo-style') : 'gradual';
let memory = passage ? new Memory(notes.length, memoStyle) : null;
let memo = false, wasAllHidden = false, fading = [];
if (lesson) lesson.gate = () => !memo || wasAllHidden;

// ---------- drawing ----------
const strings = [...new Set(notes.map((n) => n.string))].sort((a, b) => a - b);
let boxes = [];
function draw() {
  const cols = ['22px']; const place = []; let c = 2;
  notes.forEach((n, i) => {
    if (i > 0 && n.bar !== notes[i - 1].bar) { cols.push('2px'); place.push({ bar: true, col: c++ }); }
    cols.push('54px'); place.push({ i, col: c++ });
  });
  const g = document.createElement('div');
  g.className = 'strip'; g.style.gridTemplateColumns = cols.join(' ');
  boxes = [];
  strings.forEach((s, r) => {
    const name = document.createElement('div');
    name.className = 'sname'; name.textContent = 'eBGDAE'[s - 1]; name.style.gridRow = r + 1; name.style.gridColumn = 1;
    g.appendChild(name);
    for (const p of place) {
      const d = document.createElement('div');
      d.style.gridRow = r + 1; d.style.gridColumn = p.col;
      if (p.bar) { d.className = 'barline'; g.appendChild(d); continue; }
      d.className = 'slot';
      if (notes[p.i].string === s) { const b = document.createElement('div'); b.className = 'note'; b.textContent = notes[p.i].fret; d.appendChild(b); boxes[p.i] = b; }
      g.appendChild(d);
    }
  });
  for (const p of place) {
    if (p.bar) continue;
    const d = document.createElement('div'); d.className = 'num'; d.textContent = p.i + 1; d.style.gridRow = strings.length + 1; d.style.gridColumn = p.col;
    g.appendChild(d);
  }
  $('passage').replaceChildren(g);
}

function showRange(marks = []) {
  const r = lesson.range;
  boxes.forEach((b, i) => {
    const m = marks.find((x) => x.index === i);
    const hide = memo && memory.hidden.has(i) && !m && !fading.includes(i);
    b.className = 'note' + (i < r.start || i >= r.end ? ' off' : '') + (m ? ' ' + m.verdict : '') + (hide ? ' hidden' : '');
    b.querySelector('.got')?.remove();
    b.firstChild.textContent = hide ? '?' : notes[i].fret;
    if (m && m.verdict === 'wrong') { const s = document.createElement('span'); s.className = 'got'; s.textContent = `heard ${heardAs(notes[i], m.heard)}`; b.appendChild(s); }
  });
  // piece buttons
  const pc = $('pieces'); pc.innerHTML = '';
  lesson.pieces.forEach((p, k) => {
    const b = document.createElement('button');
    b.textContent = p.end - p.start === notes.length ? 'All' : `${p.start + 1}–${p.end}`;
    b.className = (k === lesson.k ? 'on' : '') + (k < lesson.k || lesson.done ? ' done' : '');
    if (k < lesson.k || lesson.done) b.textContent = '✓ ' + b.textContent;
    b.onclick = () => step(lesson.goTo(k));
    pc.appendChild(b);
  });
}

// ---------- talking (short lines, only when you've stopped) ----------
let voice = localStorage.getItem('gb-learn-voice') !== 'off', speaking = false;
function setVoice(on) { voice = on; localStorage.setItem('gb-learn-voice', on ? 'on' : 'off'); $('talk').textContent = on ? '🔈 Voice on' : '🔇 Voice off'; }
setVoice(voice);
function say(text, mood = '') {
  $('coach').className = mood; $('coach').textContent = text;
  if (!voice || !window.speechSynthesis) return;
  const spoken = text.replace(/→/g, ' then ').replace(/\b([eBGDAE])(\d+)\b/g, (m, s, f) => `${s === 'e' ? 'high E' : s} ${f}`).replace(/🎉/g, '');
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(spoken); u.rate = 1.05;
  speaking = true; u.onend = u.onerror = () => { speaking = false; };
  speechSynthesis.speak(u);
}

function hush() { speaking = false; if (window.speechSynthesis) speechSynthesis.cancel(); }

// ---------- demo ----------
let ctx = null, listener = null, demo = null, slow = false;
function rangeNotes() { const r = lesson.range; return notes.slice(r.start, r.end).map((n, k) => ({ ...n, index: k })); }
async function hear() {
  if (!ctx) ctx = new AudioContext({ latencyHint: 'interactive' });
  if (ctx.state === 'suspended') await ctx.resume();
  if (demo) demo.stop();
  hush();
  const r = lesson.range, ns = notes.slice(r.start, r.end);
  const bpm = slow ? 40 : 60;
  const beats = passage.beats ? ns.map((_, k) => { const a = passage.beats[r.start + k], b = passage.beats[r.start + k + 1]; return k + 1 < ns.length ? Math.min(1, b - a) : 1; }) : null;
  demo = playNotes(ctx, ns, { secPerNote: beats ? 60 / bpm : (slow ? 0.9 : 0.6), beats,
    onNote: (k) => boxes.forEach((b, i) => b.classList.toggle('cur', i === r.start + k)),
    onEnd: () => { demo = null; boxes.forEach((b) => b.classList.remove('cur')); listener && listener.reset(); } });
}

/** Newly hidden notes: fade out gently, then become ? (no sudden jumps) */
function fadeOut() {
  const list = fading; if (!list.length) return;
  list.forEach((i) => boxes[i] && boxes[i].classList.add('fading'));
  setTimeout(() => { fading = []; if (!listener || !listener.heard().length) showRange(); }, 1600);
}

function memoLine() {
  if (!memo) { $('memoNote').textContent = ''; return; }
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
  // a new bit: Buddy plays it once it has finished talking (unless you've started playing)
  if (s.demo && ctx) {
    const wait = () => { if (speaking) return setTimeout(wait, 200); if (!listener || !listener.heard().length) hear(); };
    setTimeout(wait, 300);
  }
}

/** A try: memory first (what was hidden during it, what to hide/show next), then the lesson. */
function afterTry(t) {
  const r = lesson.range;
  wasAllHidden = memo && memory.allHidden(r);
  const marks = t.verdicts.map((v) => ({ index: r.start + v.index, verdict: v.verdict }));
  const mem = memo ? memory.tried(r, marks, t) : { revealed: [], hid: [] };
  const s = lesson.tried(t);
  if (memo && s.range === r && s.mood !== 'win') {
    const nm = (i) => `note ${i + 1} (${playText([notes[i]])})`;
    if (mem.revealed.length) s.say = s.say.replace(/ Again\.$/, '') + ` ${nm(mem.revealed[0]).replace(/^n/, 'N')} is back.`;
    else if (memory.style === 'gradual' && mem.hid.length) s.say = (mem.warmedUp ? 'Good. ' : 'Nice. ') + (mem.hid.length > 1 ? `You’ve got ${nm(mem.hid[0])} and ${nm(mem.hid[1])}. Hiding them.` : `You’ve got ${nm(mem.hid[0])}. Hiding it.`);
    else if (memory.style === 'gradual' && mem.warmedUp) s.say = 'Good. Keep going; I’ll hide notes once you’ve nailed them.';
    else if (mem.hid.length) s.say = s.say.replace(/ (Again|One more from memory)\.$/, '') + ` Hiding ${mem.hid.length > 1 ? 'two more notes' : 'another note'}.`;
    fading = mem.hid;
  }
  return s;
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
  const node = new AudioWorkletNode(ctx, 'mic-tap');
  ctx.createMediaStreamSource(stream).connect(node);
  let peak = 0, lastPos = -1;
  node.port.onmessage = (e) => {
    const x = e.data;
    for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]));
    // the demo from the speakers isn't you. Buddy's voice is: guitar wins, so the mic stays on
    // while it talks, and the first note you play shuts it up (the note detector ignores voices).
    const muted = !!demo;
    const t = listener.process(x, muted);
    if (speaking && listener.heard().length) hush();
    if (t) { lastPos = -1; step(afterTry(t)); return; }
    const pos = listener.position;
    if (!muted && pos !== lastPos && listener.heard().length) {
      const r = lesson.range;
      if (lastPos === -1) showRange();
      boxes.forEach((b, i) => b.classList.toggle('cur', i === r.start + pos));
      lastPos = pos;
    }
  };
  setInterval(() => { $('meterFill').style.width = Math.min(100, 100 * Math.sqrt(peak)) + '%'; peak *= 0.5; }, 150);
  $('start').textContent = '🎙 Listening'; $('start').disabled = true;
  step(lesson.begin());
}

if (lesson) {
  draw(); showRange();
  $('fingers').textContent = `Fingers: ${lesson.fingers()}.`;
}
$('start').onclick = start;
$('hear').onclick = hear;
$('slow').onclick = () => { slow = !slow; $('slow').textContent = slow ? '🐇 Normal speed' : '🐢 Slower'; hear(); };
$('talk').onclick = () => setVoice(!voice);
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
