import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { watchCsp } from './csp-guard';

const FIXTURES = join(import.meta.dirname, '..', 'fixtures');
const ORIGIN = 'http://127.0.0.1:4173';

/** Every request must stay on the app origin (or be blob:/data:). */
let offOrigin: string[] = [];
/** Uncaught exceptions and console errors in the page. */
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

async function upload(page: Page, name: string) {
  await page.getByTestId('file-input').setInputFiles(join(FIXTURES, name));
}

/** True when the canvas of page `index` contains at least one non-white pixel. */
async function pageCanvasHasInk(page: Page, index: number): Promise<boolean> {
  return page.evaluate((i) => {
    const canvas = document.querySelector<HTMLCanvasElement>(
      `[data-testid="page"][data-page-index="${i}"] canvas`,
    );
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || canvas.width === 0) return false;
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return data.some((value, k) => k % 4 !== 3 && value < 250);
  }, index);
}

function renderedPage(page: Page, index: number) {
  return page.locator(`[data-testid="page"][data-page-index="${index}"][data-rendered="true"]`);
}

test('shows the upload screen with the app shell', async ({ page }) => {
  await expect(page.getByRole('heading', { name: 'PDF Editor' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open PDF' })).toBeVisible();
  await expect(page.getByTestId('drop-zone')).toBeVisible();
});

test('a PDF dropped on the drop zone opens', async ({ page }) => {
  const base64 = readFileSync(join(FIXTURES, 'simple.pdf')).toString('base64');
  const dataTransfer = await page.evaluateHandle((data) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], 'dropped.pdf', { type: 'application/pdf' }));
    return transfer;
  }, base64);
  const zone = page.getByTestId('drop-zone');
  await zone.dispatchEvent('dragenter', { dataTransfer });
  await zone.dispatchEvent('dragover', { dataTransfer });
  await zone.dispatchEvent('drop', { dataTransfer });
  await expect(page.getByTestId('file-name')).toHaveText('dropped.pdf');
  await expect(renderedPage(page, 0)).toBeVisible();
  expect(await pageCanvasHasInk(page, 0)).toBe(true);
});

test('opens a multi-page PDF, renders pages and thumbnails', async ({ page }) => {
  await upload(page, 'multipage.pdf');
  await expect(page.getByTestId('file-name')).toHaveText('multipage.pdf');
  await expect(page.getByTestId('page')).toHaveCount(3);
  await expect(renderedPage(page, 0)).toBeVisible();
  expect(await pageCanvasHasInk(page, 0)).toBe(true);
  await expect(page.getByTestId('thumbnail')).toHaveCount(3);
  await expect(page.locator('[data-testid="thumbnail"] canvas').first()).toBeAttached();
  await expect(page.getByTestId('page-indicator')).toContainText('/ 3');
  await expect(page.getByTestId('page-input')).toHaveValue('1');
});

