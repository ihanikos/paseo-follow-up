/**
 * Where the refs in a pull request's words go (a-prs-text-links-what-it-names, invariant 1447): each "#12", "!12" and
 * "ACME-12" its title, description and conversation name, with its address. Worked out here, once per read and from what
 * Follow-up already holds (no request); the client only looks a word up (`linkify`, shared/links.ts). Pure.
 *
 * GitHub numbers issues and PRs together, so an unknown number takes the PR's address: the read a hover or a press makes
 * says when it is an issue. On GitLab "#12" is always an issue and "!12" a merge request.
 */
import { linearKeyMatches } from "../shared/about";
import { clipText } from "../shared/clip-text";
import { forgeOf, prKeyOf, prUrl, refsIn, repoUrl } from "../shared/forge";
import { linearKey, type PrIssueLink, type linearHome } from "../shared/linked";
import type { PrDetail } from "../shared/pr-inbox";

type Words = Pick<PrDetail, "threads"> & Partial<Pick<PrDetail, "title" | "body" | "reviews">>;
const textsOf = (d: Words) => [d.title, d.body, ...(d.reviews ?? []).map(r => r.body), ...d.threads.flatMap(t => t.comments.map(c => c.body))];

export function prTextLinks(pr: { repo: string; number: number }, d: Words, linked: PrDetail["linked"], linear?: ReturnType<typeof linearHome>): Record<string, string> {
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
    if (linear) for (const { key } of linearKeyMatches(text, { teams: linear.teams })) {
      // Two Linear organizations may both have it: with neither meant for sure, it stays plain words.
      const base = linear.base(key), url = issues.get(key) ?? (base && `${base}/issue/${key}`);
      if (url) out[key] = url;
    }
  }
  return out;
}

/**
 * The issues Linear's own comment links on a PR, with their titles: `<a href="https://linear.app/acme/issue/ACME-12/...">
 * ACME-12 The title</a>`. On a public repository Linear leaves the title out, so there is none. Only Linear's app is
 * believed: anyone can write a comment that looks like it. A title is another person's text: data, drawn as plain words.
 */
export function linkbacksOf(comments: readonly { author?: { __typename?: string; login?: string } | null; body?: string }[]): PrIssueLink[] {
  const out: PrIssueLink[] = [];
  for (const c of comments) {
    if (c?.author?.__typename !== "Bot" || !/^linear(-code)?$/.test(c.author.login ?? "") || !c.body?.includes("linear-linkback")) continue;
    for (const [, url, raw, words] of c.body.matchAll(/<a href="(https:\/\/linear\.app\/[\w-]+\/issue\/([A-Za-z0-9]+-\d+))[^"]*">([^<]*)<\/a>/g)) {
      const key = linearKey(raw!); if (!key || out.some(i => i.key === key)) continue;
      const said = words!.replace(/&(amp|lt|gt|quot|#39);/g, (_, e: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[e]!).trim();
      const title = (said.toUpperCase().startsWith(key) ? said.slice(key.length) : said).replace(/^[\s:\u00b7-]+/, "").trim();
      out.push({ kind: "linear", key, title: clipText(title, 200) || null, url: url!, status: null, tone: null });
    }
  }
  return out;
}
