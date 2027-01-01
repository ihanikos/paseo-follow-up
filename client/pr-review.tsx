import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type ReactNode } from "react";
import { useHostName, usePrRpc } from "./prs-fleet";
import { useRaiseWhile } from "./raise-over";
import { Image, Platform, View } from "react-native";
import { useRoutedRpc as useRpc } from "./fleet";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Modal } from "./modal";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Pressable, Text } from "./text";
import { Button, errorText, IconButton, submitHint, SubmitScope, text, focusRing, type Theme, hovered, focused } from "./kit";
import { floating, withAlpha, type Colors } from "./theme";
import { HEADING_AIR, READING_GAP, RichText } from "./rich-text";
import { isHeading } from "../shared/markdown";
import { TextRole } from "./type-scale";
import { FloatingSurface } from "./floating-surface";
import { DialogFrame } from "./dialog-frame";
import { forgetKept, readKept, useKept, writeKept } from "./kept";
import { alsoTold } from "./review-words";
import { ImageCommentsContext, ImageViewer, refocus, type DrawMode, type DrawTarget } from "./image-viewer";
import type { ViewedImage } from "../shared/image-fit";
import { MenuItemContent, menuItemRow } from "./menu-item";
import { BADGE_KEY, PRS_KEY } from "./prs-entry";
import { pushToast } from "./toast-store";
import { prReviewActRpc, prReviewRpc } from "../shared/contracts";
import { changeNoun, forgeOf } from "../shared/forge";
import { bodyMarkdown } from "../shared/pr-inbox";
import { commentKey } from "../shared/prs-keys";
import type { ListKeyEvent } from "../shared/list-keys";
import {
  ALREADY, EVENT_LABEL, QUOTE_MAX, composeKey, going, restoreAct, REVIEW_EVENTS, blockOfImage, blockOfThread, descriptionThread, startedOn, blockOfQuote, boxWhere, commentWhere, descriptionBlocks, descriptionImages, descriptionText, fold, locateQuote, reviewSections, quoteOf, reviewRefusal, sentWords, startEvent, unsent,
  type ImageRef, type Quote, type ReviewAct, type ReviewEvent, type ReviewView,
} from "../shared/pr-review";
import type { PrSubject } from "../shared/pr-subject";
import { DictatedField } from "./dictation";
import { useGrowHeight } from "./grow";
import { MONO } from "./pr-code";
import { useText } from "./i18n";
import { newId, unadded, type ReplyDraft } from "./open-words";
import { askLine } from "./thread-keys";
import { placeOfNote } from "../shared/line-notes";
import type { ReviewThread } from "../shared/pr-inbox";

/**
 * A review written on a PR's description (docs/prs.md#reviews-on-the-description, invariants 384 and 385): select text
 * (or, on a phone, long-press a paragraph) → Comment → a composer under that paragraph → a Pending card in place.
 * The pane's Approve becomes a split button whose chevron offers Request changes… and Comment…; once something is
 * written it reads "Approve…" and a bar at the bottom says what isn't sent (`Unsent`). Both open the review box (a popover; a sheet on a phone) that sends
 * everything as one review (GitHub: one review body; GitLab: a draft note per comment, one publish). Every write is
 * `follow.pr-review-act`, which pr_review runs too.
 */
type Ctx = { theme: Theme; compact: boolean; openLink: (url: string) => void };
export const reviewKey = (key: string) => ["follow-up", "pr-review", key] as const;

/** The computer a review is on, while something of it waits there: only that one is asked (a-review-stays-on-its-computer). */
export const homeOf = (v: ReviewView | undefined) => going(v) || v?.summary || v?.comments.length ? v!.host : undefined;
/** The words of a comment being changed, kept until they are saved, with those they were made from: others there by then, and the worker refuses. */
export const useWords = (key: string, body: string, thread?: string) => {
  const [kept, keep] = useKept<ReplyDraft | null>(key, null), was = kept?.was ?? body;
  return { kept, keep, words: kept?.words ?? body, was, type: (words: string) => keep(d => ({ ...d, words, was, ...(thread ? { thread } : {}) })), clear: () => keep(null) };
};
/** Saves, adds or deletes a comment on the description. Only the words that went are cleared: others typed since, here or where it is drawn a second time, stay, over the ones saved now; deleted, they go with its Undo. `done`: whether there are such. */
const useSaves = (act: ReturnType<typeof useReview>["act"], key: string, cm: ReviewView["comments"][number] | undefined, done: (more: boolean) => void) => {
  const w = useWords(key, cm?.body ?? ""), [busy, setBusy] = useState(false), tr = useText();
  const run = async (a: Omit<ReviewAct, "key">, failed: string) => {
    if (busy) return; setBusy(true);
    try {
      const { had } = await act(a), now = readKept<ReplyDraft | null>(key, null), gone = a.op === "remove", more = !gone && !!now && now.words !== w.kept?.words;
      w.keep(more ? { ...now, was: a.body! } : null); if (gone) undoable(act, had ?? cm!, tr, wordsKey, now); done(more);
    } catch (e) { pushToast("error", `${failed}: ${errorText(e)}`); } finally { setBusy(false); }
  };
  return { ...w, busy, run };
};
/** Where the ids of comments whose adding nobody answered are kept, by what each is on. */
const adding = (k: string) => `pr-review:${k}:adding:`;
/** The developer let go of the words: what is written there next is another comment. */
export const forgetAdds = (k: string) => forgetKept(adding(k));
/** Answers to a read that another answer, a Send now's say, passed on its way: nobody can tell which is newer. */
const late = new WeakSet<ReviewView>();
/** Every read of a review goes through here as it starts, and every answer that is put on screen through `put`. */
export const asked = async (client: QueryClient, k: string, read: Promise<ReviewView>) => { const count = () => client.getQueryState(reviewKey(k))?.dataUpdateCount ?? 0, was = count(), v = await read; if (count() !== was) late.add(v); return v; };
/** One that was passed is not put over the other: the review is read again. */
export const put = (client: QueryClient, k: string, v: ReviewView) => void (late.has(v) ? client.invalidateQueries({ queryKey: reviewKey(k) }) : client.setQueryData(reviewKey(k), v));
/** What a query's read brings: what is there by now, when that passed it. */
export const newest = (client: QueryClient, k: string, v: ReviewView) => late.has(v) && client.getQueryData<ReviewView>(reviewKey(k)) || v;
/** Puts what a computer answered on screen, unless a review waits on another one: that is the PR's review, and stays. Whether it is on screen now. */
const show = (client: QueryClient, k: string, v: ReviewView) => { const home = homeOf(client.getQueryData<ReviewView>(reviewKey(k))), on = !home || home === v.host; if (on) { landed(client, k, v); put(client, k, v); } return on; };
/** Asks the computer a comment was first tried on what became of it, and shows its review. Nothing is changed by it (`asking-changes-nothing`). */
export function useBecame(k: string) {
  const read = usePrRpc(prReviewRpc), client = useQueryClient();
  return async (id: string, body: string) => {
    const v = await asked(client, k, read({ key: k, of: { id, body } }, id.split("@")[1] ?? homeOf(client.getQueryData<ReviewView>(reviewKey(k)))));
    show(client, k, v); return v.became;
  };
}
/** How soon to look again at comments on their way by themselves: once Undo is over, then until GitHub answered. */
const lookIn = (v: ReviewView | undefined) => { const left = v?.comments?.flatMap(c => c.alone && c.alone.state !== "returned" ? [c.alone.left] : []) ?? []; return left.length > 0 && Math.max(1500, Math.min(...left) + 500); };
/** A comment that was on its way went, and is a thread on GitHub now, or came back, maybe over a review open there: the PR is read again, and then what else waits there. */
const landed = (client: QueryClient, k: string, v: ReviewView) => {
  if (late.has(v)) return;
  const ended = (id: string) => { const now = v.comments.find(x => x.id === id); return !now || now.alone?.state === "returned"; };
  if (!client.getQueryData<ReviewView>(reviewKey(k))?.comments.some(c => c.alone && c.alone.state !== "returned" && ended(c.id))) return;
  void client.invalidateQueries({ queryKey: PRS_KEY });
  void client.invalidateQueries({ queryKey: ["follow-up", "pr-detail", k] }).then(() => client.invalidateQueries({ queryKey: reviewKey(k) }));
};
/** One PR's review: the pending comments and summary (no GitHub read), and one change at a time. `home`: the computer it is on, when that is known. */
export function useReview(s: Pick<PrSubject, "key" | "repo" | "headSha">, enabled = true, home?: (key: string) => string | undefined) {
  const read = usePrRpc(prReviewRpc); const write = usePrRpc(prReviewActRpc);
  const queryClient = useQueryClient(), nameOf = useHostName(), tr = useText();
  // One read of the list that misses a computer must not split a review over two.
  const at = () => home ? home(s.key) : homeOf(queryClient.getQueryData<ReviewView>(reviewKey(s.key)));
  // Nothing waits there any more: the PR's review is where the list says by now.
  const cache = () => queryClient.getQueryData<ReviewView>(reviewKey(s.key));
  // GitHub and GitLab (invariants 384, 410): one store, one review box; the server sends each its forge's way.
  const on = enabled && (forgeOf(s.repo) === "github" || forgeOf(s.repo) === "gitlab");
  const q = useQuery({ queryKey: reviewKey(s.key), queryFn: async () => { const h = at(); let v = await asked(queryClient, s.key, read({ key: s.key }, h)); if (h && !home && !homeOf(v) && !v.held) v = await asked(queryClient, s.key, read({ key: s.key })).catch(() => v); v = newest(queryClient, s.key, v); landed(queryClient, s.key, v); return v; }, enabled: on, staleTime: 30_000, refetchInterval: x => lookIn(x.state.data) });
  const act = async (a: Omit<ReviewAct, "key">) => {
    // A comment keeps its id until its answer is here: pressed again after one that was lost, it is the same comment.
    const place = a.op === "add" && !a.id ? adding(s.key) + JSON.stringify([a.line, a.reply, a.quote, a.image, a.box]) : null;
    if (a.op === "remove") a = { ...a, was: cache()?.comments.find(c => c.id === a.id)?.body };
    if (place) { a = { ...a, id: readKept(place, "") || newId(cache()) }; writeKept(place, a.id, ""); }
    // Its name says on which computer it was first tried: only that one can say what became of it.
    let home = a.id?.split("@")[1] ?? at(); const now = at();
    // An Add that never arrived there goes where the review waits now, under a name that is the same at each press.
    if (a.op === "add" && now && home !== now) { const v: ReviewView = await read({ key: s.key, of: { id: a.id!, body: a.body! } }, home); if (!v.became && !v.comments.some(c => c.id === a.id)) a = { ...a, id: `${a.id!.split("@")[0]}@${home = now}` }; }
    const out = await write({ key: s.key, ...(s.headSha ? { head: s.headSha } : {}), ...a }, home).catch(async e => {
      if (place && errorText(e) === ALREADY) writeKept(place, "", "");
      // No answer, or a no: what is there now is on screen either way, and may be these very words.
      const v = a.body === undefined && !a.seen && !a.was ? null : await asked(queryClient, s.key, read({ key: s.key }, home)).catch(() => null); if (v) show(queryClient, s.key, v);
      if (!v?.comments.some(c => c.id === a.id && c.body === a.body)) throw e;
      return { review: v } as Awaited<ReturnType<typeof write>>;
    });
    if (place) writeKept(place, "", "");
    // Saved, but in a review that isn't the one on screen: said, or nobody would look for it there.
    const v: ReviewView = out.review, had = a.op === "remove" ? cache()?.comments.find(c => c.id === a.id) : undefined; if (!show(queryClient, s.key, v) && v.comments.some(c => c.id === a.id)) pushToast("info", tr("prs.lines.onHost", { host: nameOf(v.host!) }));
    // The list's Submit review · N and Approve's refusal follow (invariant 385).
    void queryClient.invalidateQueries({ queryKey: PRS_KEY });
    // A sent review takes its PR out of Needs your review at once, and the sidebar's count with it (invariant 384).
    if (out.sent) { void queryClient.invalidateQueries({ queryKey: ["follow-up", "pr-detail", s.key] }); void queryClient.invalidateQueries({ queryKey: BADGE_KEY }); }
    return { ...out, /** remove: the comment as it was by then, with a save that was answered since the press. */ had };
  };
  return { on, review: on ? q.data : undefined, /** The comments that wait here, also where another part of the page reads them. */ waits: unsent(q.data?.comments ?? []), failed: q.isError, act };
}

