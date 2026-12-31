/**
 * A card's terminal in the browser (a-press-in-the-terminal-keeps-the-keyboard): it has the keyboard from the moment its
 * hidden field gets it until something outside its box does. A held button or a selection only moves the focus onto the
 * box itself, and the next key goes back to the field, so nothing one can see changes meanwhile.
 */
type Key = { key: string; ctrlKey?: boolean; metaKey?: boolean; target: unknown };
type Box = { addEventListener(k: string, f: (e: any) => void): void; removeEventListener(k: string, f: (e: any) => void): void; contains(e: unknown): boolean };
export function holdKeyboard<E extends Key>(box: Box, field: { focus(): void }, o: { on(v: boolean): void; key(e: E): void; selected(): boolean }): () => void {
  let held = false, finger = false;
  const listen: Record<string, (e: any) => void> = {
    focusin: e => { if (!held && e.target === field) o.on(held = true); },
    focusout: e => { if (held && !box.contains(e.relatedTarget)) o.on(held = false); },
    pointerdown: e => { finger = e.pointerType !== "mouse"; },
    // A finger selects by holding, never by this: the phone's keyboard stays up.
    mousedown: e => { if (finger && held) e.preventDefault(); },
    keydown: (e: E) => {
      if (!held) return;
      if (e.target !== field) { if (/^(?:Shift|Control|Alt|Meta)$/.test(e.key) || (e.ctrlKey || e.metaKey) && /^c$/i.test(e.key) && o.selected()) return; field.focus(); }
      o.key(e);
    },
  };
  for (const k in listen) box.addEventListener(k, listen[k]!);
  // Run gives it the keyboard before this listens.
  if ((globalThis as { document?: { activeElement: unknown } }).document?.activeElement === field) o.on(held = true);
  return () => { for (const k in listen) box.removeEventListener(k, listen[k]!); };
}
