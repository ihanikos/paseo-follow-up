/**
 * Stacks on the Pull requests page (docs/prs.md#group-by-stack, shared/pr-stacks.ts): the header's Group by stack
 * switch, the rail and place every stacked row draws, and, grouped, the quiet line that opens a stack's block inside its
 * section (its name, where its other PRs sit, Copy stack).
 */
import { useMemo, type Ref } from "react";
import { View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text } from "./text";
import { useText } from "./i18n";
import { hoverTitle } from "./hover-title";
import { focusRing, type Theme } from "./kit";
import { isLight, withAlpha } from "./theme";
import { toneInk } from "./pr-detail";
import { copyStack } from "./row-actions";
import type { InboxPr, Row } from "../shared/pr-inbox";
import { elsewhereCue, elsewhereWords, stackTip } from "../shared/pr-stacks";
import { stackLabel } from "../shared/stack-name";

const hovered = (s: unknown) => !!(s as { hovered?: boolean }).hovered;
const focused = (s: unknown) => (s as { focused?: boolean }).focused;
type Where = { name: string; refs: readonly string[] };

/** The hover label on a View (invariant 1009: Follow-up draws it, never a native title), one ref per tip. */
function useTitle(tip: string) {
  return useMemo(() => hoverTitle(tip).ref as never as Ref<View>, [tip]);
}

/** The rail's x inside a row's left padding (px): clear of the keyboard's cursor bar at 0–3. */
const RAIL_X = 6;
const NODE = 8;

/**
 * A stacked row's place on its stack's rail: a line up to the row above and down to the row below when they are of the
 * same stack, and a node at the row's middle. Drawn in the row's left padding, so nothing in the row moves.
 */
export function RailMark({ theme, up, down, merged = false }: { theme: Theme; up: boolean; down: boolean; merged?: boolean }) {
  const c = theme.colors;
  const line = withAlpha(c.foregroundMuted, isLight(c) ? 0.42 : 0.5);
  return <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ position: "absolute", left: RAIL_X - NODE / 2 + 1, top: 0, bottom: 0, width: NODE, alignItems: "center" }}>
    <View style={{ width: 2, flex: 1, backgroundColor: up ? line : "transparent" }} />
    <View style={{ width: NODE, height: NODE, borderRadius: NODE / 2, borderWidth: 2, borderColor: merged ? toneInk(c, "merged") : withAlpha(c.foregroundMuted, 0.9), backgroundColor: merged ? toneInk(c, "merged") : c.surface0 }} />
    <View style={{ width: 2, flex: 1, backgroundColor: down ? line : "transparent" }} />
  </View>;
}

/** A stacked row's place ("2/3") on its meta line; its hover says which stack and where (`stackTip`). */
export function StackPlace({ theme, row, stack, elsewhere = [], size = 12, fontSize = 12, lineHeight = 16 }: { theme: Theme; row: Row; stack: readonly InboxPr[] | undefined;
  /** Where its stack's other PRs sit when not in this section (`stackElsewhere`): the tip says it. */ elsewhere?: readonly Where[]; size?: number; fontSize?: number; lineHeight?: number }) {
  const c = theme.colors; const tr = useText();
  const tip = row.stack && stack ? stackTip(row, stack, tr, elsewhere) : "";
  const node = useTitle(tip);
  if (!row.stack) return null;
  return <View ref={node} accessible accessibilityLabel={tip} style={{ flexDirection: "row", alignItems: "center", gap: 3 }}>
    <Icon name="Layers" size={size} color={c.foregroundMuted} />
    <Text style={{ color: c.foregroundMuted, fontSize, lineHeight, fontVariant: ["tabular-nums"] }}>{`${row.stack.at}/${row.stack.of}`}</Text>
  </View>;
}

