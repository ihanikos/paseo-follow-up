import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdir, writeFile, cp, readdir } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { LEGACY_BASELINE, announcesUpdate, isRc, versionReleaseUrl, quietRelease, imageBlock, inlineRuns, notesFeed, notesSince, releasesUrl, releaseNoteSchema, notesVersion, parseChangelog, recentUpdate, whatsNew } from "../shared/changelog";
// @ts-expect-error plain ESM script without types
import { CURATED_MAX_BULLETS, MINOR_MAX_SECTIONS, MINOR_MAX_SECTION_BULLETS, curatedProblems, isMinor, DRAFT_MARKER, featuresInPatch, fragmentBullets, handChangelogLink, isBeta, isMajor, lintBullet, nextVersion, notesVersion as scriptNotesVersion } from "../scripts/release-notes.mjs";
import { fileTempDir } from "./support/store-temp-dir";

const exec = promisify(execFile);
const SAMPLE = `# Release notes

Preamble text that is not a note.
- not a note either

## 1.4.0-beta.3 (2026-11-10)

- Third.
- A long note that
  wraps onto a second line.

## v1.4.0-beta.10 (2026-11-12)

- Tenth.

## Not a version

- ignored

## 1.4.0-beta.2

* Second, no date.
`;

test("changelog: headings, dates, bullets, continuation lines; newest first by version, not file order", () => {
  const notes = parseChangelog(SAMPLE);
  assert.deepEqual(notes.map(n => n.version), ["1.4.0-beta.10", "1.4.0-beta.3", "1.4.0-beta.2"]);
  assert.deepEqual(notes[1], { version: "1.4.0-beta.3", date: "2026-11-10", items: ["Third.", "A long note that wraps onto a second line."] });
  assert.equal(notes[2]!.date, null);
  assert.deepEqual(notes[2]!.items, ["Second, no date."]);
});

test("changelog: the shipped CHANGELOG.md shows only curated stable sections in the app, 2.0.0's as shipped; the full lists stay below <details>, all lint-clean", async () => {
  const text = await readFile("CHANGELOG.md", "utf8");
  const notes = parseChangelog(text);
  // A section is found by its version, never by its place: each stable release adds one on top (2.0.1, 2026-11-14).
  const versions = notes.map(n => n.version);
  assert.ok(versions.every(v => /^\d+\.\d+\.\d+$/.test(v)), `What's new and the release notes see stable sections only: ${versions.join(", ")}`);
  assert.equal(versions.at(-1), "2.0.0", "2.0.0 is the oldest section the app sees; 1.x stays below <details>");
  for (const n of notes) {
    const headings = (n.blocks ?? []).filter(b => b.kind === "heading").length;
    // AGENTS.md "Release notes": a major gets a handful of headed pillars; a minor or patch one intro line and a few bullets.
    if (isMajor(n.version)) assert.ok(headings >= 3 && headings <= 8, `${n.version}: a handful of pillars (${headings})`);
    // A minor that carries a lot may go by area instead (2026-12-14): a few short headed areas, never the full list.
    else if (isMinor(n.version) && headings) assert.ok(headings <= MINOR_MAX_SECTIONS, `${n.version}: a few areas (${headings})`);
    else assert.ok(headings === 0 && n.items.length <= CURATED_MAX_BULLETS, `${n.version}: short notes, no headings (${headings} headings, ${n.items.length} bullets)`);
    assert.match(text, new RegExp(`<details><summary>Full changelog since ${n.version === "2.0.0" ? "1\\.0\\.1" : "\\d+\\.\\d+\\.\\d+"}</summary>`));
  }
  const blocks = notes.find(n => n.version === "2.0.0")!.blocks ?? [];
  assert.ok(blocks.filter(b => b.kind === "heading").length >= 3 && blocks.filter(b => b.kind === "heading").length <= 8, "a handful of pillars");
  assert.ok(blocks.every(b => !/1\.x|upgrad|roll ?back|0\.15/i.test(b.text)), "no upgrade or Paseo version talk in the curated notes");
  assert.ok(text.split("\n").map(l => /^[-*]\s+(.*)$/.exec(l)?.[1]).filter(Boolean).every(b => !lintBullet(b!).length), "every bullet, full list included, is lint-clean");
  assert.match(text, /<details><summary>Full changelog since 1\.0\.1<\/summary>/);
  // Tom, testing rc.0's sheet: no "is a Paseo plugin that" lead, and screenshots in it, Home first, the panel second.
  assert.equal(blocks[0]!.kind, "text"); assert.match(blocks[0]!.text, /^Follow-up keeps track of every workspace/);
  const images = blocks.filter(b => b.kind === "image");
  assert.deepEqual(images.map(b => b.kind === "image" && b.url.split("/").pop()), ["follow-up-notes-home.png", "follow-up-notes-panel.png"]);
  assert.equal(blocks[1]!.kind, "image", "Home right after the intro");
  assert.ok(images.every(b => b.kind === "image" && b.text.length > 20 && b.aspect), "alt text for screen readers and a shape to reserve");
  assert.ok(blocks.at(-2)!.kind === "rule" && /Progress.*Better Paseo/.test(blocks.at(-1)!.text), "credits last, as the quiet footnote");
});

/** The PNG's own width and height (IHDR). */
const pngSize = (b: Buffer) => [b.readUInt32BE(16), b.readUInt32BE(20)] as const;
const git = (args: string[], encoding: BufferEncoding | "buffer" = "utf8") => exec("git", args, { encoding: encoding as "utf8", maxBuffer: 1 << 26 });

test("changelog: a screenshot is never drawn larger than its CSS size: the sheet caps it at the URL's width", async () => {
  const sheet = await readFile("client/release-notes.tsx", "utf8");
  assert.match(sheet, /maxWidth: block\.width/, "NoteImage never stretches past #W");
});

