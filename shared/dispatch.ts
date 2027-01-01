import { NAME_FROM_MAX } from "./workspace-name";
import { imagesNamed, imageTask, isImageLine, ourLine } from "./images";
import { z } from "zod";
import { imageRefSchema, imageUploadsSchema, MAX_IMAGES } from "./images";
import { classifyLink, isRejected, linearKey, teamOf } from "./linked";
import type { LinearIssue, LinearList } from "./linear-issues";
import { forgeOf, githubRepoOf, parsePrKey, prRef, bareRef } from "./forge";
import { lazySchema } from "./lazy-schema";
import { NO_PROJECT } from "./project-label";
import { NO_PROJECT_ID } from "./settings";
import { issueOrg } from "./issue-workspace";

/**
 * New (internally "dispatch"): start a workspace from a Linear issue, a link or a sentence (docs/dispatch.md).
 *
 * Everything here is pure, so the dialog's preview, an agent's dry run and the real dispatch compute the same thing:
 * - an action is data (`an-action-is-data`): a validated record whose instructions are a template; no action runs code,
 *   and `renderAction` is the one function that turns it into the agent's first message;
 * - `resolveWhere` picks the project and says why, and a guess is drawn as a guess
 *   (`new-never-switches-the-project-silently`);
 * - `titleFor` and `branchFor` name the workspace and its branch.
 */

// ---------- tunables (one constant each, so a decision is one edit) ----------

/** How long Undo (archive what the dispatch created) is offered. Q139: 10 minutes. */
export const UNDO_WINDOW_MS = 10 * 60_000;
/** The same for a start of the Assistant's (an-undo-loses-nothing): the developer may not be looking when it starts. */
export const ASSISTANT_UNDO_MS = 60 * 60_000;
/** A source's text in the instructions (`{body}`) is clipped to this many UTF-8 bytes. */
export const BODY_MAX_BYTES = 4096;
/** An action's instructions template. */
export const INSTRUCTIONS_MAX = 8192;
/** What a person can type in New: the work and the note. */
export const TYPED_PARTS = ["words", "note"] as const;
export const TYPED_PARTS_MAX = TYPED_PARTS.length;
/** Dispatch records kept (the newest; the rest are dropped). */
export const RECORDS_MAX = 50;
/** Actions New keeps (built-ins included): a list the developer writes by hand. */
export const ACTIONS_MAX = 40;
/** A workspace's goal is at most this long (server/discovery.ts cuts the first message there too). */
export const GOAL_MAX = 350;
/** What an action can apply to: an issue-like source and a PR. */
const APPLIES_MAX = 2;
/** A Paseo that can't be reached is tried again after these waits, then every last one (the message queue's rhythm). */
export const RETRY_MS = [15_000, 60_000, 300_000] as const;
/** Learned routing: a team's top project needs at least this many workspaces and this share of the team's. */
export const LEARN_MIN = 2;
export const LEARN_SHARE = 0.7;
export const TITLE_MAX = 60;
export const BRANCH_MAX = 50;
/** The Linear list New shows; the reader itself isn't capped (shared/linear-issues.ts). */
export const LIST_SHOWN = 25;

// ---------- actions ----------

export const ACTION_ICONS = ["git-pull-request", "file-text", "search", "folder-open", "git-branch", "sparkles", "bug", "wrench", "message-square", "play"] as const;
/**
 * `{body}`: the source's text (an issue's description, a PR's body, a typed task), for an action whose agent can't read
 * the tracker itself. `{words}`: the developer's own typed task, empty for an issue, PR or link: those have their own
 * home, and the agent reads them there (the built-ins reference the source, never paste it). `{why}`: why it matters,
 * from Compass (the quote, who said it and when, and its date) when the issue is a Compass suggestion, else empty.
 */
export const PLACEHOLDERS = ["title", "url", "key", "body", "words", "kind", "team", "repo", "base", "branch", "why"] as const;
export type Placeholder = typeof PLACEHOLDERS[number];
export const BUILTIN_IDS = ["pr", "plan", "investigate", "open", "checkout", "task", "as-is"] as const;
export type BuiltinId = typeof BUILTIN_IDS[number];
/** "issue": anything that isn't a pull request (a Linear issue, a GitHub issue, a link, typed text). */
export const APPLIES = ["issue", "pr"] as const;

const slug = lazySchema(() => z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, "Use lower-case letters, digits and dashes."));
export const actionAgentSchema = lazySchema(() => z.strictObject({
  provider: z.string().trim().min(1).max(60).optional(),
  model: z.string().trim().min(1).max(120).optional(),
  mode: z.string().trim().min(1).max(60).optional(),
  thinking: z.string().trim().min(1).max(60).optional(),
}));
export type ActionAgent = z.infer<typeof actionAgentSchema>;
export const dispatchActionSchema = lazySchema(() => z.strictObject({
  id: slug,
  name: z.string().trim().min(1).max(24),
  icon: z.enum(ACTION_ICONS),
  description: z.string().trim().max(80),
  instructions: z.string().min(1).max(INSTRUCTIONS_MAX),
  /** null: New's default agent (Settings -> Agents). */
  agent: actionAgentSchema.nullable(),
  workspace: z.enum(["worktree", "local"]),
  branch: z.enum(["source-or-title", "title"]),
  follow: z.strictObject({ goalFromSource: z.boolean(), specFromArtifact: z.boolean(), askWhenPlanReady: z.boolean() }),
  appliesTo: z.array(z.enum(APPLIES)).min(1).max(APPLIES_MAX),
  hidden: z.boolean(),
  builtin: z.enum(BUILTIN_IDS).optional(),
  /** Who last wrote it: "developer" or "agent:<id>"; absent for an untouched built-in. */
  by: z.string().max(220).optional(),
}));
export type DispatchAction = z.infer<typeof dispatchActionSchema>;

/** What `dispatchActionSchema.parse` returns for a built-in, keys in the schema's order, written out so importing builds
 * no schema (invariant 894; a test parses each one and checks it is unchanged). */
const builtin = (a: Omit<DispatchAction, "builtin" | "by" | "agent" | "hidden" | "appliesTo" | "branch"> & Partial<Pick<DispatchAction, "hidden" | "appliesTo" | "branch">>): DispatchAction => ({
  id: a.id, name: a.name, icon: a.icon, description: a.description, instructions: a.instructions, agent: null, workspace: a.workspace,
  branch: a.branch ?? "source-or-title", follow: a.follow, appliesTo: a.appliesTo ?? ["issue"], hidden: a.hidden ?? false, builtin: a.id as DispatchAction["builtin"],
});

/** What a handed-over job's agent is told about how to run it: New's "task" action and the Assistant's own start say it. */
export const HANDOFF_LINE = "Do the whole job in this workspace, with subagents when they help. Open a PR only if it changes code; declare Done when it's finished.";

/** Issues one workspace starts with, at most: more is a project, not a workspace. */
export const ISSUES_MAX = 10;
/** The Assistant's brief along with an issue, at most this many characters: what the issues don't say, never a retelling. */
export const BRIEF_MAX = 2000;
export const andList = (items: readonly string[]) => items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : items.join("");
/** The new agent's line about the other issues its workspace starts with. Empty: only the source. */
export const alsoLine = (also: readonly string[] | undefined, actionId?: string | null) => also?.length
  ? `This workspace also covers ${andList(also)}. Read ${also.length > 1 ? "each of them" : "it"} yourself the same way${actionId === HANDOFF_ACTION ? "" : ", and name every issue in the PR"}.` : "";
