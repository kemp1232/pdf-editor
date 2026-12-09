import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { pdfjsExtract } from '../helpers/pdfjs-node';
import { watchCsp } from './csp-guard';

declare global {
  interface Window {
    /** Installed by src/features/editor/test-hooks.ts when the URL has `?e2e`. */
    __pdfEditorTest?: {
      exportBytes(): Promise<number[] | null>;
      ops(): unknown[];
      commitOps(ops: unknown[]): void;
    };
  }
}

const FIXTURES = join(import.meta.dirname, '..', 'fixtures');
const ORIGIN = 'http://127.0.0.1:4173';
/** Zoom 100% = PDF.js scale 96/72. */
const S = 96 / 72;

let offOrigin: string[] = [];
let pageErrors: string[] = [];
let cspViolations: () => Promise<string[]> = async () => [];

test.beforeEach(async ({ page }) => {
  offOrigin = [];
  pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') pageErrors.push(message.text());
  });
  page.on('request', (request) => {
    const url = request.url();
    if (url.startsWith('blob:') || url.startsWith('data:')) return;
    if (new URL(url).origin !== ORIGIN) offOrigin.push(url);
  });
  cspViolations = await watchCsp(page);
  // `e2e` installs window.__pdfEditorTest (export bytes and pending ops).
  await page.goto('/?e2e');
});

test.afterEach(async () => {
  expect(offOrigin, 'requests that left the app origin').toEqual([]);
  expect(pageErrors, 'page errors').toEqual([]);
  expect(await cspViolations(), 'CSP violations').toEqual([]);
});

interface Op {
  kind: 'replace' | 'delete' | 'add';
  id: string;
  text?: string;
  origin?: { x: number; y: number };
  box?: { width: number; wrap: boolean };
  style?: {
    bold?: boolean;
    italic?: boolean;
    size?: number;
    color?: { r: number; g: number; b: number };
  };
}

async function upload(page: Page, name: string) {
  await page.getByTestId('file-input').setInputFiles(join(FIXTURES, name));
}

async function overlayWithUnits(page: Page): Promise<Locator> {
  const layer = page.locator('[data-testid="text-overlay"][data-page-index="0"]');
  await expect(layer).toBeVisible();
  await expect(layer).not.toHaveAttribute('data-unit-count', '0');
  return layer;
}

/** Client coordinates of a PDF point on an upright 612 x 792 page at 100%. */
async function at(layer: Locator, x: number, y: number) {
  const box = await layer.boundingBox();
  if (!box) throw new Error('overlay not laid out');
  return { x: box.x + x * S, y: box.y + (792 - y) * S };
}

async function ops(page: Page): Promise<Op[]> {
  return page.evaluate(() => window.__pdfEditorTest?.ops() ?? []) as Promise<Op[]>;
}

/** What an export writes now (engine apply of the pending ops). */
async function exported(page: Page): Promise<Uint8Array> {
  const bytes = await page.evaluate(() => window.__pdfEditorTest?.exportBytes() ?? null);
  if (!bytes) throw new Error('the edits could not be applied');
  return Uint8Array.from(bytes);
}

async function exportedText(page: Page): Promise<string> {
  const [first] = await pdfjsExtract(await exported(page));
  return (first?.items ?? []).map((i) => i.str).join(' ');
}

/** BaseFont names used on page 1 of a PDF. */
async function pageFonts(bytes: Uint8Array): Promise<string[]> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const resources = doc.getPage(0).node.Resources();
  const fonts = resources?.lookupMaybe(PDFName.of('Font'), PDFDict);
  return (fonts?.keys() ?? []).map((key) => {
    const font = fonts?.lookupMaybe(key, PDFDict);
    return font?.get(PDFName.of('BaseFont'))?.toString() ?? '';
  });
}

async function previewSettled(page: Page, state: 'edited' | 'original') {
  await expect(page.locator('[data-testid="page"]').first()).toHaveAttribute('data-preview', state);
  await expect(page.locator('[data-testid="page"]').first()).toHaveAttribute(
    'data-rendered',
    'true',
  );
  await expect(page.getByTestId('preview-status')).not.toHaveAttribute('data-status', 'applying');
}

