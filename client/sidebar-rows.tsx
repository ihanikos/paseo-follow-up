import { useText } from "./i18n";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { WithFleet } from "./fleet-view";
import { Animated, Easing, Image, View } from "react-native";
import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { Icon, SettingsSelect } from "@getpaseo/plugin/client/ui";
import { Pressable, Text } from "./text";
import { followUpRowOn } from "../shared/display";
import type { Display } from "./display-store";
import { ChipGroup, Lined, RowsCard, SubRow } from "./settings-rows";
import { useDisplaySettings } from "./display-settings";
import { displayValues } from "./display-store";
import { subscribeDisplay } from "./display-store";
import { sidebarVisibility } from "./sidebar-visibility";
import { featureOnNow } from "./features";
import { useHomeCounts, useSidebarNeeds, type HomeSources } from "./home-data";
import { selectSidebarView, useSidebarViewActive, useSidebarViewOffered, useSidebarViewSelectable } from "./inbox";
import { Button, Glyph } from "./kit";
import { isLight } from "./theme";
import { SIDEBAR_SETUP_IMAGE, SIDEBAR_SETUP_PLACE, sidebarSetupShown, sidebarSetupWay } from "../shared/sidebar-setup";
import { useReducedMotion } from "./motion";
import { FOLLOW_UP_ICON } from "./follow-up-icon";
import { EndMark, OwnedSidebarRow } from "./sidebar-mark";
import { NEW_NAME } from "../shared/new-name";
import { MODE } from "../shared/catch-up";
import { ROW_ICONS, type RowIcon, SIDEBAR_CARD_ROWS, catchUpRowOn, cornerCountLayout, countRow, oneRowOn, ownedTitle, rowRegistered, sidebarBadges } from "../shared/sidebar-rows";
import { PRS_NAME } from "../shared/pr-inbox";
import type { Theme } from "./kit";
import { hoverTitle } from "./hover-title";

/**
 * Follow-up's sidebar rows (invariants 332 and 333): Follow-up (Home), Catch up and Dispatch, each its own Display
 * switch, all in one card under Settings → Display → Sidebar. Paseo owns their order and a
 * per-device hide (its Settings → Sidebar), which it lists by title with one shared icon, so each title names Follow-up
 * (`ownedTitle`) and each row draws an icon of its own (`ROW_ICONS`). The Needs-you count sits on one row: Catch up
 * while its row is on, Follow-up's otherwise (`countRow`).
 */

/** Live Display read for components (null until read). */
export function useDisplayNow() {
  return useSyncExternalStore(subscribeDisplay, displayValues, () => null);
}

/** The sidebar's count badge: the same pill on whichever row carries it. */
export function CountBadge({ theme, count, label }: { theme: PluginSidebarItemProps["theme"]; count: number; label: string }) {
  const c = theme.colors;
  return <View accessibilityLabel={label} style={{ minWidth: 18, height: 18, paddingHorizontal: 5, borderRadius: 9, alignItems: "center", justifyContent: "center", backgroundColor: c.statusWarning }}>
    <Text style={{ color: c.surface0, fontSize: 11, lineHeight: 14, fontWeight: "700", fontVariant: ["tabular-nums"] }}>{count}</Text>
  </View>;
}

/**
 * Settings in one press from Follow-up's sidebar row. It sits in the row's trailing slot, so it presses on its own and
 * never opens Home under it; a phone gets a larger target.
 */
export function SidebarGear({ theme, compact, onPress }: { theme: PluginSidebarItemProps["theme"]; compact: boolean; onPress: () => void }) {
  const tr = useText();
  const c = theme.colors;
  return <Pressable {...hoverTitle(tr("app.sidebarRows.followUpSettings"))} accessibilityRole="button" accessibilityLabel={tr("app.sidebarRows.followUpSettings")} hitSlop={compact ? 10 : 4} onPress={onPress}
    style={state => ({ alignItems: "center", justifyContent: "center", width: compact ? 28 : 20, height: compact ? 28 : 20, borderRadius: 4, backgroundColor: (state as { hovered?: boolean }).hovered ? c.surface2 : "transparent" })}>
    <Icon name="Settings" size={compact ? 16 : 13} color={c.foregroundMuted} />
  </Pressable>;
}

