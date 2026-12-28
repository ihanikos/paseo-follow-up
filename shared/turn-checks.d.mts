// Types for shared/turn-checks.mjs (plain JS: scripts/build.mjs inlines it into the agent hook).
export type DueLine = { id: string; key: string; revision: number; dueAt: string; line: string };
export type NudgeReceipt = Record<string, { key: string; revision: number; count: number; at: string }>;
/** A tool that only reads or loads schemas: it never makes a turn "changed" (sync-only-after-a-changing-turn). */
export const READ_ONLY_TOOL: RegExp;
export function isAskInput(input: unknown): boolean;
export function readOnlyCommand(command: unknown): boolean;
export function readOnlyCall(tool: unknown, input: unknown): boolean;
/** The turn's tool calls, one per callId: the finished copy decides (a-turn-end-check-reads-only-its-turn). */
export function turnCalls(items: readonly unknown[] | null | undefined): unknown[];
export function pickNudges<E extends DueLine>(entries: readonly E[], receipt: NudgeReceipt, now: number): { lines: string[]; receipt: NudgeReceipt };
export type TurnEndFacts = {
  /** The session runs with Follow-up's tools off (an-explicit-off-is-respected): no continuation at all. */
  toolsOff?: boolean;
  /** Who decides: the Stop hook (in the turn) or Paseo's turn-end event (a queued message). */
  trigger: "hook" | "event";
  /** The agent's role in a tracked workspace, or null outside one. */
  role: "main" | "contributor" | "recovery" | null;
  /** A root agent (launched with FOLLOW_UP_BRIEF; every tracked main is one). */
  root: boolean;
  /** The inbox and its nudge are on, and no permission prompt is showing. */
  nudgeOn: boolean;
  /** The turn changed something worth syncing. */
  changed: boolean;
  /** It changed the developer's report without touching the work: an ask_question, a record_answer, a task or batch update (reportCall). */
  reportChanged?: boolean;
  /** It called sync_workspace after the change. */
  synced: boolean;
  needsYouCalled: boolean;
  askedElsewhere: boolean;
  /** Only the outside run's file moved this turn (bookkeepingTurn): no sync reminder and no nudge. */
  bookkeeping?: boolean;
  /** The event trigger only: the developer started this turn. */
  developerTurn?: boolean | null;
  due?: readonly DueLine[];
  receipt?: NudgeReceipt;
  now: number;
  /** Invariant 280: questions the agent's card links, still open after the developer's free text this turn. */
  stillOpen?: readonly string[];
  /** coordination: tasks handed to this agent (scopes.json owners), the owned ones that came due, and their receipt. */
  ownerTasks?: readonly OwnedLine[];
  ownerDue?: readonly DueLine[];
  ownerReceipt?: OwnerReceipt;
  /** The turn told another agent where work stands (isAgentReport). */
  reported?: boolean;
  /**
   * Invariant 921: the Follow-up tools this session can call now (sessionToolsFor); a part whose tool isn't here is
   * never said. Null or absent: not recorded, the role alone decides.
   */
  tools?: readonly string[] | null;
  /** When the turn started (ms); 0 when the hook never saw it. */
  startedAt?: number;
  /** pr-events-go-to-the-pr-owner: the main agent's roll-up (scopes.json) and the key it last heard. */
  rollup?: { line: string; prs: Record<string, string>; done?: Record<string, string>; merged?: Record<string, string> } | null;
  /** Each PR's state the agent last heard, by the roll-up or by its own watch. */
  /** the-task-is-the-report: the task updates the main agent hasn't heard (freshUpdates). */
  updates?: readonly { key: string; line: string }[];
  rollupSaid?: Record<string, string> | null;
  /** 876.2: the finished-task keys the agent already heard counted (the receipt's `done`). */
  rollupDoneSaid?: Record<string, unknown> | null;
  /** 876.4: the merged PRs the agent already heard of (the receipt's `merged`). */
  rollupMergedSaid?: Record<string, unknown> | null;
  /** a-nudge-checks-the-leaf-first: the main agent's list of tasks nothing moves (scopes.json `nothingMoving`) and what it last heard. */
  nothingMoving?: readonly NothingMovingEntry[] | null;
  nothingMovingSaid?: NothingMovingReceipt | null;
  /** 985.2: tasks Follow-up closed that this agent owns or is linked to (scopes.json `closed`), and what it already heard. */
  closed?: readonly ClosedEntry[] | null;
  closedSaid?: ClosedReceipt | null;
  /** every-developer-turn-has-a-disposition: the developer's request that started this turn, whether a call disposed of it, and the turn last named. */
  developerAsk?: { turn: string; at: number } | null;
  disposed?: boolean;
  dispositionSaid?: string | null;
  /** The switch's dry run: the turn is logged for the shadow instead of said. */
  dispositionDry?: boolean;
};
export type OwnedLine = { workspaceId: string; id: string; updatedAt: string | null; line: string };
export type OwnerLineReceipt = Record<string, { updatedAt: string | null; count: number; at: string }>;
export type OwnerReceipt = { lines?: OwnerLineReceipt; due?: NudgeReceipt };
export type OwnerDecision = { lines: string[]; due: string[]; receipt: { lines: OwnerLineReceipt; due: NudgeReceipt } | null };
export type NothingMovingEntry = { id: string; key: string; line: string };
export type NothingMovingReceipt = { at?: string; said?: Record<string, string> };
export const NOTHING_MOVING_EVERY_MS: number;
export const NOTHING_MOVING_KEEP_MS: number;
export const NOTHING_MOVING_MAX: number;
export function pickNothingMoving(entries: readonly NothingMovingEntry[] | null | undefined, receipt: NothingMovingReceipt | null | undefined, now: number): { lines: string[]; receipt: { at: string; said: Record<string, string> } | null };
export function nothingMovingBlock(lines: readonly string[], native: boolean): string;
export type ClosedEntry = { key: string; line: string };
export type ClosedReceipt = { said?: Record<string, string> };
export const CLOSED_KEEP_MS: number;
export function pickClosed(entries: readonly ClosedEntry[] | null | undefined, receipt: ClosedReceipt | null | undefined, now: number): { lines: string[]; receipt: { said: Record<string, string> } | null };
export function closedBlock(lines: readonly string[]): string;
export type TurnEndDecision = { sync: boolean; nudge: boolean; /** Invariant 921: the nudge names update_obligation only when the session has it. */ nudgeTasks?: boolean; due: string[]; receipt: NudgeReceipt | null; stillOpen: readonly string[]; owner?: OwnerDecision; rollup?: string | null; updates?: readonly { key: string; line: string }[]; moving?: { lines: string[]; receipt: { at: string; said: Record<string, string> } | null }; closed?: { lines: string[]; receipt: { said: Record<string, string> } | null }; disposition?: { turn: string; at: number } | null; shadow?: { turn: string; at: number } | null; any: boolean };
export function isAgentReport(tool: unknown, input: unknown): boolean;
export function pickOwnerLines(tasks: readonly OwnedLine[], receipt: OwnerLineReceipt, startedAt: number, now: number): { lines: string[]; receipt: OwnerLineReceipt };
export function ownerBlock(owner: OwnerDecision, native: boolean): string;
export const REPORT_CALL: RegExp;
export function reportCall(text: unknown): boolean;
export function answerPrompt(text: unknown): boolean;
export function developerPrompt(text: unknown): boolean;
export function turnEndDecision(f: TurnEndFacts): TurnEndDecision;
export type TurnPart = "sync" | "nudge" | "due" | "stillOpen";
export const PART_TOOLS: Readonly<Record<TurnPart, string>>;
export function hasPartTool(tools: readonly string[] | null | undefined, part: TurnPart): boolean;
type RecordRole = "main" | "contributor" | "recovery" | "untracked";
/** hook-state/tools-<agent>.json (invariant 921): what each role can call, what it lacks against a fresh session (policy applied), the roles already told. */
export type SessionToolsRecord = { byRole: Partial<Record<RecordRole, string[]>>; missing?: Partial<Record<RecordRole, string[]>>; told?: string[];
  /** False from the open of a session with native tools and the bridge until one of the tools is called (invariant 1378). */
  proven?: false };
