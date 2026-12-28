import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { DraftMark } from "./draft-mark";
import { isOpenDraft, prGlyph } from "../shared/pr-glyph";
import { Platform, View, useWindowDimensions, type StyleProp, type TextStyle } from "react-native";
import { AfterDelay, Skeleton, skeletonColor } from "./motion";
import { Icon, Modal, ScrollView } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { Layer } from "./layer";
import { Text } from "./text";
import { Button, IconButton, text, useNow, type Theme } from "./kit";
import { isLight, raised } from "./theme";
import { featureOnNow, useFeatureOn } from "./features";
import { openLinkQuietly } from "./open-link";
import { PRS_KEY } from "./prs-entry";
import { Facts, PrDetailBody, PrHeadline, toneInk, useDescription, type FactsCtx } from "./pr-detail";
import { PEEK_CLOSED, peekStep, peekWait } from "../shared/peek";
import { linkPressGoes, prLinkOf, previewPlace, type LinkPress, type PrLinkTarget } from "../shared/pr-link";
import { landed, linkedRow, mergeState, type PrInboxView } from "../shared/pr-inbox";
import { subjectOfInbox, type PrSubject } from "../shared/pr-subject";
import { changeNoun, prSites, prUrl, refOf } from "../shared/forge";

/**
 * Every PR link in Follow-up (invariants 461 `a-pr-link-previews-its-pr` and 462 `a-pr-link-opens-its-page`), one
 * wrapper for every site: a PR number or URL in rendered text (RichText's links), Needs you's Open #N, a row's PR chip,
 * a brief's links, a workspace's PR lines, PR statistics' rows.
 *
 * - Hover (desktop web): resting on the link for the peek's intent (OPEN_MS), or keyboard focus on it, opens the Pull
 *   requests page's PR detail in a popover against it (under it, or above near the window's bottom: no gap to cross,
 *   invariant 1015); it stays while the pointer or focus is in the link or the popover
 *   (invariant 287: DOM enter and leave, never a Pressable's), with the peek's grace, and closes on
 *   leave, Esc or a click outside. One preview at a time app-wide. Its read is the page's (`useDescription`: the same
 *   `follow.pr-detail`, cache and budget, invariants 328/329/331), made only once it opens: a pointer passing over costs
 *   nothing. Off with the Pull requests feature (nothing reads for it then).
 * - Press: with the feature on, a plain press opens the PR's page in the Pull requests tab; Cmd/Ctrl/Shift and the
 *   middle button open the browser, as off does (`linkPressGoes`).
 * - Touch: a tap is the press; a long-press opens the same preview as a sheet.
 *
 * The popover draws in a Follow-up Layer (the only portal above a card's stacking context) whose page-wide shield lets
 * the pointer through (`passThrough`), so the page behind still hovers, scrolls and clicks; a hover never moves focus
 * (react-native-web's Modal focuses itself on open; focus goes back where it was).
 */

import { bindPrLinkSeam, usePreviewTheme, type PrLinkProps } from "./pr-link-seam";
import { STABLE_GUTTER } from "./scroll-gutter";
export { PrLinkTheme } from "./pr-link-seam";
export type { PrLinkProps };

// ---------- the press (invariant 462) ----------

type OpenPage = (target: PrLinkTarget) => void;
let openPage: OpenPage | null = null;
/** index.client.tsx binds the Pull requests screen's opener (`linkParams`); null unbinds. */
export function bindOpenPrPage(f: OpenPage | null) { openPage = f; }

/** The press a DOM or React Native event carries (web hands the DOM event over in `nativeEvent`). */
export function pressOf(e: unknown): LinkPress | null {
  const n = (e as { nativeEvent?: LinkPress } | null)?.nativeEvent ?? (e as LinkPress | null);
  return n && typeof n === "object" ? { button: n.button, metaKey: n.metaKey, ctrlKey: n.ctrlKey, shiftKey: n.shiftKey } : null;
}

/** The "#12"s a read found to be issues, by key: a press on one opens the forge (which takes its PR address to the issue). */
export const issues = new Set<string>();

/** A press on a PR link: its page in the Pull requests tab, or `browser()` (what the link did before). */
export function pressPrLink(target: PrLinkTarget, e: unknown, browser: () => void) {
  closeOpen?.();
  if (openPage && !issues.has(target.key) && linkPressGoes(pressOf(e), featureOnNow("prs")) === "page") { noteLinkPush(); openPage(target); }
  else browser();
}

