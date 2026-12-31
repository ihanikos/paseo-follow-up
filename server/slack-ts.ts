/** Slack's message times are "seconds.micros" text: compared as numbers in two parts, never as floats. */
export function compareTs(a: string, b: string): number {
  const [as, am] = a.split("."), [bs, bm] = b.split(".");
  return Number(as) - Number(bs) || Number(am) - Number(bm);
}
export const isTs = (ts: string): boolean => /^\d{1,12}\.\d{6}$/.test(ts);
export const tsMs = (ts: string): number => Math.floor(Number(ts) * 1000);
/** A time `ms` as Slack writes it. */
export const msTs = (ms: number): string => `${Math.floor(Math.max(0, ms) / 1000)}.${String(Math.floor(Math.max(0, ms) % 1000)).padStart(3, "0")}000`;
export const laterTs = (a: string | null, b: string | null): string | null => a === null ? b : b === null ? a : compareTs(a, b) >= 0 ? a : b;
