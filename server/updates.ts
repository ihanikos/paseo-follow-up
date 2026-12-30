import { writeFileAtomic } from "./atomic-write";
import { untilLock, type BeforeLock } from "./write-behind";
import { readFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { defaultChannel, isChannel, type Channel } from "../shared/version";
import type { UpdateMode } from "../shared/updates";

/** updates.json: the developer's update choices. A new file; missing fields mean defaults. */
export type UpdatesFile = {
  mode?: UpdateMode;
  channel?: Channel;
  /** Show What's new after an update (Settings → General); absent means on. Off records each version as seen quietly. */
  enable_whats_new?: boolean;
  /** Home notices the developer closed, by id. */
  dismissed?: string[];
  /** A newer version allowed to install, waiting for a quiet moment. `manual`: Install now asked for it. */
  ready?: { version: string; since: number; manual: boolean; lastBusyAt: number | null };
  /** Provenance verdicts by version (the last ten), so a version is checked once. */
  /** Release notes read from a newer version's tarball (the last three versions), so Settings can show them before installing. */
  notes?: Record<string, { version: string; date: string | null; items: string[] }[]>;
  provenance?: Record<string, { ok: true; integrity: string; tarball: string; workflow: string } | { ok: false; reason: string }>;
};

export class UpdatesStore {
  private cache: UpdatesFile | null = null;
  private lock: BeforeLock;
  constructor(private readonly directory: string) { this.lock = untilLock(directory, () => { this.cache = null; }); }
  private get file() { return join(this.directory, "updates.json"); }
  async read(): Promise<UpdatesFile> {
    if (this.cache) return this.cache;
    this.cache = await this.lock.reading(readFile(this.file, "utf8")).then(t => JSON.parse(t) as UpdatesFile, () => ({}));
    return this.cache;
  }
  /** Throws while the previous worker may still save: an update must not start then, or its caller hears it failed. */
  check(): void { this.lock.check(); }
  async write(next: UpdatesFile): Promise<void> {
    this.check();
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await writeFileAtomic(this.file, JSON.stringify(next, null, 2));
    this.cache = next;
  }
}

/**
 * Defaults: the channel follows the installed version, and every install starts at Tell me. Only a saved `auto` ever
 * installs on its own (invariant 1260, `only-a-saved-choice-installs-updates`), so there is no other default to pass in.
 */
export function settingsOf(file: UpdatesFile, version: string): { mode: UpdateMode; channel: Channel; enable_whats_new: boolean } {
  return { mode: file.mode ?? "notify", channel: isChannel(file.channel) ? file.channel : defaultChannel(version), enable_whats_new: file.enable_whats_new !== false };
}

