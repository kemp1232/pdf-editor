import { describe, expect, it } from 'vitest';
import { pdfjsAssetUrls } from './assets';

describe('pdfjsAssetUrls', () => {
  it('builds same-origin asset folders under /pdfjs/', () => {
    expect(pdfjsAssetUrls('/')).toEqual({
      cMapUrl: '/pdfjs/cmaps/',
      standardFontDataUrl: '/pdfjs/standard_fonts/',
      wasmUrl: '/pdfjs/wasm/',
      iccUrl: '/pdfjs/iccs/',
    });
  });

  it('never produces absolute external URLs for a relative base', () => {
    const urls = Object.values(pdfjsAssetUrls('./'));
    for (const url of urls) expect(url).not.toMatch(/^[a-z]+:\/\//i);
  });
});
