// A text the developer sends or pastes (`an-ask-carries-its-text`): whole, its line breaks kept, with
// one Copy button. One component, drawn by the brief's body and the question body, so every surface shows the same block.
// Beside it, the box every code block is drawn in, with Paseo's own copy icon (`copy-looks-like-paseo`).
import { useEffect, useState, type ReactNode } from "react";
import { Platform, View, type TextStyle, type ViewStyle } from "react-native";
import { Icon, copyText } from "@getpaseo/plugin/client/ui";
import { Pressable, Text } from "./text";
import { Button, type Theme } from "./kit";
import { useText } from "./i18n";
import { hoverTitle } from "./hover-title";
import { useHoverWithin, useMediaQuery } from "./hover-within";
import { isLight, type Colors } from "./theme";
import { TextRole, useCompact, useRoleScale } from "./type-scale";
import { notice } from "./toast-store";
import { linesIn, readsAs } from "../shared/text-direction";

/** Lines a long text shows before Show more. Copy always takes all of it. */
const LINES = 12;
const COPIED_MS = 1500;
/** About how many lines it takes at this width (7 px a character at the default Content size). */
export const linesOf = (text: string, width: number, scale: number) => text.split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(l.length * 7 * scale / (width || 300))), 0);

/** Copies exactly `text`; `copied` holds for a moment after it worked, and a refusal says so. */
function useCopy(text: string, failed?: string): { copied: boolean; copy: () => void } {
  const t = useText();
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (!copied) return; const timer = setTimeout(() => setCopied(false), COPIED_MS); return () => clearTimeout(timer); }, [copied]);
  return { copied, copy: () => { void copyText(text).then(() => setCopied(true), () => notice(failed ?? t("cards.code.failed"))); } };
}

/** The padding of Paseo's code block, and how far its copy glyph sits from the top and right edges. */
const PAD = 12;
/** Paseo's small icon button (`iconButtonChromeStyle`): the frame that is pressed and the glyph inside it. */
const POINTER = { frame: 20, glyph: 14 }, TOUCH = { frame: 44, glyph: 20 };

/** The icon itself: hidden it still takes the keyboard's focus, which shows it, and a screen reader still finds it. */
function CopyButton({ text, c, compact, shown, corner }: { text: string; c: Colors | undefined; compact: boolean; shown: boolean; corner: boolean }) {
  const t = useText();
  const { copied, copy } = useCopy(text);
  const says = t(copied ? "cards.code.copied" : "cards.iconLabel.copyCode");
  const { frame, glyph } = compact ? TOUCH : POINTER;
  const inset = PAD - (frame - glyph) / 2;
  return <View style={corner ? { position: "absolute", top: inset, right: inset, pointerEvents: "box-none" } : { marginRight: inset }}>
    <Pressable {...hoverTitle(says)} accessibilityRole="button" accessibilityLabel={says} hitSlop={compact ? undefined : PAD} onPress={copy}
      style={s => ({ width: frame, height: frame, borderRadius: 6, alignItems: "center", justifyContent: "center", opacity: shown ? 1 : 0, pointerEvents: shown ? "auto" : "none",
        // Paseo's interactionHighlight, which the plugin theme doesn't carry.
        backgroundColor: s.pressed || (s as { hovered?: boolean }).hovered ? c && isLight(c) ? "rgba(0, 0, 0, 0.06)" : "rgba(255, 255, 255, 0.08)" : "transparent",
        ...(Platform.OS === "web" ? { outlineOffset: -2 } : null) })}>
      <Icon name={copied ? "Check" : "Copy"} size={glyph} color={c?.foregroundMuted ?? "#8a8a8a"} />
    </Pressable>
  </View>;
}

/**
 * The one box for code and other monospace text (`code-copies-in-one-press`), with the copy control of Paseo's own code
 * block (`copy-looks-like-paseo`): a small muted icon in the top right corner, shown on hover or focus and always where
 * nothing can hover. `style` is the box's border and ground; its padding is Paseo's, with room for the icon: a band above
 * the code on a phone, 32 px beside it elsewhere. `head`: a line above the code (a file's path), which then holds the
 * icon. Children as a function take the right padding themselves (a scroll whose bar belongs at the edge, tinted rows).
 */
