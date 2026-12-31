// An Action's command (`ask-to-run-shows-the-command`, invariant 1001): the command verbatim in monospace, wrapped at
// spaces and never cut, Copy, and Open in terminal where the workspace's host can open terminals. One component, drawn by the brief's body and the
// question body, so Home, the side panel, the pill above the composer, the chat card and phones all show the same row.
import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { Platform, View } from "react-native";
import * as sdk from "@getpaseo/plugin/client";
import { usePaseo } from "@getpaseo/plugin/client";
import { copyText, Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text } from "./text";
import { Button, Switch, useNow, type Theme } from "./kit";
import { useText } from "./i18n";
import { notice } from "./toast-store";
import { hostIdFor, hostUnknown, ownerPaseoFor, subscribeFleet, useRoutedRpc } from "./fleet";
import { commandRunRpc, signInAnswerRpc, terminalRunRpc } from "../shared/contracts";
import { took, type CommandEnd, type CommandRun } from "../shared/terminal-run";
import { asksInWords } from "../shared/terminal-asks";
import type { Risk } from "../shared/hard-to-undo";
import { openLink } from "./open-link";
import { scaleSize, useRoleScale } from "./type-scale";
import { hasTerminalFeed, hasPicture, RunTerminal, type Painted } from "./run-terminal";
import { notedHost } from "./last-known";
import { CardBoundary } from "./card-boundary";
import { canOpenTerminal, commandKey, knownTerminal, openInTerminal, terminalInFront, terminalName, terminalTab, typedClaim, type TerminalApi, type TerminalRef } from "../shared/terminal-command";
import { monoFamily, RichText } from "./rich-text";
import { CopyText, linesOf } from "./copy-text";
import { linesIn, readsAs } from "../shared/text-direction";
import { gestureNow } from "./gesture-clock";
import { addressBack } from "../shared/terminal-screen";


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
/** Where each command would run, once a card asked its worker. */
const HERE = new TypedMap<{ can: boolean; host: string; folder: string | null; risks: Risk[]; signIn: boolean; share: boolean; colours: string[][] }>();
/** What the developer chose about each command's output: a card drawn again, or Run again, still knows. */
const SHARE = new TypedMap<boolean>();
const subscribeTyped = (f: () => void) => { typedListeners.add(f); return () => { typedListeners.delete(f); }; };
/** What one of those maps holds for a command, followed. */
const useKnown = <V,>(map: ReadonlyMap<string, V>, key: string | null): V | undefined => { const read = () => key === null ? undefined : map.get(key); return useSyncExternalStore(subscribeTyped, read, read); };

// Read off the namespace: a Paseo before 0.21 has no useTerminals, and a named import would fail the whole module there.
const useTerminals = (sdk as { useTerminals?: (query?: { hosts?: readonly string[] }) => readonly TerminalRef[] }).useTerminals;
type LayoutTab = { id: string; paneId: string | null; panelId: string; params: Readonly<Record<string, unknown>> };
type LayoutState = { tabs: readonly LayoutTab[]; panes: readonly { id: string; kind: string }[]; focusedTabId: string | null };
type Layout = { get(): LayoutState; focus(tabId: string): void; move(tabId: string, placement: { type: "focused" }): unknown };
const useWorkspaceLayout = (sdk as { useWorkspaceLayout?: (workspaceId: string) => Layout }).useWorkspaceLayout;

/** Whether this ask's card leads with Run: Done beside it is then the quiet one (`run-on-the-card`). */
export function useLeadsWithRun(workspaceId: string | null | undefined, command: string | null | undefined): boolean {
  const key = workspaceId && command ? commandKey(workspaceId, command) : null;
  return !!useKnown(HERE, key)?.can;
}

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

/**
 * The command whose Run was just pressed, and what had the keyboard then: creating its terminal can remount the card, and
 * the new one takes the keyboard only while it is still there or nowhere (`run-on-the-card`).
 */
let pressedRun: { key: string; at: number; from: unknown } | null = null;
const activeElement = () => (globalThis as { document?: { activeElement: unknown; body: unknown } }).document;
const takeFocus = (key: string) => {
  const p = pressedRun; if (p?.key !== key || Date.now() - p.at > 20_000) return false;
  pressedRun = null; const doc = activeElement(), now = doc?.activeElement as { isConnected?: boolean } | null | undefined;
  return !doc || !now || now === doc.body || now === p.from;
};
/** Stop can appear right under the finger that pressed Run: the second tap of a double tap never stops the command. */
const DOUBLE_TAP_MS = 600;
/** A line of the card under the command. */
const line = (color: string) => ({ color, fontSize: 12, lineHeight: 17 });
const elapsed = (at: string, now: number) => took(Math.max(0, now - Date.parse(at)));
function Running({ at, theme }: { at: string; theme: Theme }) {
  const now = useNow(1_000), t = useText();
  return <Text style={{ ...line(theme.colors.foregroundMuted), fontWeight: "600" }}>{t("needsYou.command.running", { time: elapsed(at, now) })}</Text>;
}

