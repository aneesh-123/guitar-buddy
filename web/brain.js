// Buddy's brain: Claude reads what you said plus a snapshot of the session (where you are,
// which bars slip, how each part is going) and answers in a few words, optionally
// taking one action on the page (zoom in, play a demo...).
//
// The site is static and public, so there's no server and no key in the repo: you paste
// your own Anthropic API key once and it stays in this browser (localStorage), sent only
// to api.anthropic.com. The SDK is vendored (web/vendor) so nothing else is loaded.
import Anthropic from './vendor/anthropic-sdk-1.18.0.js';

const KEY = 'gb-claude-key';
const MODEL = 'claude-opus-5-5';

export const ACTIONS = ['none', 'zoom_part', 'zoom_bars', 'whole_song', 'from_top', 'again', 'play_demo', 'play_slow',
  'next_part', 'prev_part', 'add_part_before', 'teach_part', 'teach_bars'];

const SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['say', 'action', 'part', 'bar_from', 'bar_to'],
  properties: {
    say: { type: 'string', description: 'What Buddy says (shown and spoken). Empty string = stay quiet.' },
    action: { type: 'string', enum: ACTIONS },
    part: { type: 'string', description: 'Exact part name for zoom_part or teach_part, else empty' },
    bar_from: { type: 'integer', description: 'First bar for zoom_bars or teach_bars, else 0' },
    bar_to: { type: 'integer', description: 'Last bar for zoom_bars or teach_bars, else 0' },
  },
};

export const getKey = () => localStorage.getItem(KEY) || '';
export function setKey(k) { if (k) localStorage.setItem(KEY, k.trim()); else localStorage.removeItem(KEY); client = null; }
export const hasKey = () => !!getKey();

let client = null;
function cli() {
  if (!client) client = new Anthropic({ apiKey: getKey(), dangerouslyAllowBrowser: true, maxRetries: 1, timeout: 30_000 });
  return client;
}

/** The part of the prompt that stays the same for a song (cached between calls). */
export function systemPrompt(song) {
  const ranges = song.partNames.map((n) => {
    const secs = song.sections.filter((s) => s.name === n);
    return `- ${n}: ${secs.map((s) => `bars ${song.bars[s.start]}–${song.bars[s.end - 1]}`).join(', then again ')}`;
  }).join('\n');
  const extra = (song.extra || []).map((n) => `\n[${n}] (extra part, not in the play order)\n${song.parts[n]}`).join('\n');
  return `You are Buddy, a calm, friendly guitar practice buddy built into a web page. Aneesh plays guitar while the page listens through the microphone and follows him through the tab. Each time he talks or types to you, you get the conversation so far and a snapshot of his session. Answer what he just said.

How to talk (Aneesh's rule: direct, to the point, what to play or what you want to hear again):
- At most about 12 words. Lead with where, then the notes, then what to do. Examples:
  "Bars 2–3: B2 → e2 4 5. Play it again."
  "Bar 12: B5 then pull off to B0. Slowly, twice."
  "Riff 2 is cleanest. Bars 2–3 slip most: B2 → e2 4 5."
- Notes are written string letter then frets: e B G D A E (e = high e string), frets after it separated by spaces, "→" between strings, e.g. "B2 → e2 4 5". Use exactly that format (the page shows it in a tab font and skips it when reading aloud), so keep the sentence sensible without the notes too.
- No praise filler, no "if you'd like", no explaining unless he asks why. No lists, markdown or emoji.
- The guitar comes first. If what was heard isn't really addressed to you (him talking to himself, counting, singing, background noise), reply with say "" and action "none".
- The mic sometimes mishears notes, so slip counts are rough hints. Still pick the worst spot and name it.

Act, don't offer:
- With "action" you can do one thing on the page: zoom_part (part = exact name), zoom_bars (bar_from, bar_to), whole_song, from_top, again (restart the current bit), play_demo / play_slow (the page plays the bit he's zoomed in on, or the part he's in), next_part, prev_part, add_part_before, teach_part (part) / teach_bars (bar_from, bar_to) = teaching mode: the page stays on that bit and coaches him through it until he plays most notes right.
- When he asks what to work on, says he's lost, or asks about a spot that slips: do it. Use teach_bars on the worst bars (usually 1–2 bars) and say where + notes + "Play it." Don't ask first.
- When he asks for something specific (zoom, play it, whole song), do it and say it in a few words.
- Otherwise "none".
- Unused fields: part "", bar_from 0, bar_to 0.

Song: ${song.title}${song.bpm ? ` (about ${Math.round(song.bpm)} bpm)` : ''}
Parts in play order, with bar numbers:
${ranges}

The tab (standard tuning, high e string on top; numbers are frets; h = hammer-on, p = pull-off):
${song.tabText}${extra}`;
}

/**
 * Ask Claude. Returns {say, action, part, bar_from, bar_to}, or throws.
 * @param {object} o  {song, state, transcript:[{who,text}], said, voice}
 */
export async function think({ song, state, transcript, said, voice, otherHearings = [] }) {
  const convo = transcript.slice(-12).map((m) => `${m.who === 'you' ? 'Aneesh' : 'Buddy'}: ${m.text}`).join('\n');
  const user = `<session>\n${JSON.stringify(state, null, 1)}\n</session>\n<conversation>\n${convo || '(none yet)'}\n</conversation>\n` +
    `Aneesh just ${voice ? 'said (heard by speech recognition over his guitar, so it may be misheard; work out what he most likely meant)' : 'typed'}: "${said}"` +
    (otherHearings.length ? `\nOther ways it was heard: ${otherHearings.map((h) => `"${h}"`).join(', ')}` : '');
  const res = await cli().beta.messages.create({
    model: MODEL,
    max_tokens: 4000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
    system: [{ type: 'text', text: systemPrompt(song), cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: user }],
  });
  if (res.stop_reason === 'refusal') return { say: 'Sorry, I can’t help with that one.', action: 'none', part: '', bar_from: 0, bar_to: 0 };
  const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  const out = JSON.parse(text);
  if (!ACTIONS.includes(out.action)) out.action = 'none';
  return out;
}

/** A short, friendly reason a call failed. */
export function whyFailed(e) {
  if (e instanceof Anthropic.AuthenticationError) return 'That API key didn’t work. Check it and paste it again.';
  if (e instanceof Anthropic.PermissionDeniedError) return 'That key isn’t allowed to use this model.';
  if (e instanceof Anthropic.RateLimitError) return 'Claude is rate-limited right now. Try again in a moment.';
  if (e instanceof Anthropic.APIConnectionError) return 'I couldn’t reach Claude. Check your connection.';
  if (e instanceof Anthropic.APIError) return `Claude returned an error (${e.status}).`;
  return 'Something went wrong asking Claude.';
}
