import { STILL_NEEDED_CHOICES, hideStillNeeded, stillNeededOf, stillNeededValues, type StillNeededAfter } from "../shared/still-needed-setting";
import { english, type Tr } from "../shared/i18n";
import { SettingsSkeleton } from "./settings-skeleton";
import { useText } from "./i18n";
import { FeatureSwitch, useFeatureOn } from "./features";
import { useEffect, useState } from "react";
import { usePagedList } from "./paged-list";
import { PAGE } from "../shared/paged";
import { useViewSync, useViewVersion } from "./view-store";
import { View } from "react-native";
import { Pressable, Text } from "./text";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useSettings } from "@getpaseo/plugin/client";
import { useRoutedRpc as useRpc } from "./fleet";
import { Icon, SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch, useToast } from "@getpaseo/plugin/client/ui";
import { ADDS } from "./setup-dialog";
import { openLink } from "./open-link";
import { DATA_ACCESS_URL } from "../shared/github-setup";
import { ScrollView } from "./keyboard";
import { QUESTION_MODES, QUESTION_MODE_RULES, questionPreferences, type QuestionMode } from "../shared/questions";
import { SECRET_LIFETIMES, secretLifetimeOf, type SecretLifetime } from "../shared/secret-requests";
const STILL_NEEDED_KEYS = { "7d": "settings.questions.stillNeeded7d", "14d": "settings.questions.stillNeeded14d", "30d": "settings.questions.stillNeeded30d", "60d": "settings.questions.stillNeeded60d", never: "settings.questions.stillNeededNever" } as const;
const SECRET_LIFETIME_KEYS = { "1d": "settings.questions.secretLifetime1d", "7d": "settings.questions.secretLifetime7d", "30d": "settings.questions.secretLifetime30d", archive: "settings.questions.secretLifetimeArchive" } as const;
import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { followSettingsRpc, projectSettingsRpc, reportDestinationRpc, setFollowSettingsRpc, setProjectTrackingRpc, setReportDestinationRpc } from "../shared/contracts";
import { DEFAULT_MAX_AUTO_SENDS, MAX_AUTO_SENDS_RANGE } from "../shared/send-decision";
import { Button, Switch, bottomInset, errorText, space, text, type Theme } from "./kit";
import { applyFollowChange, autoSendWrites, mergeFollowWrites } from "../shared/onboarding";
import { useOptimisticSetting } from "./optimistic-setting";
import { AgentDisplaySwitches, DisplaySections, LanguageSection } from "./display";
import { WorksWellSection } from "./works-well";
import { ReviewerSettings } from "./reviewers";
import { AgentSettings, OutsideRunsSettings, OwnerQuestionLine, WaitSettings, agentSettingsKey } from "./agents";
import { ShippingSettings } from "./shipping";
import { MorningBriefCategory, briefSettingsKey, briefSourcesKey } from "./morning-brief-settings";
import type { SourcesView } from "../shared/brief-sources";
import { briefSummary, type BriefSettingsView } from "../shared/morning-brief";
import { PrStatsSettings } from "./pr-stats-settings";
import { IssueTriageSettings } from "./issue-triage-settings";
import { SlackSettings } from "./slack-settings";
import { PrsSettings } from "./prs-entry";
import { NewWorkCategory, newActionsKey, newSettingsKey } from "./new-settings";
import { newWorkSummary, type SettingsView as NewSettingsView } from "../shared/new-settings";
import type { DispatchAction } from "../shared/dispatch";
import { UpdatesSections, useUpdates } from "./updates";
import { generalSummary } from "../shared/updates";
import { BackHeader, CategoryList, CategoryTabs, Disclosure } from "./settings-shell";
import { useOnboarding } from "./onboarding";
import { setupEntry, type SetupEntry } from "../shared/onboarding";
import {
  categoryTitle, followingSummary, hasSavedCategory, projectsOpenByDefault, projectsSummary, readCategory, workspaceRows, workspaceState, workspacesOpenByDefault, workspacesSummary,
  writeCategory, type SettingsCategory, type WorkspaceSetting,
} from "../shared/settings-nav";
import type { AgentSettingsView } from "../shared/agent-settings";
import { jobRow, jobsHeader } from "../shared/job-rows";
import { Field } from "./field";
import { SettingsSearch } from "./settings-search";
import { SettingsHostBar } from "./settings-host";

const settingsKey = ["follow-up", "project-settings"];

