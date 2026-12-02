// Songsterr track JSON -> ASCII tab the app can read (src/tab.js).
//
// Songsterr pages draw tabs with JS, but each track is a plain JSON file:
//   meta:  https://www.songsterr.com/api/meta/<songId>          (revisionId, image, tracks)
//   track: https://dqsljvtekg760.cloudfront.net/<songId>/<revisionId>/<image>/<trackIndex>.json
// Fetch the track JSON (e.g. from the browser console on songsterr.com), save it, then:
//   node tools/songsterr.js track.json [barsPerLine]
//
// Rules: string 0 in Songsterr = high e. Tied notes are skipped (no new attack).
// A note flagged hp hammers/pulls into the next note on that string, so the next one is
// written with h or p. Bends and vibrato are dropped (the fretted note is kept).
// Bars that are all rests are dropped. Spacing follows note length, roughly 2 dashes per 1/8.

export function songsterrToTab(track, barsPerLine = 4) {
  const bars = [];
  for (const m of track.measures || []) {
    const beats = (m.voices && m.voices[0] && m.voices[0].beats) || [];
    const cols = [];
    let pendingHp = new Map(); // string -> fret of the note that hammers/pulls into the next
    for (const b of beats) {
      const [n, d] = b.duration || [1, 4];
      const width = Math.min(8, Math.max(2, Math.round((16 * n) / d)));
      const col = { width, cells: {} };
      if (!b.rest) {
        for (const note of b.notes || []) {
          if (note.rest || note.dead || note.fret == null) continue;
          if (note.tie) continue;
          let mark = '';
          if (pendingHp.has(note.string)) mark = note.fret >= pendingHp.get(note.string) ? 'h' : 'p';
          col.cells[note.string] = mark + note.fret;
        }
      }
      pendingHp = new Map();
      for (const note of b.notes || []) if (note.hp && !note.rest) pendingHp.set(note.string, note.fret);
      cols.push(col);
    }
    if (cols.some((c) => Object.keys(c.cells).length)) bars.push(cols);
  }
  const strings = track.strings || 6;
  const label = ['e', 'B', 'G', 'D', 'A', 'E'];
  const renderBar = (cols) => {
    const rows = Array.from({ length: strings }, () => '-');
    for (const c of cols) {
      const w = Math.max(c.width, ...Object.values(c.cells).map((s) => s.length + 1));
      for (let s = 0; s < strings; s++) {
        const cell = c.cells[s] || '';
        rows[s] += cell + '-'.repeat(w - cell.length);
      }
    }
    return rows;
  };
  const blocks = [];
  for (let i = 0; i < bars.length; i += barsPerLine) {
    const lines = Array.from({ length: strings }, (_, s) => (label[s] || 'x') + '|');
    for (const bar of bars.slice(i, i + barsPerLine)) {
      renderBar(bar).forEach((r, s) => { lines[s] += r + '|'; });
    }
    blocks.push(lines.join('\n'));
  }
  return blocks.join('\n\n');
}

const isMain = typeof process !== 'undefined' && process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop());
if (isMain && process.argv[2]) {
  const { readFileSync } = await import('node:fs');
  const track = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  console.log(songsterrToTab(track, +(process.argv[3] || 4)));
}
