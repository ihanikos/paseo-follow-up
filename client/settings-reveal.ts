import type { SettingsCategory } from "../shared/settings-nav";
import { isLight, withAlpha, type Theme } from "./theme";

type Colors = Theme["colors"];
import type { SettingEntry } from "../shared/settings-search.mjs";
import { SETTINGS_INDEX } from "../shared/settings-index.mjs";
import { settingEntry } from "./settings-hints";
import { textNow } from "./i18n";

const OTHER_LABELS = SETTINGS_INDEX.flatMap(e => [e.label, ...(e.also ?? [])]);

/**
 * Picking a Settings search result (client/settings-search.tsx): no React Native here, so tests drive it directly.
 * A pick opens the setting's folds, leaves the setting for the category screen that shows it (`pendingFor`), and
 * switches there; that screen finds the row in the page (`findSettingRow`) and reveals it.
 */
export const ROOT_ID = "follow-up-settings-body";
/** What a pick left for the category screen that shows it: that screen mounts after the switch and reveals it. */
let pending: { entry: SettingEntry; at: number } | null = null;
const PENDING_MS = 10_000;
/** The pick waiting for `category`'s screen, if one is (and fresh). */
export const pendingFor = (category: string | null) => pending && pending.entry.category === category && Date.now() - pending.at <= PENDING_MS ? pending : null;
/** Done with it: revealed, or given up on. Only the pick it was. */
export const clearPending = (p: { entry: SettingEntry; at: number }) => { if (pending === p) pending = null; };
export const isPending = (p: { entry: SettingEntry; at: number }) => pending === p;

/**
 * Open settings at one setting by its index id (`SETTINGS_INDEX`), as a search pick does: its category, unfolded,
 * scrolled to and marked. An id the index doesn't hold opens the category its id starts with.
 */
export function openSettingAt(id: string, open: (category: SettingsCategory) => void, unfold: (id: string) => void) {
  const entry = settingEntry(id, textNow());
  if (entry) pickSetting(entry, open, unfold); else open(id.split(".")[0] as SettingsCategory);
}

/** Open every fold the setting sits in (`unfold`: client/fold.tsx's openFold), remember it for its screen, and switch there. */
export function pickSetting(entry: SettingEntry, open: (category: SettingsCategory) => void, unfold: (id: string) => void) {
  for (const fold of entry.folds) unfold(fold);
  pending = { entry, at: Date.now() };
  open(entry.category as SettingsCategory);
}

export type Node = { textContent: string | null; children: ArrayLike<Node>; parentElement: Node | null; closest?(s: string): Node | null; scrollIntoView?(o: object): void; animate?(k: object[], o: object): unknown; querySelectorAll?(s: string): ArrayLike<Node>; getBoundingClientRect?(): { top: number } };
export type Doc = { querySelector(s: string): Node | null; querySelectorAll?(s: string): ArrayLike<Node>;
  addEventListener?(type: string, f: () => void, o?: object): void; removeEventListener?(type: string, f: () => void, o?: object): void };

/**
 * The element that draws a setting's row inside `root`: the deepest element whose text is exactly the label (or one
 * of its other labels), widened to its row, the nearest ancestor that also holds its hint and control but no other
 * row. A section is never widened: its heading is the row, by its name before " · " (a fold goes on with what is in it). Exported for tests (a fake DOM).
 */
export function findSettingRow(root: Node, entry: Pick<SettingEntry, "label" | "also" | "hint"> & { kind?: string }, others: readonly string[] = OTHER_LABELS): Node | null {
  const labels = new Set([entry.label, ...(entry.also ?? [])].map(s => s.trim()));
  const named = (n: Node) => { const own = (n.textContent ?? "").trim(); return labels.has(entry.kind === "section" ? own.split(" · ")[0]! : own); };
  let found: Node | null = null;
  const visit = (n: Node) => {
    if (found) return;
    const own = (n.textContent ?? "").trim();
    if (named(n) && !Array.from(n.children).some(named)) { found = n; return; }
    if (own.length < Math.min(...[...labels].map(l => l.length))) return;
    for (const c of Array.from(n.children)) visit(c);
  };
  visit(root);
  if (!found) return null;
  // A section is its heading alone (invariant 427): widened, it took its whole card while the card was still loading,
  // and the card filled in past the screen, so the centred block put the heading above the top.
  if (entry.kind === "section") return found;
  // Widen to the row: as long as the parent adds no more than the row's own words (hint, value, a button).
  const room = (entry.hint?.length ?? 0) + 80;
  let row: Node = found;
  const base = (found as Node).textContent?.length ?? 0;
  // A row never holds another setting's label; the card around it does.
  const foreign = others.filter(l => l.length >= 6 && !labels.has(l) && !(entry.hint ?? "").includes(l));
  const holdsAnother = (n: Node) => { const text = n.textContent ?? ""; return foreign.some(l => text.includes(l)); };
  while (row.parentElement && row.parentElement !== root && (row.parentElement.textContent?.length ?? 0) <= base + room && !holdsAnother(row.parentElement)) row = row.parentElement;
  return row;
}


