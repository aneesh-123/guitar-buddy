// Hearing check for one small passage (first: Gerudo Valley bars 26–27). Step 1 of the spot
// tutor: before it teaches, prove it hears these notes right on Aneesh's own laptop mic.
// It listens, shows what it heard after each try, asks "did it hear you right?", and saves the
// whole session as a WAV (with the tries and answers inside) to tune the listener on.
import { buildSong, decodeSong } from '../src/practice.js';
import { SpotListener, passageFromSong, fretName, heardMeant } from '../src/spot.js';
import { midiToName, STANDARD_TUNING } from '../src/notes.js';
import { encodeWav } from '../src/wav.js';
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
if (def) {
  const song = buildSong(def.rhythm || !RHYTHMS[def.title] ? def : { ...def, rhythm: RHYTHMS[def.title] });
  passage = passageFromSong(song, from, to || from);
}
const BAR_TXT = to && to !== from ? `Bars ${from}–${to}` : `Bar ${from}`;
$('passTitle').textContent = def ? `${def.title.split(' – ')[0]} · ${BAR_TXT}` : BAR_TXT;
$('title').textContent = `Hearing check · ${BAR_TXT}`;
if (!passage) {
  $('verdict').innerHTML = def ? `That song has no ${BAR_TXT.toLowerCase()}.`
    : 'This browser doesn’t have Gerudo Valley yet. Open your Gerudo link (the one for the practice page) once, then come back here.';
  $('start').disabled = true;
}

// ---------- drawing ----------
const notes = passage ? passage.notes : [];
const strings = [...new Set(notes.map((n) => n.string))].sort((a, b) => a - b);
let boxes = [];
function draw() {
  const cols = ['22px']; const place = []; let c = 2;
  notes.forEach((n, i) => {
    if (i > 0 && n.bar !== notes[i - 1].bar) { cols.push('2px'); place.push({ bar: true, col: c++ }); }
    cols.push('54px'); place.push({ i, col: c++ });
  });
  const g = document.createElement('div');
  g.className = 'strip';
  g.style.gridTemplateColumns = cols.join(' ');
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
      if (notes[p.i].string === s) {
        const b = document.createElement('div');
        b.className = 'note'; b.textContent = notes[p.i].fret;
        d.appendChild(b); boxes[p.i] = b;
      }
      g.appendChild(d);
    }
  });
  // note numbers under the strip
  for (const p of place) {
    if (p.bar) continue;
    const d = document.createElement('div');
    d.className = 'num'; d.textContent = p.i + 1; d.style.gridRow = strings.length + 1; d.style.gridColumn = p.col;
    g.appendChild(d);
  }
  $('passage').replaceChildren(g);
}
draw();

/** "B8" if the heard pitch is on the same string as the note it replaced, else the note name. */
function heardAs(n, midi) {
  const fret = midi - STANDARD_TUNING[n.string];
  return fret >= 0 && fret <= 20 ? `${'eBGDAE'[n.string - 1]}${fret}` : midiToName(midi);
}

function showTry(t) {
  boxes.forEach((b, i) => {
    const v = t ? t.verdicts[i] : null;
    b.className = 'note' + (v ? ' ' + v.verdict : '');
    b.querySelector('.got')?.remove();
    if (v && v.verdict === 'wrong') { const s = document.createElement('span'); s.className = 'got'; s.textContent = `heard ${heardAs(notes[i], v.heard)}`; b.appendChild(s); }
  });
}

function sayTry(t) {
  const list = (ix) => ix.map((i) => i + 1).join(ix.length === 2 ? ' and ' : ', ');
  if (t.good) return { cls: 'good', txt: t.unheard.length ? `All right. (I didn’t catch note ${list(t.unheard)}. Not counted against you.)` : `All ${notes.length} right.` };
  if (t.unsure && t.stoppedAt != null) return { cls: '', txt: `You stopped after note ${t.stoppedAt}. Play it from the top when you’re ready.` };
  if (t.unsure && t.startedAt != null) return { cls: '', txt: `I only heard from note ${t.startedAt + 1} on. Start from note 1 so I can follow.` };
  if (t.unsure) return { cls: '', txt: `Nothing sounded wrong, but I didn’t catch ${t.unheard.length} notes (${list(t.unheard)}), so I can’t be sure. My miss, not yours.` };
  const bits = t.wrong.map((i) => `note ${i + 1} should be ${fretName(notes[i])}, heard ${heardAs(notes[i], t.verdicts[i].heard)}`);
  for (const s of t.stray) bits.push(`an extra ${midiToName(s.midi)} before note ${s.before + 1}`);
  return { cls: 'bad', txt: bits.join('; ').replace(/^./, (c) => c.toUpperCase()) + '.' };
}

