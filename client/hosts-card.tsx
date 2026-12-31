import { useEffect, useState } from "react";
import { View } from "react-native";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { SettingsCard, useToast } from "@getpaseo/plugin/client/ui";
import { Text } from "./text";
import { Button, errorText, text, useNow, type Theme } from "./kit";
import { useText } from "./i18n";
import { SkeletonText, skeletonColor } from "./motion";
import { hostsSeenRpc, installUpdateRpc, updatesRpc } from "../shared/contracts";
import { canUpdate, goalOf, hostRow, hostsSeen, lastSeenOf, seenKey, sharedGoal, targetVersion, updateAllHosts, type HostFacts, type HostRow } from "../shared/hosts-card";
import type { UpdatesView } from "../shared/updates";
import { updatesKey } from "./release-notes";

/**
 * the-hosts-card-updates-every-host-to-one-version (AGENTS.md invariant 493). Settings → General's Hosts card with two
 * hosts or more: one row per host Paseo knows, in Paseo's order, each host's Follow-up version read from its own copy
 * (`follow.updates`, never asking npm), its updater's state, and Update / Update all to one version
 * (`targetVersion`), each sent to that host's own copy (`follow.install-update`). It hands every copy what it saw
 * (`follow.hosts-seen`) for `updates_status` and an offline host's "when last seen". It takes over Settings' top line
 * on General and holds the Assistant's row (invariant 478).
 */
export type CardHost = { hostId: string; label: string; online: boolean; rpc: PluginClientContext["rpc"] | null };
type Call = <I, O>(contract: unknown, input: I) => Promise<O>;
const callOf = (rpc: PluginClientContext["rpc"]) => rpc as unknown as Call;

/** What each copy was last handed, on `globalThis` (shared by every copy), so an idle page sends nothing again. */
const sentSummaries = (): Map<string, string> => ((globalThis as { __followUpHostsSeen?: Map<string, string> }).__followUpHostsSeen ??= new Map());
const keyOf = (hostId: string, own: boolean) => own ? updatesKey : ["follow-up", "hosts-card", hostId];

