import { createContext, createElement, Fragment, memo, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import { Platform, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollView as NativeScrollView } from "react-native";
import { Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { usePrRpc } from "./prs-fleet";
import { AfterDelay, SkeletonText, skeletonColor, Spinner } from "./motion";
import { Pressable, Text } from "./text";
import { Button, errorText, focusRing, IconButton } from "./kit";
import { isLight, readable, withAlpha, type Colors } from "./theme";
import { useKept } from "./kept";
import { useText } from "./i18n";
import { STABLE_GUTTER } from "./scroll-gutter";
import { scaleSize, useTypeScale } from "./type-scale";
import { CHANGE_ICON, ChangeCounts, changeTone, CodeText, linePainter, MONO, SYNTAX, type DetailCtx } from "./pr-code";
import { prLinesRpc, prPatchRpc, prViewedRpc } from "../shared/contracts";
import { changeNoun } from "../shared/forge";
import type { PrSubject } from "../shared/pr-subject";
import type { TreeRow } from "../shared/file-tree";
import { fileName, gutterDigits, hangingIndent, patchLines, PATCHES_PER_READ, type PatchLine, type PrFile, type PrPatch, type ReviewThread } from "../shared/pr-inbox";
import { ALL_PATCH_LINES, CHUNK_ROWS, chunkHeights, diffRows, GAP_H, guessedHeight, inBand, LINE_H, openMore, type DiffLayout, type DiffRow } from "../shared/diff-rows";
import { hangThreads, stepThread, threadHeight, type Hung, type Spot } from "../shared/line-threads";
import { asThread, BOX, isMine, NOTE, pickLines, sideOf } from "../shared/line-notes";
import { CodeSelection } from "./code-selection";
import { FRONT } from "./list-keys";
import { HOLD_MS, HOLD_PX, useLinePress, type LineWriting } from "./line-press";
import { askDone, landOn, threadOn, typingIn, useAsked, useThreadSteps } from "./thread-keys";
import { FILL } from "./full-window";

/**
 * Files' All view (invariant `all-files-read-in-one-scroll`): every file's diff under the last one, as Graphite's Files
 * page reads, with the file tree pinned beside them when there is room. 2026-12-27, Tom: "Add an option to see all the
 * files expanded, like graphite does" / "the files on the top left are sorta pinned and always shown, while the user
 * scrolls down".
 *
 * Only the rows near the screen are drawn. The rest is boxes of the height those rows will have (shared/diff-rows.ts),
 * in the page's own flow, so the browser pins the headers and the tree (position: sticky) and holds the scroll still
 * when a diff lands above it. Patches are read a few files at a time as they come near, from the one page the worker
 * keeps (invariant 331).
 */

/** What the pane gives Files: the height of its held tabs, and the whole page's width (absent: no list to put aside). */
export type FilesRoom = { /** A review session reads All, whatever view is kept. */ all?: boolean; held: number; full?: boolean; setFull?: (full: boolean) => void; /** A phone app's scroll feed (no DOM there). */ onScroll?: (hear: () => void) => () => void; scroller?: { current: unknown } };
export const FilesRoomContext = createContext<FilesRoom>({ held: 0 });

const WEB = Platform.OS === "web";
export const TREE_W = 248;
/** No browser scroll anchoring: the view holds the reader's place itself. */
const STILL = { overflowAnchor: "none" } as object;
const TREE_GAP = 16, TREE_ROW = 26, HEAD_H = 38, FILE_GAP = 12, PAD_END = 8;
/** The tree stands beside the diffs from this width; two sides from this width of diff (about 48 columns each: a 1440 window with Paseo's
 *  own sidebar open still reads side by side once Files has the whole page). */
export const TREE_FROM = 860, SPLIT_FROM = 780;
/** Drawn past the screen's edges, and read ahead of it (px). */
const DRAW_AHEAD = 700, READ_AHEAD = 2400;
/** Lines an arrow on a bar opens. */
const SOME = 20;

/** A 12 px monospace column's width, measured once. */
let column = 0;
function columnWidth(): number {
  if (!column && WEB) {
    const g = web.document.createElement("canvas").getContext("2d");
    if (g) { g.font = `12px ${MONO}`; column = g.measureText("0".repeat(100)).width / 100; }
  }
  return column || 7.23;
}

/** The little of the DOM this needs (the client is typed without it). */
type Dom = { parentElement: Dom | null; children: ArrayLike<Dom>; isConnected: boolean; clientHeight: number; scrollTop: number; getBoundingClientRect(): { top: number; bottom: number }; querySelector(s: string): Dom | null; closest(s: string): Dom | null; addEventListener: Listen; removeEventListener: Listen };
type Listen = (type: string, hear: () => void, o?: { passive: boolean }) => void;
type Web = { document: { documentElement: Dom; createElement(tag: "canvas"): { getContext(kind: "2d"): { font: string; measureText(t: string): { width: number } } | null } }; getComputedStyle(el: Dom): { overflowY: string }; addEventListener: Listen; removeEventListener: Listen };
const web = globalThis as unknown as Web;
const dom = (v: unknown) => v as Dom | null;
/** A scroller's top edge in the web. */
const edge = (sc: Dom) => sc === web.document.documentElement ? 0 : sc.getBoundingClientRect().top;
function scrollerOf(el: Dom): Dom {
  for (let p = el.parentElement; p; p = p.parentElement) if (/auto|scroll/.test(web.getComputedStyle(p).overflowY)) return p;
  return web.document.documentElement;
}

/** Where the query cache keeps a file's whole patch: what is put there is drawn with no read (a page that reads ahead). */
export const patchAllKey = (s: { key: string; headSha?: string | null; base?: string | undefined }, path: string) => ["follow-up", "pr-patch-all", s.key, s.headSha, s.base, path] as const;

type Drawn = { path: string; patch: PrPatch; layout: DiffLayout; /** A new or deleted file: one side, one number. */ sole: boolean; /** How far its lines' tint runs (px): to its longest line, at least half way. */ tint: number; cols: number; lineH: number; /** The code's font size. */ size: number; width: number; digits: number; open: OpenLines; lines: PatchLine[]; rows: DiffRow[]; heights: number[]; gutter: number; cut: number };
/** A file's threads (invariant `threads-stand-on-their-line`): by the chunk and row they stand under, and those at its top, as tall as they last measured. */
type Talk = { d: Drawn | null; list: readonly ReviewThread[]; chunks: Map<number, Map<number, Hung>>; about: Map<number, number>; top: readonly ReviewThread[]; topH: number };
/** Draws a thread that stands in the code: `hidden` when its line isn't shown, `top` at the head of its file. */
export type DrawThread = (t: ReviewThread, at: "line" | "hidden" | "top") => ReactNode;
const ThreadContext = createContext<DrawThread>(() => null);
const WriteContext = createContext<LineWriting | null>(null);
/** A diff that says it is of another commit than the PR's: its line numbers are that one's. */
export const offHead = (p: PrPatch, s: { headSha?: string | null }) => !!p.head && !!s.headSha && p.head !== s.headSha;
const NONE: readonly ReviewThread[] = [];
type Counts = { /** Open threads. */ open: number; /** The developer's own comments that wait for the review. */ waits: number };
type OpenLines = (from: number, to: number) => Promise<void>;
const sum = (a: readonly number[], from = 0, to = a.length) => { let n = 0; for (let i = from; i < to; i++) n += a[i]!; return n; };

export function FilesAll({ ctx, s, files, tree, filter, layout: wanted, width, closed, onFolder, more, threads = NONE, thread = () => null, writing = null }: {
  ctx: DetailCtx; s: PrSubject; /** In the tree's order, filtered. */ files: readonly PrFile[]; tree: readonly TreeRow[]; filter: ReactNode;
  layout: DiffLayout; width: number; closed: ReadonlySet<string>; onFolder: (path: string) => void; more?: ReactNode;
  /** The PR's threads on its code, and how one draws. */ threads?: readonly ReviewThread[]; thread?: DrawThread; /** Comments can be written on the lines. */ writing?: LineWriting | null;
}) {
  const { theme, compact } = ctx; const c = theme.colors;
  const room = useContext(FilesRoomContext);
  const ratio = useTypeScale();
  const lineH = scaleSize(LINE_H, ratio);
  const colW = columnWidth() * scaleSize(12, ratio) / 12;
  const beside = !compact && width >= TREE_FROM;
  const diffW = width - (beside ? TREE_W + TREE_GAP : 0) - 2;
  const sides: DiffLayout = wanted === "split" && !compact && diffW >= SPLIT_FROM ? "split" : "one";
  const read = usePrRpc(prPatchRpc);
  const client = useQueryClient();
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const root = useRef<View>(null);
  const boxes = useRef(new Map<string, View>());
  const [folded, setFolded] = useKept<readonly string[]>(`prs:${s.key}:files-folded`, []);
  const foldedSet = useMemo(() => new Set(folded), [folded]);
  // GitHub's Viewed marks (invariant `viewed-is-githubs-mark`): the pane's read brought them; asked again on opening and
  // on coming back to the window, since a mark made on github.com moves nothing else. A viewed file starts folded.
  const toast = useToast(); const tr = useText();
  const mark = usePrRpc(prViewedRpc);
  const marksKey = ["follow-up", "pr-viewed", s.key, s.headSha];
  const marks = useQuery({ queryKey: marksKey, queryFn: () => mark({ key: s.key }), enabled: files.some(f => f.viewed !== undefined), refetchOnWindowFocus: true, retry: false }).data?.viewed;
  const shut = (f: PrFile) => foldedSet.has(f.path) || viewedOf(f, marks) === true && !foldedSet.has(OPEN + f.path);
  /** Folded or open by hand; null: as its mark says. */
  const setFold = (path: string, to: boolean | null) => setFolded(was => [...was.filter(p => p !== path && p !== OPEN + path), ...to === null ? [] : [to ? path : OPEN + path]]);
  // The screen's band over the diffs, in px from the first file's top. A phone app without a scroll feed draws it all.
  const band = useRef({ from: 0, to: WEB || room.onScroll ? 1200 : Infinity });
  const [current, setCurrent] = useState<string | null>(null);
  const [screen, setScreen] = useState(0);
  const failed = useRef(new Map<string, string>());
  const drawn = useRef(new Map<string, Drawn>());
  /** Puts unchanged lines into a file's patch: the worker sends it whole with every line opened so far (also those still on their way). */
  const readLines = usePrRpc(prLinesRpc);
  const waiting = useRef(new Map<string, Set<readonly [number, number]>>());
  const openLines = async (path: string, from: number, to: number) => {
    let mine = waiting.current.get(path); if (!mine) waiting.current.set(path, mine = new Set());
    const p = await openMore(mine, [from, to], () => patchOf(path)?.open, open => readLines({ key: s.key, path, open: open as [number, number][] }));
    if (!p) return;
    // Kept under the head it is of: the worker may have read a push this page hasn't.
    client.setQueryData(patchAllKey({ ...s, headSha: p.head ?? s.headSha }, path), p); patches.current.set(path, p);
    if (alive.current) redraw();
  };

  const cacheKey = (path: string) => patchAllKey(s, path);
  // Read out of the query cache once a file: a scroll asks for every file's, every frame.
  const patches = useRef(new Map<string, PrPatch>());
  const patchOf = (path: string) => {
    let p = patches.current.get(path);
    if (!p && (p = client.getQueryData<PrPatch>(cacheKey(path)))) patches.current.set(path, p);
    return p;
  };
  // A new or deleted file has one side only, so it takes the whole width: beside it would stand an empty half.
  const oneSided = (f: PrFile) => f.change === "added" || f.change === "removed";
  const plan = (f: PrFile): Drawn | null => {
    const sole = oneSided(f), layout = sole ? "one" : sides;
    const patch = patchOf(f.path); if (!patch?.patch) return null;
    const was = drawn.current.get(f.path);
    if (was && was.patch === patch && was.layout === layout && was.lineH === lineH && was.width === diffW) return was;
    // With lines opened it is drawn whole: the worker bounds what an ask adds.
    const max = patch.open ? Infinity : ALL_PATCH_LINES, cut = Math.max(0, patch.patch.split("\n").length - max);
    const lines = was?.patch === patch ? was.lines : patchLines(patch.patch, max);
    const digits = Math.max(gutterDigits(lines, "old"), gutterDigits(lines, "new"));
    const gutter = Math.ceil((layout === "one" && !compact && !sole ? 2 * digits + 1 : digits) * colW) + 34;
    const cols = Math.floor(((layout === "split" ? diffW / 2 : diffW) - gutter - PAD_END) / colW);
    const rows = diffRows(lines, layout, sole || cut ? undefined : patch.total ?? null);
    const tint = sole ? Math.max(diffW / 2, gutter + PAD_END + colW * lines.reduce((n, l) => Math.max(n, l.text.length + 3 * (l.text.split("\t").length - 1)), 0)) : 0;
    const next: Drawn = { path: f.path, tint, open: (from, to) => openLines(f.path, from, to), patch, layout, sole, cols, lineH, size: scaleSize(12, ratio), width: diffW, digits, lines, rows, gutter, heights: chunkHeights(rows, lines, cols, hangCap(cols)).map(h => h * lineH / LINE_H), cut };
    drawn.current.set(f.path, next);
    return next;
  };
  const byFile = useMemo(() => { const m = new Map<string, ReviewThread[]>(); for (const t of threads) m.set(t.path, [...m.get(t.path) ?? [], t]); return m; }, [threads]);
  const talks = useRef(new Map<string, Talk>());
  /** Where a file's threads stand. Its chunks' heights take in about how tall they are, until a chunk says so itself. */
  const talkOf = (f: PrFile, d: Drawn | null): Talk | null => {
    const list = byFile.get(f.path) ?? NONE, was = talks.current.get(f.path);
    if (!list.length && !was || !d && !patchOf(f.path) && !failed.current.has(f.path)) return null;
    if (was && was.d === d && was.list.length === list.length && list.every((t, i) => t === was.list[i])) return was;
    const { at, top } = hangThreads(d?.rows ?? [], d?.lines ?? [], list), next: Talk = { d, list, chunks: new Map(), about: new Map(), top, topH: 0 };
    const tall = (ts: readonly ReviewThread[], w: number) => ts.length ? 16 + ts.reduce((n, t) => n + threadHeight(t, w) + 8, 0) : 0;
    next.topH = was && top.length && top.map(t => t.id).join() === was.top.map(t => t.id).join() ? was.topH : tall(top, diffW); // the box says its height only when that changes
    if (d) {
      for (const [row, h] of at) {
        const k = Math.floor(row / CHUNK_ROWS), w = d.layout === "split" ? diffW / 2 : diffW;
        let m = next.chunks.get(k); if (!m) next.chunks.set(k, m = new Map());
        m.set(row, h);
        next.about.set(k, (next.about.get(k) ?? 0) + (d.layout === "split" ? Math.max(tall(h.old, w), tall(h.new, w)) : tall([...h.old, ...h.new], w)));
      }
      if (was?.d === d) for (const [k, h] of was.about) d.heights[k]! -= h;
      for (const [k, h] of next.about) d.heights[k] = Math.max(0, d.heights[k]! + h);
    }
    talks.current.set(f.path, next);
    return next;
  };
  const bodyOf = (f: PrFile, d: Drawn | null) => shut(f) ? 0 : d ? sum(d.heights) + (d.cut ? 36 : 0) : patchOf(f.path) || failed.current.has(f.path) ? 44 : guessedHeight(f.additions, f.deletions, sides) * lineH / LINE_H;

  /** Where every file stands and what of it is near the screen. */
  const place = () => {
    const { from, to } = band.current, pen = WEB ? typingIn() : null;
    let top = 0; let at: string | null = files[0]?.path ?? null;
    const out = files.map(f => {
      const d = plan(f), talk = talkOf(f, d), body = bodyOf(f, d), mine = top, lead = HEAD_H + (shut(f) ? 0 : talk?.topH ?? 0);
      // What is being written in stays on the page, however far the reader scrolls.
      const on = pen && body && talk ? [...talk.chunks].find(([, rows]) => [...rows.values()].some(h => [...h.old, ...h.new].some(t => t.id === pen)))?.[0] : undefined;
      const near = on !== undefined || !!pen && !!talk?.top.some(t => t.id === pen) || mine < to + DRAW_AHEAD && mine + lead + body > from - DRAW_AHEAD;
      let [a, b] = d && near && body ? inBand(d.heights, mine + lead, from - DRAW_AHEAD, to + DRAW_AHEAD) : [0, 0];
      if (on !== undefined) [a, b] = b > a ? [Math.min(a, on), Math.max(b, on + 1)] : [on, on + 1];
      if (mine <= from + room.held + FILE_GAP) at = f.path; // the gap forgives fractions of a pixel that add up over a long diff
      top += lead + body + 2 + FILE_GAP;
      return { f, d, talk, tall: lead + body + 2, body, near, a, b, wanted: mine < to + READ_AHEAD && top > from - READ_AHEAD };
    });
    return { out, at };
  };
  const placed = place();
  const signature = (p: ReturnType<typeof place>) => p.out.map(x => x.near ? `${x.a}-${x.b}` : "").join();
  const shown = useRef(""); shown.current = signature(placed);

  // One read at a time, nearest the top of the screen first; each brings a dozen files from the page the worker keeps.
  const reading = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  /** GitHub's diff was still another commit's: read again until it is this one's. */
  const later = (path: string, tries = 0) => {
    if (tries < 6) setTimeout(() => { if (alive.current) void read({ key: s.key, path }).then(({ also: _, ...p }) => {
      if (!alive.current) return; if (p.error || offHead(p, s)) { later(path, tries + 1); return; }
      client.setQueryData(cacheKey(path), p); patches.current.set(path, p); redraw();
    }, () => later(path, tries + 1)); }, 4000 * (tries + 1));
  };
  const fetchNear = async () => {
    if (reading.current) return;
    const need = place().out.filter(x => x.wanted && !patchOf(x.f.path) && !failed.current.has(x.f.path) && !shut(x.f));
    const start = need.findIndex(x => x.near);
    const paths = need.slice(Math.max(0, start)).concat(need.slice(0, Math.max(0, start))).slice(0, PATCHES_PER_READ).map(x => x.f.path);
    if (!paths.length) return;
    reading.current = true;
    try {
      const { also, ...first } = await read({ key: s.key, path: paths[0]!, ...(paths.length > 1 ? { also: paths.slice(1) } : {}) });
      for (const p of [first, ...also ?? []]) if (p.error) failed.current.set(p.path, p.error); else { client.setQueryData(cacheKey(p.path), p); if (offHead(p, s)) later(p.path); }
    } catch (error) { for (const p of paths) failed.current.set(p, errorText(error)); }
    reading.current = false;
    if (alive.current) redraw();
  };
  // After every draw: whatever the new band wants and nobody has read yet.
  useEffect(() => { void fetchNear(); });

  // The scroll: move the band; draw only when another chunk comes near, name the file in view when it changes.
  const hear = useRef<() => void>(() => {});
  const moved = (from: number, height: number) => {
    band.current = { from, to: from + height };
    const next = place();
    if (signature(next) !== shown.current) redraw();
    setCurrent(next.at); setScreen(height);
    if (WEB) note(next.at);
  };
  /**
   * The reader's place: the piece of the file under the held line, and where it stands. A draw that changes heights
   * above it (diffs landing) puts it back before the frame shows. The browser's own scroll anchoring is off here (`STILL`):
   * it moves the page for some of those heights and not others, and its move reads as the reader's own scroll.
   */
  const hold = useRef<{ box: Dom; el: Dom; top: number; boxTop: number; scroll: number } | null>(null);
  const note = (path: string | null) => {
    const sc = scroller.current, box = dom(path && boxes.current.get(path));
    hold.current = null;
    if (!sc || !box) return;
    const line = edge(sc) + room.held + FILE_GAP, boxTop = box.getBoundingClientRect().top;
    if (boxTop > line) return; // above the files: the page's own content leads
    let el = box, top = boxTop;
    for (let i = 1; i < box.children.length; i++) { const y = box.children[i]!.getBoundingClientRect().top; if (y > line + HEAD_H) break; el = box.children[i]!; top = y; }
    hold.current = { box, el, top, boxTop, scroll: sc.scrollTop };
  };
  useLayoutEffect(() => {
    setCurrent(placed.at); // a height measured late moves the plan, not the page: no scroll says so
    const h = hold.current, sc = scroller.current;
    if (!h || !sc || !h.box.isConnected) return;
    const [el, was] = h.el.isConnected ? [h.el, h.top] : [h.box, h.boxTop];
    const off = el.getBoundingClientRect().top - (was - (sc.scrollTop - h.scroll));
    if (Math.abs(off) > 0.5) { sc.scrollTop += off; hear.current(); }
  });
  hear.current = () => {
    if (!root.current) return;
    if (WEB) {
      const el = dom(root.current)!, sc = scroller.current ??= scrollerOf(el);
      moved(edge(sc) - el.getBoundingClientRect().top, sc.clientHeight);
    } else (room.scroller?.current as View | null)?.measureInWindow((_x, top, _w, h) => root.current?.measureInWindow((_rx, y) => moved(top - y, h)));
  };
  const scroller = useRef<Dom | null>(null);
  useLayoutEffect(() => {
    const go = () => hear.current();
    if (!WEB) { go(); return room.onScroll?.(go); }
    const sc = scroller.current = scrollerOf(dom(root.current)!);
    const on = sc === web.document.documentElement ? web : sc;
    on.addEventListener("scroll", go, { passive: true }); web.addEventListener("resize", go);
    go();
    return () => { on.removeEventListener("scroll", go); web.removeEventListener("resize", go); };
  }, [room.onScroll]);

  /** Puts a file's header right under the held tabs, at once: a long glide would draw everything on its way. */
  const goTo = (path: string) => {
    const box = dom(boxes.current.get(path)), sc = scroller.current;
    if (box && sc) { sc.scrollTop += box.getBoundingClientRect().top - edge(sc) - room.held; hear.current(); }
  };
  // N and Shift N (client/thread-keys.ts): the thread they go to may stand in a file that is folded, not read or not
  // drawn yet, so every draw on the way brings it nearer. The reader's own scroll or press ends that.
  const goal = useRef<Spot | null>(null), pen = useRef(false);
  const boxOf = (id: string) => dom(root.current)?.querySelector(`[id="follow-up-line-${id}"]`) ?? null;
  const spots = (): Spot[] => {
    let top = 0; const from = dom(root.current)!.getBoundingClientRect().top;
    return place().out.flatMap(({ f, d, talk, tall }) => {
      const y = top + HEAD_H, at = (ts: readonly ReviewThread[], y: number) => ts.map(t => { const el = boxOf(t.id); return { id: t.id, path: f.path, open: !t.resolved && t.id !== BOX, y: el ? el.getBoundingClientRect().top - from : y }; });
      top += tall + FILE_GAP;
      if (!talk) return at(byFile.get(f.path) ?? NONE, y);
      return [...at(talk.top, y), ...[...talk.chunks].sort(([a], [b]) => a - b).flatMap(([k, rows]) => [...rows].sort(([a], [b]) => a - b).flatMap(([, h]) => at([...h.old, ...h.new], y + talk.topH + sum(d!.heights, 0, k))))];
    });
  };
  // The next PR of a review session is drawn out of sight on the same page: the keys aren't for it.
  useThreadSteps(() => { const el = dom(root.current); return el?.closest('[aria-hidden="true"]') ? null : el?.closest(FRONT) ?? scroller.current; }, by => {
    const all = spots(), on = goal.current?.id ?? threadOn(), to = stepThread(all, on, band.current.from + room.held + HEAD_H, by); if (!to) return;
    goal.current = to; lines.clear(true); const f = files.find(x => x.path === to.path)!; if (shut(f)) setFold(to.path, false); redraw();
  }, () => { goal.current = null; });
  // What was asked for elsewhere on the page (a verdict's list, "What you wrote last time") is gone to the same way.
  const asked = useAsked(s.key), found = asked && threads.find(t => t.id === asked.id), there = found && files.find(f => f.path === found.path);
  useEffect(() => {
    if (!found || !there) return;
    goal.current = { id: found.id, path: found.path, open: true, y: 0 }; pen.current = !!asked.write; askDone(); if (shut(there)) setFold(there.path, false); redraw();
  }, [asked, !there]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const to = goal.current, sc = scroller.current; if (!to || !sc) return;
    const el = boxOf(to.id), under = edge(sc) + room.held + HEAD_H, box = el?.getBoundingClientRect();
    const top = box?.top ?? dom(root.current)!.getBoundingClientRect().top + (spots().find(x => x.id === to.id)?.y ?? 0);
    // Four lines of the code above it stay in view.
    if (!box || top < under || box.bottom > edge(sc) + sc.clientHeight - 8) { const was = sc.scrollTop; sc.scrollTop += top - under - 4 * lineH; if (sc.scrollTop !== was) hear.current(); }
    if (el) { goal.current = null; landOn(to.id, c.accent, pen.current); pen.current = false; }
  });
  const lines = useLinePress(root, writing, { compact, walks: !!room.all, accent: c.accent, ink: c.accentForeground, tint: withAlpha(c.accent, 0.16), lines: path => drawn.current.get(path)?.lines,
    screen: () => { const sc = scroller.current!, top = edge(sc); return { top: top + room.held + HEAD_H, bottom: top + sc.clientHeight }; }, scroll: by => { scroller.current!.scrollTop += by; hear.current(); } });
  // Handlers that keep their identity, so a scroll's draw touches only what came near.
  const actions = useRef({ fold: (_: PrFile) => {}, view: (_: PrFile) => {}, jump: (_: string) => {}, retry: () => {} });
  actions.current.jump = path => { if (files.some(f => f.path === path && shut(f))) setFold(path, false); goTo(path); };
  actions.current.retry = () => { failed.current.clear(); redraw(); };
  /** Folded from its middle, a file's header is at the held line and stays there; the next file follows it. */
  const stay = (path: string) => {
    const box = dom(boxes.current.get(path)), sc = scroller.current;
    if (box && sc && box.getBoundingClientRect().top < edge(sc) + room.held) requestAnimationFrame(() => goTo(path));
  };
  actions.current.fold = f => { const to = !shut(f); setFold(f.path, to); if (to) stay(f.path); };
  actions.current.view = f => {
    const was = viewedOf(f, marks), to = was !== true;
    const put = (v: typeof was) => client.setQueryData<{ viewed: Marks }>(marksKey, m => ({ viewed: { ...m?.viewed, [f.path]: v! } }));
    void client.cancelQueries({ queryKey: marksKey }); // a read on its way knows nothing of this press
    put(to); setFold(f.path, null); redraw(); if (to) stay(f.path); // drawn by this press: the cache tells its readers a frame later
    mark({ key: s.key, path: f.path, viewed: to }).catch(e => { put(was); toast.error(tr("prs.files.notMarked", { error: errorText(e) })); });
  };
  const [fold] = useState(() => (f: PrFile) => actions.current.fold(f));
  const [view] = useState(() => (f: PrFile) => actions.current.view(f));
  const [jump] = useState(() => (path: string) => actions.current.jump(path));
  const [retry] = useState(() => () => actions.current.retry());
  const [boxRef] = useState(() => (path: string, v: View | null) => { if (v) boxes.current.set(path, v); else boxes.current.delete(path); });

  const talkers = useMemo(() => new Map([...byFile].map(([p, ts]) => [p, { open: ts.filter(t => !t.resolved && !isMine(t)).length, waits: ts.filter(t => t.id.startsWith(NOTE) && !(t as ReturnType<typeof asThread>).sending).length }])), [byFile]);
  const diffs = <WriteContext.Provider value={writing}><ThreadContext.Provider value={thread}><View ref={root} testID="follow-up-pr-files-all" {...{ dataSet: { ...(threads.some(t => !t.resolved && t.id !== BOX) ? { threads: "" } : {}), ...(writing ? { write: "" } : {}) } } as object} style={{ flex: 1, minWidth: 0 }}>
    {placed.out.map(({ f, d, talk, tall, body, near, a, b }) => <FileDiff key={f.path} ctx={ctx} file={f} drawn={d} talk={talk} tall={near ? 0 : tall} body={body} near={near} from={a} to={b} folded={shut(f)} viewed={viewedOf(f, marks)} held={room.held}
      why={d ? null : patchOf(f.path)?.why ?? null} error={failed.current.get(f.path) ?? null} url={s.url} site={changeNoun([s.repo]).site} onFold={fold} onView={view} onRetry={retry} boxRef={boxRef} />)}
    {more}
    {writing && !compact && <CodeSelection root={root} on={writing} theme={ctx.theme} lines={path => drawn.current.get(path)?.lines} clear={lines.clear} />}
  </View></ThreadContext.Provider></WriteContext.Provider>;
  if (!beside) return <View style={{ gap: 8, ...STILL }}>{filter}{diffs}</View>;
  return <View style={{ flexDirection: "row", gap: TREE_GAP, alignItems: "flex-start", ...STILL }}>
    <View style={{ width: TREE_W, gap: 8, ...(WEB ? { position: "sticky", top: room.held + 8, maxHeight: Math.max(240, screen - room.held - 16) } as object : {}) }}>
      {filter}
      <PinnedTree ctx={ctx} rows={tree} marks={marks} talkers={talkers} closed={closed} current={current ?? placed.at} onFolder={onFolder} onFile={jump} />
    </View>
    {diffs}
  </View>;
}

/** Columns a wrapped line may hang by, less in a narrow side, so its rest keeps room. */
const hangCap = (cols: number) => Math.min(40, Math.floor(cols / 3));

/** The tree beside the diffs: calm rows, the file in view marked and kept in sight, a scroll of its own. */
const PinnedTree = memo(function PinnedTree({ ctx, rows, marks, talkers, closed, current, onFolder, onFile }: { ctx: DetailCtx; rows: readonly TreeRow[]; marks?: Marks; talkers: ReadonlyMap<string, Counts>; closed: ReadonlySet<string>; current: string | null; onFolder: (p: string) => void; onFile: (p: string) => void }) {
  const list = useRef<NativeScrollView>(null); const seen = useRef({ y: 0, h: 0 });
  const index = rows.findIndex(r => r.kind === "file" && r.path === current);
  useEffect(() => {
    const top = index * TREE_ROW, { y, h } = seen.current;
    if (index >= 0 && h && (top < y || top + TREE_ROW > y + h)) list.current?.scrollTo({ y: Math.max(0, top - h / 2), animated: false });
  }, [index]);
  return <ScrollView ref={list as never} testID="follow-up-pr-files-pinned" style={[STABLE_GUTTER, { flexShrink: 1 }]} scrollEventThrottle={32} onLayout={(e: LayoutChangeEvent) => { seen.current.h = e.nativeEvent.layout.height; }} onScroll={(e: NativeSyntheticEvent<NativeScrollEvent>) => { seen.current.y = e.nativeEvent.contentOffset.y; }}>
    {rows.map(r => <TreeLine key={`${r.kind}:${r.path}`} ctx={ctx} r={r} open={!closed.has(r.path)} on={r.kind === "file" && r.path === current} seen={r.kind === "file" && viewedOf(r.file, marks) === true} talk={r.kind === "file" && talkers.get(r.path)?.open || 0} waits={r.kind === "file" && talkers.get(r.path)?.waits || 0} onFolder={onFolder} onFile={onFile} />)}
  </ScrollView>;
});
/** One row, drawn again only when it changes: a tick or a scroll into the next file never redraws the whole tree. */
const TreeLine = memo(function TreeLine({ ctx, r, open, on, seen, talk, waits, onFolder, onFile }: { ctx: DetailCtx; r: TreeRow; open: boolean; on: boolean; seen: boolean; /** Its open threads, and the developer's comments that wait. */ talk: number; waits: number; onFolder: (p: string) => void; onFile: (p: string) => void }) {
  const c = ctx.theme.colors, folder = r.kind === "folder"; const tr = useText();
  return <Pressable accessibilityRole="button" accessibilityLabel={tr(folder ? "prs.files.folder" : "prs.files.goTo", { path: r.path }) + (seen ? `, ${tr("prs.files.viewed")}` : "") + (talk ? `, ${tr("prs.files.openThreads", { count: talk })}` : "") + (waits ? `, ${tr("prs.lines.waiting", { count: waits })}` : "")} {...(folder ? { "aria-expanded": open } : { "aria-current": on ? "true" : undefined })} onPress={() => folder ? onFolder(r.path) : onFile(r.path)}
    style={state => ({ ...focusRing((state as { focused?: boolean }).focused, c, true), flexDirection: "row", alignItems: "center", gap: 6, height: TREE_ROW, opacity: seen ? 0.55 : 1, paddingLeft: 8 + r.depth * 12, paddingRight: 8, borderRadius: 6,
      backgroundColor: on ? withAlpha(c.foreground, isLight(c) ? 0.08 : 0.12) : (state as { hovered?: boolean }).hovered ? withAlpha(c.foreground, 0.05) : "transparent" })}>
    <Icon name={(folder ? open ? "FolderOpen" : "Folder" : CHANGE_ICON[r.file.change]) as never} size={13} color={folder ? c.foregroundMuted : changeTone(r.file, c)} />
    <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 12.5, color: folder ? c.foregroundMuted : c.foreground, fontWeight: on ? "600" : "400" }}>{r.label}</Text>
    {talk > 0 && <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}><Icon name="MessageSquare" size={11} color={c.foregroundMuted} /><Text style={{ fontSize: 12, fontVariant: ["tabular-nums"], color: c.foregroundMuted }}>{`${talk}`}</Text></View>}
    <WaitCount c={c} n={waits} />
    {!folder && <ChangeCounts c={c} f={r.file} />}
  </Pressable>;
});

