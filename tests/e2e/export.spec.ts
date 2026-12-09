import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { countInFile, extractAllPages, openBytes, textBytes } from '../helpers/edit-harness';
import { pdfjsExtract } from '../helpers/pdfjs-node';
import { readStoredZip } from '../helpers/zip-reader';
import { loadImage, createCanvas } from '@napi-rs/canvas';
import { watchCsp } from './csp-guard';

// `window.__pdfEditorTest` (src/features/editor/test-hooks.ts) is declared in editing.spec.ts.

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
  await page.goto('/?e2e');
});

test.afterEach(async () => {
  expect(offOrigin, 'requests that left the app origin').toEqual([]);
  expect(pageErrors, 'page errors').toEqual([]);
  expect(await cspViolations(), 'CSP violations').toEqual([]);
});

async function upload(page: Page, name: string) {
  await page.getByTestId('file-input').setInputFiles(join(FIXTURES, name));
}

async function overlay(page: Page, pageIndex = 0): Promise<Locator> {
  const layer = page.locator(`[data-testid="text-overlay"][data-page-index="${pageIndex}"]`);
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

/** Opens the editor on the text at a PDF point and replaces its content. */
async function editAt(page: Page, layer: Locator, x: number, y: number, text: string) {
  const p = await at(layer, x, y);
  await page.mouse.dblclick(p.x, p.y);
  const input = page.getByTestId('inline-editor-input');
  await expect(input).toBeFocused();
  await input.fill(text);
  return input;
}

async function commitEdit(page: Page, layer: Locator, x: number, y: number, text: string) {
  const input = await editAt(page, layer, x, y, text);
  await input.press('Control+Enter');
  await expect(page.getByTestId('inline-editor')).toHaveCount(0);
}

async function opCount(page: Page): Promise<number> {
  return page.evaluate(() => window.__pdfEditorTest?.ops().length ?? -1);
}

interface Downloaded {
  name: string;
  bytes: Uint8Array;
}

/** Waits for the export dialog, optionally sets the name, downloads and saves the file. */
async function saveFromDialog(page: Page, fileName?: string): Promise<Downloaded> {
  const dialog = page.getByTestId('export-dialog');
  await expect(dialog).toBeVisible();
  if (fileName !== undefined) await page.getByTestId('export-file-name').fill(fileName);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('export-download').click(),
  ]);
  await expect(dialog).toHaveCount(0);
  const name = download.suggestedFilename();
  const path = test.info().outputPath(`downloads/${name}`);
  await download.saveAs(path);
  return { name, bytes: new Uint8Array(readFileSync(path)) };
}

/** Page texts of a PDF according to the project engine (pdf-lib based). */
async function engineTexts(bytes: Uint8Array): Promise<string[]> {
  const doc = await openBytes(bytes);
  try {
    return (await extractAllPages(doc)).map((p) => p.runs.map((r) => r.text).join(' '));
  } finally {
    doc.dispose();
  }
}

/** Page texts of a PDF according to PDF.js. */
async function pdfjsTexts(bytes: Uint8Array): Promise<string[]> {
  return (await pdfjsExtract(bytes)).map((p) => p.items.map((i) => i.str).join(' '));
}