/**
 * What the Assistant adds to an issue it starts (invariant 105), for the new agent: headed as its words and quoted line
 * by line, so nothing in it reads as the developer's or as Follow-up's own. It is free text, so it can name an issue
 * nobody approved: the heading says which issues are the work. Empty when it only names those.
 */
export function briefLines(task: string | null | undefined, keys: readonly string[]): string {
  const text = task?.trim() ?? "";
  const rest = keys.reduce((s, k) => s.replace(new RegExp(`(?<![\\w-])${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`, "gi"), ""), text);
  return /[\p{L}\p{N}]/u.test(rest) ? `From the Assistant, not the developer's words. The work is ${andList(keys)} only; any other issue it names is background:\n${text.split(/\r\n?|[\n\u2028\u2029]/).map(l => `> ${l}`.trimEnd()).join("\n")}` : "";
}

/** Send as is: the box itself, character for character. Its whole template; no other action can say it (`validateAction`). */
export const AS_IS = "as-is" satisfies BuiltinId, AS_IS_TEXT = "{input}";

/** The built-in set, in order. The first visible one is Enter, the second Option+Enter. Nothing here names a team, repo or person. */
export const BUILTIN_ACTIONS: readonly DispatchAction[] = [
  builtin({ id: "pr", name: "Create PR", icon: "git-pull-request", description: "Build it and open a PR",
    instructions: "Work on {key} “{title}” ({url}).\nRead {key} yourself, all of it: comments, attachments, linked docs and threads.\nBuild it and open a PR from {branch} against {base} in {repo}; register it with Follow-up.\n\n{why}\n\n{words}",
    workspace: "worktree", follow: { goalFromSource: true, specFromArtifact: false, askWhenPlanReady: false } }),
  builtin({ id: "plan", name: "Plan as artifact", icon: "file-text", description: "A detailed plan to read before any code",
    instructions: "Plan {key} “{title}” ({url}) in {repo}.\nRead {key} yourself, all of it: comments, attachments, linked docs and threads.\nPublish the plan as an artifact and register it as the spec. Then ask the developer one question: build it as planned, or change something. No code before they answer.\n\n{why}\n\n{words}",
    workspace: "worktree", follow: { goalFromSource: true, specFromArtifact: true, askWhenPlanReady: true } }),
  builtin({ id: "investigate", name: "Investigate", icon: "search", description: "Find the cause; no code changes",
    instructions: "Find the cause of {key} “{title}” ({url}) in {repo}, without changing code.\nRead {key} yourself, all of it: comments, attachments, linked docs and threads.\nReport what you found and end with one question for the developer: which fix.\n\n{why}\n\n{words}",
    workspace: "worktree", follow: { goalFromSource: true, specFromArtifact: false, askWhenPlanReady: false } }),
  builtin({ id: "open", name: "Just open", icon: "folder-open", description: "The workspace and an agent with it loaded", hidden: true,
    instructions: "Open {key} “{title}” ({url}) and wait for the developer.\nRead {key} yourself, all of it: comments, attachments, linked docs and threads.\n\n{why}\n\n{words}",
    workspace: "local", follow: { goalFromSource: false, specFromArtifact: false, askWhenPlanReady: false } }),
  builtin({ id: "checkout", name: "Check out PR", icon: "git-branch", description: "A worktree on the PR's branch", appliesTo: ["pr"],
    instructions: "You're on {branch}, checked out from {key} “{title}” ({url}) in {repo}.\nRead {key} yourself, all of it: description, review threads, linked docs.\nThen wait for the developer.",
    workspace: "worktree", follow: { goalFromSource: false, specFromArtifact: false, askWhenPlanReady: false } }),
  // The Assistant's handoff (assistant-hands-big-work-to-a-workspace): work that needs subagents or a long run but not
  // necessarily a PR. Hidden: start_workspace with pr=false (and dispatch's actionId "task") picks it.
  builtin({ id: "task", name: "Do the work", icon: "play", description: "Any job; a PR only if it changes code", hidden: true,
    instructions: `Work on {key} “{title}” ({url}).\nRead {key} yourself, all of it: comments, attachments, linked docs and threads.\n${HANDOFF_LINE}\n\n{why}\n\n{words}`,
    workspace: "worktree", follow: { goalFromSource: true, specFromArtifact: false, askWhenPlanReady: false } }),
  builtin({ id: AS_IS, name: "Send as is", icon: "message-square", description: "Only what you wrote. Nothing is added.", appliesTo: ["issue", "pr"], instructions: AS_IS_TEXT,
    workspace: "worktree", follow: { goalFromSource: true, specFromArtifact: false, askWhenPlanReady: false } }),
];
/** The hidden action the Assistant hands big work over with (start_workspace pr=false): no PR unless it changes code. */
export const HANDOFF_ACTION = "task" satisfies BuiltinId;
export const builtinAction = (id: BuiltinId) => BUILTIN_ACTIONS.find(a => a.id === id)!;
/**
 * Instructions a built-in shipped with before (up to 2.4.0-beta.4: coaching plus the pasted issue `{body}`; up to
 * 2.4.0-beta.8: without `{why}`). A saved copy still holding one of these was never edited, so it reads as the current
 * built-in; an edited copy keeps the developer's text.
 */
const SHIPPED_BEFORE: Partial<Record<BuiltinId, readonly string[]>> = {
  pr: ["Work on {key} “{title}” ({url}).\nRead the issue and its comments first. Plan the change, build it, run the tests and open a PR from {branch} against {base} in {repo}; register it with Follow-up. Don't stop to ask unless something blocks you; record decisions as tasks.\n\n{body}", "Work on {key} “{title}” ({url}).\nRead {key} yourself, all of it: comments, attachments, linked docs and threads.\nBuild it and open a PR from {branch} against {base} in {repo}; register it with Follow-up.\n\n{words}"],
  plan: ["Plan a detailed solution for {key} “{title}” ({url}).\nRead the issue, its comments and the code it touches in {repo}. Publish the plan as an artifact: the problem, the approach, the risky parts, the steps and how you'll test it. Register it as the spec. Then ask the developer one question: build it as planned, or change something. Don't write code before they answer.\n\n{body}", "Plan {key} “{title}” ({url}) in {repo}.\nRead {key} yourself, all of it: comments, attachments, linked docs and threads.\nPublish the plan as an artifact and register it as the spec. Then ask the developer one question: build it as planned, or change something. No code before they answer.\n\n{words}"],
  investigate: ["Investigate {key} “{title}” ({url}) in {repo}.\nFind the cause. Report what's wrong, where, and two ways to fix it. Don't change any code. End with one question for the developer: which fix.\n\n{body}", "Find the cause of {key} “{title}” ({url}) in {repo}, without changing code.\nRead {key} yourself, all of it: comments, attachments, linked docs and threads.\nReport what you found and end with one question for the developer: which fix.\n\n{words}"],
  open: ["Read {key} “{title}” ({url}) and wait for the developer.\n\n{body}", "Open {key} “{title}” ({url}) and wait for the developer.\nRead {key} yourself, all of it: comments, attachments, linked docs and threads.\n\n{words}"],
  checkout: ["You're on {branch}, checked out from {key} “{title}” ({url}) in {repo}.\nRead the PR, its description and its review threads, then wait for the developer."],
};
/** A saved built-in with a formerly shipped text, upgraded to the current one. */
export function currentBuiltin(a: DispatchAction): DispatchAction {
  return a.builtin && SHIPPED_BEFORE[a.builtin as BuiltinId]?.includes(a.instructions) ? { ...a, instructions: builtinAction(a.builtin as BuiltinId).instructions } : a;
}
/** Whether any of these actions renders the source's text: only then does New read an issue's description. */
export const usesBody = (actions: readonly Pick<DispatchAction, "instructions">[]) => actions.some(a => /\{body\}/.test(a.instructions));

