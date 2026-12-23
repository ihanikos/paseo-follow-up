/**
 * Runs each piece of work after the one asked for before it, whatever each has to read first, so the last change a
 * developer makes is the last one written (a-click-draws-in-its-frame, invariant 1143). A failure never stops the next.
 */
export function inTurn(): <T>(work: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return work => { const run = tail.then(work); tail = run.catch(() => undefined); return run; };
}
