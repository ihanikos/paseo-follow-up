// The terminal on the card (`run-on-the-card`): it paints the rows the worker draws (server/terminal-screens.ts) and sends
// keys straight to Paseo. No terminal of its own: no parser, no buffer, nothing read while it is off screen. Once the
// command ended its last screen is read one more time, when the card is on screen, and then nothing. A phone's keyboard needs a real text field, so one sits under the rows, out of sight.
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
import { pressBesideSeam as pressBeside } from "./pr-link-seam";
import { STABLE_GUTTER } from "./scroll-gutter";
import { holdKeyboard } from "./terminal-keyboard";

import { terminalFeed } from "../shared/contracts";
import { watchShown } from "../shared/tab-showing";
import { applyChange, keyInput, type Row, type ScreenEvent } from "../shared/terminal-screen";
import { monoFamily } from "./rich-text";

/** Paseo 0.16's subscriptions; without them there is no Run (client/command-row.tsx), so the hook never changes. */
const useFeed = (PluginClient as { useSubscription?: typeof PluginClient.useSubscription }).useSubscription;
export const hasTerminalFeed = typeof useFeed === "function";

export type Painted = { rows: Row[]; cursor: ScreenEvent["cursor"]; site: string | null; code: string | null; back: string | null; came?: string[]; /** How many rows stay once it ended, and whether a sign-in was seen (the worker's words). */ keep: number; sign: boolean };
/** The last picture of each terminal, for this app session: what a failed command's card still shows. */
const PICTURES = new Map<string, Painted>();
/** How long an ended command's last screen may take. */
const LAST_READ_MS = 2_000;
const EMPTY: Painted = { rows: [], cursor: null, site: null, code: null, back: null, keep: 0, sign: false };
/** Whether an ended command's card still has rows to show. */
export const hasPicture = (terminal: string) => !!PICTURES.get(terminal)?.keep;

