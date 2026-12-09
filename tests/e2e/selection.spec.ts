import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { watchCsp } from './csp-guard';

const FIXTURES = join(import.meta.dirname, '..', 'fixtures');
const ORIGIN = 'http://127.0.0.1:4173';
const PDF_TO_CSS = 96 / 72;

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
  await page.goto('/');
});

test.afterEach(async () => {
  expect(offOrigin, 'requests that left the app origin').toEqual([]);
  expect(pageErrors, 'page errors').toEqual([]);
  expect(await cspViolations(), 'CSP violations').toEqual([]);
});

interface PdfRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Independent re-statement of the PDF.js viewport transform for the fixture pages used
 * here: maps a PDF user-space rect to a page-relative CSS rect.
 */
type PageGeometry = (r: PdfRect, s: number) => PdfRect;

/** simple.pdf / type3.pdf / form-xobject.pdf: 612 x 792, no rotation. */
const UPRIGHT_LETTER: PageGeometry = (r, s) => ({
  x: r.x * s,
  y: (792 - (r.y + r.height)) * s,
  width: r.width * s,
  height: r.height * s,
});

/** rotated.pdf page 1: /Rotate 90, CropBox [50 40 562 752]: x' = s(y - 40), y' = s(x - 50). */
const ROTATED_90: PageGeometry = (r, s) => ({
  x: (r.y - 40) * s,
  y: (r.x - 50) * s,
  width: r.height * s,
  height: r.width * s,
});

/** Engine bboxes of fixture units (PDF user space), from the engine's text model. */
const SIMPLE_LINE_2: PdfRect = { x: 72, y: 677.516, width: 240.768, height: 11.1 };
const ROTATED_BODY: PdfRect = { x: 72, y: 667.516, width: 147.432, height: 11.1 };

async function upload(page: Page, name: string) {
  await page.getByTestId('file-input').setInputFiles(join(FIXTURES, name));
}

function overlay(page: Page, index = 0): Locator {
  return page.locator(`[data-testid="text-overlay"][data-page-index="${index}"]`);
}

/** Waits until the engine's text model of a page has been loaded into its overlay. */
async function overlayWithUnits(page: Page, index = 0): Promise<Locator> {
  const layer = overlay(page, index);
  await expect(layer).toBeVisible();
  await expect(layer).not.toHaveAttribute('data-unit-count', '0');
  return layer;
}

async function zoomScale(page: Page): Promise<number> {
  const text = (await page.getByTestId('zoom-level').textContent()) ?? '100%';
  return (Number.parseInt(text, 10) / 100) * PDF_TO_CSS;
}

/** Client coordinates of the centre of a PDF rect. */
async function clientCenter(page: Page, layer: Locator, geometry: PageGeometry, r: PdfRect) {
  const box = await layer.boundingBox();
  if (!box) throw new Error('overlay not laid out');
  const css = geometry(r, await zoomScale(page));
  return { x: box.x + css.x + css.width / 2, y: box.y + css.y + css.height / 2 };
}

function parseBbox(value: string | null): PdfRect {
  const [x, y, width, height] = (value ?? '').split(',').map(Number);
  return { x: x ?? NaN, y: y ?? NaN, width: width ?? NaN, height: height ?? NaN };
}

/** The selection box's DOM rect matches its PDF bbox through the viewport (within 1 px). */
async function expectAligned(page: Page, layer: Locator, geometry: PageGeometry) {
  const selection = page.getByTestId('selection-box');
  const bbox = parseBbox(await selection.getAttribute('data-pdf-bbox'));
  const expected = geometry(bbox, await zoomScale(page));
  await expect
    .poll(async () => {
      const layerBox = await layer.boundingBox();
      const box = await selection.boundingBox();
      if (!layerBox || !box) return Infinity;
      return Math.max(
        Math.abs(box.x - layerBox.x - expected.x),
        Math.abs(box.y - layerBox.y - expected.y),
        Math.abs(box.width - expected.width),
        Math.abs(box.height - expected.height),
      );
    })
    .toBeLessThanOrEqual(1);
}