// ---------- the hover (invariant 461) ----------

/** One preview at a time app-wide: opening one closes the one before. */
let closeOpen: (() => void) | null = null;
const clock = () => (globalThis as { performance?: { now(): number } }).performance?.now() ?? Date.now();
type Rect = { left: number; top: number; right: number; bottom: number; width: number; height: number };
type El = { getBoundingClientRect?(): Rect; contains?(n: unknown): boolean; addEventListener?(t: string, f: (e: unknown) => void, o?: unknown): void; removeEventListener?(t: string, f: (e: unknown) => void, o?: unknown): void; focus?(o?: { preventScroll?: boolean }): void };
type Doc = { activeElement?: unknown; addEventListener(t: string, f: (e: never) => void, o?: unknown): void; removeEventListener(t: string, f: (e: never) => void, o?: unknown): void };
const doc = () => (globalThis as { document?: Doc }).document;
const inside = (box: Rect | null | undefined, x: number, y: number, slop = 0) => !!box && x >= box.left - slop && x <= box.right + slop && y >= box.top - slop && y <= box.bottom + slop;

/**
 * A PR link's press and preview, or null when `url` names no PR. `node` is the link's element (any: a Text run, a
 * Pressable, a View), read for its DOM events and its box. `browser` is the link's old press.
 */
