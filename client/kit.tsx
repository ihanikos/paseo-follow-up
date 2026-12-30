import { useText } from "./i18n";
import { useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode, type Ref } from "react";
import { useOpenLink } from "./open-link";
import { Platform, StatusBar, View, useWindowDimensions, type StyleProp, type ViewStyle } from "react-native";
import { Pressable, Text } from "./text";
import { Icon } from "@getpaseo/plugin/client/ui";
import { type PluginSvgIcon } from "@getpaseo/plugin/client";
import { PressScale, Spinner } from "./motion";
import { usePrLinkSeam } from "./pr-link-seam";
import { disabledPrimary, isLight, quiet, raised, tint, withAlpha, type Colors, type Theme } from "./theme";
import { FoldButton, PANEL_FOLDS, useFold, type PanelFold } from "./fold";
import { HintBubble, HintIcon, useHint } from "./hint";
import { messageEnter, readSendShortcut } from "../shared/send-shortcut";
import { labelWithKey, watchBadgeText } from "./anywhere-actions";
import { hoverTitle } from "./hover-title";
import { pageStorage } from "../shared/page-storage";

export type { Theme } from "./theme";

/** Re-render on an interval so "3m ago" keeps counting between polls. */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), intervalMs); return () => clearInterval(id); }, [intervalMs]);
  return now;
}

export { errorText } from "../shared/errors";

/**
 * The type scale. Desktop values are the long-standing ones; `compact` (phones) steps body and titles up for reading at
 * arm's length and keeps hierarchy in weight and colour: one 600 line per block, supporting text muted. `ask` is the one
 * line per pane you act on; `section` heads groups (sentence case on phones, small caps on desktop).
 */
export const text = (colors: Colors, compact = false) => {
  const cap = (n: number) => Platform.OS === "web" ? {} : { maxFontSizeMultiplier: n };
  return {
    headline: { color: colors.foreground, fontSize: compact ? 20 : 21, lineHeight: compact ? 26 : 29, fontWeight: "600" as const, letterSpacing: -0.2, ...cap(1.4) },
    title: { color: colors.foreground, fontSize: compact ? 17 : 15, lineHeight: compact ? 23 : 21, fontWeight: "600" as const, ...cap(1.4) },
    ask: { color: colors.foreground, fontSize: compact ? 16 : 15, lineHeight: compact ? 22 : 21, fontWeight: "600" as const, ...cap(1.4) },
    body: { color: colors.foreground, fontSize: compact ? 14 : 13, lineHeight: compact ? 20 : 18, ...cap(1.4) },
    /**
     * People's and agents' writing read in full (a PR's description, its reviews and comments): Paseo's default Content
     * size (15, 16 on a phone, `paseoDefaultContent`), drawn inside RichText so it follows the Content size setting
     * (invariant 479), a tone softer than the foreground. RichText's `reading` lays it out. Follow-up's own lines stay on
     * `body`. A getter: only the surfaces that read mix the tone.
     */
    get reading() { return { color: quiet(colors.surface0, colors, 0.1), fontSize: compact ? 16 : 15, lineHeight: compact ? 24 : 22, ...cap(1.4) }; },
    meta: { color: colors.foregroundMuted, fontSize: 12, lineHeight: 17, fontVariant: ["tabular-nums" as const], ...cap(1.25) },
    small: { color: colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontVariant: ["tabular-nums" as const], ...cap(1.25) },
    label: { color: colors.foreground, fontSize: compact ? 14 : 13, lineHeight: compact ? 20 : 18, fontWeight: "600" as const, ...cap(1.4) },
    section: compact
      ? { color: colors.foregroundMuted, fontSize: 13, lineHeight: 18, fontWeight: "600" as const, ...cap(1.25) }
      : { color: colors.foregroundMuted, fontSize: 11, lineHeight: 15, fontWeight: "600" as const, letterSpacing: 0.5, textTransform: "uppercase" as const },
  };
};

/** Spacing tokens. Phones get a 16 gutter, roomier rows and 44px controls; desktop keeps today's density. */
export const space = (compact = false) => compact
  ? { gutter: 16, section: 16, stack: 6, rowV: 12, rowH: 16, card: 14, control: 44, row: 48 }
  : { gutter: 12, section: 12, stack: 4, rowV: 9, rowH: 12, card: 12, control: 32, row: 32 };

/**
 * Bottom clearance for anything that touches the screen's bottom edge on a phone (the composer dock, the undo bar,
 * sheet footers). The plugin has no safe-area provider: web uses env() (0 unless the host sets viewport-fit=cover, so
 * the max() still leaves 12), native uses the gesture-bar / home-indicator heights. Desktop gets nothing.
 */
export function bottomInset(compact: boolean, extra = 0): ViewStyle {
  if (!compact) return {};
  if (Platform.OS === "web") return { paddingBottom: `max(${12 + extra}px, calc(env(safe-area-inset-bottom) + ${extra}px))` as unknown as number };
  return { paddingBottom: (Platform.OS === "ios" ? 34 : 24) + extra };
}
/** The same clearance as a number, for absolutely positioned bars (web can't do env() in `bottom`, so it uses 12). */
export const bottomGap = (compact: boolean) => !compact || Platform.OS === "web" ? 12 : Platform.OS === "ios" ? 34 : 24;
/**
 * What the status bar or the notch covers at the top of a layer over the whole window (client/layer.tsx,
 * a-full-window-layer-clears-the-status-bar, invariant 1405), in pixels: React Native draws a Modal edge to edge, so
 * what a layer puts at the top starts below this. Android reports its bar's height; iOS gives plugins none, so it is
 * the tallest iPhone's (an iPad's own, and none on an iPhone on its side, which hides the bar); the web reads env(),
 * 0 in a browser window and the bar's height in the home-screen app. It goes by the device, never by the window's
 * width: a phone on its side is as wide as a tablet.
 */