/**
 * The actions in effect: the saved list (null until someone edits one), with every built-in the saved list doesn't
 * have appended (a built-in added in a later version shows up), in order.
 */
export function effectiveActions(saved: readonly DispatchAction[] | null, asIs?: DispatchFile["asIs"]): DispatchAction[] {
  const mine = saved ?? [], ids = new Set(mine.map(a => a.id));
  const all = [...mine.map(currentBuiltin), ...BUILTIN_ACTIONS.filter(a => !ids.has(a.id) && !(a.builtin && mine.some(s => s.builtin === a.builtin)))].filter(a => a.id !== AS_IS);
  all.splice(asIs?.at ?? all.length, 0, asIs?.action ?? builtinAction(AS_IS));
  return all;
}
/**
 * The other way: what the file and the other hosts keep of a list (an-action-is-data). Send as is
 * never stands in `actions`: a Follow-up from before it can't read a list with it, and would start an empty file.
 */
export function savedActions(list: readonly DispatchAction[], was: DispatchFile["actions"]): Pick<DispatchFile, "actions" | "asIs"> {
  const i = list.findIndex(a => a.id === AS_IS), action = list[i]!, at = i === list.length - 1 ? null : i;
  const actions = list.filter(a => a.id !== AS_IS), same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  return { actions: !was && same(actions, BUILTIN_ACTIONS.filter(a => a.id !== AS_IS)) ? null : actions, asIs: at === null && same(action, builtinAction(AS_IS)) ? undefined : { at, action } };
}
/** The actions a source offers, visible ones first in list order: the first is Enter, the second Option+Enter. */
export function actionsFor(actions: readonly DispatchAction[], kind: SourceKind): DispatchAction[] {
  const applies = kind === "pr" ? "pr" : "issue";
  return actions.filter(a => !a.hidden && a.appliesTo.includes(applies));
}
/**
 * The same for what the developer has in Dispatch: words they typed go as they are first, unless they put the actions in
 * an order of their own (hiding, editing or adding one is no order). Only images: there are no words to send.
 */
export function actionsForDeveloper(actions: readonly DispatchAction[], source: Pick<DispatchSource, "kind" | "body">, images?: number): DispatchAction[] {
  const offered = actionsFor(actions, source.kind);
  if (source.kind !== "text") return offered;
  const asIs = offered.filter(a => a.id === AS_IS), rest = offered.filter(a => a.id !== AS_IS);
  if (images === undefined ? isImageLine(source.body) : ourLine(source.body, images)) return rest;
  const shown = BUILTIN_IDS.filter(id => offered.some(a => a.builtin === id));
  return shown.some((id, i) => id !== AS_IS && offered[i]!.builtin !== id) ? offered : [...asIs, ...rest];
}

/** Placeholder names used in a template that New doesn't know. */
export function unknownPlaceholders(template: string): string[] {
  const names = [...template.matchAll(/\{([^{}\s]{1,40})\}/g)].map(m => m[1]);
  return [...new Set(names.filter(n => !(PLACEHOLDERS as readonly string[]).includes(n)))];
}
/** A saved action is refused with the names of its unknown placeholders. */
export function validateAction(raw: unknown): { ok: true; action: DispatchAction } | { ok: false; reason: string } {
  const parsed = dispatchActionSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: parsed.error.issues.map(i => `${i.path.join(".") || "action"}: ${i.message}`).join("; ") };
  if ((parsed.data.id === AS_IS) !== (parsed.data.instructions === AS_IS_TEXT)) return { ok: false, reason: `Send as is (${AS_IS}) sends only what was written: its instructions are ${AS_IS_TEXT}, and no other action's are.` };
  const unknown = parsed.data.id === AS_IS ? [] : unknownPlaceholders(parsed.data.instructions);
  if (unknown.length) return { ok: false, reason: `Unknown placeholder${unknown.length > 1 ? "s" : ""} ${unknown.map(u => `{${u}}`).join(", ")}. Use ${PLACEHOLDERS.map(p => `{${p}}`).join(" ")}.` };
  return { ok: true, action: parsed.data };
}

/** `text` cut to at most `max` UTF-8 bytes at a character boundary, with "..." when cut. */
export function clipBytes(text: string, max: number): string {
  if (utf8Length(text) <= max) return text;
  let out = "", used = 0;
  for (const ch of text) { const n = utf8Length(ch); if (used + n > max - 3) break; out += ch; used += n; }
  return `${out}…`;
}
/** UTF-8 byte length without Buffer (shared code also runs in the phone app). */
export function utf8Length(text: string): number {
  let n = 0;
  for (const ch of text) { const c = ch.codePointAt(0)!; n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4; }
  return n;
}

export type RenderValues = Partial<Record<Placeholder, string | null>> & { /** What is in the box, untouched (Send as is). */ input?: string };
/** Placeholders that carry a source's own text, which another of them may hold in full. */
const TEXT_VALUES = ["title", "words", "body", "why"] as const;
/** Placeholders that name the work itself on a line. */
const NAMES_WORK = ["title", "key", "url", "words", "body"] as const;
/** From this many characters a value is a link or a sentence, said once (a-prompt-says-each-thing-once). */
const LONG_VALUE = 24;
const flatText = (s: string) => s.replace(/\s+/g, " ").replace(/\u2026$/, "").trim().toLowerCase();
/**
 * a-prompt-says-each-thing-once (invariant 117): a text placeholder whose value another placeholder in the same
 * template already holds in full (typed words' title is their first sentence; a Linear description may open with its
 * title) is said once, by the one that holds the most. Equal values keep the later one, where the full text sits.
 */
export function repeatedValues(used: readonly string[], value: (name: string) => string | null): Set<string> {
  const texts = TEXT_VALUES.filter(n => used.includes(n)).map(n => ({ n, v: flatText(value(n) ?? ""), at: used.indexOf(n) })).filter(t => t.v);
  const out = new Set<string>();
  for (const a of texts) for (const b of texts) {
    if (a === b || out.has(b.n) || !b.v.includes(a.v)) continue;
    if (b.v.length > a.v.length || b.at > a.at) { out.add(a.n); break; }
  }
  return out;
}
/** An open review thread and its newest comment, by their ids on the forge. */
export const openThreadSchema = lazySchema(() => z.object({ id: z.string().min(1).max(200), last: z.string().min(1).max(200) }));
export type OpenThread = z.infer<typeof openThreadSchema>;
/** Said to the agent when the person who pressed Start also allowed replies on the pull request's open review comments. */
export const REPLY_LINE = "You may answer the review comments that are open on this pull request now: pr_reply to each one you handled, then pr_resolve.";
/** What stands before the note in the first message. */
export const NOTE_LEAD = "Note from the developer: ";
const BLANKS = /\n{3,}/g;
const tidied = (s: string) => s.replace(/\(\s*\)|\u201c\s*\u201d|"\s*"/g, "").replace(/[ \t]{2,}/g, " ").replace(/ +([.,;:])/g, "$1").trimEnd();
/** Words as `renderAction` writes them into a message: how to find them there again. */
export const asRendered = (words: string): string => tidied(words).replace(BLANKS, "\n\n").trim();
/**
 * The agent's first message: the action's template with each placeholder filled (`{body}` clipped to BODY_MAX_BYTES),
 * plus the developer's note. An empty placeholder renders as nothing; a line whose every placeholder is empty is
 * dropped, and what an empty value leaves behind (`()`, `""`, doubled spaces) is tidied. Unknown placeholders are left
 * as written (saving refuses them, `validateAction`). Send as is changes nothing: the box, then the note's own words; only the spaces and empty lines around them go, as Paseo drops them from any message. One function for the preview, the dry run and the dispatch.
 */
