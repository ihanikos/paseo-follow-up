import { clipText } from "../shared/clip-text";
import { mkdir, appendFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Obligation, State, Workspace } from "../shared/model";
import { finishedTask } from "../shared/finished";
import { updateObligation } from "./obligations";
import type { Diagnostics, LocalDelivery, LocalReport } from "./report-issue";

/**
 * Reports to a workspace on this host (invariants 470 and 471, docs/report-issue.md#reports-to-a-workspace).
 * Settings → General → Help names one followed workspace (`State.reportWorkspaceId`); while it is set, the
 * kit's report_issue skips GitHub and hands its full local record here. It becomes a private task in that workspace
 * with a now trigger, so its main agent at send time gets it through the normal batch path (sent when it's free,
 * Needs you when it can't be). The record goes in a local file the task points at; nothing leaves the machine.
 * The same bug again (the kit's fingerprint: kind and title) while that task is open adds an occurrence to it.
 */
export const REPORT_PRIVATE_LINE = "Private: never copy this report's names, titles or numbers (repositories, PRs, workspaces) into public text such as commits, PRs, issues or release notes.";

export type ReportLocalDeps = {
  /** The plugin's data directory: reports go in reports/local/. */
  dir: string;
  snapshot: () => Promise<State>;
  /** One workspace's write (a-send-never-clones-the-whole-state): a delivery touches only its destination. */
  mutateWorkspace: <R>(id: string, fn: (w: Workspace) => R) => Promise<R>;
  /** Ask the engine to look at the workspace now (engine.nudge). */
  nudge: (workspaceId: string) => void;
  now?: () => number;
};

const usable = (w: Workspace | undefined): w is Workspace => !!w && w.enable_tracking && !w.archived;
const label = (w: Pick<Workspace, "title">) => w.title;

/** Where reports go now: the followed, unarchived workspace the setting names, or null for GitHub. */
export function reportTarget(state: Pick<State, "workspaces" | "reportWorkspaceId">): { workspaceId: string; label: string } | null {
  const w = state.reportWorkspaceId ? state.workspaces.find(x => x.id === state.reportWorkspaceId) : undefined;
  return usable(w) ? { workspaceId: w.id, label: label(w) } : null;
}

/** Settings → General → Help: the choice, whether it still works, and the workspaces it can name. */
export function reportDestinationView(state: Pick<State, "workspaces" | "reportWorkspaceId">) {
  const target = reportTarget(state);
  const chosen = state.reportWorkspaceId ? state.workspaces.find(x => x.id === state.reportWorkspaceId) : undefined;
  return {
    workspaceId: state.reportWorkspaceId ?? null,
    title: chosen?.title ?? null,
    available: state.reportWorkspaceId ? !!target : true,
    workspaces: state.workspaces.filter(usable).map(w => ({ id: w.id, title: w.title })).sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id)),
  };
}

const KIND: Record<LocalReport["kind"], string> = { bug: "bug report", feature: "feature request", feedback: "feedback" };
const taskTitle = (r: LocalReport) => clipText(`Private ${KIND[r.kind]}: ${r.title}`, 200);
const note = (file: string, n: number, at: string) =>
  `${REPORT_PRIVATE_LINE} The full report is ${file}.${n > 1 ? ` Reported ${n} times, last ${at}.` : ""}`.slice(0, 2000);

