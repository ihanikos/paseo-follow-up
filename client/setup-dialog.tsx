import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { View, useWindowDimensions, type ScrollView as NativeScrollView } from "react-native";
import { Pressable, Text } from "./text";
import { AutoSheet, Layer } from "./layer";
import { Icon } from "@getpaseo/plugin/client/ui";
import { DockedPane } from "./docked-pane";
import { FOLLOW_UP_DOT, FOLLOW_UP_ICON } from "./follow-up-icon";
import { bottomInset, text, useTopInset, type Theme } from "./kit";
import { useReducedMotion } from "./motion";
import { isLight, raised, tint, withAlpha } from "./theme";
import { hoverTitle } from "./hover-title";
import { useText } from "./i18n";

/**
 * Setup's popup: one dialog (desktop) or sheet (phone) from the welcome page through the steps to done. Home never
 * draws the steps itself; it keeps a "Finish setup" line that opens this again where it was left.
 *
 * The shell is the What's new dialog's (same dim, card, radius and X) at a fixed height, so moving between steps never
 * resizes it: a header (the mark, "Set up Follow-up", where you are, Close) with a hairline progress rule under it, a
 * scrolling body, and a pinned footer for the moves (both through DockedPane, so on a phone a focused field and its
 * Send stay in view: invariant 43). The welcome and done pages drop the header for a centred cover.
 */

export const SETUP_TITLE = "Set up Follow-up";
/** Tall enough that the one step reads in two or three screens, not five; a short window still fits (win.height - 48). */
const WIDTH = 640; const HEIGHT = 760; const INSET = 32;

/** The mark without its end dot: the tile paints that dot in the brand violet itself. */
const TILE_GLYPH = { svg: FOLLOW_UP_ICON.svg.replace(/<circle cx="20\.01"[^>]*\/>/, "") };

/** The app tile: assets/icon.svg drawn with the host's Icon (the mark in white, its end dot in the brand violet). */
export function FollowUpTile({ size = 64 }: { size?: number }) {
  const glyph = size * 206 / 256; const pad = (size - glyph) / 2; const dot = glyph * 3.84 / 24;
  return <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
    style={{ width: size, height: size, borderRadius: size * 52 / 256, backgroundColor: "#222126", overflow: "hidden" }}>
    <View style={{ position: "absolute", left: pad, top: pad }}><Icon icon={TILE_GLYPH} size={glyph} color="#ffffff" /></View>
    <View style={{ position: "absolute", left: pad + glyph * FOLLOW_UP_DOT.x - dot / 2, top: pad + glyph * FOLLOW_UP_DOT.y - dot / 2, width: dot, height: dot, borderRadius: dot / 2, backgroundColor: "#B79CF0", zIndex: 1 }} />
  </View>;
}

export type SetupPage = { kind: "cover" } | { kind: "step"; index: number; count: number };

/**
 * The frame. `page` decides the header: a cover page (welcome, done) has none, only Close in the corner; a step has the
 * title row with "2 of 7" and the progress rule. `footer` is the pinned row of moves.
 */