export function usePrLink(url: string | null | undefined, node: { current: unknown }, browser: () => void): PrLinkProps | null {
  const target = useMemo(() => prLinkOf(url), [url]);
  const theme = usePreviewTheme();
  const on = useFeatureOn("prs") && !!target && !!theme;
  const web = Platform.OS === "web";
  const [state, dispatch] = useReducer(peekStep, PEEK_CLOSED);
  const [sheet, setSheet] = useState(false);
  const [box, setBox] = useState<Rect | null>(null);
  const pop = useRef<El | null>(null);
  const opener = useRef<unknown>(null);
  const browserRef = useRef(browser); browserRef.current = browser;
  const id = target?.key ?? "";
  // The link's DOM enter, leave, focus and blur (invariant 287), web only; a touch device has no hover.
  useEffect(() => {
    if (!on || !web) return;
    const n = node.current as El | null;
    if (!n?.addEventListener) return;
    const touch = (globalThis as { matchMedia?(q: string): { matches: boolean } }).matchMedia?.("(hover: none)")?.matches;
    if (touch) return;
    const enter = () => dispatch({ type: "enter", id, t: clock() });
    const leave = () => dispatch({ type: "leave", t: clock() });
    const focus = () => { opener.current = "focus"; dispatch({ type: "focus", id, t: clock() }); };
    const blur = (e: unknown) => { if (!pop.current?.contains?.((e as { relatedTarget?: unknown }).relatedTarget)) dispatch({ type: "blur", t: clock() }); };
    n.addEventListener("mouseenter", enter); n.addEventListener("mouseleave", leave); n.addEventListener("focusin", focus); n.addEventListener("focusout", blur);
    return () => { n.removeEventListener?.("mouseenter", enter); n.removeEventListener?.("mouseleave", leave); n.removeEventListener?.("focusin", focus); n.removeEventListener?.("focusout", blur); };
  }, [on, web, node, id]);
  // One timer: the pending open or the grace close (peekWait waits again when a browser fires a little early).
  useEffect(() => {
    const first = peekWait(state, clock());
    if (first === null) return;
    let t: ReturnType<typeof setTimeout>;
    const fire = () => { const now = clock(); const wait = peekWait(state, now); if (wait === null) return; if (wait > 0) { t = setTimeout(fire, wait); return; } dispatch({ type: "tick", t: now }); };
    t = setTimeout(fire, first);
    return () => clearTimeout(t);
  }, [state]);
  const open = on && state.open === id;
  const close = useCallback(() => dispatch({ type: "close" }), []);
  // Opening: measure the link, close any other preview, and remember what had focus (a hover gives it back).
  useEffect(() => {
    if (!open) { setBox(null); return; }
    const r = (node.current as El | null)?.getBoundingClientRect?.() ?? null;
    if (!r) { close(); return; }
    setBox(r);
    if (closeOpen && closeOpen !== close) closeOpen();
    closeOpen = close;
    return () => { if (closeOpen === close) closeOpen = null; };
  }, [open, node, close]);
  // While open: Esc, a click outside, and the pointer read from the document (an open preview never waits on one leave
  // event; invariant 151's rule): away from the link and the popover, it starts the grace close.
  useEffect(() => {
    if (!open || !web) return;
    const d = doc(); if (!d) return;
    const link = () => (node.current as El | null)?.getBoundingClientRect?.() ?? null;
    const popBox = () => pop.current?.getBoundingClientRect?.() ?? null;
    const key = (e: { key?: string; preventDefault?(): void }) => {
      if (e.key !== "Escape") return;
      e.preventDefault?.();
      const within = !!pop.current?.contains?.(d.activeElement);
      close();
      if (within) (node.current as El | null)?.focus?.();
    };
    const down = (e: { target?: unknown }) => { if (!pop.current?.contains?.(e.target) && !(node.current as El | null)?.contains?.(e.target)) close(); };
    let frame: number | null = null; let at: { x: number; y: number } | null = null;
    const raf = (globalThis as { requestAnimationFrame?(f: () => void): number }).requestAnimationFrame;
    const look = () => {
      frame = null; if (!at) return;
      const held = !!d.activeElement && (!!pop.current?.contains?.(d.activeElement) || !!(node.current as El | null)?.contains?.(d.activeElement));
      if (held) return;
      const where = inside(link(), at.x, at.y, 2) ? "line" : inside(popBox(), at.x, at.y) ? "peek" : "away";
      dispatch({ type: "pointer", where, t: clock() });
    };
    const move = (e: { clientX: number; clientY: number; pointerType?: string }) => { if (e.pointerType === "touch") return; at = { x: e.clientX, y: e.clientY }; if (frame === null) frame = raf ? raf(look) : (look(), null); };
    d.addEventListener("keydown", key); d.addEventListener("pointerdown", down, true); d.addEventListener("pointermove", move, { capture: true, passive: true });
    return () => { d.removeEventListener("keydown", key); d.removeEventListener("pointerdown", down, true); d.removeEventListener("pointermove", move, { capture: true, passive: true } as never); };
  }, [open, web, node, close]);
  // Web on a touch screen: a held press opens the sheet (a Text has no onLongPress there) and the click after it is
  // swallowed; a press that moves is a scroll.
  const held = useRef(false);
  useEffect(() => {
    if (!on || !web) return;
    const n = node.current as El | null;
    if (!n?.addEventListener) return;
    let timer: ReturnType<typeof setTimeout> | null = null; let from: { x: number; y: number } | null = null;
    const stop = () => { if (timer) clearTimeout(timer); timer = null; };
    const start = (e: unknown) => { const p = (e as { touches?: { clientX: number; clientY: number }[] }).touches?.[0]; if (!p) return; from = { x: p.clientX, y: p.clientY }; held.current = false; stop(); timer = setTimeout(() => { timer = null; held.current = true; dispatch({ type: "close" }); setSheet(true); }, LONG_PRESS_MS); };
    const move = (e: unknown) => { const p = (e as { touches?: { clientX: number; clientY: number }[] }).touches?.[0]; if (p && from && Math.hypot(p.clientX - from.x, p.clientY - from.y) > 10) stop(); };
    const menu = (e: unknown) => { if (held.current || timer) (e as { preventDefault(): void }).preventDefault(); };
    const click = (e: unknown) => { if (!held.current) return; held.current = false; (e as { preventDefault(): void }).preventDefault(); (e as { stopPropagation(): void }).stopPropagation(); };
    n.addEventListener("touchstart", start, { passive: true }); n.addEventListener("touchmove", move, { passive: true }); n.addEventListener("touchend", stop); n.addEventListener("touchcancel", stop);
    n.addEventListener("contextmenu", menu); n.addEventListener("click", click, true);
    return () => { stop(); n.removeEventListener?.("touchstart", start); n.removeEventListener?.("touchmove", move); n.removeEventListener?.("touchend", stop); n.removeEventListener?.("touchcancel", stop); n.removeEventListener?.("contextmenu", menu); n.removeEventListener?.("click", click, true); };
  }, [on, web, node, id]);
  const onPress = useCallback((e?: unknown) => { if (held.current) { held.current = false; return; } close(); if (target) pressPrLink(target, e, () => browserRef.current()); else browserRef.current(); }, [target, close]);
  if (!target) return null;
  const fromFocus = opener.current === "focus";
  if (!state.open) opener.current = null;
  const preview = !on || !theme ? null
    : sheet ? <PreviewSheet theme={theme} target={target} font={fontOf(node.current)} onClose={() => setSheet(false)} />
    : open && box ? <PreviewPopover theme={theme} target={target} link={box} font={fontOf(node.current)} popRef={pop} keepFocus={fromFocus} onClose={close}
        onPointer={inside => dispatch({ type: inside ? "peekEnter" : "peekLeave", t: clock() })} /> : null;
  return { onPress, ...(on ? { onLongPress: () => { close(); setSheet(true); } } : {}), preview };
}

