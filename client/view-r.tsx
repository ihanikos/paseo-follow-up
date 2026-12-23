import { runsNow } from "../shared/questions";
import { textNow } from "./i18n";
import { useFirstWidth } from "./first-width";
import { sendToAgent } from "../shared/send-behavior";
import { workspaceKey } from "./keys";
import { pressBeside, usePrLink } from "./pr-link";
import { carriesBriefWords } from "../shared/one-ask";
import { prGlyph } from "../shared/pr-glyph";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { NotNeededSheet } from "./tasks";
import { useLineHover } from "./line-hover";
import { Platform, View, useWindowDimensions, type TextStyle } from "react-native";
import { Icon, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import type { RowMenuItem } from "../shared/row-menu";
import type { Workstream } from "../shared/home";
import { RowMenu, useRowMenuTrigger, type DomNode, type MenuAnchor, type RowMenuOpen } from "./row-menu";
import { runResourceAction } from "./row-actions";
import { useHoverWithin } from "./hover-within";
import { usePaseo } from "@getpaseo/plugin/client";
import { useRoutedRpc as useRpc } from "./fleet";
import { Pressable, Text } from "./text";
import { ScrollView } from "./keyboard";
import { RichText } from "./rich-text";
import { QuestionTitle } from "./question-title";
import { questionSpoken } from "../shared/question-title";
import { Button, IconButton, focusRing, text, type Theme } from "./kit";
import { Spinner } from "./motion";
import { headlineColor, readable, runningColor, toneColor } from "./theme";
import { ShownCard } from "./shown-cards";
import { CardOpenContext } from "./card-link";
import { useCards, type ViewCard } from "./card-data";
import { useCardsOn } from "./display-store";
import { useFold } from "./fold";
import { useKept } from "./kept";
import { useLinked, usePinResource, LinkedGlyph } from "./linked";
import { itemRef, linkedRow } from "../shared/linked-display";

/** A resource's name, the Linked sheet's (`linkedRow`): "Slack thread", a doc's host and page, never a raw key. */
const resName = (i: LinkedViewItem, mainAgentId: string | null) => linkedRow(i, mainAgentId).title;
import { openLinkQuietly } from "./open-link";
import { QuestionBody } from "./questions";
import { PrDetail } from "./pr-sheet";
import { RecentSteps, stepsHeight } from "./agent-card";
import { ReplyBox } from "./reply-box";
import { ItemReplyForm, ItemReplyLink, ReplyMark, useSendItemReply } from "./item-reply";
import { repliedAt, replyKey, type ReplyTarget } from "../shared/item-reply";
import { NeedsYouList, replyOf } from "./needs-you";
import { DismissReveal } from "./dismiss";
import { agentTreeRpc, sendRpc } from "../shared/contracts";
import { freshLabel, pointedCards, stableOrder, startsFolded } from "../shared/card-view";
import { foldedPr, notDeployedWords } from "../shared/presentation";
import { ago, needsYou, runningItems, stackOrder, waitingOnOthers, type NeedItem } from "../shared/attention";
import { waitingLine } from "../shared/needs-group";
import { compactPrStatus, checksState } from "../shared/pr-status";
import { followUpObligations } from "../shared/follow-up";
import { workspaceNow, lowerLead } from "../shared/now";
import { ChipLine, useRowChipActions, type ChipRow } from "./row-chips";
import { SendButton } from "./send-control";
import { onlyFailingPr, RerunChecksButton } from "./check-actions";
import type { RowChip, RowChips } from "../shared/row-chips";
import { CHIP_SLOP_DOWN } from "../shared/row-chips";
import { linkedQuestion } from "../shared/task-status";
import { loneFold, prTally, capRows, unsettledRows, showAllWords, dockTiles, dockRows, dockOneLine, foundWords, resourceRows, startsOpen, fitCount, indexSections, lastActivityWords, needChips, needLook, needWords, needsCount, needsEntries, needSubs, needsHeading, isUpdateRow, quietNeedsRow, readerAsks, boardAsks, readerPlace, updateEntry, quietRows, sectionSummary, stackRows, keyIntent, queuedWords, readerFor, rowSelect, taskWaitsOnYou, taskWord, viewAtRow, navBack, navGo, INDEX_SPLIT, indexDefaultFraction, type DockTile, type IndexSection, type NavHow, type NeedEntry } from "../shared/view-r";
import { DisplaySplit } from "./display-split";
import { BAND_CHIPS, boardLayout, COLUMN_MIN, LEAD_MIN, PAIR_MIN, TILE_ROWS, type BoardTile } from "../shared/overview-board";
import { takeViewAt, useViewAt } from "./view-at";
import { tabLink, useColumnShowing, useReportColumnShowing, useTabPick, useTabShows } from "./tab-showing";
import { NO_SUBAGENTS, subagentsOf, type AgentTreeNode, type InboxRow, type SubagentCounts } from "../shared/inbox";
import type { InboxStore } from "./inbox-store";
import type { Pr, Workspace } from "../shared/model";
import { overviewPrRows, overviewWaits, queuedFix, shownTone, type PrWait, type QueuedFix } from "../shared/overview-waits";
import { sinceWords } from "../shared/sending";
import { ownerRepairFor, repairState } from "../shared/owner-line";
import { useAutoSendHold } from "./send-hold";
import { mergedColor, withAlpha } from "./theme";
import { activityPage } from "../shared/history";
import type { Activity as ActivityRow, ActivityTone } from "../shared/activity";
/** A goal longer than this (or on several lines) folds to two lines with Read all on the Overview. */
const GOAL_FOLD_CHARS = 140;
import type { ViewPlace } from "./agent-card";
import type { BlockBrief } from "../shared/needs-block";
import { liteMarks } from "../shared/ask-ended";
import { allQuestions } from "../shared/outside-run";
import { finishedAgent, finishedLink, finishedPr, finishedTask } from "../shared/finished";
import type { LinkedViewItem } from "../shared/linked";
import { AnswerItem, YourQuestionsCard, answerMeta } from "./your-questions";
import { useContextStore } from "./more-context";
import type { ContextRequest } from "../shared/catch-up";
import { answerLine, askingNow, questionLine, unreadAnswer } from "../shared/your-questions";
import { HEADLINE_ICON, HEADLINE_WORD } from "../shared/headline";
import { CardBoundary, orLogged } from "./card-boundary";
import { useSteadyWidth } from "./steady-width";
import { CONTEXT_MAX, CONTEXT_MIN, MEASURE_PX, QUESTION_ROW_MAX, READER_CARD_MAX, READER_TEXT_MAX, WIDE_FORM_MAX } from "../shared/question-layout";
import { changeNoun, prRef, refOf } from "../shared/forge";
/** A reader page's title line: a question's title spans its text and answers columns, never the context column. */
const HEAD_MAX = MEASURE_PX + 28 + WIDE_FORM_MAX;

/**
 * The new workspace view (an opt-in beta, Display `enable_workspace_view_beta`; invariant 220): an index and a reader. A narrow
 * index lists everything in the workspace as one-line rows under today's section names; the reader shows the selected
 * row whole. Off, the view draws as it always did (client/panel.tsx); nothing here runs.
 *
 * - Index order (shared/view-r.ts `indexSections`, invariant 272): Needs you, the goal, Resources, Cards, then the
 *   machinery: Agents, Pull requests, Tasks, which start folded. One order on every surface. Every section folds from
 *   its header (click or Enter); folded, the header keeps its count and its most urgent state in words. Folds are
 *   remembered per device (`useFold`).
 * - Resources (invariant 273): what was pinned, a row each with its kind's icon; what was only found behind one
 *   "N more found" row. A resource's page in the reader opens it and has Pin or Unpin.
 * - Agents are a tree: an agent with subagents (Paseo's parentAgentId, the list's `subagents`, invariant 316) has a folded
 *   "N subagents" row; opening it reads follow.agent-tree (the worker's directory snapshot, never a wake) and shows
 *   them nested, each with its state; any opens in the reader. That row only folds: the reader keeps what it shows.
 * - Pull requests: one row per stack ("Checkout retries · 4 PRs · 1 to fix") and one per PR outside a stack. A stack
 *   opens in the reader base to top; the section header's "All" opens every stack and lone PR, merged ones folded.
 * - The goal row opens the overview (the goal, what the work waits on, the main agent's last messages) at any time.
 * - Keys (web): j/k and ↑/↓ walk the rows; Enter or → moves into the reader; a–e pick a question's option, ⌘↵ sends;
 *   Esc or ← goes back to the index.
 * - Selecting is view state, never an action: every action in the reader is the same RPC and tool as before.
 * - The tab's index shows at most 5 rows a section (the 4 first and "N more", which opens the whole list in the
 *   reader). The side panel and phone (invariant 225) are a header and a dock: five tiles under the header
 *   that never move (`Dock`; a row that can't fit its words on one line puts each status on a second line), then the
 *   Overview's board in one column (invariant 343; `NeedsFill` only where no board is passed); a tile opens its
 *   list in the board's place with Back. A stack row opens its PRs in place; an agent row has its own Open chat.
 */

type Open =
  | { kind: "need"; item: NeedItem } | { kind: "brief" } | { kind: "permissions" }
  | { kind: "card"; id: string; from?: Open } | { kind: "earlier" }
  | { kind: "pr"; key: string } | { kind: "stack"; stack: string } | { kind: "prs-all" }
  | { kind: "task"; id: string } | { kind: "tasks-done" }
  | { kind: "link"; key: string } | { kind: "found" }
  | { kind: "agent"; id: string; node?: AgentTreeNode } | { kind: "subagents"; id: string; all?: boolean }
  | { kind: "answer"; id: string } | { kind: "questions" } | { kind: "waiting" }
  | { kind: "overview" } | { kind: "list"; section: IndexSection };
type Row = { key: string; section: IndexSection; icon: string; color: string; title: string; /** A question's number, drawn muted after the title (QuestionTitle, invariant 274). */ number?: string; meta?: string | null; metaColor?: string; open: Open; a11y?: string; muted?: boolean; depth?: number; expanded?: boolean;
  /** Settled (invariant 271): left out by default, listed behind its section's "Show all N". */
  settled?: boolean;
  /** Its ask's command runs (a-running-command-needs-nobody): listed under Needs you, never counted. */
  quiet?: boolean;
  /** A Needs-you question's one-click chips (invariant 200, needChips): answer from the index; Read opens it in the reader. */
  chips?: RowChips | null;
  /** A second line under the title: an answer's first line under its question (invariant 259). */
  sub?: string | null;
  /**
   * A resource row (invariant 273, 287): a press opens the resource itself (its link; one without a link opens its
   * page), and one … button at the row's end holds the rest (Details, Copy link, Pin or Unpin). The … shows on the
   * row's hover or focus (client/hover-within.ts), always on touch; right-click and long-press open the same menu.
   */
  res?: { url: string | null; workspaceId: string; pinned: boolean; pin: () => void; unpin: () => void; /** useKept key of its menu sheet on a phone. */ kept: string } };
type OnChip = (s: ChipRow, chip: RowChip, e?: unknown) => void;

/** What the view's Needs-you list is built from: the permissions, the brief (folding into its question) and the questions. */
export const needsExtra = (w: Workspace, parts: Pick<ReaderParts, "permissionCount" | "brief" | "asked">) => ({ permissions: parts.permissionCount, brief: parts.brief?.ask ?? null, questions: allQuestions(w), lite: liteMarks(w), answers: parts.asked });

const SECTION_LABEL: Record<IndexSection, string> = { goal: "", needs: "Needs you", prs: "Pull requests", cards: "Cards", tasks: "Tasks", resources: "Resources", agents: "Agents" };

export type ReaderParts = {
  /** The send queue and its repairs (MessagesCard). */
  messages: ReactNode;
  /** Pending permissions, Allow and Deny. */
  permissions: ReactNode;
  permissionCount: number;
  /** The main agent's open brief and its card; `ask` is what folds it into its question (shared/needs-block.ts). */
  brief: { title: string; card: ReactNode; ask: BlockBrief } | null;
  /** The Linked sheet: add a link by hand, remove one, undo a removal, edit the spec link. */
  editLinks: () => void;
  /** This workspace's questions (Your questions, the client's one store): unread answers are Needs-you rows. */
  asked: readonly ContextRequest[];
};

/** Where the view is: one step of its history (invariant 270, one-back-follows-history). */
type Place = { selKey: string | null; opened: Open | null; narrowOpen: boolean; pane: PaneKey | null };
const samePlace = (a: Place, b: Place) => a.selKey === b.selKey && a.narrowOpen === b.narrowOpen && a.pane === b.pane && (a.opened ? openKey(a.opened) : "") === (b.opened ? openKey(b.opened) : "");

const openKey = (o: Open): string => o.kind === "need" ? `need:${o.item.key}` : o.kind === "card" ? `card:${o.id}` : o.kind === "pr" ? `pr:${o.key}` : o.kind === "stack" ? `stack:${o.stack}`
  : o.kind === "task" ? `task:${o.id}` : o.kind === "link" ? `link:${o.key}` : o.kind === "answer" ? `answer:${o.id}` : o.kind === "agent" ? `agent:${o.id}` : o.kind === "subagents" ? `subagents:${o.id}${o.all ? ":all" : ""}` : o.kind;

export function ViewR({ workspace: w, theme, compact, now, place, wide, width, header, top, rows, subagents = NO_SUBAGENTS, openAgent, browserReady, parts, jump, column = false, inbox }: {
  /** The inbox store, for an update's Read (the agent's sign-off). Absent: Read on an agent's update does nothing. */
  inbox?: InboxStore | null;
  /** The header's "5 need you" / "1 to fix", pressed: select the first ask, or the first PR to fix. */
  jump?: { to: "needs" | "fix"; at: number } | null;
  /**
   * The side panel beside this workspace's tab (invariant 278): only the index column, as the wide tab draws it; a press
   * opens the row in the tab's reader, and the row the tab shows is highlighted.
   */
  column?: boolean;
  workspace: Workspace; theme: Theme; compact: boolean; now: number; place: ViewPlace; wide: boolean; width: number;
  header: ReactNode; top?: ReactNode; rows: readonly InboxRow[];
  /** Every agent's subagent counts (the inbox store's `subagents()`, invariant 316); absent: none. */
  subagents?: SubagentCounts; openAgent?: (id: string) => void; browserReady: boolean; parts: ReaderParts;
}) {
  const c = theme.colors;
  const [openSubs, setOpenSubs] = useState<readonly string[]>([]);
  // Agents whose closed subagents show too ("Show all N", invariant 271).
  const [allSubs, setAllSubs] = useState<readonly string[]>([]);
  // panel-drives-tab (invariant 278): the tab reads whether the panel's column is on screen, and takes its picks.
  // While it is, the tab hands its index to the panel at any width: a narrow tab then reads like a wide one (`full`).
  const columnShown = useColumnShowing(w.id) && place === "tab";
  const full = wide || columnShown;
  const tab = place === "tab" && full;
  // The panel's column lists what the wide tab lists, so a pick names the same row there.
  const index = useIndexRows(w, theme, now, rows, subagents, full || column, parts, openSubs, allSubs, place);
  const tabShows = useTabShows(w.id, column);
  const tabPick = useTabPick(w.id, tab);
  const columnRoot = useRef<View>(null);
  useReportColumnShowing(w.id, columnRoot, column);
  const needs = index.rows.filter(r => r.section === "needs" && r.open.kind !== "overview" && !quietNeedsRow(r));
  // What the reader walks (Previous/Next, "N of M", the ask that takes a gone one's place): the asks, never the
  // workspace's update, which sits under its own "Updates" label (invariant 281).
  const asks = readerAsks(index.rows);
  const [selKey, setSelKey] = useState<string | null>(null);
  const [opened, setOpened] = useState<Open | null>(null);
  // The Overview card's ask (invariant 343): the card and the index's Needs-you rows are one thing.
  const [boardAsk, setBoardAsk] = useState<string | null>(null);
  const [narrowOpen, setNarrowOpen] = useState(false);
  // The side panel's open tile (invariant 225): its list sits in Needs you's place until Back.
  const [pane, setPane] = useState<PaneKey | null>(null);
  const lastNeed = useRef(0);
  const byKey = new Map(index.rows.map(r => [r.key, r]));
  let sel: Row | null = selKey ? byKey.get(selKey) ?? null : null;
  // The selected ask left the index (answered, merged, sent): the next ask in its place, else the overview.
  const gone = !!selKey && !sel && (opened?.kind === "need" || opened?.kind === "brief" || opened?.kind === "permissions");
  if (gone) sel = asks[Math.min(lastNeed.current, asks.length - 1)] ?? null;
  // The view opens on the Overview (invariant 343): its Needs-you card holds the asks, answerable in place.
  // A "N subagents" row only folds: the reader keeps what it shows (readerFor, agents-as-a-tree).
  const open: Open = readerFor<Open>(sel?.open ?? null, gone ? null : opened, (a, b) => openKey(a) === openKey(b), { kind: "overview" });
  useEffect(() => { if (sel && sel.key !== selKey) setSelKey(sel.key); }, [sel?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  // A chip answers in place (the row holds "Sending … Undo" for the window); Read opens the row in the reader.
  // Through a ref, so a redraw never hands every chip line a new handler.
  const pickRef = useRef<(key: string) => void>(() => undefined);
  const onChip = useRowChipActions(inbox ?? null, useCallback((s: ChipRow) => pickRef.current(s.key), []));
  const toggleSubs = (id: string) => setOpenSubs(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
  pickRef.current = key => { const r = byKey.get(key); if (r) { if (column) tabLink.pick(w.id, r.key); else pick(r); } };
  // One Back (invariant 270): every press is a step in one history; walking (↑/↓, j/k, Previous/Next) adds none.
  const [hist, setHist] = useState<readonly Place[]>([]);
  const here = (): Place => ({ selKey: sel?.key ?? null, opened: open, narrowOpen, pane });
  const restore = (p: Place) => { setSelKey(p.selKey); setOpened(p.opened); setNarrowOpen(p.narrowOpen); setPane(p.pane); };
  const go = (to: Place, how: NavHow) => { const from = here(); setHist(h => navGo(h, from, to, how, samePlace)); restore(to); };
  const back = () => {
    const start: Place = { selKey: null, opened: full ? { kind: "overview" } : null, narrowOpen: false, pane: null };
    const b = navBack(hist, start); setHist(b.hist); restore(b.to);
  };
  const openPane = (p: PaneKey | null) => { if (p === null || p === pane) back(); else go({ ...here(), selKey: sel?.key ?? null, pane: p }, "press"); };
  const pick = (row: Row | null, o?: Open, how: NavHow = "press") => {
    const does = rowSelect(row?.open.kind ?? "", how);
    if (row?.open.kind === "subagents") {
      // "Show all N" under a tree: the closed ones join it, folded open; never a step of the history.
      if (row.open.all && does.fold) { const id = row.open.id; setAllSubs(prev => prev.includes(id) ? prev : [...prev, id]); setOpenSubs(prev => prev.includes(id) ? prev : [...prev, id]); return; }
      if (does.fold) toggleSubs(row.open.id); if (does.select) { setOpened(open); setSelKey(row.key); } return;
    }
    if (row?.section === "needs") lastNeed.current = Math.max(0, needs.indexOf(row));
    // On the Overview, an ask's row moves the card to it: no page, no step of the history (invariant 343).
    if (row && !o && how === "press" && full && open.kind === "overview" && asks.includes(row)) { setBoardAsk(row.key); return; }
    go({ selKey: row?.key ?? null, opened: o ?? row?.open ?? null, narrowOpen: wide ? narrowOpen : true, pane }, how);
  };
  useEffect(() => {
    if (!jump) return;
    const fix = w.prs.find(p => p.snapshot?.state === "OPEN" && shownTone(p, w, now) === "danger");
    const row = jump.to === "needs" ? needs[0] : fix ? index.rows.find(r => r.open.kind === "stack" && r.open.stack === fix.stack) ?? index.rows.find(r => r.open.kind === "pr" && r.open.key === fix.key) : null;
    if (row) pick(row, jump.to === "fix" && fix ? { kind: "pr", key: fix.key } : undefined);
  }, [jump?.at]); // eslint-disable-line react-hooks/exhaustive-deps
  // A chat card's tap (invariant 195): its question's row, its card's row, or an Earlier card alone in the reader.
  // The cards' read can land after the view opens: an unlisted card shows alone and the target waits for its row.
  const viewAt = useViewAt(w.id);
  const viewAtKey = viewAt ? viewAtRow(viewAt.at, index.rows.map(r => r.key)) : null;
  useEffect(() => {
    if (!viewAt) return;
    const row = viewAtKey ? byKey.get(viewAtKey) ?? null : null;
    if (row) { pick(row); takeViewAt(w.id, viewAt); }
    else if (viewAt.at.kind === "card") pick(null, { kind: "card", id: viewAt.at.id });
  }, [viewAt, viewAtKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // The tab says which row its reader shows (the panel highlights it), and opens what the panel's column picks.
  const shownKey = sel?.key ?? null;
  useEffect(() => { if (tab) tabLink.publish(w.id, shownKey); }, [tab, w.id, shownKey]);
  useEffect(() => () => { if (tab) tabLink.forget(w.id); }, [tab, w.id]);
  useEffect(() => {
    if (!tab || !tabPick) return;
    tabLink.take(w.id, tabPick);
    const row = tabPick.key ? byKey.get(tabPick.key) ?? null : null;
    if (row || tabPick.open) pick(row, (tabPick.open as Open | null) ?? undefined);
  }, [tab, tabPick?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  const at = sel ? index.rows.indexOf(sel) : -1;
  const step = (d: number) => { const next = index.rows[Math.max(0, Math.min(index.rows.length - 1, (at < 0 ? (d > 0 ? -1 : 0) : at) + d))]; if (next) pick(next, undefined, "step"); };
  // Keys (web): outside text fields. j/k and ↑/↓ walk the rows, Enter or → enter the reader, a–e pick an option,
  // ⌘↵ sends, Esc or ← go back to the index (shared/view-r.ts keyIntent).
  useEffect(() => {
    // The panel's column has no reader: the tab beside it answers the keys.
    if (Platform.OS !== "web" || column) return;
    type Key = { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; target: unknown; defaultPrevented?: boolean; preventDefault(): void };
    type El = { tagName?: string; isContentEditable?: boolean; closest?(q: string): El | null; querySelector?(q: string): El | null; querySelectorAll?(q: string): ArrayLike<El>; focus?(o?: { focusVisible?: boolean }): void; click?(): void; getAttribute?(n: string): string | null };
    const doc = (globalThis as { document?: { addEventListener(t: string, f: (e: Key) => void, capture?: boolean): void; removeEventListener(t: string, f: (e: Key) => void, capture?: boolean): void; activeElement?: El | null; querySelector?(q: string): El | null } }).document; if (!doc) return;
    const root = () => doc.querySelector?.(`[data-testid="follow-up-reader"]`) ?? null;
    const onRow = (el: El | null) => !!el?.closest?.(`[data-testid="follow-up-index"]`) && el?.getAttribute?.("aria-selected") != null;
    const intoReader = () => {
      if (!wide && !narrowOpen && sel) setNarrowOpen(true);
      // After the pick re-renders the reader: its first control, a question's first option before anything else.
      setTimeout(() => {
        const rr = root();
        const first = rr?.querySelector?.(`[role="radio"]`) ?? rr?.querySelector?.(`button, [role="button"], [role="link"], textarea, input`);
        first?.focus?.({ focusVisible: true }); // a key moved it: ring it as keyboard focus
      }, 60);
    };
    // Enter on an index row, read on the way down: the row's Pressable stops the key (its press selects the row), so
    // the bubbling listener below never sees it (keys-reach-the-reader).
    const down = (e: Key) => {
      if (e.key !== "Enter" || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      // A "N subagents" row folds its tree; it has nothing to read.
      const el = e.target as El | null;
      if (onRow(el) && el?.getAttribute?.("aria-expanded") == null) intoReader();
    };
    const on = (e: Key) => {
      if (e.defaultPrevented) return;
      const el = e.target as El | null;
      const typing = !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || !!el.isContentEditable);
      const inReader = !!el?.closest?.(`[data-testid="follow-up-reader"]`);
      const intent = keyIntent({ key: e.key, meta: e.metaKey, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, typing, inReader, narrowOpen: !full && (narrowOpen || !!pane), question: open.kind === "need" && open.item.kind === "question" });
      if (!intent) return;
      const r = root();
      if (intent.kind === "step") { e.preventDefault(); step(intent.by); }
      else if (intent.kind === "enter") {
        // Only from an index row (its press selects it first) or from nothing focused; a section header's Enter folds.
        // A row's Enter never bubbles this far (its Pressable takes it as the press): `down` reads that one.
        const nothing = !el || el.tagName === "BODY";
        if (nothing) { e.preventDefault(); intoReader(); }
        else if (onRow(el) && e.key !== "Enter") intoReader();
      } else if (intent.kind === "option") {
        const radios = Array.from(r?.querySelectorAll?.(`[role="radio"]`) ?? []);
        const hit = radios.find(x => (x.getAttribute?.("aria-label") ?? "").startsWith(`${intent.letter}. `));
        if (hit) { e.preventDefault(); hit.click?.(); hit.focus?.({ focusVisible: true }); }
      } else if (intent.kind === "send") {
        const send = Array.from(r?.querySelectorAll?.(`[role="button"], button`) ?? []).find(x => /^Send/.test(x.getAttribute?.("aria-label") ?? ""));
        if (send?.click) { e.preventDefault(); send.click(); }
      } else if (intent.kind === "back") {
        // Esc and ← are the one Back: one step of the view's history (invariant 270).
        e.preventDefault();
        back();
      }
    };
    doc.addEventListener("keydown", down, true); doc.addEventListener("keydown", on);
    return () => { doc.removeEventListener("keydown", down, true); doc.removeEventListener("keydown", on); };
  });
  // Answered: the next ask takes its place, a walk rather than a step (Back never returns to an answered ask).
  const advance = () => { const i = asks.findIndex(r => r.key === sel?.key); const next = asks[i + 1] ?? asks[i - 1] ?? null; lastNeed.current = Math.max(0, i); if (next) pick(next, undefined, "step"); else { setSelKey(null); setOpened({ kind: "overview" }); } };
  // The one Back: the narrow reader's bar, else the tab's reader once there is somewhere to go back to.
  const readerBack = !full || hist.length > 0 || open.kind !== "overview" ? back : null;
  // The found row is no resource: it isn't counted in "Resources · 2 of 3" and its page reads "Resources · found".
  // An update and the asks beside it are counted apart: "Updates · 1 of 1", never "Needs you · 1 of 1" over news.
  const walkAt = sel ? readerPlace(sel, index.rows) : null;
  const sectionLabel = walkAt?.updates ? "Updates" : sel ? SECTION_LABEL[sel.section] : undefined;
  // The card shows this ask: the one picked, else the first (it moves on when its ask leaves).
  // Run keeps the card it was pressed on, also when nobody picked it: it is picked from then on, so its end shows there too.
  const cardRows = boardAsks(index.rows), shown = useRef<string | null>(null);
  const cardRow = cardRows.find(r => r.key === boardAsk) ?? cardRows.find(r => r.quiet && r.key === shown.current) ?? cardRows[0];
  const cardAsk = shown.current = cardRow?.key ?? null, holds = cardRow?.quiet ? cardAsk : null;
  useEffect(() => { if (holds) setBoardAsk(holds); }, [holds]);
  const shared = { boardAsk: cardAsk, setBoardAsk, index, listRows: (sec: IndexSection) => listRows(index, w, theme, sec), workspace: w, theme, compact, now, place, wide, rows, cards: index.cards, linked: index.linked, res: index.res,
    openAgent, browserReady, parts, onPick: (o: Open) => { const r = index.rows.find(x => openKey(x.open) === openKey(o)) ?? null; pick(r, o); } };
  // The phone's and the side panel's Overview (invariant 343): the same board, one column, under the dock.
  const board = <CardBoundary theme={theme} compact={compact} name="reader:overview" report={{ part: "reader", section: "overview" }}>
    <Reader {...shared} open={{ kind: "overview" }} onAnswered={() => undefined} back={null} nav={null} position={null} />
  </CardBoundary>;
  // Its own boundary (invariant 266): a page that throws draws one line, under the one Back on a narrow view.
  const readerBody = <CardBoundary key={sel?.key ?? openKey(open)} theme={theme} compact={compact} name={`reader:${sel?.key ?? openKey(open)}`} report={{ part: "reader", section: sel?.section ?? open.kind }}
      after={!full ? <BackButton theme={theme} compact={compact} onPress={back} /> : null}>
    <Reader {...shared} open={open} onAnswered={advance}
      back={readerBack}
      nav={!full ? { prev: at > 0 ? () => step(-1) : null, next: at < index.rows.length - 1 ? () => step(1) : null, where: sel?.open.kind === "found" ? `${SECTION_LABEL.resources} · found` : sel && sectionLabel ? `${sel.quiet ? textNow()("needsYou.command.runs") : sectionLabel}${walkAt!.at ? ` · ${walkAt!.at} of ${walkAt!.of}` : ""}` : open.kind === "list" ? `${SECTION_LABEL[open.section]} · all` : open.kind === "prs-all" ? "Pull requests · all" : "Overview" } : null}
      position={sel?.section === "needs" && asks.length > 1 && asks.includes(sel) ? { at: asks.indexOf(sel) + 1, of: asks.length, prev: asks.indexOf(sel) > 0 ? () => pick(asks[asks.indexOf(sel!) - 1]!, undefined, "step") : null, next: asks.indexOf(sel) < asks.length - 1 ? () => pick(asks[asks.indexOf(sel!) + 1]!, undefined, "step") : null } : null} />
    </CardBoundary>;
  const reader = <View testID="follow-up-reader" style={{ flex: 1, minWidth: 0, minHeight: 0, backgroundColor: c.surface0 }}>{readerBody}</View>;
  const list = <IndexList index={index} selected={sel?.key ?? (open.kind === "overview" ? "goal" : null)} also={open.kind === "overview" && !sel ? cardAsk : null} theme={theme} compact={compact} onPick={r => pick(r)} wide={wide} openAll={() => pick(null, { kind: "prs-all" })} onChip={onChip} openList={s => pick(null, { kind: "list", section: s })} />;
  // The side panel beside the tab (invariant 278): the column alone; a press opens the row in the tab's reader. A
  // "N subagents" row only folds, here as in the tab.
  if (column) {
    const send = (r: Row | null, o?: Open) => { if (r?.open.kind === "subagents") pick(r); else tabLink.pick(w.id, r?.key ?? null, o ?? null); };
    return <View testID="follow-up-view-r" style={{ flex: 1, minHeight: 0 }}>
      {header}
      <View ref={columnRoot} collapsable={false} testID="follow-up-panel-column" style={{ flex: 1, minHeight: 0 }}>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 16 }}>
          <IndexList index={index} selected={tabShows} theme={theme} compact={compact} onPick={r => send(r)} wide openAll={() => send(null, { kind: "prs-all" })} onChip={onChip} openList={sec => send(null, { kind: "list", section: sec })} />
        </ScrollView>
      </View>
    </View>;
  }
  // The tab: the reader, then the index on the right behind a divider the developer drags (invariant 269), so the view
  // isn't Paseo's sidebar and then a second sidebar; its share is kept per device. While the side panel shows the
  // column (invariant 278), the reader takes the whole width, wide or narrow; the panel closing or switching brings the
  // tab's own index back (a narrow tab's Back then returns to it).
  if (columnShown) return <View testID="follow-up-view-r" style={{ flex: 1, minHeight: 0 }}>
    {top}
    {header}
    {reader}
  </View>;
  if (wide) return <View testID="follow-up-view-r" style={{ flex: 1, minHeight: 0 }}>
    {place !== "panel" && top}
    {header}
    <IndexSplit theme={theme} width={width} main={readerBody} side={<ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 16 }}>{list}</ScrollView>} />
  </View>;
  return <View testID="follow-up-view-r" style={{ flex: 1, minHeight: 0 }}>
    {(!compact || place !== "panel") && top}
    {narrowOpen ? <View style={{ flex: 1, minHeight: 0 }}>{header}{reader}</View>
      : <View style={{ flex: 1, minHeight: 0 }}>{header}<View testID="follow-up-index" style={{ flex: 1, minHeight: 0 }}>
        <PanelBody board={board} index={index} w={w} theme={theme} compact={compact} selected={sel?.key ?? null} pane={pane} setPane={openPane} back={back} onChip={onChip} editLinks={parts.editLinks}
          onPick={r => pick(r)} openOpen={o => pick(null, o)} openAgent={openAgent} />
      </View></View>}
  </View>;
}

/** The index column's divider: dragged, ← → on it, Enter or a double-click resets; its share is the developer's (Display). */
function IndexSplit({ theme, width, main, side }: { theme: Theme; width: number; main: ReactNode; side: ReactNode }) {
  return <DisplaySplit theme={theme} main={main} side={side} field="view_index_fraction" testID="follow-up-index-split" mainTestID="follow-up-reader" sideTestID="follow-up-index" label="Resize the list"
    defaultFraction={indexDefaultFraction(width)} minSide={INDEX_SPLIT.minSide} minMain={INDEX_SPLIT.minMain} />;
}

/**
 * one-row-never-blanks-the-view (invariant 266): every index row, section, the dock and the side panel's lists draw
 * inside their own boundary, which drops just the one that throws (logged) and draws the rest; the reader shows one
 * line instead (client/card-boundary.tsx). Paseo's boundary wraps the whole surface, so before this one row's throw
 * blanked the tab ("Plugin failed: …").
 */
const IndexRow = (p: Parameters<typeof IndexRowBody>[0]) => <CardBoundary drop theme={p.theme} compact={p.compact} name={`row:${p.row.key}`} report={{ part: "row", section: p.row.section }}><IndexRowBody {...p} /></CardBoundary>;
const IndexSectionBlock = (p: Parameters<typeof IndexSectionBlockBody>[0]) => <CardBoundary drop theme={p.theme} compact={p.compact} name={`section:${p.section}`} report={{ part: "section", section: p.section }}><IndexSectionBlockBody {...p} /></CardBoundary>;
const Dock = (p: PanelProps) => <CardBoundary drop theme={p.theme} compact={p.compact} name="dock" report={{ part: "section", section: "dock" }}><DockBody {...p} /></CardBoundary>;
const NeedsFill = (p: PanelProps) => <CardBoundary drop theme={p.theme} compact={p.compact} name="section:needs" report={{ part: "section", section: "needs" }}><NeedsFillBody {...p} /></CardBoundary>;
const PaneList = (p: PanelProps & { section: PaneKey }) => <CardBoundary drop theme={p.theme} compact={p.compact} name={`section:${p.section}`} report={{ part: "section", section: p.section }}><PaneListBody {...p} /></CardBoundary>;

/** An agent's subagents, read when its "N subagents" row is open (follow.agent-tree; never a wake). */
function useAgentTrees(ids: readonly string[], all: readonly string[]) {
  const read = useRpc(agentTreeRpc);
  const [trees, setTrees] = useState<Record<string, { nodes: AgentTreeNode[]; more: number } | "loading" | "error">>({});
  // One entry per agent and scope: unsettled only, or every subagent once "Show all N" was pressed.
  const keys = ids.map(id => all.includes(id) ? `${id}:all` : id);
  const key = keys.join(",");
  useEffect(() => {
    let live = true;
    for (const k of keys) {
      const [id, scope] = k.split(":") as [string, string | undefined];
      setTrees(prev => prev[k] && prev[k] !== "error" ? prev : { ...prev, [k]: "loading" });
      read({ agentId: id, ...(scope ? { all: true } : {}) }).then(t => { if (live) setTrees(prev => ({ ...prev, [k]: t })); }, () => { if (live) setTrees(prev => ({ ...prev, [k]: "error" })); });
    }
    return () => { live = false; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return (id: string) => trees[all.includes(id) ? `${id}:all` : id];
}

/** Every row of the index, in the fixed section order. */
function useIndexRows(w: Workspace, theme: Theme, now: number, inboxRows: readonly InboxRow[], subagents: SubagentCounts, wide: boolean, parts: ReaderParts, openSubs: readonly string[], allSubs: readonly string[], place: ViewPlace) {
  const c = theme.colors;
  const on = useCardsOn();
  const data = useCards(w.id, on ? w.shownCards : undefined, on);
  const linked = useLinked(w.id);
  const pinner = usePinResource(w.id);
  const treeOf = useAgentTrees(openSubs, allSubs);
  const order = useRef<string[] | null>(null);
  const asked = useMemo(() => pointedCards(w.questions), [w.questions]);
  const out: Row[] = [];
  // The goal: what the workspace is for; it opens the overview at any time.
  // The Overview (invariant 343): always the index's first row, the goal's first line under it; it opens the board.
  { const goal = w.goal?.trim() ?? ""; const first = goal.split("\n")[0] ?? "";
    out.push({ key: "goal", section: "goal", icon: "LayoutDashboard", color: c.foreground, title: "Overview", ...(first ? { sub: first } : {}), open: { kind: "overview" }, a11y: goal ? `Overview. Goal: ${goal}` : "Overview" }); }
  // Needs you: pending permissions, the main agent's open brief, then one row per item in Needs you's own order.
  // One row per needsEntries entry (invariant 224, one-needs-you-count): every Needs-you number counts these rows.
  // The task rows read the same entries (taskWaitsOnYou), so "waiting on you" never counts what Needs you doesn't list.
  const entries = orLogged("the Needs you list", [] as NeedEntry[], () => needsEntries(needsYou(w, now), needsExtra(w, parts)), "needs");
  orLogged("the Needs you rows", undefined, () => {
    // One icon and colour per kind, Home's (needLook): a Review never wears a question's glyph.
    const glyph = (e: Parameters<typeof needLook>[0]): [string, string] => { const l = needLook(e); return [l.icon, l.key === "merge" ? readable(c.statusSuccess, c) : headlineColor(l.tone, c)]; };
    // Rows that would read the same say which is which (invariant 293): a plugin's detail, or a repeated title's detail.
    const subs = needSubs(entries.flatMap(e => e.kind === "item" ? [e.item] : []));
    for (const e of entries) {
      if (e.kind === "answer") {
        const r = parts.asked.find(x => x.id === e.id);
        const [icon, color] = glyph(e);
        const sub = r?.answer ? answerLine(r.answer) : r?.state === "failed" ? "Couldn't ask" : "Answered in its chat";
        out.push({ key: `answer:${e.id}`, section: "needs", icon, color, title: questionLine(e.ask), sub, meta: "answer", open: { kind: "answer", id: e.id }, a11y: `Answer to your question: ${questionLine(e.ask)}. ${sub}` });
        continue;
      }
      if (e.kind === "permissions") { out.push({ key: "permissions", section: "needs", icon: "ShieldQuestion", color: c.statusWarning, title: e.count === 1 ? "An agent asks to run a tool" : `${e.count} agents ask to run a tool`, meta: "allow or deny", open: { kind: "permissions" } }); continue; }
      if (e.kind === "brief") { const [icon, color] = glyph(e); out.push({ key: "brief", section: "needs", icon, color, title: parts.brief!.title, meta: needLook(e).word.toLowerCase(), open: { kind: "brief" } }); continue; }
      const n = e.item;
      const [icon, color] = glyph(e);
      // A send names the PRs its repairs are about, so "1 to fix" and "2 repairs" can be told apart; the Done check is
      // its own row, never a send (needWords, invariant 291).
      const { title, meta } = needWords(n, w);
      out.push({ key: `need:${n.key}`, section: "needs", icon, color, title, ...(subs.has(n.key) ? { sub: subs.get(n.key)! } : {}), ...(n.kind === "question" ? { number: n.questionId } : {}), meta, metaColor: n.kind === "question" && n.state === "stopped" ? readable(c.statusWarning, c) : undefined, open: { kind: "need", item: n }, chips: needChips(e, w) });
    }
    // The same key as while it asked, so a reader that shows its terminal stays on it.
    for (const e of needsEntries(runningItems(w), needsExtra(w, parts), true)) out.push({ section: "needs", icon: "SquareTerminal", color: runningColor(c), muted: true, quiet: true, meta: textNow()("needsYou.command.runs").toLowerCase(),
      ...(e.kind === "item" ? { key: `need:${e.item.key}`, title: e.item.title, open: { kind: "need", item: e.item } } : { key: "brief", title: parts.brief!.title, open: { kind: "brief" } }) });
    // The workspace's one update (invariants 281, 282): a quiet row with Read under Needs you, never counted; none
    // while something here needs the developer.
    const update = updateEntry(inboxRows.filter(r => r.workspaceId === w.id), parts.asked, now, entries);
    if (update?.kind === "answer") {
      const r = parts.asked.find(x => x.id === update.id);
      const sub = r?.answer ? answerLine(r.answer) : r?.state === "failed" ? "Couldn't ask" : "Answered in its chat";
      out.push({ key: `update:answer:${update.id}`, section: "needs", icon: "MessageSquareReply", color: c.foregroundMuted, title: questionLine(update.ask), sub, muted: true, meta: "answer", open: { kind: "answer", id: update.id },
        chips: { target: { kind: "answer", requestId: update.id }, chips: [{ kind: "signoff" }] }, a11y: `Update: answer to your question: ${questionLine(update.ask)}. ${sub}` });
    } else if (update) {
      const word = update.done ? "done" : HEADLINE_WORD[update.key].toLowerCase();
      out.push({ key: `update:agent:${update.agentId}`, section: "needs", icon: update.done ? "CircleCheck" : HEADLINE_ICON[update.key], color: c.foregroundMuted, title: update.line || HEADLINE_WORD[update.key], muted: true, meta: word,
        open: { kind: "agent", id: update.agentId }, chips: { target: { kind: "agent", agentId: update.agentId }, chips: [{ kind: "signoff" }] }, a11y: `Update: ${word}. ${update.line}` });
    }
    // alike-asks-are-one-row: what waits on someone else is one quiet row, never counted; it opens to those rows.
    const waiting = waitingOnOthers(w, now);
    if (waiting.length) out.push({ key: "waiting", section: "needs", icon: "Clock", color: c.foregroundMuted, title: waitingLine(waiting.length)!, muted: true, open: { kind: "waiting" }, a11y: `${waitingLine(waiting.length)}, not yours to act on` });
    // Your questions: everything the update row doesn't hold folds behind one row (settled, still asking, an older
    // unread answer); it opens the whole card.
    const quiet = parts.asked.filter(r => !(update?.kind === "answer" && update.id === r.id));
    if (quiet.length) {
      const asking = quiet.filter(askingNow).length;
      out.push({ key: "questions", section: "needs", icon: "MessageSquareReply", color: c.foregroundMuted, title: "Your questions", muted: true, meta: asking ? `${asking} asking` : String(quiet.length),
        open: { kind: "questions" }, a11y: `Your questions, ${quiet.length}${asking ? `, ${asking} asking` : ""}` });
    }
  }, "needs");
  // Agents: one row each, main first, with what it is doing now; its subagents fold under it as a tree.
  orLogged("the agents rows", undefined, () => {
    const byAgent = new Map(inboxRows.map(r => [r.agentId, r]));
    // A contributor Paseo closed is settled (invariant 271): behind the section's "Show all N".
    for (const n of workspaceNow(w, inboxRows, now)) {
      const settled = n.role !== "main" && n.state.kind === "closed";
      const who = n.role === "main" ? "Main agent" : byAgent.get(n.agentId)?.title?.trim() || w.taskAgents?.[n.agentId]?.title?.trim() || "Another agent";
      const running = n.state.kind === "working" || n.state.kind === "compacting";
      out.push({ key: `agent:${n.agentId}`, section: "agents", icon: running ? SPIN : "Bot", color: running ? runningColor(c) : c.foregroundMuted, title: who,
        meta: (n.work?.text && n.work.text !== who ? n.work.text : null) ?? (n.state.text ? lowerLead(n.state.text) : null), open: { kind: "agent", id: n.agentId }, ...(settled ? { settled } : {}) });
      // Its unsettled subagents (invariant 271); closed ones join the tree on "Show all N".
      // From the list's counts, never the inbox row: an idle main agent has no row (invariant 316).
      const { live: subs, all: everyone } = subagentsOf(subagents, n.agentId);
      if (!everyone) continue;
      const showsAll = allSubs.includes(n.agentId);
      const expanded = openSubs.includes(n.agentId);
      const tree = treeOf(n.agentId);
      const shownN = showsAll ? everyone : subs;
      out.push({ key: `subagents:${n.agentId}`, section: "agents", icon: expanded ? "ChevronDown" : "ChevronRight", color: c.foregroundMuted, depth: 1, expanded, ...(settled ? { settled } : {}),
        title: shownN ? `${shownN} subagent${shownN === 1 ? "" : "s"}` : `${showAllWords(everyone)} subagents`,
        meta: expanded && tree === "loading" ? "loading" : expanded && tree === "error" ? "couldn't load" : null, open: { kind: "subagents", id: n.agentId, ...(shownN ? {} : { all: true }) }, a11y: shownN ? `${shownN} subagent${shownN === 1 ? "" : "s"} of ${who}` : `${showAllWords(everyone)} subagents of ${who}, every one closed` });
      if (expanded && tree && typeof tree === "object") {
        for (const node of tree.nodes) {
          const busy = node.status === "running" || node.status === "initializing";
          out.push({ key: `agent:${node.agentId}`, section: "agents", icon: busy ? SPIN : "Bot", color: busy ? runningColor(c) : c.foregroundMuted, title: node.title ?? "Subagent", depth: node.depth + 1,
            meta: nodeLine(node, now), open: { kind: "agent", id: node.agentId, node } });
        }
        if (tree.more) out.push({ key: `subagents-more:${n.agentId}`, section: "agents", icon: "Ellipsis", color: c.foregroundMuted, title: `${tree.more} more`, depth: 2, open: { kind: "agent", id: n.agentId } });
        if (!showsAll && everyone > subs) out.push({ key: `subagents-all:${n.agentId}`, section: "agents", icon: "ChevronsDown", color: c.foregroundMuted, title: showAllWords(everyone), muted: true, depth: 2,
          open: { kind: "subagents", id: n.agentId, all: true }, a11y: `${showAllWords(everyone)} subagents of ${who}, closed ones too` });
      }
    }
  }, "agents");
  // Pull requests: one row per stack, one per PR outside a stack (shared/view-r.ts stackRows).
  orLogged("the pull request rows", undefined, () => {
    for (const s of stackRows(w.prs, x => shownTone(x, w, now))) {
      if (s.kind === "lone") {
        const p = s.pr; const tone = shownTone(p, w, now); const st = prWord(compactPrStatus(p).label);
        out.push({ key: `pr:${p.key}`, section: "prs", icon: prGlyph(p.snapshot), color: toneColor(c, tone), title: p.snapshot?.title ?? `${refOf(p.repo, p.number)}`,
          meta: st, metaColor: tone === "danger" || tone === "warning" || tone === "approved" ? toneColor(c, tone) : undefined, a11y: `${refOf(p.repo, p.number)} ${p.snapshot?.title ?? ""}, ${st}`, open: { kind: "pr", key: p.key }, ...(finishedPr(p) ? { settled: true } : {}) });
      } else {
        const tone = s.worst;
        out.push({ key: `stack:${s.stack}`, section: "prs", icon: "Layers", color: toneColor(c, tone), title: s.stack, meta: s.words, metaColor: tone === "danger" || tone === "warning" ? toneColor(c, tone) : undefined,
          a11y: `Stack ${s.stack}, ${s.words}`, open: { kind: "stack", stack: s.stack }, ...(s.prs.every(finishedPr) ? { settled: true } : {}) });
      }
    }
  }, "prs");
  // Resources (invariant 273): what was pinned, a row each, icon by kind (the spec its own); one whose own status ended
  // (finishedLink) is settled. What was only found sits behind one "N more found" row.
  const items = linked.data?.items ?? specOnly(w);
  const res = resourceRows(items, w.spec?.source);
  for (const i of res.pinned) out.push({ key: `link:${itemRef(i)}`, section: "resources", icon: i.spec ? "FileText" : `kind:${i.kind}`, color: i.spec ? c.foreground : c.foregroundMuted, title: resName(i, w.mainAgentId),
    meta: finishedLink(i) ? i.status?.toLowerCase() ?? null : i.spec ? "spec" : null, open: { kind: "link", key: itemRef(i) }, ...(finishedLink(i) ? { settled: true } : {}),
    res: { url: i.url ?? null, workspaceId: w.id, pinned: i !== res.detectedSpec, pin: () => pinner.pin(i), unpin: () => pinner.unpin(i), kept: `view-r:${place}:${w.id}:menu:${itemRef(i)}` } });
  if (res.found.length) out.push({ key: "found", section: "resources", icon: "ChevronRight", color: c.foregroundMuted, title: foundWords(res.found.length, res.pinned.length), muted: true, open: { kind: "found" },
    a11y: `${foundWords(res.found.length, res.pinned.length)}: links seen in the work, not pinned` });
  // Tasks: a row each; done and waived ones are settled.
  const tasks = followUpObligations(w);
  orLogged("the task rows", undefined, () => {
    for (const o of tasks) {
      const done = finishedTask(o);
      const after = o.afterPrs.map(k => prRef(k)).join(", ");
      // Warning and "waiting on you" only while Needs you lists its ask (one-needs-you-count, taskWaitsOnYou).
      const waiting = !done && taskWaitsOnYou(o, entries, w.questions);
      out.push({ key: `task:${o.id}`, section: "tasks", icon: done ? "CircleCheck" : waiting ? "CircleAlert" : "Circle", color: done ? readable(c.statusSuccess, c) : waiting ? c.statusWarning : c.foregroundMuted, title: o.title,
        meta: !done && after ? `after ${after}` : taskWordFor(o, w, entries).toLowerCase(), open: { kind: "task", id: o.id }, ...(done ? { settled: true } : {}) });
    }
  }, "tasks");
  // Cards: the current ones a line each (the existing card rules: an old card starts folded), older ones in one Earlier row.
  let cards: { current: ViewCard[]; earlier: ViewCard[]; byId: Map<string, ViewCard> } = { current: [], earlier: [], byId: new Map() };
  if (on && data.cards.length) {
    order.current = stableOrder(order.current, data.cards);
    const rank = new Map(order.current.map((id, i) => [id, i]));
    const sorted = [...data.cards].sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0));
    const earlier = sorted.filter(x => !asked.has(x.id) && startsFolded(x, now));
    cards = { byId: new Map(data.cards.map(x => [x.id, x])), current: sorted.filter(x => !earlier.includes(x)), earlier };
    for (const card of cards.current) out.push({ key: `card:${card.id}`, section: "cards", icon: cardGlyph(card), color: c.foregroundMuted, title: card.title,
      meta: card.freshness.kind === "live" ? "live" : freshLabel(card.freshness.kind, card.freshness.label, card.updatedAt, now).replace(/^Updated /, ""), metaColor: card.freshness.kind === "live" ? readable(c.statusSuccess, c) : undefined, open: { kind: "card", id: card.id } });
    if (cards.earlier.length) out.push({ key: "earlier", section: "cards", icon: "History", color: c.foregroundMuted, title: "Earlier", meta: String(cards.earlier.length), open: { kind: "earlier" } });
  }
  const sections = indexSections();
  const rank = (r: Row) => sections.indexOf(r.section);
  const sorted = out.map((r, i) => [r, i] as const).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(x => x[0]);
  // The workspace's latest activity, for "Nothing needs you · last activity 2h ago" (invariant 225).
  const mine = new Set([w.mainAgentId, ...(w.contributorAgentIds ?? [])]);
  // Its agents' last activity, else (no inbox row yet) the last merge or question Follow-up recorded.
  const lastAt = [...inboxRows.filter(r => r.workspaceId === w.id || mine.has(r.agentId)).map(r => r.lastActivityAt ?? ""),
    ...w.prs.map(x => x.snapshot?.mergedAt ?? ""), ...w.questions.map(q => q.askedAt ?? "")].sort().pop() || null;
  // Unsettled rows by default (invariant 271); `all` keeps the settled ones for "Show all N".
  const resources = res.pinned.filter(i => !finishedLink(i)).length;
  // A GitLab-only workspace's section reads "Merge requests"; mixed or none, "Pull requests".
  return { now, lastAt, all: sorted, rows: sorted.filter(r => !r.settled), cards, linked: items, res, sections, label: (s: IndexSection) => s === "prs" ? changeNoun(w.prs.map(p => p.repo)).Many : SECTION_LABEL[s], summary: (s: IndexSection) => sectionSummary(s, w, now, { rows: inboxRows, subagents, cards: cards.current, resources, resourcesAll: res.pinned.length, needs: needsYou(w, now), ...needsExtra(w, parts), tasks }) };
}

type Index = ReturnType<typeof useIndexRows>;

/** Before the linked view loads: the spec alone, so its row doesn't wait on a read. */
function specOnly(w: Workspace): LinkedViewItem[] {
  if (!w.spec?.url) return [];
  return [{ key: w.spec.url, kind: "artifact", url: w.spec.url, title: w.spec.title, status: null, statusTone: null, origin: "spec", by: w.spec.by, why: null, firstSeen: w.spec.at, lastSeen: w.spec.at, checkedAt: null, spec: true }];
}

/** The index: the sections in order, each folding from its header; a folded one is left out of j/k too. */
function IndexList({ index, selected, also = null, theme, compact, onPick, wide, openAll, onChip, openList }: { index: Index; selected: string | null; /** A second row marked selected: the Overview card's ask (invariant 343). */ also?: string | null; theme: Theme; compact: boolean; onPick: (r: Row) => void; wide: boolean; openAll: () => void; onChip: OnChip; openList: (s: IndexSection) => void }) {
  return <View accessibilityRole="list" style={{ paddingTop: wide ? 4 : 0 }}>
    {index.sections.map(s => <IndexSectionBlock key={s} section={s} index={index} selected={selected} also={also} theme={theme} compact={compact} onPick={onPick} wide={wide} openAll={openAll} onChip={onChip} openList={openList} />)}
  </View>;
}

function IndexSectionBlockBody({ section: s, index, selected, also = null, theme, compact, onPick, wide, openAll, onChip, openList }: { section: IndexSection; index: Index; selected: string | null; also?: string | null; theme: Theme; compact: boolean; onPick: (r: Row) => void; wide: boolean; openAll: () => void; onChip: OnChip; openList: (s: IndexSection) => void }) {
  const c = theme.colors; const t = text(c, compact);
  // Remembered per device (invariant 132's one fold); Needs you starts open, as every section does.
  // The machinery (Agents, Pull requests, Tasks) starts folded; its header keeps the count and the urgent state.
  const fold = useFold(`view-r.${s}`, startsOpen(s));
  const rows = index.rows.filter(r => r.section === s);
  const allTop = index.all.filter(r => r.section === s && !r.depth).length;
  if (!rows.length && !allTop && s !== "needs") return null;
  // Needs you's heading (needsHeading, invariant 281): "Updates" when the block holds only the workspace's update.
  const heading = s === "needs" ? needsHeading(rows.filter(r => !quietNeedsRow(r) && !isUpdateRow(r)).length, rows.filter(isUpdateRow).length) : null;
  const label = heading?.title ?? index.label(s);
  const sum = label ? index.summary(s) : null;
  const pad = compact ? 16 : 14;
  const updatesLabel = <Text key="updates-label" accessibilityRole="header" style={[t.section, { paddingHorizontal: pad, paddingTop: compact ? 10 : 8, paddingBottom: 2 }]}>Updates</Text>;
  const head = (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: fold.open }} aria-expanded={fold.open} accessibilityLabel={`${label}${sum ? `, ${sum.count}${sum.state ? `, ${sum.state}` : ""}` : ""}`} onPress={fold.toggle}
      style={state => ({ ...focusRing((state as { focused?: boolean }).focused, c, true), ...(s === "prs" ? { flex: 1, minWidth: 0 } : null), flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: pad, paddingRight: 8, minHeight: compact ? 40 : 26, borderRadius: 6,
        backgroundColor: (state as { hovered?: boolean }).hovered ? c.surface1 : "transparent" })}>
      <Icon name={fold.open ? "ChevronDown" : "ChevronRight"} size={12} color={c.foregroundMuted} />
      {/* A plain section's count reads in the label's own ink, so it is the label's text (one Text a header; invariant 220's cost). */}
      <Text accessibilityRole="header" style={t.section}>{label}{s !== "needs" && !!sum?.count && ` ${sum.count}`}</Text>
      {s === "needs" && !!heading?.count && <Text style={[t.section, { color: readable(c.statusWarning, c) }]}>{sum?.count}</Text>}
      {/* Folded, the header still says the most urgent thing in it. */}
      {!fold.open && !!sum?.state && <Text numberOfLines={1} style={[t.small, { flexShrink: 1, color: sum.tone === "danger" ? c.statusDanger : sum.tone === "warning" ? readable(c.statusWarning, c) : c.foregroundMuted }]}>{sum.state}</Text>}
    </Pressable>
  );
  const all = fold.open ? <Pressable accessibilityRole="button" accessibilityLabel="All pull requests, in the reader" onPress={openAll}
      style={state => ({ ...focusRing((state as { focused?: boolean }).focused, c, true), paddingHorizontal: 8, minHeight: compact ? 40 : 26, justifyContent: "center", borderRadius: 6, marginRight: compact ? 8 : 6, backgroundColor: (state as { hovered?: boolean }).hovered ? c.surface1 : "transparent" })}>
      <Text style={[t.small, { color: c.foreground }]}>All</Text>
    </Pressable> : null;
  return <View style={{ marginTop: s === "goal" ? (compact ? 8 : 6) : compact ? 14 : 10 }}>
    {/* Only Pull requests has a control beside its header (All): the others draw the header alone, no row view. */}
    {!!label && (s === "prs" ? <View style={{ flexDirection: "row", alignItems: "center" }}>{head}{all}</View> : head)}
    {fold.open && s === "needs" && !rows.some(r => !quietNeedsRow(r)) && <Text style={[t.meta, { paddingHorizontal: pad, paddingVertical: 6 }]}>Nothing needs you right now</Text>}
    {fold.open && capped(rows, s, selected, allTop).map(r => r.key === `more:${s}` ? <IndexRow key={r.key} row={r} selected={false} theme={theme} compact={compact} onPress={() => openList(s)} />
      : <Fragment key={r.key}>{heading?.updatesLabel && isUpdateRow(r) && updatesLabel}<IndexRow row={r} selected={selected === r.key || also === r.key} theme={theme} compact={compact} lines={r.muted || (!wide && r.section === "needs") ? 2 : 1} onPress={() => onPick(r)} onChip={onChip} /></Fragment>)}
  </View>;
}

/** A working agent's glyph: the shared Spinner (it turns in step and holds still under reduced motion; invariant 207). */
const SPIN = "spinner";

/** Who put a resource here, in a few words: the spec, pinned by you or an agent, or found in the work. */
function resourceWho(i: LinkedViewItem, pinned: boolean, mainId: string | null): string {
  const kind = i.spec ? "Spec" : KIND_WORD[i.kind];
  if (!pinned) return `${kind} · found in the work`;
  if (i.origin === "manual") return `${kind} · pinned by you`;
  const by = i.by && i.by !== "developer" ? (i.by === mainId ? "the main agent" : "an agent") : "you";
  return `${kind} · pinned by ${by}`;
}
const KIND_WORD: Record<LinkedViewItem["kind"], string> = { linear: "Linear issue", slack: "Slack thread", artifact: "Artifact", doc: "Doc", issue: "GitHub issue", link: "Site" };
function RowGlyph({ icon, color, size, theme }: { icon: string; color: string; size: number; theme: Theme }) {
  if (icon === SPIN) return <Spinner color={color} size={size} />;
  if (icon.startsWith("kind:")) return <LinkedGlyph glyph={{ type: "kind", kind: icon.slice(5) as never }} colors={theme.colors} size={size} />;
  return <Icon name={icon} size={size} color={color} />;
}

function IndexRowBody({ row: r, selected, theme, compact, lines = 1, onPress, onChip }: { row: Row; selected: boolean; theme: Theme; compact: boolean; lines?: number; onPress: () => void; onChip?: OnChip }) {
  const c = theme.colors;
  const indent = (r.depth ?? 0) * 14;
  // One per question, so the held line keys on the row (workspaceId null), never on the workspace.
  const chipRow = useMemo<ChipRow | null>(() => r.chips && onChip ? { key: r.key, workspaceId: null, chips: r.chips } : null, [r.key, r.chips, onChip]);
  const shownLines = chipRow || r.sub ? Math.max(lines, 2) : lines;
  // A Needs-you row cut to its lines shows itself whole on hover or focus, and so does a cut option (client/line-hover.tsx).
  const rowRef = useRef<unknown>(null); const textRef = useRef<unknown>(null);
  const hovers = !compact && r.section === "needs";
  useLineHover({ on: hovers, row: rowRef, text: textRef, skip: "[data-follow-chip]", line: r.title, color: r.color, theme });
  const anchor = useCallback(() => rowRef.current, []);
  // A resource row's … (invariant 287): on a desktop drawn only while the pointer or focus is anywhere on the row,
  // the … included, so the index costs nothing more at rest; always on touch. The row's DOM hover decides it, never the
  // row Pressable's own hover: react-native-web ends that the moment the pointer enters the … (client/hover-within.ts).
  // The phone's sheet is kept (useKept): a view rebuild (crossing 768 px) leaves it open.
  const res = r.res;
  const hover = useHoverWithin(!!res && !compact);
  const [sheet, setSheet] = useKept(res?.kept ?? null, false);
  const [pop, setPop] = useState<MenuAnchor>(null);
  const dots = useRef<View>(null);
  const menuOpen = sheet || !!pop;
  const showDots = !!res && (compact || hover.shown || menuOpen);
  const openMenu = useCallback((anchor: MenuAnchor) => { if (anchor && !compact) setPop(anchor); else setSheet(true); }, [compact, setSheet]);
  const onMenu = useMemo(() => res ? (_s: Workstream, anchor: MenuAnchor) => openMenu(anchor) : undefined, [!!res, openMenu]); // eslint-disable-line react-hooks/exhaustive-deps
  const trigger = useRowMenuTrigger(res ? { key: r.key, title: r.title } as unknown as Workstream : undefined, onMenu, compact);
  // A resource that is a PR previews it on hover and opens its page on a press (invariants 461, 462).
  const prLink = usePrLink(res?.url, rowRef, () => { if (res?.url) openLinkQuietly(res.url, { workspaceId: res.workspaceId }); });
  const go = res ? (e?: unknown) => { if (res.url) { if (prLink) prLink.onPress(e); else openLinkQuietly(res.url, { workspaceId: res.workspaceId }); } else onPress(); } : onPress;
  // A question's row: the title, then its number muted after it (QuestionTitle, invariant 274).
  const rowTitle = (style: TextStyle, n: number) => r.number ? <QuestionTitle plain numberOfLines={n} question={{ id: r.number, title: r.title }} colors={c} style={style} />
    : <RichText plain numberOfLines={n} style={style}>{r.title}</RichText>;
  const row = <Pressable ref={rowRef as never} accessibilityRole={res?.url ? "link" : "button"} accessibilityHint={res?.url ? "Opens the resource" : undefined}
    onLongPress={trigger.onLongPress} delayLongPress={trigger.onLongPress ? 450 : undefined} accessibilityState={{ selected, ...(r.expanded !== undefined ? { expanded: r.expanded } : {}) }} aria-selected={selected} accessibilityLabel={r.a11y ?? [r.number ? questionSpoken({ id: r.number, title: r.title }) : r.title, r.meta].filter(Boolean).join(", ")} onPress={go}
    style={state => ({ ...focusRing((state as { focused?: boolean }).focused, c, true), flexDirection: "row", alignItems: shownLines > 1 ? "flex-start" : "center", gap: 9, marginHorizontal: res ? 0 : compact ? 8 : 6, paddingLeft: 8 + indent, paddingRight: res && showDots ? (compact ? 48 : 34) : 8,
      paddingVertical: shownLines > 1 ? (compact ? (chipRow ? CHIP_SLOP_DOWN.touch : 10) : 6) : 0, minHeight: compact ? 44 : 30, borderRadius: 6, backgroundColor: selected ? c.surface2 : state.pressed ? c.surface2 : (res ? hover.hovered || menuOpen : (state as { hovered?: boolean }).hovered) ? c.surface1 : "transparent" })}>
    {/* A subagent's tree line: a thin rule down the left, so the nesting reads without a box. */}
    {!!r.depth && <View style={{ position: "absolute", left: 8 + indent - 8, top: 0, bottom: 0, width: 1, backgroundColor: c.border }} />}
    <View style={{ width: 16, alignItems: "center", paddingTop: shownLines > 1 ? (compact ? 3 : 2) : 0 }}><RowGlyph icon={r.icon} color={r.color} size={14} theme={theme} /></View>
    {chipRow ? <View ref={textRef as never} style={{ flex: 1, minWidth: 0 }}>
      {rowTitle({ color: c.foreground, fontSize: compact ? 15 : 13, lineHeight: compact ? 20 : 18, fontWeight: selected ? "600" : "400" }, lines)}
      <ChipLine s={chipRow} theme={theme} layout={compact ? "touch" : "dense"} onChip={onChip!} anchor={anchor} hover={!compact} top={compact ? 8 : 5} above={compact ? 20 : 18} />
    </View>
    : r.sub ? <View ref={textRef as never} style={{ flex: 1, minWidth: 0 }}>
      {rowTitle({ color: c.foreground, fontSize: compact ? 15 : 13, lineHeight: compact ? 20 : 18, fontWeight: selected ? "600" : "400" }, 1)}
      <RichText plain numberOfLines={compact ? 2 : 1} style={{ color: c.foregroundMuted, fontSize: compact ? 14 : 12, lineHeight: compact ? 19 : 16 }}>{r.sub}</RichText>
    </View>
    : <View ref={textRef as never} style={{ flex: 1, minWidth: 0 }}>{rowTitle({ minWidth: 0, color: r.muted || r.open.kind === "subagents" ? c.foregroundMuted : c.foreground, fontSize: compact ? 15 : 13, lineHeight: compact ? 20 : 18, fontWeight: selected ? "600" : "400" }, lines)}</View>}
    {!!r.meta && <Text numberOfLines={1} style={{ flexShrink: 0, maxWidth: "46%", color: r.metaColor ?? c.foregroundMuted, fontSize: compact ? 13 : 12, lineHeight: 16, fontVariant: ["tabular-nums"] }}>{r.meta}</Text>}
  </Pressable>;
  if (!res) return row;
  // The … sits beside the row, never inside it (a button never holds another), over the row's end; the row and the …
  // share the View whose DOM hover shows it, so moving from one to the other keeps it.
  const items = resourceMenu(res, !!res.url);
  const menu: RowMenuOpen | null = menuOpen ? { s: { key: r.key, title: r.title } as unknown as Workstream, anchor: pop, sections: [{ key: "resource", items }], returnTo: dots.current as unknown as DomNode | null } : null;
  const pick = (item: RowMenuItem) => { void runResourceAction(item, { title: r.title, details: onPress, copy: () => copyText(res.url ?? ""), pin: res.pin, unpin: res.unpin }); };
  const dotsAt = () => { const b = (dots.current as unknown as DomNode | null)?.getBoundingClientRect?.() as { right?: number; left: number; bottom: number } | undefined; return b ? { x: b.right ?? b.left, y: b.bottom + 4 } : null; };
  return <View ref={trigger.ref} collapsable={false} testID={`follow-up-resource-${r.key}`} {...(hover.props as object)} style={{ marginHorizontal: compact ? 8 : 6 }}>
    {row}
    {prLink?.preview}
    {showDots && <View ref={dots} collapsable={false} style={{ position: "absolute", right: compact ? 0 : 1, top: 0, bottom: 0, justifyContent: "center" }}>
      <IconButton icon="Ellipsis" label={`Actions for ${r.title}`} onPress={() => openMenu(compact ? null : dotsAt())} theme={theme} compact={compact} />
    </View>}
    {menu && <RowMenu menu={menu} theme={theme} onClose={() => { setPop(null); setSheet(false); }} onPick={pick} />}
  </View>;
}

/** A resource's … menu: its page, its link, and Pin or Unpin (each the page's own path; ROW_ACTIONS names the tools). */
function resourceMenu(res: NonNullable<Row["res"]>, hasUrl: boolean): RowMenuItem[] {
  return [
    { key: "details", action: "resource_details", label: "Details", icon: "Info", hint: "Who pinned it and why" },
    ...(hasUrl ? [{ key: "copy", action: "resource_copy" as const, label: "Copy link", icon: "Copy" }] : []),
    res.pinned ? { key: "unpin", action: "resource_unpin", label: "Unpin", icon: "PinOff" } : { key: "pin", action: "resource_pin", label: "Pin", icon: "Pin" },
  ];
}

type ReaderProps = {
  /** A section's whole list, for "N more" (the tab's capped sections and the panel's Needs you). */ listRows: (s: IndexSection) => Row[];
  open: Open; workspace: Workspace; theme: Theme; compact: boolean; now: number; place: ViewPlace; wide: boolean; rows: readonly InboxRow[];
  cards: Index["cards"]; linked: Index["linked"]; res: Index["res"]; openAgent?: (id: string) => void; browserReady: boolean; parts: ReaderParts;
  onAnswered: () => void; onPick: (o: Open) => void;
  /** The view's one Back (invariant 270): one step of its history; null at the start of the tab (the overview). */
  back: (() => void) | null;
  nav: { prev: (() => void) | null; next: (() => void) | null; where: string } | null;
  position: { at: number; of: number; prev: (() => void) | null; next: (() => void) | null } | null;
  /** The index (the Overview's board reads its rows). */ index: Index;
  /** Inside the Overview's Needs-you card: the page's body alone, no scroll, no Back, no sticky foot. */ bare?: boolean;
  /**
   * The Overview card's ask (invariant 343): held by the view, so the index marks it and an index press on the Overview
   * moves the card there. Null: the first ask.
   */
  boardAsk?: string | null; setBoardAsk?: (key: string | null) => void;
};
function Reader(props: ReaderProps) {
  const { listRows, open, workspace: w, theme, compact, now, place, wide, rows, cards, linked, res, openAgent, browserReady, parts, onAnswered, onPick, back, nav, position, index, bare = false } = props;
  const c = theme.colors; const t = text(c, compact);
  const paseo = usePaseo();
  const sendReply = useSendItemReply();
  const pin = usePinResource(w.id);
  const pad = compact ? 16 : 28;
  const beside = place === "panel";
  const [replying, setReplying] = useState(false);
  const [waive, setWaive] = useState<string | null>(null);
  // The reader's content width, measured: whether a card's reply box fits beside it (invariant 301).
  // Steady (invariant 834): the card-and-context row comes and goes by this width, inside the reader's scroll view.
  const [readerW, setReaderW] = useSteadyWidth(0);
  const readerBox = useFirstWidth(readerW, setReaderW);
  // The Overview's goal (two lines until Read all) and its grouped rows, opened in place.
  const [goalOpen, setGoalOpen] = useState(false);
  // A queued fix and why it waits (invariant 295): Home's Sending answer, the governor's hold included.
  const hold = useAutoSendHold(!!queuedFix(w, now, null));
  const fix = queuedFix(w, now, hold);
  const [openGroups, setOpenGroups] = useState<readonly string[]>([]);
  const bigTitle = compact ? t.title : { color: c.foreground, fontSize: 18, lineHeight: 25, fontWeight: "600" as const };
  // The reply box under agent, PR and card items; never under a question (one text box at a time), never beside the chat.
  // About a row or a card (`item`), the words go through follow.reply-item: the worker names it, finds who can answer and marks it.
  const reply = (agentId: string, about: string | null, name = "the main agent", inRow = false, item: { target: ReplyTarget; title: string } | null = null) => beside ? null : <View style={{ marginTop: inRow ? 0 : 20, marginHorizontal: -14 }}>
    {item && <ReplyMark reply={{ ...item, repliedAt: repliedAt(w.replies, replyKey(item.target), item.title) }} theme={theme} compact={compact} style={{ paddingHorizontal: 14, paddingBottom: inRow ? 0 : 8 }} />}
    <ReplyBox theme={theme} compact={compact} agentName={name} hint={null} placeholder={`Reply to ${name}`} target={{ kind: "agent", agentId }} about={item?.target} docked={inRow}
      onSend={async (words, images) => { if (item) await sendReply(item, words, images); else await sendToAgent(paseo.agents.ref(agentId), about ? `About ${about}: ${words}` : words, images?.length ? { images } : undefined); }} />
  </View>;
  // The shared Reply where no box sits under the item: its link, then the field in place.
  const itemReply = (n: NeedItem) => { const r = replyOf(w, n); return r && <View style={{ gap: 8, marginTop: 8, alignItems: "flex-start" }}><ItemReplyLink reply={r} theme={theme} compact={compact} /><ItemReplyForm reply={r} theme={theme} compact={compact} /></View>; };
  const head = (icon: string, color: string, title: string | { id: string; title: string }, meta?: ReactNode) => <View style={{ gap: 4, marginBottom: 14, maxWidth: HEAD_MAX }}>
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10 }}>
      <View style={{ paddingTop: compact ? 4 : 3 }}><RowGlyph icon={icon} color={color} size={16} theme={theme} /></View>
      {typeof title === "string" ? <RichText plain style={[bigTitle, { flex: 1, minWidth: 0 }]}>{title}</RichText>
        : <QuestionTitle plain question={title} colors={c} style={[bigTitle, { flex: 1, minWidth: 0 }]} />}
      {position && !nav && <View style={{ flexDirection: "row", alignItems: "center", gap: 2, flexShrink: 0 }}>
        <Text style={[t.meta, { marginRight: 4 }]}>{position.at} of {position.of}</Text>
        <IconButton icon="ChevronUp" label="Previous" disabled={!position.prev} onPress={() => position.prev?.()} theme={theme} compact={compact} />
        <IconButton icon="ChevronDown" label="Next" disabled={!position.next} onPress={() => position.next?.()} theme={theme} compact={compact} />
      </View>}
    </View>
    {meta ? <View style={{ paddingLeft: 26 }}>{typeof meta === "string" ? <Text style={t.meta}>{meta}</Text> : meta}</View> : null}
  </View>;
  let body: ReactNode = null;
  switch (open.kind) {
    case "need": {
      const n = open.item;
      // Follow-up's own PR brief folded into its Send or reviewers row keeps its words here, under the row's head
      // (one-ask-reads-the-same-everywhere). An agent's needs_you never rides on another item, and a question card
      // shows only its question (carriesBriefWords, one-needs-you-item-per-ask).
      const said0 = parts.brief?.ask as { ask?: string; context?: string | null; source?: string } | undefined;
      const carried = !!said0 && carriesBriefWords(n, said0) && needsEntries(needsYou(w, now), needsExtra(w, parts)).some(e => e.kind === "item" && e.item.key === n.key && e.withBrief);
      const said = carried ? said0! : null;
      const briefWords = said && (said.ask || said.context) ? <View testID="follow-up-r-folded-brief" style={{ gap: 4, marginBottom: 14, paddingLeft: 26 }}>
        {!!said.ask && <RichText selectable style={[t.body, { color: c.foreground }]}>{said.ask}</RichText>}
        {!!said.context && <RichText selectable style={[t.body, { color: c.foregroundMuted }]}>{said.context}</RichText>}
      </View> : null;
      if (n.kind === "question") {
        const q = (w.questions ?? []).find(x => x.id === n.questionId);
        body = q ? <>{head("MessageCircleQuestion", runsNow(q) ? c.foregroundMuted : c.statusWarning, q)}
          <CardOpenContext.Provider value={id => onPick({ kind: "card", id, from: open })}>
            <QuestionBody key={q.id} workspace={w} question={q} theme={theme} compact={compact} now={now} openAgent={openAgent} onAnswered={onAnswered} dismissAt="foot"
              split={wide} footSticky={!wide && !bare} footExtra={wide || bare ? null : <View style={{ gap: 8 }}>
                {/* Later leaves it in Needs you and opens the next ask; Reply writes to the agent that asked. */}
                <View style={{ flexDirection: "row", gap: 8 }}>
                  {position?.next && <View style={{ flex: 1 }}><Button theme={theme} compact={compact} grow kind="ghost" icon="ArrowRight" title="Later" accessibilityLabel={`Leave ${q.id} for later and open the next ask`} onPress={() => position.next?.()} /></View>}
                  {!beside && <View style={{ flex: 1 }}><Button theme={theme} compact={compact} grow kind="ghost" icon="Reply" title="Reply" accessibilityLabel={`Reply to the agent that asked ${q.id}`} onPress={() => setReplying(v => !v)} /></View>}
                </View>
                {replying && reply(q.askedBy ?? w.mainAgentId, q.id, q.askedBy && q.askedBy !== w.mainAgentId ? "the agent" : "the main agent")}
              </View>} />
          </CardOpenContext.Provider>
        </> : null;
      } else if (n.kind === "merge" || n.kind === "reviewers") {
        body = <>{head(n.kind === "merge" ? "GitMerge" : "Users", n.kind === "merge" ? readable(c.statusSuccess, c) : c.statusWarning, n.title, n.detail)}{briefWords}
          <PrDetail workspace={w} prKey={n.prKey} intent={n.kind === "merge" ? "merge" : "reviewers"} theme={theme} compact={compact} browserReady={browserReady} />
          {beside ? itemReply(n) : reply(w.mainAgentId, null, "the main agent", false, { target: { workspaceId: w.id, key: n.key }, title: n.title })}</>;
      } else if (n.kind === "send") {
        // The index row's glyph and colour (needLook): one ask wears one icon in the row and the reader.
        const l = needLook({ kind: "item", item: n });
        // Its Send is here (invariant 317): the Messages strip below leaves a send that waits on you to Needs you.
        body = <>{head(l.icon, headlineColor(l.tone, c), `Send ${n.what}`, needWords(n, w).line ?? undefined)}{briefWords}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 12, marginBottom: 4 }}><SendButton w={w} item={n} theme={theme} compact={compact} />{(() => { const failing = onlyFailingPr(w.prs); return failing && <RerunChecksButton workspaceId={w.id} pr={failing} theme={theme} compact={compact} />; })()}</View>
          {itemReply(n)}
          <View style={{ marginHorizontal: compact ? -16 : -12 }}>{parts.messages}</View>
          {failingPrs(w).map(p => <View key={p.key} style={{ marginTop: 18, paddingTop: 16, borderTopWidth: 1, borderTopColor: c.border }}>
            <PrDetail workspace={w} prKey={p.key} intent={null} theme={theme} compact={compact} browserReady={browserReady} />
          </View>)}</>;
      } else {
        // Every other ask (a hold, a retry, a stuck run, a check…) is Needs you's own row, with its own actions.
        // Flush: the reader's own measure, no first hairline (the nav's line is above it already; no empty band between them).
        body = <NeedsYouList workspace={w} theme={theme} compact={compact} now={now} flush rows={[n]} actions={{ openAgent, openPr: key => onPick({ kind: "pr", key }), openQuestion: () => undefined }} />;
      }
      break;
    }
    case "answer": {
      const r = parts.asked.find(x => x.id === open.id);
      body = r ? <AnswerReader r={r} w={w} theme={theme} compact={compact} now={now} openAgent={openAgent} head={head} onRead={onAnswered} /> : <Text style={t.meta}>This question is no longer kept.</Text>;
      break;
    }
    case "questions": body = <View style={{ marginHorizontal: compact ? -16 : -12, marginTop: compact ? -12 : -12 }}>
      <YourQuestionsCard workspaceId={w.id} mainAgentId={w.mainAgentId} theme={theme} compact={compact} openAgent={openAgent} style={{ marginTop: 0, borderWidth: 0 }} historyOpen />
    </View>; break;
    case "waiting": { const items = waitingOnOthers(w, now);
      body = <>{head("Clock", c.foregroundMuted, waitingLine(items.length) ?? "Nothing waits on others", "Not yours to act on now: each waits on a reviewer or another person.")}
        <NeedsYouList workspace={w} theme={theme} compact={compact} now={now} flush rows={items} actions={{ openAgent, openPr: key => onPick({ kind: "pr", key }), openQuestion: () => undefined }} /></>;
      break; }
    // Say it once (invariant 343): the brief's card carries its kind and its ask, so the reader adds no second title;
    // only the walk ("2 of 6", Previous, Next) sits above it when there is one.
    case "brief": body = parts.brief ? <>{position && !nav && <View style={{ flexDirection: "row", justifyContent: "flex-end", alignItems: "center", gap: 2, marginBottom: 6 }}>
        <Text style={[t.meta, { marginRight: 4 }]}>{position.at} of {position.of}</Text>
        <IconButton icon="ChevronUp" label="Previous" disabled={!position.prev} onPress={() => position.prev?.()} theme={theme} compact={compact} />
        <IconButton icon="ChevronDown" label="Next" disabled={!position.next} onPress={() => position.next?.()} theme={theme} compact={compact} />
      </View>}<View style={{ marginHorizontal: bare ? 0 : compact ? -16 : -12 }}>{parts.brief.card}</View></> : null; break;
    case "permissions": body = <>{head("ShieldQuestion", c.statusWarning, "Allow or deny", "An agent waits for your answer before it runs the tool.")}<View style={{ marginHorizontal: compact ? -16 : -12 }}>{parts.permissions}</View></>; break;
    case "pr": {
      const p = w.prs.find(x => x.key === open.key);
      body = p ? <>
        <PrDetail workspace={w} prKey={p.key} intent={null} theme={theme} compact={compact} browserReady={browserReady} />
        {repairing(p) && <PrRepairs w={w} prKey={p.key} now={now} theme={theme} compact={compact} onPick={onPick} />}
      </> : <Text style={t.meta}>This PR is no longer tracked here.</Text>;
      break;
    }
    case "stack": {
      const prs = stackOrder(w.prs.filter(p => p.stack === open.stack));
      body = <>{head("Layers", c.foreground, open.stack, `${prs.length} PRs, in merge order`)}<StackLadder w={w} prs={prs} now={now} theme={theme} compact={compact} onPick={onPick} fix={fix} /></>;
      break;
    }
    case "prs-all": {
      const groups = stackRows(w.prs, x => shownTone(x, w, now));
      const { rows, folded, words } = loneFold(groups);
      body = <>{head("GitPullRequest", c.foreground, "All pull requests", allWords(w.prs.length, groups))}
        {rows.map(g => <View key={g.kind === "lone" ? g.pr.key : g.stack} style={{ marginBottom: 18 }}>
          {g.kind === "stack" ? <AllStack w={w} stack={g.stack} words={g.words} now={now} theme={theme} compact={compact} onPick={onPick} fix={fix} />
            : <StackLadder w={w} prs={[g.pr]} now={now} theme={theme} compact={compact} onPick={onPick} fix={fix} />}
        </View>)}
        {folded.length > 0 && <LoneFinished w={w} prs={folded} words={words} now={now} theme={theme} compact={compact} onPick={onPick} fix={fix} />}</>;
      break;
    }
    case "card": case "earlier": {
      if (open.kind === "earlier") {
        body = <>{head("History", c.foregroundMuted, "Earlier", "Older cards. Open one to read it whole.")}
          {cards.earlier.map(x => <Pressable key={x.id} accessibilityRole="button" onPress={() => onPick({ kind: "card", id: x.id })}
            style={s => ({ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 10, paddingHorizontal: 8, borderRadius: 6, backgroundColor: (s as { hovered?: boolean }).hovered ? c.surface1 : "transparent" })}>
            <Icon name={cardGlyph(x)} size={14} color={c.foregroundMuted} />
            <View style={{ flex: 1, minWidth: 0 }}><RichText plain numberOfLines={1} style={t.label}>{x.title}</RichText>{!!x.summary && <RichText plain numberOfLines={1} style={t.small}>{x.summary}</RichText>}</View>
            <Text style={t.small}>{ago(x.updatedAt, now)}</Text>
          </Pressable>)}</>;
        break;
      }
      const card = cards.byId.get(open.id);
      const cardReply = (inRow: boolean) => card && reply(card.by, null, card.by === w.mainAgentId ? "the main agent" : card.byTitle?.trim() || "the agent", inRow, { target: { workspaceId: w.id, card: card.id }, title: card.title });
      // Wide (invariant 301): the card up to READER_CARD_MAX, its reply box beside it once the reader holds both, else
      // under it at the card's width.
      body = card ? wide && readerW >= READER_CARD_MAX + 28 + CONTEXT_MIN ? <View testID="follow-up-card-row" style={{ flexDirection: "row", alignItems: "flex-start", gap: 28 }}>
        <View style={{ flex: 1, minWidth: 0, maxWidth: READER_CARD_MAX }}><View style={{ marginHorizontal: compact ? -16 : 0 }}><ShownCard card={card} workspace={w} theme={theme} compact={compact} now={now} place="large" reply={beside} openQuestion={id => { const it = needsYou(w, now).find(x => x.kind === "question" && x.questionId === id); if (it) onPick({ kind: "need", item: it }); }} /></View></View>
        <View style={{ flex: 1, minWidth: CONTEXT_MIN, maxWidth: CONTEXT_MAX }}>{cardReply(true)}</View>
      </View> : <View style={{ maxWidth: READER_CARD_MAX }}>
        <View style={{ marginHorizontal: compact ? -16 : 0 }}><ShownCard card={card} workspace={w} theme={theme} compact={compact} now={now} place="large" reply={beside} openQuestion={id => { const it = needsYou(w, now).find(x => x.kind === "question" && x.questionId === id); if (it) onPick({ kind: "need", item: it }); }} /></View>
        {cardReply(false)}
      </View> : <Text style={t.meta}>This card is no longer shown.</Text>;
      break;
    }
    case "task": case "tasks-done": {
      const tasks = followUpObligations(w).filter(o => open.kind === "task" ? o.id === open.id : o.status === "done" || o.status === "waived");
      const entries = open.kind === "task" ? needsEntries(needsYou(w, now), needsExtra(w, parts)) : [];
      body = <>{open.kind === "tasks-done" && head("CircleCheck", readable(c.statusSuccess, c), "Done tasks")}
        {tasks.map(o => <View key={o.id} style={{ marginBottom: 16 }}>
          {open.kind === "task" ? head(taskWaitsOnYou(o, entries, w.questions) ? "CircleAlert" : "Circle", c.foregroundMuted, o.title, [taskWordFor(o, w, entries), o.afterPrs.length ? `after ${o.afterPrs.map(k => prRef(k)).join(", ")} merges` : null].filter(Boolean).join(" · "))
            : <RichText plain style={t.label}>{o.title}</RichText>}
          {!!o.evidence && <RichText selectable style={[t.body, { color: c.foregroundMuted, paddingLeft: open.kind === "task" ? 26 : 0 }]}>{o.evidence}</RichText>}
          {/* a-developer-can-retire-one-task (#633): the same Not needed as the Tasks card's, in the new view too. */}
          {open.kind === "task" && o.status !== "done" && o.status !== "waived" && !o.movedTo && <View style={{ flexDirection: "row", marginTop: 12, paddingLeft: 26 }}>
            <Button theme={theme} compact={compact} kind="secondary" icon="CircleSlash" title="Not needed…" accessibilityLabel={`Mark ${o.title} not needed`} onPress={() => setWaive(o.id)} />
          </View>}
        </View>)}
        <NotNeededSheet o={tasks.find(x => x.id === waive) ?? null} w={w} theme={theme} compact={compact} onClose={() => setWaive(null)} /></>;
      break;
    }
    case "link": case "found": {
      // A resource's page: what it is, who pinned it and why, Open, and Pin or Unpin (invariant 273). Found: every link
      // seen in the work and not pinned, each with Pin.
      const i = open.kind === "link" ? linked.find(x => itemRef(x) === open.key) ?? linked.find(x => x.key === open.key) : null;
      const pinned = !!i && res.pinned.includes(i) && i !== res.detectedSpec;
      body = open.kind === "link" ? <>{head(i?.spec ? "FileText" : "Link", c.foreground, (i ? resName(i, w.mainAgentId) : "Resource"), i ? resourceWho(i, pinned, w.mainAgentId) : null)}
        {!!i?.why && <RichText selectable style={[t.body, { color: c.foregroundMuted, marginBottom: 8 }]}>{i.why}</RichText>}
        {i && <LinkLine theme={theme} compact={compact} glyph={i.spec ? "FileText" : `kind:${i.kind}`} title={resName(i, w.mainAgentId)} url={i.url ?? i.key} onPress={e => i.url && pressBeside(i.url, () => openLinkQuietly(i.url!, { workspaceId: w.id }), e)} />}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 12 }}>
          {i && (pinned ? <Button theme={theme} compact={compact} kind="secondary" icon="PinOff" title="Unpin" accessibilityLabel={`Unpin ${resName(i, w.mainAgentId)}`} onPress={() => pin.unpin(i)} />
            : <Button theme={theme} compact={compact} kind="secondary" icon="Pin" title="Pin" accessibilityLabel={`Pin ${resName(i, w.mainAgentId)}`} onPress={() => pin.pin(i)} />)}
          <Button theme={theme} compact={compact} kind="ghost" icon="Pencil" title="Edit resources" onPress={parts.editLinks} />
        </View></>
      : <>{head("Search", c.foreground, "Found", "Links seen in the work. Pin the ones that matter.")}
        {res.found.map(x => <View key={itemRef(x)} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <View style={{ flex: 1, minWidth: 0 }}><LinkLine theme={theme} compact={compact} glyph={x.spec ? "FileText" : `kind:${x.kind}`} title={resName(x, w.mainAgentId)} url={x.url ?? x.key} onPress={e => x.url && pressBeside(x.url, () => openLinkQuietly(x.url!, { workspaceId: w.id }), e)} /></View>
          <IconButton icon="Pin" label={`Pin ${resName(x, w.mainAgentId)}`} onPress={() => pin.pin(x)} theme={theme} compact={compact} />
        </View>)}</>;
      break;
    }
    case "agent": case "subagents": {
      const id = open.id;
      const n = workspaceNow(w, rows, now).find(x => x.agentId === id);
      const node = open.kind === "agent" ? open.node : undefined;
      const main = id === w.mainAgentId;
      const who = main ? "Main agent" : node?.title ?? rows.find(r => r.agentId === id)?.title?.trim() ?? w.taskAgents?.[id]?.title?.trim() ?? "Agent";
      const busy = n ? n.state.kind === "working" : node?.status === "running";
      body = <>{head(busy ? SPIN : "Bot", busy ? runningColor(c) : c.foregroundMuted, who, node ? nodeLine(node, now) : [n?.work?.text === who ? null : n?.work?.text, n?.state.text ? lowerLead(n.state.text) : null].filter(Boolean).join(" · "))}
        <View style={{ marginHorizontal: compact ? -16 : -12 }}>
          <RecentSteps agentId={id} name={main ? "the main agent" : who} theme={theme} compact={compact} steps={wide ? 18 : 10} place={place} reply={!beside} prs={w.prs} openAgent={openAgent} />
        </View></>;
      break;
    }
    case "list": {
      // "N more": a section's whole list, each row opening its item.
      const all = listRows(open.section);
      body = <>{head("List", c.foreground, SECTION_LABEL[open.section] || "All", `${all.length} in all`)}
        <View style={{ marginHorizontal: compact ? -8 : -6 }}>{all.map(r => <IndexRow key={r.key} row={r} selected={false} theme={theme} compact={compact} lines={r.section === "needs" ? 2 : 1} onPress={() => onPick(r.open)} />)}</View></>;
      break;
    }
    case "overview": {
      // The board (invariant 343): the goal and its resources on top, then Needs you as one card, the main agent and
      // the lists, in as many columns as the width holds (shared/overview-board.ts).
      body = <Board {...props} fix={fix} hold={hold} goalOpen={goalOpen} setGoalOpen={setGoalOpen} openGroups={openGroups} setOpenGroups={setOpenGroups} />;
      break;
    }
  }
  if (bare) return <DismissReveal.Provider value="always"><View testID="follow-up-board-ask">{body}</View></DismissReveal.Provider>;
  return <View style={{ flex: 1, minHeight: 0 }}>
    {nav && <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 8, minHeight: 48, borderBottomWidth: 1, borderBottomColor: c.border }}>
      {back && <BackButton theme={theme} compact={compact} onPress={back} />}
      <Text numberOfLines={1} style={[t.meta, { flex: 1, textAlign: "center" }]}>{nav.where}</Text>
      <IconButton icon="ChevronUp" label="Previous" disabled={!nav.prev} onPress={() => nav.prev?.()} theme={theme} compact={compact} />
      <IconButton icon="ChevronDown" label="Next" disabled={!nav.next} onPress={() => nav.next?.()} theme={theme} compact={compact} />
    </View>}
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: pad, paddingTop: back && !nav ? 8 : compact ? 16 : 22, paddingBottom: 32 }}>
      {back && !nav && <BackButton theme={theme} compact={compact} onPress={back} top />}
      {/* Cards read at full width; everything else keeps a readable measure. */}
      {/* The item open here is the selected one, so its Remove x shows without hover, as on Home's detail pane and Catch
          up's card (dismissing-anything-in-needs-you-sends-the-agent-nothing). */}
      {/* Wide screens (invariant 301): a question takes its columns (shared/question-layout.ts), a card reads up to
          READER_CARD_MAX, and running text keeps READER_TEXT_MAX. */}
      <DismissReveal.Provider value="always"><View ref={readerBox} onLayout={e => setReaderW(e.nativeEvent.layout.width)} style={{ width: "100%", maxWidth: open.kind === "overview" ? undefined : open.kind === "card" ? READER_CARD_MAX + 28 + CONTEXT_MAX : wide && open.kind === "need" && open.item.kind === "question" ? QUESTION_ROW_MAX : READER_TEXT_MAX }}>{body}</View></DismissReveal.Provider>
    </ScrollView>
  </View>;
}

