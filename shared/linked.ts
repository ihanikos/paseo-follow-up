import { z } from "zod";
import { classifyUrl, keysFromBranch } from "./about";
import { cacheAge } from "./cache-age";
import { githubIssueOfUrl, githubIssueUrl, prKeyOf } from "./forge";
import { lazySchema } from "./lazy-schema";
import { answersLink, issueLink, issueOrg, mayBeSame } from "./issue-workspace";

/**
 * Linked items (1.4.0-beta.28): the verified things a workspace's work is about (Linear issues, Slack threads, Claude
 * artifacts, docs, GitHub issues, other links), tracked per workspace like PRs. Kept in linked.json beside state.json,
 * never in state.json's hot path. Pure: identity, dedupe, the cap, exclusions and the Linear check queue are all here.
 *
 * Precision over recall: a Linear key extracted from text is only a *candidate* until Linear confirms it, and only if
 * its team prefix is a known Linear team; candidates never render. A key Linear says doesn't exist is remembered and
 * never checked again. PRs are not linked items (they have their own card).
 */

export const LINKED_KINDS = ["linear", "slack", "artifact", "doc", "issue", "link"] as const;
export type LinkedKind = typeof LINKED_KINDS[number];
export const LINKED_ORIGINS = ["registered", "manual", "spec", "published", "extracted"] as const;
export type LinkedOrigin = typeof LINKED_ORIGINS[number];
/** Who may overwrite whom when the same key arrives again: a later, more trusted origin upgrades the record. */
const TRUST: Record<LinkedOrigin, number> = { manual: 4, registered: 3, spec: 2, published: 2, extracted: 1 };
export const lessTrusted = (a: LinkedOrigin, b: LinkedOrigin): boolean => TRUST[a] < TRUST[b];
export const STATUS_TONES = ["done", "active", "todo", "cancelled"] as const;

export const LIMITS = { items: 50, excluded: 200, candidates: 40, rejected: 2000, checksPerDrain: 6, dailyChecks: 120 } as const;
/** Said at the cap, by the server and by the sheet (which then offers no Add row). */
export const LINKED_FULL = `${LIMITS.items} linked. Remove one to add another.`;
/** A candidate whose check failed (Linear unreachable) waits 1h, 6h, then 24h, then is dropped. */
export const RETRY_MS = [3_600_000, 6 * 3_600_000, 24 * 3_600_000] as const;
export const TEAMS_TTL_MS = 24 * 3_600_000;
/** A link no Linear server here could confirm is read again at its first sighting after this long: its server may list it by then. */
export const LINK_RETRY_MS = 24 * 3_600_000;

const short = (n: number) => z.string().max(n);
export const linkedItemSchema = lazySchema(() => z.object({
  key: short(300),
  kind: z.enum(LINKED_KINDS),
  url: short(2000).nullable(),
  title: short(200).nullable(),
  status: short(60).nullable().default(null),
  statusTone: z.enum(STATUS_TONES).nullable().default(null),
  origin: z.enum(LINKED_ORIGINS),
  by: short(120).nullable().default(null),
  why: short(140).nullable().default(null),
  firstSeen: z.string(),
  lastSeen: z.string(),
  checkedAt: z.string().nullable().default(null),
  /**
   * A Linear issue someone gave a link to, so `url` says which organization's it is. Absent: known by its key alone, and
   * `url` is only the first Linear server's answer (every item from before this field, a pasted link's included).
   */
  byLink: z.boolean().optional(),
}));
export type LinkedItem = z.infer<typeof linkedItemSchema>;
/** A link or key given on purpose while Linear couldn't be read: it waits, in order, to be linked the way it would have been then (`LinkedService.attempt`). */
const askedSchema = lazySchema(() => z.object({ key: short(40), url: short(2000).nullable(), origin: z.enum(["registered", "manual"]), by: short(200), why: short(140).nullable(), title: short(200).nullable(), at: z.string().default(""), retryAt: z.string().nullable(), failures: z.number().int().min(0) }));
export type Asked = z.infer<typeof askedSchema>;
/** `item`: what was removed, so Undo brings it back as it was. `url`: the link that says whose issue was removed; absent, every organization's with that key. */
const exclusionSchema = lazySchema(() => z.object({ key: short(300), at: z.string(), by: short(120), reason: short(200).nullable().default(null), item: linkedItemSchema.nullable().default(null), url: short(2000).optional(), /** What waited for Linear and went with it: Undo brings it back too. */ asked: z.array(askedSchema).optional() }));
/**
 * `strong`: seen in a tool receipt, the developer's words, the goal or a PR. A key only an agent's prose mentions is
 * weak and waits for a second sighting (`seen` ≥ 2) before Linear is asked.
 */
