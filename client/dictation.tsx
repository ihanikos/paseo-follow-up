import { forwardRef, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useLiveInside } from "./live-inside";
import { Field, type FieldProps, type FieldRef } from "./field";
import { Keyboard, Platform, StyleSheet, View, type ViewStyle } from "react-native";
import * as pluginClient from "@getpaseo/plugin/client";
import { useRoutedRpc as useRpc } from "./fleet";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Text } from "./text";
import { Button, IconButton, text, type Theme } from "./kit";
import { PressScale, Spinner } from "./motion";
import { withAlpha } from "./theme";
import { revealBar, type DockNode } from "./dock";
import { pushToast } from "./toast-store";
import { useText, textNow } from "./i18n";
import { EngineSession, canRecord, canSaveFiles, openMic, type EngineView, type OpenMic } from "./dictation-engine";
import { dictationCheckRpc, dictationRpc } from "../shared/contracts";
import { engineBar, hostDictationHook, insertDictated, micView, type UseHostDictation } from "../shared/dictation";
import { hoverTitle } from "./hover-title";

/** Paseo's dictation hook when this host has one (read per render, so a test host can add or remove it). */
export const hostDictation = (): UseHostDictation | null => hostDictationHook(pluginClient);

/**
 * The paseo-dictation engine (invariant 482): `available` is whether this app can record at all (the web mic, or the
 * phone app's own recorder when Paseo offers it to plugins), `open` replaces the mic in tests. `canSave`: Paseo's phone app can't save a file
 * from a plugin, so Download isn't offered there (Retry and Settings → Dictation keep the recording). `answered` is the last check's answer, so a key handler
 * (Catch up's V) knows without a hook.
 */
export const engineMic: { available(): boolean; open?: OpenMic; answered: boolean; canSave(): boolean } = { available: canRecord, answered: false, canSave: canSaveFiles };
/** One dictation at a time for the whole app (one mic); the box that starts it owns it. */
export const engineSession = new EngineSession({
  openMic: (onAudio, onLevel, onEnded) => (engineMic.open ?? openMic)(onAudio, onLevel, onEnded),
  orphaned: () => pushToast("info", textNow()("app.dictation.orphaned")),
});
/** Does this box get a mic now, from either source? For key handlers and key sheets (Catch up's V). */
export const dictationOn = (): boolean => !!hostDictation() || (engineMic.answered && engineMic.available());

/**
 * Whether the engine answers on this host: asked once a minute at most, only where the app can record. A module-level
 * answer (no QueryClient needed), shared by every box on screen.
 */
const check = { state: null as "ok" | "absent" | "unknown" | null, at: 0, asking: false, listeners: new Set<() => void>() };
const CHECK_MS = 60_000;
function askEngine(ask: (input: Record<string, never>) => Promise<{ state: "ok" | "absent" | "unknown" }>) {
  if (check.asking || (check.state !== null && Date.now() - check.at < CHECK_MS)) return;
  check.asking = true;
  void ask({}).then(r => r.state, () => "unknown" as const).then(state => {
    check.asking = false; check.at = Date.now();
    const changed = state !== check.state;
    check.state = state;
    if (changed) for (const l of check.listeners) l();
  });
}
function useEngine(): boolean {
  const ask = useRpc(dictationCheckRpc);
  const can = engineMic.available();
  const state = useSyncExternalStore(l => { check.listeners.add(l); return () => { check.listeners.delete(l); }; }, () => check.state, () => check.state);
  useEffect(() => { if (can) askEngine(ask as never); }, [can, ask]);
  const ok = can && state === "ok";
  engineMic.answered = ok;
  return ok;
}
/** Tests: forget the last answer. */
export function forgetEngineCheck() { check.state = null; check.at = 0; check.asking = false; }

/** The caret of a field, for inserting dictated words where the developer was writing. */
export function useCaret() {
  const sel = useRef<{ start: number; end: number } | null>(null);
  return {
    selection: () => sel.current,
    onSelectionChange: (e: { nativeEvent: { selection: { start: number; end: number } } }) => { sel.current = e.nativeEvent.selection; },
    insert: (words: string, said: string, maxLength?: number) => {
      const next = insertDictated(words, said, sel.current, maxLength);
      sel.current = { start: next.caret, end: next.caret };
      return next.words;
    },
  };
}

