import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { LATEST, MAINTENANCE, NO_NOTES, UNWRITTEN, VERIFIED, VERIFIED_BEFORE_NPM, compare, framed, gitSource, hasNotes, nextBeta, nextBetaBody, ownNotes, releaseBody, releaseNotes, sizedImages } from "../scripts/release-body.mjs";
import { plan } from "../scripts/backfill-release-notes.mjs";
import { LEGACY_PLUGIN_ID } from "../shared/legacy";
import { rmSync, fileTempDir } from "./support/store-temp-dir";

// Tom: "the beta releases on github don't display release notes, make sure every github release displays proper clean
// release notes in the same format". Every GitHub release body comes from scripts/release-body.mjs: betas render their
// own fragments, a stable or an rc its curated CHANGELOG.md section.

/** A scratch repository with tagged commits; `files` per tag is what the tree holds at that tag. */
function repo(t: TestContext, tags: [string, Record<string, string | null>][]) {
  const dir = fileTempDir("release-body-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git(["init", "-q"]); git(["config", "user.email", "test@example.com"]); git(["config", "user.name", "Test"]); git(["config", "commit.gpgsign", "false"]);
  for (const [tag, files] of tags) {
    for (const [path, content] of Object.entries(files)) {
      if (content === null) { rmSync(join(dir, path), { force: true }); continue; }
      mkdirSync(join(dir, path, ".."), { recursive: true }); writeFileSync(join(dir, path), content);
    }
    // A name without a leading "v" is a plain commit (no tag): work that lands between two releases.
    git(["add", "-A"]); git(["commit", "-q", "--allow-empty", "-m", tag]); if (tag.startsWith("v")) git(["tag", tag]);
  }
  return gitSource(git);
}
const manifest = (paseo: string, id = "follow-up") => JSON.stringify({ id, requirements: { paseo } });
/** A publish workflow that ran the checks the verification sentence claims. */
const CHECKED = "steps:\n  - run: npm run verify\n  - run: npm run test:install\n  - run: echo registry integrity verified\n";

test("a beta's body is its own fragments in the shared format, never boilerplate only", t => {
  const src = repo(t, [
    ["v1.0.1", { "paseo-plugin.json": manifest(">=0.15.0"), "CHANGELOG.md": "# R\n\n## 1.0.1\n\n- Old.\n", "changes/README.md": "rules", ".github/workflows/publish-npm.yml": CHECKED }],
    ["v1.1.0-beta.0", { "changes/feat-a.md": "- Home has a search box.\n" }],
    ["v1.1.0-beta.1", { "changes/fix-b.md": "- A row no longer flickers.\n- Undo works twice.\n" }],
    ["v1.1.0-beta.2", {}],
  ]);
  const b1 = releaseBody("v1.1.0-beta.1", src);
  assert.equal(b1, [
    "**Install:** `paseo plugin install npm:paseo-follow-up@1.1.0-beta.1`",
    "", "## What's new", "", "- A row no longer flickers.", "- Undo works twice.",
    "", "## Install", "",
    `Already installed: \`paseo plugin update follow-up --version 1.1.0-beta.1\`. Prereleases are on npm's \`beta\` dist-tag; the current stable release is on the [Releases page](${LATEST}). Needs Paseo 0.15.0 or newer.`,
    "", VERIFIED, "",
  ].join("\n"), "only the fragments added since the previous tag, the install command once, no hard-coded stable version");
  assert.doesNotMatch(b1, /Home has a search box/, "an earlier beta's fragment stays with that beta");
  assert.match(releaseBody("v1.1.0-beta.2", src), new RegExp(`## What's new\\n\\n${MAINTENANCE}\\n`), "no fragments says so in one line");
  for (const tag of ["v1.1.0-beta.0", "v1.1.0-beta.1", "v1.1.0-beta.2"]) assert.ok(hasNotes(releaseBody(tag, src)), `${tag} has notes`);
});

// A beta's notes are the fragments any commit since the previous tag added, read as they were before they were folded.
// 2026-11-30: 2.6.0's notes PR folded the 10 fragments added since v2.6.0-beta.12 into the curated section, so the net
// diff v2.6.0-beta.12..v2.6.0-beta.13 added none, and beta.13's page would have read "Maintenance release".
test("a beta lists fragments added since the previous tag even when a later commit folded them into a curated section", t => {
  const src = repo(t, [
    ["v2.5.1", { "paseo-plugin.json": manifest(">=0.15.0"), "CHANGELOG.md": "# R\n\n## 2.5.1\n\n- Old.\n", "changes/README.md": "rules" }],
    ["add-early", { "changes/feat-early.md": "- Early work, folded before beta.0.\n" }],
    ["fold-early", { "changes/feat-early.md": null, "CHANGELOG.md": "# R\n\n## 2.6.0\n\n- Early work.\n\n## 2.5.1\n\n- Old.\n" }],
    ["v2.6.0-beta.0", {}],
    ["add-cards", { "changes/feat-cards.md": "- Agents can show cards.\n" }],
    ["edit-cards", { "changes/feat-cards.md": "- Agents can show cards in the workspace view.\n" }],
    ["add-kept", { "changes/fix-kept.md": "- A row no longer flickers.\n" }],
    ["fold", { "changes/feat-cards.md": null, "CHANGELOG.md": "# R\n\n## 2.6.0\n\n- Early work.\n- Cards.\n\n## 2.5.1\n\n- Old.\n" }],
    ["v2.6.0-beta.1", {}],
  ]);
  const { notes, source } = releaseNotes("v2.6.0-beta.1", src);
  assert.equal(notes, "- Agents can show cards in the workspace view.\n- A row no longer flickers.", "folded and kept fragments, as last seen");
  assert.match(source, /2 fragment\(s\) since v2\.6\.0-beta\.0/);
  assert.doesNotMatch(releaseNotes("v2.6.0-beta.1", src).notes, /Early work/, "a fragment added and folded before the previous tag belongs to that one");
  assert.match(releaseNotes("v2.6.0-beta.0", src).notes, /Early work, folded before beta\.0/, "and shows on the beta it was added for");
});

/** Main with one merged pull request, whose branch added a note, renamed it and only then merged. */
function renamedInBranch(t: TestContext) {
  const dir = fileTempDir("release-body-"); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const commit = (message: string, files: Record<string, string | null>) => {
    for (const [path, content] of Object.entries(files)) {
      if (content === null) rmSync(join(dir, path)); else { mkdirSync(join(dir, path, ".."), { recursive: true }); writeFileSync(join(dir, path), content); }
    }
    git(["add", "-A"]); git(["commit", "-q", "-m", message]);
  };
  git(["init", "-q", "-b", "main"]); git(["config", "user.email", "test@example.com"]); git(["config", "user.name", "Test"]); git(["config", "commit.gpgsign", "false"]);
  commit("release", { "paseo-plugin.json": manifest(">=0.15.0"), "package.json": JSON.stringify({ version: "1.1.0-beta.0" }), "CHANGELOG.md": "# R\n", "changes/README.md": "rules" }); git(["tag", "v1.1.0-beta.0"]);
  git(["checkout", "-q", "-b", "fix"]);
  commit("a note", { "changes/fix-first-name.md": "- A first wording that never reached main.\n" });
  commit("the note, renamed and reworded", { "changes/fix-first-name.md": null, "changes/fix-row.md": "- A row no longer flickers.\n" });
  git(["checkout", "-q", "main"]); commit("other work", { "changes/fix-other.md": "- Undo works twice.\n" });
  git(["merge", "-q", "--no-ff", "-m", "Merge fix", "fix"]);
  return { git, commit, src: gitSource(git) };
}

// v2.12.0-beta.0 went to npm and then got no GitHub release: a pull request's branch had added a note and renamed it
// before it merged. The renderer listed the first name too, found no text for it on main, and threw.
test("a note renamed inside a merged branch: the beta lists the name that reached main, once, and renders", t => {
  const { git, src } = renamedInBranch(t); git(["tag", "v1.1.0-beta.1"]);
  assert.equal(releaseNotes("v1.1.0-beta.1", src).notes, "- Undo works twice.\n- A row no longer flickers.");
});

test("a-beta-page-renders-before-its-tag: --next renders the next beta from a commit without a tag", t => {
  const { commit, src } = renamedInBranch(t);
  const { tag, body } = nextBetaBody("HEAD", src);
  assert.equal(tag, "v1.1.0-beta.1");
  assert.match(body, /follow-up@1\.1\.0-beta\.1`/); assert.match(body, /## What's new\n\n- Undo works twice\.\n- A row no longer flickers\.\n/);
  commit("an empty note", { "changes/fix-empty.md": "\n" });
  assert.throws(() => nextBetaBody("HEAD", src), /changes\/fix-empty\.md: no bullets/, "a note that did reach main and has no text still fails");
  assert.throws(() => nextBetaBody("HEAD", { ...src, tags: () => [] }), /Fetch the tags/, "a clone without tags fails, never passes on nothing");
});

test("a-beta-page-renders-before-its-tag: the version after this one, and CI renders its page in the tests job", () => {
  assert.deepEqual(["2.12.0-beta.0", "2.12.0-beta.9", "2.11.0", "2.11.0-rc.0"].map(nextBeta), ["2.12.0-beta.1", "2.12.0-beta.10", "2.12.0-beta.0", "2.12.0-beta.0"]);
  const job = readFileSync(".github/workflows/ci.yml", "utf8").split(/^  tests:$/m)[1]!.split(/^  \w[\w-]*:$/m)[0]!;
  assert.match(job, /fetch-depth: 0/); assert.match(job, /\n      - name: [^\n]*\n        run: node scripts\/release-body\.mjs --next\n/, "on every run, drafts too (no `if`)");
});

test("a stable version and an rc (a major's or a minor's) carry the curated section, full changelog included; betas before fragments say so", t => {
  const curated = "Follow-up is a plugin.\n\n![Home](https://example.com/h.png)\n\n### One list\n\nHome lists everything.\n\n<details><summary>Full changelog since 1.0.1</summary>\n\n### Fixes\n\n- A fix.\n\n</details>";
  const src = repo(t, [
    ["v1.0.1", { "paseo-plugin.json": manifest(">=0.14.0"), "CHANGELOG.md": "# R\n\n## 1.0.1\n\n- Old.\n" }],
    ["v1.1.0-beta.0", {}],
    ["v2.0.0-rc.0", { "paseo-plugin.json": manifest(">=0.15.0"), "CHANGELOG.md": `# R\n\n## 2.0.0 (2026-11-11)\n\n<!-- a comment -->\n${curated}\n\n## 1.0.1\n\n- Old.\n`, "changes/README.md": "rules", "changes/x.md": "- Raw fragment.\n" }],
    ["v2.0.0", {}],
  ]);
  const rc = releaseBody("v2.0.0-rc.0", src);
  assert.ok(rc.includes(`## What's new\n\n${curated}\n\n## Install`), "the curated section as written, never the fragment list");
  assert.doesNotMatch(rc, /Raw fragment|a comment/);
  assert.match(rc, /^\*\*Install:\*\* `paseo plugin install npm:paseo-follow-up@2\.0\.0-rc\.0`\n/);
  assert.doesNotMatch(rc, /This release passed/, "no verification claim where the tag's workflow didn't run those checks");
  const stable = releaseBody("v2.0.0", src);
  assert.match(stable, /^\*\*Install:\*\* `paseo plugin install npm:paseo-follow-up`\n/, "stable installs from npm's latest, with the npm: prefix");
  assert.match(stable, /## Install\n\nAlready installed: `paseo plugin update follow-up`\. Needs Paseo 0\.15\.0 or newer\.\n$/);
  assert.equal((stable.match(/paseo plugin install/g) ?? []).length, 1, "the install command appears once");
  assert.equal(releaseNotes("v1.1.0-beta.0", src).notes, UNWRITTEN, "a beta from before changes/ existed, with no section, says no notes were written");
  const minor = repo(t, [["v2.5.1", { "paseo-plugin.json": manifest(">=0.15.0"), "CHANGELOG.md": "# R\n\n## 2.5.1\n\n- Old.\n" }], ["v2.6.0-rc.0", { "CHANGELOG.md": `# R\n\n## 2.6.0 (2026-11-30)\n\n${curated}\n\n## 2.5.1\n\n- Old.\n`, "changes/README.md": "rules", "changes/y.md": "- Raw minor fragment.\n" }]]);
  const minorRc = releaseBody("v2.6.0-rc.0", minor);
  assert.ok(minorRc.includes(`## What's new\n\n${curated}\n\n## Install`), "a minor's rc carries its version's curated section too (Q205=A)");
  assert.doesNotMatch(minorRc, /Raw minor fragment/);
  assert.throws(() => releaseNotes("v1.0.1", repo(t, [["v1.0.1", { "CHANGELOG.md": "# R\n" }]])), /no 1\.0\.1 section/, "a stable without its section never renders boilerplate");
});

test("the publish workflow writes every GitHub release body with scripts/release-body.mjs", () => {
  const workflow = readFileSync(".github/workflows/publish-npm.yml", "utf8");
  const release = workflow.slice(workflow.indexOf("\n  release:"));
  assert.match(release, /node scripts\/release-body\.mjs "\$RELEASE_TAG"/, "the body comes from the shared renderer");
  assert.match(release, /fetch-depth: 0/, "with the tags it needs for the previous tag and the fragments");
  assert.match(release, /--notes-file/);
  assert.doesNotMatch(release, /Track workspace pull requests|INSTALL_LINE|<<'NOTES'/, "no hand-written boilerplate body");
});

test("backfill: every page gets the frame; a beta's hand-written text is kept, only its install and check boilerplate goes", t => {
  const src = repo(t, [
    ["v0.3.0", { "paseo-plugin.json": manifest(">=0.14.0", "old-id"), ".github/workflows/publish-npm.yml": CHECKED }],
    ["v1.0.1", { "changes/README.md": "rules" }],
    ["v1.1.0-beta.0", { "changes/a.md": "- A.\n" }],
    ["v1.1.0-beta.1", {}],
    ["v1.1.0-beta.2", {}],
  ]);
  const boilerplate = "Track workspace pull requests, queue follow-up work, and verify completion in Paseo.\n\nInstall with: `paseo plugin update x --version 1` (beta). Return to stable with `paseo plugin update x --version 1.0.1` on Paseo 0.14.0 or newer.\n\nThe installation ID remains `x` to preserve saved work and settings.\nThis release passed plugin verification, isolated packed installation checks,\nand npm registry integrity verification before these notes were published.";
  const handWritten = "Follow-up 1.0.1 fixes things.\n\n## Fixed\n\n- **Closed agents stay closed.**\n\n## Install\n\n```\npaseo plugin install paseo-follow-up\n```\n\nAlready installed: `paseo plugin update old-id`. Requires Paseo 0.14.0 or newer. No data changes.";
  const old = "Adds a thing.\n\nRequires Paseo 0.14.0 or newer. Optional integration requires Companion 2.1.0.\n\nValidated with 138 checks. A replay recovered all 12 PRs. npm registry integrity matches main.";
  const steps = plan([
    { tagName: "v1.1.0-beta.1", body: boilerplate },
    { tagName: "v1.0.1", body: handWritten },
    { tagName: "v1.1.0-beta.0", body: boilerplate },
    { tagName: "v1.1.0-beta.2", body: handWritten },
    { tagName: "v0.3.0", body: old },
    { tagName: "v2.0.0-rc.0", body: "set by hand" },
  ], src, { except: ["v2.0.0-rc.0"] });
  assert.deepEqual(steps.map(s => [s.tag, s.action]), [["v0.3.0", "keep"], ["v1.0.1", "keep"], ["v1.1.0-beta.0", "write"], ["v1.1.0-beta.1", "write"], ["v1.1.0-beta.2", "write"]], "--except is left alone; curated stable pages too");
  const [b0, b1, b2] = steps.filter(s => s.action === "write").map(s => s.body!);
  assert.match(b2, /## What's new\n\nFollow-up 1\.0\.1 fixes things\.\n\n### Fixed\n\n- \*\*Closed agents stay closed\.\*\*\n\nNo data changes\.\n\n## Install/, "a beta's own headings move under the frame's");
  assert.doesNotMatch(b2, /```/);
  assert.match(b0, /## What's new\n\n- A\.\n/);
  assert.match(b1, new RegExp(MAINTENANCE));
  assert.ok(steps.filter(s => s.action === "write").every(s => framed(s.body)), "every page it writes is in the one format");
  assert.equal(plan([{ tagName: "v1.1.0-beta.2", body: b2 }], src)[0]!.action, "keep", "running it again changes nothing");
  assert.match(plan([{ tagName: "v1.0.1", body: boilerplate }], src)[0]!.body!, new RegExp(NO_NOTES), "a stable with no notes anywhere says so");
  assert.equal(hasNotes(boilerplate), false);
  assert.deepEqual(ownNotes("Plain text only.").replaced, []);
  assert.ok(compare("1.4.0-beta.10", "1.4.0-beta.9") > 0 && compare("2.0.0", "2.0.0-rc.0") > 0);
});

test("a screenshot on the GitHub page is never drawn larger than its CSS size: #WxH becomes <img width=W>", () => {
  assert.equal(sizedImages("Intro.\n\n![Home \"list\"](https://x.test/a/h.png#1120x680)\n\n![raw](https://x.test/r.png)\n"),
    'Intro.\n\n<img src="https://x.test/a/h.png" width="1120" alt="Home &quot;list&quot;">\n\n![raw](https://x.test/r.png)\n', "an unsized image stays markdown");
  assert.equal(sizedImages("text ![a](https://x.test/i.png#2x1) inline"), "text ![a](https://x.test/i.png#2x1) inline", "only an image alone on its line");
});

/**
 * backfill-keeps-curated-notes. 2026-11-12 dry run: v2.0.0-rc.0's curated page (its real body is the fixture) would
 * have been reframed, and its install paragraph, which tells 1.x users to update the old plugin id, replaced
 * by one that is wrong for them. A stable or rc page with notes of its own is curated: the backfill keeps it as it is.
 */
test("backfill-keeps-curated-notes: a stable or rc page with its own notes is never rewritten", t => {
  const src = repo(t, [["v1.0.1", { "changes/README.md": "rules" }], ["v2.0.0-rc.0", {}], ["v2.0.1-beta.0", {}]]);
  // The old plugin id lives only in shared/legacy.ts (no-legacy-name), so the fixture holds a placeholder for it.
  const rc0 = readFileSync("tests/fixtures/release-v2.0.0-rc.0.md", "utf8").replaceAll("{{LEGACY_PLUGIN_ID}}", LEGACY_PLUGIN_ID);
  assert.ok(rc0.includes(`paseo plugin update ${LEGACY_PLUGIN_ID} --version 2.0.0-rc.0`), "the fixture is rc.0's real page");
  const steps = plan([{ tagName: "v2.0.0-rc.0", body: rc0 }, { tagName: "v1.0.1", body: "Fixes things.\n\n- One." }], src);
  assert.deepEqual(steps.map(s => [s.tag, s.action]), [["v1.0.1", "keep"], ["v2.0.0-rc.0", "keep"]]);
  assert.ok(steps.every(s => s.body === undefined), "nothing to write");
  // A beta's hand-written page is still framed (its text kept), and a curated page with no notes at all still gets them.
  assert.equal(plan([{ tagName: "v2.0.1-beta.0", body: "Faster.\n\n- Fewer reads." }], src)[0]!.action, "write");
  // A release under any other tag isn't a version: it's never planned, so it can't abort the run with "Not a version
  // tag" or be rewritten as a version page.
  assert.deepEqual(plan([{ tagName: "media-assets", body: "" }, { tagName: "v2.0.1-beta.0", body: "Faster.\n\n- Fewer reads." }], src).map(s => s.tag), ["v2.0.1-beta.0"]);
});
