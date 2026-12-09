// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEditorStore, type EditorStore } from '@/stores/editor-store';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';
import { closeDocument, loadDocument, type LoadDependencies } from './load-document';
import { UploadScreen } from './UploadScreen';

afterEach(cleanup);

function drop(target: HTMLElement, file: File) {
  fireEvent.drop(target, { dataTransfer: { files: [file], types: ['Files'] } });
}

describe('UploadScreen', () => {
  it('opens the file picker and states the limits', () => {
    const onBrowse = vi.fn();
    render(
      <UploadScreen onBrowse={onBrowse} onFile={vi.fn()} loadingFileName={null} error={null} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Choose PDF file' }));
    expect(onBrowse).toHaveBeenCalledOnce();
    expect(screen.getByText('Up to 50.0 MB and 100 pages.')).toBeTruthy();
  });

  it('passes a dropped file on', () => {
    const onFile = vi.fn();
    render(<UploadScreen onBrowse={vi.fn()} onFile={onFile} loadingFileName={null} error={null} />);
    const file = new File(['%PDF-1.4'], 'a.pdf', { type: 'application/pdf' });
    drop(screen.getByTestId('drop-zone'), file);
    expect(onFile).toHaveBeenCalledWith(file);
  });

  it('ignores drops while a file is loading and shows progress', () => {
    const onFile = vi.fn();
    render(
      <UploadScreen onBrowse={vi.fn()} onFile={onFile} loadingFileName="big.pdf" error={null} />,
    );
    drop(screen.getByTestId('drop-zone'), new File(['x'], 'b.pdf'));
    expect(onFile).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toContain('big.pdf');
    expect(screen.queryByRole('button', { name: 'Choose PDF file' })).toBeNull();
  });

  it('shows the error message in an alert', () => {
    render(
      <UploadScreen
        onBrowse={vi.fn()}
        onFile={vi.fn()}
        loadingFileName={null}
        error={{
          code: 'TOO_LARGE',
          message: '"x.pdf" is 60.0 MB. The maximum file size is 50.0 MB.',
        }}
      />,
    );
    expect(screen.getByRole('alert').textContent).toContain('The maximum file size is 50.0 MB.');
  });
});

describe('upload errors through the loader', () => {
  const deps: LoadDependencies = {
    openPdf: () => {
      throw new Error('PDF.js must not be reached');
    },
    openEngine: () => Promise.reject(new Error('unused')),
    classifyOpenError: () => 'other',
    requestPassword: async () => null,
  };

  function Connected({ store }: { store: StoreApi<EditorStore> }) {
    const error = useStore(store, (s) => s.error);
    const loading = useStore(store, (s) => s.loadingFileName);
    return (
      <UploadScreen
        onBrowse={vi.fn()}
        onFile={(file) => void loadDocument(file, store, deps)}
        loadingFileName={loading}
        error={error}
      />
    );
  }

  afterEach(() => closeDocument(createEditorStore()));

  async function dropAndWait(file: File) {
    const store = createEditorStore();
    render(<Connected store={store} />);
    await act(async () => {
      drop(screen.getByTestId('drop-zone'), file);
      await new Promise((r) => setTimeout(r, 0));
    });
    return screen.findByRole('alert');
  }

  it('rejects a text file renamed to .pdf', async () => {
    const alert = await dropAndWait(
      new File(['This is a plain text file, not a PDF.'], 'notes.pdf'),
    );
    expect(alert.textContent).toContain('"notes.pdf" is not a valid PDF document');
  });

  it('rejects other file types', async () => {
    const alert = await dropAndWait(new File(['hello'], 'photo.png', { type: 'image/png' }));
    expect(alert.textContent).toContain('"photo.png" is not a PDF file');
  });

  it('rejects files over 50 MB without reading them', async () => {
    const file = new File(['%PDF-1.4'], 'huge.pdf', { type: 'application/pdf' });
    Object.defineProperty(file, 'size', { value: 60 * 1024 * 1024 });
    const alert = await dropAndWait(file);
    expect(alert.textContent).toContain('"huge.pdf" is 60.0 MB. The maximum file size is 50.0 MB.');
  });
});
