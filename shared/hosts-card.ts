import type { Tr } from "./i18n";
import { compareVersions } from "./version";
import { selfUpdates, sentence, switchLine, type UpdatesView } from "./updates";
import { cacheAge } from "./cache-age";
import { syncedLine } from "./settings-sync";

/**
 * the-hosts-card-updates-every-host-to-one-version (AGENTS.md invariant 493). With Follow-up on two hosts or more,
 * Settings → General starts with the Hosts card: one row per host Paseo knows, its Follow-up version and its own
 * updater's state, Update per host and Update all, every host to one version. Each host updates itself (its own quiet
 * moment, watchdog and rollback, docs/updates.md); the card only asks each host's own copy. Pure, so every row's words
 * are testable without rendering.
 */

import { HOSTS_CARD_MAX, type HostsSeen } from "./hosts-seen";
export { HOSTS_CARD_MAX, hostsSeenSchema, seenKey, type HostsSeen } from "./hosts-seen";

/** What the card knows about one host. `view` is its copy's `follow.updates`, null while it hasn't answered or has no copy. */
export type HostFacts = {
  hostId: string;
  label: string;
  online: boolean;
  /** The host whose settings entry opened this page (the route's host). */
  here: boolean;
  /** The Assistant lives here (invariant 478). */
  assistant: boolean;
  /** A Follow-up copy on this page is placed on this host. */
  copy: boolean;
  view: Pick<UpdatesView, "version" | "installKind" | "phase" | "mode"> | null;
  /** The version the app last saw it run, and when (from the summary its copies keep), for an offline host. */
  lastSeen: { version: string; at: number } | null;
};

/** The version a phase is on its way to, if any. */
const pendingOf = (v: NonNullable<HostFacts["view"]>): string | null => {
  const p = v.phase;
  return p.kind === "available" || p.kind === "waiting" || p.kind === "installing" || p.kind === "settling" ? p.version : null;
};

/**
 * The one version every host updates to: the newest any host runs or has been offered on your channel (a phase on its
 * way to it). Never a downgrade: a host already past it is left alone. Installs that can't update themselves count for
 * what they run, never for an offer. Null when no host answered.
 */
export function targetVersion(hosts: readonly HostFacts[]): string | null {
  let best: string | null = null;
  for (const h of hosts) {
    if (!h.view) continue;
    const candidates = [h.view.version, ...(selfUpdates(h.view.installKind) ? [pendingOf(h.view)] : [])];
    for (const c of candidates) if (c && (!best || compareVersions(c, best) > 0)) best = c;
  }
  return best;
}

/** A host the card's Update reaches now: online, its copy answered, self-updating, behind the target, not already installing. */
export function canUpdate(h: HostFacts, target: string | null): boolean {
  if (!target || !h.online || !h.copy || !h.view || !selfUpdates(h.view.installKind)) return false;
  if (compareVersions(h.view.version, target) >= 0) return false;
  const k = h.view.phase.kind;
  return k !== "installing" && k !== "settling";
}

/** Update all shows when two hosts or more are behind and reachable. */
export const updateAllHosts = (hosts: readonly HostFacts[], target: string | null) => hosts.filter(h => canUpdate(h, target));

export type RowAction = "update" | "update-anyway" | "retry" | null;
export type HostRow = { hostId: string; label: string; tags: string[]; line: string; hint: string | null; action: RowAction; behind: boolean; tone: "plain" | "warning" | "muted"; loading?: boolean };

const INSTALLED_FROM = { git: "a Git checkout", directory: "a local folder", unknown: "a source Follow-up can't tell", npm: "npm", registry: "Paseo's plugin list" } as const;

/** "10:42" today, else "10:42 on 14 Dec". */
export function seenAt(at: number, now: number): string {
  const d = new Date(at), n = new Date(now);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return d.toDateString() === n.toDateString() ? hm : `${hm} on ${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`;
}

