/**
 * Report an issue's sheet (client/report-issue.tsx, docs/report-issue.md): what the report is about, the line saying
 * where it goes, and the title its workspace gets. Every report opens a workspace of its own (server/report-send.ts);
 * there is no Send to (2026-12-05: nobody needs to pick an agent for a report).
 */
import { ABOUT_LINE, placeLine as kitPlaceLine } from "./report-issue-sheet/index";
import { english } from "./i18n";

/*
 * The sheet's words, the workspace title and the report's subject are the kit's (shared/report-issue-sheet/, vendored
 * from paseo-plugin-kit's report-issue-sheet). Follow-up's own: where the report agent's questions show up, and the
 * sheet's height.
 */
export { ABOUT_LINE, KIND_WORD, WORKSPACE_TITLE_MAX, reportSubject, reportWorkspaceTitle, type ReportKind } from "./report-issue-sheet/index";
/*
 * Where reports go (invariant 470): `to` is the workspace's title when Settings → General → Help names one on this
 * host, null for GitHub issues. In that mode there is no GitHub, no redaction and no yes, so no line may say so.
 */
/** The sheet's line under the text: where the report goes and what happens there. */
export const placeLine = (project: string, to: string | null = null) => to
  ? `Opens a report workspace in ${project}. Its agent asks you in Needs you, then sends it to ${to} as a private task.`
  : kitPlaceLine(project, "in Needs you");
/** The sheet's line once the report workspace started. */
export const sentLine = (to: string | null) => to
  ? `Its agent asks you anything it needs in Needs you, then sends it to ${to} as a private task. The workspace archives itself when it's done.`
  : "Its agent asks you anything it needs in Needs you, then shows you the issue there. It files only after your yes, and the workspace archives itself when it's done.";
/** Settings → General → Help's Report an issue hint (the GitHub one first: Settings search indexes it). */
export const reportHint = (to: string | null) => !to ? english("settings.hints.report") : english("settings.hints.reportTo", { to });
/**
 * The subject chip's line. A GitHub issue gets only the subject's counts and states (invariant 154); a local report
 * carries its whole local view, since nothing leaves the machine.
 */
export const aboutLine = (to: string | null) => !to ? ABOUT_LINE : "The report includes everything about this workspace, titles and text too.";
/** The toast for a report that became a private task in that workspace. */
export const deliveredToast = (where: string | null, name: string) => `Sent to ${where ?? "your workspace"}: ${name}`;
/**
 * The sheet's body height, whatever it holds (2026-12-05: it grew and shrank with its content); the text box takes what
 * the other lines leave. On a phone it fits between the sheet's title and its docked footer (420 hid the last line under
 * Start report on a 390x844 phone).
 */
export const SHEET_BODY = (compact: boolean) => compact ? 320 : 360;
