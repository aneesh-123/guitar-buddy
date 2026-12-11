// Voice commands: say "next", "hear it", "again"... instead of reaching for the screen.
//
// Uses the browser's own speech recognition (Chrome, Edge, Safari). Nothing to set up:
// it starts with the lesson's Start button and quietly does nothing where unsupported.
// Each command presses the first matching button that's on screen right now, so a page
// only has to say which buttons a phrase means, in order of preference.

/** Which command (if any) a transcript means. rules: [{name, re}] */
export function matchCommand(text, rules) {
  const t = ' ' + text.toLowerCase().replace(/[^a-z' ]+/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
  for (const r of rules) if (r.re.test(t)) return r;
  return null;
}

/**
 * @param {Array<{name:string, re:RegExp, press:string[]}>} rules  press = CSS selectors, first usable wins
 * @param {{hint?:HTMLElement}} o  where to show "You can say…" and what it heard
 * @returns {{stop:()=>void}|null}
 */
export function startVoice(rules, o = {}) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return null;
  const rec = new SR();
  rec.continuous = true; rec.interimResults = true; rec.lang = navigator.language || 'en-US';
  let on = true, handled = -1, lastAt = 0;
  const hint = o.hint;
  const say = (html) => { if (hint) hint.innerHTML = html; };
  const idle = () => say(`🎙 <span class="muted">You can say: ${rules.filter((r) => r.hint).map((r) => `“${r.hint}”`).join(' · ')}</span>`);
  idle();
  rec.onresult = (e) => {
    for (let i = e.resultIndex; i < e.results.length; i++) {
      if (i <= handled) continue;
      const text = e.results[i][0].transcript;
      const r = matchCommand(text, rules);
      if (!r) continue;
      const el = r.press.map((s) => document.querySelector(s)).find((b) => b && !b.disabled && b.offsetParent !== null);
      handled = i;
      if (!el || performance.now() - lastAt < 300) continue;
      lastAt = performance.now();
      say(`🎙 Heard “${text.trim()}” → <b>${el.textContent.trim() || r.name}</b>`);
      el.click();
      clearTimeout(say.t); say.t = setTimeout(idle, 2500);
    }
  };
  rec.onerror = (e) => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { on = false; say(''); } };
  rec.onend = () => { handled = -1; if (on) setTimeout(() => { try { rec.start(); } catch { /* already running */ } }, 250); };
  try { rec.start(); } catch { return null; }
  return { stop() { on = false; rec.stop(); say(''); } };
}

// Shared phrases. Word boundaries via the spaces matchCommand pads with.
export const SAY = {
  next: / (next|ok|okay|continue|move on|go on|keep going|let's go|carry on) /,
  hear: / (hear it|play it|show me|let me hear|how does it go|demo) /,
  stop: / (stop|quiet|shush) /,
  again: / (again|restart|start over|from the top|one more time|redo|retry) /,
  missed: / (missed|you missed|i played it|that was right|i got it|skip it|skip that) /,
  practise: / (practi[cs]e|work on it|loop it|let's fix it) /,
  back: / (back|full song|whole song) /,
};

/**
 * Free-form listening: calls onText(transcript) for each finished phrase, so a page can
 * understand whole requests ("zoom in on riff 2") instead of pressing buttons.
 * @returns {{stop:()=>void}|null}  null where the browser has no speech recognition
 */
export function listen(onText, o = {}) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return null;
  const rec = new SR();
  rec.continuous = true; rec.interimResults = true; rec.lang = navigator.language || 'en-US'; rec.maxAlternatives = 3;
  let on = true, fails = 0;
  const state = (s) => { if (o.onState) o.onState(s); };
  rec.onstart = () => state('on');
  rec.onspeechstart = () => state('speech');
  rec.onresult = (e) => {
    fails = 0;
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      // o.ignore(text): e.g. the page hearing its own voice. Checked per result, so you can still
      // talk over it (only words that match what it's saying are dropped).
      if (o.ignore && o.ignore(r[0].transcript)) continue;
      if (o.onInterim && !r.isFinal) o.onInterim(r[0].transcript);
      if (r.isFinal) onText(r[0].transcript, [...r].map((a) => a.transcript));
    }
  };
  rec.onerror = (e) => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { on = false; if (o.onBlocked) o.onBlocked(); return; }
    if (e.error !== 'no-speech' && e.error !== 'aborted') { fails++; state('error:' + e.error); }
  };
  // Chrome stops every minute or so, and after errors: start again (slower after repeated errors)
  rec.onend = () => { if (on) setTimeout(() => { try { rec.start(); } catch { /* already running */ } }, fails ? Math.min(5000, 400 * fails) : 250); };
  try { rec.start(); } catch { return null; }
  return { stop() { on = false; rec.stop(); } };
}
