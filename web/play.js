// Guitar Buddy: play the song, it follows you, then it shows where you struggle and
// lets you practise just that part.
import { TabFollower, TuningEstimator, parseTab, summariseRun, findTroubleSpots, STRING_NAMES, midiToName as midiName } from '../src/index.js';
import { encodeWav } from '../src/wav.js';
import { SONGS } from './songs.js';
import { drawFretboard, likelyPosition, describeMiss } from './fretboard.js';
import { playNotes } from './playback.js';
import { startVoice, SAY } from './voice.js';
import { loadEar, earCheck } from './secondear.js';
import { earVerdict } from '../src/spectral.js';

// Two-string shapes get a second opinion from Basic Pitch (see secondear.js). It is loaded
// only when a song has shapes. If it can't load or is slow, the spectrum check decides alone.
let ear = 'off'; // 'off' | 'loading' | 'ready' | 'failed'
function wantEar(tabNotes) {
  if (ear !== 'off' || !tabNotes.some((n) => n.chord)) return;
  ear = 'loading';
  loadEar().then(() => { ear = 'ready'; if (follower) follower.o.chordJudge = judgeShape; },
    (e) => { ear = 'failed'; console.warn('Basic Pitch unavailable:', e); });
}
let shapeMarks = null; // {index, marks:[{string, fret, ok}]} per-string result of the last shape tried
let doubted = new Set(); // notes the second opinion flagged after they were accepted (shown orange)
async function judgeShape(clip, sr, midis, spectral) {
  if (ear !== 'ready') return null; // not loaded yet: the spectrum check decides
  const r = await earCheck(clip, sr, midis);
  const present = earVerdict(r.map((q) => q.score), spectral);
  return r.map((q, i) => ({ midi: q.midi, present: present[i] }));
}

const $ = (id) => document.getElementById(id);
const ORD = { 1: '1st', 2: '2nd', 3: '3rd', 4: '4th', 5: '5th', 6: '6th' };
const CLEAN_NEEDED = 2;
const tuning = new TuningEstimator();

let ctx = null, follower = null, sampleRate = 48000, rec = null, recPos = 0;
let tabText = '', notes = [], runs = [], spots = [];
let slice = [];             // notes being followed now (whole song, or the practice spot)
let practice = null;        // {spot, clean} while practising a spot
let skipped = new Set();    // notes skipped this run because the listener missed them
let played = null, playback = null, playingIdx = -1, muted = false;
const hitLevels = [];       // loudness of recent hits, to set the "ignore quiet sounds" level

SONGS.forEach((s, i) => $('song').add(new Option(`${s.title} (${s.level})`, i)));

// ---------- storage (per tab, in this browser) ----------
function key() { let h = 2166136261; for (const ch of tabText.trim()) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return 'gb-runs:' + (h >>> 0).toString(36); }
function loadRuns() { try { return JSON.parse(localStorage.getItem(key()) || '[]'); } catch { return []; } }
function saveRuns() { try { localStorage.setItem(key(), JSON.stringify(runs.slice(-10))); } catch { /* private mode */ } }

// ---------- drawing ----------
function esc(c) { return c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '&' ? '&amp;' : c; }

function renderTab() {
  const lines = tabText.replace(/\r/g, '').split('\n');
  const marks = new Map();
  notes.forEach((n, i) => n.at.forEach((a) => marks.set(`${a.line}:${a.col}`, { i, len: a.len })));
  const pos = new Map(slice.map((n, k) => [n.index, k]));
  const cur = follower ? follower.index : 0;
  const troubleNotes = new Set(spots.flatMap((s) => s.notes));
  $('tab').innerHTML = lines.map((l, li) => {
    let html = '';
    for (let c = 0; c < l.length; c++) {
      const m = marks.get(`${li}:${c}`);
      if (!m) { html += esc(l[c]); continue; }
      const cls = ['n'];
      const k = pos.get(m.i);
      if (k == null) cls.push('dim');
      else if (playingIdx >= 0) { if (m.i === playingIdx) cls.push('playing'); }
      else if (follower) { if (k < cur) cls.push('done'); if (k === cur) cls.push('cur'); }
      if (troubleNotes.has(m.i) || doubted.has(m.i)) cls.push('trouble');
      html += `<span class="${cls.join(' ')}">${esc(l.slice(c, c + m.len))}</span>`;
      c += m.len - 1;
    }
    return html;
  }).join('\n');
}