export function readTopInset(win: { width: number; height: number }): number {
  if (Platform.OS === "android") return StatusBar.currentHeight || 24;
  if (Platform.OS === "ios") return (Platform as { isPad?: boolean }).isPad ? 24 : win.width > win.height ? 0 : 59;
  type Probe = { style: { cssText: string }; remove(): void };
  const web = globalThis as { document?: { createElement?(tag: string): Probe; body?: { appendChild(n: unknown): void } | null }; getComputedStyle?(n: unknown): { paddingTop: string } };
  if (!web.document?.createElement || !web.document.body || !web.getComputedStyle) return 0;
  const probe = web.document.createElement("div");
  probe.style.cssText = "position:absolute;visibility:hidden;padding-top:env(safe-area-inset-top,0px)";
  web.document.body.appendChild(probe);
  const top = parseFloat(web.getComputedStyle(probe).paddingTop) || 0;
  probe.remove();
  return top;
}
/** `readTopInset` for this window, read again when it turns or resizes. */
export function useTopInset(): number {
  const { width, height } = useWindowDimensions();
  return useMemo(() => readTopInset({ width, height }), [width, height]);
}

// ---------- keyboard send ----------
//
// Root cause of "I can't press command+enter to send (or enter)": no card or sheet had a key handler at all, and the
// answer field is multiline, so Enter only added a newline. Every dialog or card with a primary action wraps its body in
// SubmitScope and marks that Button with `shortcut` (tests/keyboard-send.test.ts fails otherwise).

type DomKey = { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; repeat: boolean; isComposing?: boolean; keyCode?: number; defaultPrevented?: boolean; target: unknown; preventDefault(): void; stopPropagation(): void };
type DomNode = { addEventListener(t: "keydown", f: (e: DomKey) => void): void; removeEventListener(t: "keydown", f: (e: DomKey) => void): void };
export const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test((navigator as { platform?: string }).platform ?? navigator.userAgent ?? "");
/** "⌘↵" on a Mac, "Ctrl ↵" elsewhere: the hint a primary Button shows on desktop web. */
export const submitHint = () => isMac() ? "⌘↵" : "Ctrl ↵";

/** Spread on a field while its own Enter picks a row: the scope hears the key before the field does, and would take it. */
export const OWN_ENTER = { dataSet: { ownEnter: "1" } } as object;

/**
 * What a keydown inside a SubmitScope does. Cmd+Enter (Ctrl+Enter off a Mac) submits from anywhere, including the
 * note field. Plain Enter submits only when focus is on nothing that uses Enter itself: not a button, a link, a radio
 * or a switch, and not a multiline field unless that field is a message box whose Enter sends (`send` "enter": Paseo's
 * composer rule, shared/send-shortcut.ts), and not a field whose Enter picks a row now (`own`, OWN_ENTER). Repeats, IME composition (keyCode 229 too) and Shift/Alt never submit.
 * `shift`: whether Shift+Cmd+Enter was pressed, the scope's second action (`onNow`).
 */
export function submitKey(e: Pick<DomKey, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "repeat" | "isComposing" | "keyCode">, target: { tag?: string; role?: string | null; multiline?: boolean; send?: "enter" | "mod-enter"; own?: boolean }, mac: boolean, shift = false): boolean {
  if (e.key !== "Enter" || e.repeat || e.isComposing || e.keyCode === 229 || e.altKey || e.shiftKey !== shift) return false;
  if (mac ? e.metaKey : e.ctrlKey) return true;
  if (shift || e.metaKey || e.ctrlKey || target.own) return false;
  const tag = (target.tag ?? "").toUpperCase();
  if (tag === "TEXTAREA" || target.multiline) return target.send === "enter";
  if (tag === "BUTTON" || tag === "A" || tag === "SELECT") return false;
  return !["button", "link", "radio", "checkbox", "switch", "tab", "menuitem", "option"].includes(target.role ?? "");
}

/**
 * Wraps a card or sheet whose primary action the keyboard can trigger. Fires `onSubmit` once per press and never while
 * `enabled` is false (Send disabled, e.g. Something else with no words), and stops the key so the host's own
 * Cmd+Enter (the composer) doesn't also act on it. Web only; native keyboards submit through the button.
 */
export function SubmitScope({ enabled, onSubmit, onNow, children, style, accessibilityRole, accessibilityLabel, message = false, compact = false, onLetter }: { enabled: boolean; onSubmit: () => void; /** Shift with the submit key: the box's other way to send. */ onNow?: () => void; children: ReactNode; style?: StyleProp<ViewStyle>; accessibilityRole?: "summary"; accessibilityLabel?: string;
  /** A plain letter pressed inside the scope, outside any text field (the question block's A-E pick): true takes it. */ onLetter?: (letter: string) => boolean;
  /** A box that sends a message to an agent: Enter in its field behaves like Paseo's composer (`messageEnter`). */ message?: boolean;
  /** The host's compact layout (phones, narrow windows), where Enter in a message box stays a new line. */ compact?: boolean }) {
  const ref = useRef<View>(null);
  const latest = useRef({ enabled, onSubmit, onNow, message, compact, onLetter }); latest.current = { enabled, onSubmit, onNow, message, compact, onLetter };
  const busy = useRef(false);
  useEffect(() => {
    const node = ref.current as unknown as DomNode | null;
    if (Platform.OS !== "web" || !node?.addEventListener) return;
    const onKey = (e: DomKey) => {
      // A control inside that already took the key (a suggestion list's Enter) keeps it.
      if (e.defaultPrevented) return;
      const t = e.target as { tagName?: string; getAttribute?: (n: string) => string | null } | null;
      // Paseo's "Send with" setting is read on each press, so a change there applies at once, with no reload.
      const send = latest.current.message ? messageEnter(true, latest.current.compact, readSendShortcut(pageStorage())) : undefined;
      const target = { tag: t?.tagName, role: t?.getAttribute?.("role") ?? null, send, own: t?.getAttribute?.("data-own-enter") === "1" };
      const tag = (target.tag ?? "").toUpperCase();
      if (latest.current.onLetter && /^[a-z]$/i.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat && !e.isComposing && tag !== "INPUT" && tag !== "TEXTAREA" && t?.getAttribute?.("contenteditable") !== "true") {
        if (latest.current.onLetter(e.key.toUpperCase())) { e.preventDefault(); e.stopPropagation(); }
        return;
      }
      const now = e.shiftKey ? latest.current.onNow : undefined;
      if (!submitKey(e, target, isMac(), !!now)) return;
      // Plain Enter in a message field with nothing to send stays the field's own (a new line), as in Paseo's composer.
      if (send === "enter" && !e.metaKey && !e.ctrlKey && !latest.current.enabled && (target.tag ?? "").toUpperCase() === "TEXTAREA") return;
      e.preventDefault(); e.stopPropagation();
      if (!latest.current.enabled || busy.current) return;
      busy.current = true; setTimeout(() => { busy.current = false; }, 600);
      (now ?? latest.current.onSubmit)();
    };
    node.addEventListener("keydown", onKey);
    return () => node.removeEventListener("keydown", onKey);
  }, []);
  return <View ref={ref} style={style} accessibilityRole={accessibilityRole} accessibilityLabel={accessibilityLabel}>{children}</View>;
}