// ---------- web: the selection, and the quotes drawn highlighted ----------

export type Dom = { contains(n: unknown): boolean; getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number }; textContent: string | null;
  closest?(q: string): Dom | null; getAttribute?(k: string): string | null; querySelectorAll?(q: string): ArrayLike<Dom>; ownerDocument?: unknown };
export type DomRange = { startContainer: unknown; startOffset: number; endContainer: unknown; endOffset: number; getBoundingClientRect(): { right: number; bottom: number; left: number; top: number }; cloneRange(): DomRange; setStart(n: unknown, o: number): void; setEnd(n: unknown, o: number): void; selectNodeContents(n: unknown): void; intersectsNode(n: unknown): boolean; getClientRects(): ArrayLike<{ right: number; bottom: number }>; toString(): string };
type DomSelection = { isCollapsed: boolean; removeAllRanges(): void; rangeCount: number; getRangeAt(i: number): DomRange; toString(): string; anchorNode: unknown; focusNode: unknown };
type Doc = { getSelection(): DomSelection | null; createRange(): DomRange; createTreeWalker(root: unknown, what: number): { nextNode(): { nodeValue: string | null } | null }; head: { appendChild(n: unknown): void }; createElement(t: string): { id: string; textContent: string };
  getElementById(id: string): unknown; addEventListener(t: string, f: (e: never) => void, c?: boolean): void; removeEventListener(t: string, f: (e: never) => void, c?: boolean): void; activeElement: { tagName?: string; isContentEditable?: boolean } | null };
const doc = () => Platform.OS === "web" ? (globalThis as { document?: Doc }).document ?? null : null;
const parentEl = (n: unknown): Dom | null => { const x = n as { nodeType?: number; parentElement?: Dom }; return x?.nodeType === 3 ? x.parentElement ?? null : (n as Dom) ?? null; };

type Selected = { quote: Quote; block: number };
type End = { right: number; bottom: number };
const HERE = "follow-up-comment-here";
type Spot = { x: number; y: number };
/** Whether text is selected in a description or in code now: the keys sheet lists C only then (PRS_KEYS `quote`). */
let quoting = 0; const quoteListeners = new Set<() => void>();
const setQuoting = (by: number) => { quoting += by; for (const f of quoteListeners) f(); };
export function useQuoting(): boolean { return useSyncExternalStore(f => { quoteListeners.add(f); return () => { quoteListeners.delete(f); }; }, () => quoting > 0, () => false); }
/**
 * The comment the developer asked to see (a quote's press in a card, a thread, the review box, a sent review): the
 * description scrolls to its text or image, pulses once and keeps it marked until another lands or it is pressed again.
 */
