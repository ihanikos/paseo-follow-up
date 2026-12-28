import { rulesChanged } from "./rules-version";
import { realPrError } from "./pr-error";
import { isBotActor } from "./bot";
import { z } from "zod";
import type { ListPr as Pr } from "./list";
import { parsePrKey, refOf } from "./forge";
import { lazySchema } from "./lazy-schema";

/**
 * Who "Add reviewers" asks, per repository, set by the developer in Settings → Pull requests → Reviewers or remembered from the
 * picker. A login is a GitHub user (`octocat`) or a team as `org/team-slug`. Nothing is hardcoded: a repository
 * with no list falls back to the default list (Everywhere), and with neither the button opens the picker.
 */
export const USER_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
export const TEAM_SLUG = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
/** A GitLab username (`jane.doe`, `dev_ops`): GitLab has no team reviewers, so never a slash. */
export const GITLAB_USER = /^[A-Za-z0-9_](?:[A-Za-z0-9_.-]{0,253}[A-Za-z0-9_])?$/;
/** Whether a login can be asked to review in `repo`: a GitHub login or org/team, or on GitLab a username. */
export const reviewerLoginFits = (login: string, gitlab: boolean) => gitlab ? GITLAB_USER.test(login) : USER_LOGIN.test(login) || TEAM_SLUG.test(login);
/** A repository whose reviewers are set here: GitHub's `owner/name` or a GitLab project (suggestions stay GitHub-only). */
export { REPO } from "./forge";
export const MAX_REVIEWERS = 15;

export const reviewerLoginSchema = lazySchema(() => z.string().trim().max(255).refine(v => USER_LOGIN.test(v) || TEAM_SLUG.test(v) || GITLAB_USER.test(v), "A reviewer is a GitHub login, an org/team slug or a GitLab username."));
export const reviewerEntrySchema = lazySchema(() => z.object({ login: reviewerLoginSchema, name: z.string().trim().max(80).nullish().transform(v => v || null) }));
export type ReviewerEntry = z.infer<typeof reviewerEntrySchema>;
export const reviewerListSchema = lazySchema(() => z.array(reviewerEntrySchema).max(MAX_REVIEWERS));
export const reviewerConfigSchema = lazySchema(() => z.object({
  version: z.literal(1),
  /** Keyed by lower-case owner/repo. An empty list is the same as none: the default applies. */
  repos: z.record(z.string(), reviewerListSchema),
  defaults: reviewerListSchema,
  /** Set once the one-time seed from earlier reviewer requests has run, so it never runs again. */
  migratedAt: z.string().nullable(),
}));
export type ReviewerConfig = z.infer<typeof reviewerConfigSchema>;
export const emptyReviewerConfig = (): ReviewerConfig => ({ version: 1, repos: {}, defaults: [], migratedAt: null });

export const isTeam = (login: string) => login.includes("/");
export const repoKey = (repo: string) => repo.trim().toLowerCase();
/** What a person reads: the display name, else the login. Teams read as their full org/team slug. */
export const reviewerLabel = (r: ReviewerEntry) => r.name || r.login;
export const sameLogin = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** How many of a repository's labels the picker reads: fewer than this back is every one it has. */
export const LABELS_READ = 90;
/**
 * The picker's rows for what is typed, the best match first since Enter picks it: the exact name, then names that start
 * with it, then a word in them, then anywhere, each in the list's order. `typed`: what was typed, as the last row,
 * unless a row has exactly that name.
 */
export function pickRows<T extends { login: string; name: string | null }>(list: readonly T[], q: string, typed: T | null, max: number): T[] {
  const w = q.toLowerCase();
  const far = (n: string | null) => { const s = n?.toLowerCase() ?? "", at = s.indexOf(w); return !n || at < 0 ? 9 : s === w ? 0 : !at ? 1 : s.split(/[^\p{L}\p{N}]+/u).some(x => x.startsWith(w)) ? 2 : 3; };
  const rows = list.map(s => ({ s, d: Math.min(far(s.login), far(s.name)) })).filter(x => !q || x.d < 9);
  if (q) rows.sort((a, b) => a.d - b.d);
  return [...rows.slice(0, max).map(x => x.s), ...typed && rows[0]?.d !== 0 ? [typed] : []];
}

