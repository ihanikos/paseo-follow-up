// The compiled client's byte budget (invariant 1031, tests/client-bundle-size.test.ts).
//
// A PR is judged on its own growth: the client it ships against the client its base ships, both built on the same
// runner. 2026-12-17: the check was one absolute cap every PR measured against a moving main, so #1006 and #1009 each
// failed by about 1 KB once other PRs merged, though neither grew much, and the cap was a file 10+ open PRs edited.
// The total is one budget for a whole release (CAP_FILE), the captain's: judged on a merge train, on a push (main,
// release/**) and at publish, never on a single PR (2026-12-29: 27 of 31 red size checks were PRs inside their own growth, red
// only because main stood at its limit, and 27 commits in a week did nothing but move that number).
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { pathToFileURL } from "node:url";
import { BUILT_FILES } from "./generated-files.mjs";

/** What a PR may grow the compiled client without a stated reason. */
export const GROWTH_ALLOWANCE = { raw: 4_096, gzip: 1_280 };
/** A PR that grows the client past GROWTH_ALLOWANCE adds one file here, its own, so no two PRs edit the same one. */
export const REASONS_DIR = "tests/client-growth";

/** Paseo's compile of a plugin client (compiler-build.js): a cjs bundle, then whitespace and syntax minify, names kept. */
export async function paseoCompile(code, root, externals) {
  const { build, transform } = await import("esbuild");
  const bundled = await build({
    stdin: { contents: code, loader: "js", resolveDir: root, sourcefile: "index.client.ts" }, absWorkingDir: root, bundle: true,
    format: "cjs", platform: "neutral", target: "es2020", mainFields: ["module", "main"], loader: { ".svg": "text" },
    supported: { "async-await": false }, external: externals, write: false, logLevel: "silent",
  });
  const min = await transform(bundled.outputFiles[0].text, { minifyWhitespace: true, minifySyntax: true, minifyIdentifiers: false, target: "es2020", supported: { "async-await": false } });
  return min.code;
}

export const sizeOf = code => ({ raw: Buffer.byteLength(code), gzip: gzipSync(code).length });

/** The compiled client of the tree at `root`, built with that tree's own scripts/build-client.mjs. */
export async function compiledClient(root) {
  const mod = await import(pathToFileURL(join(root, "scripts", "build-client.mjs")).href);
  return paseoCompile(await mod.buildClientEntry(), root, mod.CLIENT_EXTERNALS);
}

const git = (cwd, args, opts = {}) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts });

/** The branch checked out at `root`, or "" (a detached HEAD: a gate's merge result, a release's exact commit). */
const branchOf = root => { try { return git(root, ["branch", "--show-current"]).trim(); } catch { return ""; } };

/**
 * The commit a PR's client is compared with, or null (judge the release's budget instead). On a pull_request run the checkout is
 * the merge ref, whose first parent is the PR's base as it is now (main with every PR merged so far), so the delta is
 * this PR's change alone. CLIENT_SIZE_BASE names a base by hand. A local run on a branch compares with where it left
 * origin/main, so it says what the PR's own check will.
 */
export function growthBase({ env = process.env, root }) {
  if (env.CLIENT_SIZE_BASE) return { base: git(root, ["rev-parse", env.CLIENT_SIZE_BASE]).trim(), tip: git(root, ["rev-parse", "HEAD"]).trim(), from: `CLIENT_SIZE_BASE (${env.CLIENT_SIZE_BASE})` };
  if (env.GITHUB_EVENT_NAME !== "pull_request") {
    const branch = env.CI || env.GITHUB_ACTIONS ? "" : branchOf(root);
    if (!branch || /^(main$|release\/)/.test(branch)) return null;
    try { return { base: git(root, ["merge-base", "origin/main", "HEAD"]).trim(), tip: git(root, ["rev-parse", "HEAD"]).trim(), from: "where this branch left origin/main", local: true }; } catch { return null; }
  }
  const parents = git(root, ["rev-list", "--parents", "-n", "1", "HEAD"]).trim().split(" ").slice(1);
  if (parents.length < 2) return { base: null, from: "the merge ref's first parent", error: "the checkout is not the PR's merge ref (one parent)" };
  // `tip`: the PR's own head (the merge ref's second parent), whose history says whether the PR is a merge train.
  return { base: parents[0], tip: parents[1], from: "the PR's base (the merge ref's first parent)" };
}

