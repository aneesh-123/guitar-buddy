// Guided lesson: play the first half, get one thing to work on, drill it, play the second half.
//
// The player just plays; nothing interrupts them mid-phrase. At the halfway point the
// coach looks at that one run and picks a single note to work on: a wrong note first,
// then a pause, then the slowest move. If the half was clean it previews the trickiest
// move instead, so there is always one concrete, small thing to practise.
import { STRING_NAMES, midiToName } from './notes.js';

const FINGER = { 1: 'index finger', 2: 'middle finger', 3: 'ring finger', 4: 'pinky' };

/** Bar number (1-based, across the whole tab) of each note. */
export function barNumbers(tabText, notes) {
  const lines = tabText.replace(/\r/g, '').split('\n');
  const barsIn = (line) => Math.max(1, (lines[line].match(/\|/g) || []).length - 1);
  const blockBars = new Map(); // block -> bars in it
  const blockOf = (n) => Math.floor(n.column / 100000);
  for (const n of notes) if (!blockBars.has(blockOf(n))) blockBars.set(blockOf(n), barsIn(n.at[0].line));
  const blocks = [...blockBars.keys()].sort((a, b) => a - b);
  const before = new Map(); let sum = 0;
  for (const b of blocks) { before.set(b, sum); sum += blockBars.get(b); }
  return notes.map((n) => {
    const a = n.at[0], l = lines[a.line];
    const pipes = (l.slice(0, a.col).match(/\|/g) || []).length; // the first one is after the string label
    return before.get(blockOf(n)) + Math.max(1, pipes);
  });
}

/** Split the song into two halves at the tab line (or else the bar) nearest the middle. Returns the index the second half starts at. */
export function halfway(notes, bars) {
  const mid = notes.length / 2;
  const cands = (key) => notes.map((n, i) => i).filter((i) => i > 0 && key(i) !== key(i - 1));
  const block = (i) => Math.floor(notes[i].column / 100000);
  for (const list of [cands(block), bars ? cands((i) => bars[i]) : []]) {
    const ok = list.filter((i) => i >= notes.length * 0.3 && i <= notes.length * 0.7);
    if (ok.length) return ok.reduce((a, b) => (Math.abs(b - mid) < Math.abs(a - mid) ? b : a));
  }
  return Math.round(mid);
}

// note names without the octave read easier in a sentence ("the C", not "the C4")
const pc = (n) => (typeof n === 'number' ? midiToName(n) : n.name).replace(/-?\d+$/, '');
const where = (n) => `${STRING_NAMES[n.string]} string, ${n.fret === 0 ? 'open' : 'fret ' + n.fret}`;
// open-position fingering (fret 1 = index ... fret 4 = pinky); higher up it depends on the hand position
const fingerFor = (n) => (n.fret >= 1 && n.fret <= 4 ? FINGER[n.fret] : null);

/** One or two sentences on how to make the move from `prev` into `n`, and how to finger it. */
export function moveTip(prev, n, notes = null) {
  // a repeated note: the work is in getting to the first one
  if (prev && prev.midi === n.midi && prev.string === n.string && notes) {
    let k = n.index - 1;
    while (k > 0 && notes[k - 1].midi === n.midi && notes[k - 1].string === n.string) k--;
    return moveTip(notes[k - 1] || null, notes[k]) + ` It comes twice: keep your finger down and just pick again.`;
  }
  const f = fingerFor(n), fp = prev && fingerFor(prev);
  const press = n.fret === 0 ? `the open ${STRING_NAMES[n.string]} string` : `${where(n)}${f ? ` (${f})` : ''}`;
  if (!prev) return `The ${pc(n)} is ${press}. Get it ready before you start.`;
  if (prev.midi === n.midi && prev.string === n.string) return `It's the same note again: keep your finger where it is and just pick again.`;
  const parts = [];
  if (prev.string !== n.string) {
    const dir = n.string > prev.string ? 'down to the thicker' : 'up to the thinner';
    parts.push(`You cross from the ${STRING_NAMES[prev.string]} string ${dir} ${STRING_NAMES[n.string]} string here. Aim the pick at it while the ${pc(prev)} rings, so you're not hunting for it.`);
  }
  if (n.fret === 0) parts.push(`The ${pc(n)} is the open string: just lift your finger off.`);
  else if (prev.string === n.string && prev.fret > n.fret && f) parts.push(`The ${pc(n)} is fret ${n.fret}, ${f}. Keep it resting there while you play the ${pc(prev)}, then just lift the ${fp || 'other finger'}.`);
  else if (prev.fret === 0 && f) parts.push(`The ${pc(n)} is ${press}. Have that finger hovering over the fret while the open ${pc(prev)} rings, then press.`);
  else parts.push(`The ${pc(n)} is ${press}${fp && f && fp !== f ? `; the ${pc(prev)} before it was your ${fp}` : ''}.`);
  return parts.join(' ');
}

