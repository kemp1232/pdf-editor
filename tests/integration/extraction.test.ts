import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openPdfLibDocument } from '@/lib/pdf/engine/pdflib-engine';
import type { PageTextModel, TextRun } from '@/lib/pdf/engine/types';
import { buildFixtures } from '../../scripts/fixtures/build-fixtures';
import { FIXTURES_DIR, pdfjsExtract, readFixture, type PdfjsTextItem } from '../helpers/pdfjs-node';

const CROSS_CHECKED = [
  'simple.pdf',
  'multipage.pdf',
  'embedded-font.pdf',
  'fragmented.pdf',
  'duplicates.pdf',
  'colored-background.pdf',
  'images.pdf',
  'rotated.pdf',
  'type3.pdf',
  'form-xobject.pdf',
  'actualtext.pdf',
  'signed.pdf',
];

const stripSpace = (s: string) => s.replace(/\s+/g, '');

async function extractAll(name: string): Promise<PageTextModel[]> {
  const doc = await openPdfLibDocument(readFixture(name));
  const pages: PageTextModel[] = [];
  for (let i = 0; i < doc.info.pageCount; i++) pages.push(await doc.extractPage(i));
  doc.dispose();
  return pages;
}

/** Engine glyphs whose baseline origin lies on the PDF.js item's baseline segment. */
function glyphsOnItem(runs: TextRun[], item: PdfjsTextItem, tolerance: number): string {
  let text = '';
  for (const run of runs) {
    for (const glyph of run.glyphs) {
      const dx = glyph.origin.x - item.x;
      const dy = glyph.origin.y - item.y;
      const along = dx * item.dirX + dy * item.dirY;
      const perp = -dx * item.dirY + dy * item.dirX;
      if (Math.abs(perp) <= tolerance && along >= -tolerance && along < item.width - tolerance) {
        text += glyph.unicode;
      }
    }
  }
  return stripSpace(text);
}

describe('fixture generation', () => {
  it('is deterministic and matches the committed fixtures', async () => {
    const font = new Uint8Array(
      readFileSync(join(import.meta.dirname, '../../public/fonts/LiberationSans-Regular.ttf')),
    );
    const first = await buildFixtures(font);
    const second = await buildFixtures(font);
    expect(Object.keys(first).sort()).toEqual(
      readdirSync(FIXTURES_DIR)
        .filter((f) => f.endsWith('.pdf'))
        .sort(),
    );
    for (const [name, bytes] of Object.entries(first)) {
      expect(
        Buffer.from(bytes).equals(Buffer.from(second[name] ?? [])),
        `${name} differs between runs`,
      ).toBe(true);
      expect(
        Buffer.from(bytes).equals(Buffer.from(readFixture(name))),
        `${name} is stale; run npm run fixtures`,
      ).toBe(true);
    }
  });
});

describe('engine extraction cross-checked against PDF.js', () => {
  it.each(CROSS_CHECKED)('%s: same text and glyph positions', async (name) => {
    const engine = await extractAll(name);
    const pdfjs = await pdfjsExtract(readFixture(name));
    expect(engine).toHaveLength(pdfjs.length);
    engine.forEach((page, pageIndex) => {
      const reference = pdfjs[pageIndex];
      if (!reference) throw new Error('missing PDF.js page');
      expect(page.editable).toBe(true);
      const engineText = stripSpace(page.runs.map((r) => r.text).join(''));
      const pdfjsText = stripSpace(reference.items.map((i) => i.str).join(''));
      expect(engineText).toBe(pdfjsText);
      for (const item of reference.items) {
        if (stripSpace(item.str) === '') continue;
        expect(glyphsOnItem(page.runs, item, 0.5), `item "${item.str}"`).toBe(stripSpace(item.str));
      }
    });
  });
});