export type ButtonKind = "primary" | "secondary" | "ghost" | "danger" | /** A press that is hard to undo: red words in a red line, never a filled button. */ "risk";
/** A button's key hint shrinks this many times faster than its title, so the words outlast the hint. */
const KEY_HINT_SHRINK = 1000;
/**
 * What a Button draws in the room it has (a-button-never-cuts-a-word): the whole label with its key hint, the whole
 * label, its short label, then its icon alone. A label is never cut while a smaller whole form fits; only a button with
 * no icon and no short label falls back to an ellipsis.
 */
export type ButtonFit = "full" | "title" | "short" | "icon";
/** Pure: which form a Button draws, from the widths of its forms (measured off screen) and the room its slot got. */
export function buttonFit(room: number | null, widths: { full?: number; title?: number; short?: number }, has: { icon: boolean; short: boolean }): ButtonFit {
  if (room === null || widths.full === undefined) return "full";
  const fits = (w: number | undefined) => w !== undefined && w <= room + 0.5;
  if (fits(widths.full)) return "full";
  if (fits(widths.title)) return "title";
  if (has.short && fits(widths.short)) return "short";
  return has.icon ? "icon" : has.short ? "short" : "title";
}

/** One button vocabulary for the whole plugin: 32px on desktop with a hit slop, 44px on touch layouts. */
export function Button({ title, shortTitle, onPress, theme, kind = "secondary", disabled = false, loading = false, icon, compact = false, accessibilityLabel, accessibilityHint, grow = false, shortcut = false, keyHint, keyBadge, nativeID, testID, onInteract, iconAlign = "start" }: {
  /** Focus and hover, for a surface that pauses while the button is in use (the Undo bar). */ onInteract?: (event: "focus" | "blur" | "hoverIn" | "hoverOut") => void;
  /** A DOM id on web, so focusSoon can move focus here after the control that had it goes away. */ nativeID?: string;
  /** Stable automation selector, forwarded to the underlying pressable on every platform. */ testID?: string;
  title: string; onPress: () => void; theme: Theme; kind?: ButtonKind; disabled?: boolean; loading?: boolean; icon?: string | PluginSvgIcon; compact?: boolean; accessibilityLabel?: string; accessibilityHint?: string; grow?: boolean;
  /** A whole shorter label for a narrow column ("Catch up · 2"), drawn before the button goes icon-only. */ shortTitle?: string;
  /** Where a smaller form sits in the room the whole label would take: "end" for a header's trailing control. */ iconAlign?: "start" | "end";
  /** The SubmitScope's action: shows a quiet ⌘↵ on desktop web. */ shortcut?: boolean;
  /** A key that does what this button does from elsewhere on the screen (Home's ↵ for Open full): the same quiet hint. */ keyHint?: string;
  /** Paseo 0.20's own badge for the key, in place of keyHint (keys-are-paseo-actions-on-0-20). */ keyBadge?: ReactElement | null;
}) {
  const c = theme.colors;
  // A disabled primary is neutral (disabledPrimary), not a faded accent; other kinds fade.
  const off = kind === "primary" && disabled && !loading ? disabledPrimary(c) : null;
  const fg = off ? off.text : kind === "primary" ? c.accentForeground : kind === "danger" || kind === "risk" ? c.statusDanger : c.foreground;
  const inactive = disabled || loading;
  // Paseo 0.20's key badge is hidden from accessibility: read the key it draws into the button's name instead.
  const showBadge = !!keyBadge && !shortcut && !inactive && !compact && Platform.OS === "web";
  const showHint = !!(shortcut || keyHint) && !inactive && !(keyBadge && !shortcut) && !compact && Platform.OS === "web";
  const badgeRef = useRef<View>(null);
  const [badgeKey, setBadgeKey] = useState<string | null>(null);
  useEffect(() => showBadge ? watchBadgeText(badgeRef.current as unknown as { textContent: string | null } | null, setBadgeKey) : (setBadgeKey(null), undefined), [showBadge, keyBadge]);
  // a-button-never-cuts-a-word: each form is laid out off screen, the slot takes the whole form's width and gives way
  // in a tight row; the form drawn is the largest that fits the room the slot got. The slot keeps its width whatever
  // form is drawn, so the choice never feeds back into the room.
  const [widths, setWidths] = useState<{ full?: number; title?: number; short?: number }>({});
  const [room, setRoom] = useState<number | null>(null);
  const measure = (key: "full" | "title" | "short") => (e: { nativeEvent: { layout: { width: number; height: number } } }) => {
    if (wasHidden(e)) return;
    // +1: onLayout reports whole pixels on web, and a label a fraction wider than its slot is drawn with an ellipsis.
    const w = Math.ceil(e.nativeEvent.layout.width) + 1;
    setWidths(prev => prev[key] === w ? prev : { ...prev, [key]: w });
  };
  const fit = buttonFit(room, widths, { icon: !!icon || loading, short: !!shortTitle });
  const label = accessibilityLabel ?? title;
  // Its whole label on hover only when the face is cut to an icon or the short title (hoverTitle, invariant 1009).
  const slotRef = useMemo(() => hoverTitle(fit === "icon" || fit === "short" ? label : null).ref as never as Ref<View>, [fit, label]);
  const chrome = ({ pressed, hovered }: { pressed: boolean; hovered: boolean }): ViewStyle => ({
    minHeight: compact ? 44 : 32, paddingHorizontal: compact ? 14 : 11, borderRadius: compact ? 8 : 6, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6,
    opacity: disabled && !off ? 0.45 : 1,
    ...(off ? { backgroundColor: off.fill } : kind === "primary" ? { backgroundColor: pressed ? withAlpha(c.accent, 0.85) : hovered ? withAlpha(c.accent, 0.92) : c.accent }
      : kind === "ghost" ? { backgroundColor: pressed ? c.surface2 : hovered ? c.surface1 : "transparent" }
      : { ...raised(c), backgroundColor: pressed ? c.surface2 : hovered ? c.surface2 : c.surface1, ...(kind === "risk" ? { borderWidth: 1, borderColor: c.statusDanger } : {}) }),
  });
  const glyph = loading ? <View style={{ flexShrink: 0 }}><Spinner color={fg} size={12} /></View> : icon ? <View style={{ flexShrink: 0 }}><Glyph icon={icon} size={compact ? 16 : 14} color={fg} /></View> : null;
  // A measured form never shrinks (flexShrink 0, its natural width), or a narrow clip would measure it short.
  const words = (text: string, measured = false) => <Text numberOfLines={1} style={{ color: fg, fontSize: compact ? 14 : 12, lineHeight: compact ? 19 : 16, fontWeight: "600", ...(measured ? { flexShrink: 0 } : { flexShrink: 1, minWidth: 0 }) }}>{text}</Text>;
  const hint = (measured = false) => showHint ? <Text accessibilityElementsHidden importantForAccessibility="no" numberOfLines={1} style={{ color: fg, opacity: 0.6, fontSize: 11, lineHeight: 16, fontWeight: "500", marginLeft: 2, ...(measured ? { flexShrink: 0 } : { flexShrink: KEY_HINT_SHRINK, minWidth: 0 }) }}>{shortcut ? submitHint() : keyHint}</Text> : null;
  // Off-screen forms: inside a zero-size clip, so they add nothing to any scroll width and nothing to the layout.
  const form = (key: "full" | "title" | "short", text: string, withHint: boolean) => <View key={key} onLayout={measure(key)} style={[chrome({ pressed: false, hovered: false }), { alignSelf: "flex-start", flexShrink: 0 }]}>
    {glyph}{words(text, true)}{withHint && showBadge ? <View style={{ marginLeft: 2, flexShrink: 0 }}>{keyBadge}</View> : null}{withHint ? hint(true) : null}
  </View>;
  return <View ref={slotRef} testID="kit-button-slot" onLayout={e => { if (!wasHidden(e)) setRoom(Math.floor(e.nativeEvent.layout.width)); }}
    // a-split-pane-fits-its-column: never wider than the row or column it sits in; in a tight row the slot gives way.
    style={{ ...(grow ? { flexGrow: 1 } : { alignSelf: "flex-start" }), ...(widths.full !== undefined && !grow ? { width: widths.full } : null), flexShrink: 1, maxWidth: "100%", minWidth: 0, flexDirection: "row", justifyContent: iconAlign === "end" ? "flex-end" : "flex-start" }}>
    {/* Web only (where a column can be narrower than a label); the inner box is wide enough that a form's width is
        its natural width whatever the text's wrapping rules, and the zero-size clip keeps it out of every layout. */}
    {Platform.OS === "web" && <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" pointerEvents="none" style={{ position: "absolute", left: 0, top: 0, width: 0, height: 0, overflow: "hidden", opacity: 0 }}>
      <View style={{ position: "absolute", left: 0, top: 0, width: 100000, alignItems: "flex-start" }}>
        {form("full", title, true)}{(showBadge || showHint) && form("title", title, false)}{shortTitle && form("short", shortTitle, false)}
      </View>
    </View>}
    <PressScale nativeID={nativeID} testID={testID} onFocus={() => onInteract?.("focus")} onBlur={() => onInteract?.("blur")} onHoverIn={() => onInteract?.("hoverIn")} onHoverOut={() => onInteract?.("hoverOut")} accessibilityRole="button" accessibilityLabel={labelWithKey(accessibilityLabel ?? title, showBadge ? badgeKey : null)} accessibilityHint={accessibilityHint} accessibilityState={{ disabled: inactive, busy: loading }}
      disabled={inactive} onPress={onPress} hitSlop={compact ? 0 : 4}
      // minHeight keeps a column from squashing it; in the slot it gives way too (the no-icon fallback's ellipsis).
      outerStyle={{ ...(grow ? { flexGrow: 1 } : null), flexShrink: 1, maxWidth: "100%", minWidth: 0, minHeight: compact ? 44 : 32 }}
      style={chrome}>
      {/* The icon keeps its size; the key hint gives way first; a word is never cut while a smaller form fits. */}
      {glyph}
      {fit === "icon" ? null : words(fit === "short" && shortTitle ? shortTitle : title)}
      {fit === "full" && showBadge && <View ref={badgeRef} accessibilityElementsHidden importantForAccessibility="no" style={{ marginLeft: 2, flexShrink: KEY_HINT_SHRINK, minWidth: 0, overflow: "hidden" }}>{keyBadge}</View>}
      {fit === "full" && hint()}
    </PressScale>
  </View>;
}