// ---------- what you'll play next (so a recording knows the truth for every try) ----------
// value: 'clean' | 'any' | 'wrong:<index>:<midi>' | 'skip:<index>'
function intentOptions() {
  const o = [['clean', 'Clean (all 12 right)'.replace('12', notes.length)], ['any', 'A mistake somewhere (any)']];
  const wrong = [], skip = [];
  notes.forEach((n, i) => {
    for (const d of [-1, 1]) if (n.fret + d >= 0) wrong.push([`wrong:${i}:${n.midi + d}`, `Note ${i + 1} (${fretName(n)}) as ${'eBGDAE'[n.string - 1]}${n.fret + d}`]);
    skip.push([`skip:${i}`, `Skip note ${i + 1} (${fretName(n)})`]);
  });
  return { o, wrong, skip };
}
{
  const sel = $('intent'); const { o, wrong, skip } = intentOptions();
  for (const [v, t] of o) sel.add(new Option(t, v));
  for (const [label, list] of [['Wrong fret', wrong], ['Skip a note', skip]]) {
    const g = document.createElement('optgroup'); g.label = label;
    for (const [v, t] of list) g.appendChild(new Option(t, v));
    sel.appendChild(g);
  }
  sel.onchange = countIntent;
}
function intentText(v) {
  const sel = $('intent'); const opt = [...sel.options].find((x) => x.value === v);
  return opt ? opt.textContent : v;
}
function countIntent() {
  const v = $('intent').value; const k = tries.filter((t) => t.intent === v).length;
  $('intentCount').textContent = k ? `(${k} done)` : '';
}
// ---------- tries ----------
const tries = [];
function addTry(t) {
  const k = tries.length + 1;
  const entry = { n: k, at: t.heard.length ? +t.heard[0].time.toFixed(3) : null, end: +listener.time.toFixed(3),
    verdicts: t.verdicts.map((v) => v.verdict[0] + (v.verdict === 'wrong' ? ':' + v.heard : '')),
    heard: t.heard.map((h) => [h.midi, +h.time.toFixed(3), h.from]), good: t.good, unsure: t.unsure, wrong: t.wrong, stray: t.stray, answer: null, intent: $('intent').value };
  entry.match = heardMeant(entry.intent, t);
  tries.push(entry);
  showTry(t);
  const say = sayTry(t);
  $('verdict').className = say.cls; $('verdict').textContent = `Try ${k}: ${say.txt}`;

  if (tries.length === 1) $('tries').innerHTML = '';
  const row = document.createElement('div');
  row.className = 'try';
  const dots = t.verdicts.map((v) => `<span class="${v.verdict[0]}">${v.verdict === 'right' ? '●' : v.verdict === 'wrong' ? '✕' : '○'}</span>`).join('');
  const meant = entry.intent === 'clean' ? 'meant clean' : 'meant: ' + intentText(entry.intent).replace(/^A mistake.*/, 'a mistake');
  row.innerHTML = `<span class="t">Try ${k}</span><span class="dots">${dots}</span>
    <span class="meant ${entry.match ? 'ok' : 'miss'}">${entry.match ? '✓' : '✗'} ${meant}</span><span class="what muted"></span>
    <span class="muted" style="font-size:12px">Played something else?</span><button data-a="no">Fix label</button>`;
  row.querySelector('.what').textContent = say.txt;
  row.addEventListener('click', (e) => {
    const btn = e.target.closest('button'); if (!btn || row.querySelector('select')) return;
    // you played something other than what you picked: pick what you really played, so the recording stays true
    const sel = $('intent').cloneNode(true); sel.removeAttribute('id'); sel.value = entry.intent;
    sel.style.cssText = 'font:500 13px var(--sans); padding:5px 8px; border-radius:8px';
    btn.replaceWith(sel);
    sel.onchange = () => {
      entry.intentFix = entry.intentFix || entry.intent; entry.intent = sel.value; entry.match = heardMeant(sel.value, t);
      const m = row.querySelector('.meant');
      m.className = 'meant ' + (entry.match ? 'ok' : 'miss');
      m.textContent = `${entry.match ? '✓' : '✗'} ${sel.value === 'clean' ? 'meant clean' : 'meant: ' + intentText(sel.value).replace(/^A mistake.*/, 'a mistake')}`;
      summary();
    };
  });
  $('tries').prepend(row);
  summary(); countIntent();
}
function summary() {
  const ok = tries.filter((t) => t.match).length;
  const c = tries.filter((t) => t.intent === 'clean'), m = tries.filter((t) => t.intent !== 'clean');
  $('summary').textContent = `${tries.length} tries · heard what you meant ${ok} of ${tries.length}`
    + (c.length && m.length ? ` (clean ${c.filter((t) => t.match).length}/${c.length}, mistakes ${m.filter((t) => t.match).length}/${m.length})` : '');
}

