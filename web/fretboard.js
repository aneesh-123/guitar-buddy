// Small SVG fretboard: high e on top (same as the tab), frets 0-15.
import { fretPositions, STRING_NAMES } from '../src/index.js';

const NS = 'http://www.w3.org/2000/svg';
const INLAYS = [3, 5, 7, 9, 15, 17];

/** Where on the neck a heard note most likely was, given where it should have been. */
export function likelyPosition(midi, target) {
  const opts = fretPositions(midi);
  if (!opts.length) return null;
  if (!target) return opts[0];
  const same = opts.find((p) => p.string === target.string);
  if (same && Math.abs(same.fret - target.fret) <= 4) return same;
  return opts.reduce((a, b) => (cost(a) <= cost(b) ? a : b));
  function cost(p) { return Math.abs(p.fret - target.fret) + 1.5 * Math.abs(p.string - target.string); }
}

/** Plain-English difference between where they played and where they should. */
export function describeMiss(played, target) {
  if (!played || !target) return '';
  const fretWord = (f) => (f === 0 ? 'open' : `fret ${f}`);
  if (played.string === target.string) {
    const d = played.fret - target.fret;
    const n = Math.abs(d);
    return `Right string, ${n} fret${n > 1 ? 's' : ''} too ${d > 0 ? 'high' : 'low'} (${fretWord(played.fret)} instead of ${fretWord(target.fret)}).`;
  }
  const dir = played.string < target.string ? 'thinner' : 'thicker';
  return `Sounds like the ${STRING_NAMES[played.string]} string (${dir} than the ${STRING_NAMES[target.string]} string you need), ${fretWord(played.fret)}.`;
}

/**
 * @param {SVGElement} svg
 * @param {{target?:{string,fret,label?}, played?:{string,fret,label?,state:'ok'|'bad'|'live'}}} s
 */
export function drawFretboard(svg, { target = null, played = null, marks = [], ghosts = [] } = {}) {
  const maxFret = Math.max(15, target?.fret ?? 0, played?.fret ?? 0);
  const W = 900, H = 190, left = 46, right = 12, top = 34, bottom = 26;
  const fw = (W - left - right) / maxFret, sh = (H - top - bottom) / 5;
  const x = (f) => (f === 0 ? left - 22 : left + (f - 0.5) * fw);  // centre of a fret space; open = left of nut
  const y = (s) => top + (s - 1) * sh;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.replaceChildren();
  const el = (tag, attrs, text) => {
    const e = document.createElementNS(NS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (text != null) e.textContent = text;
    svg.appendChild(e);
    return e;
  };
  for (const f of INLAYS) if (f <= maxFret) el('circle', { cx: x(f), cy: top + 2.5 * sh, r: 6, class: 'inlay' });
  if (12 <= maxFret) { el('circle', { cx: x(12), cy: top + 1.5 * sh, r: 6, class: 'inlay' }); el('circle', { cx: x(12), cy: top + 3.5 * sh, r: 6, class: 'inlay' }); }
  for (let f = 0; f <= maxFret; f++) {
    el('line', { x1: left + f * fw, x2: left + f * fw, y1: top, y2: top + 5 * sh, class: f === 0 ? 'nut' : 'fret' });
    if (f > 0) el('text', { x: x(f), y: H - 6, class: 'fnum' }, String(f));
  }
  for (let s = 1; s <= 6; s++) {
    el('line', { x1: left, x2: W - right, y1: y(s), y2: y(s), class: 'string', 'stroke-width': 0.8 + (s - 1) * 0.35 });
    el('text', { x: 8, y: y(s) + 4, class: 'sname' }, ['e', 'B', 'G', 'D', 'A', 'E'][s - 1]);
  }
  // the rest of the phrase, faint, with finger numbers (so you see the whole shape)
  for (const g of ghosts) {
    el('circle', { cx: x(g.fret), cy: y(g.string), r: 11, class: 'ghost' });
    if (g.finger) el('text', { x: x(g.fret), y: y(g.string) + 4.5, class: 'gnum' }, String(g.finger));
  }
  for (const t of target?.also || []) {
    el('circle', { cx: x(t.fret), cy: y(t.string), r: 12, class: 'target' });
    if (t.label) el('text', { x: x(t.fret), y: y(t.string) - 16, class: 'tlabel' }, t.label);
  }
  if (target) {
    el('circle', { cx: x(target.fret), cy: y(target.string), r: 12, class: 'target' });
    if (target.label) el('text', { x: x(target.fret), y: y(target.string) - 16, class: 'tlabel' }, target.label);
    if (target.finger) el('text', { x: x(target.fret), y: y(target.string) + 5, class: 'tnum' }, String(target.finger));
  }
  // per-string result for a shape: ✓ rang, ✗ didn't
  for (const m of marks) {
    el('circle', { cx: x(m.fret), cy: y(m.string), r: 9, class: 'played ' + (m.ok ? 'ok' : 'bad') });
    el('text', { x: x(m.fret), y: y(m.string) + 4.5, class: 'mark' }, m.ok ? '✓' : '✗');
  }
  if (played) {
    el('circle', { cx: x(played.fret), cy: y(played.string), r: 8, class: 'played ' + played.state });
    if (played.label && !(target && played.string === target.string && played.fret === target.fret))
      el('text', { x: x(played.fret), y: y(played.string) + 24, class: 'plabel ' + played.state }, played.label);
  }
}