/** A task's word (shared/view-r.ts taskWord): "Waiting on you" only while Needs you lists its ask; answered, the agent's turn. */
const taskWordFor = (o: Workspace["obligations"][number], w: Workspace, entries: readonly NeedEntry[]) =>
  taskWord(o.status, taskWaitsOnYou(o, entries, w.questions), !!linkedQuestion(o, w)?.answer);
const repairing = (p: Pr) => !!p.snapshot && p.snapshot.state === "OPEN" && (p.snapshot.failedChecks.length > 0 || !!p.snapshot.otherFailedChecks?.length || !!p.snapshot.conflict || !!p.snapshot.threads.length);
const failingPrs = (w: Workspace) => w.prs.filter(p => p.snapshot?.state === "OPEN" && (p.snapshot.failedChecks.length > 0 || !!p.snapshot.otherFailedChecks?.length || p.snapshot.conflict));

/** A subagent's line: its state in words and how long ago it last moved. */
function nodeLine(n: AgentTreeNode, now: number): string {
  const when = n.lastActivityAt ? ago(n.lastActivityAt, now) : null;
  return n.status === "running" || n.status === "initializing" ? "working" : n.status === "error" ? "stopped with an error" : n.status === "closed" ? `closed${when ? ` · ${when}` : ""}` : `idle${when ? ` · ${when}` : ""}`;
}