/** What agents do between asking a question and getting the answer. Applies to questions asked from now on. */
export function QuestionSettings({ theme }: Pick<PluginSurfaceProps, "theme">) {
  const tr = useText();
  const c = theme.colors;
  const settings = useSettings(questionPreferences);
  const hiddenUntil = settings.status === "ready" ? stillNeededValues(settings.values, Date.now()).still_needed_hidden_until : null;
  const date = hiddenUntil && new Date(hiddenUntil).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const toast = useToast();
  const info = tr("settings.questions.agentsAskDecisionsTheyCanTMake");
  return <SettingsSection title={tr("settings.questions.withYourAgents")} info={tr("settings.questions.whatFollowUpTellsYourAgentsOr", { info: info })}>
    {settings.status === "loading" && <SettingsSkeleton rows={1} control="select" c={c} label={tr("settings.questions.loadingQuestionSettings")} />}
    {(settings.status === "error" || settings.status === "invalid") && <SettingsCard>
      <SettingsAction label={tr("settings.questions.couldnTLoadTheQuestionMode")} hint={settings.error} actionLabel={tr("settings.questions.retry")} onPress={() => void settings.reload()} />
      {settings.status === "invalid" && <SettingsAction label={tr("settings.questions.useTheDefaultWorkAround")} actionLabel={tr("settings.questions.reset")} disabled={settings.saving} onPress={() => void settings.reset()} />}
    </SettingsCard>}
    {settings.status === "ready" && <SettingsCard>
      <SettingsSelect<QuestionMode> label={tr("settings.questions.whileAQuestionIsOpen")} hint={QUESTION_MODE_RULES[settings.values.mode].hint} value={settings.values.mode} disabled={settings.saving}
        options={QUESTION_MODES.map(mode => ({ value: mode, label: QUESTION_MODE_RULES[mode].label }))}
        onValueChange={mode => { void settings.save({ ...settings.values, mode }, settings.revision).then(saved => { if (saved) toast.show(tr("settings.questions.questions", { mode: QUESTION_MODE_RULES[mode].label }), { variant: "success" }); }, () => undefined); }} />
      {/* How long a secret pasted into an agent's request stays on disk (shared/secret-requests.ts). */}
      <SettingsSelect<SecretLifetime> label={tr("settings.questions.secretFiles")} hint={tr("settings.questions.secretFilesHint")} value={secretLifetimeOf(settings.values.secret_lifetime)} disabled={settings.saving}
        options={SECRET_LIFETIMES.map(value => ({ value, label: tr(SECRET_LIFETIME_KEYS[value]) }))}
        onValueChange={secret_lifetime => { void settings.save({ ...settings.values, secret_lifetime }, settings.revision).then(saved => { if (saved) toast.show(tr("settings.questions.secretLifetimeSaved", { lifetime: tr(SECRET_LIFETIME_KEYS[secret_lifetime]) }), { variant: "success" }); }, () => undefined); }} />
      <OwnerQuestionLine theme={theme} />
      {/* one-row-for-old-tasks (shared/still-needed.ts): when an untouched task joins Needs you's Still needed? row. */}
      <SettingsSelect<StillNeededAfter> label={tr("settings.questions.stillNeeded")} hint={tr("settings.questions.stillNeededHint")} value={stillNeededOf(settings.values.still_needed_after)} disabled={settings.saving}
        options={STILL_NEEDED_CHOICES.map(value => ({ value, label: tr(STILL_NEEDED_KEYS[value]) }))}
        onValueChange={still_needed_after => { void settings.save({ ...settings.values, still_needed_after, still_needed_hidden_until: null }, settings.revision).then(saved => { if (saved) toast.show(still_needed_after === "never" ? tr("settings.questions.stillNeededOff") : tr("settings.questions.stillNeededSaved", { after: tr(STILL_NEEDED_KEYS[still_needed_after]) }), { variant: "success" }); }, () => undefined); }} />
      {/* Hidden from the row's own x (the-still-needed-row-can-be-hidden): until when, and the way back. */}
      {date && <SettingsAction label={tr("settings.questions.stillNeededHidden", { date })} actionLabel={tr("settings.questions.stillNeededShow")} disabled={settings.saving}
        onPress={() => void settings.save({ ...settings.values, ...hideStillNeeded(stillNeededValues(settings.values, Date.now()), "show", Date.now()) }, settings.revision).then(saved => { if (saved) toast.show(tr("settings.questions.stillNeededShown"), { variant: "success" }); }, () => undefined)} />}
    </SettingsCard>}
    {settings.status === "ready" && settings.saveError && <Text accessibilityRole="alert" style={{ color: c.statusDanger }}>{settings.saveError}</Text>}
    <AgentDisplaySwitches theme={theme} />
    <WaitSettings theme={theme} />
    <FeatureSwitch id="coordination" />
    <FeatureSwitch id="task-links" />
    <FeatureSwitch id="task-movers" />
    <FeatureSwitch id="task-wakes" />
    <FeatureSwitch id="task-nudges" />
    <FeatureSwitch id="landed-closes" />
    <FeatureSwitch id="turn-dispositions" />
    <FeatureSwitch id="parked-wakes" />
  </SettingsSection>;
}

const followKey = ["follow-up", "follow-settings"];

