import { useText, textNow } from "./i18n";
import { FloatingSurface } from "./floating-surface";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Platform, View } from "react-native";
import { Pressable, Text } from "./text";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Modal } from "./modal";
import { isMenuKey, sheetArmed, type RowMenuItem, type RowMenuSection } from "../shared/row-menu";
import type { Workstream } from "../shared/home";
import { Button, text, type Theme } from "./kit";
import { floating, readable, withAlpha } from "./theme";
import { MenuItemContent, menuItemRow } from "./menu-item";
import { gestureNow } from "./gesture-clock";
import { useSubmenu } from "./submenu";

/**
 * The row menu's two shapes: a popover at the pointer (right-click, or the menu key at the row) and, on touch, a sheet
 * (long-press). The contents come from `rowMenu()` in shared/row-menu.ts; this file only draws and drives them.
 */

/** Where the menu opens: a viewport point for the popover, or null for the touch sheet. */
export type MenuAnchor = { x: number; y: number } | null;
/** `keyboard`: opened with the menu key, so the first item takes focus (a pointer open starts with nothing active). */
export type RowMenuOpen = { s: Workstream; anchor: MenuAnchor; sections: RowMenuSection[]; returnTo: DomNode | null; keyboard?: boolean };
export type OpenRowMenu = (s: Workstream, anchor: MenuAnchor, node: DomNode | null, keyboard?: boolean) => void;

const web = Platform.OS === "web";
/** The slice of the DOM this file touches (the plugin compiles without the DOM lib). */
type DomEvent = { key: string; shiftKey?: boolean; clientX: number; clientY: number; preventDefault(): void; stopPropagation(): void };
export type DomNode = {
  addEventListener(type: string, f: (e: DomEvent) => void, capture?: boolean): void; removeEventListener(type: string, f: (e: DomEvent) => void, capture?: boolean): void;
  getBoundingClientRect(): { left: number; bottom: number }; focus(): void; querySelector?(q: string): DomNode | null; querySelectorAll?(q: string): ArrayLike<DomNode>;
};
const doc = () => (globalThis as { document?: Pick<DomNode, "addEventListener" | "removeEventListener"> }).document;
/** A long-press on Android's web view also fires `contextmenu`; the second open within this window is the same gesture. */
const SAME_GESTURE_MS = 700;

/**
 * Wires a row to the menu: a DOM `contextmenu` listener on the row's own node (so the browser's menu is replaced only
 * on rows, never elsewhere), the menu key or Shift+F10 while the row has focus, and `onLongPress` for touch.
 */
export function useRowMenuTrigger(s: Workstream | undefined, maybeOpen: OpenRowMenu | undefined, touch: boolean) {
  const open = s ? maybeOpen : undefined;
  const ref = useRef<View>(null);
  const last = useRef(0);
  const sRef = useRef(s); sRef.current = s;
  const fire = useCallback((anchor: MenuAnchor, node: DomNode | null, keyboard = false) => {
    if (!open || gestureNow() - last.current < SAME_GESTURE_MS) return;
    last.current = gestureNow();
    if (sRef.current) open(sRef.current, anchor, node, keyboard);
  }, [open]);
  useEffect(() => {
    if (!web || !open) return;
    const node = ref.current as unknown as DomNode | null;
    if (!node?.addEventListener) return;
    const atRow = (): MenuAnchor => { const r = node.getBoundingClientRect(); return { x: r.left + 24, y: r.bottom - 4 }; };
    const onContext = (e: DomEvent) => {
      e.preventDefault(); e.stopPropagation();
      // A keyboard-raised contextmenu has no pointer position: open at the row.
      const pointer = !!(e.clientX || e.clientY);
      fire(touch ? null : pointer ? { x: e.clientX, y: e.clientY } : atRow(), node, !pointer);
    };
    const onKey = (e: DomEvent) => { if (!isMenuKey(e)) return; e.preventDefault(); e.stopPropagation(); fire(touch ? null : atRow(), node, true); };
    node.addEventListener("contextmenu", onContext);
    node.addEventListener("keydown", onKey);
    return () => { node.removeEventListener("contextmenu", onContext); node.removeEventListener("keydown", onKey); };
  }, [open, touch, fire]);
  const onLongPress = open && touch ? () => fire(null, ref.current as unknown as DomNode | null) : undefined;
  return { ref, onLongPress };
}

