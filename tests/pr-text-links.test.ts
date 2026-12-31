// Invariant 1447 (`a-prs-text-links-what-it-names`): in a pull request's own words a bare "#12" is that repository's, an
// issue key goes where Follow-up knows it lives, and nothing is read for it until a hover or a press.
import { test } from "node:test";
import assert from "node:assert/strict";
import { prTextLinks } from "../server/pr-text-links";
import { PrInbox, type PrInboxDeps } from "../server/pr-inbox";
import { linkify, titleLinks, type KnownPrs } from "../shared/links";
import { emptyLinkedFile, linearHome } from "../shared/linked";
import type { PrDetail } from "../shared/pr-inbox";
import { checkedApi } from "./support/checked-graphql";
import { fileTempDir, tempDir, trackPersistence } from "./support/store-temp-dir";

// Invented: repositories, keys, numbers and words.
const DIR = fileTempDir("pr-text-links-");
const LINEAR = { base: (_key: string): string | null => "https://linear.app/acme", teams: ["ACME", "WEB"] };
const issue = (key: string, url: string | null, kind: "issue" | "linear" = "issue"): PrDetail["linked"][number] => ({ kind, key, title: null, url, status: null, tone: null });
const linksIn = (body: string, o: { repo?: string; number?: number; linked?: PrDetail["linked"]; linear?: typeof LINEAR } = {}) => {
  const words = prTextLinks({ repo: o.repo ?? "acme/garden", number: o.number ?? 4187 }, { body, threads: [] }, o.linked ?? [], "linear" in o ? o.linear : LINEAR);
  const runs = linkify(body, Object.assign(new Map(), { words }) as KnownPrs);
  assert.equal(runs.map(r => r.text).join(""), body);
  return Object.fromEntries(runs.filter(r => r.url).map(r => [r.text, r.url]));
};
const GH = "https://github.com/acme/garden";

test("a bare number is the PR's own repository's, tracked or not", () => {
  assert.deepEqual(linksIn("Builds on #12 (see #7), not owner's #x."), { "#12": `${GH}/pull/12`, "#7": `${GH}/pull/7` });
  assert.deepEqual(linksIn("acme/shed#3 and #3"), { "acme/shed#3": "https://github.com/acme/shed/pull/3", "#3": `${GH}/pull/3` });
  assert.deepEqual(linksIn(`${GH}/issues/9#12 stays whole`), { [`${GH}/issues/9#12`]: `${GH}/issues/9#12` });
  assert.deepEqual(linksIn("On GitHub !12 is nothing"), {});
});

test("a number known to be an issue goes to the issue", () => {
  const linked = [issue("acme/garden#90", `${GH}/issues/90`), issue("acme/shed#4", "https://github.com/acme/shed/issues/4")];
  assert.deepEqual(linksIn("Closes #90, part of acme/shed#4", { linked }), { "#90": `${GH}/issues/90`, "acme/shed#4": "https://github.com/acme/shed/issues/4" });
});

test("on GitLab !12 is a merge request and #12 an issue", () => {
  assert.deepEqual(linksIn("After !12, for #30", { repo: "gitlab.acme.dev/platform/app" }), { "!12": "https://gitlab.acme.dev/platform/app/-/merge_requests/12", "#30": "https://gitlab.acme.dev/platform/app/-/issues/30" });
});

test("in a title only an issue key links: a bare number there is a part's (2026-12-27)", () => {
  const inTitle = (title: string, body = "", repo = "acme/garden") => {
    const words = titleLinks(prTextLinks({ repo, number: 4187 }, { title, body, threads: [] }, [], LINEAR));
    return linkify(title, Object.assign(new Map(), { words }) as KnownPrs).filter(r => r.url).map(r => r.text);
  };
  const part = "ACME-41: Billing retries #10 - Show the next attempt";
  assert.deepEqual(inTitle(part), ["ACME-41"]);
  assert.deepEqual(inTitle(part, "Builds on #10"), ["ACME-41"], "nor when the description names that PR");
  assert.deepEqual(Object.keys(linksIn("Builds on #10, for ACME-41")), ["#10", "ACME-41"], "the description's own number still links");
  assert.deepEqual(inTitle("Revert #318"), []);
  assert.deepEqual(inTitle("Part !12", "", "gitlab.acme.dev/platform/app"), []);
  assert.deepEqual(inTitle("Follow acme/shed#3"), ["acme/shed#3"], "another repository's PR by its full name is no part number");
});

test("the page's head draws its title by that rule", async () => {
  const { readFile } = await import("node:fs/promises");
  const head = (await readFile(new URL("../client/pr-detail.tsx", import.meta.url), "utf8")).split("export function PrHeadline")[1]!.split("\n}\n")[0]!;
  assert.match(head, /<PrText [^>]*\btitle><LinkedText/);
});