/**
 * The PRs a merge train merged, by number, or null when `tip` is not a train. A train is a branch whose first-parent
 * history since `base` holds merges of two or more PRs ("Merge pull request #N from ..." or "Merge #N ..."). `head` is
 * the member's own head, the last one when the train merged it twice. Merges of main and the train's own commits are not
 * members: their growth is the train's own.
 */
export function trainMembers(root, base, tip) {
  const log = git(root, ["log", "--first-parent", "--format=%P%x09%s", `${base}..${tip}`]).split("\n").filter(Boolean);
  const heads = new Map();
  for (const line of log.reverse()) {
    const [parents, subject = ""] = line.split("\t");
    const head = parents.split(" ")[1], pr = /^Merge (?:pull request )?#(\d+)\b/.exec(subject)?.[1];
    if (pr && head) heads.set(Number(pr), head);
  }
  return heads.size >= 2 ? [...heads].sort(([a], [b]) => a - b).map(([pr, head]) => ({ name: `#${pr}`, head })) : null;
}

/**
 * Whether this run may judge the PR as a merge train, and why not. Only a PR from this repository (head repo == base
 * repo, read from the event at GITHUB_EVENT_PATH) whose head branch starts with `train/` may: any branch can carry
 * "Merge #N" subjects, and each member gets a full allowance, so a fork with five made-up merges would grow the client
 * five times over (review of the train rule, 2026-12-21). A local CLIENT_SIZE_BASE run may. Anything else: one sum.
 */
export function trainAllowed({ env = process.env, local = false, readEvent = path => JSON.parse(readFileSync(path, "utf8")) } = {}) {
  if (env.CLIENT_SIZE_BASE || local) return { ok: true };
  if (env.GITHUB_EVENT_NAME !== "pull_request" || !env.GITHUB_EVENT_PATH) return { ok: false, why: "not a pull_request run" };
  let pr;
  try { pr = readEvent(env.GITHUB_EVENT_PATH)?.pull_request; } catch (e) { return { ok: false, why: `the event can't be read (${e?.code ?? e?.message ?? e})` }; }
  const head = pr?.head?.repo?.full_name, baseRepo = pr?.base?.repo?.full_name, ref = pr?.head?.ref ?? "";
  if (!head || head !== baseRepo) return { ok: false, why: "the PR comes from a fork" };
  if (!ref.startsWith("train/")) return { ok: false, why: `its branch ${ref} is not a train/ branch` };
  return { ok: true };
}

/**
 * The verdict for a PR that may be a merge train: the one-sum verdict, judged again per member when it is over the
 * allowance and trainAllowed lets it. `sizeAt` is baseSizeAt's shape. Returns judgeClientSize's verdict, plus `note`.
 * Only a train answers for the release's budget and may change it: a `train/` branch of this repository, also with one PR
 * or none in it.
 */
export async function judgeMaybeTrain({ root, env = process.env, readEvent, found, head, base, baseBroken = null, cap, baseCap = null, reasons = [], sizeAt }) {
  const allowed = trainAllowed({ env, local: !!found?.local, ...(readEvent ? { readEvent } : {}) });
  const total = env.CLIENT_SIZE_BASE || found?.local ? branchOf(root).startsWith("train/") : allowed.ok;
  const verdict = judgeClientSize({ head, base, baseBroken, cap, baseCap, reasons, total });
  // The gate is the bare growth against the plain GROWTH_ALLOWANCE, before any reason file's credit: a file the train's
  // own commits added must never lift the sum under the allowance and wave a member through past its own (review).
  const grew = base && ["raw", "gzip"].some(k => head[k] - base[k] > GROWTH_ALLOWANCE[k]);
  if (!grew || !found?.tip || !found.base) return { ...verdict, note: [] };
  const members = trainMembers(root, found.base, found.tip);
  if (!members) return { ...verdict, note: [] };
  if (!allowed.ok) return { ...verdict, note: [`Merges of ${members.length} PRs, judged as one sum: ${allowed.why}.`] };
  const split = await trainGrowth(root, found.base, base, members, sizeAt);
  // The remainder keeps every reason file no sized member added: the train's own, and an unsized member's.
  const theirs = new Set(split.members.flatMap(m => m.reasons.map(r => r.name)));
  return { ...judgeClientSize({ head, base, cap, baseCap, reasons: reasons.filter(r => !theirs.has(r.name)), train: split.members, unsized: split.unsized, total }), note: [] };
}