const SUBMENU_WIDTH = 220;

/** The open menu, drawn once by the list. Picking a leaf calls `onPick` and the caller closes the menu at once. */
export function RowMenu({ menu, theme, onClose, onPick }: { menu: RowMenuOpen; theme: Theme; onClose: () => void; onPick: (item: RowMenuItem) => void }) {
  const [confirm, setConfirm] = useState<RowMenuItem | null>(null);
  const close = useCallback(() => {
    onClose();
    // Focus goes back to the row the menu came from.
    const back = menu.returnTo;
    if (back?.focus) setTimeout(() => back.focus(), 0);
  }, [onClose, menu.returnTo]);
  const choose = useCallback((item: RowMenuItem) => {
    if (item.confirm && confirm?.key !== item.key) { setConfirm(item); return; }
    close(); onPick(item);
  }, [close, onPick, confirm]);
  const body = { menu, theme, confirm, setConfirm, choose, close };
  return menu.anchor ? <Popover {...body} anchor={menu.anchor} /> : <Sheet {...body} />;
}

type BodyProps = { menu: RowMenuOpen; theme: Theme; confirm: RowMenuItem | null; setConfirm: (i: RowMenuItem | null) => void; choose: (i: RowMenuItem) => void; close: () => void };

function Popover({ menu, theme, confirm, setConfirm, choose: pick, close, anchor }: BodyProps & { anchor: { x: number; y: number } }) {
  const tr = useText();
  const c = theme.colors;
  // Later (or a section's Sort) opens beside the menu; `sub.inline` is one opened in place, in a window too narrow for two.
  const sub = useSubmenu({ on: !confirm, width: SUBMENU_WIDTH, keyboard: menu.keyboard });
  const nodes = useRef<Record<string, DomNode | null>>({});
  const confirmRef = useRef<DomNode | null>(null);
  const confirmButtons = () => Array.from(confirmRef.current?.querySelectorAll?.("[tabindex]") ?? []);
  // The confirm step takes the focus, and gives it back to its item; opened by a key, the menu starts on its first item.
  const start = useRef(menu.keyboard ? menu.sections[0]?.items[0]?.key : undefined);
  const [sized, setSized] = useState(false);
  useLayoutEffect(() => { if (!sized) return; const at = start.current; start.current = confirm?.key; setTimeout(() => (confirm ? confirmButtons()[0] : nodes.current[at ?? ""])?.focus(), 0); }, [sized, confirm]);
  const choose = (item: RowMenuItem) => { if (!item.children) pick(item); else if (sub.inline === item.key) sub.close(); else sub.show(item.key); };

  useEffect(() => {
    if (!web) return;
    const onKey = (e: DomEvent) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); if (confirm) setConfirm(null); else close(); return; }
      if (confirm) {
        // The confirm step keeps focus on its two buttons: Tab, Shift+Tab and the arrows move between Cancel and the action.
        if (["Tab", "ArrowLeft", "ArrowRight"].includes(e.key)) {
          e.preventDefault(); e.stopPropagation();
          const buttons = confirmButtons(); const at = buttons.findIndex(b => b === (globalThis as { document?: { activeElement?: unknown } }).document?.activeElement);
          buttons[at === 1 ? 0 : 1]?.focus();
        }
        return;
      }
      if (e.key === "Tab") { e.preventDefault(); close(); return; }
    };
    const d = doc();
    d?.addEventListener("keydown", onKey, true);
    return () => d?.removeEventListener("keydown", onKey, true);
  });

  const looks = { paddingVertical: 4, borderRadius: 8, backgroundColor: c.surface1, ...floating(c) };
  const beside = sub.beside ? menu.sections.flatMap(s => s.items).find(i => i.key === sub.beside) : undefined;
  return <FloatingSurface anchor={anchor} onClose={close} dismissOnEscape={false} role={confirm ? "alertdialog" : "menu"}
    label={confirm ? confirm.label.replace(/…$/, "") : tr("needsYou.rowMenu.actionsFor", { title: menu.s.title })} onSize={() => setSized(true)} contentRef={sub.root}
    style={looks} flyout={beside && sub.flyout(beside.label, looks, beside.children!.map(ch => <MenuRow key={ch.key} item={ch} theme={theme} touch={false} slot={beside.children!.some(x => x.current)} keys={sub.keys} onPress={() => pick(ch)} />))}>
      {confirm ? <ConfirmBody theme={theme} item={confirm} onCancel={() => setConfirm(null)} onConfirm={() => choose(confirm)} cancelRef={confirmRef} /> : menu.sections.map((sec, si) => <View key={sec.key} style={si ? { marginTop: 4, paddingTop: 4, borderTopWidth: 1, borderTopColor: c.border } : undefined}>
        {sec.items.map(item => {
          const open = sub.inline === item.key;
          const row = (i: RowMenuItem, child?: "inline") => <MenuRow key={i.key} item={i} theme={theme} touch={false} child={child} keys={sub.keys} opener={i.children && sub.item(i.key)} active={sub.beside === i.key}
            open={open} nodeRef={n => { nodes.current[i.key] = n; }} onPress={() => choose(i)} />;
          return <View key={item.key}>{row(item)}{open && item.children && <View role="group" aria-label={item.label}>{item.children.map(ch => row(ch, "inline"))}</View>}</View>;
        })}
      </View>)}
  </FloatingSurface>;
}