// ---------- mic + recording ----------
let ctx = null, listener = null, micInfo = {};
const rec = []; let recLen = 0;
async function start() {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
  } catch { $('verdict').textContent = 'The microphone is blocked. Allow it in the address bar and press Start again.'; return; }
  ctx = new AudioContext({ latencyHint: 'interactive' });
  if (ctx.state === 'suspended') await ctx.resume();
  await ctx.audioWorklet.addModule('mic-worklet.js');
  const track = stream.getAudioTracks()[0];
  const st = track.getSettings ? track.getSettings() : {};
  micInfo = { label: track.label, sampleRate: ctx.sampleRate, echoCancellation: st.echoCancellation, noiseSuppression: st.noiseSuppression, autoGainControl: st.autoGainControl, ua: navigator.userAgent };
  const flag = (k, name) => st[k] === true ? `<span class="bad">${name} ON</span>` : `<span class="good">${name} off</span>`;
  $('micInfo').innerHTML = `Mic: ${track.label || 'default'} · ${flag('autoGainControl', 'auto volume')} · ${flag('noiseSuppression', 'noise suppression')} · ${flag('echoCancellation', 'echo cancel')}`
    + (/Windows/.test(navigator.userAgent) ? ' · On Windows, also turn off “Audio enhancements” for this mic in Sound settings.' : '');

  listener = new SpotListener({ sampleRate: ctx.sampleRate, notes });
  const node = new AudioWorkletNode(ctx, 'mic-tap');
  ctx.createMediaStreamSource(stream).connect(node);
  let peak = 0, lastPos = -1;
  node.port.onmessage = (e) => {
    const x = e.data;
    const q = new Int16Array(x.length);
    for (let i = 0; i < x.length; i++) { const v = x[i]; peak = Math.max(peak, Math.abs(v)); q[i] = Math.max(-1, Math.min(1, v)) * 32767; }
    rec.push(q); recLen += q.length;
    const t = listener.process(x);
    if (t) { addTry(t); lastPos = -1; return; }
    // live: light up where it thinks you are (only while a try is going)
    const pos = listener.position;
    if (pos !== lastPos && listener.heard().length) {
      if (lastPos === -1) { showTry(null); $('verdict').className = 'muted'; $('verdict').textContent = 'Listening…'; }
      boxes.forEach((b, i) => b.classList.toggle('cur', i === pos));
      lastPos = pos;
    }
  };
  setInterval(() => {
    $('meterFill').style.width = Math.min(100, 100 * Math.sqrt(peak)) + '%';
    $('meterFill').style.background = peak > 0.95 ? 'var(--warn)' : 'var(--ok)';
    peak *= 0.5;
  }, 150);
  $('start').textContent = '🎙 Listening'; $('start').disabled = true; $('save').disabled = false;
  $('verdict').className = 'muted'; $('verdict').textContent = 'Listening. Play the bars, then pause.';
}

function save() {
  const all = new Float32Array(recLen);
  let o = 0; for (const q of rec) { for (let i = 0; i < q.length; i++) all[o + i] = q[i] / 32767; o += q.length; }
  const labels = { kind: 'spot-hearing-check', version: (document.querySelector('meta[name=version]') || {}).content || null,
    song: def && def.title, bars: [from, to || from], notes: notes.map((n) => ({ string: n.string, fret: n.fret, midi: n.midi })),
    mic: micInfo, tries, savedAt: new Date().toISOString() };
  const blob = new Blob([encodeWav(all, ctx.sampleRate, labels)], { type: 'audio/wav' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `hearing-check-bars-${from}-${to || from}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.wav`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

$('start').onclick = start;
$('save').onclick = save;
