import { Lock } from 'lucide-react';
import { useState, type FormEvent } from 'react';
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
import type { PasswordReason } from '@/lib/pdf/viewer/pdfjs';

export interface PasswordPrompt {
  /** Unique per prompt, so the field is cleared after a wrong password. */
  id: number;
  fileName: string;
  reason: PasswordReason;
}

export interface PasswordDialogProps {
  prompt: PasswordPrompt | null;
  onSubmit: (password: string) => void;
  onCancel: () => void;
}

/** Asks for the password of an encrypted PDF. The file opens read-only either way. */
export function PasswordDialog({ prompt, onSubmit, onCancel }: PasswordDialogProps) {
  return (
    <Dialog
      open={prompt !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      {prompt && (
        <DialogContent>
          <PasswordForm key={prompt.id} prompt={prompt} onSubmit={onSubmit} onCancel={onCancel} />
        </DialogContent>
      )}
    </Dialog>
  );
}

function PasswordForm({
  prompt,
  onSubmit,
  onCancel,
}: {
  prompt: PasswordPrompt;
  onSubmit: (password: string) => void;
  onCancel: () => void;
}) {
  const [password, setPassword] = useState('');
  const incorrect = prompt.reason === 'incorrect';

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (password) onSubmit(password);
  };

  return (
    <form onSubmit={submit} className="grid gap-4">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <Lock aria-hidden="true" className="size-4" /> Password required
        </DialogTitle>
        <DialogDescription>
          &ldquo;{prompt.fileName}&rdquo; is protected. Enter its password to view it. Protected
          PDFs open read-only.
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-2">
        <label htmlFor="pdf-password" className="text-sm font-medium">
          Password
        </label>
        <Input
          id="pdf-password"
          type="password"
          autoComplete="off"
          autoFocus
          value={password}
          aria-invalid={incorrect || undefined}
          aria-describedby={incorrect ? 'pdf-password-error' : undefined}
          onChange={(e) => setPassword(e.target.value)}
        />
        {incorrect && (
          <p id="pdf-password-error" role="alert" className="text-sm text-red-700">
            Incorrect password. Try again.
          </p>
        )}
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={!password}>
          Open
        </Button>
      </DialogFooter>
    </form>
  );
}
