import { textNow } from "./i18n";
import { useEffect, useRef } from "react";
import type { ToastApi } from "@getpaseo/plugin/client/ui";
import { errorText, isMoot, isStale, sentence } from "../shared/errors";

/**
 * Follow-up's one toast system, the part without React Native: the store, `runAction` and the question openers.
 * ToastHost (client/toasts.tsx) draws it. Paseo's toast API shows one message at a time with no buttons and no toast
 * that stays, so an error with Retry and Open can't go through it; with no ToastHost mounted, runAction falls back to
 * the host toast, so nothing is lost silently.
 */

export type ToastTone = "success" | "info" | "warning" | "error";
export type ToastAction = { kind?: "undo" | "open" | "report"; label: string; onPress: () => void };
export type ToastItem = { id: number; tone: ToastTone; message: string; actions: ToastAction[]; sticky: boolean;
  /** Not dropped to make room while it lasts (an Undo window whose work waits on it). */
  keep?: boolean;
  /** Not drawn: the surface that started it shows its message and Undo itself (a held chip row on a phone). */
  hidden?: boolean;
  /** Raised from a card in Paseo's chat: on desktop it sits above the composer, over the chat column, never on the pane's chrome. */
  near?: boolean };
/** How long a toast lasts, whether it is kept, and what runs when it times out (not when it's dismissed or acted on). */
export const REPORT_THIS = "Report this";
let reportError: ((message: string, at: number) => void) | null = null;
/** Set once by the client: what an error toast's Report this does (open the Report sheet with the error). */
export function setReportError(open: ((message: string, at: number) => void) | null): void { reportError = open; }
export type ToastOptions = { durationMs?: number; keep?: boolean; hidden?: boolean; near?: boolean; onExpire?: () => void };

