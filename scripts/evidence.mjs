// A PR's pictures, kept out of the tree (pictures-stay-out-of-the-tree, docs/evidence.md).
//
//   npm run evidence -- <name> <file or folder>...   put them on GitHub, print the links for the PR
//   npm run evidence -- --list                       every set stored this way
//   npm run evidence -- --get <commit or ref> <dir>  copy one set into <dir>
//
// Each set is one commit of its own on refs/evidence/<date>-<name>-<id>. That isn't a branch: no clone, fetch or
// worktree brings it along, and the links name the commit, so they never change. EVIDENCE_GIT is the git to push with
// (default "git"), for a machine whose pushes go through a wrapper.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fileText } from "./picture-text.mjs";
import { assertNoRealNames } from "./real-names.mjs";

export const PICTURES = [".png", ".jpg", ".jpeg", ".webp", ".gif", ".mp4", ".webm"];
const TAKES = [...PICTURES, ".json", ".html", ".md", ".txt"];
const MAX_FILE = 20e6, MAX_SET = 100e6;
const root = fileURLToPath(new URL("..", import.meta.url));

/** `owner/repo` of a GitHub remote, https or ssh; null for anything else. Never returns a login kept in the URL. */
export function repoOf(remote) {
  const m = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(remote.trim());
  return m ? m[1] : null;
}

/** The files a set takes, each with its path inside the set. Two files with one path are refused: one would be lost. */
export function plan(paths) {
  const out = [];
  const walk = (dir, base) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(dir, e.name), base);
      else if (e.isFile() && TAKES.includes(extname(e.name).toLowerCase())) out.push({ from: join(dir, e.name), to: relative(base, join(dir, e.name)) });
    }
  };
  for (const p of paths) {
    const full = resolve(p), s = statSync(full);
    if (s.isDirectory()) walk(full, full);
    else if (TAKES.includes(extname(full).toLowerCase())) out.push({ from: full, to: basename(full) });
    else throw new Error(`${p}: only ${TAKES.join(" ")} go into a set`);
  }
  if (!out.length) throw new Error("No pictures there");
  const seen = new Set(); let total = 0;
  for (const f of out) {
    if (seen.has(f.to)) throw new Error(`Two files are called ${f.to}: rename one`);
    seen.add(f.to);
    const size = statSync(f.from).size; total += size;
    if (size > MAX_FILE) throw new Error(`${f.to} is ${Math.round(size / 1e6)} MB, the most is ${MAX_FILE / 1e6}: compress it`);
  }
  if (total > MAX_SET) throw new Error(`The set is ${Math.round(total / 1e6)} MB, the most is ${MAX_SET / 1e6}`);
  return out.sort((a, b) => a.to.localeCompare(b.to));
}

const run = (cwd, args, git = "git") => execFileSync(git, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 26 }).trim();

/**
 * Stores one set, once `check` finds no real name in its files' names or text (what a render shows is checked when it is
 * shot). The author, committer and trailers are those of the checkout's newest commit, which the set shows.
 */
export function store({ name, paths, cwd = root, git = process.env.EVIDENCE_GIT || "git", now = new Date(), check = assertNoRealNames }) {
  if (!/^[a-z0-9][a-z0-9-]{1,59}$/.test(name)) throw new Error("The name: small letters, digits and dashes, at most 60");
  const files = plan(paths);
  for (const f of files) check(`${name} ${f.to}\n${fileText(f.to, readFileSync(f.from))}`, f.to);
  const remote = run(cwd, ["remote", "get-url", "origin"]);
  const [an, ae, cn, ce] = run(cwd, ["log", "-1", "--format=%an%n%ae%n%cn%n%ce"]).split("\n");
  const trailers = run(cwd, ["log", "-1", "--format=%(trailers:key=Co-Authored-By)"]);
  const tmp = mkdtempSync(join(tmpdir(), "evidence-"));
  try {
    run(tmp, ["init", "-q"]);
    for (const f of files) { mkdirSync(dirname(join(tmp, f.to)), { recursive: true }); copyFileSync(f.from, join(tmp, f.to)); }
    run(tmp, ["add", "-A", "-f"]);
    run(tmp, ["-c", `user.name=${cn}`, "-c", `user.email=${ce}`, "-c", "commit.gpgsign=false", "commit", "-q", "--no-verify", `--author=${an} <${ae}>`, "-m", `evidence: ${name}`, ...(trailers ? ["-m", trailers] : [])]);
    const sha = run(tmp, ["rev-parse", "HEAD"]);
    const ref = `refs/evidence/${now.toISOString().slice(0, 10)}-${name}-${sha.slice(0, 8)}`;
    run(tmp, ["push", "-q", remote, `HEAD:${ref}`], git);
    return { sha, ref, repo: repoOf(remote), files: files.map(f => f.to) };
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

export const linkOf = (repo, sha, file) => `https://raw.githubusercontent.com/${repo}/${sha}/${file.split(/[\\/]/).map(encodeURIComponent).join("/")}`;

/** Copies a stored set into `dir`, without touching the checkout's own refs or files. */
export function get({ what, dir, cwd = root, git = process.env.EVIDENCE_GIT || "git" }) {
  const remote = run(cwd, ["remote", "get-url", "origin"]);
  const tmp = mkdtempSync(join(tmpdir(), "evidence-"));
  try {
    run(tmp, ["init", "-q"]);
    run(tmp, ["fetch", "-q", "--depth", "1", remote, what], git);
    mkdirSync(resolve(dir), { recursive: true });
    run(tmp, [`--work-tree=${resolve(dir)}`, "checkout", "-q", "FETCH_HEAD", "--", "."]);
    return run(tmp, ["ls-tree", "-r", "--name-only", "FETCH_HEAD"]).split("\n").filter(Boolean);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

export const list = ({ cwd = root, git = process.env.EVIDENCE_GIT || "git" } = {}) =>
  run(cwd, ["ls-remote", "origin", "refs/evidence/*"], git).split("\n").filter(Boolean).map(l => { const [sha, ref] = l.split("\t"); return { sha, ref }; });

function main(args) {
  if (args[0] === "--list") { for (const s of list()) console.log(`${s.sha}  ${s.ref}`); return; }
  if (args[0] === "--get" && args.length === 3) { const files = get({ what: args[1], dir: args[2] }); console.log(`${files.length} files in ${args[2]}`); return; }
  if (args.length < 2 || args[0].startsWith("-")) { console.error("Usage: npm run evidence -- <name> <file or folder>... | --list | --get <commit or ref> <dir>"); process.exitCode = 1; return; }
  const s = store({ name: args[0], paths: args.slice(1) });
  if (!s.repo) { console.log(`${s.ref} at ${s.sha}: ${s.files.join(", ")}`); return; }
  console.log(`https://github.com/${s.repo}/tree/${s.sha}\n`);
  for (const f of s.files) console.log(`${PICTURES.includes(extname(f).toLowerCase()) ? "!" : ""}[${basename(f, extname(f)).replace(/-/g, " ")}](${linkOf(s.repo, s.sha, f)})`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Only git's own words, never the command: a remote's URL can hold a login.
  try { main(process.argv.slice(2)); } catch (e) { console.error(String(e.stderr || e.message).replace(/\/\/[^/@\s]+@/g, "//")); process.exitCode = 1; }
}