/** Room the field leaves for the mic in its bottom-right corner. */
const MIC = { desktop: 32, phone: 36 } as const;
export type FieldPad = { paddingRight: number; minHeight?: number } | null;

/**
 * A column that grows in its parent (`flex: 1`) may be given less height than its field and bar need (a sheet on a
 * phone): the field gives up the room, the bar never does. Without this the column stayed at the field's height and the
 * bar spilled over the next line, which then took Done's clicks (Report an issue on a phone, 2026-12-15).
 */
const FILL = { flexGrow: 1, flexShrink: 1, flexBasis: "auto" } as const;
/**
 * A growing field's column never gets less than its content: the field's minHeight (from `splitPlace`) plus the bar
 * under it, measured. Without it `flex: 1` (basis 0, and react-native-web's minHeight 0) let a short parent squeeze
 * the field to a sliver under the bar (Report an issue on a phone, keyboard up), and an auto-height parent never grew
 * for the bar. Heights only, so the column still shrinks sideways beside Send.
 */
function useColumnMin(wrap?: ViewStyle) {
  const [bar, setBar] = useState(0);
  const fieldMin = typeof wrap?.minHeight === "number" ? wrap.minHeight : 0;
  return {
    column: grows(wrap) ? { minHeight: fieldMin + (bar ? bar + 6 : 0) } : null,
    field: grows(wrap) && fieldMin ? { ...FILL, minHeight: fieldMin } : grows(wrap) ? FILL : null,
    onBarLayout: (e: { nativeEvent: { layout: { height: number } } }) => { const h = Math.ceil(e.nativeEvent.layout.height); setBar(b => b === h ? b : h); },
    barGone: () => { if (bar) setBar(0); },
  };
}
const grows = (wrap?: ViewStyle) => !!wrap && ("flex" in wrap || "flexGrow" in wrap);

/**
 * A text field with Paseo's dictation inside it (dictated-text-lands-in-the-field). The mic sits in the field's
 * bottom-right corner, where the words are being written, never on its own; tap to start, tap to stop, and the words
 * land through `onText` in the field's own state, editable, never sent. `field(pad)` draws the field: `pad` is the
 * room to leave for the mic, or null on a Paseo without usePaseoDictation, which renders the field alone, unchanged.
 * One component, so any answer field (Catch up today; Home and the panel later) takes the same mic.
 */
export function DictationField({ theme, compact, field, onText, disabled = false, keyHint = false, hideMic = false, wrap, barInset = 0 }: {
  theme: Theme; compact: boolean; field: (pad: FieldPad, open: boolean) => ReactNode; onText: (text: string) => void; disabled?: boolean;
  /** The field's place in its parent (flex, width, margins), worn by the column that holds the field, its mic and its bar. */ wrap?: ViewStyle;
  /** A borderless field inside a box of its own (Dispatch's task): the bar keeps the field's side padding, so it lines up with the words, never the box's edge. */ barInset?: number;
  /** Desktop Catch up: the button and its line name the key (V). */ keyHint?: boolean;
  /**
   * No mic for now (a pick's note while it's one quiet line), drawn in the same tree so the field keeps its caret. While
   * the box has a recording (live, transcribing, failed) the mic shows anyway and `field` gets `open` true: a box that
   * collapses when quiet must stay open then (`a-dictating-box-stays-open`, invariant 482).
   */ hideMic?: boolean;
}) {
  const engine = useEngine();
  const use = hostDictation();
  // The local engine first: one model on the host, every recording saved before it's transcribed (invariant 482).
  if (engine) return <EngineMic theme={theme} compact={compact} field={field} onText={onText} disabled={disabled} keyHint={keyHint} hideMic={hideMic} wrap={wrap} barInset={barInset} />;
  return use ? <Mic use={use} theme={theme} compact={compact} field={field} onText={onText} disabled={disabled} keyHint={keyHint} hideMic={hideMic} wrap={wrap} barInset={barInset} />
    : wrap ? <View style={wrap}>{field(null, false)}</View> : <>{field(null, false)}</>;
}