function drawBoard() {
  const n = playingIdx >= 0 ? notes[playingIdx] : follower && follower.current;
  const also = n && n.shape ? n.shape.slice(1).map((p) => ({ string: p.string, fret: p.fret, label: midiName(p.midi) })) : [];
  drawFretboard($('board'), { target: n ? { string: n.string, fret: n.fret, label: n.shape ? midiName(n.shape[0].midi) : n.name, also } : null, played: playingIdx >= 0 ? null : played,
    marks: playingIdx < 0 && shapeMarks && n && shapeMarks.index === n.index ? shapeMarks.marks : [] });
}

function showNext() {
  drawBoard();
  if (playingIdx >= 0) { $('next').textContent = 'Listen…'; return; }
  const n = follower && follower.current;
  if (!n) { $('next').textContent = ''; return; }
  const one = (s, f) => `${ORD[s]} string (${STRING_NAMES[s]}), ${f === 0 ? 'open' : 'fret ' + f}`;
  const where = n.shape ? n.shape.map((p) => one(p.string, p.fret)).join(' + ') + ' together' : one(n.string, n.fret);
  $('next').textContent = `${where} · ${n.shape ? n.shape.map((p) => midiName(p.midi)).join(' + ') : n.name}` + (n.technique === 'legato' ? ' · hammer-on/pull-off' : '');
  if (follower && !practice) $('status').textContent = `Run ${runs.length + 1} · note ${follower.index + 1} of ${notes.length}`;
}

function redraw() { renderTab(); showNext(); }

// ---------- song + runs ----------
function loadTab(text) {
  const r = parseTab(text);
  if (!r.notes.length) { $('status').textContent = r.warnings.join(' '); return; }
  tabText = text; notes = r.notes;
  wantEar(notes);
  runs = loadRuns();
  spots = findTroubleSpots(runs, notes);
  practice = null; $('practice').hidden = true;
  slice = notes;
  if (follower) follower.setExpected(slice);
  skipped = new Set(); played = null; doubted = new Set();
  showResults(null);
  $('status').textContent = follower ? 'Play it from the first note whenever you are ready.' : 'Press Start, then play it from the first note. Go at your own pace.';
  redraw();
}

// "E2 ✓ · E4 ✗" for a shape, using the tab's strings as the answer key
function perString(ev) {
  if (!ev.strings || !ev.expected.shape) return '';
  const byMidi = new Map(ev.strings.map((q) => [q.midi, q.present]));
  const marks = ev.expected.shape.map((p) => ({ string: p.string, fret: p.fret, ok: !!byMidi.get(p.midi) }));
  shapeMarks = { index: ev.expected.index, marks };
  return marks.map((m, i) => `<span class="${m.ok ? 'okc' : 'badc'}">${midiName(ev.expected.shape[i].midi)} ${m.ok ? '✓' : '✗'}</span>`).join(' · ');
}

