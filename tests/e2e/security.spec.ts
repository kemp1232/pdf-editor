import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';
import { HEADER_CSP, META_CSP } from '../../scripts/csp-policy';
import { watchCsp } from './csp-guard';

const FIXTURES = join(import.meta.dirname, '..', 'fixtures');
const GENERATED = join(import.meta.dirname, '..', '..', 'test-results', 'generated-security');
const ORIGIN = 'http://127.0.0.1:4173';

let offOrigin: string[] = [];
let pageErrors: string[] = [];
let requests: string[] = [];
/** Same-origin responses with an error status (e.g. an asset that is not shipped). */
let failedResponses: string[] = [];
let cspViolations: () => Promise<string[]> = async () => [];

test.beforeEach(async ({ page }) => {
  offOrigin = [];
  pageErrors = [];
  requests = [];
  failedResponses = [];
  page.on('response', (response) => {
    if (response.status() >= 400) failedResponses.push(`${response.status()} ${response.url()}`);
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') pageErrors.push(message.text());
  });
  page.on('request', (request) => {
    const url = request.url();
    requests.push(url);
    if (url.startsWith('blob:') || url.startsWith('data:')) return;
    if (new URL(url).origin !== ORIGIN) offOrigin.push(url);
  });
  cspViolations = await watchCsp(page);
});

test.afterEach(async () => {
  expect(offOrigin, 'requests that left the app origin').toEqual([]);
  expect(pageErrors, 'page errors').toEqual([]);
  expect(failedResponses, 'failed responses').toEqual([]);
  expect(await cspViolations(), 'CSP violations').toEqual([]);
});

function renderedPage(page: Page, index: number) {
  return page.locator(`[data-testid="page"][data-page-index="${index}"][data-rendered="true"]`);
}

async function uploadBytes(page: Page, name: string, bytes: Uint8Array) {
  mkdirSync(GENERATED, { recursive: true });
  const path = join(GENERATED, name);
  writeFileSync(path, bytes);
  await page.getByTestId('file-input').setInputFiles(path);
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

/**
 * A page whose text uses a non-embedded CID font with a predefined CMap
 * (UniGB-UCS2-H), so PDF.js has to fetch a packed cmap and a standard font.
 */
async function predefinedCmapPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const context = doc.context;
  const cidFont = context.register(
    context.obj({
      Type: 'Font',
      Subtype: 'CIDFontType0',
      BaseFont: 'STSong-Light',
      CIDSystemInfo: {
        Registry: PDFString.of('Adobe'),
        Ordering: PDFString.of('GB1'),
        Supplement: 2,
      },
      FontDescriptor: context.register(
        context.obj({
          Type: 'FontDescriptor',
          FontName: 'STSong-Light',
          Flags: 6,
          FontBBox: [-25, -254, 1000, 880],
          ItalicAngle: 0,
          Ascent: 880,
          Descent: -120,
          CapHeight: 880,
          StemV: 93,
        }),
      ),
    }),
  );
  const font = context.register(
    context.obj({
      Type: 'Font',
      Subtype: 'Type0',
      BaseFont: 'STSong-Light',
      Encoding: 'UniGB-UCS2-H',
      DescendantFonts: [cidFont],
    }),
  );
  const page = doc.addPage([612, 792]);
  // "Hello" as UCS-2 code units.
  const content = 'BT /F1 24 Tf 72 700 Td <00480065006C006C006F> Tj ET';
  page.node.set(PDFName.of('Contents'), context.register(context.flateStream(content)));
  page.node.set(PDFName.of('Resources'), context.obj({ Font: { F1: font } }));
  return doc.save({ updateFieldAppearances: false });
}

/**
 * Active content a viewer must not act on: an /OpenAction and a page /AA with JavaScript
 * that would load an external URL, a Link annotation to an external URI over visible text,
 * a Launch action and an embedded file attachment.
 */