/**
 * A PR link run inside rendered text (RichText's `LinkRun`): an anchor on web (Tab reaches it, middle-click opens the
 * browser natively), the press and the preview from `usePrLink`.
 */
export function PrLinkText({ url, label, look, open, children }: { url: string; label?: string; look?: StyleProp<TextStyle>; open: (url: string) => void; children: ReactNode }) {
  const node = useRef<unknown>(null);
  const link = usePrLink(url, node, () => open(url));
  return <>
    <Text ref={node as never} accessibilityRole="link" accessibilityLabel={label ?? `Open ${typeof children === "string" ? children : url}`}
      accessibilityHint={link && featureOnNow("prs") ? "Opens it in Pull requests; hover to preview" : "Opens in your browser"} hintTitle={false}
      {...(Platform.OS === "web" ? { href: url, hrefAttrs: { target: "_blank", rel: "noopener noreferrer" } } : {})}
      onPress={(e: { preventDefault?: () => void; stopPropagation?: () => void }) => { e?.preventDefault?.(); e?.stopPropagation?.(); if (link) link.onPress(e); else open(url); }}
      onLongPress={link?.onLongPress}
      style={look}>{children}</Text>
    {link?.preview}
  </>;
}

// ---------- the preview ----------

/** The pointer passes through the Layer's page-wide shield to the page; only the popover takes it. */
function passThrough(node: unknown) {
  type N = { parentNode?: N | null; nodeName?: string; style?: Record<string, string> };
  let n = (node as N | null)?.parentNode ?? null;
  while (n && n.nodeName !== "BODY") { if (n.style) n.style.pointerEvents = "none"; n = n.parentNode ?? null; }
  const self = node as N | null; if (self?.style) self.style.pointerEvents = "auto";
}

/** The link's own font: the preview portals outside the app's root, where text would fall back to the browser's serif. */
const fontOf = (n: unknown): string => Platform.OS === "web" ? (globalThis as { getComputedStyle?(n: unknown): { fontFamily?: string } }).getComputedStyle?.(n)?.fontFamily ?? "" : "";
/**
 * A ref that puts the app's inherited text styles on the element (web): `font`, and a start alignment, since the portal
 * otherwise inherits the modal's centred text (a fact's value drew in the middle of its row).
 */
const withFont = (font: string) => (n: unknown) => {
  const style = (n as { style?: { fontFamily?: string; textAlign?: string } } | null)?.style;
  if (!style) return;
  if (font) style.fontFamily = font;
  style.textAlign = "start";
  resetButtons();
};
/**
 * react-native-web draws a Pressable with a button role as a <button>, whose browser default centres its text; the app
 * resets that inside its root, which the portal is outside of (a fact's label and value drew centred in their row).
 * One rule, added once, scoped to the preview and the sheet's body.
 */
let buttonsReset = false;
function resetButtons() {
  const d = doc() as unknown as { createElement?(t: string): { textContent: string; setAttribute(k: string, v: string): void }; head?: { appendChild(n: unknown): void } } | undefined;
  if (buttonsReset || !d?.createElement || !d.head) return;
  buttonsReset = true;
  const el = d.createElement("style"); el.setAttribute("data-follow-pr-preview-reset", "");
  el.textContent = "[data-follow-pr-preview] button, [data-follow-pr-sheet] button { text-align: inherit; font: inherit; color: inherit; }";
  d.head.appendChild(el);
}

