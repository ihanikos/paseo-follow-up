import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Platform, type ViewStyle } from "react-native";
import { FloatingSurface } from "./floating-surface";
import type { FloatBox } from "../shared/floating";
import { moveFocus } from "../shared/row-menu";
import { submenuPointer, besideSide, typeAhead } from "../shared/submenu";

/** The slice of the DOM this file touches (the plugin compiles without the DOM lib). */
type El = { contains(o: unknown): boolean; closest(q: string): El | null; getAttribute(n: string): string | null; querySelectorAll(q: string): ArrayLike<El>; getBoundingClientRect(): FloatBox; focus(o?: object): void; click(): void; textContent: string | null };
type Ev = { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; pointerType?: string; clientX: number; clientY: number; movementX: number; movementY: number; target: El | null; preventDefault(): void; stopImmediatePropagation(): void };
type Win = { document: El & { activeElement: El | null }; innerWidth: number; innerHeight: number; addEventListener(t: string, f: (e: Ev) => void, capture: boolean): void; removeEventListener(t: string, f: (e: Ev) => void, capture: boolean): void };
const win = globalThis as unknown as Win;
type Open = { key: string; side: "right" | "left" | null; row?: FloatBox };
const TYPE_MS = 600;
/** Listens on the window, capturing: before the menu's own keys. Returns the release. */
const listen = (on: Record<string, (e: Ev) => void>) => {
  for (const k in on) win.addEventListener(k, on[k]!, true);
  return () => { for (const k in on) win.removeEventListener(k, on[k]!, true); };
};

/**
 * The one submenu of Follow-up's menus (`submenus-open-beside-their-item`): the choices of an item with children open
 * beside the menu on hover, click, Right or Enter. Paseo's plugin API offers no menu, so this follows its app's own.
 * It also walks the menu itself with the same keys, and the item under the mouse takes the focus, so the keys go on from it.
 * An item takes `item(key)` as props and `show(key)` as its press; the menu draws `flyout(...)` in its FloatingSurface.
 * With no room on either side, and on touch (`on` false), `inline` names the item instead and the menu opens it in place.
 */
