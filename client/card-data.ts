import { createContext, useEffect, useRef, useState, type RefObject } from "react";
import { Image, PixelRatio, Platform, type View } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRoutedRpc as useRpc } from "./fleet";
import { useJoinedRpc } from "./joined-reads";
import { cardActRpc, cardMediaRpc, cardsRpc } from "../shared/contracts";
import type { Card } from "../shared/cards";
import { smallWidth } from "../shared/card-view";
import { MediaReads } from "./media-reads";

/**
 * What the view reads for the cards agents show (docs/cards.md): `follow.cards` once per change of the workspace's own
 * list of them (`shownCards`, which moves its updatedAt), never a poll; media bytes by hash through `follow.card-media`,
 * only for pictures on or near the screen, a few at a time, thumbnails as small versions, kept in memory for this session
 * (client/media-reads.ts), so a scroll or a re-render never asks again.
 */
export type ViewCard = Card & { freshness: { kind: "live" | "updated" | "stale" | "old"; label: string }; summary: string; contents: string; question: string | null };
export type ShownStamp = readonly { id: string; updatedAt: string; keep?: boolean }[] | undefined;

export const cardsKey = (workspaceId: string) => ["follow-up", "cards", workspaceId] as const;
const stampOf = (shown: ShownStamp) => (shown ?? []).map(s => `${s.id}@${s.updatedAt}${s.keep ? "+" : ""}`).join(",");

/** The workspace's cards. `shown` is the workspace's list of them: no list, no read. */
export function useCards(workspaceId: string, shown: ShownStamp, enabled = true) {
  const read = useJoinedRpc(cardsRpc);
  const stamp = stampOf(shown);
  const query = useQuery({
    queryKey: [...cardsKey(workspaceId), stamp], queryFn: async () => {
      const v = await read({ workspaceId });
      // Known before the cards draw: a picture nobody has read yet keeps its height, so nothing below it moves later.
      for (const [hash, [width, height]] of Object.entries(v.sizes ?? {})) sizes.set(hash, { width, height });
      return v as { cards: ViewCard[]; removed: { id: string; title: string; removedAt: string }[] };
    },
    enabled: enabled && !!workspaceId && !!shown?.length, staleTime: 60_000, refetchOnWindowFocus: false, placeholderData: prev => prev,
  });
  return { cards: shown?.length ? query.data?.cards ?? [] : [], pending: !!shown?.length && query.isPending, error: query.error as Error | null, refetch: query.refetch };
}

/** The ⋯ menu's actions: remove, undo, keep, unkeep. Re-reads the cards after. */
export function useCardAct(workspaceId: string) {
  const act = useRpc(cardActRpc);
  const cache = useQueryClient();
  return async (id: string, action: "remove" | "undo" | "keep" | "unkeep") => {
    const out = await act({ workspaceId, id, action });
    if (!out.ok) throw new Error(out.message);
    void cache.invalidateQueries({ queryKey: cardsKey(workspaceId) });
    return out;
  };
}

// ---------- media ----------

type Size = { width: number; height: number };
/** One line for every picture on the page (client/media-reads.ts); a video is held only while it plays (never kept). */
const media = new MediaReads();
const sizes = new Map<string, Size>();
const WIDTHS = [undefined, 960, 480] as const;
const mediaKey = (hash: string, width?: number) => `${hash}@${width ?? "full"}`;
/** Pictures this far outside the view are read ahead, so a scroll meets them drawn. */
const NEAR = "400px";

type NearObserver = new (cb: (entries: { isIntersecting: boolean }[]) => void, o: object) => { observe(el: unknown): void; disconnect(): void };
/**
 * Whether the element has been in the view, or near it; once true it stays. It looks which element the ref holds after
 * every draw (a thumbnail with no picture yet has none), never through a ref function: hover-title.ts hands a new one on
 * at each draw, and setting state from it would draw forever. Without a browser's observer (the phone app): true.
 */
export function useNear(ref: RefObject<unknown>): boolean {
  const Observer = Platform.OS === "web" ? (globalThis as { IntersectionObserver?: NearObserver }).IntersectionObserver : undefined;
  const [near, setNear] = useState(!Observer);
  useEffect(() => {
    if (near || !ref.current) return;
    const seen = new Observer!(entries => { if (entries.some(e => e.isIntersecting)) setNear(true); }, { rootMargin: NEAR, scrollMargin: NEAR });
    seen.observe(ref.current); return () => seen.disconnect();
  });
  return near;
}

/** The width a picture is read at for a box this wide on this screen; undefined: the full picture. */
export const widthFor = (box: number) => smallWidth(box, PixelRatio.get());

/**
 * One image as a data URI (and its own size), or why not. `hash` null: nothing to read. `width`: a thumbnail's smaller
 * version (`widthFor`). `enabled` false (not near the screen yet) reads nothing. A larger picture shows the thumbnail
 * that is here already until its own arrives.
 */