/**
 * A phone puts its keyboard away when dictation starts (`dictating-puts-the-keyboard-away`, invariant 482): speaking
 * needs no keys, and a keyboard left up took the room the field and its bar need (Report an issue's sheet had ~115 px
 * between its title and its dock, so the field scrolled out of sight above the bar). The caret is kept, so the words
 * still land where it was.
 */
export function keyboardAway(compact: boolean): void {
  if (!compact) return;
  if (Platform.OS === "web") { (globalThis as { document?: { activeElement?: { blur?: () => void } | null } }).document?.activeElement?.blur?.(); return; }
  Keyboard?.dismiss?.();
}

/** The mic's round button in the field's corner, shared by both sources. */
function MicButton({ theme, compact, label, state, disabled, onPress, small = false }: { theme: Theme; compact: boolean; label: string; state: "idle" | "live" | "busy" | "off"; disabled: boolean; onPress: () => void;
  /** In a one-line bar or composer row: as tall as its neighbours. */ small?: boolean }) {
  const c = theme.colors;
  const size = compact ? MIC.phone : small ? 24 : MIC.desktop;
  const live = state === "live";
  return <View {...({ dataSet: { dictate: "1" } } as object)}>
    <PressScale {...hoverTitle(label)} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled, busy: state === "busy" }} disabled={disabled} onPress={onPress}
      hitSlop={compact ? (44 - size) / 2 : 4}
      style={({ pressed, hovered }) => ({ width: size, height: size, borderRadius: size / 2, alignItems: "center", justifyContent: "center",
        backgroundColor: live ? (pressed ? withAlpha(c.statusDanger, 0.85) : c.statusDanger) : pressed || hovered ? c.surface2 : "transparent",
        opacity: disabled && state !== "busy" ? 0.45 : 1 })}>
      {state === "busy" ? <Spinner color={c.foregroundMuted} size={14} label={label} />
        : live ? <View style={{ width: compact ? 12 : 10, height: compact ? 12 : 10, borderRadius: 2, backgroundColor: "#ffffff" }} />
        : <Icon name="Mic" size={compact ? 18 : 16} color={state === "off" ? c.foregroundMuted : c.foreground} />}
    </PressScale>
  </View>;
}

/**
 * The paseo-dictation engine in a box (invariant 482): the plugin's composer mic, in Follow-up's field. The mic in the
 * corner starts; while recording a bar under the field shows the time and the words so far, with × (Esc) to cancel
 * and Done to stop and put the text in. Slow is "Still transcribing, your recording is saved"; a failure keeps the
 * recording with Retry and Download. Leaving the box mid-recording stops it, never drops it.
 */
/** The engine's state for one box: whether it has a mic, what the mic says, and the bar while it owns the recording. */
function useEngineBox(onText: (text: string) => void, keyHint: boolean, compact: boolean) {
  const tr = useText();
  const me = useId();
  const session = engineSession;
  const api = useRpc(dictationRpc);
  const view: EngineView = useSyncExternalStore(session.subscribe, () => session.state, () => session.state);
  const mine = view.owner === me;
  const latest = useRef(onText); latest.current = onText;
  if (mine) { session.api = api as never; session.insert = said => latest.current(said); }
  useEffect(() => () => session.release(me), [me]);
  // The engine answers here: send what an earlier page left on this device (a reload, a dropped connection).
  useEffect(() => { session.connect(api as never); }, [api]);
  const live = mine && (view.phase === "recording" || view.phase === "starting");
  // Esc cancels while recording, before the card or dialog around the box sees it.
  useEffect(() => {
    type Key = { key: string; isComposing?: boolean; preventDefault(): void; stopPropagation(): void };
    const doc = (globalThis as { document?: { addEventListener(t: string, f: (e: Key) => void, o: boolean): void; removeEventListener(t: string, f: (e: Key) => void, o: boolean): void } }).document;
    if (!live || Platform.OS !== "web" || !doc) return;
    const onKey = (e: Key) => { if (e.key === "Escape" && !e.isComposing) { e.preventDefault(); e.stopPropagation(); void session.cancel(); } };
    doc.addEventListener("keydown", onKey, true);
    return () => doc.removeEventListener("keydown", onKey, true);
  }, [live]);
  const k = keyHint && !compact;
  const elsewhere = session.busy && !mine;
  const state: "idle" | "live" | "busy" | "off" = live ? "live" : mine && view.phase === "transcribing" ? "busy" : elsewhere ? "off" : "idle";
  const label = live ? tr(k ? "app.dictation.doneLabelKey" : "app.dictation.doneLabel") : state === "busy" ? tr("app.dictation.transcribingWhatYouSaid") : elsewhere ? tr("app.dictation.elsewhere") : tr(k ? "app.dictation.dictateKey" : "app.dictation.dictate");
  const press = () => {
    if (live) { void session.stop(); return; }
    if (session.busy) return;
    keyboardAway(compact);
    session.api = api as never;
    session.insert = said => latest.current(said);
    void session.start(me);
  };
  return { mine, view, state, label, press, session };
}

