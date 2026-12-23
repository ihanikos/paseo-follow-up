import { clipText } from "./clip-text";
import { z } from "zod";
import { lazySchema } from "./lazy-schema";

/**
 * Rename title with AI (docs/ai-roles.md#rename-title-with-ai): a short workspace name from what Follow-up already stored.
 * Pure: the name rules, the prompt and the ledger's Undo rules, shared by the worker, the dialog and the tests.
 */

/** How long a name may be: the developer picks both in Settings -> Agents -> Summaries (agents.json `renameWords`, `renameChars`). */
export const NAME_WORDS = { min: 4, max: 10, default: 8 } as const;
export const NAME_CHARS = { min: 20, max: 120, default: 60 } as const;
export type NameLimits = { words: number; chars: number };
export const DEFAULT_NAME_LIMITS: NameLimits = { words: NAME_WORDS.default, chars: NAME_CHARS.default };
const clamp = (n: number | null | undefined, b: { min: number; max: number; default: number }) => typeof n === "number" && Number.isInteger(n) ? Math.min(b.max, Math.max(b.min, n)) : b.default;
/** The limits as used: a missing or out-of-range value falls back to (or is held inside) its bounds. */
export const nameLimits = (saved?: { words?: number | null; chars?: number | null } | null): NameLimits => ({ words: clamp(saved?.words, NAME_WORDS), chars: clamp(saved?.chars, NAME_CHARS) });
/** Suggestions a day (each model run counts, a retry too). Separate from Summaries' cap. */
export const RENAME_DAILY_CAP = 30;
/** How long a rename stays undoable after the toast is gone: the tool's `undo` and the dialog's link. */
export const UNDO_WINDOW_MS = 24 * 60 * 60_000;

/**
 * The rule the dialog states under the field and the prompt gives the model, word for word. checkName enforces it:
 * one rule, stated once.
 */
export const nameRule = (limits: NameLimits = DEFAULT_NAME_LIMITS) => `Start with a verb. Up to ${limits.words} words.`;

const ISSUE_KEY = /^([A-Z][A-Z0-9]{1,9}-\d{1,7})$/;
/** A token that is an issue key, with any punctuation after it ("ABC-12:", "ABC-12,"). */
const keyOf = (token: string) => ISSUE_KEY.exec(token.replace(/[:,;.!?)]+$/, ""))?.[1] ?? null;
const QUOTES = /["`\u201c\u201d\u201e\u00ab\u00bb]|^'|'$|\u2018|\u2019(?=\s|$)|^\u2019/;
/** "feat/x", "fix: x", "chore(x): x": the shapes of a branch or a commit subject, not a name. */
const BRANCH_PREFIX = /^(feat|fix|chore|refactor|docs|test|tests|ci|build|perf|style|wip|hotfix|release)(\([^)]*\))?[:/!]/i;

export type NameRule = "empty" | "characters" | "quotes" | "plain-words" | "leading-key" | "unlinked-key" | "branch-like" | "verb" | "words" | "unchanged";
export type NameCheck = { ok: true; name: string } | { ok: false; reason: string; rule: NameRule };

/** Collapses whitespace and drops one trailing period: a name, not a sentence. */
export function normalizeName(raw: string): string {
  return raw.replace(/\s+/g, " ").trim().replace(/(?<!\.)\.$/, "").trim();
}

/**
 * The one rule for a workspace name (nameRule), for the model's reply and for the developer's edit alike: it starts
 * with a verb, so never with an issue key. `keys`: Linear keys linked to the workspace; only those may appear, inline
 * after the verb ("Verify ABC-123 vendor mismatch"), and a key isn't counted as a word. `current`: the name it has
 * now; the same name is no rename.
 */
