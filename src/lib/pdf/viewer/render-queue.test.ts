import { describe, expect, it } from 'vitest';
import { RenderJobCancelledError, RenderQueue, type RenderJob } from './render-queue';

function controllable(log: string[], name: string) {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const job: RenderJob & { finish(): void } = {
    promise: new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    }),
    cancel: () => {
      log.push(`cancel ${name}`);
      const e = new Error('cancelled');
      e.name = 'RenderingCancelledException';
      reject(e);
    },
    finish: () => resolve(),
  };
  return {
    job,
    start: () => {
      log.push(`start ${name}`);
      return job;
    },
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('RenderQueue', () => {
  it('runs at most `concurrency` jobs and starts the next when one finishes', async () => {
    const log: string[] = [];
    const queue = new RenderQueue(2);
    const a = controllable(log, 'a');
    const b = controllable(log, 'b');
    const c = controllable(log, 'c');
    queue.schedule(a.start);
    queue.schedule(b.start);
    const tc = queue.schedule(c.start);
    expect(log).toEqual(['start a', 'start b']);
    expect(queue.queuedCount).toBe(1);
    a.job.finish();
    await tick();
    expect(log).toEqual(['start a', 'start b', 'start c']);
    c.job.finish();
    await expect(tc.done).resolves.toBeUndefined();
  });

  it('starts higher-priority (lower number) jobs first', async () => {
    const log: string[] = [];
    const queue = new RenderQueue(1);
    const first = controllable(log, 'first');
    queue.schedule(first.start, 0);
    queue.schedule(controllable(log, 'thumb').start, 1);
    queue.schedule(controllable(log, 'page').start, 0);
    first.job.finish();
    await tick();
    expect(log).toEqual(['start first', 'start page']);
  });

  it('cancelling a queued job removes it without starting it', async () => {
    const log: string[] = [];
    const queue = new RenderQueue(1);
    const a = controllable(log, 'a');
    queue.schedule(a.start);
    const t = queue.schedule(controllable(log, 'b').start);
    t.cancel();
    await expect(t.done).rejects.toBeInstanceOf(RenderJobCancelledError);
    a.job.finish();
    await tick();
    expect(log).toEqual(['start a']);
  });

  it('cancelling a running job forwards to the job and frees the slot', async () => {
    const log: string[] = [];
    const queue = new RenderQueue(1);
    const t = queue.schedule(controllable(log, 'a').start);
    queue.schedule(controllable(log, 'b').start);
    t.cancel();
    await expect(t.done).rejects.toMatchObject({ name: 'RenderingCancelledException' });
    await tick();
    expect(log).toEqual(['start a', 'cancel a', 'start b']);
  });

  it('cancelling a finished job does nothing', async () => {
    const log: string[] = [];
    const queue = new RenderQueue(1);
    const a = controllable(log, 'a');
    const t = queue.schedule(a.start);
    a.job.finish();
    await t.done;
    t.cancel();
    expect(log).toEqual(['start a']);
  });

  it('a job that throws on start is rejected and does not block the queue', async () => {
    const log: string[] = [];
    const queue = new RenderQueue(1);
    const bad = queue.schedule(() => {
      throw new Error('no page');
    });
    await expect(bad.done).rejects.toThrow('no page');
    queue.schedule(controllable(log, 'b').start);
    expect(log).toEqual(['start b']);
  });
});