/** Opens the editor on the text at a PDF point and replaces its content. */
async function editAt(page: Page, layer: Locator, x: number, y: number, text: string) {
  const p = await at(layer, x, y);
  await page.mouse.dblclick(p.x, p.y);
  const input = page.getByTestId('inline-editor-input');
  await expect(input).toBeFocused();
  await input.fill(text);
  return input;
}

test('edit a line: preview re-rendered by the engine, export matches, undo / redo', async ({
  page,
}) => {
  await upload(page, 'simple.pdf');
  const layer = await overlayWithUnits(page);
  await previewSettled(page, 'original');
  const line = await at(layer, 72, 689);
  const clip = { x: line.x - 4, y: line.y - 16, width: 330, height: 22 };
  const before = await page.screenshot({ clip });

  const input = await editAt(page, layer, 100, 683, 'Edited line text');
  await expect(page.getByTestId('selection-status')).toHaveAttribute('data-state', 'editing');
  await input.press('Control+Enter');
  await expect(page.getByTestId('inline-editor')).toHaveCount(0);

  // The edited element is selected and the page renders from the engine's output.
  await expect(page.getByTestId('selection-box')).toHaveAttribute('data-op-id', /^op-/);
  await previewSettled(page, 'edited');
  expect((await page.screenshot({ clip })).equals(before)).toBe(false);
  const edited = await exportedText(page);
  expect(edited).toContain('Edited line text');
  expect(edited).not.toContain('quick brown fox');
  expect(await ops(page)).toEqual([
    expect.objectContaining({ kind: 'replace', text: 'Edited line text' }),
  ]);

  // Editing the edited element again modifies the same op.
  const again = await editAt(page, layer, 90, 683, 'Edited twice');
  await again.press('Control+Enter');
  await expect.poll(async () => (await ops(page)).map((o) => o.text)).toEqual(['Edited twice']);

  await page.getByTestId('undo').click();
  await expect.poll(async () => (await ops(page)).map((o) => o.text)).toEqual(['Edited line text']);
  await page.getByTestId('undo').click();
  await expect.poll(async () => (await ops(page)).length).toBe(0);
  await previewSettled(page, 'original');
  expect(await exportedText(page)).toContain('quick brown fox');

  await page.keyboard.press('Control+Shift+Z');
  await expect.poll(async () => (await ops(page)).length).toBe(1);
  await previewSettled(page, 'edited');
  expect(await exportedText(page)).toContain('Edited line text');
});

test('unchanged text and Escape produce no edit', async ({ page }) => {
  await upload(page, 'simple.pdf');
  const layer = await overlayWithUnits(page);
  const p = await at(layer, 100, 683);
  await page.mouse.dblclick(p.x, p.y);
  const input = page.getByTestId('inline-editor-input');
  await expect(input).toHaveValue('The quick brown fox jumps over the lazy dog.');
  await page.getByTestId('editor-confirm').click();
  await expect(page.getByTestId('inline-editor')).toHaveCount(0);
  expect(await ops(page)).toEqual([]);
  await expect(page.getByTestId('undo')).toBeDisabled();

  await page.mouse.dblclick(p.x, p.y);
  await input.fill('Not kept');
  await input.press('Escape');
  await expect(page.getByTestId('inline-editor')).toHaveCount(0);
  // The first Escape closes the editor only; the second one clears the selection.
  await expect(page.getByTestId('selection-box')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('selection-box')).toHaveCount(0);
  expect(await ops(page)).toEqual([]);
});

