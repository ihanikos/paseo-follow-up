import type { ReactNode } from "react";
import { useState } from "react";
import { SettingsSkeleton } from "./settings-skeleton";
import { ActivityLink, canOpenActivity } from "./activity-link";
import { useKept } from "./kept";
import { openLinkQuietly } from "./open-link";
import { View } from "react-native";
import { Pressable, Text } from "./text";
import { useSettings } from "@getpaseo/plugin/client";
import { useRoutedRpc as useRpc } from "./fleet";
import { displayPreferences } from "../shared/display";
import { OUTSIDE_RUNS_GUIDE, runNotice } from "../shared/outside-run";
import { READ_WORD } from "../shared/read";
import { Icon, SettingsAction, SettingsCard, SettingsSelect, SettingsSwitch, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useOptimisticSetting } from "./optimistic-setting";
import { agentSettingsRpc, dismissUpdateNoticeRpc, installUpdateRpc, retryMoveRpc, setUpdatesRpc, updatesRpc } from "../shared/contracts";
import { moveLine } from "../shared/plugin-move";
import { MODE_HINT, MODE_LABEL, REINSTALL_COMMAND, UPDATE_MODES, WHATS_NEW_LABEL, channelHint, checkedText, copyCommand, REVIEWED_LINE, npmMoveConfirm, selfUpdates, statusCopy, updatesChanged, updatesDisabledHint, versionMark, whatsNewHint, type StatusAction, type UpdateMode, type UpdatesChange, type UpdatesView } from "../shared/updates";
import type { SettingsCategory } from "../shared/settings-nav";
import type { Channel } from "../shared/version";
import { Button, errorText, space, SubmitScope, text, useNow, type Theme } from "./kit";
import { Spinner } from "./motion";
import { Disclosure } from "./settings-shell";
import { withAlpha } from "./theme";
import { Lined, MoreRow, Row, RowsCard, SettingsSection, SubBody, SubRow } from "./settings-rows";
import { OptionCard } from "./questions";
import { OptionList } from "./option-list";
import { ReleaseNotesSheet, VersionNotes, releaseNotesKey, updatesKey } from "./release-notes";
import { useInstalledVersion } from "./install-scope";
import { useSettingsSyncState } from "./settings-sync";
import { useText } from "./i18n";
import { seenFleetLine } from "../shared/hosts-card";
import { hoverTitle } from "./hover-title";
import { dateText } from "../shared/kept-intl";

export { updatesKey };

/** The server's updates view. Reading it never asks the registry; `check` does (rate-limited on the server). */
export function useUpdates(check?: "settings") {
  const read = useRpc(updatesRpc);
  useInstalledVersion();
  return useQuery({ queryKey: updatesKey, queryFn: () => read(check ? { check } : {}), staleTime: 60_000,
    // While installing, the plugin reloads under us: keep asking every few seconds until it's back.
    refetchInterval: q => { const k = (q.state.data as UpdatesView | undefined)?.phase.kind; return k === "installing" || k === "checking" ? 3000 : false; } });
}