type Land = { key: string; id?: string; quote?: string; n: number };
let landing: Land | null = null; const landListeners = new Set<() => void>();
const setLanding = (l: Land | null) => { landing = l; for (const f of landListeners) f(); };
/** A second press on the same comment lets go of the mark. */
export const landOn = (l: Omit<Land, "n">) => setLanding(landing && landing.key === l.key && landing.id === l.id && landing.quote === l.quote ? null : { ...l, n: (landing?.n ?? 0) + 1 });
const useLanding = () => useSyncExternalStore(f => { landListeners.add(f); return () => { landListeners.delete(f); }; }, () => landing, () => null);
/** A phone has no DOM to scroll: the pane holding the description scrolls a landed block (or the gone cards) into view. */
export const RevealContext = createContext<((v: View) => void) | null>(null);
/** What `read` makes of the text selected in `root` (null: nothing to comment on), and where its button goes: at the corner of `end`. Only once the mouse is up: while it is down the selection still grows, and a button under it would be in the way. */
export function useSelected<T>(root: { current: unknown }, on: boolean, read: (r: DomRange, box: Dom) => T & { end: End } | null): [T & Spot | null, () => void] {
  const [sel, setSel] = useState<T & Spot | null>(null), now = useRef(read); now.current = read;
  useEffect(() => {
    const d = doc(); if (!d || !on) return;
    let down = false; const types = ["selectionchange", "pointerdown", "pointerup", "pointercancel"];
    const hear = (e: { type: string; target: Dom }) => {
      // A press on the button itself: gone under the mouse it would never be clicked.
      if (e.type === "pointerdown" && e.target.closest?.("#" + HERE)) return;
      if (e.type !== "selectionchange") down = e.type === "pointerdown";
      const s = d.getSelection(), box = root.current as Dom | null, got = down || !box || !s || s.isCollapsed ? null : now.current(s.getRangeAt(0), box), at = box?.getBoundingClientRect();
      setSel(got && { ...got, x: Math.max(0, Math.min(got.end.right - at!.left, at!.width - 160)), y: got.end.bottom - at!.top + 4 });
    };
    for (const t of types) d.addEventListener(t, hear, true);
    return () => { for (const t of types) d.removeEventListener(t, hear, true); };
  }, [on]);
  return [sel, () => setSel(null)];
}
/** The Comment button at the end of selected text, `x` and `y` from its section's corner; C presses it (invariant 384's key, PRS_KEYS), never while typing. Held down on it, the text stays selected. */
export function CommentHere({ theme, x, y, onPress }: { theme: Theme; x: number; y: number; onPress: () => void }) {
  const tr = useText(), go = () => { doc()?.getSelection()?.removeAllRanges(); onPress(); };
  const now = useRef(go); now.current = go;
  useEffect(() => {
    const d = doc()!, key = (e: ListKeyEvent & { preventDefault(): void }) => { const a = d.activeElement; if (commentKey(e, !!a && (/^(INPUT|TEXTAREA)$/.test(a.tagName ?? "") || !!a.isContentEditable))) { e.preventDefault(); now.current(); } };
    // In the capture phase: the panel beside a view keeps its keys from the page behind it (client/pr-panel.tsx).
    setQuoting(1); d.addEventListener("keydown", key as never, true);
    return () => { setQuoting(-1); d.removeEventListener("keydown", key as never, true); };
  }, []);
  return <View nativeID={HERE} {...{ onMouseDown: (e: { preventDefault(): void }) => e.preventDefault() } as object} style={{ position: "absolute", left: x, top: y, zIndex: 20 }}>
    <Button theme={theme} kind="primary" icon="MessageSquarePlus" title={tr("prs.session.verdict.comment")} keyHint="C" onPress={go} />
  </View>;
}
/** The developer's selection inside the description, as a quote with its context and the block it ends in. */
const quoteIn = (r: DomRange, box: Dom) => {
  const d = doc()!, exact = String(d.getSelection());
  if (!box.contains(r.startContainer) || !box.contains(r.endContainer) || !exact.trim()) return null;
  const before = d.createRange(); before.setStart(box, 0); before.setEnd(r.startContainer, r.startOffset);
  const start = before.toString().length;
  const block = Number(parentEl(r.endContainer)?.closest?.("[data-review-block]")?.getAttribute?.("data-review-block") ?? -1);
  return { quote: quoteOf(box.textContent ?? "", start, start + exact.length), block, end: r.getBoundingClientRect() };
};

const HIGHLIGHT = "follow-up-review";
type Q = { exact: string; prefix?: string; suffix?: string };
/** Where a quote sits in the drawn text: by its context (locateQuote) where folding keeps the offsets, else the first match. */
const placeOf = (all: string, q: Q) => fold(all) === all ? locateQuote(all, q) : all.indexOf(q.exact.trim());
/**
 * Draws each quote highlighted in place with the CSS Custom Highlight API (no DOM change, web only where it exists),
 * and the one the developer landed on in the accent, underlined.
 */
function useHighlights(root: { current: unknown }, quotes: readonly Q[], focus: Q | null, c: Colors) {
  const key = JSON.stringify([quotes, focus]);
  useEffect(() => {
    const d = doc(); const css = (globalThis as { CSS?: { highlights?: Map<string, unknown> } }).CSS;
    const H = (globalThis as { Highlight?: new (...r: unknown[]) => unknown }).Highlight;
    if (!d || !css?.highlights || !H) return;
    if (!d.getElementById(`${HIGHLIGHT}-style`)) { const st = d.createElement("style"); st.id = `${HIGHLIGHT}-style`; d.head.appendChild(st); }
    (d.getElementById(`${HIGHLIGHT}-style`) as { textContent: string }).textContent = `::highlight(${HIGHLIGHT}) { background-color: ${withAlpha(c.statusWarning, 0.24)}; } ::highlight(${HIGHLIGHT}-on) { background-color: ${withAlpha(c.accent, 0.3)}; text-decoration: underline 2px ${c.accent}; }`;
    const box = root.current; if (!box) return;
    const nodes: { node: unknown; at: number }[] = []; let all = "";
    const walk = d.createTreeWalker(box, 4); for (let n = walk.nextNode(); n; n = walk.nextNode()) { nodes.push({ node: n, at: all.length }); all += n.nodeValue ?? ""; }
    const pos = (i: number) => { let k = nodes.length - 1; while (k > 0 && nodes[k]!.at > i) k--; return { node: nodes[k]!.node, offset: i - nodes[k]!.at }; };
    const range = (q: Q) => {
      const i = placeOf(all, q); if (i < 0 || !nodes.length) return [];
      const r = d.createRange(); const a = pos(i); const b = pos(i + q.exact.trim().length);
      try { r.setStart(a.node, a.offset); r.setEnd(b.node, b.offset); return [r]; } catch { return []; }
    };
    css.highlights.set(HIGHLIGHT, new H(...quotes.flatMap(range)));
    css.highlights.set(`${HIGHLIGHT}-on`, new H(...(focus ? range(focus) : [])));
    return () => { css.highlights?.delete(HIGHLIGHT); css.highlights?.delete(`${HIGHLIGHT}-on`); };
  }, [key, c.statusWarning, c.accent]);
}

// ---------- the description with its comments ----------

/**
 * The description drawn a block at a time, so a comment's composer and its Pending card sit under the paragraph its
 * quote ends in. A quote no longer in the description keeps its card at the end, saying so.
 */
