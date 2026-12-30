import { english, type Tr } from "../shared/i18n";
import { createElement, useEffect, type ComponentType } from "react";
import type { PluginClientContext, PluginSurfaceProps } from "@getpaseo/plugin/client";
import { FOLLOW_UP_ICON } from "./follow-up-icon";
import { SETTINGS_CATEGORIES, categoryOf, deviceStorage, readCategory, writeCategory, type KeyValue, type SettingsCategory } from "../shared/settings-nav";

/**
 * Where Follow-up's settings live in Paseo's Settings (`settings-link-lands-on-its-category`).
 *
 * Paseo 0.16 draws a plugin's settings screens as one native tab strip on the plugin's page (the app's
 * plugins/settings/index.tsx `SettingsTabs`, unchanged in 0.17.0-beta.1), so there each category is its own screen
 * and Follow-up draws no tabs of its own. Paseo 0.15 lists every settings screen as its own row in the plugin's •••
 * menu, so there it keeps one screen, "Follow-up", with its own tabs (`FollowSettings` without a category).
 *
 * General keeps the old screen id, so a saved link or restored route to it lands on the first tab. Every link into
 * settings goes through `open(category)`: it remembers the category and opens the screen that shows it; with no
 * category it reopens the last one this device showed.
 */
export const SETTINGS_SCREEN = "projects";
const screenId = (category: SettingsCategory) => category === "general" ? SETTINGS_SCREEN : category;

/** The 0.16 app's client API (feeds, sidebar views): fixed for the app's lifetime. */
export const hasNativeSettingsTabs = (client: object) => {
  const c = client as { subscribe?: unknown; addSidebarView?: unknown };
  return typeof c.subscribe === "function" && typeof c.addSidebarView === "function";
};

export type SettingsScreenComponent = ComponentType<PluginSurfaceProps & { category?: SettingsCategory }>;

type TabNode = { scrollIntoView?: (o: { block: string; inline: string }) => void };
type TabDoc = { querySelector(q: string): TabNode | null };
/** Paseo's tab for a plugin settings screen (the app's `plugin-settings-tab-<id>` testID, a data-testid on web). */
export const tabSelector = (screen: string) => `[data-testid="plugin-settings-tabs"] [data-testid="plugin-settings-tab-${screen}"]`;
/**
 * P2-12: on a phone Paseo's tab strip is a horizontal scroll six tabs wide, and it opens scrolled to the start, so
 * the selected tab sat clipped at the edge ("Ag…"). The strip is the host's; the plugin can only bring its own selected
 * tab into view once its screen mounts. A no-op where the strip isn't there (Paseo 0.15, native, a renamed testID).
 */
export function revealTab(doc: TabDoc | undefined, screen: string): boolean {
  const node = doc?.querySelector(tabSelector(screen));
  if (typeof node?.scrollIntoView !== "function") return false;
  node.scrollIntoView({ block: "nearest", inline: "center" });
  return true;
}

/** Draws the category's screen, and on web brings its tab in Paseo's strip into view (revealTab). */
function TabReveal({ screen: Screen, tab, ...props }: PluginSurfaceProps & { category: SettingsCategory; screen: SettingsScreenComponent; tab: string }) {
  useEffect(() => {
    // Web only: native has no document, so revealTab does nothing there. After the host's strip has laid out its tabs.
    const t = setTimeout(() => revealTab((globalThis as { document?: TabDoc }).document, tab), 0);
    return () => clearTimeout(t);
  }, [tab]);
  return createElement(Screen, props);
}

/** The same from a surface that was given no way there (a toast). Set when the screens are. */
export let openSettingsAt: (category?: string) => void = () => {};

export function createSettings(client: Pick<PluginClientContext, "addSettingsScreen" | "openSettings">, Screen: SettingsScreenComponent, store: KeyValue = deviceStorage, tr: Tr = english) {
  const native = hasNativeSettingsTabs(client);
  const removers = native
    ? SETTINGS_CATEGORIES.map(cat => client.addSettingsScreen({ id: screenId(cat.id), title: cat.title, icon: cat.icon,
      Component: (props: PluginSurfaceProps) => createElement(TabReveal, { ...props, category: cat.id, screen: Screen, tab: screenId(cat.id) }) }))
    : [client.addSettingsScreen({ id: SETTINGS_SCREEN, title: tr("settings.navigation.followUp"), icon: FOLLOW_UP_ICON, Component: (props: PluginSurfaceProps) => createElement(Screen, props) })];
  /** `category` may be anything a caller passes (a press event too): only a known category counts. */
  const open = (category?: unknown) => {
    const known = categoryOf(category);
    if (known) writeCategory(known, store);
    client.openSettings(native ? screenId(readCategory(store)) : SETTINGS_SCREEN);
  };
  openSettingsAt = open;
  return { native, open, remove: () => { for (const r of removers) r(); } };
}