async function activeContentPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const context = doc.context;
  const helvetica = context.register(
    context.obj({
      Type: 'Font',
      Subtype: 'Type1',
      BaseFont: 'Helvetica',
      Encoding: 'WinAnsiEncoding',
    }),
  );
  const js = (code: string) => context.obj({ S: 'JavaScript', JS: PDFString.of(code) });
  const page = doc.addPage([612, 792]);
  page.node.set(
    PDFName.of('Contents'),
    context.register(
      context.flateStream(
        [
          'BT /F1 18 Tf 72 700 Td (Active content test) Tj ET',
          'BT /F1 14 Tf 72 600 Td (Click this external link) Tj ET',
          'BT /F1 14 Tf 72 500 Td (Launch action area) Tj ET',
        ].join('\n'),
      ),
    ),
  );
  page.node.set(PDFName.of('Resources'), context.obj({ Font: { F1: helvetica } }));
  page.node.set(
    PDFName.of('AA'),
    context.obj({ O: js("app.launchURL('https://example.invalid/page-open', true);") }),
  );
  const link = context.register(
    context.obj({
      Type: 'Annot',
      Subtype: 'Link',
      Rect: [70, 590, 330, 620],
      Border: [0, 0, 2],
      A: { S: 'URI', URI: PDFString.of('https://example.invalid/link') },
    }),
  );
  const launch = context.register(
    context.obj({
      Type: 'Annot',
      Subtype: 'Link',
      Rect: [70, 490, 330, 520],
      Border: [0, 0, 2],
      A: { S: 'Launch', F: PDFString.of('calc.exe') },
    }),
  );
  page.node.set(PDFName.of('Annots'), context.obj([link, launch]));
  doc.catalog.set(
    PDFName.of('OpenAction'),
    js("this.submitForm('https://example.invalid/submit'); app.alert('opened');"),
  );
  await doc.attach(new TextEncoder().encode('attached payload'), 'payload.txt', {
    mimeType: 'text/plain',
    creationDate: new Date(0),
    modificationDate: new Date(0),
  });
  return doc.save({ updateFieldAppearances: false });
}

test('the production build ships the CSP as a meta tag and the preview sends it as a header', async ({
  page,
}) => {
  const response = await page.goto('/');
  expect(response?.headers()['content-security-policy']).toBe(HEADER_CSP);
  const meta = page.locator('meta[http-equiv="Content-Security-Policy"]');
  await expect(meta).toHaveAttribute('content', META_CSP);
  // The policy is the first element of <head>, before any script or stylesheet.
  expect(
    await page.evaluate(() => document.head.firstElementChild?.getAttribute('http-equiv')),
  ).toBe('Content-Security-Policy');
  expect(META_CSP).not.toMatch(/'unsafe-eval'/);
  expect(META_CSP).not.toContain('frame-ancestors');
  expect(HEADER_CSP).toContain("frame-ancestors 'none'");
});

test('the policy refuses inline scripts and string evaluation (and the violation guard sees it)', async ({
  browser,
}) => {
  // A separate page, so the expected violations do not fail the shared afterEach check.
  const context = await browser.newContext();
  const probe = await context.newPage();
  const violations = await watchCsp(probe);
  await probe.goto(`${ORIGIN}/`);
  const result = await probe.evaluate(() => {
    const flags = window as unknown as Record<string, unknown>;
    const script = document.createElement('script');
    script.textContent = 'window.__inlineRan = true;';
    document.body.appendChild(script);
    // A string passed to setTimeout is compiled like eval, so the CSP must refuse it.
    (setTimeout as unknown as (code: string, delay: number) => number)(
      'window.__stringTimerRan = true;',
      0,
    );
    return new Promise<{ inline: boolean; stringTimer: boolean }>((resolve) =>
      setTimeout(
        () =>
          resolve({
            inline: flags['__inlineRan'] === true,
            stringTimer: flags['__stringTimerRan'] === true,
          }),
        100,
      ),
    );
  });
  expect(result.inline).toBe(false);
  expect(result.stringTimer).toBe(false);
  await expect
    .poll(async () => (await violations()).join('\n'))
    .toMatch(/script-src-elem blocked inline/);
  await expect
    .poll(async () => (await violations()).join('\n'))
    .toMatch(/Evaluating a string as JavaScript/);
  await context.close();
});

