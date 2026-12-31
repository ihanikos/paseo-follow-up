import { useState } from "react";
import { View } from "react-native";
import { useSettings } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsSelect, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { REVIEW_DAYS, REVIEW_FIRST, type ArchiveReviewSetting } from "../shared/archive-review";
import { agentSettingsRpc, followSettingsRpc, projectSettingsRpc, setFeatureRpc, setFollowSettingsRpc, setProjectTrackingRpc } from "../shared/contracts";
import { displayPreferences, trustBypassEnabled } from "../shared/display";
import { featureParts } from "../shared/features.mjs";
import { dateText } from "../shared/kept-intl";
import { applyFollowChange, autoSendWrites, mergeFollowWrites } from "../shared/onboarding";
import { OUTSIDE_RUNS_GUIDE, runsSettingsCopy } from "../shared/outside-run";
import { PAGE } from "../shared/paged";
import { QUESTION_MODES, QUESTION_MODE_RULES, questionPreferences, type QuestionMode } from "../shared/questions";
import { SECRET_LIFETIMES, secretLifetimeOf, type SecretLifetime } from "../shared/secret-requests";
import { DEFAULT_MAX_AUTO_SENDS, MAX_AUTO_SENDS_RANGE } from "../shared/send-decision";
import { workspaceRows, workspaceState, type WorkspaceSetting } from "../shared/settings-nav";
import { STILL_NEEDED_CHOICES, hideStillNeeded, stillNeededOf, stillNeededValues, type StillNeededAfter } from "../shared/still-needed";
import { WAIT_HOST_NOTE, WAIT_NOT_ATTACHED, waitNote, waitSwitchCopy } from "../shared/wait";
import { AgentSettings, agentSettingsKey } from "./agents";
import { FeatureSwitch, featuresKey, useFeature, useFeatures } from "./features";
import { Field } from "./field";
import { useRoutedRpc as useRpc } from "./fleet";
import { useText } from "./i18n";
import { Button, Switch, errorText, text, type Theme } from "./kit";
import { ClosedAsks } from "./closed-asks";
import { useOnboarding } from "./onboarding-read";
import { openLink } from "./open-link";
import { useOptimisticSetting } from "./optimistic-setting";
import { usePagedList } from "./paged-list";
import { Lined, MoreRow, OpenRow, RowsCard, SettingsSection, SubBody, SubRow, SwitchRow } from "./settings-rows";
import { SettingsSkeleton } from "./settings-skeleton";
import { Text } from "./text";
import { outsideRunsKey } from "./updates";

const STILL_NEEDED_KEYS = { "7d": "settings.questions.stillNeeded7d", "14d": "settings.questions.stillNeeded14d", "30d": "settings.questions.stillNeeded30d", "60d": "settings.questions.stillNeeded60d", never: "settings.questions.stillNeededNever" } as const;
const SECRET_LIFETIME_KEYS = { "1d": "settings.questions.secretLifetime1d", "7d": "settings.questions.secretLifetime7d", "30d": "settings.questions.secretLifetime30d", archive: "settings.questions.secretLifetimeArchive" } as const;
export const followKey = ["follow-up", "follow-settings"];
export const projectsKey = ["follow-up", "project-settings"];
const DEFAULT_DAYS = 3;
type Look = { theme: Theme; compact: boolean };

/**
 * Settings → Agents (docs/settings.md#agents): what Follow-up does by itself, most changed first, with what few people
 * change behind one fold; then its own agents, one row each. A switch with parts (Keep tasks moving) and a list with
 * exceptions (Follow every workspace) are one row that says how many differ and opens in place.
 */
export function AgentsCategory({ theme, compact, openUsage }: Look & { openUsage?: () => void }) {
  return <>
    <DoesSection theme={theme} compact={compact} />
    <AgentSettings theme={theme} compact={compact} openUsage={openUsage} />
  </>;
}

function useFollowSettings() {
  const read = useRpc(followSettingsRpc); const write = useRpc(setFollowSettingsRpc); const cache = useQueryClient();
  const query = useQuery({ queryKey: followKey, queryFn: () => read({}), refetchInterval: 30000 });
  // a-click-draws-in-its-frame (invariant 1143): every switch here shows its new value in the click's frame.
  const change = useOptimisticSetting({ queryKey: followKey, write, apply: (data: Awaited<ReturnType<typeof read>>, input: Parameters<typeof write>[0]) => applyFollowChange(data, input), onSuccess: () => void cache.invalidateQueries({ queryKey: projectsKey }) });
  return { query, change };
}
type Follow = ReturnType<typeof useFollowSettings>;
type FollowData = NonNullable<Follow["query"]["data"]>;