/**
 * A size onLayout read while the element was hidden (0 by 0) is no size (a-hidden-read-is-no-size). On web the size is
 * read a moment after the browser reports a change: when the screen is hidden for just that moment, the read is 0 and
 * no report follows to correct it.
 */
const wasHidden = (e: { nativeEvent: { layout: { width: number; height: number } } }) => !e.nativeEvent.layout.width && !e.nativeEvent.layout.height;

/**
 * Something that is drawn whole or not at all (a-button-never-cuts-a-word): a caption beside a title (Home's version)
 * takes its whole width in a row and gives way before its neighbours (`shrink`); once the room it gets is less than its
 * width it isn't drawn, never cut. It keeps its slot either way, so hiding it never feeds back into the room. The slot
 * is as tall as its row and centres what it holds, so a caption stays level with its title whatever was measured.
 */
export function WholeOrNone({ children, shrink = KEY_HINT_SHRINK, grow = 0, style }: { children: ReactNode; shrink?: number; grow?: number; style?: ViewStyle }) {
  const [width, setWidth] = useState<number | null>(null);
  const [room, setRoom] = useState<number | null>(null);
  const shown = width === null || room === null || width <= room + 0.5;
  return <View testID="kit-whole-or-none" onLayout={e => { if (!wasHidden(e)) setRoom(Math.floor(e.nativeEvent.layout.width)); }}
    style={{ ...style, flexGrow: grow, flexShrink: shrink, minWidth: 0, alignSelf: "stretch", ...(width !== null ? { width } : null) }}>
    <View onLayout={e => { if (!wasHidden(e)) setWidth(Math.ceil(e.nativeEvent.layout.width) + 1); }}
      accessibilityElementsHidden={!shown} importantForAccessibility={shown ? "auto" : "no-hide-descendants"} pointerEvents={shown ? "auto" : "none"}
      style={{ position: "absolute", left: 0, top: 0, bottom: 0, flexDirection: "row", alignItems: "center", opacity: shown ? 1 : 0 }}>{children}</View>
  </View>;
}