function onFollow(ev) {
  if (ev.type !== 'partial') shapeMarks = null;
  if (ev.type === 'hit' && ev.strings) {
    played = null;
    $('heard').innerHTML = perString(ev);
    shapeMarks = null; // the board has moved on to the next note
    noteLevel(ev.time);
  } else if (ev.type === 'hit') {
    played = { string: ev.expected.string, fret: ev.expected.fret, label: ev.expected.name, state: 'ok', at: performance.now() };
    $('heard').innerHTML = `<span class="okc">✓ ${ev.expected.name}</span>`;
    noteLevel(ev.time);
  } else if (ev.type === 'wrong') {
    const pos = likelyPosition(ev.heardMidi, ev.expected);
    played = pos ? { ...pos, label: ev.heardName, state: 'bad', at: performance.now() } : null;
    const off = ev.heardMidiFloat != null ? ev.heardMidiFloat - ev.expected.midi : 9;
    $('heard').innerHTML = Math.abs(off) < 0.75
      // halfway between two notes: probably the right fret on a string that's out of tune
      ? `<span class="badc">That sounded ${Math.round(Math.abs(off) * 100)} cents ${off < 0 ? 'flat' : 'sharp'} of ${ev.expected.name}.</span> If you're on the right fret, your ${STRING_NAMES[ev.expected.string]} string may need tuning.`
      : `<span class="badc">That was ${ev.heardName}; this note is ${ev.expected.name}.</span> ` + (pos ? describeMiss(pos, ev.expected) : '');
  } else if (ev.type === 'partial') {
    const n = ev.expected.shape ? ev.expected.shape.length : ev.expected.at.length;
    played = null;
    $('heard').innerHTML = `${perString(ev)} <span class="muted">· This one is ${n} strings at once; the ✗ ${ev.missing.length > 1 ? "ones didn't" : "one didn't"} ring. Play it again.</span>`;
  } else if (ev.type === 'doubt') {
    // accepted at once, but the closer listen thinks a string didn't ring: flag it, don't stop
    doubted.add(ev.expected.index);
    $('heard').innerHTML = `${perString(ev)} <span class="warnc">· A closer listen says the ✗ may not have rung.</span> ` +
      'It still counted, and it is marked orange in the tab.';
    shapeMarks = null;
  } else if (ev.type === 'missed') {
    $('heard').innerHTML = `<span class="badc">Looks like you moved on past ${ev.expected.name}.</span>`;
  } else if (ev.type === 'done') {
    if (practice) practiceRunDone(); else songRunDone();
    return;
  }
  redraw();
}

function songRunDone() {
  const r = summariseRun(follower.stats, skipped);
  runs.push({ ...r, at: Date.now() });
  saveRuns();
  spots = findTroubleSpots(runs, notes);
  showResults(r);
  restartRun();
  $('status').textContent = `Run ${runs.length} done. Play it again from the top whenever you're ready.`;
  redraw();
}

function restartRun() {
  skipped = new Set(); played = null; doubted = new Set();
  if (follower) follower.restart(0);
}

function showResults(r) {
  const box = $('results');
  if (!r && !runs.length) { box.hidden = true; return; }
  box.hidden = false;
  let html = '';
  if (r) {
    const slow = r.notes.filter((n) => n.pause).length;
    html += `<div><b>Run ${runs.length}:</b> ${r.firstTry} of ${notes.length} notes on the first try` +
      (r.seconds ? `, ${Math.round(r.seconds)} s` : '') + (slow ? `, ${slow} long pause${slow > 1 ? 's' : ''}` : '') + '.</div>';
  } else html += `<div class="muted">${runs.length} earlier run${runs.length > 1 ? 's' : ''} of this song.</div>`;
  if (spots.length) {
    html += `<p style="margin:8px 0 2px"><b>Trouble spots</b> <span class="muted">(things that tripped you up more than once)</span></p>`;
    html += spots.slice(0, 4).map((s, k) => `<div class="spot"><b>Notes ${s.start + 1}-${s.end}</b>` +
      `<ul>${s.reasons.map((x) => `<li>${x}</li>`).join('')}</ul>` +
      `<button class="primary" data-spot="${k}">Practise this part</button></div>`).join('');
  } else if (runs.length) {
    html += `<p class="muted" style="margin:6px 0 0">No trouble spots yet. Anything that trips you up twice will show up here.</p>`;
  }
  box.innerHTML = html;
}

$('results').onclick = (e) => {
  const b = e.target.closest('button[data-spot]');
  if (b) startPractice(spots[+b.dataset.spot]);
};

// ---------- practising one spot ----------
function startPractice(spot) {
  practice = { spot, clean: 0 };
  slice = notes.slice(spot.start, spot.end);
  if (follower) follower.setExpected(slice);
  skipped = new Set(); played = null;
  $('practice').hidden = false;
  $('pTitle').textContent = `Practising notes ${spot.start + 1}-${spot.end}`;
  $('pHow').textContent = `Play just this part. It loops back to the start. ${CLEAN_NEEDED} clean run-throughs in a row and you're done.`;
  $('pMsg').innerHTML = spot.reasons.map((x) => `<div class="muted">• ${x}</div>`).join('');
  dots();
  $('status').textContent = follower ? 'Play the highlighted part. Slowly is fine.' : 'Press Start, then play the highlighted part.';
  window.scrollTo({ top: 0, behavior: 'smooth' });
  redraw();
}

