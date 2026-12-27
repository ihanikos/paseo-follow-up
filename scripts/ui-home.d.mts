// Types for tests that import scripts/ui-home.mjs (the scenes' shared row and text matchers).
/** A PR row's accessible name as client/stacks.tsx draws it ("Pull request #142: …", a GitLab "Merge request !41: …"). */
export function prRowName(n: number, options?: { gitlab?: boolean }): RegExp;
/** Today's headline as the daily message draws it: the stored headline plus `withNeeds`'s optional clause. */
export function drawnHeadline(line: string): RegExp;
/** Paseo's sidebar "Show more" ("Show N more" since Paseo 0.21). */
export const SHOW_MORE: RegExp;
export const homeUrl: (origin: string, serverId: string) => string;
export const CATCH_UP_ENTRY: RegExp;
export function openHome(page: unknown, options?: Record<string, unknown>): Promise<unknown>;
export function assertHome(page: unknown, options?: Record<string, unknown>): Promise<unknown>;
export function homeRow(page: unknown, title: string, options?: Record<string, unknown>): Promise<unknown>;
export function openHomeRow(page: unknown, title: string, options?: Record<string, unknown>): Promise<unknown>;
export function openCatchUp(page: unknown, options?: Record<string, unknown>): Promise<unknown>;
export function sidebarGap(): { x: number; y: number } | null;
