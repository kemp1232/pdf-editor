import {
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Loader2,
  Maximize,
  MoveHorizontal,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Hint } from '@/components/ui/tooltip';
import { ZOOM } from '@/config/limits';
import { useExportState } from '@/features/export/browser-export';
import { cn } from '@/lib/utils';
import { useEditorStore } from '@/stores/editor-store';
import { editStatus } from './edit-status';
import { formatZoom } from '@/features/viewer/zoom';

/** Bottom bar: page navigation, selection and editing status, zoom controls. */
export function StatusBar() {
  const pageCount = useEditorStore((s) => s.document?.pageCount ?? 0);
  const currentPage = useEditorStore((s) => s.currentPage);
  const zoom = useEditorStore((s) => s.zoom);
  const fitMode = useEditorStore((s) => s.fitMode);
  const goToPage = useEditorStore((s) => s.goToPage);
  const zoomIn = useEditorStore((s) => s.zoomIn);
  const zoomOut = useEditorStore((s) => s.zoomOut);
  const resetZoom = useEditorStore((s) => s.resetZoom);
  const setFitMode = useEditorStore((s) => s.setFitMode);

  return (
    <footer className="flex h-11 shrink-0 items-center justify-between gap-4 border-t border-neutral-200 bg-white px-3 text-sm">
      <nav aria-label="Page navigation" className="flex shrink-0 items-center gap-1">
        <Hint label="Previous page" side="top">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => goToPage(currentPage - 1)}
            disabled={currentPage <= 0}
            aria-label="Previous page"
          >
            <ChevronLeft />
          </Button>
        </Hint>
        <PageInput
          key={currentPage}
          currentPage={currentPage}
          pageCount={pageCount}
          onGo={goToPage}
        />
        <span className="text-neutral-600" data-testid="page-indicator">
          <span className="sr-only">Page {currentPage + 1} </span>/ {pageCount}
        </span>
        <Hint label="Next page" side="top">
          <Button
            variant="ghost"
            size="icon"
            onClick={() => goToPage(currentPage + 1)}
            disabled={currentPage >= pageCount - 1}
            aria-label="Next page"
          >
            <ChevronRight />
          </Button>
        </Hint>
      </nav>
      <div className="flex min-w-0 flex-1 items-center justify-center gap-4">
        <SelectionStatus />
        <EditStatus />
      </div>
      <div role="group" aria-label="Zoom" className="flex shrink-0 items-center gap-1">
        <Hint label="Zoom out" shortcut="Ctrl+-" side="top">
          <Button
            variant="ghost"
            size="icon"
            onClick={zoomOut}
            disabled={zoom <= ZOOM.min}
            aria-label="Zoom out"
            aria-keyshortcuts="Control+-"
          >
            <ZoomOut />
          </Button>
        </Hint>
        <Hint label="Reset zoom to 100%" shortcut="Ctrl+0" side="top">
          <Button
            variant="ghost"
            size="sm"
            onClick={resetZoom}
            className="w-16 tabular-nums"
            aria-label={`Zoom ${formatZoom(zoom)}, reset to 100%`}
            data-testid="zoom-level"
          >
            {formatZoom(zoom)}
          </Button>
        </Hint>
        <Hint label="Zoom in" shortcut="Ctrl+=" side="top">
          <Button
            variant="ghost"
            size="icon"
            onClick={zoomIn}
            disabled={zoom >= ZOOM.max}
            aria-label="Zoom in"
            aria-keyshortcuts="Control+="
          >
            <ZoomIn />
          </Button>
        </Hint>
        <div className="mx-1 h-5 w-px bg-neutral-200" aria-hidden="true" />
        <Hint label="Fit the page width to the window" side="top">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setFitMode('width')}
            aria-pressed={fitMode === 'width'}
            className={cn(fitMode === 'width' && 'bg-neutral-100')}
          >
            <MoveHorizontal aria-hidden="true" /> Fit width
          </Button>
        </Hint>
        <Hint label="Fit the whole page in the window" side="top">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setFitMode('page')}
            aria-pressed={fitMode === 'page'}
            className={cn(fitMode === 'page' && 'bg-neutral-100')}
          >
            <Maximize aria-hidden="true" /> Fit page
          </Button>
        </Hint>
        <Hint label="Reset zoom to 100%" shortcut="Ctrl+0" side="top">
          <Button
            variant="ghost"
            size="icon"
            onClick={resetZoom}
            aria-label="Reset zoom"
            data-testid="zoom-reset"
            aria-keyshortcuts="Control+0"
          >
            <RotateCcw />
          </Button>
        </Hint>
      </div>
    </footer>
  );
}

