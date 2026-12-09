import { AlertCircle, AlertTriangle, Info, Loader2, Lock, X } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { useShallow } from 'zustand/react/shallow';
import { Button } from '@/components/ui/button';
import { selectEditingAvailability, useEditorStore } from '@/stores/editor-store';

/** Banners under the top bar: load errors, signature warning and editing availability. */
export function DocumentNotices() {
  const document = useEditorStore((s) => s.document);
  const error = useEditorStore((s) => s.error);
  const dismissError = useEditorStore((s) => s.dismissError);
  const availability = useEditorStore(useShallow(selectEditingAvailability));
  if (!document) return null;

  const engine = document.engine;
  const warnings = engine.status === 'ready' ? engine.info.warnings : [];
  const signed = engine.status === 'ready' && engine.info.signed;

  return (
    <div className="flex shrink-0 flex-col gap-2 border-b border-neutral-200 bg-neutral-50 px-3 py-2 empty:hidden">
      {error && (
        <Alert variant="destructive" role="alert" data-testid="document-error" className="py-2">
          <AlertCircle aria-hidden="true" />
          <AlertDescription className="flex-1">{error.message}</AlertDescription>
          <Button
            variant="ghost"
            size="icon"
            className="-my-1 size-6"
            onClick={dismissError}
            aria-label="Dismiss"
          >
            <X />
          </Button>
        </Alert>
      )}
      {signed && (
        <Alert variant="warning" role="status" data-testid="signed-warning" className="py-2">
          <AlertTriangle aria-hidden="true" />
          <AlertDescription>
            {warnings[0] ??
              'This document is digitally signed. Saving changes will invalidate the signature.'}
          </AlertDescription>
        </Alert>
      )}
      {!availability.editable && availability.reason && (
        <Alert variant="info" role="status" data-testid="not-editable-notice" className="py-2">
          {document.passwordProtected ? <Lock aria-hidden="true" /> : <Info aria-hidden="true" />}
          <AlertDescription>
            <span className="font-medium">View only.</span> {availability.reason}
          </AlertDescription>
        </Alert>
      )}
      {engine.status === 'pending' && (
        <p role="status" className="flex items-center gap-2 text-xs text-neutral-500">
          <Loader2 aria-hidden="true" className="size-3 animate-spin" /> Analysing document text…
        </p>
      )}
    </div>
  );
}