describe('page geometry', () => {
  it('reports rotation, crop box and media box offsets like PDF.js', async () => {
    const doc = await openPdfLibDocument(readFixture('rotated.pdf'));
    const pdfjs = await pdfjsExtract(readFixture('rotated.pdf'));
    const [first, second] = doc.info.pages;
    expect(first).toMatchObject({ rotate: 90, width: 712, height: 512 });
    expect(first?.cropBox).toEqual({ x: 50, y: 40, width: 512, height: 712 });
    expect(pdfjs[0]?.view).toEqual([50, 40, 562, 752]);
    expect(pdfjs[0]?.rotate).toBe(90);
    expect(second).toMatchObject({
      rotate: 180,
      mediaBox: { x: 100, y: 100, width: 612, height: 792 },
    });
    expect(pdfjs[1]?.view).toEqual([100, 100, 712, 892]);
  });

  it('places diagonal text at 45 degrees with the correct size', async () => {
    const [page] = await extractAll('rotated.pdf');
    const run = page?.runs.find((r) => r.text === 'Diagonal text');
    expect(run?.angle).toBeCloseTo(45, 1);
    expect(run?.fontSize).toBeCloseTo(12, 2);
    expect(run?.baselineOrigin.x).toBeCloseTo(200, 3);
  });
});

describe('fixture-specific extraction', () => {
  it('gives every duplicate occurrence its own stable id', async () => {
    const pages = await extractAll('duplicates.pdf');
    const invoices = pages.flatMap((p) => p.words.filter((w) => w.text === 'Invoice'));
    expect(invoices).toHaveLength(4);
    expect(new Set(invoices.map((w) => w.id)).size).toBe(4);
    const again = await extractAll('duplicates.pdf');
    expect(
      again.flatMap((p) => p.words.filter((w) => w.text === 'Invoice').map((w) => w.id)),
    ).toEqual(invoices.map((w) => w.id));
  });

  it('groups fragmented operators into words, lines and glyph refs', async () => {
    const [page] = await extractAll('fragmented.pdf');
    if (!page) throw new Error('no page');
    const words = page.words.map((w) => w.text);
    expect(words).toEqual(
      expect.arrayContaining(['Hello', 'World', 'Partition', 'done', '€100', '•']),
    );
    const partition = page.words.find((w) => w.text === 'Partition');
    expect(partition?.spans).toHaveLength(3);
    const hello = page.runs.find((r) => r.text === 'HelloWorld');
    expect(hello?.glyphs.map((g) => g.ref.operandIndex)).toEqual([0, 2, 2, 2, 2, 4, 6, 6, 6, 6]);
    expect(page.lines.map((l) => l.text)).toEqual(
      expect.arrayContaining([
        'Hello World',
        'Partition done',
        'Second via quote',
        'Third via dquote',
        'Spaced and scaled',
        'Raised',
        '\u20ac100 \u2022 item',
      ]),
    );
  });

  it('groups consecutive lines into one block', async () => {
    const [page] = await extractAll('simple.pdf');
    const paragraph = page?.blocks.find((b) => b.text.startsWith('The quick'));
    expect(paragraph?.text.split('\n')).toHaveLength(3);
    expect(page?.blocks.find((b) => b.text === 'Footer note')).toBeDefined();
  });

  it('reads fill colours in gray, RGB and CMYK', async () => {
    const [page] = await extractAll('colored-background.pdf');
    const color = (text: string) => page?.runs.find((r) => r.text === text)?.fill;
    expect(color('Blue text on yellow')).toEqual({ r: 0, g: 0, b: 0.6 });
    expect(color('White text on blue')).toEqual({ r: 1, g: 1, b: 1 });
    expect(color('CMYK black text')).toEqual({ r: 0, g: 0, b: 0 });
  });

  it('decodes the embedded Identity-H subset font and marks it editable', async () => {
    const [page] = await extractAll('embedded-font.pdf');
    const run = page?.runs.find((r) => r.text.startsWith('Héllo'));
    expect(run?.text).toBe('Héllo wörld Ωμέγα');
    expect(run?.font).toMatchObject({ kind: 'type0', embedded: true });
    expect(run?.editable).toBe(true);
  });

  it('flags an Identity-H font without ToUnicode as unmapped', async () => {
    const [page] = await extractAll('identity-h-no-tounicode.pdf');
    expect(page?.runs.length).toBeGreaterThan(0);
    for (const run of page?.runs ?? []) {
      expect(run.editable).toMatchObject({ code: 'UNMAPPED_ENCODING' });
    }
  });

  it('reports Type3, Form XObject and ActualText text as not editable', async () => {
    const [t3] = await extractAll('type3.pdf');
    expect(t3?.runs.find((r) => r.text === 'ABC')?.editable).toMatchObject({ code: 'TYPE3_FONT' });
    expect(t3?.runs.find((r) => r.text === 'Regular text')?.editable).toBe(true);

    const forms = await extractAll('form-xobject.pdf');
    for (const page of forms) {
      const header = page.runs.find((r) => r.text === 'Shared header text');
      expect(header?.editable).toMatchObject({ code: 'FORM_XOBJECT' });
      expect(page.runs.find((r) => r.text.endsWith('body'))?.editable).toBe(true);
    }
    expect(
      forms[1]?.runs.find((r) => r.text === 'Shared header text')?.baselineOrigin.y,
    ).toBeCloseTo(720, 3);

    const [actual] = await extractAll('actualtext.pdf');
    expect(actual?.runs.find((r) => r.text === 'Visible glyphs')?.editable).toMatchObject({
      code: 'ACTUALTEXT',
    });
    expect(actual?.runs.find((r) => r.text === 'Alt described')?.editable).toMatchObject({
      code: 'ACTUALTEXT',
    });
    expect(actual?.runs.find((r) => r.text === 'Tagged normal text')?.editable).toBe(true);
  });

  it('detects image-only pages', async () => {
    const [page] = await extractAll('image-only.pdf');
    expect(page).toMatchObject({ imageOnly: true, runs: [] });
    const [mixed] = await extractAll('images.pdf');
    expect(mixed?.imageOnly).toBe(false);
  });
});

