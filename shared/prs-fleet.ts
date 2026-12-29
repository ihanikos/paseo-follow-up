import { isGithubRepo } from "./forge";
import { prKey, type PrInboxView } from "./pr-inbox";

/**
 * one-pull-requests-page-over-every-host. With Follow-up on two hosts or more, each host's copy reads its own Pull
 * requests page (the same account's PRs, plus what that host's own tracked workspaces add: the workspace, its queued
 * repair, its optional and cancelled checks). The page merges them into one view: one row per PR, the row whose host
 * tracks it in a workspace first, read marks the latest any host holds. Every action and the pane's reads go to the PR's
 * owner: the host whose workspace tracks it, else the lead (the Assistant's host, whose sections the page shows). Pure.
 */

export type HostView = { hostId: string; view: PrInboxView };

/** The merged view and, per PR key, the host its actions go to (each row carries it too, as `host`). */
export type MergedInbox = { view: PrInboxView; owners: Readonly<Record<string, string>> };

/**
 * One view over every host's. `lead` is the Assistant's host (its sections, custom sections, errors and wait); when
 * it didn't answer, the first host that did leads. `alias` renames a host's batch id to the page's own (a batch the
 * page split across hosts reads as one).
 */
export function mergeInboxViews(views: readonly HostView[], lead: string | null, alias: (hostId: string, batch: string) => string = (_h, b) => b): MergedInbox {
  const first = views.find(v => v.hostId === lead) ?? views[0];
  if (!first) throw new Error("mergeInboxViews needs at least one view.");
  const ordered = [first, ...views.filter(v => v !== first)];
  const rows = new Map<string, { hostId: string; pr: PrInboxView["prs"][number] }>();
  for (const { hostId, view } of ordered) for (const pr of view.prs) {
    const key = prKey(pr);
    const was = rows.get(key);
    // The lead's row stands unless another host tracks the PR in a workspace and the lead doesn't.
    if (!was || (!was.pr.workspace && pr.workspace)) rows.set(key, { hostId, pr });
  }
  const owners: Record<string, string> = {};
  for (const [key, r] of rows) owners[key] = r.pr.workspace ? r.hostId : first.hostId;
  const seen: Record<string, number> = {};
  const outcomes: PrInboxView["outcomes"] = {};
  const reviews: Record<string, number> = {};
  for (const { hostId, view } of ordered) {
    for (const [k, at] of Object.entries(view.seen)) seen[k] = Math.max(seen[k] ?? 0, at);
    for (const [k, o] of Object.entries(view.outcomes)) {
      // Each PR's outcome from the host its actions go to; another host's only when that one has none.
      if (outcomes[k] && owners[k] !== hostId) continue;
      outcomes[k] = o.batch ? { ...o, batch: alias(hostId, o.batch) } : o;
    }
    for (const [k, n] of Object.entries(view.reviews ?? {})) reviews[k] = Math.max(reviews[k] ?? 0, n);
  }
  const v = first.view;
  const viewOf = (hostId: string) => ordered.find(x => x.hostId === hostId)!.view;
  const view: PrInboxView = {
    ...v,
    prs: [...rows].map(([key, r]) => ({ ...r.pr, host: owners[key]! })),
    logins: [...new Set(ordered.flatMap(x => x.view.logins))],
    seen, outcomes,
    ...(Object.keys(reviews).length || v.reviews ? { reviews } : {}),
    reading: ordered.some(x => x.view.reading) || undefined,
    ...(ordered.some(x => x.view.reading) ? { readingKeys: [...rows].filter(([key, r]) => { const h = viewOf(r.hostId); return h.reading && (!h.readingKeys || h.readingKeys.includes(key)); }).map(([key]) => key) } : {}),
    waits: Object.fromEntries([...rows].flatMap(([key, r]) => { const h = viewOf(r.hostId), until = h.waitUntil; return until && !h.readingKeys?.includes(key) && isGithubRepo(r.pr.repo) ? [[key, until]] : []; })),
    // Any host restarting shows as a new boot: a batch queued before it settles as unconfirmed (invariant 871).
    boot: mergedBoot(ordered.map(x => ({ hostId: x.hostId, boot: x.view.boot }))),
    turn: Object.assign({}, ...ordered.map(x => x.view.turn ?? {})),
    listable: ordered.some(x => x.view.listable !== false),
  };
  if (view.reading === undefined) delete view.reading;
  return { view, owners };
}

/** The page's one boot over every host's (stable order). */
export const mergedBoot = (boots: readonly { hostId: string; boot?: string }[]): string =>
  [...boots].sort((a, b) => a.hostId.localeCompare(b.hostId)).map(b => `${b.hostId}:${b.boot ?? ""}`).join("|");

/** The keys of a batch grouped by the host each goes to; a key no read listed goes to the lead. */
export function splitByOwner(keys: readonly string[], owners: Readonly<Record<string, string>>, lead: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const k of keys) { const h = owners[k] ?? lead; (out.get(h) ?? out.set(h, []).get(h)!).push(k); }
  return out;
}
