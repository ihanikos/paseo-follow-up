import { english, type Tr } from "../shared/i18n";
import type { PluginClientContext, PluginSidebarItemContribution, PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useSettings } from "@getpaseo/plugin/client";
import { useRoutedRpc as useRpc } from "./fleet";
import { useQuery } from "@tanstack/react-query";
import { displayFeed, inboxListRpc, trustBypassRpc } from "../shared/contracts";
import { SettingsSkeleton } from "./settings-skeleton";
import { openFeed } from "./feeds";
import { SendToPaseoCard } from "./send-to-paseo";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useKeyBadge } from "./key-badge";
import { NEW_ACTION, SEARCH_ACTION } from "./anywhere-actions";
import { isMac, searchShortcutOf, searchShortcutOptions, type SearchShortcut , isDesktopApp, newShortcutHint, newShortcutOptions, newShortcutPreset, type NewShortcut} from "../shared/search-key";
import { useEffect, type ReactElement, type ReactNode } from "react";
import { Platform, View } from "react-native";
import { Text } from "./text";
import { sharedRead } from "./shared-read";
import { useFeatureOn } from "./features";
import { followUpRowOn, prBesideOn, trustBypassEnabled, DEFAULT_OPEN_WORKSPACE_ON, headerButtonOpens, type HeaderButtonOpens, displayPreferences, displayRpc, trustCountText, type OpenWorkspaceOn } from "../shared/display";
import { sidebarVisibility } from "./sidebar-visibility";
import { SidebarSetup } from "./sidebar-rows";
import { AgentsPillSetup } from "./agent-tree";
import { appVisible, onVisible } from "./visibility";
import { NEW_NAME } from "../shared/new-name";
import { useOnboarding } from "./onboarding-read";
import { isLanguageChoice, languageOptions, languageRowShown, localesNow, SAME_AS_PASEO } from "../shared/i18n";
import { useAppLocale, useText } from "./i18n";
import { recallLastKnown, registerLastKnown } from "./last-known";
import { ACTIVE_LABEL, ACTIVE_WINDOWS, activeWindows, type ActiveWindow } from "../shared/home-arrange";
import { type Display, subscribeDisplay, publishDisplay, type DisplayDoc, publishDisplayDoc, displayDoc, forgetDisplayDoc } from "./display-store";

/** Where the keys change on Paseo 0.20+. */
export const PASEO_SHORTCUTS_HINT = english("settings.display.changeTheKeyInPaseoSSettings");
/** A key set to None on Paseo 0.20+: picked here first, since Paseo's Settings → Shortcuts lists only keys that exist. */
export const PICK_THEN_PASEO_HINT = english("settings.display.pickAKeyHereThenChangeIt");

/** A Settings → Keyboard row for a key Paseo owns (Paseo 0.20+): its badge, and where to change it. No picker. */
function PaseoKeyRow({ label, hint, badge }: { label: string; hint: string; badge: ReactElement | null }) {
  return <KeyRow label={label} hint={hint}>{badge}</KeyRow>;
}
const KeyRow = SettingsRow;

/** R2's measurement, where it's cheap to look: how often agents stated what they need on a flagged turn. */
export function briefShareText(stats: { days: number; total: number; tool: number; structured: number; fallback: number } | undefined, tr: Tr = english): string {
  if (!stats) return "";
  if (!stats.total) return tr("settings.display.noFlaggedTurnsInTheLastDays", { days: stats.days });
  const pct = Math.round((stats.tool / stats.total) * 100);
  const rest = [stats.structured ? tr("settings.display.fromAPermissionPauseErrorOrPR", { structuredTurns: stats.structured }) : "", stats.fallback ? tr("settings.display.withNothingStated", { fallbackTurns: stats.fallback }) : ""].filter(Boolean).join(", ");
  return tr("settings.display.lastDaysAgentsStatedWhatTheyNeed", { days: stats.days, statedTurns: stats.tool, totalTurns: stats.total, percent: pct, details: rest ? ` ${rest[0].toUpperCase()}${rest.slice(1)}.` : "" });
}

function TrustCount({ theme, inCard = false }: Pick<PluginSurfaceProps, "theme"> & { inCard?: boolean }) {
  const read = useRpc(trustBypassRpc);
  const stats = useQuery({ queryKey: ["follow-up", "trust-bypass"], queryFn: () => read({}), refetchInterval: 60_000 });
  const text = trustCountText(stats.data);
  if (!text) return null;
  return <View style={inCard ? { paddingHorizontal: 16, paddingVertical: 10 } : { paddingHorizontal: 4 }}>
    <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>{text}</Text>
  </View>;
}