export function toolsUnproven(record: unknown): boolean;
export function unprovenLine(d: Pick<TurnEndDecision, TurnPart>, provider: string | null | undefined): string | null;
export function restartNoticeFor(record: unknown, role: "main" | "contributor" | "recovery" | null, options?: { inbox?: boolean; native?: boolean }): { text: string; told: string[] } | null;
export function sessionToolsFor(record: unknown, role: "main" | "contributor" | "recovery" | null): string[] | null;
export function dueBlock(lines: readonly string[], native: boolean): string;
export function turnEndMessage(d: TurnEndDecision, native?: boolean, unproven?: boolean, provider?: string | null): string;
export function statusPaths(text: string | null | undefined): string[];
export type TurnPrint = { run: { size: number; mtimeMs: number } | null; tree: string | null };
export type TreeIo = { exists(path: string): Promise<boolean>; git(top: string): Promise<string | null>; stat(path: string): Promise<{ size: number; mtimeMs: number } | null>; hash(text: string): string; dirname(path: string): string; join(...parts: string[]): string };
export function treeFingerprint(cwd: string | null | undefined, io: TreeIo): Promise<string | null>;
export const TREE_GIT_TIMEOUT_MS: number;
export const RUN_ABSENT: { readonly size: -1; readonly mtimeMs: -1 };
export function runStat(file: string, stat: (file: string) => Promise<{ size: number; mtimeMs: number }>): Promise<{ size: number; mtimeMs: number } | null>;
export function bookkeepingTurn(before: TurnPrint | null | undefined, after: TurnPrint | null | undefined, followToolRan: boolean): boolean;
export function handoffBrief(tool: unknown, input: unknown): string | null;
export const BRIEF_SCAN_CHARS: number;
export function idWords(text: string): string[];
export function namesAnyTask(text: string, ids: readonly string[] | undefined): boolean;
export function unlinkedHandoff(tool: unknown, input: unknown, tasks: unknown, workspaceId: string | null, owned: readonly { id?: unknown }[]): boolean;
export function developerText(raw: unknown): string | null;
export function developerAsk(words: unknown): { ask: boolean; why: "" | "empty" | "done" | "ack" | "question" | "short" };
export function turnId(agentId: string, startedAt: number): string;
export function disposingCall(tool: unknown, input: unknown, tasks: readonly string[] | null | undefined): boolean;
export function clearedTurn(tool: unknown, input: unknown): string | null;
export type PendingDisposition = { turn: string; at: string; words: string };
export const DISPOSITION_MAX: number;
export const DISPOSITION_KEEP_MS: number;
export function pickDisposition(file: { pending?: unknown } | null | undefined, change: { add?: PendingDisposition; clear?: string | null }, now: number): { pending: PendingDisposition[] };
export function openWork(tool: unknown, input: unknown): "handoff" | "background" | "pr" | "scheduled" | "asked" | null;
export function promisesLater(text: unknown): boolean;
/** 876.2: the finished-task keys in the roll-up the agent hasn't heard counted. */
export function freshUpdates<U extends { key: string; line: string }>(list: readonly U[] | null | undefined, said: { said?: Record<string, unknown> } | null | undefined, sent: { keys?: Record<string, unknown> } | null | undefined): U[];
export function namedUpdates<U extends { key: string; line: string }>(fresh: readonly U[]): U[];
export function updatesReceipt(list: readonly { key: string }[] | null | undefined, said: { said?: Record<string, string> } | null | undefined, fresh: readonly { key: string }[], now: number): { said: Record<string, string>; at: string };
export function freshDone(rollup: { done?: Record<string, string> } | null | undefined, heard: Record<string, unknown> | null | undefined): number;
/** a-count-never-costs-a-turn (876.2): the count for the next prompt's hook text, and the receipt to save with it. */
export function promptDone(role: string | null | undefined, rollup: { done?: Record<string, string>; merged?: Record<string, string> } | null | undefined, heard: RollupReceipt | null | undefined): { line: string | null; receipt: (RollupReceipt & { prs: Record<string, string>; at: number }) | null };
export type RollupReceipt = { prs?: Record<string, string>; done?: Record<string, string>; merged?: Record<string, string>; at?: number };
/** 876.4: the merged PRs the agent hasn't heard of, and the one way the roll-up receipt is written. */
export function freshMerges(rollup: { merged?: Record<string, string> } | null | undefined, heard: Record<string, unknown> | null | undefined): string[];
export function rollupReceipt(heard: RollupReceipt | null | undefined, said: RollupReceipt, now: number): RollupReceipt & { prs: Record<string, string>; at: number };
type OpenAsk = { id: string | null; title: string; options?: readonly string[] };
export function touchedAsks(words: string | null, asks: readonly OpenAsk[]): string[];
export function settledAsks(touched: readonly string[], asks: readonly OpenAsk[], reply: string | null): { settled: string[]; kept: string[]; left: string[]; unseen: string[] };
export type AskCounts = { turns: number; touching: number; settled: number; kept: number; left: number; unseen: number };
export function countAsks(file: unknown, day: string, add: Partial<AskCounts>): { version: 1; days: Record<string, AskCounts> };