/** A square icon-only control with an accessible name, for settings and refresh. */
/**
 * One click opens a PR in the browser (a-row-that-names-a-pr-opens-it-in-one-click): an icon link beside a row's
 * action. It is navigation, not a decision, so it never counts as the row's one action and never takes the primary.
 * Web: an anchor, so Tab reaches it, Enter opens it and the hover title reads "Open #43".
 */
export function PrLinkButton({ link, theme, compact = false }: { link: { url: string; number: number; ref: string; label: string }; theme: Theme; compact?: boolean }) {
  const tr = useText();
  const c = theme.colors;
  const size = compact ? 44 : 28;
  const tip = useRef<View | null>(null);
  const open = useOpenLink();
  // Hover previews the PR, a press opens its page in Pull requests (invariants 461, 462); the title would cover the preview.
  const pr = usePrLinkSeam(link.url, tip, () => open(link.url));
  const tipRef = useMemo(() => hoverTitle(pr ? null : tr("app.kit.openPr", { reference: link.ref }), tip).ref as never as Ref<View>, [link.ref, !pr, tr]); // eslint-disable-line react-hooks/exhaustive-deps
  return <View ref={tipRef}><PressScale hintTitle={false} accessibilityRole="link" accessibilityLabel={link.label} accessibilityHint={pr ? tr("app.kit.opensItInPullRequestsHoverTo") : tr("app.kit.opensInYourBrowser")} hitSlop={compact ? 0 : 6}
    {...(Platform.OS === "web" ? { href: link.url, hrefAttrs: { target: "_blank", rel: "noopener noreferrer" } } as object : {})}
    onLongPress={pr?.onLongPress}
    onPress={(e: { preventDefault?: () => void }) => { e?.preventDefault?.(); if (pr) pr.onPress(e); else open(link.url); }}
    style={({ pressed, hovered }) => ({ width: size, height: size, borderRadius: 6, alignItems: "center", justifyContent: "center", backgroundColor: pressed ? c.surface2 : hovered ? c.surface1 : "transparent" })}>
    <Icon name="ExternalLink" size={compact ? 18 : 15} color={c.foregroundMuted} />
  </PressScale>{pr?.preview}</View>;
}

/** A Lucide name or Follow-up's own inline SVG (a row's icon, `ROW_ICONS`), drawn by the host's Icon either way. */
export function Glyph({ icon, size, color }: { icon: string | PluginSvgIcon; size: number; color: string }) {
  return typeof icon === "string" ? <Icon name={icon} size={size} color={color} /> : <Icon icon={icon} size={size} color={color} />;
}

/** An icon-only button: its label is its accessibility label, its hover title and its long-press text (an-icon-says-what-it-is). */
export function IconButton({ icon, label, onPress, theme, compact = false, disabled = false, spinning = false, expanded, color, nativeID, role = "button" }: { icon: string | PluginSvgIcon; role?: "button" | "link"; label: string; onPress: () => void; theme: Theme; compact?: boolean; disabled?: boolean; spinning?: boolean; /** A button that opens a menu: whether it is open. */ expanded?: boolean; color?: string; nativeID?: string }) {
  const c = theme.colors;
  const size = compact ? 44 : 28;
  return <PressScale {...hoverTitle(label)} nativeID={nativeID} accessibilityRole={role} accessibilityLabel={label} aria-expanded={expanded} disabled={disabled} onPress={onPress} hitSlop={compact ? 0 : 6}
    style={({ pressed, hovered }) => ({ width: size, height: size, borderRadius: 6, alignItems: "center", justifyContent: "center", backgroundColor: pressed ? c.surface2 : hovered ? c.surface1 : "transparent", opacity: disabled && !spinning ? 0.45 : 1 })}>
    {spinning ? <Spinner color={color ?? c.foregroundMuted} size={14} label={label} /> : <Icon {...typeof icon === "string" ? { name: icon } : { icon }} size={compact ? 18 : 15} color={color ?? c.foregroundMuted} />}
  </PressScale>;
}