/** A button of the frame that isn't the main one: an icon and its word, no box. */
function Quiet({ icon, title, label = title, hint, id, off = false, compact, theme: { colors: c }, onPress }: { icon: string; title: string; label?: string; hint?: string; id?: string; off?: boolean; compact: boolean; theme: Theme; onPress: () => void }) {
  return <Pressable nativeID={id} accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint} accessibilityState={{ disabled: off }} disabled={off} hitSlop={compact ? 4 : 2} onPress={onPress}
    style={state => ({ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8, minHeight: compact ? 40 : 26, borderRadius: 6, opacity: off ? 0.5 : 1, backgroundColor: (state as { hovered?: boolean }).hovered ? c.surface2 : "transparent" })}>
    <Icon name={icon} size={13} color={c.foregroundMuted} /><Text style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 16, fontWeight: "500" }}>{title}</Text></Pressable>;
}

export function CommandRow({ command, workspaceId, theme, compact, ran, running }: { command: string; workspaceId: string | null; theme: Theme; compact: boolean; ran?: CommandEnd; running?: CommandRun }) {
  const t = useText();
  const prepare = useRoutedRpc(terminalRunRpc), runRpc = useRoutedRpc(commandRunRpc), answer = useRoutedRpc(signInAnswerRpc);
  const mounted = usePaseo();
  const [busy, setBusy] = useState(false);
  const key = workspaceId ? commandKey(workspaceId, command) : null;
  const typed = !!useKnown(TYPED, key);
  // The line waits for the landing check, so it never says "in front" before that is known.
  const claim = useKnown(CLAIM, key);
  const live = useRef<readonly TerminalRef[]>([]);
  const layout = useRef<Layout | null>(null);
  const c = theme.colors;
  const monoText = { color: c.foreground, fontFamily: monoFamily, fontSize: 12, lineHeight: 18 };
  // Drawn again once the workspace's host is known.
  const known = () => !workspaceId || !hostUnknown(workspaceId); useSyncExternalStore(subscribeFleet, known, known);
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
  // Run needs the worker's live rows, which only the mounted host's own worker can send here.
  const here = useKnown(HERE, key), [starting, setStarting] = useState(false), [painted, setPainted] = useState<Painted | null>(null), [keyboard, setKeyboard] = useState(false);
  const mayRun = canOpen && ownHost && hasTerminalFeed;
  useEffect(() => {
    if (!mayRun) return;
    void runRpc({ workspaceId: workspaceId!, command }).then(r => { HERE.set(key!, r); }, () => undefined);
  }, [mayRun, workspaceId, command]); // eslint-disable-line react-hooks/exhaustive-deps
  const share = useKnown(SHARE, key) ?? !!here?.share;
  const canRun = mayRun && !!here?.can, stopId = useId(), textScale = useRoleScale("ui"), width = useRef(0), began = useRef(0);
  const lastTerminal = useRef<string | null>(null); if (running) lastTerminal.current = running.terminal;
  const shownTerminal = running?.terminal ?? (ran && lastTerminal.current && here && !here.signIn && hasPicture(lastTerminal.current) ? lastTerminal.current : null);
  const handle = () => running ? (terminals as { ref(id: string): { write(d: string): number; kill(): Promise<void> } }).ref(running.terminal) : null;
  const run = () => {
    if (!canRun || starting || running) return;
    setStarting(true); pressedRun = { key: key!, at: Date.now(), from: activeElement()?.activeElement ?? null };
    // As wide as the card shows without wrapping: its edges, a scrollbar's room, and a monospace letter at 0.6 of its size.
    const cols = Math.max(40, Math.min(160, Math.floor((width.current - (compact ? 26 : 42)) / (scaleSize(12, textScale) * 0.604)) || 80));
    void runRpc({ workspaceId: workspaceId!, command, run: { cols, share } }).catch(() => { pressedRun = null; notice(t("needsYou.command.runFailed")); }).finally(() => setStarting(false));
  };
  const stop = () => {
    // The worker presses Ctrl+C, so it knows that the developer stopped it (a-running-command-needs-nobody).
    if (gestureNow() - began.current >= DOUBLE_TAP_MS) void runRpc({ workspaceId: workspaceId!, command, stop: true }).catch(() => { handle()?.write("\x03"); });
  };
  // Once it ended, the tab it ran in is no longer one the command waits in.
  useEffect(() => { began.current = gestureNow(); if (!running && key && lastTerminal.current && TYPED.get(key) === lastTerminal.current) { TYPED.delete(key); CLAIM.delete(key); } }, [running?.at]); // eslint-disable-line react-hooks/exhaustive-deps
  const write = (d: string) => {
    // The address a sign-in ended on belongs to the command's own computer (a-sign-in-comes-back-to-its-command).
    if (running && [painted?.back ?? null, ...painted?.came ?? []].some(b => addressBack(d, b))) void answer({ terminal: running.terminal, address: d.trim() }).then(r => r.ok, () => false).then(ok => { if (!ok) notice(t("needsYou.command.backFailed")); });
    else handle()?.write(d);
  };
  const site = running ? painted?.site && new URL(painted.site).host : null, risks = canRun && !running ? here!.risks : [];
  const openSite = () => { const go = () => { void openLink(painted!.site!, { workspaceId }).catch(() => undefined); }; if (painted!.code) void copyText(painted!.code).then(() => notice(t("needsYou.command.copied")), () => undefined); go(); };
  const copy = () => { void copyText(command).then(() => notice(t("needsYou.command.copied")), () => notice(t("needsYou.command.copyFailed"))); };
  const open = () => {
    if (!canOpen || busy) return;
    setBusy(true);
    // This press's own check decides the line: an earlier claim never shows while it runs or after it fails.
    CLAIM.delete(key!);
    // A running command has its terminal: it is brought forward, never typed again.
    if (running) TYPED.set(key!, running.terminal);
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
  const said = (words: string, color = c.foregroundMuted, live = false) => <Text {...(live ? { accessibilityLiveRegion: "polite" as const } : {})} style={{ ...line(color), ...(color === c.statusWarning ? { fontWeight: "600" as const } : {}) }}>{words}</Text>;
  // A sign-in in the browser, and nothing to type here: the cursor stands on an empty row, and the last thing said is that
  // it waits, or the page or code itself. In doubt it asks: a sign-in that is over may be followed by a question.
  const lines = painted?.sign ? painted.rows.map(r => r.map(x => x.t).join("").trim()) : [];
  const end = lines.map(Boolean).lastIndexOf(true), saysSo = end >= 0 && (/\bwaiting\b/i.test(lines[end]!) || !!painted!.code && lines[end]!.includes(painted!.code) || painted!.rows[end]!.some(r => !!r.u && r.u === painted!.site));
  const elsewhere = saysSo && !!painted!.cursor && !lines[painted!.cursor[0]] && !asksInWords(lines.filter(Boolean));
  // On a phone the one main button has a row of its own, over the quiet ones.
  const main = site ? <Button theme={theme} compact={compact} grow={compact} kind="primary" icon="ExternalLink" shortTitle={painted!.code ? t("needsYou.command.copyAndOpenShort") : undefined} title={t(painted!.code ? "needsYou.command.copyAndOpen" : "needsYou.command.openSite", { site })} onPress={openSite} />
    : canRun && !running && <Button theme={theme} compact={compact} grow={compact} kind={risks.length ? "risk" : "primary"} icon="Play" title={t(ran ? "needsYou.command.runAgain" : "needsYou.command.run")} accessibilityHint={t("needsYou.command.runHint")} loading={starting} disabled={starting} onPress={run} />;
  const mainRow = !!main && compact ? <View style={{ flexBasis: "100%", flexDirection: "row" }}>{main}</View> : main;
  return <View style={{ gap: 8 }} onLayout={e => { width.current = e.nativeEvent.layout.width; }}>
    {(busy || typed) && canOpen && <CardBoundary theme={theme} compact={compact} name="terminals" drop><TerminalsLive list={live} layout={layout} hostId={hostId!} workspaceId={workspaceId!} ownHost={ownHost} theme={theme} /></CardBoundary>}
    {/* One frame: the command, its terminal, and one bar with its state and what can be done. */}
    <View style={{ borderRadius: 8, borderWidth: 1, borderColor: keyboard ? c.accent : c.border, backgroundColor: c.surface1, overflow: "hidden" }}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 6, minWidth: 0, paddingLeft: 10, paddingRight: 4, paddingVertical: compact ? 2 : 4 }}>
        {/* Wrapped, never cut: the developer reads every word before running it. */}
        <Text accessibilityLabel={t("needsYou.command.label", { command })} selectable style={[monoText, { flex: 1, minWidth: 0, paddingVertical: compact ? 9 : 4 }]}>{words(command, monoText)}</Text>
        <Quiet theme={theme} compact={compact} icon="Copy" title={t("needsYou.command.copy")} label={t("needsYou.command.copyLabel")} onPress={copy} />
      </View>
      {shownTerminal && hasTerminalFeed && ownHost && <RunTerminal key={shownTerminal} command={command} terminal={shownTerminal} palettes={here?.colours} live={!!running} write={write} theme={theme} compact={compact} workspaceId={workspaceId!} leaveTo={stopId} takeFocus={() => takeFocus(key!)} onPicture={setPainted} onKeyboard={setKeyboard} />}
      {risks.length > 0 && <Text style={{ color: c.statusDanger, fontSize: 13, lineHeight: 19, fontWeight: "700", paddingHorizontal: 10, paddingBottom: 8 }}>{risks.map(r => t(`needsYou.command.risk.${r}`)).join(" ")}</Text>}
      {canRun && !running && here && !here.signIn && <View style={{ gap: 2, paddingHorizontal: 10, paddingVertical: 8, borderTopWidth: 1, borderTopColor: c.border }}><View style={{ flexDirection: "row" }}><Switch theme={theme} compact={compact} label={t("needsYou.command.share")} value={share} onChange={on => SHARE.set(key!, on)} /></View>
        <Text style={line(c.foregroundMuted)}>{t("needsYou.command.shareLimit")}</Text></View>}
      {running && painted?.back && <Text style={[line(c.foregroundMuted), { paddingHorizontal: 10, paddingVertical: 6 }]}>{t("needsYou.command.back")}</Text>}
      {(canOpen || running || ran) && <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", columnGap: 8, rowGap: 4, paddingLeft: 10, paddingRight: 6, paddingVertical: 6, borderTopWidth: 1, borderTopColor: c.border }}>
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: compact ? "100%" : 140, minWidth: 0, flexDirection: "row", flexWrap: "wrap", columnGap: 10 }}>
          {running && (running.asks ? said(t(elsewhere ? "needsYou.command.signInWaits" : "needsYou.command.asks"), c.statusWarning, true) : <Running at={running.at} theme={theme} />)}
          {!!ran && said(`${ran.code === null ? t("needsYou.command.lost") : t("needsYou.command.failed", { code: ran.code })}${ran.signIn ? ` ${t("needsYou.command.signInCame")}` : ""}`, c.statusDanger, true)}
          {canRun && !running && here && said(here.folder ? t("needsYou.command.where", { host: here.host, folder: here.folder }) : t("needsYou.command.whereHost", { host: here.host }))}
          {canRun && !running && here?.signIn && said(t("needsYou.command.signIn"))}
          {typed && claim && !running && said(claim === "front" ? t("needsYou.command.typed") : t(claim === "behind" ? "needsYou.command.typedBehind" : "needsYou.command.typedTab", { name: terminalName(command) }), undefined, true)}
          {/* Only when it helps: how to answer, or how to leave. */}
          {running && (keyboard ? !compact && said(t("needsYou.command.leave", { keys: "Ctrl+Enter" })) : running.asks && !elsewhere && said(t("needsYou.command.pressToType")))}
        </View>
        {compact && mainRow}
        {canOpen && <Quiet theme={theme} compact={compact} icon="SquareTerminal" title={t("needsYou.command.open")} hint={running ? undefined : t("needsYou.command.openHint")} off={busy} onPress={open} />}
        {running && <Quiet theme={theme} compact={compact} id={stopId} icon="Square" title={t("needsYou.command.stop")} hint={t("needsYou.command.stopHint")} onPress={stop} />}
        {!compact && mainRow}
      </View>}
    </View>
  </View>;
}

