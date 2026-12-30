import { lstat, opendir, readFile, readdir, realpath } from "node:fs/promises";
import { basename, join } from "node:path";
import { readFinishGit, runGit, type GitRun } from "./finish-git";
import { PACKAGES, saysMadeAgain } from "./made-again";
import { MCP_CONFIG } from "../shared/finish";
import { andList } from "../shared/dispatch";
import { isHelperAgent } from "../shared/helper-workspaces";

/**
 * an-undo-loses-nothing: what the workspace of a start the Assistant made holds besides its agent. Asked once that agent
 * is stopped; anything here keeps the workspace. A read that fails or takes too long counts as held, never as nothing.
 */
export type UndoReads = {
  stop(agentId: string): Promise<unknown>;
  /** The live agents in the workspace. */
  agents(workspaceId: string): Promise<readonly { id: string }[]>;
  terminals(workspaceId: string): Promise<number>;
  cwds(workspaceId: string): Promise<readonly string[]> | readonly string[];
  git?: GitRun;
  /** How much of the ignored files is looked through. */
  ignored?: { names: number; ms: number };
  now?(): number;
};
/** What the worker asks Paseo for it. */
export type UndoClient = { cancelAgent(id: string): Promise<unknown>; fetchAgents(o: { filter: { workspaceId: string }; page: { limit: number } }): Promise<{ entries: readonly { agent: { id: string; workspaceId?: string | null; archivedAt?: string | null; labels?: Record<string, string> } }[]; pageInfo?: { hasMore?: boolean } }>; listTerminals(cwd?: string, requestId?: string, o?: { workspaceId?: string }): Promise<{ terminals: readonly unknown[] }> };
/**
 * Who is in the workspace now, asked of Paseo itself: Follow-up's own list can be minutes old, and one read once per tick
 * misses an agent opened a moment ago. An answer that isn't whole throws, which keeps the workspace.
 */
export async function agentsNow(client: UndoClient, workspaceId: string): Promise<{ id: string }[]> {
  const { entries, pageInfo } = await client.fetchAgents({ filter: { workspaceId }, page: { limit: 200 } });
  if (pageInfo?.hasMore) throw new Error("Paseo's list isn't whole.");
  return entries.map(e => e.agent).filter(a => a.workspaceId === workspaceId && !a.archivedAt && !isHelperAgent(a));
}
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Folders of build output and caches, by name: what is in one is made again, as packages are. */
const BUILT = new Set(["dist", "build", "target", "coverage", ".next", ".nuxt", ".svelte-kit", ".turbo", ".cache", ".parcel-cache", ".gradle", ".venv", "venv", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache"]);
const IGNORED = { names: 5_000, ms: 4_000 }, SAME_MAX = 8 << 20;
/**
 * How many files git ignores would be gone with this checkout: an archive deletes them, and git's status doesn't show them.
 * One that the project's own checkout has too, with the same content, is a copy its setup made; packages, build output
 * and caches are made again, and a link holds nothing. Everything else counts, whoever made it and whenever. Paseo runs
 * a setup beside the agent, so the time a file was made says nothing. Throws when it can't look at all of it.
 */
async function ignoredFiles(cwd: string, git: GitRun, limits = IGNORED): Promise<number> {
  const top = (await git(cwd, ["rev-parse", "--show-toplevel"])).trim(), here = await realpath(top);
  const entries = (await git(top, ["status", "--porcelain=v1", "-z", "--ignored", "--untracked-files=normal"])).split("\0").filter(l => l.startsWith("!! ")).map(l => l.slice(3).replace(/\/$/, ""));
  if (!entries.length) return 0;
  // The first one git lists is the project's own checkout. None, or one that can't be read: nothing is a copy.
  const main = await git(top, ["worktree", "list", "--porcelain"]).then(out => realpath(/^worktree (.+)$/m.exec(out)![1]!)).catch(() => null);
  if (main === here) return 0;
  const until = performance.now() + limits.ms, todo = entries.filter(e => e !== MCP_CONFIG);
  let left = limits.names, n = 0;
  while (todo.length) {
    if (--left < 0 || performance.now() >= until) throw new Error("too many ignored files");
    const path = todo.pop()!, at = join(top, path), s = await lstat(at);
    if (s.isSymbolicLink()) continue;
    if (s.isDirectory()) {
      const name = basename(path), files: string[] = [], all: string[] = [];
      if (PACKAGES.has(name) || BUILT.has(name)) continue;
      for await (const e of await opendir(at)) {
        if (all.push(e.name) > left) throw new Error("too many ignored files");
        if (e.isFile()) files.push(e.name);
      }
      if (!await saysMadeAgain(at, files)) todo.push(...all.map(f => join(path, f)));
      continue;
    }
    if (!main || !s.isFile() || !await sameFile(at, join(main, path), s.size, here)) n++;
  }
  return n;
}
async function sameFile(a: string, b: string, size: number, not: string): Promise<boolean> {
  const real = await realpath(b).catch(() => null), other = real && !`${real}/`.startsWith(`${not}/`) ? await lstat(real).catch(() => null) : null;
  if (!other?.isFile() || other.size !== size) return false;
  if (size > SAME_MAX) throw new Error("too big to compare");
  return (await readFile(a)).equals(await readFile(real!));
}

export async function stopAndCheck(r: { workspaceId: string | null; agentId: string | null }, d: UndoReads): Promise<string | null> {
  const stopped = !r.agentId || await d.stop(r.agentId).then(() => true, () => false);
  const read = async () => {
    let failed = "";
    let at = "";
    const cwds = await d.cwds(r.workspaceId!), run: GitRun = (cwd, args) => { at ||= cwd; return (d.git ?? runGit)(cwd, args).catch(error => { failed = String(error?.message ?? error); throw error; }); };
    const git = await readFinishGit(cwds, [], d.now?.() ?? Date.now(), run);
    if (!git.noGit) return { ...git, ignored: git.state === "unknown" ? null : await ignoredFiles(at, run, d.ignored).catch(() => null) };
    // Outside git only when git itself says so: one that didn't answer looks the same. There nothing says what is new, so any file counts.
    return git.noGit && (!/not a git repository/i.test(failed) || (await readdir(cwds[0]!)).length) ? null : { ...git, ignored: 0 };
  };
  const [git, others, terminals] = await Promise.all([
    read().catch(() => null),
    d.agents(r.workspaceId!).then(list => list.filter(a => a.id !== r.agentId).length, () => null), d.terminals(r.workspaceId!).catch(() => null)]);
  const holds = [
    ...!git || git.ignored === null ? ["work Follow-up couldn't check"] : [],
    ...!git || git.state === "unknown" ? [] : [
      ...git.changed ? [count(git.changed, "changed file")] : [], ...git.unpushed ? [`${count(git.unpushed, "commit")} that ${git.unpushed === 1 ? "isn't" : "aren't"} pushed`] : [], ...git.stash ? [count(git.stash, "stash", "stashes")] : [], ...git.ignored ? [`${count(git.ignored, "file")} git ignores`] : []],
    ...others ? [count(others, "other agent")] : others === null ? ["agents Follow-up couldn't list"] : [],
    ...terminals ? [count(terminals, "open terminal")] : terminals === null ? ["terminals Follow-up couldn't list"] : [],
  ];
  if (!holds.length && stopped) return null;
  return [stopped ? "Its agent is stopped." : "Its agent couldn't be stopped.", holds.length ? `The workspace stays: it has ${andList(holds)}.` : "The workspace stays."].join(" ");
}