function cardGlyph(card: ViewCard): string {
  const kinds = new Set<string>(card.blocks.map(b => b.type));
  return kinds.has("chart") ? "ChartColumn" : kinds.has("table") ? "Table" : kinds.has("list") ? "ListChecks" : kinds.has("media") ? "Image" : kinds.has("code") ? "Code" : kinds.has("files") ? "Files" : "LayoutList";
}

/** One stack's PRs, base to top, joined by the stack line: each PR's state in words, its checks and what's queued for its agent. */
function StackLadder({ w, prs, now, theme, compact, onPick, fix }: { w: Workspace; prs: readonly Pr[]; now: number; theme: Theme; compact: boolean; onPick: (o: Open) => void; fix: QueuedFix | null }) {
  const c = theme.colors; const t = text(c, compact);
  const live = w.batches.filter(b => b.state === "pending" || b.state === "sending" || b.state === "sent" || b.state === "uncertain");
  return <View>
    {prs.map((p, i) => {
      const tone = shownTone(p, w, now); const st = compactPrStatus(p); const s = p.snapshot;
      const own = ownerRepairFor(w, p.key);
      const mine = [...live, ...(own ? [own] : [])].flatMap(b => b.tasks.filter(x => x.target === p.key).map(x => ({ kind: x.kind, sent: b.state === "sent", batch: b.id })));
      // Queued for the agent, and why it waits (the governor's hold included): the Sending answer's words, never our own.
      const ours = !!fix && mine.some(x => !x.sent && x.batch === fix.batchId);
      // Invariant 463: past its settle minute and still waiting, it says since when ("Restack waiting since 16:09 · why").
      const words = queuedWords(mine, ours && fix!.since ? sinceWords(fix!.since, now) : null);
      const queued = words && ours ? `${words} · ${fix!.why}` : words;
      const checks = s?.state === "OPEN" ? checksLine(p) : null;
      return <Pressable key={p.key} accessibilityRole="button" accessibilityLabel={`${refOf(p.repo, p.number)} ${s?.title ?? ""}, ${st.label}`} onPress={() => onPick({ kind: "pr", key: p.key })}
        style={state => ({ ...focusRing((state as { focused?: boolean }).focused, c, true), flexDirection: "row", gap: 12, paddingRight: 8, borderRadius: 6, backgroundColor: (state as { hovered?: boolean }).hovered ? c.surface1 : "transparent" })}>
        {/* The stack line: a dot per PR on one rule, base at the top of the list. */}
        <View style={{ width: 16, alignItems: "center" }}>
          <View style={{ width: 2, height: 12, backgroundColor: i === 0 ? "transparent" : c.border }} />
          <View style={{ width: 10, height: 10, borderRadius: 5, borderWidth: 2, borderColor: toneColor(c, tone), backgroundColor: tone === "merged" ? toneColor(c, tone) : c.surface0 }} />
          <View style={{ width: 2, flex: 1, backgroundColor: i === prs.length - 1 ? "transparent" : c.border }} />
        </View>
        <View style={{ flex: 1, minWidth: 0, paddingVertical: 6, gap: 2 }}>
          <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
            <RichText plain numberOfLines={1} style={[t.label, { flex: 1, minWidth: 0 }]}>{s?.title ?? `${refOf(p.repo, p.number)}`}</RichText>
            <Text style={[t.meta, { flexShrink: 0, color: tone === "danger" || tone === "warning" ? toneColor(c, tone) : c.foregroundMuted }]}>{refOf(p.repo, p.number)} · {prWord(st.label)}</Text>
          </View>
          {!!checks && <Text numberOfLines={2} style={t.small}>{checks}</Text>}
          {!!queued && <Text numberOfLines={1} style={t.small}>{queued}</Text>}
        </View>
      </Pressable>;
    })}
  </View>;
}

