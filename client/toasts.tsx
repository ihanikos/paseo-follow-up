import { useText } from "./i18n";
import { useEffect, useState, useSyncExternalStore } from "react";
import { AppRegistry, Platform, View } from "react-native";
import { Pressable, Text } from "./text";
import { Component, type ReactNode } from "react";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { Theme } from "./kit";
import { useHoverWithin } from "./hover-within";
import { composerBox, toastPlace, type Box } from "./toast-place";

/**
 * Follow-up's one toast system. Paseo's toast API (`useToast`) shows one message at a time, with no buttons and no
 * toast that stays, so an error that needs Retry and Open can't go through it. ToastHost draws Follow-up's toasts
 * in the host toast's own place and shape (top centre, 92 % up to 480 px, surface0, a 1 px border that turns
 * destructive on an error, md shadow) and stacks them below it. Every Follow-up success and error goes here while a
 * Follow-up root is mounted; with none mounted, `runAction` falls back to the host toast, so nothing is lost silently.
 * Toasts appear without motion (nothing to reduce) and never take focus.
 */

export { pushToast, dismissToast, notice, runAction, runUndoable, openQuestion, useQuestionOpener, hasToastHost } from "./toast-store";
import { dismissToast, drawsTold, emit, holdToast, hosts, shownToasts, subscribe, undoShortcut, type KeyLike, type ToastItem } from "./toast-store";
import { hoverTitle } from "./hover-title";
import { LabelHost, setLabelPalette } from "./label-tip";
import { useScaledSize } from "./type-scale";
import { labelPalette } from "../shared/hover-title";
type UndoKey = KeyLike & { preventDefault(): void; stopPropagation(): void };
const isMac = () => /Mac|iPhone|iPad/.test((globalThis as { navigator?: { platform?: string } }).navigator?.platform ?? "");
/** Web only: the Undo button's name says its key, so screen readers and hover-less users can find it. */
const undoKeyHint = () => Platform.OS === "web" ? (isMac() ? " (⌘Z)" : " (Ctrl+Z)") : "";
let nextHost = 1;

// The host toast's tokens (Paseo 0.15 app-toast): radius 2xl, padding 8/12, gap 8, top 12 below the safe area (toastPlace).
const GAP = 8;

/** Web: where Paseo's own toast ends, so Follow-up's stack sits below it rather than on top of it. */
/** Where Paseo's own toast last sat (its top), so Follow-up's lands in the same place when it shows alone. */
let hostTop = 0;
/**
 * Phones: the bottom dock a screen marks with this nativeID (Home's moves and reply). Follow-up's toasts sit just above
 * it, in thumb reach, never over the screen's heading (a toast at the top covered "WEB-17 Saved search filters").
 */
export const TOAST_ANCHOR = "follow-up-toast-anchor";
type AnchorEl = { getBoundingClientRect(): { top: number; height: number }; parentElement: AnchorEl | null };
function anchorTop(): number {
  const doc = (globalThis as { document?: { getElementById(id: string): AnchorEl | null; querySelectorAll(sel: string): ArrayLike<AnchorEl> } }).document;
  if (Platform.OS !== "web" || !doc) return 0;
  const box = doc.getElementById(TOAST_ANCHOR)?.getBoundingClientRect();
  if (box && box.height > 0) return box.top;
  return composerTop(doc);
}
/**
 * No Follow-up dock on screen (a toast from a card in Paseo's chat, docs/assistant-cards.md): the host's composer is
 * the dock (`composerBox`, client/toast-place.ts), lifted over Paseo's scroll-to-bottom button; 0 when there is none.
 */
function composerTop(doc: { querySelectorAll(sel: string): ArrayLike<AnchorEl> }): number {
  const box = composerNear(doc, true);
  return box ? box.top : 0;
}
/**
 * `guess`: also step over any button centred above the composer (phones, a Paseo without the scroll button's test
 * id). Never on desktop: the chat's own turn footer ("Worked for 0s") sits there and lifted the toast onto the card.
 */
