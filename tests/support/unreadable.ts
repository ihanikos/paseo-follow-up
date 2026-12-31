import assert from "node:assert/strict";
import { copyFile, lstat, mkdir, rename, symlink } from "node:fs/promises";

/** The file can't be read until the returned function is called. Swapped in one step each way: it is never missing in between. */
export async function unreadable(path: string): Promise<() => Promise<void>> {
  await copyFile(path, `${path}.away`); await mkdir(`${path}.folder`); await symlink(`${path}.folder`, `${path}.link`); await rename(`${path}.link`, path);
  return async () => { assert.ok((await lstat(path)).isSymbolicLink(), "nothing was saved over it"); await rename(`${path}.away`, path); };
}