/**
 * Following: the three switches, then Projects and Workspaces as folds, then Advanced. Both lists are exceptions to "Follow every
 * workspace", so they stay next to it. Workspaces replaces the old 100-option select: search, exceptions first,
 * one row open at a time, 25 rows and "Show more".
 */
function FollowingCategory({ theme, compact }: { theme: Theme; compact: boolean }) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  const read = useRpc(followSettingsRpc); const write = useRpc(setFollowSettingsRpc); const cache = useQueryClient(); const toast = useToast();
  const query = useQuery({ queryKey: followKey, queryFn: () => read({}), refetchInterval: 30000 });
  // a-click-draws-in-its-frame (invariant 1143): every switch here shows its new value in the click's frame.
  const change = useOptimisticSetting({ queryKey: followKey, write, apply: (data: Awaited<ReturnType<typeof read>>, input: Parameters<typeof write>[0]) => applyFollowChange(data, input), onSuccess: () => void cache.invalidateQueries({ queryKey: settingsKey }) });
  const data = query.data;
  // The switch just changed: ask whether the workspaces followed now change too (one auto-send control, 2.9).
  const [ask, setAsk] = useState<boolean | null>(null);
  return <>
    <SettingsSection title={tr("settings.following.defaults")} info={tr("settings.following.followUpFollowsEveryWorkspaceSPR")}>
      {query.isPending && <SettingsSkeleton rows={2} c={c} label={tr("settings.following.loadingFollowingSettings")} />}
      {query.error && <SettingsCard><SettingsAction label={tr("settings.following.couldnTLoadFollowingSettings")} hint={errorText(query.error)} actionLabel={tr("settings.following.retry")} onPress={() => void query.refetch()} /></SettingsCard>}
      {data && <SettingsCard>
        <SettingsSwitch label={tr("settings.following.followEveryWorkspace")} hint={tr("settings.following.newAndExistingWorkspacesExceptTheOnes")} value={data.enable_follow_every}
          onValueChange={value => change.mutate({ enable_follow_every: value })} />
        <SettingsSwitch label={tr("settings.following.sendFixesToAgentsOnTheirOwn")} hint={tr("settings.following.reviewCommentsConflictsAndFailedChecksGo")} value={data.enable_auto_sends_default}
          onValueChange={value => { change.mutate({ enable_auto_sends_default: value }); setAsk(value); }} />
        {ask !== null && <AlsoForFollowed theme={theme} compact={compact} value={ask} workspaces={data.workspaces} busy={change.isPending} done={() => setAsk(null)}
          apply={inputs => { change.mutate(mergeFollowWrites(inputs)); setAsk(null); }} />}
      </SettingsCard>}
    </SettingsSection>
    <ProjectsFold theme={theme} compact={compact} />
    {data && (data.workspaces.length
      ? <WorkspacesFold theme={theme} compact={compact} all={data.workspaces} autoDefault={data.enable_auto_sends_default} busy={false}
        set={(workspace, label) => change.mutate({ workspace }, { onSuccess: () => { if (label) toast.show(label, { variant: "success" }); } })} />
      : <Text style={t.meta}>{tr("settings.following.workspacesAppearHereOnceTheyHaveAn")}</Text>)}
    {data && <AdvancedSection data={data} busy={false} set={input => change.mutate(input)} />}
  </>;
}

/**
 * After "Send fixes to agents on their own" changes (one auto-send control, 2.9): the same value for the workspaces
 * followed now, only on the developer's yes. It says how many it changes; nothing changes for them until then.
 */
function AlsoForFollowed({ theme, compact, value, workspaces, busy, apply, done }: { theme: Theme; compact: boolean; value: boolean; workspaces: WorkspaceSetting[]; busy: boolean;
  apply: (inputs: ReturnType<typeof autoSendWrites>) => void; done: () => void }) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  const writes = autoSendWrites(value, workspaces).filter(w => w.workspace);
  if (!writes.length) return null;
  const n = writes.length;
  return <View accessibilityRole="alert" style={{ gap: 8, paddingHorizontal: 16, paddingVertical: 12, borderTopWidth: 1, borderTopColor: c.border }}>
    <Text style={t.body}>{tr("settings.following.applyToFollowed", { count: n })}</Text>
    <Text style={t.meta}>{value ? tr("settings.following.fixesWouldGoToTheirAgentsOn") : tr("settings.following.theirFixesWouldWaitForYourSend")}</Text>
    <View style={{ flexDirection: "row", gap: 8 }}>
      <Button theme={theme} compact={compact} kind="primary" title={tr("settings.following.changeFollowed", { count: n })} disabled={busy} onPress={() => apply(writes)} />
      <Button theme={theme} compact={compact} kind="ghost" title={tr("settings.following.onlyNewOnes")} onPress={done} />
    </View>
  </View>;
}

/**
 * Following → Advanced (Q177): how long Auto-send keeps going without a message from the developer, and how many repairs
 * go out on their own at once. Last in Following so most developers never meet it. Both are the Following settings' own
 * fields (follow.set-follow-settings, set_follow_settings), so agents set them the same way.
 */
