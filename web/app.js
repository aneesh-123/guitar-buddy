import { NoteDetector, TuningEstimator, RiffCapture, parseTab, compareToTab, STANDARD_TUNING, midiToName } from '../src/index.js';
import { encodeWav, decodeWav } from '../src/wav.js';

const $ = (id) => document.getElementById(id);
const tuning = new TuningEstimator();
let ctx, stream, node, det, sampleRate;
let recBuf = null, recPos = 0; // ring buffer of the last 60 s
const cancelled = new Set();

$('tab').value = `e|-----------------------------|
B|-----------------------------|
G|-----------------------------|
D|-----------2---2-4-----------|
A|-----0-3-----------3-0-------|
E|-0-3-------------------3-0---|`;

function log(el, line, max = 60) {
  const lines = (el.textContent ? el.textContent.split('\n') : []);
  lines.unshift(line);
  el.textContent = lines.slice(0, max).join('\n');
}

// ---------- mic ----------
$('start').onclick = async () => {
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: {
      echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
  } catch (e) { $('status').textContent = 'Mic blocked: ' + e.message; return; }
  ctx = new AudioContext({ latencyHint: 'interactive' });
  sampleRate = ctx.sampleRate;
  await ctx.audioWorklet.addModule('mic-worklet.js');
  const src = ctx.createMediaStreamSource(stream);
  node = new AudioWorkletNode(ctx, 'mic-tap');
  src.connect(node); // not connected to speakers
  det = new NoteDetector({ sampleRate, tuning, onEvent });
  recBuf = new Float32Array(sampleRate * 60); recPos = 0;
  let peak = 0;
  node.port.onmessage = (e) => {
    const x = e.data;
    for (let i = 0; i < x.length; i++) { recBuf[recPos++ % recBuf.length] = x[i]; peak = Math.max(peak, Math.abs(x[i])); }
    det.process(x);
    riff.tick(det.time);
  };
  setInterval(() => { $('meterFill').style.width = Math.min(100, 100 * Math.sqrt(peak)) + '%'; peak *= 0.5; }, 100);
  $('status').textContent = `Listening at ${sampleRate} Hz.`;
  $('start').disabled = true; $('stop').disabled = false;
};
$('stop').onclick = () => {
  stream?.getTracks().forEach((t) => t.stop()); ctx?.close();
  $('status').textContent = 'Mic off.'; $('start').disabled = false; $('stop').disabled = true;
};

function onEvent(ev) {
  riff.handle(ev, det.time);
  if (ev.type === 'noteon') {
    const n = ev.note;
    $('live').textContent = n.name;
    $('live').style.opacity = 1;
    $('liveSub').textContent = `${n.cents >= 0 ? '+' : ''}${n.cents} cents · ${n.technique} · heard ${n.latencyMs} ms after the pluck · could be ${n.positions.slice(0, 3).map((p) => `string ${p.string} fret ${p.fret}`).join(', ')}`;
    log($('log'), `${n.time.toFixed(2)}s  ${n.name.padEnd(4)} ${n.technique}${n.features.mode ? ' (' + n.features.mode + ')' : ''}`);
    proof1Note(n);
  } else if (ev.type === 'notecancel') {
    cancelled.add(ev.note);
    $('live').style.opacity = 0.3;
    log($('log'), `${ev.time.toFixed(2)}s  (took back ${ev.note.name}: ${ev.reason})`);
    proof1Cancel(ev.note);
  } else if (ev.type === 'rejected' && $('showRejected').checked) {
    log($('log'), `${ev.time.toFixed(2)}s  -- ignored: ${ev.reason}`);
  }
}

// ---------- proof 1 ----------
const p1 = { round: null };
function newTarget() {
  const s = 1 + Math.floor(Math.random() * 6), fret = Math.floor(Math.random() * 13);
  const midi = STANDARD_TUNING[s] + fret;
  p1.round.target = { midi, s, fret };
  $('target').textContent = `${midiToName(midi)}  (e.g. string ${s}, fret ${fret})`;
}
function p1Score() {
  const r = p1.round;
  const done = r.right + r.wrong + r.missed;
  $('p1score').innerHTML = `<b>${r.right}/${done}</b> right · ${r.wrong} wrong · ${r.missed} missed${done >= 20 ? (r.right >= 18 ? ' · <span class="ok">PASS</span>' : ' · <span class="bad">below 18/20</span>') : ` · ${20 - done} to go`}`;
  if (done >= 20) { $('target').textContent = 'Round done.'; r.target = null; }
}
$('p1start').onclick = () => { p1.round = { right: 0, wrong: 0, missed: 0, last: null }; $('p1log').textContent = ''; newTarget(); p1Score(); };
$('p1skip').onclick = () => { if (!p1.round?.target) return; p1.round.missed++; log($('p1log'), `${midiToName(p1.round.target.midi)}: missed`); newTarget(); p1Score(); };
function proof1Note(n) {
  const r = p1.round;
  if (!r?.target) return;
  const ok = n.midi === r.target.midi;
  ok ? r.right++ : r.wrong++;
  r.last = { note: n, ok, target: r.target };
  log($('p1log'), `${midiToName(r.target.midi)}: heard ${n.name} ${ok ? '✓' : '✗'}`);
  newTarget(); p1Score();
}
function proof1Cancel(note) {
  // a note we took back (voice) shouldn't have counted; undo if it was the last one
  const r = p1.round;
  if (r?.last?.note === note) {
    r.last.ok ? r.right-- : r.wrong--;
    r.target = r.last.target;
    $('target').textContent = `${midiToName(r.target.midi)}  (e.g. string ${r.target.s}, fret ${r.target.fret})`;
    log($('p1log'), `(ignored ${note.name}: sounded like a voice)`);
    r.last = null; p1Score();
  }
}

