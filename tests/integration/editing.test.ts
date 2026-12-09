/**
 * Genuine editing, verified independently of the engine's own checks:
 *  - PDF.js extraction of the output (new text present, old text gone),
 *  - a raw scan of every (inflated) stream in the output file for the old text,
 *  - page count / size / rotation / image counts unchanged,
 *  - rendered pixels unchanged outside the padded edit region (and changed inside).
 */
import { describe, expect, it } from 'vitest';
import { PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, StandardFonts } from 'pdf-lib';
import type { Rect } from '@/lib/geometry/matrix';
import type { PageTextModel, TextRun } from '@/lib/pdf/engine/types';
import { openPdfLibDocument } from '@/lib/pdf/engine/pdflib-engine';
import {
  changedRects,
  countInFile,
  editBytes,
  editFixture,
  errors,
  findRun,
  movedNeighbours,
  openBytes,
  pageShape,
  spanCodes,
  spanOf,
  textBytes,
  type EditOutcome,
} from '../helpers/edit-harness';
import { diffPixels, pixelBox, renderPage } from '../helpers/pdf-render';
import { pdfjsExtract, readFixture } from '../helpers/pdfjs-node';

const BLACK = { r: 0, g: 0, b: 0 };

function output(outcome: EditOutcome): Uint8Array {
  expect(errors(outcome.issues)).toEqual([]);
  if (!outcome.output) throw new Error('no output bytes');
  return outcome.output;
}

/** Output bytes of a successful edit; page count, sizes, rotation and images unchanged. */
async function checkedOutput(outcome: EditOutcome): Promise<Uint8Array> {
  const out = output(outcome);
  await expectSameShape(outcome.input, out);
  return out;
}

async function pdfjsPageText(bytes: Uint8Array, pageIndex: number): Promise<string> {
  const pages = await pdfjsExtract(bytes);
  return (pages[pageIndex]?.items ?? []).map((i) => i.str).join(' ');
}

/**
 * PDF.js text of a horizontal page in reading order (lines top to bottom, items left
 * to right), with all whitespace removed. Inserted text comes later in the content
 * stream than its neighbours, so stream order is not reading order.
 */
async function readingText(bytes: Uint8Array, pageIndex: number): Promise<string> {
  const items = [...((await pdfjsExtract(bytes))[pageIndex]?.items ?? [])];
  items.sort((a, b) => (Math.abs(a.y - b.y) > 1 ? b.y - a.y : a.x - b.x));
  return items
    .map((i) => i.str)
    .join('')
    .replace(/\s+/g, '');
}

/** Shape and images must survive every edit. */
async function expectSameShape(input: Uint8Array, out: Uint8Array): Promise<void> {
  expect(await pageShape(out)).toEqual(await pageShape(input));
}

/** Pixels outside the padded changed glyph regions must be identical. */
async function expectPixelsOnlyChangedInside(
  outcome: EditOutcome,
  pageIndex: number,
  extra: Rect[] = [],
): Promise<void> {
  const out = output(outcome);
  const before = outcome.before[pageIndex];
  const after = outcome.after[pageIndex];
  if (!before || !after) throw new Error('missing page');
  const rects = [...changedRects(before, after), ...extra];
  expect(rects.length).toBeGreaterThan(0);
  const a = await renderPage(outcome.input, pageIndex);
  const b = await renderPage(out, pageIndex);
  const regions = rects.map((r) => pixelBox(a, r, 6));
  const diff = diffPixels(a, b, regions);
  expect(diff.outside, 'pixels changed outside the edit region').toBe(0);
  expect(diff.inside, 'nothing changed inside the edit region').toBeGreaterThan(0);
}

