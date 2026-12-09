/**
 * Upload and viewer limits. Every limit the app enforces lives here so later chunks
 * (and tests) read the same values.
 */
export const LIMITS = {
  /** Largest accepted file, in bytes (50 MB). */
  maxFileBytes: 50 * 1024 * 1024,
  /** Largest accepted page count, checked after PDF.js has opened the file. */
  maxPages: 100,
  /** The "%PDF-" header must start within this many bytes. */
  headerSearchBytes: 1024,
  /** Upper bound for one page canvas (width * height * devicePixelRatio^2). */
  maxCanvasPixels: 16_777_216,
} as const;

export const ZOOM = {
  min: 0.25,
  max: 4,
  /** Zoom steps used by zoom in / zoom out (1 = 100%). */
  steps: [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4],
} as const;

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