/** One stack in All pull requests: its name and words over its ladder; a stack that merged whole is folded to one line. */
function AllStack({ w, stack, words, now, theme, compact, onPick, fix }: { w: Workspace; stack: string; words: string; now: number; theme: Theme; compact: boolean; onPick: (o: Open) => void; fix: QueuedFix | null }) {
  const c = theme.colors; const t = text(c, compact);
  const prs = stackOrder(w.prs.filter(p => p.stack === stack));
  const settled = prs.filter(foldedPr);
  const [showMerged, setShowMerged] = useState(false);
  const shown = showMerged ? prs : prs.filter(p => !settled.includes(p));
  return <View style={{ gap: 4 }}>
    <Pressable accessibilityRole="button" onPress={() => onPick({ kind: "stack", stack })} style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 4 }}>
      <Icon name="Layers" size={14} color={c.foreground} /><Text style={[t.label, { flex: 1 }]}>{stack}</Text><Text style={t.meta}>{words}</Text>
    </Pressable>
    <StackLadder w={w} prs={shown} now={now} theme={theme} compact={compact} onPick={onPick} fix={fix} />
    {settled.length > 0 && <MergedToggle open={showMerged} words={`${settled.length} merged${notDeployedWords(settled)}`} indent={28} theme={theme} compact={compact} onPress={() => setShowMerged(v => !v)} />}
  </View>;
}