export type CardTone = "plain" | "attention" | "success";
/**
 * A raised container with an icon title. Attention cards trade the ring for a warning border. `search`: the section
 * is being searched (client/section-search.tsx), and its field takes the title's place in the header.
 * `fold`: a section of the workspace panel (invariant 132, panel-sections-fold). The title, count and chevron are one
 * button (client/fold.tsx), remembered per device per section; folded, the body unmounts and the header keeps the
 * count and `summary`. Controls in `right` (search, tabs) sit outside the button and show only while open.
 */
/** A card header's title, glyph and chevron keep this much before its controls wrap under them (a-split-pane-fits-its-column). */
export const CARD_TITLE_MIN = 128;

export function Card({ theme, icon, title, tone = "plain", count, right, children, compact = false, style, search, fold, hint }: {
  theme: Theme; icon: string | PluginSvgIcon; title: string; tone?: CardTone; count?: string | number; right?: ReactNode; children: ReactNode; compact?: boolean; style?: StyleProp<ViewStyle>; search?: ReactNode;
  /** The section's help text, behind a ? after the title (client/hint.tsx); never in the body. */
  hint?: string;
  fold?: { id: PanelFold; defaultOpen?: boolean; /** Shown while folded. */ summary?: ReactNode; /** Shown while open (the tasks' line). */ openSummary?: ReactNode; /** What a screen reader hears after the title; else the count. */ label?: string };
}) {
  const c = theme.colors;
  const state = useFold(fold ? PANEL_FOLDS[fold.id] : null, fold?.defaultOpen ?? true);
  const open = !fold || state.open;
  const [hintOpen, setHintOpen] = useState(false);
  const help = useHint(setHintOpen);
  const accent = tone === "attention" ? c.statusWarning : tone === "success" ? c.statusSuccess : null;
  const pad = { paddingHorizontal: compact ? 14 : 12, paddingTop: 10, paddingBottom: open ? 8 : 10, minHeight: compact ? 44 : undefined } as const;
  const row = { flexDirection: "row", alignItems: "center", gap: compact ? 8 : 7 } as const;
  // The icon never shrinks: a header whose title, tabs and search run wider than the card (Activity on a narrow
  // panel) squeezed it to a sliver, a stray mark before the title.
  const glyph = <View style={{ flexShrink: 0 }}>{typeof icon === "string" ? <Icon name={icon} size={compact ? 16 : 14} color={accent ?? c.foregroundMuted} /> : <Icon icon={icon} size={compact ? 16 : 14} color={accent ?? c.foregroundMuted} />}</View>;
  const titled = <>
    {/* a-split-pane-fits-its-column: in a narrow pane the title ends in an ellipsis; at flexShrink 0 it pushed the
        chevron and the search icon past the card's clip (the selected workspace's Pull requests at 860). */}
    <Text accessibilityRole={fold ? undefined : "header"} numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, color: accent ?? c.foreground, fontSize: compact ? 14 : 13, lineHeight: compact ? 20 : 18, fontWeight: "600" }}>{title}</Text>
    {!!hint && <HintIcon hint={help} text={hint} theme={theme} compact={compact} />}
    {count !== undefined && count !== "" && <View style={{ flexShrink: 0 }}><Chip theme={theme} color={accent ?? c.foregroundMuted} label={String(count)} /></View>}
  </>;
  const summary = fold ? (open ? fold.openSummary : fold.summary) : null;
  const summaryNode = summary == null || summary === "" ? null : typeof summary === "string"
    ? <Text numberOfLines={1} style={{ flexShrink: 1, color: c.foregroundMuted, fontSize: 12, lineHeight: 17, fontVariant: ["tabular-nums"] }}>{summary}</Text> : summary;
  let head: ReactNode;
  if (search) head = <View style={[row, pad]}>{glyph}{search}</View>;
  else if (!fold) head = <View style={[row, pad]}>{glyph}{titled}<View style={{ flex: 1 }} />{right}</View>;
  else {
    const spoken = fold.label ?? (count !== undefined && count !== "" ? String(count) : "");
    const button = <FoldButton open={open} onToggle={state.toggle} label={spoken ? `${title}, ${spoken}` : title} theme={theme} chevron="end"
      style={(hovered, pressed) => [row, pad, { flex: 1, minWidth: 0, backgroundColor: pressed ? c.surface2 : hovered ? c.surface1 : "transparent" }]}>
      {glyph}{titled}
      {/* With no summary the spacer takes no gap of its own, so a header with controls (Activity's tabs) keeps room. */}
      <View style={{ flex: 1, minWidth: 0, flexDirection: "row", justifyContent: "flex-end", marginLeft: summaryNode ? 0 : -row.gap }}>{summaryNode}</View>
    </FoldButton>;
    // The section's heading for screen readers wraps the button, as a disclosure's heading does.
    // a-split-pane-fits-its-column: the title keeps CARD_TITLE_MIN, and controls that don't fit beside it (Activity's
    // tabs and search in a 230 px pane) wrap onto their own line at the right, never over the title's glyph and chevron.
    head = open && right ? <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center" }}>
      <View accessibilityRole="header" style={{ flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: CARD_TITLE_MIN }}>{button}</View>
      <View style={{ flexDirection: "row", alignItems: "center", marginLeft: "auto", paddingRight: compact ? 10 : 8, paddingTop: 2 }}>{right}</View>
    </View> : <View accessibilityRole="header">{button}</View>;
  }
  // dataSet: a paged list inside turns its page back to this card's header (client/paged-list.tsx, toListStart).
  // An open hint draws over the card's content and past its edge, so the card stops clipping and sits above its neighbours.
  return <View {...({ dataSet: { pagedTop: "1" } } as object)} style={[{ marginHorizontal: compact ? 16 : 12, marginTop: 12, borderRadius: 8, overflow: hintOpen ? "visible" : "hidden", zIndex: hintOpen ? 30 : undefined, backgroundColor: c.surface0 },
    accent ? { borderWidth: 1, borderColor: withAlpha(accent, 0.7) } : raised(c), style]}>
    <View style={{ zIndex: hintOpen ? 30 : undefined }}>{head}{!!hint && <HintBubble hint={help} text={hint} theme={theme} />}</View>
    {open && children}
  </View>;
}

