/**
 * File names for exported PDFs. Pure functions: the default name is
 * `<original-basename>-edited.pdf`, and any name (default or typed by the user) is
 * sanitised so it is a single safe file name on every desktop OS.
 */

/** Longest base name kept, in code points. */
export const MAX_BASE_LENGTH = 120;
/** Longest base name kept, in UTF-8 bytes (file systems limit names to 255 bytes). */
export const MAX_BASE_BYTES = 200;
const SUFFIX = '-edited';
const FALLBACK_BASE = 'document';

/**
 * Control characters (C0, DEL, C1) and invisible format characters that could disguise
 * the extension (bidi overrides and isolates, zero-width characters, BOM).
 */
// eslint-disable-next-line no-control-regex
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
/** Path separators and characters reserved on Windows, macOS or Linux. */
const RESERVED = /[\\/:*?"<>|]/g;
/**
 * Windows device names, reserved as the part before the first dot whatever follows
 * ("aux.final" is as unusable as "aux"); trailing spaces before the dot are ignored too.
 */
const DEVICE_NAMES = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])\s*(\.|$)/i;

/** The last path segment (browsers give bare names, but be defensive). */
function baseName(name: string): string {
  const parts = name.split(/[\\/]/);
  return parts[parts.length - 1] ?? '';
}

/** Removes unsafe characters and collapses whitespace. */
function cleanChars(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(/[\t\n\r\v\f]/g, ' ')
    .replace(INVISIBLE, '')
    .replace(RESERVED, '_')
    .replace(/\s+/g, ' ')
    .trim();
}

/** No leading dots (hidden files, ".."), no trailing dots or spaces (Windows), no device names. */
function trimDots(base: string): string {
  const trimmed = base.replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');
  return DEVICE_NAMES.test(trimmed) ? `_${trimmed}` : trimmed;
}

const encoder = new TextEncoder();

/** Truncates to `max` code points and `maxBytes` UTF-8 bytes, keeping whole code points. */
function truncate(text: string, max: number, maxBytes: number): string {
  let out = '';
  let count = 0;
  let bytes = 0;
  for (const char of text) {
    const size = encoder.encode(char).length;
    if (count + 1 > max || bytes + size > maxBytes) return out.trimEnd();
    out += char;
    count += 1;
    bytes += size;
  }
  return out;
}

const PDF_EXTENSION = /\.pdf$/i;
/** Extensions the export can produce; an image name drops any of them before its own. */
const EXPORT_EXTENSIONS = /\.(pdf|png|jpe?g|zip)$/i;

/**
 * A cleaned base name without the extension `strip` matches, at most `max` code points
 * and `maxBytes` UTF-8 bytes.
 */
function cleanStem(name: string, max: number, maxBytes: number, strip = PDF_EXTENSION): string {
  const stem = cleanChars(name)
    .replace(/[.\s]+$/, '')
    .trim()
    .replace(strip, '');
  return trimDots(truncate(trimDots(stem), max, maxBytes));
}

/**
 * A safe file name ending in ".pdf": path separators, control characters and reserved
 * characters are removed or replaced, Unicode letters are kept, the length is capped and
 * an empty result falls back to `fallback`.
 */
export function sanitizeFileName(
  input: string,
  fallback = `${FALLBACK_BASE}${SUFFIX}.pdf`,
): string {
  const base =
    cleanStem(input, MAX_BASE_LENGTH, MAX_BASE_BYTES) ||
    cleanStem(fallback, MAX_BASE_LENGTH, MAX_BASE_BYTES) ||
    FALLBACK_BASE;
  return `${base}.pdf`;
}

/** The default export name: `<original-basename>-edited.pdf`. */
export function defaultExportFileName(originalName: string): string {
  const base =
    cleanStem(
      baseName(originalName),
      MAX_BASE_LENGTH - SUFFIX.length,
      MAX_BASE_BYTES - SUFFIX.length,
    ) || FALLBACK_BASE;
  return `${base}${SUFFIX}.pdf`;
}

export type ImageFileExtension = 'png' | 'jpg' | 'zip';

/**
 * A safe file name for an image export: like sanitizeFileName, but a trailing .pdf,
 * .png, .jpg, .jpeg or .zip is replaced by `extension` (so switching the format in the
 * dialog swaps the extension instead of stacking them).
 */
export function sanitizeImageFileName(
  input: string,
  extension: ImageFileExtension,
  fallback = `${FALLBACK_BASE}${SUFFIX}.pdf`,
): string {
  const base =
    cleanStem(input, MAX_BASE_LENGTH, MAX_BASE_BYTES, EXPORT_EXTENSIONS) ||
    cleanStem(fallback, MAX_BASE_LENGTH, MAX_BASE_BYTES, EXPORT_EXTENSIONS) ||
    FALLBACK_BASE;
  return `${base}.${extension}`;
}

/** The name of one page inside an image archive: `<base>-page-07.png`. */
export function pageImageName(
  base: string,
  pageIndex: number,
  pageCount: number,
  extension: 'png' | 'jpg',
): string {
  const width = String(pageCount).length;
  return `${base}-page-${String(pageIndex + 1).padStart(width, '0')}.${extension}`;
}
