// Vendored from paseo-plugin-kit v0.5.1-beta.4.1 (report-issue-sheet/index.ts). Do not edit; change the kit and run `paseo-kit vendor report-issue-sheet <dir>`.
/**
 * The Report an issue sheet's words, for the plugin's client and server alike: what the report is about, the line saying
 * where it goes, and the title its workspace gets. Its own module, apart from `report-issue`, so a plugin vendors it
 * where its client code lives (shared/) and the client never imports server code. No imports at all. Every report
 * opens a workspace of its own (`report-issue/session.ts`, which takes `reportWorkspaceTitle` as its `title`).
 */
/** What a report is: the same kinds as `report-issue`'s `REPORT_KINDS`. */
export type ReportKind = "bug" | "feature" | "feedback";
/** The word a kind goes by in the sheet (its segmented control) and in a new workspace's title. */
export const KIND_WORD: Record<ReportKind, string> = { bug: "Bug", feature: "Idea", feedback: "Feedback" };
export const WORKSPACE_TITLE_MAX = 60;

/**
 * A report's new workspace: "<Kind>: <first words>", at most 60 characters, cut at a word with "...". The words are the
 * first line's first sentence of what the developer typed, or of the error when they typed nothing. No AI call.
 */
export function reportWorkspaceTitle(kind: ReportKind, text: string, error?: string | null): string {
  const word = KIND_WORD[kind];
  const source = (text.trim() ? text : error ?? "").split("\n").map(l => l.trim()).find(Boolean) ?? "";
  const sentence = source.replace(/\s+/g, " ").split(/(?<=[.!?])\s/)[0].replace(/[.!?]+$/, "").trim();
  if (!sentence) return `${word} report`;
  const prefix = `${word}: `;
  const room = WORKSPACE_TITLE_MAX - prefix.length;
  if (sentence.length <= room) return prefix + sentence;
  const cut = sentence.slice(0, room - 1);
  const space = cut.lastIndexOf(" ");
  const words = (space > room / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.!?-]+$/, "");
  return `${prefix}${words}…`;
}

/**
 * What a report is about: the one the row menu named, else the one the sheet was opened from, while it applies: only
 * for a bug (an idea or feedback isn't about one thing's state) and until the developer removes it. Its id goes with
 * Send as the report's subject; the agent reads its state locally and the public issue gets only structural rows. It
 * is never where the report is sent.
 */
export function reportSubject(request: { about?: string | null; workspaceId?: string | null }, kind: ReportKind, removed: boolean): string | null {
  const id = request.about ?? request.workspaceId ?? null;
  return id && kind === "bug" && !removed ? id : null;
}
/** The About line's words: what goes where, in one breath. */
export const ABOUT_LINE = "The issue gets its counts and states, never titles or text.";
/**
 * The sheet's line under the text: where the report goes and what happens there. `askWhere`: where the agent's
 * questions show up ("in Needs you").
 */
export const placeLine = (project: string, askWhere: string) => `Opens a report workspace in ${project}. Its agent drops private names, asks you ${askWhere} and posts only after your yes.`;
