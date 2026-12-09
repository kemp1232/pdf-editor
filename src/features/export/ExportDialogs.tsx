import {
  CircleAlert,
  CircleCheck,
  Download,
  Eye,
  ImageDown,
  Loader2,
  ShieldAlert,
  X,
} from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle';
import { useEditorStore } from '@/stores/editor-store';
import { exportController, useExportState } from './browser-export';
import type { ExportController, ExportStep, ReadyExport } from './export-controller';
import { ExportPreview } from './ExportPreview';
import {
  DEFAULT_IMAGE_DPI,
  downloadExtension,
  IMAGE_DPI_CHOICES,
  withExtension,
  type ExportFormat,
  type ImagePages,
} from './image-export';

const FORMAT_LABELS: Record<ExportFormat, string> = { pdf: 'PDF', png: 'PNG', jpeg: 'JPEG' };

const TOAST_MS = 4000;

/** Every dialog of the export flow plus the success toast, driven by the export store. */
export function ExportDialogs({
  controller = exportController,
}: {
  controller?: ExportController;
}) {
  const step = useExportState((s) => s.step);
  return (
    <>
      <SignedDialog open={step.kind === 'confirm-signed'} controller={controller} />
      <ProblemsDialog step={step} controller={controller} />
      {step.kind === 'ready' && (
        <SaveDialog key={step.documentId} ready={step} controller={controller} />
      )}
      <ExportToast controller={controller} />
    </>
  );
}

