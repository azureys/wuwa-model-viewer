// Downloads the 360° environments listed in web/src/environments.js from Poly Haven (CC0) and writes, for
// each, web/envs/<id>.jpg (8192×4096), <id>_4k.jpg (4096×2048) and <id>_t.jpg (thumbnail, 384×192).
// Files already there are kept, so a cached folder only fetches what is new.
//   usage: node tools/fetch-envs.mjs [webDir]        (needs `npm ci` in tools/ for sharp)
import fs from 'node:fs'; import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const sharp = require('sharp');
const web = path.resolve(process.argv[2] ?? new URL('../web', import.meta.url).pathname);
// imported as text so web/ needs no package.json to be read as a module
const { ENVIRONMENTS } = await import('data:text/javascript,' + encodeURIComponent(fs.readFileSync(path.join(web, 'src/environments.js'), 'utf8')));
const out = path.join(web, 'envs');
fs.mkdirSync(out, { recursive: true });
sharp.cache(false);
const UA = { 'user-agent': 'wuwa-model-viewer build (github.com/azureys/wuwa-model-viewer)' };
const sizes = [['', 8192, 85], ['_4k', 4096, 86], ['_t', 384, 78]];
let failed = 0;
for (const { id } of ENVIRONMENTS) {
  const want = sizes.filter(([s]) => !fs.existsSync(path.join(out, `${id}${s}.jpg`)));
  if (!want.length) continue;
  try {
    const info = await (await fetch(`https://api.polyhaven.com/files/${id}`, { headers: UA })).json();
    const url = info?.tonemapped?.url;
    if (!url) throw new Error('no tonemapped picture');
    const res = await fetch(url, { headers: UA });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const src = Buffer.from(await res.arrayBuffer());
    // decoded once (the sources are up to 20K wide), at the largest size; the others come from that
    const base = await sharp(src, { limitInputPixels: false }).resize(8192, 4096, { fit: 'fill', kernel: 'lanczos3' }).raw().toBuffer({ resolveWithObject: true });
    for (const [s, w, q] of want) {
      await sharp(base.data, { raw: base.info }).resize(w, w / 2, { fit: 'fill', kernel: 'lanczos3' })
        .jpeg({ quality: q, mozjpeg: true })
        .toFile(path.join(out, `${id}${s}.jpg`));
    }
    console.log(`${id}: ${(src.length / 1e6).toFixed(1)} MB source → ${(fs.statSync(path.join(out, `${id}.jpg`)).size / 1e6).toFixed(1)} MB`);
  } catch (e) { failed++; console.warn(`${id}: ${e.message}`); }
}
// drop pictures no longer on the list
const ids = new Set(ENVIRONMENTS.map((e) => e.id));
for (const f of fs.readdirSync(out)) if (!ids.has(f.replace(/(_4k|_t)?\.jpg$/, ''))) fs.rmSync(path.join(out, f));
console.log(`environments: ${ENVIRONMENTS.length - failed}/${ENVIRONMENTS.length}`);
if (failed > ENVIRONMENTS.length / 2) process.exit(1);
