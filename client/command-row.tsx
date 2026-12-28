// An Action's command (`ask-to-run-shows-the-command`, invariant 1001): the command verbatim in monospace, wrapped at
// spaces and never cut, Copy, and Open in terminal where the workspace's host can open terminals. One component, drawn by the brief's body and the
// question body, so Home, the side panel, the pill above the composer, the chat card and phones all show the same row.
import { useRef, useState, useSyncExternalStore } from "react";
import { Platform, View } from "react-native";
import * as sdk from "@getpaseo/plugin/client";
import { usePaseo } from "@getpaseo/plugin/client";
import { copyText } from "@getpaseo/plugin/client/ui";
import { Pressable, Text } from "./text";
import { Button, type Theme } from "./kit";
import { useText } from "./i18n";
import { notice } from "./toast-store";
import { hostIdFor, ownerPaseoFor, useRoutedRpc } from "./fleet";
import { terminalRunRpc } from "../shared/contracts";
import type { CommandEnd } from "../shared/terminal-run";
import { notedHost } from "./last-known";
import { CardBoundary } from "./card-boundary";
import { canOpenTerminal, commandKey, knownTerminal, openInTerminal, terminalInFront, terminalName, terminalTab, typedClaim, type TerminalApi, type TerminalRef } from "../shared/terminal-command";

const mono = () => (Platform.OS === "ios" ? "Menlo" : "ui-monospace, SFMono-Regular, Menlo, monospace");

/**
 * Paseo's app keeps its list of terminals only while a surface subscribes to it, and opens a tab only for a terminal
 * on that list, found by the list's own ref. Mounted while Open in terminal runs: it keeps the list live and hands it
 * to the focus, which takes the new terminal's ref from it (shared/terminal-command.ts knownTerminal).
 */
/**
 * The terminal each command was typed into, per workspace and command, for this app session: a second Open in terminal
 * focuses it instead of typing the command again, and the card keeps saying it was typed while it stays open.
 */
// Creating the terminal opens its tab, which can remount this card mid-press: every mounted row reads the map through
// a subscription, so the remounted one says "Typed" too.
const typedListeners = new Set<() => void>();
class TypedMap<V> extends Map<string, V> {
  override set(key: string, v: V) { super.set(key, v); typedListeners.forEach(f => f()); return this; }
  override delete(key: string) { const had = super.delete(key); if (had) typedListeners.forEach(f => f()); return had; }
}
const TYPED = new TypedMap<string>();
/** What the card may say about where each typed command is (`open-in-terminal-lands-on-typed-tab`): cleared on each press, set once its check settles. */
const CLAIM = new TypedMap<ReturnType<typeof typedClaim>>();
const subscribeTyped = (f: () => void) => { typedListeners.add(f); return () => { typedListeners.delete(f); }; };

// Read off the namespace: a Paseo before 0.21 has no useTerminals, and a named import would fail the whole module there.
const useTerminals = (sdk as { useTerminals?: (query?: { hosts?: readonly string[] }) => readonly TerminalRef[] }).useTerminals;
type LayoutTab = { id: string; paneId: string | null; panelId: string; params: Readonly<Record<string, unknown>> };
type LayoutState = { tabs: readonly LayoutTab[]; panes: readonly { id: string; kind: string }[]; focusedTabId: string | null };
type Layout = { get(): LayoutState; focus(tabId: string): void; move(tabId: string, placement: { type: "focused" }): unknown };
const useWorkspaceLayout = (sdk as { useWorkspaceLayout?: (workspaceId: string) => Layout }).useWorkspaceLayout;

/**
 * Keeps the app's terminal list live for the workspace's own host only: Paseo's useTerminals throws when any host it
 * reaches reports a terminal error, and unscoped, one such host would leave this list empty and every focus failing.
 * Also hands over the workspace's layout (Paseo's own host's workspaces only), which says which tab is in front.
 */
function TerminalsLive({ list, layout, hostId, workspaceId, ownHost, theme }: { list: { current: readonly TerminalRef[] }; layout: { current: Layout | null }; hostId: string; workspaceId: string; ownHost: boolean; theme: Theme }) {
  list.current = useTerminals!({ hosts: [hostId] });
  return ownHost && typeof useWorkspaceLayout === "function" ? <CardBoundary theme={theme} compact={false} name="terminals" drop><LayoutLive layout={layout} workspaceId={workspaceId} /></CardBoundary> : null;
}
function LayoutLive({ layout, workspaceId }: { layout: { current: Layout | null }; workspaceId: string }) {
  layout.current = useWorkspaceLayout!(workspaceId);
  return null;
}

/**
 * The command split at its spaces for web, so a line breaks only between arguments and never inside `docs-site` or
 * `--wait` (a break there reads as two arguments): each word unbreakable, and a word too long for a narrow line broken
 * at the line's edge rather than at its own hyphens. Every piece keeps the monospace style; the text, selection and copy
 * stay the command exactly.
 */
const LONG_WORD = 40;
function words(command: string, style: object) {
  if (Platform.OS !== "web") return command;
  return command.split(/( +)/).map((part, i) => part.trim()
    ? <Text key={i} style={[style, { whiteSpace: part.length <= LONG_WORD ? "nowrap" : "normal", wordBreak: part.length <= LONG_WORD ? "normal" : "break-all" } as object]}>{part}</Text>
    : part);
}

