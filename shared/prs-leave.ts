import { workspaceSegment } from "./workspace-segment";

/**
 * Where the Pull requests page's Back goes (docs/prs.md#back-from-the-page, invariant prs-back-leaves-the-page): the
 * newest place in the app's own history that isn't this page, however many steps the page itself took since (List to
 * Stats, one PR to the next, a link). Pure, so every history is a test.
 */
export type LeaveWorkspace = { readonly hostId: string; readonly id: string };
export type Leave<W extends LeaveWorkspace = LeaveWorkspace> =
  /** `steps`: how far back in the history. `place`: what is there, when it is cheap to name. */
  | { kind: "back"; steps: number; place: { kind: "workspace"; ref: W } | { kind: "home" } | null }
  /** Nothing to go back to, or its workspace is gone: Follow-up's Home. */
  | { kind: "home" };

const pathOf = (url: string | null | undefined): string | null => { try { return url ? new URL(url).pathname.replace(/\/+$/, "") : null; } catch { return null; } };
const decoded = (s: string): string => { try { return decodeURIComponent(s); } catch { return s; } };

/**
 * `entries` and `at`: the browser's history and the place in it now; null where the browser doesn't list it. `screen` and
 * `home`: the last part of the page's own address and of Home's. `workspaces`: the ones Paseo lists now; `listed`: the
 * hosts it has listed any of so far, since a list still on its way says nothing about what is gone.
 */
export function leaveTo<W extends LeaveWorkspace>(o: { entries: readonly { url: string | null }[] | null; at: number; screen: string; home: string; workspaces: readonly W[]; listed: ReadonlySet<string> }): Leave<W> {
  const onPage = (path: string) => /\/plugin\/follow-up\//.test(path) && path.endsWith(`/${o.screen}`);
  for (let i = Math.min(o.at, o.entries?.length ?? 0) - 1; i >= 0; i--) {
    const path = pathOf(o.entries![i]!.url);
    if (path === null) return { kind: "home" };
    if (onPage(path)) continue;
    const steps = o.at - i;
    const ws = /^\/h\/([^/]+)\/workspace\/([^/]+)/.exec(path);
    if (ws) {
      const host = decoded(ws[1]!), ref = o.workspaces.find(w => w.hostId === host && workspaceSegment(w.id) === decoded(ws[2]!));
      if (ref) return { kind: "back", steps, place: { kind: "workspace", ref } };
      // Archived or gone since: its page would only say so.
      return o.listed.has(host) ? { kind: "home" } : { kind: "back", steps, place: null };
    }
    return { kind: "back", steps, place: /\/plugin\/follow-up\//.test(path) && path.endsWith(`/${o.home}`) ? { kind: "home" } : null };
  }
  return { kind: "home" };
}
