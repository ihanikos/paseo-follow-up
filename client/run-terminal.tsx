// The terminal on the card (`run-on-the-card`): it paints the rows the worker draws (server/terminal-screens.ts) and sends
// keys straight to Paseo. No terminal of its own: no parser, no buffer, nothing read while it is off screen or after
// the command ended. A phone's keyboard needs a real text field, so one sits under the rows, out of sight.
import { memo, useEffect, useRef, useState } from "react";
import * as PluginClient from "@getpaseo/plugin/client";
import { AppState, Platform, View, useWindowDimensions, type ScrollView as NativeScrollView, type TextInput as NativeTextInput } from "react-native";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { Pressable, Text } from "./text";
import { focusSoon, type Theme } from "./kit";
import { isLight, withAlpha } from "./theme";
import { Field } from "./field";
import { useText } from "./i18n";
import { openLink } from "./open-link";
import { STABLE_GUTTER } from "./scroll-gutter";
import { TextRole } from "./type-scale";
import { terminalFeed } from "../shared/contracts";
import { watchShown } from "../shared/tab-showing";
import { applyChange, keptRows, keyInput, signInSeen, type Row, type ScreenEvent } from "../shared/terminal-screen";

/** Paseo 0.16's subscriptions; without them there is no Run (client/command-row.tsx), so the hook never changes. */
const useFeed = (PluginClient as { useSubscription?: typeof PluginClient.useSubscription }).useSubscription;
export const hasTerminalFeed = typeof useFeed === "function";

export type Painted = { rows: Row[]; cursor: ScreenEvent["cursor"]; site: string | null; code: string | null; /** The first sign-in seen on it (`keptRows`). */ sign: string | null };
/** The last picture of each terminal, for this app session: what a failed command's card still shows. */
const PICTURES = new Map<string, Painted>();
const EMPTY: Painted = { rows: [], cursor: null, site: null, code: null, sign: null };
/** Whether an ended command's card still has rows to show: never a sign-in's. */
export const hasPicture = (terminal: string, command: string) => { const p = PICTURES.get(terminal); return !!p && keptRows(p.rows, p.sign, command).length > 0; };

const DARK = "#5c6370 #e06c75 #98c379 #e5c07b #61afef #c678dd #56b6c2 #d0d3d6 #7f8691 #ef8b80 #b0dc80 #f4d080 #90bff5 #d6a4ee #8adada #ffffff".split(" ");
const LIGHT = "#24292f #b3261e #1c6b43 #7d5a00 #1f5fb0 #8a3fa8 #0f6b74 #57606a #6e7781 #a3332a #20744a #8a6100 #1f6fc4 #9a4dbb #15808a #24292f".split(" ");

