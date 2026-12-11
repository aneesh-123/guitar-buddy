// Better ears for voice commands. The browser's own speech recognition is tuned for quiet
// dictation and garbles speech over a guitar. Here it only spots *when* you're talking; the
// audio of that moment (kept from the mic) is then transcribed by Whisper in a worker
// (whisper-worker.js, transformers.js from the jsDelivr CDN). If Whisper isn't ready or fails, the browser's text is used as before.
import { listen } from './voice.js';

const SR16 = 16000;
const KEEP_SEC = 15;      // mic audio kept for cutting out what you said
const PREROLL_SEC = 1.6;  // the browser notices speech this late, so start the clip earlier
const GAP_MS = 1100;      // this long with no new words = you finished the sentence
const MAX_MS = 7000;      // longest one sentence can be gathered for

/** Average-then-pick resampler to 16 kHz (Whisper's rate). */
export function to16k(x, sr) {
  if (sr === SR16) return x;
  const ratio = sr / SR16, n = Math.floor(x.length / ratio), out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * ratio), b = Math.min(x.length, Math.floor((i + 1) * ratio));
    let s = 0; for (let k = a; k < b; k++) s += x[k];
    out[i] = s / Math.max(1, b - a);
  }
  return out;
}

/** Drop what Whisper writes for non-speech: "[Music]", "(guitar strumming)", "♪". */
export function cleanText(t) {
  return String(t || '').replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|[♪♫]/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Start listening for speech.
 * @param {object} o
 * @param {number} o.sampleRate    mic sample rate
 * @param {(text:string, alts:string[], how:string)=>void} o.onText   final words (how: 'whisper' | 'browser')
 * @param {(t:string)=>void} [o.onInterim]
 * @param {(text:string)=>boolean} [o.ignore]  e.g. Buddy's own voice coming back through the mic
 * @param {(s:string)=>void} [o.onState]  'on' | 'speech' | 'error:<code>' from the browser's recogniser
 * @param {(s:string)=>void} [o.onStatus]  'loading 34%' | 'ready' | 'off'
 * @param {()=>void} [o.onBlocked]
 * @returns {{feed:(x:Float32Array)=>void} | null}
 */
export function startEars(o) {
  const sr = o.sampleRate, ring = new Float32Array(Math.round(sr * KEEP_SEC));
  let written = 0;                       // samples written in total
  let segStart = null;                   // sample count when this phrase was first heard
  let worker = null, ready = false, nextId = 1;
  const waiting = new Map();
  const status = (s) => o.onStatus && o.onStatus(s);

  try {
    worker = new Worker(new URL(`./whisper-worker.js${new URL(import.meta.url).search}`, import.meta.url), { type: 'module' });
    const got = new Map();
    worker.onmessage = (e) => {
      const d = e.data;
      if (d.type === 'progress') { got.set(d.file, [d.loaded, d.total]); let a = 0, b = 0; for (const [l, t] of got.values()) { a += l; b += t; } status(`loading ${Math.round((100 * a) / b)}%`); }
      else if (d.type === 'ready') { ready = true; status('ready'); }
      else if (d.type === 'failed') { ready = false; status('off'); }
      else if (d.type === 'warn') console.warn('whisper', d.message);
      else if (d.type === 'text') { const f = waiting.get(d.id); waiting.delete(d.id); if (f) f(d.text); }
    };
    worker.onerror = (e) => { console.warn('whisper worker', e.message); ready = false; status('off'); };
    worker.postMessage({ type: 'load' });
    status('loading');
  } catch (e) { console.warn('no whisper', e); status('off'); }

  function clip(fromSample) {
    const to = written, from = Math.max(fromSample, to - ring.length + 1, 0);
    const out = new Float32Array(to - from);
    for (let i = 0; i < out.length; i++) out[i] = ring[(from + i) % ring.length];
    return out;
  }
  function transcribe(audio) {
    return new Promise((resolve) => {
      const id = nextId++;
      waiting.set(id, resolve);
      worker.postMessage({ type: 'transcribe', id, audio }, [audio.buffer]);
      setTimeout(() => { if (waiting.has(id)) { waiting.delete(id); resolve(null); } }, 12000);
    });
  }

  // The browser cuts a sentence into pieces at every little pause. Gather the pieces until you've
  // been quiet for GAP_MS, then hand over the whole sentence (and Whisper hears the whole clip).
  // Never wait more than MAX_MS from the first word: guitar noise can keep the browser's
  // half-heard words coming forever, and then nothing would ever be handed over.
  let parts = [], altsAll = [], interim = '', flushTimer = null, firstAt = 0;
  const soFar = () => [...parts, interim].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  const later = (ms = GAP_MS) => {
    if (!firstAt) firstAt = performance.now();
    clearTimeout(flushTimer); flushTimer = setTimeout(flush, Math.max(0, Math.min(ms, firstAt + MAX_MS - performance.now())));
  };
  async function flush() {
    flushTimer = null;
    if (interim) parts.push(interim); // the browser never finalised the last piece
    const text = parts.join(' ').replace(/\s+/g, ' ').trim();
    const alts = altsAll.length ? altsAll : [text];
    const start = segStart != null ? segStart - PREROLL_SEC * sr : written - 3 * sr;
    parts = []; altsAll = []; interim = ''; segStart = null; firstAt = 0;
    if (!text) return;
    if (!ready) { o.onText(text, alts, 'browser'); return; }
    const audio = to16k(clip(Math.round(start)), sr);
    const w = cleanText(await transcribe(audio));
    if (!w) { o.onText(text, alts, 'browser'); return; }
    o.onText(w, [w, ...alts.filter((a) => a && a.trim().toLowerCase() !== w.toLowerCase())], 'whisper');
  }
  const v = listen((text, alts) => {
    parts.push(text.trim()); interim = '';
    // other versions of the whole sentence so far: earlier pieces + each alternative of this piece
    const before = parts.slice(0, -1).join(' ');
    altsAll = [soFar(), ...alts.slice(1).map((a) => `${before} ${a}`.trim())];
    if (o.onInterim) o.onInterim(soFar());
    later();
  }, {
    onInterim: (t) => { if (segStart == null) segStart = written; interim = t.trim(); if (o.onInterim) o.onInterim(soFar()); later(GAP_MS + 2000); }, // still talking: wait for the browser's final words
    onBlocked: o.onBlocked,
    onState: o.onState,
    ignore: o.ignore,
  });
  if (!v) { if (worker) worker.terminate(); return null; }
  return {
    feed(x) {
      for (let i = 0; i < x.length; i++) ring[(written + i) % ring.length] = x[i];
      written += x.length;
    },
    get whisperReady() { return ready; },
  };
}
