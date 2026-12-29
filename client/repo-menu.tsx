import { useEffect, useRef, useState } from "react";
import { Platform, View } from "react-native";
import { moveFocus } from "../shared/row-menu";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text } from "./text";
import { FloatingSurface } from "./floating-surface";
import { MenuItemContent, menuItemRow } from "./menu-item";
import { focusRing, text, type Theme, hovered, focused } from "./kit";
import { PickSearch, usePickList, type PickRow } from "./pick-list";

type Focusable = { focus?(): void } | null;
type KeyEvent = { key: string; shiftKey?: boolean; preventDefault(): void; stopPropagation(): void };
const doc = () => (globalThis as { document?: { activeElement?: unknown; addEventListener(t: string, f: (e: KeyEvent) => void, c?: boolean): void; removeEventListener(t: string, f: (e: KeyEvent) => void, c?: boolean): void } }).document;

/** One choice: the repository, and a quiet word after it ("paused"). */
export type RepoChoice = { value: string; note?: string };

/**
 * The Pull requests page's repository picker, for the list's filter and the Stats view (invariant 421,
 * `a-chevron-opens-its-list`): a button showing the current repository with a chevron that opens a menu of every
 * choice, the current one checked. Opening it picks nothing; a pick sets the value and closes the menu, and Escape or a
 * click outside closes it unchanged. `all` names the "every repository" choice (null) where there is one.
 */