function composerNear(doc: { querySelectorAll(sel: string): ArrayLike<AnchorEl> }, guess: boolean): Box | null {
  const g = globalThis as { innerHeight?: number; innerWidth?: number };
  const box = composerBox(doc as never, g.innerHeight ?? 0, g.innerWidth ?? 0);
  return box ? { ...box, top: above(doc, box.top, guess) } : null;
}
/** Desktop, a card's toast (`near`): the composer's box, or null (no composer: the toast keeps the top). */
function desktopComposer(): Box | null {
  const doc = (globalThis as { document?: { querySelectorAll(sel: string): ArrayLike<AnchorEl> } }).document;
  return Platform.OS === "web" && doc ? composerNear(doc, false) : null;
}
/**
 * Paseo floats a round "scroll to the newest message" button centred just above its composer while the chat isn't at
 * the bottom; the toast goes above it, never on it. Paseo's own test id finds it (`scroll-to-bottom-button`, 48 px,
 * Paseo 0.21); else any button centred in the window in the 160 px band over the composer (never its label: the
 * host's words follow its language).
 */
type BoxEl = { getBoundingClientRect(): { top: number; bottom: number; left: number; right: number; height: number }; checkVisibility?(o: object): boolean };
/** Shown, not just laid out: Paseo keeps its scroll button in the page at opacity 0 while the chat is at its end. */
const shown = (el: BoxEl) => el.checkVisibility ? el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : true;
function above(doc: { querySelectorAll(sel: string): ArrayLike<AnchorEl> }, top: number, guess = true): number {
  const width = (globalThis as { innerWidth?: number }).innerWidth ?? 0;
  if (!width) return top;
  let out = top;
  for (const el of Array.from(doc.querySelectorAll('[data-testid="scroll-to-bottom-button"]')) as unknown as BoxEl[]) {
    const b = el.getBoundingClientRect();
    if (b.height > 0 && b.bottom <= top + 1 && shown(el)) out = Math.min(out, b.top);
  }
  if (out < top || !guess) return out;
  for (const el of Array.from(doc.querySelectorAll("[role=button],button")) as unknown as BoxEl[]) {
    const b = el.getBoundingClientRect();
    const mid = (b.left + b.right) / 2;
    if (b.height > 0 && b.height <= 72 && b.bottom <= top && b.top >= top - 160 && Math.abs(mid - width / 2) < width / 6 && shown(el)) out = Math.min(out, b.top);
  }
  return out;
}
function hostToastBottom(): number {
  type Box = { top: number; bottom: number; height: number };
  type El = { closest(sel: string): El | null; parentElement: El | null; getBoundingClientRect(): Box };
  const doc = (globalThis as { document?: { querySelector(sel: string): El | null } }).document;
  if (Platform.OS !== "web" || !doc) return 0;
  const node = doc.querySelector('[data-testid="app-toast-message"]');
  const box = (node?.closest('[role="alert"], [aria-live]') ?? node?.parentElement)?.getBoundingClientRect();
  if (box && box.height > 0) { hostTop = box.top; return box.bottom; }
  return 0;
}

/**
 * Mounted beside WhatsNewGate on every Follow-up root (Home, the panel, the sidebar row). Only the first mounted
 * host draws, so two open surfaces never show the same toast twice.
 */
