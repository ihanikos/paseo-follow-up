import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { governorLevel, type Resources, type ResourceLevel, type WorkerMemory } from "../shared/resources";
import type { LevelSpan } from "../shared/activity-page";

type Read = (path: string) => Promise<string>;
const readText: Read = path => readFile(path, "utf8");
/** PSI "some avg60" (percent of time at least one task stalled). Null when unreadable. */
export function pressure(text: string | null, kind: "some" | "full" = "some"): number | null {
  const m = text?.match(new RegExp(`^${kind} .*?avg60=([\\d.]+)`, "m"));
  return m ? Number(m[1]) : null;
}
/** One field of memory.stat, in bytes; null when absent. */
export function statField(text: string | null, field: string): number | null {
  const m = text?.match(new RegExp(`^${field} (\\d+)$`, "m"));
  return m ? Number(m[1]) : null;
}
/**
 * The working set: memory.current minus what the kernel can drop (active_file, inactive_file and slab_reclaimable).
 * Builds, tests and disk scans leave tens of GB of file cache in the cgroup without any real pressure, and a file read
 * twice counts as active, so the kubelet's measure (which keeps active_file) reads as over the limit when nothing is
 * wrong. shmem stays in: the kernel lists it with anon, never under the *_file fields. Dropping cache that is really in
 * use shows as memory pressure, which governorLevel judges on its own. Falls back to memory.current without memory.stat.
 */
export function workingSet(current: number | null, stat: string | null): number | null {
  if (current === null) return null;
  const reclaimable = ["active_file", "inactive_file", "slab_reclaimable"].reduce((sum, field) => sum + (statField(stat, field) ?? 0), 0);
  return Math.max(0, current - reclaimable);
}
const mb = (bytes: number) => Math.round(bytes / 1048576 * 10) / 10;
export function workerMemory(): WorkerMemory {
  const m = process.memoryUsage();
  return { rssMb: mb(m.rss), heapUsedMb: mb(m.heapUsed), heapTotalMb: mb(m.heapTotal), externalMb: mb(m.external), arrayBuffersMb: mb(m.arrayBuffers) };
}
const number = (text: string | null): number | null => { const v = text?.trim(); if (!v || v === "max") return null; const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };

/**
 * Watches the VM so Follow-up backs off before Paseo runs out of memory (2026-11-09: systemd-oomd killed
 * paseo.service at 28.5 GB against MemoryHigh=28G). Reads the cgroup Paseo runs in (its working set from
 * memory.current and memory.stat, memory.high, memory.pressure) and the host's CPU (/proc/stat for the meter, /proc/pressure/cpu for sustained pressure).
 * Every source is optional: unreadable means unknown, never "over budget".
 *
 * Levels: "constrained" at 75% of memory.high or under sustained pressure pauses background scans, auto-sends and
 * AI jobs; "critical" at 85% also stops non-essential RPC work. Transitions are logged.
 */