export function RepoMenu({ theme, compact, value, all, choices, onPick, icon = "Folder" }: {
  theme: Theme; compact: boolean; value: string | null; all?: string; choices: readonly RepoChoice[];
  onPick: (value: string | null) => void; icon?: string;
}) {
  const c = theme.colors; const t = text(c, compact);
  const [open, setOpen] = useState(false);
  const shown = value ?? all ?? "";
  const note = choices.find(x => x.value === value)?.note;
  const button = useRef<Focusable>(null);
  const nodes = useRef<Focusable[]>([]);
  const rows: (PickRow<string | null> & { note?: string })[] = [
    ...(all !== undefined ? [{ key: null, label: all, pinned: true, on: value === null }] : []),
    ...choices.map(x => ({ key: x.value, label: x.value, note: x.note, on: x.value === value })),
  ];
  const close = (refocus = true) => { setOpen(false); if (refocus) setTimeout(() => button.current?.focus?.(), 0); };
  const pick = (v: string | null) => { close(); if (v !== value) onPick(v); };
  const list = usePickList(rows, { onPick: pick, onClose: () => close() });
  const shownRows = list.shown;
  // Each open starts clean: no query, the current choice highlighted.
  useEffect(() => { if (open) list.setQuery(""); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  // The keyboard, as the row menu's (invariant 421). A short list: the current choice takes focus on open, the arrows,
  // Home and End move, Enter or Space picks, Escape closes back to the button and Tab closes. A long one: focus stays in
  // the search field, which moves the highlight and picks (PickSearch); Escape clears the query first. Keys go no
  // further while it's open.
  useEffect(() => {
    if (!open || Platform.OS !== "web") return;
    const d = doc();
    if (!list.searchable) setTimeout(() => nodes.current[Math.max(0, list.active)]?.focus?.(), 0);
    const onKey = (e: KeyEvent) => {
      if (list.searchable) {
        // The field's own onKeyPress takes the list's keys; letters type into it and go no further.
        if (e.key.length === 1) e.stopPropagation();
        return;
      }
      const at = nodes.current.findIndex(n => n && n === d?.activeElement);
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); return; }
      if (e.key === "Tab") { e.preventDefault(); e.stopPropagation(); close(); return; }
      if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) { e.preventDefault(); e.stopPropagation(); nodes.current[moveFocus(at, shownRows.length, e.key)]?.focus?.(); return; }
      if ((e.key === "Enter" || e.key === " ") && at >= 0) { e.preventDefault(); e.stopPropagation(); pick(shownRows[at]!.key); return; }
      if (e.key.length === 1) e.stopPropagation(); // the page's own letter keys stay quiet behind the menu
    };
    d?.addEventListener("keydown", onKey, true);
    return () => d?.removeEventListener("keydown", onKey, true);
  }); // eslint-disable-line react-hooks/exhaustive-deps
  // The highlighted row stays in view as the arrows walk a long list.
  useEffect(() => {
    if (!open || !list.searchable) return;
    (nodes.current[list.active] as { scrollIntoView?(o: object): void } | null)?.scrollIntoView?.({ block: "nearest" });
  }, [open, list.active, list.searchable]); // eslint-disable-line react-hooks/exhaustive-deps
  const item = (r: PickRow<string | null> & { note?: string }, index: number) => {
    const lit = list.searchable && index === list.active;
    return <Pressable key={r.key ?? "all"} ref={(n: unknown) => { nodes.current[index] = n as Focusable; }} accessibilityRole="menuitem" accessibilityState={{ selected: !!r.on }} onPress={() => pick(r.key)}
      onHoverIn={list.searchable ? () => list.setActive(index) : undefined}
      style={state => ({ ...menuItemRow(compact), ...focusRing(focused(state), c), minHeight: compact ? 48 : 34, paddingHorizontal: compact ? 12 : 10, borderRadius: 6, backgroundColor: lit || (!list.searchable && hovered(state)) ? c.surface2 : "transparent" })}>
      <MenuItemContent theme={theme} touch={compact} glyph={r.on ? "Check" : null} label={r.label} trailing={r.note ? <Text style={t.meta}>{r.note}</Text> : undefined} />
    </Pressable>;
  };
  // One repository and no "every repository" choice: nothing to pick, so it's named, not a button.
  if (all === undefined && choices.length <= 1) return <View accessibilityLabel={`Repository: ${shown}${note ? `, ${note}` : ""}`} style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: compact ? 44 : 30, flexShrink: 1, minWidth: 0 }}>
    <Icon name={icon as never} size={13} color={c.foregroundMuted} />
    <Text numberOfLines={1} style={[t.body, { flexShrink: 1 }]}>{shown}</Text>
    {!!note && <Text style={t.meta}>{note}</Text>}
  </View>;
  return <View style={{ position: "relative", alignSelf: "flex-start", flexShrink: 1, minWidth: 0 }}>
    <Pressable ref={(n: unknown) => { button.current = n as Focusable; }} accessibilityRole="button" accessibilityLabel={`Repository: ${shown}${note ? `, ${note}` : ""}`} accessibilityHint="Opens the list of repositories"
      aria-expanded={open} accessibilityState={{ expanded: open }} onPress={() => setOpen(o => !o)}
      style={state => ({ ...focusRing(focused(state), c), flexDirection: "row", alignItems: "center", gap: 6, minHeight: compact ? 44 : 30, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, borderColor: c.border, backgroundColor: open || hovered(state) ? c.surface1 : "transparent" })}>
      <Icon name={icon as never} size={13} color={c.foregroundMuted} />
      <Text numberOfLines={1} style={[t.body, { flexShrink: 1 }]}>{shown}</Text>
      {!!note && <Text style={t.meta}>{note}</Text>}
      <Icon name="ChevronDown" size={12} color={c.foregroundMuted} />
    </Pressable>
    {open && <FloatingSurface role="menu" label="Repository" width={compact ? 300 : 260} onClose={() => close()} dismissOnEscape={false}
      header={list.searchable ? <PickSearch c={c} compact={compact} value={list.query} onChange={list.setQuery} onKey={list.onKey} count={shownRows.filter(r => !r.pinned).length} /> : undefined}
      style={{ padding: 4, maxHeight: 420, borderRadius: 8, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface1, shadowColor: "#000", shadowOpacity: 0.25, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 8 }}>
      {shownRows.map((r, i) => [item(r, i), r.pinned && i < shownRows.length - 1 ? <View key="rule" style={{ height: 1, backgroundColor: c.border, marginVertical: 4 }} /> : null])}
    </FloatingSurface>}
  </View>;
}
