import { TurnOn } from "./tools-off";
import { turnOnWords } from "../shared/tools-off";
import { View } from "react-native";
import { SettingsSkeleton } from "./settings-skeleton";
import { Pressable, Text } from "./text";
import { OUTSIDE_RUNS_GUIDE, runsSettingsCopy } from "../shared/outside-run";
import { outsideRunsKey, useOutsideRuns } from "./updates";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useRoutedRpc as useRpc } from "./fleet";
import { useOptimisticSetting } from "./optimistic-setting";
import { openLink } from "./open-link";
import { SettingsAction, SettingsCard, SettingsSection, SettingsSelect, SettingsSwitch, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { agentSettingsRpc, setAgentSettingRpc, setFeatureRpc } from "../shared/contracts";
import { featuresKey } from "./features";
import { WAIT_HOST_NOTE, WAIT_NOT_ATTACHED, waitNote, waitSwitchCopy } from "../shared/wait";
import { hasSame, isJobRole, type AgentRole, type AgentSettingsView, type SavedRole } from "../shared/agent-settings";
import { defaultModeShown } from "../shared/launch-mode";
import { NO_PROMPT_MODE, SETTINGS_ORDER, isReset, resetEntry } from "../shared/job-rows";
import { providerNotes } from "../shared/provider-support";
import { useText } from "./i18n";
import { NAME_CHARS, NAME_WORDS } from "../shared/rename";
import { JobRows, agentSettingsKey, useAgentSettings, type JobExtra } from "./job-rows";
import { Button, errorText, text, type Theme } from "./kit";

export { agentSettingsKey } from "./job-rows";
/** Opens Follow-up's usage page (set by index.client.tsx, like PR stats' setOpenStats). */
let openUsagePage: (() => void) | null = null;
export function setOpenUsage(open: () => void): void { openUsagePage = open; }
const key = agentSettingsKey;
const DEFAULT = "__default";

type Role = AgentSettingsView["roles"][number];

/**
 * Settings → Agents: the same job rows as setup's step (client/job-rows.tsx), plus each row's More with
 * what only Settings has: permissions, limits, schedule and Reset to defaults. The provider catalog is read once when
 * this screen opens (cached on the server), never polled.
 */
export function AgentSettings({ theme, compact }: Pick<PluginSurfaceProps, "theme"> & { compact: boolean }) {
  const c = theme.colors; const t = text(c);
  const { query } = useAgentSettings();
  const data = query.data;
  // One block under the rows: what works on other providers, what needs Claude Code or Codex and what to do, then what
  // Paseo doesn't have (an-agent-on-any-provider-gets-follow-up; AI priority says its own case on its row).
  const tr = useText();
  const notes = data?.catalog ? providerNotes(data.catalog.providers, data.roles.find(r => r.role === "about")?.provider ?? null, tr) : null;
  const more: JobExtra = {
    // The toggle names what's inside, so nobody opens it to find out.
    label: r => r.role === "ranker" ? "Schedule, limits and reset" : isJobRole(r.role) ? "Limits and reset" : r.same ? null : "Permissions and reset",
    render: (r, save, busy) => <RoleMore r={r} save={save} busy={busy} theme={theme} compact={compact} invalid={!!data?.invalid.includes(r.role)} />,
  };
  const info = tr("settings.hints.ownAgents");
  return <SettingsSection title="Follow-up's own agents" info={info}>
    {/* One quiet link to what each job used (the usage page); no measured numbers here (decided: not now). */}
    {openUsagePage && <Pressable accessibilityRole="link" accessibilityLabel="What each one used: open Follow-up's usage" hitSlop={6} onPress={() => openUsagePage?.()}
      style={{ alignSelf: "flex-start", minHeight: compact ? 44 : 28, justifyContent: "center", paddingHorizontal: 4 }}>
      <Text style={[t.small, { color: c.accent }]}>What each one used →</Text>
    </Pressable>}
    <SettingsCard>
      <JobRows theme={theme} compact={compact} order={SETTINGS_ORDER} extra={more} />
    </SettingsCard>
    {!!notes?.length && <View style={{ gap: 4, paddingHorizontal: 4, maxWidth: 720 }}>
      {notes.map(line => <Text key={line} style={t.meta}>{line}</Text>)}
    </View>}
    {/* Turn on beside the reason, for a switch still off in Paseo's settings (tools-turn-on-waits-for-a-person). */}
    {data?.toolsOff?.filter(r => r.turnOn?.length).map(r => <View key={r.provider} style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, paddingHorizontal: 4, maxWidth: 720 }}>
      <Text style={t.meta}>{turnOnWords(r.turnOn ?? [], r.label, tr).what}</Text>
      <TurnOn row={r} theme={theme as Theme} compact={compact} />
    </View>)}
  </SettingsSection>;
}