function DoesSection({ theme, compact }: Look) {
  const tr = useText(); const look = { theme, compact };
  const follow = useFollowSettings(), data = follow.query.data;
  // The switch just changed: ask whether the workspaces followed now change too (one auto-send control, 2.9).
  const [ask, setAsk] = useState<boolean | null>(null);
  const display = useSettings(displayPreferences), install = useOnboarding().data?.install ?? null;
  const questions = useSettings(questionPreferences);
  const saveError = (display.status === "ready" && display.saveError) || (questions.status === "ready" && questions.saveError) || null;
  return <SettingsSection title={tr("settings.agents.does")} info={tr("settings.following.followUpFollowsEveryWorkspaceSPR")} theme={theme} compact={compact}>
    {follow.query.isPending && <SettingsSkeleton rows={6} c={theme.colors} label={tr("settings.following.loadingFollowingSettings")} />}
    {!follow.query.isPending && <RowsCard theme={theme}>
      {follow.query.error && !data && <Lined {...look}><SettingsAction label={tr("settings.following.couldnTLoadFollowingSettings")} hint={errorText(follow.query.error)} actionLabel={tr("settings.following.retry")} onPress={() => void follow.query.refetch()} /></Lined>}
      {data && <FollowRow {...look} data={data} change={follow.change} />}
      {data && <SwitchRow {...look} lead slot label={tr("settings.following.sendFixesToAgentsOnTheirOwn")} hint={tr("settings.following.reviewCommentsConflictsAndFailedChecksGo")}
        value={data.enable_auto_sends_default}
        onChange={value => { follow.change.mutate({ enable_auto_sends_default: value }); setAsk(value); }} />}
      {data && ask !== null && <AlsoForFollowed {...look} value={ask} workspaces={data.workspaces} done={() => setAsk(null)}
        apply={inputs => { follow.change.mutate(mergeFollowWrites(inputs)); setAsk(null); }} />}
      <TasksRow {...look} />
      {display.status === "ready" && <>
        <SwitchRow {...look} lead slot label={tr("settings.agents.askAgentsToSayWhatTheyNeed")} hint={tr("settings.hints.briefNudge")}
          value={display.values.enable_brief_nudge} disabled={display.saving}
          onChange={enable_brief_nudge => void display.save({ ...display.values, enable_brief_nudge }, display.revision)} />
        <SwitchRow {...look} lead slot label={tr("settings.agents.approvePromptsForAgentsInBypassOr")} hint={tr("settings.agents.claudeCodeInBypassAndCodexIn")}
          value={trustBypassEnabled(display.values, install)} disabled={display.saving}
          onChange={enable_trust_bypass => void display.save({ ...display.values, enable_trust_bypass }, display.revision)} />
      </>}
      <QuestionRow {...look} settings={questions} />
      {data && <MoreRows {...look} data={data} change={follow.change} questions={questions} />}
    </RowsCard>}
    {!!saveError && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>{saveError}</Text>}
  </SettingsSection>;
}