function Sheet({ menu, theme, confirm, setConfirm, choose: pick, close }: BodyProps) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const tr = useText();
  const c = theme.colors; const t = text(c, true);
  const state = [menu.s.word, menu.s.line].filter(Boolean).join(" · ");
  // The long-press that opened the sheet must not also pick the item that slid up under the finger (sheetArmed).
  const released = useRef<number | null>(web ? null : 0);
  useEffect(() => {
    if (!web) return;
    const d = doc();
    const lift = () => { if (released.current === null) released.current = gestureNow(); };
    const onKey = (e: DomEvent) => { if (e.key === "Escape") { e.preventDefault(); close(); } };
    d?.addEventListener("touchend", lift, true); d?.addEventListener("pointerup", lift, true); d?.addEventListener("keydown", onKey, true);
    return () => { d?.removeEventListener("touchend", lift, true); d?.removeEventListener("pointerup", lift, true); d?.removeEventListener("keydown", onKey, true); };
  }, [close]);
  const choose = (item: RowMenuItem) => { if (!sheetArmed(released.current, gestureNow())) return; if (item.children) setExpanded(k => k === item.key ? null : item.key); else pick(item); };
  return <Modal title={menu.s.title} open onOpenChange={o => { if (!o) close(); }}>
    <Modal.Content contentContainerStyle={{ paddingVertical: 8, paddingHorizontal: 0, gap: 0 }}>
      {confirm ? <View style={{ paddingHorizontal: 16 }}><ConfirmBody theme={theme} item={confirm} touch onCancel={() => setConfirm(null)} onConfirm={() => choose(confirm)} /></View>
        : <View role="menu" aria-label={tr("needsYou.rowMenu.actionsFor", { title: menu.s.title })}>
          {/* Which row this is, the way the list says it, so a long-press on the wrong row shows before a pick. */}
          {!!state && <Text numberOfLines={2} style={[t.meta, { paddingHorizontal: 16, paddingBottom: 8 }]}>{state}</Text>}
          {menu.sections.map((sec, si) => <View key={sec.key} style={si || state ? { marginTop: si ? 6 : 0, paddingTop: 6, borderTopWidth: 1, borderTopColor: c.border } : undefined}>
            {sec.items.map(item => <View key={item.key}>
              <MenuRow item={item} theme={theme} touch open={expanded === item.key} onPress={() => choose(item)} />
              {/* Later's times as one row of chips: one row of height instead of four, Home's density. */}
              {expanded === item.key && item.children && <View role="group" aria-label={item.label} style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingLeft: 46, paddingRight: 16, paddingBottom: 10 }}>
                {item.children.map(ch => <Button key={ch.key} theme={theme} compact kind={ch.current ? "primary" : "secondary"} title={ch.arg === "hour" ? tr("laterChoices.hourShort") : ch.label} accessibilityLabel={`${item.label}: ${ch.label}${ch.current ? tr("needsYou.rowMenu.current") : ""}`} onPress={() => choose(ch)} />)}
              </View>}
            </View>)}
          </View>)}
        </View>}
    </Modal.Content>
  </Modal>;
}

