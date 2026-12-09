/**
 * Helpers for the editing integration tests: running edits on fixtures, scanning every
 * stream in the output (independently of pdf-lib) and comparing page shape.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { quadBounds, unionRects, type Rect } from '@/lib/geometry/matrix';
import { parseContent } from '@/lib/pdf/content/tokenizer';
import { pageContentBytes } from '@/lib/pdf/engine/extract';
import { openPdfLibDocument, type PdfLibDocument } from '@/lib/pdf/engine/pdflib-engine';
import type {
  EditOperation,
  GlyphSpan,
  OpIssue,
  PageTextModel,
  TextRun,
} from '@/lib/pdf/engine/types';
import type { FontLoader } from '@/lib/pdf/fonts/fallback';
import { readFixture } from './pdfjs-node';

const FONTS_DIR = join(import.meta.dirname, '..', '..', 'public', 'fonts');

/** Node font loader: reads the Liberation fonts from public/fonts. */
export const diskFontLoader: FontLoader = async (file) =>
  new Uint8Array(readFileSync(join(FONTS_DIR, file)));

export async function openBytes(bytes: Uint8Array): Promise<PdfLibDocument> {
  return openPdfLibDocument(bytes, { fontLoader: diskFontLoader });
}

export async function extractAllPages(doc: PdfLibDocument): Promise<PageTextModel[]> {
  const pages: PageTextModel[] = [];
  for (let i = 0; i < doc.info.pageCount; i++) pages.push(await doc.extractPage(i));
  return pages;
}

export interface EditOutcome {
  input: Uint8Array;
  output: Uint8Array | null;
  issues: OpIssue[];
  before: PageTextModel[];
  after: PageTextModel[];
}

export async function editBytes(
  input: Uint8Array,
  build: (pages: PageTextModel[]) => EditOperation[],
): Promise<EditOutcome> {
  const doc = await openBytes(input);
  const before = await extractAllPages(doc);
  const { bytes, issues } = await doc.apply(build(before));
  doc.dispose();
  let after: PageTextModel[] = [];
  if (bytes) {
    const reopened = await openBytes(bytes);
    after = await extractAllPages(reopened);
    reopened.dispose();
  }
  return { input, output: bytes, issues, before, after };
}

export function editFixture(
  name: string,
  build: (pages: PageTextModel[]) => EditOperation[],
): Promise<EditOutcome> {
  return editBytes(readFixture(name), build);
}

export function errors(issues: OpIssue[]): OpIssue[] {
  return issues.filter((i) => i.severity === 'error');
}

/** The n-th run (0-based) whose text contains `needle`. */
export function findRun(page: PageTextModel | undefined, needle: string, occurrence = 0): TextRun {
  const runs = page?.runs.filter((r) => r.text.includes(needle)) ?? [];
  const run = runs[occurrence];
  if (!run) throw new Error(`No run #${occurrence} containing "${needle}"`);
  return run;
}

/** Glyph span of `needle` inside a run (glyph index == character index for BMP text). */
export function spanOf(run: TextRun, needle: string): GlyphSpan {
  const start = run.text.indexOf(needle);
  if (start < 0) throw new Error(`"${needle}" not in run "${run.text}"`);
  return { runId: run.id, start, end: start + Array.from(needle).length };
}

/** Concatenated glyph codes of a span (how the text is stored in the content stream). */
export function spanCodes(run: TextRun, span: GlyphSpan): Uint8Array {
  const codes = run.glyphs.slice(span.start, span.end).map((g) => g.code);
  const out = new Uint8Array(codes.reduce((n, c) => n + c.length, 0));
  let offset = 0;
  for (const code of codes) {
    out.set(code, offset);
    offset += code.length;
  }
  return out;
}

const latin1 = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1');

/**
 * Every stream body in the raw file, inflated when it is Flate-compressed. This scan
 * does not use pdf-lib, so orphaned objects and old object streams are found too.
 */