/** Web: scroll the setting's row to the middle of the screen and mark it for a moment. True once it did. */
export function revealSetting(entry: SettingEntry, doc: Doc | undefined, colors: Colors, orSection = false): boolean {
  return !!revealRow(entry, doc, colors, orSection);
}

/** revealSetting's work, returning the row it revealed and the settings root it sits in (for `holdReveal`). */
function revealRow(entry: SettingEntry, doc: Doc | undefined, colors: Colors, orSection: boolean): { row: Node; root: Node } | null {
  // Only a root on screen: Paseo can keep the previous category's screen mounted, hidden, with its own copy.
  const roots = Array.from(doc?.querySelectorAll?.(`[data-testid="${ROOT_ID}"]`) ?? []).filter(r => (r as { offsetParent?: unknown }).offsetParent != null);
  let row: ReturnType<typeof findSettingRow> = null; let at: Node | null = null;
  for (const root of roots) { row = findSettingRow(root, entry); if (row) { at = root; break; } }
  // Last try: the row never showed (a card still loading, a row inside a folded list), so its section instead.
  if (!row && orSection && entry.section) for (const root of roots) { row = findSettingRow(root, { label: entry.section, hint: null, kind: "section" }); if (row) { at = root; break; } }
  if (!row || !at) return null;
  row.scrollIntoView?.({ block: "center", behavior: "smooth" });
  const mark = withAlpha(colors.accent, isLight(colors) ? 0.16 : 0.26);
  row.animate?.([
    { backgroundColor: mark, boxShadow: `inset 0 0 0 2px ${withAlpha(colors.accent, 0.7)}`, borderRadius: "8px" },
    { backgroundColor: mark, boxShadow: `inset 0 0 0 2px ${withAlpha(colors.accent, 0.7)}`, borderRadius: "8px", offset: 0.65 },
    { backgroundColor: "transparent", boxShadow: "inset 0 0 0 2px transparent", borderRadius: "8px" },
  ], { duration: 2800, easing: "ease-out" });
  return { row, root: at };
}

/** How long a revealed row stays pinned, and how far it may drift (px) before it is centred again. */
export const HOLD_MS = 10_000;
const DRIFT_PX = 4;
/** What the developer does that ends the pin: their own scroll, touch, click or key always wins. */
const OWN_INPUT = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
type Clock = { schedule(fn: () => void, ms: number): unknown; cancel(t: unknown): void };
const realClock: Clock = { schedule: (fn, ms) => setTimeout(fn, ms), cancel: t => clearTimeout(t as ReturnType<typeof setTimeout>) };

/**
 * Keep a revealed row on screen while the page above it is still drawing (invariant 427, `a-gear-lands-on-its-settings`).
 * A category's cards load on their own (Shipping PRs, Reviewer lists, PR statistics on one Pull requests page): one
 * that fills in above the row after the reveal pushes it out of view. So for HOLD_MS the row's offset inside the
 * settings root is watched every 100 ms; scrolling never changes it, growth above does, and then the row is centred
 * again at once. The developer's own wheel, touch, click or key ends the pin. Returns the stop.
 */
export function holdReveal(row: Node, root: Node, doc: Doc, clock: Clock = realClock): () => void {
  const offset = () => (row.getBoundingClientRect?.().top ?? 0) - (root.getBoundingClientRect?.().top ?? 0);
  let last = offset(), left = HOLD_MS / 100, timer: unknown;
  const opts = { capture: true, passive: true };
  const stop = () => { left = 0; clock.cancel(timer); for (const t of OWN_INPUT) doc.removeEventListener?.(t, stop, opts); };
  for (const t of OWN_INPUT) doc.addEventListener?.(t, stop, opts);
  const tick = () => {
    const now = offset();
    if (Math.abs(now - last) > DRIFT_PX) row.scrollIntoView?.({ block: "center", behavior: "auto" });
    last = now;
    if (--left > 0) timer = clock.schedule(tick, 100); else stop();
  };
  timer = clock.schedule(tick, 100);
  return stop;
}

/**
 * The screen that shows a picked setting reveals it: tries every 100 ms while its rows load (up to 4 s), the section
 * instead on the last try, then forgets the pick and keeps the revealed row pinned (`holdReveal`). Returns the cleanup. No document (native): forgets the pick.
 */
export function revealPending(category: string | null, doc: Doc | undefined, colors: Colors): (() => void) | undefined {
  const p = pendingFor(category);
  if (!p) return;
  if (!doc) { clearPending(p); return; }
  let tries = 0; let timer: ReturnType<typeof setTimeout>; let release: (() => void) | undefined;
  const attempt = () => {
    if (!isPending(p)) return;
    const shown = revealRow(p.entry, doc, colors, tries >= 40);
    if (shown) { clearPending(p); release = holdReveal(shown.row, shown.root, doc); return; }
    if (++tries > 40) { clearPending(p); return; }
    timer = setTimeout(attempt, 100);
  };
  timer = setTimeout(attempt, 60);
  return () => { clearTimeout(timer); release?.(); };
}
