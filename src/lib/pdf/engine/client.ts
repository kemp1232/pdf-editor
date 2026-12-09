/**
 * Main-thread client of the engine Web Worker. `EngineClient` implements the
 * `EngineDocument` interface over a promise RPC (rpc.ts), so later chunks use it exactly
 * like an in-process engine document. One worker serves one document; `dispose()`
 * terminates it and rejects every pending call.
 */
import {
  deserializeError,
  type EngineMethod,
  type EngineRequest,
  type EngineResponse,
  type EngineResults,
} from './rpc';
import type {
  ApplyResult,
  DocumentInfo,
  EditOperation,
  EngineDocument,
  FontPlan,
  GlyphSpan,
  MeasureTarget,
  OpIssue,
  PageTextModel,
  TextStyle,
} from './types';

/** The subset of the Worker API the client needs (lets tests use an in-process fake). */
export interface WorkerLike {
  postMessage(message: unknown, transfer: Transferable[]): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<EngineResponse>) => void): void;
  addEventListener(type: 'error', listener: (event: ErrorEvent) => void): void;
  terminate(): void;
}

export type WorkerFactory = () => WorkerLike;

export class EngineDisposedError extends Error {
  constructor() {
    super('The PDF engine was closed.');
    this.name = 'EngineDisposedError';
  }
}

export function createEngineWorker(): WorkerLike {
  return new Worker(new URL('../../../workers/engine.worker.ts', import.meta.url), {
    type: 'module',
    name: 'pdf-engine',
  });
}

type RequestBody<M extends EngineMethod> = Omit<
  Extract<EngineRequest, { method: M }>,
  'id' | 'method'
>;

interface Pending {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
}

export class EngineRpc {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private failure: Error | null = null;

  constructor(private readonly worker: WorkerLike) {
    worker.addEventListener('message', (event) => this.onMessage(event.data));
    worker.addEventListener('error', (event) => {
      event.preventDefault?.();
      this.fail(new Error('The PDF engine could not be started.'));
    });
  }

  call<M extends EngineMethod>(
    method: M,
    body: RequestBody<M>,
    transfer: Transferable[] = [],
  ): Promise<EngineResults[M]> {
    if (this.failure) return Promise.reject(this.failure);
    const id = this.nextId++;
    return new Promise<EngineResults[M]>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      try {
        this.worker.postMessage({ id, method, ...body }, transfer);
      } catch (error) {
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error('The PDF engine request failed.'));
      }
    });
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  /** Rejects every pending and future call with `error` and terminates the worker. */
  fail(error: Error): void {
    if (this.failure) return;
    this.failure = error;
    for (const { reject } of this.pending.values()) reject(error);
    this.pending.clear();
    this.worker.terminate();
  }

  private onMessage(response: EngineResponse): void {
    const entry = this.pending.get(response.id);
    if (!entry) return;
    this.pending.delete(response.id);
    if (response.ok) entry.resolve(response.result);
    else entry.reject(deserializeError(response.error));
  }
}

export class EngineClient implements EngineDocument {
  private disposed = false;

  private constructor(
    private readonly rpc: EngineRpc,
    readonly info: DocumentInfo,
  ) {}

  /**
   * Opens `bytes` in a new engine worker. A copy of the bytes is transferred, so the
   * caller's array stays intact.
   */
  static async open(
    bytes: Uint8Array,
    options: { createWorker?: WorkerFactory; fontBaseUrl?: string } = {},
  ): Promise<EngineClient> {
    const rpc = new EngineRpc((options.createWorker ?? createEngineWorker)());
    const copy = bytes.slice();
    try {
      const info = await rpc.call(
        'open',
        { bytes: copy, fontBaseUrl: options.fontBaseUrl ?? '/' },
        [copy.buffer],
      );
      return new EngineClient(rpc, info);
    } catch (error) {
      rpc.fail(new EngineDisposedError());
      throw error;
    }
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  extractPage(pageIndex: number): Promise<PageTextModel> {
    return this.rpc.call('extractPage', { pageIndex });
  }

  planFont(
    pageIndex: number,
    spans: GlyphSpan[] | null,
    text: string,
    style: TextStyle,
  ): Promise<FontPlan> {
    return this.rpc.call('planFont', { pageIndex, spans, text, style });
  }

  measure(
    text: string,
    style: TextStyle,
    plan: FontPlan,
    target: MeasureTarget | null = null,
  ): Promise<{ width: number; ascent: number; descent: number }> {
    return this.rpc.call('measure', { text, style, plan, target });
  }

  validate(ops: EditOperation[]): Promise<OpIssue[]> {
    return this.rpc.call('validate', { ops });
  }

  apply(ops: EditOperation[]): Promise<ApplyResult> {
    return this.rpc.call('apply', { ops });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.rpc.fail(new EngineDisposedError());
  }
}
