import { randomUUID } from "node:crypto";
import { link, open, readFile, rm, writeFile } from "node:fs/promises";
import { writeFileAtomic } from "../atomic-write";

/** Two processes decide by these files, so each is on disk before anybody can see it. */
const synced = async (path: string, data: string | Uint8Array, options: { mode: number }): Promise<void> => {
  const file = await open(path, "wx", options.mode);
  try { await file.writeFile(data); await file.sync(); } finally { await file.close(); }
};
export const writeSynced = (path: string, data: string): Promise<void> => writeFileAtomic(path, data, { mkdir: true, write: synced });

/**
 * Creates `path` with `data`, whole, only if nothing is there. False: somebody was first. The file is linked into place,
 * so whoever reads it never sees half of it. A disk without hard links gets an exclusive create instead.
 */
export async function createFileOnce(path: string, data: string): Promise<boolean> {
  const whole = `${path}.${process.pid}.${randomUUID().slice(0, 8)}.once`;
  try {
    await writeSynced(whole, data);
    try { await link(whole, path); return true; } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (code === "EEXIST") return false;
      if (!["EPERM", "ENOTSUP", "ENOSYS", "EOPNOTSUPP", "EMLINK"].includes(code)) throw error;
    }
    try { await writeFile(path, data, { flag: "wx", mode: 0o600 }); return true; } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    }
  } finally { await rm(whole, { force: true }).catch(() => undefined); }
}

/** The file's text, or null when there is none. Any other failure throws: "couldn't read" is never "nothing there". */
export async function readIfThere(path: string): Promise<string | null> {
  try { return await readFile(path, "utf8"); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}