export function useMediaData(workspaceId: string, hash: string | null, { width, enabled = true }: { width?: 480 | 960; enabled?: boolean } = {}): { uri: string | null; size: Size | null; error: string | null } {
  const read = useRpc(cardMediaRpc);
  const [state, setState] = useState<{ uri: string | null; error: string | null }>({ uri: null, error: null });
  useEffect(() => {
    if (!hash || !enabled) return;
    let live = true, whole = false;
    const show = (uri: string) => {
      if (!live) return;
      setState({ uri, error: null });
      if (!sizes.has(hash)) Image.getSize(uri, (w, h) => { sizes.set(hash, { width: w, height: h }); if (live) setState(s => ({ ...s })); }, () => undefined);
    };
    // Largest first: one before this width that is here already serves as well, one after it stands in.
    const here = WIDTHS.map(w => media.peek(mediaKey(hash, w))), mine = WIDTHS.indexOf(width);
    const larger = here.slice(0, mine).find(Boolean);
    const held = larger ? { promise: larger, release() {} } : media.hold(mediaKey(hash, width), async () => {
      // A host with an older Follow-up knows no smaller versions and refuses the word: it sends the full picture.
      const full = () => read({ workspaceId, hash }), r = await (width ? read({ workspaceId, hash, width }).catch(full) : full());
      return `data:${r.mime};base64,${r.data}`;
    });
    void here.slice(mine + 1).find(Boolean)?.then(uri => { if (!whole) show(uri); });
    held.promise.then(uri => { whole = true; show(uri); }, e => { if (live) setState({ uri: null, error: e instanceof Error ? e.message : String(e) }); });
    return () => { live = false; held.release(); };
  }, [workspaceId, hash, width, enabled]); // eslint-disable-line react-hooks/exhaustive-deps
  return { ...state, size: sizes.get(hash!) ?? null };
}

/** A video's bytes, read when it is played (never ahead), as an object URL on the web. */
export async function readVideo(read: (input: { workspaceId: string; hash: string }) => Promise<{ mime: string; data: string }>, workspaceId: string, hash: string): Promise<string> {
  const r = await read({ workspaceId, hash });
  const g = globalThis as unknown as { atob?: (s: string) => string; Blob?: new (parts: unknown[], o: { type: string }) => unknown; URL?: { createObjectURL(b: unknown): string } };
  if (Platform.OS === "web" && g.atob && g.Blob && g.URL?.createObjectURL) {
    const bin = g.atob(r.data); const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return g.URL.createObjectURL(new g.Blob([bytes], { type: r.mime }));
  }
  return `data:${r.mime};base64,${r.data}`;
}

// ---------- going to a card ----------

/**
 * Where a card is on screen, so a question's "below" row, the header's spec link and Needs you's line can take the
 * developer to it: scrolled into view on desktop, opened full screen (the card's own screen) on a phone or when it
 * isn't on screen.
 */
type Mounted = { node: unknown };
const mounted = new Map<string, Mounted[]>();
const key = (workspaceId: string, cardId: string) => `${workspaceId}:${cardId}`;
export function registerCard(workspaceId: string, cardId: string, entry: Mounted): () => void {
  const k = key(workspaceId, cardId);
  mounted.set(k, [...(mounted.get(k) ?? []), entry]);
  return () => { const left = (mounted.get(k) ?? []).filter(e => e !== entry); if (left.length) mounted.set(k, left); else mounted.delete(k); };
}
let openLarge: ((workspaceId: string, cardId: string) => void) | null = null;
/** index.client.tsx: opens the card's own screen (Open large, and a phone's tap). */
export function bindOpenLarge(open: ((workspaceId: string, cardId: string) => void) | null) { openLarge = open; }
export const canOpenLarge = () => !!openLarge;
export function openCardLarge(workspaceId: string, cardId: string): void { openLarge?.(workspaceId, cardId); }

type DomEl = { getClientRects?(): { length: number }; scrollIntoView?(o: object): void; checkVisibility?(): boolean };
const drawnNode = (workspaceId: string, id: string) => (mounted.get(key(workspaceId, id)) ?? []).map(e => e.node as DomEl | null).find(n => n?.getClientRects?.().length && (n.checkVisibility?.() ?? true));
/** Takes the developer to a card: scrolls to a copy on screen (desktop web), else opens it large. */
export function goToCard(workspaceId: string, cardId: string, compact: boolean): void {
  if (!compact && Platform.OS === "web") {
    const on = drawnNode(workspaceId, cardId);
    if (on?.scrollIntoView) { on.scrollIntoView({ block: "start", behavior: "smooth" }); return; }
  }
  openCardLarge(workspaceId, cardId);
}

/** A Needs-you question as a place `revealQuestion` scrolls to (the same registry as cards, keyed `question:<id>`). */
export function useQuestionTarget(workspaceId: string, questionId: string) {
  const ref = useRef<View>(null);
  useEffect(() => registerCard(workspaceId, `question:${questionId}`, { node: ref.current }), [workspaceId, questionId]);
  return ref;
}
/**
 * Scrolls to a question in a Follow-up view that is opening (a chat's question card, invariant 195): it waits up to
 * `REVEAL_WAIT_MS` for the view to draw it, then scrolls it to the middle (web). Elsewhere the view opening is the move.
 */
export const REVEAL_WAIT_MS = 3000;
export function revealQuestion(workspaceId: string, questionId: string): void {
  if (Platform.OS !== "web") return;
  const started = Date.now();
  const look = () => {
    const on = drawnNode(workspaceId, `question:${questionId}`);
    if (on?.scrollIntoView) { on.scrollIntoView({ block: "center", behavior: "smooth" }); return; }
    if (Date.now() - started < REVEAL_WAIT_MS) setTimeout(look, 150);
  };
  setTimeout(look, 0);
}

/** The card a screen is showing (Open large): its question's "below" row would point at the card it is docked under, so it skips it. */
export const CardHere = createContext<string | null>(null);