/**
 * The paseo-dictation engine in a box (invariant 482): the plugin's composer mic, in Follow-up's field. The mic in the
 * corner starts; while recording a bar under the field shows the time and the words so far, with × (Esc) to cancel
 * and Done to stop and put the text in. Slow is "Still transcribing, your recording is saved"; a failure keeps the
 * recording with Retry and Download. Leaving the box mid-recording stops it, never drops it.
 */
function EngineMic({ theme, compact, field, onText, disabled, keyHint, hideMic, wrap, barInset }: {
  theme: Theme; compact: boolean; field: (pad: FieldPad, open: boolean) => ReactNode; onText: (text: string) => void; disabled: boolean; keyHint: boolean; hideMic: boolean; wrap?: ViewStyle; barInset: number;
}) {
  const box = useEngineBox(onText, keyHint, compact);
  const size = compact ? MIC.phone : MIC.desktop;
  const barUp = box.mine && box.view.phase !== "idle";
  const show = !hideMic || box.mine;
  const min = useColumnMin(wrap);
  useEffect(() => { if (!barUp) min.barGone(); });
  return <View style={[{ gap: 6 }, wrap, min.column]}>
    <View style={[{ position: "relative" }, min.field]}>
      {field(show ? { paddingRight: size + 12, ...(compact ? { minHeight: size + 12 } : {}) } : null, barUp)}
      {show && <View style={{ position: "absolute", right: 6, bottom: 6 }}><MicButton theme={theme} compact={compact} label={box.label} state={box.state} disabled={disabled || box.state === "busy" || box.state === "off"} onPress={box.press} /></View>}
    </View>
    {barUp && <View onLayout={min.onBarLayout} style={{ flexShrink: 0, marginHorizontal: barInset }}><EngineBar view={box.view} theme={theme} compact={compact} session={box.session} /></View>}
  </View>;
}

/**
 * The mic for a composer row that lays out its own controls (the reply box, the Assistant's box, Home's Ask): `button`
 * goes in the row beside Add image and Send, `bar` under the composer. Both null without the engine (invariant 482).
 */
export function useComposerDictation({ theme, compact, onText, disabled = false }: { theme: Theme; compact: boolean; onText: (text: string) => void; disabled?: boolean }): { button: ReactNode; bar: ReactNode } {
  const engine = useEngine();
  const box = useEngineBox(onText, false, compact);
  if (!engine) return { button: null, bar: null };
  return {
    button: <MicButton small theme={theme} compact={compact} label={box.label} state={box.state} disabled={disabled || box.state === "busy" || box.state === "off"} onPress={box.press} />,
    bar: box.mine && box.view.phase !== "idle" ? <EngineBar view={box.view} theme={theme} compact={compact} session={box.session} /> : null,
  };
}

function RecordingDot({ theme, level }: { theme: Theme; level: number }) {
  const danger = theme.colors.statusDanger;
  const ring = 8 + Math.round(Math.min(1, level * 3) * 8);
  return <View style={{ width: 18, height: 18, alignItems: "center", justifyContent: "center" }}>
    <View style={{ position: "absolute", width: ring, height: ring, borderRadius: ring, backgroundColor: withAlpha(danger, 0.22) }} />
    <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: danger }} />
  </View>;
}