export function rawDecodedStreams(file: Uint8Array): string[] {
  const text = latin1(file);
  const out: string[] = [];
  const pattern = /stream\r?\n/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (text.slice(Math.max(0, match.index - 3), match.index) === 'end') continue;
    const start = match.index + match[0].length;
    const end = text.indexOf('endstream', start);
    if (end < 0) break;
    const body = file.subarray(start, end);
    let decoded: Uint8Array;
    try {
      decoded = inflateSync(body);
    } catch {
      try {
        decoded = inflateSync(body.subarray(0, Math.max(0, body.length - 1)));
      } catch {
        decoded = body;
      }
    }
    out.push(latin1(decoded));
    pattern.lastIndex = end;
  }
  return out;
}

function hexForms(bytes: Uint8Array): string[] {
  const hex = Buffer.from(bytes).toString('hex');
  return [hex, hex.toUpperCase()];
}

/** Number of occurrences of `needle` (raw bytes or hex digits) across all streams and the file. */
export function countInFile(file: Uint8Array, needle: Uint8Array): number {
  const forms = [latin1(needle), ...hexForms(needle)];
  let count = 0;
  for (const haystack of [...rawDecodedStreams(file), latin1(file)]) {
    for (const form of forms) {
      let index = haystack.indexOf(form);
      while (index >= 0) {
        count += 1;
        index = haystack.indexOf(form, index + 1);
      }
    }
  }
  return count;
}

export const textBytes = (text: string) => Uint8Array.from(Buffer.from(text, 'latin1'));

export interface PageShape {
  count: number;
  pages: { width: number; height: number; rotate: number; images: number }[];
  imageXObjects: number;
}

/** Page count, sizes, rotation and image counts (XObjects and inline images). */
export async function pageShape(file: Uint8Array): Promise<PageShape> {
  const doc = await PDFDocument.load(file, { updateMetadata: false });
  let imageXObjects = 0;
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    if (
      object instanceof PDFRawStream &&
      object.dict.get(PDFName.of('Subtype')) === PDFName.of('Image')
    ) {
      imageXObjects += 1;
    }
  }
  const pages = doc.getPages().map((page) => {
    const { width, height } = page.getSize();
    const ops = parseContent(pageContentBytes(doc.context, page));
    const images = ops.filter((o) => o.operator === 'BI' || o.operator === 'Do').length;
    return { width, height, rotate: page.getRotation().angle, images };
  });
  return { count: pages.length, pages, imageXObjects };
}

function glyphKeyOf(unicode: string, x: number, y: number): string {
  return `${unicode}@${Math.round(x * 100)},${Math.round(y * 100)}`;
}

/**
 * User-space rectangles of glyphs that differ between two extractions (removed or new),
 * i.e. the regions where the rendering is allowed to change.
 */
export function changedRects(before: PageTextModel, after: PageTextModel): Rect[] {
  const keys = (page: PageTextModel) => {
    const map = new Map<string, Rect[]>();
    for (const run of page.runs) {
      for (const glyph of run.glyphs) {
        const key = glyphKeyOf(glyph.unicode, glyph.origin.x, glyph.origin.y);
        const list = map.get(key) ?? [];
        list.push(quadBounds([glyph.quad]));
        map.set(key, list);
      }
    }
    return map;
  };
  const a = keys(before);
  const b = keys(after);
  const rects: Rect[] = [];
  for (const [key, list] of a) {
    const other = b.get(key)?.length ?? 0;
    rects.push(...list.slice(other));
  }
  for (const [key, list] of b) {
    const other = a.get(key)?.length ?? 0;
    rects.push(...list.slice(other));
  }
  return rects;
}

export function unionOf(rects: Rect[]): Rect {
  return unionRects(rects);
}

/** Glyph origins of every glyph in `before` that is not in `removed` must exist in `after`. */
export function movedNeighbours(
  before: TextRun[],
  after: TextRun[],
  removed: (run: TextRun, glyphIndex: number) => boolean,
  tolerance = 0.01,
): string[] {
  const out: string[] = [];
  const afterGlyphs = after.flatMap((r) => r.glyphs);
  for (const run of before) {
    run.glyphs.forEach((glyph, i) => {
      if (removed(run, i)) return;
      const found = afterGlyphs.some(
        (g) =>
          g.unicode === glyph.unicode &&
          Math.abs(g.origin.x - glyph.origin.x) <= tolerance &&
          Math.abs(g.origin.y - glyph.origin.y) <= tolerance,
      );
      if (!found) out.push(`${run.id}#${i} "${glyph.unicode}"`);
    });
  }
  return out;
}