export function ReviewDescription({ ctx, s, body, raw = body, shown = {}, style, threads = [], thread, files }: { ctx: Ctx; s: PrSubject; body: string;
  /** The description as GitHub keeps it (images by their own sources), and each loaded image's data URL by source. */ raw?: string; shown?: Record<string, string>; style: object;
  /** The PR's review threads: those Follow-up sent for the description draw under their place (invariant 1122), by `thread`. */
  threads?: readonly ReviewThread[]; thread?: (t: ReviewThread, o: { gone: boolean; on: boolean }) => ReactNode;
  /** The PR's changed files: none, and a comment can't be its own thread (the composer says so). */ files?: number }) {
  const { theme, compact } = ctx; const c = theme.colors; const tr = useText();
  const { on, review, act } = useReview(s);
  const blocks = useMemo(() => descriptionBlocks(raw), [raw]);
  const swap = (source: string) => { let b = source; for (const [src, data] of Object.entries(shown)) b = b.split(src).join(data); return b; };
  const images = useMemo(() => descriptionImages(raw), [raw]);
  const root = useRef<View>(null); const views = useRef<Record<number, View | null>>({}); const reveal = useContext(RevealContext);
  const [selection, clearSelection] = useSelected(root, on && !compact, quoteIn);
  const [composing, setComposing] = useState<{ quote: Quote; block: number } | null>(null);
  const [offer, setOffer] = useState<number | null>(null);
  const [viewing, setViewing] = useState<{ index: number; image: ViewedImage; from: unknown } | null>(null);
  const placed = useMemo(() => (review?.comments ?? []).filter(cm => !cm.line && !cm.reply).map((cm, i) => ({ cm, n: i + 1,
    block: !cm.found ? -1 : cm.image ? blockOfImage(blocks, cm.image.src) : cm.quote ? blockOfQuote(blocks, cm.quote) : -1 })), [review, blocks]);
  const sent = useMemo(() => threads.flatMap(t => { const d = descriptionThread(t.comments[0]?.body ?? ""); return d ? [{ t, d, block: blockOfThread(blocks, d) }] : []; }), [threads, blocks]);
  // The comment the developer landed on: its quote in the accent, its image outlined, its block pulsed once.
  const land = useLanding(); const focus = land?.key === s.key ? land : null;
  const fp = focus?.id ? placed.find(p => p.cm.id === focus.id) : undefined; const ft = focus?.id ? sent.find(x => x.t.id === focus.id) : undefined;
  const focusQuote: Q | null = fp ? fp.cm.quote ?? null : ft ? ft.d.quote ? { exact: ft.d.quote } : null : focus?.quote ? { exact: focus.quote } : null;
  const focusImage = fp?.cm.image ?? ft?.d.image;
  useHighlights(root, [...placed.filter(p => p !== fp && p.block >= 0 && p.cm.quote).map(p => p.cm.quote!), ...sent.filter(x => x !== ft && x.block >= 0 && x.d.quote && !x.t.resolved).map(x => ({ exact: x.d.quote! })),
    ...(composing ? [composing.quote] : [])], focusQuote, c);
  useEffect(() => {
    if (!focus) return;
    if (focus.id && !fp && !ft) return; // not on the description
    const block = fp ? fp.block : ft ? ft.block : focus.quote ? blockOfQuote(blocks, { exact: focus.quote, prefix: "", suffix: "" }) : -1;
    const el = (block < 0 ? doc()?.getElementById(`follow-up-review-${focus.id}`) : (root.current as Dom | null)?.querySelectorAll?.(`[data-review-block="${block}"]`)[0]) as
      { scrollIntoView?(o: object): void; animate?(k: object[], o: object): unknown } | null | undefined;
    el?.scrollIntoView?.({ block: "center", behavior: "smooth" });
    const v = doc() ? null : views.current[block < 0 ? -1 : block]; if (v) reveal?.(v);
    if (block < 0) { pushToast("info", tr("prs.review.gone")); return; }
    el?.animate?.([{ backgroundColor: withAlpha(c.accent, 0.2) }, { backgroundColor: "transparent" }], { duration: 1500, easing: "ease-out" });
  }, [focus?.n]);
  // Each loaded image knows its comments' boxes and opens in drawing mode (invariant 386): matched by the source drawn
  // (a data URL) back to the source the body writes.
  const rawOf = useMemo(() => new Map(Object.entries(shown).map(([src, data]) => [data, src] as const)), [shown]);
  const boxesOf = (src: string) => placed.filter(p => p.cm.found && p.cm.image?.src === src && p.cm.image.box).map(p => ({ id: p.cm.id, n: p.n, box: p.cm.image!.box! }));
  const imageComments = (drawn: string) => {
    if (!on) return null;
    const src = rawOf.get(drawn) ?? drawn; const img = images.find(i => i.src === src);
    // A sent thread's box draws on the thumbnail (unnumbered) while the developer is landed on it.
    return img ? { boxes: [...boxesOf(src), ...(ft?.d.image?.box && ft.d.image.src === src ? [{ id: ft.t.id, n: 0, box: ft.d.image.box }] : [])], color: c.statusWarning, open: (image: ViewedImage, from: unknown) => setViewing({ index: img.index, image, from }),
      focus: focusImage?.src === src ? { color: c.accent } : null } : null;
  };
  const compose = (q: Selected | { quote: Quote; block: number }) => { setComposing({ quote: q.quote, block: q.block < 0 ? blocks.length - 1 : q.block }); clearSelection(); setOffer(null); };
  // The floating Comment button draws past this section (over Conversation's header): its section rises meanwhile.
  useRaiseWhile(!!selection && !composing);
  if (!on) return <RichText reading={c} style={style}>{body}</RichText>;
  const viewed = viewing ? images.find(i => i.index === viewing.index) : undefined;
  const draw: DrawMode | undefined = viewing && viewed ? { boxes: boxesOf(viewed.src),
    composer: t => <ImageComposer ctx={ctx} keep={s.key} index={viewing.index} alt={viewed.alt} target={t} docked={t.docked}
      comment={t.id ? review?.comments.find(cm => cm.id === t.id) : undefined} act={act} onDone={t.done} />, color: c.statusWarning } : undefined;
  const add = async (quote: Quote, words: string, now?: true) => { try { await act({ op: "add", quote, body: words, now }); /* One opened since stays. */ setComposing(x => x === composing ? null : x); return true; } catch (e) { pushToast("error", `Comment not added: ${errorText(e)}`); return false; } };
  const cards = (i: number) => [...placed.filter(p => p.block === i).map(p => <PendingCard key={p.cm.id} ctx={ctx} k={s.key} n={p.n} comment={p.cm} act={act} on={p === fp} />),
    ...sent.filter(x => x.block === i && thread).map(x => <View key={x.t.id}>{thread!(x.t, { gone: i < 0, on: x === ft })}</View>)];
  return <ImageCommentsContext.Provider value={imageComments}><View ref={root} collapsable={false} style={{ gap: READING_GAP, position: "relative" }}>
    {blocks.map((b, i) => <View key={i} ref={v => { views.current[i] = v; }} collapsable={false} {...({ dataSet: { reviewBlock: String(i) } } as object)} style={{ gap: 8, marginTop: i && isHeading(b.source) ? HEADING_AIR : 0 }}>
      {compact
        ? <Pressable accessibilityHint="Long-press to comment on it" delayLongPress={450} onLongPress={() => setOffer(i)}><RichText reading={c} style={style} selectable={Platform.OS === "web"}>{swap(b.source)}</RichText></Pressable>
        : <RichText reading={c} style={style} selectable>{swap(b.source)}</RichText>}
      {offer === i && !composing && <View style={{ flexDirection: "row", gap: 8 }}>
        <Button theme={theme} compact kind="secondary" icon="MessageSquarePlus" title="Comment on this" onPress={() => compose({ quote: { exact: b.plain.slice(0, QUOTE_MAX), prefix: "", suffix: "" }, block: i })} />
        <Button theme={theme} compact kind="ghost" title="Cancel" onPress={() => setOffer(null)} />
      </View>}
      {cards(i)}
      {composing && composing.block === i && !compact && <Composer ctx={ctx} keep={s.key} quote={composing.quote} files={files} onAdd={add} onCancel={() => setComposing(null)} />}
    </View>)}
    {(placed.some(p => p.block < 0) || sent.some(x => x.block < 0)) && <View ref={v => { views.current[-1] = v; }} collapsable={false} style={{ gap: 8 }}>{cards(-1)}</View>}
    {selection && !composing && <CommentHere theme={theme} x={selection.x} y={selection.y} onPress={() => compose(selection)} />}
    {/* Phone: the composer docks at the bottom over the keyboard (Paseo's sheet), the quote trimmable. */}
    {composing && compact && <Modal title="Comment" open onOpenChange={o => { if (!o) setComposing(null); }}>
      <Composer ctx={ctx} keep={s.key} quote={composing.quote} files={files} trimmable onAdd={add} onCancel={() => setComposing(null)} />
    </Modal>}
    {viewing && draw && <ImageViewer image={viewing.image} draw={draw} onClose={() => { const from = viewing.from; setViewing(null); refocus(from); }} />}
  </View></ImageCommentsContext.Provider>;
}

/**
 * The composer for a box on an image (or the whole image), in the viewer: the image's name and where the box is, the
 * words, Add to review (⌘↵) and Cancel; a phone docks it at the bottom. On a numbered box it edits
 * that comment (Save, Delete).
 */