const toneColor = (tone: "success" | "warning" | "muted", c: Theme["colors"]) => tone === "success" ? c.statusSuccess : tone === "warning" ? c.statusWarning : c.foregroundMuted;
/** Home's top line: an update to install (Tell me mode) or a rollback. One slot; the rollback wins. */
export function UpdateNotice({ theme, compact, openSettings }: { theme: Theme; compact: boolean; openSettings: (category?: SettingsCategory) => void }) {
  const c = theme.colors; const t = text(c);
  const query = useUpdates(); const cache = useQueryClient(); const toast = useToast(); const tr = useText();
  const dismiss = useRpc(dismissUpdateNoticeRpc); const install = useRpc(installUpdateRpc);
  const [confirm, setConfirm] = useState(false);
  const run = useMutation({ mutationFn: (fn: () => Promise<UpdatesView>) => fn(), onSuccess: v => cache.setQueryData(updatesKey, v), onError: e => toast.error(errorText(e)) });
  const n = query.data?.notice;
  if (!n) return null;
  const rolled = n.kind === "rolled-back";
  const listed = query.data?.catalog;
  const title = n.stayed ? tr("settings.pluginList.stayed", { version: n.version }) : rolled && listed ? tr("settings.pluginList.wentBack", { version: n.version, from: n.from ?? "" }) : rolled ? `Update to ${n.version} failed, rolled back` : `Follow-up ${n.version} is available`;
  const detail = n.stayed ? tr("settings.pluginList.stayedWhy") : rolled ? listed?.parked ? tr("settings.pluginList.onNpmForNow") : `You're on ${n.from} again. Nothing to do.` : `${listed ? `${REVIEWED_LINE} ` : ""}Installing reloads Follow-up for a few seconds.`;
  return <View accessibilityRole="summary" style={{ marginHorizontal: compact ? space(true).gutter : 24, marginTop: 8, marginBottom: 4, borderRadius: 8, borderWidth: 1,
    borderColor: rolled ? withAlpha(c.statusWarning, 0.6) : c.border, backgroundColor: c.surface1, paddingHorizontal: 12, paddingVertical: 10, gap: 8 }}>
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
      <View style={{ paddingTop: 2 }}><Icon name={n.stayed ? "TriangleAlert" : rolled ? "Undo2" : "CircleArrowUp"} size={15} color={rolled ? c.statusWarning : c.foregroundMuted} /></View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={t.label}>{title}</Text>
        <Text style={t.meta}>{confirm ? "Some agents are mid-turn. Open agent chats lose Follow-up's tools until you reopen them; their work and history are kept." : detail}</Text>
        {/* Details → : the Update check job on Follow-up activity, with why the install failed and when it tries again. */}
        {rolled && !n.stayed && <ActivityLink theme={theme} touch={compact} title="Details →" section="jobs" testID="follow-up-update-details" />}
      </View>
      <Pressable {...hoverTitle(rolled ? "Dismiss" : "Not now")} accessibilityRole="button" accessibilityLabel={rolled ? "Dismiss" : "Not now"} hitSlop={8} onPress={() => run.mutate(() => dismiss({ id: n.id }))}
        style={state => ({ width: compact ? 44 : 32, height: compact ? 44 : 32, marginTop: compact ? -12 : -6, marginRight: compact ? -12 : -8, alignItems: "center", justifyContent: "center", borderRadius: 6, backgroundColor: state.pressed ? c.surface2 : "transparent" })}>
        <Icon name="X" size={14} color={c.foregroundMuted} />
      </Pressable>
    </View>
    {/* A rolled-back notice has one way on: Details → above (Activity's Update check row), or, where Activity can't
        open, this button to Settings' update history. Never both. */}
    {(!rolled || n.stayed || !canOpenActivity()) && <View style={{ flexDirection: "row", gap: 8, paddingLeft: 25 }}>
      {rolled ? <Button title={n.stayed ? tr("settings.pluginList.stayedOpen") : "Details"} theme={theme} compact={compact} onPress={() => openSettings("general")} />
        : confirm ? <>
          <Button title="Install now" theme={theme} compact={compact} loading={run.isPending} onPress={() => run.mutate(() => install({ version: n.version, anyway: true }))} />
          <Button title="Cancel" kind="ghost" theme={theme} compact={compact} onPress={() => setConfirm(false)} />
        </> : <Button title="Install" theme={theme} compact={compact} loading={run.isPending} onPress={() => run.mutate(async () => { const v = await install({ version: n.version }); if (v.phase.kind === "waiting" && v.phase.busy) setConfirm(true); return v; })} />}
    </View>}
  </View>;
}

/** The reader's status alone (no provider catalog): Home's notice reads it without the Agents screen's heavier read. */
export const outsideRunsKey = ["follow-up", "outside-runs"];
export function useOutsideRuns() {
  const read = useRpc(agentSettingsRpc);
  return useQuery({ queryKey: outsideRunsKey, queryFn: async () => (await read({ catalog: false })).outsideRuns ?? null, staleTime: 5 * 60_000 });
}

/**
 * Home's one-time notice about another plugin's runs (shared/outside-run.ts runNotice): once per host, the first time
 * a run shows, and once when an unknown format stopped the reader. One notice slot: an update notice holds it first.
 * Settings opens Settings → Agents at the switch; Got it writes Display `notices_seen` (set_display covers it).
 */
