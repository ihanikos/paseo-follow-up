import { keysFromBranch, linearKeysIn } from "./about";
import { prKeyOf } from "./forge";
/**
 * Which workspace already has an issue (invariant a-taken-issue-is-not-a-suggestion): one predicate for every surface
 * that offers to start work from an issue (New's list and its preselection, the dispatch preview and tool, Needs you's
 * raised issues, the brief's Since block). A live (unarchived) workspace has an issue when it links it, or when it
 * tracks a PR whose branch or title names its key. Built once per read as one key → workspace map from state already
 * in hand: no read of its own, no per-issue scan of every PR.
 */

type Identified = { key: string; url: string | null; source?: string | null };
/** The one form of an issue's link: `linear.app/<organization>/issue/<key>`, or a tracker's `<address>/…/issue(s)|browse/<key>`. Every reader goes by it. */
const ISSUE_LINK = "https?://([^/?#\\s]+)/((?:[^/?#\\s]+/)*?)(?:issues?|browse)/(?!\\d+(?:[/?#\\s]|$))";
const LINK = new RegExp(`^${ISSUE_LINK}([^/?#\\s]*)`, "i"), LINKS_IN = new RegExp(`${ISSUE_LINK}[A-Za-z][A-Za-z0-9]*-\\d+`, "gi");
/**
 * The organization in an issue's link, or null. A tracker on its own address
 * has the address in it (`tracker.example:acme`): two of them can both have an "acme". A repository's numbered issue has
 * none: its key (`owner/repo#42`) names the repository.
 */
export const issueOrg = (url: string | null | undefined): string | null => {
  const m = LINK.exec(url ?? "");
  if (!m) return null;
  const host = m[1].toLowerCase(), path = m[2].split("/").filter(Boolean).join(":").toLowerCase();
  return host === "linear.app" ? path || null : [host, path].filter(Boolean).join(":");
};
/** Which issue a link names: its organization and its key, whatever title, query or fragment follows. Null: not an issue's link. */
export function issueLink(url: string | null | undefined): { org: string; key: string } | null {
  const org = issueOrg(url), key = org && /^[A-Z][A-Z0-9]*-\d+(?!\w)/i.exec(LINK.exec(url!)![3]!)?.[0].toUpperCase();
  return org && key ? { org, key } : null;
}
/**
 * The link to the issue with this key in a text, if it has one: which organization's it is. A page on another address can
 * have an issue's form (a file, a tracker no Linear server here reads), so there only `orgs`, the organizations known
 * here (`LinearQueue.knownOrgs`), have issues: any other such link says nothing.
 */
