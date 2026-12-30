import type { TextRoleName } from "./type-scale";
import { useText } from "./i18n";
import { Children, isValidElement, type ReactNode } from "react";
import { Platform, View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, copyable } from "./text";
import { RichText } from "./rich-text";
import { OptionLabel, optionWords } from "./option-label";
import { focusRing } from "./kit";
import { useMediaQuery } from "./hover-within";
import { Spinner } from "./motion";
import { withAlpha, type Colors } from "./theme";
import { optionMetrics } from "../shared/option-rows";
import { readsAs } from "../shared/text-direction";

/**
 * The answer options, on every surface that shows them (shared/option-rows.ts): one grouped list with hairline
 * dividers. OptionList holds the rows; OptionRow is one option (a letter, the label, Recommended, the consequence).
 */

/** A fine pointer (a mouse or trackpad, so a keyboard to pick by letter); never on native or a touch screen. */
export const useFinePointer = (): boolean => useMediaQuery("(pointer: fine)");

export function OptionList({ c, children, radio, label }: { c: Colors; children: ReactNode;
  /** A radiogroup (pick, then send) with this accessible name; omitted, the rows act on their own. */ radio?: boolean; label?: string }) {
  const rows = Children.toArray(children).filter(isValidElement);
  if (!rows.length) return null;
  return <View accessibilityRole={radio ? "radiogroup" : undefined} accessibilityLabel={label} style={{ borderRadius: 8, borderWidth: 1, borderColor: c.border, overflow: "hidden" }}>
    {rows.map((row, i) => <View key={row.key ?? i} style={i ? { borderTopWidth: 1, borderTopColor: c.border } : null}>{row}</View>)}
  </View>;
}