export function Chip({ theme, label, color, icon }: { theme: Theme; label: string; color: string; icon?: string }) {
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 6, paddingVertical: 1, borderRadius: 999, backgroundColor: tint(color, theme.colors) }}>
    {icon && <Icon name={icon} size={10} color={color} />}
    <Text numberOfLines={1} style={{ color, fontSize: 11, lineHeight: 16, fontWeight: "600", fontVariant: ["tabular-nums"] }}>{label}</Text>
  </View>;
}

/** A labelled switch. `value: null` means the real state is unknown and the control is disabled. */
export function Switch({ theme, label, value, onChange, disabled = false, accessibilityLabel, hint, compact = false }: { theme: Theme; label: string; value: boolean | null; onChange: (next: boolean) => void; disabled?: boolean; accessibilityLabel?: string; hint?: string; compact?: boolean }) {
  const tr = useText();
  const c = theme.colors;
  const on = value === true;
  const inactive = disabled || value === null;
  return <Pressable accessibilityRole="switch" aria-checked={value === null ? "mixed" : on} accessibilityLabel={accessibilityLabel ?? label} accessibilityHint={hint}
    accessibilityState={{ checked: value === null ? "mixed" : on, disabled: inactive }} accessibilityValue={{ text: value === null ? tr("app.kit.unknown") : on ? tr("app.kit.on") : tr("app.kit.off") }}
    disabled={inactive} onPress={() => onChange(!on)} hitSlop={compact ? 0 : 4}
    style={({ pressed }) => ({ minHeight: compact ? 44 : 28, minWidth: compact ? 44 : undefined, justifyContent: "center", flexDirection: "row", alignItems: "center", gap: 8, opacity: inactive ? 0.5 : pressed ? 0.8 : 1 })}>
    {label ? <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 16 }}>{label}</Text> : null}
    <View style={{ width: 30, height: 18, borderRadius: 9, backgroundColor: on ? c.accent : c.surface2, borderWidth: 1, borderColor: on ? c.accent : c.border, justifyContent: "center" }}>
      <View style={{ width: 12, height: 12, borderRadius: 6, marginLeft: value === null ? 8 : on ? 14 : 2, backgroundColor: on ? c.accentForeground : value === null ? c.border : c.foregroundMuted }} />
    </View>
  </Pressable>;
}

/** A row inside a card: hairline on top, hover tint when pressable. */
export function CardRow({ theme, onPress, accessibilityLabel, children, style, first = false, compact = false }: { theme: Theme; onPress?: () => void; accessibilityLabel?: string; children: ReactNode; style?: StyleProp<ViewStyle>; first?: boolean; compact?: boolean }) {
  const c = theme.colors;
  const base: ViewStyle = { paddingHorizontal: compact ? 14 : 12, paddingVertical: compact ? 12 : 9, borderTopWidth: first ? 0 : 1, borderTopColor: c.border };
  if (!onPress) return <View style={[base, style]}>{children}</View>;
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} onPress={onPress}
    style={state => [base, { backgroundColor: state.pressed ? c.surface2 : (state as { hovered?: boolean }).hovered ? c.surface1 : "transparent" }, style]}>{children}</Pressable>;
}

/** The fold row that hides finished items: "3 merged · Show". */
export function FoldRow({ theme, label, open, onPress, icon, iconColor, compact = false, labelIsAction = false }: { theme: Theme; label: string; labelIsAction?: boolean; open: boolean; onPress: () => void; icon: string; iconColor: string; compact?: boolean }) {
  const tr = useText();
  const c = theme.colors;
  return <Pressable accessibilityRole="button" aria-expanded={open} accessibilityState={{ expanded: open }} accessibilityLabel={labelIsAction || /^(See|Show|Hide) /.test(label) ? label : tr(open ? "app.kit.hide" : "app.kit.show", { section: label })} onPress={onPress}
    style={state => ({ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: compact ? 14 : 12, paddingVertical: 8, minHeight: compact ? 48 : undefined, borderTopWidth: 1, borderTopColor: c.border, backgroundColor: state.pressed ? c.surface2 : (state as { hovered?: boolean }).hovered ? c.surface1 : "transparent" })}>
    <View style={{ width: 16, alignItems: "center" }}><Icon name={icon} size={13} color={iconColor} /></View>
    <Text style={{ flex: 1, color: c.foregroundMuted, fontSize: 12, lineHeight: 17, fontWeight: "600", fontVariant: ["tabular-nums"] }}>{label}</Text>
    <Icon name={open ? "ChevronUp" : "ChevronDown"} size={14} color={c.foregroundMuted} />
  </Pressable>;
}

/**
 * Moves keyboard focus to the element with this DOM id once it renders (web only; native keeps its own focus). For
 * a control that removes itself, like Undo or Bring back now, so focus lands on what it restored instead of the page.
 */
export function focusSoon(id: string, tries = 20): void {
  const doc = (globalThis as { document?: { getElementById(id: string): { focus(): void } | null } }).document;
  if (Platform.OS !== "web" || !doc) return;
  const el = doc.getElementById(id);
  if (el) { el.focus(); return; }
  if (tries > 0) setTimeout(() => focusSoon(id, tries - 1), 50);
}
/** Web: the focus came from the keyboard (:focus-visible), so a click never draws the ring. */
export const keyboardFocus = () => { try { return !!(globalThis as { document?: { activeElement?: { matches?(q: string): boolean } | null } }).document?.activeElement?.matches?.(":focus-visible"); } catch { return true; } };
/** What a Pressable's style function is told, which React Native's types leave out. */
export const hovered = (s: unknown) => !!(s as { hovered?: boolean }).hovered;
export const focused = (s: unknown) => !!(s as { focused?: boolean }).focused;