describe('replace, delete and add', () => {
  it('replaces with shorter text and removes the old string from every stream', async () => {
    const outcome = await editFixture('simple.pdf', ([page]) => {
      const run = findRun(page, 'Simple Document');
      return [
        {
          kind: 'replace',
          id: 'r',
          pageIndex: 0,
          target: [spanOf(run, 'Simple Document')],
          text: 'Short',
        },
      ];
    });
    const out = await checkedOutput(outcome);
    expect(countInFile(outcome.input, textBytes('Simple Document'))).toBeGreaterThan(0);
    expect(countInFile(out, textBytes('Simple Document'))).toBe(0);
    expect(countInFile(out, textBytes('Document'))).toBe(0);
    const text = await pdfjsPageText(out, 0);
    expect(text).toContain('Short');
    expect(text).not.toContain('Document');
    await expectPixelsOnlyChangedInside(outcome, 0);
  });

  it('replaces with longer text', async () => {
    const outcome = await editFixture('simple.pdf', ([page]) => {
      const run = findRun(page, 'Footer note');
      return [
        {
          kind: 'replace',
          id: 'r',
          pageIndex: 0,
          target: [spanOf(run, 'Footer note')],
          text: 'A considerably longer footer sentence',
        },
      ];
    });
    const out = await checkedOutput(outcome);
    expect(countInFile(out, textBytes('Footer note'))).toBe(0);
    const text = await pdfjsPageText(out, 0);
    expect(text).toContain('A considerably longer footer sentence');
    expect(text).not.toContain('Footer note');
  });

  it('deletes text without leaving it anywhere in the file', async () => {
    const outcome = await editFixture('simple.pdf', ([page]) => {
      const run = findRun(page, 'Pack my box');
      return [{ kind: 'delete', id: 'd', pageIndex: 0, target: [spanOf(run, run.text)] }];
    });
    const out = await checkedOutput(outcome);
    expect(countInFile(out, textBytes('liquor'))).toBe(0);
    expect(await pdfjsPageText(out, 0)).not.toContain('liquor');
    expect(outcome.after[0]?.runs.some((r) => r.text.includes('Pack'))).toBe(false);
    await expectPixelsOnlyChangedInside(outcome, 0);
  });

  it('adds new real text that PDF.js can extract', async () => {
    const outcome = await editFixture('simple.pdf', () => [
      {
        kind: 'add',
        id: 'a',
        pageIndex: 0,
        text: 'Freshly added line',
        origin: { x: 72, y: 300 },
        style: {
          family: 'serif',
          bold: true,
          italic: false,
          size: 16,
          color: { r: 0.8, g: 0, b: 0 },
        },
      },
    ]);
    const out = await checkedOutput(outcome);
    const pages = await pdfjsExtract(out);
    const item = pages[0]?.items.find((i) => i.str === 'Freshly added line');
    expect(item?.x).toBeCloseTo(72, 2);
    expect(item?.y).toBeCloseTo(300, 2);
    const run = findRun(outcome.after[0], 'Freshly added line');
    expect(run.font.baseFont).toMatch(/^[A-Z]{6}\+LiberationSerif-Bold$/);
    expect(run.fill).toEqual({ r: 0.8, g: 0, b: 0 });
    expect(run.fontSize).toBeCloseTo(16, 3);
    await expectPixelsOnlyChangedInside(outcome, 0);
  });

  it('wraps added text into several lines inside the box width', async () => {
    const outcome = await editFixture('simple.pdf', () => [
      {
        kind: 'add',
        id: 'a',
        pageIndex: 0,
        text: 'one two three four five six seven eight',
        origin: { x: 300, y: 400 },
        style: { family: 'sans', bold: false, italic: false, size: 12, color: BLACK },
        box: { width: 80, wrap: true },
      },
    ]);
    const out = await checkedOutput(outcome);
    const items =
      (await pdfjsExtract(out))[0]?.items.filter(
        (i) => i.x === 300 || Math.abs(i.x - 300) < 0.01,
      ) ?? [];
    expect(items.length).toBeGreaterThan(2);
    expect(
      items
        .map((i) => i.str)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim(),
    ).toBe('one two three four five six seven eight');
    for (const item of items) expect(item.width).toBeLessThanOrEqual(80.01);
    const ys = items.map((i) => i.y);
    expect(ys).toEqual([...ys].sort((a, b) => b - a));
  });

  it('applies style changes and moves the replacement to a new origin', async () => {
    const outcome = await editFixture('simple.pdf', ([page]) => {
      const run = findRun(page, 'Footer note');
      return [
        {
          kind: 'replace',
          id: 'r',
          pageIndex: 0,
          target: [spanOf(run, 'Footer note')],
          text: 'Moved footer',
          origin: { x: 200, y: 150 },
          style: { family: 'mono', italic: true, size: 9, color: { r: 0, g: 0.5, b: 0 } },
        },
      ];
    });
    const out = await checkedOutput(outcome);
    const run = findRun(outcome.after[0], 'Moved footer');
    expect(run.baselineOrigin.x).toBeCloseTo(200, 3);
    expect(run.baselineOrigin.y).toBeCloseTo(150, 3);
    expect(run.fontSize).toBeCloseTo(9, 3);
    expect(run.fill).toEqual({ r: 0, g: 0.5, b: 0 });
    expect(run.font.baseFont).toMatch(/LiberationMono-Italic$/);
    expect(countInFile(out, textBytes('Footer note'))).toBe(0);
  });
});

describe('layout warnings (no reflow)', () => {
  const codes = (outcome: EditOutcome) => outcome.issues.map((i) => `${i.severity}:${i.code}`);

  it('warns OVERLAP when a longer replacement in mid-line runs into its neighbours', async () => {
    const outcome = await editFixture('simple.pdf', ([page]) => [
      {
        kind: 'replace',
        id: 'r',
        pageIndex: 0,
        target: [spanOf(findRun(page, 'The quick brown fox'), 'quick')],
        text: 'remarkably speedy',
      },
    ]);
    expect(codes(outcome)).toEqual(['warning:OVERLAP']);
    expect(outcome.issues[0]?.opId).toBe('r');
    // A warning only: the edit is still written and verified, and neighbours did not move.
    const out = await checkedOutput(outcome);
    expect(await readingText(out, 0)).toContain('Theremarkablyspeedy');
    expect(await readingText(out, 0)).toContain('brownfoxjumps');
  });

  it('does not warn when the longer replacement ends the line', async () => {
    const outcome = await editFixture('simple.pdf', ([page]) => [
      {
        kind: 'replace',
        id: 'r',
        pageIndex: 0,
        target: [spanOf(findRun(page, 'The quick brown fox'), 'dog.')],
        text: 'sleepy old dog.',
      },
    ]);
    expect(codes(outcome)).toEqual([]);
    await checkedOutput(outcome);
  });

  it('warns OVERFLOW when a wrapped box is narrower than a single character', async () => {
    const add = (width: number) =>
      editFixture('simple.pdf', () => [
        {
          kind: 'add',
          id: 'a',
          pageIndex: 0,
          text: 'Wide words',
          origin: { x: 300, y: 400 },
          box: { width, wrap: true },
          style: { family: 'sans', bold: false, italic: false, size: 12, color: BLACK },
        },
      ]);
    const narrow = await add(4);
    expect(codes(narrow)).toEqual(['warning:OVERFLOW']);
    expect(narrow.issues[0]?.opId).toBe('a');
    expect(await readingText(await checkedOutput(narrow), 0)).toContain('Widewords');
    const roomy = await add(200);
    expect(codes(roomy)).toEqual([]);
  });
});