export function OutsideRunsNotice({ theme, compact, openSettings }: { theme: Theme; compact: boolean; openSettings: (category?: SettingsCategory) => void }) {
  const status = useOutsideRuns(); const updates = useUpdates(); const toast = useToast();
  const display = useSettings(displayPreferences);
  const [closed, setClosed] = useState<string | null>(null);
  if (updates.data?.notice || display.status !== "ready") return null;
  const n = runNotice(status.data ?? undefined, display.values.notices_seen);
  if (!n || closed === n.key) return null;
  const gotIt = () => {
    setClosed(n.key);
    void Promise.resolve(display.save({ ...display.values, notices_seen: { ...display.values.notices_seen, [n.key]: new Date().toISOString().slice(0, 10) } }, display.revision))
      .catch(error => { setClosed(null); toast.error(`Couldn't save that: ${errorText(error)}`); });
  };
  return <RunNoticeView notice={n} theme={theme} compact={compact} onSettings={() => openSettings("agents")} onGotIt={gotIt} />;
}

/** The notice itself, from its words alone (the phone's native stand-in renders it: tests/native-render.test.ts). */
/**
 * `lead`: an action drawn first in the button row (Turn on, tools-turn-on-waits-for-a-person); `leadOnly` hides Settings
 * and Read while that action asks its own question, so the row holds only its answer.
 */
export function RunNoticeView({ notice: n, theme, compact, onSettings, onGotIt, lead, leadOnly, testID }: { notice: NonNullable<ReturnType<typeof runNotice>>; theme: Theme; compact: boolean; onSettings: () => void; onGotIt: () => void; lead?: ReactNode; leadOnly?: boolean; testID?: string }) {
  const c = theme.colors; const t = text(c);
  const warn = n.tone === "warning";
  return <View testID={testID} accessibilityRole="summary" style={{ marginHorizontal: compact ? space(true).gutter : 24, marginTop: 8, marginBottom: 4, borderRadius: 8, borderWidth: 1,
    borderColor: warn ? withAlpha(c.statusWarning, 0.6) : c.border, backgroundColor: c.surface1, paddingHorizontal: 12, paddingVertical: 10, gap: 8 }}>
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
      <View style={{ paddingTop: 2 }}><Icon name={warn ? "CircleAlert" : "ListChecks"} size={15} color={warn ? c.statusWarning : c.foregroundMuted} /></View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={t.label}>{n.title}</Text>
        <Text style={t.meta}>{n.detail}</Text>
      </View>
    </View>
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingLeft: 25 }}>
      {lead}
      {!leadOnly && <>
      {/* The format notice's switch is off and can't be turned on, so it points at the guide instead of Settings. */}
      {n.action === "guide"
        ? <Button title="How it works" theme={theme} compact={compact} accessibilityLabel={`How it works (opens the guide): ${n.title}`} onPress={() => openLinkQuietly(OUTSIDE_RUNS_GUIDE)} />
        : <Button title="Settings" theme={theme} compact={compact} accessibilityLabel={`Open Settings → Agents: ${n.title}`} onPress={onSettings} />}
      <Button title={READ_WORD} kind="ghost" theme={theme} compact={compact} accessibilityLabel={`${READ_WORD}: ${n.title}`} onPress={onGotIt} />
      </>}
    </View>
  </View>;
}

