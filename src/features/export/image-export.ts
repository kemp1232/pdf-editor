/**
 * "Download as image": pages of the exported PDF rendered to PNG or JPEG. The pages come
 * from the same checked bytes as the PDF download (so edits are included), rendered with
 * PDF.js on the main thread. One page gives one image file; several pages give a ZIP with
 * one image per page. This module is pure apart from the injected renderer.
 */
import { createZip } from '@/lib/zip';
import { pageImageName, sanitizeImageFileName, type ImageFileExtension } from './filename';

export type ImageFormat = 'png' | 'jpeg';
export type ImagePages = 'current' | 'all';
export type ExportFormat = 'pdf' | ImageFormat;

export interface ImageExportOptions {
  format: ImageFormat;
  pages: ImagePages;
  /** Requested resolution in dots per inch (72 = one pixel per PDF point). */
  dpi: number;
}

export const IMAGE_DPI_CHOICES = [72, 150, 300] as const;
export const DEFAULT_IMAGE_DPI = 150;
/** JPEG quality passed to canvas.toBlob. */
export const JPEG_QUALITY = 0.92;

export interface RenderedImage {
  pageIndex: number;
  data: Uint8Array;
  /** The resolution actually used (lower than requested when the page is very large). */
  dpi: number;
}

/** Renders `pageIndices` of `bytes` to encoded images, in order. */
export type ImageRenderer = (
  bytes: Uint8Array,
  pageIndices: readonly number[],
  options: ImageExportOptions,
) => Promise<RenderedImage[]>;

export interface PackagedImages {
  bytes: Uint8Array;
  fileName: string;
  mimeType: string;
  /** Number of page images in the download. */
  count: number;
  /** The lowest resolution used when it is below the requested one, else null. */
  reducedDpi: number | null;
}

export function imageExtension(format: ImageFormat): 'png' | 'jpg' {
  return format === 'png' ? 'png' : 'jpg';
}

export function imageMimeType(format: ImageFormat): string {
  return format === 'png' ? 'image/png' : 'image/jpeg';
}

/** The 0-based pages to render: the current page, or every page. */
export function pagesToExport(pages: ImagePages, currentPage: number, pageCount: number): number[] {
  if (pageCount <= 0) return [];
  if (pages === 'current') return [Math.min(Math.max(currentPage, 0), pageCount - 1)];
  return Array.from({ length: pageCount }, (_, i) => i);
}

/** The extension of the downloaded file for a format and a number of pages. */
export function downloadExtension(
  format: ExportFormat,
  pageCount: number,
): 'pdf' | ImageFileExtension {
  if (format === 'pdf') return 'pdf';
  return pageCount > 1 ? 'zip' : imageExtension(format);
}

/** Replaces a trailing .pdf/.png/.jpg/.jpeg/.zip in a typed name (or appends one). */
export function withExtension(name: string, extension: string): string {
  const trimmed = name.trim();
  const stem = trimmed.replace(/\.(pdf|png|jpe?g|zip)$/i, '');
  return `${stem}.${extension}`;
}

/** Packs rendered pages into the file to download: one image, or a ZIP of images. */
export function packageImages(
  images: readonly RenderedImage[],
  requestedName: string,
  options: ImageExportOptions,
  documentPageCount: number,
  fallbackName: string,
): PackagedImages {
  if (images.length === 0) throw new Error('There is no page to save as an image.');
  const lowest = Math.min(...images.map((image) => image.dpi));
  const reducedDpi = lowest < options.dpi ? lowest : null;
  const extension = imageExtension(options.format);
  const first = images[0];
  if (images.length === 1 && first) {
    return {
      bytes: first.data,
      fileName: sanitizeImageFileName(requestedName, extension, fallbackName),
      mimeType: imageMimeType(options.format),
      count: 1,
      reducedDpi,
    };
  }
  const fileName = sanitizeImageFileName(requestedName, 'zip', fallbackName);
  const base = fileName.slice(0, -'.zip'.length);
  const bytes = createZip(
    images.map((image) => ({
      name: pageImageName(base, image.pageIndex, documentPageCount, extension),
      data: image.data,
    })),
  );
  return { bytes, fileName, mimeType: 'application/zip', count: images.length, reducedDpi };
}
