/** Serializes async tasks: each runs after the previous one settles. */
export interface TaskQueue {
  run<T>(fn: () => Promise<T>): Promise<T>;
  /** Number of tasks queued or running. */
  readonly pending: number;
}

export function createQueue(): TaskQueue {
  let tail: Promise<unknown> = Promise.resolve();
  let pending = 0;
  return {
    run<T>(fn: () => Promise<T>): Promise<T> {
      pending++;
      const p = tail.then(fn, fn);
      tail = p.then(
        () => void pending--,
        () => void pending--,
      );
      return p;
    },
    get pending() {
      return pending;
    },
  };
}
