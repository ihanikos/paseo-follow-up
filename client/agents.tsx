import { TurnOn } from "./tools-off";
import { turnOnWords } from "../shared/tools-off";
import { View } from "react-native";
import { Text } from "./text";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsSection, SettingsSelect } from "@getpaseo/plugin/client/ui";
import { hasSame, isJobRole, type AgentRole, type AgentSettingsView, type SavedRole } from "../shared/agent-settings";
import { defaultModeShown } from "../shared/launch-mode";
import { NO_PROMPT_MODE, SETTINGS_ORDER, isReset, resetEntry } from "../shared/job-rows";
import { providerNotes } from "../shared/provider-support";
import { useText } from "./i18n";
import { NAME_CHARS, NAME_WORDS } from "../shared/rename";
import { JobRows, useAgentSettings, type JobExtra } from "./job-rows";
import { Button, text, type Theme } from "./kit";
import { Lined, RowsCard, SubBody, SubRow } from "./settings-rows";

export { agentSettingsKey } from "./job-rows";
/** Opens Follow-up's usage page (set by index.client.tsx, like PR stats' setOpenStats). */
let openUsagePage: (() => void) | null = null;
export function setOpenUsage(open: () => void): void { openUsagePage = open; }
const DEFAULT = "__default";

type Role = AgentSettingsView["roles"][number];

/**
 * Settings → Agents → Follow-up's own agents: one row each (client/job-rows.tsx, setup's step reads the same rows), its
 * model on it and the rest behind the model. The provider catalog is read once when this screen opens (cached on the
 * server), never polled. The last row leads to what they used.
 */
export function AgentSettings({ theme, compact, openUsage }: Pick<PluginSurfaceProps, "theme"> & { compact: boolean; openUsage?: () => void }) {
  const t = text(theme.colors, compact);
  const { query } = useAgentSettings();
  const data = query.data;
  // One block under the rows: what works on other providers, what needs Claude Code or Codex and what to do, then what
  // Paseo doesn't have (an-agent-on-any-provider-gets-follow-up; AI priority says its own case on its row).
  const tr = useText();
  const notes = data?.catalog ? providerNotes(data.catalog.providers, data.roles.find(r => r.role === "about")?.provider ?? null, tr) : null;
  const more: JobExtra = (r, save, busy) => <RoleMore r={r} save={save} busy={busy} theme={theme} compact={compact} invalid={!!data?.invalid.includes(r.role)} />;
  const usage = openUsage ?? openUsagePage;
  return <SettingsSection title="Follow-up's own agents" info={tr("settings.hints.ownAgents")}>
    <RowsCard theme={theme}>
      <JobRows theme={theme} compact={compact} order={SETTINGS_ORDER} extra={more} />
      {usage && <SubRow theme={theme} compact={compact} lead label={tr("settings.agents.whatFollowUpUsed")}><Button theme={theme} compact={compact} kind="ghost" title={tr("settings.agents.open")} onPress={usage} /></SubRow>}
    </RowsCard>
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

/** What only Settings has, under the pickers: permissions (Paseo agents), limits and schedule (jobs), and Reset to defaults. */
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
    {invalid && <SubBody theme={theme} compact={compact}><Text style={t.meta}>Part of the saved setting wasn't valid, so its default is used.</Text></SubBody>}
    {!jobs && !r.same && modes.length > 0 && <Lined theme={theme} compact={compact} sub><SettingsSelect label="Permissions" hint={tr("settings.hints.permissions")} value={r.mode ?? DEFAULT}
      options={[{ value: DEFAULT, label: modeDefault ? `Default (${modeLabel(modeDefault)})` : "Default" }, ...modes.map(m => ({ value: m.id, label: modeLabel(m) }))]} disabled={busy}
      onValueChange={value => set({ mode: value === DEFAULT ? null : value })} /></Lined>}
    {role === "about" && <Lined theme={theme} compact={compact} sub><SettingsSelect label="Written ahead per day" hint={tr("settings.hints.summariesPerDay")}
      value={String(r.dailyCap ?? 60)} options={withCurrent([0, 20, 60, 120, 200], r.dailyCap ?? 60).map(n => ({ value: String(n), label: n === 0 ? "None" : String(n) }))} disabled={busy}
      onValueChange={value => set({ dailyCap: Number(value) })} /></Lined>}
    {role === "about" && <Lined theme={theme} compact={compact} sub><SettingsSelect label="Rename title with AI: words" hint={tr("settings.hints.renameWords")}
      value={String(r.renameWords ?? NAME_WORDS.default)} disabled={busy}
      options={range(NAME_WORDS.min, NAME_WORDS.max).map(n => ({ value: String(n), label: `Up to ${n} words` }))}
      onValueChange={value => set({ renameWords: Number(value) })} /></Lined>}
    {role === "about" && <Lined theme={theme} compact={compact} sub><SettingsSelect label="Rename title with AI: characters" value={String(r.renameChars ?? NAME_CHARS.default)} disabled={busy}
      options={withCurrent([NAME_CHARS.min, 30, 40, 50, 60, 80, 100, NAME_CHARS.max], r.renameChars ?? NAME_CHARS.default).map(n => ({ value: String(n), label: `Up to ${n} characters` }))}
      onValueChange={value => set({ renameChars: Number(value) })} /></Lined>}
    {role === "ranker" && <Lined theme={theme} compact={compact} sub><SettingsSelect label="Ranks every" value={String(r.cadenceMinutes ?? 60)} disabled={busy}
      options={withCurrent([15, 30, 60, 120, 240], r.cadenceMinutes ?? 60).map(n => ({ value: String(n), label: n < 60 ? `${n} minutes` : n === 60 ? "Hour" : `${n / 60} hours` }))}
      onValueChange={value => set({ cadenceMinutes: Number(value) })} /></Lined>}
    {role === "ranker" && <Lined theme={theme} compact={compact} sub><SettingsSelect label="At most per day" value={String(r.dailyCap ?? 24)} disabled={busy}
      options={withCurrent([6, 12, 24, 48, 96], r.dailyCap ?? 24).map(n => ({ value: String(n), label: String(n) }))}
      onValueChange={value => set({ dailyCap: Number(value) })} /></Lined>}
    {!r.same && <SubRow theme={theme} compact={compact} unlisted label="Reset to defaults" hint={resetText}>
      <Button theme={theme} compact={compact} kind="ghost" title="Reset" accessibilityLabel="Reset to defaults" disabled={busy || (resetDone && !invalid)} onPress={() => save(reset.entry)} />
    </SubRow>}
  </>;
}

const roleDefaultText = (role: AgentRole) => role === "recovery" ? "the main agent's setup" : role === "dispatch" ? "the Assistant's agent" : role === "overseer" ? "Claude, newest Opus" : role === "about" ? "Claude Haiku" : "Claude Sonnet, hourly";
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const withCurrent = (list: number[], value: number) => [...new Set([...list, value])].sort((a, b) => a - b);
