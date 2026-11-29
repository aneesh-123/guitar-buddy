// Video lesson next to the tab: a YouTube player plus the tab <-> video time links.
import { VideoSync, TabFollower, youtubeId, youtubeStart, fmtTime } from '../src/index.js';

const $ = (id) => document.getElementById(id);
let apiPromise = null;

function loadYouTubeApi() {
  if (window.YT && window.YT.Player) return Promise.resolve(window.YT);
  if (apiPromise) return apiPromise;
  apiPromise = new Promise((resolve, reject) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { if (prev) prev(); resolve(window.YT); };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => { apiPromise = null; reject(new Error('Could not reach YouTube. Check your internet connection.')); };
    document.head.appendChild(s);
  });
  return apiPromise;
}

function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}

const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode etc. */ } },
};

export class VideoPanel {
  /**
   * @param {object} o
   * @param {()=>({a:number,b:number}|null)} o.getSelection
   * @param {(playing:boolean)=>void} o.onPlaying   mic should ignore the speakers while the video plays
   * @param {(noteIndex:number)=>void} o.onPosition  note at the video's current time (-1 = none)
   * @param {()=>void} o.onChange  marks changed (redraw)
   */
  constructor(o) {
    this.o = o;
    this.player = null; this.ready = false; this.playing = false;
    this.sync = null; this.key = null; this.url = '';
    this.loopRange = null; this.lastPos = -2;
    $('ytLoad').onclick = () => this.load($('ytUrl').value);
    $('ytUrl').onkeydown = (e) => { if (e.key === 'Enter') this.load($('ytUrl').value); };
    $('markBtn').onclick = () => this.markSelected();
    $('clearMarks').onclick = () => { if (this.sync) { this.sync.clear(); this._save(); this._help(); this.o.onChange(); } };
    $('autoLink').onclick = () => (this.auto ? this.stopAutoLink('Stopped.') : this.startAutoLink());
    $('watchSel').onclick = () => { const s = this.o.getSelection(); if (s) this.playNotes(s.a, s.b); };
    $('marks').onclick = (e) => {
      const b = e.target.closest('button[data-unmark]');
      if (b && this.sync) { this.sync.unmark(+b.dataset.unmark); this._save(); this._help(); this.o.onChange(); }
    };
    document.addEventListener('keydown', (e) => {
      if (e.target.closest('input, textarea, select')) return;
      if (e.key === 'm' || e.key === 'M') { e.preventDefault(); this.markSelected(); }
    });
    setInterval(() => this._tick(), 100);
  }