describe('several edits', () => {
  it('applies multiple edits on the same page', async () => {
    const outcome = await editFixture('simple.pdf', ([page]) => {
      const first = findRun(page, 'The quick brown');
      const third = findRun(page, 'How vexingly');
      const footer = findRun(page, 'Footer note');
      return [
        { kind: 'replace', id: 'a', pageIndex: 0, target: [spanOf(first, 'brown')], text: 'red' },
        { kind: 'replace', id: 'b', pageIndex: 0, target: [spanOf(third, 'zebras')], text: 'cats' },
        { kind: 'delete', id: 'c', pageIndex: 0, target: [spanOf(footer, 'note')] },
      ];
    });
    const out = await checkedOutput(outcome);
    for (const old of ['brown', 'zebras', 'note']) expect(countInFile(out, textBytes(old))).toBe(0);
    const text = await pdfjsPageText(out, 0);
    expect(text).toContain('red');
    expect(text).toContain('cats');
    expect(text).toContain('Footer');
    await expectPixelsOnlyChangedInside(outcome, 0);
  });

  it('edits several pages and leaves the others untouched', async () => {
    const outcome = await editFixture('multipage.pdf', (pages) => [
      {
        kind: 'replace',
        id: 'a',
        pageIndex: 0,
        target: [spanOf(findRun(pages[0], 'Section 1 first'), 'first')],
        text: 'opening',
      },
      {
        kind: 'replace',
        id: 'b',
        pageIndex: 2,
        target: [spanOf(findRun(pages[2], 'Page 3 of 3'), 'Page 3 of 3')],
        text: 'Last page',
      },
    ]);
    const out = await checkedOutput(outcome);
    expect(await readingText(out, 0)).toContain('Section1openingline');
    expect(await readingText(out, 0)).not.toContain('first');
    expect(await readingText(out, 1)).toContain('Section2firstline');
    expect(await readingText(out, 2)).toContain('Lastpage');
    expect(await readingText(out, 2)).not.toContain('Page3of3');
    expect(countInFile(out, textBytes('Page 3 of 3'))).toBe(0);
    expect(countInFile(out, textBytes('Section 1 first'))).toBe(0);
    expect(countInFile(out, textBytes('Section 2 first'))).toBe(1);
    expect(outcome.after[1]?.runs.map((r) => r.text)).toEqual(
      outcome.before[1]?.runs.map((r) => r.text),
    );
  });

  it('edits one of several duplicates and keeps the others', async () => {
    const outcome = await editFixture('duplicates.pdf', ([page]) => {
      const second = findRun(page, 'Invoice', 1);
      return [
        {
          kind: 'replace',
          id: 'a',
          pageIndex: 0,
          target: [spanOf(second, 'Invoice')],
          text: 'Receipt',
        },
      ];
    });
    const out = await checkedOutput(outcome);
    expect(countInFile(outcome.input, textBytes('Invoice'))).toBe(4);
    expect(countInFile(out, textBytes('Invoice'))).toBe(3);
    const pages = await pdfjsExtract(out);
    const page0 = pages[0]?.items ?? [];
    expect(page0.filter((i) => i.str === 'Invoice').map((i) => [i.x, i.y])).toEqual([
      [72, 720],
      [72, 200],
    ]);
    expect(page0.find((i) => i.str === 'Receipt')).toMatchObject({ x: 350, y: 500 });
    expect(pages[1]?.items.map((i) => i.str)).toEqual(['Invoice']);
    await expectPixelsOnlyChangedInside(outcome, 0);
  });
});