test('Download PDF button: the edited file is verified by the engine, PDF.js and a raw scan', async ({
  page,
}) => {
  await upload(page, 'simple.pdf');
  const layer = await overlay(page);
  await expect(page.getByTestId('edit-status')).toHaveAttribute('data-state', 'none');
  await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);

  await commitEdit(page, layer, 100, 683, 'Exported replacement line');
  await expect(page.getByTestId('dirty-indicator')).toBeVisible();
  await expect(page.getByTestId('edit-status')).toHaveAttribute('data-state', 'unsaved');
  await expect(page.getByTestId('edit-status')).toContainText('1 unsaved edit');
  // The thumbnail of the edited page renders from the engine preview too.
  await expect(page.locator('[data-testid="thumbnail"][data-page-index="0"]')).toHaveAttribute(
    'data-preview',
    'edited',
  );

  await page.getByTestId('download').click();
  await expect(page.getByTestId('export-file-name')).toHaveValue('simple-edited.pdf');
  const file = await saveFromDialog(page);
  expect(file.name).toBe('simple-edited.pdf');

  const original = new Uint8Array(readFileSync(join(FIXTURES, 'simple.pdf')));
  const [engineText = ''] = await engineTexts(file.bytes);
  const [pdfjsText = ''] = await pdfjsTexts(file.bytes);
  for (const text of [engineText, pdfjsText]) {
    expect(text).toContain('Exported replacement line');
    expect(text).not.toContain('quick brown fox');
    // Untouched text is preserved.
    expect(text).toContain('Simple Document');
    expect(text).toContain('Pack my box with five dozen liquor jugs.');
    expect(text).toContain('Footer note');
  }
  // Not merely hidden: the old string is in no decoded stream of the new file.
  expect(countInFile(original, textBytes('quick brown fox'))).toBeGreaterThan(0);
  expect(countInFile(file.bytes, textBytes('quick brown fox'))).toBe(0);
  expect((await pdfjsExtract(file.bytes)).length).toBe(1);

  await expect(page.getByTestId('toast')).toContainText('Saved simple-edited.pdf');
  await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);
  await expect(page.getByTestId('edit-status')).toHaveAttribute('data-state', 'saved');
  // A further edit makes the document dirty again.
  await commitEdit(page, layer, 100, 669, 'Another change');
  await expect(page.getByTestId('dirty-indicator')).toBeVisible();
});

test('Ctrl+S (even inside the open editor) exports edits on several pages under a custom name', async ({
  page,
}) => {
  await upload(page, 'multipage.pdf');
  const first = await overlay(page, 0);
  await commitEdit(page, first, 100, 683, 'First page changed');

  await page.getByRole('button', { name: 'Go to page 3' }).click();
  const third = await overlay(page, 2);
  await third.scrollIntoViewIfNeeded();
  const input = await editAt(page, third, 100, 683, 'Third page changed');
  // Ctrl+S commits the open editor and starts the export.
  await input.press('Control+s');
  await expect(page.getByTestId('inline-editor')).toHaveCount(0);
  expect(await opCount(page)).toBe(2);
  await expect(page.getByTestId('export-file-name')).toHaveValue('multipage-edited.pdf');
  const file = await saveFromDialog(page, 'Bericht – final/version');
  expect(file.name).toBe('Bericht – final_version.pdf');

  const engine = await engineTexts(file.bytes);
  const pdfjs = await pdfjsTexts(file.bytes);
  for (const pages of [engine, pdfjs]) {
    expect(pages).toHaveLength(3);
    expect(pages[0]).toContain('First page changed');
    expect(pages[0]).not.toContain('Section 1 first line');
    expect(pages[0]).toContain('Section 1 second line');
    expect(pages[1]).toContain('Section 2 first line');
    expect(pages[1]).toContain('Page 2 of 3');
    expect(pages[2]).toContain('Third page changed');
    expect(pages[2]).not.toContain('Section 3 first line');
  }
  expect(countInFile(file.bytes, textBytes('Section 1 first line'))).toBe(0);
  expect(countInFile(file.bytes, textBytes('Section 3 first line'))).toBe(0);
  expect(countInFile(file.bytes, textBytes('Section 2 first line'))).toBeGreaterThan(0);
  await expect(page.getByTestId('dirty-indicator')).toHaveCount(0);
});

test('without edits the download is byte-identical to the original file', async ({ page }) => {
  await upload(page, 'simple.pdf');
  await overlay(page);
  await page.keyboard.press('Control+s');
  await expect(page.getByTestId('export-dialog')).toContainText('original file is saved unchanged');
  const file = await saveFromDialog(page);
  expect(file.name).toBe('simple-edited.pdf');
  const original = new Uint8Array(readFileSync(join(FIXTURES, 'simple.pdf')));
  expect(Buffer.from(file.bytes).equals(Buffer.from(original))).toBe(true);
});

