/**
 * "%PDF-" header detection. Kept free of pdf-lib imports so the UI can validate uploads
 * without bundling the editing engine into the main chunk.
 */
const HEADER = [0x25, 0x50, 0x44, 0x46, 0x2d]; // "%PDF-"
export const HEADER_SEARCH_LIMIT = 1024;

/** True when the "%PDF-" header appears within the first `searchLimit` bytes (offset <= limit). */
export function looksLikePdf(bytes: Uint8Array, searchLimit = HEADER_SEARCH_LIMIT): boolean {
  const limit = Math.min(bytes.length - HEADER.length, searchLimit);
  for (let i = 0; i <= limit; i++) {
    if (HEADER.every((b, j) => bytes[i + j] === b)) return true;
  }
  return false;
}