function AdvancedSection({ data, busy, set }: { data: { activeWindowDays?: number; maxAutoSends?: number }; busy: boolean; set: (input: { activeWindowDays?: number; maxAutoSends?: number }) => void }) {
  const tr = useText();
  const days = data.activeWindowDays ?? 3;
  const atOnce = data.maxAutoSends ?? DEFAULT_MAX_AUTO_SENDS;
  return <SettingsSection title={tr("settings.following.advanced")}>
    <SettingsCard>
      <SettingsSelect label={tr("settings.following.pauseAutoSendAfter")} hint={tr("settings.following.ifAWorkspaceSAgentHasnT")}
        value={String(days)} disabled={busy}
        options={[...new Set([1, 3, 7, 14, days])].sort((a, b) => a - b).map(d => ({ value: String(d), label: tr("settings.following.days", { count: d }) }))}
        onValueChange={value => set({ activeWindowDays: Number(value) })} />
      <SettingsSelect label={tr("settings.following.repairsAtOnce")} hint={tr("settings.following.howManyRepairsFollowUpSendsOn")}
        value={String(atOnce)} disabled={busy}
        options={Array.from({ length: MAX_AUTO_SENDS_RANGE.max - MAX_AUTO_SENDS_RANGE.min + 1 }, (_, i) => i + MAX_AUTO_SENDS_RANGE.min).map(n => ({ value: String(n), label: String(n) }))}
        onValueChange={value => set({ maxAutoSends: Number(value) })} />
    </SettingsCard>
  </SettingsSection>;
}

function ProjectsFold({ theme, compact }: { theme: Theme; compact: boolean }) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  const read = useRpc(projectSettingsRpc); const write = useRpc(setProjectTrackingRpc); const cache = useQueryClient(); const toast = useToast();
  const query = useQuery({ queryKey: settingsKey, queryFn: () => read({}), refetchInterval: 15000 });
  const change = useOptimisticSetting({
    queryKey: settingsKey, write,
    apply: (data: Awaited<ReturnType<typeof read>>, input: Parameters<typeof write>[0]) => ({ ...data, projects: data.projects.map(p => p.id === input.projectId ? { ...p, enable_default_tracking: input.enable_default_tracking } : p) }),
    onSuccess: (value, input) => {
      const project = value.projects.find(p => p.id === input.projectId);
      toast.show(input.enable_default_tracking ? tr("settings.projects.followingSWorkspaces", { project: project?.name ?? tr("settings.projects.theProject") }) : tr("settings.projects.newWorkspacesWonTBeFollowed", { project: project?.name ?? tr("settings.projects.project") }), { variant: "success" });
      void cache.invalidateQueries({ queryKey: ["follow-up", "overview"] }); void cache.invalidateQueries({ queryKey: ["follow-up", "workspace"] }); void cache.invalidateQueries({ queryKey: followKey });
    },
  });
  const projects = query.data?.projects;
  // A shared host lists hundreds of projects: pages (client/paged-list.tsx).
  const page = usePagedList({ items: projects ?? [], theme, compact, noun: "projects" });
  if (query.isPending) return <SettingsSkeleton rows={1} control="none" c={c} label={tr("settings.projects.loadingProjects")} />;
  if (query.error || !projects) return <SettingsCard><SettingsAction label={tr("settings.projects.couldnTLoadProjects")} hint={query.error ? errorText(query.error) : undefined} actionLabel={tr("settings.projects.retry")} onPress={() => void query.refetch()} /></SettingsCard>;
  if (!projects.length) return <Text style={t.meta}>{tr("settings.projects.projectsAppearHereOnceYouAddThem")}</Text>;
  return <Disclosure id="following.projects" title={tr("settings.projects.projects")} summary={projectsSummary(projects)} defaultOpen={projectsOpenByDefault(projects.length)} theme={theme} compact={compact}>
      <Text style={[t.meta, { paddingHorizontal: 14, paddingTop: 10 }]}>{tr("settings.projects.withFollowEveryWorkspaceOnAProject")}</Text>
      <View style={{ padding: 8 }}><SettingsCard>
        {page.shown.map(project => <SettingsSwitch key={project.id} label={project.name}
          hint={project.key.startsWith("remote:") ? project.key.slice(7) : project.path.split("/").filter(Boolean).slice(-2).join("/") || undefined}
          value={project.enable_default_tracking}
          onValueChange={value => change.mutate({ projectId: project.id, enable_default_tracking: value })} />)}
        {page.footer}
      </SettingsCard></View>
    </Disclosure>;
}