/**
 * The bar keeps itself in view (a-live-bar-stays-above-the-dock): each time it appears or grows (a second line for
 * Done, Retry), it scrolls into its scroll view, above any dock under it. Shrinking never scrolls.
 */
function useBarInView() {
  const ref = useRef<View>(null);
  const last = useRef(0);
  return {
    ref,
    onLayout: (e: { nativeEvent: { layout: { height: number } } }) => {
      const h = Math.ceil(e.nativeEvent.layout.height);
      if (h > last.current) revealBar(ref.current as unknown as DockNode);
      last.current = h;
    },
  };
}

/** The room the bar's words keep on the actions' line; below it the actions wrap to a line of their own. */
const BAR_WORDS_MIN = 170;

/** The line under the field while the engine has the box's recording. */
function EngineBar({ view, theme, compact, session }: { view: EngineView; theme: Theme; compact: boolean; session: EngineSession }) {
  // Live while it shows: a muted area around the box (an Off feature's settings) lifts its mute (live-inside-lifts-the-mute).
  useLiveInside(true);
  const c = theme.colors; const t = text(c, compact);
  const tr = useText();
  const bar = engineBar(view, tr);
  const tone = bar.tone === "live" ? c.statusDanger : bar.tone === "warning" ? c.statusWarning : bar.tone === "danger" ? c.statusDanger : null;
  // A narrow box (the side panel, a phone) wraps the actions under the words, never squeezes the words to nothing:
  // the words ask for BAR_WORDS_MIN before the actions may share their line.
  const inView = useBarInView();
  // `dictating`: Esc is this recording's, before the PR open beside it (client/pr-panel.tsx).
  return <View ref={inView.ref} {...(view.phase === "recording" || view.phase === "starting" ? { dataSet: { dictating: "1" } } as object : {})} onLayout={inView.onLayout} accessibilityLiveRegion="polite" style={{ flexShrink: 0, flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8, rowGap: 2, minHeight: compact ? 44 : 32, paddingLeft: 8, paddingRight: 2, paddingVertical: 2, borderRadius: 8,
    backgroundColor: tone ? withAlpha(tone, 0.08) : c.surface1, borderWidth: 1, borderColor: tone ? withAlpha(tone, 0.28) : c.border }}>
    {bar.tone === "live" ? <RecordingDot theme={theme} level={view.level} />
      : bar.tone === "muted" ? <Spinner color={c.foregroundMuted} size={12} label={tr("app.dictation.transcribing")} />
      : <Icon name={bar.tone === "warning" ? "TriangleAlert" : "MicOff"} size={14} color={tone ?? c.foregroundMuted} />}
    {bar.clock && <Text style={[t.meta, { color: c.foreground, fontVariant: ["tabular-nums"] }]}>{bar.clock}</Text>}
    <Text numberOfLines={compact || bar.tone !== "live" ? 2 : 1} style={[t.meta, { flexGrow: 1, flexShrink: 1, flexBasis: BAR_WORDS_MIN, minWidth: 0, color: bar.tone === "live" ? c.foregroundMuted : c.foreground }]}>{bar.words}</Text>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 2, marginLeft: "auto" }}>
      {bar.actions.includes("cancel") && <IconButton icon="X" label={tr("app.dictation.cancel")} onPress={() => void session.cancel()} theme={theme} compact={compact} />}
      {bar.actions.includes("done") && <Button title={tr("app.dictation.done")} icon="Check" kind="primary" compact={compact} onPress={() => void session.stop()} theme={theme} accessibilityLabel={tr("app.dictation.doneLabel")} />}
      {bar.actions.includes("retry") && <Button title={tr("app.dictation.retry")} icon="RotateCw" compact={compact} onPress={() => void session.retry()} theme={theme} accessibilityLabel={tr("app.dictation.retryLabel")} />}
      {bar.actions.includes("download") && engineMic.canSave() && (compact
        ? <IconButton icon="Download" label={tr("app.dictation.downloadLabel")} onPress={() => void session.download()} theme={theme} compact />
        : <Button title={tr("app.dictation.download")} icon="Download" kind="ghost" onPress={() => void session.download()} theme={theme} accessibilityLabel={tr("app.dictation.downloadLabel")} />)}
      {bar.actions.includes("dismiss") && <IconButton icon="X" label={tr(view.phase === "failed" ? "app.dictation.closeFailed" : "app.dictation.close")} onPress={() => session.dismiss()} theme={theme} compact={compact} />}
    </View>
  </View>;
}