/**
 * A train judged before it is built (`npm run check:client-cap -- --train <PR numbers>`): each PR's own growth on `base`,
 * and the tree of all of them against the budget. When they conflict, that tree is only known once the captain resolved them, so the
 * total is `base` and their growths added up, the lines say so, and `unknown` is set unless something is over anyway.
 */
export async function judgePlannedTrain({ root, base, members, cap, sizeAt = commit => baseSizeAt(root, commit) }) {
  const at = await sizeAt(base);
  if (at.broken) return { ok: false, lines: [`The base does not build (${at.broken}).`] };
  const split = await trainGrowth(root, base, at.size, members, sizeAt);
  const all = mergedOnto(root, base, members.map(m => m.head)), whole = all ? await sizeAt(all) : null, why = all ? whole.broken && `don't build together: ${whole.broken}` : "conflict with each other or the base";
  const sum = split.members.reduce((s, m) => ({ raw: s.raw + m.growth.raw, gzip: s.gzip + m.growth.gzip }), at.size);
  const verdict = judgeClientSize({ head: why ? sum : whole.size, base: at.size, cap, train: split.members, unsized: split.unsized, total: true });
  return { ...verdict, ...(why ? { ok: false, ...(verdict.ok ? { unknown: true } : {}) } : {}), lines: [...verdict.lines, ...(why ? [`No verdict: these PRs ${why}, so the total is their growths added up${split.unsized.length ? `, without ${split.unsized.map(m => m.name).join(", ")}` : ""}.`] : [])] };
}

/** Files no client build reads (inBaseTree leaves tests, docs and video out). */
const NOT_CLIENT = /^(tests|docs|video|invariants|changes)\//;

/**
 * A commit of `heads` merged onto `base`, one after the other, or null when they conflict in a file the client's size can
 * depend on: a conflict in tests or prose alone (NOT_CLIENT) leaves the client known. It is in no branch and touches no
 * working tree. Any git failure but a conflict throws.
 */
function mergedOnto(root, base, heads) {
  const who = { GIT_AUTHOR_NAME: "client-size", GIT_AUTHOR_EMAIL: "client-size@example.com", GIT_COMMITTER_NAME: "client-size", GIT_COMMITTER_EMAIL: "client-size@example.com" };
  let at = base;
  for (const head of heads) {
    let tree;
    try { tree = git(root, ["merge-tree", "--write-tree", "--name-only", "-z", at, head]).split("\0")[0].trim(); }
    catch (e) {
      if (e?.status !== 1) throw e;
      // The tree, then the files in conflict, then an empty field and git's messages.
      const said = String(e.stdout).split("\0"), files = said.slice(1, said.indexOf("", 1));
      if (!files.length || files.some(f => !NOT_CLIENT.test(f) || f.startsWith(`${REASONS_DIR}/`))) return null;
      tree = said[0].trim();
    }
    at = git(root, ["commit-tree", tree, "-p", at, "-p", head, "-m", "client size"], { env: { ...process.env, ...who } }).trim();
  }
  return at;
}

/** The members in groups that share commits `base` lacks: a member stacked on another is in its group, others are alone. */
function stackedGroups(root, base, members) {
  let groups = [];
  for (const m of members) {
    const commits = new Set(git(root, ["rev-list", `${base}..${m.head}`]).split("\n").filter(Boolean));
    const touching = groups.filter(g => [...commits].some(c => g.commits.has(c)));
    groups = [...groups.filter(g => !touching.includes(g)),
      { members: [...touching.flatMap(g => g.members), m], commits: new Set([...touching.flatMap(g => [...g.commits]), ...commits]) }];
  }
  return groups.map(g => members.filter(m => g.members.includes(m)));
}

/**
 * What each member grows the client by alone: its head merged onto the train's base, never its step in the train. A step
 * depends on what merged before it, so one set of PRs passed or failed by its merge order (2026-12-21, train 2.10-w10:
 * the same PR, 1,077 gzip merged first and 1,301 merged second, with one final tree).
 * `members`: { name, growth, reasons, count }, a stack of PRs as one entry for `count` of them. `unsized`: members with no
 * size of their own ({ name, why }: they conflict when merged alone, or don't build without the rest); the remainder answers
 * for them. `sizeAt(commit or tree)` is baseSizeAt's shape.
 */