const MAX = 3;
const DURATION_MS = 4_000;
let items: ToastItem[] = [];
let shown: ToastItem[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
export const hosts: number[] = [];
export const emit = () => {
  const next = items.filter(x => !x.hidden);
  if (next.length !== shown.length || next.some((x, i) => x !== shown[i])) shown = next;
  for (const l of listeners) l();
};
export const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

type Timer = { handle: ReturnType<typeof setTimeout> | null; left: number; since: number; onExpire?: () => void };
const timers = new Map<number, Timer>();
function arm(id: number, t: Timer) {
  t.since = Date.now();
  t.handle = setTimeout(() => { timers.delete(id); const live = items.some(x => x.id === id); dismissToast(id); if (live) t.onExpire?.(); }, t.left);
}

/**
 * Shows a toast. Errors stay until dismissed; the rest go after ~4 s (or `durationMs`). At most three: the oldest
 * toast that is neither an error nor kept goes first. A dropped toast never runs its `onExpire`.
 */
export function pushToast(tone: ToastTone, message: string, actions: ToastAction[] = [], options: ToastOptions = {}): number {
  const id = nextId++;
  // Every Follow-up error can be reported from where it happened (docs/report-issue.md): Report this opens the sheet with it.
  if (tone === "error" && reportError && !actions.some(a => (a.kind === "report" || a.label === REPORT_THIS))) { const at = Date.now(); actions = [...actions, { kind: "report", label: textNow()("app.toastStore.reportThis"), onPress: () => { dismissToast(id); reportError!(message, at); } }]; }
  const sticky = tone === "error";
  items = [...items, { id, tone, message, actions, sticky, ...(options.keep ? { keep: true } : {}), ...(options.hidden ? { hidden: true } : {}), ...(options.near ? { near: true } : {}) }];
  // A hidden toast takes no room on screen, so it never pushes a drawn one out.
  while (items.filter(t => !t.hidden).length > MAX) {
    const drop = items.findIndex(t => !t.sticky && !t.keep && !t.hidden);
    if (drop < 0) break;
    dismissToast(items[drop].id);
  }
  emit();
  if (!sticky) { const t: Timer = { handle: null, left: options.durationMs ?? DURATION_MS, since: 0, onExpire: options.onExpire }; timers.set(id, t); arm(id, t); }
  return id;
}

/**
 * Changes a toast in place (a dispatch's "Starting…" becoming "Started"): its tone, words and buttons, and a fresh
 * timer from `options`. False when it is gone (dismissed or dropped), so the caller can say it anew.
 */
export function updateToast(id: number, tone: ToastTone, message: string, actions: ToastAction[] = [], options: ToastOptions = {}): boolean {
  const at = items.findIndex(x => x.id === id);
  if (at < 0) return false;
  const old = timers.get(id); if (old?.handle) clearTimeout(old.handle); timers.delete(id);
  const sticky = tone === "error";
  items = items.map(x => x.id === id ? { id, tone, message, actions, sticky, ...(options.keep ? { keep: true } : {}), ...(x.hidden ? { hidden: true } : {}), ...(x.near || options.near ? { near: true } : {}) } : x);
  emit();
  if (!sticky) { const t: Timer = { handle: null, left: options.durationMs ?? DURATION_MS, since: 0, onExpire: options.onExpire }; timers.set(id, t); arm(id, t); }
  return true;
}

/** While the pointer rests on a toast or focus is in it, its time stops: an Undo you're reaching for never runs out. */
export function holdToast(id: number, held: boolean) {
  const t = timers.get(id); if (!t) return;
  if (held && t.handle) { clearTimeout(t.handle); t.handle = null; t.left = Math.max(800, t.left - (Date.now() - t.since)); }
  else if (!held && !t.handle) arm(id, t);
}

export function dismissToast(id: number) {
  const t = timers.get(id); if (t?.handle) clearTimeout(t.handle); timers.delete(id);
  if (!items.some(x => x.id === id)) return;
  items = items.filter(x => x.id !== id); emit();
}

/** True while a ToastHost is mounted somewhere in Follow-up. */
export const hasToastHost = () => hosts.length > 0;

/**
 * An error from a store. With several hosts each host's copy of Follow-up has its own toasts and one copy draws the
 * page, so a store of another copy hands its message to the copy whose ToastHost is mounted.
 */
type Page = { __followUpTell?: Set<(message: string) => void> };
export function tellError(message: string): void {
  const drawn = [...(globalThis as Page).__followUpTell ?? []].at(-1);
  if (hasToastHost() || !drawn) pushToast("error", message); else drawn(message);
}
/** A mounted ToastHost draws what any copy tells; returns the undo. Several can be mounted: the ones left still hear. */
export function drawsTold(): () => void {
  const page = globalThis as Page, tell = (message: string) => { pushToast("error", message); };
  const hears = page.__followUpTell ??= new Set(); hears.add(tell);
  return () => { hears.delete(tell); };
}

/** Test seam: the store's current toasts. */
export const toastsNow = () => items;
/** The toasts ToastHost draws: every one but those a surface shows itself (`hidden`). Stable between changes. */
export const shownToasts = () => shown;

type Done = { tone?: ToastTone; message: string } | string | null;
export type ActionSpec<T> = {
  /** What runs ("Later", "Send repairs"): the failure toast's default subject. */
  label: string;
  run: () => Promise<T>;
  /** The success toast, or null for none (a card or Undo bar that already says it). Throwing here counts as a failure. */
  success: Done | ((result: T) => Done);
  /** The failure toast's text, e.g. "Answer to Q24 not sent"; the reason follows it. Defaults to "<label> didn't work". */
  failure?: string | ((error: unknown) => string);
  /** The error toast's Open: brings the card back with what the developer entered. */
  open?: () => void;
  /** Called after a failure so the developer can try again where they were (reopen the menu or card). */
  reopen?: () => void;
  /** The host toast, from `useToast()` where the action started; otherwise the one a surface bound (bindToast). */
  toast?: ToastApi;
  /**
   * The id (nativeID) of the line that says this failure with its own Retry ("Not sent · <reason> · Retry"). When that
   * line is on screen once the card has redrawn, the toast would only repeat it and cover what is under it, so it is
   * skipped; when it is scrolled away, folded or on another screen, the toast says it.
   */
  shownBy?: string;
  /** Runs after a failure, before the toast: keep the input, mark the card. */
  onError?: (error: unknown) => void;
  onSuccess?: (result: T) => void;
  /**
   * a-click-draws-in-its-frame (invariant 1143): what the click changes, drawn synchronously on the click before the
   * request (client/pending-patches.ts patchNow); confirmed on success, dropped on a failure (Retry draws it again).
   */
  optimistic?: () => { confirm(): void; drop(): void };
  /**
   * The server refused because the thing was already answered, replaced or withdrawn elsewhere (isMoot): not a failure,
   * so no error toast and no Retry. The surface refreshes and shows the resolved state with the recorded answer.
   */
  reconcile?: (error: unknown) => void;
  /**
   * a-failed-send-reconciles-with-the-server: the failure is over once this says so (the server's copy has the answer, or
   * it was answered or withdrawn elsewhere). Checked before the failure toast shows, which it then skips, and on every
   * change after, which takes a showing toast away: a "not sent" never stays up over an answer that was recorded.
   */
  settled?: { subscribe: (listener: () => void) => () => void; done: () => boolean };
  /**
   * runUndoable only: the surface that started it says what is about to go, with its own Undo (a held chip row, on
   * every surface), so no toast is drawn over the list. The window still runs, and Ctrl+Z still finds it.
   */
  inPlace?: boolean;
};

let boundToast: ToastApi | null = null;
/** The host toast for callers that can't pass one (the row menu), bound once by a mounted surface. */
export function bindToast(api: ToastApi | null): void { boundToast = api; }
const inflight = new Set<string>();

/**
 * A quick action: the caller closes its dialog, menu or card first, then this runs the work in the background and
 * reports the outcome as a toast. Failure keeps a Retry (the same action again) and, when given, an Open that brings
 * the card back with what the developer entered. Without a mounted ToastHost the host toast says it instead.
 * With a `key`, a second identical action while one runs is dropped. Resolves true on success.
 */
/** A neutral one-line note (no actions): through the ToastHost when one is mounted, else the host toast. */
export function notice(message: string, toast?: ToastApi): void {
  if (hasToastHost()) pushToast("info", message);
  else (toast ?? boundToast)?.show(message);
}

/** Whether an element with this id is drawn inside the viewport, read a moment later so the card has redrawn. Web only. */
type Rect = { width: number; height: number; top: number; left: number; bottom: number; right: number };
type Dom = { document?: { querySelectorAll(q: string): ArrayLike<{ getBoundingClientRect(): Rect }> }; innerWidth?: number; innerHeight?: number };
function onScreen(id: string): Promise<boolean> {
  const g = globalThis as Dom;
  if (!g.document || !g.innerHeight || !g.innerWidth) return Promise.resolve(false);
  return new Promise(resolve => setTimeout(() => {
    const seen = Array.from(g.document!.querySelectorAll(`[id="${id.replace(/"/g, "")}"]`)).some(el => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < g.innerHeight! && r.left < g.innerWidth!;
    });
    resolve(seen);
  }, 150));
}

