/**
 * Same-origin locations of the PDF.js runtime assets copied into public/pdfjs by
 * scripts/copy-pdfjs-assets.mjs. The app must never load these from a CDN.
 */
export interface PdfjsAssetUrls {
  cMapUrl: string;
  standardFontDataUrl: string;
  wasmUrl: string;
  iccUrl: string;
}

export function pdfjsAssetUrls(baseUrl: string): PdfjsAssetUrls {
  const base = `${baseUrl.replace(/\/+$/, '')}/pdfjs/`;
  return {
    cMapUrl: `${base}cmaps/`,
    standardFontDataUrl: `${base}standard_fonts/`,
    wasmUrl: `${base}wasm/`,
    iccUrl: `${base}iccs/`,
  };
}