/** The first row of Settings → General: the version, how fresh that is, and what to do about it. */
function StatusCard({ view, theme, compact, onWhatsNew }: { view: UpdatesView; theme: Theme; compact: boolean; onWhatsNew: () => void }) {
  const c = theme.colors; const t = text(c);
  const now = useNow(30_000);
  const read = useRpc(updatesRpc); const install = useRpc(installUpdateRpc);
  const cache = useQueryClient(); const toast = useToast();
  const [confirm, setConfirm] = useState(false);
  const run = useMutation({ mutationFn: (fn: () => Promise<UpdatesView>) => fn(), onSuccess: v => cache.setQueryData(updatesKey, v), onError: e => toast.error(errorText(e)) });
  const s = statusCopy(view, now);
  const color = toneColor(s.tone, c);
  const p = view.phase;
  const version = "version" in p ? p.version : view.version;
  const act: Record<StatusAction, { title: string; onPress: () => void; icon?: string }> = {
    check: { title: "Check now", onPress: () => run.mutate(() => read({ check: "manual" })) },
    install: { title: "Install now", onPress: () => run.mutate(async () => { const v = await install({ version }); if (v.phase.kind === "waiting" && v.phase.busy) setConfirm(true); return v; }) },
    "install-anyway": { title: "Install now anyway", onPress: () => setConfirm(true) },
    retry: { title: "Try again", onPress: () => run.mutate(() => install({ version })) },
    "copy-details": { title: "Copy details", onPress: () => void copyText(`${s.title}\n${s.detail}`).then(() => toast.show("Copied"), () => toast.error("Couldn't copy")) },
    "copy-command": { title: "Copy install command", onPress: () => void copyText(copyCommand(version, view.installKind)).then(() => toast.show("Copied. Run it on the computer running Paseo."), () => toast.error("Couldn't copy")) },
    "copy-reinstall": { title: "Copy command", onPress: () => void copyText(REINSTALL_COMMAND).then(() => toast.show("Copied. Run it on the computer running Paseo."), () => toast.error("Couldn't copy")) },
    "view-npm": { title: "View on npm", onPress: () => openLinkQuietly(`https://www.npmjs.com/package/paseo-follow-up/v/${encodeURIComponent(version)}`) },
    "whats-new": { title: "What's new", onPress: onWhatsNew },
  };
  const checking = run.isPending && run.variables != null;
  const pending = view.pendingNotes;
  const look = { theme, compact };
  const words = confirm ? "Open agent chats lose Follow-up's tools until you reopen them. Their work and history are kept." : s.detail;
  return <View>
    <Row {...look} live title={s.title} mark={s.spinning ? <Spinner color={color} size={14} /> : <Icon name={s.icon} size={15} color={color} />} wide
      line={words} after={selfUpdates(view.installKind) ? `${checkedText(view.checkedAt, now)}.` : null}
      controls={confirm ? <>
        <Button title="Cancel" kind="ghost" theme={theme} compact={compact} onPress={() => setConfirm(false)} />
        <Button title="Install now" kind="primary" theme={theme} compact={compact} loading={run.isPending} onPress={() => run.mutate(() => install({ version, anyway: true }).finally(() => setConfirm(false)))} />
      </> : (s.primary || s.secondary.length > 0) && <>
        {[...s.secondary].reverse().map((a, i) => <Button key={a} title={act[a].title} kind={i === s.secondary.length - 1 && !s.primary ? "secondary" : "ghost"} theme={theme} compact={compact} loading={a === "check" && checking} onPress={act[a].onPress} />)}
        {s.primary && <Button title={act[s.primary].title} kind="primary" theme={theme} compact={compact} loading={run.isPending && s.primary === "install"} onPress={act[s.primary].onPress} />}
      </>} />
    {pending.length > 0 && (p.kind === "available" || p.kind === "waiting" || p.kind === "untrusted") && <SubBody {...look}>
      <Text style={t.small}>{`What's in ${pending[0]!.version}`}</Text>
      <VersionNotes note={pending[0]!} theme={theme} max={6} />
      {pending.length > 1 && <Text style={t.small}>{`and ${pending.length - 1} earlier version${pending.length === 2 ? "" : "s"} since yours`}</Text>}
    </SubBody>}
  </View>;
}

/** 2.0's one-time move to its new plugin id: one quiet line, with Try again after a rollback. Never a popup. */
function MoveLine({ view, theme, compact }: { view: UpdatesView; theme: Theme; compact: boolean }) {
  const c = theme.colors; const t = text(c);
  const retry = useRpc(retryMoveRpc); const cache = useQueryClient(); const toast = useToast();
  const run = useMutation({ mutationFn: () => retry({}), onSuccess: v => cache.setQueryData(updatesKey, v), onError: e => toast.error(errorText(e)) });
  const line = view.move ? moveLine(view.move) : null;
  if (!line || !view.move) return null;
  const failed = view.move.phase === "rolled-back" || view.move.phase === "failed";
  return <View style={{ flexDirection: compact ? "column" : "row", alignItems: compact ? "stretch" : "center", gap: 8, paddingHorizontal: 2 }}>
    <Text style={[t.small, { flex: compact ? undefined : 1, color: failed ? c.statusWarning : c.foregroundMuted }]}>{line}</Text>
    {failed && <Button title="Try again" kind="ghost" theme={theme} compact={compact} loading={run.isPending} onPress={() => run.mutate()} />}
  </View>;
}

