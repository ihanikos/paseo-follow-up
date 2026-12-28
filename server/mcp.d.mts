// Types for the parts of server/mcp.mjs the worker imports (the file itself stays plain JS: it ships as the stdio bridge).
export type ToolTuple = [name: string, description: string, method: string, properties: Record<string, unknown>, required: string[]];
export type ToolSchema = { name: string; description: string; inputSchema: { type: "object"; properties: Record<string, unknown>; required: string[]; additionalProperties: false }; annotations: Record<string, boolean> };
/** Invariant 921: the once-per-role notice that leads a bridge tool result, or null. */
export function restartLead(): Promise<string | null>;
export const tools: ToolTuple[];
export const actionTools: ToolTuple[];
export const overseerTools: ToolTuple[];
export function overseerList(list?: ToolTuple[], off?: string[]): ToolTuple[];
export function withOverseer(list: ToolTuple[], overseer: boolean, acting: boolean, off?: string[]): ToolTuple[];
export const SETUP_ACTIONS: string[];
export const OVERSEER_ACTIONS: string[];
export function toolList(recovery?: boolean, contributor?: boolean, brief?: boolean, briefOnly?: boolean, actions?: boolean, off?: string[]): ToolTuple[];
export function schemas(list: ToolTuple[], workflows?: "graphite" | "github" | "gitlab" | "mixed" | null): ToolSchema[];
export function validate(value: unknown, schema: unknown, path?: string): void;
/** validate for one tool's call, its error ending with one valid example call (errors-teach-with-an-example). */
export function checkArgs(tool: ToolTuple, input: Record<string, unknown>, action?: boolean): void;
/** An invalid-argument message with one valid call of the tool appended; idempotent. */
export function teach(name: string, message: string, action?: boolean): string;
/** One valid call's arguments: TOOL_EXAMPLES, else built from the tool's input schema. Null for an unknown tool. */
export function exampleArgs(name: string): Record<string, unknown> | null;
export function compact(tool: string, input: any, result: any): unknown;
export function callInput(tool: ToolTuple, input: Record<string, unknown>): Record<string, unknown>;
export function describeAction(name: string, description: string, workflows: "graphite" | "github" | "gitlab" | "mixed" | null): string;
/** The action lookup (agent-tools-by-role): find_action and run_action. */
export const lookupTools: ToolTuple[];
/** Which tools each kind of agent lists, and which actions it may run ("all" through the lookup). */
export const ROLE_TOOLS: Record<"main" | "contributor" | "recovery" | "untracked" | "linked", { tools: string[]; actions: "all" | string[] }>;
export function linkedTools(): ToolTuple[];
export function callableTools(recovery?: boolean, contributor?: boolean, brief?: boolean, briefOnly?: boolean, actions?: boolean, off?: string[]): ToolTuple[];
export function renamedOf(list: ToolTuple[]): ToolTuple[];
export function roleActions(role: "main" | "contributor" | "recovery" | "untracked", actions: boolean): string[];
export function findActions(input: { query?: string; names?: string[] }, callable: ToolTuple[], workflows?: "graphite" | "github" | "gitlab" | "mixed" | null): { actions: Array<Record<string, unknown>>; unknown?: string[]; note?: string; next?: string };
export function resolveAction(input: { action?: unknown; args?: Record<string, unknown> }, callable: ToolTuple[]): { tool: ToolTuple; args: Record<string, unknown> };
export function runTool(tool: ToolTuple, input: Record<string, unknown>, callable: ToolTuple[], invoke: (method: string, input: Record<string, unknown>) => Promise<unknown>, workflows?: "graphite" | "github" | "gitlab" | "mixed" | null): Promise<{ name: string; args: Record<string, unknown>; value: any }>;