type Look = { palette: string[]; ink: string; back: string; link: string; size: number; line: number };
const colourOf = (v: number | string | undefined, l: Look) => v === undefined ? undefined : typeof v === "number" ? l.palette[v] : v === "text" ? l.ink : v === "back" ? l.back : v;
const PaintedRow = memo(function PaintedRow({ row, cursor, look, onLink }: { row: Row; cursor: number | null; look: Look; onLink: (url: string) => void }) {
  const base = { color: look.ink, fontFamily: Platform.OS === "ios" ? "Menlo" : "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: look.size, lineHeight: look.line, ...(Platform.OS === "web" ? { whiteSpace: "pre-wrap", wordBreak: "break-all" } as object : {}) };
  const bits: React.ReactNode[] = []; let at = 0;
  const piece = (t: string, r: Row[number] | null, on: boolean) => {
    const s = r?.s ?? 0, u = r?.u;
    bits.push(<Text key={bits.length} {...(u ? { accessibilityRole: "link" as const, accessibilityHint: u, onPress: () => onLink(u) } : {})} style={{ ...base, color: on ? look.back : u ? look.link : colourOf(r?.f, look) ?? look.ink, backgroundColor: on ? look.ink : colourOf(r?.b, look), fontWeight: s & 1 ? "700" : "400", opacity: s & 2 ? 0.7 : 1, fontStyle: s & 4 ? "italic" : "normal", textDecorationLine: u || s & 8 ? "underline" : "none" }}>{t}</Text>);
  };
  for (const r of row) {
    const k = cursor === null ? -1 : cursor - at;
    if (k >= 0 && k < r.t.length) { if (k) piece(r.t.slice(0, k), r, false); const ch = String.fromCodePoint(r.t.codePointAt(k)!); piece(ch, r, true); if (k + ch.length < r.t.length) piece(r.t.slice(k + ch.length), r, false); }
    else piece(r.t, r, false);
    at += r.t.length;
  }
  if (cursor !== null && cursor >= at) { if (cursor > at) piece(" ".repeat(cursor - at), null, false); piece(" ", null, true); }
  return <Text selectable style={base}>{bits.length ? bits : " "}</Text>;
});

/** Mounted only while the command runs and the card is on screen: subscribed is read, unsubscribed is not. */
function Feed({ terminal, onEvent }: { terminal: string; onEvent: (e: ScreenEvent) => void }) { useFeed!(terminalFeed, { terminal }, onEvent as never); return null; }

/** Always in the field, so a phone's Backspace has something to delete and is heard. */
const KEPT = "\u200b";
type WebField = { addEventListener(k: string, f: (e: any) => void): void; removeEventListener(k: string, f: (e: any) => void): void };

export function RunTerminal({ terminal, command, live, write, theme, compact, workspaceId, leaveTo, takeFocus, onPicture }: { terminal: string; command: string; live: boolean; write: (data: string) => void; theme: Theme; compact: boolean; workspaceId: string;
  /** Where Ctrl+Enter puts the keyboard. */ leaveTo: string; /** Run was pressed here, and the keyboard hasn't gone elsewhere since. */ takeFocus: () => boolean; onPicture: (p: Painted) => void }) {
  const t = useText(), c = theme.colors, light = isLight(c);
  const look: Look = { palette: light ? LIGHT : DARK, ink: light ? "#24292f" : "#d0d3d6", back: light ? "#f4f5f4" : "#0f1110", link: light ? "#1f5fb0" : "#90bff5", size: 12, line: 18 };
  const [shot, setShot] = useState(() => PICTURES.get(terminal) ?? EMPTY), [on, setOn] = useState(false), [shown, setShown] = useState(false);
  const box = useRef<View | null>(null), field = useRef<NativeTextInput | null>(null), scroll = useRef<NativeScrollView | null>(null), stuck = useRef(true);
  const windowHeight = useWindowDimensions().height;
  useEffect(() => {
    if (Platform.OS === "web") return watchShown(box.current as never, setShown);
    // A phone app can't be told when a view scrolls away, so it is asked once a second, only while the command runs.
    if (!live) return;
    const look = () => { if (AppState.currentState !== "active") return setShown(false); box.current?.measureInWindow((_x, y, w, h) => setShown(w > 0 && y < windowHeight && y + h > 0)); };
    look(); const timer = setInterval(look, 1_000); return () => clearInterval(timer);
  }, [live, windowHeight]);
  const got = (e: ScreenEvent) => setShot(was => {
    // A card shown again starts from the whole picture (drop 0 and every row), so the old one is never mixed in.
    const rows = applyChange(was.rows, e), now = { rows, cursor: e.cursor, site: e.site, code: e.code, sign: signInSeen(was.sign, rows, e.drop) };
    PICTURES.set(terminal, now); return now;
  });
  useEffect(() => { onPicture(shot); }, [shot]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = live ? shot.rows : keptRows(shot.rows, shot.sign, command);
  // Ended: what isn't shown any more isn't kept either.
  useEffect(() => { if (!live && PICTURES.has(terminal)) PICTURES.set(terminal, { ...EMPTY, rows }); }, [live]); // eslint-disable-line react-hooks/exhaustive-deps
  const send = useRef(write); send.current = write;
  useEffect(() => { if (live && takeFocus()) field.current?.focus(); }, [live]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const el = field.current as unknown as WebField | null;
    if (Platform.OS !== "web" || !live || typeof el?.addEventListener !== "function") return;
    const key = (e: any) => {
      if (e.ctrlKey && e.key === "Enter") { e.preventDefault(); e.stopPropagation(); focusSoon(leaveTo); return; }
      const data = keyInput(e); if (data === null) return;
      e.preventDefault(); e.stopPropagation(); stuck.current = true; send.current(data);
    };
    el.addEventListener("keydown", key);
    return () => { el.removeEventListener("keydown", key); };
  }, [live, leaveTo]);
  const typed = (v: string) => { if (!v) send.current("\x7f"); else { const text = v.replace(KEPT, ""); if (text) send.current(text.replace(/\n/g, "\r")); } };
  const link = (url: string) => { void openLink(url, { workspaceId }).catch(() => undefined); };
  // Selecting text to copy never takes the keyboard.
  const press = () => { if (live && !(globalThis as { getSelection?: () => { toString(): string } | null }).getSelection?.()?.toString()) field.current?.focus(); };
  const clipboard = (globalThis as { navigator?: { clipboard?: { readText?: () => Promise<string> } } }).navigator?.clipboard;
  const keys: [string, () => void][] = [["y", "y"], ["n", "n"], ["Enter", "\r"], ["Ctrl+C", "\x03"], ["\u2191", "\x1b[A"], ["\u2193", "\x1b[B"]].map(([k, data]) => [k!, () => send.current(data!)]);
  if (clipboard?.readText) keys.push([t("needsYou.command.paste"), () => { void clipboard.readText!().then(v => send.current(v.replace(/\r?\n/g, "\r")), () => undefined); }]);
  const quiet = { color: c.foregroundMuted, fontSize: 12, lineHeight: 16 };
  // Paseo's own terminal follows its Code size too.
  return <TextRole role="code"><View style={{ gap: 6 }}>
    {live && shown && <Feed terminal={terminal} onEvent={got} />}
    <View ref={box} collapsable={false} style={{ borderRadius: 8, borderWidth: 2, borderColor: live && on ? c.accent : c.border, backgroundColor: look.back, overflow: "hidden" }}>
      <ScrollView ref={scroll} nestedScrollEnabled keyboardShouldPersistTaps="handled" style={[STABLE_GUTTER, { height: compact ? 198 : 234 }]} scrollEventThrottle={50}
        onScroll={e => { const n = e.nativeEvent; stuck.current = n.contentOffset.y + n.layoutMeasurement.height > n.contentSize.height - 24; }}
        onContentSizeChange={() => { if (stuck.current) scroll.current?.scrollToEnd({ animated: false }); }}>
        <Pressable accessible={false} focusable={false} onPress={press} style={{ minHeight: compact ? 198 : 234, paddingHorizontal: 10, paddingVertical: 8, ...(Platform.OS === "web" ? { cursor: "text" } as object : {}) }}>
          {rows.map((row, i) => <PaintedRow key={i} row={row} cursor={live && on && shot.cursor?.[0] === i ? shot.cursor[1] : null} look={look} onLink={link} />)}
        </Pressable>
      </ScrollView>
      {live && <Field ref={field} accessibilityLabel={t("needsYou.command.terminal")} value={KEPT} onChangeText={typed} onSubmitEditing={() => send.current("\r")} blurOnSubmit={false} autoCorrect={false} autoCapitalize="none" autoComplete="off" spellCheck={false} caretHidden
        onFocus={() => setOn(true)} onBlur={() => setOn(false)} style={{ position: "absolute", left: 0, bottom: 0, width: 1, height: 16, padding: 0, opacity: 0, fontSize: 16 }} />}
      {/* One height with and without the keyboard, so nothing under the terminal moves when it leaves. */}
      {live && <View style={{ flexDirection: "row", alignItems: "center", gap: 12, height: 28, paddingHorizontal: 10, borderTopWidth: 1, borderTopColor: c.border }}>
        <Text style={{ ...quiet, color: on ? c.foreground : c.foregroundMuted }}>{t(on ? "needsYou.command.typing" : "needsYou.command.pressToType")}</Text>
        {on && !compact && <Text style={quiet}>{t("needsYou.command.leave", { keys: "Ctrl+Enter" })}</Text>}
      </View>}
    </View>
    {live && compact && <View style={{ flexDirection: "row", gap: 4 }}>{keys.map(([name, act]) => <Pressable key={name} accessibilityRole="button" accessibilityLabel={name} onPress={act}
      // The keyboard stays up: a press here never takes the focus from the terminal.
      {...(Platform.OS === "web" ? { onMouseDown: (e: { preventDefault(): void }) => e.preventDefault() } as object : {})}
      style={({ pressed }) => ({ flexGrow: name.length > 2 ? 1.7 : 1, flexBasis: 0, minHeight: 44, alignItems: "center", justifyContent: "center", borderRadius: 8, borderWidth: 1, borderColor: c.border, backgroundColor: pressed ? withAlpha(c.foreground, 0.12) : c.surface1 })}>
      <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 13, lineHeight: 18 }}>{name}</Text></Pressable>)}</View>}
  </View></TextRole>;
}
