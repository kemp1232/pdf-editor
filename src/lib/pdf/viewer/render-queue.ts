/**
 * Limits how many PDF.js renders run at once. Visible pages (priority 0) start before
 * thumbnails (priority 1). Cancelling a queued job removes it; cancelling a running job
 * forwards to its own cancel (PDF.js RenderTask.cancel).
 */
export interface RenderJob {
  promise: Promise<void>;
  cancel(): void;
}

export class RenderJobCancelledError extends Error {
  constructor() {
    super('Render job cancelled.');
    this.name = 'RenderJobCancelledError';
  }
}

export interface RenderTicket {
  /** Settles when the job finishes; rejects with the job error or RenderJobCancelledError. */
  done: Promise<void>;
  cancel(): void;
}

interface Entry {
  start: () => RenderJob;
  priority: number;
  order: number;
  running: RenderJob | null;
  cancelled: boolean;
  finished: boolean;
  resolve: () => void;
  reject: (error: unknown) => void;
}

export class RenderQueue {
  private readonly queued: Entry[] = [];
  private running = 0;
  private order = 0;

  constructor(private readonly concurrency = 2) {}

  get activeCount(): number {
    return this.running;
  }

  get queuedCount(): number {
    return this.queued.length;
  }

  schedule(start: () => RenderJob, priority = 0): RenderTicket {
    let resolve!: () => void;
    let reject!: (error: unknown) => void;
    const done = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const entry: Entry = {
      start,
      priority,
      order: this.order++,
      running: null,
      cancelled: false,
      finished: false,
      resolve,
      reject,
    };
    this.queued.push(entry);
    this.queued.sort((a, b) => a.priority - b.priority || a.order - b.order);
    this.pump();
    return {
      done,
      cancel: () => {
        if (entry.cancelled || entry.finished) return;
        entry.cancelled = true;
        if (entry.running) {
          entry.running.cancel();
        } else {
          const index = this.queued.indexOf(entry);
          if (index >= 0) this.queued.splice(index, 1);
          entry.reject(new RenderJobCancelledError());
        }
      },
    };
  }

  private pump(): void {
    while (this.running < this.concurrency) {
      const entry = this.queued.shift();
      if (!entry) return;
      let job: RenderJob;
      try {
        job = entry.start();
      } catch (error) {
        entry.reject(error);
        continue;
      }
      entry.running = job;
      this.running++;
      job.promise
        .then(
          () => {
            entry.finished = true;
            entry.resolve();
          },
          (error: unknown) => {
            entry.finished = true;
            entry.reject(error);
          },
        )
        .finally(() => {
          this.running--;
          this.pump();
        });
    }
  }
}
