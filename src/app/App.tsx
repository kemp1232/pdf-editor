import { useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { DocumentNotices } from '@/features/document/DocumentNotices';
import { PasswordDialog } from '@/features/document/PasswordDialog';
import {
  UnsavedChangesDialog,
  type UnsavedChangesRequest,
} from '@/features/document/UnsavedChangesDialog';
import { UploadScreen, hasDraggedFiles } from '@/features/document/UploadScreen';
import { useDocumentSession } from '@/features/document/session';
import { useDocumentController } from '@/features/document/use-document-controller';
import { usePreviewController } from '@/features/editor/use-preview';
import { useKeyboardShortcuts } from '@/features/editor/use-selection-shortcuts';
import { exportController } from '@/features/export/browser-export';
import { ExportDialogs, ExportProgress } from '@/features/export/ExportDialogs';
import { EditIssues, EditToolbar } from '@/features/toolbar/EditToolbar';
import { StatusBar } from '@/features/toolbar/StatusBar';
import { TopBar } from '@/features/toolbar/TopBar';
import { ThumbnailSidebar } from '@/features/viewer/ThumbnailSidebar';
import { Viewer } from '@/features/viewer/Viewer';
import { Loader2 } from 'lucide-react';
import { useBeforeUnload } from '@/hooks/use-before-unload';
import { editorStore, useEditorStore } from '@/stores/editor-store';

export function App() {
  const controller = useDocumentController();
  const session = useDocumentSession();
  const hasDocument = useEditorStore((s) => s.document !== null);
  const sidebarOpen = useEditorStore((s) => s.sidebarOpen);
  const loadingFileName = useEditorStore((s) => s.loadingFileName);
  const error = useEditorStore((s) => s.error);
  const dirty = useEditorStore((s) => s.dirty);
  const inputRef = useRef<HTMLInputElement>(null);
  const [unsaved, setUnsaved] = useState<(UnsavedChangesRequest & { proceed: () => void }) | null>(
    null,
  );
  useBeforeUnload(dirty);
  const preview = usePreviewController(session);

  const browse = () => {
    if (editorStore.getState().status === 'loading') return;
    if (exportController.store.getState().step.kind === 'running') return;
    inputRef.current?.click();
  };
  const startExport = () => void exportController.start();
  useKeyboardShortcuts({ onOpen: browse, onExport: startExport });

  /** Runs `proceed` now, or after confirmation when there are unsaved edits. */
  const guard = (request: UnsavedChangesRequest, proceed: () => void) => {
    if (editorStore.getState().dirty) setUnsaved({ ...request, proceed });
    else proceed();
  };
  const openFile = (file: File) =>
    guard({ action: 'open', fileName: file.name }, () => controller.openFile(file));
  const closeDocument = () => guard({ action: 'close', fileName: null }, controller.close);

  const onInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Reset so choosing the same file again fires another change event.
    event.target.value = '';
    if (file) openFile(file);
  };

  // Dropping a file anywhere opens it (the upload screen handles its own drop zone).
  const onDragOver = (event: DragEvent) => {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  };
  const onDrop = (event: DragEvent) => {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    const file = event.dataTransfer.files[0];
    if (file && loadingFileName === null) openFile(file);
  };

  return (
    <div
      className="flex h-screen flex-col overflow-hidden bg-neutral-100 text-neutral-900 antialiased"
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      <TopBar onOpen={browse} onClose={closeDocument} onExport={startExport} />
      {session && hasDocument && <EditToolbar session={session} />}
      <DocumentNotices />
      {session && hasDocument && <EditIssues />}
      <div className="flex min-h-0 flex-1">
        {session && sidebarOpen && (
          <ThumbnailSidebar key={session.id} session={session} preview={preview} />
        )}
        <main className="relative min-w-0 flex-1" aria-label="Document workspace">
          {session && hasDocument ? (
            <Viewer key={session.id} session={session} preview={preview} />
          ) : (
            <UploadScreen
              onBrowse={browse}
              onFile={openFile}
              loadingFileName={loadingFileName}
              error={error}
            />
          )}
          {session && loadingFileName !== null && (
            <div
              role="status"
              className="absolute inset-x-0 top-3 z-10 mx-auto flex w-fit items-center gap-2 rounded-full bg-neutral-900 px-4 py-1.5 text-sm text-white shadow"
            >
              <Loader2 aria-hidden="true" className="size-4 animate-spin" /> Opening{' '}
              {loadingFileName}…
            </div>
          )}
          <ExportProgress />
        </main>
      </div>
      {session && <StatusBar />}
      <input
        ref={inputRef}
        type="file"
        accept=".pdf,application/pdf"
        className="hidden"
        data-testid="file-input"
        aria-label="Open PDF file"
        onChange={onInputChange}
      />
      <UnsavedChangesDialog
        request={unsaved}
        onCancel={() => setUnsaved(null)}
        onDiscard={() => {
          const pending = unsaved;
          setUnsaved(null);
          pending?.proceed();
        }}
      />
      <ExportDialogs />
      <PasswordDialog
        prompt={controller.passwordPrompt}
        onSubmit={controller.submitPassword}
        onCancel={controller.cancelPassword}
      />
    </div>
  );
}
