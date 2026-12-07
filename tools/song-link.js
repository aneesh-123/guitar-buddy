// Make a practice-page link that carries a song (so tabs we don't own stay out of the repo):
//   node tools/song-link.js path/to/song.json [base-url]
// song.json = {title, level?, parts:{name: tab text}, order:[part names], extra?:[parts not in the order]}
// Opening the link adds the song to that browser's practice list (localStorage).
import { readFileSync } from 'node:fs';
import { encodeSong, buildSong } from '../src/practice.js';

const [file, base = 'https://aneesh-123.github.io/guitar-buddy/web/practice.html'] = process.argv.slice(2);
const song = JSON.parse(readFileSync(file, 'utf8'));
const s = buildSong(song);
console.error(`${song.title}: ${s.notes.length} notes, parts ${s.partNames.join(', ')}${s.extra.length ? ` (+ ${s.extra.join(', ')})` : ''}`);
console.log(`${base}#add=${encodeSong(song)}`);
