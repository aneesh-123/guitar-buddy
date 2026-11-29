// ASCII guitar tab -> list of expected notes the detector output can be compared to.
//
//   e|-----------------|
//   B|-----------------|
//   G|-------2h4-------|
//   D|---2-4-------4---|
//   A|-0---------------|
//   E|-----------------|
//
// Top line is the high e string (string 1), bottom line is low E (string 6).
// h, p, /, \ before a fret number mark it as legato (no new pick attack).
import { STANDARD_TUNING, midiToName } from './notes.js';

const TAB_BODY = /[-0-9hpbr\/\\~x|*.()=]{4,}/;

function isTabLine(line) {
  const s = line.trim();
  if (!s) return false;
  const body = s.replace(/^[A-Ga-g][#b]?\s*[|:]?/, '');
  return TAB_BODY.test(body) && /-/.test(body) && (body.match(/[A-Za-z]/g) || []).every((ch) => 'hpbrx'.includes(ch));
}

function stripLabel(line) {
  const m = /^\s*[A-Ga-g][#b]?\s*([|:])/.exec(line);
  if (m) return line.slice(m[0].length);
  const k = line.indexOf('|');
  return k >= 0 && k < 4 ? line.slice(k + 1) : line;
}

/**
 * @returns {{notes: Array<{index:number, string:number, fret:number, midi:number, name:string,
 *   technique:'pick'|'legato', column:number, chord:number[]|null,
 *   at: Array<{line, col, len}>}>, warnings:string[]}}
 * `at` = where the fret number(s) sit in the original text (for highlighting).
 * `notes` is in playing order. Notes that share a column (a chord) are merged into one
 * entry whose `chord` lists every pitch (and `shape` every {string, fret, midi}); the detector is single-note so any one counts.
 */
export function parseTab(text, tuning = STANDARD_TUNING) {
  const lines = text.replace(/\r/g, '').split('\n');
  const blocks = [];
  let cur = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (isTabLine(l)) cur.push({ text: l, lineNo: i });
    else { if (cur.length) blocks.push(cur); cur = []; }
  }
  if (cur.length) blocks.push(cur);
  const warnings = [];
  const raw = [];
  blocks.forEach((b, bi) => {
    if (b.length !== 6) { warnings.push(`Skipped a block with ${b.length} lines (expected 6).`); return; }
    b.forEach(({ text: line, lineNo }, li) => {
      const body = stripLabel(line);
      const labelLen = line.length - body.length;
      const string = li + 1;
      for (let c = 0; c < body.length; c++) {
        if (!/[0-9]/.test(body[c])) continue;
        let e = c + 1;
        if (e < body.length && /[0-9]/.test(body[e]) && parseInt(body.slice(c, e + 1), 10) <= 24) e++;
        const fret = parseInt(body.slice(c, e), 10);
        const before = body[c - 1] || '';
        raw.push({ string, fret, column: bi * 100000 + c, at: { line: lineNo, col: labelLen + c, len: e - c }, technique: 'hp/\\'.includes(before) && before ? 'legato' : 'pick' });
        c = e - 1;
      }
    });
  });
  raw.sort((a, b) => a.column - b.column || b.string - a.string);
  const notes = [];
  for (const r of raw) {
    const midi = tuning[r.string] + r.fret;
    const last = notes[notes.length - 1];
    if (last && last.column === r.column) {
      (last.chord ||= [last.midi]).push(midi);
      (last.shape ||= [{ string: last.string, fret: last.fret, midi: last.midi }]).push({ string: r.string, fret: r.fret, midi });
      last.at.push(r.at);
      continue;
    }
    notes.push({ index: notes.length, string: r.string, fret: r.fret, midi, name: midiToName(midi),
      technique: r.technique, column: r.column, chord: null, at: [r.at] });
  }
  if (!notes.length) warnings.push('No notes found. Paste 6 lines of tab, high e on top.');
  return { notes, warnings };
}