/** Follow every workspace, and inside it only what is set differently; a search finds any project or workspace to set. */
function FollowRow({ theme, compact, data, change }: Look & { data: FollowData; change: Follow["change"] }) {
  const tr = useText(); const c = theme.colors; const t = text(c, compact); const look = { theme, compact };
  const toast = useToast(); const cache = useQueryClient();
  const read = useRpc(projectSettingsRpc); const write = useRpc(setProjectTrackingRpc);
  const query = useQuery({ queryKey: projectsKey, queryFn: () => read({}), refetchInterval: 15000 });
  const project = useOptimisticSetting({
    queryKey: projectsKey, write,
    apply: (old: Awaited<ReturnType<typeof read>>, input: Parameters<typeof write>[0]) => ({ ...old, projects: old.projects.map(p => p.id === input.projectId ? { ...p, enable_default_tracking: input.enable_default_tracking } : p) }),
    onSuccess: (value, input) => {
      const name = value.projects.find(p => p.id === input.projectId)?.name ?? "";
      toast.show(tr(input.enable_default_tracking ? "settings.projects.followingSWorkspaces" : "settings.projects.newWorkspacesWonTBeFollowed", { project: name }), { variant: "success" });
      void cache.invalidateQueries({ queryKey: ["follow-up", "overview"] }); void cache.invalidateQueries({ queryKey: ["follow-up", "workspace"] }); void cache.invalidateQueries({ queryKey: followKey });
    },
  });
  const every = data.enable_follow_every, auto = data.enable_auto_sends_default;
  const [q, setQ] = useState("");
  // What was changed here stays in the list until it is closed, so a row never leaves under the finger that set it.
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const touch = (id: string) => setTouched(old => new Set(old).add(id));
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const projects = query.data?.projects ?? [];
  const differs = projects.filter(p => p.enable_default_tracking !== every);
  const found = workspaceRows(data.workspaces, auto, q, Infinity);
  const rows = [
    ...projects.filter(p => words.length ? words.every(w => p.name.toLowerCase().includes(w)) : p.enable_default_tracking !== every || touched.has(p.id)).map(p => ({ project: p, workspace: null })),
    // Exceptions come first in the view, so without a search they are its head.
    ...found.rows.filter((w, i) => words.length || i < found.exceptions || touched.has(w.id)).map(w => ({ project: null, workspace: w })),
  ];
  const page = usePagedList({ items: rows, resetKey: q, size: PAGE.size, theme, compact, noun: "workspaces" });
  const count = differs.length + found.exceptions;
  const workspace = (w: { workspaceId: string; follow?: boolean; enable_auto_sends?: boolean }, said?: string) => { touch(w.workspaceId); change.mutate({ workspace: w }, { onSuccess: () => { if (said) toast.show(said, { variant: "success" }); } }); };
  return <OpenRow {...look} id="following.workspaces" title={tr("settings.following.followEveryWorkspace")} line={count ? tr("settings.following.differ", { count }) : tr("settings.following.newAndExistingWorkspacesExceptTheOnes")}
    controls={<Switch {...look} label="" accessibilityLabel={tr("settings.following.followEveryWorkspace")} value={every} onChange={value => change.mutate({ enable_follow_every: value })} />}>
    <SubBody {...look}>
      <Text style={t.meta}>{tr("settings.projects.withFollowEveryWorkspaceOnAProject")}</Text>
      <Field accessibilityLabel={tr("settings.workspaces.searchWorkspaces")} value={q} onChangeText={setQ} placeholder={tr("settings.workspaces.searchWorkspaces")} placeholderTextColor={c.foregroundMuted} autoCapitalize="none" autoCorrect={false}
        style={{ minHeight: compact ? 44 : 32, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, borderColor: c.border, color: c.foreground, fontSize: 13, backgroundColor: c.surface0 }} />
      {!rows.length && <Text style={t.meta}>{q.trim() ? tr("settings.workspaces.noWorkspaceMatches", { query: q.trim() }) : tr("settings.workspaces.none")}</Text>}
      {query.error && !query.data && <Button {...look} title={tr("settings.projects.couldnTLoadProjects")} onPress={() => void query.refetch()} />}
    </SubBody>
    {page.shown.map(row => row.project
      ? <SubRow {...look} key={row.project.id} label={row.project.name} hint={row.project.key.startsWith("remote:") ? row.project.key.slice(7) : row.project.path.split("/").filter(Boolean).slice(-2).join("/") || undefined}>
          <Switch {...look} label={tr("settings.projects.newOnes")} accessibilityLabel={row.project.name} value={row.project.enable_default_tracking} onChange={value => { touch(row.project.id); project.mutate({ projectId: row.project.id, enable_default_tracking: value }); }} />
        </SubRow>
      : <WorkspaceRow {...look} key={row.workspace.id} w={row.workspace} set={workspace} />)}
    {page.footer && <SubBody {...look} plain>{page.footer}</SubBody>}
  </OpenRow>;
}