function MenuRow({ item, theme, touch, child, slot, opener, open = false, active = false, keys = false, nodeRef, onPress }: {
  item: RowMenuItem; theme: Theme; touch: boolean; /** A choice under its open item. */ child?: "inline"; slot?: boolean; /** The submenu's props for an item with children. */ opener?: object; open?: boolean; /** Its submenu is open beside it. */ active?: boolean; /** The keyboard drives the menu: a focused item draws its ring. */ keys?: boolean; nodeRef?: (n: DomNode | null) => void; onPress: () => void;
}) {
  const checkGlyph = "Check";
  const c = theme.colors;
  // On touch Later opens in place (a disclosure), so it says expanded/collapsed; beside the menu it has a submenu (`opener`).
  return <Pressable ref={nodeRef as never} accessibilityRole="menuitem" aria-expanded={item.children ? open : undefined}
    accessibilityState={item.children ? { expanded: open } : undefined} accessibilityLabel={item.hint ? `${item.label}: ${item.hint}` : item.label} {...opener}
    onPress={onPress}
    style={state => ({ ...menuItemRow(touch), minHeight: touch ? 48 : 32, paddingVertical: item.hint ? (touch ? 6 : 4) : 0,
      paddingLeft: (touch ? 16 : 10) + (child === "inline" ? (touch ? 30 : 23) : 0), paddingRight: touch ? 16 : 10,
      marginHorizontal: touch ? 0 : 4, borderRadius: touch ? 0 : 5,
      // Touch has no hover: a fill without a finger on it reads as selected.
      backgroundColor: state.pressed ? c.surface2 : active || !touch && ((state as { hovered?: boolean }).hovered || (state as { focused?: boolean }).focused) ? withAlpha(c.foreground, 0.07) : "transparent",
      // The keyboard's focus ring: a 2px ring at 3:1 or better, only while keys drive the menu.
      ...(keys && (state as { focused?: boolean }).focused ? { boxShadow: `inset 0 0 0 2px ${withAlpha(c.foreground, 0.55)}` } as object : {}),
      ...(web ? { outlineStyle: "none" } as object : {}) })}>
    <MenuItemContent theme={theme} touch={touch} glyph={child ? (item.current ? checkGlyph : null) : item.icon} quietGlyph label={item.label} hint={item.hint} hintLines={2} slot={slot}
      trailing={item.children && <Icon name={open ? "ChevronDown" : "ChevronRight"} size={touch ? 16 : 13} color={c.foregroundMuted} />} />
  </Pressable>;
}

function ConfirmBody({ theme, item, touch = false, onCancel, onConfirm, cancelRef }: { theme: Theme; item: RowMenuItem; touch?: boolean; onCancel: () => void; onConfirm: () => void; /** The body's node: the confirm step finds its two buttons in it (Cancel first). */ cancelRef?: { current: DomNode | null } }) {
  const tr = useText();
  return <View ref={cancelRef as never} style={{ gap: touch ? 14 : 10, paddingHorizontal: touch ? 0 : 12, paddingVertical: touch ? 8 : 8 }}>
    <ConfirmText theme={theme} item={item} touch={touch} />
    <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
      <Button theme={theme} compact={touch} kind="ghost" title={tr("needsYou.rowMenu.cancel")} onPress={onCancel} />
      <Button theme={theme} compact={touch} kind="danger" title={item.label.replace(/…$/, "")} onPress={onConfirm} />
    </View>
  </View>;
}

/**
 * The confirm's words. One line reads as it always has; several (Archive's) set the question as the step's title, then
 * one consequence a line, the line about losing work in the danger colour (so it never hides among routine lines) and
 * the closing reassurance muted.
 */
function ConfirmText({ theme, item, touch }: { theme: Theme; item: RowMenuItem; touch: boolean }) {
  const c = theme.colors;
  const size = { fontSize: touch ? 15 : 13, lineHeight: touch ? 21 : 18 };
  const [question, ...rest] = (item.confirm ?? "").split("\n");
  if (!rest.length) return <Text style={{ color: c.foreground, ...size }}>{question}</Text>;
  return <View style={{ gap: touch ? 6 : 4 }}>
    <Text accessibilityRole="header" style={{ color: c.foreground, ...size, fontWeight: "600", marginBottom: touch ? 4 : 2 }}>{question}</Text>
    {rest.map((line, i) => <Text key={line} style={{ color: line === item.confirmLoss ? readable(c.statusDanger, c) : i === rest.length - 1 ? c.foregroundMuted : c.foreground, ...size,
      ...(line === item.confirmLoss ? { fontWeight: "600" } : {}) }}>{line}</Text>)}
  </View>;
}