// ---------- proof 2 ----------
const tally = { pass: 0, tries: 0 };
const riff = new RiffCapture({ autoStopSilenceSec: 2, onDone: showRiff });
$('p2rec').onclick = () => {
  if (!det) { $('p2state').textContent = 'Start the mic first.'; return; }
  const { notes, warnings } = parseTab($('tab').value);
  if (!notes.length) { $('p2state').textContent = warnings.join(' '); return; }
  riff.start(det.time);
  $('p2state').textContent = `Recording… play the ${notes.length} notes.`;
  $('p2rec').disabled = true; $('p2stop').disabled = false;
};
$('p2stop').onclick = () => riff.stop();
$('p2reset').onclick = () => { tally.pass = tally.tries = 0; $('p2result').textContent = ''; };
function showRiff(played) {
  $('p2rec').disabled = false; $('p2stop').disabled = true; $('p2state').textContent = '';
  const { notes: expected } = parseTab($('tab').value);
  const r = compareToTab(played, expected, { tuning });
  tally.tries++; if (r.pass) tally.pass++;
  $('p2result').innerHTML = `<b class="${r.pass ? 'ok' : 'bad'}">${r.pass ? 'MATCH' : 'NO MATCH'}</b> · ${r.summary} · tally <b>${tally.pass}/${tally.tries}</b>`;
  $('p2log').textContent = r.ops.map((o) => {
    const e = o.expected, p = o.played;
    const exp = e ? `${e.name.padEnd(4)} (s${e.string} f${e.fret})` : '—'.padEnd(14);
    const got = p ? `${midiToName(Math.round(p.midiFloat)).padEnd(4)} at ${p.time.toFixed(2)}s` : '—';
    return `${o.type.padEnd(8)} expected ${exp}  heard ${got}${o.centsOff != null && o.type !== 'missed' ? `  ${o.centsOff >= 0 ? '+' : ''}${o.centsOff}c` : ''}`;
  }).join('\n');
  renderTuning();
}

// ---------- proof 3 ----------
function renderTuning() {
  const s = tuning.snapshot();
  const rows = [6, 5, 4, 3, 2, 1].map((k) => {
    const v = s.strings[k];
    const flag = s.flags.find((f) => f.string === k);
    return `<tr><td>${v.name}</td><td class="${flag ? 'warn' : ''}">${v.cents == null ? '<span class="muted">not enough notes yet</span>' : (v.cents >= 0 ? '+' : '') + v.cents + ' cents'}</td><td class="muted">${v.samples} notes</td></tr>`;
  }).join('');
  $('tuning').innerHTML = `<p>Overall: ${s.globalCents >= 0 ? '+' : ''}${s.globalCents} cents from standard pitch.</p><table>${rows}</table>` +
    (s.flags.length ? s.flags.map((f) => `<p class="warn">${f.message}</p>`).join('') : '<p class="ok">No strings far enough off to mention.</p>');
}
$('tuneReset').onclick = () => { tuning.reset(); renderTuning(); };
renderTuning();

// ---------- recordings ----------
$('save').onclick = () => {
  if (!recBuf) return;
  const n = Math.min(recPos, recBuf.length);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = recBuf[(recPos - n + i) % recBuf.length];
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([encodeWav(out, sampleRate)], { type: 'audio/wav' }));
  a.download = `guitar-take-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.wav`;
  a.click();
};
$('wavIn').onchange = async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  let audio;
  try { audio = decodeWav(new Uint8Array(await f.arrayBuffer())); }
  catch (err) { $('fileLog').textContent = 'Could not read: ' + err.message; return; }
  const d = new NoteDetector({ sampleRate: audio.sampleRate, tuning: new TuningEstimator() });
  const evs = [];
  for (let i = 0; i < audio.samples.length; i += 128) evs.push(...d.process(audio.samples.subarray(i, i + 128)));
  evs.push(...d.finish());
  const gone = new Set(evs.filter((x) => x.type === 'notecancel').map((x) => x.note));
  const notes = evs.filter((x) => x.type === 'noteon' && !gone.has(x.note)).map((x) => x.note);
  const { notes: expected } = parseTab($('tab').value);
  const r = expected.length ? compareToTab(notes, expected) : null;
  $('fileLog').textContent = `${f.name}: ${notes.length} notes\n` + notes.map((n) => `${n.time.toFixed(3)}s  ${n.name}  ${n.technique}`).join('\n') +
    (r ? `\n\nvs tab above: ${r.pass ? 'MATCH' : 'NO MATCH'} - ${r.summary}` : '');
};