/**
 * The Overseer and AI priority switches, at the top of their cards in Settings → Agents. Same Display preferences as
 * before (enable_overseer, enable_ranker); only where they show moved.
 */
/**
 * Settings → Agents → With your agents (2.9): the two Display switches that act on agents, under the question mode.
 * Ask agents to say what they need (the nudge, an extra short turn) was in Chats & display; Approve prompts for agents in
 * Bypass or Full access (trust bypass, with how many it approved) was Following → Permissions. Same fields as before.
 * Trust bypass reads the install's default while unset (`trustBypassEnabled`: off on a fresh install, on for an upgrade).
 */
export function AgentDisplaySwitches({ theme }: Pick<PluginSurfaceProps, "theme">) {
  const tr = useText();
  const settings = useSettings(displayPreferences);
  const install = useOnboarding().data?.install ?? null;
  if (settings.status !== "ready") return null;
  const trust = trustBypassEnabled(settings.values, install);
  return <>
    <SettingsCard>
      <SettingsSwitch label={tr("settings.agents.askAgentsToSayWhatTheyNeed")} hint={tr("settings.hints.briefNudge")} value={settings.values.enable_brief_nudge} disabled={settings.saving || !settings.values.enable_inbox} onValueChange={enable_brief_nudge => void settings.save({ ...settings.values, enable_brief_nudge }, settings.revision)} />
      <SettingsSwitch label={tr("settings.agents.approvePromptsForAgentsInBypassOr")} hint={tr("settings.agents.claudeCodeInBypassAndCodexIn")} value={trust} disabled={settings.saving}
        onValueChange={enable_trust_bypass => void settings.save({ ...settings.values, enable_trust_bypass }, settings.revision)} />
      {trust && <TrustCount theme={theme} inCard />}
    </SettingsCard>
    {settings.saveError && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>{settings.saveError}</Text>}
  </>;
}

/**
 * Settings → General → Language (invariant 199): Follow-up's own language. Same as Paseo follows the app; any other
 * choice is only Follow-up's, so a language Paseo doesn't offer can still show here. Each language in its own name.
 */
export function LanguageSection({ theme }: Pick<PluginSurfaceProps, "theme">) {
  const settings = useSettings(displayPreferences);
  const t = useText();
  const app = useAppLocale();
  // With English the only language, a picker has one real choice: no row (the setting and set_display still exist).
  if (settings.status !== "ready" || !languageRowShown()) return null;
  const locales = localesNow();
  const value = isLanguageChoice(settings.values.language, locales) ? settings.values.language : SAME_AS_PASEO;
  return <SettingsSection title={t("settings.language.title")}>
    <SettingsCard>
      <SettingsSelect label={t("settings.language.label")} hint={t("settings.language.hint")} value={value} options={languageOptions(t, locales, app)} disabled={settings.saving}
        onValueChange={(language: string) => void settings.save({ ...settings.values, language }, settings.revision)} />
    </SettingsCard>
    {settings.saveError && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>{settings.saveError}</Text>}
  </SettingsSection>;
}