function WorkspaceRow({ theme, compact, w, set }: Look & { w: WorkspaceSetting; set: (w: { workspaceId: string; follow?: boolean; enable_auto_sends?: boolean }, said?: string) => void }) {
  const tr = useText(); const look = { theme, compact };
  const followed = !w.optedOut && w.enable_tracking;
  const why = !followed ? null : w.parked ? tr("settings.workspaces.restingAutoSendWasPausedAndComes") : w.dormant ? tr("settings.workspaces.restingNothingIsSentUntilYouStart") : null;
  return <SubRow {...look} unlisted label={w.title} hint={why ?? workspaceState(w)} below={<View style={{ flexDirection: "row", flexWrap: "wrap", gap: compact ? 8 : 20 }}>
    <Switch {...look} label={tr("settings.workspaces.followThisWorkspace")} accessibilityLabel={`${w.title}: ${tr("settings.workspaces.followThisWorkspace")}`} value={followed}
      onChange={value => set({ workspaceId: w.id, follow: value }, tr(value ? "settings.workspaces.following" : "settings.workspaces.stoppedFollowing", { workspace: w.title }))} />
    {followed && <Switch {...look} label={tr("settings.workspaces.autoSend")} accessibilityLabel={`${w.title}: ${tr("settings.workspaces.autoSend")}`} value={w.enable_auto_sends} onChange={value => set({ workspaceId: w.id, enable_auto_sends: value })} />}
  </View>} />;
}

/**
 * After "Send fixes to agents" changes (one auto-send control, 2.9): the same value for the workspaces
 * followed now, only on the developer's yes. It says how many it changes; nothing changes for them until then.
 */
function AlsoForFollowed({ theme, compact, value, workspaces, apply, done }: Look & { value: boolean; workspaces: WorkspaceSetting[]; apply: (inputs: ReturnType<typeof autoSendWrites>) => void; done: () => void }) {
  const tr = useText(); const look = { theme, compact };
  const t = text(theme.colors, compact);
  const writes = autoSendWrites(value, workspaces).filter(w => w.workspace);
  if (!writes.length) return null;
  const n = writes.length;
  return <SubBody {...look}><View accessibilityRole="alert" style={{ gap: 8 }}>
    <Text style={t.body}>{tr("settings.following.applyToFollowed", { count: n })}</Text>
    <Text style={t.meta}>{value ? tr("settings.following.fixesWouldGoToTheirAgentsOn") : tr("settings.following.theirFixesWouldWaitForYourSend")}</Text>
    <View style={{ flexDirection: "row", gap: 8 }}>
      <Button {...look} kind="primary" title={tr("settings.following.changeFollowed", { count: n })} onPress={() => apply(writes)} />
      <Button {...look} kind="ghost" title={tr("settings.following.onlyNewOnes")} onPress={done} />
    </View>
  </View></SubBody>;
}

const PARTS = featureParts("tasks").map(p => p.id);

/** Keep tasks moving: one switch over its parts. A part someone turned off stays off, and the row says how many are. */
export function TasksRow({ theme, compact }: Look) {
  const tr = useText(); const look = { theme, compact };
  const tasks = useFeature("tasks"); const states = useFeatures().query.data?.features ?? [];
  // Just turned on: the parts' last answer is from while it was off, so it says nothing about them until the new one is in.
  const known = tasks.on && !tasks.busy;
  const off = known ? states.filter(s => PARTS.includes(s.id) && !s.on).length : 0;
  const title = tr("settings.agents.tasks");
  const part = { ...look, bare: true };
  return <OpenRow {...look} id="agents.tasks" testID="feature-switch-tasks" title={title} line={off ? tr("settings.agents.partsOff", { count: off }) : tr("settings.agents.tasksHint")} closed={!known}
    controls={<Switch {...look} label="" accessibilityLabel={title} value={tasks.on} onChange={tasks.set} />}>
    <FeatureSwitch id="task-nudges" look={part} />
    <FeatureSwitch id="task-updates" look={part} />
    <FeatureSwitch id="landed-closes" look={part} />
    <FeatureSwitch id="turn-dispositions" look={part} />
    <FeatureSwitch id="task-links" look={part} />
    <FeatureSwitch id="task-movers" look={part} />
    <FeatureSwitch id="parked-wakes" look={part} />
    <FeatureSwitch id="coordination" look={part} />
  </OpenRow>;
}

const useQuestionSettings = () => useSettings(questionPreferences);
type Questions = ReturnType<typeof useQuestionSettings>;

