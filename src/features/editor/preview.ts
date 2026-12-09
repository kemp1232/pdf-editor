/**
 * Engine-rendered preview of committed edits. After the op list changes (and no drag or
 * resize gesture is running) the controller waits briefly, asks the engine worker to
 * apply every valid op to the original bytes, opens the result with PDF.js and lets the
 * pages that carry ops render from it; other pages keep rendering from the original.
 * The preview is therefore exactly what an export writes.
 *
 * Ops the engine rejects are marked invalid (their issues go to the store) and left out
 * of the next attempt, so one bad op does not hide the others. When the whole document
 * fails (e.g. verification), the last good preview stays.
 */
import type { StoreApi } from 'zustand/vanilla';
import type { PdfDocumentLike } from '@/features/document/session';
import type { EditOperation, EngineDocument, OpIssue } from '@/lib/pdf/engine/types';
import type { EditorStore } from '@/stores/editor-store';
import { opSignature } from './edit-ops';

export interface PreviewPdfHandle {
  promise: Promise<PdfDocumentLike>;
  destroy(): Promise<void>;
}

export type OpenPreviewPdf = (bytes: Uint8Array) => PreviewPdfHandle;

/** Where an edited page renders from; `key` changes when the page's ops change. */
export interface PreviewSource {
  pdf: PdfDocumentLike;
  key: string;
}

export const PREVIEW_DELAY_MS = 200;
/** Previous PDF.js documents kept alive while their pages are being re-rendered. */
const RETAINED_DOCUMENTS = 2;
const MAX_ROUNDS = 4;

function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

/** Cache key of a page's preview: the signature of the ops on that page. */
export function pagePreviewKey(ops: readonly EditOperation[], pageIndex: number): string {
  return hash(
    ops
      .filter((op) => op.pageIndex === pageIndex)
      .map(opSignature)
      .join('\n'),
  );
}

export class PreviewController {
  private sources = new Map<number, PreviewSource>();
  private readonly listeners = new Set<() => void>();
  private readonly handles: PreviewPdfHandle[] = [];
  private readonly invalid = new Map<string, { signature: string; issues: OpIssue[] }>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private seq = 0;
  private unsubscribe: (() => void) | null = null;
  private disposed = false;
  private idle: Promise<void> = Promise.resolve();

  constructor(
    private readonly engine: () => EngineDocument | null,
    private readonly store: StoreApi<EditorStore>,
    private readonly openPdf: OpenPreviewPdf,
    private readonly delayMs = PREVIEW_DELAY_MS,
  ) {}

  /** Starts following the store; may be called again after `dispose` (React StrictMode). */
  start(): void {
    if (this.unsubscribe) return;
    this.disposed = false;
    this.unsubscribe = this.store.subscribe((state, previous) => {
      if (state.gesture) return;
      if (state.ops !== previous.ops || previous.gesture !== null) this.schedule();
    });
    if (this.store.getState().ops.length > 0) this.schedule();
  }

  /** The preview source of a page, or null to render the original. */
  source(pageIndex: number): PreviewSource | null {
    return this.sources.get(pageIndex) ?? null;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Resolves once the scheduled preview update (if any) has finished. For tests. */
  async settled(): Promise<void> {
    while (this.timer !== null) await new Promise((r) => setTimeout(r, this.delayMs));
    await this.idle;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.seq++;
    this.sources = new Map();
    for (const handle of this.handles.splice(0)) void handle.destroy();
  }

  private schedule(): void {
    if (this.disposed) return;
    this.seq++;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.idle = this.run(this.seq).catch(() => {
        if (!this.isStale(this.seq)) {
          this.store.getState().setProcessing('error', 'The preview could not be updated.');
        }
      });
    }, this.delayMs);
  }

  private isStale(seq: number): boolean {
    return this.disposed || seq !== this.seq;
  }

  private invalidIssues(): OpIssue[] {
    return [...this.invalid.values()].flatMap((entry) => entry.issues);
  }

  private async run(seq: number): Promise<void> {
    const engine = this.engine();
    if (!engine) return;
    const state = this.store.getState();
    const ops = state.ops;
    // Forget rejections of ops that were changed or removed since (they are retried).
    for (const [id, entry] of this.invalid) {
      const op = ops.find((o) => o.id === id);
      if (!op || opSignature(op) !== entry.signature) this.invalid.delete(id);
    }
    if (ops.length === 0) {
      this.setSources(new Map());
      state.setOpIssues([]);
      state.setProcessing('idle');
      return;
    }

    state.setProcessing('applying');
    let attempt = ops.filter((op) => !this.invalid.has(op.id));
    for (let round = 0; round < MAX_ROUNDS; round++) {
      if (attempt.length === 0) {
        this.setSources(new Map());
        this.finish(seq, [], null);
        return;
      }
      const result = await engine.apply(attempt);
      if (this.isStale(seq)) return;
      if (result.bytes) {
        const opened = await this.publish(result.bytes, attempt, seq);
        if (this.isStale(seq)) return;
        this.finish(seq, result.issues, opened ? null : 'The preview could not be rendered.');
        return;
      }
      const rejected = result.issues.filter((i) => i.severity === 'error' && i.opId !== 'document');
      if (rejected.length === 0) {
        const reason = result.issues.find((i) => i.severity === 'error')?.message ?? null;
        this.finish(seq, result.issues, reason ?? 'The edits could not be applied.');
        return;
      }
      for (const issue of rejected) {
        const op = attempt.find((o) => o.id === issue.opId);
        if (!op) continue;
        this.invalid.set(op.id, {
          signature: opSignature(op),
          issues: result.issues.filter((i) => i.opId === op.id),
        });
      }
      attempt = attempt.filter((op) => !this.invalid.has(op.id));
    }
    this.finish(seq, [], 'The edits could not be applied.');
  }

  private finish(seq: number, issues: OpIssue[], error: string | null): void {
    if (this.isStale(seq)) return;
    const state = this.store.getState();
    state.setOpIssues([...issues, ...this.invalidIssues()]);
    state.setProcessing(error ? 'error' : 'idle', error);
  }

  private async publish(
    bytes: Uint8Array,
    applied: readonly EditOperation[],
    seq: number,
  ): Promise<boolean> {
    const handle = this.openPdf(bytes);
    let pdf: PdfDocumentLike;
    try {
      pdf = await handle.promise;
    } catch {
      void handle.destroy();
      return false;
    }
    if (this.isStale(seq)) {
      void handle.destroy();
      return true;
    }
    const pages = new Set(applied.map((op) => op.pageIndex));
    const next = new Map<number, PreviewSource>();
    for (const pageIndex of pages) {
      // The key only changes with the page's own ops, so an unchanged page keeps its
      // rendered canvas (later renders use the newest document).
      next.set(pageIndex, { pdf, key: pagePreviewKey(applied, pageIndex) });
    }
    this.handles.push(handle);
    while (this.handles.length > RETAINED_DOCUMENTS) {
      const old = this.handles.shift();
      if (old) void old.destroy();
    }
    this.setSources(next);
    return true;
  }

  private setSources(next: Map<number, PreviewSource>): void {
    const changed =
      next.size !== this.sources.size ||
      [...next].some(([page, source]) => this.sources.get(page) !== source);
    this.sources = next;
    if (changed) for (const listener of this.listeners) listener();
  }
}