function PreviewPopover({ theme, target, link, font, popRef, keepFocus, onClose, onPointer }: { theme: Theme; target: PrLinkTarget; link: Rect; font: string; popRef: { current: El | null }; keepFocus: boolean; onClose: () => void; onPointer: (inside: boolean) => void }) {
  const c = theme.colors;
  const win = useWindowDimensions();
  const place = previewPlace(link, win);
  const before = useRef<unknown>(doc()?.activeElement ?? null);
  const pointer = useRef(onPointer); pointer.current = onPointer;
  const set = useCallback((n: unknown) => {
    popRef.current = n as El | null;
    if (!n || Platform.OS !== "web") return;
    passThrough(n); withFont(font)(n);
    const el = n as El;
    el.addEventListener?.("mouseenter", () => pointer.current(true)); el.addEventListener?.("mouseleave", () => pointer.current(false));
    // react-native-web's Modal moves focus into itself as it opens; a hover gives it straight back.
    if (!keepFocus) {
      const back = () => { const d = doc(); if (d && el.contains?.(d.activeElement)) { const b = before.current as El | null; if (b?.focus && b !== d.activeElement) b.focus({ preventScroll: true }); else (d.activeElement as { blur?(): void } | null)?.blur?.(); } };
      for (const ms of [0, 50, 150, 300]) setTimeout(back, ms);
    }
  }, [popRef, keepFocus, font]);
  return <Layer animationType="none">
    <View ref={set as never} role="dialog" aria-label={`${refOf(target.repo, target.number)} preview`} {...({ dataSet: { followPrPreview: target.key } } as object)}
      style={{ position: "absolute", left: place.left, ...(place.above ? { bottom: place.bottom } : { top: place.top }), width: place.width, maxHeight: place.maxHeight,
        backgroundColor: isLight(c) ? c.surface0 : c.surface1, borderRadius: 10, overflow: "hidden", ...raised(c),
        ...(Platform.OS === "web" ? { boxShadow: `${(raised(c) as { boxShadow?: string }).boxShadow ?? "none"}, 0px 12px 32px rgba(0, 0, 0, ${isLight(c) ? 0.14 : 0.45})` } as object : {}) }}>
      <ScrollView style={[STABLE_GUTTER, { flexShrink: 1, minHeight: 0, ...(Platform.OS === "web" ? { overscrollBehavior: "contain" } as object : {}) }]} contentContainerStyle={{ padding: 16, gap: 12 }}>
        <PreviewBody theme={theme} compact={false} target={target} onLeave={onClose} />
      </ScrollView>
    </View>
  </Layer>;
}

function PreviewSheet({ theme, target, font, onClose }: { theme: Theme; target: PrLinkTarget; font: string; onClose: () => void }) {
  return <Modal title={`${changeNoun([target.repo]).One} ${refOf(target.repo, target.number)}`} open onOpenChange={o => { if (!o) onClose(); }}>
    <Modal.Content contentContainerStyle={{ padding: 16, gap: 12 }}>
      <View ref={withFont(font) as never} {...({ dataSet: { followPrSheet: target.key } } as object)} style={{ gap: 12 }}><PreviewBody theme={theme} compact target={target} onLeave={onClose} /></View>
    </Modal.Content>
  </Modal>;
}

/** What the page already holds about the PR: its list row (the page's read), for the head and the facts. */
function useKnown(target: PrLinkTarget) {
  const cache = useQueryClient();
  const v = cache.getQueryData<PrInboxView>(PRS_KEY);
  const pr = v ? landed(v.prs, v.logins).find(p => p.repo === target.repo && p.number === target.number) ?? null : null;
  return { pr, logins: v?.logins ?? [] };
}

/**
 * The preview's body: the PR's head (repository and number, Open full page and its forge's page), its title and line,
 * then the Pull requests page's PR detail (invariant 377: the same `PrDetailBody` and facts, read-only here).
 */