/** What agents do between asking a question and getting the answer. Applies to questions asked from now on. */
function QuestionRow({ theme, compact, settings }: Look & { settings: Questions }) {
  const tr = useText(); const toast = useToast(); const look = { theme, compact };
  if (settings.status === "loading") return null;
  if (settings.status !== "ready") return <>
    <Lined {...look}><SettingsAction label={tr("settings.questions.couldnTLoadTheQuestionMode")} hint={settings.error} actionLabel={tr("settings.questions.retry")} onPress={() => void settings.reload()} /></Lined>
    {settings.status === "invalid" && <Lined {...look}><SettingsAction label={tr("settings.questions.useTheDefaultWorkAround")} actionLabel={tr("settings.questions.reset")} disabled={settings.saving} onPress={() => void settings.reset()} /></Lined>}
  </>;
  return <><Lined {...look}><SettingsSelect<QuestionMode> label={tr("settings.questions.whileAQuestionIsOpen")} hint={QUESTION_MODE_RULES[settings.values.mode].hint} value={settings.values.mode} disabled={settings.saving}
    options={QUESTION_MODES.map(mode => ({ value: mode, label: QUESTION_MODE_RULES[mode].label }))}
    onValueChange={mode => { void settings.save({ ...settings.values, mode }, settings.revision).then(saved => { if (saved) toast.show(tr("settings.questions.questions", { mode: QUESTION_MODE_RULES[mode].label }), { variant: "success" }); }, () => undefined); }} /></Lined>
    <Lined {...look}><SettingsSelect<"ask" | "do"> label={tr("settings.questions.ownIdeas")} hint={tr("settings.questions.ownIdeasHint")} value={settings.values.own_ideas} disabled={settings.saving}
      options={[{ value: "ask", label: tr("settings.questions.ownIdeasAsk") }, { value: "do", label: tr("settings.questions.ownIdeasDo") }]}
      onValueChange={own_ideas => void settings.save({ ...settings.values, own_ideas }, settings.revision)} /></Lined></>;
}

