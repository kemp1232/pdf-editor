/**
 * Documentation screenshots (docs/screenshots/*.png). Skipped in the normal e2e run;
 * regenerate them with `npm run docs:screenshots`.
 */
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

const FIXTURES = join(import.meta.dirname, '..', 'fixtures');
const OUT = join(import.meta.dirname, '..', '..', 'docs', 'screenshots');
const S = 96 / 72;

test.skip(!process.env['SCREENSHOTS'], 'set SCREENSHOTS=1 (npm run docs:screenshots)');
test.use({ viewport: { width: 1440, height: 900 } });

test('documentation screenshots', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('drop-zone')).toBeVisible();
  await page.screenshot({ path: join(OUT, 'upload.png') });

  await page.getByTestId('file-input').setInputFiles(join(FIXTURES, 'simple.pdf'));
  const layer = page.locator('[data-testid="text-overlay"][data-page-index="0"]');
  await expect(layer).not.toHaveAttribute('data-unit-count', '0');
  await expect(page.locator('[data-testid="thumbnail"][data-rendered="true"]')).toHaveCount(1);
  const box = await layer.boundingBox();
  if (!box) throw new Error('overlay not laid out');
  // Hover a line so the selection affordance is visible.
  await page.mouse.move(box.x + 150 * S, box.y + (792 - 669) * S);
  await expect(page.getByTestId('hover-box')).toBeVisible();
  await page.screenshot({ path: join(OUT, 'editor.png') });

  // Inline editing with the formatting toolbar (the last body line, so the editor's
  // floating controls sit over blank page space).
  await page.mouse.dblclick(box.x + 150 * S, box.y + (792 - 655) * S);
  const input = page.getByTestId('inline-editor-input');
  await expect(input).toBeFocused();
  await input.fill('How vexingly quick daft zebras edit text in place.');
  await page.getByTestId('bold').click();
  await input.focus();
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(OUT, 'editing.png') });
});