test('a signed PDF asks for confirmation before exporting', async ({ page }) => {
  await upload(page, 'signed.pdf');
  const layer = await overlay(page);
  await commitEdit(page, layer, 100, 703, 'Changed agreement text');

  await page.getByTestId('download').click();
  const warning = page.getByTestId('signed-export-dialog');
  await expect(warning).toBeVisible();
  await expect(warning).toContainText('signatures');
  await page.getByTestId('signed-cancel').click();
  await expect(warning).toHaveCount(0);
  await expect(page.getByTestId('export-dialog')).toHaveCount(0);
  await expect(page.getByTestId('dirty-indicator')).toBeVisible();

  await page.getByTestId('download').click();
  await page.getByTestId('signed-confirm').click();
  const file = await saveFromDialog(page);
  expect(file.name).toBe('signed-edited.pdf');
  const [text = ''] = await pdfjsTexts(file.bytes);
  expect(text).toContain('Changed agreement text');
  expect(text).not.toContain('Signed agreement text');
});

test('an edit the engine rejects blocks the export with its reason and is selected', async ({
  page,
}) => {
  await upload(page, 'simple.pdf');
  await overlay(page);
  // The inline editor refuses text no font can draw, so inject such an op directly.
  await page.evaluate(() =>
    window.__pdfEditorTest?.commitOps([
      {
        kind: 'add',
        id: 'op-bad',
        pageIndex: 0,
        text: 'Unsupported 漢字',
        style: {
          family: 'sans',
          bold: false,
          italic: false,
          size: 12,
          color: { r: 0, g: 0, b: 0 },
        },
        origin: { x: 100, y: 400 },
      },
    ]),
  );
  await expect.poll(() => opCount(page)).toBe(1);

  let downloads = 0;
  page.on('download', () => downloads++);
  await page.getByTestId('download').click();
  const dialog = page.getByTestId('export-error-dialog');
  await expect(dialog).toBeVisible();
  const problem = dialog.getByTestId('export-problem');
  await expect(problem).toHaveCount(1);
  await expect(problem).toHaveAttribute('data-op-id', 'op-bad');
  await expect(problem).toContainText('Added text “Unsupported 漢字” (page 1)');
  await expect(problem).toContainText('漢');
  await page.getByTestId('export-error-close').click();
  await expect(dialog).toHaveCount(0);
  // The offending element is selected so it can be fixed or deleted.
  await expect(page.getByTestId('selection-status')).toHaveAttribute('data-state', 'selected');
  await expect(page.getByTestId('selection-status')).toContainText('Added text');
  expect(downloads).toBe(0);
  await expect(page.getByTestId('dirty-indicator')).toBeVisible();
});

test('Preview export renders the exported file read-only; cancelling downloads nothing', async ({
  page,
}) => {
  await upload(page, 'simple.pdf');
  const layer = await overlay(page);
  await commitEdit(page, layer, 100, 683, 'Previewed line');
  let downloads = 0;
  page.on('download', () => downloads++);

  await page.getByTestId('download').click();
  await page.getByTestId('export-preview-toggle').click();
  const preview = page.getByTestId('export-preview');
  await expect(preview).toHaveAttribute('data-page-count', '1');
  await expect(preview.getByTestId('export-preview-page')).toHaveAttribute('data-rendered', 'true');
  await expect(preview.locator('canvas')).toHaveCount(1);
  await page.getByTestId('export-cancel').click();
  await expect(page.getByTestId('export-dialog')).toHaveCount(0);
  expect(downloads).toBe(0);
  await expect(page.getByTestId('dirty-indicator')).toBeVisible();

  // Preview, then download from the same dialog.
  await page.getByTestId('download').click();
  await page.getByTestId('export-preview-toggle').click();
  await expect(page.getByTestId('export-preview-page')).toHaveAttribute('data-rendered', 'true');
  const file = await saveFromDialog(page);
  const [text = ''] = await pdfjsTexts(file.bytes);
  expect(text).toContain('Previewed line');
});

