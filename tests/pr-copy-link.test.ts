// Copy link in a Graphite repository (2026-12-20, the developer: "make the copy url action copy the graphite url by
// default if graphite is enabled for that repo, and have a copy github url option for those", "when pressing
// cmd+shift+c in PR page, it copies the PR url"). Invented data only (acme/app, kai-dev).
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildInbox, inboxForAgent, type InboxPr, type PrInboxView, type Row } from "../shared/pr-inbox";
import { copyLinks, graphiteUrl, prSites } from "../shared/forge";
import { PR_MENU_ACTIONS, prRowMenu } from "../shared/pr-menu";
import { ROW_ACTIONS } from "../shared/row-menu";
import { PRS_KEYS, copyLinkKey, prsKeysSheet } from "../shared/prs-keys";
import { PASEO_BOUND } from "../shared/search-key";
import { normalizeCombos } from "../shared/paseo-keys";
import { NOW, pr } from "./support/inbox-pr";

// The fixture's author (kai-dev) is the developer, so every PR has a row.
const ME = ["kai-dev"];
const plain = pr({ number: 41, repo: "acme/app" });
const viaGraphite = pr({ number: 42, repo: "acme/app", graphite: true });
const gitlab = pr({ number: 43, repo: "gitlab.example.com/acme/app", url: "https://gitlab.example.com/acme/app/-/merge_requests/43", graphite: true });
const rowOf = (p: InboxPr): Row => buildInbox({ prs: [p], logins: ME, now: NOW }).rows.get(`${p.repo}#${p.number}`)!;

test("copy-link: a Graphite repository copies Graphite's page first and GitHub's as the second; others copy their own", () => {
  assert.deepEqual(copyLinks(viaGraphite), { url: "https://app.graphite.com/github/pr/acme/app/42", github: "https://github.com/acme/app/pull/42" });
  assert.equal(copyLinks(viaGraphite).url, graphiteUrl("acme/app", 42), "one place spells Graphite's URL");
  assert.deepEqual(copyLinks(plain), { url: "https://github.com/acme/app/pull/41", github: null });
  // GitLab never ships through Graphite: its own page, whatever the flag says.
  assert.deepEqual(copyLinks(gitlab), { url: gitlab.url, github: null });
});

test("copy-link: a Graphite repository's row menu reads Copy Graphite link then Copy GitHub link; others keep Copy link", () => {
  const items = prRowMenu({ row: rowOf(viaGraphite), workspace: false, dispatch: true });
  const at = items.findIndex(i => i.action === "pr_copy_link");
  assert.equal(items[at]!.arg, graphiteUrl("acme/app", 42));
  assert.equal(items[at]!.label, "Copy Graphite link");
  assert.equal(items[at + 1]!.action, "pr_copy_github_link", "Copy GitHub link sits right after Copy Graphite link");
  assert.equal(items[at + 1]!.label, "Copy GitHub link", "link, not URL, as every other copy item");
  assert.equal(items[at + 1]!.arg, viaGraphite.url);
  for (const p of [plain, gitlab]) {
    const its = prRowMenu({ row: rowOf(p), workspace: false, dispatch: true });
    assert.equal(its.find(i => i.action === "pr_copy_link")!.arg, p.url);
    assert.equal(its.find(i => i.action === "pr_copy_link")!.label, "Copy link");
    assert.ok(!its.some(i => i.action === "pr_copy_github_link"), `${p.repo}#${p.number} has no second copy`);
  }
  assert.ok((PR_MENU_ACTIONS as readonly string[]).includes("pr_copy_github_link"));
  assert.ok(ROW_ACTIONS.pr_copy_github_link, "the new item names its agent path (agent parity)");
});

test("copy-link: pr_inbox gives agents both URLs for a Graphite repository's PR, and one elsewhere", () => {
  const view: PrInboxView = { prs: [viaGraphite, plain], logins: ME, seen: {}, sections: { custom: [], prefs: {} }, customKeys: {}, at: NOW, error: null, waitUntil: null, outcomes: {} };
  const rows = inboxForAgent(view, NOW).sections.flatMap(s => s.prs) as { key: string; url: string; graphiteUrl?: string }[];
  const g = rows.find(r => r.key === "acme/app#42")!;
  assert.equal(g.url, viaGraphite.url, "url stays GitHub's, which gh and the other tools read");
  assert.equal(g.graphiteUrl, graphiteUrl("acme/app", 42));
  assert.equal(rows.find(r => r.key === "acme/app#41")!.graphiteUrl, undefined);
});