function ImageComposer({ ctx, keep, index, alt, target, docked, comment, act, onDone }: { ctx: Ctx; keep: string; index: number; alt: string; target: DrawTarget; docked: boolean;
  comment: ReviewView["comments"][number] | undefined; act: ReturnType<typeof useReview>["act"]; onDone: () => void }) {
  const { theme } = ctx; const c = theme.colors, tr = useText();
  const { words, was, type, clear, busy, run } = useSaves(act, comment ? wordsKey(comment.id) : `pr-review:${keep}:image`, comment, onDone);
  const go = (now?: true) => { if (!words.trim()) return;
    void (comment ? run({ op: "edit", id: comment.id, body: words.trim(), was, now }, "Not saved")
      : run({ op: "add", image: index, ...(target.box ? { box: target.box } : {}), body: words.trim(), now }, "Comment not added")); };
  const cancel = () => { if (!comment) { clear(); forgetAdds(keep); } onDone(); };
  const name = alt && !/^image$/i.test(alt) ? alt : `Image ${index}`;
  const where = target.box ? `box at ${boxWhere(target.box)}` : "the whole image";
  return <SendScope k={keep} enabled={!!words.trim() && !busy} onSubmit={() => go()} onNow={() => go(true)} compact={docked}
    style={{ gap: 10, padding: docked ? 16 : 12, backgroundColor: c.surface0, borderColor: c.border, borderWidth: docked ? 0 : 1, borderTopWidth: 1, borderRadius: docked ? 0 : 10,
      ...(docked ? { borderTopLeftRadius: 16, borderTopRightRadius: 16 } : {}) }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, borderLeftWidth: 3, borderLeftColor: withAlpha(c.statusWarning, 0.8), paddingLeft: 10 }}>
      <Icon name="Image" size={14} color={c.foregroundMuted} />
      <Text numberOfLines={1} style={{ flex: 1, color: c.foregroundMuted, fontSize: docked ? 14 : 13 }}>{`${name} · ${where}`}</Text>
    </View>
    <Words theme={theme} compact={docked} value={words} onChange={type} ask={comment ? undefined : "Comment on this…"} label="Your comment" busy={busy} onEscape={cancel} />
    <Foot ctx={{ theme, compact: docked }} k={keep} title={tr(comment ? "prs.lines.save" : "prs.lines.add")} off={!words.trim()} busy={busy} onCancel={cancel} onGo={() => go()} onNow={() => go(true)}>
      {comment && <Button theme={theme} compact={docked} kind="ghost" icon="Trash2" title={tr("prs.lines.delete")} disabled={busy} onPress={() => void run({ op: "remove", id: comment.id }, "Not deleted")} />}
    </Foot>
  </SendScope>;
}

/** A quote (or an image's name and area) under "From the description", so it never reads as code or as the comment. */
function QuoteBlock({ c, children, image, muted = false }: { c: Colors; children: string; image?: boolean; muted?: boolean }) {
  const tr = useText();
  return <View style={{ gap: 2, borderLeftWidth: 3, borderLeftColor: withAlpha(muted ? c.foregroundMuted : c.statusWarning, 0.7), paddingLeft: 10, paddingVertical: 2 }}>
    <Text style={{ color: c.foregroundMuted, fontSize: 11, fontWeight: "600", letterSpacing: 0.3, textTransform: "uppercase" }}>{tr("prs.review.fromDescription")}</Text>
    {/* The quoted description is someone's words: it follows Content size, a step under the reading text (invariant 479). */}
    <TextRole role="content"><Text numberOfLines={4} style={{ color: muted ? c.foregroundMuted : c.foreground, fontSize: 14, lineHeight: 20, fontStyle: image ? "normal" : "italic" }}>{fold(children)}</Text></TextRole>
  </View>;
}
/** The quote as a link: a press lands on its text (or image) in the description and marks it (landOn). */
export function QuoteLink({ c, k, id, quote, image, muted }: { c: Colors; k: string; id: string; quote?: string; image?: ImageRef; muted?: boolean }) {
  const tr = useText();
  return <Pressable accessibilityRole="link" accessibilityHint={tr("prs.review.show")} onPress={() => landOn({ key: k, id })}
    style={st => ({ ...focusRing(focused(st), c, true), borderRadius: 4, backgroundColor: hovered(st) ? c.surface1 : "transparent" })}>
    <QuoteBlock c={c} image={!quote} muted={muted}>{quote ?? commentWhere({ image })}</QuoteBlock>
  </Pressable>;
}

/** The field a comment, an answer or a review's words are written in: `least` high, and as tall as its words. `bare`: the box around it is its border. */
export function Words({ theme, compact, value, onChange, ask = "Your comment", label = ask, busy = false, onEscape, onBlur, code, bare, least = 0, autoFocus = true, dictate = true }: { theme: Theme; compact: boolean; value: string; onChange: (v: string) => void; ask?: string | undefined; label?: string; /** What is typed now would go away with what is being kept. */ busy?: boolean; onEscape?: () => void; onBlur?: () => void; code?: boolean; bare?: boolean; least?: number; autoFocus?: boolean; dictate?: boolean }) {
  const c = theme.colors, pad = compact ? 14 : 10, grow = useGrowHeight(value, { min: Math.max(least, 20 + 2 * pad), max: 340, pad: 2 * pad });
  return <DictatedField ref={grow.ref as never} onContentSizeChange={grow.onContentSizeChange} theme={theme} compact={compact} dictate={dictate} multiline editable={!busy} autoFocus={autoFocus} nativeID={code ? "follow-up-line-code" : undefined} spellCheck={!code} value={value} onChangeText={onChange} onBlur={onBlur} placeholder={[ask]} accessibilityLabel={label} onKeyPress={e => { if (e.nativeEvent.key === "Escape") onEscape?.(); }}
    style={{ height: grow.height + 2, borderWidth: bare ? 0 : 1, borderColor: c.border, borderRadius: 6, paddingHorizontal: bare ? 0 : 10, paddingVertical: pad, color: c.foreground, backgroundColor: c.surface0, fontSize: compact ? 16 : code ? 12.5 : 14, lineHeight: 20, textAlignVertical: "top", ...(code ? { fontFamily: MONO } : {}), ...(bare && Platform.OS === "web" ? { outlineStyle: "none" } as object : {}) }} />;
}

/** The composer: the quote in a ruled block, the words, Add to review (⌘↵) and Cancel (Esc). */
function Composer({ ctx, keep, quote, files, onAdd, onCancel, trimmable = false }: { ctx: Ctx; keep: string; quote: Quote; files?: number; onAdd: (q: Quote, words: string, now?: true) => Promise<boolean>; onCancel: () => void; trimmable?: boolean }) {
  const { theme, compact } = ctx; const c = theme.colors; const tr = useText();
  // The words outlive a view rebuild (open-work-survives-a-view-rebuild): kept per PR until added or cancelled.
  const at = composeKey(keep, quote), [words, setWords] = useKept(at, ""); const [busy, setBusy] = useState(false);
  const [exact, setExact] = useState(quote.exact); const [trimming, setTrimming] = useState(false);
  const go = async (now?: true) => { if (!words.trim() || busy) return; setBusy(true); if (await onAdd({ ...quote, exact: exact.trim() || quote.exact }, words.trim(), now) && readKept(at, words) === words) setWords(""); setBusy(false); };
  const cancel = () => { setWords(""); forgetAdds(keep); onCancel(); };
  const actions = <View style={compact ? { padding: 16, paddingTop: 8 } : undefined}><Foot ctx={ctx} k={keep} title={tr("prs.lines.add")} off={!words.trim()} busy={busy} onCancel={cancel} onGo={() => void go()} onNow={() => void go(true)} /></View>;
  const body = <>
    {trimming
      ? <Words theme={theme} compact={compact} value={exact} onChange={setExact} ask="The quoted text" dictate={false} />
      : trimmable ? <Pressable accessibilityRole="button" accessibilityLabel="Trim the quote" onPress={() => setTrimming(true)}><QuoteBlock c={c}>{exact}</QuoteBlock></Pressable>
      : <QuoteBlock c={c}>{exact}</QuoteBlock>}
    <Words theme={theme} compact={compact} value={words} onChange={setWords} ask="Comment on this…" label="Your comment" busy={busy} onEscape={onCancel} />
    {files === 0 && <Text style={text(c, compact).meta}>{tr("prs.review.noFiles")}</Text>}
  </>;
  const scope = (inner: ReactNode) => <SendScope k={keep} enabled={!!words.trim() && !busy} onSubmit={() => void go()} onNow={() => void go(true)} compact={compact} style={{ gap: 8 }}>{inner}</SendScope>;
  // A phone: the composer is the sheet's body, its actions pinned under it (DialogFrame, invariant 43).
  if (compact) return <DialogFrame compact pinOnPhone footer={actions} scope={scope} contentContainerStyle={{ padding: 16, gap: 8 }}>{body}</DialogFrame>;
  return <View style={{ padding: 12, borderWidth: 1, borderColor: c.border, borderRadius: 8, backgroundColor: c.surface1 }}>{scope(<>{body}{actions}</>)}</View>;
}

