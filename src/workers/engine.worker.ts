/// <reference lib="webworker" />
/**
 * Engine Web Worker: parses and edits PDFs with pdf-lib off the main thread. Fallback
 * fonts are fetched from the same origin (/fonts); nothing else touches the network.
 */
import { openPdfLibDocument } from '@/lib/pdf/engine/pdflib-engine';
import { createEngineRequestHandler, type EngineRequest } from '@/lib/pdf/engine/rpc';
import { createFetchFontLoader } from '@/lib/pdf/fonts/fallback';

const handler = createEngineRequestHandler((bytes, fontBaseUrl) =>
  openPdfLibDocument(bytes, { fontLoader: createFetchFontLoader(fontBaseUrl) }),
);

self.addEventListener('message', (event: MessageEvent<EngineRequest>) => {
  void handler.handle(event.data).then(({ response, transfer }) => {
    self.postMessage(response, { transfer });
  });
});
