import { useEffect, useMemo } from 'react';
import type { DocumentSession } from '@/features/document/session';
import { openPdfjsDocument } from '@/lib/pdf/viewer/pdfjs';
import { editorStore } from '@/stores/editor-store';
import { PreviewController } from './preview';

/**
 * The engine-rendered preview of committed edits for a document session (one controller
 * per session), shared by the page view and the thumbnails.
 */
export function usePreviewController(session: DocumentSession | null): PreviewController | null {
  const preview = useMemo(
    () =>
      session
        ? new PreviewController(
            () => session.engine,
            editorStore,
            (bytes) => openPdfjsDocument(bytes, () => Promise.resolve(null)),
          )
        : null,
    [session],
  );
  useEffect(() => {
    if (!preview) return;
    preview.start();
    return () => preview.dispose();
  }, [preview]);
  return preview;
}