function Mic({ use, theme, compact, field, onText, disabled, keyHint, hideMic, wrap, barInset }: {
  use: UseHostDictation; theme: Theme; compact: boolean; field: (pad: FieldPad, open: boolean) => ReactNode; onText: (text: string) => void; disabled: boolean; keyHint: boolean; hideMic: boolean; wrap?: ViewStyle; barInset: number;
}) {
  const c = theme.colors; const t = text(c, compact);
  const latest = useRef(onText); latest.current = onText;
  const d = use({ onText: said => latest.current(said) });
  const [explain, setExplain] = useState(false);
  useEffect(() => { if (!d.unavailable) setExplain(false); }, [!!d.unavailable]);
  // Leaving the card mid-recording discards it: nothing is written into a field that's gone.
  const cancel = useRef(d.cancel); cancel.current = d.cancel;
  useEffect(() => () => { void cancel.current().catch(() => undefined); }, []);
  const view = micView(d, { explain, key: keyHint && !compact });
  const press = () => {
    if (view.state === "unavailable") { setExplain(v => !v); return; }
    if (view.state === "listening") { void d.stop().catch(() => undefined); return; }
    if (view.state === "idle") { keyboardAway(compact); void d.start().catch(() => undefined); }
  };
  const live = view.state === "listening";
  // Red is recording (the dot, the Stop button) and failure; the listening words stay neutral.
  const lineColor = view.tone === "live" ? c.foreground : view.tone === "danger" ? c.statusDanger : c.foregroundMuted;
  const size = compact ? MIC.phone : MIC.desktop;
  // The hover title names the key (hoverTitle).
  const inactive = disabled || view.disabled;
  const button = <View {...({ dataSet: { dictate: "1" } } as object)} style={{ position: "absolute", right: 6, bottom: 6 }}>
    <PressScale {...hoverTitle(view.label)} accessibilityRole="button" accessibilityLabel={view.label} accessibilityState={{ disabled: inactive, busy: view.state === "transcribing" }} disabled={inactive} onPress={press}
      hitSlop={compact ? (44 - size) / 2 : 4}
      style={({ pressed, hovered }) => ({ width: size, height: size, borderRadius: size / 2, alignItems: "center", justifyContent: "center",
        backgroundColor: live ? (pressed ? withAlpha(c.statusDanger, 0.85) : c.statusDanger) : pressed ? c.surface2 : hovered ? c.surface2 : "transparent",
        opacity: inactive && view.state !== "transcribing" ? 0.45 : 1 })}>
      {view.state === "transcribing" ? <Spinner color={c.foregroundMuted} size={14} label={view.label} />
        : live ? <View style={{ width: compact ? 12 : 10, height: compact ? 12 : 10, borderRadius: 2, backgroundColor: "#ffffff" }} />
        : <Icon name={view.icon} size={compact ? 18 : 16} color={view.state === "unavailable" ? c.foregroundMuted : c.foreground} />}
    </PressScale>
  </View>;
  const busy = live || view.state === "transcribing" || !!view.line;
  const showMic = !hideMic || busy;
  const min = useColumnMin(wrap);
  useEffect(() => { if (!view.line) min.barGone(); });
  return <View style={[{ gap: 6 }, wrap, min.column]}>
    <View style={[{ position: "relative" }, min.field]}>
      {field(!showMic ? null : { paddingRight: size + 12, ...(compact ? { minHeight: size + 12 } : {}) }, busy)}
      {showMic && button}
    </View>
    {view.line && <View onLayout={min.onBarLayout} accessibilityLiveRegion="polite" style={{ flexShrink: 0, marginHorizontal: barInset, flexDirection: "row", alignItems: "center", gap: 6, minHeight: 18 }}>
      {live ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: c.statusDanger, opacity: 0.75 + 0.25 * Math.min(1, Math.max(0, d.volume) * 3) }} />
        : view.state === "transcribing" ? null
        : <Icon name={view.state === "unavailable" ? "MicOff" : "CircleAlert"} size={12} color={lineColor} />}
      <Text style={[t.meta, { color: lineColor, flexShrink: 1 }]}>{view.line}</Text>
    </View>}
  </View>;
}