test("copy-link: Cmd+Shift+C (Ctrl+Shift+C) is the page's copy key, a combo Paseo doesn't bind, listed in its keys sheet", () => {
  assert.equal(copyLinkKey({ key: "c", metaKey: true, shiftKey: true }, true), true);
  assert.equal(copyLinkKey({ key: "C", metaKey: true, shiftKey: true }, true), true, "Shift reports the capital on a Mac");
  assert.equal(copyLinkKey({ key: "C", ctrlKey: true, shiftKey: true }, false), true);
  assert.equal(copyLinkKey({ key: "C", ctrlKey: true, shiftKey: true }, true), false, "on a Mac Ctrl is not Mod");
  assert.equal(copyLinkKey({ key: "C", metaKey: true, shiftKey: true }, false), false, "elsewhere ⌘ is not Mod");
  assert.equal(copyLinkKey({ key: "c", metaKey: true }, true), false, "⌘C stays the browser's copy");
  assert.equal(copyLinkKey({ key: "C", metaKey: true, shiftKey: true, altKey: true }, true), false);
  const k = PRS_KEYS.find(x => x.action === "copy")!;
  const paseo = new Set(normalizeCombos(PASEO_BOUND));
  for (const c of normalizeCombos(k.combos)) assert.ok(!paseo.has(c), `${c} is Paseo's`);
  const sheet = (pane: boolean, cursor: string | null, graphite = false) => prsKeysSheet({ rows: 2, sections: 1, pane, selected: 0, merge: null, approve: null, cursor, graphite }).flatMap(s => s.keys).map(x => x.what);
  assert.ok(sheet(true, null).includes("Copy link"), "with a PR open");
  assert.ok(sheet(false, "acme/app#41").includes("Copy link"), "on the cursor's row");
  assert.ok(!sheet(false, null).includes("Copy link"), "nothing to copy, not listed");
  // The key names what its button names: Copy Graphite link for a PR whose repository ships through Graphite.
  assert.ok(sheet(true, null, true).includes("Copy Graphite link"));
  assert.ok(!sheet(true, null, true).includes("Copy link"));
});

test("copy-link: with the pane open the key presses the pane's own Copy link (its Copied state and the key's toast)", async () => {
  const { readFile } = await import("node:fs/promises");
  const src = await readFile("client/prs.tsx", "utf8");
  assert.match(src, /if \(copyLinkKey\(e, isMac\(\)\)\) \{\n\s*if \(open\) \{ if \(!e\.repeat\) setCopyPulse\(n => n \+ 1\); return true; \}/, "the open pane's button does the copy");
  assert.equal(src.match(/copyPulse=\{copyPulse\}/g)?.length, 3, "PrPane, LinkedPane and the linked PrPane get it");
  assert.match(src, /useEffect\(\(\) => \{ if \(pulse === seen\.current\) return; seen\.current = pulse; void copyPrLink\(url, tr, \{ said \}\)\.then\(shown\); \}/, "the button copies on a bump, with the key's toast");
  assert.match(src, /void copyPrLink\(target\.url, tr, \{ said: /, "a cursor row with no pane copies with the key's toast (tests/pr-copy-key-toast.test.ts)");
});

test("copy-link: the pane's head has one copy button named as the menu's first copy; Copy GitHub link lives in its ⋯ menu", async () => {
  const { readFile } = await import("node:fs/promises");
  const src = await readFile("client/prs.tsx", "utf8");
  const body = src.slice(src.indexOf("function PaneCopyLink("), src.indexOf("function LinkedPane("));
  assert.equal(body.match(/<CopyLinkButton /g)?.length, 1, "one button: two look-alike icons can't be told apart without a tooltip");
  assert.match(body, /tr\(copyLinkLabel\(!!links\.github\)\)/, "Copy Graphite link or Copy link, as the row menu (copyLinkLabel)");
  assert.doesNotMatch(src, /copyGithubLink/, "Copy GitHub link is the row menu's item, which the pane's ⋯ menu draws");
  assert.match(src, /graphite: !!copyTarget\(\)\?\.github/, "the keys sheet names the key as its button");
});

test("every site a PR opens on is named, the one its repository ships through first", () => {
  assert.deepEqual(prSites(viaGraphite), [{ site: "Graphite", url: graphiteUrl("acme/app", 42) }, { site: "GitHub", url: "https://github.com/acme/app/pull/42" }]);
  assert.deepEqual(prSites(pr({ number: 44, repo: "acme/app" })), [{ site: "GitHub", url: "https://github.com/acme/app/pull/44" }]);
  assert.deepEqual(prSites(gitlab), [{ site: "GitLab", url: gitlab.url }], "Graphite never holds a merge request");
});