/** The text in parts that each read one way (a-paragraph-reads-by-its-letters): neighbouring lines of one direction stay together, a code block whole. */
function partsOf(text: string): string[] {
  if (!readsAs(text) || text.includes("```")) return [text];
  const parts: string[] = []; let way: string | null = null;
  for (const line of linesIn(text)) {
    const own: string | null = readsAs(line) ?? (/\p{L}/u.test(line) ? "ltr" : way);
    if (parts.length && (own === way || way === null)) parts[parts.length - 1] += line; else parts.push(line);
    way = own;
  }
  return parts;
}

/** Why to run it (a-text-beside-a-command-explains-it): an agent's words to read, so their links and Markdown work; no box, no Copy, folded when long. */
export function WhyText({ text, theme, compact }: { text: string; theme: Theme; compact: boolean }) {
  const scale = useRoleScale("content");
  return <CopyText text={text} theme={theme} compact={compact} read={(width, lines = Infinity) => <View style={{ minWidth: 0 }}>{partsOf(text).map((part, i) => {
    const left = lines; lines -= linesOf(part.trimEnd(), width, scale);
    return left > 0 && <RichText key={i} selectable markdown={theme.colors} numberOfLines={left === Infinity ? undefined : left} style={{ color: theme.colors.foreground, fontSize: compact ? 14 : 13, lineHeight: compact ? 21 : 20 }}>{part.replace(/\n$/, "")}</RichText>;
  })}</View>} />;
}