/**
 * Move to npm, for a copy from Paseo's plugin list (invariant 468): the one way it leaves the list, said before it
 * happens. Its own row, not the channel: the channel is the same on every host, and this moves only this copy.
 */
function NpmMove({ view, theme, compact }: { view: UpdatesView; theme: Theme; compact: boolean }) {
  const c = theme.colors; const t = text(c); const tr = useText();
  const install = useRpc(installUpdateRpc); const cache = useQueryClient(); const toast = useToast();
  const [confirm, setConfirm] = useState(false);
  const run = useMutation({ mutationFn: () => install({ npm: true }), onSuccess: v => { setConfirm(false); cache.setQueryData(updatesKey, v); }, onError: e => toast.error(errorText(e)) });
  if (!confirm) return <SettingsAction label={tr("settings.pluginList.label")} hint={tr("settings.pluginList.hint")} actionLabel={tr("settings.pluginList.move")} onPress={() => setConfirm(true)} />;
  return <View testID="follow-up-npm-move"><SubmitScope enabled={!run.isPending} onSubmit={() => run.mutate()} style={{ paddingHorizontal: 16, paddingVertical: 12, gap: 10 }}>
    <View style={{ gap: 2 }}>
      <Text style={t.label}>{tr("settings.pluginList.moveTitle")}</Text>
      <Text style={t.meta}>{npmMoveConfirm(view)}</Text>
    </View>
    <View style={{ flexDirection: compact ? "column" : "row", gap: 8 }}>
      <Button title={tr("settings.pluginList.move")} kind="primary" shortcut theme={theme} compact={compact} loading={run.isPending} onPress={() => run.mutate()} />
      <Button title={tr("settings.pluginList.cancel")} kind="ghost" theme={theme} compact={compact} onPress={() => setConfirm(false)} />
    </View>
  </SubmitScope></View>;
}