/** After a delete: a toast whose Undo puts the comment back as it was (its quote or box, its words; its place follows), with what was typed over it and not saved (`typed`, kept at `keyOf` its id: it gets a new one). No answer: Undo is offered again under the same id, so it comes back once. */
export const undoable = (act: ReturnType<typeof useReview>["act"], cm: ReviewView["comments"][number], tr: ReturnType<typeof useText>, keyOf: (id: string) => string, typed: unknown, id = newId({ host: cm.id.split("@")[1] })) => {
  const undo = { label: tr("prs.review.undo"), onPress: () => void act({ ...restoreAct(cm), id }).then(({ review }) => {
    // Its name ends with the computer it is on, which may be another one by now. It may be back since a try without an answer, with newer words typed over it: those stay.
    const name = id.split("@")[0], key = keyOf(review.comments.find(c => c.id.split("@")[0] === name)?.id ?? id); if (readKept(key, null) === null) writeKept(key, typed, null);
  }, e => pushToast("error", errorText(e), [undo])) };
  pushToast("info", tr("prs.review.deleted"), [undo]);
};
/** Whether the computer this review is on sends one comment by itself. */
const useSingle = (k: string) => !!useQueryClient().getQueryData<ReviewView>(reviewKey(k))?.single;
/** The keys of a box with a `Foot`: the one for Send now only where that button is. */
export const SendScope = ({ k, onNow, ...p }: ComponentProps<typeof SubmitScope> & { k: string }) => { const single = useSingle(k); return <SubmitScope {...p} onNow={single ? onNow : undefined} />; };
/** The buttons under words: sent by themselves now, or kept for the review. */
export function Foot({ ctx: { theme, compact }, k, title, off, busy, onCancel, onGo, onNow, children }: { ctx: Pick<Ctx, "theme" | "compact">; k: string; title: string; off: boolean; busy: boolean; onCancel: () => void; onGo: () => void; onNow?: () => void; children?: ReactNode }) {
  const tr = useText(), single = useSingle(k);
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
    {children}<Button theme={theme} compact={compact} kind="ghost" title={tr("prs.lines.cancel")} disabled={busy} onPress={onCancel} /><View style={{ flex: 1 }} />
    {single && onNow && <Button theme={theme} compact={compact} icon="Check" title={tr("prs.lines.now")} keyHint={submitHint().replace("↵", "⇧↵")} disabled={off || busy} onPress={onNow} />}
    <Button theme={theme} compact={compact} kind="primary" title={title} shortcut loading={busy} disabled={off || busy} onPress={onGo} /></View>;
}
export const TextButton = ({ c, title, onPress }: { c: Colors; title: string; onPress: () => void }) => <Pressable accessibilityRole="button" hitSlop={10} onPress={onPress} style={x => ({ ...focusRing(focused(x), c, true), borderRadius: 4 })}><Text style={{ color: c.foregroundMuted, fontSize: 12.5, textDecorationLine: "underline" }}>{title}</Text></Pressable>;
/** Under words that wait: that they aren't sent, or why GitHub didn't take them, and what can still be done with them. On their way by themselves: only Undo. */
export function Waits({ c, k, warn, n, act, children }: { c: Colors; k: string; warn?: string; n: Pick<ReviewView["comments"][number], "id" | "body" | "alone">; act: ReturnType<typeof useReview>["act"]; children: ReactNode }) {
  const tr = useText(), single = useSingle(k), way = n.alone, going = way && way.state !== "returned";
  const link = (title: string, a: Pick<ReviewAct, "op" | "was">) => <TextButton c={c} title={title} onPress={() => void act({ ...a, id: n.id }).catch(e => pushToast("error", tr("prs.lines.failed", { error: errorText(e) })))} />;
  const bad = going ? c.statusSuccess : way ? c.statusDanger : c.statusWarning, said = going ? tr("prs.lines.sending") : way ? tr("prs.lines.refused", { why: way.why! }) : warn;
  return <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
    {/* A long reason wraps in its own lines, on a phone too. */}
    <View style={{ flexDirection: "row", gap: 5, flexShrink: 1 }}><View style={{ height: 18, flexShrink: 0, justifyContent: "center" }}><Icon name={going ? "Check" : said ? "CircleAlert" : "Clock"} size={12} color={bad} /></View><Text style={{ flexShrink: 1, color: bad, fontSize: 12.5, lineHeight: 18, fontWeight: "600" }}>{said ?? tr("prs.lines.goesOut")}</Text></View>
    {going ? way.state === "held" && link(tr("prs.review.undo"), { op: "undo" }) : <>
      {single && !warn && <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}><Icon name="Check" size={13} color={c.foregroundMuted} />{link(tr("prs.lines.now"), { op: "send", was: n.body })}</View>}{children}</>}
  </View>;
}

const wordsKey = (id: string) => `pr-review:edit:${id}`;
/** A comment waiting to be sent, in place under its paragraph: its number, the words, and what can be done with it. */
function PendingCard({ ctx, k, n, comment: cm, act, on }: { ctx: Ctx; k: string; n: number; comment: ReviewView["comments"][number]; act: ReturnType<typeof useReview>["act"]; on: boolean }) {
  const { theme, compact } = ctx; const c = theme.colors; const t = text(c, compact); const tr = useText();
  const [editing, setEditing] = useState(false); const { words, was, type, clear, busy, run } = useSaves(act, wordsKey(cm.id), cm, setEditing);
  const save = (now?: true) => void run({ op: "edit", id: cm.id, body: words.trim(), was, now }, "Not saved");
  return <View nativeID={`follow-up-review-${cm.id}`} accessibilityLabel={`Pending comment ${n}`} style={{ flexDirection: "row", gap: 10, padding: 10, borderWidth: 1, borderColor: on ? c.accent : withAlpha(c.statusWarning, 0.45), borderRadius: 8, backgroundColor: withAlpha(c.statusWarning, 0.06) }}>
    <View style={{ width: 20, height: 20, borderRadius: 10, alignItems: "center", justifyContent: "center", backgroundColor: withAlpha(c.statusWarning, 0.25) }}>
      <Text style={{ color: c.foreground, fontSize: 11, fontWeight: "700" }}>{String(n)}</Text>
    </View>
    <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
      {cm.byName ? <Text style={t.meta}>{`Added by ${cm.byName}`}</Text> : null}
      <QuoteLink c={c} k={k} id={cm.id} quote={cm.quote?.exact} image={cm.image} muted={!cm.found} />
      {!cm.found && <Text style={[t.meta, { color: c.statusWarning }]}>{cm.image ? "This image isn't in the description anymore. It still sends with its image." : "This text isn't in the description anymore. It still sends with its quote."}</Text>}
      {editing
        ? <SendScope k={k} enabled={!!words.trim() && !busy} onSubmit={() => save()} onNow={() => save(true)} compact={compact} style={{ gap: 8 }}>
          <Words theme={theme} compact={compact} value={words} onChange={type} label="Edit your comment" onEscape={() => setEditing(false)} />
          <Foot ctx={ctx} k={k} title={tr("prs.lines.save")} off={!words.trim()} busy={busy} onCancel={() => { clear(); setEditing(false); }} onGo={() => save()} onNow={() => save(true)} />
        </SendScope>
        : <><RichText reading={c} style={t.reading}>{cm.body}</RichText>
          <Waits c={c} k={k} n={cm} act={act}><TextButton c={c} title={tr("prs.lines.edit")} onPress={() => setEditing(true)} /><TextButton c={c} title={tr("prs.lines.delete")} onPress={() => void run({ op: "remove", id: cm.id }, "Not deleted")} /></Waits></>}
    </View>
  </View>;
}