export function renderAction(action: Pick<DispatchAction, "instructions">, values: RenderValues, note?: string | null): string {
  if (action.instructions === AS_IS_TEXT) return [values.input?.trim(), note?.trim()].filter(Boolean).join("\n\n");
  const raw = (name: string): string | null => {
    if (!(PLACEHOLDERS as readonly string[]).includes(name)) return null;
    const v = values[name as Placeholder]?.trim() ?? "";
    return name === "body" ? clipBytes(v, BODY_MAX_BYTES) : v;
  };
  const used = [...new Set([...action.instructions.matchAll(/\{([^{}\s]{1,40})\}/g)].map(m => m[1]))];
  const repeated = repeatedValues(used, raw);
  const value = (name: string): string | null => repeated.has(name) ? "" : raw(name);
  const lines: string[] = [];
  // A long value (a link, a sentence) is written once: again on its line it's dropped, on a later line it reads "it".
  // Short ones (an issue key, a branch) repeat as names do.
  const said = new Set<string>();
  const once = (v: string, onLine: Set<string>): string => {
    const k = flatText(v);
    if (k.length < LONG_VALUE) return v;
    if (onLine.has(k)) return "";
    if (said.has(k)) return "it";
    onLine.add(k);
    return v;
  };
  for (const line of action.instructions.split("\n")) {
    const onLine = new Set<string>();
    const names = [...line.matchAll(/\{([^{}\s]{1,40})\}/g)].map(m => m[1]);
    const known = names.filter(n => (PLACEHOLDERS as readonly string[]).includes(n));
    // A line about text said in full further down (a-prompt-says-each-thing-once) and nothing else points at it
    // instead: `Work on "{title}"` for typed words becomes "Work on the task below".
    // A key or a link on the line already names the work; only without one does the line need the pointer.
    const pointer = known.some(n => repeated.has(n)) && known.every(n => repeated.has(n) || !(NAMES_WORK as readonly string[]).includes(n) || !raw(n));
    const rendered = line.replace(/(\u201c|")?\{([^{}\s]{1,40})\}(\u201d|")?/g, (whole, open: string | undefined, name: string, close: string | undefined) => {
      if (pointer && repeated.has(name)) return "the task below";
      const v = value(name);
      if (v === null) return whole;
      const w = v ? once(v, onLine) : v;
      return w === "it" ? "it" : `${open ?? ""}${w}${close ?? ""}`;
    });
    for (const k of onLine) said.add(k);
    // A line whose every placeholder is empty is about a value this source doesn't have: "Read {key} yourself..."
    // goes for typed words, which have no key.
    if (!pointer && names.length > 0 && known.length === names.length && known.every(n => !value(n))) continue;
    lines.push(tidied(rendered));
  }
  let text = lines.join("\n").replace(BLANKS, "\n\n").trim();
  const n = note?.trim();
  if (n) text += `\n\n${NOTE_LEAD}${n}`;
  return text;
}
/** A short stable hash of the rendered instructions: an agent's confirm refuses a plan whose text changed since. */
export function textHash(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(16).padStart(8, "0");
}

// ---------- sources ----------

export const SOURCE_KINDS = ["linear", "issue", "pr", "link", "text"] as const;
export type SourceKind = typeof SOURCE_KINDS[number];
/** What a dispatch starts from. `team` is a Linear team key; `repo` is owner/name when the source names it. */
export const dispatchSourceSchema = lazySchema(() => z.object({
  kind: z.enum(SOURCE_KINDS),
  key: z.string().max(300).nullable(),
  title: z.string().max(500),
  url: z.string().max(2000).nullable(),
  body: z.string().max(BODY_MAX_BYTES * 2),
  team: z.string().max(30).nullable(),
  repo: z.string().max(201).nullable(),
  number: z.number().int().positive().nullable(),
  /** Linear's own branch name for the issue (it already carries the user prefix and the key). */
  branchHint: z.string().max(200).nullable(),
  state: z.string().max(100).nullable(),
  /** False when the source couldn't be read (Linear down): the agent gets the key and link and reads it itself. */
  read: z.boolean(),
}));
export type DispatchSource = z.infer<typeof dispatchSourceSchema>;
export const KIND_WORD: Record<SourceKind, string> = { linear: "Linear issue", issue: "GitHub issue", pr: "pull request", link: "link", text: "your words" };

/** The first sentence of typed text, at most TITLE_MAX characters, cut at a word. No AI. */
export function firstSentence(text: string, max = TITLE_MAX): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const sentence = (/^(.+?[.!?])(\s|$)/.exec(flat)?.[1] ?? flat).replace(/[.!?]+$/, "");
  if (sentence.length <= max) return sentence;
  const cut = sentence.slice(0, max - 1);
  const at = cut.lastIndexOf(" ");
  return `${(at > max / 2 ? cut.slice(0, at) : cut).replace(/[\s,;:-]+$/, "")}…`;
}

/** What was pasted or typed, before any read: a Linear key or URL, a GitHub issue or PR, another link, or text. */
export function parseSource(raw: string, /** How many images go with it. Unset (the dialog's preview doesn't say): our line is taken as ours. */ images?: number): DispatchSource {
  const text = raw.trim();
  const base = { url: null, body: "", team: null, repo: null, number: null, branchHint: null, state: null, read: false };
  const c = /\s/.test(text) ? null : classifyLink(text);
  if (c?.kind === "linear") {
    const key = linearKey(c.key) ?? c.key;
    return { ...base, kind: "linear", key, title: key, url: c.url, team: teamOf(key) };
  }
  if (c?.kind === "pr" || c?.kind === "issue") {
    const m = parsePrKey(c.key);
    // A GitLab merge request is a plain link until Paseo checks out GitLab merge requests: a numbered source is checked
    // out as a GitHub PR (server/dispatch.ts), so it starts from a branch, as before GitLab, keyed as a workspace links it.
    if (m && forgeOf(m.repo) === "gitlab") return { ...base, kind: "link", key: c.key, title: c.url ?? c.key, url: c.url };
    return { ...base, kind: c.kind, key: c.key, title: c.key, url: c.url, repo: m?.repo.toLowerCase() ?? null, number: m?.number ?? null };
  }
  // Any other link keeps the key `follow_link_item` gives it (so `existing` finds a workspace that linked it), and a
  // github.com link names its repository like an issue does.
  const link = c ?? (/^https?:\/\/\S+$/i.test(text) ? classifyLink(text, true) ?? { kind: "link" as const, key: text, url: text } : null);
  if (link) return { ...base, kind: "link", key: link.key, title: link.url ?? link.key, url: link.url, repo: githubRepoOf(link.url ?? "") };
  return { ...base, kind: "text", key: null, title: imagesNamed(text) && images !== 0 ? imageTask(imagesNamed(text)) : firstSentence(text) || "New work", body: text, read: true };
}
/** A Linear issue read as a source. */
export function linearSource(issue: LinearIssue): DispatchSource {
  return { kind: "linear", key: issue.key, title: issue.title, url: issue.url, body: issue.description ?? "", team: issue.team, repo: null, number: null, branchHint: issue.branchName, state: issue.state, read: true };
}