  /**
   * Auto-link: listen to this tab's own audio (the video) while it plays, follow the tab
   * with it, and mark the video time of every note it hears. Nothing is recorded or saved
   * except the times.
   */
  async startAutoLink() {
    if (!this.player || !this.ready) { $('ytMsg').textContent = 'Load a video first.'; return; }
    let stream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: true, // browsers require it; it's stopped straight away
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        preferCurrentTab: true, selfBrowserSurface: 'include', systemAudio: 'include', surfaceSwitching: 'exclude',
      });
    } catch (e) {
      $('ytMsg').textContent = 'Auto-link needs you to share this tab (with "Share tab audio" ticked). ' + (e.name === 'NotAllowedError' ? '' : e.message);
      return;
    }
    stream.getVideoTracks().forEach((t) => t.stop());
    if (!stream.getAudioTracks().length) {
      $('ytMsg').innerHTML = 'No sound came through. Press Auto-link again, pick <b>this tab</b>, and tick <b>Share tab audio</b>.';
      return;
    }
    const ctx = await this.o.getAudio();
    const src = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, 'mic-tap');
    src.connect(node);
    const notes = this.sync.notes;
    const f = new TabFollower({ sampleRate: ctx.sampleRate, expected: notes });
    let lastT = -1, linked = 0;
    f.onEvent = (ev) => {
      if (ev.type === 'hit') {
        // video time of the note = video time now, minus how long ago (in audio) it started
        const vt = this.player.getCurrentTime() - (f.det.time - ev.time);
        if (vt > lastT) { this.sync.mark(ev.expected.index, vt); lastT = vt; linked++; }
        this._save(); this._help(); this.o.onChange();
        $('ytMsg').textContent = `Listening… linked note ${ev.expected.index + 1} of ${notes.length} at ${fmtTime(vt)}.`;
      } else if (ev.type === 'done') {
        this.stopAutoLink(`Done: linked ${linked} of ${notes.length} notes; the rest are filled in. Click any part of the tab to check it.`);
      }
    };
    node.port.onmessage = (e) => { if (this.playing) f.process(e.data); };
    stream.getAudioTracks()[0].onended = () => this.auto && this.stopAutoLink(`Sharing stopped. Linked ${linked} notes so far.`);
    this.sync.clear();
    this.auto = { stream, src, node, f };
    $('autoLink').textContent = '■ Stop auto-link';
    $('ytMsg').textContent = 'Listening to the video. Play it from where the song starts; it follows along in the tab.';
    this.loopRange = null;
    this.player.playVideo();
    this._help(); this.o.onChange();
  }

  stopAutoLink(msg) {
    const a = this.auto;
    if (!a) return;
    this.auto = null;
    a.node.port.onmessage = null;
    try { a.src.disconnect(); a.node.disconnect(); } catch { /* already gone */ }
    a.stream.getTracks().forEach((t) => t.stop());
    $('autoLink').textContent = '🎧 Auto-link while it plays';
    if (msg) $('ytMsg').textContent = msg;
    this._help(); this.o.onChange();
  }

  get linked() { return !!this.sync && this.sync.size >= 1 && this.ready; }

  /** New tab loaded: restore the video and marks saved for it, if any. */
  setTab(tabText, notes) {
    this.key = 'gt-video:' + hash(tabText.trim());
    const saved = store.get(this.key);
    this.sync = new VideoSync(notes, { marks: saved?.marks || {} });
    this.loopRange = null;
    if (saved?.url) { $('ytUrl').value = saved.url; this.load(saved.url, { keepMarks: true }); }
    else { $('ytUrl').value = ''; this._destroy(); }
    this._help();
  }

  async load(url, { keepMarks = false } = {}) {
    const id = youtubeId(url);
    if (!id) { $('ytMsg').textContent = url.trim() ? "That doesn't look like a YouTube link." : ''; return; }
    if (!keepMarks && url !== this.url && this.sync) this.sync.clear();
    this.url = url;
    this._save();
    $('ytMsg').textContent = 'Loading video…';
    let YT;
    try { YT = await loadYouTubeApi(); } catch (e) { $('ytMsg').textContent = e.message; return; }
    const start = youtubeStart(url);
    $('ytWrap').hidden = false;
    if (this.player && this.ready) { this.player.cueVideoById({ videoId: id, startSeconds: start }); $('ytMsg').textContent = ''; this._help(); return; }
    this._destroy(true);
    this.player = new YT.Player('yt', {
      videoId: id,
      playerVars: { start, rel: 0, modestbranding: 1, playsinline: 1, origin: location.origin },
      events: {
        onReady: () => { this.ready = true; $('ytMsg').textContent = ''; this._help(); this.o.onChange(); },
        onStateChange: (e) => this._setPlaying(e.data === 1 || e.data === 3),
        onError: (e) => {
          $('ytMsg').textContent = e.data === 101 || e.data === 150
            ? "This video's owner doesn't allow it to play outside YouTube. Try another video of the same song."
            : "YouTube couldn't play that video (it may be private or removed).";
        },
      },
    });
  }

  /** Mark the selected note as starting at the video's current time. */
  markSelected() {
    if (!this.player || !this.ready) { $('ytMsg').textContent = 'Load a video first.'; return; }
    const s = this.o.getSelection();
    if (!s) { $('ytMsg').textContent = 'Click the note in the tab first, then press M when the video plays it.'; return; }
    // people press a moment after they hear it
    const t = this.player.getCurrentTime() - (this.playing ? 0.15 : 0);
    this.sync.mark(s.a, t);
    this._save();
    $('ytMsg').textContent = `Marked note ${s.a + 1} at ${fmtTime(t)}.`;
    this._help();
    this.o.onChange();
  }

  /** Jump the video to notes a..b and play them (looping if the box is ticked). */
  playNotes(a, b) {
    if (!this.linked) return false;
    const r = this.sync.range(a, b);
    // a little lead-in so the first note isn't clipped
    this.loopRange = { start: Math.max(0, r.start - 0.4), end: r.end + 0.3 };
    this.player.seekTo(this.loopRange.start, true);
    this.player.playVideo();
    return true;
  }

  stop() { if (this.player && this.ready) this.player.pauseVideo(); this.loopRange = null; }

  _tick() {
    if (!this.player || !this.ready || !this.player.getCurrentTime) return;
    const t = this.player.getCurrentTime();
    if (this.loopRange && this.playing && t >= this.loopRange.end) {
      if ($('loopSel').checked) this.player.seekTo(this.loopRange.start, true);
      else { this.player.pauseVideo(); this.loopRange = null; }
    }
    const pos = this.playing && this.sync && this.sync.size ? this.sync.noteAt(t) : -1;
    if (pos !== this.lastPos) { this.lastPos = pos; this.o.onPosition(pos); }
  }

  _setPlaying(p) {
    if (p === this.playing) return;
    this.playing = p;
    if (!p) this.loopRange = this.loopRange && $('loopSel').checked ? this.loopRange : null;
    this.o.onPlaying(p);
  }

  _destroy(keepBox) {
    if (this.player && this.player.destroy) this.player.destroy();
    this.player = null; this.ready = false; this._setPlaying(false);
    if (!keepBox) { $('ytWrap').hidden = true; $('ytMsg').textContent = ''; }
    if (!$('yt')) { const d = document.createElement('div'); d.id = 'yt'; $('ytWrap').appendChild(d); }
  }

  _save() { if (this.key) store.set(this.key, { url: this.url, marks: this.sync ? this.sync.toJSON() : {} }); }

  _help() {
    const n = this.sync ? this.sync.size : 0;
    let h;
    if (!this.player) h = 'Paste a YouTube lesson for this song. Once it is linked, you can select any part of the tab and the video jumps there.';
    else if (this.auto) h = '<b>Auto-linking:</b> let the video play through the song. The tab fills in as it hears each note.';
    else if (n === 0) h = '<b>Link it to the tab (once per video):</b> press <b>🎧 Auto-link</b>, share this tab with its audio, and let the video play through the song. Or by hand: click the first note in the tab, play the video, and press <b>M</b> the moment that note is played; then the same for a note near the end.';
    else if (n === 1) h = 'One more: click a note <b>near the end</b> of the tab and press <b>M</b> when the video plays it. The notes in between are filled in.';
    else h = '<b>Linked.</b> Click a note, or drag across several, to watch that part. If a spot is off, click that note, find the right moment in the video and press <b>M</b>.';
    $('syncHelp').innerHTML = h;
    $('marks').innerHTML = n > 8 ? `${n} notes linked.` : n ? 'Marks: ' + [...this.sync.marks.entries()].sort((a, b) => a[0] - b[0])
      .map(([i, t]) => `<span class="mark">note ${i + 1} @ ${fmtTime(t)} <button data-unmark="${i}" title="Remove">×</button></span>`).join(' ') : '';
    $('markBtn').disabled = !this.player;
    $('autoLink').disabled = !this.player || !navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia;
    $('watchSel').disabled = !(n >= 1 && this.player);
  }
}