/** What few people change. The fold's words are the values themselves, and it counts the ones that aren't as they came. */
export function MoreRows({ theme, compact, data, change, questions }: Look & { data: FollowData; change: Follow["change"]; questions: Questions }) {
  const tr = useText(); const toast = useToast(); const look = { theme, compact };
  const read = useRpc(agentSettingsRpc);
  const agents = useQuery({ queryKey: agentSettingsKey, queryFn: () => read({ catalog: true }), staleTime: 5 * 60_000 }).data;
  const days = data.activeWindowDays ?? DEFAULT_DAYS, atOnce = data.maxAutoSends ?? DEFAULT_MAX_AUTO_SENDS, review = data.archive_review ?? null;
  const q = questions.status === "ready" ? questions : null;
  const still = q && stillNeededOf(q.values.still_needed_after), life = q && secretLifetimeOf(q.values.secret_lifetime);
  const hiddenUntil = q && stillNeededValues(q.values, Date.now()).still_needed_hidden_until;
  const date = hiddenUntil && dateText(new Date(hiddenUntil), "en-US", { month: "short", day: "numeric" });
  const wait = agents?.wait, runs = agents?.outsideRuns?.seen ? agents.outsideRuns : null;
  const changed = [days !== DEFAULT_DAYS, atOnce !== DEFAULT_MAX_AUTO_SENDS, !!still && still !== "14d", !!life && life !== "30d", !!hiddenUntil, !!wait && !wait.enable_wait, !!runs && !runs.enabled, !!review].filter(Boolean).length;
  const title = [tr("settings.agents.moreFixes", { quiet: tr("settings.following.days", { count: days }), atOnce }),
    still && (still === "never" ? tr("settings.agents.moreTasksNever") : tr("settings.agents.moreTasks", { after: tr(STILL_NEEDED_KEYS[still]) })),
    life && (life === "archive" ? tr("settings.agents.moreSecretsArchive") : tr("settings.agents.moreSecrets", { for: tr(SECRET_LIFETIME_KEYS[life]) }))].filter(Boolean).join(" · ");
  const save = (patch: Partial<NonNullable<typeof q>["values"]>, said: string) => { if (q) void q.save({ ...q.values, ...patch }, q.revision).then(saved => { if (saved) toast.show(said, { variant: "success" }); }, () => undefined); };
  const setReview = (archive_review: ArchiveReviewSetting | null) => change.mutate({ archive_review });
  return <MoreRow {...look} id="agents.more" title={title} changed={changed}>
    <Lined {...look} sub><SettingsSelect label={tr("settings.following.pauseAutoSendAfter")} hint={tr("settings.following.ifAWorkspaceSAgentHasnT")} value={String(days)}
      options={[...new Set([1, 3, 7, 14, days])].sort((a, b) => a - b).map(d => ({ value: String(d), label: tr("settings.following.days", { count: d }) }))}
      onValueChange={value => change.mutate({ activeWindowDays: Number(value) })} /></Lined>
    <Lined {...look} sub><SettingsSelect label={tr("settings.following.repairsAtOnce")} hint={tr("settings.following.howManyRepairsFollowUpSendsOn")} value={String(atOnce)}
      options={Array.from({ length: MAX_AUTO_SENDS_RANGE.max - MAX_AUTO_SENDS_RANGE.min + 1 }, (_, i) => i + MAX_AUTO_SENDS_RANGE.min).map(n => ({ value: String(n), label: String(n) }))}
      onValueChange={value => change.mutate({ maxAutoSends: Number(value) })} /></Lined>
    {/* one-row-for-old-tasks (shared/still-needed.ts): when an untouched task joins Needs you's Still needed? row. */}
    {q && <Lined {...look} sub><SettingsSelect<StillNeededAfter> label={tr("settings.questions.stillNeeded")} hint={tr("settings.questions.stillNeededHint")} value={still!} disabled={q.saving}
      options={STILL_NEEDED_CHOICES.map(value => ({ value, label: tr(STILL_NEEDED_KEYS[value]) }))}
      onValueChange={still_needed_after => save({ still_needed_after, still_needed_hidden_until: null }, still_needed_after === "never" ? tr("settings.questions.stillNeededOff") : tr("settings.questions.stillNeededSaved", { after: tr(STILL_NEEDED_KEYS[still_needed_after]) }))} /></Lined>}
    {/* Hidden from the row's own x (the-still-needed-row-can-be-hidden): until when, and the way back. */}
    {q && date && <Lined {...look} sub><SettingsAction label={tr("settings.questions.stillNeededHidden", { date })} actionLabel={tr("settings.questions.stillNeededShow")} disabled={q.saving}
      onPress={() => save(hideStillNeeded(stillNeededValues(q.values, Date.now()), "show", Date.now()), tr("settings.questions.stillNeededShown"))} /></Lined>}
    {/* Asks Follow-up closed on a fact this week (shared/outdated-closes.ts), with Undo: here too, since a list of them alone never makes a Needs-you row. */}
    <ClosedAsks {...look} inset={compact ? 8 : 44} />
    {/* How long a secret pasted into an agent's request stays on disk (shared/secret-requests.ts). */}
    {q && <Lined {...look} sub><SettingsSelect<SecretLifetime> label={tr("settings.questions.secretFiles")} hint={tr("settings.questions.secretFilesHint")} value={life!} disabled={q.saving}
      options={SECRET_LIFETIMES.map(value => ({ value, label: tr(SECRET_LIFETIME_KEYS[value]) }))}
      onValueChange={secret_lifetime => save({ secret_lifetime }, tr("settings.questions.secretLifetimeSaved", { lifetime: tr(SECRET_LIFETIME_KEYS[secret_lifetime]) }))} /></Lined>}
    {/* The weekly archive review (shared/archive-review.ts): off until the developer picks a day and hour. */}
    <Lined {...look} sub><SettingsSelect label={tr("settings.following.archiveReview")} hint={data.review_blocked ?? tr("settings.following.archiveReviewHint")} value={review ? "weekly" : "off"}
      options={[{ value: "off", label: tr("settings.following.archiveReviewOff") }, { value: "weekly", label: tr("settings.following.archiveReviewWeekly") }]}
      onValueChange={v => setReview(v === "off" ? null : review ?? REVIEW_FIRST)} /></Lined>
    {review && <Lined {...look} sub><SettingsSelect label={tr("settings.following.archiveReviewDay")} value={review.day} options={REVIEW_DAYS.map(d => ({ value: d, label: d }))} onValueChange={day => setReview({ ...review, day: day as ArchiveReviewSetting["day"] })} /></Lined>}
    {review && <Lined {...look} sub><SettingsSelect label={tr("settings.following.archiveReviewHour")} value={String(review.hour)} options={Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: `${String(h).padStart(2, "0")}:00` }))} onValueChange={hour => setReview({ ...review, hour: Number(hour) })} /></Lined>}
    <WaitRow {...look} />
    <OutsideRunsRow {...look} />
  </MoreRow>;
}

