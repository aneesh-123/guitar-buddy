// Bring your own tab: pasted text (Ultimate Guitar, Songsterr export, any ASCII tab) -> a song
// the tutor can teach ({title, parts, order}, the same format as the practice page's songs).
//
// Keeps only the 6-line tab staves; lyrics, chord names and comments are dropped.
// Section headers become parts: "[Intro]", "[Verse 1]", "Riff 2:", "Chorus:" (a short line in
// brackets, or ending with a colon, or a short label right above a stave like "Guitar 1"). A header that comes back with the same tab is a repeat
// (same part again in the play order); with a different tab it becomes "Chorus (2)".
// No headers at all: every stave line is its own part ("Line 1", "Line 2" ...).
// Pure logic (no DOM). Imported tabs stay in the browser (localStorage), never in the repo.
import { parseTab } from './tab.js';

const TAB_BODY = /[-0-9hpbr\/\\~x|*.()=]{4,}/;
/** Same test as src/tab.js: a stave line like "e|--3--5--|". */
export function isStaffLine(line) {
  const s = line.trim();
  if (!s) return false;
  const body = s.replace(/^[A-Ga-g][#b]?\s*[|:]?/, '');
  return TAB_BODY.test(body) && /-/.test(body) && (body.match(/[A-Za-z]/g) || []).every((ch) => 'hpbrx'.includes(ch));
}

/** A section header line? Returns its name, or null. */
export function headerName(line) {
  const s = line.trim();
  let m = /^\[([^\]]{1,40})\]$/.exec(s);
  if (m) return tidy(m[1]);
  m = /^([A-Za-z][A-Za-z0-9 '#&()\-]{0,30}):$/.exec(s);
  if (m) return tidy(m[1]);
  return null;
}
/** A short label right above a stave ("Guitar 1", "Solo") counts as a header too. */
function shortName(line) {
  const s = line.trim();
  return s && s.length <= 24 && s.split(/\s+/).length <= 3 && /^[A-Za-z]/.test(s) && !/^[A-G][#b]?(m|maj|min|sus|dim|aug|add)?\d*(\s|$)/.test(s) ? tidy(s.replace(/:$/, '')) : null;
}
const tidy = (n) => n.replace(/\s+/g, ' ').trim().replace(/^./, (c) => c.toUpperCase());

/**
 * @param {string} text  pasted tab
 * @param {string} title
 * @returns {{title, parts:Object<string,string>, order:string[], imported:true}}  throws if no tab found
 */
export function importTab(text, title = 'My song') {
  const lines = text.replace(/\r/g, '').replace(/\t/g, '    ').split('\n');
  // staves: runs of 6 stave lines (anything else is skipped)
  const staves = []; // {header, text}
  let header = null, hid = 0, run = [];
  const flush = () => {
    if (run.length === 6) staves.push({ header, hid, text: run.map((l) => l.trim()).join('\n') });
    run = [];
  };
  lines.forEach((l, i) => {
    if (isStaffLine(l)) { run.push(l); if (run.length === 6) flush(); return; }
    if (run.length) flush();
    const h = headerName(l) || (isStaffLine(lines[i + 1] || '') ? shortName(l) : null);
    if (h) { header = h; hid++; }
  });
  flush();
  if (!staves.length) throw new Error('No tab found. Paste the lines that look like e|--3--5--|.');

  const parts = {}, order = [];
  const anyHeader = staves.some((s) => s.header);
  if (!anyHeader) {
    staves.forEach((s, i) => { parts[`Line ${i + 1}`] = s.text; order.push(`Line ${i + 1}`); });
  } else {
    // group consecutive staves under the same header occurrence
    const groups = [];
    let last = -1;
    for (const s of staves) {
      if (s.hid !== last) { groups.push({ name: s.header || 'Start', staves: [] }); last = s.hid; }
      groups[groups.length - 1].staves.push(s.text);
    }
    for (const g of groups) {
      const body = g.staves.join('\n\n');
      // same name and same tab = a repeat; same name, different tab = a new part
      let name = g.name, k = 2;
      while (parts[name] != null && parts[name] !== body) name = `${g.name} (${k++})`;
      parts[name] = body;
      order.push(name);
    }
  }
  const song = { title: title.trim() || 'My song', parts, order, imported: true };
  const { notes } = parseTab(order.map((n) => parts[n]).join('\n\n'));
  if (!notes.length) throw new Error('Found tab lines but no notes in them.');
  return song;
}