test('delete a word with the Delete key (not while typing in an input), undo restores it', async ({
  page,
}) => {
  await upload(page, 'simple.pdf');
  const layer = await overlayWithUnits(page);
  await page.getByTestId('granularity-word').click();
  const quick = await at(layer, 110, 683);
  await page.mouse.click(quick.x, quick.y);
  await expect(page.getByTestId('selection-box')).toHaveAttribute('data-unit-id', 'p0:c:o9:w4');

  // Delete / Backspace typed into an input (the page number) are not shortcuts.
  await page.getByTestId('page-input').focus();
  await page.keyboard.press('Delete');
  await page.keyboard.press('Backspace');
  await expect(page.getByTestId('selection-box')).toHaveCount(1);
  expect(await ops(page)).toEqual([]);

  await page.mouse.click(quick.x, quick.y);
  await page.keyboard.press('Delete');
  await expect(page.getByTestId('selection-box')).toHaveCount(0);
  expect(await ops(page)).toEqual([expect.objectContaining({ kind: 'delete' })]);
  await previewSettled(page, 'edited');
  const text = await exportedText(page);
  expect(text).not.toContain('quick brown');
  expect(text).toContain('brown fox');
  expect(text).toContain('vexingly quick'); // the other "quick" is untouched

  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await ops(page)).length).toBe(0);
  expect(await exportedText(page)).toContain('quick brown');
});

test('add text by clicking the page; empty text adds nothing', async ({ page }) => {
  await upload(page, 'simple.pdf');
  const layer = await overlayWithUnits(page);
  await page.getByTestId('tool-add').click();
  const spot = await at(layer, 300, 400);

  await page.mouse.click(spot.x, spot.y);
  await expect(page.getByTestId('inline-editor-input')).toBeFocused();
  await page.getByTestId('editor-confirm').click();
  expect(await ops(page)).toEqual([]);

  await page.mouse.click(spot.x, spot.y);
  await page.getByTestId('inline-editor-input').fill('Added note');
  await page.getByTestId('inline-editor-input').press('Control+Enter');
  await expect.poll(async () => (await ops(page)).map((o) => o.kind)).toEqual(['add']);
  await previewSettled(page, 'edited');
  expect(await exportedText(page)).toContain('Added note');

  await page.getByTestId('undo').click();
  await expect.poll(async () => (await ops(page)).length).toBe(0);
  await page.getByTestId('redo').click();
  await expect.poll(async () => (await ops(page)).length).toBe(1);
  expect(await exportedText(page)).toContain('Added note');
});

test('formatting: bold, size and colour in one editor session (one undo step)', async ({
  page,
}) => {
  await upload(page, 'simple.pdf');
  const layer = await overlayWithUnits(page);
  const input = await editAt(page, layer, 100, 669, 'Formatted line');
  await page.getByTestId('bold').click();
  await expect(input).toBeFocused();
  await page.getByTestId('font-size').fill('16');
  await page.getByTestId('font-size').press('Enter');
  await page.getByTestId('text-color').fill('#ff0000');
  await expect(page.getByTestId('inline-editor')).toHaveCount(1);
  await page.getByTestId('editor-confirm').click();

  await expect
    .poll(async () => (await ops(page))[0]?.style)
    .toEqual({ bold: true, size: 16, color: { r: 1, g: 0, b: 0 } });
  await previewSettled(page, 'edited');
  const bytes = await exported(page);
  const [first] = await pdfjsExtract(bytes);
  expect((first?.items ?? []).map((i) => i.str).join(' ')).toContain('Formatted line');
  // A real bold face (Helvetica has no bold variant in this file -> Liberation Sans Bold).
  expect((await pageFonts(bytes)).some((f) => /LiberationSans-Bold\b/.test(f))).toBe(true);

  // A later formatting change on the selected edit is its own history entry.
  await expect(page.getByTestId('selection-box')).toHaveAttribute('data-op-id', /^op-/);
  await page.getByTestId('italic').click();
  await expect.poll(async () => (await ops(page))[0]?.style?.italic).toBe(true);
  await page.getByTestId('undo').click();
  await expect.poll(async () => (await ops(page))[0]?.style?.italic).toBeUndefined();
  await page.getByTestId('undo').click();
  await expect.poll(async () => (await ops(page)).length).toBe(0);
});