/**
 * Whether agents hand long commands to the background (invariant 242's switch `wait`). On Paseo 0.15 Follow-up's own
 * Wait: when it is on but not attached (the standalone plugin, or a host without plugin tools), an alert says what to do.
 */
export function WaitRow({ theme, compact }: Look) {
  const c = theme.colors; const t = text(c, compact); const look = { theme, compact };
  const read = useRpc(agentSettingsRpc); const write = useRpc(setFeatureRpc); const cache = useQueryClient(); const toast = useToast();
  const query = useQuery({ queryKey: agentSettingsKey, queryFn: () => read({ catalog: true }), staleTime: 5 * 60_000 });
  // The feature's one switch (follow.set-feature), then the page re-reads its own view.
  const change = useOptimisticSetting({
    queryKey: agentSettingsKey, write: (on: boolean) => write({ id: "wait", on }), reply: false,
    apply: (data: Awaited<ReturnType<typeof read>>, on: boolean) => data.wait ? { ...data, wait: { ...data.wait, enable_wait: on } } : data,
    onSuccess: (_value, on) => { void cache.invalidateQueries({ queryKey: featuresKey }); toast.show(`${waitSwitchCopy(query.data?.wait).title}: ${on ? "on" : "off"}`, { variant: "success" }); },
  });
  const wait = query.data?.wait;
  if (!wait) return null;
  const copy = waitSwitchCopy(wait), host = !!wait.host, note = host ? WAIT_HOST_NOTE : waitNote(wait);
  return <SwitchRow {...look} label={copy.title} hint={copy.hint} below={host ? <Text style={t.meta}>{note}</Text> : note && wait.enable_wait ? <Text accessibilityRole="alert" style={[t.meta, { color: c.statusWarning }]}>{`${WAIT_NOT_ATTACHED} ${note}`}</Text> : null}
    value={wait.enable_wait} onChange={value => change.mutate(value)} />;
}

/**
 * "Show <plugin> runs" (docs/outside-runs.md, docs/progress.md): on by default, shown only once a run file was seen on
 * this host. Off: Follow-up stops reading it and drops every item and agent line from it; the owner is untouched either
 * way. An unknown format turns the switch off and disabled, and its hint says why. Every word comes from the owner's name.
 */
export function OutsideRunsRow({ theme, compact }: Look) {
  const c = theme.colors; const t = text(c, compact); const look = { theme, compact };
  const read = useRpc(agentSettingsRpc); const write = useRpc(setFeatureRpc); const cache = useQueryClient(); const toast = useToast();
  const query = useQuery({ queryKey: agentSettingsKey, queryFn: () => read({ catalog: true }), staleTime: 5 * 60_000 });
  const change = useOptimisticSetting({
    queryKey: agentSettingsKey, write: (on: boolean) => write({ id: "progress", on }), reply: false,
    apply: (data: Awaited<ReturnType<typeof read>>, on: boolean) => data.outsideRuns ? { ...data, outsideRuns: { ...data.outsideRuns, enabled: on } } : data,
    onSuccess: (_value, on) => {
      void read({ catalog: true }).then(value => { cache.setQueryData(agentSettingsKey, value); cache.setQueryData(outsideRunsKey, value.outsideRuns ?? null); }, () => undefined);
      void cache.invalidateQueries({ queryKey: featuresKey });
      if (query.data?.outsideRuns) toast.show(`${runsSettingsCopy(query.data.outsideRuns).label}: ${on ? "on" : "off"}`, { variant: "success" });
    },
  });
  const status = query.data?.outsideRuns;
  if (!status?.seen) return null;
  const copy = runsSettingsCopy(status);
  return <SwitchRow {...look} label={copy.label} hint={copy.hint} below={<View style={{ gap: 4, alignItems: "flex-start" }}>
    {copy.questionLine && <Text style={t.meta}>{copy.questionLine}</Text>}
    <Button {...look} kind="ghost" title={copy.guide} onPress={() => void openLink(OUTSIDE_RUNS_GUIDE).catch(() => toast.error("Couldn't open the link here"))} />
  </View>}
    value={status.enabled && !status.unknownFormat} disabled={!!status.unknownFormat} onChange={value => change.mutate(value)} />;
}
