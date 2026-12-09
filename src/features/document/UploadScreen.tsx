import { AlertCircle, FileUp, Loader2 } from 'lucide-react';
import { useState, type DragEvent } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { LIMITS, formatBytes } from '@/config/limits';
import { cn } from '@/lib/utils';
import type { DocumentError } from './validate-file';

export interface UploadScreenProps {
  /** Opens the (hidden) file picker. */
  onBrowse: () => void;
  onFile: (file: File) => void;
  loadingFileName: string | null;
  error: DocumentError | null;
}

export function hasDraggedFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files');
}

export function UploadScreen({ onBrowse, onFile, loadingFileName, error }: UploadScreenProps) {
  const [dragging, setDragging] = useState(false);
  const loading = loadingFileName !== null;

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setDragging(false);
    const file = event.dataTransfer.files[0];
    if (file && !loading) onFile(file);
  };

  return (
    <div className="flex h-full items-center justify-center overflow-auto p-8">
      <div className="flex w-full max-w-xl flex-col gap-4">
        <div
          data-testid="drop-zone"
          onDragEnter={(e) => {
            if (hasDraggedFiles(e)) setDragging(true);
          }}
          onDragOver={(e) => {
            if (!hasDraggedFiles(e)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
            setDragging(true);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
          }}
          onDrop={onDrop}
          className={cn(
            'flex flex-col items-center gap-4 rounded-xl border-2 border-dashed bg-white px-8 py-14 text-center transition-colors',
            dragging ? 'border-neutral-900 bg-neutral-50' : 'border-neutral-300',
          )}
        >
          {loading ? (
            <>
              <Loader2 aria-hidden="true" className="size-10 animate-spin text-neutral-500" />
              <p role="status" className="text-sm text-neutral-700">
                Opening <span className="font-medium">{loadingFileName}</span>…
              </p>
            </>
          ) : (
            <>
              <FileUp aria-hidden="true" className="size-10 text-neutral-400" />
              <div className="space-y-1">
                <h2 className="text-lg font-semibold">Open a PDF to start</h2>
                <p className="text-sm text-neutral-600">
                  Drag and drop a PDF here, or choose a file. It never leaves your computer.
                </p>
              </div>
              <Button onClick={onBrowse}>Choose PDF file</Button>
              <p className="text-xs text-neutral-500">
                Up to {formatBytes(LIMITS.maxFileBytes)} and {LIMITS.maxPages} pages.
              </p>
            </>
          )}
        </div>
        {error && (
          <Alert variant="destructive" role="alert" data-testid="document-error">
            <AlertCircle aria-hidden="true" />
            <div>
              <AlertTitle>The file could not be opened</AlertTitle>
              <AlertDescription>{error.message}</AlertDescription>
            </div>
          </Alert>
        )}
      </div>
    </div>
  );
}
