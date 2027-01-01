// Types for scripts/big-workspace-rules.mjs (what a big workspace may cost beside a small one).
export interface Cost { commits: number; renders: number; long: number; calls: number; models: number; restyled: number; pushes: number; reads: number; bytes: number }
export interface Traffic { reads: Record<string, number>; bytes: Record<string, number> }
export interface Readings {
  rounds: (Cost & { size: "small" | "big"; phase: "open" | "idle" | "scroll" })[];
  bursts: Cost[];
  first: Traffic;
  reload: Traffic & { list: { name: string; since: number | null }[] };
}
export const HOME_MODEL_MARK: string;
export const LIMITS: Record<"renders" | "calls" | "restyled" | "reads" | "bytes" | "long", { times: number; more: number; what: string }>;
export const RESUME_SHARE: number;
export const START_BYTES: number;
export const NOT_AT_START: string[];
export function readsIn(asked: { name: string; input?: { reads?: { name: string }[] } | null }[]): Record<string, number>;
export function judge(readings: Readings): string[];
export function table(readings: Readings): string;
