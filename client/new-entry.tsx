import { featureOnNow } from "./features";
import { useSyncExternalStore } from "react";
import { Platform } from "react-native";
import { Text } from "./text";
import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { OwnedSidebarRow } from "./sidebar-mark";
import { useNewOpen } from "./new";
import type { NewKey } from "./search-key";
import { displayValues, subscribeDisplay } from "./display-store";
import { sidebarVisibility } from "./sidebar-visibility";
import { ROW_ICONS, ownedTitle, rowRegistered } from "../shared/sidebar-rows";
import { NEW_NAME } from "../shared/new-name";
import { useKeyBadge } from "./key-badge";
import { NEW_ACTION } from "./anywhere-actions";

/**
 * The sidebar's New row (`addSidebarHeaderItem`, id "new"): a + and "New", with New's key on the right on desktop web.
 * It opens New the same way as ⌘K and the key (index.client.tsx `enterNew`) (on a phone, the list screen), and reads as active
 * while New is open. Reads nothing.
 */
export function NewSidebarRow(key: NewKey, enter: (openScreen: PluginSidebarItemProps["openScreen"]) => void) {
  return function FollowNewRow({ openScreen, theme }: PluginSidebarItemProps) {
    const label = useSyncExternalStore(key.subscribe, key.label, key.label);
    // Paseo 0.20: Paseo's badge (keys-are-paseo-actions-on-0-20), which follows Settings → Shortcuts.
    const badge = useKeyBadge(NEW_ACTION);
    const open = useNewOpen();
    return <OwnedSidebarRow theme={theme} icon={ROW_ICONS.dispatch} label={NEW_NAME} active={open} onPress={() => enter(openScreen)}
      trailing={badge && Platform.OS === "web" ? badge : label && Platform.OS === "web" ? <Text accessibilityElementsHidden importantForAccessibility="no" style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>{label}</Text> : undefined} />;
  };
}

/**
 * The row is optional (new-row-is-optional): it follows the Display switch `enable_new_sidebar_row`, registered while
 * on and removed while off, on every device the developer uses and live when an agent's set_display changes it. It
 * registers at once as the last read (or, unread, the default: one row, so no row of its own) says, so most hosts
 * never flash, and each Display read after that adds or removes it. Off
 * touches nothing else: Home's + New, ⌘K and New's key keep opening New.
 */
export function contributeNewRow(client: Pick<PluginClientContext, "addSidebarHeaderItem">, key: NewKey, enter: (openScreen: PluginSidebarItemProps["openScreen"]) => void) {
  const row = sidebarVisibility(() => client.addSidebarHeaderItem({ id: "new", title: ownedTitle(NEW_NAME), Component: NewSidebarRow(key, enter) }));
  row.set(rowRegistered("new", { values: displayValues(), dispatch: featureOnNow("dispatch"), prs: false }));
  // The row shows while its own switch and Dispatch's (invariant 242) are both on; either one off removes it.
  // With one row (one-sidebar-row) Dispatch is a button on Follow-up's row instead.
  const off = subscribeDisplay(values => row.set(rowRegistered("new", { values, dispatch: featureOnNow("dispatch"), prs: false })));
  return () => { off(); row.dispose(); };
}