describe('document-level detection', () => {
  it('opens an encrypted PDF read-only; PDF.js reads it with the password', async () => {
    const doc = await openPdfLibDocument(readFixture('encrypted.pdf'));
    expect(doc.info.encrypted).toBe(true);
    expect(doc.info.editable).toMatchObject({ code: 'ENCRYPTED' });
    expect((await doc.extractPage(0)).runs).toEqual([]);
    const pages = await pdfjsExtract(readFixture('encrypted.pdf'), 'test');
    expect(pages[0]?.items.map((i) => i.str).join('')).toBe('Secret encrypted text');
    await expect(pdfjsExtract(readFixture('encrypted.pdf'))).rejects.toThrow();
  });

  it('warns about signed documents', async () => {
    const doc = await openPdfLibDocument(readFixture('signed.pdf'));
    expect(doc.info.signed).toBe(true);
    expect(doc.info.warnings.join(' ')).toMatch(/signature/i);
    const plain = await openPdfLibDocument(readFixture('simple.pdf'));
    expect(plain.info).toMatchObject({
      signed: false,
      encrypted: false,
      editable: true,
      warnings: [],
    });
  });

  it('rejects input that is not a PDF', async () => {
    await expect(openPdfLibDocument(readFixture('not-a-pdf.pdf'))).rejects.toMatchObject({
      code: 'NOT_A_PDF',
    });
  });

  it('reports a truncated PDF as damaged', async () => {
    await expect(openPdfLibDocument(readFixture('corrupt.pdf'))).rejects.toMatchObject({
      code: 'PARSE_ERROR',
    });
  });

  it('rejects an out-of-range page index', async () => {
    const doc = await openPdfLibDocument(readFixture('simple.pdf'));
    await expect(doc.extractPage(5)).rejects.toMatchObject({ code: 'PAGE_OUT_OF_RANGE' });
  });
});