export function SetupShell({ theme, compact, open, page, onClose, onRefused, footer, scrollRef, children }: {
  theme: Theme; compact: boolean; open: boolean; page: SetupPage; onClose: () => void; onRefused?: () => void; footer: ReactNode; scrollRef?: RefObject<NativeScrollView | null>; children: ReactNode;
}) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  const win = useWindowDimensions();
  const reduced = useReducedMotion();
  const inset = useTopInset();
  const close = useRef<View>(null);
  useEffect(() => { if (open && !compact) (close.current as unknown as { focus?: () => void } | null)?.focus?.(); }, [open, compact]);
  const progress = page.kind === "step" ? (page.index + 1) / page.count : 0;
  const rule = page.kind === "step" && <View accessibilityRole="progressbar" accessibilityLabel={`Step ${page.index + 1} of ${page.count}`}
    accessibilityValue={{ min: 1, max: page.count, now: page.index + 1 }} style={{ height: 2, backgroundColor: c.surface2 }}>
    <View style={{ width: `${progress * 100}%`, height: 2, backgroundColor: withAlpha(c.foreground, 0.7) }} />
  </View>;
  const foot = <View style={[{ borderTopWidth: 1, borderTopColor: c.border, backgroundColor: compact ? c.surface1 : c.surface0, flexDirection: "row", alignItems: "center", gap: 8,
    paddingHorizontal: compact ? 16 : INSET - 8, paddingTop: compact ? 8 : 12, paddingBottom: compact ? 0 : 12 }, compact ? bottomInset(true) : null]}>{footer}</View>;

  if (compact) return <AutoSheet title={page.kind === "step" ? `${SETUP_TITLE} · ${page.index + 1} of ${page.count}` : SETUP_TITLE} open={open} onClose={onClose} onRefused={onRefused}>
    {rule}
    {/* While a field has focus or the keyboard is up, the footer steps aside (invariant 43). */}
    <DockedPane compact scrollRef={scrollRef as never} contentContainerStyle={{ paddingHorizontal: 20, paddingTop: page.kind === "cover" ? 24 : 16, paddingBottom: 24 }}
      dock={({ yields }) => !yields && foot}>{children}</DockedPane>
  </AutoSheet>;

  const headerButton = (state: { hovered?: boolean }) => ({ padding: 8, borderRadius: 8, backgroundColor: state.hovered ? c.surface1 : "transparent" });
  const closeButton = <Pressable {...hoverTitle(tr("common.close"), close)} accessibilityRole="button" accessibilityLabel={tr("common.close")} accessibilityHint="Setup stays where you left it. Finish setup on Follow-up's Home opens it again."
    onPress={onClose} style={state => headerButton(state as { hovered?: boolean })}>
    {state => <Icon name="X" size={16} color={state.pressed ? c.foreground : c.foregroundMuted} />}
  </Pressable>;
  return <Layer visible={open} animationType={reduced ? "none" : "fade"} onRequestClose={onClose}>
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, paddingTop: 24 + inset, backgroundColor: "rgba(0,0,0,0.55)" }}>
      <View role="dialog" aria-modal aria-label={SETUP_TITLE}
        style={{ width: Math.min(WIDTH, win.width - 48), height: Math.min(HEIGHT, win.height - inset - 48), overflow: "hidden", backgroundColor: c.surface0, borderRadius: 12, borderWidth: 1, borderColor: c.surface2 }}>
        {page.kind === "step"
          ? <View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: INSET, paddingRight: INSET - 16, paddingVertical: 12 }}>
              <Icon icon={FOLLOW_UP_ICON} size={16} color={c.foregroundMuted} />
              <Text role="heading" numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 14, fontWeight: "500" }}>{SETUP_TITLE}</Text>
              <Text style={[t.meta, { fontVariant: ["tabular-nums"] }]}>{`${page.index + 1} of ${page.count}`}</Text>
              {closeButton}
            </View>
            {rule}
          </View>
          : <View style={{ position: "absolute", top: 10, right: 10, zIndex: 1 }}>{closeButton}</View>}
        <DockedPane compact={false} scrollRef={scrollRef as never} style={{ minHeight: 0 }} dock={() => foot}
          contentContainerStyle={{ paddingHorizontal: INSET, paddingTop: page.kind === "cover" ? 32 : 24, paddingBottom: page.kind === "cover" ? 32 : 24, ...(page.kind === "cover" ? { flexGrow: 1, justifyContent: "center" } : null) }}>{children}</DockedPane>
      </View>
    </View>
  </Layer>;
}

/**
 * What Follow-up adds, said before anything is asked (setup-says-what-it-changes, invariant 436): to the developer's
 * agents, their chats and their pull requests, in plain words. Each line is true of every install (the hooks, the tools,
 * the cards and the pill are on from the start); what it may do on its own is the Choose page's.
 */
export const ADDS = [
  { icon: "Bot", title: "To your agents", line: "Its tools and a few lines of instructions in every agent, and hooks in Claude Code's and Codex's settings so it sees each turn end." },
  { icon: "MessageSquare", title: "To your chats", line: "A card at the end of a turn saying what the agent needs from you, and a pill above the message box while something does." },
  { icon: "GitPullRequest", title: "To your pull requests", line: "It reads them and passes review comments and failed checks to the agent that made them, on its own or when you send them. It never merges, asks for reviewers or archives without your click." },
] as const;
/**
 * How to undo it, said only as far as it is true: Paseo's uninstall stops the plugin, and stopping takes Follow-up's
 * hooks back out of Claude Code's and Codex's settings (`AgentHooks.stop`); its data folder is left where it is.
 */

