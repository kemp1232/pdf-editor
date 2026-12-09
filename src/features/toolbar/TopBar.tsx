import {
  Download,
  FileText,
  FolderOpen,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
  Redo2,
  Undo2,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Hint } from '@/components/ui/tooltip';
import { formatBytes } from '@/config/limits';
import { GranularityControl } from '@/features/editor/GranularityControl';
import { useExportState } from '@/features/export/browser-export';
import { editorStore, selectCanRedo, selectCanUndo, useEditorStore } from '@/stores/editor-store';

export interface TopBarProps {
  onOpen: () => void;
  onClose: () => void;
  onExport: () => void;
}

/** Top toolbar: app name, Open PDF, file name (dirty dot), undo / redo, Download PDF. */
export function TopBar({ onOpen, onClose, onExport }: TopBarProps) {
  const document = useEditorStore((s) => s.document);
  const loading = useEditorStore((s) => s.status === 'loading');
  const sidebarOpen = useEditorStore((s) => s.sidebarOpen);
  const toggleSidebar = useEditorStore((s) => s.toggleSidebar);
  const dirty = useEditorStore((s) => s.dirty);
  const canUndo = useEditorStore(selectCanUndo);
  const canRedo = useEditorStore(selectCanRedo);
  const exporting = useExportState((s) => s.step.kind === 'running');
  const exportBusy = useExportState((s) => s.step.kind !== 'idle');
  const sidebarLabel = sidebarOpen ? 'Hide thumbnails' : 'Show thumbnails';

  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-neutral-200 bg-white px-3">
      {document && (
        <Hint label={sidebarLabel}>
          <Button
            variant="ghost"
            size="icon"
            onClick={toggleSidebar}
            aria-label={sidebarLabel}
            aria-pressed={sidebarOpen}
            data-testid="sidebar-toggle"
          >
            {sidebarOpen ? <PanelLeftClose /> : <PanelLeftOpen />}
          </Button>
        </Hint>
      )}
      <div className="flex items-center gap-2 pr-1">
        <FileText aria-hidden="true" className="size-5 text-neutral-700" />
        <h1 className="text-sm font-semibold tracking-tight">PDF Editor</h1>
      </div>
      <Hint label="Open a PDF" shortcut="Ctrl+O">
        <Button
          variant={document ? 'outline' : 'default'}
          size="sm"
          onClick={onOpen}
          disabled={loading || exporting}
        >
          <FolderOpen aria-hidden="true" /> Open PDF
        </Button>
      </Hint>
      <div className="mx-1 h-5 w-px shrink-0 bg-neutral-200" aria-hidden="true" />
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {document ? (
          <>
            <span
              data-testid="file-name"
              className="truncate text-sm font-medium text-neutral-800"
              title={document.fileName}
            >
              {document.fileName}
            </span>
            {dirty && (
              <span
                data-testid="dirty-indicator"
                role="img"
                aria-label="Unsaved changes"
                title="Unsaved changes"
                className="size-2 shrink-0 rounded-full bg-amber-500"
              />
            )}
            <span className="shrink-0 text-xs text-neutral-500">
              {formatBytes(document.fileSize)}
            </span>
          </>
        ) : (
          <span className="text-sm text-neutral-500">No document</span>
        )}
      </div>
      {document && (
        <>
          <GranularityControl />
          <div className="mx-1 h-5 w-px shrink-0 bg-neutral-200" aria-hidden="true" />
          <Hint label="Undo" shortcut="Ctrl+Z">
            <Button
              variant="ghost"
              size="icon"
              data-testid="undo"
              aria-label="Undo"
              aria-keyshortcuts="Control+Z"
              disabled={!canUndo || exportBusy}
              onClick={() => editorStore.getState().undo()}
            >
              <Undo2 />
            </Button>
          </Hint>
          <Hint label="Redo" shortcut="Ctrl+Shift+Z">
            <Button
              variant="ghost"
              size="icon"
              data-testid="redo"
              aria-label="Redo"
              aria-keyshortcuts="Control+Shift+Z Control+Y"
              disabled={!canRedo || exportBusy}
              onClick={() => editorStore.getState().redo()}
            >
              <Redo2 />
            </Button>
          </Hint>
          <Hint label="Download the edited PDF" shortcut="Ctrl+S">
            <Button
              size="sm"
              data-testid="download"
              aria-keyshortcuts="Control+S"
              onClick={onExport}
              disabled={exportBusy}
              aria-busy={exporting}
              className="ml-1"
            >
              {exporting ? (
                <Loader2 aria-hidden="true" className="animate-spin" />
              ) : (
                <Download aria-hidden="true" />
              )}
              Download PDF
            </Button>
          </Hint>
          <Hint label="Close document">
            <Button
              variant="ghost"
              size="icon"
              onClick={onClose}
              aria-label="Close document"
              disabled={exporting}
            >
              <X />
            </Button>
          </Hint>
        </>
      )}
    </header>
  );
}