function PreviewBody({ theme, compact, target, onLeave }: { theme: Theme; compact: boolean; target: PrLinkTarget; onLeave: () => void }) {
  const c = theme.colors; const t = text(c, compact);
  const now = useNow(30_000);
  const known = useKnown(target);
  const subject: PrSubject = known.pr ? subjectOfInbox(known.pr, known.logins) : { key: target.key, repo: target.repo, number: target.number, url: target.url, headSha: "", updatedAt: 0 };
  const description = useDescription(subject);
  const p = known.pr ?? description.detail?.pr ?? null;
  const issue = description.detail?.issue;
  if (issue) issues.add(target.key);
  const row = p ? linkedRow(p, known.logins, now) : null;
  const state = row ? mergeState(row) : description.detail?.state === "CLOSED" ? { text: "Closed", tone: "muted" as const } : null;
  const [site] = prSites(p ?? { ...target, url: prUrl(target.repo, target.number) });
  // The header's draft mark says it; the state line would only say Draft again.
  const draftSaid = isOpenDraft(p) && state?.text === "Draft";
  const openLink = (url: string) => openLinkQuietly(url);
  const ctx: FactsCtx = { theme, compact, now, openLink, outcomes: {}, act: () => undefined, picking: null, setPicking: () => undefined, pickReviewers: () => undefined, refresh: () => undefined, refreshing: false, readOnly: true };
  return <>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <Icon name={issue ? "CircleDot" : prGlyph(p ?? description.detail)} size={13} color={c.foregroundMuted} />
      <Text selectable numberOfLines={1} style={[t.meta, { flexShrink: 1, minWidth: 0 }]}>{`${target.repo} ${refOf(target.repo, target.number)}`}</Text>
      {isOpenDraft(p) && <DraftMark muted={c.foregroundMuted} fontSize={t.meta.fontSize} />}
      <View style={{ flex: 1 }} />
      {openPage && !issue && <View style={{ flexShrink: 0 }}><Button theme={theme} compact={compact} kind="ghost" icon="PanelRightOpen" title="Open full page" onPress={() => { onLeave(); noteLinkPush(); openPage?.(target); }} /></View>}
      <IconButton theme={theme} compact={compact} icon="ExternalLink" label={`Open on ${site!.site}`} onPress={() => { onLeave(); openLink(site!.url); }} />
    </View>
    {/* Invariant 819: an unread title is its line in skeleton (the headline's height), never "Reading #N…". */}
    {p || description.detail?.title || !description.loading ? <PrHeadline theme={theme} compact={compact} p={p} title={description.detail?.title ?? refOf(target.repo, target.number)} now={now} detail={description.detail} />
      : <View accessible accessibilityLabel={`Reading ${refOf(target.repo, target.number)}`} style={{ height: compact ? 23 : 29, justifyContent: "center" }}><AfterDelay><Skeleton width="62%" height={compact ? 14 : 16} color={skeletonColor(c)} /></AfterDelay></View>}
    {state && !draftSaid && <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
      <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: toneInk(c, state.tone) }} />
      <Text style={{ color: toneInk(c, state.tone), fontSize: compact ? 13 : 12, fontWeight: "600" }}>{state.text}</Text>
    </View>}
    <View style={{ borderTopWidth: 1, borderTopColor: c.border, paddingTop: 12 }}>
      <PrDetailBody ctx={ctx} s={subject} description={description} initialWidth={compact ? 358 : 608}
        facts={wide => row ? <Facts ctx={ctx} row={row} state={state ?? { text: "", tone: "muted" }} compact={compact} folded={!wide} detail={description.detail} /> : null} />
    </View>
  </>;
}

// ---------- Back (invariant 462) ----------

/** How many app history entries the PR page's links pushed this session: Back shows only for one it can return from. */
let pushed = 0;
const history = () => (globalThis as { history?: { length: number; back(): void } }).history;
/** A link's press counts its page's entry, so the page's Back knows there is somewhere to return to. */
export function noteLinkPush() { pushed++; }
/** Opens `url`'s PR in Pull requests (feature on, the page bound); false when it can't, so the caller keeps its own way. */
export function openPrPage(url: string): boolean {
  const target = prLinkOf(url);
  if (!target || !openPage || !featureOnNow("prs")) return false;
  noteLinkPush(); openPage(target); return true;
}
/** Web only: the app's own history holds where the press came from (the host keeps each screen's state). */
export const canGoBack = () => Platform.OS === "web" && pushed > 0 && (history()?.length ?? 0) > 1;
export function goBack() { if (!canGoBack()) return; pushed = Math.max(0, pushed - 1); history()?.back(); }

/**
 * A block that is a PR link (a chip, a button, a row line): hover and focus inside it preview the PR; `browser` is the
 * block's old press, which the caller now routes through `pressPrLink`. Takes no room of its own beyond `style`.
 */
export function PrHover({ url, browser, style, children }: { url: string | null | undefined; browser: () => void; style?: object; children: ReactNode }) {
  const node = useRef<unknown>(null);
  const link = usePrLink(url, node, browser);
  return <View ref={node as never} collapsable={false} style={style}>{children}{link?.preview}</View>;
}

/** A block's press on a PR link (no event to read: a plain press), or the browser for any other link. */
export function pressLink(url: string, browser: () => void, e?: unknown) {
  const target = prLinkOf(url);
  if (target) pressPrLink(target, e ?? null, browser); else browser();
}

const LONG_PRESS_MS = 500;
bindPrLinkSeam(usePrLink, PrLinkText);
