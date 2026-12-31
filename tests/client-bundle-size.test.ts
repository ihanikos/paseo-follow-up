// The client Paseo compiles from the shipped entry stays inside its byte budget, and its names are short (P2: the
// shipped entry is identifier-minified and reads each external once, scripts/build-client.mjs). Measured on what the
// phone actually evaluates: the shipped entry compiled the way Paseo compiles a plugin's client (compiler-build.js:
// a cjs bundle, then a whitespace and syntax minify with identifiers kept).
//
// A PR is judged on its own growth against its base, built on the same runner. The whole client answers to one budget per
// release (scripts/client-budget.json), on a merge train, on a push and at publish (scripts/client-size.mjs, the rule
// `a-pr-pays-only-for-its-own-bytes` in invariant 1031).
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild";
// @ts-expect-error: a plain .mjs build script, no types
import { buildClientEntry, bundleClient, CLIENT_EXTERNALS, keepShortNames, stripTranslatorNotes, textKeyIds, shortenTextKeys } from "../scripts/build-client.mjs";
import { paseoCompile, sizeOf, growthBase, baseSizeAt, assertNotMissingGenerated, addedReasons, judgeClientSize, parseReason, parseCap, capAt, trainMembers, trainGrowth, trainAllowed, judgeMaybeTrain, judgePlannedTrain, GROWTH_ALLOWANCE, CAP_FILE } from "../scripts/client-size.mjs";
import * as babel from "@babel/core";
import { english, englishText, flatKeys, textNotes } from "../shared/i18n";
import { readFileSync, readdirSync } from "node:fs";
import { tempDir } from "./support/store-temp-dir";

const root = fileURLToPath(new URL("..", import.meta.url));
const shipped: string = await buildClientEntry();
/** The release's budget, raw and gzip bytes. Its number is the captain's, changed in a merge train alone. */
const BUDGET = parseCap(readFileSync(join(root, CAP_FILE), "utf8"))!;

// A merge train over the allowance builds each member alone on its base (about 8 s each), hence the longer timeout.
test("the compiled client fits its budget: a PR its own growth, a merge train and main the release's", { timeout: 1_200_000 }, async () => {
  const head = sizeOf(await paseoCompile(shipped, root, CLIENT_EXTERNALS));
  const found = growthBase({ root });
  if (found?.error) assert.fail(`client size: ${found.error}`);
  const at = found?.base ? await baseSizeAt(root, found.base) : null;
  const base = at?.size ?? null;
  const reasons = base ? addedReasons(root, found!.base!) : [];
  // Over the allowance as one sum: a merge train from this repo's train/ branch is judged per member (2026-12-21).
  const verdict = await judgeMaybeTrain({ root, found, head, base, baseBroken: at?.broken ?? null, cap: BUDGET, baseCap: base ? capAt(root, found!.base!) : null, reasons });
  const note = verdict.note;
  console.log([found ? `Base: ${found.from}, ${found.base}.` : "No base (not a PR): the release's budget.", ...note, ...verdict.lines].join("\n"));
  assert.ok(verdict.ok, [...note, ...verdict.lines].join("\n"));
});

test("two PRs that each fit their own growth pass in either order, and main answers to the release's budget", () => {
  // Invented sizes; each PR adds 3,000 / 1,000, inside the allowance, and is judged against its own base on the merge ref.
  const main = { raw: 1_000_000, gzip: 300_000 }, grow = (s: typeof main) => ({ raw: s.raw + 3_000, gzip: s.gzip + 1_000 });
  const cap = { raw: 1_050_000, gzip: 320_000 }, first = grow(main), second = grow(first);
  assert.equal(judgeClientSize({ head: first, base: main, cap, baseCap: cap }).ok, true);
  assert.equal(judgeClientSize({ head: second, base: first, cap, baseCap: cap }).ok, true);
  assert.equal(judgeClientSize({ head: second, cap }).ok, true);
  const over = judgeClientSize({ head: second, cap: main });
  assert.equal(over.ok, false);
  assert.match(over.lines[0]!, /the captain raises scripts\/client-budget\.json in a merge train/);
});

test("growth past the allowance fails unless the PR adds its own reason file", () => {
  const base = { raw: 1_000_000, gzip: 300_000 };
  const head = { raw: base.raw + GROWTH_ALLOWANCE.raw + 5_000, gzip: base.gzip + 700 };
  const cap = { raw: 2_000_000, gzip: 600_000 };
  const bare = judgeClientSize({ head, base, cap });
  assert.equal(bare.ok, false);
  assert.match(bare.lines.join("\n"), /tests\/client-growth\/<this-change>\.md with "raw: 5000", "gzip: 0"/);
  const reason = { name: "tests/client-growth/acme-chart.md", ...parseReason("acme-chart.md", "raw: 5_000\ngzip: 0\n\nThe chart block draws its own axis labels, a new module.") };
  assert.equal(judgeClientSize({ head, base, cap, reasons: [reason] }).ok, true);
  assert.match(parseReason("x.md", "raw: 10\n").error!, /gzip/);
  assert.match(parseReason("x.md", "raw: 10\ngzip: 2\nbig").error!, /why/);
  assert.equal(judgeClientSize({ head, base, cap, reasons: [{ name: "x.md", ...parseReason("x.md", "raw: 1") }] }).ok, false);
});

test("a PR inside its own growth passes when the whole client is over the budget: the train answers for that (2026-12-29)", () => {
  // Invented sizes: growth inside the allowance, main + the PR past the gzip budget. Before, that failed every open PR
  // once main stood at its limit, and each raised the shared number.
  const cap = { raw: 2_000_000, gzip: 600_000 };
  const base = { raw: 1_990_000, gzip: 599_500 }, head = { raw: 1_992_000, gzip: 600_400 };
  const v = judgeClientSize({ head, base, cap, baseCap: cap });
  assert.equal(v.ok, true, v.lines.join("\n"));
  assert.match(v.lines.join("\n"), /Note, not a failure: with this PR the client is 1992000 raw \/ 600400 gzip/);
  assert.equal(judgeClientSize({ head: { raw: 1_991_000, gzip: 599_900 }, base, cap, baseCap: cap }).lines.length, 1, "under the budget nothing is said");
  // The same tree as a train (2026-12-20: one passed on growth alone and main went over): it fails, and says what to do.
  const train = judgeClientSize({ head, base, cap, baseCap: cap, total: true });
  assert.equal(train.ok, false); assert.equal(train.overGrowth, false);
  assert.match(train.lines.join("\n"), /over \(gzip\)\. Leave a member out, or the captain raises/);
  // Its own growth still fails a PR, whatever room the budget has.
  assert.equal(judgeClientSize({ head: { raw: base.raw, gzip: base.gzip + GROWTH_ALLOWANCE.gzip + 1 }, base, cap: { raw: 9_000_000, gzip: 9_000_000 } }).ok, false);
});