type Look = { palette: string[]; ink: string; back: string; link: string; size: number; line: number };
const colourOf = (v: number | string | undefined, l: Look) => v === undefined ? undefined : typeof v === "number" ? l.palette[v] : v === "text" ? l.ink : v === "back" ? l.back : v;
const PaintedRow = memo(function PaintedRow({ row, cursor, look, onLink }: { row: Row; cursor: number | null; look: Look; onLink: (url: string, e?: unknown) => void }) {
  const base = { color: look.ink, fontFamily: monoFamily, fontSize: look.size, lineHeight: look.line, ...(Platform.OS === "web" ? { whiteSpace: "pre-wrap", wordBreak: "break-all" } as object : {}) };
  const bits: React.ReactNode[] = []; let at = 0;
  const piece = (t: string, r: Row[number] | null, on: boolean) => {
    const s = r?.s ?? 0, u = r?.u;
    bits.push(<Text key={bits.length} {...(u ? { accessibilityRole: "link" as const, accessibilityHint: u, onPress: (e: unknown) => onLink(u, e) } : {})} style={{ ...base, color: on ? look.back : u ? look.link : colourOf(r?.f, look) ?? look.ink, backgroundColor: on ? look.ink : colourOf(r?.b, look), fontWeight: s & 1 ? "700" : "400", opacity: s & 2 ? 0.7 : 1, fontStyle: s & 4 ? "italic" : "normal", textDecorationLine: u || s & 8 ? "underline" : "none" }}>{t}</Text>);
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

/** Mounted only while there is something to read (the command runs, or its last screen) and the card is on screen: subscribed is read, unsubscribed is not. */
function Feed({ terminal, onEvent }: { terminal: string; onEvent: (e: ScreenEvent) => void }) { useFeed!(terminalFeed, { terminal }, onEvent as never); return null; }

const PROMPT = /[$#%>\u276f\u279c\u00bb\u03bb]/;
/** How many first rows are only the prompt and the command typed after it: the card shows the command right above them. */
export function echoRows(rows: readonly Row[], command: string): number {
  const said = (row: Row | undefined) => (row ?? []).map(r => r.t).join(""), bare = (s: string) => s.replace(/\s/g, ""), want = bare(command), first = said(rows[0]);
  for (let k = 0; k < first.length; k++) {
    let had = bare(first.slice(k + 1)), n = 1, more: string;
    // Two plain words before the mark are a sentence the program printed ("Build failed > make deploy"), not a prompt.
    if (!PROMPT.test(first[k]!) || !had || !want.startsWith(had) || first.slice(0, k).split(/\s+/).filter(w => /^\p{L}+[:,.]?$/u.test(w)).length > 1) continue;
    // An empty row is never part of a command that wraps.
    while (had.length < want.length && (more = bare(said(rows[n])))) { had += more; n++; }
    if (had === want) return n;
  }
  return 0;
}
/** Always in the field, so a phone's Backspace has something to delete and is heard. */
const KEPT = "\u200b";
const selected = () => !!(globalThis as { getSelection?: () => { toString(): string } | null }).getSelection?.()?.toString();

export function RunTerminal({ terminal, palettes, live, write, theme, compact, workspaceId, leaveTo, takeFocus, onPicture, onKeyboard, command }: { command: string; onKeyboard: (on: boolean) => void; terminal: string; /** The 16 colours on a dark and on a light theme, from the worker (`TERMINAL_COLOURS`); plain until they are here. */ palettes?: readonly string[][]; live: boolean; write: (data: string) => void; theme: Theme; compact: boolean; workspaceId: string;
  /** Where Ctrl+Enter puts the keyboard. */ leaveTo: string; /** Run was pressed here, and the keyboard hasn't gone elsewhere since. */ takeFocus: () => boolean; onPicture: (p: Painted) => void }) {
  const t = useText(), c = theme.colors, light = isLight(c);
  const look: Look = { palette: palettes?.[light ? 1 : 0] ?? [], ink: light ? "#24292f" : "#d0d3d6", back: light ? "#f4f5f4" : "#0f1110", link: light ? "#1f5fb0" : "#90bff5", size: 12, line: 18 };
  const [shot, setShot] = useState(() => PICTURES.get(terminal) ?? EMPTY), [on, setOn] = useState(false), [shown, setShown] = useState(false), [read, setRead] = useState(false), reads = live || !read;
  const [tall, setTall] = useState(0); useEffect(() => { onKeyboard(live && on); return () => onKeyboard(false); }, [live, on]); // eslint-disable-line react-hooks/exhaustive-deps
  /** As high as its rows, up to a limit; while the command runs it only grows, and all of it takes a press. */
  const height = Math.min(compact ? 252 : 340, Math.max(live ? 88 : 0, tall));
  const box = useRef<View | null>(null), field = useRef<NativeTextInput | null>(null), scroll = useRef<NativeScrollView | null>(null), stuck = useRef(true);
  const windowHeight = useWindowDimensions().height;
  useEffect(() => {
    if (Platform.OS === "web") return watchShown(box.current as never, setShown);
    // A phone app can't be told when a view scrolls away, so it is asked once a second, only while there is something to read.
    if (!reads) return;
    const look = () => { if (AppState.currentState !== "active") return setShown(false); box.current?.measureInWindow((_x, y, w, h) => setShown(w > 0 && y < windowHeight && y + h > 0)); };
    look(); const timer = setInterval(look, 1_000); return () => clearInterval(timer);
  }, [reads, windowHeight]);
  // The picture may miss the end: the card was off screen, or the last rows were still on their way.
  const missed = useRef(false);
  useEffect(() => { if (live) setRead(false); else missed.current = !shown; }, [live]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (live || read || !shown) return;
    const timer = setTimeout(() => { setRead(true); if (missed.current) { PICTURES.delete(terminal); setShot(EMPTY); } }, LAST_READ_MS); return () => clearTimeout(timer);
  }, [live, read, shown]); // eslint-disable-line react-hooks/exhaustive-deps
  const got = (e: ScreenEvent) => setShot(was => {
    // A card shown again starts from the whole picture (drop 0 and every row), so the old one is never mixed in.
    // A sign-in seen before that this picture no longer holds: whatever is left came after it.
    const now = { ...e, rows: applyChange(was.rows, e), keep: was.sign && !e.sign ? 0 : e.keep, sign: was.sign || e.sign };
    if (!live) missed.current = false;
    // Ended: what isn't shown any more isn't kept either. The state holds every row, which the next change counts from.
    PICTURES.set(terminal, live ? now : { ...now, rows: now.rows.slice(0, now.keep) }); return now;
  });
  useEffect(() => { onPicture(shot); }, [shot]); // eslint-disable-line react-hooks/exhaustive-deps
  const all = live ? shot.rows : shot.rows.slice(0, shot.keep), typedRows = echoRows(all, command), rows = all.slice(typedRows);
  // Ended: what isn't shown any more isn't kept either.
  useEffect(() => { if (!live && PICTURES.has(terminal)) PICTURES.set(terminal, { ...EMPTY, rows: all, keep: all.length }); }, [live]); // eslint-disable-line react-hooks/exhaustive-deps
  const send = useRef(write); send.current = write;
  useEffect(() => { if (live && takeFocus()) field.current?.focus(); }, [live]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (Platform.OS !== "web" || !live || !box.current || !field.current) return;
    const key = (e: any) => {
      if (e.ctrlKey && e.key === "Enter") { e.preventDefault(); e.stopPropagation(); focusSoon(leaveTo); return; }
      const data = keyInput(e); if (data === null) return;
      e.preventDefault(); e.stopPropagation(); stuck.current = true; send.current(data);
    };
    return holdKeyboard(box.current as never, field.current, { on: setOn, key, selected });
  }, [live, leaveTo]);
  const typed = (v: string) => { if (!v) send.current("\x7f"); else { const text = v.replace(KEPT, ""); if (text) send.current(text.replace(/\n/g, "\r")); } };
  const link = (url: string, e?: unknown) => pressBeside(url, () => { void openLink(url, { workspaceId }).catch(() => undefined); }, e);
  // Selecting text to copy never takes the keyboard.
  const press = () => { if (live && !selected()) field.current?.focus(); };
  const clipboard = (globalThis as { navigator?: { clipboard?: { readText?: () => Promise<string> } } }).navigator?.clipboard;
  const keys: [string, () => void][] = [["y", "y"], ["n", "n"], ["Enter", "\r"], ["Ctrl+C", "\x03"], ["\u2191", "\x1b[A"], ["\u2193", "\x1b[B"]].map(([k, data]) => [k!, () => send.current(data!)]);
  if (clipboard?.readText) keys.push([t("needsYou.command.paste"), () => { void clipboard.readText!().then(v => send.current(v.replace(/\r?\n/g, "\r")), () => undefined); }]);
  // As large as the command over it, on the same card: never Paseo's Code size.
  return <View style={{ gap: 6 }}>
    {reads && shown && <Feed terminal={terminal} onEvent={got} />}
    <View ref={box} collapsable={false} /* `typing`: Esc is the command's, before the PR open beside it (client/pr-panel.tsx). */ {...(Platform.OS === "web" ? { tabIndex: -1, dataSet: { typing: live && on ? "1" : undefined } } as object : {})} style={{ ...(Platform.OS === "web" ? { outlineStyle: "none" } as object : {}), backgroundColor: look.back, overflow: "hidden" }}>
      <ScrollView ref={scroll} nestedScrollEnabled keyboardShouldPersistTaps="handled" style={[STABLE_GUTTER, { height }]} scrollEventThrottle={50}
        onScroll={e => { const n = e.nativeEvent; stuck.current = n.contentOffset.y + n.layoutMeasurement.height > n.contentSize.height - 24; }}
        onContentSizeChange={(_w, h) => { setTall(was => live ? Math.max(was, h) : h); if (stuck.current) scroll.current?.scrollToEnd({ animated: false }); }}>
        <Pressable accessible={false} focusable={false} onPress={press} style={{ minHeight: live ? height : 0, paddingHorizontal: 10, paddingVertical: 8, ...(Platform.OS === "web" ? { cursor: "text" } as object : {}) }}>
          {rows.map((row, i) => <PaintedRow key={i} row={row} cursor={live && on && shot.cursor?.[0] === i + typedRows ? shot.cursor[1] : null} look={look} onLink={link} />)}
        </Pressable>
      </ScrollView>
      {live && <Field ref={field} accessibilityLabel={t("needsYou.command.terminal")} value={KEPT} onChangeText={typed} onSubmitEditing={() => send.current("\r")} blurOnSubmit={false} autoCorrect={false} autoCapitalize="none" autoComplete="off" spellCheck={false} caretHidden
        {...(Platform.OS === "web" ? {} : { onFocus: () => setOn(true), onBlur: () => setOn(false) })} style={{ position: "absolute", left: 0, bottom: 0, width: 1, height: 16, padding: 0, opacity: 0, fontSize: 16 }} />}
    </View>
    {live && compact && <View style={{ flexDirection: "row", gap: 4, paddingHorizontal: 6, paddingBottom: 6 }}>{keys.map(([name, act]) => <Pressable key={name} accessibilityRole="button" accessibilityLabel={name} onPress={act}
      // The keyboard stays up: a press here never takes the focus from the terminal.
      {...(Platform.OS === "web" ? { onMouseDown: (e: { preventDefault(): void }) => e.preventDefault() } as object : {})}
      style={({ pressed }) => ({ flexGrow: name.length > 2 ? 1.7 : 1, flexBasis: 0, minHeight: 44, alignItems: "center", justifyContent: "center", borderRadius: 8, borderWidth: 1, borderColor: c.border, backgroundColor: pressed ? withAlpha(c.foreground, 0.12) : c.surface1 })}>
      <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 13, lineHeight: 18 }}>{name}</Text></Pressable>)}</View>}
  </View>;
}