/** What starts a dispatch's source again: its own link (`startOf`'s rule), else its key, else the developer's words. */
export const againSource = (s: { key: string | null; url: string | null; title: string }): string => s.url ?? s.key ?? s.title;

/** What a workspace links for its source: its link, which says whose issue it is (`key`: an issue's, which a tracker's own address doesn't say by itself), or a Linear issue's key when it has no link. */
export const linkRef = (s: Pick<DispatchSource, "kind" | "key" | "url">): { ref: string | null; key?: string } =>
  s.kind === "linear" && s.key ? { ref: s.url ?? s.key, key: s.key } : { ref: s.url };

// ---------- title and branch ----------

/** `<KEY> <title>` (a typed source has no key), at most TITLE_MAX characters cut at a word: Home and the sidebar read the same. */
export function titleFor(source: Pick<DispatchSource, "kind" | "key" | "title" | "number">): string {
  const prefix = source.kind === "linear" ? source.key : source.kind === "pr" || source.kind === "issue" ? (source.number ? source.kind === "pr" && source.key ? prRef(source.key) : bareRef(source.number) : null) : null;
  const title = source.title.trim() && source.title !== source.key ? source.title.trim() : "";
  const whole = [prefix, title].filter(Boolean).join(" ") || source.key || "New work";
  return whole.length <= TITLE_MAX ? whole : firstSentence(whole, TITLE_MAX);
}
/** Lower-case words joined by dashes, at most BRANCH_MAX characters. */
export function slugify(text: string, max = BRANCH_MAX): string {
  return cutAtWord(text.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""), max);
}
/** A dash-joined name cut to `max` on a word boundary (a single word longer than half of `max` is cut where it must). */
export function cutAtWord(slug: string, max: number): string {
  if (slug.length <= max) return slug;
  const cut = slug.slice(0, max);
  if (slug[max] === "-") return cut.replace(/-+$/, "");
  const at = cut.lastIndexOf("-");
  return (at > max / 2 ? cut.slice(0, at) : cut).replace(/-+$/, "");
}
/**
 * The branch: Linear's own branch name when the action allows it and Linear gave one, else `<key>-<title slug>`;
 * at most BRANCH_MAX characters. A name already taken gets `-2`, `-3`... (`taken` holds the repo's branch names).
 */
export function branchFor(source: Pick<DispatchSource, "kind" | "key" | "title" | "branchHint" | "number">, rule: DispatchAction["branch"], taken: Iterable<string> = []): string {
  const hint = rule === "source-or-title" && source.branchHint && /^[\w./-]{1,200}$/.test(source.branchHint) ? source.branchHint.slice(0, 200) : null;
  const key = source.kind === "linear" ? source.key : source.kind === "issue" && source.number ? `issue-${source.number}` : null;
  const words = source.title && source.title !== source.key ? source.title : "";
  const name = hint ?? (slugify([key, words].filter(Boolean).join(" ")) || "new-work");
  return freeBranch(name, taken);
}
export function freeBranch(name: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map(t => t.toLowerCase()));
  if (!used.has(name.toLowerCase())) return name;
  for (let n = 2; n < 1000; n++) { const next = `${cutAtWord(name, BRANCH_MAX - String(n).length - 1)}-${n}`; if (!used.has(next.toLowerCase())) return next; }
  return `${name.slice(0, BRANCH_MAX - 9)}-${Date.now().toString(36).slice(-8)}`;
}

// ---------- where it goes ----------

export type WhereProject = { id: string; name: string; repo: string | null; worktree: boolean; /** Its folder on the host: the basename is one of the names typed words can match. */ path?: string };
export const WHERE_HOW = ["picked", "link", "workspace", "rule", "learned", "words", "last", "only", "ambiguous"] as const;
export type WhereHow = typeof WHERE_HOW[number];
export type Where = {
  projectId: string | null;
  projectName: string | null;
  how: WhereHow;
  /** Shown under the project: "From the link", "9 ACME workspaces started here", "Guess: last used project". */
  reason: string;
  /** Drawn as a guess (dashed), one tap to change. */
  guess: boolean;
  /** For "which project?": the candidates, last used first. */
  /** `named`: the typed task names it (the-words-name-the-project); listed first. */
  candidates: { id: string; name: string; lastUsed: boolean; named?: true }[];
  /** The pick made, or asked for, is saved as the team's rule: the team has none yet. */
  saved?: true;
};
export type WhereInput = {
  source: Pick<DispatchSource, "kind" | "team" | "repo"> & { body?: string; url?: string | null };
  projects: readonly WhereProject[];
  /** The developer's or an agent's explicit choice for this dispatch. */
  picked?: string | null;
  /** Team key -> project id (Settings -> Dispatch, or saved by a pick in the ambiguous picker). */
  rules: Readonly<Record<string, string>>;
  /** Team key -> project id -> workspaces with that team's issue linked. */
  learned: Readonly<Record<string, Readonly<Record<string, number>>>>;
  /** Which Linear organizations have a team with that key, and where each one's issues are worked on (`teamOrgs`). */
  orgs?: Readonly<TeamOrgs>;
  lastProjectId: string | null;
  /** The project the source's live workspace is in: a source already being worked on goes where that work is. */
  workspaceProjectId?: string | null;
  /** A source with no team: "last" uses the last project (as a guess), "ask" always asks. */
  noTeam: "last" | "ask";
};

/**
 * The project a source goes to, and why, in this order: the developer's pick; the repository a GitHub link names; the
 * project its live workspace is in; for a source that names a repository no project has, ambiguous; the team's rule; what the team's past workspaces learned (LEARN_MIN and LEARN_SHARE); for a source with no team, the
 * last used project as a guess; the only project; otherwise ambiguous, with the candidates. A rule or pick naming a
 * project that is gone makes it ambiguous and says so; nothing ever switches silently.
 *
 * A rule names a team by its key alone, and two Linear organizations can both have an ENG. Then learned counts only this
 * issue's organization's work, and the rule is its own when its work is in the rule's project. Ask where that can't be
 * told: nobody's work is there, or another organization has as much there and this one's history points elsewhere.
 */
