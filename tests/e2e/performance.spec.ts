/**
 * Performance smoke tests and resource limits. The large document is generated on the fly
 * (scripts/fixtures/build-fixtures.ts `buildLargeDocument`: 100 pages, text and an
 * incompressible image on each page, about 42 MB) into test-results/, never committed.
 * Measured times are attached to the test results and printed; the assertions use
 * generous upper bounds so the suite stays stable on slower machines.
 */
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { buildLargeDocument, buildPageCountDocument } from '../../scripts/fixtures/build-fixtures';
import { pdfjsExtract } from '../helpers/pdfjs-node';
import { watchCsp } from './csp-guard';

const ORIGIN = 'http://127.0.0.1:4173';
const GENERATED = join(import.meta.dirname, '..', '..', 'test-results', 'generated-perf');
/** Zoom 100% = PDF.js scale 96/72. */
const S = 96 / 72;
const MB = 1024 * 1024;

let offOrigin: string[] = [];
let pageErrors: string[] = [];
let cspViolations: () => Promise<string[]> = async () => [];
let largePath = '';
let largeSize = 0;

test.beforeAll(async () => {
  mkdirSync(GENERATED, { recursive: true });
  largePath = join(GENERATED, `large-100-pages-w${process.env['TEST_WORKER_INDEX'] ?? '0'}.pdf`);
  const bytes = await buildLargeDocument();
  writeFileSync(largePath, bytes);
  largeSize = bytes.length;
});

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

/** Records a measurement on the test result and prints it. */
function report(name: string, ms: number) {
  test.info().annotations.push({ type: 'perf', description: `${name}: ${Math.round(ms)} ms` });
  console.log(`[perf] ${name}: ${Math.round(ms)} ms`);
}

/** Records a non-time observation on the test result and prints it. */
function note(text: string) {
  test.info().annotations.push({ type: 'perf', description: text });
  console.log(`[perf] ${text}`);
}

function renderedPage(page: Page, index: number) {
  return page.locator(`[data-testid="page"][data-page-index="${index}"][data-rendered="true"]`);
}

/** Main-view and thumbnail canvases that still hold a backing store. */
async function liveCanvases(page: Page): Promise<{ pages: number; thumbnails: number }> {
  return page.evaluate(() => {
    const count = (selector: string) =>
      Array.from(document.querySelectorAll<HTMLCanvasElement>(selector)).filter(
        (c) => c.width > 0 && c.height > 0,
      ).length;
    return {
      pages: count('[data-testid="page"] canvas'),
      thumbnails: count('[data-testid="thumbnail"] canvas'),
    };
  });
}

async function openLarge(page: Page) {
  const started = Date.now();
  await page.getByTestId('file-input').setInputFiles(largePath);
  await expect(page.getByTestId('page')).toHaveCount(100, { timeout: 30_000 });
  const shown = Date.now();
  await expect(renderedPage(page, 0)).toBeVisible({ timeout: 30_000 });
  const firstRender = Date.now();
  const overlay = page.locator('[data-testid="text-overlay"][data-page-index="0"]');
  await expect(overlay).not.toHaveAttribute('data-unit-count', '0', { timeout: 30_000 });
  const engineReady = Date.now();
  return {
    shown: shown - started,
    firstRender: firstRender - started,
    engineReady: engineReady - started,
  };
}

async function goToPage(page: Page, pageNumber: number) {
  await page.getByTestId('page-input').fill(String(pageNumber));
  await page.getByTestId('page-input').press('Enter');
  await expect(page.getByTestId('page-input')).toHaveValue(String(pageNumber));
}