/** `labels={false}`: a host inside a clipped frame (a card) never draws long-press labels, which it would cut off. */
export function ToastHost({ theme, compact, labels = true }: { theme: Theme; compact: boolean; labels?: boolean }) {
  const [hostId] = useState(() => nextHost++);
  useEffect(() => { hosts.push(hostId); emit(); const untold = drawsTold(); return () => { untold(); hosts.splice(hosts.indexOf(hostId), 1); emit(); }; }, [hostId]);
  const leader = useSyncExternalStore(subscribe, () => hosts[0] === hostId, () => false);
  // Web: every Follow-up root sits inside a clipped container (sidebar row, panel, Home), where position: fixed is
  // trapped and the toast never shows. The leader hands its theme to a layer of its own on document.body.
  const layered = Platform.OS === "web" && webLayer();
  useEffect(() => { if (layered && leader) setLayerProps({ theme, compact }); }, [layered, leader, theme, compact]);
  // Long-press labels (client/label-tip.tsx) wear the leader's theme, inverted.
  // At Interface size: the web label is a DOM node, which Text's scaling never reaches.
  const labelPx = useScaledSize(13);
  useEffect(() => { if (leader) setLabelPalette({ ...labelPalette(theme.colors), fontPx: labelPx }); }, [leader, theme, labelPx]);
  // Ctrl/Cmd+Z runs the showing Undo toast's Undo (undoShortcut decides when). One listener: the leader's.
  useEffect(() => {
    const doc = (globalThis as { document?: { addEventListener(t: string, f: (e: UndoKey) => void, c: boolean): void; removeEventListener(t: string, f: (e: UndoKey) => void, c: boolean): void } }).document;
    if (Platform.OS !== "web" || !leader || !doc) return;
    const mac = isMac();
    // Stopped here: the host's own Ctrl/Cmd+Z mustn't also act on the same press.
    const onKey = (e: UndoKey) => { if (undoShortcut(e, mac)) { e.preventDefault(); e.stopPropagation(); } };
    doc.addEventListener("keydown", onKey, true);
    return () => doc.removeEventListener("keydown", onKey, true);
  }, [leader]);
  if (layered) return null;
  // The long-press labels' host on native (client/label-tip.tsx); the web draws them on the body instead.
  return <>{leader && <ToastStack theme={theme} compact={compact} />}{labels && <LabelHost />}</>;
}

// ---------- web: a top-level layer outside every Follow-up container ----------

let layerProps: { theme: Theme; compact: boolean } | null = null;
const layerListeners = new Set<() => void>();
function setLayerProps(next: { theme: Theme; compact: boolean }) { layerProps = next; for (const l of layerListeners) l(); }
const LAYER_KEY = "follow-up-toasts";
let layerMounted: boolean | null = null;

/** Mounts the toast layer once: a pointer-transparent div on document.body with its own react-native-web root. */
function webLayer(): boolean {
  if (layerMounted !== null) return layerMounted;
  try {
    type El = { id: string; setAttribute(k: string, v: string): void; appendChild(c: El): void };
    const doc = (globalThis as { document?: { body?: El; createElement(tag: string): El } }).document;
    if (!doc?.body || typeof AppRegistry?.runApplication !== "function") return (layerMounted = false);
    const root = doc.createElement("div");
    root.id = LAYER_KEY;
    root.setAttribute("style", "position:fixed;inset:0 0 auto 0;height:0;overflow:visible;z-index:2147483000;pointer-events:none;");
    doc.body.appendChild(root);
    AppRegistry.registerComponent(LAYER_KEY, () => ToastLayer);
    AppRegistry.runApplication(LAYER_KEY, { rootTag: root, initialProps: {} });
    return (layerMounted = true);
  } catch { return (layerMounted = false); }
}

function ToastLayer() {
  const props = useSyncExternalStore(l => { layerListeners.add(l); return () => { layerListeners.delete(l); }; }, () => layerProps, () => layerProps);
  const hosted = useSyncExternalStore(subscribe, () => hosts.length > 0, () => false);
  if (!props || !hosted) return null;
  return <IconSafe><ToastStack theme={props.theme} compact={props.compact} /></IconSafe>;
}

/** The layer is a separate root; if a host component it uses ever needs Paseo's context there, fail to no toast, never a crash. */
class IconSafe extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? null : this.props.children; }
}