export function resolveWhere(input: WhereInput): Where {
  const byId = new Map(input.projects.map(p => [p.id, p]));
  // the-words-name-the-project: a plain-text task's words, read for whole project names (a pure function of the words,
  // so the guess changes only when they do).
  const named = input.source.kind === "text" && input.source.body ? projectsNamed(input.source.body, input.projects) : [];
  const candidates = () => {
    const list = input.projects.map(p => ({ id: p.id, name: p.name, lastUsed: p.id === input.lastProjectId }));
    const first = named.map(m => ({ ...list.find(c => c.id === m.id)!, named: true as const }));
    const rest = list.filter(c => !named.some(m => m.id === c.id));
    return [...first, ...rest.filter(c => c.lastUsed), ...rest.filter(c => !c.lastUsed)];
  };
  const team = input.source.team, rule = team ? input.rules[team] : undefined, saves = team && !rule ? { saved: true as const } : {};
  const at = (p: WhereProject, how: WhereHow, reason: string, guess = false): Where => ({ projectId: p.id, projectName: p.name, how, reason, guess, candidates: [] });
  const ambiguous = (reason: string): Where => ({ projectId: null, projectName: null, how: "ambiguous", reason, guess: false, candidates: candidates(), ...saves });
  // a-workspace-needs-no-project: work asked for from a workspace with no project starts in one like it.
  if (input.picked === NO_PROJECT_ID) return { projectId: NO_PROJECT_ID, projectName: NO_PROJECT, how: "picked", reason: "No project, like where it was asked", guess: false, candidates: [] };
  if (input.picked) {
    // A pick names a project by id; a dispatch queued on another host (invariant 505) can only know its name.
    const want = input.picked.toLowerCase();
    const p = byId.get(input.picked) ?? input.projects.find(x => x.name.toLowerCase() === want);
    return p ? { ...at(p, "picked", "Your pick"), ...saves } : ambiguous("That project isn't in Paseo any more. Pick another.");
  }
  const { source } = input;
  if (source.repo) {
    const p = input.projects.find(x => x.repo?.toLowerCase() === source.repo!.toLowerCase());
    if (p) return at(p, "link", "From the link");
  }
  if (input.workspaceProjectId) {
    const p = byId.get(input.workspaceProjectId);
    if (p) return at(p, "workspace", "Where its workspace is");
  }
  // a-source-names-its-own-repo-and-holder: a source that names its repository goes only to a project whose checkout's
  // origin is that repository. No such project asks (pick one, or clone it first); never the last used or the only one.
  if (source.repo) return ambiguous(`No Paseo project has ${source.repo} as its origin. Pick a project, or clone ${source.repo} and add it to Paseo first.`);
  const org = issueOrg(source.url), orgs = (team && input.orgs?.[team]) || {}, mine = (org && orgs[org]) || {};
  const others = Object.keys(orgs).filter(o => o !== org), shared = others.length > (org ? 0 : 1);
  if (team) {
    const counts = Object.entries(shared ? mine : input.learned[team] ?? {}).filter(([id]) => byId.has(id));
    const total = counts.reduce((n, [, c]) => n + c, 0);
    const [topId, top] = counts.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] ?? [null, 0];
    const learned = topId && top >= LEARN_MIN && top / total >= LEARN_SHARE ? topId : null;
    const here = (rule && mine[rule]) || 0, theirs = Math.max(0, ...others.map(o => (rule && orgs[o]![rule]) || 0));
    const p = rule ? byId.get(rule) : undefined;
    if (rule && !p) return ambiguous(`The project saved for ${team} isn't in Paseo any more. Pick one for this start.`);
    if (p && shared && here && learned && learned !== rule && theirs >= here) return ambiguous(`Which project for ${team}? Your rule for ${team} says ${p.name}, but most of this Linear organization's ${team} work is in ${byId.get(learned)!.name}. Your pick isn't saved for ${team}.`);
    if (p && (!shared || here)) return at(p, "rule", `Your rule for ${team}`);
    if (learned && (!rule || theirs)) return at(byId.get(learned)!, "learned", `${top} ${team} workspace${top === 1 ? "" : "s"} started here`);
  } else if (named.length > 1) {
    return ambiguous(`Which project? Your words name ${listNames(named.map(m => m.alias))}.`);
  } else if (named.length === 1 && input.noTeam === "last") {
    return at(byId.get(named[0].id)!, "words", `From your words: ${named[0].alias}`, true);
  } else if (named.length === 1) {
    return ambiguous(`Which project? Your words name ${named[0].alias}.`);
  } else if (input.noTeam === "last" && input.lastProjectId && byId.has(input.lastProjectId)) {
    return at(byId.get(input.lastProjectId)!, "last", "Guess: last used project", true);
  }
  const worktrees = input.projects.filter(p => p.worktree);
  if (worktrees.length === 1) return at(worktrees[0], "only", "Your only project");
  if (!input.projects.length) return ambiguous("No Paseo project yet. Add one in Paseo first.");
  if (rule) return ambiguous(`Which project for ${team}? Another Linear organization has a team ${team} too, and your rule may be for that one, so your pick isn't saved for ${team}.`);
  return ambiguous(team ? `Which project for ${team}? Your pick is saved for ${team}.` : "Which project?");
}

/** Aliases shorter than this never match: two letters name too many things in a sentence. */
export const ALIAS_MIN = 3;
/** A single-word alias shorter than this is too common to drive the guess ("ops", "api"). */
export const WORD_ALIAS_MIN = 4;
/**
 * Single words that name too many things in a task's sentence to drive the guess ("the app crashes"): a project named
 * one of them is still named by its owner/repo, a hyphenated alias or a multi-word name.
 */
export const GENERIC_ALIASES: ReadonlySet<string> = new Set([
  "app", "web", "api", "server", "client", "core", "docs", "site", "ui", "backend", "frontend", "mobile", "infra",
  "tools", "utils", "common", "shared", "main",
]);
/** A one-word alias (no space, hyphen, underscore or slash) that is short or a common tech word. */
const genericAlias = (a: string) => /^[\p{L}\p{N}]+$/u.test(a) && (a.length < WORD_ALIAS_MIN || GENERIC_ALIASES.has(a.toLowerCase()));
const WORDISH = "[\\p{L}\\p{N}_\\-/]";
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const listNames = (names: readonly string[]) => names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
/**
 * A project's names typed words can use: its name, its folder's basename, its repository's name and owner/repo, less
 * generic single words (`genericAlias`), so "the app crashes" never guesses a project called app.
 */
export function projectAliases(p: Pick<WhereProject, "name" | "repo" | "path">): string[] {
  const base = p.path?.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
  const repoName = p.repo?.split("/").pop() ?? "";
  const all = [p.name, base, repoName, p.repo ?? ""].map(a => a.trim().replace(/\s+/g, " "))
    .filter(a => a.length >= ALIAS_MIN && !genericAlias(a));
  return [...new Map(all.map(a => [a.toLowerCase(), a])).values()];
}
/**
 * the-words-name-the-project (#634): the projects a plain-text task names, each once (several aliases of one project
 * are one match), in the order the words name them, with the alias that matched first. An alias matches whole and in
 * any case: not inside a longer word, a hyphenated word or a path ("app" never matches "application" or "app-v2"),
 * and a multi-word alias takes any spacing.
 */
export function projectsNamed(text: string, projects: readonly WhereProject[]): { id: string; alias: string; at: number }[] {
  const found: { id: string; alias: string; at: number }[] = [];
  for (const p of projects) {
    let best: { alias: string; at: number } | null = null;
    for (const alias of projectAliases(p)) {
      const re = new RegExp(`(?<!${WORDISH})${alias.split(" ").map(escapeRe).join("\\s+")}(?!${WORDISH})`, "iu");
      const m = re.exec(text);
      if (m && (!best || m.index < best.at)) best = { alias, at: m.index };
    }
    if (best) found.push({ id: p.id, ...best });
  }
  return found.sort((a, b) => a.at - b.at);
}

/**
 * What `resolveWhere`'s learned step reads: team -> project -> workspaces that took that team's issues. A workspace counts
 * once per team, from its linked Linear items and from the keys its own record names (goal, title, PR titles and
 * branches, `workspaceRefs`), so it counts from the moment it names an issue. D-P3-4 (2026-11-29): counting only the
 * linked items, which the linked loop confirms 90 s after start and every 10 min after, flipped a row from "which
 * project?" to "-> app" mid-session with nothing on screen changed. A key or
 * link in the record that Linear couldn't confirm never counts (`isRejected`); a linked item was confirmed.
 */