const FIELD_NAMES: Record<string, string> = { what_happened: "What happened", steps: "Steps", expected: "Expected", actual: "Actual", problem: "Problem", proposal: "Proposal", alternatives: "Alternatives", feedback: "Feedback", context: "Context", workaround: "Workaround", findings: "Findings" };
function fieldsMd(f: LocalReport["fields"]): string {
  return Object.entries(f).filter(([k, v]) => k !== "title" && v !== undefined && v !== "").map(([k, v]) =>
    `### ${FIELD_NAMES[k] ?? k}\n\n${Array.isArray(v) ? v.map((s, i) => `${i + 1}. ${s}`).join("\n") : String(v)}`).join("\n\n");
}
function diagnosticsMd(d: Diagnostics): string {
  const sections = d.sections.map(s => `#### ${s.title}\n\n${s.rows.map(([a, b]) => `- ${a}: ${b}`).join("\n")}`).join("\n\n");
  return `### Diagnostics\n\n${sections}${d.logs?.length ? `\n\n#### Recent log lines\n\n\`\`\`\n${d.logs.join("\n")}\n\`\`\`` : ""}`;
}
function occurrenceMd(r: LocalReport, at: string): string {
  return [
    `From agent ${r.caller}, ${at}.`,
    fieldsMd(r.fields),
    ...(r.subject ? [`### About ${r.subject.id}\n\n\`\`\`json\n${JSON.stringify(r.subject.local, null, 2)}\n\`\`\``] : []),
    ...(r.screenshots.length ? [`### Screenshots\n\n${r.screenshots.map(s => `- ${s.path}: ${s.description}`).join("\n")}`] : []),
    diagnosticsMd(r.diagnostics),
  ].join("\n\n");
}

/**
 * The kit's `local.deliver`: a new private task, or an occurrence on the open one for the same bug. The workspace is
 * checked inside the same mutation, so a destination archived meanwhile refuses with why and adds nothing.
 */
export async function deliverLocalReport(d: ReportLocalDeps, r: LocalReport): Promise<LocalDelivery> {
  const at = new Date((d.now ?? Date.now)()).toISOString();
  const folder = join(d.dir, "reports", "local");
  const state = await d.snapshot();
  const target = reportTarget(state);
  const gone = () => new Error(state.reportWorkspaceId ? "the workspace set in Settings → General → Help is no longer followed, or was archived" : "no workspace is set for reports");
  if (!target) throw gone();
  const plan = await d.mutateWorkspace(target.workspaceId, w => {
    if (!usable(w)) throw gone();
    const open = w.obligations.find((o: Obligation) => o.report?.fingerprint === r.fingerprint && !finishedTask(o));
    if (open?.report) {
      const occurrences = open.report.occurrences + 1;
      // An occurrence is news for whoever reads the task, not new work: no revision bump, so no second message.
      open.report = { ...open.report, occurrences, lastAt: at };
      open.note = note(open.report.file, occurrences, at);
      return { workspaceId: w.id, where: target.label, id: open.id, file: open.report.file, occurrences, repeat: true };
    }
    const task = updateObligation(w, { title: taskTitle(r), status: "pending", trigger: { event: "now", delayDays: 0 }, enable_follow_up: true, new: true, now: Date.parse(at) });
    const file = join(folder, `${task.id}.md`);
    task.report = { fingerprint: r.fingerprint, file, occurrences: 1, lastAt: at };
    task.note = note(file, 1, at);
    return { workspaceId: w.id, where: target.label, id: task.id, file, occurrences: 1, repeat: false };
  });
  await mkdir(folder, { recursive: true });
  if (plan.repeat) await appendFile(plan.file, `\n\n## Occurrence ${plan.occurrences}\n\n${occurrenceMd(r, at)}\n`);
  else await writeFile(plan.file, `# ${taskTitle(r)}\n\n> ${REPORT_PRIVATE_LINE}\n\nKind: ${r.kind}. Same-bug fingerprint: ${r.fingerprint}.\n\n## Occurrence 1\n\n${occurrenceMd(r, at)}\n`);
  d.nudge(plan.workspaceId);
  return { where: plan.where, id: plan.id, repeat: plan.repeat, occurrences: plan.occurrences };
}

/** The batch line's tail for a report task: where its record is, and the privacy rule. Null for any other task. */
export function reportLine(o: Pick<Obligation, "report"> | undefined): string | null {
  return o?.report ? `read the full report at ${o.report.file}, fix it and close the task with evidence. ${REPORT_PRIVATE_LINE}` : null;
}
