import type { PluginClientContext, PluginSidebarItemContribution, PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useSettings } from "@getpaseo/plugin/client";
import { displayFeed } from "../shared/contracts";
import { SettingsSkeleton } from "./settings-skeleton";
import { openFeed } from "./feeds";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSelect } from "@getpaseo/plugin/client/ui";
import { useKeyBadge } from "./key-badge";
import { NEW_ACTION, SEARCH_ACTION } from "./anywhere-actions";
import { isMac, searchShortcutOf, searchShortcutOptions, type SearchShortcut , isDesktopApp, newShortcutHint, newShortcutOptions, newShortcutPreset, type NewShortcut} from "../shared/search-key";
import { useEffect } from "react";
import { Platform, View } from "react-native";
import { Text } from "./text";
import { sharedRead } from "./shared-read";
import { followUpRowOn, prBesideOn, DEFAULT_OPEN_WORKSPACE_ON, headerButtonOpens, type HeaderButtonOpens, displayPreferences, displayRpc, type OpenWorkspaceOn } from "../shared/display";
import { sidebarVisibility } from "./sidebar-visibility";
import { SidebarSetup } from "./sidebar-rows";
import { useDisplaySettings } from "./display-settings";
import { Lined, MoreRow, Row, RowsCard, SettingsSection, SwitchRow } from "./settings-rows";
import { AgentsPillSetup } from "./agent-tree";
import { appVisible, onVisible } from "./visibility";
import { NEW_NAME } from "../shared/new-name";
import { useFeatureOn } from "./features";
import { isLanguageChoice, languageOptions, languageRowShown, localesNow, SAME_AS_PASEO } from "../shared/i18n";
import { useAppLocale, useText } from "./i18n";
import { recallLastKnown, registerLastKnown } from "./last-known";
import { ACTIVE_LABEL, ACTIVE_WINDOWS, activeWindows, type ActiveWindow } from "../shared/home-arrange";
import { type Display, subscribeDisplay, publishDisplay, type DisplayDoc, publishDisplayDoc, displayDoc, forgetDisplayDoc } from "./display-store";

/** A key Paseo owns: its badge, no picker. Settings search reads the picker beside it, once. */
const KeyRow = SettingsRow;

/**
 * Settings → General → Keys, Language, or both, named for what it shows. Language (invariant 199) is Follow-up's own: Same as Paseo follows the app; any
 * other choice is only Follow-up's, each in its own name, and with English the only language there is no choice, so no
 * row. Then Follow-up's two keys (keys-are-paseo-actions-on-0-20): on Paseo 0.20+ a key is Paseo's action, so it shows as
 * its badge and one last row says where both change; a key set to None keeps the picker, since Paseo's Settings →
 * Shortcuts lists an action only once it has a key. A phone app has no keyboard, so no keys.
 */
export function LanguageAndKeys({ theme, compact }: Pick<PluginSurfaceProps, "theme"> & { compact: boolean }) {
  const tr = useText(); const look = { theme, compact };
  const settings = useSettings(displayPreferences);
  const app = useAppLocale();
  const searchBadge = useKeyBadge(SEARCH_ACTION);
  const newBadge = useKeyBadge(NEW_ACTION);
  if (settings.status !== "ready") return null;
  const { values } = settings;
  const paseoKeys = !!searchBadge, keys = Platform.OS === "web", language = languageRowShown();
  if (!keys && !language) return null;
  const locales = localesNow();
  // A key Paseo owns: its action has a binding, which a None pick doesn't register.
  const searchOwned = paseoKeys && searchShortcutOf(values.search_shortcut) !== "none";
  const newOwned = !!newBadge && newShortcutPreset(values.new_shortcut, isDesktopApp()) !== "none";
  const save = (patch: Partial<Display>) => void settings.save({ ...values, ...patch }, settings.revision);
  return <SettingsSection title={!language ? tr("settings.language.keys") : keys ? tr("settings.language.andKeys") : tr("settings.language.label")} info={keys ? tr("settings.display.followUpSKeyNeverTakesOne") : undefined} theme={theme} compact={compact}>
    <RowsCard theme={theme}>
      {language && <Lined {...look}><SettingsSelect label={tr("settings.language.label")} hint={tr("settings.language.hint")} value={isLanguageChoice(values.language, locales) ? values.language : SAME_AS_PASEO} options={languageOptions(tr, locales, app)} disabled={settings.saving}
        onValueChange={(language: string) => save({ language })} /></Lined>}
      {keys && <>
        <Lined {...look}>{searchOwned ? <KeyRow label={tr("settings.display.searchFromAnywhere")} hint={tr("settings.hints.searchShortcut")}>{searchBadge}</KeyRow>
          : <SettingsSelect label={tr("settings.display.searchFromAnywhere")} hint={!paseoKeys ? tr("settings.hints.searchShortcut") : `${tr("settings.hints.searchShortcut")} ${tr("settings.display.pickAKeyHereThenChangeIt")}`}
            value={searchShortcutOf(values.search_shortcut)} options={searchShortcutOptions(isMac())} disabled={settings.saving}
            onValueChange={(search_shortcut: SearchShortcut) => save({ search_shortcut })} />}</Lined>
        <Lined {...look}>{newOwned ? <KeyRow label={tr("settings.display.fromAnywhere")} hint={tr("settings.display.opensFromAnyScreenEvenMidMessage", { dispatch: NEW_NAME })}>{newBadge}</KeyRow>
          : <SettingsSelect label={tr("settings.display.fromAnywhere")} hint={!paseoKeys ? newShortcutHint(isDesktopApp(), isMac()) : `${newShortcutHint(isDesktopApp(), isMac())} ${tr("settings.display.pickAKeyHereThenChangeIt")}`}
            value={newShortcutPreset(values.new_shortcut, isDesktopApp())} options={newShortcutOptions(isMac())} disabled={settings.saving}
            onValueChange={(new_shortcut: NewShortcut) => save({ new_shortcut })} />}</Lined>
        {(searchOwned || newOwned) && <Row {...look} title={tr("settings.display.changeTheseKeys")} line={tr("settings.display.changeTheKeyInPaseoSSettings")} />}
      </>}
    </RowsCard>
    {settings.saveError && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>{settings.saveError}</Text>}
  </SettingsSection>;
}