export async function trainGrowth(root, base, baseSize, members, sizeAt = commit => baseSizeAt(root, commit)) {
  const sized = [], unsized = [];
  for (const group of stackedGroups(root, base, members)) {
    const none = why => unsized.push(...group.map(m => ({ name: m.name, why })));
    const alone = mergedOnto(root, base, group.map(m => m.head));
    if (!alone) { none("conflicts when merged alone"); continue; }
    const at = await sizeAt(alone);
    if (at.broken) { none(`does not build alone: ${at.broken}`); continue; }
    sized.push({ name: group.map(m => m.name).join(" + "), count: group.length, growth: { raw: at.size.raw - baseSize.raw, gzip: at.size.gzip - baseSize.gzip }, reasons: addedReasons(root, base, alone) });
  }
  return { members: sized, unsized };
}

/** The base commit's tree (no docs, tests or video) in a temp dir with this checkout's node_modules, for `use`. */
async function inBaseTree(root, commit, use) {
  const dir = mkdtempSync(join(tmpdir(), "follow-up-client-base-"));
  try {
    const tar = execFileSync("git", ["archive", "--format=tar", commit, "--", ".", ":(exclude)docs", ":(exclude)tests", ":(exclude)video"], { cwd: root, maxBuffer: 1 << 30 });
    execFileSync("tar", ["-x", "-C", dir], { input: tar });
    symlinkSync(join(root, "node_modules"), join(dir, "node_modules"), "dir");
    generateIn(dir);
    return await use(dir);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/**
 * Writes the base tree's generated files (invariant 1073: never committed, so `git archive` has none) with the base's own
 * scripts/build.mjs, as npm install's prepare would. A failure here throws: it is the check's setup, not the base's
 * client, and a base that can't even generate must never pass as "does not build" (invariant 1068 covers the client
 * build only). A base from before the generator has no build step to run, and its generated files are committed.
 */
function generateIn(dir) {
  if (!existsSync(join(dir, "scripts/build.mjs"))) return;
  try { execFileSync(process.execPath, ["scripts/build.mjs"], { cwd: dir, stdio: "pipe" }); }
  catch (e) { throw new Error(`client size: the base tree's scripts/build.mjs failed, so its size can't be read:\n${String(e?.stderr ?? e?.message ?? e)}`); }
}

/**
 * A base that "doesn't build" only because a generated file is missing is the check's own setup failing, never the
 * base: say so loudly instead of judging by the cap alone (2026-12-19: after invariant 1073 every PR's base missed
 * shared/list-fingerprint.ts, and growth went unjudged).
 */
export function assertNotMissingGenerated(broken) {
  const missing = BUILT_FILES.find(f => broken.includes(f.replace(/\.(ts|mjs)$/, "")));
  if (missing) throw new Error(`client size: the base tree is missing the generated ${missing} (${broken}); the check's base setup is broken, not the base.`);
}

/** The base commit's compiled client: its tree (no docs, tests or video) in a temp dir, this checkout's node_modules. */
export async function compiledClientAt(root, commit) {
  return inBaseTree(root, commit, dir => compiledClient(dir));
}

/**
 * The client built in `dir`, or why it doesn't build (`{ broken }`: the build's first error line, past esbuild's "Build failed with N errors:" header, invariant 1068). Only the
 * build itself is caught.
 */
async function buildOrBroken(dir) {
  try { return { code: await compiledClient(dir) }; }
  catch (e) { return { broken: String(e?.message ?? e).split("\n").map(l => l.trim()).find(l => l && !/^Build failed with \d+ errors?:$/.test(l))?.slice(0, 200) ?? "build failed" }; }
}

/**
 * The base's size, or why its client doesn't build (`{ broken }`, invariant 1068). Only the build itself is caught: a
 * commit git can't find, tar, the node_modules link or the temp dir still throw, so the growth check never goes quiet.
 */
export async function baseSizeAt(root, commit) {
  return inBaseTree(root, commit, async dir => {
    const built = await buildOrBroken(dir);
    if (built.broken) assertNotMissingGenerated(built.broken);
    return built.broken ? { broken: built.broken } : { size: sizeOf(built.code) };
  });
}

/** Why the client in `dir` (a checked-out tree with its own node_modules) doesn't build, or null when it builds. */
export async function clientBuildError(dir) {
  return (await buildOrBroken(dir)).broken ?? null;
}

/**
 * A reason file: `raw: <bytes>` and `gzip: <bytes>` lines (the growth it covers over GROWTH_ALLOWANCE), then the reason
 * in words. Returns { raw, gzip, reason } or { error }.
 */
export function parseReason(name, text) {
  const num = key => { const m = new RegExp(`^${key}:\\s*([\\d_,]+)\\s*$`, "mi").exec(text); return m ? Number(m[1].replace(/[_,]/g, "")) : null; };
  const raw = num("raw"), gzip = num("gzip");
  const reason = text.split("\n").filter(l => !/^(raw|gzip):/i.test(l.trim())).join(" ").replace(/\s+/g, " ").trim();
  if (raw === null || gzip === null) return { error: `${name}: needs a "raw: <bytes>" and a "gzip: <bytes>" line` };
  if (reason.split(" ").length < 5) return { error: `${name}: says what grew the client and why, in a sentence` };
  return { raw, gzip, reason };
}

/** The client's budget for the release being built: `release`, `raw` and `gzip` bytes. Only a merge train changes it. */
export const CAP_FILE = "scripts/client-budget.json";

/** The budget in CAP_FILE's text, or null when it has none. */
export function parseCap(text) {
  let v; try { v = JSON.parse(text); } catch { return null; }
  return [v?.raw, v?.gzip].every(n => Number.isInteger(n) && n > 0) ? { raw: v.raw, gzip: v.gzip } : null;
}

/** The budget as the base commit has it (so a PR that changes it is seen to), or null when it has none. */
export function capAt(root, commit) {
  try { return parseCap(git(root, ["show", `${commit}:${CAP_FILE}`])); } catch { return null; }
}

/** Reason files this PR adds (present in `head`, default HEAD read from the working tree; absent in the base). */
export function addedReasons(root, base, head) {
  const names = git(root, ["diff", "--name-only", "--diff-filter=A", base, head ?? "HEAD", "--", REASONS_DIR]).split("\n").filter(n => n.endsWith(".md") && !n.endsWith("/README.md"));
  // A named revision (a train member's merge) reads that commit's file; with none, the working tree, so an uncommitted
  // edit to a reason file counts on a local run, as the client it judges is the working tree's too.
  const fromTree = n => existsSync(join(root, n)) ? readFileSync(join(root, n), "utf8") : "";
  const text = n => { if (!head) return fromTree(n); try { return git(root, ["show", `${head}:${n}`]); } catch { return ""; } };
  return names.map(n => ({ name: n, ...parseReason(n, text(n)) }));
}

const kb = n => `${n >= 0 ? "+" : ""}${n.toLocaleString("en-US")}`;

/**
 * The verdict. With a base: the PR's growth against GROWTH_ALLOWANCE plus what its own reason files cover. `total`: this is
 * a merge train, so its merged tree (`head`) also answers to `cap`, the release's budget as that tree carries it, and it may
 * change it. Any other PR only reads the total as a note, and fails when it changes the budget (`baseCap`, the base's, tells).
 * Without a base: the size against the budget. `train` (trainGrowth's members): a merge train's growth is judged per
 * member, `reasons` then being the reason files no sized member added; `unsized` names the others.
 */
export function judgeClientSize({ head, base = null, baseBroken = null, cap, baseCap = null, allowance = GROWTH_ALLOWANCE, reasons = [], train = null, unsized = [], total = false }) {
  const bad = [...reasons, ...(train ?? []).flatMap(m => m.reasons)].filter(r => r.error);
  if (bad.length) return { ok: false, lines: bad.map(r => r.error) };
  if (!base) {
    // A base whose client doesn't build (a broken main the PR repairs, invariant 1068) has no size to grow from: the head,
    // which must build, answers to the release's budget alone. A broken base never excuses a head over it.
    const over = ["raw", "gzip"].filter(k => head[k] > cap[k]);
    return {
      ok: over.length === 0,
      lines: [...(baseBroken ? [`The base does not build; judged by the release's budget (${baseBroken}).`] : []), `Compiled client ${head.raw} raw / ${head.gzip} gzip bytes, the release's budget ${cap.raw} / ${cap.gzip}: ${over.length ? `over (${over.join(", ")}). Trim the client, or the captain raises ${CAP_FILE} in a merge train, with the reason in its PR` : "within"}.`],
    };
  }
  const growth = { raw: head.raw - base.raw, gzip: head.gzip - base.gzip };
  const allowedFor = (rs, n = 1) => ({ raw: n * allowance.raw + rs.reduce((s, r) => s + r.raw, 0), gzip: n * allowance.gzip + rs.reduce((s, r) => s + r.gzip, 0) });
  const overOf = (g, a) => ["raw", "gzip"].filter(k => g[k] > a[k]);
  const fix = (g, what, n = 1) => `Shrink the change, or add ${REASONS_DIR}/${what}.md with "raw: ${Math.max(0, g.raw - n * allowance.raw)}", "gzip: ${Math.max(0, g.gzip - n * allowance.gzip)}" and why the client needs it.`;
  const allowed = allowedFor(reasons);
  let over = overOf(growth, allowed);
  const grows = `This PR grows the compiled client ${kb(growth.raw)} raw / ${kb(growth.gzip)} gzip bytes against its base (${base.raw} / ${base.gzip})`;
  const lines = [train ? `${grows}.` : `${grows}, allowed ${allowed.raw} / ${allowed.gzip}${reasons.length ? ` (${reasons.map(r => r.name).join(", ")})` : ""}: ${over.length ? "over" : "within"}.`];
  if (over.length && !train) lines.push(fix(growth, "<this-change>"));
  if (train) {
    // A merge train: each member answers for its growth alone on the base, with its own allowance and the reason files it
    // adds; a stack of PRs answers as one, with an allowance each. The rest (the train's own commits and what the members
    // cost together) answers with one allowance and the reason files no sized member added, plus an allowance for each
    // member with no size of its own. The budget below still judges the whole merged tree.
    const rest = train.reduce((s, m) => ({ raw: s.raw - m.growth.raw, gzip: s.gzip - m.growth.gzip }), growth);
    const parts = [
      ...train.map(({ count = 1, ...m }) => ({ ...m, count, label: count > 1 ? `Stacked members ${m.name}, judged together:` : `Member ${m.name}` })),
      { rest: true, count: 1 + unsized.length, growth: rest, reasons, label: unsized.length ? `${unsized.map(m => m.name).join(", ")} and the train's own commits, judged together:` : "The train's own commits and overlap between members" },
    ];
    over = [];
    lines.push(`A merge train of ${train.reduce((n, m) => n + (m.count ?? 1), 0) + unsized.length} PRs: each is judged on its own growth over the base.`);
    for (const m of unsized) lines.push(`Member ${m.name} has no size of its own (${m.why}).`);
    for (const p of parts) {
      const a = allowedFor(p.reasons, p.count), o = overOf(p.growth, a);
      over.push(...o);
      lines.push(`${p.label} ${kb(p.growth.raw)} raw / ${kb(p.growth.gzip)} gzip, allowed ${a.raw} / ${a.gzip}${p.reasons.length ? ` (${p.reasons.map(r => r.name).join(", ")})` : ""}: ${o.length ? "over" : "within"}.`);
      if (o.length) lines.push(p.rest ? fix(p.growth, "<this-train>", p.count) : `${fix(p.growth, "<its-change>", p.count)} The file lands in ${p.name} itself, so its merge carries it.`);
    }
  }
  // The release's budget, on the merged tree (2026-12-20: a train passed on growth alone and main went over), judged for trains only.
  const changed = baseCap && (baseCap.raw !== cap.raw || baseCap.gzip !== cap.gzip);
  const overCap = ["raw", "gzip"].filter(k => head[k] > cap[k]), sum = `${head.raw} raw / ${head.gzip} gzip bytes of the release's ${cap.raw} / ${cap.gzip}`;
  if (!total) {
    if (changed) lines.push(`This PR changes ${CAP_FILE}: only the captain does, in a merge train. Take the change out; this PR answers for its own growth alone.`);
    else if (overCap.length) lines.push(`Note, not a failure: with this PR the client is ${sum}. The merge train answers for that.`);
    return { ok: over.length === 0 && !changed, lines, growth, overGrowth: over.length > 0 };
  }
  lines.push(`The whole client: ${sum}: ${overCap.length ? `over (${overCap.join(", ")}). Leave a member out, or the captain raises ${CAP_FILE} in this train, with the reason in its PR` : "within"}.`);
  if (changed) lines.push(`This train changes the budget from ${baseCap.raw} / ${baseCap.gzip} to ${cap.raw} / ${cap.gzip}. Say why in its PR.`);
  return { ok: over.length === 0 && overCap.length === 0, lines, growth, overGrowth: over.length > 0 };
}