test('font family: Original -> Serif writes extractable text in Liberation Serif', async ({
  page,
}) => {
  await upload(page, 'simple.pdf');
  const layer = await overlayWithUnits(page);
  await editAt(page, layer, 100, 683, 'Serif line text');
  await expect(page.getByTestId('family-original')).toHaveAttribute('data-state', 'on');
  await page.getByTestId('family-serif').click();
  await expect(page.getByTestId('family-serif')).toHaveAttribute('data-state', 'on');
  await page.getByTestId('editor-confirm').click();
  await expect(page.getByTestId('inline-editor')).toHaveCount(0);

  await expect.poll(async () => (await ops(page))[0]?.style).toEqual({ family: 'serif' });
  await previewSettled(page, 'edited');
  const bytes = await exported(page);
  const fonts = await pageFonts(bytes);
  // The regular Serif face (subset-tagged), not a bold or italic one.
  expect(fonts.some((f) => /LiberationSerif(?!-?(Bold|Italic))/.test(f))).toBe(true);
  expect(fonts.some((f) => /LiberationSans/.test(f))).toBe(false);
  const [first] = await pdfjsExtract(bytes);
  const text = (first?.items ?? []).map((i) => i.str).join(' ');
  expect(text).toContain('Serif line text');
  expect(text).not.toContain('quick brown fox');
});

test('a longer replacement in mid-line shows the overlap warning to the user', async ({ page }) => {
  await upload(page, 'simple.pdf');
  const layer = await overlayWithUnits(page);
  await page.getByTestId('granularity-word').click();
  const input = await editAt(page, layer, 110, 683, 'remarkably speedy');
  await input.press('Control+Enter');
  await expect(page.getByTestId('inline-editor')).toHaveCount(0);
  await expect(page.getByTestId('selection-box')).toHaveAttribute('data-op-id', /^op-/);
  await previewSettled(page, 'edited');
  const warning = page.locator('[data-testid="op-issue"][data-code="OVERLAP"]');
  await expect(warning).toBeVisible();
  await expect(warning).toContainText('overlaps other text');
  // A warning, not an error: the edit is still exported.
  const text = await exportedText(page);
  expect(text).toContain('remarkably speedy');
  expect(text).not.toContain('quick brown');
});

test('drag to reposition (constrained to the page) and resize, each one undo step', async ({
  page,
}) => {
  await upload(page, 'simple.pdf');
  const layer = await overlayWithUnits(page);
  await page.getByTestId('tool-add').click();
  const spot = await at(layer, 200, 400);
  await page.mouse.click(spot.x, spot.y);
  await page.getByTestId('inline-editor-input').fill('Movable words here');
  await page.getByTestId('inline-editor-input').press('Control+Enter');
  await page.getByTestId('tool-select').click();
  await expect.poll(async () => (await ops(page)).length).toBe(1);
  const start = (await ops(page))[0]?.origin;
  if (!start) throw new Error('no origin');

  // Drag by (+60, +30) CSS px = (+45, -22.5) PDF units.
  const handle = page.getByTestId('drag-handle');
  const h = await handle.boundingBox();
  if (!h) throw new Error('no drag handle');
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x + h.width / 2 + 30, h.y + h.height / 2 + 15, { steps: 4 });
  await page.mouse.move(h.x + h.width / 2 + 60, h.y + h.height / 2 + 30, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => (await ops(page))[0]?.origin?.x).toBeCloseTo(start.x + 45, 0);
  expect((await ops(page))[0]?.origin?.y).toBeCloseTo(start.y - 22.5, 0);

  // Dragging far beyond the left edge stops at the page bounds.
  const h2 = await handle.boundingBox();
  if (!h2) throw new Error('no drag handle');
  await page.mouse.move(h2.x + h2.width / 2, h2.y + h2.height / 2);
  await page.mouse.down();
  await page.mouse.move(h2.x - 2000, h2.y + h2.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await ops(page))[0]?.origin?.x).toBeCloseTo(0, 0);

  // Resize: narrower box, the text wraps inside it.
  const r = await page.getByTestId('resize-handle').boundingBox();
  if (!r) throw new Error('no resize handle');
  await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
  await page.mouse.down();
  await page.mouse.move(r.x - 40, r.y + r.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await ops(page))[0]?.box?.wrap).toBe(true);
  const width = (await ops(page))[0]?.box?.width ?? 0;
  expect(width).toBeGreaterThan(0);
  await previewSettled(page, 'edited');
  const text = await exportedText(page);
  expect(text).toContain('Movable');
  expect(text).toContain('here');

  // One undo per gesture: resize, the clamped drag, the first drag.
  await page.getByTestId('undo').click();
  await expect.poll(async () => (await ops(page))[0]?.box).toBeUndefined();
  await page.getByTestId('undo').click();
  await expect.poll(async () => (await ops(page))[0]?.origin?.x).toBeCloseTo(start.x + 45, 0);
  await page.getByTestId('undo').click();
  await expect.poll(async () => (await ops(page))[0]?.origin?.x).toBeCloseTo(start.x, 3);
  await page.getByTestId('redo').click();
  await expect.poll(async () => (await ops(page))[0]?.origin?.x).toBeCloseTo(start.x + 45, 0);
});

