import { useSyncExternalStore } from "react";
import { View } from "react-native";
import * as sdk from "@getpaseo/plugin/client";
import { useText } from "./i18n";
import { Button, type Theme } from "./kit";
import { hoverTitle } from "./hover-title";
import { leaveTo, type Leave, type LeaveWorkspace } from "../shared/prs-leave";

type Ref = LeaveWorkspace & { readonly key: string };
const refs = sdk as unknown as { useWorkspaces?(query?: object): readonly Ref[]; useWorkspace?(ref: Ref | string): { title?: string | null; name?: string } | null };
/** The browser's own list of this app's history (Chromium, so Paseo's desktop app too, and current Safari and Firefox). */
type Web = {
  navigation?: { entries(): readonly { url: string | null }[]; currentEntry: { index: number } | null; addEventListener(t: string, f: () => void): void; removeEventListener(t: string, f: () => void): void };
  history?: { go(steps: number): void };
};
const web = globalThis as unknown as Web;
const watchPlace = (changed: () => void) => { web.navigation?.addEventListener("currententrychange", changed); return () => web.navigation?.removeEventListener("currententrychange", changed); };
const placeAt = () => web.navigation?.currentEntry?.index ?? -1;
/** The hosts Paseo has listed a workspace of since the app opened: from then on, one it doesn't list is gone. */
const listed = new Set<string>();
const NONE: readonly Ref[] = [];
/** The page's own screen, Home's, and the way there (index.client.tsx). */
export type LeaveDeps = { screen: string; home: string; openHome: () => void };

/**
 * Close, at the left of the Pull requests page's header while Paseo's sidebar is closed: leaves the page for where the
 * developer came from, or Home (shared/prs-leave.ts). Where the browser can't list its history, it is Home.
 */
export function LeavePrs({ theme, to: { screen, home, openHome } }: { theme: Theme; to: LeaveDeps }) {
  const tr = useText();
  const at = useSyncExternalStore(watchPlace, placeAt, placeAt);
  const workspaces = refs.useWorkspaces?.({}) ?? NONE;
  for (const w of workspaces) listed.add(w.hostId);
  const where = (): Leave<Ref> => leaveTo({ entries: web.navigation?.entries() ?? null, at: placeAt(), screen, home, workspaces, listed });
  const back = at < 0 ? { kind: "home" as const } : where();
  const ref = back.kind === "back" && back.place?.kind === "workspace" ? back.place.ref : null;
  const known = refs.useWorkspace?.(ref ?? "") ?? null;
  const named = ref ? known?.title || known?.name || null : back.kind === "home" || back.place?.kind === "home" ? tr("prs.leave.home") : null;
  const title = tr("prs.leave.close"), words = named ? tr("prs.leave.to", { place: named }) : title;
  const press = () => { const now = where(); if (now.kind === "back") web.history?.go(-now.steps); else openHome(); };
  return <View {...hoverTitle(words)} style={{ flexShrink: 0, marginRight: 8 }}>
    <Button theme={theme} icon="X" title={title} accessibilityLabel={words} onPress={press} testID="follow-up-prs-leave" />
  </View>;
}