/** All pull requests' finished PRs outside a stack, behind one toggle after everything else (`finished-prs-fold`). */
function LoneFinished({ w, prs, words, now, theme, compact, onPick, fix }: { w: Workspace; prs: readonly Pr[]; words: string; now: number; theme: Theme; compact: boolean; onPick: (o: Open) => void; fix: QueuedFix | null }) {
  const [open, setOpen] = useState(false);
  return <View style={{ gap: 4 }}>
    <MergedToggle open={open} words={words} indent={0} theme={theme} compact={compact} onPress={() => setOpen(v => !v)} />
    {open && prs.map(p => <StackLadder key={p.key} w={w} prs={[p]} now={now} theme={theme} compact={compact} onPick={onPick} fix={fix} />)}
  </View>;
}

/** The row that shows and hides finished PRs in All pull requests. */
function MergedToggle({ open, words, indent, theme, compact, onPress }: { open: boolean; words: string; indent: number; theme: Theme; compact: boolean; onPress: () => void }) {
  const c = theme.colors; const t = text(c, compact);
  return <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={onPress} style={{ alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: compact ? 10 : 4, paddingLeft: indent }}>
    <Icon name={open ? "ChevronDown" : "ChevronRight"} size={12} color={c.foregroundMuted} />
    <Text style={t.meta}>{open ? "Hide merged" : words}</Text>
  </Pressable>;
}

