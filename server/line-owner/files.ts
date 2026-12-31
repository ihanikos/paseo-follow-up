import { randomUUID } from "node:crypto";
import { link, open, rm } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "../atomic-write";

/** Two processes decide by these files, so each is on disk before anybody can see it. */
const synced = async (path: string, data: string | Uint8Array, options: { mode: number }): Promise<void> => {
  const file = await open(path, "wx", options.mode);
  try { await file.writeFile(data); await file.sync(); } finally { await file.close(); }
};
export const writeSynced = (path: string, data: string): Promise<void> => writeFileAtomic(path, data, { mkdir: true, write: synced });

type Link = (from: string, to: string) => Promise<void>;
const NO_LINKS = new Set(["EPERM", "ENOTSUP", "ENOSYS", "EOPNOTSUPP", "EMLINK"]);

/**
 * Creates `path` with `data`, whole, only if nothing is there. False: somebody was first. The file is linked into place,
 * so whoever reads it never sees half of it. A disk without hard links can't do that: it throws, and nothing is there.
 */
export async function createFileOnce(path: string, data: string, linked: Link = link): Promise<boolean> {
  const whole = `${path}.${process.pid}.${randomUUID().slice(0, 8)}.once`;
  try {
    await writeSynced(whole, data);
    await linked(whole, path);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "";
    if (code === "EEXIST") return false;
    throw NO_LINKS.has(code) ? new Error("The disk Paseo's data is on has no hard links, so a Slack app can't be moved there safely.") : error;
  } finally { await rm(whole, { force: true }).catch(() => undefined); }
}
/** Throws in plain words where a decision couldn't be written (`createFileOnce`): asked before anything is moved. */
export async function hardLinksWork(directory: string, linked: Link = link): Promise<void> {
  const probe = join(directory, `${randomUUID()}.probe`);
  try { await createFileOnce(probe, "", linked); } finally { await rm(probe, { force: true }).catch(() => undefined); }
}

/** The file's text, or null when there is none. Any other failure throws NotRead (a-failed-read-is-not-nothing). */
export { textIfThere as readIfThere } from "../kept-file";