function dots() { $('pDots').innerHTML = Array.from({ length: CLEAN_NEEDED }, (_, i) => `<b class="${i < practice.clean ? 'full' : ''}"></b>`).join(''); }

function practiceRunDone() {
  const r = summariseRun(follower.stats, skipped);
  const bad = r.notes.filter((n) => n.wrong.length || n.partials || (n.missed && !n.skipped) || n.pause);
  if (!bad.length) {
    practice.clean++;
    if (practice.clean >= CLEAN_NEEDED) {
      $('pMsg').innerHTML = '';
      endPractice(`<span class="okc">Nailed notes ${practice.spot.start + 1}-${practice.spot.end}!</span> Now play the whole song from the top.`);
      return;
    }
    $('pMsg').innerHTML = `<span class="okc">Clean ✓</span> One more like that.`;
  } else {
    practice.clean = 0;
    const n = bad[0];
    const what = n.partials ? 'a missing string' : n.wrong.length ? 'a wrong note' : n.pause ? 'a pause' : 'a miss';
    $('pMsg').innerHTML = `<span class="badc">${what[0].toUpperCase() + what.slice(1)} at note ${n.index + 1} (${notes[n.index].name}).</span> Again from the start of the part.`;
  }
  dots();
  restartRun();
  redraw();
}

function endPractice(msg) {
  practice = null;
  $('practice').hidden = true;
  slice = notes;
  if (follower) follower.setExpected(slice);
  skipped = new Set(); played = null; doubted = new Set();
  showResults(null);
  $('status').innerHTML = msg || 'Play the whole song from the top whenever you are ready.';
  redraw();
}

$('back').onclick = () => endPractice();

// ---------- hear the part ----------
function stopPlayback() { if (playback) playback.stop(); playback = null; }
$('hear').onclick = async () => {
  if (playback) { stopPlayback(); return; }
  await audioCtx();
  const list = slice;
  muted = true; // don't let the mic count the speakers as playing
  $('hear').textContent = '■ Stop'; $('hear').classList.add('playing');
  playback = playNotes(ctx, list, {
    secPerNote: +$('speed').value,
    onNote: (i) => { playingIdx = list[i].index; redraw(); },
    onEnd: () => {
      playback = null; playingIdx = -1; muted = false;
      $('hear').textContent = '▶ Hear it'; $('hear').classList.remove('playing');
      restartRun(); redraw();
    },
  });
};

// ---------- listening ----------
let workletLoaded = null;
async function audioCtx() {
  if (!ctx) ctx = new AudioContext({ latencyHint: 'interactive' });
  if (ctx.state === 'suspended') await ctx.resume();
  if (!workletLoaded) workletLoaded = ctx.audioWorklet.addModule('mic-worklet.js');
  await workletLoaded;
  return ctx;
}

// "Ignore quiet sounds", set automatically: accept plucks down to ~15 dB below how loud
// you usually play, but never closer than 6 dB to the room's background.
function noteLevel(t) {
  const x = follower.det.samplesAt(t + 0.01, 2048);
  if (!x) return;
  let e = 0; for (const v of x) e += v * v;
  hitLevels.push(10 * Math.log10(e / x.length + 1e-12));
  if (hitLevels.length > 25) hitLevels.shift();
  const sorted = [...hitLevels].sort((a, b) => a - b);
  const typical = sorted[sorted.length >> 1];
  const room = follower.det.noiseFloor;
  follower.det.o.aboveNoiseDb = Math.max(6, Math.min(18, typical - room - 15));
}