/** What a PR's checks are doing, in words: the failed ones by name, else running or passed. */
function checksLine(p: Pr): string | null {
  const s = p.snapshot; if (!s) return null;
  const failed = [...s.failedChecks, ...(s.otherFailedChecks ?? [])];
  if (failed.length) return `Failed: ${failed.join(", ")}`;
  const state = checksState(s);
  return state === "running" ? "Checks running" : state === "not-started" ? "Checks haven't started" : state === "cancelled" ? `Cancelled: ${s.cancelledChecks!.join(", ")}` : "Checks passed";
}

/**
 * The view's one Back (invariant 270, one-back-follows-history): plain "Back", never where it goes; it goes one step
 * back in the view's history, as Esc and ← do. Every back in the view is this one.
 */
function BackButton({ theme, compact, onPress, top }: { theme: Theme; compact: boolean; onPress: () => void; /** At the top of the tab's reader, on its own line. */ top?: boolean }) {
  const c = theme.colors; const t = text(c, compact);
  return <Pressable testID="follow-up-back" accessibilityRole="button" accessibilityLabel="Back" onPress={onPress}
    style={s => ({ ...focusRing((s as { focused?: boolean }).focused, c, true), ...(top ? { alignSelf: "flex-start" as const, marginLeft: -10, marginBottom: 6 } : null), flexDirection: "row", alignItems: "center", gap: 2, minHeight: compact ? 44 : 28, paddingHorizontal: 6, borderRadius: 6, backgroundColor: s.pressed ? c.surface2 : (s as { hovered?: boolean }).hovered ? c.surface1 : "transparent" })}>
    <Icon name="ChevronLeft" size={compact ? 18 : 16} color={c.foreground} /><Text style={[t.label, { fontWeight: "500" }]}>Back</Text>
  </Pressable>;
}

/**
 * An answer to the developer's own question, opened: the question, the whole answer, Read · Reply · Make a task · Open
 * chat (Your questions' own item). Opening it reads it (`seen`, invariant 259), so it settles: the index row folds into
 * Your questions while the reader keeps it. Read moves the reader on like an answered ask (`onAnswered`: the next ask,
 * else the overview), so nothing read stays on screen with its Read still live (invariant 318).
 */
function AnswerReader({ r, w, theme, compact, now, openAgent, head, onRead }: { r: ContextRequest; w: Workspace; theme: Theme; compact: boolean; now: number; openAgent?: (id: string) => void; onRead: () => void;
  head: (icon: string, color: string, title: string, meta?: ReactNode) => ReactNode }) {
  const c = theme.colors;
  const { source } = useContextStore();
  useEffect(() => { if (unreadAnswer(r) && source?.questionAction) void source.questionAction({ id: r.id, action: "seen" }).catch(() => undefined); }, [r.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return <>{head("MessageSquareReply", c.foregroundMuted, "Your question", answerMeta(r, now, w.mainAgentId))}
    <View style={{ marginHorizontal: compact ? -16 : -12, marginTop: -12 }}><AnswerItem r={r} theme={theme} compact={compact} now={now} mainAgentId={w.mainAgentId} openAgent={openAgent} meta={false} onRead={onRead} /></View>
  </>;
}

/** A quiet inline link under a tile's list (All pull requests, Edit resources). */
function InlineLink({ label, theme, compact, onPress, icon }: { label: string; theme: Theme; compact: boolean; onPress: () => void; icon: string }) {
  const c = theme.colors; const t = text(c, compact);
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
    style={s => ({ alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 4, marginBottom: 12, marginLeft: -6, paddingVertical: compact ? 10 : 4, paddingHorizontal: 6, borderRadius: 6, backgroundColor: s.pressed ? c.surface2 : (s as { hovered?: boolean }).hovered ? c.surface1 : "transparent" })}>
    <Icon name={icon} size={14} color={c.foregroundMuted} /><Text style={[t.meta, { color: c.foreground }]}>{label}</Text>
  </Pressable>;
}

function LinkLine({ theme, compact, icon, glyph, title, url, onPress }: { theme: Theme; compact: boolean; icon?: string; glyph?: string; title: string; url: string; onPress: (e?: unknown) => void }) {
  const c = theme.colors; const t = text(c, compact);
  return <Pressable accessibilityRole="link" accessibilityLabel={`${title}, opens ${url}`} onPress={onPress}
    style={s => ({ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: compact ? 12 : 8, paddingHorizontal: 8, marginHorizontal: -8, borderRadius: 6, backgroundColor: (s as { hovered?: boolean }).hovered ? c.surface1 : "transparent" })}>
    <RowGlyph icon={glyph ?? icon ?? "Link"} color={c.foregroundMuted} size={14} theme={theme} />
    <View style={{ flex: 1, minWidth: 0 }}><RichText plain numberOfLines={1} style={t.label}>{title}</RichText><Text numberOfLines={1} style={t.small}>{url}</Text></View>
    <Icon name="ExternalLink" size={13} color={c.foregroundMuted} />
  </Pressable>;
}

/** All pull requests' subtitle: "7 PRs in 2 stacks and 1 lone PR", each kind named only when there is one. */
function allWords(prs: number, groups: readonly { kind: "stack" | "lone" }[]): string {
  const stacks = groups.filter(g => g.kind === "stack").length; const lone = groups.length - stacks;
  const parts = [stacks ? `${stacks} ${stacks === 1 ? "stack" : "stacks"}` : null, lone ? `${lone} lone ${lone === 1 ? "PR" : "PRs"}` : null].filter(Boolean);
  return `${prs} ${prs === 1 ? "PR" : "PRs"}${parts.length ? ` in ${parts.join(" and ")}` : ""}`;
}

/** A PR's state as the index's right slot says it: the PR rows' own words, short and lower case. */
export function prWord(label: string): string {
  const words: Record<string, string> = { Conflicts: "conflict", "Checks failed": "check failed", "Optional check failed": "optional check failed", "Optional checks failed": "optional checks failed", "Changes requested": "changes requested" };
  return words[label] ?? label.toLowerCase();
}

/** The repairs queued or sent for one PR, then "N more queued" for the rest of that message (it opens the Send ask). */
function PrRepairs({ w, prKey, now, theme, compact, onPick }: { w: Workspace; prKey: string; now: number; theme: Theme; compact: boolean; onPick: (o: Open) => void }) {
  const c = theme.colors; const t = text(c, compact);
  const live = w.batches.filter(b => b.state === "pending" || b.state === "sending" || b.state === "sent" || b.state === "uncertain");
  const own = ownerRepairFor(w, prKey);
  const mine = [...live, ...(own ? [own] : [])].flatMap(b => b.tasks.filter(x => x.target === prKey).map(x => ({ task: x, sent: b.state === "sent", own: b === own ? own : null })));
  const others = live.reduce((n, b) => n + b.tasks.filter(x => x.target !== prKey).length, 0);
  const send = needsYou(w, now).find(n => n.kind === "send");
  return <View style={{ marginTop: 18, paddingTop: 14, gap: 8, borderTopWidth: 1, borderTopColor: c.border }}>
    <Text accessibilityRole="header" style={t.section}>Messages to the agent</Text>
    {mine.length ? mine.map(({ task, sent, own }) => <View key={task.key} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <Icon name={sent ? "CircleCheck" : "CircleDashed"} size={13} color={c.foregroundMuted} />
      <RichText plain style={[t.body, { flex: 1, minWidth: 0 }]}>{task.title}</RichText>
      <Text numberOfLines={1} style={[t.meta, { flexShrink: 0, maxWidth: "60%" }]}>{repairState(sent, own)}</Text>
    </View>) : <Text style={t.meta}>Nothing for this PR is in the next message.</Text>}
    {others > 0 && <Pressable accessibilityRole="button" accessibilityLabel={`${others} more queued for other PRs${send ? ", open the Send" : ""}`} disabled={!send} onPress={() => send && onPick({ kind: "need", item: send })}
      style={{ alignSelf: "flex-start", flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: compact ? 10 : 2 }}>
      <Text style={[t.meta, send ? { color: c.foreground } : null]}>{others} more queued</Text>
      {send && <Icon name="ChevronRight" size={13} color={c.foregroundMuted} />}
    </Pressable>}
  </View>;
}

export type { Row as ViewRRow };

// ─── The tab's 5-row cap and the side panel (invariant 225, the-panel-is-needs-you-and-a-dock) ───────────────────────

/**
 * A section's unsettled rows under the cap: top-level rows count, a shown row keeps its nested rows; past it, or with
 * settled rows left out (`allTop`: every top-level row), one "Show all N" (invariant 271).
 */
function capped(listed: Row[], s: IndexSection, selected: string | null, allTopIn: number): Row[] {
  // Resources' "N more found" row stays last and outside the cap and its count (it is never a resource itself).
  const tail = listed.filter(r => r.open.kind === "found");
  const rows = tail.length ? listed.filter(r => !tail.includes(r)) : listed;
  const allTop = allTopIn - tail.length;
  const top = rows.filter(r => !r.depth);
  const { shown, more } = capRows(top);
  const showAll = (n: number): Row => ({ key: `more:${s}`, section: s, icon: "Ellipsis", color: "", title: showAllWords(n), open: { kind: "list", section: s }, a11y: `${showAllWords(n)} in ${SECTION_LABEL[s] || "this section"}, the whole list in the reader` });
  if (!more) return [...(allTop > top.length ? [...rows, showAll(allTop)] : rows), ...tail];
  // The selected row stays in view: it takes the last shown slot.
  const sel = top.find(r => r.key === selected);
  const keep = sel && !shown.includes(sel) ? [...shown.slice(0, -1), sel] : shown;
  const out: Row[] = []; let on = false;
  for (const r of rows) { if (!r.depth) on = keep.includes(r); if (on) out.push(r); }
  return [...out, showAll(Math.max(allTop, top.length)), ...tail];
}

/** A section's whole list: the panel's tile lists and the reader's "N more". Resources lists the pinned ones and the found row. */
function listRows(index: Index, w: Workspace, theme: Theme, s: IndexSection): Row[] {
  const c = theme.colors;
  void c;
  return index.all.filter(r => r.section === s && r.open.kind !== "overview");
}

type PaneKey = "resources" | "cards" | "agents" | "prs" | "tasks";
type PanelProps = {
  index: Index; w: Workspace; theme: Theme; compact: boolean; selected: string | null; pane: PaneKey | null; setPane: (p: PaneKey | null) => void; back: () => void;
  onPick: (r: Row) => void; openOpen: (o: Open) => void; openAgent?: (id: string) => void; onChip: OnChip; editLinks: () => void;
  /** Stacks opened in place. */ stacks?: readonly string[]; toggleStack?: (stack: string) => void;
  /** The Overview's board, one column (invariant 343): under the dock in Needs you's old place. */ board?: ReactNode;
};

/** The side panel and phone: the dock on top, the goal on one line, then Needs you or the open tile's list. */
function PanelBody(p: PanelProps) {
  const [stacks, setStacks] = useState<readonly string[]>([]);
  const q: PanelProps = { ...p, stacks, toggleStack: st => setStacks(prev => prev.includes(st) ? prev.filter(x => x !== st) : [...prev, st]) };
  // The dock's tiles jump to a section; under them the Overview's board (the goal is its first line), else a tile's list.
  return <View style={{ flex: 1, minHeight: 0 }}>
    <Dock {...q} />
    {p.pane ? <PaneList {...q} section={p.pane} /> : p.board ? <View testID="follow-up-board-panel" style={{ flex: 1, minHeight: 0 }}>{p.board}</View> : <NeedsFill {...q} />}
  </View>;
}

/** A stack row's PRs in place under it, base to top, each opening in the reader. */
function expandRows(rows: Row[], w: Workspace, theme: Theme, open: readonly string[] | undefined, now: number): Row[] {
  if (!open) return rows;
  const c = theme.colors;
  return rows.flatMap(r => {
    if (r.open.kind !== "stack") return [r];
    const st = r.open.stack; const on = open.includes(st);
    const head: Row = { ...r, expanded: on, a11y: `${r.a11y ?? r.title}, ${on ? "open" : "opens its PRs here"}` };
    if (!on) return [head];
    return [head, ...stackOrder(w.prs.filter(x => x.stack === st)).map((x): Row => {
      const tone = shownTone(x, w, now); const word = prWord(compactPrStatus(x).label);
      return { key: `pr:${x.key}`, section: "prs", icon: prGlyph(x.snapshot), color: toneColor(c, tone), depth: 1,
        title: x.snapshot?.title ?? `${prRef(x.key)}`, meta: `${prRef(x.key)} · ${word}`, metaColor: tone === "danger" || tone === "warning" || tone === "approved" ? toneColor(c, tone) : undefined,
        a11y: `${prRef(x.key)} ${x.snapshot?.title ?? ""}, ${word}`, open: { kind: "pr", key: x.key } };
    })];
  });
}

/** A panel row: a stack row opens its PRs in place; an agent row carries its own Open chat (an agent's chat in two clicks). */
function PanelRow({ row: r, p, lines = 1, onPress }: { row: Row; p: PanelProps; lines?: number; onPress?: () => void }) {
  const { theme, compact, selected, onPick, openAgent, toggleStack, onChip } = p;
  const press = onPress ?? (() => r.open.kind === "stack" && toggleStack ? toggleStack(r.open.stack) : onPick(r));
  const row = <IndexRow row={r} selected={selected === r.key} theme={theme} compact={compact} lines={lines} onPress={press} onChip={onChip} />;
  if (r.open.kind !== "agent" || r.depth || !openAgent) return row;
  const id = r.open.id;
  return <View style={{ flexDirection: "row", alignItems: "center" }}>
    <View style={{ flex: 1, minWidth: 0 }}>{row}</View>
    <View style={{ marginRight: compact ? 4 : 2 }}><IconButton icon="MessageSquare" label={`Open chat: ${r.title}`} onPress={() => openAgent(id)} theme={theme} compact={compact} /></View>
  </View>;
}

/**
 * Needs you, filling the height it is given: every entry that fits, "N more" past it (each row is measured; rows that
 * don't fit stay laid out, hidden, so their heights are known). Nothing waiting is never a blank box: `NothingNeedsYou`.
 */
function NeedsFillBody(p: PanelProps) {
  const { index, theme, compact } = p;
  const c = theme.colors; const t = text(c, compact);
  const all = index.rows.filter(r => r.section === "needs");
  // The folded Your questions row isn't an ask: it never makes Needs you look non-empty (one-needs-you-count); nor is
  // the workspace's update (invariant 281): alone, it titles the block "Updates" (needsHeading), never "Needs you 0".
  const asks = all.filter(r => !quietNeedsRow(r) && !isUpdateRow(r));
  const heading = needsHeading(asks.length, all.filter(isUpdateRow).length);
  const sum = index.summary("needs");
  const [box, setBox] = useState(0);
  const [hs, setHs] = useState<Record<string, number>>({});
  const moreH = compact ? 44 : 30;
  const measured = all.every(r => hs[r.key]);
  const fit = fitCount(measured ? all.map(r => hs[r.key]!) : [], box, moreH) || (measured ? 0 : all.length);
  const y = all.slice(0, fit).reduce((n, r) => n + (hs[r.key] ?? 0), 0);
  const more = all.length - fit;
  const moreRow: Row = { key: "more:needs", section: "needs", icon: "Ellipsis", color: c.foregroundMuted, title: `${more} more`, open: { kind: "list", section: "needs" }, a11y: `${more} more that need you, the whole list in the reader` };
  return <View style={{ flex: 1, minHeight: 0 }}>
    {(asks.length > 0 || heading.title === "Updates") && <Text accessibilityRole="header" style={[t.section, { paddingHorizontal: compact ? 16 : 14, paddingTop: compact ? 10 : 8, paddingBottom: 4 }]}>
      {heading.title}{heading.count ? <> <Text style={{ color: readable(c.statusWarning, c) }}>{sum.count}</Text></> : null}</Text>}
    <View testID="follow-up-needs-fill" onLayout={e => setBox(Math.floor(e.nativeEvent.layout.height))} style={{ flex: 1, minHeight: 0, overflow: "hidden" }}>
      {!asks.length && heading.title !== "Updates" && <NothingNeedsYou {...p} />}
      {all.map((r, i) => <View key={r.key} onLayout={e => { const h = Math.ceil(e.nativeEvent.layout.height); setHs(prev => prev[r.key] === h ? prev : { ...prev, [r.key]: h }); }}
        aria-hidden={i >= fit} pointerEvents={i >= fit ? "none" : "auto"} style={{ opacity: i >= fit ? 0 : 1 }}>
        {heading.updatesLabel && isUpdateRow(r) && <Text accessibilityRole="header" style={[t.section, { paddingHorizontal: compact ? 16 : 14, paddingTop: compact ? 10 : 8, paddingBottom: 2 }]}>Updates</Text>}
        <PanelRow row={r} p={p} lines={2} />
      </View>)}
      {/* Only the update: it heads the block, then what is moving, as with nothing at all. */}
      {heading.title === "Updates" && <NothingNeedsYou {...p} />}
      {more > 0 && <View style={{ position: "absolute", left: 0, right: 0, top: y, height: moreH, justifyContent: "center", backgroundColor: c.surface0 }}>
        <PanelRow row={moreRow} p={p} />
      </View>}
    </View>
  </View>;
}

/** Nothing needs you: one line, then what is moving in the Agents and Pull requests lists' own rows; else the last activity. */
function NothingNeedsYou(p: PanelProps) {
  const { index, w, theme, compact } = p;
  const c = theme.colors; const t = text(c, compact);
  const running = index.rows.filter(r => r.section === "agents" && r.open.kind === "agent" && !r.depth && r.icon === SPIN);
  const waiting = w.prs.filter(x => shownTone(x, w, index.now) === "pending").map((x): Row => {
    const word = prWord(compactPrStatus(x).label);
    return { key: `pr:${x.key}`, section: "prs", icon: "GitPullRequest", color: toneColor(c, "pending"), title: x.snapshot?.title ?? `${prRef(x.key)}`, meta: word, a11y: `${prRef(x.key)} ${x.snapshot?.title ?? ""}, ${word}`, open: { kind: "pr", key: x.key } };
  });
  const moving = quietRows(running, waiting);
  const line = moving.length ? "Nothing needs you" : lastActivityWords(index.lastAt, index.now);
  return <View testID="follow-up-nothing-needs-you">
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: compact ? 16 : 14, paddingTop: compact ? 10 : 8, paddingBottom: 6 }}>
      <Icon name="Check" size={14} color={c.foregroundMuted} />
      <Text accessibilityRole="header" numberOfLines={1} style={[t.label, { flexShrink: 1, color: c.foregroundMuted, fontWeight: "600" }]}>{line}</Text>
    </View>
    {moving.map(r => <PanelRow key={r.key} row={r} p={p} />)}
  </View>;
}