export function CommandRow({ command, workspaceId, theme, compact, ran }: { command: string; workspaceId: string | null; theme: Theme; compact: boolean; ran?: CommandEnd }) {
  const t = useText();
  const prepare = useRoutedRpc(terminalRunRpc);
  const mounted = usePaseo();
  const [busy, setBusy] = useState(false);
  const key = workspaceId ? commandKey(workspaceId, command) : null;
  const typed = useSyncExternalStore(subscribeTyped, () => !!key && TYPED.has(key), () => false);
  // The line waits for the landing check, so it never says "in front" before that is known.
  const claim = useSyncExternalStore(subscribeTyped, () => (key && CLAIM.get(key)) || null, () => null);
  const live = useRef<readonly TerminalRef[]>([]);
  const layout = useRef<Layout | null>(null);
  const c = theme.colors;
  const monoText = { color: c.foreground, fontFamily: mono(), fontSize: 12, lineHeight: 18 };
  // The workspace's own host opens the terminal; the mounted app focuses it (its ref names that host).
  const hostId = workspaceId ? hostIdFor(workspaceId, notedHost()) : null;
  const owner = (workspaceId ? ownerPaseoFor(workspaceId) : null) ?? mounted;
  const terminals = (owner as { terminals?: unknown }).terminals;
  // Paseo's layout covers the mounted host's workspaces only; another host's landing can't be confirmed.
  const ownHost = !!workspaceId && !ownerPaseoFor(workspaceId);
  const focusable = (mounted as { terminals?: unknown }).terminals;
  // Hidden where the app can't focus a terminal tab (Paseo before 0.21), or the owner can't create one. Copy stays.
  // Paseo's phone apps open terminal tabs too (the compact header lists them), so phones keep the button.
  const canOpen = !!workspaceId && typeof useTerminals === "function" && typeof (terminals as Partial<TerminalApi> | undefined)?.create === "function" && canOpenTerminal(focusable, hostId);
  const copy = () => { void copyText(command).then(() => notice(t("needsYou.command.copied")), () => notice(t("needsYou.command.copyFailed"))); };
  const open = () => {
    if (!canOpen || busy) return;
    setBusy(true);
    // This press's own check decides the line: an earlier claim never shows while it runs or after it fails.
    CLAIM.delete(key!);
    const create = terminals as TerminalApi, focus = focusable as TerminalApi;
    void openInTerminal({ create: o => create.create(o), workspaceId: workspaceId!, command, typed: TYPED,
      prepare: async () => (await prepare({ workspaceId: workspaceId!, command })).start,
      // Unknown (null) until the app's list has loaded: then a known tab is still focused, never typed into again.
      alive: id => live.current.length ? live.current.some(r => r.hostId === hostId && r.id === id) : null,
      focus: id => { const ref = knownTerminal(live.current, hostId!, id); if (!ref) throw new Error("The app hasn't listed the terminal yet"); focus.ref(ref).focus?.(); },
      // Checked by id, never assumed from a focus call that returned (open-in-terminal-lands-on-typed-tab).
      landed: id => ownHost && layout.current ? terminalInFront(layout.current.get(), id) : null,
      front: id => {
        const l = layout.current; if (!l) return;
        const state = l.get(); const tab = terminalTab(state, id); if (!tab) return;
        // A tab in the hidden Explorer comes to the focused pane; any other is focused where it is.
        if (state.panes.find(p => p.id === tab.paneId)?.kind === "explorer") l.move(tab.id, { type: "focused" }); else l.focus(tab.id);
      } })
      .then(r => { CLAIM.set(key!, typedClaim(r.landed)); })
      .catch(() => notice(t("needsYou.command.openFailed")))
      .finally(() => setBusy(false));
  };
  return <View style={{ gap: 8 }}>
    {(busy || typed) && canOpen && <CardBoundary theme={theme} compact={compact} name="terminals" drop><TerminalsLive list={live} layout={layout} hostId={hostId!} workspaceId={workspaceId!} ownHost={ownHost} theme={theme} /></CardBoundary>}
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6, minWidth: 0, borderRadius: 8, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface1, paddingLeft: 10, paddingRight: 4, paddingVertical: compact ? 2 : 4 }}>
      {/* Wrapped, never cut: the developer reads every word before running it. */}
      <Text accessibilityLabel={t("needsYou.command.label", { command })} selectable style={[monoText, { flex: 1, minWidth: 0, paddingVertical: compact ? 9 : 4 }]}>{words(command, monoText)}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={t("needsYou.command.copyLabel")} hitSlop={compact ? 8 : 4} onPress={copy}
        style={state => ({ paddingHorizontal: 8, minHeight: compact ? 36 : 26, justifyContent: "center", borderRadius: 6, backgroundColor: (state as { hovered?: boolean }).hovered ? c.surface2 : "transparent" })}>
        <Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 16, fontWeight: "500" }}>{t("needsYou.command.copy")}</Text>
      </Pressable>
    </View>
    {!!ran && <Text accessibilityLiveRegion="polite" style={{ color: c.statusDanger, fontSize: 12, lineHeight: 17 }}>{t("needsYou.command.failed", { code: ran.code })}</Text>}
    {canOpen && <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", columnGap: 10, rowGap: 6 }}>
      <Button theme={theme} compact={compact} icon="SquareTerminal" title={t("needsYou.command.open")} accessibilityHint={t("needsYou.command.openHint")} loading={busy} disabled={busy} onPress={open} />
      {typed && claim && <Text accessibilityLiveRegion="polite" style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 12, lineHeight: 17 }}>{claim === "front" ? t("needsYou.command.typed") : t(claim === "behind" ? "needsYou.command.typedBehind" : "needsYou.command.typedTab", { name: terminalName(command) })}</Text>}
    </View>}
  </View>;
}
