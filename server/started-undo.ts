import { readdir } from "node:fs/promises";
import { readFinishGit, runGit, type GitRun } from "./finish-git";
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

export async function stopAndCheck(r: { workspaceId: string | null; agentId: string | null }, d: UndoReads): Promise<string | null> {
  const stopped = !r.agentId || await d.stop(r.agentId).then(() => true, () => false);
  const read = async () => {
    let failed = "";
    const cwds = await d.cwds(r.workspaceId!), git = await readFinishGit(cwds, [], d.now?.() ?? Date.now(), (cwd, args) => (d.git ?? runGit)(cwd, args).catch(error => { failed = String(error?.message ?? error); throw error; }));
    // Outside git only when git itself says so: one that didn't answer looks the same. There nothing says what is new, so any file counts.
    return git.noGit && (!/not a git repository/i.test(failed) || (await readdir(cwds[0]!)).length) ? null : git;
  };
  const [git, others, terminals] = await Promise.all([
    read().catch(() => null),
    d.agents(r.workspaceId!).then(list => list.filter(a => a.id !== r.agentId).length, () => null), d.terminals(r.workspaceId!).catch(() => null)]);
  const holds = [
    ...!git || git.state === "unknown" ? ["work Follow-up couldn't check"] : [
      ...git.changed ? [count(git.changed, "changed file")] : [], ...git.unpushed ? [`${count(git.unpushed, "commit")} that ${git.unpushed === 1 ? "isn't" : "aren't"} pushed`] : [], ...git.stash ? [count(git.stash, "stash", "stashes")] : []],
    ...others ? [count(others, "other agent")] : others === null ? ["agents Follow-up couldn't list"] : [],
    ...terminals ? [count(terminals, "open terminal")] : terminals === null ? ["terminals Follow-up couldn't list"] : [],
  ];
  if (!holds.length && stopped) return null;
  return [stopped ? "Its agent is stopped." : "Its agent couldn't be stopped.", holds.length ? `The workspace stays: it has ${andList(holds)}.` : "The workspace stays."].join(" ");
}