test('keyboard shortcuts: Ctrl+O, undo / redo, zoom keys; Ctrl+Z in the editor stays in the text', async ({
  page,
}) => {
  const chooser = page.waitForEvent('filechooser');
  await page.locator('body').press('Control+o');
  await (await chooser).setFiles(join(FIXTURES, 'simple.pdf'));
  await expect(page.getByTestId('file-name')).toHaveText('simple.pdf');
  const layer = await overlay(page);

  await commitEdit(page, layer, 100, 683, 'Shortcut edit');
  await expect.poll(() => opCount(page)).toBe(1);
  await page.keyboard.press('Control+z');
  await expect.poll(() => opCount(page)).toBe(0);
  await page.keyboard.press('Control+y');
  await expect.poll(() => opCount(page)).toBe(1);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+Shift+Z');
  await expect.poll(() => opCount(page)).toBe(1);

  const zoom = page.getByTestId('zoom-level');
  await page.keyboard.press('Control+=');
  await expect(zoom).toHaveText('110%');
  await page.keyboard.press('Control+Shift+Equal'); // Ctrl++
  await expect(zoom).toHaveText('125%');
  await page.keyboard.press('Control+-');
  await expect(zoom).toHaveText('110%');
  await page.keyboard.press('Control+0');
  await expect(zoom).toHaveText('100%');

  // Inside the inline editor Ctrl+Z is the text field's own undo, not the edit history.
  const input = await editAt(page, layer, 100, 669, 'Typed');
  await input.pressSequentially(' more');
  await input.press('Control+z');
  await expect(page.getByTestId('inline-editor')).toHaveCount(1);
  await expect(input).toBeFocused();
  await expect(input).not.toHaveValue('Typed more');
  expect(await opCount(page)).toBe(1);
  await input.press('Escape');
  await expect(page.getByTestId('inline-editor')).toHaveCount(0);
  expect(await opCount(page)).toBe(1);
});

test('the thumbnail sidebar collapses and expands', async ({ page }) => {
  await upload(page, 'multipage.pdf');
  await expect(page.getByTestId('thumbnail')).toHaveCount(3);
  await expect(
    page.locator('[data-testid="thumbnail"][data-page-index="0"][aria-current="page"]'),
  ).toBeVisible();
  const toggle = page.getByTestId('sidebar-toggle');
  await expect(toggle).toHaveAccessibleName('Hide thumbnails');
  await toggle.click();
  await expect(page.getByTestId('thumbnails')).toHaveCount(0);
  await expect(toggle).toHaveAccessibleName('Show thumbnails');
  await toggle.click();
  await expect(page.getByTestId('thumbnail')).toHaveCount(3);
});

/** Decodes a PNG/JPEG with @napi-rs/canvas and returns its size and RGBA pixels. */
async function decodeImage(bytes: Uint8Array) {
  const image = await loadImage(Buffer.from(bytes));
  const canvas = createCanvas(image.width, image.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0);
  return {
    width: image.width,
    height: image.height,
    data: ctx.getImageData(0, 0, image.width, image.height).data,
  };
}

/** Number of pixels that differ between two same-size images in rows [from, to). */
function differingPixels(
  a: { width: number; data: Uint8ClampedArray },
  b: { data: Uint8ClampedArray },
  from: number,
  to: number,
): number {
  let count = 0;
  for (let i = from * a.width * 4; i < to * a.width * 4; i += 4) {
    if (
      a.data[i] !== b.data[i] ||
      a.data[i + 1] !== b.data[i + 1] ||
      a.data[i + 2] !== b.data[i + 2]
    ) {
      count += 1;
    }
  }
  return count;
}

async function chooseImageFormat(
  page: Page,
  format: 'png' | 'jpeg',
  pages: 'current' | 'all',
  dpi: number,
) {
  await expect(page.getByTestId('export-dialog')).toBeVisible();
  await page.getByTestId(`export-format-${format}`).click();
  await page.getByTestId('export-image-pages').selectOption(pages);
  await page.getByTestId('export-image-dpi').selectOption(String(dpi));
}

