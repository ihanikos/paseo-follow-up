import type { ReactNode } from "react";
import { View } from "react-native";
import { LOADING_DELAY_MS, Skeleton, skeletonColor, useShownAfter } from "./motion";
import { isLight, withAlpha } from "./theme";
import { text, type Theme } from "./kit";
import { scaleSize, useRoleScale } from "./type-scale";

/**
 * The Pull requests page's loading shapes (invariant 807, `prs-open-pr-first`): the list's sections column, its cards
 * and rows, and the pane's head and description, each the size of what replaces it, so nothing moves when the read
 * lands. They show only after SKELETON_DELAY_MS (a fast read never flashes them) and breathe through `Skeleton`, which
 * holds still under reduced motion.
 */
export const SKELETON_DELAY_MS = LOADING_DELAY_MS;

const bar = (theme: Theme) => skeletonColor(theme.colors);

/** The widths a loading row's title and meta line take, varied so the rows read as a list, not a pattern. */
const ROWS: [`${number}%`, `${number}%`][] = [["62%", "38%"], ["74%", "30%"], ["48%", "42%"], ["68%", "26%"], ["56%", "34%"]];

/** The sections column (desktop, no pane open): its items at the real 30 px, then the rule and the All item. */
function SectionsSkeleton({ theme }: { theme: Theme }) {
  const c = theme.colors; const b = bar(theme);
  const item = (w: `${number}%`, i: number) => <View key={i} style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: 30, paddingVertical: 4, paddingHorizontal: 10 }}>
    <View style={{ flex: 1 }}><Skeleton width={w} height={9} color={b} /></View>
    <Skeleton width={12} height={9} color={b} />
  </View>;
  return <View style={{ width: 200, borderRightWidth: 1, borderRightColor: c.border, paddingHorizontal: 8, paddingTop: 20, gap: 1 }}>
    {(["70%", "62%", "58%", "50%", "66%", "40%"] as const).map(item)}
    <View style={{ height: 1, backgroundColor: c.border, marginVertical: 8, marginHorizontal: 10 }} />
    {item("22%", 9)}
  </View>;
}

/** One loading row, the real row's height (48 wide, 50 narrow, 60 on a phone): the lead's disc, the title and its line. */
function RowSkeleton({ theme, compact, wide, first, widths }: { theme: Theme; compact: boolean; wide: boolean; first: boolean; widths: [`${number}%`, `${number}%`] }) {
  const c = theme.colors; const b = bar(theme);
  const disc = compact ? 24 : 22;
  return <View style={{ flexDirection: "row", alignItems: "center", gap: wide ? 8 : 10, paddingLeft: compact ? 12 : wide ? 12 : 10, paddingRight: compact ? 16 : 6, minHeight: compact ? 60 : wide ? 48 : 50, paddingVertical: compact ? 8 : 6,
    borderTopWidth: first ? 0 : 1, borderTopColor: c.border }}>
    <View style={{ width: wide ? 46 : undefined, alignItems: "center" }}><Skeleton width={disc} height={disc} radius={disc / 2} color={b} /></View>
    <View style={{ flex: 1, minWidth: 0, gap: compact ? 6 : 5 }}>
      <Skeleton width={widths[0]} height={compact ? 11 : 10} color={b} />
      <Skeleton width={widths[1]} height={8} color={b} />
    </View>
    {wide && <View style={{ flexDirection: "row", gap: 12, paddingRight: 30 }}><Skeleton width={44} height={8} color={b} /><Skeleton width={28} height={8} color={b} /></View>}
  </View>;
}