/** A field's place in its parent: the keys that size or place it there rather than draw it. */
const PLACE_KEYS = ["flex", "flexGrow", "flexShrink", "flexBasis", "alignSelf", "width", "minWidth", "maxWidth",
  "margin", "marginTop", "marginBottom", "marginLeft", "marginRight", "marginHorizontal", "marginVertical", "marginStart", "marginEnd"] as const;

/**
 * A dictated field is a column (the field, its mic, its bar), so its place in the parent goes on that column: a field
 * styled `flex: 1` beside a Send button would otherwise leave the column sized by the bar's words, and on a phone the
 * words pushed the mic, Done and Send past the screen's edge (Catch up's note, 2026-12-15). A column that grows in a
 * row may also shrink below its words (`minWidth: 0`), so they wrap.
 */
export function splitPlace(style: unknown): { wrap?: ViewStyle; own: unknown } {
  const flat = (StyleSheet.flatten(style as never) ?? {}) as Record<string, unknown>;
  const wrap: Record<string, unknown> = {}, own: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(flat)) ((PLACE_KEYS as readonly string[]).includes(k) ? wrap : own)[k] = v;
  if (!Object.keys(wrap).length) return { own: style };
  if (("flex" in wrap || "flexGrow" in wrap || "flexShrink" in wrap) && !("minWidth" in wrap)) wrap.minWidth = 0;
  // The field fills its growing column, and is the part that gives up height to the bar inside it (FILL), never below
  // its own minHeight, which its column keeps (`fieldMin`); the column adds the bar's measured height to it
  // (`useColumnMin`). Only heights: a field beside Send still shrinks sideways.
  if (grows(wrap as ViewStyle)) {
    Object.assign(own, FILL);
    if (typeof own.minHeight === "number") wrap.minHeight = own.minHeight;
  }
  return { wrap: wrap as ViewStyle, own };
}

/**
 * The bar's side inset under a field (`the-bar-lines-up-with-its-field`, invariant 482): a field with its own border
 * is the box, and the bar spans it; a borderless field sits in a box drawn around it (Dispatch's task), so the bar keeps
 * the field's side padding and lines up with the words instead of running into the box's rounded edge.
 */
export function sideInset(style: unknown): number {
  const f = (StyleSheet.flatten(style as never) ?? {}) as Record<string, unknown>;
  const n = (v: unknown) => typeof v === "number" ? v : undefined;
  if (n(f.borderWidth) || n(f.borderLeftWidth)) return 0;
  return n(f.paddingLeft) ?? n(f.paddingHorizontal) ?? n(f.padding) ?? 0;
}

/**
 * A `Field` with the mic (invariant 482): every box whose words reach an agent or a person is one of these, or draws
 * `DictationField` itself when it has controls of its own in the corner. The dictated words go in at the caret within
 * `maxLength`, through the box's own `onChangeText`, never sent.
 */
export const DictatedField = forwardRef<FieldRef, FieldProps & { theme: Theme; compact: boolean; dictate?: boolean }>(function DictatedField({ theme, compact, dictate = true, ...props }, ref) {
  const caret = useCaret();
  const latest = useRef(props); latest.current = props;
  const { wrap, own } = splitPlace(props.style);
  const field = (pad: FieldPad, _open = false, style: unknown = own) => <Field {...props} ref={ref} style={[style as FieldProps["style"], pad]}
    onSelectionChange={e => { caret.onSelectionChange(e); props.onSelectionChange?.(e); }} />;
  if (!dictate) return field(null, false, props.style);
  return <DictationField theme={theme} compact={compact} field={field} disabled={props.editable === false} wrap={wrap} barInset={sideInset(own)}
    onText={said => latest.current.onChangeText?.(caret.insert(latest.current.value ?? "", said, latest.current.maxLength))} />;
});