test('a 100-page, ~42 MB document opens quickly and keeps a bounded number of canvases', async ({
  page,
}) => {
  test.setTimeout(120_000);
  expect(largeSize).toBeGreaterThan(40 * MB);
  expect(largeSize).toBeLessThan(50 * MB);
  expect(statSync(largePath).size).toBe(largeSize);

  const open = await openLarge(page);
  report('open: 100 page placeholders shown', open.shown);
  report('open: first page rendered', open.firstRender);
  report('open: engine text model of page 1 ready', open.engineReady);
  expect(open.firstRender).toBeLessThan(15_000);
  expect(open.engineReady).toBeLessThan(20_000);

  // Only pages near the viewport are rendered.
  const initial = await liveCanvases(page);
  expect(initial.pages).toBeGreaterThan(0);
  expect(initial.pages).toBeLessThanOrEqual(6);

  // Scroll through the whole document; the number of live canvases stays bounded.
  const viewer = page.getByTestId('viewer');
  const { scrollHeight, clientHeight } = await viewer.evaluate((el) => ({
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
  }));
  let maxPages = 0;
  let maxThumbnails = 0;
  for (let top = 0; top <= scrollHeight; top += clientHeight * 2) {
    await viewer.evaluate((el, y) => el.scrollTo({ top: y }), top);
    await page.waitForTimeout(60);
    const live = await liveCanvases(page);
    maxPages = Math.max(maxPages, live.pages);
    maxThumbnails = Math.max(maxThumbnails, live.thumbnails);
  }
  await expect(page.getByTestId('page-input')).toHaveValue('100');
  const jumped = Date.now();
  await expect(renderedPage(page, 99)).toBeVisible({ timeout: 15_000 });
  report('scroll to the end: last page rendered', Date.now() - jumped);
  const end = await liveCanvases(page);
  note(`max live page canvases while scrolling: ${maxPages} of 100`);
  note(`max live thumbnail canvases while scrolling: ${maxThumbnails} of 100`);
  // Pages within three viewport heights keep their canvas; everything else is released.
  expect(maxPages).toBeLessThanOrEqual(12);
  expect(maxThumbnails).toBeLessThanOrEqual(40);
  expect(end.pages).toBeLessThanOrEqual(12);
  // The first page, far away now, released its canvas.
  await expect(page.locator('[data-testid="page"][data-page-index="0"]')).toHaveAttribute(
    'data-rendered',
    'false',
  );
  expect(await page.locator('[data-testid="page"][data-page-index="0"] canvas').count()).toBe(0);

  // Jumping back renders the first page again.
  await goToPage(page, 1);
  await expect(renderedPage(page, 0)).toBeVisible({ timeout: 15_000 });
});

test('editing a page of the large document and exporting it', async ({ page }) => {
  test.setTimeout(180_000);
  await openLarge(page);
  await goToPage(page, 50);
  const target = page.locator('[data-testid="page"][data-page-index="49"]');
  await expect(renderedPage(page, 49)).toBeInViewport({ timeout: 15_000 });
  const layer = page.locator('[data-testid="text-overlay"][data-page-index="49"]');
  await expect(layer).not.toHaveAttribute('data-unit-count', '0', { timeout: 15_000 });

  const box = await layer.boundingBox();
  if (!box) throw new Error('overlay not laid out');
  await page.mouse.dblclick(box.x + 120 * S, box.y + (792 - 726) * S);
  const input = page.getByTestId('inline-editor-input');
  await expect(input).toBeFocused();
  await input.fill('Edited heading of page 50');
  const committed = Date.now();
  await input.press('Control+Enter');
  await expect(page.getByTestId('inline-editor')).toHaveCount(0);
  await expect(target).toHaveAttribute('data-preview', 'edited', { timeout: 60_000 });
  await expect(renderedPage(page, 49)).toBeVisible({ timeout: 30_000 });
  const previewMs = Date.now() - committed;
  report('edit preview (apply + reopen + render page 50)', previewMs);
  expect(previewMs).toBeLessThan(30_000);

  const exportStarted = Date.now();
  await page.getByTestId('download').click();
  const dialog = page.getByTestId('export-dialog');
  await expect(dialog).toBeVisible({ timeout: 60_000 });
  const exportMs = Date.now() - exportStarted;
  report('export (validate + apply + page-count check)', exportMs);
  expect(exportMs).toBeLessThan(30_000);

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('export-download').click(),
  ]);
  const path = test.info().outputPath('downloads/large-edited.pdf');
  await download.saveAs(path);
  const bytes = new Uint8Array(readFileSync(path));
  expect(bytes.length).toBeGreaterThan(40 * MB);

  const reopened = await PDFDocument.load(bytes, { updateMetadata: false });
  expect(reopened.getPageCount()).toBe(100);
  const pages = await pdfjsExtract(bytes);
  const text = (i: number) => (pages[i]?.items ?? []).map((item) => item.str).join(' ');
  expect(text(49)).toContain('Edited heading of page 50');
  expect(text(49)).not.toContain('Large document page 50');
  expect(text(49)).toContain('Footer of page 50');
  expect(text(0)).toContain('Large document page 1');
  expect(text(99)).toContain('Large document page 100');
});

