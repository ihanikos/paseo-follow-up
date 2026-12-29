import { z } from "zod";
import { lazySchema } from "./lazy-schema";
import { clipText } from "./clip-text";
import { VERDICTS, type Verdict } from "./archive-review";

/**
 * The archive review's worker-side rules, pure (shared/archive-review.ts has the clock and the card's): what the
 * reviewer's reply may say (`review-digest-says-what-is-missing`), and what counts as a change since the verdict
 * (`review-rereads-before-archive`).
 */

export const LINE_MAX = 150;
export const EVIDENCE_MAX = 8;
export const EVIDENCE_LINE_MAX = 240;
const verdictEntry = lazySchema(() => z.object({ id: z.string().min(1).max(200), verdict: z.enum(VERDICTS), line: z.string().max(20_000), evidence: z.array(z.string().max(20_000)).max(200).default([]) }));

export type Judged = { verdict: Verdict; line: string; evidence: string[]; /** False when the reviewer gave no usable verdict: the next run reads it again. */ judged: boolean };
const plain = (s: string, max: number) => clipText(s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]+/g, " ").replace(/\s+/g, " ").trim(), max);

const NO_LINE: Record<Verdict, string> = { proven: "Everything asked is done", loose_ends: "Something is still open", cant_prove: "The reviewer couldn't tell" };

/**
 * The reviewer's reply for one workspace as data (it read other people's words): it must name that workspace, its text
 * is one plain line and bounded, and anything malformed is Can't prove. A verdict is Proven only with evidence, and only
 * when Follow-up left nothing out of what the reviewer read (`gap`: what is missing).
 */
export function readVerdict(raw: unknown, of: { id: string; gap: string | null }): Judged {
  const none = (line: string): Judged => ({ verdict: "cant_prove", line, evidence: [], judged: false });
  const parsed = verdictEntry.safeParse(raw);
  if (!parsed.success) return none("The reviewer gave no usable verdict");
  if (parsed.data.id !== of.id) return none("The reviewer's answer is about another workspace");
  const { verdict } = parsed.data, evidence = parsed.data.evidence.map(e => plain(e, EVIDENCE_LINE_MAX)).filter(Boolean).slice(0, EVIDENCE_MAX);
  if (verdict === "proven" && of.gap) return { verdict: "cant_prove", line: plain(of.gap, LINE_MAX), evidence, judged: true };
  if (verdict === "proven" && !evidence.length) return { verdict: "cant_prove", line: "The reviewer named no evidence", evidence, judged: true };
  return { verdict, line: plain(parsed.data.line, LINE_MAX) || NO_LINE[verdict], evidence, judged: true };
}
/** A row that isn't Proven says which ignored folders weren't checked, before whatever else it says: its pick deletes them. */
export const withUnchecked = (j: Judged, folders: readonly string[]): Judged => !folders.length || j.verdict !== "cant_prove" || j.line === uncheckedLine(folders) ? j : { ...j, line: plain(`${uncheckedLine(folders)}. ${j.line}`, LINE_MAX) };
/** A workspace whose job failed: Can't prove, with why. */
export const unread = (why: string): Judged => ({ verdict: "cant_prove", line: plain(`Couldn't review it: ${why}`, LINE_MAX), evidence: [], judged: false });

// ---------- what a verdict saw ----------

/** A workspace as the verdict saw it, taken before its chats are read: one short print per part. */
export const seenSchema = lazySchema(() => z.object({ chats: z.string().max(200), prs: z.string().max(200), tasks: z.string().max(200), questions: z.string().max(200), git: z.string().max(200), ignored: z.string().max(200), mcp: z.string().max(200),
  /** Ignored folders whose files weren't all checked; the row names them (`uncheckedLine`). */ unlisted: z.array(z.string()).optional() }));
export type Seen = { chats: string; prs: string; tasks: string; questions: string; git: string; ignored: string; mcp: string; unlisted?: string[] };
const CHANGED: Record<Exclude<keyof Seen, "unlisted">, string> = {
  chats: "Messages arrived since this review", prs: "A PR changed since this review", tasks: "A task changed since this review",
  questions: "A question changed since this review", git: "Git changed since this review", ignored: "Files git ignores changed since this review", mcp: ".mcp.json changed since this review",
};
/** Why an ignored folder keeps a workspace from being Proven, or from being archived when the row didn't say it. */
export const uncheckedLine = (folders: readonly string[]) => `Not every file in ${clipText(folders[0]!, 50)}${folders.length > 1 ? ` and ${folders.length - 1} more` : ""} could be checked (git ignores ${folders.length > 1 ? "them" : "it"}); archiving deletes them`;
/** The first thing that differs, as the row's line; null when nothing does. */
export function changedSince(was: Seen, now: Seen): string | null {
  const unchecked = (now.unlisted ?? []).filter(f => !was.unlisted?.includes(f));
  if (unchecked.length) return uncheckedLine(unchecked);
  for (const k of Object.keys(CHANGED) as (keyof typeof CHANGED)[]) if (was[k] !== now[k]) return CHANGED[k];
  return null;
}

/**
 * Whether Paseo's archive leaves this workspace's folder in place (its row menu says it by the same facts, shared/row-menu.ts).
 * Unknown is false: the question then names the files that go (`a-loose-end-says-what-is-lost`).
 */
export const keepsFolder = (w: { workspaceKind?: string; gitRuntime?: { isPaseoOwnedWorktree?: boolean } | null } | undefined) =>
  !!w?.workspaceKind && !(w.workspaceKind === "worktree" && w.gitRuntime?.isPaseoOwnedWorktree !== false);
