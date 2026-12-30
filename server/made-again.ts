import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";

/** Folders that only hold installed packages: an install brings them back, and one can be a million files. */
export const PACKAGES: ReadonlySet<string> = new Set(["node_modules", "bower_components", "jspm_packages", "site-packages", "__pypackages__", ".pnpm-store", "Pods", ".tox", ".nox"]);
/** Files that say the same of their folder: a Python environment, and Composer's and Go's `vendor`. */
const PACKAGE_MARKS: Record<string, RegExp> = { "pyvenv.cfg": /./, "autoload.php": /^vendor$/, "modules.txt": /^vendor$/ };
/** The first bytes of a CACHEDIR.TAG (bford.info/cachedir): its folder is a cache its tool makes again (Cargo's target, pytest's). */
const CACHE_TAG = "Signature: 8a477f597d28d172789f06886806bc55";
/** Whether a folder's own files say that it can be made again: installed packages, or a tagged cache. */
export async function saysMadeAgain(dir: string, files: readonly string[]): Promise<boolean> {
  const name = basename(dir);
  return files.some(f => PACKAGE_MARKS[f]?.test(name)) || files.includes("CACHEDIR.TAG") && (await readFile(join(dir, "CACHEDIR.TAG"), "utf8")).startsWith(CACHE_TAG);
}
