// A picture scene changes settings to show them, and scenes named together share one daemon: whatever a scene leaves
// changed is what the next one draws. `keepSettings` copies everything Follow-up stores, runs the scene and puts the
// copy back, also when the scene fails: files, so no setting can be missed. It lives outside scripts/shots, where every
// file is loaded as a scene.
import * as fs from "node:fs/promises";
import { join } from "node:path";

/** Follow-up's own files, and the settings Paseo keeps for it (Display). */
const STORED = ["plugin-data/follow-up", "plugin-settings/follow-up"];
/** Sockets can't be copied, and the worker makes its own. */
const filter = async path => { const s = await fs.lstat(path); return s.isFile() || s.isDirectory() || s.isSymbolicLink(); };

export async function keepSettings({ home, cli, call }, run) {
  const kept = await fs.mkdtemp(join(home, "kept-settings-"));
  const copy = async (from, to) => { for (const dir of STORED) { await fs.rm(join(to, dir), { recursive: true, force: true }); await fs.cp(join(from, dir), join(to, dir), { recursive: true, filter }).catch(e => { if (e.code !== "ENOENT") throw e; }); } };
  await copy(home, kept);
  try { return await run(); }
  finally {
    // Off while the files change: a running worker holds settings in memory and would write them back.
    await cli("plugin", "disable", "follow-up");
    await copy(kept, home);
    await cli("plugin", "enable", "follow-up");
    for (let i = 0; ; i++) {
      try { await call("follow.features", {}); break; }
      catch (e) { if (i === 240) throw e; await new Promise(r => setTimeout(r, 250)); }
    }
    await fs.rm(kept, { recursive: true, force: true });
  }
}
