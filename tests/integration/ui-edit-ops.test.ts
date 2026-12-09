/**
 * Operations built by the UI layer (op builders, store, editing commands) applied by the
 * real engine: the output text is what the user typed, duplicates stay distinct.
 */
import { describe, expect, it } from 'vitest';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import {
  applyFormatting,
  openEditorForSelection,
  startAddText,
} from '@/features/editor/edit-commands';
import {
  buildAddOp,
  buildDeleteOp,
  buildReplaceOp,
  textBaseOf,
  upsertOp,
} from '@/features/editor/edit-ops';
import { measureText } from '@/features/editor/op-layout';
import type { PageTextModel, TextUnit } from '@/lib/pdf/engine/types';
import { createEditorStore, type TextSelection } from '@/stores/editor-store';
import { errors, findRun, openBytes, spanOf } from '../helpers/edit-harness';
import { diffPixels, pixelBox, renderPage } from '../helpers/pdf-render';
import { pdfjsExtract, readFixture } from '../helpers/pdfjs-node';

const STYLE = {
  family: 'sans' as const,
  bold: false,
  italic: false,
  size: 12,
  color: { r: 0, g: 0, b: 0 },
};

async function open(name: string) {
  const doc = await openBytes(readFixture(name));
  const model = await doc.extractPage(0);
  return { doc, model };
}

function unit(units: TextUnit[], text: string, occurrence = 0): TextUnit {
  const found = units.filter((u) => u.text === text)[occurrence];
  if (!found) throw new Error(`no unit "${text}" #${occurrence}`);
  return found;
}

async function pageText(bytes: Uint8Array | null): Promise<string> {
  if (!bytes) throw new Error('no output');
  const [first] = await pdfjsExtract(bytes);
  return (first?.items ?? []).map((i) => i.str).join(' ');
}

function selectionOf(model: PageTextModel, u: TextUnit): TextSelection {
  return {
    pageIndex: 0,
    unitId: u.id,
    granularity: u.kind,
    label: 'selected',
    element: { text: u.text, spans: u.spans, base: textBaseOf(model, u.spans) },
  };
}

