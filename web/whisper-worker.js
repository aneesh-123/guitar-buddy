// Whisper (OpenAI's open speech model) running in this browser tab, in a worker so the page
// keeps listening to the guitar while it transcribes. The model is downloaded from Hugging Face
// the first time (about 80 MB) and then kept in the browser's cache. No key, nothing sent anywhere.
// transformers.js comes from the jsDelivr CDN (its runtime files load from there too), pinned to 4.3.2
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js';

env.allowLocalModels = false;
const MODELS = ['Xenova/whisper-base.en', 'Xenova/whisper-tiny.en']; // better first; smaller if that fails
let asr = null, loading = null;

async function load() {
  for (const m of MODELS) {
    try {
      asr = await pipeline('automatic-speech-recognition', m, {
        device: 'wasm', dtype: 'q8',
        progress_callback: (p) => { if (p.status === 'progress' && p.total) postMessage({ type: 'progress', model: m, file: p.file, loaded: p.loaded, total: p.total }); },
      });
      postMessage({ type: 'ready', model: m });
      return;
    } catch (e) { postMessage({ type: 'warn', message: `${m}: ${e && e.message}` }); }
  }
  postMessage({ type: 'failed' });
}

onmessage = async (e) => {
  const d = e.data;
  if (d.type === 'load') { loading ||= load(); return; }
  if (d.type === 'transcribe') {
    if (loading) await loading;
    if (!asr) { postMessage({ type: 'text', id: d.id, text: null }); return; }
    try {
      const out = await asr(d.audio);
      postMessage({ type: 'text', id: d.id, text: out && out.text != null ? out.text : null });
    } catch (err) { postMessage({ type: 'text', id: d.id, text: null, error: String(err && err.message) }); }
  }
};