export function OptionRow({ c, letter, own = false, textRole, label, consequence, whole = consequence, consequenceLines, recommended = false, selected, disabled, onPress, compact, dense = false,
  role = "radio", a11yLabel, a11yHint, a11yState, still = false, muted = false, tag, tagBusy = false, check = false, below, aside, trailing, dim = false, children }: {
  c: Colors; letter?: string;
  /** Something else: a pen in place of the letter. */ own?: boolean;
  /** Which size setting the label and consequence follow: unset, an agent's option is Content and Something else Interface; Follow-up's own choices (setup's Updates step) pass `ui`. */ textRole?: TextRoleName;
  label: string; consequence?: string | null; /** The consequence while the row hides it, so opening it changes no side. */ whole?: string | null;
  /** Lines of the consequence; undefined reads it whole. */ consequenceLines?: number;
  recommended?: boolean; selected: boolean; disabled: boolean; onPress: () => void; compact: boolean; dense?: boolean;
  role?: "radio" | "button" | "text"; a11yLabel?: string; a11yHint?: string; a11yState?: object;
  /** A past answer: not a target, so no 44 px floor. */ still?: boolean;
  /** Not the one picked on a past card: muted through colour, still readable. */ muted?: boolean;
  /** A short word after the label: Sending…, Your answer. */ tag?: string;
  /** The tag is a wait in flight (Sending…): the shared Spinner leads it (invariant 819). */ tagBusy?: boolean;
  /** Picked: a check in place of the letter. */ check?: boolean;
  below?: ReactNode; aside?: ReactNode; trailing?: ReactNode; dim?: boolean;
  /** Opens inside the row while it is picked: the note on a letter, the answer on Something else. */ children?: ReactNode;
}) {
  const tr = useText();
  const fine = useFinePointer();
  const m = optionMetrics({ compact, dense, fine, still });
  // The label and the consequence start on one side, the one their words read from together (a-paragraph-reads-by-its-letters).
  const way = readsAs(`${label} ${whole ?? ""}`), rtl = way === "rtl";
  const edge = way && { textAlign: rtl ? "right" as const : "left" as const };
  const name = a11yLabel ?? `${letter ? `${letter}. ` : ""}${optionWords(label)}${recommended ? tr("app.optionList.recommendedSuffix") : ""}${consequence ? `. ${optionWords(consequence)}` : ""}`;
  const mark = selected && check && !own ? <Icon name="Check" size={m.boxed ? 12 : 14} color={m.boxed ? c.accentForeground : c.accent} />
    : own ? <Icon name="PenLine" size={m.boxed ? 11 : 13} color={selected ? (m.boxed ? c.accentForeground : c.accent) : c.foregroundMuted} />
    : <Text style={{ color: selected ? (m.boxed ? c.accentForeground : c.accent) : muted ? c.foregroundMuted : m.boxed ? c.foreground : c.foregroundMuted, fontSize: m.boxed ? 11 : 13, lineHeight: m.boxed ? 14 : m.labelLine, fontWeight: "700", fontVariant: ["tabular-nums"] }}>{letter}</Text>;
  return <View style={{ backgroundColor: selected && !still ? withAlpha(c.accent, 0.08) : "transparent", opacity: dim ? 0.45 : 1 }}>
    {/* Picked: an accent edge, so the pick reads at a glance in a list without per-row borders. */}
    {selected && <View style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: 3, backgroundColor: c.accent, zIndex: 1 }} />}
    <View style={{ flexDirection: "row", alignItems: "stretch" }}>
    <Pressable accessibilityRole={role} aria-checked={role === "radio" ? selected : undefined} accessibilityState={a11yState ?? (role === "radio" ? { checked: selected, disabled } : { disabled })}
      accessibilityLabel={name} accessibilityHint={a11yHint} disabled={disabled || still} onPress={onPress}
      style={(state: { pressed: boolean; hovered?: boolean; focused?: boolean }) => ({ ...focusRing(state.focused, c, true), flex: 1, flexDirection: "row", alignItems: consequence || below ? "flex-start" : "center", gap: m.boxed ? 10 : 8,
        paddingHorizontal: m.padH, paddingVertical: m.padV, minHeight: m.minHeight, justifyContent: "flex-start",
        backgroundColor: still || selected ? "transparent" : state.pressed ? c.surface2 : state.hovered && !disabled ? c.surface1 : "transparent" })}>
      {(letter || own) && (m.boxed
        ? <View style={{ width: 20, height: 20, marginTop: 0, borderRadius: 5, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: selected ? c.accent : c.border, backgroundColor: selected ? c.accent : c.surface1 }}>{mark}</View>
        : <View style={{ width: 14, height: m.labelLine, alignItems: "center", justifyContent: "center" }}>{mark}</View>)}
      <View style={{ flex: 1, minWidth: 0, justifyContent: "center" }}>
        <View style={{ flexDirection: rtl ? "row-reverse" : "row", flexWrap: "wrap", alignItems: "center", columnGap: 8 }}>
          {/* Something else is Follow-up's own label (Interface size); a lettered option is the agent's words (Content). */}
          <OptionLabel textRole={textRole ?? (own ? "ui" : undefined)} linkColor={c.foreground} style={[{ color: muted ? c.foregroundMuted : c.foreground, fontSize: compact ? 14 : 13, lineHeight: m.labelLine, fontWeight: muted ? "400" : "600" }, edge]}>{label}</OptionLabel>
          {recommended && <Text style={{ color: c.foregroundMuted, fontSize: 11, lineHeight: 15, fontWeight: "600" }}>{tr("app.optionList.recommended")}</Text>}
          {!!tag && tagBusy && <Spinner size={11} color={c.foregroundMuted} />}
          {!!tag && <Text accessibilityLiveRegion="polite" style={{ color: c.foregroundMuted, fontSize: 11, lineHeight: 15, fontWeight: "600" }}>{tag}</Text>}
        </View>
        {!!consequence && <RichText selectable={copyable} textRole={textRole} linkColor={c.foreground} numberOfLines={consequenceLines} style={[{ color: c.foregroundMuted, fontSize: m.consequenceSize, lineHeight: m.consequenceLine }, edge]}>{consequence}</RichText>}
        {below}
      </View>
      {aside}
    </Pressable>
    {trailing}
    </View>
    {selected && children ? <View style={{ paddingHorizontal: m.padH, paddingBottom: m.padV + 4 }}>{children}</View> : null}
  </View>;
}