function WorkspacesFold({ theme, compact, all, autoDefault, busy, set }: { theme: Theme; compact: boolean; all: WorkspaceSetting[]; autoDefault: boolean; busy: boolean;
  set: (w: { workspaceId: string; follow?: boolean; enable_auto_sends?: boolean }, toast?: string) => void }) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  const [q, setQ] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  // Every match, paged (client/paged-list.tsx): "Show 25 more" used to add rows until all of them were drawn.
  const view = workspaceRows(all, autoDefault, q, Infinity);
  const page = usePagedList({ items: view.rows, resetKey: q, size: PAGE.size, theme, compact, noun: "workspaces" });
  return <Disclosure id="following.workspaces" title={tr("settings.workspaces.workspaces")} summary={workspacesSummary(all, autoDefault)} defaultOpen={workspacesOpenByDefault(view.exceptions)} theme={theme} compact={compact}>
    <View style={{ padding: 10, paddingBottom: 6 }}>
      <Field accessibilityLabel={tr("settings.workspaces.searchWorkspaces")} value={q} onChangeText={v => { setQ(v); setOpenId(null); }} placeholder={tr("settings.workspaces.searchWorkspaceTotal", { workspaceTotal: all.length })} placeholderTextColor={c.foregroundMuted}
        autoCapitalize="none" autoCorrect={false}
        style={{ minHeight: compact ? 44 : 32, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, borderColor: c.border, color: c.foreground, fontSize: 13, backgroundColor: c.surface0 }} />
    </View>
    {!view.rows.length && <Text style={[t.meta, { paddingHorizontal: 14, paddingBottom: 12 }]}>{tr("settings.workspaces.noWorkspaceMatches", { query: q.trim() })}</Text>}
    {page.shown.map(w => {
      const open = openId === w.id;
      const followed = !w.optedOut && w.enable_tracking;
      const exception = view.exceptions > 0 && (w.optedOut || !w.enable_tracking || (!w.parked && w.enable_auto_sends !== autoDefault));
      return <View key={w.id} style={{ borderTopWidth: 1, borderTopColor: c.border }}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} aria-expanded={open} accessibilityLabel={`${w.title}, ${workspaceState(w)}`} onPress={() => setOpenId(open ? null : w.id)}
          style={state => ({ flexDirection: "row", alignItems: "center", gap: 10, minHeight: compact ? 52 : 44, paddingHorizontal: compact ? 16 : 14, paddingVertical: compact ? 12 : 6, backgroundColor: state.pressed ? c.surface2 : (state as { hovered?: boolean }).hovered ? c.surface2 : "transparent" })}>
          <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
            <Text numberOfLines={1} style={t.body}>{w.title}</Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              {exception && <View accessibilityLabel={tr("settings.workspaces.exception")} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.statusWarning }} />}
              <Text numberOfLines={1} style={[t.meta, { flex: 1 }]}>{workspaceState(w)}</Text>
            </View>
          </View>
          <Icon name={open ? "ChevronUp" : "ChevronDown"} size={14} color={c.foregroundMuted} />
        </Pressable>
        {/* Compact rows: two switches under the open workspace, not two full settings rows. */}
        {open && <View style={{ paddingLeft: 14, paddingRight: 14, paddingBottom: 10, gap: 4 }}>
          <Switch theme={theme} compact={compact} label={tr("settings.workspaces.followThisWorkspace")} value={followed} disabled={busy}
            onChange={value => set({ workspaceId: w.id, follow: value }, value ? tr("settings.workspaces.following", { workspace: w.title }) : tr("settings.workspaces.stoppedFollowing", { workspace: w.title }))} />
          {followed && <Switch theme={theme} compact={compact} label={tr("settings.workspaces.autoSend")} hint={w.parked ? tr("settings.workspaces.restingAutoSendWasPausedAndComes") : w.dormant ? tr("settings.workspaces.restingNothingIsSentUntilYouStart") : undefined}
            value={w.enable_auto_sends} disabled={busy} onChange={value => set({ workspaceId: w.id, enable_auto_sends: value })} />}
        </View>}
      </View>;
    })}
    {page.footer}
  </Disclosure>;
}

/**
 * Agents: With your agents first (what Follow-up tells your agents or answers for them: the question mode, the nudge,
 * Wait for background jobs, approving prompts), then other plugins' runs, then Follow-up's own agents and what they used.
 */
function AgentsCategory({ theme, compact, openUsage }: { theme: Theme; compact: boolean; openUsage?: () => void }) {
  const tr = useText();
  return <>
    <QuestionSettings theme={theme} />
    <OutsideRunsSettings theme={theme} />
    <AgentSettings theme={theme} compact={compact} />
    <SlackSettings theme={theme} compact={compact} />
    {openUsage && <SettingsSection title={tr("settings.agents.usage")}>
      <SettingsCard><SettingsAction label={tr("settings.agents.whatFollowUpUsed")} hint={tr("settings.agents.theModelUsageFollowUpSOwn")} actionLabel={tr("settings.agents.open")} onPress={openUsage} /></SettingsCard>
    </SettingsSection>}
  </>;
}