test('hover highlights a line, click selects it and the box aligns at every zoom', async ({
  page,
}) => {
  await upload(page, 'simple.pdf');
  const layer = await overlayWithUnits(page);
  await expect(page.getByTestId('granularity-line')).toHaveAttribute('aria-pressed', 'true');

  const target = await clientCenter(page, layer, UPRIGHT_LETTER, SIMPLE_LINE_2);
  await page.mouse.move(target.x, target.y);
  const hover = page.getByTestId('hover-box');
  await expect(hover).toHaveAttribute('data-unit-id', 'p0:c:o9:l0');
  await expect(hover).toHaveAttribute('data-editable', 'true');

  await page.mouse.click(target.x, target.y);
  const selection = page.getByTestId('selection-box');
  await expect(selection).toHaveAttribute('data-unit-id', 'p0:c:o9:l0');
  await expect(selection).toHaveAttribute('data-kind', 'line');
  await expect(page.getByTestId('hover-box')).toHaveCount(0);
  await expect(page.getByTestId('selection-status')).toHaveText('Line selected · Helvetica 12pt');
  expect(parseBbox(await selection.getAttribute('data-pdf-bbox')).x).toBeCloseTo(72, 3);
  await expectAligned(page, layer, UPRIGHT_LETTER);

  await page.getByRole('button', { name: 'Zoom in' }).click();
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect(page.getByTestId('zoom-level')).not.toHaveText('100%');
  await expectAligned(page, layer, UPRIGHT_LETTER);

  await page.getByRole('button', { name: 'Zoom out' }).click();
  await page.getByRole('button', { name: 'Zoom out' }).click();
  await page.getByRole('button', { name: 'Zoom out' }).click();
  await expect(page.getByTestId('zoom-level')).toHaveText('90%');
  await expectAligned(page, layer, UPRIGHT_LETTER);

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('selection-box')).toHaveCount(0);
  await expect(page.getByTestId('selection-status')).toHaveAttribute('data-state', 'none');
});

test('the granularity control selects a word, a line or a block', async ({ page }) => {
  await upload(page, 'simple.pdf');
  const layer = await overlayWithUnits(page);
  // Inside "quick" (the second word of the second line).
  const quick: PdfRect = { x: 100, y: 680, width: 4, height: 4 };
  const point = async () => clientCenter(page, layer, UPRIGHT_LETTER, quick);
  const selection = page.getByTestId('selection-box');

  await page.getByTestId('granularity-word').click();
  await expect(page.getByTestId('granularity-word')).toHaveAttribute('aria-pressed', 'true');
  await expect(layer).toHaveAttribute('data-granularity', 'word');
  let p = await point();
  await page.mouse.click(p.x, p.y);
  await expect(selection).toHaveAttribute('data-kind', 'word');
  const word = parseBbox(await selection.getAttribute('data-pdf-bbox'));
  expect(word.width).toBeLessThan(40);
  await expect(page.getByTestId('selection-status')).toHaveText('Word selected · Helvetica 12pt');
  await expectAligned(page, layer, UPRIGHT_LETTER);

  await page.getByTestId('granularity-line').click();
  // Changing the granularity clears the selection.
  await expect(selection).toHaveCount(0);
  p = await point();
  await page.mouse.click(p.x, p.y);
  await expect(selection).toHaveAttribute('data-unit-id', 'p0:c:o9:l0');

  await page.getByTestId('granularity-block').click();
  p = await point();
  await page.mouse.click(p.x, p.y);
  await expect(selection).toHaveAttribute('data-kind', 'block');
  await expect(selection).toHaveAttribute('data-unit-id', 'p0:c:o9:b0');
  expect(parseBbox(await selection.getAttribute('data-pdf-bbox')).height).toBeCloseTo(39.1, 1);
  await expectAligned(page, layer, UPRIGHT_LETTER);
});

test('double-click selects and records the edit intent; Escape leaves it', async ({ page }) => {
  await upload(page, 'simple.pdf');
  const layer = await overlayWithUnits(page);
  const p = await clientCenter(page, layer, UPRIGHT_LETTER, SIMPLE_LINE_2);
  await page.mouse.dblclick(p.x, p.y);
  const selection = page.getByTestId('selection-box');
  await expect(selection).toHaveAttribute('data-unit-id', 'p0:c:o9:l0');
  await expect(selection).toHaveAttribute('data-editing', 'true');
  await expect(page.getByTestId('selection-status')).toHaveAttribute('data-state', 'editing');

  // Chunk D: the first Escape closes the inline editor, the second clears the selection.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('inline-editor')).toHaveCount(0);
  await expect(selection).toHaveAttribute('data-unit-id', 'p0:c:o9:l0');
  await page.keyboard.press('Escape');
  await expect(selection).toHaveCount(0);
  await expect(page.getByTestId('selection-status')).toHaveAttribute('data-state', 'none');
});

test('selection stays aligned on a /Rotate 90 page with a CropBox offset', async ({ page }) => {
  await upload(page, 'rotated.pdf');
  await page.getByRole('button', { name: 'Hide thumbnails' }).click();
  const layer = await overlayWithUnits(page);
  const p = await clientCenter(page, layer, ROTATED_90, ROTATED_BODY);
  await page.mouse.move(p.x, p.y);
  await expect(page.getByTestId('hover-box')).toHaveAttribute('data-unit-id', 'p0:c:o8:l0');
  await page.mouse.click(p.x, p.y);
  const selection = page.getByTestId('selection-box');
  await expect(selection).toHaveAttribute('data-unit-id', 'p0:c:o8:l0');
  await expectAligned(page, layer, ROTATED_90);

  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect(page.getByTestId('zoom-level')).toHaveText('110%');
  await expectAligned(page, layer, ROTATED_90);

  // 45° text is selected as a rotated box.
  await page.getByTestId('zoom-level').click();
  await expect(page.getByTestId('zoom-level')).toHaveText('100%');
  const diagonal: PdfRect = { x: 222.59, y: 326.93, width: 0.1, height: 0.1 };
  const d = await clientCenter(page, layer, ROTATED_90, diagonal);
  await page.mouse.click(d.x, d.y);
  await expect(selection).toHaveAttribute('data-unit-id', 'p0:c:o13:l0');
  const transform = await selection.evaluate((el) => (el as HTMLElement).style.transform);
  expect(Number(/rotate\(([-\d.e]+)deg\)/.exec(transform)?.[1])).toBeCloseTo(45, 3);
});

