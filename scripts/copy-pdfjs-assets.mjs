// Copies PDF.js runtime assets (cmaps, standard fonts, wasm, ICC profiles) into
// public/pdfjs so the app never fetches them from a CDN. Runs before dev/build.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pdfjsRoot = dirname(require.resolve('pdfjs-dist/package.json'));
const target = join(root, 'public', 'pdfjs');
const folders = ['cmaps', 'standard_fonts', 'wasm', 'iccs'];

/**
 * Files of pdfjs-dist that are not shipped:
 * - standard_fonts/LiberationSans-*.ttf and LICENSE_LIBERATION: Liberation 1.07, licensed
 *   under GPL-2.0 with a font exception (not allowed in this project). PDF.js fetches them
 *   only when `useSystemFonts` is false, which is never the case in a browser (Helvetica
 *   then falls back to a system font, as it does today).
 * - wasm/quickjs-eval.* (+ licences): the QuickJS engine of PDF.js's scripting sandbox.
 *   The app never runs PDF JavaScript, so the engine is not shipped at all.
 */
const excluded = [
  /^standard_fonts\/LiberationSans-.*\.ttf$/,
  /^standard_fonts\/LICENSE_LIBERATION$/,
  /^wasm\/quickjs-eval\./,
  /^wasm\/LICENSE_(PDFJS_)?QUICKJS$/,
];

rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
for (const folder of folders) {
  const source = join(pdfjsRoot, folder);
  if (!existsSync(source)) {
    console.error(`copy-pdfjs-assets: missing ${source}`);
    process.exit(1);
  }
  cpSync(source, join(target, folder), { recursive: true });
}
cpSync(join(pdfjsRoot, 'LICENSE'), join(target, 'LICENSE'));
for (const folder of folders) {
  for (const file of readdirSync(join(target, folder))) {
    if (excluded.some((pattern) => pattern.test(`${folder}/${file}`))) {
      rmSync(join(target, folder, file));
    }
  }
}
console.log(`copy-pdfjs-assets: copied ${folders.join(', ')} to public/pdfjs`);