/** Pull requests (2.9): the PR page's switch, how PRs ship, who reviews them, and stats; all of it was in Following and Reviewers. */
function PullRequestsCategory({ theme, compact }: { theme: Theme; compact: boolean }) {
  const tr = useText();
  return <>
    <PrsSettings theme={theme} compact={compact} />
    <IssueTriageSettings theme={theme} compact={compact} />
    <ShippingSettings theme={theme} compact={compact} />
    <SettingsSection title={tr("settings.reviewers.reviewerLists")} info={tr("settings.reviewers.whoAddReviewersAsksOnAPR")}><ReviewerSettings theme={theme} compact={compact} /></SettingsSection>
    <PrStatsSettings theme={theme} compact={compact} />
  </>;
}

/**
 * General: setup and the installed version with its release notes. Auto-update adds its Updates section here.
 * "Set up Follow-up again" is the first row, so it's on the first screen Settings opens on.
 */
function GeneralCategory({ theme, compact, setup, openReport, hostLabel }: { theme: Theme; compact: boolean; setup?: { entry: SetupEntry; open: () => void }; openReport?: () => void; hostLabel?: string }) {
  const tr = useText();
  return <>
    {setup && <SettingsSection title={tr("settings.general.setup")}>
      <SettingsCard><SettingsAction label={setup.entry.label} hint={setup.entry.hint} actionLabel={setup.entry.action} onPress={setup.open} /></SettingsCard>
    </SettingsSection>}
    {/* Works well with (shared/works-well.ts): setup's last step, here for people who finished setup; gone once installed. */}
    <WorksWellSection theme={theme} compact={compact} />
    <LanguageSection theme={theme} />
    <UpdatesSections theme={theme} compact={compact} hostLabel={hostLabel} />
    {/* What it changes and how to undo it (setup-says-what-it-changes, invariant 436): the welcome page's words, here for good. */}
    <SettingsSection title={tr("settings.general.whatFollowUpChanges")} info={tr("settings.hints.undoLine")}>
      <SettingsCard>
        <SettingsRow label={tr("settings.general.toYourAgents")} hint={ADDS[0].line} />
        <SettingsRow label={tr("settings.general.toYourChats")} hint={ADDS[1].line} />
        <SettingsRow label={tr("settings.general.toYourPullRequests")} hint={ADDS[2].line} />
        <SettingsAction label={tr("settings.general.dataAndAccess")} hint={tr("settings.general.exactlyWhatItReadsAndWritesAnd")} actionLabel={tr("settings.general.open")} onPress={() => void openLink(DATA_ACCESS_URL).catch(() => undefined)} />
      </SettingsCard>
    </SettingsSection>
    {/* Report an issue (docs/report-issue.md): findable where people look for it, next to the version and release notes. */}
    {openReport && <SettingsSection title={tr("settings.general.help")}>
      <HelpCard openReport={openReport} />
    </SettingsSection>}
    <DeveloperSection />
  </>;
}

const reportDestinationKey = ["follow-up", "report-destination"] as const;
/** Help's Report an issue: its hint says where reports go, so local mode never promises a GitHub issue (invariant 470). */
function HelpCard({ openReport }: { openReport: () => void }) {
  const tr = useText();
  const read = useRpc(reportDestinationRpc);
  const v = useQuery({ queryKey: reportDestinationKey, queryFn: () => read({}) }).data;
  const to = v?.workspaceId && v.available ? v.title : null;
  return <SettingsCard><SettingsAction label={tr("settings.help.reportAnIssue")} hint={!to ? tr("settings.hints.report") : tr("settings.hints.reportTo", { to })} actionLabel={tr("settings.help.report")} onPress={openReport} /></SettingsCard>;
}
const GITHUB = "github";
/**
 * General → Developer (invariant 470): where Follow-up's reports go. GitHub issues by default; a followed workspace on
 * this host turns each report into a private task there for its main agent. set_report_destination sets it too.
 */
function DeveloperSection() {
  const tr = useText();
  const read = useRpc(reportDestinationRpc); const write = useRpc(setReportDestinationRpc); const cache = useQueryClient(); const toast = useToast();
  const query = useQuery({ queryKey: reportDestinationKey, queryFn: () => read({}) });
  const change = useOptimisticSetting({
    queryKey: reportDestinationKey, write: (workspaceId: string | null) => write({ workspaceId }),
    apply: (data: Awaited<ReturnType<typeof read>>, workspaceId: string | null) => ({ ...data, workspaceId, available: true, title: data.workspaces.find(w => w.id === workspaceId)?.title ?? null }),
    onSuccess: value => { toast.show(value.workspaceId ? tr("settings.developer.reportsGoTo", { workspace: value.title ?? tr("settings.developer.thatWorkspace") }) : tr("settings.developer.reportsGoToGitHubIssues"), { variant: "success" }); },
  });
  const v = query.data;
  if (!v) return null;
  const value = v.workspaceId && v.available ? v.workspaceId : GITHUB;
  const options = [{ value: GITHUB, label: tr("settings.developer.gitHubIssues") }, ...v.workspaces.map(w => ({ value: w.id, label: w.title }))];
  // The default's words first: Settings search indexes the first one.
  const hint = !v.workspaceId
    ? tr("settings.developer.reportsBecomePublicIssuesAfterTheAgent")
    : v.available
      ? tr("settings.developer.eachReportBecomesAPrivateTaskIn")
      : tr("settings.developer.isnTFollowedAnyMoreSoReports", { workspace: v.title ?? tr("settings.developer.theWorkspaceYouPicked") });
  return <SettingsSection title={tr("settings.developer.developer")}>
    <SettingsCard>
      <SettingsSelect label={tr("settings.developer.sendFollowUpReportsTo")} hint={hint} value={value}
        options={options} onValueChange={next => change.mutate(next === GITHUB ? null : next)} />
    </SettingsCard>
  </SettingsSection>;
}