const candidateSchema = lazySchema(() => z.object({ key: short(40), seen: z.number().int().min(1), firstSeen: z.string(), retryAt: z.string().nullable().default(null), failures: z.number().int().min(0).default(0), strong: z.boolean().default(true), /** The link it was seen as, which names its organization: a strong one, unless the candidate is weak. */ url: short(2000).optional() }));
export const workspaceLinksSchema = lazySchema(() => z.object({
  items: z.array(linkedItemSchema).default([]),
  excluded: z.array(exclusionSchema).default([]),
  candidates: z.array(candidateSchema).default([]),
  asked: z.array(askedSchema).optional(),
}));
export type WorkspaceLinks = z.infer<typeof workspaceLinksSchema>;
export const linkedFileSchema = lazySchema(() => z.object({
  version: z.literal(1),
  workspaces: z.record(z.string(), workspaceLinksSchema).default({}),
  /**
   * What Linear couldn't confirm, with when (oldest dropped past the cap): a key it said doesn't exist, never checked
   * again, and under `<organization>/<KEY>` a link that wasn't found or got another organization's issue, checked again
   * after LINK_RETRY_MS.
   */
  rejected: z.record(z.string(), z.string()).default({}),
  /** Known Linear team prefixes ("ACME"), read at most once a day. Null until read: candidates wait. */
  teams: z.object({ keys: z.array(z.string()), at: z.string() }).nullable().default(null),
  daily: z.object({ date: z.string(), count: z.number().int() }).nullable().default(null),
  migrations: z.array(z.string()).default([]),
}));
export type LinkedFile = z.infer<typeof linkedFileSchema>;
export const emptyLinkedFile = (): LinkedFile => ({ version: 1, workspaces: {}, rejected: {}, teams: null, daily: null, migrations: [] });
export const emptyWorkspaceLinks = (): WorkspaceLinks => ({ items: [], excluded: [], candidates: [] });

// ---------- identity ----------

const LINEAR_KEY = /^([A-Z][A-Z0-9]{1,9})-(\d{1,6})$/;
/** "acme-2468" → "ACME-2468"; null when it isn't key-shaped. */
export function linearKey(raw: string): string | null {
  const m = LINEAR_KEY.exec(raw.trim().toUpperCase());
  return m && Number(m[2]) > 0 ? `${m[1]}-${Number(m[2])}` : null;
}
export const teamOf = (key: string) => key.split("-")[0];

export type Classified = { kind: LinkedKind; key: string; url: string | null } | { kind: "pr"; key: string; url: string };
/**
 * What a pasted or registered reference is. Linear keys and URLs, Slack threads (a reply collapses to its thread),
 * claude.ai artifacts, Google and Notion docs, GitHub issues, a PR (refused by the caller), and, only when `explicit`
 * (an agent or the developer linked it on purpose), any other http(s) URL.
 */