/**
 * Settings → Agents → Wait for background jobs: one switch, on by default. Shares the Agents screen's query, so it
 * costs no extra read. When the switch is on but Wait isn't attached (the standalone plugin is installed, or the host
 * doesn't serve plugin tools), an amber alert under it says so and what to do; the hint stays. On Paseo 0.16 (reason
 * `host`) the card leads with "Paseo runs background jobs itself" and the switch only adds that guidance to sessions.
 */
export function WaitSettings({ theme }: Pick<PluginSurfaceProps, "theme">) {
  const c = theme.colors; const t = text(c);
  const read = useRpc(agentSettingsRpc); const write = useRpc(setFeatureRpc); const cache = useQueryClient(); const toast = useToast();
  const query = useQuery({ queryKey: key, queryFn: () => read({ catalog: true }), staleTime: 5 * 60_000 });
  // The feature's one switch (follow.set-feature, invariant 242), then the card re-reads its own view.
  // a-click-draws-in-its-frame (invariant 1143): the switch flips in the click's frame; the card re-reads its view after.
  const change = useOptimisticSetting({
    queryKey: key, write: (on: boolean) => write({ id: "wait", on }), reply: false,
    apply: (data: Awaited<ReturnType<typeof read>>, on: boolean) => data.wait ? { ...data, wait: { ...data.wait, enable_wait: on } } : data,
    onSuccess: (_value, on) => { void cache.invalidateQueries({ queryKey: featuresKey }); toast.show(`${waitSwitchCopy(query.data?.wait).title}: ${on ? "on" : "off"}`, { variant: "success" }); },
  });
  const wait = query.data?.wait;
  const note = wait ? waitNote(wait) : null;
  const copy = waitSwitchCopy(wait);
  // Drawn inside Settings → Agents → With your agents (2.9), so no section of its own.
  return <>
    {/* The card's place is kept while loading, so the Models section below doesn't jump. */}
    {query.isPending && <SettingsSkeleton rows={1} c={c} label="Loading the background jobs setting" />}
    {query.error && <SettingsCard><SettingsAction label="Couldn't load the background jobs setting" hint={errorText(query.error)} actionLabel="Retry" onPress={() => void query.refetch()} /></SettingsCard>}
    {wait && <SettingsCard>
      {/* Paseo 0.16 (reason "host"): what the host does comes first and stays whether the switch is on or off; it's
          information, not a problem, so no alert. */}
      {/* A note, not a setting (P3-21): muted meta text, the card's switch below is the setting. */}
      {wait.host && <Text style={[t.meta, { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4 }]}>{WAIT_HOST_NOTE}</Text>}
      <SettingsSwitch label={copy.title} hint={copy.hint} value={wait.enable_wait} onValueChange={value => change.mutate(value)} />
      {note && wait.enable_wait && wait.reason !== "host" && <Text accessibilityRole="alert" style={[t.meta, { color: c.statusWarning, paddingHorizontal: 16, paddingBottom: 12 }]}>{`${WAIT_NOT_ATTACHED} ${note}`}</Text>}
    </SettingsCard>}
  </>;
}

/**
 * Settings → Agents → "Show <plugin> runs" (docs/outside-runs.md, docs/progress.md): one switch, on by default, shown only
 * once a run file was seen on this host. Off: Follow-up stops reading it and drops every item and agent line from it; the
 * owner is untouched either way. An unknown format turns the switch off and disabled, and its hint says why. The hint's
 * link opens the guide page. Every word comes from the owner's name (runsSettingsCopy).
 */
