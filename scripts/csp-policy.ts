/**
 * The production Content Security Policy. vite.config.ts injects it into the built
 * index.html as a <meta http-equiv> tag and sends it as a header from `vite preview`; the
 * e2e tests compare against the same strings.
 *
 * - script-src: only same-origin scripts; 'wasm-unsafe-eval' lets PDF.js compile its wasm
 *   decoders (OpenJPEG, JBIG2, qcms). No 'unsafe-eval', so eval / new Function are refused.
 * - worker-src: the PDF.js and engine workers are same-origin files (blob: is kept for
 *   PDF.js's fallback worker loader).
 * - connect-src: fetches of cmaps, standard fonts, wasm, ICC profiles and Liberation fonts
 *   (same origin); blob: / data: for in-memory documents.
 * - style-src 'unsafe-inline': React style attributes (page sizes, editor positions) and
 *   radix positioning use inline styles.
 * - frame-ancestors is ignored in a <meta> policy, so it is sent only as a header.
 */
export const CSP_DIRECTIVES: readonly string[] = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:",
  "font-src 'self' blob: data:",
  "connect-src 'self' blob: data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
];

/** The policy for the <meta http-equiv="Content-Security-Policy"> tag. */
export const META_CSP = CSP_DIRECTIVES.join('; ');

/** The policy sent as an HTTP header (adds frame-ancestors, which meta tags cannot set). */
export const HEADER_CSP = [...CSP_DIRECTIVES, "frame-ancestors 'none'"].join('; ');