describe('fragmented operators keep their neighbours in place', () => {
  it('edits inside a kerned TJ, a split Tj sequence and the quote operators', async () => {
    let targets: { runId: string; start: number; end: number }[] = [];
    const outcome = await editFixture('fragmented.pdf', ([page]) => {
      const [world, ti, via, viaSpace, and] = [
        spanOf(findRun(page, 'HelloWorld'), 'World'),
        spanOf(findRun(page, 'ti'), 'ti'),
        spanOf(findRun(page, 'Second via quote'), 'via'),
        spanOf(findRun(page, 'Third via dquote'), 'via '),
        spanOf(findRun(page, 'Spaced and scaled'), 'and'),
      ];
      targets = [world, ti, via, viaSpace, and];
      return [
        { kind: 'replace', id: 'a', pageIndex: 0, target: [world], text: 'Earth' },
        { kind: 'delete', id: 'b', pageIndex: 0, target: [ti] },
        { kind: 'replace', id: 'c', pageIndex: 0, target: [via], text: 'per' },
        { kind: 'delete', id: 'd', pageIndex: 0, target: [viaSpace] },
        { kind: 'replace', id: 'e', pageIndex: 0, target: [and], text: '&' },
      ];
    });
    const out = await checkedOutput(outcome);
    const before = outcome.before[0];
    const after = outcome.after[0];
    if (!before || !after) throw new Error('missing page');
    const removed = (run: TextRun, i: number) =>
      targets.some((t) => t.runId === run.id && i >= t.start && i < t.end);
    expect(movedNeighbours(before.runs, after.runs, removed, 0.01)).toEqual([]);

    const text = await readingText(out, 0);
    expect(text).toContain('HelloEarth');
    expect(text).toContain('Partiondone'); // "Par" + "tion" + " done"
    expect(text).toContain('Secondperquote');
    expect(text).toContain('Thirddquote');
    expect(text).toContain('Spaced&scaled');
    for (const old of ['orld', 'via', '(ti)', 'and'])
      expect(countInFile(out, textBytes(old))).toBe(0);
    await expectPixelsOnlyChangedInside(outcome, 0);
  });

  it('removes part of a word that spans several Tj operators', async () => {
    const outcome = await editFixture('fragmented.pdf', ([page]) => {
      const word = page?.words.find((w) => w.text === 'Partition');
      if (!word) throw new Error('no word');
      return [{ kind: 'replace', id: 'w', pageIndex: 0, target: word.spans, text: 'Segment' }];
    });
    const out = await checkedOutput(outcome);
    const text = await readingText(out, 0);
    expect(text).toContain('Segmentdone');
    expect(text).not.toContain('Par');
    const before = findRun(outcome.before[0], ' done');
    const after = findRun(outcome.after[0], ' done');
    after.glyphs.forEach((g, i) => {
      expect(g.origin.x).toBeCloseTo(before.glyphs[i]?.origin.x ?? NaN, 2);
    });
    for (const old of ['(Par)', '(tion)']) expect(countInFile(out, textBytes(old))).toBe(0);
  });
});

describe('fonts', () => {
  it('reuses the embedded Identity-H subset when every glyph is present', async () => {
    let codes: Uint8Array = new Uint8Array();
    const outcome = await editFixture('embedded-font.pdf', ([page]) => {
      const run = findRun(page, 'Embedded font sample');
      const span = spanOf(run, 'Embedded');
      codes = spanCodes(run, span);
      return [{ kind: 'replace', id: 'r', pageIndex: 0, target: [span], text: 'Seeded' }];
    });
    const out = await checkedOutput(outcome);
    expect(outcome.issues.filter((i) => i.code === 'FONT_FALLBACK')).toEqual([]);
    const run = findRun(outcome.after[0], 'Seeded');
    expect(run.font).toMatchObject({ baseFont: 'EMBDAA+LiberationSans', kind: 'type0' });
    expect(countInFile(outcome.input, codes)).toBeGreaterThan(0);
    expect(countInFile(out, codes)).toBe(0);
    const text = await pdfjsPageText(out, 0);
    expect(text).toContain('Seeded');
    expect(text).not.toContain('Embedded');
    await expectPixelsOnlyChangedInside(outcome, 0);
  });

  it('falls back to Liberation with a notice when the subset lacks glyphs', async () => {
    let codes: Uint8Array = new Uint8Array();
    const outcome = await editFixture('embedded-font.pdf', ([page]) => {
      const run = findRun(page, 'Second line here');
      codes = spanCodes(run, spanOf(run, 'Second'));
      return [
        { kind: 'replace', id: 'r', pageIndex: 0, target: [spanOf(run, 'Second')], text: 'Quizzy' },
      ];
    });
    const out = await checkedOutput(outcome);
    const notice = outcome.issues.find((i) => i.code === 'FONT_FALLBACK');
    expect(notice?.severity).toBe('warning');
    expect(notice?.message).toMatch(/Liberation Sans/);
    const run = findRun(outcome.after[0], 'Quizzy');
    expect(run.font.baseFont).toMatch(/^[A-Z]{6}\+LiberationSans-Regular$/);
    expect(await readingText(out, 0)).toContain('Quizzylinehere');
    expect(countInFile(out, codes)).toBe(0);
    await expectPixelsOnlyChangedInside(outcome, 0);
  });

  it('plans and measures fonts through the engine interface', async () => {
    const doc = await openBytes(readFixture('embedded-font.pdf'));
    const page = await doc.extractPage(0);
    const run = findRun(page, 'Embedded font sample');
    const style = {
      family: 'original' as const,
      bold: false,
      italic: false,
      size: 14,
      color: BLACK,
    };
    const reuse = await doc.planFont(0, [spanOf(run, 'Embedded')], 'Seed', style);
    expect(reuse).toMatchObject({ source: 'original', fontLabel: 'LiberationSans' });
    const fallback = await doc.planFont(0, [spanOf(run, 'Embedded')], 'Quiz', style);
    expect(fallback.source).toBe('fallback');
    expect(fallback.notice).toBeDefined();
    const impossible = await doc.planFont(0, null, '\u{1F600}', { ...style, family: 'sans' });
    expect(impossible.missing).toEqual(['\u{1F600}']);
    const a = await doc.measure('Seed', style, reuse);
    const b = await doc.measure(
      'Seed',
      style,
      await doc.planFont(0, null, 'Seed', { ...style, family: 'sans' }),
    );
    expect(a.width).toBeCloseTo(b.width, 3); // same Liberation Sans metrics
    expect(a.width).toBeGreaterThan(0);
  });

  it('rejects text that no available font can draw', async () => {
    const outcome = await editFixture('simple.pdf', ([page]) => [
      {
        kind: 'replace',
        id: 'r',
        pageIndex: 0,
        target: [spanOf(findRun(page, 'Footer note'), 'note')],
        text: '\u{1F600}',
      },
    ]);
    expect(outcome.output).toBeNull();
    expect(errors(outcome.issues).map((i) => i.code)).toEqual(['NO_GLYPH']);
  });
});