/** Agents' line says what the rows' header says (recommended or not); without the catalog, how many differ from defaults. */
function agentsSummary(agents: AgentSettingsView, changed: number, tr: Tr = english): string {
  if (agents.catalog?.providers.length && !agents.catalog.error) {
    const header = jobsHeader(agents.roles.map(r => jobRow(r, agents.catalog)), agents.catalog, false);
    if (header.action === "check") return tr("settings.agents.noProviderIsReady");
    // The same words as the rows' header, so the tab line and the card never disagree.
    return header.differ ? header.text.replace(/\.$/, "") : tr("settings.agents.allOnTheRecommendedModels");
  }
  return changed ? tr("settings.agents.ofChangedFromTheDefaults", { changed: changed, roleTotal: agents.roles.length }) : tr("settings.agents.everyAgentOnItsDefault");
}

/** Each category's one line, from data already loaded (never fetched for it). */
function useSummaries(): Partial<Record<SettingsCategory, string | null>> {
  const tr = useText();
  // skipToken: subscribe to what's cached (re-rendering when it arrives) without ever fetching for the summary.
  const follow = useQuery({ queryKey: followKey, queryFn: skipToken }).data as Parameters<typeof followingSummary>[0] | undefined;
  const agents = useQuery({ queryKey: agentSettingsKey, queryFn: skipToken }).data as AgentSettingsView | undefined;
  const changed = agents?.roles.filter(r => !r.isDefault).length ?? 0;
  // General's line reads the updates view (local files, no npm request), so the phone list shows it before a drill-in.
  const compassOn = useFeatureOn("compass");
  const updates = useUpdates().data;
  const brief = useQuery({ queryKey: briefSettingsKey, queryFn: skipToken }).data as BriefSettingsView | undefined;
  const sources = useQuery({ queryKey: briefSourcesKey, queryFn: skipToken }).data as SourcesView | undefined;
  const newActions = useQuery({ queryKey: newActionsKey, queryFn: skipToken }).data as { actions: DispatchAction[] } | undefined;
  const newSettings = useQuery({ queryKey: newSettingsKey, queryFn: skipToken }).data as NewSettingsView | undefined;
  return {
    general: updates ? generalSummary(updates) : null,
    following: follow ? followingSummary(follow) : null,
    // Pull requests (the reviewers id): the tab's blurb says what's there; reviewer lists alone would mislead.
    reviewers: null,
    agents: agents ? agentsSummary(agents, changed, tr) : null,
    // Compass off: the line says so, not when it would sweep.
    brief: !compassOn ? tr("settings.categories.off") : brief ? briefSummary(brief, Date.now(), sources?.line) : null,
    new: newWorkSummary(newActions?.actions ?? null, newSettings ?? null),
  };
}

/**
 * Follow-up's settings, in seven categories. Desktop: tabs under the host's own settings nav, the last one remembered
 * on this device. Phone: the category list, drilling in with a back row. Only the open category mounts, so only its
 * data loads.
 */

/** Settings → General → Help → Report an issue. */