/** A section card loading: its 38 px head (chevron, name, count) and `rows` rows, the real card's border and tint. */
function CardSkeleton({ theme, wide, name, rows, from }: { theme: Theme; wide: boolean; name: `${number}%`; rows: number; from: number }) {
  const c = theme.colors; const b = bar(theme);
  return <View style={{ borderWidth: 1, borderColor: c.border, borderRadius: 8, backgroundColor: c.surface0, overflow: "hidden" }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 12, paddingRight: 12, minHeight: 38, backgroundColor: withAlpha(c.foregroundMuted, isLight(c) ? 0.04 : 0.06), borderBottomWidth: 1, borderBottomColor: c.border }}>
      <Skeleton width={10} height={10} color={b} radius={2} />
      <Skeleton width={name} height={10} color={b} />
    </View>
    {Array.from({ length: rows }, (_, i) => <RowSkeleton key={i} theme={theme} compact={false} wide={wide} first={i === 0} widths={ROWS[(from + i) % ROWS.length]!} />)}
  </View>;
}

/**
 * The list loading (desktop): the cards in the list's own padding and gap. With `column` the sections column too, as
 * the page draws it with no pane open. `header` is the page's real header (it never waits on the read).
 */
export function ListSkeleton({ theme, header, column, wide, label }: { theme: Theme; header: ReactNode; column: boolean; wide: boolean; label: string }) {
  const shown = useShownAfter();
  const list = <View style={{ flex: 1, minWidth: 0 }}>
    {header}
    <View testID="follow-up-prs-list-loading" accessible accessibilityLabel={label} style={{ flex: 1, paddingHorizontal: 20, gap: 12, opacity: shown ? 1 : 0 }}>
      <CardSkeleton theme={theme} wide={wide} name="16%" rows={3} from={0} />
      <CardSkeleton theme={theme} wide={wide} name="22%" rows={2} from={3} />
      <CardSkeleton theme={theme} wide={wide} name="12%" rows={2} from={1} />
    </View>
  </View>;
  if (!column) return list;
  return <View style={{ flex: 1, flexDirection: "row" }}>
    <View style={{ opacity: shown ? 1 : 0 }}><SectionsSkeleton theme={theme} /></View>
    {list}
  </View>;
}

/** The phone's list loading: each section's 44 px heading and its 60 px rows between rules, as PhoneSection draws them. */
export function PhoneListSkeleton({ theme, label }: { theme: Theme; label: string }) {
  const c = theme.colors; const b = bar(theme);
  const shown = useShownAfter();
  const section = (name: `${number}%`, rows: number, from: number) => <View style={{ marginTop: 6 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 16, minHeight: 44 }}>
      <Skeleton width={12} height={12} color={b} radius={2} />
      <Skeleton width={name} height={11} color={b} />
    </View>
    <View style={{ borderTopWidth: 1, borderBottomWidth: 1, borderColor: c.border }}>
      {Array.from({ length: rows }, (_, i) => <RowSkeleton key={i} theme={theme} compact wide={false} first={i === 0} widths={ROWS[(from + i) % ROWS.length]!} />)}
    </View>
  </View>;
  return <View testID="follow-up-prs-list-loading" accessible accessibilityLabel={label} style={{ opacity: shown ? 1 : 0 }}>
    {section("42%", 3, 0)}
    {section("50%", 2, 3)}
  </View>;
}

/**
 * The pane's head while its PR is read: the title's line (or the known title, drawn by the caller), the author and
 * branch line and the actions row, each the real one's height (PrHeadline's meta line, the 32 px buttons).
 */