export function HostsCard({ hosts, ownId, assistantId, title, lines, notice, theme, compact }: {
  hosts: readonly CardHost[]; ownId: string; assistantId: string | null; title: string; lines: readonly { text: string; same: boolean }[]; notice: string | null; theme: Theme; compact: boolean;
}) {
  const tr = useText(); const toast = useToast(); const cache = useQueryClient(); const now = useNow(30_000);
  const c = theme.colors; const t = text(c, compact);
  const [busy, setBusy] = useState<string | null>(null);
  const reads = useQueries({ queries: hosts.map(h => ({
    queryKey: keyOf(h.hostId, h.hostId === ownId),
    queryFn: () => callOf(h.rpc!)<object, UpdatesView>(updatesRpc, {}),
    enabled: !!h.rpc && h.online,
    staleTime: 60_000,
    // While a host installs, it reloads under us: ask again every few seconds until it's back (as Settings' own card).
    refetchInterval: (q: { state: { data?: unknown } }) => { const k = (q.state.data as UpdatesView | undefined)?.phase.kind; return k === "installing" || k === "checking" ? 3000 : false; },
  })) });
  const ownView = reads[hosts.findIndex(h => h.hostId === ownId)]?.data as UpdatesView | undefined;
  const facts: HostFacts[] = hosts.map((h, i) => ({
    hostId: h.hostId, label: h.label, online: h.online, here: h.hostId === ownId, assistant: h.hostId === assistantId,
    copy: !!h.rpc, view: h.online ? (reads[i]?.data as UpdatesView | undefined) ?? null : null,
    lastSeen: lastSeenOf(ownView?.hosts, h.hostId),
  }));
  const target = targetVersion(facts);
  const rows = facts.map(f => hostRow(f, target, now, tr, ownView?.mode ?? null));
  const behind = updateAllHosts(facts, target);

  // Hand every online copy what the card sees, when it changed (its times aside).
  const summaryKey = JSON.stringify(rows.map(r => [r.hostId, r.line, r.behind])) + target;
  useEffect(() => {
    const at = Date.now();
    for (const h of hosts) {
      if (!h.rpc || !h.online || !reads.every((r, i) => !hosts[i]!.rpc || !hosts[i]!.online || r.data)) continue;
      const summary = hostsSeen(facts, rows, target, h.hostId, at);
      const k = seenKey(summary);
      if (sentSummaries().get(h.hostId) === k) continue;
      sentSummaries().set(h.hostId, k);
      void callOf(h.rpc)(hostsSeenRpc, summary).catch(() => sentSummaries().delete(h.hostId));
    }
  }, [summaryKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const install = async (h: CardHost, version: string, anyway: boolean) => {
    const view = await callOf(h.rpc!)<object, UpdatesView>(installUpdateRpc, { version, ...(anyway ? { anyway: true } : {}) });
    cache.setQueryData(keyOf(h.hostId, h.hostId === ownId), view);
    return view;
  };
  const act = (row: HostRow) => {
    const h = hosts.find(x => x.hostId === row.hostId); const f = facts.find(x => x.hostId === row.hostId);
    if (!h?.rpc || !f?.view || !target) return;
    const anyway = row.action === "update-anyway";
    // Every host lands on one version: Update now installs the target too, not an older one the host was waiting on.
    const version = goalOf(f, target) ?? target;
    setBusy(row.hostId);
    install(h, version, anyway)
      .then(() => toast.show(tr("settings.hosts.sent", { host: h.label, target: version }), { variant: "success" }))
      .catch(e => toast.error(errorText(e))).finally(() => setBusy(null));
  };
  const one = sharedGoal(behind, target);
  const updateAll = () => {
    if (!target) return;
    setBusy("all");
    Promise.allSettled(behind.map(f => install(hosts.find(h => h.hostId === f.hostId)!, goalOf(f, target) ?? target, false))).then(out => {
      const failed = out.find(o => o.status === "rejected") as PromiseRejectedResult | undefined;
      if (failed) toast.error(errorText(failed.reason)); else toast.show(one ? tr("settings.hosts.sentAll", { count: behind.length, target: one }) : tr("settings.hosts.sentAllOwn", { count: behind.length }), { variant: "success" });
    }).finally(() => setBusy(null));
  };
  const actionTitle = (a: HostRow["action"]) => a === "update" ? tr("settings.hosts.update") : a === "update-anyway" ? tr("settings.hosts.anyway") : tr("settings.hosts.retry");

  return <View testID="follow-up-hosts-card" style={{ gap: 10 }}>
    <View style={{ gap: 2, maxWidth: 680 }}>
      <Text accessibilityRole="header" style={t.label}>{title}</Text>
      {lines.map((l, i) => <Text key={i} testID={l.same ? "follow-up-settings-same" : undefined} style={t.meta}>{l.text}</Text>)}
      {!!notice && <Text testID="follow-up-settings-assistant-notice" style={[t.meta, { color: c.foreground }]}>{notice}</Text>}
    </View>
    <SettingsCard testID="follow-up-hosts-rows">
      {rows.map((r, i) => <View key={r.hostId} testID={`follow-up-hosts-row-${r.hostId}`}
        style={{ flexDirection: compact ? "column" : "row", alignItems: compact ? "stretch" : "center", gap: compact ? 8 : 12, paddingHorizontal: 16, paddingVertical: 12, borderTopWidth: i ? 1 : 0, borderTopColor: c.border }}>
        <View style={{ flex: compact ? undefined : 1, minWidth: 0, gap: 2 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 8 }}>
            <Text style={t.label}>{r.label}</Text>
            {/* Tags read as one quiet run after the name ("· You're here · The Assistant runs here"), never louder than it. */}
            {r.tags.length > 0 && <Text testID={`follow-up-hosts-tags-${r.hostId}`} style={t.meta}>{r.tags.map(tag => `· ${tag}`).join(" ")}</Text>}
          </View>
          {r.loading ? <View testID={`follow-up-hosts-line-${r.hostId}`} style={{ width: 160 }}><SkeletonText lines={1} lineHeight={t.meta.lineHeight} color={skeletonColor(c)} widths={["100%"]} label={r.line} /></View>
            : <Text testID={`follow-up-hosts-line-${r.hostId}`} style={[t.meta, r.tone === "warning" ? { color: c.statusWarning } : null]}>{r.line}</Text>}
          {!!r.hint && <Text style={t.small}>{r.hint}</Text>}
        </View>
        {r.action && canUpdate(facts[i]!, target) || r.action === "update-anyway"
          ? <Button testID={`follow-up-hosts-update-${r.hostId}`} theme={theme} compact={compact} kind={r.action === "update" && behind.length < 2 ? "primary" : "secondary"}
            title={actionTitle(r.action)} accessibilityLabel={r.action === "update" ? tr("settings.hosts.updateLabel", { host: r.label, target: goalOf(facts[i]!, target) ?? "" }) : undefined}
            accessibilityHint={r.action === "update-anyway" ? tr("settings.hosts.anywayHint") : undefined}
            loading={busy === r.hostId} disabled={!!busy} onPress={() => act(r)} />
          : null}
      </View>)}
    </SettingsCard>
    {behind.length >= 2 && target && <View style={{ flexDirection: compact ? "column" : "row", alignItems: compact ? "stretch" : "center", gap: compact ? 6 : 12 }}>
      <Button testID="follow-up-hosts-update-all" theme={theme} compact={compact} kind="primary" title={one ? tr("settings.hosts.updateAll", { target: one }) : tr("settings.hosts.updateAllOwn")} loading={busy === "all"} disabled={!!busy} onPress={updateAll} />
      <Text style={[t.meta, { flexShrink: 1 }]}>{tr("settings.hosts.updateAllHint", { count: behind.length })}</Text>
    </View>}
    <Text style={[t.small, { maxWidth: 680 }]}>{tr("settings.hosts.footer")}</Text>
  </View>;
}