/** How awkward a move is when we have nothing else to go on (clean run). */
function moveCost(prev, n) {
  if (!prev || (prev.midi === n.midi && prev.string === n.string)) return 0;
  return 2 * Math.abs(prev.string - n.string) + Math.abs(prev.fret - n.fret) + (n.fret > 0 && prev.fret > n.fret ? 1 : 0);
}

const beatWords = (b) => ({ 0.25: 'a quarter of a beat', 0.5: 'half a beat', 0.75: 'three quarters of a beat', 1: '1 beat', 1.5: '1½ beats', 2: '2 beats', 3: '3 beats', 4: '4 beats' }[b] || `${b} beats`);
const roughBeats = (x) => (x < 0.75 ? 'about half a beat' : x < 1.25 ? 'about 1 beat' : x < 1.75 ? 'about 1½ beats' : `about ${Math.round(x)} beats`);

/**
 * Rhythm slips, forgiving: only a held note cut clearly short, or a quick note clearly
 * dragged, judged against the player's own tempo (no metronome). Needs note lengths in beats.
 * @returns {Array<{index, kind:'short'|'long', beats, played, size}>}  index = the note whose length was off
 */
export function rhythmIssues(run, beats) {
  if (!beats || !run.pace) return [];
  const out = [];
  for (const n of run.notes) {
    if (n.gap == null || n.pause || n.index < 1) continue;
    const b = beats[n.index - 1], played = n.gap / run.pace, r = played / b;
    if (b > 1 && r < 0.75) out.push({ index: n.index - 1, kind: 'short', beats: b, played, size: Math.abs(Math.log(r)) });
    else if (b < 1 && r > 1.7) out.push({ index: n.index - 1, kind: 'long', beats: b, played, size: Math.abs(Math.log(r)) });
  }
  return out;
}

/** How to count a rhythm figure starting at note i. */
export function countTip(notes, beats, i) {
  const b = beats[i], nb = beats[i + 1];
  if (b === 1.5 && nb === 0.5) return `Count it out loud: “one, two-AND, three, four”. The ${pc(notes[i])} starts on “one” and keeps ringing through “two”; the ${pc(notes[i + 1])} sneaks in on the “AND”` +
    (notes[i + 2] ? `, and the ${pc(notes[i + 2]) === pc(notes[i + 1]) ? 'next ' : ''}${pc(notes[i + 2])} lands on “three”${beats[i + 2] >= 2 ? ' and rings to the end of the bar' : ''}.` : '.');
  if (b >= 2) return `Let the ${pc(notes[i])} ring: count “one, two${b >= 3 ? ', three' : ''}” before you move on.`;
  if (b < 1) return `The ${pc(notes[i])} is a quick one: think of it as a lead-in that falls straight onto the next note.`;
  return `Tap your foot and say the beats as you play. ▶ Hear it plays it in rhythm.`;
}

/**
 * Pick the one thing to work on from the first half's run.
 * @param {object} run  summariseRun() of the first half (notes carry global indices)
 * @param {Array} notes  all parseTab notes
 * @param {number[]} bars  barNumbers()
 * @param {number} half  index where the second half starts
 * @returns {{index, kind:'wrong'|'pause'|'slow'|'clean', start, end, title, why, tip, again:number[], bar}}
 */
