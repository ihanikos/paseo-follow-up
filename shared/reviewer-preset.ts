import { z } from "zod";
import { prKeyOf } from "./forge";
import { MAX_REVIEWERS, RECENT_MAX, askedFrom, reviewerLabel, repoKey, resolveReviewers, sameLogin, withoutAuthor, type ReviewerConfig, type ReviewerEntry } from "./reviewers";
import type { InboxPr } from "./pr-inbox";
import { lazySchema } from "./lazy-schema";

/**
 * Whom one click on Add reviewers asks on the Pull requests page (invariant 395, `add-reviewers-is-one-click-everywhere`).
 * In order: the repository's saved list (Settings → Pull requests → Reviewers), the default list, then the people last asked on that
 * repository, from the developer's newest other PR on the page that has reviewers or Follow-up's own record of a
 * request (whichever is newer). Pure: the row, the pane, the batch bar, the section's button, `pr_inbox` and
 * `pr_batch` read this one answer, so the words on screen and what the click asks never differ.
 *
 * Not used: GitHub's suggested reviewers (read with the list they timed the search out; read per PR, about a second
 * each and often empty) and CODEOWNERS (GitHub already asks code owners itself when a repository sets them, so a PR
 * still without reviewers has none to offer).
 */
export type PresetFrom = "repo" | "default" | "recent";
export type ReviewerPreset = { reviewers: ReviewerEntry[]; from: PresetFrom; /** The PR they were asked on (recent). */ key?: string };
/** Follow-up's record of the last request per repository (lower-case owner/name): who, when (ms) and on which PR. */
export const lastAskedSchema = lazySchema(() => z.record(z.string(), z.object({ logins: z.array(z.string()).max(MAX_REVIEWERS), at: z.number(), key: z.string().optional() })));
export type LastAsked = z.infer<typeof lastAskedSchema>;

export { RECENT_MAX };

const isMine = (login: string, logins: readonly string[]) => logins.some(l => sameLogin(l, login.replace(/^@/, "")));

/**
 * The developer's own open PRs with people on them, newest per repository, as a record of who was asked there: the
 * page's own source, which the worker also keeps (mergeAsked) so Home names the same people the page does.
 */
export function ownAsked(prs: readonly InboxPr[], logins: readonly string[]): LastAsked {
  const out: LastAsked = {};
  for (const p of prs) {
    if (p.state !== "OPEN" || !isMine(p.author.login, logins)) continue;
    const people = p.reviewers.filter(r => !r.bot).map(r => r.login.replace(/^@/, ""));
    const k = repoKey(p.repo);
    if (people.length && (!out[k] || out[k]!.at < p.updatedAt)) out[k] = { logins: people.slice(0, MAX_REVIEWERS), at: p.updatedAt, key: prKeyOf(p.repo, p.number) };
  }
  return out;
}

export function reviewerPreset({ pr, prs, logins, config, lastAsked = {} }: { pr: InboxPr; prs: readonly InboxPr[]; logins: readonly string[]; config: ReviewerConfig; lastAsked?: LastAsked }): ReviewerPreset | null {
  const keep = (list: readonly ReviewerEntry[]) => withoutAuthor(list, pr.author.login).filter(r => !isMine(r.login, logins));
  const saved = resolveReviewers(config, pr.repo);
  if (saved.source !== "none") { const reviewers = keep(saved.reviewers); return reviewers.length ? { reviewers, from: saved.source } : null; }
  // The newest of: another of the developer's PRs on the page in this repository with people on it, or Follow-up's record.
  const own = prs.filter(p => p !== pr && p.repo.toLowerCase() === pr.repo.toLowerCase() && isMine(p.author.login, logins) && p.reviewers.some(r => !r.bot))
    .sort((a, b) => b.updatedAt - a.updatedAt)[0];
  const record = lastAsked[repoKey(pr.repo)];
  const fromPage = own ? { at: own.updatedAt, key: prKeyOf(own.repo, own.number), list: own.reviewers.filter(r => !r.bot).map(r => ({ login: r.login.replace(/^@/, ""), name: r.name ?? null })) } : null;
  const fromRecord = record ? { at: record.at, key: record.key, list: record.logins.map(login => ({ login, name: null })) } : null;
  const pick = fromPage && fromRecord ? fromPage.at >= fromRecord.at ? fromPage : fromRecord : fromPage ?? fromRecord;
  if (!pick) return null;
  const reviewers = keep(pick.list).slice(0, RECENT_MAX);
  return reviewers.length ? { reviewers, from: "recent", ...(pick.key ? { key: pick.key } : {}) } : null;
}

const both = (names: readonly string[]) => names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
/** Who, as a person reads them: "Rin Quill and Sol Vance". */
export const presetNames = (p: ReviewerPreset) => both(p.reviewers.map(reviewerLabel));
/** Where they came from, in the row's words. */
export const presetFrom = (p: ReviewerPreset): string => askedFrom(p.from, p.key) ?? "asked last time";
/** The row's and the pane's line: "Rin Quill, asked on #3095". */
export const presetWords = (p: ReviewerPreset) => `${presetNames(p)}, ${presetFrom(p)}`;
/** A row with nobody to ask says so, and its button opens the picker. */
export const NO_PRESET = "Nobody to suggest yet";