export function classifyLink(raw: string, explicit = false): Classified | null {
  const text = raw.trim();
  const key = linearKey(text);
  if (key) return { kind: "linear", key, url: null };
  if (!/^https?:\/\//i.test(text)) return null;
  const known = classifyUrl(text);
  if (known?.kind === "pr") return { kind: "pr", key: known.key, url: known.url! };
  if (known) return { kind: known.kind === "linear" ? "linear" : known.kind as LinkedKind, key: known.key, url: known.url };
  let u: URL;
  try { u = new URL(text.replace(/[.,;:!?*]+$/, "")); } catch { return null; }
  const issue = githubIssueOfUrl(u);
  if (issue) return { kind: "issue", key: prKeyOf(issue.repo, issue.number), url: githubIssueUrl(issue.repo, issue.number) };
  if (!explicit) return null;
  u.hash = "";
  return { kind: "link", key: u.toString(), url: u.toString() };
}

/**
 * What a reference given on purpose is in this workspace. A link at a tracker's own address doesn't say by itself that it
 * is an issue's: it is the Linear issue that is linked here, waits here or was removed here with its organization and key.
 */
export function classifyHere(raw: string, ws: Partial<Pick<WorkspaceLinks, "items" | "asked" | "excluded">> | undefined): Classified | null {
  const c = classifyLink(raw, true), at = c?.kind === "link" && !ws?.items?.some(i => i.key === c.key) ? issueLink(c.url) : null;
  const known = at && [...ws?.items ?? [], ...ws?.asked ?? [], ...(ws?.excluded ?? []).map(e => ({ key: e.key, url: e.url ?? e.item?.url }))].some(x => x.key === at.key && issueOrg(x.url) === at.org);
  return known ? { kind: "linear", key: at.key, url: c!.url } : c;
}

// ---------- upsert, exclusion, the cap ----------

export type ItemInput = Pick<LinkedItem, "key" | "kind" | "url"> & Partial<Pick<LinkedItem, "title" | "status" | "statusTone" | "by" | "why" | "checkedAt" | "byLink">> & { origin: LinkedOrigin };
/**
 * The one rule for a Linear link seen in passing (`c`) and the item with its key: what a link may still do to it.
 * An item someone gave a link to (`byLink`) is that organization's, whatever else is seen: only a link given on purpose
 * changes it. Without one, a strong link says whose it is: at once when Linear's own answer (the item's URL) names that
 * organization, else once Linear confirmed the link. Confirmed as another organization's issue than that answer, it takes
 * the place of an item only found, never of one linked on purpose. A key alone, or a link only mentioned, changes nothing.
 */
const canSettle = (item: Pick<LinkedItem, "url" | "byLink" | "origin">, c: { url?: string | null; strong: boolean }) =>
  c.strong && !!issueOrg(c.url) && !item.byLink && (!issueOrg(item.url) || issueOrg(item.url) === issueOrg(c.url) || item.origin === "extracted");
/**
 * The trust rule for a link or key given on purpose: another organization's issue with its key that someone more trusted
 * (manual > registered) linked here stays, and as trusted so does one given a link when this is a key alone.
 */
export const staysOver = (item: Pick<LinkedItem, "key" | "url" | "byLink" | "origin">, input: Pick<ItemInput, "key" | "url" | "byLink" | "origin">): boolean =>
  !mayBeSame(item, input) && (TRUST[input.origin] < TRUST[item.origin] || TRUST[input.origin] === TRUST[item.origin] && !!item.byLink && !input.byLink);
/**
 * What waits for Linear with this key and is in its way. "outranked": someone more trusted linked the key, or another
 * organization's issue, and until Linear answers nothing says this link is about theirs. "behind": a key alone is the
 * issue linked before it, so it waits for that one. `before`: this one waits too, and what came after it isn't ahead.
 */
export function waitsOn(waiting: readonly Asked[], q: Pick<Asked, "key" | "url" | "origin">, before: readonly Asked[] = waiting): "outranked" | "behind" | null {
  const over = (a: Asked) => TRUST[a.origin] - TRUST[q.origin];
  if (q.url) return waiting.some(a => a.key === q.key && over(a) > 0 && issueOrg(a.url) !== issueOrg(q.url)) ? "outranked" : null;
  return before.some(a => a.key === q.key && over(a) >= 0) ? "behind" : null;
}
/** After an item is added, changed or put back: the link waiting with its key settles it now, waits on, or has nothing left to say and goes. */
export function settleItem(ws: WorkspaceLinks, key: string): void {
  const item = ws.items.find(i => i.key === key), c = ws.candidates.find(c => c.key === key);
  if (!item || !c) return;
  if (canSettle(item, c) && issueOrg(item.url) === issueOrg(c.url)) item.byLink = true;
  if (!canSettle(item, c)) ws.candidates = ws.candidates.filter(c => c.key !== key);
}
/** A mention as its link states it: an item's URL counts only when a link gave it. */
const stated = (i: { key: string; url: string | null; byLink?: boolean }) => ({ key: i.key, url: i.byLink ? i.url : null });
/** Whether a removal keeps a mention out: the same key, and not another organization's issue than the one removed. */
export const keepsOut = (e: WorkspaceLinks["excluded"][number], m: { key: string; url: string | null }) => e.key === m.key && mayBeSame({ key: e.key, url: e.url ?? null }, m);
/** Whether the removals of this key already keep this issue out (`url`: whose it is): one of its own, or of the key alone. */
export const isExcluded = (excluded: WorkspaceLinks["excluded"], key: string, url: string | null | undefined): boolean => excluded.some(e => e.key === key && [null, issueOrg(url)].includes(issueOrg(e.url)));
/** A link put on an issue Linear answered for with no link: whose words those are isn't known, so they go. One never read keeps the title it was given. */
const linkOver = (i: LinkedItem) => { if (i.kind === "linear" && !i.url && i.checkedAt) i.title = i.status = i.statusTone = i.checkedAt = null; };
export type UpsertResult = { ok: true; item: LinkedItem; created: boolean } | { ok: false; reason: "excluded" | "cap" | /** Another organization's issue has its key here and stays. */ "other" };

/**
 * Adds or refreshes one item. The same key from another origin merges into one record: fields fill in, and a more
 * trusted origin (manual > registered > spec/published > extracted) takes over. An excluded key is refused unless the
 * developer adds it by hand, which clears the exclusion; a removed link keeps out only its own organization's issue.
 * Past the cap the oldest extracted item makes room; registered, manual and derived items are never evicted silently,
 * so adding past the cap with none to evict is refused. One item a key: of two organizations' issues with it, the more
 * trusted one stands, then a link over a key alone, then the later (`staysOver`): the other is refused, or replaced whole. One
 * only seen in passing replaces none that was linked or given a link (`canSettle`).
 */
export function upsertItem(ws: WorkspaceLinks, input: ItemInput, now: number): UpsertResult {
  const at = new Date(now).toISOString();
  // The developer's takes a removal back, once nothing refuses it: what is refused changes nothing.
  const excluded = ws.excluded.filter(e => !keepsOut(e, stated(input)));
  if (input.origin !== "manual" && excluded.length < ws.excluded.length) return { ok: false, reason: "excluded" };
  const prior = ws.items.find(i => i.key === input.key);
  if (prior) {
    const other = !mayBeSame(prior, input);
    if (other) {
      if (input.origin === "extracted" ? !canSettle(prior, { url: input.url, strong: !!input.byLink }) : staysOver(prior, input)) return { ok: false, reason: "other" };
      prior.title = prior.status = prior.statusTone = prior.checkedAt = prior.by = prior.why = null;
      prior.origin = input.origin; prior.firstSeen = at; delete prior.byLink;
    }
    ws.excluded = excluded;
    const upgrade = TRUST[input.origin] > TRUST[prior.origin];
    if (input.url && input.byLink) { linkOver(prior); prior.byLink = true; }
    prior.url = input.url ?? prior.url;
    prior.title = (input.origin === "extracted" ? prior.title ?? input.title : input.title ?? prior.title) ?? null;
    if (input.status !== undefined) { prior.status = input.status; prior.statusTone = input.statusTone ?? null; }
    if (input.checkedAt !== undefined) prior.checkedAt = input.checkedAt;
    if (upgrade) { prior.origin = input.origin; prior.by = input.by ?? prior.by; prior.why = input.why ?? prior.why; }
    else { prior.why ??= input.why ?? null; prior.by ??= input.by ?? null; }
    prior.lastSeen = at;
    settleItem(ws, input.key);
    return { ok: true, item: prior, created: other };
  }
  if (ws.items.length >= LIMITS.items) {
    const evictable = ws.items.filter(i => i.origin === "extracted").sort((a, b) => a.lastSeen.localeCompare(b.lastSeen))[0];
    if (!evictable) return { ok: false, reason: "cap" };
    ws.items.splice(ws.items.indexOf(evictable), 1);
  }
  const item: LinkedItem = linkedItemSchema.parse({
    key: input.key, kind: input.kind, url: input.url, title: input.title?.slice(0, 200) ?? null, status: input.status ?? null, statusTone: input.statusTone ?? null,
    origin: input.origin, by: input.by ?? null, why: input.why?.slice(0, 140) ?? null, firstSeen: at, lastSeen: at, checkedAt: input.checkedAt ?? null, ...(input.url && input.byLink ? { byLink: true } : {}),
  });
  ws.items.push(item); ws.excluded = excluded;
  settleItem(ws, input.key);
  return { ok: true, item, created: true };
}

/**
 * Removes an item (developer or agent) and remembers it, so no origin brings it back. Returns the removed item. `url`:
 * the link it was removed by; another organization's item with the key stays, and only the link's own is kept out.
 */
export function excludeItem(ws: WorkspaceLinks, key: string, by: string, reason: string | null, now: number, url: string | null = null): LinkedItem | null {
  const at = new Date(now).toISOString();
  const i = ws.items.findIndex(x => x.key === key && mayBeSame(x, { key, url }));
  const removed = i >= 0 ? ws.items.splice(i, 1)[0] : null;
  ws.candidates = ws.candidates.filter(c => !(c.key === key && mayBeSame({ key, url: c.url ?? null }, { key, url })));
  const asked = ws.asked?.filter(a => a.key === key && mayBeSame(a, { key, url })) ?? [];
  if (asked.length) ws.asked = ws.asked!.filter(a => !asked.includes(a));
  // Named by its key: whose issue goes is what the links on it say, when they agree.
  const gone = [...removed ? [stated(removed)] : [], ...asked];
  if (!url && gone.every(g => issueOrg(g.url) === issueOrg(gone[0]!.url))) url = gone[0]?.url ?? null;
  // Kept once, unless what is removed now is an issue the earlier removals of this key don't keep out, or waited (Undo brings that back).
  if (asked.length || !isExcluded(ws.excluded, key, url)) ws.excluded.push({ key, at, by, reason: reason?.slice(0, 200) ?? null, item: removed, ...(url ? { url } : {}), ...(asked.length ? { asked } : {}) });
  if (ws.excluded.length > LIMITS.excluded) ws.excluded.splice(0, ws.excluded.length - LIMITS.excluded);
  return removed;
}
/**
 * Undo: the key's latest exclusion (`url`: that link's own) goes, and the removed item (when given) comes back as it was, with
 * what waited for Linear. False, and nothing changes, when there is none or the key was linked again since (what waited already doesn't count).
 */
export function unexcludeItem(ws: WorkspaceLinks, key: string, restore?: LinkedItem | null, url: string | null = null): boolean {
  const own = ws.excluded.filter(e => keepsOut(e, { key, url }) && (!e.item || mayBeSame(e.item, { key, url })));
  const last = (url ? own.filter(e => issueOrg(e.url) === issueOrg(url)).at(-1) : null) ?? own.at(-1);
  restore ??= last?.item;
  if (!last || (restore || last.asked) && (ws.items.some(i => i.key === key) || waitingFor(ws, key).some(a => a.at > last.at))) return false;
  // What comes back is no longer kept out by a removal of the key alone either.
  ws.excluded = ws.excluded.filter(e => e !== last && !(restore && keepsOut(e, restore)));
  if (last.asked) ws.asked = [...last.asked, ...ws.asked ?? []].sort((a, b) => a.at.localeCompare(b.at));
  if (restore) { ws.items.push(restore); settleItem(ws, key); }
  return true;
}

// ---------- Linear candidates and the check queue ----------

/** What a check's outcome is remembered under: a link is its own organization's issue, whatever the key alone is. */
export const outcomeId = (key: string, url: string | null | undefined) => { const org = issueOrg(url); return org ? `${org}/${key}` : key; };
/** Whether Linear already said it can't confirm this mention: a key for good, a link for LINK_RETRY_MS. */
export function isRejected(rejected: Readonly<Record<string, string>>, key: string, url: string | null | undefined, now: number): boolean {
  const id = outcomeId(key, url), at = rejected[id];
  return !!at && (id === key || cacheAge(now, Date.parse(at)) < LINK_RETRY_MS);
}
function reject(file: LinkedFile, id: string, at: string): void {
  file.rejected[id] = at;
  const ids = Object.keys(file.rejected);
  if (ids.length > LIMITS.rejected) for (const k of ids.sort((a, b) => file.rejected[a].localeCompare(file.rejected[b])).slice(0, ids.length - LIMITS.rejected)) delete file.rejected[k];
}

/**
 * An extracted Linear-shaped key, or a link (`url`). Known items refresh their lastSeen; excluded and rejected mentions,
 * and keys whose team prefix isn't a known Linear team, are dropped on the spot. So is one a full list has no room for:
 * its read couldn't be kept, and the next sighting would only repeat it. What a link may do to an item that is here is
 * `canSettle`'s to say; one Linear must confirm first waits, and the item stands until then. While a link given on
 * purpose waits with the key (`asked`), a sighting says nothing. Returns whether it is (now) a candidate.
 */
export function noteCandidate(file: LinkedFile, workspaceId: string, raw: string, now: number, strong = true, url: string | null = null): boolean {
  const key = linearKey(raw);
  if (!key || isRejected(file.rejected, key, url, now)) return false;
  const ws = file.workspaces[workspaceId] ??= emptyWorkspaceLinks();
  if (ws.excluded.some(e => keepsOut(e, { key, url }))) return false;
  const item = ws.items.find(i => i.key === key), c = ws.candidates.find(c => c.key === key);
  if (item) item.lastSeen = new Date(now).toISOString();
  if (ws.asked?.some(a => a.key === key)) return false;
  if (item) {
    if (!canSettle(item, { url, strong })) return false;
    if (issueOrg(item.url) === issueOrg(url)) { item.byLink = true; settleItem(ws, key); return false; }
  } else if (ws.items.length >= LIMITS.items && !ws.items.some(i => i.origin === "extracted" && cacheAge(now, Date.parse(i.lastSeen)) >= RETRY_MS[0])) return false;
  if (!url && file.teams && !file.teams.keys.includes(teamOf(key))) return false;
  if (c) {
    const was = issueOrg(c.url);
    if (strong && !c.strong) { if (url) c.url = url; else delete c.url; }
    else if (url && strong === c.strong) c.url ??= url;
    // Another issue waits for nothing the last one came to.
    if (issueOrg(c.url) !== was) { c.failures = 0; c.retryAt = null; }
    c.seen++; c.strong ||= strong; return true;
  }
  ws.candidates.push({ key, seen: 1, firstSeen: new Date(now).toISOString(), retryAt: null, failures: 0, strong, ...(url ? { url } : {}) });
  if (ws.candidates.length > LIMITS.candidates) ws.candidates.splice(0, ws.candidates.length - LIMITS.candidates);
  return true;
}

/**
 * A link or key given on purpose that Linear couldn't confirm just now waits its turn, over anything only seen. Null when
 * it does, else why not. A removal the developer's takes back stands until it is linked: Linear may still refuse it.
 */
export function noteAsked(ws: WorkspaceLinks, q: Omit<Asked, "retryAt" | "failures">): "excluded" | "cap" | "other" | "waiting" | "full" | null {
  const waiting = ws.asked ?? [], item = ws.items.find(i => i.key === q.key);
  if (item && staysOver(item, { ...q, byLink: !!q.url })) return "other";
  if (waitsOn(waiting, q) === "outranked") return "waiting";
  if (q.origin !== "manual" && ws.excluded.some(e => keepsOut(e, q))) return "excluded";
  if (!item && ws.items.length >= LIMITS.items && !ws.items.some(i => i.origin === "extracted")) return "cap";
  const last = waiting.findLast(a => a.key === q.key), rest = last && last.origin === q.origin && last.url === q.url ? waiting.filter(a => a !== last) : waiting;
  if (rest.length >= LIMITS.candidates) return "full";
  ws.asked = [...rest, { ...q, retryAt: null, failures: 0 }];
  ws.candidates = ws.candidates.filter(c => c.key !== q.key);
  return null;
}
/** What waits with this key, in the order it was given. */
export const waitingFor = (ws: WorkspaceLinks | undefined, key: string): Asked[] => ws?.asked?.filter(a => a.key === key) ?? [];
/** The same one waiting, whatever its tries came to. */
export const sameAsked = (a: Asked, b: Asked) => a.key === b.key && a.url === b.url && a.origin === b.origin && a.by === b.by && a.why === b.why && a.at === b.at;
/** Once it is linked, what waited with its key before it, no more trusted, is overtaken; `q` itself is done. */
export function dropAsked(ws: WorkspaceLinks, q: Asked | null, over?: Pick<Asked, "key" | "origin">): void {
  const at = q ? ws.asked?.findIndex(a => sameAsked(a, q)) ?? -1 : ws.asked?.length ?? 0;
  const left = ws.asked?.filter((a, i) => i !== at && !(over && i < at && a.key === over.key && TRUST[a.origin] <= TRUST[over.origin])) ?? [];
  if (left.length) ws.asked = left; else delete ws.asked;
}
/** A check of one that waits failed: it is tried again after 1, 6 and 24 h, then dropped. */
export function askedFailed(ws: WorkspaceLinks, q: Asked, now: number): void {
  const a = ws.asked?.find(a => sameAsked(a, q));
  if (a && ++a.failures > RETRY_MS.length) dropAsked(ws, a);
  else if (a) a.retryAt = new Date(now + RETRY_MS[a.failures - 1]).toISOString();
}

/** The team list arrived: candidates whose prefix isn't a Linear team ("STATUS-1025", "REVISION-2026") go for good. */
export function setTeams(file: LinkedFile, keys: string[], now: number): void {
  file.teams = { keys: [...new Set(keys)].sort(), at: new Date(now).toISOString() };
  for (const ws of Object.values(file.workspaces)) ws.candidates = ws.candidates.filter(c => c.url || keys.includes(teamOf(c.key)));
}

/** Up to `max` candidates due for a Linear check, oldest first. No key while the team list is unknown (a link isn't held to it); weak ones wait for a second sighting. */
export function dueChecks(file: LinkedFile, now: number, max: number = LIMITS.checksPerDrain): { workspaceId: string; key: string; url?: string }[] {
  const due: { workspaceId: string; key: string; url?: string; firstSeen: string }[] = [];
  const seen = new Set<string>();
  for (const [workspaceId, ws] of Object.entries(file.workspaces)) for (const c of ws.candidates) {
    if (c.retryAt && Date.parse(c.retryAt) > now) continue;
    if (!c.strong && c.seen < 2) continue;
    if (!c.url && !file.teams?.keys.includes(teamOf(c.key))) continue;
    due.push({ workspaceId, key: c.key, ...(c.url ? { url: c.url } : {}), firstSeen: c.firstSeen });
  }
  // One check an issue. A link's comes before its key's: the key's answer is the first server's, and settles what waits on it.
  const id = (d: { key: string; url?: string }) => outcomeId(d.key, d.url);
  return due.sort((a, b) => Number(!a.url) - Number(!b.url) || a.firstSeen.localeCompare(b.firstSeen)).filter(d => !seen.has(id(d)) && seen.add(id(d))).slice(0, max).map(({ firstSeen: _, ...d }) => d);
}

export type LinearIssueFacts = { title: string; state: string | null; url: string | null };
/** "In Progress" → active; "Done"/"Merged" → done; "Canceled"/"Duplicate" → cancelled; else todo. */
export function toneOf(state: string | null): LinkedItem["statusTone"] {
  if (!state) return null;
  const s = state.toLowerCase();
  if (/cancel|duplicate|won.?t/.test(s)) return "cancelled";
  if (/done|complete|merged|released|closed/.test(s)) return "done";
  if (/progress|review|started|doing|active|testing/.test(s)) return "active";
  return "todo";
}

/**
 * One check's result, for every workspace holding the key as a candidate. Found: it becomes an extracted item with
 * Linear's title, state and URL. Not found: rejected for good. A failure: retried with back-off, then dropped.
 * `url`: the link it was read by, on the server that lists that organization: only about candidates seen with a link to
 * it, and not found there is no word on the key elsewhere. `asked`: the link the check was for, also when no server lists
 * its organization and the first one answered its key. A link that isn't found, or whose key got another organization's
 * issue, is remembered as such, so its next sighting isn't read again at once. `listed`: whether the server that answered
 * lists the link's organization (false for an answer to the key that is used again for one link only).
 */
export function applyCheck(file: LinkedFile, key: string, result: { found: LinearIssueFacts | null } | { error: string }, now: number, url: string | null = null, asked: string | null = url, listed = !!url): void {
  const at = new Date(now).toISOString();
  const found = "found" in result ? result.found : null;
  if ("found" in result && !found && !url) reject(file, key, at);
  if ("found" in result && asked && !(found && answersLink(found, asked, listed))) reject(file, outcomeId(key, asked), at);
  // What this answers: the link it was for and, read by its key, the key alone and any link to the organization that answered.
  const answers = new Set([outcomeId(key, asked), ...(url ? [] : [key, outcomeId(key, found?.url)])]);
  for (const ws of Object.values(file.workspaces)) {
    const c = ws.candidates.find(c => c.key === key);
    if (!c || !answers.has(outcomeId(key, c.url))) continue;
    if ("error" in result) {
      c.failures++;
      // By key: a write copies the item, and `c` is no longer the object its list holds.
      if (c.failures > RETRY_MS.length) ws.candidates = ws.candidates.filter(x => x.key !== key);
      else c.retryAt = new Date(now + RETRY_MS[c.failures - 1]).toISOString();
      continue;
    }
    ws.candidates = ws.candidates.filter(x => x.key !== key);
    if (found && answersLink(found, c.url, listed)) upsertItem(ws, { key, kind: "linear", url: found.url ?? c.url ?? null, title: found.title, status: found.state, statusTone: toneOf(found.state), origin: "extracted", checkedAt: at, byLink: !!c.url && c.strong }, now);
  }
}

/** The daily check budget, shared by every workspace. */
export function takeBudget(file: LinkedFile, now: number, cap: number = LIMITS.dailyChecks): boolean {
  const date = new Date(now).toISOString().slice(0, 10);
  const count = file.daily?.date === date ? file.daily.count : 0;
  if (count >= cap) return false;
  file.daily = { date, count: count + 1 };
  return true;
}

// ---------- what the panel shows ----------

/** Per-kind counts for the chip: verified items only, without the spec (its own chip sits beside it). */
export function linkedCounts(ws: WorkspaceLinks | undefined, specUrl: string | null = null): Partial<Record<LinkedKind, number>> {
  const counts: Partial<Record<LinkedKind, number>> = {};
  for (const i of ws?.items ?? []) {
    if (i.origin === "spec" || specUrl && i.url === specUrl) continue;
    counts[i.kind] = (counts[i.kind] ?? 0) + 1;
  }
  return counts;
}

// ---------- migration from Summary links ----------

export const ABOUT_MIGRATION = "about-links-1";
type AboutLinkLike = { kind: string; key: string; url: string | null; title: string | null; state?: string | null };
/**
 * One-time: carries over only what was verified. A Linear link with a title was confirmed by Linear; Slack threads with
 * a channel, artifacts and docs are URL-shaped. Bare Linear keys (today's "couldn't be read" rows) become candidates
 * and go through the normal check queue; PRs and generic links are dropped.
 */
export function migrateAboutLinks(file: LinkedFile, about: Record<string, { links: AboutLinkLike[] }>, now: number): { items: number; candidates: number } {
  let items = 0, candidates = 0;
  if (file.migrations.includes(ABOUT_MIGRATION)) return { items, candidates };
  for (const [workspaceId, record] of Object.entries(about)) {
    for (const l of record.links ?? []) {
      const ws = file.workspaces[workspaceId] ??= emptyWorkspaceLinks();
      if (l.kind === "linear") {
        const key = linearKey(l.key);
        if (!key) continue;
        if (l.title) { if (upsertItem(ws, { key, kind: "linear", url: l.url, title: l.title, status: l.state ?? null, statusTone: toneOf(l.state ?? null), origin: "extracted" }, now).ok) items++; }
        else if (noteCandidate(file, workspaceId, key, now)) candidates++;
      } else if (l.kind === "slack" && l.title || l.kind === "artifact" || l.kind === "doc") {
        if (upsertItem(ws, { key: l.key, kind: l.kind as LinkedKind, url: l.url, title: l.title, origin: "extracted" }, now).ok) items++;
      }
    }
  }
  file.migrations.push(ABOUT_MIGRATION);
  return { items, candidates };
}

// ---------- extraction: what passive sources saw ----------

/** One reference seen in text Follow-up already reads. `strong`: a tool receipt, the developer's words, the goal or a PR. */
export type LinkRef = { raw: string; strong: boolean; title?: string | null; titleRank?: number };

/**
 * Passive sightings into the file. Linear keys become candidates (weak ones need a second sighting); Slack threads,
 * artifacts, docs and GitHub issues are URL-shaped and kept as extracted items. PRs and generic URLs never get in
 * this way, and exclusions hold. Returns how many items and candidates were added.
 */
export function noteRefs(file: LinkedFile, workspaceId: string, refs: readonly LinkRef[], now: number): { items: number; candidates: number } {
  let items = 0, candidates = 0;
  for (const ref of refs) {
    const c = classifyLink(ref.raw, false);
    if (!c || c.kind === "pr" || c.kind === "link") continue;
    if (c.kind === "linear") { if (noteCandidate(file, workspaceId, c.key, now, ref.strong, c.url)) candidates++; continue; }
    const ws = file.workspaces[workspaceId] ??= emptyWorkspaceLinks();
    const r = upsertItem(ws, { key: c.key, kind: c.kind, url: c.url, title: ref.title ?? null, origin: "extracted" }, now);
    if (r.ok && r.created) items++;
  }
  return { items, candidates };
}

// ---------- the view: stored items plus the spec and published artifacts ----------

export type LinkedViewItem = LinkedItem & { spec: boolean };
export type LinkedView = { workspaceId: string; items: LinkedViewItem[]; excluded: { key: string; at: string; by: string; reason: string | null }[]; counts: Partial<Record<LinkedKind, number>>; pending: number };

/**
 * What the panel and link_items show. The spec (origin spec) and published artifacts (origin published) are derived
 * from what Follow-up already stores, never copied into linked.json; an excluded one stays out.
 */
export function linkedView(workspaceId: string, ws: WorkspaceLinks | undefined, derived: { spec: { url: string; title: string | null } | null; artifacts: readonly { url: string; title: string | null; firstAt: string | null; lastAt: string | null; by: string | null }[] }): LinkedView {
  const stored = ws ?? emptyWorkspaceLinks();
  const items: LinkedViewItem[] = stored.items.map(i => ({ ...i, spec: false }));
  const add = (url: string, title: string | null, origin: "spec" | "published", at: string | null, by: string | null) => {
    const c = classifyLink(url, true);
    if (!c || c.kind === "pr" || stored.excluded.some(e => keepsOut(e, c))) return;
    // Another organization's Linear issue with the key is a row of its own.
    const prior = items.find(i => i.key === c.key && (c.kind !== "linear" || mayBeSame(i, c)));
    if (prior) { if (c.kind === "linear" && !prior.url) { linkOver(prior); prior.url = c.url; prior.byLink = true; } prior.title ??= title; if (origin === "spec") prior.spec = true; return; }
    // Beside it the stored one goes by its own link too, so its Remove leaves this row.
    for (const i of items) if (c.kind === "linear" && i.key === c.key && i.url) i.byLink = true;
    const when = at ?? new Date(0).toISOString();
    items.push({ ...linkedItemSchema.parse({ key: c.key, kind: c.kind, url: c.url ?? url, title, origin, by, firstSeen: when, lastSeen: when, ...(c.kind === "linear" ? { byLink: true } : {}) }), spec: origin === "spec" });
  };
  if (derived.spec?.url) add(derived.spec.url, derived.spec.title, "spec", null, null);
  for (const a of derived.artifacts) add(a.url, a.title, "published", a.lastAt ?? a.firstAt, a.by);
  const counts: Partial<Record<LinkedKind, number>> = {};
  for (const i of items) if (!i.spec) counts[i.kind] = (counts[i.kind] ?? 0) + 1;
  return { workspaceId, items, excluded: stored.excluded.map(({ key, at, by, reason }) => ({ key, at, by, reason })), counts, pending: stored.candidates.length + (stored.asked?.length ?? 0) };
}

// ---------- Home search ----------

/**
 * Home's search index for linked items (`follow.linked-index`): every workspace's stored items as key, kind and title.
 * Built from one read of linked.json, only while the developer is typing a search, never on the list's poll.
 */
export function linkedSearchIndex(file: LinkedFile): Record<string, { key: string; kind: LinkedKind; title: string | null }[]> {
  const out: Record<string, { key: string; kind: LinkedKind; title: string | null }[]> = {};
  for (const [workspaceId, ws] of Object.entries(file.workspaces)) {
    if (ws.items.length) out[workspaceId] = ws.items.map(i => ({ key: i.key, kind: i.kind, title: i.title }));
  }
  return out;
}

// ---------- a PR's issues (the Pull requests page's pane, invariant 376) ----------

/** The pane's Linked: at most this many issues. */
export const PR_ISSUES_MAX = 3;
export type PrIssueLink = { kind: "issue" | "linear"; key: string; title: string | null; url: string | null; status: string | null; tone: LinkedItem["statusTone"] };
const asIssue = (i: LinkedItem): PrIssueLink => ({ kind: i.kind as "issue" | "linear", key: i.key, title: i.title, url: i.url, status: i.status, tone: i.statusTone });
/**
 * The Linear team prefixes Follow-up knows: Linear's own team list when it was read, plus the prefix of every Linear
 * item it holds ("ACME" for ACME-12). The only prefixes a branch word or a free-text key may have once any are known.
 */
export function knownTeams(file: LinkedFile | null): string[] {
  const out = new Set<string>(file?.teams?.keys ?? []);
  for (const ws of Object.values(file?.workspaces ?? {})) for (const i of ws.items) if (i.kind === "linear") { const m = /^([A-Z][A-Z0-9]{1,9})-\d+$/.exec(i.key); if (m) out.add(m[1]!); }
  return [...out];
}
/**
 * The Linear workspace's address for a key, from the Linear items Follow-up already knows ("https://linear.app/acme"):
 * its team's items, else any. Null when they are more than one organization's: a guess would open the wrong issue.
 */
function linearBase(items: readonly LinkedItem[], key: string): string | null {
  const bases = (of: readonly LinkedItem[]) => [...new Set(of.flatMap(i => (i.kind === "linear" && /^(https:\/\/linear\.app\/[^/]+)\/issue\//i.exec(i.url ?? "")?.[1]?.toLowerCase()) || []))];
  const team = bases(items.filter(i => teamOf(i.key) === teamOf(key)));
  const all = team.length ? team : bases(items);
  return all.length === 1 ? all[0]! : null;
}
/** Where a Linear key in a PR's words lives: the teams known, and each key's address where one organization can be meant. */
export function linearHome(file: LinkedFile | null): { base: (key: string) => string | null; teams: string[] } {
  const all = Object.values(file?.workspaces ?? {}).flatMap(ws => ws.items);
  return { base: key => linearBase(all, key), teams: knownTeams(file) };
}
/**
 * What a PR is about, from what Follow-up already has (never a read of its own): the GitHub issues the PR closes (they
 * ride the pane's one request), the Linear keys in its branch, and the issues its workspace linked. A branch key reads
 * its title, state and URL from its own workspace's linked item with that key, else any workspace's when they are all one
 * Linear organization's; one nobody linked still opens, at the Linear workspace's address other items give, or shows as
 * plain words when none does; its title then comes from Linear's own comment on the PR, or from the developer's kept
 * Linear queue (`queue`). That comment's link says whose issue it is: another organization's item with its key isn't it.
 * Each key once, closing issues first, at most PR_ISSUES_MAX.
 */
export function prIssueLinks(o: { file: LinkedFile | null; workspace: string | null; branch: string; closing?: readonly PrIssueLink[]; queue?: readonly { key: string; title: string; url: string | null }[] }): PrIssueLink[] {
  const out = new Map<string, PrIssueLink>();
  const add = (i: PrIssueLink) => { if (!out.has(i.key) && out.size < PR_ISSUES_MAX) out.set(i.key, i); };
  for (const i of o.closing ?? []) if (i.kind === "issue") add(i);
  const all = Object.values(o.file?.workspaces ?? {}).flatMap(ws => ws.items);
  const known = (key: string, url: string | null) => {
    const is = (i: LinkedItem) => i.key === key && mayBeSame(i, { key, url });
    const mine = o.workspace ? o.file?.workspaces[o.workspace]?.items.find(is) : undefined, any = all.filter(is);
    const linked = any.filter(i => issueOrg(i.url));
    return mine ?? (new Set(linked.map(i => issueOrg(i.url))).size > 1 ? undefined : linked[0] ?? any[0]);
  };
  // An issue the developer removed from the owning workspace stays out, even while the branch still names its key.
  const removed = o.workspace ? o.file?.workspaces[o.workspace]?.excluded ?? [] : [];
  // A branch word is a key only when its team's prefix is on a real Linear item Follow-up holds: "kai/change-2210"
  // looks like CHANGE-2210, but no team CHANGE exists, so it's left out rather than linked to an issue nobody has.
  const teams = new Set(knownTeams(o.file));
  // What Linear's own comment on the PR links, and its title there; else the title the kept queue has for it.
  const said = new Map((o.closing ?? []).flatMap(i => i.kind === "linear" ? [[i.key, i] as const] : []));
  for (const key of new Set([...keysFromBranch(o.branch), ...said.keys()])) {
    const link = said.get(key), item = known(key, link?.url ?? null);
    if (!link && !teams.has(key.split("-")[0]!)) continue;
    const base = item?.url || link?.url ? null : linearBase(all, key), url = item?.url ?? link?.url ?? (base ? `${base}/issue/${key}` : null);
    // Two Linear workspaces can both have an ACME-12, so the queue's title counts only at the same address.
    const title = item?.title ?? link?.title ?? o.queue?.find(i => i.key === key && !!issueOrg(url) && issueOrg(i.url) === issueOrg(url))?.title ?? null;
    const its: PrIssueLink = { ...(item ? asIssue(item) : { kind: "linear", key, status: null, tone: null }), title, url };
    if (!removed.some(e => keepsOut(e, its))) add(its);
  }
  const own = o.workspace ? o.file?.workspaces[o.workspace]?.items ?? [] : [];
  for (const i of own) if (i.kind === "linear" || i.kind === "issue") add(asIssue(i));
  return [...out.values()];
}
