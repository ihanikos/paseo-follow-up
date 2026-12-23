// A text the developer sends or pastes (`an-ask-carries-its-text`): whole, its line breaks kept, with
// one Copy button. One component, drawn by the brief's body and the question body, so every surface shows the same block.
import { useEffect, useState } from "react";
import { View } from "react-native";
import { copyText } from "@getpaseo/plugin/client/ui";
import { Pressable, Text } from "./text";
import { Button, type Theme } from "./kit";
import { useText } from "./i18n";
import { TextRole, useRoleScale } from "./type-scale";
import { notice } from "./toast-store";

/** Lines a long text shows before Show more. Copy always takes all of it. */
const LINES = 12;
const COPIED_MS = 1500;
/** About how many lines it takes at this width (7 px a character at the default Content size). */
const linesOf = (text: string, width: number, scale: number) => text.split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(l.length * 7 * scale / (width || 300))), 0);

export function CopyText({ text, theme, compact }: { text: string; theme: Theme; compact: boolean }) {
  const t = useText();
  const c = theme.colors;
  const [whole, setWhole] = useState(false);
  const [width, setWidth] = useState(0);
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (!copied) return; const timer = setTimeout(() => setCopied(false), COPIED_MS); return () => clearTimeout(timer); }, [copied]);
  const long = linesOf(text, width, useRoleScale("content")) > LINES + 2;
  const copy = () => { void copyText(text).then(() => setCopied(true), () => notice(t("needsYou.text.failed"))); };
  return <View style={{ borderRadius: 8, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface1, paddingHorizontal: 12, paddingTop: 10, paddingBottom: compact ? 6 : 8, gap: 8, minWidth: 0 }}>
    <View onLayout={e => setWidth(e.nativeEvent.layout.width)}>
      {/* Someone else's words: they follow Content size (invariant 479), the buttons Interface size. */}
      <TextRole role="content"><Text accessibilityLabel={`${t("needsYou.text.label")}: ${text}`} selectable numberOfLines={long && !whole ? LINES : undefined} style={{ color: c.foreground, fontSize: compact ? 14 : 13, lineHeight: compact ? 21 : 20 }}>{text}</Text></TextRole>
    </View>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
      <Button theme={theme} compact={compact} icon={copied ? "Check" : "Copy"} title={t(copied ? "needsYou.text.copied" : "needsYou.text.copy")} onPress={copy} />
      {long && <Pressable accessibilityRole="button" aria-expanded={whole} onPress={() => setWhole(v => !v)} hitSlop={compact ? 8 : 4} style={{ minHeight: compact ? 44 : 28, justifyContent: "center" }}>
        <Text style={{ color: c.foregroundMuted, fontSize: 13, lineHeight: 18, fontWeight: "500" }}>{t(whole ? "home.briefBody.showLess" : "home.briefBody.showMore")}</Text>
      </Pressable>}
    </View>
  </View>;
}