/** What is selected (unit kind and font), or why the clicked text cannot be edited. */
function SelectionStatus() {
  const selection = useEditorStore((s) => s.selection);
  const notice = useEditorStore((s) => s.notice);
  const editing = useEditorStore((s) => s.mode === 'edit');

  return (
    <div
      role="status"
      data-testid="selection-status"
      data-state={notice ? 'unsupported' : selection ? (editing ? 'editing' : 'selected') : 'none'}
      className="flex min-w-0 shrink items-center gap-1.5 truncate text-neutral-600"
    >
      {notice ? (
        <>
          <CircleAlert aria-hidden="true" className="size-4 shrink-0 text-amber-600" />
          <span className="truncate" title={notice.message}>
            Not editable: {notice.message}
          </span>
        </>
      ) : selection ? (
        <span className="truncate">
          {selection.label}
          {editing && ' · Editing'}
        </span>
      ) : null}
    </div>
  );
}

/** No edits / N unsaved edits / Saved / Processing / errors. */
function EditStatus() {
  const exporting = useExportState((s) => s.step.kind === 'running');
  const documentId = useEditorStore((s) => s.document?.id ?? null);
  const savedFileName = useExportState((s) =>
    s.saved && s.saved.documentId === documentId ? s.saved.fileName : null,
  );
  const processing = useEditorStore((s) => s.processing.status);
  const status = useEditorStore((s) => {
    const { state, text } = editStatus(s, exporting, savedFileName);
    return `${state}\n${text}`;
  });
  const [state = 'none', text = ''] = status.split('\n');
  return (
    <div
      role="status"
      data-testid="edit-status"
      data-state={state}
      className={cn(
        'flex min-w-0 shrink-0 items-center gap-1.5 text-neutral-600',
        state === 'error' && 'text-red-700',
        state === 'unsaved' && 'text-amber-800',
      )}
    >
      {/* `preview-status` reports the engine preview (chunk D tests wait on it). */}
      <span data-testid="preview-status" data-status={processing} className="contents">
        {state === 'processing' ? (
          <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
        ) : state === 'error' ? (
          <CircleAlert aria-hidden="true" className="size-3.5 shrink-0" />
        ) : state === 'saved' ? (
          <CircleCheck aria-hidden="true" className="size-3.5 shrink-0 text-emerald-600" />
        ) : null}
        <span className="truncate" title={text}>
          {text}
        </span>
      </span>
    </div>
  );
}

function PageInput({
  currentPage,
  pageCount,
  onGo,
}: {
  currentPage: number;
  pageCount: number;
  onGo: (pageIndex: number) => void;
}) {
  const [draft, setDraft] = useState(String(currentPage + 1));

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    const value = Number.parseInt(draft, 10);
    if (Number.isFinite(value) && value >= 1 && value <= pageCount) onGo(value - 1);
    else setDraft(String(currentPage + 1));
  };

  return (
    <form onSubmit={submit} className="flex items-center">
      <Input
        aria-label="Page number"
        data-testid="page-input"
        inputMode="numeric"
        className="h-8 w-12 px-1 text-center tabular-nums"
        value={draft}
        onChange={(e) => setDraft(e.target.value.replace(/[^0-9]/g, ''))}
        onBlur={() => submit()}
        onFocus={(e) => e.target.select()}
      />
    </form>
  );
}