/** How many of the developer's comments wait for the review. */
export const WaitCount = ({ c, n }: { c: Colors; n: number }) => n > 0 ? <View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}><Icon name="Clock" size={11} color={c.statusWarning} /><Text style={{ fontSize: 12, fontVariant: ["tabular-nums"], color: c.statusWarning }}>{`${n}`}</Text></View> : null;

type Marks = Record<string, boolean | "changed">;
/** A file's mark: what was read or pressed since, else what came with the file. */
const viewedOf = (f: PrFile, marks?: Marks) => marks?.[f.path] ?? f.viewed;
/** Before a path in the folded list: opened by hand though viewed. */
const OPEN = "open:";

type FileDiffProps = { ctx: DetailCtx; file: PrFile; drawn: Drawn | null; talk: Talk | null; /** The whole box's height while it isn't drawn. */ tall: number; body: number; near: boolean; from: number; to: number; folded: boolean; viewed: PrFile["viewed"]; held: number; why: string | null; error: string | null; url: string; site: string;
  onFold: (f: PrFile) => void; onView: (f: PrFile) => void; onRetry: () => void; boxRef: (path: string, v: View | null) => void };
/** One file: its header, held at the top while its diff scrolls, and the chunks near the screen between two boxes. */
const FileDiff = memo(function FileDiff({ ctx, file: f, drawn: d, talk, tall, body, near, from, to, folded, viewed, held, why, error, url, site, onFold, onView, onRetry, boxRef }: FileDiffProps) {
  const { theme, compact } = ctx; const c = theme.colors; const tr = useText();
  const { dir, name } = fileName(f.path);
  const ref = useMemo(() => (v: View | null) => boxRef(f.path, v), [boxRef, f.path]);
  if (!near) return <View ref={ref} style={{ height: tall, marginBottom: FILE_GAP, borderWidth: 1, borderColor: c.border, borderRadius: 8 }} />;
  return <View ref={ref} testID="follow-up-pr-file" {...{ dataSet: { path: f.path } } as object} style={{ marginBottom: FILE_GAP, borderWidth: 1, borderColor: c.border, borderRadius: 8, ...(WEB ? { overflow: "clip" } as object : { overflow: "hidden" }) }}>
    <View style={{ ...(WEB ? { position: "sticky", top: held, zIndex: 2 } as object : {}), flexDirection: "row", height: HEAD_H, backgroundColor: c.surface1, borderBottomWidth: folded ? 0 : 1, borderBottomColor: c.border }}>
    <Pressable accessibilityRole="button" aria-expanded={!folded} accessibilityLabel={tr("prs.files.heard", { path: f.path, change: f.change, added: f.additions, removed: f.deletions })} onPress={() => onFold(f)}
      style={state => ({ ...focusRing((state as { focused?: boolean }).focused, c, true), flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 7, paddingHorizontal: 10, backgroundColor: (state as { hovered?: boolean }).hovered ? c.surface2 : undefined })}>
      <Icon name={folded ? "ChevronRight" : "ChevronDown"} size={13} color={c.foregroundMuted} />
      {/* The folder gives way first: a narrow header keeps the file's name whole. */}
      <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center" }}>
        {!!dir && <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, fontSize: 13, color: c.foregroundMuted }}>{dir}</Text>}
        <Text numberOfLines={1} style={{ flexShrink: dir.length > 60 ? 0 : 0.01, fontSize: 13, fontWeight: "600", color: c.foreground, marginRight: 10 }}>{name}</Text>
        <ChangeCounts c={c} f={f} />
      </View>
      {viewed === "changed" && !compact && <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12, color: c.statusWarning }}>{tr("prs.files.viewedChanged")}</Text>}
    </Pressable>
    {viewed !== undefined && <Pressable accessibilityRole="checkbox" aria-checked={viewed === "changed" ? "mixed" : viewed} accessibilityLabel={`${tr(viewed === "changed" ? "prs.files.viewedChanged" : "prs.files.viewed")}, ${f.path}`} onPress={() => onView(f)}
      style={state => ({ ...focusRing((state as { focused?: boolean }).focused, c, true), flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 10, backgroundColor: (state as { hovered?: boolean }).hovered ? c.surface2 : undefined })}>
      <Icon name={viewed === "changed" ? "SquareMinus" : viewed ? "SquareCheck" : "Square"} size={14} color={viewed === "changed" ? c.statusWarning : viewed ? c.accent : c.foregroundMuted} />
      <Text style={{ fontSize: 12.5, color: viewed === true ? c.foreground : c.foregroundMuted }}>{tr("prs.files.viewed")}</Text>
    </Pressable>}
    </View>
    {!folded && !!talk?.top.length && <View onLayout={e => { talk.topH = e.nativeEvent.layout.height; }}><Said c={c} at="top" threads={talk.top} /></View>}
    {folded ? null : d ? <>
      <View style={{ height: sum(d.heights, 0, from) }} />
      {Array.from({ length: to - from }, (_, i) => <Chunk key={from + i} c={c} d={d} talk={talk?.chunks.get(from + i)} index={from + i} compact={compact} />)}
      <View style={{ height: sum(d.heights, to) }} />
      {d.cut > 0 && <Pressable accessibilityRole="link" onPress={() => ctx.openLink(`${url}/files`)} style={{ height: 36, justifyContent: "center", paddingHorizontal: 10 }}>
        <Text style={{ color: c.foregroundMuted, fontSize: 12.5 }}>{`${tr("prs.files.moreLines", { count: d.cut })} · `}<Text style={{ color: readable(c.accent, c) }}>{tr("prs.files.openOn", { site })}</Text></Text>
      </Pressable>}
    </> : <View style={{ height: body, paddingHorizontal: 10, paddingVertical: 8, overflow: "hidden" }}>
      {error ? <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        <Text numberOfLines={1} style={{ flexShrink: 1, color: c.statusDanger, fontSize: 12.5 }}>{tr("prs.files.failed", { error })}</Text>
        <Button theme={theme} compact={compact} kind="ghost" icon="RotateCw" title={tr("common.retry")} onPress={onRetry} />
      </View>
        : why ? <Text style={{ color: c.foregroundMuted, fontSize: 12.5, lineHeight: 26 }} numberOfLines={1}>{why}</Text>
        : <AfterDelay><SkeletonText lines={Math.min(10, Math.max(1, Math.floor((body - 16) / LINE_H)))} lineHeight={LINE_H} color={skeletonColor(c)} widths={["58%", "36%", "64%"]} label={tr("prs.files.reading")} /></AfterDelay>}
    </View>}
  </View>;
});