export function checkName(raw: string, opts: { keys?: readonly string[]; current?: string | null; limits?: NameLimits } = {}): NameCheck {
  const name = normalizeName(raw);
  const { words: maxWords, chars: maxChars } = opts.limits ?? DEFAULT_NAME_LIMITS;
  if (!name) return { ok: false, rule: "empty", reason: "Give it a name." };
  if (name.length > maxChars) return { ok: false, rule: "characters", reason: `Keep it to ${maxChars} characters (now ${name.length}).` };
  if (QUOTES.test(name)) return { ok: false, rule: "quotes", reason: "Leave out quotes and backticks." };
  if (/[\n\r\t<>{}[\]|\\]/.test(name)) return { ok: false, rule: "plain-words", reason: "Use plain words." };
  const tokens = name.split(" ");
  const lead = keyOf(tokens[0]);
  if (lead) return { ok: false, rule: "leading-key", reason: tokens.length > 1 ? `Start with a verb, not the issue key; put ${lead} after it.` : `Start with a verb, then ${lead} and what the work does.` };
  for (const t of tokens) {
    const key = keyOf(t);
    if (key && !(opts.keys ?? []).includes(key)) return { ok: false, rule: "unlinked-key", reason: `${key} isn't linked to this workspace, so leave it out.` };
  }
  if (BRANCH_PREFIX.test(name) || /\//.test(name) || /^[\w.-]+$/.test(name) && /[-_]/.test(name)) return { ok: false, rule: "branch-like", reason: "Use words, not a branch name." };
  if (!/^\p{L}/u.test(name)) return { ok: false, rule: "verb", reason: "Start with a verb." };
  const words = tokens.filter(t => t && !keyOf(t));
  if (words.length > maxWords) return { ok: false, rule: "words", reason: `Keep it to ${maxWords} words (now ${words.length}).` };
  if (opts.current && opts.current.trim().toLowerCase() === name.toLowerCase()) return { ok: false, rule: "unchanged", reason: "That's the name it has now." };
  return { ok: true, name };
}

/** What the prompt is built from. Stored data only: nothing here reads a chat or loads an agent. */
export type RenameInputs = {
  current: string;
  branch: string | null;
  goal: string | null;
  summary: string | null;
  spec: string | null;
  prs: string[];
  linked: { key: string; title: string | null }[];
  agents: string[];
};

/** Only Linear-style issue keys belong in the name rules and the RPC's bounded keys field, never artifact URLs. */
export const renameIssueKeys = (links: readonly { key: string }[]) => [...new Set(links.map(l => l.key).filter(key => ISSUE_KEY.test(key)))];

/** Repair mechanical model mistakes without spending a second job. Human edits still use checkName unchanged. */
export function normalizeSuggestion(raw: string, keys: readonly string[] = [], limits: NameLimits = DEFAULT_NAME_LIMITS): string {
  let name = raw.replace(/["`\u201c\u201d\u201e\u00ab\u00bb]/g, "").replace(/[\u2018\u2019]/g, "'").replace(/[<>{}\[\]|\\]/g, " ").replace(/\s+/g, " ").trim().replace(/^'+|'+$/g, "");
  name = name.replace(/[.,;:!?\u2026'*)\]}]+$/u, "").trim();
  const allowed = new Set(keys);
  const tokens = name.split(" ").filter(Boolean).flatMap(token => {
    const key = keyOf(token.toUpperCase());
    return key ? allowed.has(key) ? [key] : [] : [token];
  });
  const leading: string[] = [];
  while (tokens.length && keyOf(tokens[0])) leading.push(tokens.shift()!);
  if (tokens.length && leading.length) tokens.splice(1, 0, ...leading);
  if (tokens.length) tokens[0] = tokens[0].replace(/^[^\p{L}]+/u, "");
  const kept: string[] = []; let words = 0;
  for (const token of tokens.filter(Boolean)) {
    if (!keyOf(token) && ++words > limits.words) break;
    if ([...kept, token].join(" ").length > limits.chars) break;
    kept.push(token);
  }
  return kept.join(" ").replace(/[.,;:!?\u2026'*)\]}]+$/u, "").trim();
}

export const RENAME_SYSTEM = "You name software workspaces. Reply with one JSON object only, no prose and no code fence. Use only facts in the material.";

/** Real-shaped examples (anonymised) of how the developer's workspaces read. Each fits the smallest limits the developer can
 * pick (NAME_WORDS.min, NAME_CHARS.min), so the prompt never shows an example its own rule refuses. */
export const NAME_EXAMPLES = [
  "Fix billing retries",
  "Add ABC-1234 export",
];

const clip = (s: string, n: number) => clipText(s.replace(/\s+/g, " ").trim(), n);

/** The prompt, bounded (~3 k chars at most). `rejected`: the last reply and why, for the one retry. */
export function renamePrompt(i: RenameInputs, rejected?: { name: string; reason: string } | null, limits: NameLimits = DEFAULT_NAME_LIMITS): string {
  const keys = renameIssueKeys(i.linked);
  const lines = [
    "Write a short name for this workspace: what the work does, so the developer can tell it apart in a list.",
    `Rule: ${nameRule(limits)} At most ${limits.chars} characters. Sentence case. No quotes, backticks, branch names or trailing punctuation. Return a different name from the current name.`,
    keys.length ? `A linked issue key (${keys.slice(0, 3).join(", ")}) may go inline after the verb when it helps tell the work apart; never first.` : "Don't add an issue key.",
    `Examples of good names:\n${NAME_EXAMPLES.map(e => `- ${e}`).join("\n")}`,
    "",
    `Current name: ${clip(i.current, 120)}`,
    i.branch && `Branch: ${clip(i.branch, 120)}`,
    i.goal && `Goal: ${clip(i.goal, 400)}`,
    i.summary && `Summary: ${clip(i.summary, 400)}`,
    i.spec && `Spec: ${clip(i.spec, 120)}`,
    i.prs.length > 0 && `Pull requests:\n${i.prs.slice(0, 8).map(p => `- ${clip(p, 140)}`).join("\n")}`,
    i.linked.length > 0 && `Linked items:\n${i.linked.slice(0, 6).map(l => `- ${l.key}${l.title ? `: ${clip(l.title, 140)}` : ""}`).join("\n")}`,
    i.agents.length > 0 && `Agent titles:\n${i.agents.slice(0, 8).map(a => `- ${clip(a, 100)}`).join("\n")}`,
    "",
    rejected && `Your last answer "${clip(rejected.name, 100)}" was rejected: ${rejected.reason} Try again.`,
    'Reply: {"name": "<the name>"}',
  ];
  return lines.filter(l => typeof l === "string").join("\n");
}
export const renameReplySchema = lazySchema(() => z.object({ name: z.string() }));

/** One applied rename. `from: null`: the workspace had no title of its own (Paseo's default name), and Undo clears it. */
export const renameEntrySchema = lazySchema(() => z.object({ workspaceId: z.string().max(200), from: z.string().max(300).nullable(), to: z.string().max(300), at: z.string(), by: z.string().max(200) }));
export type RenameEntry = z.infer<typeof renameEntrySchema>;
export const renameFileSchema = lazySchema(() => z.object({
  version: z.literal(1),
  daily: z.object({ date: z.string(), count: z.number().int().nonnegative() }).nullable().default(null),
  entries: z.array(renameEntrySchema).max(500).default([]),
}));
export type RenameFile = z.infer<typeof renameFileSchema>;
export const EMPTY_RENAME_FILE: RenameFile = { version: 1, daily: null, entries: [] };

/** Entries still undoable at `now`. Pruned on every write. */
export const freshEntries = (entries: readonly RenameEntry[], now: number) => entries.filter(e => now - Date.parse(e.at) < UNDO_WINDOW_MS);
/** The newest undoable rename of a workspace. */
export const lastRename = (file: RenameFile, workspaceId: string, now: number): RenameEntry | null =>
  freshEntries(file.entries, now).filter(e => e.workspaceId === workspaceId).at(-1) ?? null;

/**
 * Undo restores the name a rename replaced, only while the workspace still has the name that rename gave it: a later
 * rename (by hand in Paseo, or another one here) is never overwritten. Returns the refusal, or null when Undo may run.
 */
export function undoRefusal(entry: RenameEntry | null, currentTitle: string | null): string | null {
  if (!entry) return "Nothing to undo: no rename in the last 24 hours.";
  if ((currentTitle ?? "") !== entry.to) return "It was renamed again since, so Undo would overwrite that. Rename it by hand instead.";
  return null;
}

export const renameStatusSchema = lazySchema(() => z.object({
  workspaceId: z.string(),
  /** The name shown now (its own title, or Paseo's default name). */
  current: z.string().max(300),
  /** The model's suggestion, when one was asked for. */
  suggestion: z.string().max(300).nullable(),
  /** Linked Linear keys only: allowed inline after the verb. */
  keys: z.array(z.string().max(40)).max(20),
  /** A non-error limit or empty-reply hint; the field remains editable. */
  notice: z.string().max(300).optional(),
  /** The name limits the developer set (Settings -> Agents -> Summaries); optional so an older worker's reply still parses. */
  limits: z.object({ words: z.number().int(), chars: z.number().int() }).optional(),
  /** The newest undoable rename: the dialog's "Undo last rename" link. */
  last: z.object({ from: z.string().max(300), to: z.string().max(300), at: z.string() }).nullable(),
}));
export type RenameStatus = z.infer<typeof renameStatusSchema>;
export const renameResultSchema = lazySchema(() => z.object({ workspaceId: z.string(), title: z.string().max(300), previous: z.string().max(300), undone: z.boolean() }));
export type RenameResult = z.infer<typeof renameResultSchema>;