/** One host's row: its tags, its Follow-up line in its own updater's words, and the action that fits. */
export function hostRow(h: HostFacts, target: string | null, now: number, t: Tr, mode: UpdatesView["mode"] | null): HostRow {
  const tags = [...(h.here ? [t("settings.hosts.here")] : []), ...(h.assistant ? [t("settings.hosts.assistant")] : []), ...(!h.online ? [t("settings.hosts.offline")] : [])];
  const base = { hostId: h.hostId, label: h.label, tags, hint: null as string | null, action: null as RowAction, behind: false, tone: "plain" as HostRow["tone"] };
  if (!h.online) {
    const behind = !!(h.lastSeen && target && compareVersions(h.lastSeen.version, target) < 0);
    const seen = h.lastSeen ? t("settings.hosts.lastSeen", { version: h.lastSeen.version, time: seenAt(h.lastSeen.at, now) }) : t("settings.hosts.offlineLine");
    // U1: nothing is queued in the app; with Install automatically the host catches up by itself.
    return { ...base, tone: "muted", behind, line: behind && mode === "auto" ? `${seen} · ${t("settings.hosts.offlineAuto")}` : seen };
  }
  if (!h.copy) return { ...base, tone: "muted", line: t("settings.hosts.none"), hint: t("settings.hosts.noneHint", { host: h.label }) };
  const v = h.view;
  // Still asking that host: the card draws the loading set, and `line` names the wait for screen readers.
  if (!v) return { ...base, tone: "muted", loading: true, line: t("settings.hosts.reading") };
  // U7: an install that can't update itself says so and is never offered Update (Update all skips it).
  if (!selfUpdates(v.installKind)) return { ...base, tone: "muted", line: t("settings.hosts.pinned", { version: v.version, source: INSTALLED_FROM[v.installKind] }) };
  const p = v.phase;
  const goal = target ?? v.version;
  const behind = compareVersions(v.version, goal) < 0;
  if (behind) base.hint = switchLine(v.installKind);
  switch (p.kind) {
    case "installing": return { ...base, behind: true, line: t("settings.hosts.installing", { target: p.version }) };
    case "settling": return { ...base, line: t("settings.hosts.settling", { version: p.version, from: p.from }) };
    case "waiting": return { ...base, behind: true, action: "update-anyway",
      line: p.busy ? t("settings.hosts.waitingBusy", { version: v.version, target: p.version, busy: p.busy }) : t("settings.hosts.waiting", { version: v.version, target: p.version }) };
    // U5: a rollback stays visible on its row, never retried on its own.
    case "rolled-back": return { ...base, behind, tone: "warning", action: behind ? "retry" : null, line: t("settings.hosts.rolledBack", { version: v.version, target: p.version, reason: sentence(p.reason).replace(/\.$/, "") }) };
    case "install-failed": return { ...base, behind, tone: "warning", action: behind ? "retry" : null, line: t("settings.hosts.failed", { version: v.version, target: p.version, reason: sentence(p.reason).replace(/\.$/, "") }) };
    case "untrusted": return { ...base, behind, tone: "warning", line: t("settings.hosts.untrusted", { version: v.version, target: p.version }) };
    default: break;
  }
  if (behind) return { ...base, behind: true, action: "update", line: t("settings.hosts.ready", { version: v.version, target: goal }) };
  return { ...base, line: t("settings.hosts.current", { version: v.version }) };
}

/**
 * The summary for one copy (`here` is that copy's host). An offline host keeps the version and time the previous
 * summary had for it, so "when last seen" survives the app closing.
 */
export function hostsSeen(hosts: readonly HostFacts[], rows: readonly HostRow[], target: string | null, hereId: string, now: number): HostsSeen {
  return {
    at: now, target,
    hosts: hosts.slice(0, HOSTS_CARD_MAX).map((h, i) => ({
      id: h.hostId, label: h.label, here: h.hostId === hereId, online: h.online, assistant: h.assistant, followUp: h.copy || !!h.lastSeen,
      version: h.online ? h.view?.version ?? null : h.lastSeen?.version ?? null,
      seenAt: h.online ? (h.view ? now : null) : h.lastSeen?.at ?? null,
      state: (rows[i]?.line ?? "").slice(0, 400), behind: rows[i]?.behind ?? false,
    })),
  };
}

/** An offline host's last-seen version from a summary a copy keeps. */
export function lastSeenOf(seen: HostsSeen | null | undefined, hostId: string): { version: string; at: number } | null {
  const h = seen?.hosts.find(x => x.id === hostId);
  return h?.version && h.seenAt != null ? { version: h.version, at: h.seenAt } : null;
}

/**
 * The card's title when only this host's copy is on the page (the other went offline and its copy left): from what
 * this host last saw, the hosts with Follow-up, or null when it knew of fewer than two.
 */
export function seenFleetLine(seen: HostsSeen | null): { title: string; lines: string[] } | null {
  const fu = (seen?.hosts ?? []).filter(h => h.followUp);
  if (fu.length < 2) return null;
  return syncedLine({ synced: fu.map(h => h.label), older: [], offline: fu.filter(h => !h.here).map(h => h.label) });
}

/** How long a summary answers for the fleet before `updates_status` calls it old. */
export const HOSTS_SEEN_FRESH_MS = 24 * 3_600_000;

/** `updates_status`'s `hosts`: what the app last saw of every host, for an agent. Null with one host. */
export function hostsForAgent(seen: HostsSeen | null, now: number) {
  if (!seen || seen.hosts.length < 2) return null;
  return {
    asOf: new Date(seen.at).toISOString(),
    stale: cacheAge(now, seen.at) > HOSTS_SEEN_FRESH_MS,
    target: seen.target,
    hosts: seen.hosts.map(h => ({ label: h.label, here: h.here, online: h.online, assistant: h.assistant, followUp: h.followUp, version: h.version, state: h.state, behind: h.behind })),
    note: "Each host updates itself. install_update installs on this host only; another host's own agents call it there, or the developer presses Update on Settings → General's Hosts card.",
  };
}

/**
 * U8: `install_update { host }` names a host. This host (or none) installs as before; another host is refused with
 * how it gets the update, and nothing changes. A worker never reaches another host (fact 1).
 */
export function installHostRefusal(host: string | undefined, seen: HostsSeen | null): string | null {
  if (!host?.trim()) return null;
  const want = host.trim().toLowerCase();
  const hosts = seen?.hosts ?? [];
  const match = hosts.find(h => h.id.toLowerCase() === want || h.label.toLowerCase() === want);
  if (!match) {
    if (!hosts.length) return null; // one host (or the app never said): this host is the only one
    return `install_update: no host named "${host.trim()}". Hosts: ${hosts.map(h => h.label).join(", ")}. Nothing changed.`;
  }
  if (match.here) return null;
  if (!match.followUp) return `install_update: ${match.label} has no Follow-up. Add it from Paseo's Settings → ${match.label} → Plugins. Nothing changed.`;
  return `install_update: ${match.label} updates itself; this host can't install on it. Its own agents can call install_update there, or the developer presses Update on Settings → General's Hosts card. Nothing changed.`;
}
