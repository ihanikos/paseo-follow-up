// A text the developer sends or pastes (`an-ask-carries-its-text`): whole, its line breaks kept, with
// one Copy button. One component, drawn by the brief's body and the question body, so every surface shows the same block.
import { useEffect, useState } from "react";
import { Platform, View } from "react-native";
import { Icon, copyText } from "@getpaseo/plugin/client/ui";
import { Pressable, Text } from "./text";
import { Button, type Theme } from "./kit";
import { useText } from "./i18n";
import { hoverTitle } from "./hover-title";
import type { Colors } from "./theme";
import { TextRole, useRoleScale } from "./type-scale";
import { notice } from "./toast-store";

/** Lines a long text shows before Show more. Copy always takes all of it. */
const LINES = 12;
const COPIED_MS = 1500;
/** About how many lines it takes at this width (7 px a character at the default Content size). */
const linesOf = (text: string, width: number, scale: number) => text.split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(l.length * 7 * scale / (width || 300))), 0);

/**
 * The one copy control (`code-copies-in-one-press`): copies exactly `text` and says Copied where it was pressed, or says
 * that it couldn't. A card's code, a fence in Markdown and a text to send all draw it. `icon`: the corner form for a fence
 * inside running text, which has no row for a word.
 */
export function CopyButton({ text, colors: c, compact = Platform.OS !== "web", look = "ghost", title, label, failed }: {
  text: string; colors: Colors | undefined; compact?: boolean; look?: "ghost" | "secondary" | "icon"; title?: string; label?: string; failed?: string;
}) {
  const t = useText();
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (!copied) return; const timer = setTimeout(() => setCopied(false), COPIED_MS); return () => clearTimeout(timer); }, [copied]);
  const copy = () => { void copyText(text).then(() => setCopied(true), () => notice(failed ?? t("cards.code.failed"))); };
  const says = copied ? t("cards.code.copied") : label ?? t("cards.iconLabel.copyCode");
  const icon = copied ? "Check" : "Copy";
  if (look === "icon" || !c) return <Pressable {...hoverTitle(says)} accessibilityRole="button" accessibilityLabel={says} hitSlop={12} onPress={copy}
    style={s => ({ padding: 6, borderRadius: 4, backgroundColor: (s as { hovered?: boolean }).hovered && c ? c.surface2 : "transparent" })}>
    <Icon name={icon} size={13} color={c?.foregroundMuted ?? "#8a8a8a"} />
  </Pressable>;
  return <Button theme={{ colors: c } as Theme} compact={compact} kind={look} icon={icon} title={copied ? says : title ?? t("cards.code.copy")} accessibilityLabel={says} onPress={copy} />;
}

export function CopyText({ text, theme, compact }: { text: string; theme: Theme; compact: boolean }) {
  const t = useText();
  const c = theme.colors;
  const [whole, setWhole] = useState(false);
  const [width, setWidth] = useState(0);
  const long = linesOf(text, width, useRoleScale("content")) > LINES + 2;
  return <View style={{ borderRadius: 8, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface1, paddingHorizontal: 12, paddingTop: 10, paddingBottom: compact ? 6 : 8, gap: 8, minWidth: 0 }}>
    <View onLayout={e => setWidth(e.nativeEvent.layout.width)}>
      {/* Someone else's words: they follow Content size (invariant 479), the buttons Interface size. */}
      <TextRole role="content"><Text accessibilityLabel={`${t("needsYou.text.label")}: ${text}`} selectable numberOfLines={long && !whole ? LINES : undefined} style={{ color: c.foreground, fontSize: compact ? 14 : 13, lineHeight: compact ? 21 : 20 }}>{text}</Text></TextRole>
    </View>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
      <CopyButton text={text} colors={c} compact={compact} look="secondary" title={t("needsYou.text.copy")} label={t("needsYou.text.copy")} failed={t("needsYou.text.failed")} />
      {long && <Pressable accessibilityRole="button" aria-expanded={whole} onPress={() => setWhole(v => !v)} hitSlop={compact ? 8 : 4} style={{ minHeight: compact ? 44 : 28, justifyContent: "center" }}>
        <Text style={{ color: c.foregroundMuted, fontSize: 13, lineHeight: 18, fontWeight: "500" }}>{t(whole ? "home.briefBody.showLess" : "home.briefBody.showMore")}</Text>
      </Pressable>}
    </View>
  </View>;
}