/** One entry per login (case-insensitive), in order, at most MAX_REVIEWERS. */
export function cleanList(list: readonly ReviewerEntry[]): ReviewerEntry[] {
  const out: ReviewerEntry[] = [];
  for (const r of list) if (!out.some(o => sameLogin(o.login, r.login))) out.push({ login: r.login.trim(), name: r.name?.trim() || null });
  return out.slice(0, MAX_REVIEWERS);
}

export type ReviewerSource = "repo" | "default" | "none";
/** Repository list, else the default for all repos, else nobody. */
export function resolveReviewers(config: ReviewerConfig, repo: string): { reviewers: ReviewerEntry[]; source: ReviewerSource } {
  const own = config.repos[repoKey(repo)] ?? [];
  if (own.length) return { reviewers: own, source: "repo" };
  if (config.defaults.length) return { reviewers: config.defaults, source: "default" };
  return { reviewers: [], source: "none" };
}

/**
 * The add-reviewers ask, said one way on every surface (Follow-up's reviewers brief, the Needs-you item, the Home row):
 * "Add reviewers to #240: Ravi" with someone to suggest, else `fallback`. Invariant one-reviewers-ask-per-pr.
 */
export const reviewersAsk = (ref: string, names: readonly string[], fallback: string, from?: string | null): string =>
  names.length ? `Add reviewers to ${ref}: ${names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`}${from ? `, ${from}` : ""}` : fallback;
/** Who Follow-up suggests for a PR: the saved (or default) reviewers, else who was last asked there, minus its author. */
export const suggestedReviewers = (repo: string, author: string | null | undefined): string[] => askedFor(repo, author).reviewers.map(reviewerLabel);

/** The PR author can't review their own PR; a team is never the author. */
export function withoutAuthor(list: readonly ReviewerEntry[], author: string | null | undefined): ReviewerEntry[] {
  return author ? list.filter(r => isTeam(r.login) || !sameLogin(r.login, author)) : [...list];
}

/** GitHub's request body splits people from teams; a team goes by its slug within the repository's org. */
export function splitReviewers(logins: readonly string[]): { users: string[]; teams: string[] } {
  return { users: logins.filter(l => !isTeam(l)), teams: logins.filter(isTeam).map(l => l.split("/")[1]) };
}

/** Whether every asked reviewer now shows on the PR (requested or already reviewed). */
export function allAssigned(logins: readonly string[], assigned: { requested: string[]; teams: string[]; reviewed: string[] }): boolean {
  return logins.every(l => isTeam(l)
    ? assigned.teams.some(t => sameLogin(t, l.split("/")[1]) || sameLogin(t, l))
    : [...assigned.requested, ...assigned.reviewed].some(x => sameLogin(x, l)));
}

/**
 * Whether this login's review request is already open (a person in `requested`, a team in `teams` by slug or org/slug).
 * A finished review is no open request: asking again is a new request, and only new requests are what Undo takes back.
 */
export function alreadyAsked(login: string, assigned: { requested: string[]; teams: string[] }): boolean {
  const l = login.replace(/^@/, "");
  return isTeam(l) ? assigned.teams.some(t => sameLogin(t.replace(/^@/, ""), l.split("/")[1]!) || sameLogin(t.replace(/^@/, ""), l)) : assigned.requested.some(x => sameLogin(x, l));
}

/**
 * The config this process last loaded. The server sets it on load and on every save; the client sets it from
 * `follow.reviewers-config`. Shared code (Needs you, briefs) reads it through `configuredReviewers`.
 */
let current: ReviewerConfig = emptyReviewerConfig();
const listeners = new Set<() => void>();
export function setReviewerConfig(config: ReviewerConfig): void { current = config; rulesChanged(); for (const l of listeners) l(); }
export function reviewerConfig(): ReviewerConfig { return current; }
export function onReviewerConfig(listener: () => void): () => void { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function configuredReviewers(repo: string): ReviewerEntry[] { return resolveReviewers(current, repo).reviewers; }

/**
 * Who Follow-up last asked per repository (lower-case owner/name): who, when (ms) and on which PR (invariant 395). The
 * worker keeps it from its recorded requests and the Pull requests page's own PRs; the client gets it with the reviewer
 * settings. Add reviewers' third source after the saved list and the default, so Home and the page name the same people.
 */
export type AskedRecord = { logins: string[]; at: number; key?: string };
/** At most this many people from a recent request: the click asks a review, not a crowd. */
export const RECENT_MAX = 3;
let asked: Record<string, AskedRecord> = {};
export function setLastAsked(record: Record<string, AskedRecord>): void { asked = { ...record }; rulesChanged(); for (const l of listeners) l(); }
export function lastAsked(): Record<string, AskedRecord> { return asked; }
/** Records a request on a repository, unless a newer one is already there. True when it changed the record. */
export function noteAsked(repo: string, logins: readonly string[], at: number, key?: string): boolean {
  const k = repoKey(repo); const was = asked[k];
  if (!logins.length || (was && was.at >= at)) return false;
  asked = { ...asked, [k]: { logins: logins.slice(0, MAX_REVIEWERS), at, ...(key ? { key } : {}) } };
  rulesChanged();
  return true;
}
/** Merges a record in, newest per repository wins. True when anything changed. */
export function mergeAsked(record: Readonly<Record<string, AskedRecord>>): boolean {
  let changed = false;
  for (const [repo, r] of Object.entries(record)) changed = noteAsked(repo, r.logins, r.at, r.key) || changed;
  if (changed) for (const l of listeners) l();
  return changed;
}
export type AskedSource = ReviewerSource | "recent";
/** Where Add reviewers' people came from, in the row's words: "saved for this repository", "asked on #3095". */
export function askedFrom(source: AskedSource, key?: string): string | null {
  if (source === "repo") return "saved for this repository";
  if (source === "default") return "your default reviewers";
  if (source === "none") return null;
  const lab = key ? parsePrKey(key) : null;
  return lab ? `asked on ${refOf(lab.repo, lab.number)}` : "asked last time";
}
/**
 * Whom Add reviewers asks on a PR with nobody yet, on every surface (invariant 395): the repository's saved list, the
 * default, then who was last asked there (at most RECENT_MAX), each minus the author. `key`: the PR a recent pick came from.
 */
export function askedFor(repo: string, author: string | null | undefined, config: ReviewerConfig = current, record: Readonly<Record<string, AskedRecord>> = asked): { reviewers: ReviewerEntry[]; source: AskedSource; key?: string } {
  const saved = resolveReviewers(config, repo);
  if (saved.source !== "none") return { reviewers: withoutAuthor(saved.reviewers, author), source: saved.source };
  const r = record[repoKey(repo)];
  const recent = r ? withoutAuthor(r.logins.map(login => ({ login, name: null })), author).slice(0, RECENT_MAX) : [];
  return recent.length ? { reviewers: recent, source: "recent", ...(r!.key ? { key: r!.key } : {}) } : { reviewers: [], source: "none" };
}

/**
 * Whom the reviewer picker starts with, checked: the repository's saved (or default) list, else whom Follow-up suggests
 * (`askedFor`, or the Pull requests page's `reviewerPreset`). One picker on every surface (the page's Reviewers, the
 * panel's PR sheet), so both open on the same people (pr-page-offers-what-the-panels-offer).
 */
export function pickerStart(saved: readonly ReviewerEntry[], suggested: readonly ReviewerEntry[] | undefined): ReviewerEntry[] {
  return saved.length ? [...saved] : [...suggested ?? []];
}

/**
 * Who counts as a PR's reviewer (invariant 1067, `reviewers-are-people`): a requested team, or a person who is neither
 * the PR's author nor a bot (shared/bot.ts). A bot's review or request and the author's own review never make a PR
 * "have reviewers": Add reviewers' refusal, the "No reviewers yet" section, its preset, the Home card and list_prs all ask this.
 */
export function countsAsReviewer(r: { login: string; team?: boolean; bot?: boolean }, author: string | null | undefined): boolean {
  if (r.team) return true;
  if (r.bot || isBotActor(r)) return false;
  return !author || r.login.replace(/^@/, "").toLowerCase() !== author.toLowerCase();
}
/** Whether any of a Pull requests page PR's reviewers counts (`countsAsReviewer`). */
export const hasReviewers = (p: { reviewers: readonly { login: string; team?: boolean; bot?: boolean }[]; author: { login: string } }) => p.reviewers.some(r => countsAsReviewer(r, p.author.login));

export function noReviewers(pr: Pr): boolean {
  const s = pr.snapshot;
  return !realPrError(pr.error) && !!s?.complete && s.state === "OPEN" && !!s.reviewers?.complete && !s.reviewers.requested.length && !s.reviewers.teams.length && !s.reviewers.reviewed.length;
}
