import { useCallback, useEffect, useRef, useState } from 'react';
import type { PasswordReason } from '@/lib/pdf/viewer/pdfjs';
import { editorStore } from '@/stores/editor-store';
import { createBrowserLoadDependencies } from './browser-deps';
import { closeDocument, loadDocument } from './load-document';
import type { PasswordPrompt } from './PasswordDialog';
import { replaceActiveSession } from './session';

/**
 * Wires the loader to the UI: file opening, closing and the password prompt. PDF.js asks
 * for passwords through `requestPassword`; the dialog resolves the pending promise.
 */
export function useDocumentController() {
  const [prompt, setPrompt] = useState<PasswordPrompt | null>(null);
  const resolver = useRef<((password: string | null) => void) | null>(null);
  const fileName = useRef('');
  const promptId = useRef(0);

  const requestPassword = useCallback(
    (reason: PasswordReason) =>
      new Promise<string | null>((resolve) => {
        resolver.current?.(null);
        resolver.current = resolve;
        promptId.current += 1;
        setPrompt({ id: promptId.current, fileName: fileName.current, reason });
      }),
    [],
  );

  const settle = useCallback((password: string | null) => {
    const resolve = resolver.current;
    resolver.current = null;
    setPrompt(null);
    resolve?.(password);
  }, []);

  const openFile = useCallback(
    (file: File) => {
      // A prompt left open for a previous file is cancelled first.
      settle(null);
      fileName.current = file.name;
      void loadDocument(file, editorStore, createBrowserLoadDependencies(requestPassword));
    },
    [requestPassword, settle],
  );

  const close = useCallback(() => {
    settle(null);
    void closeDocument(editorStore);
  }, [settle]);

  // Release PDF.js and the engine worker when the app unmounts.
  useEffect(() => () => void replaceActiveSession(null), []);

  return {
    openFile,
    close,
    passwordPrompt: prompt,
    submitPassword: (password: string) => settle(password),
    cancelPassword: () => settle(null),
  };
}
