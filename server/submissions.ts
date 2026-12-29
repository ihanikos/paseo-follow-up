import { realPrError } from "../shared/pr-error";
import type { Pr, State, Workspace } from "../shared/model";
import { handedOff } from "../shared/coordination";
import { prOfUrl, SUBMITTED_PR_URL, prKeyOf } from "../shared/forge";
import { openedLinks, outputLines, submitsPrs } from "../shared/opened-prs.mjs";

export type Submission = { repo: string; number: number; agentId: string; branch: string | null };
const reference = SUBMITTED_PR_URL;

/** A finished shell call that submitted PRs: which command, and what it printed. */
function submit(item: unknown): { gh: boolean; gt: boolean; glab: boolean; command: string; output: string } | null {
  if (!item || typeof item !== "object") return null;
  const v = item as { type?: string; status?: string; error?: unknown; detail?: { type?: string; command?: string; output?: unknown } };
  const d = v.detail;
  if (v.type !== "tool_call" || v.status !== "completed" || v.error || d?.type !== "shell" || typeof d.command !== "string" || typeof d.output !== "string") return null;
  const ran = submitsPrs(d.command);
  return ran && { ...ran, command: d.command, output: d.output };
}

/** The PRs these links name, by the command that printed them: GitHub's as printed, GitLab's in lower case. */
export function openedKeys(links: readonly string[]): string[] {
  const keys = new Set<string>();
  for (const link of links) {
    const m = SUBMITTED_PR_URL.exec(link), mr = m ? null : prOfUrl(link);
    if (m && m[0] === link) keys.add(prKeyOf(`${m[1] ?? m[4]}/${m[2] ?? m[5]}`, Number(m[3] ?? m[6])));
    else if (mr?.forge === "gitlab") keys.add(prKeyOf(mr.repo.toLowerCase(), mr.number));
  }
  return [...keys];
}
/** The PRs these calls opened, in any repository. */
export const openedPrs = (items: readonly unknown[]): string[] => openedKeys(items.flatMap(item => { const s = submit(item); return s ? openedLinks(s.command, s.output) : []; }));

/** Whether this agent is on an open handed-off task somewhere: its turn is read at its end for PRs it opened, on any provider (the hook sees only its own). */
export const onHandedTask = (state: Pick<State, "workspaces">, agentId: string): boolean => state.workspaces.some(w => w.enable_tracking && !w.archived && w.mainAgentId !== agentId &&
  w.obligations.some(o => handedOff(w, o) && !o.movedTo && (o.workingAgentId === agentId || !!o.linked?.some(l => l.agentId === agentId))));

/** Submission receipts are ownership evidence. Links in chat, reviews or file reads are not. */
export function submittedPrs(items: readonly unknown[], agentId: string, repository: string | null): Submission[] {
  if (!repository) return [];
  const found = new Map<string, Submission>();
  for (const item of items) {
    const call = submit(item);
    if (!call) continue;
    const { gh, gt, glab } = call;
    for (const line of outputLines(call.output)) {
      // glab mr create prints the new merge request's URL alone on its line (after "!18 Title (branch)").
      if (glab) {
        const mr = /^https?:\/\/\S+$/.test(line.trim()) ? prOfUrl(line.trim()) : null;
        if (!mr || mr.forge !== "gitlab" || mr.repo.toLowerCase() !== repository.toLowerCase() || !Number.isSafeInteger(mr.number) || mr.number < 1) continue;
        // GitLab repositories are keyed in lower case everywhere (register_pr lower-cases a merge request's link).
        const key = prKeyOf(repository.toLowerCase(), mr.number);
        found.set(key, { repo: repository.toLowerCase(), number: mr.number, agentId, branch: found.get(key)?.branch ?? null });
        continue;
      }
      const match = reference.exec(line);
      if (!match) continue;
      const repo = `${match[1] ?? match[4]}/${match[2] ?? match[5]}`;
      const number = Number(match[3] ?? match[6]);
      if (repo.toLowerCase() !== repository.toLowerCase() || !Number.isSafeInteger(number) || number < 1) continue;
      const branch = gt ? /^(\S+): https:\/\/\S+ \((?:created|updated)\)\s*$/.exec(line)?.[1] ?? null : null;
      if (!(gh && line.trim() === match[0]) && !(gt && (branch || line.trim() === `View your PR at ${match[0]}`))) continue;
      // The link's own case, never the project's lower-cased name: the agent's register_pr writes the same (invariant 418).
      const key = prKeyOf(repo, number);
      const previous = found.get(key);
      found.set(key, { repo, number, agentId, branch: branch ?? previous?.branch ?? null });
    }
  }
  return [...found.values()];
}

/** Only inferred relationships follow GitHub's observed base/head branches. Explicit edits win. */
export function reconcileSubmittedStacks(w: Workspace): void {
  for (const p of w.prs.filter(p => p.discoveredFromSubmission)) {
    const s = p.snapshot;
    if (realPrError(p.error) || !s?.complete || !s.headBranch || !s.base) continue;
    const parents = w.prs.filter(row => row.key !== p.key && row.repo.toLowerCase() === p.repo.toLowerCase() && !realPrError(row.error) && row.snapshot?.complete && row.snapshot.headBranch && row.snapshot.headBranch !== row.snapshot.trunk && row.snapshot.headBranch === s.base);
    const parent = parents.length === 1 ? parents[0] : null;
    let cursor: Pr | undefined = parent ?? undefined;
    const seen = new Set([p.key]); let cycle = false;
    while (cursor) { if (seen.has(cursor.key)) { cycle = true; break; } seen.add(cursor.key); cursor = w.prs.find(row => row.key === cursor!.parent); }
    if (!cycle) p.parent = parent?.key ?? null;
  }
  for (const p of w.prs.filter(p => p.discoveredFromSubmission && !p.parent)) {
    if (!realPrError(p.error) && p.snapshot?.complete && p.snapshot.headBranch) p.stack = p.snapshot.headBranch;
  }
  for (const p of w.prs.filter(p => p.discoveredFromSubmission)) {
    let root = p; const seen = new Set([p.key]);
    while (root.parent) { const parent = w.prs.find(row => row.key === root.parent); if (!parent || seen.has(parent.key)) break; seen.add(parent.key); root = parent; }
    p.stack = root.stack;
  }
}
