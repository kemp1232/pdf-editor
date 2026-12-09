/**
 * Upload validation that runs before PDF.js sees the file: extension / MIME type, size
 * limit and the "%PDF-" header. The page limit is checked after loading (load-document.ts).
 */
import { LIMITS, formatBytes } from '@/config/limits';
import { looksLikePdf } from '@/lib/pdf/pdf-header';

export type DocumentErrorCode =
  | 'NOT_A_PDF'
  | 'EMPTY_FILE'
  | 'TOO_LARGE'
  | 'TOO_MANY_PAGES'
  | 'CORRUPT'
  | 'PASSWORD_REQUIRED'
  | 'READ_FAILED';

export interface DocumentError {
  code: DocumentErrorCode;
  message: string;
}

export interface FileLike {
  name: string;
  type: string;
  size: number;
  slice(start?: number, end?: number): Blob;
}

const PDF_MIME_TYPES = new Set(['application/pdf', 'application/x-pdf']);

/** True when the name ends in .pdf or the browser reports a PDF MIME type. */
export function hasPdfExtensionOrType(file: Pick<FileLike, 'name' | 'type'>): boolean {
  return /\.pdf$/i.test(file.name.trim()) || PDF_MIME_TYPES.has(file.type.toLowerCase());
}

/** Synchronous checks on the file metadata. Returns null when the file may be read. */
export function checkFileMeta(
  file: Pick<FileLike, 'name' | 'type' | 'size'>,
  maxBytes: number = LIMITS.maxFileBytes,
): DocumentError | null {
  if (!hasPdfExtensionOrType(file)) {
    return {
      code: 'NOT_A_PDF',
      message: `"${file.name}" is not a PDF file. Choose a file with the .pdf extension.`,
    };
  }
  if (file.size === 0) {
    return { code: 'EMPTY_FILE', message: `"${file.name}" is empty.` };
  }
  if (file.size > maxBytes) {
    return {
      code: 'TOO_LARGE',
      message: `"${file.name}" is ${formatBytes(file.size)}. The maximum file size is ${formatBytes(maxBytes)}.`,
    };
  }
  return null;
}

/** Checks the "%PDF-" header in the first bytes of the file. */
export function checkHeader(name: string, head: Uint8Array): DocumentError | null {
  if (looksLikePdf(head, LIMITS.headerSearchBytes)) return null;
  return {
    code: 'NOT_A_PDF',
    message: `"${name}" is not a valid PDF document (the PDF header is missing).`,
  };
}

/** Runs all pre-load checks; reads only the first bytes of the file. */
export async function validateFile(file: FileLike): Promise<DocumentError | null> {
  const metaError = checkFileMeta(file);
  if (metaError) return metaError;
  let head: Uint8Array;
  try {
    head = new Uint8Array(await file.slice(0, LIMITS.headerSearchBytes + 8).arrayBuffer());
  } catch {
    return { code: 'READ_FAILED', message: `"${file.name}" could not be read.` };
  }
  return checkHeader(file.name, head);
}

export function pageLimitError(
  pageCount: number,
  maxPages: number = LIMITS.maxPages,
): DocumentError | null {
  if (pageCount <= maxPages) return null;
  return {
    code: 'TOO_MANY_PAGES',
    message: `This PDF has ${pageCount} pages. The maximum is ${maxPages} pages.`,
  };
}