test('a file over 50 MB is rejected before it is read', async ({ page }) => {
  const path = join(GENERATED, 'too-large-51mb.pdf');
  // A PDF header followed by padding: the size check runs before the content is parsed.
  const bytes = new Uint8Array(51 * MB);
  bytes.set(new TextEncoder().encode('%PDF-1.7\n'));
  writeFileSync(path, bytes);
  await page.getByTestId('file-input').setInputFiles(path);
  const error = page.getByTestId('document-error');
  await expect(error).toContainText('too-large-51mb.pdf');
  await expect(error).toContainText('51.0 MB');
  await expect(error).toContainText('The maximum file size is 50.0 MB');
  await expect(page.getByTestId('page')).toHaveCount(0);
});

test('a document with more than 100 pages is rejected; exactly 100 pages open', async ({
  page,
}) => {
  const tooMany = join(GENERATED, 'pages-101.pdf');
  writeFileSync(tooMany, await buildPageCountDocument(101));
  await page.getByTestId('file-input').setInputFiles(tooMany);
  const error = page.getByTestId('document-error');
  await expect(error).toContainText('This PDF has 101 pages. The maximum is 100 pages.');
  await expect(page.getByTestId('page')).toHaveCount(0);

  const limit = join(GENERATED, 'pages-100.pdf');
  writeFileSync(limit, await buildPageCountDocument(100));
  await page.getByTestId('file-input').setInputFiles(limit);
  await expect(page.getByTestId('page')).toHaveCount(100);
  await expect(renderedPage(page, 0)).toBeVisible();
});

test('closing or replacing documents terminates their workers', async ({ page }) => {
  const live = () => page.workers().length;
  const fixtures = join(import.meta.dirname, '..', 'fixtures');

  await page.getByTestId('file-input').setInputFiles(join(fixtures, 'simple.pdf'));
  const layer = page.locator('[data-testid="text-overlay"][data-page-index="0"]');
  await expect(layer).not.toHaveAttribute('data-unit-count', '0');
  // One PDF.js worker for the view and one engine worker.
  await expect.poll(live).toBe(2);

  // An edit opens a preview document (its own PDF.js worker, kept while it is shown).
  const box = await layer.boundingBox();
  if (!box) throw new Error('overlay not laid out');
  await page.mouse.dblclick(box.x + 100 * S, box.y + (792 - 683) * S);
  await page.getByTestId('inline-editor-input').fill('Worker accounting');
  await page.getByTestId('inline-editor-input').press('Control+Enter');
  await expect(page.locator('[data-testid="page"]').first()).toHaveAttribute(
    'data-preview',
    'edited',
  );
  expect(live()).toBeGreaterThanOrEqual(3);

  // Replacing the document (discarding the edit) releases everything of the old one.
  await page.getByTestId('file-input').setInputFiles(join(fixtures, 'multipage.pdf'));
  await expect(page.getByTestId('unsaved-changes-dialog')).toBeVisible();
  await page.getByTestId('unsaved-discard').click();
  await expect(page.getByTestId('file-name')).toHaveText('multipage.pdf');
  await expect(renderedPage(page, 0)).toBeVisible();
  await expect.poll(live).toBe(2);

  // Closing the document terminates both workers.
  await page.getByRole('button', { name: 'Close document' }).click();
  await expect(page.getByTestId('drop-zone')).toBeVisible();
  await expect.poll(live).toBe(0);
});