describe('rotated pages and colours', () => {
  it('replaces text on a /Rotate 90 page with a CropBox offset at the original spot', async () => {
    let origin = { x: 0, y: 0 };
    const outcome = await editFixture('rotated.pdf', ([page]) => {
      const run = findRun(page, 'Body text on a rotated page');
      origin = run.glyphs[0]?.origin ?? origin;
      return [
        { kind: 'replace', id: 'r', pageIndex: 0, target: [spanOf(run, 'Body')], text: 'Main' },
      ];
    });
    const out = await checkedOutput(outcome);
    const items = (await pdfjsExtract(out))[0]?.items ?? [];
    const main = items.find((i) => i.str.startsWith('Main'));
    expect(main?.x).toBeCloseTo(origin.x, 2);
    expect(main?.y).toBeCloseTo(origin.y, 2);
    expect(items.some((i) => i.str.includes('Body'))).toBe(false);
    expect(countInFile(out, textBytes('Body'))).toBe(0);
    await expectPixelsOnlyChangedInside(outcome, 0);
  });

  it('replaces 45-degree text along its baseline and adds upright text on rotated pages', async () => {
    const outcome = await editFixture('rotated.pdf', ([page, second]) => [
      {
        kind: 'replace',
        id: 'd',
        pageIndex: 0,
        target: [spanOf(findRun(page, 'Diagonal text'), 'Diagonal')],
        text: 'Slanted',
      },
      {
        kind: 'replace',
        id: 'm',
        pageIndex: 1,
        target: [spanOf(findRun(second, 'Offset media box'), 'Offset')],
        text: 'Shifted',
      },
      {
        kind: 'add',
        id: 'a',
        pageIndex: 0,
        text: 'Upright note',
        origin: { x: 400, y: 300 },
        style: { family: 'sans', bold: false, italic: false, size: 12, color: BLACK },
      },
    ]);
    const out = await checkedOutput(outcome);
    const pages = await pdfjsExtract(out);
    const slanted = pages[0]?.items.find((i) => i.str.startsWith('Slanted'));
    expect(slanted?.dirX).toBeCloseTo(Math.SQRT1_2, 3);
    expect(slanted?.dirY).toBeCloseTo(Math.SQRT1_2, 3);
    expect(slanted?.x).toBeCloseTo(200, 2);
    expect(slanted?.y).toBeCloseTo(300, 2);
    const upright = pages[0]?.items.find((i) => i.str === 'Upright note');
    expect(upright).toMatchObject({ x: 400, y: 300 });
    expect(upright?.dirX).toBeCloseTo(0, 6); // /Rotate 90: baseline along +y reads left-to-right
    expect(upright?.dirY).toBeCloseTo(1, 6);
    const shifted = pages[1]?.items.find((i) => i.str.startsWith('Shifted'));
    expect(shifted?.x).toBeCloseTo(172, 2);
    expect(shifted?.y).toBeCloseTo(800, 2);
    expect(countInFile(out, textBytes('Diagonal'))).toBe(0);
    expect(countInFile(out, textBytes('Offset'))).toBe(0);
    await expectPixelsOnlyChangedInside(outcome, 0);
    await expectPixelsOnlyChangedInside(outcome, 1);
  });

  it('keeps the original fill colour (RGB, gray, CMYK) and the coloured backgrounds', async () => {
    const outcome = await editFixture('colored-background.pdf', ([page]) => [
      {
        kind: 'replace',
        id: 'b',
        pageIndex: 0,
        target: [spanOf(findRun(page, 'Blue text on yellow'), 'Blue')],
        text: 'Navy',
      },
      {
        kind: 'replace',
        id: 'w',
        pageIndex: 0,
        target: [spanOf(findRun(page, 'White text on blue'), 'White')],
        text: 'Pale',
      },
      {
        kind: 'replace',
        id: 'k',
        pageIndex: 0,
        target: [spanOf(findRun(page, 'CMYK black text'), 'black')],
        text: 'dark',
      },
    ]);
    const out = await checkedOutput(outcome);
    const after = outcome.after[0];
    expect(findRun(after, 'Navy').fill).toEqual({ r: 0, g: 0, b: 0.6 });
    expect(findRun(after, 'Pale').fill).toEqual({ r: 1, g: 1, b: 1 });
    expect(findRun(after, 'dark').fill).toEqual({ r: 0, g: 0, b: 0 });
    for (const old of ['Blue', 'White', 'black']) expect(countInFile(out, textBytes(old))).toBe(0);
    await expectPixelsOnlyChangedInside(outcome, 0);
  });

  it('preserves images, vector paths and inline images', async () => {
    const outcome = await editFixture('images.pdf', ([page]) => [
      {
        kind: 'replace',
        id: 'c',
        pageIndex: 0,
        target: [spanOf(findRun(page, 'Caption below the image'), 'Caption')],
        text: 'Legend',
      },
    ]);
    const out = await checkedOutput(outcome);
    const shape = await pageShape(out);
    expect(shape.imageXObjects).toBe(1);
    expect(shape.pages[0]?.images).toBe(3);
    expect(await readingText(out, 0)).toContain('Legendbelowtheimage');
    await expectPixelsOnlyChangedInside(outcome, 0);
  });
});