export function PaneHeadSkeleton({ theme, compact, title, actions, action, waiting = false }: { theme: Theme; compact: boolean; title: boolean; actions: boolean;
  /** Drawn in the actions row's place once set (the forge button after FALLBACK_MS, or at once on a failed read). */ action?: ReactNode;
  /**
   * The PR's workspace waits on the developer (Home knows before the read): the actions row holds the waiting line and
   * Open workspace with the real row's flex (ActionsRow: grow, a 260 px basis, wrapping), so a narrow pane takes the
   * same second line at first paint and nothing moves when the PR's text lands (invariant 874).
   */ waiting?: boolean }) {
  const b = bar(theme);
  const shown = useShownAfter();
  const hide = { opacity: shown ? 1 : 0 };
  return <View style={{ gap: 8 }}>
    {title && <View style={[{ height: compact ? 26 : 29, justifyContent: "center" }, hide]}><Skeleton width="58%" height={compact ? 15 : 16} color={b} /></View>}
    <View style={[{ height: 20, justifyContent: "center" }, hide]}><Skeleton width="46%" height={9} color={b} /></View>
    {actions && <View style={[{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, paddingTop: 2, minHeight: 32 }, action ? null : hide]}>
      {action ?? <>
        <Skeleton width={96} height={32} radius={6} color={b} />
        <Skeleton width={74} height={32} radius={6} color={b} />
        <Skeleton width={64} height={10} color={b} />
      </>}
      {waiting && <>
        <View style={{ flex: 1 }} />
        <View testID="follow-up-pr-waiting-slot" style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 8, flexGrow: 1, flexBasis: 260, minWidth: 0, minHeight: 32 }}>
          <Skeleton width="60%" height={10} color={b} />
          <Skeleton width={120} height={32} radius={6} color={b} />
        </View>
      </>}
    </View>}
  </View>;
}

/**
 * The description loading: its uppercase label and the body's lines at the reading line height (22, 24 on a phone, at
 * the Content ratio, as the description draws: invariant 479),
 * then the facts column beside it on a wide pane (its blocks' labels and lines).
 */
export function DescriptionSkeleton({ theme, compact, wide, label }: { theme: Theme; compact: boolean; wide: boolean; label: string }) {
  const b = bar(theme);
  const shown = useShownAfter();
  const lh = scaleSize(text(theme.colors, compact).reading.lineHeight, useRoleScale("content"));
  const lines = (ws: `${number}%`[]) => ws.map((w, i) => <View key={i} style={{ height: lh, justifyContent: "center" }}><Skeleton width={w} height={Math.round(lh * 0.5)} color={b} /></View>);
  const reading = <View style={{ flex: 1, minWidth: 0, maxWidth: 760, gap: 8 }}>
    <View style={{ height: 15, justifyContent: "center" }}><Skeleton width={84} height={8} color={b} /></View>
    <View>{lines(["94%", "88%", "72%"])}</View>
    <View style={{ height: lh }} />
    <View>{lines(["90%", "80%", "56%"])}</View>
  </View>;
  const facts = <View style={{ width: 280, gap: 18 }}>
    {[3, 2].map((n, k) => <View key={k} style={{ gap: 8 }}>
      <View style={{ height: 15, justifyContent: "center" }}><Skeleton width={k ? 70 : 52} height={8} color={b} /></View>
      {Array.from({ length: n }, (_, i) => <View key={i} style={{ height: 24, flexDirection: "row", alignItems: "center", gap: 6 }}><Skeleton width={13} height={13} radius={7} color={b} /><Skeleton width={i % 2 ? "52%" : "70%"} height={9} color={b} /></View>)}
    </View>)}
  </View>;
  // A narrow pane folds its facts into one-line rows above the description (Facts' folded rows: Checks, Reviewers, each
  // 32 px, 44 on a phone, over a rule), so the skeleton holds them too and the description doesn't drop when they land.
  const c = theme.colors;
  const folded = <View>
    {[52, 70].map((w, i) => <View key={i} style={{ minHeight: compact ? 44 : 32, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 2, borderBottomWidth: 1, borderBottomColor: c.border }}>
      <Skeleton width={13} height={9} color={b} /><View style={{ width: compact ? 82 : 76 }}><Skeleton width={w} height={8} color={b} /></View><Skeleton width={i ? "20%" : "26%"} height={9} color={b} />
    </View>)}
  </View>;
  return <View testID="follow-up-pr-loading" accessible accessibilityLabel={label} style={{ opacity: shown ? 1 : 0 }}>
    {wide ? <View style={{ flexDirection: "row-reverse", gap: 24, alignItems: "flex-start" }}>{facts}{reading}</View> : <View style={{ gap: 16 }}>{folded}{reading}</View>}
  </View>;
}
