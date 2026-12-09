import { TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

export interface UnsavedChangesRequest {
  /** What happens after confirming, e.g. `open "report.pdf"`. */
  action: 'open' | 'close';
  fileName: string | null;
}

/** Asks before replacing or closing a document with unsaved edits. */
export function UnsavedChangesDialog({
  request,
  onDiscard,
  onCancel,
}: {
  request: UnsavedChangesRequest | null;
  onDiscard: () => void;
  onCancel: () => void;
}) {
  return (
    <Dialog open={request !== null} onOpenChange={(open) => !open && onCancel()}>
      <DialogContent data-testid="unsaved-changes-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <TriangleAlert aria-hidden="true" className="size-4 text-amber-600" /> Discard unsaved
            changes?
          </DialogTitle>
          <DialogDescription>
            {request?.action === 'open'
              ? `Opening ${request.fileName ? `“${request.fileName}”` : 'another file'} discards the edits you have not exported.`
              : 'Closing the document discards the edits you have not exported.'}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel} data-testid="unsaved-cancel">
            Keep editing
          </Button>
          <Button onClick={onDiscard} data-testid="unsaved-discard">
            {request?.action === 'open' ? 'Discard and open' : 'Discard and close'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