test('original text can be moved (a replace op with a new origin)', async ({ page }) => {
  await upload(page, 'simple.pdf');
  const layer = await overlayWithUnits(page);
  const p = await at(layer, 100, 655);
  await page.mouse.click(p.x, p.y);
  const h = await page.getByTestId('drag-handle').boundingBox();
  if (!h) throw new Error('no drag handle');
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2 + 40, { steps: 5 });
  await page.mouse.up();
  await expect
    .poll(async () => (await ops(page)).map((o) => [o.kind, o.text]))
    .toEqual([['replace', 'How vexingly quick daft zebras jump.']]);
  // 40 CSS px down = 30 PDF units (within a pixel of rounding).
  expect(Math.abs(((await ops(page))[0]?.origin?.y ?? 0) - (651.516 - 30))).toBeLessThan(1);
  await previewSettled(page, 'edited');
  const [first] = await pdfjsExtract(await exported(page));
  const moved = first?.items.find((i) => i.str.includes('vexingly'));
  expect(Math.abs((moved?.y ?? 0) - (651.516 - 30))).toBeLessThan(1);
  await page.getByTestId('undo').click();
  await expect.poll(async () => (await ops(page)).length).toBe(0);
});

test('font fallback notice names the substitute; text no font can draw is blocked', async ({
  page,
}) => {
  await upload(page, 'embedded-font.pdf');
  const layer = await overlayWithUnits(page);
  const input = await editAt(page, layer, 90, 665, 'Second line ž');
  await expect(page.getByTestId('font-notice')).toContainText('Liberation Sans');
  await expect(page.getByTestId('font-notice')).toContainText('ž');

  await input.fill('Second 漢');
  await expect(page.getByTestId('editor-error')).toContainText('漢');
  await expect(page.getByTestId('editor-confirm')).toBeDisabled();
  await input.press('Control+Enter');
  await expect(page.getByTestId('inline-editor')).toHaveCount(1);

  await input.fill('Second line ž');
  await expect(page.getByTestId('editor-error')).toHaveCount(0);
  await input.press('Control+Enter');
  await expect(page.getByTestId('inline-editor')).toHaveCount(0);
  await previewSettled(page, 'edited');
  await expect(page.locator('[data-testid="op-issue"][data-code="FONT_FALLBACK"]')).toContainText(
    'Liberation Sans',
  );
  expect(await exportedText(page)).toContain('Second line ž');
});

test('opening another file with unsaved edits asks first; leaving the page warns', async ({
  page,
}) => {
  await upload(page, 'simple.pdf');
  const layer = await overlayWithUnits(page);
  const input = await editAt(page, layer, 100, 683, 'Unsaved change');
  await input.press('Control+Enter');
  await expect.poll(async () => (await ops(page)).length).toBe(1);

  await upload(page, 'multipage.pdf');
  const dialog = page.getByTestId('unsaved-changes-dialog');
  await expect(dialog).toBeVisible();
  await page.getByTestId('unsaved-cancel').click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('file-name')).toHaveText('simple.pdf');
  expect(await ops(page)).toHaveLength(1);

  const prompt = new Promise<string>((resolve) => {
    page.once('dialog', (d) => {
      resolve(d.type());
      void d.dismiss();
    });
  });
  await page.close({ runBeforeUnload: true });
  expect(await prompt).toBe('beforeunload');
  expect(page.isClosed()).toBe(false);

  await upload(page, 'multipage.pdf');
  await page.getByTestId('unsaved-discard').click();
  await expect(page.getByTestId('file-name')).toHaveText('multipage.pdf');
  expect(await ops(page)).toEqual([]);
});