export async function runAction<T>(opts: ActionSpec<T>, key?: string): Promise<boolean> {
  if (key !== undefined) { if (inflight.has(key)) return false; inflight.add(key); }
  const toast = opts.toast ?? boundToast ?? undefined;
  const drawn = opts.optimistic?.();
  try {
    const result = await opts.run();
    drawn?.confirm();
    const raw = typeof opts.success === "function" ? opts.success(result) : opts.success;
    opts.onSuccess?.(result);
    const done = typeof raw === "string" ? { message: raw } : raw;
    if (done) {
      if (hasToastHost()) pushToast(done.tone ?? "success", done.message);
      else toast?.show(done.message, { variant: done.tone ?? "success" });
    }
    return true;
  } catch (error) {
    drawn?.drop();
    if (opts.reconcile && isMoot(error)) { opts.reconcile(error); return false; }
    opts.onError?.(error);
    const failure = typeof opts.failure === "function" ? opts.failure(error) : opts.failure ?? textNow()("app.toastStore.didnTWork", { action: opts.label });
    const reason = errorText(error);
    if (opts.shownBy && await onScreen(opts.shownBy)) { opts.reopen?.(); return false; }
    if (opts.settled?.done()) return false;
    if (hasToastHost()) {
      const actions: ToastAction[] = isStale(error) ? [] : [{ label: textNow()("app.toastStore.retry"), onPress: () => void runAction(opts, key) }];
      if (opts.open) actions.push({ kind: "open", label: textNow()("app.toastStore.open"), onPress: opts.open });
      // With Open, the toast is one line, as narrow as Paseo's own: the reason lives on the surface Open returns to.
      const id = pushToast("error", opts.open ? failure : `${sentence(failure)} ${sentence(reason)}`, actions);
      if (opts.settled) clearWhenSettled(id, opts.settled);
    } else toast?.error(`${sentence(failure)} ${opts.open ? textNow()("app.toastStore.retryFromNeedsYou") : sentence(reason)}`);
    opts.reopen?.();
    return false;
  } finally { if (key !== undefined) inflight.delete(key); }
}