describe('shared structures', () => {
  it('copies nothing shared: a content stream used by two pages stays intact for the other page', async () => {
    const doc = await PDFDocument.create({ updateMetadata: false });
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const shared = doc.context.register(
      doc.context.flateStream('BT /F1 14 Tf 72 700 Td (Shared stream text) Tj ET'),
    );
    const resources = doc.context.register(doc.context.obj({ Font: { F1: font.ref } }));
    for (let i = 0; i < 2; i++) {
      const page = doc.addPage([612, 792]);
      page.node.set(PDFName.of('Contents'), shared);
      page.node.set(PDFName.of('Resources'), resources);
    }
    const input = await doc.save({ updateFieldAppearances: false });
    const outcome = await editBytes(input, ([page]) => [
      {
        kind: 'replace',
        id: 'r',
        pageIndex: 0,
        target: [spanOf(findRun(page, 'Shared stream text'), 'Shared')],
        text: 'Edited',
      },
      {
        kind: 'add',
        id: 'a',
        pageIndex: 0,
        text: 'Only on page one',
        origin: { x: 72, y: 600 },
        style: { family: 'sans', bold: false, italic: false, size: 12, color: BLACK },
      },
    ]);
    const out = await checkedOutput(outcome);
    const pages = await pdfjsExtract(out);
    expect(await readingText(out, 0)).toContain('Editedstreamtext');
    expect(pages[1]?.items.map((i) => i.str)).toEqual(['Shared stream text']);
    expect(countInFile(out, textBytes('Shared stream text'))).toBe(1);
    const reloaded = await PDFDocument.load(out, { updateMetadata: false });
    const [p0, p1] = reloaded.getPages();
    expect(p0?.node.get(PDFName.of('Resources'))).not.toBe(p1?.node.get(PDFName.of('Resources')));
    expect(pages[1]?.items.some((i) => i.str.includes('Only on page one'))).toBe(false);
  });

  it('edits page text next to a shared Form XObject without touching the form', async () => {
    const outcome = await editFixture('form-xobject.pdf', ([page]) => [
      {
        kind: 'replace',
        id: 'r',
        pageIndex: 0,
        target: [spanOf(findRun(page, 'Page one body'), 'one')],
        text: 'first',
      },
    ]);
    const out = await checkedOutput(outcome);
    expect(await readingText(out, 0)).toContain('Sharedheadertext');
    expect(await readingText(out, 0)).toContain('Pagefirstbody');
    expect(countInFile(out, textBytes('Page one body'))).toBe(0);
    expect(await readingText(out, 1)).toBe('SharedheadertextPagetwobody');
    expect(countInFile(out, textBytes('Shared header text'))).toBe(1);
  });
});

