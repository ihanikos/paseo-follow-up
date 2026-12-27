// Types for shared/features.mjs (plain JS: scripts/build.mjs inlines it into the agent hook and the stdio bridge).
export type FeatureId = "dispatch" | "prs" | "compass" | "overseer" | "ranker" | "summaries" | "progress" | "wait" | "tasks" | "coordination" | "task-links" | "task-movers" | "task-nudges" | "task-updates" | "landed-closes" | "turn-dispositions" | "parked-wakes" | "issues" | "slack";
/** Where each feature's switch lives in Settings; tests/features-contract.test.ts holds it to FEATURES. */
export type FeatureCategory = "new" | "brief" | "agents" | "reviewers";
export type FeatureGate = { id: string; kind: "background" | "data" | "surface"; where: string; guards?: string[]; what: string };
export type Feature = { id: FeatureId; label: string; category: FeatureCategory; /** The switch this one is a part of. */ part?: FeatureId; store: "display" | "agents"; field: string;
  default: boolean | "install"; does: string; off: string; tools: string[]; gates: FeatureGate[] };
export type FeatureState = { id: FeatureId; label: string; category: Feature["category"]; on: boolean; does: string; off: string };
export const FEATURES: Feature[];
export const FEATURE_IDS: FeatureId[];
export const FEATURE_CATEGORIES: FeatureCategory[];
export function featureById(id: string): Feature | null;
export function featureParts(id: FeatureId): Feature[];
export function featureOfGate(gate: string): Feature | null;
export function featureOn(id: FeatureId, values: unknown, install?: "fresh" | "existing" | null): boolean;
export function featureStates(o: { display: unknown; agents: unknown; install?: "fresh" | "existing" | null }): FeatureState[];
export function featureToolsOff(values: unknown, agents?: unknown): string[];
export function featureOffMessage(id: FeatureId): string;