/** The welcome page: the tile, the name, what Follow-up is in one line, what it adds, and how to undo it. */
export function WelcomeBody({ theme, compact, name }: { theme: Theme; compact: boolean; name: string }) {
  const tr = useText();
  const c = theme.colors; const t = text(c, compact);
  return <View style={{ gap: compact ? 20 : 24 }}>
    <View style={{ alignItems: "center", gap: 14 }}>
      <View style={[{ borderRadius: 16 }, isLight(c) ? { shadowColor: "#000", shadowOpacity: 0.18, shadowRadius: 16, shadowOffset: { width: 0, height: 6 } } : { borderWidth: 1, borderColor: c.border }]}>
        <FollowUpTile size={compact ? 56 : 60} />
      </View>
      <View style={{ alignItems: "center", gap: 6 }}>
        <Text role="heading" style={{ color: c.foreground, fontSize: compact ? 24 : 26, lineHeight: compact ? 30 : 32, fontWeight: "600", letterSpacing: -0.4 }}>{`Welcome to ${name}`}</Text>
        <Text style={{ color: c.foregroundMuted, fontSize: compact ? 15 : 14, lineHeight: compact ? 22 : 21, textAlign: "center", maxWidth: 460 }}>
          A Paseo plugin that watches every workspace's agents and pull requests, and puts what needs you in one list.
        </Text>
      </View>
    </View>
    <View style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={[t.label, { color: c.foreground, paddingHorizontal: 2 }]}>What it adds</Text>
      <View style={{ ...raised(c), borderRadius: 10, backgroundColor: c.surface1, overflow: "hidden" }}>
        {ADDS.map((f, i) => <View key={f.title} style={{ flexDirection: "row", gap: 12, paddingHorizontal: compact ? 14 : 16, paddingVertical: 12, borderTopWidth: i ? 1 : 0, borderTopColor: c.border }}>
          <View style={{ width: 28, height: 28, borderRadius: 7, alignItems: "center", justifyContent: "center", backgroundColor: c.surface2 }}>
            <Icon name={f.icon} size={15} color={c.foreground} />
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text style={t.label}>{f.title}</Text>
            <Text style={t.meta}>{f.line}</Text>
          </View>
        </View>)}
      </View>
    </View>
    <Text style={[t.meta, { paddingHorizontal: 2 }]}>{tr("settings.hints.undoLine")}</Text>
  </View>;
}

export type DoneFact = { icon: string; tone?: "success" | "muted"; line: string };

/** The done page: a quiet green check, what is now true, the facts setup settled, then what to try and turn on next. */
export function DoneBody({ theme, compact, facts, following = true, children }: { theme: Theme; compact: boolean; facts: readonly DoneFact[]; following?: boolean; children?: ReactNode }) {
  const c = theme.colors; const t = text(c, compact);
  return <View style={{ gap: compact ? 20 : 24 }}>
    <View style={{ alignItems: "center", gap: 12 }}>
      <View style={{ width: 52, height: 52, borderRadius: 26, alignItems: "center", justifyContent: "center", backgroundColor: tint(c.statusSuccess, c) }}>
        <Icon name="Check" size={26} color={c.statusSuccess} />
      </View>
      <View style={{ alignItems: "center", gap: 6 }}>
        <Text role="heading" style={{ color: c.foreground, fontSize: compact ? 24 : 26, lineHeight: compact ? 30 : 32, fontWeight: "600", letterSpacing: -0.4 }}>You're set up</Text>
        <Text style={{ color: c.foregroundMuted, fontSize: compact ? 15 : 14, lineHeight: compact ? 22 : 21, textAlign: "center", maxWidth: 440 }}>
          {following ? "Follow-up is watching your workspaces now." : "Follow-up starts with your next workspace."}
        </Text>
      </View>
    </View>
    <View style={{ ...raised(c), borderRadius: 10, backgroundColor: c.surface1, overflow: "hidden" }}>
      {facts.map((f, i) => <View key={f.line} style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, paddingVertical: 11, borderTopWidth: i ? 1 : 0, borderTopColor: c.border }}>
        <Icon name={f.icon} size={16} color={f.tone === "success" ? c.statusSuccess : c.foregroundMuted} />
        <Text style={[t.body, { flex: 1 }]}>{f.line}</Text>
      </View>)}
    </View>
    {children}
    <Text style={[t.meta, { textAlign: "center" }]}>Everything here is in Follow-up settings. Setup is there too, under General.</Text>
  </View>;
}

/** A quiet text link for the footer's left side ("What's new in 2.5.0", "Skip setup"). */
/** A footer link: a few words, so its hint (required) says what it does, on hover and long-press too (invariant 1009). */
export function FooterLink({ theme, compact, title, hint, onPress, icon }: { theme: Theme; compact: boolean; title: string; hint: string; onPress: () => void; icon?: string }) {
  const c = theme.colors;
  return <Pressable accessibilityRole="button" accessibilityHint={hint} onPress={onPress} hitSlop={compact ? 0 : 6}
    style={state => ({ flexDirection: "row", alignItems: "center", gap: 6, minHeight: compact ? 44 : 32, paddingHorizontal: 8, borderRadius: 6, backgroundColor: (state as { hovered?: boolean }).hovered ? c.surface1 : "transparent" })}>
    {icon && <Icon name={icon} size={14} color={c.foregroundMuted} />}
    <Text style={{ color: c.foregroundMuted, fontSize: compact ? 14 : 12, lineHeight: compact ? 19 : 16, fontWeight: "500" }}>{title}</Text>
  </Pressable>;
}