function ToastStack({ theme, compact }: { theme: Theme; compact: boolean }) {
  const list = useSyncExternalStore(subscribe, shownToasts, shownToasts);
  const [hostBottom, setHostBottom] = useState(0);
  const [dock, setDock] = useState(0);
  const [composer, setComposer] = useState<Box | null>(null);
  const near = list.some(t => t.near);
  // Only while Follow-up shows a toast: watch for Paseo's own above it, and on phones the dock below it (cheap DOM
  // reads a quarter second).
  useEffect(() => {
    if (!list.length || Platform.OS !== "web") { setHostBottom(0); setDock(0); return; }
    const tick = () => { setHostBottom(b => { const next = hostToastBottom(); return next === b ? b : next; }); if (compact) setDock(d => { const next = anchorTop(); return next === d ? d : next; });
      else if (near) setComposer(b => { const next = desktopComposer(); return next?.top === b?.top && next?.left === b?.left && next?.right === b?.right ? b : next; }); };
    tick(); const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [list.length, compact, near]);
  if (!list.length) return null;
  // Phones on the web: at the bottom, above the screen's dock when it marks one (TOAST_ANCHOR), in thumb reach and
  // clear of the heading. The window's height is read here, as the dock's top is.
  if (Platform.OS === "web" && compact) {
    const height = (globalThis as { innerHeight?: number }).innerHeight ?? 0;
    const above = dock && height ? Math.max(height - dock + GAP, 16) : 16;
    const bottom = { position: "fixed", bottom: dock ? `${above}px` : `calc(env(safe-area-inset-bottom) + ${above}px)` } as unknown as object;
    return <View pointerEvents="box-none" style={[{ left: 16, right: 16, zIndex: 1000, alignItems: "center", gap: GAP }, bottom]}>
      {list.map(item => <ToastView key={item.id} item={item} theme={theme} compact={compact} />)}
    </View>;
  }
  // Alone, it takes Paseo's toast place: below the app header (measured once a host toast has shown), not over it. A
  // card's toast on desktop sits above the composer instead, over the chat column (toastPlace).
  const g = globalThis as { innerHeight?: number; innerWidth?: number };
  const place = toastPlace({ web: Platform.OS === "web", compact, near, composer, height: g.innerHeight ?? 0, width: g.innerWidth ?? 0, hostBottom, hostTop });
  const position = "bottom" in place
    ? { position: "fixed", bottom: `${place.bottom}px` } as unknown as object
    : Platform.OS === "web"
      ? { position: "fixed", top: `max(${place.top}px, calc(env(safe-area-inset-top) + ${place.top}px))` } as unknown as object
      : { position: "absolute" as const, top: place.top + (compact ? 44 : 0) };
  return <View pointerEvents="box-none" style={[{ left: place.left, right: place.right, zIndex: 1000, alignItems: "center", gap: GAP }, position]}>
    {list.map(item => <ToastView key={item.id} item={item} theme={theme} compact={compact} />)}
  </View>;
}

function ToastView({ item, theme, compact }: { item: ToastItem; theme: Theme; compact: boolean }) {
  const tr = useText();
  const c = theme.colors;
  const tone = item.tone === "error" ? c.statusDanger : item.tone === "warning" ? c.statusWarning : item.tone === "success" ? c.statusSuccess : c.foregroundMuted;
  const opens = item.actions.some(a => (a.kind === "open" || a.label === "Open"));
  const icon = item.tone === "error" ? "CircleAlert" : item.tone === "warning" ? "TriangleAlert" : item.tone === "success" ? "CircleCheck" : "Info";
  // pointerEvents="auto": the web layer and the stack are pointer-transparent (pointer-events is inherited), so the
  // toast itself must take clicks back, or Undo, Retry and Open can't be pressed.
  // Never steals focus: no autoFocus, and the alert role announces it. Hover or focus inside holds its timer, the
  // pointer on Undo included: the toast's DOM hover (invariant 287), never a Pressable's, which ended as the pointer
  // reached Undo and let the toast run out under it.
  const hover = useHoverWithin();
  useEffect(() => { holdToast(item.id, hover.shown); }, [item.id, hover.shown]);
  const buttons = item.actions.map(a => <Pressable key={a.label} accessibilityRole="button" accessibilityLabel={`${a.label}${(a.kind === "undo" || a.label === "Undo") ? undoKeyHint() : ""}: ${item.message}`} hitSlop={8}
    onPress={() => { dismissToast(item.id); a.onPress(); }}
    // Desktop matches the host toast's height (no 24 px floor); phones get a real 44 px target (the web ignores hitSlop).
    style={(s: { pressed: boolean; hovered?: boolean }) => ({ minHeight: compact ? 44 : 20, minWidth: compact ? 44 : undefined, alignItems: "center", paddingHorizontal: 8, borderRadius: 8, justifyContent: "center", backgroundColor: s.pressed || s.hovered ? c.surface2 : "transparent" })}>
    <Text style={{ color: c.foreground, fontSize: 13, lineHeight: 18, fontWeight: "600" }}>{a.label}</Text>
  </Pressable>);
  const close = item.sticky && <Pressable {...hoverTitle(tr("app.toasts.dismiss"))} accessibilityRole="button" accessibilityLabel={tr("app.toasts.dismiss")} hitSlop={compact ? 10 : 6} onPress={() => dismissToast(item.id)}
    style={(s: { pressed: boolean; hovered?: boolean }) => ({ padding: compact ? 6 : 4, minWidth: compact ? 28 : 24, minHeight: compact ? 28 : 24, alignItems: "center", justifyContent: "center", borderRadius: 8, backgroundColor: s.pressed || s.hovered ? c.surface2 : "transparent" })}>
    <Icon name="X" size={14} color={c.foregroundMuted} />
  </Pressable>;
  const frame = { borderRadius: 16, borderWidth: 1, borderColor: item.tone === "error" ? tone : c.border, backgroundColor: c.surface0,
    shadowColor: "#000", shadowOpacity: 0.12, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 4 } as const;
  // Phones (toast-text-never-clips-on-a-phone): a toast with buttons puts its words on a line of their own, whole, and
  // the buttons on the line under them. On one line at 360-430 px, Retry, Open and Report this left the words a few
  // letters wide, clipped ("Q<n> not" over a cut "sent", 2026-12-18).
  if (compact && item.actions.length) return <View pointerEvents="auto" accessibilityRole="alert" accessibilityLiveRegion={item.tone === "error" ? "assertive" : "polite"} {...(hover.props as object)}
    testID="follow-up-toast" style={{ width: "100%", maxWidth: 480 }}>
    <View style={[frame, { paddingTop: 10, paddingBottom: 4, paddingHorizontal: 12, gap: 2 }]}>
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
        <View style={{ flexShrink: 0, paddingTop: 2 }}><Icon name={icon} size={15} color={tone} /></View>
        <Text style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 14, lineHeight: 20 }}>{item.message}</Text>
        {close ? <View style={{ marginTop: -6, marginRight: -6 }}>{close}</View> : null}
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", marginRight: -6 }}>{buttons}</View>
    </View>
  </View>;
  return <View pointerEvents="auto" accessibilityRole="alert" accessibilityLiveRegion={item.tone === "error" ? "assertive" : "polite"} {...(hover.props as object)}
    testID="follow-up-toast" style={{ width: "92%", maxWidth: 480, alignItems: "center" }}>
    <View style={[frame, { alignSelf: "center", maxWidth: "100%", flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8, paddingHorizontal: 12 }]}>
      {/* Never crushed by a wrapping message. */}
      <View style={{ flexShrink: 0 }}><Icon name={icon} size={15} color={tone} /></View>
      {/* With Open the message is one short line and the reason waits behind Open, so it may clamp; otherwise it is the
          only copy of the reason and shows in full. */}
      <Text style={{ flexShrink: 1, color: c.foreground, fontSize: 14, lineHeight: 20 }} numberOfLines={opens ? 2 : undefined}>{item.message}</Text>
      {buttons}
      {close}
    </View>
  </View>;
}