/** Takes the failure toast away once its failure is over (ActionSpec.settled); stops watching once the toast is gone. */
function clearWhenSettled(id: number, settled: NonNullable<ActionSpec<unknown>["settled"]>) {
  let off: (() => void) | null = null;
  const check = () => {
    if (!items.some(x => x.id === id)) { off?.(); off = null; return; }
    if (settled.done()) { off?.(); off = null; dismissToast(id); }
  };
  off = settled.subscribe(check);
  check();
}

/**
 * A quick action whose message can't be taken back once sent (Done on an Action brief): the toast says `message` with
 * Undo, and the work starts only when the toast's window ends. Undo inside the window cancels it and nothing is sent;
 * a reload inside it also sends nothing, which is the safe side. With no ToastHost there is no Undo to show, so the
 * work runs at once and the host toast confirms with `success`.
 */
export function runUndoable<T>(message: string, opts: ActionSpec<T>, onUndo: () => void, key?: string, onEnd?: () => void): number | null {
  if (!hasToastHost()) { void runAction(opts, key); return null; }
  // Nothing has happened yet, so the tone is neutral, not success. The window matches sign-off's Undo (6 s), is
  // never pushed out by newer toasts, and holds while the pointer or focus is on it. The send runs only when it
  // times out: Undo (or dismissing it) cancels. After the send, the collapsed card is the confirmation; a failure
  // still reports with Retry.
  return pushToast("info", message, [{ kind: "undo", label: textNow()("app.toastStore.undo"), onPress: () => { onEnd?.(); onUndo(); } }], { durationMs: UNDO_WINDOW_MS, keep: true, hidden: !!opts.inPlace,
    onExpire: () => { void runAction({ ...opts, success: null }, key).finally(() => onEnd?.()); } });
}

export type KeyLike = { key: string; code?: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; target: unknown };
/**
 * Ctrl+Z (Cmd+Z on a Mac) while an Undo toast shows: the newest one's Undo, as if pressed. Only then, and never while
 * typing (a text field keeps its own undo) or with Shift (redo). True when it acted, so the caller stops the key.
 */
export function undoShortcut(e: KeyLike, mac: boolean): boolean {
  // A Latin layout's own letter decides (AZERTY, QWERTZ, Dvorak); a non-Latin one (Hebrew ז, Cyrillic я) reports the
  // physical key instead, so KeyZ stands in only there.
  const letter = e.key.toLowerCase();
  const z = /^[a-z]$/.test(letter) ? letter === "z" : e.code === "KeyZ";
  if (!z || e.shiftKey || e.altKey || (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey)) return false;
  const t = e.target as { tagName?: string; isContentEditable?: boolean } | null;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/i.test(t.tagName ?? ""))) return false;
  const toast = [...items].reverse().find(x => x.actions.some(a => (a.kind === "undo" || a.label === "Undo")));
  if (!toast) return false;
  const undo = toast.actions.find(a => (a.kind === "undo" || a.label === "Undo"))!;
  dismissToast(toast.id); undo.onPress();
  return true;
}
/** The same 6 s as a sign-off's Undo. */
export const UNDO_WINDOW_MS = 6_000;

// ---------- Open: a toast's way back to the question it is about ----------

const openers = new Map<string, ((questionId: string) => void)[]>();

/** Registers a surface that can show a workspace's question dialog (Home's detail pane, the panel). */
export function useQuestionOpener(workspaceId: string | undefined, open: (questionId: string) => void) {
  const latest = useRef(open); latest.current = open;
  useEffect(() => {
    if (!workspaceId) return;
    const fn = (id: string) => latest.current(id);
    openers.set(workspaceId, [...openers.get(workspaceId) ?? [], fn]);
    return () => { const left = (openers.get(workspaceId) ?? []).filter(f => f !== fn); if (left.length) openers.set(workspaceId, left); else openers.delete(workspaceId); };
  }, [workspaceId]);
}

/** Opens the question in the most recently mounted surface for its workspace. False when none is mounted. */
export function openQuestion(workspaceId: string, questionId: string): boolean {
  const list = openers.get(workspaceId);
  if (!list?.length) return false;
  list[list.length - 1](questionId);
  return true;
}
