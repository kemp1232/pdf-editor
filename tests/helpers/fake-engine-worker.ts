/**
 * In-process stand-in for the engine Web Worker. Messages go through structuredClone with
 * their transfer lists, so detached buffers behave as they would across a real worker.
 */
import type { WorkerLike } from '@/lib/pdf/engine/client';
import {
  createEngineRequestHandler,
  type EngineRequest,
  type EngineResponse,
  type OpenEngine,
} from '@/lib/pdf/engine/rpc';

export class FakeEngineWorker implements WorkerLike {
  readonly requests: EngineRequest[] = [];
  terminated = false;
  /** When set, requests with this method are held until `release()` is called. */
  holdMethod: EngineRequest['method'] | null = null;
  private held: EngineRequest[] = [];
  private readonly messageListeners: ((event: MessageEvent<EngineResponse>) => void)[] = [];
  private readonly errorListeners: ((event: ErrorEvent) => void)[] = [];
  private readonly handler: ReturnType<typeof createEngineRequestHandler>;

  constructor(openEngine: OpenEngine) {
    this.handler = createEngineRequestHandler(openEngine);
  }

  addEventListener(type: 'message', listener: (event: MessageEvent<EngineResponse>) => void): void;
  addEventListener(type: 'error', listener: (event: ErrorEvent) => void): void;
  addEventListener(
    type: 'message' | 'error',
    listener: ((event: MessageEvent<EngineResponse>) => void) | ((event: ErrorEvent) => void),
  ): void {
    if (type === 'message') {
      this.messageListeners.push(listener as (event: MessageEvent<EngineResponse>) => void);
    } else {
      this.errorListeners.push(listener as (event: ErrorEvent) => void);
    }
  }

  postMessage(message: unknown, transfer: Transferable[]): void {
    if (this.terminated) return;
    const request = structuredClone(message, { transfer }) as EngineRequest;
    this.requests.push(request);
    if (this.holdMethod === request.method) this.held.push(request);
    else void this.process(request);
  }

  async release(): Promise<void> {
    const held = this.held;
    this.held = [];
    await Promise.all(held.map((r) => this.process(r)));
  }

  emitError(): void {
    const event = { preventDefault() {}, message: 'boom' } as unknown as ErrorEvent;
    for (const listener of this.errorListeners) listener(event);
  }

  terminate(): void {
    this.terminated = true;
  }

  private async process(request: EngineRequest): Promise<void> {
    const { response, transfer } = await this.handler.handle(request);
    if (this.terminated) return;
    const data = structuredClone(response, { transfer });
    for (const listener of this.messageListeners) {
      listener({ data } as MessageEvent<EngineResponse>);
    }
  }
}