function CatchUpRow(sources: HomeSources, screenId: string, open: () => void) {
  // With two hosts or more the count is every host's (one-needs-you-number-fleet-wide, invariant 402).
  const noOpen = () => undefined;
  const Row = ({ currentScreen, theme, counted }: PluginSidebarItemProps & { counted: HomeSources }) => {
    const tr = useText();
    const { count, reader } = useSidebarNeeds(counted);
    const inSidebarView = useSidebarViewActive();
    const active = currentScreen?.screenId === screenId && (currentScreen.params as Record<string, unknown> | undefined)?.view === "catchup";
    // Nothing new: the row stays and opens Catch up's "Nothing needs you" end; only the count goes.
    const shown = sidebarBadges({ needs: count, review: 0, reviewOverDay: false, inSidebarView, catchUp: true }).catchUp;
    return <>{reader}<OwnedSidebarRow theme={theme} icon={ROW_ICONS.catchUp} label={MODE.name} active={active} onPress={open}
      trailing={shown ? <CountBadge theme={theme} count={count} label={tr("app.sidebarRows.toCatchUpOn", { count: count })} /> : undefined} /></>;
  };
  return function FollowCatchUpRow(props: PluginSidebarItemProps) {
    return <WithFleet own={sources} openView={noOpen} dockSide={noOpen}>{f => <Row {...props} counted={f.sources} />}</WithFleet>;
  };
}

/** Home's sources, for Settings' picture to count what the sidebar counts (invariant 333). */
let countSources: HomeSources | null = null;

/**
 * The Catch up row: registered while `enable_catch_up_sidebar_row` is on (unreadable means on), live on every device.
 * Off removes only the row: Home's Catch up button and ⌘K's Catch up never read it.
 */
export function contributeCatchUpRow(client: Pick<PluginClientContext, "addSidebarHeaderItem">, sources: HomeSources, screenId: string, open: () => void) {
  countSources = sources;
  const row = sidebarVisibility(() => client.addSidebarHeaderItem({ id: "catch-up", title: ownedTitle(MODE.name), Component: CatchUpRow(sources, screenId, open) }));
  // Unread is the default (one row since 2.9.1), so a default sidebar never flashes the row.
  row.set(rowRegistered("catch-up", { values: displayValues(), dispatch: false, prs: false }));
  // With one row (one-sidebar-row) Catch up is a button on Follow-up's row, not an item of its own.
  const off = subscribeDisplay(values => row.set(rowRegistered("catch-up", { values, dispatch: false, prs: false })));
  return () => { off(); row.dispose(); if (countSources === sources) countSources = null; };
}

// ---------------------------------------------------------------------------------------------------------------
// Settings → Display → Sidebar, and setup's page with a live picture of the sidebar over the same rows.