test("a colour is no ref, unless the repository's own numbers are that long", () => {
  assert.deepEqual(linksIn("Paint it #112233"), {});
  assert.deepEqual(linksIn("After #112233", { number: 120001 }), { "#112233": `${GH}/pull/112233` });
});

test("an issue key links where Follow-up knows it lives, and stays words otherwise", () => {
  assert.deepEqual(linksIn("ACME-12: for WEB-3, not ZED-9, SHA-256 or kai/acme-12-map"), { "ACME-12": "https://linear.app/acme/issue/ACME-12", "WEB-3": "https://linear.app/acme/issue/WEB-3" });
  assert.deepEqual(linksIn("ACME-12", { linked: [issue("ACME-12", "https://linear.app/acme/issue/ACME-12/draw-the-map", "linear")] }), { "ACME-12": "https://linear.app/acme/issue/ACME-12/draw-the-map" });
  assert.deepEqual(linksIn("ACME-12", { linear: undefined }), {});
  // Two Linear organizations known: a team's own items say whose its keys are; a team both have is nobody's for sure.
  const file = emptyLinkedFile(), item = (key: string, org: string) => ({ key, kind: "linear", url: `https://linear.app/${org}/issue/${key}/x`, title: "x", status: null, statusTone: null, origin: "extracted", byLink: true, firstSeenAt: "", lastSeenAt: "" });
  file.workspaces = { w1: { items: [item("ACME-1", "acme"), item("WEB-1", "acme"), item("WEB-2", "globex")], excluded: [], candidates: [] } } as never;
  assert.deepEqual(linksIn("ACME-12 then WEB-3", { linear: linearHome(file) }), { "ACME-12": "https://linear.app/acme/issue/ACME-12" });
});

test("the read says where each word of the title, description, reviews and threads goes, and an issue's number shows the issue", async t => {
  const dir = await tempDir(t, "pr-text-links-");
  const calls: string[] = [];
  const pull = { title: "ACME-5: Water the ferns", body: "After #11", bodyHTML: "", headRefOid: "f00d", headRefName: "mira/ferns", number: 4187, url: `${GH}/pull/4187`, state: "OPEN",
    submitted: { nodes: [{ id: "r1", body: "See #13", bodyHTML: "", state: "COMMENTED", url: "", submittedAt: "2026-05-10T10:00:00Z", author: { login: "oskar-rev" } }] },
    reviewThreads: { totalCount: 1, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ id: "t1", isResolved: false, isOutdated: false, path: "a.ts", line: 3, viewerCanReply: true, viewerCanResolve: true, viewerCanUnresolve: false,
      comments: { totalCount: 1, nodes: [{ id: "c1", body: "As in #12", bodyHTML: "", createdAt: "2026-05-10T09:00:00Z", url: "", author: { login: "oskar-rev" } }] } }] } };
  const deps: PrInboxDeps = { dir: DIR, now: () => Date.parse("2026-05-11T09:00:00Z"), on: () => true, workspaceOf: async () => null, api: { accounts: async () => ["mira-dev"] },
    act: async () => ({ state: "submitted", result: "ok" }),
    linkedFile: async () => ({ version: 1, rejected: {}, teams: { keys: ["ACME"], at: "" }, daily: null, migrations: [], workspaces: { w: { excluded: [], candidates: [], items: [
      { key: "ACME-1", kind: "linear", url: "https://linear.app/acme/issue/ACME-1", title: null, status: null, statusTone: null, origin: "seen", by: null, why: null, firstSeen: "", lastSeen: "", checkedAt: null } as never] } } }),
    repoApi: checkedApi({ graphql: async (_repo: string, query: string) => { calls.push(query);
      if (/\bissue\(number: 90\)/.test(query)) return { data: { repository: { issue: { title: "Ferns dry out", body: "Since #11", url: `${GH}/issues/90` } } } };
      if (/number: 4187\)/.test(query)) return { data: { repository: { pullRequest: pull } } };
      // What GitHub answers for a number that isn't one: the field null, and why beside it.
      const what = /\bissue\(/.test(query) ? "issue" : "pullRequest";
      return { data: { repository: { [what]: null } }, errors: [{ type: "NOT_FOUND", path: ["repository", what], message: "Could not resolve" }] }; } }) };
  const inbox = trackPersistence(dir, new PrInbox(deps));
  const d = await inbox.detail("acme/garden#4187");
  assert.deepEqual(d.links, { "ACME-5": "https://linear.app/acme/issue/ACME-5", "#11": `${GH}/pull/11`, "#12": `${GH}/pull/12`, "#13": `${GH}/pull/13` });
  assert.equal(calls.length, 1, "nothing is read for the links");
  const i = await inbox.detail("acme/garden#90");
  assert.deepEqual([i.issue, i.title, i.body, i.links], [`${GH}/issues/90`, "Ferns dry out", "Since #11", { "#11": `${GH}/pull/11` }]);
  await assert.rejects(inbox.detail("acme/garden#91"), /didn't return #91/);
});