/** The Chats & display tab: In your chats, Where it shows, Opening and Keyboard (what each switch touches). */
export function DisplaySections({ theme, compact = false }: Pick<PluginSurfaceProps, "theme"> & { compact?: boolean }) {
  const tr = useText(); const prsOn = useFeatureOn("prs");
  const settings = useSettings(displayPreferences);
  const list = useRpc(inboxListRpc);
  const share = useQuery({ queryKey: ["follow-up", "brief-share"], queryFn: () => list({}), refetchInterval: 60_000 });
  const values = settings.status === "ready" ? settings.values : undefined;
  useEffect(() => {
    if (values !== undefined) publishDisplay(values);
  }, [values]);

  // keys-are-paseo-actions-on-0-20: on Paseo 0.20+ the keys are Paseo's actions, changed in its Settings → Shortcuts.
  const searchBadge = useKeyBadge(SEARCH_ACTION);
  const newBadge = useKeyBadge(NEW_ACTION);
  const paseoKeys = !!searchBadge;
  // A key Paseo owns: its action has a binding, which a None pick doesn't register.
  const searchOwned = paseoKeys && settings.status === "ready" && searchShortcutOf(settings.values.search_shortcut) !== "none";
  const newOwned = !!newBadge && settings.status === "ready" && newShortcutPreset(settings.values.new_shortcut, isDesktopApp()) !== "none";
  if (settings.status === "loading") return <SettingsSkeleton rows={3} c={theme.colors} label={tr("settings.display.loadingDisplaySettings")} />;
  if (settings.status !== "ready") return (
    <View style={{ gap: 12 }}>
      <Text style={{ color: theme.colors.statusDanger }}>{settings.error}</Text>
      <SettingsCard>
        <SettingsAction label={tr("settings.display.tryLoadingTheSavedSettingsAgain")} actionLabel={tr("settings.display.retry")} onPress={() => void settings.reload()} />
        {settings.status === "invalid" && <SettingsAction label={tr("settings.display.replaceInvalidDisplaySettingsWithDefaults")} actionLabel={tr("settings.display.reset")} disabled={settings.saving} onPress={() => void settings.reset()} />}

      </SettingsCard>
      {settings.saveError && <Text style={{ color: theme.colors.statusDanger }}>{settings.saveError}</Text>}
    </View>
  );

  const save = (patch: Partial<Display>) => void settings.save({ ...settings.values, ...patch }, settings.revision);
  return (
    <>
    <SettingsSection title={tr("settings.display.inYourChats")} info={tr("settings.display.whatFollowUpAddsToYourAgents")}>
      <SettingsCard>
        <SettingsSwitch label={tr("settings.display.pillAboveTheMessageBox")} hint={tr("settings.display.showsOnlyWhileThatAgentOrIts")} value={settings.values.enable_composer_pill} disabled={settings.saving} onValueChange={(enable_composer_pill) => save({ enable_composer_pill })} />
        <SettingsSwitch label={tr("settings.display.cardsInChats")} hint={tr("settings.display.theCardAtTheEndOfA")} value={settings.values.enable_chat_cards} disabled={settings.saving} onValueChange={(enable_chat_cards) => save({ enable_chat_cards })} />
        <SettingsSwitch label={tr("settings.display.screenshotsAndReportsFromAgents")} hint={tr("settings.display.screenshotsBenchmarksAndReportsAgentsShowIn")} value={settings.values.enable_cards} disabled={settings.saving} onValueChange={(enable_cards) => save({ enable_cards })} />
        <SettingsSwitch label={tr("settings.display.questionsYouAskInChat")} hint={tr("settings.display.theyLandInYourQuestionsWithThe")} value={settings.values.enable_chat_questions} disabled={settings.saving} onValueChange={(enable_chat_questions) => save({ enable_chat_questions })} />
      </SettingsCard>
      <AgentsPillSetup theme={theme} />
      {settings.values.enable_inbox && !!share.data?.briefStats && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17, paddingHorizontal: 4 }}>{briefShareText(share.data.briefStats, tr)}</Text>}
      {settings.saveError && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>{settings.saveError}</Text>}
    </SettingsSection>
    <SettingsSection title={tr("settings.display.inTheSidebar")} info={tr("app.sidebarRows.info")}>
      <SidebarSetup theme={theme} compact={compact} />
    </SettingsSection>
    <SettingsSection title={tr("settings.display.whereItShows")} info={tr("settings.display.commandKCtrlKOnWindowsAnd")}>
      <SettingsCard>
        <SettingsSwitch label={tr("settings.display.workspaceHeaderButton")} hint={tr("settings.display.anIconInEachWorkspaceHeaderA")} value={settings.values.enable_header_button} disabled={settings.saving} onValueChange={(enable_header_button) => save({ enable_header_button })} />
        <SettingsSelect label={tr("settings.display.headerButtonOpens")} hint={tr("settings.display.pressItAgainToGoBackOr")}
          value={headerButtonOpens(settings.values)} options={[{ value: "view", label: tr("settings.display.workspaceView") }, { value: "side", label: tr("settings.display.sidePanel") }]} disabled={settings.saving || !settings.values.enable_header_button}
          onValueChange={(header_button_opens: HeaderButtonOpens) => save({ header_button_opens })} />
        <SettingsSwitch label={tr("settings.display.flagAgentsThatNeedYou")} hint={tr("settings.display.eachAgentThatNeedsYouGetsIts")} value={settings.values.enable_inbox} disabled={settings.saving} onValueChange={(enable_inbox) => save({ enable_inbox })} />
        <SettingsSwitch label={tr("settings.display.flagMergedAndClosedPRs")} hint={tr("settings.display.movesAWorkspaceToTheBottomOnce")} value={settings.values.enable_inbox_pr_closed} disabled={settings.saving || !settings.values.enable_inbox} onValueChange={(enable_inbox_pr_closed) => save({ enable_inbox_pr_closed })} />
      </SettingsCard>
    </SettingsSection>
    <SettingsSection title={tr("settings.display.openingFromTheSidebarAndHome")} info={tr("settings.display.aWorkspaceInFollowUpSSidebar")}>
      <SettingsCard>
        <SettingsSelect label={tr("settings.display.openAWorkspaceOn")} hint={tr("settings.display.itsWorkspaceViewPRsWhatTheAgents")}
          value={settings.values.open_workspace_on ?? DEFAULT_OPEN_WORKSPACE_ON} options={[{ value: "view", label: tr("settings.display.workspaceView") }, { value: "chat", label: tr("settings.display.mainAgentSChat") }]} disabled={settings.saving}
          onValueChange={(open_workspace_on: OpenWorkspaceOn) => save({ open_workspace_on })} />
        <SettingsSwitch label={tr("settings.display.showFollowUpBesideTheChat")} hint={tr("settings.display.openingAChatFromFollowUpAlso")} value={settings.values.enable_dock_beside_chat} disabled={settings.saving} onValueChange={(enable_dock_beside_chat) => save({ enable_dock_beside_chat })} />
        <SettingsSwitch label={tr("settings.display.openPullRequestsBesideTheView")} hint={tr("settings.display.aPullRequestYouPressOpensNextTo")} value={prBesideOn(settings.values)} disabled={settings.saving || !prsOn} onValueChange={(enable_pr_beside) => save({ enable_pr_beside })} />
      </SettingsCard>
      {settings.saveError && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>{settings.saveError}</Text>}
    </SettingsSection>
    <SettingsSection title={tr("settings.display.lists")} info={tr("settings.display.whichWorkspacesHomeAndFollowUpS")}>
      <SettingsCard>
        {/* Display → Active on each list (invariant 294): the same two settings, here so Settings search finds them. */}
        <SettingsSelect label={tr("settings.display.homeShowsWorkspacesActive")} hint={tr("settings.display.alsoInHomeSDisplayMenuWorkspaces")} value={activeWindows(settings.values).home}
          options={ACTIVE_WINDOWS.map(w => ({ value: w, label: ACTIVE_LABEL[w] }))} disabled={settings.saving} onValueChange={(home_active: ActiveWindow) => save({ home_active })} />
        <SettingsSelect label={tr("settings.display.sidebarListShowsWorkspacesActive")} hint={tr("settings.display.alsoInTheSidebarSDisplayMenu")} value={activeWindows(settings.values).sidebar}
          options={ACTIVE_WINDOWS.map(w => ({ value: w, label: ACTIVE_LABEL[w] }))} disabled={settings.saving} onValueChange={(sidebar_active: ActiveWindow) => save({ sidebar_active })} />
      </SettingsCard>
    </SettingsSection>
    <SettingsSection title={tr("settings.display.tryNewThings")} info={tr("settings.display.featuresStillBeingShapedEachIsOff")}>
      <SettingsCard>
        <SettingsSwitch label={tr("settings.display.newWorkspaceViewBeta")} hint={tr("settings.display.everythingInTheWorkspaceAsAList")} value={settings.values.enable_workspace_view_beta} disabled={settings.saving} onValueChange={(enable_workspace_view_beta) => save({ enable_workspace_view_beta })} />
      </SettingsCard>
      {settings.saveError && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>{settings.saveError}</Text>}
    </SettingsSection>
    <SettingsSection title={tr("settings.display.onPullRequests")} info={tr("settings.display.optionalSendToPaseoIsAPaseo")}>
      <SettingsCard>
        <View style={{ padding: compact ? 14 : 16 }}><SendToPaseoCard theme={theme} compact={compact} quiet /></View>
      </SettingsCard>
    </SettingsSection>
    {Platform.OS === "web" && <SettingsSection title={tr("settings.display.keyboard")} info={tr("settings.display.followUpSKeyNeverTakesOne")}>
      <SettingsCard>
        {/* keys-are-paseo-actions-on-0-20: a key Paseo owns shows as its badge; one set to None keeps the picker, since
            Paseo 0.20.0's Settings → Shortcuts lists an action only once it has a key. */}
        {searchOwned ? <PaseoKeyRow label={tr("settings.display.searchFromAnywhere")} hint={`${tr("settings.hints.searchShortcut")} ${tr("settings.display.changeTheKeyInPaseoSSettings")}`} badge={searchBadge} />
          : <SettingsSelect label={tr("settings.display.searchFromAnywhere")} hint={!paseoKeys ? tr("settings.hints.searchShortcut") : `${tr("settings.hints.searchShortcut")} ${tr("settings.display.pickAKeyHereThenChangeIt")}`}
          value={searchShortcutOf(settings.values.search_shortcut)} options={searchShortcutOptions(isMac())} disabled={settings.saving}
          onValueChange={(search_shortcut: SearchShortcut) => save({ search_shortcut })} />}
        {newOwned ? <PaseoKeyRow label={tr("settings.display.fromAnywhere", { dispatch: NEW_NAME })} hint={tr("settings.display.opensFromAnyScreenEvenMidMessage", { dispatch: NEW_NAME, shortcutHint: tr("settings.display.changeTheKeyInPaseoSSettings") })} badge={newBadge} />
          : <SettingsSelect label={tr("settings.display.fromAnywhere", { dispatch: NEW_NAME })} hint={!paseoKeys ? newShortcutHint(isDesktopApp(), isMac()) : `${newShortcutHint(isDesktopApp(), isMac())} ${tr("settings.display.pickAKeyHereThenChangeIt")}`}
          value={newShortcutPreset(settings.values.new_shortcut, isDesktopApp())} options={newShortcutOptions(isMac())} disabled={settings.saving}
          onValueChange={(new_shortcut: NewShortcut) => save({ new_shortcut })} />}
      </SettingsCard>
    </SettingsSection>}
    </>
  );
}