describe('UI-built operations applied by the engine', () => {
  it('replace a line, delete a word and add text on simple.pdf', async () => {
    const { doc, model } = await open('simple.pdf');
    const line = unit(model.lines, 'The quick brown fox jumps over the lazy dog.');
    const word = unit(model.words, 'liquor');
    const ops = [
      buildReplaceOp('op-1', 0, line.spans, 'A replaced line'),
      buildDeleteOp('op-2', 0, word.spans),
      buildAddOp('op-3', 0, 'Brand new text', STYLE, { x: 300, y: 400 }),
    ];
    const { bytes, issues } = await doc.apply(ops);
    expect(errors(issues)).toEqual([]);
    const text = await pageText(bytes);
    expect(text).toContain('A replaced line');
    expect(text).not.toContain('quick brown');
    expect(text).not.toContain('liquor');
    expect(text).toContain('jugs');
    expect(text).toContain('Brand new text');
    doc.dispose();
  });

  it('editing one of two identical lines changes only that occurrence', async () => {
    const { doc, model } = await open('duplicates.pdf');
    const counts = new Map<string, number>();
    for (const l of model.lines) counts.set(l.text, (counts.get(l.text) ?? 0) + 1);
    const duplicate = [...counts].find(([, n]) => n >= 2)?.[0];
    if (!duplicate) throw new Error('duplicates.pdf has no repeated line');
    const firstLine = unit(model.lines, duplicate, 0);
    const secondLine = unit(model.lines, duplicate, 1);
    expect(firstLine.spans).not.toEqual(secondLine.spans);

    const { bytes, issues } = await doc.apply([
      buildReplaceOp('op-1', 0, secondLine.spans, 'Only the second one'),
    ]);
    expect(errors(issues)).toEqual([]);
    const text = await pageText(bytes);
    expect(text).toContain('Only the second one');
    expect(text.split(duplicate).length - 1).toBe((counts.get(duplicate) ?? 0) - 1);
    doc.dispose();
  });

  it('store editor session + formatting + move produce ops the engine applies', async () => {
    const { doc, model } = await open('simple.pdf');
    const store = createEditorStore();
    store.getState().documentLoaded({
      id: 'doc',
      fileName: 'simple.pdf',
      fileSize: 1,
      pageCount: 1,
      pages: [{ width: 612, height: 792, rotate: 0 }],
      passwordProtected: false,
    });
    const line = unit(model.lines, 'Pack my box with five dozen liquor jugs.');
    expect(openEditorForSelection(store, selectionOf(model, line))).toBe(true);
    store.getState().updateDraft({ text: 'Session edit' });
    applyFormatting(store, { bold: true, size: 14 });
    expect(store.getState().commitDraft()).toBe(true);

    // Formatting the selected edit, then a move (as a drag gesture would).
    applyFormatting(store, { color: { r: 1, g: 0, b: 0 } });
    const op = store.getState().ops[0];
    if (op?.kind !== 'replace') throw new Error('expected a replace op');
    store.getState().beginGesture();
    store
      .getState()
      .updateGesture(upsertOp(store.getState().ops, { ...op, origin: { x: 72, y: 500 } }));
    store.getState().endGesture();

    // Added text with the add tool.
    startAddText(store, 0, { x: 300, y: 300 }, 0);
    store.getState().updateDraft({ text: 'Tool text' });
    store.getState().commitDraft();

    expect(store.getState().history.past).toHaveLength(4);
    const { bytes, issues } = await doc.apply(store.getState().ops);
    expect(errors(issues)).toEqual([]);
    if (!bytes) throw new Error('no output');
    const [first] = await pdfjsExtract(bytes);
    const moved = first?.items.find((i) => i.str.includes('Session edit'));
    expect(moved?.y).toBeCloseTo(500, 3);
    expect(first?.items.some((i) => i.str.includes('Tool text'))).toBe(true);
    expect(first?.items.some((i) => i.str.includes('liquor'))).toBe(false);
    doc.dispose();
  });

  it('a /Rotate 90 page with a CropBox offset: editor session and add tool, pixels unchanged elsewhere', async () => {
    const input = readFixture('rotated.pdf');
    const { doc, model } = await open('rotated.pdf');
    const page = doc.info.pages[0];
    if (!page) throw new Error('missing page');
    expect(page.rotate).toBe(90);
    const store = createEditorStore();
    store.getState().documentLoaded({
      id: 'doc',
      fileName: 'rotated.pdf',
      fileSize: 1,
      pageCount: doc.info.pageCount,
      pages: doc.info.pages.map((p) => ({ width: p.width, height: p.height, rotate: p.rotate })),
      passwordProtected: false,
    });

    // Double-click edit of a line, as the overlay does.
    const line = unit(model.lines, 'Body text on a rotated page');
    expect(openEditorForSelection(store, selectionOf(model, line))).toBe(true);
    store.getState().updateDraft({ text: 'Rotated UI edit' });
    expect(store.getState().commitDraft()).toBe(true);
    // The add tool on the rotated page: the click point (user space) is the top-left corner
    // and the text is upright for the reader, i.e. along +y in user space.
    startAddText(store, 0, { x: 300, y: 200 }, page.rotate);
    store.getState().updateDraft({ text: 'Upright added' });
    expect(store.getState().commitDraft()).toBe(true);

    const { bytes, issues } = await doc.apply(store.getState().ops);
    expect(errors(issues)).toEqual([]);
    if (!bytes) throw new Error('no output');
    doc.dispose();

    const [first] = await pdfjsExtract(bytes);
    const items = first?.items ?? [];
    const replaced = items.find((i) => i.str.includes('Rotated UI edit'));
    const added = items.find((i) => i.str.includes('Upright added'));
    expect(items.some((i) => i.str.includes('Body text on a rotated page'))).toBe(false);
    expect(items.some((i) => i.str.includes('Rotated page heading'))).toBe(true);
    // The replacement starts at the original glyph origin and keeps its direction.
    const origin = textBaseOf(model, line.spans)?.origin;
    expect(replaced?.x).toBeCloseTo(origin?.x ?? NaN, 2);
    expect(replaced?.y).toBeCloseTo(origin?.y ?? NaN, 2);
    expect(replaced?.dirX).toBeCloseTo(1, 5);
    // Added text runs along +y (upright on a page displayed rotated by 90 degrees).
    expect(added?.dirX).toBeCloseTo(0, 5);
    expect(added?.dirY).toBeCloseTo(1, 5);

    // Rendered pixels change only around the old line and the two new texts.
    const reopened = await openBytes(bytes);
    const after = await reopened.extractPage(0);
    reopened.dispose();
    const newLines = after.lines.filter(
      (l) => l.text.includes('Rotated UI edit') || l.text.includes('Upright added'),
    );
    expect(newLines).toHaveLength(2);
    const a = await renderPage(input, 0);
    const b = await renderPage(bytes, 0);
    const regions = [line.bbox, ...newLines.map((l) => l.bbox)].map((r) => pixelBox(a, r, 6));
    const diff = diffPixels(a, b, regions);
    expect(diff.outside, 'pixels changed outside the edit regions').toBe(0);
    expect(diff.inside).toBeGreaterThan(0);
  });

  it('measures wrapped text into several lines through the engine', async () => {
    const { doc } = await open('simple.pdf');
    const single = await measureText(doc, {
      pageIndex: 0,
      spans: null,
      text: 'one two three four five six',
      style: STYLE,
    });
    expect(single.metrics.lines).toBe(1);
    expect(single.plan.source).toBe('fallback');
    const wrapped = await measureText(doc, {
      pageIndex: 0,
      spans: null,
      text: 'one two three four five six',
      style: STYLE,
      box: { width: single.metrics.width / 2.5, wrap: true },
    });
    expect(wrapped.metrics.lines).toBeGreaterThanOrEqual(3);
    doc.dispose();
  });

  it('measures letter-spaced, scaled text with the spacing the export uses', async () => {
    const pdf = await PDFDocument.create({ updateMetadata: false });
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const page = pdf.addPage([612, 792]);
    page.node.set(PDFName.of('Resources'), pdf.context.obj({ Font: { F1: font.ref } }));
    page.node.set(
      PDFName.of('Contents'),
      pdf.context.register(
        pdf.context.flateStream('BT /F1 12 Tf 2 Tc 1 Tw 120 Tz 72 700 Td (Spaced out) Tj ET'),
      ),
    );
    const input = await pdf.save({ updateFieldAppearances: false });
    const doc = await openBytes(input);
    const model = await doc.extractPage(0);
    const target = [spanOf(findRun(model, 'Spaced out'), 'Spaced out')];
    const text = 'Spaced out further and further';
    const style = { ...STYLE, family: 'original' as const };

    const single = await measureText(doc, { pageIndex: 0, spans: target, text, style });
    expect(single.plan.source).toBe('original');
    const wrapBox = { width: single.metrics.width / 2.2, wrap: true };
    const wrapped = await measureText(doc, {
      pageIndex: 0,
      spans: target,
      text,
      style,
      box: wrapBox,
    });

    const exported = async (box?: { width: number; wrap: boolean }) => {
      const result = await doc.apply([
        { kind: 'replace', id: 'r', pageIndex: 0, target, text, style, ...(box ? { box } : {}) },
      ]);
      expect(errors(result.issues)).toEqual([]);
      if (!result.bytes) throw new Error('no output');
      const out = await openBytes(result.bytes);
      const glyphs = (await out.extractPage(0)).runs.flatMap((r) => r.glyphs);
      out.dispose();
      return glyphs;
    };
    // Unwrapped: the exported glyph advances (Tc, Tw and Tz included) sum to the measure.
    const flat = await exported();
    const exportWidth = flat.reduce((sum, g) => sum + g.advance, 0);
    expect(single.metrics.width).toBeCloseTo(exportWidth, 3);
    // Without the run's spacing the editor box would be clearly narrower.
    const plain = await doc.measure(text, style, single.plan);
    expect(exportWidth - plain.width).toBeGreaterThan(30);
    // Wrapped: the editor shows as many lines as the export writes.
    const lines = new Set((await exported(wrapBox)).map((g) => Math.round(g.origin.y)));
    expect(lines.size).toBeGreaterThan(1);
    expect(wrapped.metrics.lines).toBe(lines.size);
    doc.dispose();
  });
});