type RowKey = "home" | "catchUp" | "dispatch" | "prs" | "oneRow";
const PREVIEW_COUNT = cornerCountLayout("preview");
/** One row of the picture: slides open and fades in when switched on, folds away when off. */
/** `marked`: a Follow-up row other than Follow-up's own, drawn with the sidebar's mark (invariant 429). */
function PreviewRow({ theme, on, icon, label, count, gear, marked, reduced, buttons }: { theme: Theme; on: boolean; icon: string | typeof FOLLOW_UP_ICON; label: string; count?: number; gear?: boolean; marked?: boolean; reduced: boolean; buttons?: { icon: RowIcon; count?: number }[] }) {
  const c = theme.colors;
  const v = useRef(new Animated.Value(on ? 1 : 0)).current;
  useEffect(() => { Animated.timing(v, { toValue: on ? 1 : 0, duration: reduced ? 0 : 220, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start(); }, [on, reduced]);
  const height = v.interpolate({ inputRange: [0, 1], outputRange: [0, 30] });
  const shift = v.interpolate({ inputRange: [0, 1], outputRange: [-10, 0] });
  return <Animated.View style={{ height, opacity: v, overflow: "hidden" }}>
    <Animated.View style={{ height: 30, flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 10, transform: [{ translateX: shift }] }}>
      {typeof icon === "string" ? <Icon name={icon} size={15} color={c.foreground} /> : <Icon icon={icon} size={15} color={c.foreground} />}
      <Text numberOfLines={1} style={{ flex: 1, color: c.foreground, fontSize: 13, fontWeight: "500" }}>{label}</Text>
      {!!count && <View style={{ minWidth: 16, height: 16, paddingHorizontal: 4, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: c.statusWarning }}><Text style={{ color: c.surface0, fontSize: 10, fontWeight: "700", fontVariant: ["tabular-nums"] }}>{count}</Text></View>}
      {/* Each count beside its icon, at its top-right corner, as the one row draws it (a-count-never-covers-its-icon). */}
      {buttons?.map((b, i) => <View key={i} style={{ marginLeft: i ? 2 : 0, flexDirection: "row", alignItems: "flex-start", height: PREVIEW_COUNT.button, paddingTop: PREVIEW_COUNT.inset }}>
        <Glyph icon={b.icon} size={PREVIEW_COUNT.glyph} color={c.foregroundMuted} />
        {!!b.count && <View style={{ marginLeft: PREVIEW_COUNT.gap, marginTop: PREVIEW_COUNT.top - PREVIEW_COUNT.inset, minWidth: PREVIEW_COUNT.height, height: PREVIEW_COUNT.height, paddingHorizontal: 2, borderRadius: PREVIEW_COUNT.height / 2, alignItems: "center", justifyContent: "center", backgroundColor: c.statusWarning }}><Text style={{ color: c.surface0, fontSize: 8, fontWeight: "700", fontVariant: ["tabular-nums"] }}>{b.count}</Text></View>}
      </View>)}
      {gear && <Icon name="Settings" size={12} color={c.foregroundMuted} />}
      {marked && <EndMark theme={theme as never} />}
    </Animated.View>
  </Animated.View>;
}

function PaseoRow({ theme, icon, label }: { theme: Theme; icon: string; label: string }) {
  const c = theme.colors;
  return <View style={{ height: 30, flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 10, opacity: 0.45 }}>
    <Icon name={icon} size={15} color={c.foregroundMuted} />
    <Text numberOfLines={1} style={{ flex: 1, color: c.foregroundMuted, fontSize: 13 }}>{label}</Text>
  </View>;
}

/** The picture: Paseo's rows dimmed, Follow-up's at full strength, a few workspace stubs under them. */
function SidebarPreview({ theme, on, needs, compact }: { theme: Theme; on: Record<RowKey, boolean>; needs: number; compact: boolean }) {
  const tr = useText();
  const c = theme.colors;
  const reduced = useReducedMotion();
  const counted = countRow(on);
  // One row (one-sidebar-row): the other rows fold away and come back as buttons on Follow-up's row.
  const one = on.oneRow;
  const buttons = one ? [...(on.catchUp ? [{ icon: ROW_ICONS.catchUp, count: needs }] : []), ...(on.dispatch ? [{ icon: ROW_ICONS.dispatch }] : []), ...(on.prs ? [{ icon: ROW_ICONS.prs }] : []), { icon: "Settings" }] : undefined;
  const stub = (w: number, i: number) => <View key={i} style={{ height: 8, width: `${w}%` as `${number}%`, borderRadius: 4, backgroundColor: c.surface2, marginHorizontal: 10, marginTop: 10 }} />;
  return <View accessibilityLabel={tr("app.sidebarRows.previewOfTheSidebar")} style={{ width: compact ? "100%" : 220, borderRadius: 12, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface1, paddingVertical: 8, overflow: "hidden" }}>
    <PaseoRow theme={theme} icon="Plus" label={tr("app.sidebarRows.newWorkspace")} />
    <PreviewRow theme={theme} reduced={reduced} on={on.home && !one} icon={FOLLOW_UP_ICON} label={tr("app.sidebarRows.followUp")} count={counted === "home" ? needs : undefined} gear />
    <PreviewRow theme={theme} reduced={reduced} on={on.home && one} icon={FOLLOW_UP_ICON} label={tr("app.sidebarRows.followUp")} count={counted === "home" ? needs : undefined} buttons={buttons} />
    <PreviewRow theme={theme} reduced={reduced} on={on.catchUp && !one} icon={ROW_ICONS.catchUp} label={MODE.name} count={counted === "catchUp" ? needs : undefined} marked />
    <PreviewRow theme={theme} reduced={reduced} on={on.dispatch && !one} icon={ROW_ICONS.dispatch} label={NEW_NAME} marked />
    <PreviewRow theme={theme} reduced={reduced} on={on.prs && !one} icon={ROW_ICONS.prs} label={PRS_NAME} marked />
    <View style={{ height: 1, backgroundColor: c.border, marginHorizontal: 10, marginTop: 8 }} />
    {[62, 78, 50, 70].map(stub)}
    <View style={{ height: 6 }} />
  </View>;
}

/** The sidebar's own count: the same Home counts its row reads, so the picture never shows another number. */
function CountedPreview({ sources, ...rest }: { sources: HomeSources; theme: Theme; on: Record<RowKey, boolean>; compact: boolean }) {
  return <SidebarPreview {...rest} needs={useHomeCounts(sources).needs} />;
}

type Rows = { /** What the sidebar shows now. */ on: Record<RowKey, boolean>; /** What is saved: a row whose feature is off keeps its choice. */ saved: Record<RowKey, boolean>; saving: boolean; /** The layout chosen, unset until one is. */ layout: Display["sidebar_rows"]; save: (patch: Partial<Display>) => void };
/** Which rows are on, and one write for them; null until Display is read. */
function useSidebarRows(): Rows | null {
  const settings = useDisplaySettings();
  if (settings.status !== "ready") return null;
  const values = settings.values;
  const saved: Record<RowKey, boolean> = { home: followUpRowOn(values), catchUp: catchUpRowOn(values), dispatch: values.enable_new_sidebar_row !== false, prs: values.enable_prs_sidebar_row !== false, oneRow: oneRowOn(values) };
  return { saved, on: { ...saved, dispatch: saved.dispatch && featureOnNow("dispatch"), prs: saved.prs && featureOnNow("prs") }, saving: settings.saving, layout: values.sidebar_rows, save: patch => void settings.save({ ...values, ...patch }, settings.revision) };
}

const FIELDS = { home: "enable_follow_up_sidebar_row", catchUp: "enable_catch_up_sidebar_row", dispatch: "enable_new_sidebar_row", prs: "enable_prs_sidebar_row" } satisfies Record<string, (typeof SIDEBAR_CARD_ROWS)[number]["field"]>;
/** One row with buttons or a row each, then which of them: the buttons of the one row, or the rows (Follow-up's own among them). One whose feature is off keeps its choice, and the hint says why it isn't shown. */
function SidebarRows({ theme, compact, rows }: { theme: Theme; compact: boolean; rows: Rows }) {
  const tr = useText(); const look = { theme, compact };
  const { on, saved, save } = rows;
  const picks: { value: keyof typeof FIELDS; label: string }[] = [
    ...(on.oneRow ? [] : [{ value: "home" as const, label: tr("app.sidebarRows.followUp") }]), { value: "catchUp", label: MODE.name },
    { value: "dispatch", label: NEW_NAME }, { value: "prs", label: PRS_NAME }];
  const off = picks.filter(p => saved[p.value] && !on[p.value]).map(p => p.label).join(", ");
  const label = tr(on.oneRow ? "app.sidebarRows.itsButtons" : "app.sidebarRows.itsRows");
  return <>
    <Lined {...look}><SettingsSelect label={tr("app.sidebarRows.showsAs")} value={on.oneRow ? "one" : "four"} options={[{ value: "one", label: tr("app.sidebarRows.oneRow") }, { value: "four", label: tr("app.sidebarRows.aRowEach") }]}
      disabled={rows.saving} onValueChange={v => save(v === "one" ? { sidebar_rows: "one", enable_follow_up_sidebar_row: true } : { sidebar_rows: "four" })} /></Lined>
    <SubRow {...look} lead label={on.oneRow ? tr("app.sidebarRows.itsButtons") : tr("app.sidebarRows.itsRows")} hint={off && tr("app.sidebarRows.offNow", { rows: off })} below={<ChipGroup {...look} none label={label} options={picks} value={picks.filter(p => saved[p.value]).map(p => p.value)}
      // A saved choice stays (invariant 932: one row waits for Follow-up's own row). With none saved, the row each it is drawn as is saved, or ticking Follow-up would fold the rows into one.
      onChange={next => !rows.saving && save({ ...(on.oneRow || rows.layout ? {} : { sidebar_rows: "four" }), ...Object.fromEntries(picks.map(p => [FIELDS[p.value], next.includes(p.value)])) })} />} />
  </>;
}

/** Paseo's Settings → Sidebar with Follow-up picked (shared/sidebar-setup.ts), in the theme's own variant. */
function SidebarPicture({ theme, compact }: { theme: Theme; compact: boolean }) {
  const c = theme.colors; const img = SIDEBAR_SETUP_IMAGE;
  return <View style={{ borderRadius: 8, overflow: "hidden", borderWidth: 1, borderColor: c.border, backgroundColor: c.surface2, maxWidth: compact ? undefined : 460, width: "100%" }}>
    <Image accessibilityLabel={img.alt} source={{ uri: isLight(c) ? img.light : img.dark }} resizeMode="contain" style={{ width: "100%", aspectRatio: img.width / img.height }} />
  </View>;
}

/**
 * What Follow-up adds to Paseo's sidebar, one component for Settings → Display → Sidebar and setup's In your sidebar page
 * (setup-does-it-in-place, invariant 451): one row or a row each, which of them, and, on a Paseo with sidebar views while
 * Follow-up isn't the sidebar yet (invariant 289), how to make it the whole sidebar: one click on Paseo 0.21+
 * (`client.sidebarView.select`, invariant 801; agents: use_sidebar_view), else the place and its picture. Setup draws a
 * live picture of the sidebar over it (`preview`); in Settings the sidebar itself is beside it.
 */
export function SidebarSetup({ theme, compact, preview = false }: { theme: Theme; compact: boolean; preview?: boolean }) {
  const tr = useText();
  const c = theme.colors; const look = { theme, compact };
  const rows = useSidebarRows();
  const view = sidebarSetupShown({ offered: useSidebarViewOffered(), chosen: useSidebarViewActive() });
  const way = sidebarSetupWay(useSidebarViewSelectable());
  const [switching, setSwitching] = useState(false);
  const [failed, setFailed] = useState(false);
  // After the click the row goes (Follow-up is the sidebar); a phone's sidebar is a closed drawer, so say it happened.
  const [done, setDone] = useState(false);
  const meta = { color: c.foregroundMuted, fontSize: 12, lineHeight: 17 } as const;
  const place = <Text style={{ color: c.foreground }}>{SIDEBAR_SETUP_PLACE}</Text>;
  const use = async () => {
    setSwitching(true); setFailed(false);
    const ok = await selectSidebarView();
    setSwitching(false); setFailed(!ok); setDone(ok);
  };
  const button = way === "button"; const sources = countSources;
  return <View style={{ gap: 10 }}>
    {preview && rows && (sources ? <CountedPreview sources={sources} {...look} on={rows.on} /> : <SidebarPreview {...look} on={rows.on} needs={0} />)}
    <RowsCard theme={theme}>
      {rows && <SidebarRows {...look} rows={rows} />}
      {view && <SubRow {...look} lead label={tr("app.sidebarRows.orMakeFollowUpTheWholeSidebar")}
        hint={button ? failed ? <>{tr("app.sidebarRows.paseoDidntSwitch")}{place}.</> : tr("app.sidebarRows.needsYouAndYourWorkspaces") : <>{tr("app.sidebarRows.needsYouAndYourWorkspacesInPlace")}{place}.</>}
        below={button ? undefined : <SidebarPicture theme={theme} compact={compact} />}>
        {button && <Button {...look} title={tr("app.sidebarRows.useFollowUpsView")} loading={switching} testID="sidebar-setup-use-view" onPress={() => { void use(); }} />}
      </SubRow>}
    </RowsCard>
    {!view && done && <View accessibilityLiveRegion="polite" style={{ flexDirection: "row", gap: 8, alignItems: "flex-start", paddingHorizontal: 4 }}>
      <Icon name="CircleCheck" size={15} color={c.statusSuccess} />
      <Text style={[meta, { flex: 1 }]}><Text style={{ color: c.foreground }}>{tr("app.sidebarRows.followUpIsYourSidebarNow")}</Text> {tr("app.sidebarRows.switchBackAnyTime")}</Text>
    </View>}
  </View>;
}
