/**
 * PDF.js configuration for the viewer. Everything is served from the same origin: the
 * worker comes from a Vite `?url` asset, cmaps / standard fonts / wasm / ICC profiles
 * from /pdfjs (assets.ts). XFA is off, rendering goes to a canvas only (no annotation,
 * text or XFA DOM layers, so links are never clickable), and PDF.js logs errors only.
 * pdfjs-dist 6 has no `isEvalSupported` option and no eval in its build; the CSP
 * (chunk F) enforces the rest.
 */
import {
  AnnotationMode,
  GlobalWorkerOptions,
  PasswordResponses,
  VerbosityLevel,
  getDocument,
  type PDFDocumentProxy,
  type PDFPageProxy,
} from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { LIMITS } from '@/config/limits';
import { pdfjsAssetUrls } from './assets';

export type PasswordReason = 'need' | 'incorrect';
/** Asks the user for a password; resolves to null when the user cancels. */
export type PasswordRequester = (reason: PasswordReason) => Promise<string | null>;

export class PasswordCancelledError extends Error {
  constructor() {
    super('A password is required to open this PDF.');
    this.name = 'PasswordCancelledError';
  }
}

export interface PdfjsOpenHandle {
  promise: Promise<PDFDocumentProxy>;
  /** Destroys the loading task (and its PDF.js worker). Safe to call more than once. */
  destroy(): Promise<void>;
  /** True once PDF.js asked for a password. */
  passwordUsed(): boolean;
}

function absoluteBaseUrl(): string {
  return new URL(import.meta.env.BASE_URL, window.location.href).href;
}

let configured = false;
function configureWorker(): void {
  if (configured) return;
  GlobalWorkerOptions.workerSrc = workerUrl;
  configured = true;
}

/**
 * Opens a document with PDF.js. `bytes` is copied before handing it over, because
 * PDF.js transfers (detaches) the buffer it receives.
 */
export function openPdfjsDocument(
  bytes: Uint8Array,
  requestPassword: PasswordRequester,
): PdfjsOpenHandle {
  configureWorker();
  const assets = pdfjsAssetUrls(absoluteBaseUrl());
  const task = getDocument({
    data: bytes.slice(),
    cMapUrl: assets.cMapUrl,
    cMapPacked: true,
    standardFontDataUrl: assets.standardFontDataUrl,
    wasmUrl: assets.wasmUrl,
    iccUrl: assets.iccUrl,
    enableXfa: false,
    disableWorkerRendering: true,
    verbosity: VerbosityLevel.ERRORS,
  });

  let passwordUsed = false;
  let destroyed = false;
  let rejectCancelled: (error: Error) => void = () => undefined;
  const cancelled = new Promise<never>((_, reject) => {
    rejectCancelled = reject;
  });

  const destroy = async () => {
    if (destroyed) return;
    destroyed = true;
    await task.destroy().catch(() => undefined);
  };

  task.onPassword = (updatePassword: (password: string) => void, reason: number) => {
    passwordUsed = true;
    const kind: PasswordReason =
      reason === PasswordResponses.INCORRECT_PASSWORD ? 'incorrect' : 'need';
    void requestPassword(kind).then((password) => {
      if (destroyed) return;
      if (password === null) {
        rejectCancelled(new PasswordCancelledError());
        void destroy();
      } else {
        updatePassword(password);
      }
    });
  };

  return {
    promise: Promise.race([task.promise, cancelled]),
    destroy,
    passwordUsed: () => passwordUsed,
  };
}

export interface CanvasRender {
  promise: Promise<void>;
  cancel(): void;
}

/**
 * Renders `page` into `canvas` at a zoom (CSS pixel scale) and device pixel ratio, capping
 * the backing store at LIMITS.maxCanvasPixels. Annotations with appearance streams are
 * painted into the canvas (AnnotationMode.ENABLE); no interactive layer is created.
 */
export function renderPageToCanvas(
  page: PDFPageProxy,
  canvas: HTMLCanvasElement,
  cssScale: number,
  devicePixelRatio: number,
): CanvasRender {
  const viewport = page.getViewport({ scale: cssScale });
  const area = viewport.width * viewport.height;
  let outputScale = Math.max(devicePixelRatio, 0.5);
  if (area * outputScale * outputScale > LIMITS.maxCanvasPixels) {
    outputScale = Math.sqrt(LIMITS.maxCanvasPixels / area);
  }
  canvas.width = Math.max(1, Math.floor(viewport.width * outputScale));
  canvas.height = Math.max(1, Math.floor(viewport.height * outputScale));
  const task = page.render({
    canvas,
    viewport,
    intent: 'display',
    annotationMode: AnnotationMode.ENABLE,
    transform: outputScale === 1 ? undefined : [outputScale, 0, 0, outputScale, 0, 0],
  });
  return { promise: task.promise, cancel: () => task.cancel() };
}

/** True for the errors PDF.js reports when a render task is cancelled. */
export function isRenderCancelled(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === 'RenderingCancelledException' || error.name === 'RenderJobCancelledError')
  );
}

/** Maps a PDF.js open failure to a user-facing kind. */
export function describePdfjsOpenError(error: unknown): 'password-cancelled' | 'invalid' | 'other' {
  if (error instanceof PasswordCancelledError) return 'password-cancelled';
  if (error instanceof Error && error.name === 'InvalidPDFException') return 'invalid';
  return 'other';
}