/** The header's Group by stack switch: kept per developer (`prs_group`); on a phone an icon of the same size as its neighbours. */
export function GroupToggle({ theme, compact, on, onChange }: { theme: Theme; compact: boolean; on: boolean; onChange: (on: boolean) => void }) {
  const c = theme.colors; const tr = useText();
  const label = tr("prs.stack.group");
  // Hover says what it is on every width (the phone's word is short); the switch's name is the whole label.
  const node = useTitle(label);
  const ink = on ? c.accent : c.foregroundMuted;
  return <View ref={node} collapsable={false}>
    <Pressable accessibilityRole="switch" accessibilityState={{ checked: on }} aria-checked={on} accessibilityLabel={label} onPress={() => onChange(!on)}
      style={state => ({ ...focusRing(focused(state), c), flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, minHeight: compact ? 44 : 28, minWidth: compact ? 44 : undefined, paddingHorizontal: compact ? 10 : 10, borderRadius: 6, borderWidth: 1,
        borderColor: on ? withAlpha(c.accent, 0.45) : c.border, backgroundColor: on ? withAlpha(c.accent, isLight(c) ? 0.08 : 0.16) : hovered(state) ? c.surface1 : "transparent" })}>
      <Icon name="Layers" size={compact ? 16 : 13} color={ink} />
      <Text numberOfLines={1} style={{ color: on ? c.accent : c.foreground, fontSize: compact ? 13 : 12, lineHeight: 16, fontWeight: on ? "600" : "500" }}>{compact ? tr("prs.stack.groupShort") : label}</Text>
    </Pressable>
  </View>;
}

/**
 * Grouped by stack (invariant 1101): the quiet line over a stack's block in its section. The rail starts here and runs
 * down through the block's rows; the line names the stack, says where its other PRs sit ("+1 in Returned to you", the
 * hover names them) and offers Copy stack. `left`: where the row's title starts, so the name lines up with it.
 */
export function StackCaption({ theme, compact, stack, elsewhere, left, first }: { theme: Theme; compact: boolean; stack: readonly InboxPr[]; elsewhere: readonly Where[]; left: number; first: boolean }) {
  const c = theme.colors; const tr = useText();
  const name = stackLabel(stack);
  const cue = elsewhereCue(elsewhere, tr);
  const cueNode = useTitle(cue ? elsewhereWords(elsewhere, tr) : "");
  const copyLabel = tr("prs.stack.copy");
  const line = withAlpha(c.foregroundMuted, isLight(c) ? 0.42 : 0.5);
  const copy = () => void copyStack(stack, tr);
  return <View accessibilityRole="header" accessibilityLabel={[tr("prs.stack.tipName", { name }), cue ? elsewhereWords(elsewhere, tr) : ""].filter(Boolean).join(", ")}
    style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: compact ? 30 : 26, paddingLeft: left, paddingRight: compact ? 12 : 8, paddingTop: 2, borderTopWidth: first ? 0 : 1, borderTopColor: c.border }}>
    {/* The rail's start: from the line's middle down into the block's first row, with a short tick toward the name. */}
    <View pointerEvents="none" style={{ position: "absolute", left: RAIL_X, top: 0, bottom: 0, width: 10 }}>
      <View style={{ position: "absolute", left: 0, top: "50%", bottom: 0, width: 2, backgroundColor: line }} />
      <View style={{ position: "absolute", left: 0, top: "50%", width: 8, height: 2, borderRadius: 1, backgroundColor: line }} />
    </View>
    <Icon name="Layers" size={12} color={c.foregroundMuted} />
    <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 12, lineHeight: 16, fontWeight: "600" }}>{name}</Text>
    {!!cue && <View ref={cueNode} collapsable={false} style={{ flexShrink: 1, minWidth: 0 }}>
      <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12, lineHeight: 16 }}>{cue}</Text>
    </View>}
    <View style={{ flex: 1 }} />
    <View collapsable={false}>
      <Pressable {...hoverTitle(copyLabel)} accessibilityRole="button" accessibilityLabel={copyLabel} hitSlop={compact ? { top: 8, bottom: 8, left: 8, right: 8 } : 4} onPress={copy}
        style={state => ({ ...focusRing(focused(state), c), alignItems: "center", justifyContent: "center", width: 24, height: 22, borderRadius: 5, backgroundColor: hovered(state) ? c.surface2 : "transparent" })}>
        <Icon name="Copy" size={12} color={c.foregroundMuted} />
      </Pressable>
    </View>
  </View>;
}