/** The Display page: Sidebar, Chats, Opening, Home and the sidebar list, New (what each switch touches). */
export function DisplaySections({ theme, compact = false }: Pick<PluginSurfaceProps, "theme"> & { compact?: boolean }) {
  const tr = useText();
  const settings = useDisplaySettings();
  const dispatchOn = useFeatureOn("dispatch"), prsOn = useFeatureOn("prs");
  const ready = settings.status === "ready" ? settings.values : undefined;
  useEffect(() => { if (ready !== undefined) publishDisplay(ready); }, [ready]);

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

  const { values } = settings;
  const save = (patch: Partial<Display>) => void settings.save({ ...values, ...patch }, settings.revision);
  const look = { theme, compact };
  const windows = activeWindows(values);
  const ages = ACTIVE_WINDOWS.map(w => ({ value: w, label: ACTIVE_LABEL[w] }));
  return <>
    {settings.saveError && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>{settings.saveError}</Text>}
    <SettingsSection title={tr("settings.display.inTheSidebar")} info={!dispatchOn || values.enable_new_sidebar_row === false ? tr("app.sidebarRows.info") : `${tr("app.sidebarRows.info")} ${tr("app.sidebarRows.paseoNewRow", { dispatch: NEW_NAME })}`} theme={theme} compact={compact}>
      <SidebarSetup theme={theme} compact={compact} />
    </SettingsSection>
    <SettingsSection title={tr("settings.display.inYourChats")} info={tr("settings.display.whatFollowUpAddsToYourAgents")} theme={theme} compact={compact}><RowsCard theme={theme}>
      <SwitchRow {...look} lead label={tr("settings.display.pillAboveTheMessageBox")} hint={tr("settings.display.showsOnlyWhileThatAgentOrIts")}
        value={values.enable_composer_pill} disabled={settings.saving} onChange={enable_composer_pill => save({ enable_composer_pill })} />
      <SwitchRow {...look} lead label={tr("settings.display.cardsInChats")} hint={tr("settings.display.theCardAtTheEndOfA")}
        value={values.enable_chat_cards} disabled={settings.saving} onChange={enable_chat_cards => save({ enable_chat_cards })} />
      <SwitchRow {...look} lead label={tr("settings.display.screenshotsAndReportsFromAgents")} hint={tr("settings.display.screenshotsBenchmarksAndReportsAgentsShowIn")}
        value={values.enable_cards} disabled={settings.saving} onChange={enable_cards => save({ enable_cards })} />
      <SwitchRow {...look} lead label={tr("settings.display.questionsYouAskInChat")} hint={tr("settings.display.theyLandInYourQuestionsWithThe")}
        value={values.enable_chat_questions} disabled={settings.saving} onChange={enable_chat_questions => save({ enable_chat_questions })} />
      <AgentsPillSetup {...look} />
    </RowsCard></SettingsSection>
    <SettingsSection title={tr("settings.display.openingFromTheSidebarAndHome")} theme={theme} compact={compact}><RowsCard theme={theme}>
      <Lined {...look}><SettingsSelect label={tr("settings.display.openAWorkspaceOn")} hint={tr("settings.display.aWorkspaceInFollowUpSSidebar")}
        value={values.open_workspace_on ?? DEFAULT_OPEN_WORKSPACE_ON} options={[{ value: "view", label: tr("settings.display.itsOverview") }, { value: "chat", label: tr("settings.display.mainAgentSChat") }]}
        disabled={settings.saving} onValueChange={(open_workspace_on: OpenWorkspaceOn) => save({ open_workspace_on })} /></Lined>
      {/* One row for the button and what it opens: with no button there is nothing to open. */}
      <Lined {...look}><SettingsSelect<HeaderButtonOpens | "none"> label={tr("settings.display.headerButtonOpens")} hint={tr("settings.display.anIconInEachWorkspaceHeaderA")}
        value={values.enable_header_button ? headerButtonOpens(values) : "none"} options={[{ value: "view", label: tr("settings.display.itsOverview") }, { value: "side", label: tr("settings.display.sidePanel") }, { value: "none", label: tr("settings.display.noButton") }]}
        disabled={settings.saving} onValueChange={v => save(v === "none" ? { enable_header_button: false } : { enable_header_button: true, header_button_opens: v })} /></Lined>
      <SwitchRow {...look} lead label={tr("settings.display.showFollowUpBesideTheChat")} hint={tr("settings.display.openingAChatFromFollowUpAlso")}
        value={values.enable_dock_beside_chat} disabled={settings.saving} onChange={enable_dock_beside_chat => save({ enable_dock_beside_chat })} />
      <SwitchRow {...look} lead label={tr("settings.display.openPullRequestsBesideTheView")} hint={tr("settings.display.aPullRequestYouPressOpensNextTo")}
        value={prBesideOn(values)} disabled={settings.saving || !prsOn} onChange={enable_pr_beside => save({ enable_pr_beside })} />
    </RowsCard></SettingsSection>
    <SettingsSection title={tr("settings.display.lists")} info={tr("settings.display.commandKCtrlKOnWindowsAnd")} theme={theme} compact={compact}><RowsCard theme={theme}>
      <SwitchRow {...look} lead label={tr("settings.display.flagAgentsThatNeedYou")} hint={tr("settings.display.eachAgentThatNeedsYouGetsIts")}
        value={values.enable_inbox} disabled={settings.saving} onChange={enable_inbox => save({ enable_inbox })} />
      <SwitchRow {...look} lead label={tr("settings.display.flagMergedAndClosedPRs")} hint={tr("settings.display.movesAWorkspaceToTheBottomOnce")}
        value={values.enable_inbox_pr_closed} disabled={settings.saving} onChange={enable_inbox_pr_closed => save({ enable_inbox_pr_closed })} />
      {/* Display → Active on each list (invariant 294): the same two settings, here so Settings search finds them. */}
      <MoreRow {...look} id="display.lists" title={tr("settings.display.howFarBack", { home: ACTIVE_LABEL[windows.home].toLowerCase(), sidebar: ACTIVE_LABEL[windows.sidebar].toLowerCase() })}>
        <Lined {...look} sub><SettingsSelect label={tr("settings.display.homeShowsWorkspacesActive")} hint={tr("settings.display.alsoInHomeSDisplayMenuWorkspaces")} value={windows.home}
          options={ages} disabled={settings.saving} onValueChange={(home_active: ActiveWindow) => save({ home_active })} /></Lined>
        <Lined {...look} sub><SettingsSelect label={tr("settings.display.sidebarListShowsWorkspacesActive")} hint={tr("settings.display.alsoInTheSidebarSDisplayMenu")} value={windows.sidebar}
          options={ages} disabled={settings.saving} onValueChange={(sidebar_active: ActiveWindow) => save({ sidebar_active })} /></Lined>
      </MoreRow>
    </RowsCard></SettingsSection>
    <SettingsSection title={tr("settings.display.tryNewThings")} info={tr("settings.display.featuresStillBeingShapedEachIsOff")} theme={theme} compact={compact}><RowsCard theme={theme}>
      <SwitchRow {...look} lead label={tr("settings.display.newWorkspaceViewBeta")} hint={tr("settings.display.everythingInTheWorkspaceAsAList")}
        value={values.enable_workspace_view_beta} disabled={settings.saving} onChange={enable_workspace_view_beta => save({ enable_workspace_view_beta })} />
    </RowsCard></SettingsSection>
  </>;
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