function onDetectorEvent(ev) {
  if (ev.type !== 'noteon') return;
  const target = follower && follower.current;
  const pos = likelyPosition(ev.note.midi, target);
  if (pos && !(played && played.state !== 'live' && performance.now() - played.at < 600)) {
    played = { ...pos, label: ev.note.name, state: 'live', at: performance.now() };
    drawBoard();
  }
}

$('start').onclick = async () => {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
  } catch (e) { $('status').textContent = 'The microphone is blocked. Allow it in the address bar and press Start again.'; return; }
  await audioCtx();
  sampleRate = ctx.sampleRate;
  const node = new AudioWorkletNode(ctx, 'mic-tap');
  ctx.createMediaStreamSource(stream).connect(node);
  rec = new Float32Array(sampleRate * 20); recPos = 0;
  let peak = 0;
  follower = new TabFollower({ sampleRate, expected: slice, tuning, onEvent: onFollow, detector: { aboveNoiseDb: 10 }, chordJudge: ear === 'ready' ? judgeShape : null });
  follower.det.onEvent = onDetectorEvent;
  node.port.onmessage = (e) => {
    const x = e.data;
    for (let i = 0; i < x.length; i++) { rec[recPos++ % rec.length] = x[i]; peak = Math.max(peak, Math.abs(x[i])); }
    follower.process(muted ? new Float32Array(x.length) : x);
  };
  setInterval(() => { $('meterFill').style.width = Math.min(100, 100 * Math.sqrt(peak)) + '%'; peak *= 0.5; }, 150);
  $('start').hidden = true; $('restart').disabled = false; $('skip').disabled = false;
  startVoice([
    { name: 'stop', re: SAY.stop, press: ['#hear.playing'] },
    { name: 'hear it', re: SAY.hear, press: ['#hear'], hint: 'hear it' },
    { name: 'it missed', re: SAY.missed, press: ['#skip'], hint: 'I played it' },
    { name: 'practise', re: SAY.practise, press: ['button[data-spot]'], hint: 'practise' },
    { name: 'back', re: SAY.back, press: ['#back'], hint: 'back' },
    { name: 'again', re: SAY.again, press: ['#restart'], hint: 'again' },
    { name: 'next', re: SAY.next, press: ['button[data-spot]'] },
  ], { hint: $('voice') });
  $('status').textContent = practice ? 'Play the highlighted part. Slowly is fine.' : 'Listening. Play from the first note, at your own pace.';
  redraw();
};

$('restart').onclick = () => { restartRun(); $('status').textContent = 'From the top. Play the first note when ready.'; redraw(); };
$('skip').onclick = () => {
  if (!follower || follower.done) return;
  skipped.add(follower.current.index);
  follower.index++; follower.pending = []; follower.hold = null; follower.lastHitT = follower.det.time;
  if (follower.done) { onFollow({ type: 'done' }); return; }
  redraw();
};
$('song').onchange = () => loadTab($('song').value === 'lib' ? fromLibrary.tab : SONGS[+$('song').value].tab);
$('loadOwn').onclick = () => loadTab($('own').value);
$('forget').onclick = (e) => {
  e.preventDefault();
  runs = []; spots = []; saveRuns(); showResults(null); redraw();
};
$('save').onclick = (e) => {
  e.preventDefault();
  if (!rec) { $('status').textContent = 'Nothing recorded yet. Press Start first.'; return; }
  const n = Math.min(recPos, rec.length), out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = rec[(recPos - n + i) % rec.length];
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([encodeWav(out, sampleRate)], { type: 'audio/wav' }));
  a.download = `guitar-buddy-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.wav`;
  a.click();
};

// Opened from My Songs with "Practise": load that tab instead of the first song.
const fromLibrary = new URLSearchParams(location.search).get('from') === 'library' && (() => { try { return JSON.parse(localStorage.getItem('gb-practise')); } catch { return null; } })();
if (fromLibrary && fromLibrary.tab) {
  $('song').add(new Option(fromLibrary.title || 'From My Songs', 'lib'), 0); $('song').value = 'lib';
  loadTab(fromLibrary.tab);
} else loadTab(SONGS[0].tab);
{ const v = document.querySelector('meta[name=version]'); if (v) $('ver').textContent = 'version ' + v.content; }