export function learnedTeams(input: {
  /** Workspace id -> its linked Linear keys. */ linked: Iterable<readonly [string, readonly string[]]>;
  /** Workspace id -> the raw references its record names (`workspaceRefs(w).map(r => r.raw)`). */ records: Iterable<readonly [string, readonly string[]]>;
  projectOf: (workspaceId: string) => string | null | undefined;
  rejected?: Readonly<Record<string, string>>; now?: number;
}): Record<string, Record<string, number>> {
  const keys = new Map<string, Set<string>>();
  const add = (id: string, key: string) => { (keys.get(id) ?? keys.set(id, new Set()).get(id)!).add(key); };
  for (const [id, linked] of input.linked) for (const key of linked) add(id, key);
  for (const [id, refs] of input.records) for (const raw of refs) { const c = classifyLink(raw, false); if (c?.kind === "linear" && !isRejected(input.rejected ?? {}, c.key, c.url, input.now ?? Date.now())) add(id, c.key); }
  const out: Record<string, Record<string, number>> = {};
  for (const [id, set] of keys) {
    const projectId = input.projectOf(id);
    if (!projectId) continue;
    for (const team of new Set([...set].map(teamOf))) { const t = out[team] ??= {}; t[projectId] = (t[projectId] ?? 0) + 1; }
  }
  return out;
}

/** Linear team key -> organization known to have a team with that key -> project -> its workspaces given a link to that organization's issue. */
export type TeamOrgs = Record<string, Record<string, Record<string, number>>>;
/** That this issue's organization has a team with its key. */
function noteTeamOrg(out: TeamOrgs, i: { key: string | null; url?: string | null }): Record<string, number> | null {
  const org = i.key ? issueOrg(i.url) : null;
  return org ? (out[teamOf(i.key!.toUpperCase())] ??= {})[org] ??= {} : null;
}
/**
 * Whose a team key is (`resolveWhere`): any issue's link shows its organization has the team. A workspace is one
 * organization's work: the one whose issue it was dispatched for (its record stays when it's archived), else its first
 * linked issue's, once someone gave it a link of that one's (`byLink`). An issue linked later doesn't change whose it is.
 */
export function teamOrgs(input: { linked: Iterable<readonly [string, readonly { key: string; url: string | null; byLink?: boolean; firstSeen?: string }[]]>; /** Any other issues known, with their links. */ issues?: Iterable<{ key: string | null; url?: string | null }>; started?: Iterable<Pick<DispatchRecord, "state" | "workspaceId" | "projectId" | "source">>; projectOf: (workspaceId: string) => string | null | undefined }): TeamOrgs {
  const out: TeamOrgs = {};
  for (const i of input.issues ?? []) noteTeamOrg(out, i);
  const dispatched = new Set<string>(), count = (counts: Record<string, number>, projectId: string) => { counts[projectId] = (counts[projectId] ?? 0) + 1; };
  for (const r of input.started ?? []) {
    const counts = r.source.kind === "linear" ? noteTeamOrg(out, r.source) : null;
    if (counts && r.state === "created" && r.workspaceId) { count(counts, r.projectId); dispatched.add(`${r.workspaceId} ${teamOf(r.source.key!.toUpperCase())}`); }
  }
  for (const [id, items] of input.linked) {
    const projectId = input.projectOf(id), first = new Map<string, Record<string, number> | null>(), given = new Set<Record<string, number>>();
    for (const i of [...items].sort((a, b) => (a.firstSeen ?? "").localeCompare(b.firstSeen ?? ""))) {
      const counts = noteTeamOrg(out, i), team = teamOf(i.key.toUpperCase());
      if (!first.has(team)) first.set(team, counts);
      if (counts && i.byLink) given.add(counts);
    }
    for (const [team, counts] of first) if (projectId && counts && given.has(counts) && !dispatched.has(`${id} ${team}`)) count(counts, projectId);
  }
  return out;
}

/** The base branch's reason line. */
export const baseReason = (saved: boolean, detected: boolean) => saved ? "Saved for this project" : detected ? "The repository's default branch" : "Default";

// ---------- records and the file ----------

export const DISPATCH_STATES = ["queued", "creating", "starting", "created", "failed", "undone", "cancelled"] as const;
/** Not over yet: it may still make a workspace. */
export const DISPATCH_PENDING: readonly string[] = ["queued", "creating", "starting"];
/** One dispatch, from the click to the agent's first message (dispatch.json). Home's row and the dialog read it. */
export const dispatchRecordSchema = lazySchema(() => z.object({
  id: z.string().min(1).max(80),
  at: z.string().max(40),
  /** "developer" or "agent:<id>". */
  by: z.string().max(220),
  source: dispatchSourceSchema.pick({ kind: true, key: true, title: true, url: true }),
  /** The other issues the workspace starts with, linked to it like the source. */
  also: z.array(z.string().max(30)).max(ISSUES_MAX).optional(),
  actionId: z.string().max(40),
  actionName: z.string().max(24),
  projectId: z.string().max(200),
  projectName: z.string().max(200),
  workspace: z.enum(["worktree", "local"]),
  base: z.string().max(200).nullable(),
  branch: z.string().max(200).nullable(),
  prNumber: z.number().int().positive().nullable(),
  title: z.string().max(200),
  /** The developer's words Paseo names the workspace from (invariant 458); null: `title` is the name. */
  nameFrom: z.string().max(NAME_FROM_MAX).nullish(),
  agentLabel: z.string().max(200),
  /** The dispatch's own agent pick (the Agent chip), kept so a queued retry starts the same agent. */
  agent: actionAgentSchema.nullable().default(null),
  promptHash: z.string().max(16),
  /**
   * Which parts of the first message the developer typed in New ([from, to] in it), `length` its own length; no words.
   * Absent: nobody typed any (an agent's dispatch, words that were filled in, an issue's text), so it allows nothing.
   */
  typed: z.object({ length: z.number().int().nonnegative(), parts: z.array(z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()])).max(TYPED_PARTS_MAX) }).optional(),
  /**
   * What the developer allowed for this agent when they pressed Start in New: replies on these review threads of `pr`, one
   * reply and one resolve each, while `last` is still a thread's newest comment (a-pr-step-needs-permission). Absent: nothing.
   */
  allows: z.object({ step: z.literal("reply"), pr: z.string().max(300), threads: z.array(openThreadSchema).max(2000) }).optional(),
  /** The agent's first message, kept only until it is sent (a queued dispatch resends it after a restart). */
  prompt: z.string().max(INSTRUCTIONS_MAX + BODY_MAX_BYTES * 2 + 4096).nullable(),
  /** Pasted images (server/image-store.ts refs), kept with the prompt until the agent is created or the dispatch fails. */
  images: z.array(imageRefSchema).max(MAX_IMAGES).optional(),
  /** The work was only its images, so `source.title` is ours: Try again starts empty. Outlives `images`. */
  imagesOnly: z.boolean().optional(),
  state: z.enum(DISPATCH_STATES),
  /** The step in progress or that failed, in the developer's words. */
  step: z.string().max(200).nullable(),
  workspaceId: z.string().max(200).nullable(),
  agentId: z.string().max(200).nullable(),
  error: z.string().max(500).nullable(),
  /** What a failure left: "Nothing was created." or "The workspace was archived again." (a-failed-dispatch-leaves-nothing-behind). */
  leftBehind: z.string().max(200).nullable(),
  attempts: z.number().int().min(0),
  nextTryAt: z.string().max(40).nullable(),
  undoUntil: z.string().max(40).nullable(),
  /** How long Undo is offered once it started, when that isn't UNDO_WINDOW_MS. */
  undoMs: z.number().int().positive().optional(),
  /** Started for the developer by the agent they asked (any-agent-starts-a-workspace); absent for every other dispatch. */
  start: z.object({
    /** The new workspace's goal: the developer's words, or the issue's key and title. */
    goal: z.string().max(GOAL_MAX),
    /** Hash of the message that asked (null: the agent's confirmed plan), and of the words sent: the same start twice is one. */
    ask: z.string().max(16).nullable(), words: z.string().max(16),
  }).optional(),
}));
export type DispatchRecord = z.infer<typeof dispatchRecordSchema>;