export function CopyBlock({ text, colors: c, style, head, children }: { text: string; colors: Colors | undefined; style?: ViewStyle; head?: ReactNode; children: ReactNode | ((right: number) => ReactNode) }) {
  const compact = useCompact();
  const hovers = useMediaQuery("(hover: hover) and (pointer: fine)");
  const within = useHoverWithin();
  const button = !!text && <CopyButton text={text} c={c} compact={compact} shown={compact || !hovers || within.shown} corner={!head} />;
  const right = compact || head ? PAD : POINTER.glyph + 6 + PAD;
  const own = typeof children === "function";
  return <View {...within.props} style={[{ minWidth: 0, paddingLeft: PAD, paddingRight: own ? 0 : right, paddingTop: head ? 0 : compact ? PAD + TOUCH.glyph + PAD : PAD, paddingBottom: PAD }, style]}>
    {head ? <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 8, borderBottomWidth: 1, borderBottomColor: c?.border }}>{head}{button}</View> : null}
    {own ? children(right) : children}
    {!head && button}
  </View>;
}

/** A paragraph's own direction (a-paragraph-reads-by-its-letters); nothing for a text without Hebrew or Arabic. */
export const lay = (text?: string | null): TextStyle | null => { const writingDirection = readsAs(text ?? ""); return writingDirection && { writingDirection }; };
/** A plain text with Hebrew or Arabic in it, each line in its own direction; any other text as it is. */
const byLine = (text: string): ReactNode => readsAs(text) ? linesIn(text).map((line, i) => <Text key={i} style={[Platform.OS === "web" && { display: "block" } as unknown as TextStyle, lay(line)]}>{line}</Text>) : text;

export function CopyText({ text, theme, compact, read, unfolded = false }: { text: string; theme: Theme; compact: boolean; /** Words to read, not to send: no box and no Copy, drawn by this, in this many lines while folded. */ read?: (width: number, lines?: number) => ReactNode; /** A message a press sends: all of it, before the press. */ unfolded?: boolean }) {
  const t = useText();
  const c = theme.colors;
  const { copied, copy } = useCopy(text, t("needsYou.text.failed"));
  const [whole, setWhole] = useState(false);
  const [width, setWidth] = useState(0);
  const long = linesOf(text, width, useRoleScale("content")) > LINES + 2 && !unfolded;
  return <View style={read ? { minWidth: 0 } : { borderRadius: 8, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface1, paddingHorizontal: 12, paddingTop: 10, paddingBottom: compact ? 6 : 8, gap: 8, minWidth: 0 }}>
    <View onLayout={e => setWidth(e.nativeEvent.layout.width)}>
      {/* Someone else's words: they follow Content size (invariant 479), the buttons Interface size. */}
      {read ? read(width, long && !whole ? LINES : undefined) : <TextRole role="content"><Text accessibilityLabel={`${t("needsYou.text.label")}: ${text}`} selectable numberOfLines={long && !whole ? LINES : undefined} style={{ color: c.foreground, fontSize: compact ? 14 : 13, lineHeight: compact ? 21 : 20 }}>{byLine(text)}</Text></TextRole>}
    </View>
    {(!read || long) && <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
      {!read && <Button theme={theme} compact={compact} kind="secondary" icon={copied ? "Check" : "Copy"} title={t(copied ? "cards.code.copied" : "needsYou.text.copy")} onPress={copy} />}
      {long && <Pressable accessibilityRole="button" aria-expanded={whole} onPress={() => setWhole(v => !v)} hitSlop={compact ? 8 : 4} style={{ minHeight: compact ? 44 : 28, justifyContent: "center" }}>
        <Text style={{ color: c.foregroundMuted, fontSize: 13, lineHeight: 18, fontWeight: "500" }}>{t(whole ? "home.briefBody.showLess" : "home.briefBody.showMore")}</Text>
      </Pressable>}
    </View>}
  </View>;
}
