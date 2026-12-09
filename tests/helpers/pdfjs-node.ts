/**
 * PDF.js in Node, used as an independent extractor in integration tests.
 * Assets are read from the local pdfjs-dist package; nothing is fetched remotely.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { TextItem } from 'pdfjs-dist/types/src/display/api';

const require = createRequire(import.meta.url);
const pdfjsRoot = dirname(require.resolve('pdfjs-dist/package.json'));

export const FIXTURES_DIR = join(import.meta.dirname, '..', 'fixtures');

export function readFixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(join(FIXTURES_DIR, name)));
}

export interface PdfjsTextItem {
  str: string;
  /** Baseline origin in PDF user space. */
  x: number;
  y: number;
  /** Unit vector of the baseline direction. */
  dirX: number;
  dirY: number;
  /** Advance width along the baseline, user space units. */
  width: number;
}

export interface PdfjsPage {
  items: PdfjsTextItem[];
  view: number[];
  rotate: number;
}

function isTextItem(item: unknown): item is TextItem {
  return typeof item === 'object' && item !== null && 'str' in item && 'transform' in item;
}

export async function pdfjsExtract(bytes: Uint8Array, password?: string): Promise<PdfjsPage[]> {
  const task = getDocument({
    data: bytes.slice(),
    password,
    standardFontDataUrl: `${join(pdfjsRoot, 'standard_fonts')}/`,
    cMapUrl: `${join(pdfjsRoot, 'cmaps')}/`,
    useSystemFonts: false,
    disableFontFace: true,
    verbosity: 0,
  });
  const doc = await task.promise;
  try {
    const pages: PdfjsPage[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      const items: PdfjsTextItem[] = [];
      for (const item of content.items) {
        if (!isTextItem(item)) continue;
        const [a, b, , , e, f] = item.transform as number[];
        const len = Math.hypot(a ?? 0, b ?? 0) || 1;
        items.push({
          str: item.str,
          x: e ?? 0,
          y: f ?? 0,
          dirX: (a ?? 0) / len,
          dirY: (b ?? 0) / len,
          width: item.width,
        });
      }
      pages.push({ items, view: page.view, rotate: page.rotate });
    }
    return pages;
  } finally {
    await task.destroy();
  }
}