test('Type3 text shows why it cannot be edited and is not selected', async ({ page }) => {
  await upload(page, 'type3.pdf');
  const layer = await overlayWithUnits(page);
  const p = await clientCenter(page, layer, UPRIGHT_LETTER, {
    x: 72,
    y: 700,
    width: 43.2,
    height: 16.8,
  });
  await page.mouse.move(p.x, p.y);
  await expect(page.getByTestId('hover-box')).toHaveAttribute('data-editable', 'false');
  await page.mouse.click(p.x, p.y);
  await expect(page.getByTestId('unsupported-popover')).toContainText('Type3');
  await expect(page.getByTestId('selection-box')).toHaveCount(0);
  await expect(page.getByTestId('selection-status')).toHaveAttribute('data-state', 'unsupported');
  await expect(page.getByTestId('selection-status')).toContainText('Type3 (procedural) font');

  // Double-click does not start an edit either.
  await page.mouse.dblclick(p.x, p.y);
  await expect(page.getByTestId('selection-box')).toHaveCount(0);

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('unsupported-popover')).toHaveCount(0);
});

test('Form XObject text is read-only and explains why', async ({ page }) => {
  await upload(page, 'form-xobject.pdf');
  const layer = await overlayWithUnits(page);
  const p = await clientCenter(page, layer, UPRIGHT_LETTER, {
    x: 72,
    y: 737.102,
    width: 119.07,
    height: 12.95,
  });
  await page.mouse.click(p.x, p.y);
  await expect(page.getByTestId('unsupported-popover')).toContainText('Form XObject');
  await expect(page.getByTestId('selection-box')).toHaveCount(0);
});

test('text with /ActualText or /Alt is read-only and explains why', async ({ page }) => {
  await upload(page, 'actualtext.pdf');
  const layer = await overlayWithUnits(page);
  const box = await layer.boundingBox();
  if (!box) throw new Error('overlay not laid out');
  const s = await zoomScale(page);
  // "Visible glyphs" (ActualText) at baseline y = 700, then "Alt described" at y = 670.
  for (const y of [703, 673]) {
    await page.mouse.click(box.x + 90 * s, box.y + (792 - y) * s);
    await expect(page.getByTestId('unsupported-popover')).toContainText('/ActualText or /Alt');
    await expect(page.getByTestId('selection-box')).toHaveCount(0);
    await page.keyboard.press('Escape');
  }
  // Ordinary tagged text on the same page stays editable.
  await page.mouse.click(box.x + 90 * s, box.y + (792 - 643) * s);
  await expect(page.getByTestId('selection-box')).toHaveAttribute('data-editable', 'true');
});

test('a font without a Unicode mapping is read-only and explains why', async ({ page }) => {
  await upload(page, 'identity-h-no-tounicode.pdf');
  const layer = await overlayWithUnits(page);
  const box = await layer.boundingBox();
  if (!box) throw new Error('overlay not laid out');
  const s = await zoomScale(page);
  await page.mouse.click(box.x + 100 * s, box.y + (792 - 704) * s);
  await expect(page.getByTestId('unsupported-popover')).toContainText('no Unicode mapping');
  await expect(page.getByTestId('selection-box')).toHaveCount(0);
  await expect(page.getByTestId('selection-status')).toHaveAttribute('data-state', 'unsupported');
});

test('image-only pages have no selectable units', async ({ page }) => {
  await upload(page, 'image-only.pdf');
  await expect(page.locator('[data-testid="page"][data-image-only="true"]')).toHaveCount(1);
  await expect(page.getByText('Image-only page: no editable text')).toBeVisible();
  await expect(overlay(page)).toHaveAttribute('data-unit-count', '0');
  const box = await overlay(page).boundingBox();
  if (!box) throw new Error('overlay not laid out');
  await page.mouse.move(box.x + box.width / 2, box.y + 200);
  await page.mouse.click(box.x + box.width / 2, box.y + 200);
  await expect(page.getByTestId('hover-box')).toHaveCount(0);
  await expect(page.getByTestId('selection-box')).toHaveCount(0);
});
