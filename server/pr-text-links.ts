/**
 * Where the refs in a pull request's words go (a-prs-text-links-what-it-names, invariant 1447): each "#12", "!12" and
 * "ACME-12" its title, description and conversation name, with its address. Worked out here, once per read and from what
 * Follow-up already holds (no request); the client only looks a word up (`linkify`, shared/links.ts). Pure.
 *
 * GitHub numbers issues and PRs together, so an unknown number takes the PR's address: the read a hover or a press makes
 * says when it is an issue. On GitLab "#12" is always an issue and "!12" a merge request.
 */
import { linearKeyMatches } from "../shared/about";
import { forgeOf, prKeyOf, prUrl, refsIn, repoUrl } from "../shared/forge";
import type { linearHome } from "../shared/linked";
import type { PrDetail } from "../shared/pr-inbox";

type Words = Pick<PrDetail, "threads"> & Partial<Pick<PrDetail, "title" | "body" | "reviews">>;
const textsOf = (d: Words) => [d.title, d.body, ...(d.reviews ?? []).map(r => r.body), ...d.threads.flatMap(t => t.comments.map(c => c.body))];

export function prTextLinks(pr: { repo: string; number: number }, d: Words, linked: PrDetail["linked"], linear: ReturnType<typeof linearHome>): Record<string, string> {
  const out: Record<string, string> = {};
  const issues = new Map(linked.flatMap(i => i.url ? [[i.key, i.url] as const] : []));
  // "owner/repo#12" is a link everywhere; an issue the PR is about goes straight to the issue.
  for (const i of linked) if (i.kind === "issue" && i.url) out[i.key] = i.url;
  const lab = forgeOf(pr.repo) === "gitlab";
  for (const text of textsOf(d)) {
    for (const { ref, number: n } of refsIn(text)) {
      // A colour ("#112233") is no ref: that many digits count only in a repository whose own numbers are as long.
      if (n.length > 5 && n.length > String(pr.number).length) continue;
      if (ref[0] === "!") { if (lab) out[ref] = prUrl(pr.repo, n); }
      else out[ref] = lab ? `${repoUrl(pr.repo)}/-/issues/${n}` : issues.get(prKeyOf(pr.repo, n)) ?? prUrl(pr.repo, n);
    }
    if (linear) for (const { key } of linearKeyMatches(text, { teams: linear.teams })) out[key] = issues.get(key) ?? `${linear.base}/issue/${key}`;
  }
  return out;
}