test('PDF.js (worker, wasm, ICC profile, cmaps, fonts) and the engine worker run under the CSP', async ({
  page,
}) => {
  await page.goto('/?e2e');

  // DeviceCMYK colours: PDF.js converts them with the qcms wasm and a bundled ICC profile.
  await page.getByTestId('file-input').setInputFiles(join(FIXTURES, 'colored-background.pdf'));
  await expect(renderedPage(page, 0)).toBeVisible();
  expect(await pageCanvasHasInk(page, 0)).toBe(true);

  // Embedded font program (loaded through the FontFace API).
  await page.getByTestId('file-input').setInputFiles(join(FIXTURES, 'embedded-font.pdf'));
  await expect(page.getByTestId('file-name')).toHaveText('embedded-font.pdf');
  await expect(renderedPage(page, 0)).toBeVisible();
  expect(await pageCanvasHasInk(page, 0)).toBe(true);

  // A predefined CJK CMap and a non-embedded CID font.
  await uploadBytes(page, 'predefined-cmap.pdf', await predefinedCmapPdf());
  await expect(page.getByTestId('file-name')).toHaveText('predefined-cmap.pdf');
  await expect(renderedPage(page, 0)).toBeVisible();
  expect(await pageCanvasHasInk(page, 0)).toBe(true);

  // The engine worker: text model, then an edit whose fallback font is fetched.
  await page.getByTestId('file-input').setInputFiles(join(FIXTURES, 'embedded-font.pdf'));
  await expect(page.getByTestId('file-name')).toHaveText('embedded-font.pdf');
  const layer = page.locator('[data-testid="text-overlay"][data-page-index="0"]');
  await expect(layer).not.toHaveAttribute('data-unit-count', '0');
  const bytes = await page.evaluate(async () => {
    const hooks = window.__pdfEditorTest;
    if (!hooks) return null;
    hooks.commitOps([
      {
        kind: 'add',
        id: 'op-csp',
        pageIndex: 0,
        text: 'Quizzy CSP check',
        origin: { x: 72, y: 400 },
        style: {
          family: 'sans',
          bold: false,
          italic: false,
          size: 12,
          color: { r: 0, g: 0, b: 0 },
        },
      },
    ]);
    return hooks.exportBytes();
  });
  expect(bytes?.length ?? 0).toBeGreaterThan(0);

  const paths = requests.map((url) => (url.startsWith(ORIGIN) ? new URL(url).pathname : url));
  expect(paths).toContain('/pdfjs/wasm/qcms_bg.wasm');
  expect(paths.some((p) => p.startsWith('/pdfjs/iccs/'))).toBe(true);
  expect(paths).toContain('/pdfjs/cmaps/UniGB-UCS2-H.bcmap');
  expect(paths.some((p) => p.startsWith('/fonts/Liberation'))).toBe(true);
  // PDF.js uses system fonts for non-embedded standard fonts in the browser; the GPL
  // Liberation 1.07 files of pdfjs-dist are not shipped and never requested.
  expect(paths.filter((p) => p.startsWith('/pdfjs/standard_fonts/Liberation'))).toEqual([]);
});

test('active PDF content is inert: no JavaScript, link, launch action or attachment is acted on', async ({
  page,
}) => {
  const dialogs: string[] = [];
  const popups: string[] = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  page.on('popup', (popup) => popups.push(popup.url()));
  page.context().on('page', (other) => popups.push(other.url()));
  await page.goto('/');
  const startUrl = page.url();

  await uploadBytes(page, 'active-content.pdf', await activeContentPdf());
  await expect(renderedPage(page, 0)).toBeVisible();
  expect(await pageCanvasHasInk(page, 0)).toBe(true);

  // Canvas-only rendering: no annotation layer, no anchors, no embedded objects.
  const viewer = page.getByTestId('viewer');
  await expect(viewer.locator('a[href]')).toHaveCount(0);
  await expect(page.locator('section.linkAnnotation, .annotationLayer')).toHaveCount(0);
  await expect(page.locator('iframe, object, embed')).toHaveCount(0);

  // Clicking the link and launch areas only selects text.
  const overlay = page.locator('[data-testid="text-overlay"][data-page-index="0"]');
  await expect(overlay).not.toHaveAttribute('data-unit-count', '0');
  const box = await overlay.boundingBox();
  if (!box) throw new Error('overlay not laid out');
  const S = 96 / 72;
  await page.mouse.click(box.x + 120 * S, box.y + (792 - 605) * S);
  await page.mouse.click(box.x + 120 * S, box.y + (792 - 505) * S);
  await page.waitForTimeout(300);

  expect(page.url()).toBe(startUrl);
  expect(dialogs).toEqual([]);
  expect(popups).toEqual([]);
  expect(requests.filter((url) => url.includes('example.invalid'))).toEqual([]);
});
