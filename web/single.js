import { TabFollower, TuningEstimator, STANDARD_TUNING, STRING_NAMES, midiToName } from '../src/index.js';

const $ = (id) => document.getElementById(id);
const tuning = new TuningEstimator();
let ctx, follower = null, sampleRate, current = null, timer = null;
const score = { right: 0, missed: 0, wrongHeard: 0, total: 0 };
const ORD = { 1: '1st', 2: '2nd', 3: '3rd', 4: '4th', 5: '5th', 6: '6th' };

function log(line) { $('log').textContent = line + '\n' + $('log').textContent; }
function showScore() {
  const done = score.right + score.missed;
  $('score').innerHTML = done ? `<b>${score.right}/${done}</b> heard correctly` +
    (score.wrongHeard ? ` · said "wrong note" ${score.wrongHeard} time(s)` : '') : '';
}

function nextNote() {
  let s, fret, midi;
  do { s = 1 + Math.floor(Math.random() * 6); fret = Math.floor(Math.random() * 13); midi = STANDARD_TUNING[s] + fret; }
  while (current && midi === current.midi);
  current = { index: 0, string: s, fret, midi, name: midiToName(midi), technique: 'pick', chord: null, shownAt: performance.now() };
  $('where').textContent = `${ORD[s]} string (${STRING_NAMES[s]}), ${fret === 0 ? 'open' : 'fret ' + fret}`;
  $('name').textContent = $('showName').checked ? current.name : '';
  follower = new TabFollower({ sampleRate, expected: [current], tuning, onEvent });
}

function onEvent(ev) {
  if (ev.type === 'hit') {
    score.right++;
    $('verdict').innerHTML = `<span class="ok">✓ ${current.name}</span>`;
    log(`✓ ${current.name} (string ${current.string} fret ${current.fret})${ev.tries > 1 ? ` after ${ev.tries - 1} wrong` : ''}, ${ev.centsOff >= 0 ? '+' : ''}${ev.centsOff}c, ${ev.latencyMs} ms`);
    showScore();
    clearTimeout(timer);
    timer = setTimeout(() => { $('verdict').textContent = ''; nextNote(); }, 900);
  } else if (ev.type === 'wrong') {
    score.wrongHeard++;
    $('verdict').innerHTML = `<span class="bad">heard ${ev.heardName}</span>`;
    log(`  heard ${ev.heardName} while waiting for ${current.name}`);
    showScore();
  }
}

$('start').onclick = async () => {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
  } catch (e) { $('verdict').textContent = 'Mic blocked: ' + e.message; return; }
  ctx = new AudioContext({ latencyHint: 'interactive' });
  sampleRate = ctx.sampleRate;
  await ctx.audioWorklet.addModule('mic-worklet.js');
  const node = new AudioWorkletNode(ctx, 'mic-tap');
  ctx.createMediaStreamSource(stream).connect(node);
  let peak = 0;
  node.port.onmessage = (e) => {
    for (let i = 0; i < e.data.length; i++) peak = Math.max(peak, Math.abs(e.data[i]));
    if (follower && !follower.done) follower.process(e.data);
  };
  setInterval(() => { $('meterFill').style.width = Math.min(100, 100 * Math.sqrt(peak)) + '%'; peak *= 0.5; }, 100);
  $('start').disabled = true; $('missed').disabled = false; $('skip').disabled = false;
  nextNote();
};
$('missed').onclick = () => {
  score.missed++;
  log(`✗ missed ${current.name} (string ${current.string} fret ${current.fret})`);
  showScore(); $('verdict').textContent = ''; nextNote();
};
$('skip').onclick = () => { $('verdict').textContent = ''; nextNote(); };
$('showName').onchange = () => { if (current) $('name').textContent = $('showName').checked ? current.name : ''; };