/** The keyboard focus ring: buttons ring outside (offset 2); list rows ring inside their own bounds (`inset`). */
export const focusRing = (focused: boolean | undefined, c: Colors, inset = false) => focused && Platform.OS === "web" && keyboardFocus()
  ? ({ outlineWidth: 2, outlineStyle: "solid", outlineColor: withAlpha(c.accent, 0.6), outlineOffset: inset ? -2 : 2 } as object) : {};
/** The DOM id of a Home row, for focusSoon. */
export const rowDomId = (key: string) => `follow-up-row-${key.replace(/[^\w-]/g, "_")}`;

/**
 * The fade at a sideways scroller's cut edge, so what lies past it reads as "more this way" (nothing-hides-past-the-edge):
 * a card's wide table, the sidebar's phone status badges. A few strips of the ground colour: no gradients on native.
 */
export function EdgeFade({ color, side = "right", testID, masked = false }: { color: string; side?: "left" | "right"; testID?: string;
  /** The scroller masks its own edge (web, an unknown ground): the fade keeps its place and test id, draws nothing. */ masked?: boolean }) {
  const steps = masked ? [] : [0.15, 0.35, 0.55, 0.75, 0.9];
  return <View testID={testID} pointerEvents="none" style={{ position: "absolute", [side]: 0, top: 0, bottom: 0, width: 25, flexDirection: side === "right" ? "row" : "row-reverse" }}>
    {steps.map(a => <View key={a} style={{ width: 5, backgroundColor: withAlpha(color, a) }} />)}
  </View>;
}

/** One choice of a `Segmented` control: its words (or icon only on a phone), an optional count, what a reader hears. */
export type Segment<T extends string> = { value: T; label: string; icon?: string; count?: number; iconOnlyCompact?: boolean };

/**
 * The one segmented control (invariant 447): a tinted track with the picked segment raised on it, so the choice reads
 * as a button group at a glance. The Pull requests page's List | Stats, the pane's sections (Description, Conversation,
 * Files, with their counts) and its files' List | Tree all draw through here. `role` "tablist" for views and sections,
 * "radiogroup" for a setting. Hover tints a segment; keyboard focus rings it; a phone segment is 44 px tall.
 */
export function Segmented<T extends string>({ theme, compact = false, value, options, onChange, role = "tablist", label, testID, fill = false }: {
  theme: Theme; compact?: boolean; value: T | null; options: readonly Segment<T>[]; onChange: (v: T) => void;
  role?: "tablist" | "radiogroup"; label?: string; testID?: string; /** Stretch the segments to the row's width. */ fill?: boolean;
}) {
  const c = theme.colors; const light = isLight(c);
  return <View testID={testID} accessibilityRole={role} accessibilityLabel={label} style={{ flexDirection: "row", padding: 2, gap: 2, borderRadius: 8, backgroundColor: withAlpha(c.foregroundMuted, light ? 0.1 : 0.16), alignSelf: fill ? "stretch" : "flex-start" }}>
    {options.map(o => {
      const on = o.value === value;
      const iconOnly = compact && !!o.iconOnlyCompact && !!o.icon;
      const heard = o.count === undefined ? o.label : `${o.label}, ${o.count}`;
      const selected = role === "tablist" ? { "aria-selected": on, accessibilityState: { selected: on } } : { "aria-checked": on, accessibilityState: { checked: on } };
      return <Pressable {...hoverTitle(iconOnly ? heard : null)} key={o.value} accessibilityRole={role === "tablist" ? "tab" : "radio"} {...selected} accessibilityLabel={heard} onPress={() => onChange(o.value)}
        style={state => ({ ...focusRing((state as { focused?: boolean }).focused, c), flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6,
          minHeight: compact ? 44 : 28, minWidth: compact ? 44 : undefined, paddingHorizontal: iconOnly || fill ? 10 : compact ? 14 : 12, borderRadius: 6, ...(fill ? { flexGrow: 1, flexShrink: 1, flexBasis: "auto" } : {}),
          backgroundColor: on ? c.surface0 : (state as { hovered?: boolean }).hovered ? withAlpha(c.foregroundMuted, 0.1) : "transparent",
          ...(on ? { boxShadow: light ? "0px 1px 2px rgba(0,0,0,0.12), 0px 0px 0px 1px rgba(0,0,0,0.06)" : "0px 0px 0px 1px rgba(255,255,255,0.10)" } : {}) } as object)}>
        {o.icon && <Icon name={o.icon as never} size={compact ? 16 : 14} color={on ? c.foreground : c.foregroundMuted} />}
        {!iconOnly && <Text numberOfLines={1} style={{ color: on ? c.foreground : c.foregroundMuted, fontSize: compact ? 14 : 13, lineHeight: compact ? 19 : 17, fontWeight: on ? "600" : "500" }}>{o.label}</Text>}
        {o.count !== undefined && <View style={{ minWidth: 18, paddingHorizontal: 5, height: 18, borderRadius: 9, alignItems: "center", justifyContent: "center", backgroundColor: on ? withAlpha(c.foreground, light ? 0.08 : 0.12) : withAlpha(c.foregroundMuted, light ? 0.12 : 0.18) }}>
          <Text style={{ color: on ? c.foreground : c.foregroundMuted, fontSize: 11, lineHeight: 14, fontWeight: "600", fontVariant: ["tabular-nums"] }}>{String(o.count)}</Text>
        </View>}
      </Pressable>;
    })}
  </View>;
}
