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
/** Whether the worker knows this workspace's folder: its pass found it, or it is proven now and kept in `known` until a pass writes it. */
export async function knowsFolder(id: string, known: Map<string, string[]>, rows: () => Promise<Rows>, git?: GitRun): Promise<boolean> {
  if (known.get(id)?.length) return true;
  const { agents, workspaces } = await rows();
  const folder = await provenFolder(workspaces.find(w => w.id === id)?.workspaceDirectory, agents.filter(a => a.agent.workspaceId === id).map(a => a.agent.cwd), git);
  // A pass may have come meanwhile: what it found stays.
  if (folder && !known.get(id)?.length) known.set(id, [folder]);
  return !!known.get(id)?.length;
}
