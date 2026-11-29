// Cache-busting for the hosted site: browsers keep old copies of JavaScript modules, so
// after an update a page can run new HTML with old code. This gives every page an import
// map that adds ?v=<version> to every local module, and stamps the version in the page.
// Run before pushing:  node tools/stamp.js
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';

const root = new URL('..', import.meta.url);
const v = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
const mods = [
  ...readdirSync(new URL('src/', root)).filter((f) => f.endsWith('.js')).map((f) => `../src/${f}`),
  ...readdirSync(new URL('web/', root)).filter((f) => f.endsWith('.js') && f !== 'mic-worklet.js').map((f) => `./${f}`),
];
const map = `<script type="importmap">${JSON.stringify({ imports: Object.fromEntries(mods.map((m) => [m, `${m}?v=${v}`])) })}</script>`;
for (const f of readdirSync(new URL('web/', root)).filter((x) => x.endsWith('.html'))) {
  const p = new URL(`web/${f}`, root);
  let s = readFileSync(p, 'utf8');
  if (!/<script type="module"/.test(s)) continue;
  s = s.replace(/<script type="importmap">.*?<\/script>\n?/s, '');
  s = s.replace(/<script type="module"/, `${map}\n<script type="module"`);
  s = s.replace(/(<script type="module" src="[^"?]+)(\?v=\d+)?"/g, `$1?v=${v}"`);
  s = s.replace(/<meta name="version" content="[^"]*">\n?/, '').replace('<meta charset="utf-8">', `<meta charset="utf-8">\n<meta name="version" content="${v}">`);
  writeFileSync(p, s);
  console.log('stamped', f, v);
}
