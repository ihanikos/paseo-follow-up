import { createContext, forwardRef, useContext, type ElementRef } from "react";
import { Platform, Pressable as RNPressable, Text as RNText, type PressableProps, type TextProps } from "react-native";
import { CONTROL_ROLES, selectableFor } from "./text-rules";
import { scaleTextStyle, useTypeScale } from "./type-scale";
import { hoverTextOf, hoverTitle, isLabelPress } from "./hover-title";
import { hintTitleText } from "../shared/hover-title";

/**
 * Follow-up's Text and Pressable. Every surface imports these, never react-native's (tests/selectable-text.test.ts).
 * Text is selectable on web and desktop, so a person can copy what Follow-up shows; inside a control-role Pressable
 * (button, link, tab, radio…) it is the control's label and isn't, nor is decoration a screen reader skips (a line
 * number, a dot), so a selection across code never takes its numbers. An explicit `selectable` wins. Its written
 * `fontSize` and `lineHeight` follow Paseo's Interface size (client/type-scale.tsx, invariant 479).
 */
const InControl = createContext(false);

/** Content inside a control that a person may still copy, such as an option card's description: selectable on web. */
export const copyable: true | undefined = Platform.OS === "web" ? true : undefined;

/**
 * A hint shows (invariant 1009): a pressable Text or Pressable with an `accessibilityHint` says it on hover (the DOM
 * title) and on a phone's long-press (a label against the control), after its label when it is icon-only. A control's
 * own onLongPress is kept. `hintTitle={false}`: the control opens its own preview on hover (a PR link), so a title
 * would cover it. 2026-12-17, the developer on the pill's "Don't flag finishes": "What does this mean? Explain on hover".
 */
export type HintProps = { accessibilityHint?: string; onLongPress?: unknown; hintTitle?: false; onPress?: unknown };
export function withHint<P extends HintProps>(props: P, ref: unknown): [Omit<P, "hintTitle">, unknown] {
  const { hintTitle, ...rest } = props;
  const text = hintTitle === false ? null : hintTitleText(hoverTextOf(ref), props.accessibilityHint);
  if (!text) return [rest, ref];
  const h = hoverTitle(text, ref as never);
  const own = rest.onLongPress && !isLabelPress(rest.onLongPress) ? rest.onLongPress : undefined;
  return [{ ...rest, onLongPress: own ?? h.onLongPress }, h.ref];
}

export const Text = forwardRef<ElementRef<typeof RNText>, TextProps & { hintTitle?: false }>(function Text(given, given_ref) {
  const inControl = useContext(InControl);
  const ratio = useTypeScale();
  // Only a Text that acts (a link, Copy path) shows its hint; a plain Text's hint stays with the screen reader.
  const [props, ref] = given.onPress ? withHint(given, given_ref) : [(({ hintTitle: _, ...r }) => r)(given), given_ref];
  return <RNText ref={ref as never} {...props} style={scaleTextStyle(props.style, ratio)} selectable={selectableFor(props.selectable, inControl || props.importantForAccessibility === "no", Platform.OS)} />;
});

export const Pressable = forwardRef<ElementRef<typeof RNPressable>, PressableProps & { hintTitle?: false }>(function Pressable(given, given_ref) {
  const [props, ref] = withHint(given, given_ref);
  const role = (props.accessibilityRole ?? (props as { role?: string }).role) as string | undefined;
  const inner = <RNPressable ref={ref as never} {...props} />;
  return role && CONTROL_ROLES.has(role) ? <InControl.Provider value>{inner}</InControl.Provider> : inner;
});