export function pickFocus(run, notes, bars, half, beats = null) {
  const rhythm = new Map(rhythmIssues(run, beats).filter((x) => x.index < half).map((x) => [x.index, x]));
  const scored = run.notes.filter((r) => r.index < half).map((r) => {
    const rel = r.gap != null && run.pace ? r.gap / run.pace / (r.len || 1) : 0;
    const rh = rhythm.get(r.index);
    const score = (rh ? 2 + Math.min(0.95, rh.size) : 0) + 3 * r.wrong.length + 3 * (r.partials || 0) + (r.missed && !r.skipped ? 2 : 0) + (r.pause ? 2 : 0) + Math.min(0.9, Math.max(0, rel - 1) / 4); // a wrong note outranks any pause
    return { r, rel, score };
  });
  let best = scored.filter((s) => s.score > 0).sort((a, b) => b.score - a.score)[0];
  let kind;
  if (best && (best.r.wrong.length || best.r.partials)) kind = 'wrong';
  else if (best && rhythm.has(best.r.index)) kind = 'rhythm';
  else if (best && (best.r.pause || (best.r.missed && !best.r.skipped))) kind = 'pause';
  else if (best && best.rel >= 1.4) kind = 'slow';
  else {
    kind = 'clean';
    let bi = 1;
    for (let i = 1; i < half; i++) if (moveCost(notes[i - 1], notes[i]) > moveCost(notes[bi - 1], notes[bi])) bi = i;
    best = scored.find((s) => s.r.index === bi) || { r: { index: bi, wrong: [], gap: null }, rel: 0 };
  }
  // a long note cut short and the quick note after it dragged: that's one slip (played evenly)
  let pair = false;
  if (kind === 'rhythm' && rhythm.get(best.r.index).kind === 'long' && rhythm.get(best.r.index - 1)?.kind === 'short') {
    best = scored.find((x) => x.r.index === best.r.index - 1); pair = true;
  }
  const i = best.r.index, n = notes[i], prev = notes[i - 1] || null;
  const start = Math.max(0, i - (kind === 'rhythm' ? 1 : 2)), end = Math.min(half, i + (kind === 'rhythm' ? 3 : 2));
  const bar = bars[i];
  let title, why;
  if (kind === 'wrong') {
    const m = best.r.wrong[0];
    title = `The ${pc(n)} in bar ${bar} tripped you up.`;
    if (m == null) why = `Not all of its strings rang.`;
    else {
      const d = m - n.midi;
      why = `I heard ${pc(m)} there instead` + (Math.abs(d) <= 4 && n.fret + d >= 0 ? `, which is ${n.fret + d === 0 ? 'the open string' : 'fret ' + (n.fret + d)} instead of ${n.fret === 0 ? 'open' : 'fret ' + n.fret}.` : '.');
    }
  } else if (kind === 'rhythm') {
    const rh = rhythm.get(i);
    if (pair) {
      title = `The rhythm in bar ${bar}: long, then quick.`;
      why = `The ${pc(n)} is ${beatWords(rh.beats)} and the ${pc(notes[i + 1])} after it only ${beatWords(beats[i + 1])}. You played them about evenly.`;
    } else if (rh.kind === 'short') {
      title = `The rhythm in bar ${bar}: hold the ${pc(n)} longer.`;
      why = `It's a long note, ${beatWords(rh.beats)}, so the tune can breathe before the ${pc(notes[i + 1])}. You gave it ${roughBeats(rh.played)}.`;
    } else {
      title = `The rhythm in bar ${bar}: the ${pc(n)} is a quick one.`;
      why = `It's only ${beatWords(rh.beats)} and leads straight into the ${pc(notes[i + 1])}. You held it ${roughBeats(rh.played)}.`;
    }
  } else if (kind === 'pause') {
    title = `You paused before the ${pc(n)} in bar ${bar}.`;
    why = best.r.gap != null && run.pace ? `That gap was about ${best.r.gap.toFixed(1)} s; most of your notes came every ${run.pace.toFixed(1)} s.` : `You lost the flow there for a moment.`;
  } else if (kind === 'slow') {
    title = `The move into the ${pc(n)} in bar ${bar} was your slowest.`;
    why = `It took about ${best.rel.toFixed(1)}× as long as your other notes. Small thing, but it's where the tune stutters.`;
  } else {
    title = `Clean first half! One move to polish before you go on.`;
    why = `Going into the ${pc(n)} in bar ${bar} is the trickiest change in this part.`;
  }
  // the same move later in the song (for the second half: "watch for it")
  const again = [];
  if (kind === 'rhythm') { for (let j = half; j < notes.length - 1; j++) if (beats[j] === beats[i] && beats[j + 1] === beats[i + 1]) again.push(j); }
  else for (let j = Math.max(1, half); j < notes.length; j++) if (notes[j].midi === n.midi && prev && notes[j - 1].midi === prev.midi) again.push(j);
  const tip = kind === 'rhythm' ? countTip(notes, beats, i) : moveTip(prev, n, notes);
  return { index: i, kind, start, end, title, why, tip, again, bar };
}

/** Did a note go cleanly in a run summary? With beats, its length (judged at the next note) must be right too. */
export function cleanAt(run, index, beats = null) {
  const r = run.notes.find((x) => x.index === index);
  if (!r || r.wrong.length || r.partials || (r.missed && !r.skipped) || r.pause) return false;
  return !beats || !rhythmIssues(run, beats).some((x) => x.index === index);
}