test("only a merge train changes the release's budget", () => {
  const baseCap = { raw: 2_000_000, gzip: 600_000 }, cap = { raw: 2_000_000, gzip: 620_000 };
  const base = { raw: 1_990_000, gzip: 599_900 }, head = { raw: 1_990_100, gzip: 600_100 };
  for (const to of [cap, { raw: 1_999_000, gzip: 600_000 }]) {
    const v = judgeClientSize({ head, base, cap: to, baseCap });
    assert.equal(v.ok, false);
    assert.match(v.lines.join("\n"), /only the captain does, in a merge train/);
  }
  const train = judgeClientSize({ head, base, cap, baseCap, total: true });
  assert.equal(train.ok, true, train.lines.join("\n"));
  assert.match(train.lines.join("\n"), /changes the budget from 2000000 \/ 600000 to 2000000 \/ 620000/);
  assert.equal(judgeClientSize({ head, base, cap: { raw: 2_000_000, gzip: 600_050 }, baseCap, total: true }).ok, false, "raised, and still under the merged tree");
  assert.equal(judgeClientSize({ head, base, cap }).ok, true, "a base from before the file has no budget to compare with");
});

test("a merge train passes when each member fits its own growth, though the sum is over one PR's (2026-12-21)", () => {
  // Invented sizes. Two members each grow 3,000 / 1,000, inside GROWTH_ALLOWANCE; together 6,000 / 2,000 is over it.
  // Before: the train was judged as one PR and failed, so trains added a train-*.md file to pass.
  const cap = { raw: 2_000_000, gzip: 600_000 };
  const base = { raw: 1_000_000, gzip: 300_000 }, head = { raw: base.raw + 6_000, gzip: base.gzip + 2_000 };
  const step = { raw: 3_000, gzip: 1_000 };
  assert.equal(judgeClientSize({ head, base, cap, baseCap: cap }).ok, false, "as one PR the sum is over");
  const train = [{ name: "#41", growth: step, reasons: [] }, { name: "#42", growth: step, reasons: [] }];
  const v = judgeClientSize({ head, base, cap, baseCap: cap, train });
  assert.equal(v.ok, true, v.lines.join("\n"));
  assert.match(v.lines.join("\n"), /A merge train of 2 PRs/);
  assert.match(v.lines.join("\n"), /Member #42 \+3,000 raw \/ \+1,000 gzip, allowed 4096 \/ 1280: within/);
});

test("a merge train with one member over its own allowance fails, unless that member added its reason file", () => {
  const cap = { raw: 2_000_000, gzip: 600_000 };
  const base = { raw: 1_000_000, gzip: 300_000 };
  const small = { raw: 1_200, gzip: 350 }, big = { raw: GROWTH_ALLOWANCE.raw + 2_500, gzip: 85 };
  const head = { raw: base.raw + small.raw + big.raw, gzip: base.gzip + small.gzip + big.gzip };
  const v = judgeClientSize({ head, base, cap, baseCap: cap, train: [{ name: "#51", growth: small, reasons: [] }, { name: "#52", growth: big, reasons: [] }] });
  assert.equal(v.ok, false, "a train never pools its members' allowances");
  assert.match(v.lines.join("\n"), /Member #52 .*: over\./);
  assert.match(v.lines.join("\n"), /<its-change>\.md with "raw: 2500", "gzip: 0" .* lands in #52 itself/);
  // The train's own reason file covers only the train's own commits, never a member.
  const own = { name: "tests/client-growth/train-acme.md", ...parseReason("train-acme.md", "raw: 9000\ngzip: 0\n\nA made-up train file that tries to cover a member.") };
  assert.equal(judgeClientSize({ head, base, cap, baseCap: cap, reasons: [own], train: [{ name: "#51", growth: small, reasons: [] }, { name: "#52", growth: big, reasons: [] }] }).ok, false);
  const its = { name: "tests/client-growth/acme-widget.md", ...parseReason("acme-widget.md", "raw: 2500\ngzip: 0\n\nThe made-up widget brings its own small parser.") };
  assert.equal(judgeClientSize({ head, base, cap, baseCap: cap, train: [{ name: "#51", growth: small, reasons: [] }, { name: "#52", growth: big, reasons: [its] }] }).ok, true);
  // Growth outside the members (the train's own commits) answers to one allowance too.
  const extra = { raw: base.raw + 2_400 + GROWTH_ALLOWANCE.raw + 10, gzip: base.gzip + 700 };
  const rest = judgeClientSize({ head: extra, base, cap, baseCap: cap, train: [{ name: "#51", growth: small, reasons: [] }, { name: "#53", growth: small, reasons: [] }] });
  assert.equal(rest.ok, false);
  assert.match(rest.lines.join("\n"), /The train's own commits and overlap between members \+4,106 raw .*: over/);
});

test("a merge train whose members each fit still fails when the merged tree is over the budget", () => {
  const cap = { raw: 2_000_000, gzip: 600_000 };
  const base = { raw: 1_995_000, gzip: 598_500 }, step = { raw: 3_000, gzip: 1_000 };
  const head = { raw: base.raw + 6_000, gzip: base.gzip + 2_000 };
  const v = judgeClientSize({ head, base, cap, baseCap: cap, total: true, train: [{ name: "#61", growth: step, reasons: [] }, { name: "#62", growth: step, reasons: [] }] });
  assert.equal(v.ok, false, "per-member growth never lifts the budget");
  assert.equal(v.overGrowth, false);
  assert.match(v.lines.join("\n"), /2001000 raw \/ 600500 gzip bytes of the release's 2000000 \/ 600000: over \(raw, gzip\)/);
});

/**
 * A made-up repo for the git-level train tests: each file under parts/ holds its own `raw gzip` bytes, and a third word
 * names a part it costs those bytes with (nothing without it). A tree's client is main's 1,000 / 30 plus its parts.
 */
async function fakeRepo(t: import("node:test").TestContext) {
  const { execFileSync } = await import("node:child_process");
  const dir = await tempDir(t, "follow-up-train-");
  const g = (...a: string[]) => execFileSync("git", a, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_AUTHOR_NAME: "a", GIT_AUTHOR_EMAIL: "a@example.com", GIT_COMMITTER_NAME: "a", GIT_COMMITTER_EMAIL: "a@example.com" } }).trim();
  const commit = async (msg: string, files: Record<string, string>) => {
    for (const [f, text] of Object.entries(files)) { await mkdir(join(dir, f, ".."), { recursive: true }); await writeFile(join(dir, f), text); }
    g("add", "-A"); g("commit", "-qm", msg);
  };
  const branch = async (name: string, from: string, files: Record<string, string>) => { g("checkout", "-q", "-B", name, from); await commit(name, files); };
  const train = (order: number[], subject = (n: number) => `Merge pull request #${n} from acme/part-${n}`) => {
    g("checkout", "-q", "-B", "train/acme", "main");
    for (const n of order) g("merge", "-q", "--no-ff", `part-${n}`, "-m", subject(n));
    return g("rev-parse", "HEAD");
  };
  const size = (c: string) => {
    const names = g("ls-tree", "-r", "--name-only", c).split("\n").filter(f => f.startsWith("parts/"));
    const out = { raw: 1_000, gzip: 30 };
    for (const f of names) for (const line of g("show", `${c}:${f}`).split("\n")) {
      const [raw, gzip, needs] = line.split(" ");
      if (needs && !names.includes(`parts/${needs}`)) continue;
      out.raw += Number(raw); out.gzip += Number(gzip);
    }
    return out;
  };
  g("init", "-q", "-b", "main"); await commit("main", { "README.md": "made up" });
  const base = g("rev-parse", "HEAD");
  const judge = (tip: string, more: Partial<Parameters<typeof judgeMaybeTrain>[0]> = {}) => judgeMaybeTrain({ root: dir, env: { CLIENT_SIZE_BASE: "main" }, found: { base, tip },
    head: size(tip), base: size(base), cap: { raw: 99_999, gzip: 99_999 }, reasons: addedReasons(dir, base, tip), sizeAt: async c => ({ size: size(c) }), ...more });
  return { dir, g, commit, branch, train, size, base, judge };
}

test("a train's verdict is the same in any merge order (2026-12-21, train 2.10-w10)", async t => {
  // Invented sizes, W10's shape: #91 alone 2,900 / 1,200, #92 alone 400 / 190, and 420 / 230 more only together. Measured
  // step by step, #91 merged second paid for both and was over the gzip allowance; merged first it passed.
  const r = await fakeRepo(t);
  await r.branch("part-91", "main", { "parts/a": "2900 1200" });
  await r.branch("part-92", "main", { "parts/b": "400 190\n420 230 a" });
  const one = r.train([91, 92]), other = r.train([92, 91]);
  assert.equal(r.g("rev-parse", `${one}^{tree}`), r.g("rev-parse", `${other}^{tree}`), "one final tree");
  const [first, second] = [await r.judge(one), await r.judge(other)];
  assert.equal(first.ok, true, first.lines.join("\n"));
  assert.deepEqual(second, first, "the same verdict and the same words");
  assert.match(first.lines.join("\n"), /Member #91 \+2,900 raw \/ \+1,200 gzip/);
  assert.match(first.lines.join("\n"), /The train's own commits and overlap between members \+420 raw \/ \+230 gzip, allowed 4096 \/ 1280: within/);
  // And a member over its own allowance fails in both orders, whatever the other leaves unused.
  await r.branch("part-92", "main", { "parts/b": `${GROWTH_ALLOWANCE.raw + 10} 60` });
  for (const order of [[91, 92], [92, 91]]) {
    const v = await r.judge(r.train(order));
    assert.equal(v.ok, false);
    assert.match(v.lines.join("\n"), /Member #92 .*: over\./);
  }
});

test("stacked members are judged together, with one allowance each, in any merge order", async t => {
  // #94 is stacked on #93, which then got one more commit, so both are merges in either order. #95 stands alone.
  const r = await fakeRepo(t);
  await r.branch("part-93", "main", { "parts/c": "3000 1200" });
  await r.branch("part-94", "part-93", { "parts/d": "2000 60" });
  r.g("checkout", "-q", "part-93"); await r.commit("one more", { "parts/c2": "10 1" });
  await r.branch("part-95", "main", { "parts/e": "3300 70" });
  const [first, ...rest] = await Promise.all([[93, 94, 95], [94, 93, 95], [95, 94, 93]].map(order => r.train(order)).map(tip => r.judge(tip)));
  assert.equal(first!.ok, true, first!.lines.join("\n"));
  for (const v of rest) assert.deepEqual(v, first);
  assert.match(first!.lines.join("\n"), /A merge train of 3 PRs/);
  assert.match(first!.lines.join("\n"), /Stacked members #93 \+ #94, judged together: \+5,010 raw \/ \+1,261 gzip, allowed 8192 \/ 2560: within/);
  assert.match(first!.lines.join("\n"), /Member #95 \+3,300 raw/);
  // A stack over its members' allowances together fails, though #95 leaves most of its own unused.
  await r.branch("part-94", "part-93", { "parts/d": "5500 60" });
  for (const order of [[93, 94, 95], [95, 93, 94]]) {
    const v = await r.judge(r.train(order));
    assert.equal(v.ok, false);
    assert.match(v.lines.join("\n"), /Stacked members #93 \+ #94, judged together: .*: over\./);
  }
});

test("a member with no size of its own is named and judged with the train's own commits", async t => {
  // #97 conflicts with main, so only the train, which resolved it, holds its bytes.
  const r = await fakeRepo(t);
  await r.branch("part-96", "main", { "parts/f": "3000 60" });
  await r.branch("part-97", "main", { "README.md": "theirs", "parts/g": "4500 70" });
  r.g("checkout", "-q", "main"); await r.commit("main moves", { "README.md": "ours" });
  const base = r.g("rev-parse", "HEAD");
  const tips = [[96, 97], [97, 96]].map(order => {
    r.g("checkout", "-q", "-B", "train/acme", "main");
    for (const n of order) r.g("merge", "-q", "--no-ff", "-X", "ours", `part-${n}`, "-m", `Merge #${n} into the train`);
    return r.g("rev-parse", "HEAD");
  });
  const [first, second] = await Promise.all(tips.map(tip => r.judge(tip, { found: { base, tip } })));
  assert.equal(first!.ok, true, first!.lines.join("\n"));
  assert.deepEqual(second, first);
  assert.match(first!.lines.join("\n"), /Member #97 has no size of its own \(conflicts when merged alone\)/);
  assert.match(first!.lines.join("\n"), /#97 and the train's own commits, judged together: \+4,500 raw \/ \+70 gzip, allowed 8192 \/ 2560: within/);
  // A member that doesn't build without the others is named the same way.
  const split = await trainGrowth(r.dir, base, r.size(base), trainMembers(r.dir, base, tips[0]!)!, async () => ({ broken: "made-up error" }));
  assert.deepEqual(split.unsized.map(m => m.name), ["#96", "#97"]);
  assert.match(split.unsized[0]!.why, /does not build alone: made-up error/);
});

test("trainMembers reads a train's member merges from git, and trainGrowth measures each member alone on the base", async t => {
  const r = await fakeRepo(t);
  await r.branch("part-71", "main", { "parts/a": "3000 1200", "tests/client-growth/acme-a.md": "raw: 10\ngzip: 0\n\nThe made-up feature A needs a few bytes more." });
  await r.branch("part-72", "main", { "parts/b": "3000 1200" });
  r.train([72, 71]); await r.commit("fix: train cross-PR check", { "parts/fix": "100 10" });
  const tip = r.g("rev-parse", "HEAD"), members = trainMembers(r.dir, r.base, tip);
  assert.deepEqual(members, [{ name: "#71", head: r.g("rev-parse", "part-71") }, { name: "#72", head: r.g("rev-parse", "part-72") }]);
  const split = await trainGrowth(r.dir, r.base, r.size(r.base), members!, async c => ({ size: r.size(c) }));
  assert.deepEqual(split.unsized, []);
  assert.deepEqual(split.members.map(m => [m.name, m.growth, m.reasons.map(x => x.name)]), [
    ["#71", { raw: 3_000, gzip: 1_200 }, ["tests/client-growth/acme-a.md"]],
    ["#72", { raw: 3_000, gzip: 1_200 }, []],
  ]);
  const v = await r.judge(tip);
  assert.equal(v.ok, true, v.lines.join("\n"));
  assert.match(v.lines.join("\n"), /The train's own commits and overlap between members \+100 raw \/ \+10 gzip/);
  assert.equal(trainMembers(r.dir, r.base, r.g("rev-parse", "HEAD~2")), null, "one merged PR is not a train");
});

test("only a same-repo train/ branch is judged per member: a fork's made-up merges are one sum (2026-12-21 review)", async t => {
  // A branch that merges three branches under "Merge #N" subjects, each +3,000 / +1,200: inside one allowance each,
  // 9,000 / 3,600 together. Any branch can write those subjects, and each member gets a full allowance.
  const r = await fakeRepo(t);
  for (const n of [81, 82, 83]) await r.branch(`part-${n}`, "main", { [`parts/p${n}`]: "3000 1200" });
  const tip = r.train([81, 82, 83], n => `Merge #${n} into acme`);
  const judge = (env: Record<string, string>, event?: object) => r.judge(tip, { env, readEvent: () => event });
  const pr = (headRepo: string, ref: string) => ({ pull_request: { head: { ref, repo: { full_name: headRepo } }, base: { repo: { full_name: "acme/app" } } } });
  const run = { GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: "/made-up/event.json" };
  const fork = await judge(run, pr("someone/app", "train/acme"));
  assert.equal(fork.ok, false, "a fork's made-up merges never earn one allowance each");
  assert.match(fork.note.join("\n"), /Merges of 3 PRs, judged as one sum: the PR comes from a fork/);
  const plain = await judge(run, pr("acme/app", "fix/acme"));
  assert.equal(plain.ok, false, "a same-repo branch outside train/ is one sum");
  assert.match(plain.note.join("\n"), /fix\/acme is not a train\/ branch/);
  assert.equal((await judge(run, undefined)).ok, false, "no readable event: one sum");
  assert.equal((await judge({ GITHUB_EVENT_NAME: "push" })).ok, false);
  const train = await judge(run, pr("acme/app", "train/acme"));
  assert.equal(train.ok, true, train.lines.join("\n"));
  assert.match(train.lines.join("\n"), /A merge train of 3 PRs/);
  assert.equal((await judge({ CLIENT_SIZE_BASE: "main" })).ok, true, "a local CLIENT_SIZE_BASE run keeps the train path");
  assert.deepEqual(trainAllowed({ env: run, readEvent: () => { throw Object.assign(new Error("gone"), { code: "ENOENT" }); } }), { ok: false, why: "the event can't be read (ENOENT)" });
});

test("a train's own reason file never lifts the sum past the per-member gate (2026-12-21 review)", async t => {
  // The review's example: members grow 1,200 and GROWTH_ALLOWANCE + 2,500 raw, the train's own commit adds a file for
  // 9,000 raw. As one sum with every file it passes; before, that one-sum pass skipped the members and #52 went through
  // without its own reason file.
  const r = await fakeRepo(t), file = "tests/client-growth/train-acme.md";
  await r.branch("part-51", "main", { "parts/a": "1200 10" });
  await r.branch("part-52", "main", { "parts/b": `${GROWTH_ALLOWANCE.raw + 2_500} 10` });
  r.train([51, 52]); await r.commit("test: client growth file for train acme", { [file]: "raw: 9000\ngzip: 0\n\nA made-up train file that tries to cover a member." });
  const tip = r.g("rev-parse", "HEAD"), reasons = addedReasons(r.dir, r.base, tip);
  assert.deepEqual(reasons.map(x => x.name), [file]);
  assert.equal(judgeClientSize({ head: r.size(tip), base: r.size(r.base), cap: { raw: 99_999, gzip: 99_999 }, reasons }).ok, true, "as one sum, the train file covers it all");
  const v = await r.judge(tip);
  assert.equal(v.ok, false, "member #52 is over its own allowance and the train's file can't cover it");
  assert.match(v.lines.join("\n"), /Member #52 .*: over\./);
  // A local run (no head named) reads reason files from the working tree, so an uncommitted edit counts.
  await writeFile(join(r.dir, file), "raw: 9500\ngzip: 0\n\nThe same made-up train file, edited and not committed yet.");
  assert.equal(addedReasons(r.dir, r.base)[0]!.raw, 9_500);
  assert.equal(addedReasons(r.dir, r.base, tip)[0]!.raw, 9_000, "a named revision reads that commit's file");
});

test("the budget is judged on a same-repo train/ branch alone, with one PR in it or none", async t => {
  const r = await fakeRepo(t);
  await r.branch("part-31", "main", { "parts/a": "500 300" });
  const tip = r.train([31]), run = { GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: "/made-up/event.json" };
  const pr = (headRepo: string, ref: string) => ({ pull_request: { head: { ref, repo: { full_name: headRepo } }, base: { repo: { full_name: "acme/app" } } } });
  const cap = { raw: 99_999, gzip: 310 }, ok = async (more: Partial<Parameters<typeof judgeMaybeTrain>[0]>) => (await r.judge(tip, { cap, baseCap: cap, ...more })).ok;
  assert.equal(await ok({ env: run, readEvent: () => pr("acme/app", "train/acme") }), false);
  assert.equal(await ok({ env: run, readEvent: () => pr("acme/app", "fix/acme") }), true);
  assert.equal(await ok({ env: run, readEvent: () => pr("someone/app", "train/acme") }), true, "a fork answers for its own growth");
  assert.equal(await ok({ env: run, readEvent: () => pr("someone/app", "train/acme"), baseCap: { raw: 99_999, gzip: 305 } }), false, "and never changes the budget");
  // By hand the branch checked out says which it is, as its PR will.
  assert.equal(await ok({}), false, "on train/acme");
  r.g("checkout", "-q", "part-31");
  assert.equal(await ok({}), true);
  assert.equal(await ok({ env: {}, found: { base: r.base, tip, local: true } }), true);
});

test("a train is judged before it is built, from its PRs alone", async t => {
  const r = await fakeRepo(t), head = (n: number) => ({ name: `#${n}`, head: r.g("rev-parse", `part-${n}`) });
  await r.branch("part-21", "main", { "parts/a": "2000 700" });
  await r.branch("part-22", "main", { "parts/b": "700 500\n300 60 a" });
  await r.branch("part-23", "main", { "parts/a": "1700 200" });
  await r.branch("part-24", "main", { "parts/d": "10 1300" });
  r.g("checkout", "-q", "main");
  const plan = (ns: number[], gzip: number) => judgePlannedTrain({ root: r.dir, base: r.base, members: ns.map(head), cap: { raw: 99_999, gzip }, sizeAt: async c => ({ size: r.size(c) }) });
  const fits = await plan([21, 22], 1_290);
  assert.equal(fits.ok, true, fits.lines.join("\n"));
  assert.match(fits.lines.join("\n"), /The whole client: 4000 raw \/ 1290 gzip bytes of the release's 99999 \/ 1290: within/);
  assert.equal((await plan([21, 22], 1_289)).ok, false, "what they cost only together counts");
  const own = await plan([21, 24], 9_999);
  assert.equal(own.ok, false); assert.match(own.lines.join("\n"), /Member #24 .*: over\./);
  const clash = await plan([21, 23], 9_999);
  assert.deepEqual([clash.ok, clash.unknown], [false, true]); assert.match(clash.lines.join("\n"), /No verdict: these PRs conflict with each other or the base, so the total is their growths added up/);
  const clashOver = await plan([21, 23, 24], 9_999);
  assert.deepEqual([clashOver.ok, clashOver.unknown], [false, undefined], "one over its own growth is over, conflict or not");
  // Two PRs that add to the same test file conflict there on most trains (2026-12-29); the client is known all the same.
  await r.branch("part-25", "main", { "parts/a": "2000 700", "tests/one.test.ts": "first" });
  await r.branch("part-26", "main", { "parts/b": "700 500\n300 60 a", "tests/one.test.ts": "second", "tests/client-growth/b.md": "raw: 1\ngzip: 1\n\nThe second part draws one more list on the page." });
  r.g("checkout", "-q", "main");
  const inTests = await plan([25, 26], 1_290);
  assert.equal(inTests.ok, true, inTests.lines.join("\n"));
  assert.match(inTests.lines.join("\n"), /The whole client: 4000 raw \/ 1290 gzip bytes/);
  await r.branch("part-27", "main", { "tests/client-growth/b.md": "raw: 9\ngzip: 9\n\nAnother list on the page needs these bytes." });
  r.g("checkout", "-q", "main");
  assert.equal((await plan([26, 27], 9_999)).unknown, true, "a reason file they both wrote is not settled");
  assert.equal(r.g("status", "--porcelain") + r.g("branch", "--show-current"), "main", "no file and no branch changed");
});

test("check:client-cap exits 2, not 1, when the budget can't be read or the train isn't PR numbers", async t => {
  const { spawnSync } = await import("node:child_process");
  const { cp } = await import("node:fs/promises");
  const dir = await tempDir(t, "follow-up-cap-cli-");
  await mkdir(join(dir, "scripts"), { recursive: true });
  for (const f of ["check-client-cap.mjs", "client-size.mjs", "generated-files.mjs"]) await cp(join(root, "scripts", f), join(dir, "scripts", f));
  const cli = (...args: string[]) => spawnSync(process.execPath, [join(dir, "scripts", "check-client-cap.mjs"), ...args], { cwd: dir, encoding: "utf8" });
  const run = cli();
  assert.equal(run.status, 2, run.stderr);
  assert.match(run.stderr, /client cap: can't read scripts\/client-budget\.json/);
  await writeFile(join(dir, CAP_FILE), '{ "raw": 10, "gzip": 5 }');
  for (const args of [["--train"], ["--train", "fix/acme"], ["12"]]) { const bad = cli(...args); assert.equal(bad.status, 2); assert.match(bad.stderr, /usage: /); }
});

test("the budget is read from its own file, of this tree and of the base commit", async t => {
  assert.ok(BUDGET, `${CAP_FILE} holds raw and gzip bytes`);
  assert.deepEqual(parseCap('{ "release": "1.2", "raw": 1234, "gzip": 56 }'), { raw: 1234, gzip: 56 });
  for (const bad of ["no budget here", "{}", '{ "raw": 1234 }', '{ "raw": 1234, "gzip": "56" }']) assert.equal(parseCap(bad), null);
  const r = await fakeRepo(t);
  assert.equal(capAt(r.dir, "HEAD"), null, "a commit without the file has no budget to compare");
  await r.commit("budget", { [CAP_FILE]: '{ "raw": 1234, "gzip": 56 }' });
  assert.deepEqual(capAt(r.dir, "HEAD"), { raw: 1234, gzip: 56 });
});

test("the base is the merge ref's first parent on a PR, where a local branch left main, and none on a push", async t => {
  assert.equal(growthBase({ root, env: { GITHUB_EVENT_NAME: "push", GITHUB_ACTIONS: "true" } }), null);
  assert.equal(growthBase({ root, env: { CI: "true" } }), null);
  const r = await fakeRepo(t), at = () => growthBase({ root: r.dir, env: {} });
  await r.branch("part-11", "main", { "parts/a": "10 1" });
  assert.equal(at(), null, "no origin/main to compare with");
  r.g("update-ref", "refs/remotes/origin/main", r.base);
  assert.deepEqual([at()!.base, at()!.local], [r.base, true]);
  r.g("checkout", "-q", "--detach"); assert.equal(at(), null, "a gate's merge result, or the commit a release tags");
  r.g("checkout", "-q", "main"); assert.equal(at(), null);
});

test("the shipped entry reads each external once, into one namespace, and imports nothing by name", () => {
  const imports = [...shipped.matchAll(/^import\s+(.*?)\s+from\s+"([^"]+)";$/gm)];
  assert.ok(imports.length > 0, "the entry still imports the host's modules");
  for (const [line, what] of imports) assert.match(what!, /^\* as [\w$]+$/, `a named import survives (Paseo's compile would spell its module name at every use): ${line}`);
  const from = imports.map(m => m[2]);
  assert.equal(new Set(from).size, from.length, "one import per external");
});

// The compile keeps names, so a local whose name also stands at the top level is written `e2`, `e22`, ... instead of `e`.
test("no short name in the shipped entry stands both at the top level and in a scope inside (invariant 1568)", async () => {
  const clashes: string[] = [];
  babel.transformSync(shipped, { babelrc: false, configFile: false, sourceType: "module", code: false, compact: false, plugins: [{ visitor: { Program(path: any) {
    const inner = new Set<string>();
    path.traverse({
      Scope(at: any) { for (const name of Object.keys(at.scope.bindings)) inner.add(name); },
      FunctionExpression(fn: any) { const name = fn.node.id?.name, own = name && fn.scope.getOwnBinding(name); if (own && !own.referenced && !own.constantViolations.length) clashes.push(`function ${name}`); },
    });
    for (const name of Object.keys(path.scope.bindings)) if (inner.has(name)) clashes.push(name);
  } } }] });
  assert.deepEqual(clashes, [], "Paseo's compile renames these everywhere: scripts/build-client.mjs (keepShortNames) missed them");
});

test("Paseo's compile keeps a parameter's short name past the two clashes that lengthened it (invariant 1568)", async () => {
  const param = "export const add = (e) => e + 1;\n";
  const clash = {
    "a block at the top level": "if (globalThis.fern) { var e = setTimeout(() => {}, 1); e.unref(); }\n",
    "a function expression's name": "export const drawn = globalThis.moss(function e(t) { return t; });\n",
  };
  const compiledAs = async (code: string) => /(\w+)\s*=>\s*\1\s*\+\s*1/.exec(await paseoCompile(code, root, CLIENT_EXTERNALS))?.[1];
  assert.equal(await compiledAs(param), "e");
  for (const [what, code] of Object.entries(clash)) {
    assert.notEqual(await compiledAs(code + param), "e", `${what}: Paseo's compile no longer renames, so keepShortNames may go`);
    const kept = babel.transformSync(code + param, { babelrc: false, configFile: false, sourceType: "module", plugins: [keepShortNames] })!.code!;
    assert.equal(await compiledAs(kept), "e", what);
  }
});

test("a function expression that writes to its own name keeps it, and still refuses the write (invariant 1568)", async () => {
  const code = "export const run = function fern() { try { fern = 1; return 'written'; } catch (e) { return e.name; } };\n";
  const kept = babel.transformSync(code, { babelrc: false, configFile: false, sourceType: "module", plugins: [keepShortNames] })!.code!;
  for (const js of [code, kept]) assert.equal((await import(`data:text/javascript,${encodeURIComponent(js)}`)).run(), "TypeError");
});

test("the shipped entry's own names are minified", () => {
  // A long internal name in the bundle means minifyIdentifiers was dropped. Exported names, the host's (`_e2.useMemo`)
  // and object keys stay; a top-level function of ours never does.
  assert.doesNotMatch(shipped, /\bfunction (buildHome|createPaseoWorkspaces|reportDrop)\b/);
});

/** The client as the phone evaluates it, for the translator-note tests (invariant 1027). */
const compiled: string = await paseoCompile(shipped, root, CLIENT_EXTERNALS);
/** The compiled client with its string escapes read back, so text is compared as the phone sees it. */
const unescaped = compiled.replace(/\\u\{([0-9a-f]+)\}|\\u([0-9a-f]{4})|\\x([0-9a-f]{2})|\\(.)/gi, (_, cp, u, x, ch) =>
  cp || u || x ? String.fromCodePoint(parseInt(cp || u || x, 16)) : ({ n: "\n", t: "\t", r: "\r" } as Record<string, string>)[ch] ?? ch);

test("translator notes never ship: no note reaches the compiled client, every English string it asks for does (invariant 1027)", { timeout: 120_000 }, async () => {
  const notes = Object.entries(textNotes());
  assert.ok(notes.length > 1000, "the tables still carry their notes in source, for npm run i18n:export");
  const shipped = notes.filter(([, note]) => unescaped.includes(note)).map(([key]) => key);
  assert.deepEqual(shipped, [], "notes in the compiled client: strip them in scripts/build-client.mjs (stripTranslatorNotes)");
  // The bundle before its keys were shortened names every key it can ask for: as a literal, or by a template's start.
  const bundle: string = await bundleClient(await textKeyIds(babel)), starts = [...bundle.matchAll(/`((?:[a-zA-Z]+\.)+[^`$]*)\$\{/g)].map(m => m[1]!);
  const names = (key: string) => [key, key.replace(/_(one|other)$/, "")].some(k => bundle.includes(`"${k}"`) || bundle.includes(`\`${k}\``)) || starts.some(s => key.startsWith(s));
  const asked = notes.map(([key]) => key).filter(names);
  assert.ok(asked.length > notes.length * 0.9 && asked.length < notes.length, `${asked.length} of ${notes.length} are asked for`);
  const missing = asked.filter(key => !unescaped.includes(key.split(".").reduce<any>((o, part) => o[part], englishText())));
  assert.deepEqual(missing, [], "English the client lost with its notes");
});

test("a definition only the worker uses never ships: every contract and schema in the client is read there, and all it calls are in it (invariant 1420)", () => {
  const uses = new Map<string, number>(); for (const [id] of shipped.matchAll(/(?<![\w$])[A-Za-z_$][\w$]*/g)) uses.set(id, (uses.get(id) ?? 0) + 1);
  // Their names in the bundle: defineRpc is read off Paseo's module, lazySchema is the function that counts what it built.
  const rpc = /([\w$]+) = [\w$]+\.defineRpc\b/.exec(shipped)?.[1], lazy = /function ([\w$]+)\([\w$]+\) \{(?:(?!\nfunction )[^])*?globalRegistry\.get\(/.exec(shipped)?.[1];
  assert.ok(rpc && lazy, "both are in the client");
  for (const [what, made] of [["contracts", rpc], ["schemas", lazy]] as const) {
    const names = [...shipped.matchAll(/([\w$]+) = (?:\/\*[^*]*\*\/ ?)?([\w$]+)\(/g)].filter(m => m[2] === made).map(m => m[1]!);
    assert.ok(names.length > 50, `${what} are found: ${names.length}`);
    assert.deepEqual(names.filter(n => uses.get(n) === 1), [], `${what} nothing in the client reads`);
  }
  const contracts = new Map([...readFileSync(join(root, "shared/contracts.ts"), "utf8").matchAll(/export const (\w+) = defineRpc\(\{\s*name: "([^"]+)"/g)].map(m => [m[1]!, m[2]!]));
  const client = readdirSync(join(root, "client")).filter(f => /\.tsx?$/.test(f)).map(f => readFileSync(join(root, "client", f), "utf8")).join("\n");
  const called = [...contracts].filter(([name]) => new RegExp(`\\((?:\\w+, )?${name}\\b`).test(client));
  assert.ok(called.length > 50, `calls are found: ${called.length} of ${contracts.size}`);
  assert.deepEqual(called.filter(([, name]) => !compiled.includes(`"${name}"`)).map(([name]) => name), [], "a contract the client calls is missing");
});

test("what nothing in the client reads leaves it, with what only it read; what does something as it is made stays (invariant 1420)", { timeout: 60_000 }, async () => {
  const contents = `
    const verbs = "acme-start acme-open".split(" "), stop = new Set(["acme-stop", ...verbs]), either = String.raw\`(?:\${verbs.join("|")})\`;
    const starts = new RegExp(either, "i"), labels = Object.freeze(Object.fromEntries(verbs.map(v => [v, "acme-label " + v])));
    const onlyForTheWorker = (text: string) => starts.test(text) && !stop.has(text) ? labels[text] : onlyForTheWorkerToo(text);
    function onlyForTheWorkerToo(text: string): string { return onlyForTheWorkerToo("acme-again " + text); }
    const made: string[] = [], register = (name: string) => { made.push(name); return name; };
    const first = register("acme-called"), second = ["acme-mapped"].map(name => register(name)), third = ["acme-pushed"].map(name => made.push(name)), fourth = ["acme-block"].map(name => { made.push(name); return name; }), fifth = ["acme-named"].map(register);
    const sixth = [undefined].map((v = register("acme-default")) => v), seventh = [{}].map(({ v = register("acme-taken-apart") }: { v?: string }) => v), eighth = { [register("acme-method")]() {} };
    const used = new Set("acme-kept acme-too".split(" "));
    globalThis.acmeRead = () => ({ made, kept: [...used] });`;
  const text: string = await buildClientEntry({ stdin: { contents, resolveDir: root, loader: "ts" } });
  for (const gone of ["acme-start", "acme-stop", "acme-label", "acme-again"]) assert.ok(!text.includes(gone), `${gone} is only the worker's`);
  await import(`data:text/javascript;base64,${Buffer.from(text).toString("base64")}`);
  const g = globalThis as unknown as { acmeRead?: () => unknown }; try { assert.deepEqual(g.acmeRead!(), { made: ["acme-called", "acme-mapped", "acme-pushed", "acme-block", "acme-named", "acme-default", "acme-taken-apart", "acme-method"], kept: ["acme-kept", "acme-too"] }); } finally { delete g.acmeRead; }
});

test("stripping a table's notes leaves its English unchanged and only cuts notes", { timeout: 60_000 }, async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const out = await build({ entryPoints: [`${root}shared/i18n.ts`], bundle: true, format: "esm", platform: "neutral", write: false,
    logLevel: "silent", external: CLIENT_EXTERNALS, plugins: [stripTranslatorNotes(babel)] });
  const stripped = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0]!.text).toString("base64")}`) as typeof import("../shared/i18n");
  assert.deepEqual(stripped.englishText(), englishText());
  const leaves = (at: unknown): unknown[] => at && typeof at === "object" && !Array.isArray(at) ? Object.values(at).flatMap(leaves) : [at];
  const left = Object.values(stripped.AREAS).flatMap(area => leaves(area()));
  assert.equal(left.length, Object.keys(textNotes()).length);
  assert.ok(left.every(leaf => typeof leaf === "string"), "every leaf is its English alone: its note is gone");
});

test("a text leaf that isn't two plain strings fails the client build instead of shipping its note", async t => {
  const dir = await tempDir(t, "follow-up-text-");
  await mkdir(join(dir, "shared", "text"), { recursive: true });
  const area = join(dir, "shared", "text", "acme.ts");
  await writeFile(area, `import { texts } from "./define";\nconst lead = "Shown on the made-up Acme screen";\nexport default texts(() => ({ acme: { title: ["Acme", lead + " as its title."] } }));\n`);
  const bundle = () => build({ entryPoints: [area], bundle: true, format: "esm", write: false, logLevel: "silent", external: ["./define"], plugins: [stripTranslatorNotes(babel)] });
  await assert.rejects(bundle(), /two plain string literals/);
  await writeFile(area, `import { texts } from "./define";\nexport default texts(() => ({ acme: { title: ["Acme", \`Shown on the made-up Acme screen as its title.\`] } }));\n`);
  assert.doesNotMatch((await bundle()).outputFiles[0]!.text, /made-up Acme screen/, "a plain template note is cut too");
  // A leaf held in a variable is type-valid, but no property walk sees it as a leaf: the table walk fails it.
  await writeFile(area, `import { texts } from "./define";\nconst title = ["Acme", "Shown on the made-up Acme screen as its title."] as const;\nexport default texts(() => ({ acme: { title } }));\n`);
  await assert.rejects(bundle(), /written in place/);
  await writeFile(area, `import { texts } from "./define";\nconst more = { title: ["Acme", "Shown on the made-up Acme screen as its title."] } as const;\nexport default texts(() => ({ acme: { ...more } }));\n`);
  await assert.rejects(bundle(), /plain `key: value` entries/);
  await writeFile(area, `export const acme = { title: ["Acme", "Shown on the made-up Acme screen as its title."] };\n`);
  await assert.rejects(bundle(), /exports default texts/);
});

/** Every leaf key, and each plural key's base (`x.count` for `x.count_one`), as source spells them. */
const PLURAL = /_(zero|one|two|few|many|other)$/;
const leafKeys = flatKeys(englishText());
const pluralBases = [...new Set(leafKeys.filter(k => PLURAL.test(k)).map(k => k.replace(PLURAL, "")))];

test("no full text key reaches the compiled client: call sites and tables carry short ids (invariant 1092)", () => {
  assert.ok(leafKeys.length === Object.keys(textNotes()).length && pluralBases.length > 10, "the source still has its full keys");
  const left = [...leafKeys, ...pluralBases].filter(key => [`"${key}"`, `'${key}'`, `\`${key}\``].some(q => compiled.includes(q)));
  assert.deepEqual(left, [], "full keys in the compiled client: scripts/build-client.mjs (shortenTextKeys) missed them");
});

test("every key, plural forms too, reads the same English through the packed client's short ids (invariant 1092)", { timeout: 120_000 }, async () => {
  // One generated module that reads every key the way client code does (a literal at the call site), built by the
  // same pipeline as the shipped entry, so the table rewrite and the call-site rewrite must agree on every id.
  const calls = [...leafKeys.map(k => `english(${JSON.stringify(k)})`),
    ...pluralBases.flatMap(k => [1, 2].map(n => `english(${JSON.stringify(k)}, { count: ${n} })`))];
  const contents = `import { english, englishText } from "./shared/i18n";\nexport const read = () => [${calls.join(",\n")}];\nexport const table = () => englishText();\n`;
  const text: string = await buildClientEntry({ stdin: { contents, resolveDir: root, loader: "ts" } });
  assert.doesNotMatch(text, /"(home|settings|needsYou)\.[\w.]+"/, "the generated module's literals were shortened");
  const mod = await import(`data:text/javascript;base64,${Buffer.from(text).toString("base64")}`) as { read: () => string[]; table: () => Record<string, unknown> };
  const want = [...leafKeys.map(k => english(k as never)), ...pluralBases.flatMap(k => [1, 2].map(n => english(k as never, { count: n })))];
  assert.deepEqual(mod.read(), want);
  assert.ok(Object.keys(mod.table()).every(id => /^[A-Za-z][A-Za-z0-9]*(_[a-z]+)?$/.test(id)), "the packed table is flat, keyed by short ids");
});

test("a text the bundle never asks for never ships: the tables hold the keys the client can ask for (invariant 1092)", async () => {
  const contents = `import { english, englishText } from "./shared/i18n";\nexport const read = (d: string) => [english("prs.session.undo"), english("prs.session.files", { count: 2 }), english(\`laterChoices.\${d}\` as "laterChoices.hour")];\nexport const table = () => englishText();\n`;
  const text: string = await buildClientEntry({ stdin: { contents, resolveDir: root, loader: "ts" } });
  const mod = await import(`data:text/javascript;base64,${Buffer.from(text).toString("base64")}`) as { read: (d: string) => string[]; table: () => Record<string, unknown> };
  assert.deepEqual(mod.read("tonight"), [english("prs.session.undo"), english("prs.session.files", { count: 2 }), english("laterChoices.tonight")]);
  const later = leafKeys.filter(k => /^laterChoices\.[^.]+$/.test(k)).length;
  assert.equal(Object.keys(mod.table()).length, 1 + 2 + later, "one text, both plural forms and every key the template can spell");
  assert.ok(!unescaped.includes(english("settings.toolPolicy.turnOn.from")), "said by the worker alone (shared/approvals.ts)");
  assert.doesNotMatch(compiled, /\$texts/);
});

test("a key built at run time resolves from the keys it can be, and one the build can't see fails it (invariant 1092)", async t => {
  const dir = await tempDir(t, "follow-up-keys-");
  await mkdir(join(dir, "shared", "text"), { recursive: true });
  await writeFile(join(dir, "shared", "text", "acme.ts"), `import { texts } from "./define";\nexport default texts(() => ({ acme: {
    title: ["Acme", "note"], tone: { calm: ["Calm", "note"], loud: ["Loud", "note"] },
    grid: { north: { left: ["North left", "note"] }, south: { right: ["South right", "note"] } },
    widgets_one: ["{{count}} widget", "note"], widgets_other: ["{{count}} widgets", "note"] } }));\n`);
  const ids: Map<string, string> = await textKeyIds(babel, join(dir, "shared", "text"));
  assert.deepEqual([...ids.keys()].sort(), ["acme.grid.north.left", "acme.grid.south.right", "acme.title", "acme.tone.calm", "acme.tone.loud", "acme.widgets", "acme.widgets_one", "acme.widgets_other"]);
  assert.equal(ids.get("acme.widgets_one"), `${ids.get("acme.widgets")}_one`, "a plural form is its base's id plus the suffix");
  const shorten = async (code: string) => (await babel.transformAsync(code, { babelrc: false, configFile: false, sourceType: "module", parserOpts: { allowReturnOutsideFunction: true }, plugins: [shortenTextKeys(ids)] }))!.code!;
  const run = async (code: string) => new Function(await shorten(code))() as unknown;
  assert.equal(await run(`return "acme.title";`), ids.get("acme.title"));
  assert.deepEqual(await run(`const of = d => \`acme.tone.\${d}\`; return [of("calm"), of("loud"), of("quiet"), of("constructor")];`),
    [ids.get("acme.tone.calm"), ids.get("acme.tone.loud"), "", ""], "a template resolves to the id of the key it spells, or to no key");
  assert.deepEqual(await run(`const of = (a, b) => \`acme.grid.\${a}.\${b}\`; return [of("north", "left"), of("south", "right"), of("north", "right")];`),
    [ids.get("acme.grid.north.left"), ids.get("acme.grid.south.right"), ""]);
  assert.equal(await run(`const n = "widgets"; return \`acme.\${n}\`;`), ids.get("acme.widgets"), "a plural base resolves");
  await assert.rejects(shorten(`const d = "calm"; export const k = "acme.tone." + d;`), /built from parts/);
  await assert.rejects(shorten(`const d = "calm"; export const k = \`acme.tones.\${d}\`;`), /no text key/);
  assert.match(await shorten(`export const file = "acme.json", other = \`follow-up.\${1}\`;`), /"acme\.json"/, "strings that aren't keys stay");
});

test("client code reads text by key, never through englishText()'s nesting, which the packed client flattens (invariant 1092)", () => {
  const files = (dir: string): string[] => readdirSync(join(root, dir), { withFileTypes: true }).flatMap(e =>
    e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []);
  const nested = [...files("client"), ...files("shared"), "index.client.tsx"].filter(f => f !== join("shared", "i18n.ts"))
    .filter(f => /englishText\(\)\s*(\?\.|\.|\[)/.test(readFileSync(join(root, f), "utf8").replace(/\/\/.*$/gm, "")));
  assert.deepEqual(nested, []);
});

test("a base that doesn't build: the head is judged by the release's budget alone, and a head failure still fails", () => {
  // Invented sizes. The base is main with a build the PR repairs, so there is no size to grow from.
  const cap = { raw: 1_000_000, gzip: 300_000 };
  const under = judgeClientSize({ head: { raw: 900_000, gzip: 280_000 }, base: null, baseBroken: "Build failed with 1 error", cap });
  assert.equal(under.ok, true);
  assert.match(under.lines[0]!, /base does not build; judged by the release's budget/);
  const over = judgeClientSize({ head: { raw: 1_000_001, gzip: 280_000 }, base: null, baseBroken: "Build failed with 1 error", cap });
  assert.equal(over.ok, false, "a broken base never hides a head over the cap");
  assert.match(over.lines.join("\n"), /base does not build/);
  // A base that builds keeps the growth rule: the same head, 10 KB over its base, fails the allowance though under the cap.
  const grew = judgeClientSize({ head: { raw: 900_000, gzip: 280_000 }, base: { raw: 890_000, gzip: 279_000 }, cap });
  assert.equal(grew.ok, false);
  assert.match(grew.lines[0]!, /grows the compiled client/);
});

test("baseSizeAt catches only the base's build: a commit git can't find still throws", async () => {
  await assert.rejects(baseSizeAt(root, "0".repeat(40)), "an unknown base commit fails the check instead of dropping it to the cap");
});

test("a base tree builds: its generated files are written there first, so growth is judged against a real size", { timeout: 300_000 }, async () => {
  // invariant 1073 keeps generated files out of git, so `git archive` of any base lacks them. 2026-12-19: every PR's
  // base read "does not build" (could not resolve ../shared/list-fingerprint) and growth silently fell back to the cap.
  const at = await baseSizeAt(root, "HEAD");
  assert.equal(at.broken, undefined, `this commit's own tree must build as a base: ${at.broken}`);
  assert.ok(at.size && at.size.raw > 0);
});

test("a base 'broken' only by a missing generated file fails loudly instead of falling back to the cap", () => {
  assert.throws(() => assertNotMissingGenerated('Could not resolve "../shared/list-fingerprint"'), /missing the generated shared\/list-fingerprint\.ts/);
  assert.doesNotThrow(() => assertNotMissingGenerated("Expected \";\" but found \"}\""), "a real client build error stays invariant 1068's cap judgment");
});

test("npm run check:client-cap judges this tree's client against the release's budget, as main's run does", { timeout: 240_000 }, async () => {
  // The release script runs it on the commit it will tag, before it tags (invariant 1031): its exit is main's verdict.
  const { spawnSync } = await import("node:child_process");
  const run = spawnSync(process.execPath, [join(root, "scripts", "check-client-cap.mjs")], { cwd: root, encoding: "utf8" });
  const verdict = judgeClientSize({ head: sizeOf(await paseoCompile(shipped, root, CLIENT_EXTERNALS)), cap: BUDGET });
  assert.equal(run.stdout.trim(), verdict.lines.join("\n"), run.stderr);
  assert.equal(run.status, verdict.ok ? 0 : 1);
});