test('Download as PNG: the image of the current page shows the edit and nothing else changes', async ({
  page,
}) => {
  await upload(page, 'simple.pdf');
  const layer = await overlay(page);

  // Before editing: the page as a PNG at 72 dpi (one pixel per PDF point).
  await page.getByTestId('download').click();
  await chooseImageFormat(page, 'png', 'current', 72);
  await expect(page.getByTestId('export-file-name')).toHaveValue('simple-edited.png');
  await expect(page.getByTestId('export-download')).toHaveText('Download PNG');
  const before = await saveFromDialog(page);
  expect(before.name).toBe('simple-edited.png');
  await expect(page.getByTestId('toast')).toContainText('Saved simple-edited.png');

  await commitEdit(page, layer, 100, 683, 'Exported replacement line');
  await page.getByTestId('download').click();
  await chooseImageFormat(page, 'png', 'current', 72);
  const after = await saveFromDialog(page, 'edited page');
  expect(after.name).toBe('edited page.png');
  // An image is not an editable PDF: the edit stays unsaved.
  await expect(page.getByTestId('dirty-indicator')).toBeVisible();

  for (const file of [before, after]) {
    expect(Array.from(file.bytes.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  }
  const a = await decodeImage(before.bytes);
  const b = await decodeImage(after.bytes);
  expect([a.width, a.height]).toEqual([612, 792]);
  expect([b.width, b.height]).toEqual([612, 792]);
  // The edited line (baseline at y = 683 pt, row 792 - 683 = 109) changed ...
  expect(differingPixels(a, b, 95, 115)).toBeGreaterThan(100);
  // ... and the rest of the page is pixel-identical (same renderer, same bytes there).
  expect(differingPixels(a, b, 0, 90)).toBe(0);
  expect(differingPixels(a, b, 125, 792)).toBe(0);
  // The page is not blank.
  expect(
    differingPixels(a, { data: new Uint8ClampedArray(a.data.length).fill(255) }, 0, 792),
  ).toBeGreaterThan(1000);
});

test('Download as JPEG, all pages: a ZIP with one image per page at the chosen resolution', async ({
  page,
}) => {
  await upload(page, 'multipage.pdf');
  await overlay(page, 0);
  await page.getByTestId('download').click();
  await chooseImageFormat(page, 'jpeg', 'all', 150);
  await expect(page.getByTestId('export-file-name')).toHaveValue('multipage-edited.zip');
  await expect(page.getByTestId('export-image-note')).toContainText(
    'ZIP file with one JPEG image per page',
  );
  const file = await saveFromDialog(page);
  expect(file.name).toBe('multipage-edited.zip');
  await expect(page.getByTestId('toast')).toContainText('Saved multipage-edited.zip (3 pages)');

  const entries = readStoredZip(file.bytes);
  expect(entries.map((e) => e.name)).toEqual([
    'multipage-edited-page-1.jpg',
    'multipage-edited-page-2.jpg',
    'multipage-edited-page-3.jpg',
  ]);
  for (const entry of entries) {
    expect(Array.from(entry.data.subarray(0, 3))).toEqual([0xff, 0xd8, 0xff]);
    const image = await decodeImage(entry.data);
    // 612 x 792 pt at 150 dpi.
    expect([image.width, image.height]).toEqual([1275, 1650]);
  }

  // Switching back to PDF restores the .pdf name and the PDF download.
  await page.getByTestId('download').click();
  await chooseImageFormat(page, 'png', 'all', 72);
  await page.getByTestId('export-format-pdf').click();
  await expect(page.getByTestId('export-file-name')).toHaveValue('multipage-edited.pdf');
  await expect(page.getByTestId('export-image-pages')).toHaveCount(0);
  const pdf = await saveFromDialog(page);
  expect(pdf.name).toBe('multipage-edited.pdf');
  expect(Array.from(pdf.bytes)).toEqual(Array.from(readFileSync(join(FIXTURES, 'multipage.pdf'))));
});