/** The dock: tiles in two rows under the header (what you reach for, then the machinery), the same at any count but Resources (none pinned or found: no tile); a tile opens its list here. A row whose one-line words don't fit puts each status under its name and count (`dockOneLine`): a tile never cuts its words. */
function DockBody(p: PanelProps) {
  const { index, theme, compact, pane, setPane } = p;
  const c = theme.colors;
  const tiles = dockTiles({ prs: index.summary("prs"), tasks: index.summary("tasks"), resources: index.summary("resources").count, found: index.res.found.length, agents: index.summary("agents").count, cards: index.summary("cards").count });
  const press = (d: DockTile) => setPane(pane === d.key ? null : d.key);
  const ink = (d: DockTile) => d.tone === "danger" ? c.statusDanger : d.tone === "warning" ? readable(c.statusWarning, c) : c.foregroundMuted;
  const grow = (d: DockTile) => d.key === "prs" ? 1.7 : 1;
  const size = compact ? 13 : 12;
  // Each tile's one-line words, measured off screen at the selected weight (the wider one), and each row's width.
  const [wordsW, setWordsW] = useState<Record<string, number>>({});
  const [rowW, setRowW] = useState<number[]>([]);
  const label = (d: DockTile, bold: boolean, status: boolean) => <>
    {d.label}{d.count != null && <Text style={{ color: c.foregroundMuted, fontVariant: ["tabular-nums"] }}>{` ${d.count}`}</Text>}
    {status && !!d.words && <Text style={{ color: ink(d), fontWeight: bold ? "600" : "500" }}>{` · ${d.words}`}</Text>}
  </>;
  return <View testID="follow-up-dock" style={{ flexShrink: 0, gap: 6, paddingHorizontal: compact ? 10 : 8, paddingTop: 8, paddingBottom: compact ? 10 : 8, borderBottomWidth: 1, borderBottomColor: c.border, backgroundColor: c.surface0 }}>
    <View pointerEvents="none" aria-hidden style={{ position: "absolute", width: 0, height: 0, overflow: "hidden", opacity: 0 }}>
      <View style={{ width: 2000, alignItems: "flex-start" }}>
        {tiles.map(d => <Text key={d.key} onLayout={e => { const w = Math.ceil(e.nativeEvent.layout.width); setWordsW(m => m[d.key] === w ? m : { ...m, [d.key]: w }); }} style={{ fontSize: size, lineHeight: 16, fontWeight: "600" }}>{label(d, true, true)}</Text>)}
      </View>
    </View>
    {dockRows(tiles).map((line, i) => {
      if (!line.length) return null; // No resources and no cards: no first row.
      // Icon 13, gap 5, padding 8 + 8, border 1 + 1.
      const one = dockOneLine(line.map(d => wordsW[d.key] ?? 0), rowW[i] ?? 0, { chrome: 36, gap: 6, compact });
      return <View key={i} onLayout={e => { const w = Math.floor(e.nativeEvent.layout.width); setRowW(r => r[i] === w ? r : Object.assign([...r], { [i]: w })); }} style={{ flexDirection: "row", gap: 6 }}>
      {line.map(d => {
        const on = pane === d.key;
        const words = [d.label, d.count != null ? String(d.count) : null, d.words].filter(Boolean).join(" · ");
        const two = !one && !!d.words;
        return <Pressable key={d.key} accessibilityRole="button" accessibilityState={{ selected: on }} onPress={() => press(d)}
          accessibilityLabel={`${words}, the list here`}
          style={s => ({ ...focusRing((s as { focused?: boolean }).focused, c, true), flexGrow: one ? grow(d) : 1, flexShrink: 1, flexBasis: "auto", minWidth: 0, flexDirection: two ? "column" : "row", alignItems: "center", justifyContent: "center", gap: two ? 1 : 5, ...(one ? { height: compact ? 44 : 32 } : { minHeight: compact ? 44 : 32, paddingVertical: compact ? 5 : 4 }), paddingHorizontal: 8, borderRadius: 7, borderWidth: 1,
            borderColor: on ? c.foregroundMuted : c.border, backgroundColor: on ? c.surface2 : (s as { hovered?: boolean }).hovered ? c.surface2 : d.muted ? c.surface0 : c.surface1 })}>
          {two ? <>
            {/* Two lines (invariant 225): the name and count, then the status under them, wrapping rather than cut. */}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
              <Icon name={d.icon} size={13} color={ink(d)} />
              <Text style={{ fontSize: size, lineHeight: 16, color: d.muted ? c.foregroundMuted : c.foreground, fontWeight: on ? "600" : "500" }}>{label(d, on, false)}</Text>
            </View>
            <Text style={{ fontSize: compact ? 12 : 11, lineHeight: compact ? 15 : 14, textAlign: "center", color: ink(d), fontWeight: "500" }}>{d.words}</Text>
          </> : <>
            <Icon name={d.icon} size={13} color={d.tone === "plain" ? c.foregroundMuted : ink(d)} />
            <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: size, lineHeight: 16, color: d.muted ? c.foregroundMuted : c.foreground, fontWeight: on ? "600" : "500" }}>{label(d, false, true)}</Text>
          </>}
        </Pressable>;
      })}
    </View>; })}
  </View>;
}

/** A tile's whole list in Needs you's place, under the view's one plain Back (invariant 270). */
function PaneListBody(p: PanelProps & { section: PaneKey }) {
  const { index, w, theme, compact, openOpen, section, back } = p;
  const c = theme.colors; const t = text(c, compact);
  // Unsettled only, then "Show all N" in place (invariant 271).
  const [everything, setEverything] = useState(false);
  const list = listRows(index, w, theme, section);
  const cut = unsettledRows(list.filter(r => !r.depth));
  const rows = expandRows(everything ? list : list.filter(r => !r.settled), w, theme, p.stacks, p.index.now);
  const allN = everything ? 0 : cut.all;
  const sum = index.summary(section);
  const label = index.label(section);
  return <View style={{ flex: 1, minHeight: 0 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 6, minHeight: compact ? 48 : 36, borderBottomWidth: 1, borderBottomColor: c.border }}>
      <BackButton theme={theme} compact={compact} onPress={back} />
      <Text numberOfLines={1} style={[t.label, { flex: 1, textAlign: "right", marginRight: 6, fontWeight: "600" }]}>{label}{!!sum.count && <Text style={{ color: c.foregroundMuted, fontWeight: "400" }}>{` ${sum.count}`}</Text>}
        {!!sum.state && sum.tone !== "plain" && <Text style={{ color: sum.tone === "danger" ? c.statusDanger : readable(c.statusWarning, c), fontWeight: "400" }}>{` · ${sum.state}`}</Text>}</Text>
    </View>
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingTop: 6, paddingBottom: 16 }}>
      {!rows.length && <Text style={[t.meta, { paddingHorizontal: compact ? 16 : 14, paddingVertical: 8 }]}>Nothing here yet</Text>}
      {rows.map(r => <PanelRow key={r.key} row={r} p={p} />)}
      {allN > 0 && <PanelRow p={p} row={{ key: `all:${section}`, section, icon: "ChevronsDown", color: c.foregroundMuted, title: showAllWords(allN), muted: true, open: { kind: "list", section }, a11y: `${showAllWords(allN)} in ${label}, settled ones too` }} onPress={() => setEverything(true)} />}
      {section === "prs" && rows.length > 0 && <View style={{ flexDirection: "row", paddingHorizontal: compact ? 8 : 6, paddingTop: 6 }}><InlineLink icon="ArrowRight" label={`See all ${changeNoun(w.prs.map(p => p.repo)).many}`} theme={theme} compact={compact} onPress={() => openOpen({ kind: "prs-all" })} /></View>}
      {section === "resources" && <View style={{ flexDirection: "row", paddingHorizontal: compact ? 8 : 6, paddingTop: 6 }}><InlineLink icon="Pencil" label="Edit resources" theme={theme} compact={compact} onPress={p.editLinks} /></View>}
    </ScrollView>
  </View>;
}

/**
 * Under the overview's waits: a queued fix, why it waits and Send now (invariant 295). The machine-wide hold reads as
 * Home's hold line does (shared/sending.ts autoSendHold); Send now is the developer's Send (follow.send), offered only
 * where the server would take it, the same path as the Messages strip's.
 */
function FixQueued({ fix, w, theme, compact }: { fix: QueuedFix; w: Workspace; theme: Theme; compact: boolean }) {
  const c = theme.colors; const t = text(c, compact);
  // Said once: the head and the PR's row already say the repair is queued and why; here only the machine-wide hold, with
  // Send now beside it, or under it on a phone so the sentence keeps the box's width.
  const send = fix.canSendNow && <View style={{ flexShrink: 0, alignSelf: compact ? "flex-start" : "auto" }}><SendFixNow fix={fix} w={w} theme={theme} compact={compact} /></View>;
  if (!fix.hold) return send ? <View style={{ marginTop: 10, flexDirection: "row" }}>{send}</View> : null;
  return <View accessibilityRole="summary" style={{ marginTop: 10, flexDirection: compact ? "column" : "row", alignItems: compact ? "stretch" : "center", gap: 10, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 6, backgroundColor: withAlpha(c.statusWarning, 0.1) }}>
    <View style={{ flexDirection: "row", alignItems: compact ? "flex-start" : "center", gap: 10, flex: compact ? undefined : 1, minWidth: 0 }}>
      <View style={{ paddingTop: compact ? 3 : 0 }}><Icon name="CirclePause" size={14} color={c.statusWarning} /></View>
      <Text style={[t.body, { flex: 1, minWidth: 0 }]}>{fix.hold}</Text>
    </View>
    {send}
  </View>;
}

function SendFixNow({ fix, w, theme, compact }: { fix: QueuedFix; w: Workspace; theme: Theme; compact: boolean }) {
  const send = useRpc(sendRpc); const cache = useQueryClient(); const toast = useToast();
  const [busy, setBusy] = useState(false);
  const press = async () => {
    setBusy(true);
    try {
      const after = await send({ workspaceId: w.id, batchId: fix.batchId });
      const b = after.batches.find(x => x.id === fix.batchId);
      const out = !b || ["sent", "sending", "completed"].includes(b.state);
      toast.show(out ? "Sent to the main agent" : b.state === "pending" ? "Queued. It goes out when the main agent is free." : b.result || "The message couldn't be sent.", { variant: out ? "success" : "info" });
    } catch (error) { toast.error(error instanceof Error ? error.message : "The message couldn't be sent."); }
    finally { setBusy(false); void cache.invalidateQueries({ queryKey: workspaceKey(w.id) }); }
  };
  return <Button theme={theme} compact={compact} kind="secondary" title="Send now" accessibilityLabel={`Send ${fix.what} to the main agent now`} loading={busy} disabled={busy} onPress={() => void press()} />;
}

// ─── The Overview's board (invariant 343, the-overview-shows-the-whole-workspace) ───────────────────────────────────

type BoardProps = ReaderProps & {
  fix: QueuedFix | null; hold: string | null;
  goalOpen: boolean; setGoalOpen: (f: (o: boolean) => boolean) => void;
  openGroups: readonly string[]; setOpenGroups: (f: (g: readonly string[]) => readonly string[]) => void;
};

/**
 * Everything the developer needs to know about the workspace at a glance: the goal, what the main agent is on and the
 * resources one click away; Needs you as one card that browses its asks and answers each in place; the main agent's
 * latest turn; the pull requests by what each waits on; tasks, agents and cards. Columns from the reader's width
 * (`boardLayout`): one on a phone and the side panel, up to four on a wide screen. Each tile draws in its own boundary.
 */
function Board(p: BoardProps) {
  const { workspace: w, theme, compact, now, place, index, rows, cards, res, onPick, fix, hold } = p;
  const c = theme.colors;
  // Steady (invariant 834): the board's columns come from this width, inside the reader's scroll view.
  const [bw, setBw] = useSteadyWidth(0);
  const box = useFirstWidth(bw, setBw);
  const beside = place === "panel";
  const asks = readerAsks(index.rows), shown = boardAsks(index.rows);
  // No chat in the side panel (invariant 348): the agent's own chat is open beside it, so the board never draws one.
  const main = beside ? null : workspaceNow(w, rows, now).find(n => n.role === "main") ?? null;
  const waits = overviewPrRows(w, now, { hold });
  const top = (s: IndexSection) => index.rows.filter(r => r.section === s && !r.depth).length;
  // Say it once (invariant 343): a tile shows only what isn't on the board already. Activity leaves out an open ask (the
  // card has it); Resources shows only when the band's chips can't hold them all (the phone's dock has Resources).
  const askTitles = useMemo(() => new Set(shown.map(r => r.title)), [shown]);
  const activity = useMemo(() => activityPage(w, { tab: "timeline", offset: 0, limit: 60 }).timeline.map(x => x.row).filter(r => !askTitles.has(r.text)), [w, askTitles]);
  const pinned = res.pinned.filter(i => !finishedLink(i)).length;
  const layout = boardLayout({ width: bw, phone: compact || beside, needs: shown.length, agent: !!main,
    prs: w.prs.length ? Math.max(1, waits.length) : 0, tasks: index.all.filter(r => r.section === "tasks").length,
    agents: top("agents"), cards: cards.current.length + cards.earlier.length,
    resources: !compact && pinned > BAND_CHIPS ? pinned : 0, activity: activity.length });
  const gap = compact ? 12 : 16;
  // Fill the screen (invariant 343): on a desktop board every column reaches the fold, its tiles grow into what is
  // left, and the lists show the rows that fit. The room is the window's height under the columns' top edge.
  const fill = !compact && !beside && !layout.paired;
  const winH = useWindowDimensions().height;
  const area = useRef<View>(null);
  const [areaTop, setAreaTop] = useState(0);
  const measure = () => (area.current as unknown as { measureInWindow?: (f: (x: number, y: number) => void) => void } | null)?.measureInWindow?.((_x, y) => { const v = Math.round(y); setAreaTop(prev => Math.abs(prev - v) > 1 ? v : prev); });
  const room = fill && areaTop > 0 ? Math.max(0, winH - areaTop - 28) : 0;
  // A new width or height starts every tile from its base again, so a smaller window never keeps a bigger one's rows.
  const fit = `${bw}x${room}`;
  const newest = [...cards.current].sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))[0];
  const tile = (k: BoardTile): ReactNode => {
    switch (k) {
      case "needs": return <NeedsCard asks={shown} p={p} />;
      case "agent": return main ? <ChatTile p={p} agentId={main.agentId} lead={layout.columns[0]?.[0] === "agent"} fit={fit} grow={fill} /> : null;
      case "prs": return <PrTile {...p} waits={waits} fit={fit} />;
      case "tasks": return <ListTile p={p} section="tasks" icon="ListChecks" fit={fit} />;
      case "agents": return <ListTile p={p} section="agents" icon="Bot" fit={fit} />;
      case "resources": return <ListTile p={p} section="resources" icon="Pin" fit={fit} />;
      case "cards": return <ListTile p={p} section="cards" icon="LayoutList" fit={fit} skip={layout.columns.some(col => col.includes("card")) && newest ? `card:${newest.id}` : null} />;
      case "activity": return <ActivityTile p={p} rows={activity} fit={fit} />;
      case "card": {
        return newest ? <View testID="follow-up-board-card" style={tileFrame(c, compact, true)}>
          <ShownCard card={newest} workspace={w} theme={theme} compact={compact} now={now} place="large" reply openQuestion={id => { const it = needsYou(w, now).find(x => x.kind === "question" && x.questionId === id); if (it) onPick({ kind: "need", item: it }); }} />
        </View> : null;
      }
    }
  };
  // Every tile keeps its own height (no empty frames); only the main agent's chat grows to the fold.
  const draw = (k: BoardTile) => <CardBoundary key={k} drop theme={theme} compact={compact} name={`board:${k}`} report={{ part: "section", section: k }}>
    {fill && k === "agent" ? <View style={{ flexGrow: 1, minHeight: 0 }}>{tile(k)}</View> : tile(k)}
  </CardBoundary>;
  const [col0 = []] = layout.columns;
  const big: BoardTile[] = col0.filter(k => k === "needs" || k === "agent");
  const many = layout.columns.length > 1;
  return <View ref={box} testID="follow-up-overview" onLayout={e => setBw(e.nativeEvent.layout.width)} style={{ gap, opacity: bw ? 1 : 0 }}>
    <BoardBand {...p} asks={asks.length} />
    {layout.paired ? <>
        {big.map(draw)}
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", gap }}>
          {col0.filter(k => !big.includes(k)).map(k => <View key={k} style={{ flexGrow: 1, flexBasis: `${PAIR_MIN / 2 - gap}px` as never, minWidth: 0 }}>{draw(k)}</View>)}
        </View>
      </>
      : <View ref={area} collapsable={false} onLayout={measure} testID="follow-up-board-columns"
        style={{ flexDirection: many ? "row" : "column", alignItems: "stretch", gap: many ? gap + 4 : gap, ...(room ? { minHeight: room } : null) }}>
        {many ? layout.columns.map((col, j) => <View key={j} style={{ flex: j === 0 ? (layout.columns.length === 2 ? 2 : 1.6) : 1, minWidth: j === 0 ? LEAD_MIN : COLUMN_MIN, gap }}>{col.map(draw)}</View>)
          : col0.map(draw)}
      </View>}
  </View>;
}

/**
 * How many rows a list tile shows (invariant 343): its base, and while its frame has room under its rows (the column
 * stretched to the fold), as many more as fit, up to all of them. The frame and its content are measured; a row's height
 * is the rows' block over the rows shown. A new `reset` (the board's width or room) starts from the base again.
 */
function useFitRows(base: number, total: number, reset: string) {
  const [n, setN] = useState(base);
  // Rows of room left once every row shows: measured once, so what the tile opens with it can't take it back.
  const [spare, setSpare] = useState<number | null>(null);
  const m = useRef({ frame: 0, content: 0, rows: 0 });
  useEffect(() => { setN(base); setSpare(null); m.current = { frame: 0, content: 0, rows: 0 }; }, [reset, base]);
  const shown = Math.min(n, total);
  const settle = () => {
    const { frame, content, rows } = m.current;
    if (!frame || !content || !rows || !shown) return;
    // The frame's own padding and border (about 24) are not room.
    const per = rows / shown, room = frame - content - 24;
    if (shown < total) { if (room >= per) setN(Math.min(total, shown + Math.floor(room / per))); return; }
    setSpare(x => x ?? Math.max(0, Math.floor(room / per)));
  };
  const on = (k: "frame" | "content" | "rows") => (e: { nativeEvent: { layout: { height: number } } }) => { m.current[k] = e.nativeEvent.layout.height; settle(); };
  return { shown, spare, frame: on("frame"), content: on("content"), rows: on("rows") };
}

/** The main agent's latest turn and its reply box; on a stretched column its steps grow to the fold (no fixed height). */
function ChatTile({ p, agentId, lead, fit, grow }: { p: BoardProps; agentId: string; lead: boolean; fit: string; grow: boolean }) {
  const { workspace: w, theme, compact, place } = p;
  const c = theme.colors;
  const steps = lead && !compact ? 8 : 4;
  const base = stepsHeight(steps, compact);
  const [height, setHeight] = useState(base);
  // Grown once per board size: the frame's own padding and border (10) are not room, or each layout would add to the last.
  const m = useRef({ frame: 0, content: 0, done: false });
  useEffect(() => { setHeight(base); m.current = { frame: 0, content: 0, done: false }; }, [fit, base]);
  const settle = () => {
    const { frame, content, done } = m.current;
    if (!grow || done || !frame || !content) return;
    m.current.done = true;
    const spare = Math.floor(frame - content - 10);
    if (spare > 0) setHeight(base + spare);
  };
  return <View testID="follow-up-board-agent" onLayout={e => { m.current.frame = e.nativeEvent.layout.height; settle(); }} style={[tileFrame(c, compact, true), grow ? { flexGrow: 1 } : null]}>
    <View onLayout={e => { m.current.content = e.nativeEvent.layout.height; settle(); }}>
      <RecentSteps agentId={agentId} name="the main agent" theme={theme} compact={compact} steps={steps} height={grow ? height : undefined} place={place} reply={place !== "panel"} prs={w.prs} openAgent={p.openAgent} />
    </View>
  </View>;
}

const tileFrame = (c: Theme["colors"], compact: boolean, flush = false) => ({ borderWidth: 1, borderColor: c.border, borderRadius: 10, backgroundColor: c.surface0, minWidth: 0, overflow: "hidden" as const,
  ...(flush ? { paddingVertical: 4 } : { paddingHorizontal: compact ? 12 : 14, paddingTop: compact ? 8 : 10, paddingBottom: compact ? 8 : 10 }) });

/** A tile's head: its glyph, name and count, a few words of state, and one quiet action on the right. */
function TileHead({ theme, compact, icon, color, title, count, countColor, meta, metaColor, children }: { theme: Theme; compact: boolean; icon: string; color: string; title: string; count?: number | null; countColor?: string; meta?: string | null; metaColor?: string; children?: ReactNode }) {
  const c = theme.colors; const t = text(c, compact);
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minHeight: compact ? 40 : 30, marginBottom: 4 }}>
    <RowGlyph icon={icon} color={color} size={14} theme={theme} />
    <Text accessibilityRole="header" style={[t.label, { fontWeight: "600" }]}>{title}{count != null && <Text style={{ color: countColor ?? c.foregroundMuted, fontWeight: "600", fontVariant: ["tabular-nums"] }}>{` ${count}`}</Text>}</Text>
    {!!meta && <Text numberOfLines={1} style={[t.small, { flexShrink: 1, color: metaColor ?? c.foregroundMuted }]}>{meta}</Text>}
    <View style={{ flex: 1 }} />
    {children}
  </View>;
}