describe('damaged streams outside the edit', () => {
  /** Flate stream of `content` cut in half: decoding it fails. */
  function truncatedFlate(doc: PDFDocument, content: string, extra: Record<string, unknown> = {}) {
    const good = doc.context.flateStream(content, extra as never);
    const bytes = good.getContents();
    return PDFRawStream.of(good.dict, bytes.slice(0, Math.floor(bytes.length / 2)));
  }

  it('exports an edit on page 1 when unedited page 2 has an undecodable content stream', async () => {
    const doc = await PDFDocument.create({ updateMetadata: false });
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const resources = doc.context.register(doc.context.obj({ Font: { F1: font.ref } }));
    const page1 = doc.addPage([612, 792]);
    page1.node.set(
      PDFName.of('Contents'),
      doc.context.register(doc.context.flateStream('BT /F1 14 Tf 72 700 Td (Page one text) Tj ET')),
    );
    page1.node.set(PDFName.of('Resources'), resources);
    const broken = truncatedFlate(
      doc,
      `BT /F1 14 Tf 72 700 Td (Damaged page two) Tj ET ${'0 0 m 10 10 l S '.repeat(20)}`,
    );
    const page2 = doc.addPage([612, 792]);
    page2.node.set(PDFName.of('Contents'), doc.context.register(broken));
    page2.node.set(PDFName.of('Resources'), resources);
    const input = await doc.save({ updateFieldAppearances: false });

    const outcome = await editBytes(input, ([page, second]) => {
      expect(second?.editable).toMatchObject({ code: 'PARSE_ERROR' });
      return [
        {
          kind: 'replace',
          id: 'r',
          pageIndex: 0,
          target: [spanOf(findRun(page, 'Page one text'), 'one')],
          text: 'first',
        },
      ];
    });
    // pageShape() decodes content streams, so the shape is checked through pdf-lib here.
    const out = output(outcome);
    expect(await readingText(out, 0)).toBe('Pagefirsttext');
    const reloaded = await PDFDocument.load(out, { updateMetadata: false });
    expect(reloaded.getPageCount()).toBe(2);
    const contents = reloaded.getPage(1).node.lookup(PDFName.of('Contents'));
    expect(contents).toBeInstanceOf(PDFRawStream);
    expect(Buffer.from((contents as PDFRawStream).getContents())).toEqual(
      Buffer.from(broken.getContents()),
    );
  });

  it.each([
    ['an undecodable stream', 'decode'],
    ['a content syntax error', 'parse'],
  ])('keeps page text editable next to a Form XObject with %s', async (_label, kind) => {
    const doc = await PDFDocument.create({ updateMetadata: false });
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const formContent = 'BT /F1 10 Tf 0 0 Td (Broken form text) Tj ET';
    const formDict = { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 200, 50] };
    const form =
      kind === 'decode'
        ? truncatedFlate(doc, `${formContent} ${'0 0 m 10 10 l S '.repeat(20)}`, formDict)
        : doc.context.flateStream(`${formContent} (unterminated`, formDict);
    const formRef = doc.context.register(form);
    const page = doc.addPage([612, 792]);
    page.node.set(
      PDFName.of('Resources'),
      doc.context.obj({ Font: { F1: font.ref }, XObject: { Fm1: formRef } }),
    );
    page.node.set(
      PDFName.of('Contents'),
      doc.context.register(
        doc.context.flateStream(
          'q 1 0 0 1 72 600 cm /Fm1 Do Q BT /F1 14 Tf 72 700 Td (Page body text) Tj ET',
        ),
      ),
    );
    const input = await doc.save({ updateFieldAppearances: false });

    const outcome = await editBytes(input, ([p]) => {
      expect(p?.editable).toBe(true);
      expect(p?.runs.map((r) => r.text)).toEqual(['Page body text']);
      return [
        {
          kind: 'replace',
          id: 'r',
          pageIndex: 0,
          target: [spanOf(findRun(p, 'Page body text'), 'body')],
          text: 'main',
        },
      ];
    });
    const out = await checkedOutput(outcome);
    expect(outcome.after[0]?.runs.some((r) => r.text.includes('main'))).toBe(true);
    const reloaded = await PDFDocument.load(out, { updateMetadata: false });
    const xobjects = reloaded.getPage(0).node.Resources()?.lookup(PDFName.of('XObject'), PDFDict);
    const kept = xobjects?.lookup(PDFName.of('Fm1'));
    expect(kept).toBeInstanceOf(PDFRawStream);
    expect(Buffer.from((kept as PDFRawStream).getContents())).toEqual(
      Buffer.from(form.getContents()),
    );
  });
});

describe('rejected and special documents', () => {
  async function rejected(name: string, pick: (page: PageTextModel) => TextRun, code: string) {
    const outcome = await editFixture(name, ([page]) => {
      if (!page) throw new Error('no page');
      const run = pick(page);
      return [
        { kind: 'replace', id: 'x', pageIndex: 0, target: [spanOf(run, run.text)], text: 'New' },
      ];
    });
    expect(outcome.output).toBeNull();
    expect(errors(outcome.issues)).toEqual([expect.objectContaining({ opId: 'x', code })]);
  }

  it.each([
    ['type3.pdf', 'ABC', 'TYPE3_FONT'],
    ['actualtext.pdf', 'Visible glyphs', 'ACTUALTEXT'],
    ['actualtext.pdf', 'Alt described', 'ACTUALTEXT'],
    ['form-xobject.pdf', 'Shared header text', 'FORM_XOBJECT'],
  ])('%s: "%s" is rejected with %s', async (name, text, code) => {
    await rejected(name, (page) => findRun(page, text), code);
  });

  it('rejects Identity-H text without ToUnicode', async () => {
    await rejected(
      'identity-h-no-tounicode.pdf',
      (page) => page.runs[0] as TextRun,
      'UNMAPPED_ENCODING',
    );
  });

  it('rejects edits on encrypted documents', async () => {
    const doc = await openBytes(readFixture('encrypted.pdf'));
    const result = await doc.apply([
      {
        kind: 'add',
        id: 'a',
        pageIndex: 0,
        text: 'x',
        origin: { x: 10, y: 10 },
        style: { family: 'sans', bold: false, italic: false, size: 12, color: BLACK },
      },
    ]);
    expect(result.bytes).toBeNull();
    expect(result.issues).toEqual([
      expect.objectContaining({ code: 'ENCRYPTED', severity: 'error' }),
    ]);
  });

  it('cannot open a corrupt document for editing', async () => {
    await expect(openPdfLibDocument(readFixture('corrupt.pdf'))).rejects.toMatchObject({
      code: 'PARSE_ERROR',
    });
  });

  it('rejects invalid targets, overlaps and pages', async () => {
    const doc = await openBytes(readFixture('simple.pdf'));
    const page = await doc.extractPage(0);
    const run = findRun(page, 'Footer note');
    const style = { family: 'sans' as const, bold: false, italic: false, size: 12, color: BLACK };
    const result = await doc.apply([
      { kind: 'delete', id: 'a', pageIndex: 0, target: [spanOf(run, 'Footer')] },
      { kind: 'replace', id: 'b', pageIndex: 0, target: [spanOf(run, 'er no')], text: 'x' },
      { kind: 'delete', id: 'c', pageIndex: 3, target: [spanOf(run, 'note')] },
      { kind: 'delete', id: 'd', pageIndex: 0, target: [{ runId: 'p0:c:o999', start: 0, end: 1 }] },
      { kind: 'add', id: 'e', pageIndex: 0, text: '   ', origin: { x: 1, y: 1 }, style },
    ]);
    expect(result.bytes).toBeNull();
    expect(errors(result.issues).map((i) => [i.opId, i.code])).toEqual([
      ['b', 'OVERLAPPING_TARGETS'],
      ['c', 'PAGE_OUT_OF_RANGE'],
      ['d', 'TARGET_NOT_FOUND'],
      ['e', 'EMPTY_TEXT'],
    ]);
    expect(
      await doc.validate([
        { kind: 'delete', id: 'a', pageIndex: 0, target: [spanOf(run, 'Footer')] },
      ]),
    ).toEqual([]);
  });

  it('edits a signed document with a warning', async () => {
    const outcome = await editFixture('signed.pdf', ([page]) => [
      {
        kind: 'replace',
        id: 'r',
        pageIndex: 0,
        target: [spanOf(findRun(page, 'Signed agreement text'), 'agreement')],
        text: 'contract',
      },
    ]);
    const out = await checkedOutput(outcome);
    expect(outcome.issues).toEqual([
      expect.objectContaining({ code: 'SIGNED', severity: 'warning', opId: 'document' }),
    ]);
    expect(await readingText(out, 0)).toBe('Signedcontracttext');
    expect(countInFile(out, textBytes('agreement'))).toBe(0);
  });
});

