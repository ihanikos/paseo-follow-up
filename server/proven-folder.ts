import { realpath } from "node:fs/promises";
import { runGit, type GitRun } from "./finish-git";

/** The checkout a folder is in, or the folder itself outside git. Null: it isn't there. */
async function checkoutOf(folder: string, git: GitRun): Promise<string | null> {
  try {
    const real = await realpath(folder);
    return await git(real, ["rev-parse", "--show-toplevel"]).then(top => realpath(top.trim()), () => real);
  } catch { return null; }
}
/**
 * A workspace's own folder, for a press that comes before the worker's first pass (`review-rereads-before-archive`): the
 * checkout Paseo has for it, when every one of its agents sits in that one too, in a subfolder or not. Null when they
 * disagree, or when there is no agent or no folder to ask: never a guess.
 */
export async function provenFolder(directory: string | null | undefined, cwds: readonly string[], git: GitRun = runGit): Promise<string | null> {
  if (!directory || !cwds.length || cwds.some(c => !c)) return null;
  const [own, ...others] = await Promise.all([directory, ...new Set(cwds)].map(c => checkoutOf(c, git)));
  return own && others.every(o => o === own) ? own : null;
}

type Rows = { agents: readonly { agent: { workspaceId?: string | null; cwd: string } }[]; workspaces: readonly { id: string; workspaceDirectory?: string }[] };
/**
 * Whether a press knows this workspace's folder: the worker's pass found it (`found`), or this press proves it now. Its
 * proof goes in `proven`, which only the archive review reads, and is made anew at each press: an agent from another
 * checkout may have joined since. Never in `found`: Archive N would archive on it without asking again.
 */
export async function knowsFolder(id: string, found: ReadonlyMap<string, string[]>, proven: Map<string, string[]>, rows: () => Promise<Rows>, git?: GitRun): Promise<boolean> {
  proven.delete(id);
  if (found.get(id)?.length) return true;
  const { agents, workspaces } = await rows();
  const folder = await provenFolder(workspaces.find(w => w.id === id)?.workspaceDirectory, agents.filter(a => a.agent.workspaceId === id).map(a => a.agent.cwd), git);
  if (folder) proven.set(id, [folder]);
  // A pass may have come meanwhile.
  return !!folder || !!found.get(id)?.length;
}
/** The folders to read: what the pass found, else what the press proved. */
export const foldersOf = (id: string, found: ReadonlyMap<string, string[]>, proven: ReadonlyMap<string, string[]>): readonly string[] => found.get(id)?.length ? found.get(id)! : proven.get(id) ?? [];
