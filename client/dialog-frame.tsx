import { useText } from "./i18n";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useWindowDimensions, View, type StyleProp, type ViewStyle } from "react-native";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { Modal } from "./modal";
import { Pressable, Text } from "./text";
import { useTopInset, type Theme } from "./kit";
import { useReducedMotion } from "./motion";
import { Layer } from "./layer";
import { DockedPane } from "./docked-pane";
import { dialogBodyMax } from "../shared/dialog-fit";
import type { DockState } from "./dock";
import { STABLE_GUTTER } from "./scroll-gutter";
import { hoverTitle } from "./hover-title";
import { FILL } from "./full-window";

/**
 * The body of every Follow-up dialog and sheet that ends in a row of actions (`a-focused-field-and-its-send-stay-in-view`,
 * invariant 43). The actions never scroll away. On desktop the body scrolls inside the height the window leaves
 * (`dialogBodyMax`) and the footer sits under it, outside the scroll, so a short window (a landscape phone at 844×390
 * is the desktop tier; a 1280×600 laptop) keeps its actions on screen. While the body has more below, a hairline in
 * `edge` marks where it is cut, so a line clipped by the scroll never reads as text under the actions (a footer that
 * draws its own top rule passes none). On a phone the footer is docked under the body through DockedPane where
 * `pinOnPhone` asks for it, else it ends the sheet's own scroll as before (a phone's sheet is tall). `footer` brings its
 * own padding; `scope` wraps body and footer together (a SubmitScope, so ⌘↩ still submits). Dialogs without an action
 * row use Modal.Content directly: the host already bounds and scrolls a body.
 */
export function DialogFrame({ compact, footer, pinOnPhone = false, edge, scope = n => n, contentContainerStyle, children }: {
  /** Its moves, or a function of the dock's state on a phone (`yields` while typing: drop what isn't the send, invariant 43). */
  compact: boolean; footer: ReactNode | ((s: DockState) => ReactNode); pinOnPhone?: boolean; edge?: string; scope?: (inner: ReactNode) => ReactNode;
  contentContainerStyle?: StyleProp<ViewStyle>; children: ReactNode;
}) {
  const moves = (s: DockState) => typeof footer === "function" ? footer(s) : footer;
  const still: DockState = { yields: false, typingInContent: false };
  const win = useWindowDimensions();
  const [footerHeight, setFooterHeight] = useState(0);
  const [box, setBox] = useState({ height: 0, content: 0 });
  if (compact && pinOnPhone) return <Modal.Content scrollable={false} contentContainerStyle={{ padding: 0, gap: 0 }} style={{ flex: 1 }}>
    {scope(<DockedPane compact dock={moves} style={{ flex: 1 }} contentContainerStyle={contentContainerStyle}>{children}</DockedPane>)}
  </Modal.Content>;
  if (compact) return <Modal.Content contentContainerStyle={{ padding: 0, gap: 0 }}>{scope(<><View style={contentContainerStyle}>{children}</View>{moves(still)}</>)}</Modal.Content>;
  const max = dialogBodyMax(win.height, footerHeight);
  const cut = box.content > box.height + 1;
  // The host's own (scrollable) body, never `scrollable={false}`: that one is a bounded body, and Paseo gives its card a
  // fixed height, so a short dialog stood at 85 % of the window with empty space under its actions (the dialog-fit
  // renders, 2026-11-29). Body and footer fit inside the card by `dialogBodyMax`, so the host's scroll never moves.
  return <Modal.Content contentContainerStyle={{ padding: 0, gap: 0 }}>{scope(<>
    <ScrollView testID="dialog-body" style={[STABLE_GUTTER, { maxHeight: max, flexGrow: 0 }]} contentContainerStyle={contentContainerStyle}
      onLayout={e => { const height = e.nativeEvent.layout.height; setBox(b => b.height === height ? b : { ...b, height }); }}
      onContentSizeChange={(_, content) => setBox(b => b.content === content ? b : { ...b, content })}>{children}</ScrollView>
    <View testID="dialog-footer" style={edge ? { borderTopWidth: 1, borderTopColor: cut ? edge : "transparent", paddingTop: 12 } : null}
      onLayout={e => { const h = Math.ceil(e.nativeEvent.layout.height); setFooterHeight(old => old === h ? old : h); }}>{moves(still)}</View>
  </>)}</Modal.Content>;
}

/**
 * A desktop dialog wider than the host's (Paseo's plugin dialog card stops at 520 px): drawn like the host's, with the
 * same dim, card, title bar and X, for a body that needs the room (the workspace PR sheet on a large screen, whose
 * facts then stand beside the reading; `prSheetWidth`). It keeps DialogFrame's rule (invariant 43): the body scrolls
 * inside the card, at most 85 % of the window, and the footer's actions sit under it, never scrolled away. Esc, the dim
 * and the X close it; it is an ARIA modal dialog, so the page's list keys stand aside while it is open.
 */
export function WideDialog({ theme, title, icon, open, onClose, width, footer, contentContainerStyle, children }: {
  theme: Theme; title: string; icon?: ReactNode; open: boolean; onClose: () => void; width: number; footer: ReactNode;
  contentContainerStyle?: StyleProp<ViewStyle>; children: ReactNode;
}) {
  const tr = useText();
  const c = theme.colors;
  const reduced = useReducedMotion();
  const inset = useTopInset();
  const close = useRef<View>(null);
  useEffect(() => { if (open) (close.current as unknown as { focus?: () => void } | null)?.focus?.(); }, [open]);
  return <Layer visible={open} animationType={reduced ? "none" : "fade"} onRequestClose={onClose}>
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, paddingTop: 24 + inset, backgroundColor: "rgba(0,0,0,0.55)" }}>
      <Pressable accessible={false} focusable={false} importantForAccessibility="no" onPress={onClose} style={FILL} />
      <View role="dialog" aria-modal aria-label={title} style={{ width, maxHeight: "85%", flexShrink: 1, minHeight: 0, overflow: "hidden", backgroundColor: c.surface0, borderRadius: 12, borderWidth: 1, borderColor: c.surface2 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 20, paddingRight: 12, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: c.surface2 }}>
          {icon}
          <Text role="heading" numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foreground, fontSize: 15, fontWeight: "600" }}>{title}</Text>
          <Pressable {...hoverTitle(tr("app.dialogFrame.close"), close)} accessibilityRole="button" accessibilityLabel={tr("app.dialogFrame.close")} onPress={onClose} style={state => ({ padding: 8, borderRadius: 8, backgroundColor: (state as { hovered?: boolean }).hovered ? c.surface1 : "transparent" })}>
            {state => <Icon name="X" size={16} color={state.pressed ? c.foreground : c.foregroundMuted} />}
          </Pressable>
        </View>
        <ScrollView testID="dialog-body" style={[STABLE_GUTTER, { flexShrink: 1, minHeight: 0 }]} contentContainerStyle={contentContainerStyle}>{children}</ScrollView>
        <View testID="dialog-footer">{footer}</View>
      </View>
    </View>
  </Layer>;
}