const HISTORY_RESULT: Record<string, string> = { updated: "Updated", "rolled-back": "Rolled back", failed: "Failed", skipped: "Skipped" };
const stamp = (at: number) => { const d = new Date(at); return `${dateText(d, undefined, { day: "numeric", month: "short" })} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };

/**
 * Settings → General's updates: the status card (version, last check, Check now, what's available or went wrong),
 * the two settings, all release notes and the history. Opening it asks npm at most once a minute, never when Off.
 */
export function UpdatesSections({ theme, compact, hostLabel }: { theme: Theme; compact: boolean; hostLabel?: string }) {
  const c = theme.colors; const t = text(c);
  const query = useUpdates("settings");
  // the-hosts-card-updates-every-host-to-one-version (invariant 493): with two hosts or more the Hosts card above
  // lists every host; the status here is this host's, and the mode and channel are the same on every host (481).
  // With the other host offline its copy leaves the page; what this host last saw still says there are several.
  const fleet = useSettingsSyncState(); const tr = useText();
  const multi = !!hostLabel && (fleet.synced.length + fleet.older.length >= 2 || !!seenFleetLine(query.data?.hosts ?? null));
  const write = useRpc(setUpdatesRpc); const cache = useQueryClient(); const toast = useToast();
  // What's new: every version in one scroll, opened at the newest, from the status card or Release notes.
  const [sheet, setSheet] = useKept("updates:whats-new", false);
  // The What's new gate reads the switch from the release notes view, so a change refreshes that too.
  // a-click-draws-in-its-frame (invariant 1143): a switch or select here shows its new value in the click's frame.
  const save = useOptimisticSetting({ queryKey: updatesKey, write: (input: UpdatesChange) => write(input), apply: (v: UpdatesView, input: UpdatesChange) => ({ ...v, ...input }), onSuccess: (_v, input) => { if (input.enable_whats_new != null) void cache.invalidateQueries({ queryKey: releaseNotesKey }); } });
  const view = query.data;
  if (query.isLoading) return <SettingsSkeleton rows={2} control="select" c={c} label="Loading updates" />;
  if (!view) return <SettingsSection title="Updates" theme={theme} compact={compact}><Text accessibilityRole="alert" style={{ color: c.statusDanger }}>{query.error ? errorText(query.error) : "Couldn't load updates."}</Text></SettingsSection>;
  const updatable = selfUpdates(view.installKind);
  // The title names this host, so what is the same on every host says so.
  const everyHost = (hint: string) => !multi ? hint : `${hint} ${tr("settings.hosts.same")}`;
  const look = { theme, compact }, last = updatable ? view.history[0] : undefined;
  return <>
    <SettingsSection title={!multi ? tr("settings.updates.title") : tr("settings.hosts.updatesOn", { host: hostLabel })} theme={theme} compact={compact}>
      <RowsCard theme={theme}>
        <StatusCard view={view} theme={theme} compact={compact} onWhatsNew={() => setSheet(true)} />
        {/* Never hidden (invariant 469): an install that can't update itself shows both, disabled, with why. */}
        <Lined {...look}><SettingsSelect<UpdateMode> label={!multi ? "When a new version is out" : tr("settings.hosts.modeEvery")} hint={updatable ? MODE_HINT[view.mode] : updatesDisabledHint(view)} value={view.mode} disabled={!updatable}
          options={UPDATE_MODES.map(m => ({ value: m, label: MODE_LABEL[m] }))} onValueChange={mode => save.mutate({ mode })} /></Lined>
        <MoreRow {...look} id="updates.more" title={[tr(view.channel === "beta" ? "settings.updates.beta" : "settings.updates.stable"), view.enable_whats_new ? tr("settings.updates.whatsNew") : null, tr("settings.updates.notes")].filter(Boolean).join(" · ")}
          changed={updatesChanged(view)}>
          <Lined {...look} sub><SettingsSelect<Channel> label={tr("settings.updates.versions")} hint={updatable ? everyHost(channelHint(view)) : updatesDisabledHint(view)} value={view.channel} disabled={!updatable || !!view.catalog}
            options={[{ value: "stable", label: "Stable" }, { value: "beta", label: "Beta" }]}
            onValueChange={channel => save.mutate({ channel }, { onSuccess: () => toast.show(channel === "stable" ? "Switched to Stable. Nothing changes until a newer stable is out." : "Switched to Beta. The next check looks for betas.") })} /></Lined>
          {view.catalog && <Lined {...look} sub><NpmMove view={view} theme={theme} compact={compact} /></Lined>}
          {!view.catalog && view.installKind === "npm" && <Lined {...look} sub><SettingsAction label={tr("settings.pluginList.npmLabel")} hint={tr("settings.pluginList.npmHint")} actionLabel={tr("settings.pluginList.reviewedOnly")}
            onPress={() => void write({ reviewed_only: true }).then(v => { cache.setQueryData(updatesKey, v); toast.show(tr("settings.pluginList.reviewedOnlyDone")); }, e => toast.error(errorText(e)))} /></Lined>}
          <Lined {...look} sub><SettingsSwitch label={WHATS_NEW_LABEL} hint={everyHost(whatsNewHint(view.enable_whats_new))} value={view.enable_whats_new} onValueChange={enable_whats_new => save.mutate({ enable_whats_new })} /></Lined>
          {/* One row for both: See all opens every version's notes, and the row opens to what was installed when. */}
          <SubRow {...look} label={tr("settings.updates.notesAndPast")} hint={last && `${HISTORY_RESULT[last.result]} ${stamp(last.at)}`}
            below={last && <Disclosure id="updates.history" title={tr("settings.updates.past")} summary={`${last.from} → ${last.to}`} defaultOpen={false} theme={theme} compact={compact}>
              {view.history.slice(0, 10).map((h, i) => <View key={i} style={{ paddingHorizontal: compact ? 16 : 14, paddingVertical: 8, borderTopWidth: i ? 1 : 0, borderTopColor: c.border, gap: 2 }}>
                <Text style={t.meta}>{`${stamp(h.at)} · ${h.from} → ${h.to} · ${HISTORY_RESULT[h.result]}`}</Text>
                {h.reason && <Text style={t.small}>{h.reason}</Text>}
              </View>)}
            </Disclosure>}>
            <Button {...look} title={tr("settings.updates.seeAll")} onPress={() => setSheet(true)} />
          </SubRow>
        </MoreRow>
      </RowsCard>
      <MoveLine view={view} theme={theme} compact={compact} />
    </SettingsSection>
    {sheet && <ReleaseNotesSheet theme={theme} compact={compact} onClose={() => setSheet(false)} />}
  </>;
}

const SETUP_CARDS: { mode: UpdateMode; hint: string }[] = [
  { mode: "auto", hint: "Waits until your agents are idle. Rolls back if the new version fails." },
  { mode: "notify", hint: "Shows new stable versions on Home. You choose when to install." },
  { mode: "off", hint: "No checks. You can check from Settings → General." },
];
/**
 * Setup's Updates step: the same RPCs and controls as Settings → General, as radio cards. Reads without asking npm.
 * Saves on change; skipping it saves nothing, and Tell me applies until something is saved (invariant 1260).
 */
export function UpdatesStep({ theme, compact }: { theme: Theme; compact: boolean }) {
  const c = theme.colors; const t = text(c); const tr = useText();
  const query = useUpdates();
  const write = useRpc(setUpdatesRpc); const cache = useQueryClient(); const toast = useToast();
  const save = useOptimisticSetting({ queryKey: updatesKey, write: (input: { mode?: UpdateMode; channel?: Channel }) => write(input), apply: (v: UpdatesView, input: { mode?: UpdateMode; channel?: Channel }) => ({ ...v, ...input }) });
  const view = query.data;
  if (query.isLoading) return <SettingsSkeleton rows={1} control="none" c={c} label="Loading updates" />;
  if (!view) return <Text accessibilityRole="alert" style={[t.meta, { color: c.statusDanger }]}>{query.error ? errorText(query.error) : "Couldn't load updates."}</Text>;
  const updatable = selfUpdates(view.installKind);
  const why = updatable ? null : statusCopy(view, Date.now()).detail;
  return <View style={{ gap: 12 }}>
    {why && <Text style={t.meta}>{why}</Text>}
    <OptionList c={c} radio label="Updates">
      {SETUP_CARDS.map(card => <OptionCard key={card.mode} theme={theme} compact={compact} textRole="ui" label={MODE_LABEL[card.mode]} consequence={card.hint} recommended={updatable && card.mode === "auto"}
        selected={view.mode === card.mode} disabled={!updatable} onPress={() => view.mode !== card.mode && save.mutate({ mode: card.mode })} />)}
    </OptionList>
    <SettingsCard>
      <SettingsSelect<Channel> label="Channel" hint={updatable ? channelHint(view) : updatesDisabledHint(view)} value={view.channel} disabled={!updatable || !!view.catalog}
        options={[{ value: "stable", label: "Stable" }, { value: "beta", label: "Beta" }]} onValueChange={channel => save.mutate({ channel })} />
    </SettingsCard>
    {view.catalog && <Text style={t.small}>{tr("settings.pluginList.hint")}</Text>}
    <Text style={t.small}>Follow-up only installs versions npm confirms were built from github.com/tomgrin10/paseo-follow-up.</Text>
  </View>;
}

/**
 * The tiny version marker at the top of Home and the panel: just "v1.4.0-beta.34" in the muted caption, on desktop and
 * touch alike. Update state lives in Settings → General, which a tap opens (Release notes live there too); the
 * accessibility label still says it. Loading takes no width; a failed read shows nothing. `touch`: a 44pt box
 * (react-native-web ignores hitSlop).
 */
export function VersionMark({ theme, touch, openSettings }: { theme: Theme; touch: boolean; openSettings: (category?: SettingsCategory) => void }) {
  const c = theme.colors; const t = text(c, touch);
  const query = useUpdates();
  if (!query.data) return null;
  const mark = versionMark(query.data);
  const style = touch ? t.meta : t.small;
  const box = touch ? { minHeight: 44, paddingHorizontal: 10, justifyContent: "center" as const } : { paddingHorizontal: 4, paddingVertical: 4 };
  return <Pressable accessibilityRole="button" accessibilityLabel={mark.label} accessibilityHint="Opens Follow-up settings, General" hitSlop={touch ? undefined : 8}
    onPress={() => openSettings("general")} style={[box, { flexShrink: 1, minWidth: 0 }]}>
    {state => { const hover = !!(state as { hovered?: boolean }).hovered || state.pressed; const line = hover ? { color: c.foreground, textDecorationLine: "underline" as const } : null;
      return <Text numberOfLines={1} style={[style, line]}>{mark.version}</Text>; }}
  </Pressable>;
}