/** An empty side, hatched so it reads as nothing there and never as blank lines. The stripes meet from row to row. */
const hatch = (c: Colors): object => { const ink = withAlpha(c.foreground, isLight(c) ? 0.07 : 0.06); return WEB ? { backgroundImage: `repeating-linear-gradient(135deg, ${ink} 0px, ${ink} 1px, transparent 1px, transparent ${LINE_H * Math.SQRT1_2 / 2}px)` } : { backgroundColor: ink }; };

/**
 * A row's boxes. On the web they are plain elements that inherit the chunk's font: a screen of side-by-side code is
 * thousands of them, and react-native-web's View and Text each cost several times a plain one to mount mid-scroll.
 */
const el = (key: number | string, style: object, ...kids: ReactNode[]) => createElement(WEB ? "div" : View as never, { key, style } as never, ...kids);
const ROW = { display: "flex", flexDirection: "row" }, SIDE = { ...ROW, flex: 1, minWidth: 0 };
/** A line's code on the web: wrapped lines hang under its indent, as CodeText draws it elsewhere. */
// Paseo's page sets a font on every element, so the code's own is named wherever text stands.
function webCode(text: string, cap: number, paint: ReturnType<typeof linePainter>): ReactNode {
  const { columns, rest } = hangingIndent(text, 4, cap), w = `${columns}ch`, at = text.length - rest.length;
  const whole = at === columns && !text.includes("\t"); // plain spaces: the first line starts back at the edge by itself
  return el("code", { fontFamily: MONO, flex: 1, minWidth: 0, paddingRight: PAD_END, whiteSpace: "pre-wrap", overflowWrap: "break-word", ...(columns ? { paddingLeft: w, ...(whole ? { textIndent: `-${w}` } : {}) } : {}) },
    columns && !whole ? createElement("span", { key: "lead", style: { fontFamily: MONO, display: "inline-block", verticalAlign: "top", width: w, marginLeft: `-${w}`, overflow: "hidden", whiteSpace: "pre" } }, text.slice(0, at)) : null,
    ...[paint ? paint(whole ? 0 : at, text.length) : whole ? text : rest].flat(), text ? null : " ");
}
/** The bar over unchanged lines the patch leaves out: a press shows them all; where many are, its arrows show some from either end. */
function Gap({ c, r, height, open }: { c: Colors; r: DiffRow & { kind: "gap" }; height: number; open: OpenLines }) {
  const tr = useText();
  const [state, setState] = useState<{ error?: string } | null>(null); // {}: reading
  const end = r.from + (r.hidden ?? SOME) - 1, many = r.hidden !== null && r.hidden > 2 * SOME, busy = !!state && !state.error;
  const show = (from: number, to: number) => { if (!busy) { setState({}); open(from, to).then(() => setState(null), e => setState({ error: errorText(e) })); } };
  const arrow = (icon: string, label: string, from: number) => many && <IconButton theme={{ colors: c } as DetailCtx["theme"]} icon={icon} label={label} onPress={() => show(from, from + SOME - 1)} />;
  return <View style={{ height, overflow: "hidden", flexDirection: "row", alignItems: "center", backgroundColor: withAlpha(c.foregroundMuted, isLight(c) ? 0.08 : 0.1) }}>
    {r.from > 1 && arrow("ArrowDown", tr("prs.files.downLines", { count: SOME }), r.from)}
    {r.line >= 0 && arrow("ArrowUp", tr("prs.files.upLines", { count: SOME }), end - SOME + 1)}
    <Pressable accessibilityRole="button" onPress={() => show(r.from, end)} style={s => ({ ...focusRing((s as { focused?: boolean }).focused, c, true), flex: 1, minWidth: 0, height, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 10, backgroundColor: (s as { hovered?: boolean }).hovered ? withAlpha(c.foreground, 0.05) : undefined })}>
      {busy ? <Spinner color={c.foregroundMuted} /> : <Icon name="ChevronsUpDown" size={12} color={c.foregroundMuted} />}
      <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12, color: state?.error ? c.statusDanger : c.foregroundMuted }}>{state?.error ? tr("prs.files.failed", state as { error: string }) : r.hidden ? tr("prs.files.unchanged", { count: r.hidden }) : tr("prs.files.below")}</Text>
      {!!r.where && <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontFamily: MONO, fontSize: 11.5, color: c.foregroundMuted }}>{r.where}</Text>}
    </Pressable>
  </View>;
}
/** Threads where they stand in the code: across it, on a ground of their own. */
function Said({ c, at, threads }: { c: Colors; at: "line" | "hidden" | "top"; threads: readonly ReviewThread[] }) {
  const draw = useContext(ThreadContext);
  return <View style={{ ...(WEB ? { whiteSpace: "normal" } as object : {}), gap: 8, padding: 8, borderTopWidth: at === "top" ? 0 : 1, borderBottomWidth: 1, borderColor: c.border, backgroundColor: c.surface1 }}>
    {threads.map(t => <View key={t.id} style={{ width: "100%", maxWidth: 760 }}>{draw(t, at)}</View>)}
  </View>;
}
/** A finger held still on a line, in the phone app: the view under it scrolls and selects as before. */
function useHold() {
  const held = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  const stop = () => { clearTimeout(held.current?.timer); held.current = null; };
  type Touch = { nativeEvent: { pageX: number; pageY: number } };
  return (go: () => void) => ({
    onTouchStart: (e: Touch) => { stop(); held.current = { timer: setTimeout(() => { stop(); go(); }, HOLD_MS), x: e.nativeEvent.pageX, y: e.nativeEvent.pageY }; },
    onTouchMove: (e: Touch) => { const h = held.current; if (h && Math.hypot(e.nativeEvent.pageX - h.x, e.nativeEvent.pageY - h.y) > HOLD_PX) stop(); }, onTouchEnd: stop, onTouchCancel: stop,
  });
}
/** CHUNK_ROWS rows. Says its real height back, so the box that stands in for it later is exactly as tall. */
const Chunk = memo(function Chunk({ c, d, talk, index, compact }: { c: Colors; d: Drawn; talk?: Map<number, Hung>; index: number; compact: boolean }) {
  const write = useContext(WriteContext), touch = useHold();
  const light = isLight(c);
  const palette = light ? SYNTAX.light : SYNTAX.dark, wash = (tone: string) => withAlpha(tone, light ? 0.12 : 0.2);
  const ink: Record<string, string | undefined> = { add: c.statusSuccess, del: c.statusDanger };
  const cap = hangCap(d.cols);
  const start = index * CHUNK_ROWS;
  const code = { fontFamily: MONO, fontSize: 12, lineHeight: LINE_H };
  const empty = { flex: 1, ...hatch(c) };
  /** `held`: with the offer to comment under it. The browser's page is painted instead (`useLinePress`). */
  const line = (i: number, side: "old" | "new" | "both", held = false) => {
    const l = d.lines[i]!; const tone = ink[l.kind];
    const paint = linePainter(l.text, d.patch.marks?.[i], d.patch.changed?.[i], palette, tone ? withAlpha(tone, light ? 0.3 : 0.42) : null);
    const number = side === "both" ? compact || d.sole ? `${l.new ?? l.old}` : `${pad(l.old, d)} ${pad(l.new, d)}` : `${side === "old" ? l.old : l.new}`;
    const said = `${number} ${l.kind === "add" ? "+" : l.kind === "del" ? "−" : " "}`, num = { width: d.gutter, paddingRight: 10, textAlign: "right", color: tone ?? c.foregroundMuted } as const;
    return createElement(WEB ? "div" : View as never, { key: side, ...(WEB ? { "data-ln": `${side} ${i}` } : write ? touch(() => write.open(pickLines(d.path, d.lines, side === "both" ? sideOf(d.lines, i) : side, i))) : {}), style: { ...SIDE, ...(!tone ? {} : WEB && d.sole ? { background: `linear-gradient(${wash(tone)}, ${wash(tone)}) 0 0 / ${d.tint}px 100% no-repeat` } : { backgroundColor: wash(tone) }) } } as never,
      WEB ? createElement("div", { key: "n", "data-no": "", "aria-hidden": true, style: { ...num, fontFamily: MONO, flexShrink: 0, boxSizing: "border-box", whiteSpace: "pre", userSelect: "none" } } as never, said)
        : <Text key="n" accessibilityElementsHidden importantForAccessibility="no" style={{ ...num, ...code }}>{said}</Text>,
      WEB ? webCode(l.text, cap, paint) : <CodeText key="code" text={l.text} code cap={cap} color={c.foreground} paint={paint} />,
      !WEB && held && <View key="held" pointerEvents="none" style={{ ...FILL, borderLeftWidth: 3, borderColor: c.accent, backgroundColor: withAlpha(c.accent, 0.16) }} />);
  };
  const row = (r: DiffRow, k: number, held?: boolean) => {
    if (r.kind === "gap") return <Gap key={`gap${r.from}`} c={c} r={r} height={GAP_H * d.lineH / LINE_H} open={d.open} />;
    if (r.kind === "note") return <Text key={k} style={{ ...code, paddingLeft: d.gutter, color: c.foregroundMuted }} numberOfLines={1}>{d.lines[r.line]!.text}</Text>;
    if (d.layout === "one") return el(k, ROW, line(r.new ?? r.old!, "both", held));
    return el(k, ROW, r.old === null ? el("old", empty) : line(r.old, "old"), el("edge", { width: 1, backgroundColor: c.border }), r.new === null ? el("new", empty) : line(r.new, "new"));
  };
  return <View style={WEB ? { contain: "content", fontSize: d.size, lineHeight: d.lineH, color: c.foreground, tabSize: 4, userSelect: "text" } as object : undefined} onLayout={e => { const h = e.nativeEvent.layout.height; if (Math.abs(h - d.heights[index]!) > 0.5) d.heights[index] = h; }}>
    {d.rows.slice(start, start + CHUNK_ROWS).map((r, k) => {
      const h = talk?.get(start + k); if (!h) return row(r, k);
      const all = [...h.old, ...h.new];
      return <Fragment key={k}>{row(r, k, compact && all.some(t => t.id === BOX))}{d.layout === "one" || r.kind === "gap" ? <Said c={c} at={r.kind === "gap" ? "hidden" : "line"} threads={all} />
        : <View style={{ flexDirection: "row" }}>{([h.old, h.new]).map((ts, i) => <View key={i} style={{ flex: 1, minWidth: 0, borderLeftWidth: i, borderLeftColor: c.border, ...(ts.length ? {} : hatch(c)) } as object}>{ts.length > 0 && <Said c={c} at="line" threads={ts} />}</View>)}</View>}</Fragment>;
    })}
  </View>;
});
const pad = (n: number | null, d: Drawn) => String(n ?? "").padStart(d.digits);
