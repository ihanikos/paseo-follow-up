/**
 * Checks that start by themselves: `later` runs a box's check `ms` after its text last changed, each box on its own
 * clock, and the checks go one after the other. A box typed in again while its check waits its turn is checked once,
 * when its own clock runs out.
 */
export function inTurn<K extends string>(check: (box: K) => Promise<void>, ms: number) {
  const timers = new Map<K, ReturnType<typeof setTimeout>>();
  let turn: Promise<void> = Promise.resolve();
  const hold = (box: K) => { clearTimeout(timers.get(box)); timers.delete(box); };
  const now = (box: K) => {
    hold(box);
    turn = turn.then(() => timers.has(box) ? undefined : check(box)).catch(() => undefined);
  };
  return {
    now,
    later(box: K, ready: boolean) { hold(box); if (ready) timers.set(box, setTimeout(() => now(box), ms)); },
    stop() { for (const box of [...timers.keys()]) hold(box); },
  };
}