test("changelog: every image in the notes loads from a commit on this branch that holds it, at the shape the URL says", async t => {
  // Notes that ship must never change after release: an image URL names a commit (never main or a branch), that
  // commit is in this branch's history (so a rebase or squash that drops it fails here, not on users' phones), and
  // the #WxH shape the sheet reserves matches the PNG. CI checks out full history for this (ci.yml fetch-depth 0).
  if ((await git(["rev-parse", "--is-shallow-repository"])).stdout.trim() === "true") return t.skip("shallow clone: no history to check pins against");
  const text = await readFile("CHANGELOG.md", "utf8");
  const lines = text.split("\n").filter(l => /^\s*!\[/.test(l));
  assert.ok(lines.length >= 2);
  for (const line of lines) {
    const m = /\]\((https:\/\/raw\.githubusercontent\.com\/tomgrin10\/paseo-follow-up\/([0-9a-f]{40})\/(\S+?)(?:#(\d+)x(\d+))?)\)\s*$/.exec(line);
    assert.ok(m, `pinned to a full commit hash on raw.githubusercontent.com: ${line}`);
    const [, url, sha, path, w, h] = m;
    await git(["merge-base", "--is-ancestor", sha!, "HEAD"]).catch(() => assert.fail(`${sha} isn't in this branch's history (rebased or squashed?): re-pin ${path}`));
    const png = (await exec("git", ["show", `${sha}:${path}`], { encoding: "buffer", maxBuffer: 1 << 26 })).stdout as Buffer;
    const [pw, ph] = pngSize(png);
    assert.ok(w && h, `${url}: a #WxH shape`);
    assert.ok(Math.abs(pw / ph - +w! / +h!) < 0.01, `${path}: the URL's ${w}x${h} matches the PNG's ${pw}x${ph}`);
    // #WxH is the CSS size: the PNG is a 2x or 3x shot of it, so the sheet (which never draws wider than W) and the
    // GitHub page (<img width=W>) show the screenshot at most at the size of the UI it shows, and sharp.
    assert.ok(pw / +w! >= 2 && Number.isInteger(pw / +w!), `${path}: ${pw}px is a 2x or 3x shot of ${w} CSS px`);
  }
});

const notes = parseChangelog(["# R", ...[14, 13, 12, 11, 10].map(n => `## 1.4.0-beta.${n} (2026-11-1${n % 10})\n\n- Note ${n}.`)].join("\n\n"));

test("since last seen: every version after it up to the installed one, newest first", () => {
  assert.deepEqual(notesSince(notes, "1.4.0-beta.10", "1.4.0-beta.13").map(n => n.version), ["1.4.0-beta.13", "1.4.0-beta.12", "1.4.0-beta.11"]);
  assert.deepEqual(notesSince(notes, "1.4.0-beta.13", "1.4.0-beta.13"), []);
  assert.deepEqual(notesSince(notes, null, "1.4.0-beta.13"), []);
});

test("what's new: shows once, after an update, from the device's record or the daemon's previous version", () => {
  const majors = parseChangelog(["2.1.0", "2.0.0", "1.5.0", "1.4.0"].map(v => `## ${v} (2026-11-10)\n\n- Note ${v}.`).join("\n\n"));
  const base = { installed: "2.1.0", onboarding: false, notes: majors };
  const shown = whatsNew({ ...base, deviceSeen: "1.4.0", previous: "1.5.0" });
  assert.ok(shown.show && shown.notes.map(n => n.version).join() === "2.1.0,2.0.0,1.5.0", "device record wins: it missed three versions");
  const newDevice = whatsNew({ ...base, deviceSeen: null, previous: "1.5.0" });
  assert.ok(newDevice.show && newDevice.notes.length === 2);
  assert.deepEqual(whatsNew({ ...base, deviceSeen: "2.1.0", previous: "1.5.0" }), { show: false, reason: "seen", record: null }, "once per device per version");
  assert.deepEqual(whatsNew({ ...base, installed: "1.5.0", deviceSeen: "2.1.0", previous: null }), { show: false, reason: "older", record: "1.5.0" }, "a rollback shows nothing and lowers the record");
  assert.deepEqual(whatsNew({ ...base, installed: "1.4.0-beta.14", deviceSeen: "1.4.0-beta.12", previous: "1.4.0-beta.13", notes }), { show: false, reason: "prerelease", record: "1.4.0-beta.14" }, "a beta is recorded quietly");
});

test("what's new: no popup on first install, and never on top of onboarding", () => {
  assert.deepEqual(whatsNew({ installed: "1.4.0-beta.14", deviceSeen: null, previous: null, onboarding: false, notes }), { show: false, reason: "first-run", record: "1.4.0-beta.14" });
  assert.deepEqual(whatsNew({ installed: "1.4.0-beta.14", deviceSeen: "1.4.0-beta.10", previous: "1.4.0-beta.13", onboarding: true, notes }), { show: false, reason: "onboarding", record: null }, "nothing recorded, so it shows once onboarding ends");
  assert.equal(LEGACY_BASELINE, "1.4.0-beta.22");
});

test("release notes script: lints style; a stable release moves fragments under a dated heading, a beta leaves them", async () => {
  assert.deepEqual(lintBullet("Settings has a new tab — Updates"), ["em dash"]);
  assert.deepEqual(lintBullet("Fixes #42"), ["PR jargon"]);
  assert.deepEqual(lintBullet("PR #42 is fixed"), ["PR jargon"]);
  assert.deepEqual(lintBullet("The PR sheet shows checks."), []);
  assert.deepEqual(lintBullet("Party \u{1F389}"), ["emoji"]);
  assert.throws(() => fragmentBullets("x.md", "Not a bullet"), /only "- " bullets/);
  const dir = fileTempDir("notes-");
  await mkdir(join(dir, "scripts")); await mkdir(join(dir, "changes"));
  await cp("scripts/release-notes.mjs", join(dir, "scripts/release-notes.mjs"));
  await writeFile(join(dir, "package.json"), JSON.stringify({ files: ["CHANGELOG.md"] }));
  await writeFile(join(dir, "CHANGELOG.md"), "# Release notes\n\nIntro.\n\n## 1.0.0 (2026-01-01)\n\n- Old.\n");
  await writeFile(join(dir, "changes/b-second.md"), "- Second.\n");
  await writeFile(join(dir, "changes/a-first.md"), "- First.\n");
  await writeFile(join(dir, "changes/README.md"), "kept");
  const run = (...a: string[]) => exec("node", [join(dir, "scripts/release-notes.mjs"), ...a]);
  const before = await readFile(join(dir, "CHANGELOG.md"), "utf8");
  assert.match((await run("1.1.0-beta.0", "--date", "2026-11-09")).stdout, /is a beta: no CHANGELOG\.md section\. Its GitHub release notes are rendered from the fragments since the last tag \(scripts\/release-body\.mjs\); 2 fragment\(s\) stay/);
  assert.equal(await readFile(join(dir, "CHANGELOG.md"), "utf8"), before, "a beta writes no section");
  assert.deepEqual((await readdir(join(dir, "changes"))).sort(), ["README.md", "a-first.md", "b-second.md"], "and its fragments wait");
  await writeFile(join(dir, "package.json"), JSON.stringify({ version: "1.1.0-beta.0", files: ["CHANGELOG.md"] }));
  await run("--check");
  assert.match((await run("1.1.0", "--date", "2026-11-09")).stdout, /DRAFT: curate it/);
  const out = await readFile(join(dir, "CHANGELOG.md"), "utf8");
  assert.equal(out, `# Release notes\n\nIntro.\n\n## 1.1.0 (2026-11-09)\n\n${DRAFT_MARKER}\n\n- First.\n- Second.\n\n<details><summary>All 2 changes since 1.0.0</summary>\n\n### More\n\n- First.\n- Second.\n\n</details>\n\n## 1.0.0 (2026-01-01)\n\n- Old.\n`,
    "the next stable drafts its curated notes from every beta's fragments, with the full list under them");
  // Curation is the default path: the draft can't ship until someone rewrites it and drops the marker.
  await writeFile(join(dir, "package.json"), JSON.stringify({ version: "1.1.0", files: ["CHANGELOG.md"] }));
  await assert.rejects(run("--check"), /1\.1\.0 is still the draft release:notes wrote/);
  await writeFile(join(dir, "CHANGELOG.md"), out.replace(`${DRAFT_MARKER}\n\n- First.\n- Second.`, "- First and second, in one line."));
  await run("--check");
  assert.deepEqual(parseChangelog(await readFile(join(dir, "CHANGELOG.md"), "utf8"))[0]!.items, ["First and second, in one line."], "What's new shows the curated part only");
  await writeFile(join(dir, "package.json"), JSON.stringify({ version: "1.2.0", files: ["CHANGELOG.md"] }));
  await assert.rejects(run("--check"), /no section for package\.json's 1\.2\.0/, "a stable without notes still fails");
  await assert.rejects(run("1.1.0"), /already has/);
  await assert.rejects(run("1.1.1"), /No release note fragments/);
  await run("1.1.1", "--allow-empty", "--date", "2026-11-10");
  assert.match(await readFile(join(dir, "CHANGELOG.md"), "utf8"), /## 1\.1\.1 \(2026-11-10\)\n\n- Small fixes and improvements\./);
  assert.equal(await readFile(join(dir, "changes/README.md"), "utf8"), "kept");
});

test("release notes script: an rc of a major writes the major's section, consumes fragments, and the final release reuses it", async () => {
  const dir = fileTempDir("notes-rc-");
  await mkdir(join(dir, "scripts")); await mkdir(join(dir, "changes"));
  await cp("scripts/release-notes.mjs", join(dir, "scripts/release-notes.mjs"));
  const pkg = (version: string) => writeFile(join(dir, "package.json"), JSON.stringify({ version, files: ["CHANGELOG.md"] }));
  const run = (...a: string[]) => exec("node", [join(dir, "scripts/release-notes.mjs"), ...a]);
  const changelog = () => readFile(join(dir, "CHANGELOG.md"), "utf8");
  await writeFile(join(dir, "CHANGELOG.md"), "# Release notes\n\n## 1.0.1 (2026-01-02)\n\n- Old.\n");
  await writeFile(join(dir, "changes/a.md"), "- Beta work.\n");
  // Betas stay note-less, even betas of the next major.
  await run("2.0.0-beta.3", "--date", "2026-11-10");
  assert.doesNotMatch(await changelog(), /2\.0\.0/);
  await pkg("2.0.0-beta.3"); await run("--check");
  // The rc needs the major's section.
  await pkg("2.0.0-rc.0");
  await assert.rejects(run("--check"), /no section for 2\.0\.0, which package\.json's 2\.0\.0-rc\.0 carries/);
  assert.match((await run("2.0.0-rc.0", "--date", "2026-11-11")).stdout, /CHANGELOG\.md: 2\.0\.0 \(2026-11-11\), 1 note.*DRAFT/);
  assert.match(await changelog(), /^## 2\.0\.0 \(2026-11-11\)\n\n<!-- DRAFT/m, "## 2.0.0, not ## 2.0.0-rc.0");
  assert.deepEqual(await readdir(join(dir, "changes")), [], "fragments consumed");
  await assert.rejects(run("--check"), /2\.0\.0 is still the draft/, "an rc can't ship a draft either");
  await writeFile(join(dir, "CHANGELOG.md"), "# Release notes\n\n## 2.0.0 (2026-11-11)\n\nFollow-up is a plugin.\n\n### Home\n\nOne list.\n\n<details><summary>Full changelog since 1.0.1</summary>\n\n### More\n\n- Beta work.\n\n</details>\n\n## 1.0.1 (2026-01-02)\n\n- Old.\n");
  await run("--check");
  // A later rc keeps the curated text as written; its fragment joins the full list in a group of its own.
  await writeFile(join(dir, "changes/b.md"), "- Rc fix that no longer drops a row.\n");
  await run("2.0.0-rc.1");
  const after = await changelog();
  assert.match(after, /Follow-up is a plugin\.\n\n### Home\n\nOne list\.\n\n<details><summary>Full changelog since 1\.0\.1<\/summary>\n\n### More\n\n- Beta work\.\n\n### Fixes\n\n- Rc fix that no longer drops a row\.\n\n<\/details>\n\n## 1\.0\.1/);
  assert.deepEqual(await readdir(join(dir, "changes")), []);
  assert.deepEqual(parseChangelog(after).find(n => n.version === "2.0.0")!.blocks, [{ kind: "text", text: "Follow-up is a plugin." }, { kind: "heading", text: "Home" }, { kind: "text", text: "One list." }]);
  // The stable release carries the same section: nothing new to write, and --check passes.
  await run("2.0.0"); await pkg("2.0.0"); await run("--check");
  assert.equal((await changelog()).match(/^## 2\.0\.0/gm)?.length, 1);
});

// Q205=A (2026-11-30): any rc shows its version's notes, not only a major's. 2.6.0-rc.0 carries 2.6.0's section on
// GitHub and opens What's new on install; betas stay quiet. The app and the script agree on every shape.
test("any rc carries its version's notes: minor rc, major rc and patch rc; a patch its own; betas none", () => {
  const cases: [string, string, boolean][] = [
    ["2.6.0-rc.0", "2.6.0", false], ["2.6.0-rc.3", "2.6.0", false], ["3.0.0-rc.1", "3.0.0", false],
    ["2.5.2-rc.0", "2.5.2", false], ["2.5.1", "2.5.1", false], ["2.6.0", "2.6.0", false],
    ["2.6.0-beta.6", "2.6.0-beta.6", true], ["3.0.0-beta.0", "3.0.0-beta.0", true],
  ];
  for (const [v, carries, beta] of cases) {
    assert.equal(notesVersion(v), carries, `app: ${v}`); assert.equal(scriptNotesVersion(v), carries, `script: ${v}`);
    assert.equal(isBeta(v), beta, `script beta: ${v}`); assert.equal(quietRelease(v), beta, `app quiet: ${v}`);
    assert.equal(isRc(v), /-rc\./.test(v), `isRc: ${v}`);
  }
  const notes = parseChangelog("## 2.6.0 (2026-11-30)\n\n- Six.\n\n## 2.5.1 (2026-11-20)\n\n- Five one.\n\n## 2.5.0 (2026-11-10)\n\n- Five.\n");
  const at = (installed: string, seen: string) => whatsNew({ installed, deviceSeen: seen, previous: null, onboarding: false, notes });
  const rc = at("2.6.0-rc.0", "2.5.1");
  assert.ok(rc.show && rc.notes.map(n => n.version).join() === "2.6.0", "a minor rc opens What's new with its version's notes");
  assert.ok(at("2.6.0-rc.0", "2.6.0-beta.6").show, "from a beta of it too");
  assert.deepEqual(at("2.6.0-rc.1", "2.6.0-rc.0"), { show: false, reason: "no-notes", record: "2.6.0-rc.1" }, "a later rc doesn't pop again");
  assert.deepEqual(at("2.6.0", "2.6.0-rc.1"), { show: false, reason: "no-notes", record: "2.6.0" }, "nor the final release");
  assert.deepEqual(at("2.6.0-beta.6", "2.5.1"), { show: false, reason: "prerelease", record: "2.6.0-beta.6" }, "a beta stays quiet");
  const patch = at("2.5.1", "2.5.0");
  assert.ok(patch.show && patch.notes.map(n => n.version).join() === "2.5.1", "a patch shows its own notes");
  assert.deepEqual(notesFeed(notes, "2.6.0-rc.0").map(n => [n.version, n.installed]), [["2.6.0", true], ["2.5.1", false], ["2.5.0", false]], "the feed marks 2.6.0 installed on its rc");
});

test("release notes script: a minor rc writes its version's section; a later rc and the final release add to it", async () => {
  const dir = fileTempDir("notes-minor-rc-");
  await mkdir(join(dir, "scripts")); await mkdir(join(dir, "changes"));
  await cp("scripts/release-notes.mjs", join(dir, "scripts/release-notes.mjs"));
  const pkg = (version: string) => writeFile(join(dir, "package.json"), JSON.stringify({ version, files: ["CHANGELOG.md"] }));
  const run = (...a: string[]) => exec("node", [join(dir, "scripts/release-notes.mjs"), ...a]);
  const changelog = () => readFile(join(dir, "CHANGELOG.md"), "utf8");
  const git = (...a: string[]) => exec("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a]);
  await writeFile(join(dir, "CHANGELOG.md"), "# Release notes\n\n## 2.5.1 (2026-11-20)\n\n- Old.\n");
  await writeFile(join(dir, "changes/feat-a.md"), "- Agents can show cards.\n");
  await pkg("2.6.0-beta.6"); await run("--check");
  await pkg("2.6.0-rc.0");
  await assert.rejects(run("--check"), /no section for 2\.6\.0, which package\.json's 2\.6\.0-rc\.0 carries/);
  await run("2.6.0-rc.0", "--date", "2026-11-30");
  assert.match(await changelog(), /^## 2\.6\.0 \(2026-11-30\)\n\n<!-- DRAFT/m, "## 2.6.0, not ## 2.6.0-rc.0");
  await assert.rejects(run("--check"), /2\.6\.0 is still the draft/);
  await writeFile(join(dir, "CHANGELOG.md"), "# Release notes\n\n## 2.6.0 (2026-11-30)\n\nAgents show cards.\n\n<details><summary>Full changelog since 2.5.1</summary>\n\n### More\n\n- Agents can show cards.\n\n</details>\n\n## 2.5.1 (2026-11-20)\n\n- Old.\n");
  await run("--check");
  await writeFile(join(dir, "changes/fix-b.md"), "- A row no longer flickers.\n");
  await run("2.6.0-rc.1");
  assert.match(await changelog(), /Agents show cards\.\n\n<details>[\s\S]*- A row no longer flickers\.\n\n<\/details>/, "a later rc adds to the full list, curated text as written");
  // The final 2.6.0 adds to the section its rc wrote; a minor without an rc tag still refuses a second section.
  await writeFile(join(dir, "changes/fix-c.md"), "- Undo works twice.\n");
  await assert.rejects(run("2.6.0"), /already has 2\.6\.0/, "no rc tagged: a re-run is a mistake");
  await git("init", "-q"); await git("add", "-A"); await git("commit", "-qm", "x"); await git("tag", "v2.6.0-rc.1");
  await run("2.6.0"); await pkg("2.6.0"); await run("--check");
  const out = await changelog();
  assert.equal(out.match(/^## 2\.6\.0/gm)?.length, 1);
  assert.match(out, /- Undo works twice\./);
});

test("release:version picks the next stable from what it carries, never from the betas' number", async () => {
  // AGENTS.md "Versioning" (version-is-picked-at-release). 2026-11-14: 2.0.1 kept its betas' number and shipped features.
  const changelog = "# R\n\n## 2.0.1 (2026-11-14)\n\n- Short.\n\n<details><summary>Full changelog since 2.0.0</summary>\n\n## 9.0.0 (2026-01-01)\n\n</details>\n\n## 2.0.0 (2026-11-11)\n\n- Home.\n";
  assert.deepEqual(nextVersion(changelog, ["fix-a.md", "perf-b.md"]), { last: "2.0.1", version: "2.0.2", reason: "a patch: 2 pending note(s), none a feature" });
  assert.equal(nextVersion(changelog, ["fix-a.md", "feat-rename.md"]).version, "2.1.0", "a feature makes a minor");
  assert.match(nextVersion(changelog, ["feat-rename.md"]).reason, /a minor: 1 of 1 pending note\(s\) are features \(feat-rename\.md\)/);
  assert.equal(nextVersion(changelog + "\n## 2.1.0-beta.3 (2026-11-20)\n\n- Beta.\n", ["fix-a.md"]).version, "2.0.2", "a beta's number is never the base");
  // After X.Y.0-rc.N wrote `## X.Y.0`, the final release is that X.Y.0 (Tom approved its notes in the rc), not X.Y.1
  // or X.(Y+1).0 counted from the rc's own section. It finds its rc by the vX.Y.0-rc.* tag.
  const afterRc = "# R\n\n## 2.1.0 (2026-11-20)\n\n- New.\n\n" + changelog.slice("# R\n\n".length);
  const rcTags = ["v2.0.0", "v2.0.1", "v2.1.0-beta.3", "v2.1.0-rc.9", "v2.1.0-rc.10"];
  assert.equal(nextVersion(afterRc, [], rcTags).version, "2.1.0", "the final release after an rc is the rc's version");
  assert.equal(nextVersion(afterRc, ["fix-a.md"], rcTags).version, "2.1.0", "a fix after the rc still ships in its final");
  assert.match(nextVersion(afterRc, ["feat-b.md"], rcTags).reason, /final release of 2\.1\.0: v2\.1\.0-rc\.10/, "says why, naming the newest rc");
  assert.equal(nextVersion(afterRc, ["fix-a.md"], [...rcTags, "v2.1.0"]).version, "2.1.1", "once X.Y.0 is tagged, count past it");
  // A section with no tag hasn't shipped, rc or not. 2026-12-22: 2.10.1 was curated on main and 2.10.2 was the answer.
  const curated = "# R\n\n## 2.0.2 (2026-11-16)\n\n- Fixed.\n\n" + changelog.slice("# R\n\n".length);
  const before = ["v2.0.0", "v2.0.1", "v2.0.2-beta.0"];
  const next = nextVersion(curated, [], before);
  assert.equal(next.version, "2.0.2", "a curated patch with no tag is the next version");
  assert.equal(next.last, "2.0.1", "the last stable is the newest tagged one");
  assert.match(next.reason, /no v2\.0\.2 tag \(if it shipped, run git fetch --tags\)/);
  assert.equal(nextVersion(curated, ["fix-a.md"], before).version, "2.0.2", "a fix since joins it");
  const feature = nextVersion(curated, ["fix-a.md", "feat-b.md"], before);
  assert.equal(feature.version, "2.1.0", "a feature never ships in the untagged patch");
  assert.match(feature.reason, /a minor, not 2\.0\.2: 1 of 2 pending note\(s\) are features \(feat-b\.md\)/);
  assert.equal(featuresInPatch(feature.version, ["feat-b.md"]), null, "release:notes takes the version it names");
  assert.equal(nextVersion(afterRc, ["feat-b.md"], ["v2.0.1"]).version, "2.1.0", "an untagged minor takes a feature in");
  assert.equal(nextVersion(curated, ["fix-a.md"], [...before, "v2.0.2"]).version, "2.0.3", "once it's tagged, count past it");
  for (const unread of [null, []]) assert.equal(nextVersion(curated, ["fix-a.md"], unread).version, "2.0.3", "no tags to go by: count from the sections");
  // The shipped CHANGELOG and changes/ give a version the release-notes rules accept.
  const shipped = await readFile("CHANGELOG.md", "utf8");
  const names = (await readdir("changes")).filter(n => n.endsWith(".md") && n !== "README.md");
  const { version } = nextVersion(shipped, names);
  assert.equal(featuresInPatch(version, names), null, `release:version's ${version} passes release:notes' feature check`);
});

test("release notes script: a minor or patch's notes stay short, and a patch never carries features", async () => {
  // 2026-11-14: stable 2.0.1 shipped six headed groups and 24 bullets, and it carried new features as a patch.
  assert.equal(featuresInPatch("2.0.2", ["fix-a.md", "perf-b.md"]), null, "fixes and speed-ups make a patch");
  assert.match(featuresInPatch("2.0.2", ["fix-a.md", "feat-rename.md"]) ?? "", /2\.0\.2 is a patch, but 1 pending note\(s\) are features \(feat-rename\.md\)\. Features ship in a minor: release 2\.1\.0/);
  assert.equal(featuresInPatch("2.1.0", ["feat-rename.md"]), null, "a minor carries features");
  assert.equal(featuresInPatch("3.0.0", ["feat-rename.md"]), null);
  const dir = fileTempDir("notes-short-");
  await mkdir(join(dir, "scripts")); await mkdir(join(dir, "changes"));
  await cp("scripts/release-notes.mjs", join(dir, "scripts/release-notes.mjs"));
  await writeFile(join(dir, "CHANGELOG.md"), "# Release notes\n\n## 1.0.0 (2026-01-01)\n\n- Old.\n");
  await writeFile(join(dir, "changes/feat-rename.md"), "- Rename with AI.\n");
  const run = (...a: string[]) => exec("node", [join(dir, "scripts/release-notes.mjs"), ...a]);
  await assert.rejects(run("1.0.1", "--date", "2026-11-14"), /1\.0\.1 is a patch, but 1 pending note\(s\) are features/);
  assert.deepEqual(await readdir(join(dir, "changes")), ["feat-rename.md"], "a refused patch consumes nothing");
  await run("1.1.0", "--date", "2026-11-14");
  // A minor's area with more than a few bullets fails check:notes (a minor may go by area since 2026-12-14).
  const long = `# Release notes\n\n## 1.1.0 (2026-11-14)\n\nIntro.\n\n### Group\n\n${Array.from({ length: CURATED_MAX_BULLETS + 1 }, (_, i) => `- Note ${i}.`).join("\n")}\n\n## 1.0.0 (2026-01-01)\n\n- Old.\n`;
  await writeFile(join(dir, "CHANGELOG.md"), long);
  await writeFile(join(dir, "package.json"), JSON.stringify({ version: "1.1.0", files: ["CHANGELOG.md"] }));
  await assert.rejects(run("--check"), /1\.1\.0: area "Group" has 7 bullets; an area has 1 to 5/);
  await writeFile(join(dir, "CHANGELOG.md"), "# Release notes\n\n## 1.1.0 (2026-11-14)\n\nIntro.\n\n- One.\n- Two.\n\n<details><summary>Full changelog since 1.0.0</summary>\n\n### More\n\n" + Array.from({ length: 20 }, (_, i) => `- Listed ${i}.`).join("\n") + "\n\n</details>\n\n## 1.0.0 (2026-01-01)\n\n- Old.\n");
  await run("--check"); // the full list below <details> doesn't count
  // A minor may carry up to 3 screenshots, which don't count toward its characters; a patch carries none (2026-11-30).
  const img = (n: number) => `![A screenshot of the sidebar view with its status counts, number ${n}](https://raw.githubusercontent.com/example/app/${"a".repeat(40)}/docs/screenshots/shot-${n}.png#600x400)`;
  const withImages = (version: string, n: number) => `# Release notes\n\n## ${version} (2026-11-30)\n\n${"Intro words. ".repeat(60)}\n\n- One.\n\n${Array.from({ length: n }, (_, i) => img(i)).join("\n\n")}\n\n- Two.\n\n<details><summary>Full changelog since 1.0.0</summary>\n\n### More\n\n- Listed.\n\n</details>\n\n## 1.0.0 (2026-01-01)\n\n- Old.\n`;
  await writeFile(join(dir, "CHANGELOG.md"), withImages("1.1.0", 3));
  await run("--check");
  await writeFile(join(dir, "CHANGELOG.md"), withImages("1.1.0", 4));
  await assert.rejects(run("--check"), /1\.1\.0: a minor's notes carry at most 3 screenshots; this one has 4/);
  await writeFile(join(dir, "package.json"), JSON.stringify({ version: "1.1.1", files: ["CHANGELOG.md"] }));
  await writeFile(join(dir, "CHANGELOG.md"), withImages("1.1.1", 1));
  await assert.rejects(run("--check"), /1\.1\.1: a patch's notes carry no screenshots; this one has 1/);
});

test("release notes script: a curated section is never regrouped or relabeled; 0 fragments is a no-op, 1 adds one line", async () => {
  // The bug: release:notes on a curated 2.0.0 with no fragments rebuilt its full list with the area classifier,
  // moving hand-placed lines between groups and changing the summary. release-fu runs it for every release.
  const dir = fileTempDir("notes-curated-");
  await mkdir(join(dir, "scripts")); await mkdir(join(dir, "changes"));
  await cp("scripts/release-notes.mjs", join(dir, "scripts/release-notes.mjs"));
  await cp("CHANGELOG.md", join(dir, "CHANGELOG.md")); // the shipped, hand-curated one
  const run = (...a: string[]) => exec("node", [join(dir, "scripts/release-notes.mjs"), ...a]);
  const before = await readFile(join(dir, "CHANGELOG.md"), "utf8");
  for (const v of ["2.0.0-rc.0", "2.0.0-rc.1", "2.0.0"]) {
    await run(v, "--date", "2026-12-01");
    assert.equal(await readFile(join(dir, "CHANGELOG.md"), "utf8"), before, `${v} with no fragments leaves CHANGELOG.md byte-identical`);
  }
  await writeFile(join(dir, "changes/x.md"), "- A workspace no longer flickers between groups.\n");
  await run("2.0.0-rc.1");
  const after = (await readFile(join(dir, "CHANGELOG.md"), "utf8")).split("\n");
  const added = after.filter(l => !before.split("\n").includes(l));
  assert.deepEqual(added, ["- A workspace no longer flickers between groups."], "one new line, nothing else changes");
  assert.deepEqual(after.filter(l => l !== added[0]), before.split("\n"), "every existing line keeps its place, headings and summary included");
  // Within 2.0.0's own section: a later stable section above it has its own "### Fixes" and </details>.
  const section = after.findIndex(l => /^## 2\.0\.0\b/.test(l));
  const fixes = after.indexOf("### Fixes", section), line = after.indexOf(added[0]!);
  assert.ok(section >= 0 && fixes > section && line > fixes && line < after.indexOf("</details>", section), "it joins its own area's group");
  await writeFile(join(dir, "changes/y.md"), "- A workspace no longer flickers between groups.\n");
  await run("2.0.0");
  assert.equal(after.join("\n"), await readFile(join(dir, "CHANGELOG.md"), "utf8"), "a note already in the list isn't added twice");
});

test("changelog: a <details> full list ends only its own section; every stable section above and below it still reaches the app", () => {
  // 2026-11-14, stable 2.0.1: the parser stopped at the first <details>, so a second stable section (each carries its
  // own "Full changelog" list) hid every older version from Home's notes and from "since last seen".
  const text = "# R\n\n## 2.0.1 (2026-11-14)\n\nLighter.\n\n### Tasks\n\n- Tasks.\n\n<details><summary>Full changelog since 2.0.0</summary>\n\n### Fixes\n\n- Hidden fix.\n\n## 9.9.9 (2026-01-01)\n\n- Inside the list.\n\n</details>\n\n## 2.0.0 (2026-11-11)\n\n- Home.\n\n<details><summary>Full changelog since 1.0.1</summary>\n\n- Old.\n\n</details>\n";
  const notes = parseChangelog(text);
  assert.deepEqual(notes.map(n => n.version), ["2.0.1", "2.0.0"], "both stable sections, nothing from inside a <details> list");
  assert.deepEqual(notes[0]!.items, ["Tasks."], "a section's full list never reaches What's new");
  assert.deepEqual(notes[1]!.items, ["Home."]);
});

test("changelog: a <details> archive below the notes never reaches What's new; image lines become image blocks", () => {
  const text = "# R\n\n## 2.0.0 (2026-11-11)\n\n![Home](https://example.com/home.png)\n\n- Home.\n\n<details><summary>1.1-1.4 betas</summary>\n\n## 1.4.0-beta.2 (2026-11-09)\n\n- Old beta.\n\n</details>\n";
  assert.deepEqual(parseChangelog(text), [{ version: "2.0.0", date: "2026-11-11", items: ["Home."], blocks: [
    { kind: "image", text: "Home", url: "https://example.com/home.png", aspect: null, width: null }, { kind: "bullet", text: "Home." }] }]);
});

test("changelog: a curated section's ### headings and paragraphs reach What's new as blocks, inline markdown as text (bold and links as runs), images and rules as their own blocks", () => {
  const text = "## 2.0.0 (2026-11-11)\n\nFollow-up is a [Paseo](https://paseo.sh) plugin\nthat keeps track of `workspaces`.\n\n![Home **list**](https://example.com/h.png#1600x1000)\n\n### One list\n\nHome lists **every** workspace.\n\n- A bullet\n  that wraps.\n\n---\n\nThanks.\n\n![relative](docs/x.png)\n\n<details><summary>Full changelog</summary>\n\n### Fixes\n\n- Hidden.\n\n</details>\n";
  const [note] = parseChangelog(text);
  assert.deepEqual(note!.items, ["A bullet that wraps."]);
  assert.deepEqual(note!.blocks, [
    { kind: "text", text: "Follow-up is a Paseo plugin that keeps track of workspaces.", runs: [{ text: "Follow-up is a " }, { text: "Paseo", url: "https://paseo.sh" }, { text: " plugin that keeps track of workspaces." }] },
    { kind: "image", text: "Home list", url: "https://example.com/h.png", aspect: 1.6, width: 1600 },
    { kind: "heading", text: "One list" },
    { kind: "text", text: "Home lists every workspace.", runs: [{ text: "Home lists " }, { text: "every", bold: true }, { text: " workspace." }] },
    { kind: "bullet", text: "A bullet that wraps." },
    { kind: "rule", text: "" },
    { kind: "text", text: "Thanks." },
  ], "a relative image path means nothing to the app and is dropped");
  assert.deepEqual(imageBlock("![a](https://x.test/i.png#16x9)"), { kind: "image", text: "a", url: "https://x.test/i.png", aspect: 16 / 9, width: 16 });
  assert.equal(imageBlock("text ![a](https://x.test/i.png)"), null, "only an image alone on its line");
  assert.equal(parseChangelog("## 1.0.1\n\n- Only bullets.\n")[0]!.blocks, undefined, "a bullets-only note stays items");
});

test("what's new: 1.x to 2.0.0-rc.0 shows 2.0's notes once; later rcs and 2.0.0 itself don't pop again", () => {
  const majors = parseChangelog("## 2.0.0 (2026-11-11)\n\n- Two.\n\n## 1.0.1 (2026-01-02)\n\n- Old.\n");
  const at = (installed: string, seen: string) => whatsNew({ installed, deviceSeen: seen, previous: null, onboarding: false, notes: majors });
  const first = at("2.0.0-rc.0", "1.4.0-beta.32");
  assert.ok(first.show && first.notes.map(n => n.version).join() === "2.0.0", "the rc carries 2.0.0's section, and only it");
  assert.ok(at("2.0.0-rc.0", "1.0.1").show, "from the last stable too");
  assert.deepEqual(at("2.0.0-rc.1", "2.0.0-rc.0"), { show: false, reason: "no-notes", record: "2.0.0-rc.1" });
  assert.deepEqual(at("2.0.0", "2.0.0-rc.1"), { show: false, reason: "no-notes", record: "2.0.0" }, "the final 2.0.0 doesn't pop again");
  assert.ok(at("2.0.0", "1.4.0-beta.32").show, "but someone skipping the rc still sees 2.0 once");
  assert.deepEqual(at("2.0.0-beta.1", "1.4.0-beta.32"), { show: false, reason: "prerelease", record: "2.0.0-beta.1" }, "a beta of 2.0 stays quiet");
  assert.equal(notesVersion("2.0.0-rc.3"), "2.0.0"); assert.equal(notesVersion("2.0.0-beta.1"), "2.0.0-beta.1"); assert.equal(notesVersion("2.1.0-rc.0"), "2.1.0");
  assert.equal(announcesUpdate("2.0.0-rc.0", "2.0.0"), true); assert.equal(announcesUpdate("1.4.0-beta.32", "2.0.0-rc.0"), false);
  assert.equal(recentUpdate({ version: "2.0.0-rc.0", previous: "1.4.0-beta.32", updatedAt: 1, notes: majors }, 2), true, "Home's Updated to 2.0.0-rc.0 · What's new line");
});

// 2026-11-26: 2.4.0's curated bullets lead with **bold**, and What's new showed them as plain text (plainInline dropped
// the markers); a bullets-only note showed the raw asterisks.
test("changelog: bold in a curated bullet or paragraph reaches What's new as bold runs, also across a wrapped line", () => {
  const [note] = parseChangelog("## 2.4.0 (2026-11-26)\n\nIntro with **one** lead.\n\n- **Dispatch starts new work** from a [link](https://x.test)\n  or a `sentence`, **twice**.\n- No bold here.\n");
  assert.deepEqual(note!.blocks, [
    { kind: "text", text: "Intro with one lead.", runs: [{ text: "Intro with " }, { text: "one", bold: true }, { text: " lead." }] },
    { kind: "bullet", text: "Dispatch starts new work from a link or a sentence, twice.",
      runs: [{ text: "Dispatch starts new work", bold: true }, { text: " from a " }, { text: "link", url: "https://x.test" }, { text: " or a sentence, " }, { text: "twice", bold: true }, { text: "." }] },
    { kind: "bullet", text: "No bold here." },
  ]);
  for (const b of note!.blocks!) if (b.kind !== "image" && b.runs) assert.equal(b.runs.map(r => r.text).join(""), b.text, "runs read as the plain text");
  assert.deepEqual(inlineRuns("- raw"), [{ text: "- raw" }]);
  assert.deepEqual(inlineRuns("**A** and `b`"), [{ text: "A", bold: true }, { text: " and b" }], "a bullets-only note's item, rendered without its markers");
  const shipped = parseChangelog(readFileSync("CHANGELOG.md", "utf8")).find(n => n.version === "2.4.0")!;
  assert.ok(shipped.blocks!.filter(b => b.kind === "bullet").every(b => b.kind !== "image" && b.runs?.[0]?.bold), "every 2.4.0 bullet opens bold");
  // 2026-11-26: 2.4.0 shipped the runs from the parser, but follow.release-notes' schema didn't list them, so zod
  // dropped them on the way to the app and What's new stayed plain. What the parser emits is what the app receives.
  assert.deepEqual(releaseNoteSchema.parse(shipped), shipped, "the RPC schema keeps every field the parser emits");
  // release-notes-show-their-bold: no markdown marker reaches the screen from any version's notes, whichever way it renders.
  const marker = /\*\*|`/;
  for (const n of parseChangelog(readFileSync("CHANGELOG.md", "utf8"))) {
    for (const b of n.blocks ?? []) {
      assert.doesNotMatch(b.text, marker, `${n.version}: ${b.text}`);
      if (b.kind !== "image") for (const r of b.runs ?? []) assert.doesNotMatch(r.text, marker, `${n.version}: ${r.text}`);
    }
    for (const item of n.items) for (const r of inlineRuns(item)) assert.doesNotMatch(r.text, marker, `${n.version}: ${item}`);
  }
});

// release-notes-show-their-bold (invariant 120): a link the notes are written with is a link on screen. 2026-12-08, the
// developer: "the 2.7.0 release notes say 'More in the full changelog', but where's the link?": the parser stripped
// every [label](url) to its label, and the runs had no field to carry the address, so no surface could draw a link.
test("changelog: a link in a curated paragraph or bullet reaches What's new as a link run, through the RPC schema", () => {
  const [note] = parseChangelog("## 9.1.0 (2026-03-04)\n\nRead the [guide](https://example.com/guide) first.\n\n- **Faster** lists, see [the numbers](https://example.com/n).\n- A [relative](docs/x.md) and a [script](javascript:void) stay text.\n- Plain.\n");
  assert.deepEqual(note!.blocks, [
    { kind: "text", text: "Read the guide first.", runs: [{ text: "Read the " }, { text: "guide", url: "https://example.com/guide" }, { text: " first." }] },
    { kind: "bullet", text: "Faster lists, see the numbers.", runs: [{ text: "Faster", bold: true }, { text: " lists, see " }, { text: "the numbers", url: "https://example.com/n" }, { text: "." }] },
    { kind: "bullet", text: "A relative and a script stay text." },
    { kind: "bullet", text: "Plain." },
  ]);
  assert.deepEqual(inlineRuns("**[bold link](https://example.com/b)** after"), [{ text: "bold link", bold: true, url: "https://example.com/b" }, { text: " after" }], "a bold link keeps both");
  assert.deepEqual(inlineRuns("an ![image](https://example.com/i.png) inline"), [{ text: "an image inline" }], "an inline image is never a link");
  assert.deepEqual(releaseNoteSchema.parse(note), note, "the schema carries a run's url, as it carries bold");
});

// every-version-links-its-full-changelog (invariant 313). 2026-12-08, the developer: "Maybe put that in every version
// mechanically, so the user could go the the full release notes if he wanted".
test("the notes feed: every version names the GitHub release that holds its full changelog, an rc's own while it runs or is offered", () => {
  const log = parseChangelog(FEED_LOG);
  assert.deepEqual(notesFeed(log, "2.4.2").map(n => [n.version, n.tag]), [["2.4.2", "2.4.2"], ["2.4.1", "2.4.1"], ["2.4.0", "2.4.0"], ["2.0.0", "2.0.0"]]);
  assert.deepEqual(notesFeed(log, "2.0.0-rc.1").map(n => [n.version, n.tag]), [["2.0.0", "2.0.0-rc.1"]], "an rc's section links the rc's release: X.Y.Z's isn't out yet");
  const pending = parseChangelog("## 2.5.0 (2026-11-27)\n\n- **New:** thing.\n");
  assert.deepEqual(notesFeed(log, "2.4.2", pending, "2.5.0-rc.2").map(n => n.tag), ["2.5.0-rc.2", "2.4.2", "2.4.1", "2.4.0", "2.0.0"], "an rc on offer links its own release");
  assert.deepEqual(notesFeed(log, "2.4.2", pending, "2.5.0").map(n => n.tag)[0], "2.5.0");
  assert.equal(versionReleaseUrl("https://github.com/example/app/releases", "2.4.1"), "https://github.com/example/app/releases/tag/v2.4.1");
  assert.equal(versionReleaseUrl("https://github.com/example/app/releases", "2.5.0-rc.2"), "https://github.com/example/app/releases/tag/v2.5.0-rc.2");
  assert.equal(versionReleaseUrl(null, "2.4.1"), null, "no release pages known: no link");
});

test("check:notes: a hand-written full changelog line is refused, since What's new links every version's itself", () => {
  for (const l of ["More in the [full changelog](https://github.com/example/app/releases/tag/v9.1.0).", "More in the full changelog.", "See the full changelog", "Details [here](https://github.com/example/app/releases/tag/v9.1.0-rc.0)."])
    assert.equal(handChangelogLink(l), true, l);
  for (const l of ["- **What's new is one scroll.** Each version's full changelog is one click away on GitHub.", "<details><summary>Full changelog since 9.0.0</summary>", "- See [the guide](https://example.com/guide)."])
    assert.equal(handChangelogLink(l), false, l);
  const shipped = readFileSync("CHANGELOG.md", "utf8");
  for (const n of parseChangelog(shipped)) for (const b of n.blocks ?? []) if (b.kind !== "image") assert.ok(!handChangelogLink(b.text), `${n.version}: ${b.text}`);
});

// notes-read-like-one-feed (invariant 120). 2026-11-26, the developer: "make the release notes more like paseo's own,
// so no need to open any section in it, just release number and changes and I can scroll em all".
const FEED_LOG = `# Release notes

## 2.4.2 (2026-11-26)

A shorter plugin page.

- **The plugin page is current:** it says what Follow-up is today.

<details><summary>Full changelog since 2.4.1</summary>

- A line that stays on GitHub.

</details>

## 2.4.1 (2026-11-25)

- **Two fixes.** One and two.

## 2.4.0 (2026-11-24)

- **Start new work:** in one step.

## 2.0.0 (2026-11-11)

Everything that needs you, in one place.

### One list

- Home is one list.
`;

test("the notes feed: every stable version's curated notes up to the installed one, newest first, the installed one marked", () => {
  const feed = notesFeed(parseChangelog(FEED_LOG), "2.4.2");
  assert.deepEqual(feed.map(n => n.version), ["2.4.2", "2.4.1", "2.4.0", "2.0.0"]);
  assert.deepEqual(feed.map(n => n.installed), [true, false, false, false], "one Installed pill, on the installed version");
  assert.deepEqual(feed.map(n => n.date), ["2026-11-26", "2026-11-25", "2026-11-24", "2026-11-11"], "each version keeps its date");
  // The full list is never part of the curated notes; it rides along as `full`, opened in place by "See all N changes".
  assert.ok(!JSON.stringify(feed.map(n => ({ items: n.items, blocks: n.blocks }))).includes("stays on GitHub"), "the full list stays out of the curated notes");
  assert.ok(feed.some(n => n.full?.some(e => e.text.includes("stays on GitHub"))), "the full list is the version's `full`");
  assert.equal(feed[0]!.blocks?.[0]?.text, "A shorter plugin page.", "the intro line is the version's first paragraph");
});

test("the notes feed: a version past the installed one shows only from the update's pending notes, above, unmarked", () => {
  const log = parseChangelog(FEED_LOG);
  const feed = notesFeed(log, "2.4.1");
  assert.deepEqual(feed.map(n => n.version), ["2.4.1", "2.4.0", "2.0.0"], "notes shipped ahead of the installed version stay out");
  assert.equal(feed[0]!.installed, true);
  const pending = parseChangelog("## 2.5.0 (2026-11-27)\n\n- **New:** thing.\n\n## 2.4.2 (2026-11-26)\n\n- **Dup.**");
  const ahead = notesFeed(log, "2.4.1", pending);
  assert.deepEqual(ahead.map(n => n.version), ["2.5.0", "2.4.2", "2.4.1", "2.4.0", "2.0.0"]);
  assert.deepEqual(ahead.map(n => n.installed), [false, false, true, false, false], "Installed sits on the running version, below what's out");
});

test("the notes feed: betas never appear (they ship no curated notes); a beta or an rc install marks only what it carries", () => {
  const log = parseChangelog(`${FEED_LOG}\n## 2.4.0-beta.3 (2026-11-23)\n\n- A beta's line.\n`);
  assert.deepEqual(notesFeed(log, "2.4.2").map(n => n.version), ["2.4.2", "2.4.1", "2.4.0", "2.0.0"], "no beta section, even if one is in the file");
  const onBeta = notesFeed(log, "2.5.0-beta.1");
  assert.deepEqual(onBeta.map(n => n.version), ["2.4.2", "2.4.1", "2.4.0", "2.0.0"], "a beta install still reads every stable before it");
  assert.ok(onBeta.every(n => !n.installed), "no stable section is the beta, so none says Installed");
  const rc = notesFeed(parseChangelog(FEED_LOG), "2.0.0-rc.1");
  assert.deepEqual(rc.map(n => [n.version, n.installed]), [["2.0.0", true]], "an rc carries its version's section");
});

test("the notes feed opens the release pages from the repository in package.json, or nowhere", () => {
  assert.equal(releasesUrl({ type: "git", url: "git+https://github.com/example/app.git" }), "https://github.com/example/app/releases");
  assert.equal(releasesUrl("https://github.com/example/app"), "https://github.com/example/app/releases");
  assert.equal(releasesUrl("git@github.com:example/app.git"), "https://github.com/example/app/releases");
  assert.equal(releasesUrl("github:example/app"), "https://github.com/example/app/releases");
  assert.equal(releasesUrl("example/app"), "https://github.com/example/app/releases");
  assert.equal(releasesUrl("https://gitlab.com/example/app.git"), null, "only GitHub has release pages we know the shape of");
  assert.equal(releasesUrl(undefined), null);
  const pkg = JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8")) as { repository: unknown };
  assert.match(releasesUrl(pkg.repository) ?? "", /^https:\/\/github\.com\/[\w.-]+\/paseo-follow-up\/releases$/, "this package's own release pages");
});

test("release notes: a minor may go by area (a few headed areas, every bullet under one); a patch keeps the short list (2026-12-14)", () => {
  const area = (name: string, n: number) => [`### ${name}`, ...Array.from({ length: n }, (_, i) => `- ${name} change ${i}.`)];
  const ok = ["Intro.", ...area("Pull requests", MINOR_MAX_SECTION_BULLETS), ...area("Fixes", 2)];
  assert.deepEqual(curatedProblems("1.1.0", ok), [], "areas within the caps pass");
  assert.match(curatedProblems("1.1.0", ["Intro.", "- Loose.", ...area("Fixes", 1)]).join(), /1 bullets before the first heading/);
  assert.match(curatedProblems("1.1.0", ["Intro.", ...area("Big", MINOR_MAX_SECTION_BULLETS + 1)]).join(), /area "Big" has 6 bullets/);
  assert.match(curatedProblems("1.1.0", ["Intro.", ...Array.from({ length: MINOR_MAX_SECTIONS + 1 }, (_, i) => area(`A${i}`, 1)).flat()]).join(), /at most 9 headed areas/);
  assert.match(curatedProblems("1.1.0", ["Intro.", "### Empty", ...area("Fixes", 1)]).join(), /area "Empty" has 0 bullets/);
  assert.match(curatedProblems("1.1.1", ok).join(), /a patch's notes are one intro line and at most 6 bullets/, "a patch never goes by area");
});