export function OutsideRunsSettings({ theme }: Pick<PluginSurfaceProps, "theme">) {
  const c = theme.colors; const t = text(c);
  const read = useRpc(agentSettingsRpc); const write = useRpc(setFeatureRpc); const cache = useQueryClient(); const toast = useToast();
  const query = useQuery({ queryKey: key, queryFn: () => read({ catalog: true }), staleTime: 5 * 60_000 });
  // The feature's one switch (follow.set-feature, invariant 242), then the card re-reads its own view.
  const change = useMutation({
    mutationFn: (on: boolean) => write({ id: "progress", on }),
    onSuccess: async (_value, on) => {
      const value = await read({ catalog: true }); cache.setQueryData(key, value); cache.setQueryData(outsideRunsKey, value.outsideRuns ?? null); void cache.invalidateQueries({ queryKey: featuresKey });
      if (value.outsideRuns) toast.show(`${runsSettingsCopy(value.outsideRuns).label}: ${on ? "on" : "off"}`, { variant: "success" });
    },
    onError: error => toast.error(errorText(error)),
  });
  const status = query.data?.outsideRuns;
  if (!status?.seen) return null;
  const copy = runsSettingsCopy(status);
  return <SettingsSection title="Other plugins">
    <SettingsCard>
      <SettingsSwitch label={copy.label} hint={copy.hint} value={status.enabled && !status.unknownFormat} disabled={change.isPending || !!status.unknownFormat} onValueChange={value => change.mutate(value)} />
      <Pressable accessibilityRole="link" accessibilityLabel={`${copy.guide} (opens the guide)`} hitSlop={6} onPress={() => void openLink(OUTSIDE_RUNS_GUIDE).catch(() => toast.error("Couldn't open the link here"))}
        style={{ alignSelf: "flex-start", minHeight: 44, justifyContent: "center", paddingHorizontal: 16, paddingBottom: 4 }}>
        <Text style={[t.small, { color: c.accent }]}>{copy.guide}</Text>
      </Pressable>
    </SettingsCard>
  </SettingsSection>;
}

/** Under Questions while another plugin's runs show: each plugin's mode governs its own questions, and this says whose. */
export function OwnerQuestionLine({ theme }: Pick<PluginSurfaceProps, "theme">) {
  const t = text(theme.colors);
  const line = useOutsideRuns().data;
  const said = line ? runsSettingsCopy(line).questionLine : null;
  if (!said) return null;
  return <Text style={[t.meta, { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 12 }]}>{said}</Text>;
}