function SignedDialog({ open, controller }: { open: boolean; controller: ExportController }) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && controller.cancel()}>
      <DialogContent data-testid="signed-export-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldAlert aria-hidden="true" className="size-5 text-amber-600" /> This PDF is
            digitally signed
          </DialogTitle>
          <DialogDescription>
            Saving your edits changes the signed content, so the digital signatures in the exported
            file will no longer be valid. The original file is not changed.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => controller.cancel()} data-testid="signed-cancel">
            Cancel
          </Button>
          <Button onClick={() => void controller.confirmSigned()} data-testid="signed-confirm">
            Export anyway
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Blocked (one reason per operation) or failed exports. */
function ProblemsDialog({ step, controller }: { step: ExportStep; controller: ExportController }) {
  const open = step.kind === 'blocked' || step.kind === 'failed';
  return (
    <Dialog open={open} onOpenChange={(next) => !next && controller.cancel()}>
      <DialogContent data-testid="export-error-dialog" className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CircleAlert aria-hidden="true" className="size-5 text-red-600" />
            {step.kind === 'blocked'
              ? 'Some edits cannot be saved'
              : 'The PDF could not be exported'}
          </DialogTitle>
          <DialogDescription>
            {step.kind === 'blocked'
              ? 'Nothing was downloaded. Change or undo these edits, then try again.'
              : 'Nothing was downloaded.'}
          </DialogDescription>
        </DialogHeader>
        {step.kind === 'blocked' && (
          <ul
            data-testid="export-problems"
            className="flex max-h-64 flex-col gap-2 overflow-y-auto text-sm"
          >
            {step.problems.map((problem, i) => (
              <li
                key={`${problem.opId}-${problem.code}-${i}`}
                data-testid="export-problem"
                data-op-id={problem.opId}
                data-code={problem.code}
                className="rounded-md border border-red-200 bg-red-50 px-3 py-2"
              >
                <div className="font-medium text-neutral-900">{problem.subject}</div>
                <div className="text-red-800">{problem.message}</div>
              </li>
            ))}
          </ul>
        )}
        {step.kind === 'failed' && (
          <p role="alert" data-testid="export-error" className="text-sm text-red-800">
            {step.message}
          </p>
        )}
        <DialogFooter>
          <Button onClick={() => controller.cancel()} data-testid="export-error-close">
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * File name (prefilled `<name>-edited.pdf`), format (PDF, or the pages as PNG/JPEG images),
 * optional preview, then Download.
 */
function SaveDialog({ ready, controller }: { ready: ReadyExport; controller: ExportController }) {
  const [name, setName] = useState(ready.defaultFileName);
  const [format, setFormat] = useState<ExportFormat>('pdf');
  const [pages, setPages] = useState<ImagePages>('current');
  const [dpi, setDpi] = useState<number>(DEFAULT_IMAGE_DPI);
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const pagesId = useId();
  const dpiId = useId();
  const pageCount = useEditorStore((s) => s.document?.pageCount ?? 0);
  const currentPage = useEditorStore((s) => s.currentPage);
  const image = format !== 'pdf';
  const busy = ready.imageBusy;
  const fileCount = image && pages === 'all' ? pageCount : 1;

  // The extension follows the format and page choice (.pdf, .png, .jpg or .zip).
  const updateExtension = (nextFormat: ExportFormat, nextPages: ImagePages) => {
    const count = nextFormat !== 'pdf' && nextPages === 'all' ? pageCount : 1;
    setName((current) => withExtension(current, downloadExtension(nextFormat, count)));
  };

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (busy) return;
    if (format === 'pdf') controller.download(name);
    else void controller.downloadImages(name, { format, pages, dpi });
  };

  return (
    <Dialog open onOpenChange={(next) => !next && !busy && controller.cancel()}>
      <DialogContent
        data-testid="export-dialog"
        className={ready.previewOpen ? 'max-w-4xl' : 'max-w-md'}
        onOpenAutoFocus={(event) => {
          // Focus the name with the base name selected (the extension stays).
          event.preventDefault();
          const input = inputRef.current;
          if (!input) return;
          input.focus();
          const dot = input.value.toLowerCase().lastIndexOf('.pdf');
          input.setSelectionRange(0, dot > 0 ? dot : input.value.length);
        }}
      >
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>
              {ready.previewOpen ? 'Preview of the exported PDF' : 'Download'}
            </DialogTitle>
            <DialogDescription>
              {ready.unchanged
                ? 'There are no edits: the original file is saved unchanged.'
                : 'The edited PDF was created and checked. Choose a format and a file name.'}
            </DialogDescription>
          </DialogHeader>
          {ready.previewOpen && <ExportPreview bytes={ready.bytes} />}
          <div className="grid gap-1.5">
            <span className="text-sm font-medium text-neutral-800">Format</span>
            <ToggleGroup
              type="single"
              value={format}
              aria-label="Download format"
              data-testid="export-format"
              className="w-fit"
              onValueChange={(value) => {
                if (value !== 'pdf' && value !== 'png' && value !== 'jpeg') return;
                setFormat(value);
                updateExtension(value, pages);
              }}
              disabled={busy}
            >
              {(Object.keys(FORMAT_LABELS) as ExportFormat[]).map((value) => (
                <ToggleGroupItem
                  key={value}
                  value={value}
                  data-testid={`export-format-${value}`}
                  className="px-3"
                >
                  {FORMAT_LABELS[value]}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
          {image && (
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <label htmlFor={pagesId} className="text-sm font-medium text-neutral-800">
                  Pages
                </label>
                <select
                  id={pagesId}
                  data-testid="export-image-pages"
                  value={pages}
                  disabled={busy}
                  onChange={(e) => {
                    const next = e.target.value === 'all' ? 'all' : 'current';
                    setPages(next);
                    updateExtension(format, next);
                  }}
                  className="h-9 rounded-md border border-neutral-300 bg-white px-2 text-sm"
                >
                  <option value="current">Current page ({currentPage + 1})</option>
                  <option value="all">All pages ({pageCount})</option>
                </select>
              </div>
              <div className="grid gap-1.5">
                <label htmlFor={dpiId} className="text-sm font-medium text-neutral-800">
                  Resolution
                </label>
                <select
                  id={dpiId}
                  data-testid="export-image-dpi"
                  value={dpi}
                  disabled={busy}
                  onChange={(e) => setDpi(Number(e.target.value))}
                  className="h-9 rounded-md border border-neutral-300 bg-white px-2 text-sm"
                >
                  {IMAGE_DPI_CHOICES.map((choice) => (
                    <option key={choice} value={choice}>
                      {choice} dpi
                    </option>
                  ))}
                </select>
              </div>
              <p className="col-span-2 text-xs text-neutral-600" data-testid="export-image-note">
                {fileCount > 1
                  ? `Saves a ZIP file with one ${FORMAT_LABELS[format]} image per page.`
                  : `Saves the page as a ${FORMAT_LABELS[format]} image.`}{' '}
                Images are pictures of the pages: their text cannot be searched or edited.
              </p>
            </div>
          )}
          <div className="grid gap-1.5">
            <label htmlFor={inputId} className="text-sm font-medium text-neutral-800">
              File name
            </label>
            <Input
              id={inputId}
              ref={inputRef}
              data-testid="export-file-name"
              value={name}
              spellCheck={false}
              autoComplete="off"
              disabled={busy}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          {ready.warnings.length > 0 && (
            <ul
              data-testid="export-warnings"
              className="flex flex-col gap-1 text-xs text-amber-800"
            >
              {ready.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => controller.cancel()}
              disabled={busy}
              data-testid="export-cancel"
            >
              Cancel
            </Button>
            <Button
              variant="outline"
              onClick={() => controller.setPreviewOpen(!ready.previewOpen)}
              disabled={busy}
              data-testid="export-preview-toggle"
              aria-pressed={ready.previewOpen}
            >
              {ready.previewOpen ? <X aria-hidden="true" /> : <Eye aria-hidden="true" />}
              {ready.previewOpen ? 'Hide preview' : 'Preview export'}
            </Button>
            <Button type="submit" disabled={busy} data-testid="export-download">
              {busy ? (
                <Loader2 aria-hidden="true" className="animate-spin" />
              ) : image ? (
                <ImageDown aria-hidden="true" />
              ) : (
                <Download aria-hidden="true" />
              )}
              {busy ? 'Rendering…' : `Download ${FORMAT_LABELS[format]}`}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ExportToast({ controller }: { controller: ExportController }) {
  const toast = useExportState((s) => s.toast);
  const hasDocument = useEditorStore((s) => s.document !== null);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => controller.dismissToast(), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast, controller]);
  if (!toast || !hasDocument) return null;
  return (
    <div
      role="status"
      data-testid="toast"
      data-kind={toast.kind}
      className="fixed right-4 bottom-14 z-50 flex items-center gap-2 rounded-md bg-neutral-900 px-4 py-2 text-sm text-white shadow-lg"
    >
      {toast.kind === 'success' ? (
        <CircleCheck aria-hidden="true" className="size-4 text-emerald-400" />
      ) : (
        <CircleAlert aria-hidden="true" className="size-4 text-red-400" />
      )}
      {toast.message}
    </div>
  );
}

/** Spinner shown over the workspace while an export is being built. */
export function ExportProgress() {
  const running = useExportState((s) => s.step.kind === 'running');
  if (!running) return null;
  return (
    <div
      role="status"
      data-testid="export-progress"
      className="absolute inset-x-0 top-3 z-10 mx-auto flex w-fit items-center gap-2 rounded-full bg-neutral-900 px-4 py-1.5 text-sm text-white shadow"
    >
      <Loader2 aria-hidden="true" className="size-4 animate-spin" /> Preparing the PDF…
    </div>
  );
}
