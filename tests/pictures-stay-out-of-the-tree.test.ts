// A PR's pictures never enter the tree (pictures-stay-out-of-the-tree, docs/evidence.md): every checkout and worktree
// would carry them for good. They go to a ref of their own with `npm run evidence`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import test, { after } from "node:test";
// @ts-expect-error: a plain .mjs script, no types
import { PICTURES, get, linkOf, list, plan, repoOf, store } from "../scripts/evidence.mjs";

const root = new URL("../", import.meta.url);
const git = (cwd: string | URL, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 1 << 28 }).trim();

// Shown by the README, the plugin page, the release notes or the app itself.
const HOMES = ["docs/screenshots/", "assets/", "docs/slack-app-icon.png"];
const SCREENSHOTS_MAX_MB = 30;

const tracked = () => git(root, "ls-files", "-s", "-z").split("\0").filter(Boolean).map(l => { const [meta, file] = l.split("\t"); return { blob: meta.split(" ")[1], file }; });

test("a tracked picture lives only where the README, the plugin page or the app shows it", () => {
  const stray = tracked().map(t => t.file).filter(f => PICTURES.includes(extname(f).toLowerCase()) && !HOMES.some(h => f.startsWith(h)));
  assert.deepEqual(stray, [], "a PR's pictures go up with `npm run evidence -- <name> <files>` (docs/evidence.md), not into the tree");
  assert.deepEqual(tracked().map(t => t.file).filter(f => f.startsWith("docs/evidence/")), [], "docs/evidence/ is gone from the tree (docs/evidence.md)");
});

test("the pictures that stay in the tree stay small", () => {
  const shots = tracked().filter(t => t.file.startsWith("docs/screenshots/"));
  assert.ok(shots.length > 10, "read the index");
  const sizes = execFileSync("git", ["cat-file", "--batch-check=%(objectsize)"], { cwd: root, encoding: "utf8", input: shots.map(s => s.blob).join("\n") + "\n" }).trim().split("\n").map(Number);
  const mb = sizes.reduce((a, b) => a + b, 0) / 1e6;
  assert.ok(mb < SCREENSHOTS_MAX_MB, `docs/screenshots/ is ${mb.toFixed(1)} MB, the most is ${SCREENSHOTS_MAX_MB}: every checkout carries it, so remove shots nothing shows any more`);
});

const tmp = mkdtempSync(join(tmpdir(), "evidence-test-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const origin = join(tmp, "origin.git"), work = join(tmp, "work"), shots = join(tmp, "shots");
git(tmp, "init", "-q", "--bare", "-b", "main", origin);
git(tmp, "clone", "-q", origin, work);
git(work, "checkout", "-q", "-b", "main");
git(work, "-c", "user.name=Dana", "-c", "user.email=dana@example.com", "commit", "-q", "--allow-empty", "-m", "First\n\nCo-Authored-By: Sam <sam@example.com>");
git(work, "push", "-q", "origin", "main");
mkdirSync(join(shots, "phone"), { recursive: true });
writeFileSync(join(shots, "before.png"), "one"); writeFileSync(join(shots, "phone", "after.png"), "two"); writeFileSync(join(shots, "notes.log"), "left out");

test("a set gets a commit and a ref of its own, by the checkout's author, and the checkout stays as it was", () => {
  const before = git(work, "for-each-ref");
  const s = store({ name: "card-colors", paths: [shots], cwd: work, git: "git", now: new Date("2026-01-02T03:04:05Z") });
  assert.deepEqual(s.files, ["before.png", join("phone", "after.png")]);
  assert.equal(s.ref, `refs/evidence/2026-01-02-card-colors-${s.sha.slice(0, 8)}`);
  assert.deepEqual(list({ cwd: work, git: "git" }), [{ sha: s.sha, ref: s.ref }]);
  assert.equal(git(origin, "log", "-1", "--format=%an <%ae> %(trailers:key=Co-Authored-By,valueonly)", s.ref), "Dana <dana@example.com> Sam <sam@example.com>");
  assert.equal(git(origin, "rev-list", "--count", s.ref), "1", "no parent: a set never drags another along");
  assert.equal(git(work, "for-each-ref"), before);
  assert.equal(git(work, "status", "--porcelain"), "");

  const copy = join(tmp, "copy");
  git(tmp, "clone", "-q", `file://${origin}`, copy);
  assert.throws(() => execFileSync("git", ["cat-file", "-e", s.sha], { cwd: copy, stdio: "ignore" }), "a clone must not bring the pictures");
  const out = join(tmp, "out");
  assert.deepEqual(get({ what: s.ref, dir: out, cwd: copy, git: "git" }), ["before.png", "phone/after.png"]);
  assert.equal(readFileSync(join(out, "phone", "after.png"), "utf8"), "two");
  assert.ok(!existsSync(join(out, "notes.log")));
});

test("a set is refused when a file would be lost or doesn't belong", () => {
  const other = join(tmp, "other"); mkdirSync(other); writeFileSync(join(other, "before.png"), "three");
  assert.throws(() => plan([join(shots, "before.png"), join(other, "before.png")]), /Two files are called before\.png/);
  assert.throws(() => plan([join(shots, "notes.log")]), /only \.png/);
  const text = join(tmp, "notes.md"); writeFileSync(text, "Seen at Globex");
  const check = (words: string, file: string) => { if (/globex/i.test(words)) throw new Error(`${file}: a real name`); };
  assert.throws(() => store({ name: "card-colors", paths: [text], cwd: work, git: "git", check }), /notes\.md: a real name/, "checked before anything leaves the machine");
  assert.equal(list({ cwd: work, git: "git" }).length, 1, "nothing was stored");
  assert.throws(() => store({ name: "Card Colors", paths: [shots], cwd: work, git: "git" }), /The name/);
});

test("the links name the commit, and never carry a login", () => {
  for (const remote of ["https://github.com/example/app.git", "https://x-access-token:secret@github.com/example/app", "git@github.com:example/app.git"]) assert.equal(repoOf(remote), "example/app");
  assert.equal(repoOf("/srv/git/app.git"), null);
  assert.equal(linkOf("example/app", "a".repeat(40), "phone/after 1.png"), `https://raw.githubusercontent.com/example/app/${"a".repeat(40)}/phone/after%201.png`);
});
