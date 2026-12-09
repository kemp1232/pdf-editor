import { describe, expect, it } from 'vitest';
import {
  downloadExtension,
  imageMimeType,
  packageImages,
  pagesToExport,
  withExtension,
  type ImageExportOptions,
} from './image-export';

const PNG: ImageExportOptions = { format: 'png', pages: 'current', dpi: 150 };
const png = (pageIndex: number, dpi = 150) => ({
  pageIndex,
  data: Uint8Array.from([137, 80, 78, 71, pageIndex]),
  dpi,
});

describe('image export planning', () => {
  it('picks the current page (clamped) or every page', () => {
    expect(pagesToExport('current', 2, 5)).toEqual([2]);
    expect(pagesToExport('current', 9, 5)).toEqual([4]);
    expect(pagesToExport('all', 0, 3)).toEqual([0, 1, 2]);
    expect(pagesToExport('all', 0, 0)).toEqual([]);
  });

  it('uses .pdf, a single image extension, or .zip for several pages', () => {
    expect(downloadExtension('pdf', 4)).toBe('pdf');
    expect(downloadExtension('png', 1)).toBe('png');
    expect(downloadExtension('jpeg', 1)).toBe('jpg');
    expect(downloadExtension('jpeg', 3)).toBe('zip');
    expect(imageMimeType('jpeg')).toBe('image/jpeg');
  });

  it('swaps a known extension instead of stacking extensions', () => {
    expect(withExtension('report-edited.pdf', 'png')).toBe('report-edited.png');
    expect(withExtension('report-edited.PNG', 'zip')).toBe('report-edited.zip');
    expect(withExtension('notes.v2', 'jpg')).toBe('notes.v2.jpg');
  });
});

describe('packageImages', () => {
  it('downloads one page as a single image with a sanitised name', () => {
    const file = packageImages([png(1)], 'a/b:report.pdf', PNG, 3, 'x-edited.pdf');
    expect(file).toMatchObject({
      fileName: 'a_b_report.png',
      mimeType: 'image/png',
      count: 1,
      reducedDpi: null,
    });
    expect(Array.from(file.bytes)).toEqual([137, 80, 78, 71, 1]);
  });

  it('packs several pages into a ZIP named after the file, one padded name per page', () => {
    const images = Array.from({ length: 12 }, (_, i) => png(i));
    const file = packageImages(
      images,
      'report-edited.zip',
      { ...PNG, format: 'jpeg', pages: 'all' },
      12,
      'x.pdf',
    );
    expect(file).toMatchObject({
      fileName: 'report-edited.zip',
      mimeType: 'application/zip',
      count: 12,
    });
    const text = new TextDecoder().decode(file.bytes);
    expect(text).toContain('report-edited-page-01.jpg');
    expect(text).toContain('report-edited-page-12.jpg');
  });

  it('reports the lowest resolution when a page had to be rendered smaller', () => {
    const file = packageImages(
      [png(0, 150), png(1, 96)],
      'r',
      { ...PNG, pages: 'all' },
      2,
      'x.pdf',
    );
    expect(file.reducedDpi).toBe(96);
  });

  it('falls back to the default name and rejects an empty page list', () => {
    expect(packageImages([png(0)], '  ', PNG, 1, 'report-edited.pdf').fileName).toBe(
      'report-edited.png',
    );
    expect(() => packageImages([], 'r', PNG, 1, 'x.pdf')).toThrow(/no page/);
  });
});