describe('output guarantees', () => {
  it('returns the original bytes unchanged when there are no edits', async () => {
    const input = readFixture('fragmented.pdf');
    const doc = await openBytes(input);
    const { bytes, issues } = await doc.apply([]);
    expect(issues).toEqual([]);
    expect(bytes && Buffer.from(bytes).equals(Buffer.from(input))).toBe(true);
  });

  it('is deterministic and never modifies the original bytes', async () => {
    const input = readFixture('embedded-font.pdf');
    const copy = input.slice();
    const build = (page: PageTextModel | undefined) => [
      {
        kind: 'replace' as const,
        id: 'r',
        pageIndex: 0,
        target: [spanOf(findRun(page, 'Second line here'), 'Second')],
        text: 'Quizzy',
      },
    ];
    const doc = await openBytes(input);
    const page = await doc.extractPage(0);
    const first = await doc.apply(build(page));
    const second = await doc.apply(build(page));
    const other = await openBytes(input);
    const third = await other.apply(build(await other.extractPage(0)));
    expect(first.bytes).not.toBeNull();
    expect(Buffer.from(first.bytes ?? []).equals(Buffer.from(second.bytes ?? []))).toBe(true);
    expect(Buffer.from(first.bytes ?? []).equals(Buffer.from(third.bytes ?? []))).toBe(true);
    expect(Buffer.from(input).equals(Buffer.from(copy))).toBe(true);
  });

  it('drops orphaned objects left by an incremental update', async () => {
    // A real incremental update: the page object is redefined to point at a new
    // content stream; the old stream stays in the file body as an orphan.
    const base = await (
      await PDFDocument.load(readFixture('simple.pdf'), { updateMetadata: false })
    ).save({ useObjectStreams: false, updateFieldAppearances: false });
    const doc = await PDFDocument.load(base, { updateMetadata: false });
    const page = doc.getPage(0);
    const newContent = 'BT /F1 12 Tf 72 700 Td (Revision two) Tj ET';
    const contentNumber = doc.context.largestObjectNumber + 1;
    page.node.set(PDFName.of('Contents'), PDFRef.of(contentNumber));
    const startxref = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(Buffer.from(base).toString('latin1'));
    const root = doc.context.trailerInfo.Root;
    if (!startxref || !root) throw new Error('unexpected fixture layout');
    let body = '\n';
    const offsets: [number, number][] = [];
    const add = (num: number, text: string) => {
      offsets.push([num, base.length + Buffer.byteLength(body, 'latin1')]);
      body += `${num} 0 obj\n${text}\nendobj\n`;
    };
    add(contentNumber, `<< /Length ${newContent.length} >>\nstream\n${newContent}\nendstream`);
    add(page.ref.objectNumber, page.node.toString());
    const xrefOffset = base.length + Buffer.byteLength(body, 'latin1');
    body += 'xref\n';
    for (const [num, offset] of offsets.sort((a, b) => a[0] - b[0])) {
      body += `${num} 1\n${String(offset).padStart(10, '0')} 00000 n \n`;
    }
    body += `trailer\n<< /Size ${contentNumber + 1} /Root ${root.toString()} /Prev ${startxref[1]} >>\n`;
    body += `startxref\n${xrefOffset}\n%%EOF\n`;
    const updated = new Uint8Array([...base, ...Buffer.from(body, 'latin1')]);

    expect(await readingText(updated, 0)).toBe('Revisiontwo'); // PDF.js follows the update
    expect(countInFile(updated, textBytes('quick brown'))).toBeGreaterThan(0); // orphan present
    const outcome = await editBytes(updated, ([p]) => [
      {
        kind: 'replace',
        id: 'r',
        pageIndex: 0,
        target: [spanOf(findRun(p, 'Revision two'), 'two')],
        text: 'three',
      },
    ]);
    const out = await checkedOutput(outcome);
    expect(countInFile(out, textBytes('quick brown'))).toBe(0);
    expect(countInFile(out, textBytes('Revision two'))).toBe(0);
    expect(await readingText(out, 0)).toBe('Revisionthree');
  });
});