/** A row's More in Settings: permissions (Paseo agents), limits and schedule (jobs), and Reset to defaults. */
function RoleMore({ r, save, busy, theme, compact, invalid }: { r: Role; save: (entry: SavedRole | null) => void; busy: boolean; theme: Theme; compact: boolean; invalid: boolean }) {
  const tr = useText();
  const c = theme.colors; const t = text(c);
  const { query } = useAgentSettings();
  const catalog = query.data?.catalog?.providers ?? [];
  const role = r.role;
  const jobs = isJobRole(role);
  const current = catalog.find(p => p.id === r.provider);
  const base: SavedRole = { provider: r.provider, model: r.model, thinking: r.thinking, ...(jobs ? {} : { mode: r.mode }), ...(hasSame(role) ? { same: r.same } : {}),
    ...(jobs ? { dailyCap: r.dailyCap ?? undefined, maxPromptChars: r.maxPromptChars ?? undefined } : {}), ...(role === "ranker" ? { cadenceMinutes: r.cadenceMinutes ?? undefined } : {}),
    ...(role === "about" ? { renameWords: r.renameWords ?? undefined, renameChars: r.renameChars ?? undefined } : {}) };
  const set = (patch: SavedRole) => save({ ...base, ...patch });
  const modes = current?.modes ?? [];
  const modeDefault = modes.find(m => current && m.id === defaultModeShown(current));
  const modeLabel = (m: { id: string; label: string }) => NO_PROMPT_MODE[r.provider] === m.id ? `${m.label} · no prompts` : m.label;
  // Reset puts back the declared defaults, unless they can't run here: then the recommendation, with default limits.
  const reset = resetEntry(role, query.data?.catalog);
  const resetDone = isReset(r, query.data?.catalog);
  const schedule = role === "ranker" ? "limits and schedule" : jobs ? "limits" : "permissions";
  const resetText = reset.entry ? `Back to the recommended ${reset.label}, with the default ${schedule}.` : `Everything back to ${roleDefaultText(role)}, ${schedule} too.`;
  return <>
    {invalid && <Text style={[t.meta, { paddingHorizontal: 16, paddingTop: 10 }]}>Part of the saved setting wasn't valid, so its default is used.</Text>}
    {!jobs && !r.same && modes.length > 0 && <SettingsSelect label="Permissions" hint={tr("settings.hints.permissions")} value={r.mode ?? DEFAULT}
      options={[{ value: DEFAULT, label: modeDefault ? `Default (${modeLabel(modeDefault)})` : "Default" }, ...modes.map(m => ({ value: m.id, label: modeLabel(m) }))]} disabled={busy}
      onValueChange={value => set({ mode: value === DEFAULT ? null : value })} />}
    {role === "about" && <SettingsSelect label="Written ahead per day" hint={tr("settings.hints.summariesPerDay")}
      value={String(r.dailyCap ?? 60)} options={withCurrent([0, 20, 60, 120, 200], r.dailyCap ?? 60).map(n => ({ value: String(n), label: n === 0 ? "None" : String(n) }))} disabled={busy}
      onValueChange={value => set({ dailyCap: Number(value) })} />}
    {role === "about" && <SettingsSelect label="Rename title with AI: words" hint={tr("settings.hints.renameWords")}
      value={String(r.renameWords ?? NAME_WORDS.default)} disabled={busy}
      options={range(NAME_WORDS.min, NAME_WORDS.max).map(n => ({ value: String(n), label: `Up to ${n} words` }))}
      onValueChange={value => set({ renameWords: Number(value) })} />}
    {role === "about" && <SettingsSelect label="Rename title with AI: characters" value={String(r.renameChars ?? NAME_CHARS.default)} disabled={busy}
      options={withCurrent([NAME_CHARS.min, 30, 40, 50, 60, 80, 100, NAME_CHARS.max], r.renameChars ?? NAME_CHARS.default).map(n => ({ value: String(n), label: `Up to ${n} characters` }))}
      onValueChange={value => set({ renameChars: Number(value) })} />}
    {role === "ranker" && <SettingsSelect label="Ranks every" value={String(r.cadenceMinutes ?? 60)} disabled={busy}
      options={withCurrent([15, 30, 60, 120, 240], r.cadenceMinutes ?? 60).map(n => ({ value: String(n), label: n < 60 ? `${n} minutes` : n === 60 ? "Hour" : `${n / 60} hours` }))}
      onValueChange={value => set({ cadenceMinutes: Number(value) })} />}
    {role === "ranker" && <SettingsSelect label="At most per day" value={String(r.dailyCap ?? 24)} disabled={busy}
      options={withCurrent([6, 12, 24, 48, 96], r.dailyCap ?? 24).map(n => ({ value: String(n), label: String(n) }))}
      onValueChange={value => set({ dailyCap: Number(value) })} />}
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: compact ? 14 : 16, paddingVertical: 8, borderTopWidth: 1, borderTopColor: c.border }}>
      <Text style={[t.meta, { flex: 1 }]}>{resetText}</Text>
      <Button theme={theme} compact={compact} kind="ghost" title="Reset to defaults" disabled={busy || (resetDone && !invalid)} onPress={() => save(reset.entry)} />
    </View>
  </>;
}

const roleDefaultText = (role: AgentRole) => role === "recovery" ? "the main agent's setup" : role === "dispatch" ? "the Assistant's agent" : role === "overseer" ? "Claude, newest Opus" : role === "about" ? "Claude Haiku" : "Claude Sonnet, hourly";
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const withCurrent = (list: number[], value: number) => [...new Set([...list, value])].sort((a, b) => a - b);