export function FollowSettings({ theme, layout, host, openSetup, openReport, openSettings, openUsage, settingsCopy, category: only }: PluginSurfaceProps & { openSetup?: (resume?: boolean) => void; openReport?: () => void; openSettings?: (category: SettingsCategory) => void; openUsage?: () => void;
  /** This copy's key in the settings registry (client/settings-host.tsx): names the host with two hosts or more. */
  settingsCopy?: string;
  /** Paseo 0.16: this screen is one category, and Paseo's own tabs switch between them (client/settings-screens.ts). */
  category?: SettingsCategory }) {
  const compact = layout.compact;
  const c = theme.colors; const t = text(c, compact);
  // The category comes from device storage on every render, so the first paint is the localStorage cache and the
  // device document takes over when it loads, never the default in between.
  useViewSync(); useViewVersion();
  const category = only ?? readCategory();
  // A category screen remembers itself, so "Follow-up: settings" and the gear reopen the tab last shown on this device.
  useEffect(() => { if (only && readCategory() !== only) writeCategory(only); }, [only]);
  // The phone reopens in the last category, like desktop; before any pick it starts on the list. Until the developer
  // drills in or out, that follows storage too (the phone's document loads after the first paint).
  const [chosen, setDrilled] = useState<boolean | null>(null);
  const drilled = chosen ?? hasSavedCategory();
  const summaries = useSummaries();
  const pick = (id: SettingsCategory) => writeCategory(id);
  // "Set up Follow-up again" leads General, the first category: what it says depends on where setup stands.
  const onboarding = useOnboarding();
  const entry = setupEntry(onboarding.data);
  const setup = openSetup ? { entry, open: () => openSetup(entry.resume) } : undefined;
  const content = category === "general" ? <GeneralCategory theme={theme} compact={compact} setup={setup} openReport={openReport} hostLabel={host ? host.label.trim() || host.id : undefined} />
    : category === "following" ? <FollowingCategory theme={theme} compact={compact} />
    // Pull requests (the id is Reviewers' from before 2.9): the PR page, how PRs ship, reviewer lists and stats.
    : category === "reviewers" ? <PullRequestsCategory theme={theme} compact={compact} />
    : category === "agents" ? <AgentsCategory theme={theme} compact={compact} openUsage={openUsage} />
    : category === "brief" ? <MorningBriefCategory theme={theme} compact={compact} />
    // settings-link-lands-on-its-category: under Paseo's tabs the link opens the Agents screen; on 0.15 it picks the tab.
    : category === "new" ? <NewWorkCategory theme={theme} compact={compact} openAgents={() => openSettings ? openSettings("agents") : pick("agents")} />
    : <DisplaySections theme={theme} compact={compact} />;
  // Phones: the shared gutter and the bottom inset (the gesture bar), like every other Follow-up surface.
  const page = { padding: compact ? space(true).gutter : 24, gap: 18, maxWidth: 720, width: "100%" as const, alignSelf: "center" as const, paddingBottom: 40 };
  const line = summaries[category];
  // General's status card and the Agents card header say it already; their lines are for the phone list.
  const lead = line && category !== "general" && category !== "agents" ? <Text style={[t.meta, !only && !compact ? { marginTop: -6 } : null]}>{line}</Text> : null;
  // One category under Paseo's own tabs: no tabs, list or back row of Follow-up's own, and no column or gutter of its
  // own either. Paseo's plugin page scrolls and sets the width, so the category lines up with its tabs. The line sits
  // on the section titles' inset at a readable measure, and a section's worth of space parts the last card from
  // Paseo's own Details below.
  // Settings search (client/settings-search.tsx): one field on every category, searching all of them. Under Paseo's
  // tabs a pick opens the other category's own screen; with Follow-up's own tabs it picks the tab (and drills in on a phone).
  const openCategory = (id: SettingsCategory) => { if (only && openSettings) openSettings(id); else { pick(id); setDrilled(true); } };
  // settings-name-their-host (invariant 453): with two hosts or more, which host these settings are, and the others'.
  const hostBar = settingsCopy !== undefined ? <SettingsHostBar own={settingsCopy} host={host} category={only ?? (compact && !drilled ? null : category)} theme={theme} compact={compact} /> : null;
  if (only) return <View style={{ paddingTop: 12, paddingBottom: 40 }}>
    {hostBar && <View style={{ marginBottom: 14 }}>{hostBar}</View>}
    <SettingsSearch theme={theme} compact={compact} category={category} open={openCategory}>
      {lead && <View style={{ paddingHorizontal: 5, maxWidth: 680 }}>{lead}</View>}
      {content}
    </SettingsSearch>
  </View>;
  // The host's header sits right above: no extra top space on a phone.
  if (compact) return <ScrollView style={{ flex: 1, backgroundColor: c.surface0 }} contentContainerStyle={{ ...page, paddingTop: 4, ...bottomInset(true, 28) }}>
    {hostBar}
    <SettingsSearch theme={theme} compact={compact} category={drilled ? category : null} open={openCategory}>
      {drilled ? <>
        <BackHeader title={categoryTitle(category)} onBack={() => setDrilled(false)} theme={theme} />
        {content}
      </> : <CategoryList summaries={summaries} theme={theme} onOpen={id => { pick(id); setDrilled(true); }} />}
    </SettingsSearch>
  </ScrollView>;
  return <ScrollView style={{ flex: 1, backgroundColor: c.surface0 }} stickyHeaderIndices={[0]} contentContainerStyle={{ ...page, paddingTop: 0 }}>
    <View style={{ paddingTop: 24, backgroundColor: c.surface0 }}><CategoryTabs value={category} onChange={pick} theme={theme} /></View>
    {hostBar}
    <SettingsSearch theme={theme} compact={compact} category={category} open={openCategory}>
      {lead}
      {content}
    </SettingsSearch>
  </ScrollView>;
}
