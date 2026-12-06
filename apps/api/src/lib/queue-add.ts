import type { JobsOptions } from "bullmq";

/**
 * Adding a BullMQ job without risking a hung request.
 *
 * `Queue.add()` first waits for the Redis connection. If Redis has not been
 * reachable since the process started, that wait never settles: it neither
 * resolves nor rejects, so `await queue.add()` hangs the request and a
 * surrounding `catch` never runs. Any add that something waits for must go
 * through `addJob`. Fire-and-forget adds (`void queue.add().catch()`) are fine.
 *
 * A timed-out add is not cancelled: BullMQ may still deliver it once Redis is
 * back. Callers must tolerate that, by using a stable `jobId` or an idempotent
 * worker.
 */
export const QUEUE_ADD_TIMEOUT_MS = 2000;

export class QueueUnavailableError extends Error {
  readonly statusCode = 503;
  readonly code = "QUEUE_UNAVAILABLE";
  constructor() {
    super("Background processing is temporarily unavailable. Please try again in a moment.");
    this.name = "QueueUnavailableError";
  }
}

/** The response body for a job that could not be queued. */
export const QUEUE_UNAVAILABLE_BODY = {
  error: "QUEUE_UNAVAILABLE",
  code: "QUEUE_UNAVAILABLE",
  message: new QueueUnavailableError().message,
};

interface AddableQueue<T> {
  add(name: string, data: unknown, opts?: JobsOptions): Promise<T>;
}

/** Add a job, or throw `QueueUnavailableError` if it fails or takes too long. */
export async function addJob<T>(
  queue: AddableQueue<T>,
  name: string,
  data: unknown,
  opts?: JobsOptions,
  timeoutMs: number = QUEUE_ADD_TIMEOUT_MS,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new QueueUnavailableError()), timeoutMs);
  });
  try {
    // `race` also handles a rejection that arrives after the timeout, so it can
    // never surface as an unhandled rejection.
    return await Promise.race([queue.add(name, data, opts), timeout]);
  } catch (err) {
    if (err instanceof QueueUnavailableError) throw err;
    console.warn(`[queues] could not add "${name}":`, (err as Error).message);
    throw new QueueUnavailableError();
  } finally {
    clearTimeout(timer);
  }
}
