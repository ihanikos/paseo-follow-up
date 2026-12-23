import { settled, statusKnown } from "./model";
import { recordedSettled } from "./finished";
import type { ListPr as Pr } from "./list";
import { deployed, deployState } from "./follow-up";

export const graphitePrUrl = (pr: { repo: string; number: number }): string => `https://app.graphite.com/github/pr/${pr.repo}/${pr.number}`;

/** A PR as a row links it: where one click opens it, and what a screen reader says. */
export type PrLink = { key: string; number: number; ref: string; url: string; label: string };
/**
 * Where a row's "Open #N" goes (a-row-that-names-a-pr-opens-it-in-one-click): Graphite for a PR its repository ships
 * through Graphite, else the PR on GitHub (the PR sheet's primary link). Every surface that names a PR links it through this, so they agree.
 */
/** What a link reads of a PR: a settled PR's link form (shared/lite-list.ts SettledPr) is enough. */
type LinkPr = { key: string; repo: string; number: number; snapshot: { url?: string | null; prWorkflow?: "graphite" | "github" | "gitlab" } | null };
export function prLink(pr: LinkPr): PrLink {
  const s = pr.snapshot;
  // The PR sheet's rule: a read PR not in GitHub mode ships through Graphite (forgeMerges); unread, GitHub.
  const url = s && viaGraphite(pr) ? graphitePrUrl(pr) : s?.url || prUrl(pr.repo, pr.number);
  return { key: pr.key, number: pr.number, ref: refOf(pr.repo, pr.number), url, label: `Open ${changeNoun([pr.repo]).one} ${refOf(pr.repo, pr.number)}` };
}
/**
 * A workspace's PRs by number, for linking a bare "#43" in a row's text. A number two tracked repositories share is
 * left out: "#12" alone can't say which one it means.
 */
export function prLinksByNumber(prs: readonly LinkPr[]): ReadonlyMap<number, PrLink> {
  const out = new Map<number, PrLink>(); const twice = new Set<number>();
  for (const pr of prs) { if (out.has(pr.number) && out.get(pr.number)!.key !== pr.key) twice.add(pr.number); else out.set(pr.number, prLink(pr)); }
  for (const n of twice) out.delete(n);
  return out;
}

/** A workspace's PRs as what an ask can name. */
export const trackedChanges = (prs: readonly LinkPr[]): Change[] => prs.map(p => { const l = prLink(p); return { repo: repoOfKey(l.key), number: l.number, url: l.url, label: l.label }; });
/** What an ask can name (an-ask-shows-its-links): the workspace's PRs and the PRs and issues the ask itself links. */
export const askPrs = (prs: readonly LinkPr[], links: readonly { url?: string | null }[]): KnownPrs =>
  Object.assign(new Map(prLinksByNumber(prs)), { changes: uniqueChanges([...trackedChanges(prs), ...links.flatMap(l => changeOfUrl(l.url) ?? [])]) });

export { prPresentation, compactPrStatus } from "./pr-status";
import { prPresentation } from "./pr-status";
import { prUrl, refOf, changeNoun, repoOfKey } from "./forge";
import { changeOfUrl, uniqueChanges, type Change } from "./change-refs";
import type { KnownPrs } from "./links";
import { viaGraphite } from "./pr-actions";
export function settledForDisplay(pr: Pr): boolean {
  // A closed PR never deploys, so only a merged one waits for its deploy check.
  return recordedSettled(pr) || statusKnown(pr) && settled(pr) && (pr.snapshot.state === "CLOSED" || !pr.snapshot.deployment?.environment || deployed(pr));
}
/**
 * Whether the Pull requests section keeps a PR behind a toggle (`finished-prs-fold`): merged or closed, whatever its
 * deploy says. A PR whose status isn't known stays in view. Display only: what waits for a deploy asks
 * `settledForDisplay`, `deployed` or the completion gate.
 */
export const foldedPr = (pr: Pr): boolean => recordedSettled(pr) || statusKnown(pr) && settled(pr);
/** What a fold row adds about the PRs it hides: " · 2 not deployed yet"; "" when none is known to wait (unknown says nothing). */
export function notDeployedWords(prs: readonly Pr[]): string {
  const n = prs.filter(p => deployState(p) === "not-deployed").length;
  return n ? ` · ${n} not deployed yet` : "";
}
/** The quiet line a known PR gets when its latest read failed: when its status was last read. Null otherwise. */
export function staleHint(pr: Pr, ago: (iso: string) => string): string | null {
  return pr.error && statusKnown(pr) && pr.snapshot!.observedAt ? `Last checked ${ago(pr.snapshot!.observedAt)}` : null;
}
export function orderedStacks<P extends Pr>(prs: P[], done: (pr: Pr) => boolean = settledForDisplay): { name: string; prs: P[] }[] {
  const groups = new Map<string, P[]>();
  for (const pr of prs) { const rows = groups.get(pr.stack) ?? []; rows.push(pr); groups.set(pr.stack, rows); }
  const priority = (rows: Pr[]) => rows.every(done) ? 2 : rows.some(p => prPresentation(p).tone === "warning" || !statusKnown(p)) ? 0 : 1;
  return [...groups].map(([name, prs]) => ({ name, prs })).sort((a, b) => priority(a.prs) - priority(b.prs));
}

/**
 * The Pull requests card's line while Follow-up holds back its GitHub reads for the budget (Workspace.githubWait):
 * what is happening, when checks resume (local time), and why the statuses below may be behind. Null when reads run.
 */
export function githubWaitLine(w: { githubWait?: { until: string } | null }, now: number): { title: string; detail: string; label: string } | null {
  const until = Date.parse(w.githubWait?.until ?? "");
  if (!Number.isFinite(until) || until <= now) return null;
  const at = new Date(until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  // "updates", not "checks": this card also shows CI checks. "Limit", not "budget": GitHub's own word.
  const title = `GitHub limit low · updates again at ${at}`;
  const detail = "Follow-up paused to leave the rest to your agents. PR statuses here may be behind.";
  return { title, detail, label: `${title}. ${detail}` };
}