export const issueUrlIn = (text: string, key: string, orgs: ReadonlySet<string> | undefined): string | null => text.match(LINKS_IN)?.find(u => {
  const at = issueLink(u);
  return at?.key === key.toUpperCase() && (/^https?:\/\/linear\.app\//i.test(u) || !!orgs?.has(at.org));
}) ?? null;
/** Whether two mentions can be one issue: the same key, and not two different organizations (a mention with no link names none). */
export function mayBeSame(a: Identified, b: Identified): boolean {
  const x = issueOrg(a.url), y = issueOrg(b.url);
  return a.key.toUpperCase() === b.key.toUpperCase() && (!x || !y || x === y);
}

/**
 * Whether the issue a Linear server answered with is the one a link names (its key may have moved). An answer with no link
 * of its own says so only from a server that lists the link's organization (`listed`); no link: any answer is.
 */
export const answersLink = (found: { url: string | null }, link: string | null | undefined, listed: boolean): boolean =>
  !issueOrg(link) || (issueOrg(found.url) ? issueOrg(found.url) === issueOrg(link) : listed);

export type IssueHolder = {
  workspaceId: string;
  title: string;
  /** "tracked": Follow-up follows it; "untracked": a live workspace it doesn't. */
  state: "tracked" | "untracked";
  /** How it has the issue: a tracked PR names it (where the work is), or only a link. */
  via: "pr" | "link";
  /** Whose issue it is, when the workspace's own link says so (`issueOrg`). Absent: known by its key alone. */
  org?: string;
};

export type IssueWorkspaceInput = {
  workspaces: readonly {
    id: string; title: string; archived: boolean; enable_tracking?: boolean;
    /** When it last did something (newest wins a tie between holders of the same kind). */
    activityAt?: string | null;
    prs: readonly { repo?: string; snapshot?: { title?: string; headBranch?: string } | null }[];
  }[];
  /**
   * Workspace id → every item it links (`follow_link_item`) by its key: Linear keys, `owner/name#12` GitHub issues, URLs.
   * A Linear issue's `url` says which organization's it is; null (or the key alone) when nothing does.
   */
  links: Iterable<readonly [string, readonly (string | { key: string; url: string | null })[]]>;
  /** The organizations known here (`issueUrlIn`): a web link to one of their issues says whose the workspace's PRs with its key are. */
  orgs?: ReadonlySet<string>;
};

/** An issue key's one spelling: Linear keys are case-insensitive (`acme-12` in a branch is ACME-12). */
export const issueKey = (key: string) => key.toUpperCase();

/**
 * Every issue key a branch or PR title names, as a whole token: `acme-12-retry` and "ACME-12: Retry" name ACME-12, and
 * `acme-123` never names ACME-12. A key is letters (then letters or digits), a dash, digits.
 */
export function keysIn(text: string | null | undefined): string[] {
  if (!text) return [];
  // The one matcher (invariant 365), any case since the result is only compared with keys a workspace already holds.
  return [...new Set([...linearKeysIn([text], { anyCase: true }), ...keysFromBranch(text)])];
}

/**
 * Key → the workspace that has it. Several have it: one tracking a PR that names it (that's where the work is) over one
 * that only links it, then the most recently active, then the first listed.
 *
 * Two Linear organizations can use one key (every-linear-server-feeds-the-queue). A workspace whose link names the
 * organization has that organization's issue only, its PRs on that key included. One known by the key alone (a branch, a
 * PR title, a link nothing names an organization for) has it for every organization: better one issue too few to start
 * than work started twice. The map has the best holder of a key under the key, of one organization's issue under
 * `<ORGANIZATION>/<KEY>`, and the best one known by the key alone under `/<KEY>`; read it with `holderOf`. A workspace that
 * holds a tracker's issue as a web link has it under the link and under `<ORGANIZATION>/<KEY>`, however the link is written.
 */
export function issueWorkspaces(input: IssueWorkspaceInput): Map<string, IssueHolder> {
  const live = new Map(input.workspaces.filter(w => !w.archived).map(w => [w.id, w]));
  const best = new Map<string, { holder: IssueHolder; at: string }>();
  const put = (name: string, next: { holder: IssueHolder; at: string }) => {
    const was = best.get(name);
    if (was && (was.holder.via === "pr" && next.holder.via === "link" || was.holder.via === next.holder.via && was.at >= next.at)) return;
    best.set(name, next);
  };
  const links = [...input.links].map(([id, items]) => [id, items.map(i => typeof i === "string" ? { key: issueKey(i), org: null } : { key: issueKey(i.key), org: issueOrg(i.url) })] as const);
  const pages = links.flatMap(([id, items]) => items.flatMap(i => { const page = issueLink(i.key); return page && input.orgs?.has(page.org) ? [[`${id} ${page.key}`, page.org] as const] : []; }));
  // An issue linked as one says it before a web link does.
  const orgs = new Map([...pages, ...links.flatMap(([id, items]) => items.flatMap(i => i.org ? [[`${id} ${i.key}`, i.org] as const] : []))]);
  const offer = (key: string, w: IssueWorkspaceInput["workspaces"][number], via: IssueHolder["via"]) => {
    const org = orgs.get(`${w.id} ${key}`);
    const next = { holder: { workspaceId: w.id, title: w.title, state: w.enable_tracking ? "tracked" as const : "untracked" as const, via, ...(org ? { org } : {}) }, at: w.activityAt ?? "" };
    put(key, next);
    put(issueKey(`${org ?? ""}/${key}`), next);
    const page = issueLink(key);
    if (page) put(issueKey(`${page.org}/${page.key}`), { ...next, holder: { ...next.holder, org: page.org } });
  };
  for (const w of live.values()) for (const pr of w.prs) {
    const keys = [...keysIn(pr.snapshot?.headBranch), ...keysIn(pr.snapshot?.title), ...githubIssueKeysIn(pr.repo, pr.snapshot?.headBranch)];
    for (const key of new Set(keys)) offer(key, w, "pr");
  }
  for (const [id, items] of links) {
    const w = live.get(id);
    if (w) for (const { key } of items) offer(key, w, "link");
  }
  for (const { holder: { org }, key } of [...best].map(([key, v]) => ({ key, holder: v.holder }))) {
    const any = org && key.startsWith(issueKey(`${org}/`)) ? best.get(key.slice(org.length)) : undefined;
    if (any) put(key, any);
  }
  return new Map([...best].map(([key, v]) => [key, v.holder]));
}

/**
 * The holder of one issue, from a map `issueWorkspaces` built. `url`: the issue's link; when it names an organization, a
 * workspace on another one's issue with the same key isn't it. Without one, any holder of the key is.
 */
export function holderOf<T>(map: ReadonlyMap<string, T>, key: string | null | undefined, url?: string | null): T | null {
  if (!key) return null;
  const k = issueKey(key), org = issueOrg(url), any = map.get(k) ?? null;
  if (!org) return any;
  return map.get(issueKey(`${org}/${k}`)) ?? (any && !(any as { org?: string }).org ? any : map.get(`/${k}`) ?? null);
}

/**
 * The GitHub issue a tracked PR's branch names, as `owner/name#12`: Dispatch names a GitHub issue's branch
 * `issue-12-…` (`branchFor`), so the PR it opens holds that issue. Only in the PR's own repository.
 */
export function githubIssueKeysIn(repo: string | null | undefined, branch: string | null | undefined): string[] {
  const m = repo && branch ? /(?:^|\/)issue-(\d+)(?![0-9])/.exec(branch) : null;
  return m ? [issueKey(prKeyOf(repo!, Number(m[1])))] : [];
}

/**
 * One source's live workspace (a-source-names-its-own-repo-and-holder): the PR's tracking workspace for a pull request,
 * else whoever holds the source's own key in the map `issueWorkspaces` built, for every kind with a key (a Linear
 * issue, a GitHub issue, a link). The same keys `follow_link_item` and tracked PRs use; a typed sentence has none.
 */
export function sourceHolder<T>(source: { kind: string; key: string | null; url?: string | null }, holders: ReadonlyMap<string, T>, prHolder?: () => T | null): T | null {
  if (source.kind === "pr") { const own = prHolder?.() ?? null; if (own) return own; }
  return source.kind === "text" ? null : holderOf(holders, source.key, source.url);
}