/** Room the page keeps at its end while the bar floats over it. */
export const UNSENT_ROOM = 96;
/** At the bottom of an open PR while comments wait there: how many, the way to each, and Send all. */
export function Unsent({ ctx: { theme, compact }, k, all, onSubmit }: { ctx: Pick<Ctx, "theme" | "compact">; k: string; all: ReviewView["comments"]; onSubmit: () => void }) {
  const c = theme.colors, tr = useText(), at = useRef(-1); if (!all.length) return null;
  const next = () => { const cm = all[at.current = (at.current + 1) % all.length]!, to = placeOfNote(cm); if (to) askLine(k, to); else landOn({ key: k, id: cm.id }); };
  const many = { count: all.length };
  // Its own amber edge, so it stands out from code of any colour; the page ends `UNSENT_ROOM` later under it.
  const bar = <View testID="follow-up-unsent" style={{ flexDirection: "row", alignItems: "center", gap: 10, maxWidth: "100%", backgroundColor: c.surface1, borderColor: c.statusWarning,
    ...(compact ? { minHeight: 56, paddingLeft: 16, paddingRight: 8, borderTopWidth: 1.5 } : { ...floating(c), minHeight: 48, paddingLeft: 14, paddingRight: 8, borderWidth: 1.5, borderColor: c.statusWarning, borderRadius: 12 }) }}>
    <Icon name="Clock" size={compact ? 16 : 15} color={c.statusWarning} />
    <Text style={{ flexShrink: 1, color: c.foreground, fontSize: 14, fontWeight: "600" }}>{tr("prs.lines.bar", many)}</Text>
    {!compact && <Text style={{ color: c.foregroundMuted, fontSize: 13 }}>{tr("prs.lines.barAlso", many)}</Text>}
    {compact && <View style={{ flex: 1 }} />}
    <View style={{ flexDirection: "row", gap: 6, marginLeft: compact ? 0 : 6 }}><Button theme={theme} compact={compact} icon={compact ? undefined : "ArrowDown"} title={tr("prs.lines.next")} onPress={next} />
      <Button theme={theme} compact={compact} icon={compact ? undefined : "Send"} title={tr("prs.lines.sendAll", many)} onPress={onSubmit} /></View>
  </View>;
  return compact ? bar : <View pointerEvents="box-none" style={{ position: "absolute", left: 20, right: 20, bottom: 20, alignItems: "center", zIndex: 9 }}>{bar}</View>;
}

// ---------- the pane's Approve, split, and the review box ----------

export type ReviewTarget = { key: string; repo: string; headSha: string; url: string; mine: boolean; review: boolean; open: boolean };

/**
 * The pane's review button: Approve while nothing is written (one click, the page's own approve), its chevron (▾)
 * for Request changes… and Comment…; with something written it reads "Approve…" and opens the review box.
 */
export function ReviewButton({ ctx, pr, approve, dock = false, open, setOpen, busy = false }: { ctx: Ctx; pr: ReviewTarget; approve: (() => void) | null; dock?: boolean;
  open: ReviewEvent | null; setOpen: (e: ReviewEvent | null) => void; busy?: boolean }) {
  const { theme } = ctx; const c = theme.colors;
  const { on, review, waits, act } = useReview(pr);
  const [menu, setMenu] = useState(false);
  if (!on) return approve ? <Button theme={theme} compact={dock} kind="primary" icon="Check" title="Approve" grow={dock} disabled={busy} onPress={approve} /> : null;
  const written = waits.length > 0 || !!review?.summary.trim();
  const main = !approve
    ? <Button theme={theme} compact={dock} kind="primary" icon="MessageSquare" title="Comment…" grow={dock} onPress={() => setOpen(startEvent(pr))} />
    : <Button theme={theme} compact={dock} kind="primary" icon="Check" title={written ? "Approve…" : "Approve"} grow={dock} disabled={busy} onPress={() => written ? setOpen("approve") : approve()} />;
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 2, ...(dock ? { flex: 1 } : {}) }}>
    <View style={dock ? { flex: 1 } : undefined}>{main}</View>
    <View style={{ position: "relative" }}>
      <IconButton theme={theme} compact={dock} icon="ChevronDown" label="More ways to review" onPress={() => setMenu(true)} />
      {menu && <FloatingSurface width={220} onClose={() => setMenu(false)} role="menu" label="Review" style={{ backgroundColor: c.surface0, borderWidth: 1, borderColor: c.border, borderRadius: 8, padding: 4 }}>
        {(["request_changes", "comment", ...(written && approve ? ["approve" as const] : [])] as ReviewEvent[]).map(e => <Pressable key={e} accessibilityRole="menuitem" onPress={() => { setMenu(false); setOpen(e); }}
          style={st => ({ ...focusRing(focused(st), c, true), ...menuItemRow(dock), paddingHorizontal: 10, minHeight: dock ? 44 : 32, borderRadius: 6, backgroundColor: hovered(st) ? c.surface1 : "transparent" })}>
          <MenuItemContent theme={theme} touch={dock} glyph={e === "approve" ? "Check" : e === "comment" ? "MessageSquare" : "FileDiff"} label={`${EVENT_LABEL[e]}…`} />
        </Pressable>)}
      </FloatingSurface>}
    </View>
    {open && (dock
      ? <Modal title="Submit review" open onOpenChange={o => { if (!o) setOpen(null); }}><Modal.Content contentContainerStyle={{ padding: 16, gap: 12 }}><ReviewBox ctx={{ ...ctx, compact: true }} pr={pr} review={review} act={act} start={open} onClose={() => setOpen(null)} /></Modal.Content></Modal>
      : <FloatingSurface width={440} onClose={() => setOpen(null)} label="Submit review" style={{ backgroundColor: c.surface0, borderWidth: 1, borderColor: c.border, borderRadius: 10, padding: 14, gap: 12, maxHeight: 640 }}>
        <ReviewBox ctx={ctx} pr={pr} review={review} act={act} start={open} onClose={() => setOpen(null)} />
      </FloatingSurface>)}
  </View>;
}

