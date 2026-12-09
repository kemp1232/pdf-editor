/** Real loader dependencies: PDF.js in the page, the engine in a Web Worker. */
import { EngineClient } from '@/lib/pdf/engine/client';
import {
  describePdfjsOpenError,
  openPdfjsDocument,
  type PasswordRequester,
} from '@/lib/pdf/viewer/pdfjs';
import type { LoadDependencies } from './load-document';

export function createBrowserLoadDependencies(
  requestPassword: PasswordRequester,
): LoadDependencies {
  return {
    openPdf: openPdfjsDocument,
    openEngine: (bytes) =>
      EngineClient.open(bytes, {
        // Fallback fonts are fetched from the same origin: <base>/fonts/<file>.
        fontBaseUrl: new URL(import.meta.env.BASE_URL, window.location.href).href,
      }),
    classifyOpenError: describePdfjsOpenError,
    requestPassword,
  };
}