function TileLink({ theme, compact, label, a11y, onPress }: { theme: Theme; compact: boolean; label: string; a11y?: string; onPress: () => void }) {
  const c = theme.colors; const t = text(c, compact);
  return <Pressable accessibilityRole="button" accessibilityLabel={a11y ?? label} onPress={onPress}
    style={s => ({ ...focusRing((s as { focused?: boolean }).focused, c, true), flexDirection: "row", alignItems: "center", gap: 2, minHeight: compact ? 40 : 26, paddingHorizontal: 6, marginRight: -6, borderRadius: 6, backgroundColor: s.pressed ? c.surface2 : (s as { hovered?: boolean }).hovered ? c.surface1 : "transparent" })}>
    <Text style={[t.small, { color: c.foreground }]}>{label}</Text><Icon name="ChevronRight" size={12} color={c.foregroundMuted} />
  </Pressable>;
}

/** The goal (two lines until Read all), what the main agent is on, the spec and resources one click away, a held fix. */
function BoardBand(p: BoardProps & { asks: number }) {
  const { workspace: w, theme, compact, now, res, onPick, fix, goalOpen, setGoalOpen, asks, index } = p;
  const c = theme.colors; const t = text(c, compact);
  const goal = w.goal?.trim() ?? "";
  const long = goal.length > GOAL_FOLD_CHARS || goal.includes("\n");
  const milestone = w.milestones?.[w.mainAgentId]?.now?.trim() || null;
  // The spec first, then what was pinned, open ones only; the rest behind "N more" (the section's list) and "N found".
  const items = [...res.pinned.filter(i => !finishedLink(i))].sort((a, b) => Number(!!b.spec) - Number(!!a.spec));
  // One line of chips: the spec and a few pinned ones; the phone's dock already has Resources.
  const CHIPS = compact ? 1 : BAND_CHIPS;
  const chip = (key: string, label: string, glyph: string, onPress: (e?: unknown) => void, o: { spec?: boolean; a11y?: string; muted?: boolean } = {}) => <Pressable key={key} accessibilityRole={o.a11y ? "button" : "link"} accessibilityLabel={o.a11y ?? `${o.spec ? "Spec: " : ""}${label}, opens it`} onPress={onPress}
    style={s => ({ ...focusRing((s as { focused?: boolean }).focused, c, true), flexDirection: "row", alignItems: "center", gap: 6, maxWidth: compact ? "100%" : 300, minHeight: compact ? 36 : 28, paddingHorizontal: 10, borderRadius: 999, borderWidth: 1,
      borderColor: o.spec ? c.foregroundMuted : c.border, backgroundColor: s.pressed ? c.surface2 : (s as { hovered?: boolean }).hovered ? c.surface2 : o.muted ? "transparent" : c.surface1 })}>
    <RowGlyph icon={glyph} color={o.spec ? c.foreground : c.foregroundMuted} size={13} theme={theme} />
    {o.spec && <Text style={[t.small, { color: c.foreground, fontWeight: "600" }]}>Spec</Text>}
    <RichText plain numberOfLines={1} style={[t.small, { flexShrink: 1, color: o.muted ? c.foregroundMuted : c.foreground }]}>{label}</RichText>
  </Pressable>;
  const openRes = (i: LinkedViewItem) => (e?: unknown) => i.url ? pressBeside(i.url, () => openLinkQuietly(i.url!, { workspaceId: w.id }), e) : onPick({ kind: "link", key: itemRef(i) });
  const shown = items.slice(0, CHIPS);
  const more = items.length - shown.length;
  return <View testID="follow-up-board-band" style={{ gap: compact ? 8 : 10, maxWidth: 1100 }}>
    {!!goal && <View style={{ flexDirection: "row", gap: 10 }}>
      <View style={{ paddingTop: 4 }}><Icon name="Target" size={15} color={c.foregroundMuted} /></View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <RichText plain numberOfLines={goalOpen ? undefined : 2} style={{ color: c.foreground, fontSize: compact ? 15 : 16, lineHeight: compact ? 22 : 24 }}>{goal}</RichText>
        {long && <Pressable accessibilityRole="button" accessibilityLabel={goalOpen ? "Show less of the goal" : "Read the whole goal"} onPress={() => setGoalOpen(o => !o)} style={{ alignSelf: "flex-start", paddingVertical: compact ? 10 : 2 }}>
          <Text style={[t.meta, { textDecorationLine: "underline" }]}>{goalOpen ? "Show less" : "Read all"}</Text>
        </Pressable>}
      </View>
    </View>}
    {(!!milestone || !asks) && <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 18, rowGap: 6 }}>
      {!!milestone && <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexShrink: 1 }}>
        <Icon name="Flag" size={14} color={c.foregroundMuted} />
        <Text style={[t.body, { flexShrink: 1 }]}><Text style={{ color: c.foregroundMuted }}>Now: </Text>{milestone}</Text>
      </View>}
      {!asks && <View testID="follow-up-board-nothing" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Icon name="CircleCheck" size={14} color={readable(c.statusSuccess, c)} />
        <Text style={[t.body, { color: c.foregroundMuted }]}>{lastActivityWords(index.lastAt, now).replace(/^Nothing needs you( right now)?/, "Nothing needs you")}</Text>
      </View>}
    </View>}
    {(items.length > 0 || res.found.length > 0) && <View testID="follow-up-board-resources" style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {shown.map(i => chip(itemRef(i), resName(i, w.mainAgentId), i.spec ? "FileText" : `kind:${i.kind}`, openRes(i), { spec: !!i.spec }))}
      {more > 0 && chip("more", `${more} more`, "Ellipsis", () => onPick({ kind: "list", section: "resources" }), { a11y: `${more} more resources, the whole list`, muted: true })}
      {res.found.length > 0 && chip("found", `${res.found.length} found`, "Search", () => onPick({ kind: "found" }), { a11y: `${res.found.length} links found in the work, not pinned`, muted: true })}
    </View>}
    {fix && <FixQueued fix={fix} w={w} theme={theme} compact={compact} />}
  </View>;
}

/**
 * Needs you as one card (invariant 343): the count, every ask's title as a tab, the one open below answerable in place
 * (the reader's own page for it, `bare`), Previous and Next. Answered, the next ask takes its place. A card whose command
 * runs comes last and isn't counted (a-running-command-needs-nobody).
 */
function NeedsCard({ asks, p }: { asks: readonly Row[]; p: BoardProps }) {
  const { theme, compact } = p;
  const c = theme.colors; const t = text(c, compact);
  // The view holds which ask the card shows (boardAsk), so the index marks it and its rows move the card; the phone's
  // and the side panel's board, without an index beside it, keep their own.
  const [own, setOwn] = useState<string | null>(null);
  const key = p.setBoardAsk ? p.boardAsk ?? null : own;
  const setKey = p.setBoardAsk ?? setOwn;
  const last = useRef(0);
  let at = key ? asks.findIndex(r => r.key === key) : -1;
  if (at < 0) at = Math.min(last.current, asks.length - 1);
  last.current = at;
  const cur = asks[at];
  if (!cur) return null;
  const go = (j: number) => { const r = asks[j]; if (r) { last.current = j; setKey(r.key); } };
  const done = () => { const next = asks[at + 1] ?? asks[at - 1] ?? null; setKey(next?.key ?? null); };
  const warn = readable(c.statusWarning, c), count = asks.filter(r => !r.quiet).length, runs = textNow()("needsYou.command.runs");
  return <View testID="follow-up-board-needs" style={[tileFrame(c, compact), { ...(count ? { borderColor: withAlpha(c.statusWarning, 0.45) } : {}), paddingBottom: compact ? 12 : 16 }]}>
    <TileHead theme={theme} compact={compact} {...(count ? { icon: "CircleAlert", color: warn, title: "Needs you", count, countColor: warn } : { icon: "SquareTerminal", color: runningColor(c), title: runs })}>
      {asks.length > 1 && <View style={{ flexDirection: "row", alignItems: "center", gap: 2 }}>
        <Text style={[t.meta, { marginRight: 4, fontVariant: ["tabular-nums"] }]}>{cur.quiet ? runs : <>{at + 1} of {count}</>}</Text>
        <IconButton icon="ChevronLeft" label="Previous ask" disabled={at === 0} onPress={() => go(at - 1)} theme={theme} compact={compact} />
        <IconButton icon="ChevronRight" label="Next ask" disabled={at === asks.length - 1} onPress={() => go(at + 1)} theme={theme} compact={compact} />
      </View>}
    </TileHead>
    {/* One step per ask, numbered 1 to N like "2 of 6" (a question's own Q number is on its page and in the index). */}
    {asks.length > 1 && <View accessibilityRole="list" style={{ flexDirection: "row", flexWrap: "wrap", gap: compact ? 8 : 4, marginBottom: 12 }}>
      {asks.map((r, j) => <Pressable key={r.key} accessibilityRole="button" accessibilityState={{ selected: j === at }} aria-selected={j === at} accessibilityLabel={`${r.quiet ? runs : `Ask ${j + 1} of ${count}`}: ${r.number ? questionSpoken({ id: r.number, title: r.title }) : r.title}`} onPress={() => go(j)}
        style={s => ({ ...focusRing((s as { focused?: boolean }).focused, c, true), alignItems: "center", justifyContent: "center", minWidth: compact ? 44 : 26, height: compact ? 36 : 24, paddingHorizontal: 6, borderRadius: 6,
          backgroundColor: j === at ? c.surface2 : (s as { hovered?: boolean }).hovered ? c.surface1 : "transparent" })}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <RowGlyph icon={r.icon} color={j === at ? r.color ?? c.foreground : c.foregroundMuted} size={12} theme={theme} />
          <Text style={[t.small, { color: j === at ? c.foreground : c.foregroundMuted, fontWeight: j === at ? "600" : "400", fontVariant: ["tabular-nums"] }]}>{r.quiet ? "" : j + 1}</Text>
        </View>
      </Pressable>)}
    </View>}
    <View style={{ borderTopWidth: asks.length > 1 ? 1 : 0, borderTopColor: c.border, paddingTop: asks.length > 1 ? 14 : 2 }}>
      <Reader {...p} key={cur.key} open={cur.open} bare wide={p.wide && !compact} onAnswered={done} back={null} nav={null} position={null} />
    </View>
  </View>;
}

/** A tile's frame and content, measured for useFitRows: the frame grows into the column, the content keeps its height. */
function FitFrame({ testID, theme, compact, fit, children }: { testID: string; theme: Theme; compact: boolean; fit: ReturnType<typeof useFitRows>; children: ReactNode }) {
  return <View testID={testID} onLayout={fit.frame} style={tileFrame(theme.colors, compact)}>
    <View onLayout={fit.content}>{children}</View>
  </View>;
}

/** Pull requests by what each waits on and who moves it (invariant 295's rows), alike ones as one; merged ones counted. */
function PrTile(p: BoardProps & { waits: ReturnType<typeof overviewWaits>; fit: string }) {
  const { workspace: w, theme, compact, onPick, waits, openGroups, setOpenGroups } = p;
  const c = theme.colors; const t = text(c, compact);
  // The view's one PR count (prTally): open, with merged and closed beside it, as the header and the index say.
  const tally = prTally(w);
  // forge-refs (invariant 346): "!N" and "Merge requests" on GitLab, "#N" and "Pull requests" on GitHub.
  const noun = changeNoun(w.prs.map(x => x.repo));
  const fit = useFitRows(TILE_ROWS.prs, waits.length, p.fit);
  const shown = waits.slice(0, fit.shown);
  const rest = waits.length - shown.length;
  // With room for every PR, the stacks open on their own (all PRs show); a press then closes one.
  const hidden = shown.reduce((k, r) => k + (r.kind === "pr" ? 0 : r.prs.length), 0);
  const auto = !rest && hidden > 0 && fit.spare != null && fit.spare >= hidden;
  const prRow = (x: PrWait, inGroup = false) => <Pressable key={x.key} accessibilityRole="button" accessibilityLabel={`${prRef(x.key)} ${x.title}, ${x.words}`} onPress={() => onPick({ kind: "pr", key: x.key })}
    style={s => ({ ...focusRing((s as { focused?: boolean }).focused, c, true), flexDirection: "row", gap: 9, paddingVertical: compact ? 8 : 5, paddingHorizontal: 6, marginHorizontal: -6, paddingLeft: inGroup ? 30 : 6, borderRadius: 6, backgroundColor: (s as { hovered?: boolean }).hovered ? c.surface1 : "transparent" })}>
    <View style={{ paddingTop: 2 }}><Icon name={x.tone === "draft" ? "GitPullRequestDraft" : "GitPullRequest"} size={14} color={toneColor(c, x.tone)} /></View>
    <View style={{ flex: 1, minWidth: 0 }}>
      <Text numberOfLines={1} style={[t.label, { fontWeight: "400" }]}><Text style={{ color: c.foregroundMuted, fontVariant: ["tabular-nums"] }}>{prRef(x.key)} </Text><RichText plain style={{ color: c.foreground }}>{x.title}</RichText></Text>
      {!inGroup && <RichText plain numberOfLines={1} style={[t.small, { color: x.tone === "danger" ? c.statusDanger : x.tone === "warning" ? readable(c.statusWarning, c) : c.foregroundMuted }]}>{x.words}</RichText>}
    </View>
  </Pressable>;
  const done = [tally.merged ? `${tally.merged} merged` : null, tally.closed ? `${tally.closed} closed` : null].filter(Boolean).join(", ");
  return <FitFrame testID="follow-up-prs" theme={theme} compact={compact} fit={fit}>
    <TileHead theme={theme} compact={compact} icon="GitPullRequest" color={c.foregroundMuted} title={noun.Many} count={tally.open} meta={done ? (tally.open ? `open, ${done}` : done) : tally.open ? "open" : null}>
      <TileLink theme={theme} compact={compact} label="All" a11y={`All ${noun.many}, in the reader`} onPress={() => onPick({ kind: "prs-all" })} />
    </TileHead>
    {!waits.length && <Text style={[t.meta, { paddingVertical: 4 }]}>{!tally.open ? `Every ${noun.short} merged or closed` : "Nothing open waits"}</Text>}
    <View onLayout={fit.rows}>
      {shown.map(r => {
        if (r.kind === "pr") return prRow(r);
        const on = auto !== openGroups.includes(r.key);
        return <View key={r.key}>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: on }} accessibilityLabel={`${r.words}. ${on ? "Hide" : "Show"} them`} onPress={() => setOpenGroups(g => g.includes(r.key) ? g.filter(k => k !== r.key) : [...g, r.key])}
            style={s => ({ ...focusRing((s as { focused?: boolean }).focused, c, true), flexDirection: "row", gap: 9, paddingVertical: compact ? 8 : 5, paddingHorizontal: 6, marginHorizontal: -6, borderRadius: 6, backgroundColor: (s as { hovered?: boolean }).hovered ? c.surface1 : "transparent" })}>
            <View style={{ paddingTop: 2 }}><Icon name="Layers" size={14} color={toneColor(c, r.tone)} /></View>
            <RichText plain numberOfLines={2} style={[t.label, { flex: 1, fontWeight: "400" }]}>{r.words}</RichText>
            <View style={{ paddingTop: 2 }}><Icon name={on ? "ChevronDown" : "ChevronRight"} size={14} color={c.foregroundMuted} /></View>
          </Pressable>
          {on && r.prs.map(x => prRow(x, true))}
        </View>;
      })}
    </View>
    {rest > 0 && <View style={{ flexDirection: "row" }}><TileLink theme={theme} compact={compact} label={`${rest} more`} a11y={`${rest} more ${noun.many}, all of them in the reader`} onPress={() => onPick({ kind: "prs-all" })} /></View>}
  </FitFrame>;
}

type ListSection = "tasks" | "agents" | "resources" | "cards";
const TILE_HEAD: Record<ListSection, string> = { tasks: "Tasks", agents: "Agents", resources: "Resources", cards: "Cards" };
/** Tasks, Agents, Resources or Cards: the index's own rows for the section, as many as fit, then All (its whole list). */
function ListTile({ p, section, icon, fit: reset, skip = null }: { p: BoardProps; section: ListSection; icon: string; fit: string; /** A row shown in full elsewhere on the board (the newest card). */ skip?: string | null }) {
  const { index, theme, compact, onPick } = p;
  const c = theme.colors;
  const rows = index.rows.filter(r => r.section === section && r.key !== skip);
  const all = index.all.filter(r => r.section === section && !r.depth && r.key !== skip);
  const skipped = !!skip && index.all.some(r => r.key === skip) ? 1 : 0;
  const topRows = rows.filter(r => !r.depth);
  const sum = index.summary(section);
  const fit = useFitRows(TILE_ROWS[section], topRows.length, reset);
  // Nested rows (a subagent tree) stay with their parent; the cap counts top-level rows.
  const shown: Row[] = []; let n = 0;
  for (const r of rows) { if (!r.depth) n++; if (n > fit.shown) break; shown.push(r); }
  const settled = all.length - topRows.length;
  const tone = sum.tone === "danger" ? c.statusDanger : sum.tone === "warning" ? readable(c.statusWarning, c) : undefined;
  return <FitFrame testID={`follow-up-board-${section}`} theme={theme} compact={compact} fit={fit}>
    <TileHead theme={theme} compact={compact} icon={icon} color={c.foregroundMuted} title={TILE_HEAD[section]} count={(sum.count || all.length + skipped) - skipped} meta={sum.state || (settled ? `${settled} ${section === "tasks" ? "done" : section === "agents" ? "closed" : "earlier"}` : null)} metaColor={tone}>
      {all.length > shown.filter(r => !r.depth).length && <TileLink theme={theme} compact={compact} label="All" a11y={`All ${TILE_HEAD[section].toLowerCase()}, in the reader`} onPress={() => onPick({ kind: "list", section })} />}
    </TileHead>
    {!rows.length && <Text style={[text(c, compact).meta, { paddingVertical: 4 }]}>{section === "tasks" ? "Every task is done" : "Nothing open"}</Text>}
    <View onLayout={fit.rows} style={{ marginHorizontal: compact ? -16 : -12 }}>
      {shown.map(r => <IndexRow key={r.key} row={r} selected={false} theme={theme} compact={compact} lines={1} onPress={() => onPick(r.open)} />)}
    </View>
  </FitFrame>;
}

const ACTIVITY_INK = (c: Theme["colors"], tone: ActivityTone) => tone === "merged" ? mergedColor(c) : tone === "success" ? readable(c.statusSuccess, c) : tone === "warning" ? readable(c.statusWarning, c) : tone === "danger" ? c.statusDanger : c.foregroundMuted;
/**
 * What happened lately, newest first: the Activity log Follow-up already keeps for the workspace (activityPage over the
 * stored workspace; no new source, no read), as many rows as fit. Its whole log stays in the old view's Activity card.
 */
function ActivityTile({ p, rows: all, fit: reset }: { p: BoardProps; rows: ActivityRow[]; fit: string }) {
  const { theme, compact, now } = p;
  const c = theme.colors; const t = text(c, compact);
  const fit = useFitRows(TILE_ROWS.activity, all.length, reset);
  const rows = all.slice(0, fit.shown);
  return <FitFrame testID="follow-up-board-activity" theme={theme} compact={compact} fit={fit}>
    <TileHead theme={theme} compact={compact} icon="History" color={c.foregroundMuted} title="Activity" meta={rows[0] ? ago(rows[0].at, now) : null} />
    <View onLayout={fit.rows}>
      {rows.map(r => <View key={r.key} style={{ flexDirection: "row", gap: 9, paddingVertical: compact ? 7 : 5 }}>
        <View style={{ paddingTop: 2 }}><Icon name={r.icon} size={14} color={ACTIVITY_INK(c, r.tone)} /></View>
        <View style={{ flex: 1, minWidth: 0 }}>
          {r.number ? <QuestionTitle plain numberOfLines={1} question={{ id: r.number, title: r.text }} colors={c} style={[t.label, { fontWeight: "400" }]} />
            : <RichText plain numberOfLines={1} style={[t.label, { fontWeight: "400", color: c.foreground }]}>{r.text}</RichText>}
          {!!r.detail && <RichText plain numberOfLines={1} style={t.small}>{r.detail}</RichText>}
        </View>
        <Text style={t.small}>{ago(r.at, now)}</Text>
      </View>)}
    </View>
  </FitFrame>;
}