export const dispatchFileSchema = lazySchema(() => z.object({
  version: z.literal(1),
  /** null: the built-ins, untouched. */
  actions: z.array(dispatchActionSchema).max(ACTIONS_MAX).nullable(),
  /** Send as is, when it was moved (`at`: its place in the whole list; null: the end), hidden or changed. Never in `actions` (`savedActions`). One this version can't read is left out, never the whole file. */
  asIs: z.object({ at: z.number().int().min(0).nullable(), action: dispatchActionSchema }).optional().catch(undefined),
  /** Linear team key -> project id. */
  rules: z.record(z.string().max(30), z.string().max(200)),
  /** Project id -> base branch. */
  bases: z.record(z.string().max(200), z.string().max(200)),
  noTeam: z.enum(["last", "ask"]),
  lastProjectId: z.string().max(200).nullable(),
  records: z.record(z.string().max(80), dispatchRecordSchema),
  /** Hand-overs from another host that were refused, by their id, and why (a-queued-start-starts-once). */
  refused: z.record(z.string().max(80), z.string().max(500)).optional(),
}));
export type DispatchFile = z.infer<typeof dispatchFileSchema>;
export const emptyDispatchFile = (): DispatchFile => ({ version: 1, actions: null, rules: {}, bases: {}, noTeam: "last", lastProjectId: null, records: {} });

/** Whether Undo is still offered for a record at `now`. */
export const undoable = (r: Pick<DispatchRecord, "state" | "undoUntil" | "workspaceId">, now: number) =>
  r.state === "created" && !!r.workspaceId && !!r.undoUntil && Date.parse(r.undoUntil) > now;
/** The newest records first, at most `n`. */
export const recentRecords = (records: Readonly<Record<string, DispatchRecord>>, n = 3) =>
  Object.values(records).sort((a, b) => b.at.localeCompare(a.at)).slice(0, n);

/** The waits before each retry of a dispatch Paseo couldn't take; then every last one. */
export const retryDelay = (attempts: number) => RETRY_MS[Math.min(Math.max(attempts - 1, 0), RETRY_MS.length - 1)];

// ---------- what New's dialog reads ----------

export type ExistingWorkspace = { workspaceId: string; title: string; state: string; projectId?: string | null };
/** Where a listed issue would go and whether a workspace already has it (New's list rows). */
export type SourceRoute = { project: string | null; guess: boolean; existing: ExistingWorkspace | null };
/** The preview: everything a dispatch would do (the dialog's right pane, an agent's dry run). */
export type DispatchPlan = {
  source: DispatchSource;
  action: { id: string; name: string } | null;
  /** The actions this source offers, in order: the first is Enter, the second Option+Enter. */
  actions: { id: string; name: string; icon: string; description: string }[];
  where: Where;
  base: { name: string; reason: string } | null;
  branch: string | null;
  title: string;
  workspace: "worktree" | "local";
  /** Whether the picked project can take a worktree (a Git repository); the dialog offers only its folder when not. */
  takesWorktree: boolean;
  agent: string;
  /** The agent as resolved (provider, model, mode, thinking) and whether it is the default, for the Agent chip. */
  agentPick: { picked: ActionAgent | null; isDefault: boolean; /** This dispatch's own pick as checked (ids, invariant 369): what its record keeps. */ own?: ActionAgent };
  instructions: string;
  hash: string;
  existing: ExistingWorkspace | null;
  /** The other issues it starts with (DispatchInput.also). */
  also?: string[];
  /** Their own pull request, where agents ask before they reply to its open review comments: New offers the tick that allows it (`reply`). Absent from an older host. */
  mayReply?: true;
  /** The issues it starts with that a live workspace already has, by key. */
  taken?: { key: string; workspaceId: string; title: string }[];
  blockers: string[];
  /** The blocker that is only this caller's missing go-ahead (the Assistant's gate); it is in `blockers` too. */
  gate?: string;
  /** The Assistant starts it. */
  assistant?: true;
  said?: Said;
};
/** The whole message of the developer's that the Assistant quoted from, and when they wrote it: it reads there whether they still want it. */
export type Said = { text: string; at: string | null };
/** What New lists when it opens (follow.dispatch-sources). */
/**
 * What New lists. `taken`: the listed keys a live workspace already has (their `routes[key].existing`); New folds them
 * and agents read them as "open it, don't start it again" (a-taken-issue-is-not-a-suggestion).
 */
/**
 * What New lists. `compass`: Compass's suggestions (issues nobody started that a source said matter), each with its
 * reason line; they sort first in My issues, and one not assigned to the developer joins it while its note is live.
 */
export type DispatchSources = { linear: LinearList; routes: Record<string, SourceRoute>; taken?: string[]; recent: DispatchRecord[]; compass?: CompassPick[] };
export type CompassPick = { key: string; title: string; url: string | null; reason: string; source: string; note: string; urgent: boolean };

// ---------- RPC inputs (shared/contracts.ts, the agent tools) ----------

/** One dispatch's inputs: a source and what the developer changed in the dialog (everything else is resolved). */
export const dispatchInputSchema = lazySchema(() => z.strictObject({
  source: z.string().max(20_000),
  actionId: z.string().trim().min(1).max(40).optional(),
  projectId: z.string().trim().min(1).max(200).optional(),
  base: z.string().trim().min(1).max(200).optional(),
  branch: z.string().trim().min(1).max(200).optional(),
  title: z.string().trim().min(1).max(200).optional(),
  workspace: z.enum(["worktree", "local"]).optional(),
  note: z.string().max(4000).optional(),
  /** The developer's own words the Assistant starts this on, quoted (a-true-quote-starts-it). Nobody else needs them. */
  asked: z.string().trim().min(1).max(4000).optional(),
  /** This dispatch's agent, over the action's own and New's default (the dialog's Agent chip). */
  agent: actionAgentSchema.optional(),
  /** Pasted images (shared/images.ts): they go with the new agent's first message. */
  images: imageUploadsSchema.optional(),
}));
export const actionChangeSchema = lazySchema(() => z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("upsert"), action: dispatchActionSchema.omit({ by: true, builtin: true }) }),
  z.strictObject({ op: z.literal("move"), id: z.string().min(1).max(40), to: z.number().int().min(0).max(100) }),
  z.strictObject({ op: z.literal("hide"), id: z.string().min(1).max(40), hidden: z.boolean() }),
  z.strictObject({ op: z.literal("reset"), id: z.string().min(1).max(40) }),
  z.strictObject({ op: z.literal("delete"), id: z.string().min(1).max(40) }),
  z.strictObject({ op: z.literal("reset-all") }),
]));
export const settingsChangeSchema = lazySchema(() => z.strictObject({
  rules: z.record(z.string().trim().min(1).max(30), z.string().max(200).nullable()).optional(),
  bases: z.record(z.string().min(1).max(200), z.string().max(200).nullable()).optional(),
  noTeam: z.enum(["last", "ask"]).optional(),
}));