/** Words of a review's box the worker doesn't have yet, and those they were typed over: kept until they are saved, also when nobody answers or the app closes. A review session shows them and takes them along. */
export type KeptSummary = { words: string; seen: string[] };
export const summaryKey = (k: string) => `pr-review:${k}:summary`;
/** The review box: each pending comment (a click goes to it), the Summary, the three verdicts, Submit, Discard review. */
export function ReviewBox({ ctx, pr, review, act, start, onClose }: { ctx: Ctx; pr: ReviewTarget; review: ReviewView | undefined; act: ReturnType<typeof useReview>["act"]; start: ReviewEvent; onClose: () => void }) {
  const { theme, compact } = ctx; const c = theme.colors; const tr = useText(); const t = text(c, compact);
  const [event, setEvent] = useState<ReviewEvent>(start);
  // The newest there is: `review` hears of a save's answer a moment later, and in between the box would be empty.
  const there = (useQueryClient().getQueryData<ReviewView>(reviewKey(pr.key)) ?? review)?.summary ?? "", at = summaryKey(pr.key);
  const [mine, setMine] = useKept<KeptSummary | null>(at, null), summary = mine?.words ?? there, setSummary = (words: string) => setMine({ words, seen: mine?.seen ?? [there] });
  // Written elsewhere since: both are kept, one under the other.
  useEffect(() => {
    if (!mine || !there) return;
    const had = mine.seen.includes(there); if (had ? there === mine.words : there.includes(mine.words.trim())) setMine(null); else if (!had) setMine({ words: `${there}\n\n${mine.words}`, seen: alsoTold(mine.seen, there) });
  }, [there]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Saves or sends them; only the words that went are cleared. */
  const say = async (a: Pick<ReviewAct, "op" | "event" | "shown">) => {
    const seen = alsoTold(mine?.seen ?? [there], summary); if (mine) setMine({ words: summary, seen });
    const out = await act({ ...a, summary, seen }); if (!out.unseen && readKept(at, mine)?.words === summary) setMine(null); return out;
  };
  const [busy, setBusy] = useState(false); const [discarding, setDiscarding] = useState(false);
  const comments = unsent(review?.comments ?? []); const onGithub = review?.onGithub ?? 0;
  const why = (e: ReviewEvent) => reviewRefusal({ key: pr.key, event: e, mine: pr.mine, open: pr.open, pinned: "", head: "", comments: comments.length, onGithub, summary });
  const saveSummary = () => { if (mine) void say({ op: "summary" }).catch(e => pushToast("error", tr("prs.lines.failed", { error: errorText(e) }))); };
  const submit = async () => {
    if (busy || why(event)) return;
    if (unadded(pr.key, comments, tr)) { saveSummary(); onClose(); return; }
    setBusy(true);
    try {
      const out = await say({ op: "submit", event, shown: comments.map(cm => cm.id) });
      onClose();
      const open = [{ label: `Open on ${changeNoun([pr.repo]).site}`, onPress: () => ctx.openLink(out.sent?.url ?? pr.url) }];
      // GitLab: the comments went but the approval didn't (a push since): say both, never "Approved" (invariant 410).
      if (out.sent?.warning) pushToast("error", out.sent.warning, open);
      else pushToast("success", sentWords(pr.key, out.sent?.event ?? event, out.sent?.comments ?? comments.length), open);
    } catch (e) { pushToast("error", errorText(e)); }
    finally { setBusy(false); }
  };
  const jump = (cm: ReviewView["comments"][number]) => { const at = placeOfNote(cm); onClose(); if (at) askLine(pr.key, at); else landOn({ key: pr.key, id: cm.id }); };
  return <SubmitScope enabled={!busy && !why(event)} onSubmit={() => void submit()} compact={compact} style={{ gap: 12 }}>
    {comments.length > 0 && <View style={{ gap: 6 }}>
      {comments.map((cm, i) => <Pressable key={cm.id} accessibilityRole="button" accessibilityLabel={`Comment ${i + 1}: ${cm.body}`} onPress={() => jump(cm)}
        style={st => ({ ...focusRing(focused(st), c, true), flexDirection: "row", gap: 8, padding: 8, borderRadius: 6, backgroundColor: hovered(st) ? c.surface1 : "transparent" })}>
        <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: "700", width: 14 }}>{String(i + 1)}</Text>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12, fontStyle: cm.quote ? "italic" : "normal" }}>{commentWhere(cm)}</Text>
          <Text numberOfLines={2} style={t.body}>{cm.body}</Text>
        </View>
      </Pressable>)}
    </View>}
    {onGithub > 0 && <Text style={t.meta}>{startedOn(pr.repo, onGithub)}</Text>}
    <Words theme={theme} compact={compact} value={summary} onChange={setSummary} onBlur={saveSummary} ask="Summary (optional)" least={72} autoFocus={false} />
    <View accessibilityRole="radiogroup" style={{ gap: 4 }}>
      {REVIEW_EVENTS.map(e => { const no = e === "comment" ? null : why(e); const on = event === e;
        return <Pressable key={e} accessibilityRole="radio" aria-checked={on} disabled={!!no} onPress={() => setEvent(e)}
          style={st => ({ ...focusRing(focused(st), c, true), flexDirection: "row", alignItems: "center", gap: 8, minHeight: compact ? 44 : 30, paddingHorizontal: 6, borderRadius: 6, opacity: no ? 0.55 : 1, backgroundColor: hovered(st) && !no ? c.surface1 : "transparent" })}>
          <View style={{ width: 14, height: 14, borderRadius: 7, borderWidth: 2, borderColor: on ? c.accent : c.border, alignItems: "center", justifyContent: "center" }}>{on && <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.accent }} />}</View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ color: c.foreground, fontSize: 13, fontWeight: on ? "600" : "400" }}>{EVENT_LABEL[e]}</Text>
            {no && <Text style={t.meta}>{no}</Text>}
          </View>
        </Pressable>; })}
    </View>
    {event !== "approve" && why(event) && <Text style={[t.meta, { color: c.statusWarning }]}>{why(event)}</Text>}
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
      <Button theme={theme} compact={compact} kind="primary" icon="Send" title="Submit" loading={busy} shortcut disabled={busy || !!why(event)} onPress={() => void submit()} />
      <View style={{ flex: 1 }} />
      {(comments.length > 0 || !!review?.summary) && (discarding
        ? <><Button theme={theme} compact={compact} kind="ghost" title="Keep" onPress={() => setDiscarding(false)} />
          <Button theme={theme} compact={compact} kind="danger" title={`Discard ${comments.length} ${comments.length === 1 ? "comment" : "comments"}`} onPress={() => { void act({ op: "discard" }).then(() => { const now = readKept(at, mine); if (now && now.words !== mine?.words) return setDiscarding(false); setMine(null); onClose(); }, e => pushToast("error", errorText(e))); }} /></>
        : <Button theme={theme} compact={compact} kind="ghost" title="Discard review" onPress={() => setDiscarding(true)} />)}
    </View>
  </SubmitScope>;
}

// ---------- a sent review read back (Conversation, invariant 386) ----------

/**
 * One image section of a sent review: the image as the description loaded it, with Follow-up's box drawn where its
 * marker says, then the words. An image that didn't load is its name.
 */
export function BoxedImage({ c, src, alt, box }: { c: Colors; src: string | null; alt: string; box?: { x: number; y: number; w: number; h: number } }) {
  const [aspect, setAspect] = useState(16 / 9);
  const [w, setW] = useState(0);
  const width = Math.min(360, w || 360); const height = width / aspect;
  if (!src) return <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}><Icon name="Image" size={13} color={c.foregroundMuted} /><Text style={{ color: c.foregroundMuted, fontSize: 13 }}>{alt || "Image"}</Text></View>;
  return <View onLayout={e => setW(e.nativeEvent.layout.width)} style={{ alignSelf: "stretch" }}>
    <View accessibilityLabel={box ? `${alt || "Image"}, a box at ${boxWhere(box)}` : alt || "Image"} style={{ width, height, borderRadius: 6, overflow: "hidden", borderWidth: 1, borderColor: c.border }}>
      <Image source={{ uri: src }} accessibilityIgnoresInvertColors resizeMode="contain" style={{ width: "100%", height: "100%" }}
        onLoad={e => { const s = (e?.nativeEvent as { source?: { width?: number; height?: number } } | undefined)?.source; if (s?.width && s?.height) setAspect(s.width / s.height); }} />
      {box && <View pointerEvents="none" style={{ position: "absolute", left: box.x * width, top: box.y * height, width: box.w * width, height: box.h * height, borderWidth: 2, borderColor: c.statusWarning, borderRadius: 2 }} />}
    </View>
  </View>;
}

/**
 * A sent review's body: Follow-up's own sections drawn back (the box on its image; a quote still in the description
 * jumps to its place), anything else as Markdown.
 */
export function ReviewBodyView({ c, style, body, description, shown, k }: { c: Colors; style: object; body: string; description: string; shown: Record<string, string>; k: string }) {
  const sections = useMemo(() => reviewSections(body), [body]); const tr = useText();
  const text = useMemo(() => descriptionText(description), [description]);
  return <View style={{ gap: READING_GAP }}>
    {sections.map((sec, i) => {
      if (sec.kind === "box") return <View key={i} style={{ gap: 6 }}>
        <BoxedImage c={c} src={shown[sec.src] ?? shown[sec.at] ?? null} alt={sec.alt} box={shown[sec.src] ? sec.box : undefined} />
        <RichText reading={c} style={style}>{sec.words}</RichText>
      </View>;
      if (sec.kind === "quote") {
        const there = locateQuote(text, { exact: sec.quote }) >= 0;
        return <View key={i} style={{ gap: 6 }}>
          <Pressable accessibilityRole="link" accessibilityHint={tr("prs.review.show")} onPress={() => landOn({ key: k, quote: sec.quote })}
            style={st => ({ ...focusRing(focused(st), c, true), borderRadius: 4, backgroundColor: hovered(st) ? c.surface1 : "transparent" })}>
            <QuoteBlock c={c} muted={!there}>{sec.quote}</QuoteBlock>
          </Pressable>
          <RichText reading={c} style={style}>{sec.words}</RichText>
        </View>;
      }
      return <RichText key={i} reading={c} style={style}>{bodyMarkdown(sec.markdown)}</RichText>;
    })}
  </View>;
}