test('navigates with next/previous, thumbnails and the page input', async ({ page }) => {
  await upload(page, 'multipage.pdf');
  await expect(renderedPage(page, 0)).toBeVisible();

  await page.getByRole('button', { name: 'Next page' }).click();
  await expect(page.getByTestId('page-input')).toHaveValue('2');
  await expect(renderedPage(page, 1)).toBeInViewport();

  await page.getByRole('button', { name: 'Go to page 3' }).click();
  await expect(page.getByTestId('page-input')).toHaveValue('3');
  await expect(page.getByRole('button', { name: 'Go to page 3' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(renderedPage(page, 2)).toBeInViewport();
  expect(await pageCanvasHasInk(page, 2)).toBe(true);

  await page.getByRole('button', { name: 'Previous page' }).click();
  await expect(page.getByTestId('page-input')).toHaveValue('2');

  await page.getByTestId('page-input').fill('1');
  await page.getByTestId('page-input').press('Enter');
  await expect(page.getByTestId('page-input')).toHaveValue('1');
  await expect(page.getByRole('button', { name: 'Go to page 1' })).toHaveAttribute(
    'aria-current',
    'page',
  );
});

test('zoom in/out, reset, fit width and fit page change the page size', async ({ page }) => {
  await upload(page, 'multipage.pdf');
  const first = page.locator('[data-testid="page"][data-page-index="0"]');
  await expect(renderedPage(page, 0)).toBeVisible();
  const width = async () => (await first.boundingBox())?.width ?? 0;

  const base = await width();
  expect(base).toBeCloseTo(816, 0); // 612 pt at 100% = 816 CSS px
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect(page.getByTestId('zoom-level')).toHaveText('110%');
  expect(await width()).toBeCloseTo(base * 1.1, 0);
  await expect(renderedPage(page, 0)).toBeVisible();

  await page.getByRole('button', { name: 'Zoom out' }).click();
  await page.getByRole('button', { name: 'Zoom out' }).click();
  await expect(page.getByTestId('zoom-level')).toHaveText('90%');
  expect(await width()).toBeCloseTo(base * 0.9, 0);

  await page.getByTestId('zoom-level').click();
  await expect(page.getByTestId('zoom-level')).toHaveText('100%');

  await page.getByRole('button', { name: 'Fit width' }).click();
  const viewer = await page.getByTestId('viewer').evaluate((el) => el.clientWidth);
  await expect.poll(width).toBeCloseTo(viewer - 64, 0);

  await page.getByRole('button', { name: 'Fit page' }).click();
  const viewerHeight = await page.getByTestId('viewer').evaluate((el) => el.clientHeight);
  await expect
    .poll(async () => (await first.boundingBox())?.height ?? 0)
    .toBeLessThanOrEqual(viewerHeight);
  await expect(renderedPage(page, 0)).toBeVisible();
});

test('rotated pages use the rotated viewport size', async ({ page }) => {
  await upload(page, 'rotated.pdf');
  const first = page.locator('[data-testid="page"][data-page-index="0"]');
  await expect(renderedPage(page, 0)).toBeVisible();
  const box = await first.boundingBox();
  expect(box?.width).toBeCloseTo((712 * 96) / 72, 0);
  expect(box?.height).toBeCloseTo((512 * 96) / 72, 0);
  expect(await pageCanvasHasInk(page, 0)).toBe(true);
});

test('encrypted PDF asks for the password and opens view-only', async ({ page }) => {
  await upload(page, 'encrypted.pdf');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Password required');

  await dialog.getByLabel('Password').fill('wrong');
  await dialog.getByRole('button', { name: 'Open' }).click();
  await expect(dialog.getByText('Incorrect password. Try again.')).toBeVisible();

  await dialog.getByLabel('Password').fill('test');
  await dialog.getByRole('button', { name: 'Open' }).click();
  await expect(dialog).toBeHidden();
  await expect(renderedPage(page, 0)).toBeVisible();
  expect(await pageCanvasHasInk(page, 0)).toBe(true);
  await expect(page.getByTestId('not-editable-notice')).toContainText('View only');
  await expect(page.getByTestId('not-editable-notice')).toContainText('password protected');
});

test('cancelling the password prompt shows a clear error', async ({ page }) => {
  await upload(page, 'encrypted.pdf');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByTestId('document-error')).toContainText('password protected');
  await expect(page.getByTestId('page')).toHaveCount(0);
});

test('a file that is not a PDF shows an error', async ({ page }) => {
  await upload(page, 'not-a-pdf.pdf');
  await expect(page.getByTestId('document-error')).toContainText('is not a valid PDF document');
  await expect(page.getByTestId('page')).toHaveCount(0);
});

test('a damaged PDF shows an error', async ({ page }) => {
  await upload(page, 'corrupt.pdf');
  await expect(page.getByTestId('document-error')).toContainText('damaged');
});

test('a signed PDF shows the signature warning', async ({ page }) => {
  await upload(page, 'signed.pdf');
  await expect(renderedPage(page, 0)).toBeVisible();
  await expect(page.getByTestId('signed-warning')).toContainText('digitally signed');
});

test('image-only pages are viewable and flagged', async ({ page }) => {
  await upload(page, 'image-only.pdf');
  await expect(renderedPage(page, 0)).toBeVisible();
  await expect(page.locator('[data-testid="page"][data-image-only="true"]')).toHaveCount(1);
  await expect(page.getByText('Image-only page: no editable text')).toBeVisible();
});

test('closing the document returns to the upload screen', async ({ page }) => {
  await upload(page, 'simple.pdf');
  await expect(renderedPage(page, 0)).toBeVisible();
  await page.getByRole('button', { name: 'Close document' }).click();
  await expect(page.getByTestId('drop-zone')).toBeVisible();
  await expect(page.getByTestId('page')).toHaveCount(0);
});

test('opening another file replaces the document', async ({ page }) => {
  await upload(page, 'multipage.pdf');
  await expect(renderedPage(page, 0)).toBeVisible();
  await upload(page, 'simple.pdf');
  await expect(page.getByTestId('file-name')).toHaveText('simple.pdf');
  await expect(page.getByTestId('page')).toHaveCount(1);
  await expect(page.getByTestId('thumbnail')).toHaveCount(1);
  await expect(renderedPage(page, 0)).toBeVisible();
  expect(await pageCanvasHasInk(page, 0)).toBe(true);
});

test('a failed upload keeps the open document', async ({ page }) => {
  await upload(page, 'simple.pdf');
  await expect(renderedPage(page, 0)).toBeVisible();
  await upload(page, 'not-a-pdf.pdf');
  await expect(page.getByTestId('document-error')).toContainText('is not a valid PDF document');
  await expect(page.getByTestId('file-name')).toHaveText('simple.pdf');
  await expect(renderedPage(page, 0)).toBeVisible();
});