/** Settings notifications reach mounted screens; poll for changes made on other clients. */
export function contributeDisplay(client: PluginClientContext, item: PluginSidebarItemContribution) {
  const sidebar = sidebarVisibility(() => client.addSidebarHeaderItem(item));
  // Paseo 0.10.1 memoizes sidebar route resolution when an installation mounts.
  // Register synchronously, then reconcile the saved preference, so that an
  // already-open sidebar route can resolve its surface during that first render.
  sidebar.set(true);
  let disposed = false;
  let pending = false;
  let generation = 0;
  /** A read or the feed answered: a late kept record (the phone, invariant 873) no longer applies. */
  let answered = false;
  const update = (values: Display) => { generation += 1; sidebar.set(followUpRowOn(values)); };
  const offUpdate = subscribeDisplay(update);
  const refresh = async () => {
    if (disposed || pending) return;
    pending = true;
    const currentGeneration = generation;
    try {
      const result = await sharedRead("settings.display.read", () => client.rpc(displayRpc.read, {}));
      if (generation === currentGeneration) { answered = true; apply(result); }
    } catch {
      // Retain the last valid preference through temporary disconnects.
    } finally { pending = false; }
  };
  const apply = (result: DisplayDoc) => {
      if (!disposed && result.status === "ready") {
        publishDisplayDoc(result);
        const parsed = displayPreferences.schema.safeParse(result.values);
        if (parsed.success) { sidebar.set(followUpRowOn(parsed.data)); publishDisplay(parsed.data); }
      }
  };
  // Changes made on this client notify at once. Paseo 0.16 pushes other clients' and agents' changes
  // (follow.display-feed); on 0.15 they're picked up within a minute, and not at all while the app is hidden (it reads
  // once on return).
  let timer: ReturnType<typeof setInterval> | null = null;
  const pollDisplay = () => { if (timer) return; void refresh(); timer = setInterval(() => { if (appVisible()) void refresh(); }, 60_000); };
  const stopPoll = () => { if (timer) clearInterval(timer); timer = null; };
  // The feed went down (the worker restarted): read now and poll until it is back.
  // a-client-restart-never-blanks-follow-up (invariant 213): the last client's Display document draws the first frame
  // (the header button and pill wait on these values); the feed's first event replaces it.
  // On the phone the records arrive a moment later (invariant 873): applied then, unless a read or the feed came first.
  const recalled = recallLastKnown("display", displayFeed.event, kept => { if (!answered) apply(kept); });
  if (recalled.value) apply(recalled.value);
  const offKeep = registerLastKnown("display", displayDoc);
  const feed = openFeed(client, displayFeed, {}, { event: doc => { generation += 1; answered = true; apply(doc); }, down: pollDisplay, up: stopPoll });
  if (!feed) pollDisplay();
  const offVisible = onVisible(() => { if (!feed?.live) void refresh(); });
  return () => {
    disposed = true; offKeep(); recalled.cancel(); feed?.stop();
    if (timer) clearInterval(timer); offVisible();
    offUpdate(); forgetDisplayDoc();
    sidebar.dispose();
  };
}