export function useSubmenu({ on, width, keyboard = false }: { /** The menu is open, with a mouse and a keyboard. */ on: boolean; width: number; /** The menu was opened by a key. */ keyboard?: boolean }) {
  const live = on && Platform.OS === "web";
  const [open, setOpen] = useState<Open | null>(null);
  /** The keys drive the menu: the focused item draws its ring (the mouse keeps the quiet fill). */
  const [keys, setKeys] = useState(keyboard);
  const root = useRef<El | null>(null), fly = useRef<El | null>(null);
  const trigger = (key: string) => Array.from(win.document.querySelectorAll("[data-submenu]")).find(n => n.getAttribute("data-submenu") === key);
  /** Closes it; focus that was in it goes back to its item, and with `back` always. */
  const close = (back = false) => {
    const o = ref.current.open;
    if (live && o && (back || fly.current?.contains(win.document.activeElement))) trigger(o.key)?.focus();
    setOpen(null);
  };
  const show = (key: string, focus = false, hover = false) => {
    const at = live ? trigger(key) : null, menu = at?.closest('[role="menu"]')?.getBoundingClientRect(), r = at?.getBoundingClientRect();
    const row = menu && r && { x: menu.x, y: r.y, width: menu.width, height: r.height };
    const side = row ? besideSide(row, width, { x: 0, y: 0, width: win.innerWidth, height: win.innerHeight }) : null;
    if (hover && !side) return;
    ref.current.focus = focus;
    setOpen({ key, side, row });
  };
  const ref = useRef({ open, close, show, keys, focus: false, typed: "", typedAt: 0 });
  Object.assign(ref.current, { open, close, show, keys });

  useLayoutEffect(() => {
    if (!open || !live) return;
    // Its first choice: in the submenu, or right after the item it opened under.
    const timer = ref.current.focus ? setTimeout(() => { const list = menuItems(open.side ? fly.current : root.current); list[open.side ? 0 : list.findIndex(n => n === trigger(open.key)) + 1]?.focus(); }, 0) : undefined;
    if (!open.side) return () => clearTimeout(timer);
    // Its place is the item's when it opened: the window resizing or the menu scrolling under it closes it.
    const moved = (e: Ev) => { if (!e.target?.contains || e.target.contains(trigger(open.key))) ref.current.close(); };
    const off = listen({ resize: moved, scroll: moved });
    return () => { clearTimeout(timer); off(); };
  }, [open]);

  useEffect(() => {
    if (!live) { setOpen(null); return; }
    const flying = () => { const o = ref.current.open; return o?.side ? o.key : null; };
    const pointer = submenuPointer({
      open: flying, box: () => fly.current?.getBoundingClientRect() ?? null,
      set: key => { if (key === null) ref.current.close(); else ref.current.show(key, false, true); },
      later: (f, ms) => { const t = setTimeout(f, ms); return () => clearTimeout(t); },
    });
    const onMove = (e: Ev) => {
      // A finger's tap also moves the pointer; it is never a hover.
      if (e.pointerType === "touch" || !e.target?.closest) return;
      // The browser repeats a resting mouse's place when what is under it changes: not a move.
      if (!e.movementX && !e.movementY) return;
      const inside = !!flying() && !!fly.current?.contains(e.target);
      const under = e.target.closest('[role="menuitem"]');
      // What the keys opened stays while the mouse is over no item: a bumped mouse changes nothing.
      if (!under && ref.current.keys) return;
      if (under && under !== win.document.activeElement && (inside || root.current?.contains(under))) { setKeys(false); under.focus({ preventScroll: true }); }
      pointer.move({ x: e.clientX, y: e.clientY }, inside ? null : e.target.closest("[data-submenu]")?.getAttribute("data-submenu") ?? null, inside);
    };
    // On the window, so it answers before the menu's own keys: Esc and Left close only the submenu.
    const onKey = (e: Ev) => {
      const s = ref.current, now = win.document.activeElement;
      const take = () => { setKeys(true); e.preventDefault(); e.stopImmediatePropagation(); pointer.stop(); };
      if (s.open && (e.key === "ArrowLeft" || flying() && e.key === "Escape")) { take(); s.close(true); return; }
      const inside = !!flying() && !!fly.current?.contains(now);
      const list = menuItems(inside ? fly.current : root.current);
      if (!list.length || e.ctrlKey || e.metaKey || e.altKey) return;
      const at = list.findIndex(n => n === now), key = list[at]?.getAttribute("data-submenu");
      if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) { take(); if (flying() && !inside) s.close(); list[moveFocus(at, list.length, e.key)]?.focus(); }
      else if (key && ["ArrowRight", "Enter", " "].includes(e.key)) { take(); s.show(key, true); }
      else if (at >= 0 && (e.key === "Enter" || e.key === " ")) { take(); list[at]!.click(); }
      else if (e.key.length === 1 && e.key !== " ") {
        take();
        const t = performance.now(), letter = e.key.toLowerCase();
        s.typed = t - s.typedAt < TYPE_MS && s.typed !== letter ? s.typed + letter : letter; s.typedAt = t;
        list[typeAhead(list.map(n => n.textContent ?? ""), s.typed, at)]?.focus();
      }
    };
    const off = listen({ pointermove: onMove, keydown: onKey });
    return () => { pointer.stop(); off(); };
  }, [live]);

  const beside = open?.side ? open.key : null;
  return {
    /** The item whose submenu is open beside the menu, and the one opened in place. */
    beside, inline: open && !open.side ? open.key : null,
    show, close, keys,
    /** The menu's own content (FloatingSurface's `contentRef`): its keys then walk like the submenu's. */
    root,
    item: (key: string): object => ({ dataSet: { submenu: key }, ...(on ? { "aria-haspopup": "menu", "aria-expanded": open?.key === key } : {}) }),
    flyout: (label: string, style: ViewStyle, children: ReactNode) => open?.side && <FloatingSurface key={open.key} modal={false} anchor={open.row} side={open.side} width={width} role="menu" label={label} dismissOnEscape={false} contentRef={fly} style={style}>{children}</FloatingSurface>,
  };
}
const menuItems = (menu: El | null) => Array.from(menu?.querySelectorAll('[role="menuitem"]:not([aria-disabled="true"])') ?? []);