export class Governor {
  private last: Resources = { memoryPct: null, memoryBytes: null, memoryHighBytes: null, cpuPct: null, memoryPressure: null, cpuPressure: null, level: "ok", at: null };
  private cpu: { idle: number; total: number } | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private cgroup: Promise<string | null> | null = null;
  /** Follow-up's own CPU: process.cpuUsage() samples over the last minute, as (monotonic ms, microseconds used). */
  private ownCpu: { at: number; us: number }[] = [];
  /** The last 24 h of level changes: background work was held from `from` to `to` (activity page, Machine). */
  private spans: LevelSpan[] = [];
  constructor(private read: Read = readText, private log: (line: string) => void = line => console.warn(line), private root = "/sys/fs/cgroup", private fallback = "/sys/fs/cgroup/system.slice/paseo.service") {}
  /** The memory-limited cgroup this process runs in: the nearest ancestor with a memory.high, else paseo.service. */
  private async group(): Promise<string | null> {
    this.cgroup ??= (async () => {
      const self = await this.read("/proc/self/cgroup").catch(() => "");
      const path = /^0::(\/.*)$/m.exec(self)?.[1];
      for (let dir = path; dir && dir !== "/"; dir = dir.slice(0, dir.lastIndexOf("/")) || "/") {
        const full = join(this.root, dir);
        if (number(await this.read(join(full, "memory.high")).catch(() => null))) return full;
      }
      return number(await this.read(join(this.fallback, "memory.high")).catch(() => null)) ? this.fallback : null;
    })();
    return this.cgroup;
  }
  async sample(): Promise<Resources> {
    const group = await this.group();
    const [current, memStat, high, memPressure, stat, cpuPressure] = await Promise.all([
      group ? this.read(join(group, "memory.current")).catch(() => null) : null,
      group ? this.read(join(group, "memory.stat")).catch(() => null) : null,
      group ? this.read(join(group, "memory.high")).catch(() => null) : null,
      group ? this.read(join(group, "memory.pressure")).catch(() => null) : null,
      this.read("/proc/stat").catch(() => null),
      this.read("/proc/pressure/cpu").catch(() => null),
    ]);
    const memoryBytes = workingSet(number(current), memStat), memoryHighBytes = number(high);
    const memoryPct = memoryBytes && memoryHighBytes ? Math.round(memoryBytes / memoryHighBytes * 100) : null;
    let cpuPct: number | null = null;
    const fields = stat?.match(/^cpu\s+(.+)$/m)?.[1].trim().split(/\s+/).map(Number);
    if (fields && fields.length >= 4 && fields.every(Number.isFinite)) {
      const idle = fields[3] + (fields[4] ?? 0); const total = fields.reduce((a, b) => a + b, 0);
      if (this.cpu && total > this.cpu.total) cpuPct = Math.round((1 - (idle - this.cpu.idle) / (total - this.cpu.total)) * 100);
      this.cpu = { idle, total };
    }
    const next: Resources = { memoryPct, memoryBytes, memoryHighBytes, cpuPct: cpuPct ?? this.last.cpuPct, memoryPressure: pressure(memPressure), cpuPressure: pressure(cpuPressure), level: "ok", at: new Date().toISOString(), worker: workerMemory() };
    next.level = governorLevel(next);
    // CPU time is timed on the monotonic clock: wall time can stand still (a pinned clock) or jump.
    const at = Date.now(), used = process.cpuUsage(), mono = performance.now();
    this.ownCpu.push({ at: mono, us: used.user + used.system });
    while (this.ownCpu.length > 2 && this.ownCpu[0]!.at < mono - 60_000) this.ownCpu.shift();
    if (next.level !== this.last.level) {
      const open = this.spans.at(-1);
      if (open && open.to === null) open.to = at;
      if (next.level !== "ok") this.spans.push({ level: next.level, from: at, to: null });
      this.spans = this.spans.filter(x => (x.to ?? at) >= at - 24 * 3_600_000);
    }
    if (next.level !== this.last.level) this.log(`[follow-up] resource governor: ${this.last.level} → ${next.level} (memory ${memoryPct ?? "?"}% of memory.high, memory pressure ${next.memoryPressure ?? "?"}, cpu pressure ${next.cpuPressure ?? "?"})`);
    this.last = next;
    return next;
  }
  /** Follow-up's CPU over the last minute as a percent of one core; null until two samples. */
  ownCpuPct(): number | null {
    const a = this.ownCpu[0], b = this.ownCpu.at(-1);
    if (!a || !b || b.at <= a.at) return null;
    return Math.round((b.us - a.us) / 1000 / (b.at - a.at) * 1000) / 10;
  }
  /** The last 24 h of held spans (constrained or critical), oldest first. */
  heldSpans(): LevelSpan[] { return this.spans.map(x => ({ ...x })); }
  /** The last sample; a fresh one is taken every `ms` once started. */
  current(): Resources { return this.last; }
  level(): ResourceLevel { return this.last.level; }
  /** Background work (scans, auto-sends, AI jobs) waits while the VM is constrained. */
  allowsBackground(): boolean { return this.last.level === "ok"; }
  /** Non-essential RPC work stops when the VM is critical. */
  allowsExtras(): boolean { return this.last.level !== "critical"; }
  start(ms = 5_000): void {
    if (this.timer) return;
    void this.sample().catch(() => undefined);
    this.timer = setInterval(() => void this.sample().catch(() => undefined), ms);
    (this.timer as { unref?: () => void }).unref?.();
  }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }
}
