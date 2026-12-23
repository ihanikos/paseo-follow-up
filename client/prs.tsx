import { useFirstWidth } from "./first-width";
import { Fragment, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type Ref } from "react";
import { ActivityLink } from "./activity-link";
import { DraftMark } from "./draft-mark";
import { statusTip } from "../shared/pr-status-tip";
import { useText } from "./i18n";
import { isOpenDraft, prGlyph } from "../shared/pr-glyph";
import { AccessibilityInfo, Platform, View, type LayoutChangeEvent, type TextStyle } from "react-native";
import { labelQueue } from "../shared/merge-queue";
import { useRoutedRpc as useRpc } from "./fleet";
import { Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BADGE_KEY, markPrsShown, newestPrs, notePrsNoun, PRS_KEY } from "./prs-entry";
import { useFeatureOn } from "./features";
import { copyable, Pressable, Text } from "./text";
import { RepoMenu, type RepoChoice } from "./repo-menu";
import type { StatsRepoLink } from "./pr-stats";
import { Button, errorText, IconButton, Segmented, SubmitScope, bottomInset, text, focusRing, rowDomId, useNow, type Theme, hovered, focused } from "./kit";
import { focusRow, useListKeys } from "./list-keys";
import { KeysSheet } from "./catch-up";
import { keyLabel } from "../shared/catch-up";
import { isMac } from "../shared/search-key";
import { copyLinkKey, extendSelection, keyBatch, keyTargets, nextSectionKey, prsKey, prsKeysSheet } from "../shared/prs-keys";
import { isLight, withAlpha } from "./theme";
import { FilesRoomContext } from "./pr-files-all";
import { DisplaySplit, useSplitFraction } from "./display-split";
import { displayValues, subscribeDisplay } from "./display-store";
import { useSidebarClosed, useSidebarHidden } from "./paseo-sidebar";
import { LeavePrs, type LeaveDeps } from "./prs-leave";
import { hidesSidebar } from "../shared/sidebar-hold";
import { PrsDisplayMenu, type SidebarChoice } from "./prs-display";
import { prPaneFraction, sideWidth } from "../shared/split";
import { useOpenLink } from "./open-link";
import { PagedRows } from "./paged-list";
import { useHoverWithin } from "./hover-within";
import { useMoveGuard, useSteadySections } from "./steady-rows";
import { heldCounts, unconfirmedReason, type Placed } from "../shared/steady-rows";
import { PAGE } from "../shared/paged";
import { changeNoun, copyLinks, forgeOf, parsePrKey, prSites, refOf, prRef, prUrl, repoOfKey } from "../shared/forge";
import { prBatchRpc, prInboxRpc, prSeenRpc, setPrSectionsRpc } from "../shared/contracts";
import { Field } from "./field";
import { QueryField } from "./home-chrome";
import { usePageFind } from "./page-find";
import { RowMenu, useRowMenuTrigger, type DomNode, type MenuAnchor, type RowMenuOpen } from "./row-menu";
import { copyPrLink, copyStack, runPrAction, runSectionAction } from "./row-actions";
import { realPrError } from "../shared/pr-error";
import { applySectionOp, checkSection, filtersChanged, SECTION_WORDS, sectionMenu, sectionTally, type SectionOp } from "../shared/pr-sections";
import { Modal } from "@getpaseo/plugin/client/ui";
import { DialogFrame } from "./dialog-frame";
import { dismissToast, pushToast, runAction, updateToast } from "./toast-store";
import { ToastHost } from "./toasts";
import { UNDO_MS, UNDO_WAIT_MS, takesNames, batchResults, doneWords, queuedOutcomes, undoFlow, type BatchResult } from "../shared/pr-undo";
import { openNew } from "./new";
import { reviewerSettingsKey } from "./reviewers";
import { setReviewerConfig } from "../shared/reviewers";
import { copiedKeyText, copyLinkLabel, prRowMenu, retryReviewers, sendWords } from "../shared/pr-menu";
import { saveReviewersRpc } from "../shared/contracts";
import type { RowMenuItem } from "../shared/row-menu";
import type { Workstream } from "../shared/home";
import { useKept } from "./kept";
import { useViewChoice } from "./view-choice";
import { PrSites } from "./pr-sites";
import { GroupToggle, RailMark, railLine, StackCaption, StackPlace } from "./prs-stacks";
import { GROUP_STACK, connectStacks, railLinks, stackCounts, stackElsewhere } from "../shared/pr-stacks";
import { ANCHOR_GAP, ANCHOR_H, AnchorLine, Disc, Facts, PrHeadline, Threads, openInCode, GLYPH_ICON, MONO, PrDetailBody, PaneRerun, scrollToView, SmallButton, toneInk, warnInk, useDescription, type FactsCtx, type Anchor, type DetailAnchors, type Measured } from "./pr-detail";
import { subjectOfInbox, type PrSubject } from "../shared/pr-subject";
import { fallbackShown, FALLBACK_MS, keyCopyLinks, PR_FROM_LINK, prLinkOf, type PrLinkTarget } from "../shared/pr-link";
import { canGoBack, goBack, issues } from "./pr-link";
import type { Description } from "./pr-detail";
import { useFilesView } from "./pr-detail";
import { ReviewButton, Unsent, UNSENT_ROOM, useReview, RevealContext, reviewKey, useQuoting } from "./pr-review";
import { RichText } from "./rich-text";
import { openBox } from "./open-words";
import { askDone, askLine, FIRST_OPEN, useAsked } from "./thread-keys";
import { AfterDelay, Skeleton, Spinner, skeletonColor } from "./motion";
import { DescriptionSkeleton, ListSkeleton, PaneHeadSkeleton, PhoneListSkeleton } from "./prs-skeleton";
import { startEvent, type ReviewEvent, type ReviewView } from "../shared/pr-review";
/** Kept here too for tests that import it from the page (tests/pr-copy-line.test.ts). */
export { CodeText } from "./pr-detail";
import {
  BATCH_ACTIONS, queueMoving, tagsPr, ago, age, githubHeld, batchOf, forgeActs, buildInbox, inboxInputOf, drawnSections, searchInbox, sectionAsks, countLine, mergeState, narrowWord, isUndoAction, outcomeButton, outcomeOver, outcomeWord, pageColumns, pageOffered, prKey, readFailedEmpty, PREVIEW, railItems, railPill, refusedLine,
  editLink,
  rowLabel, CUSTOM_MAX, sortName, waits, waitWords, statusGlyphs, type Action, type BatchKind, type Column, type Glyph, type Inbox, type InboxPr,
  type Outcome, type PageNoun, type PrDetail, type PrInboxView, type PrSections, type Row, type Section, type SectionPref, type Tone,
  offerOf, refuseWhy, stackLabel,
  compactRef, rowSubLine, wideLayout, shareRoom, previews, facesWidth, namedReviewers, peopleFirst, COLUMNS, changesWidth, reviewerName, linkedRow,
} from "../shared/pr-inbox";
import { STABLE_GUTTER } from "./scroll-gutter";
import { ReviewSessionScreen } from "./review-session";
import { IssuesView } from "./issue-triage";
import { PrsFleetRouter, prsPageKey, usePrsFleet, type PrsCopy, type PrsFleet } from "./prs-fleet";
import { useWordsDevice } from "./kept-device";
import { isKeptPrs, keptPrs, notePrsRead, onKeptPrs } from "./prs-kept";
import { hoverTitle } from "./hover-title";
import { dateText } from "../shared/kept-intl";

/**
 * The Pull requests page (screen `prs`, docs/prs.md#the-pull-requests-page). Every open PR the developer is on, in
 * sections by what each needs from them (shared/pr-inbox.ts decides the section, word, columns and actions), with the
 * PR open in a pane beside the list. It reads `follow.pr-inbox` while on screen (every 60 s, never while hidden or
 * off: invariant 328) and acts through `follow.pr-batch`, the same path as `pr_batch` (invariant 327).
 */
export type PrsParams = { item?: string; view?: string; repo?: string;
  /** Opened from a PR link (invariant 462): "link", and the press's time (a new press reopens it). */
  from?: string; n?: string };
export type PrsDeps = {
  /** Back out of the page, shown while Paseo's sidebar is closed (client/prs-leave.tsx). */ leave?: LeaveDeps;
  openPr?: (key: string) => void; openSettings?: () => void; openQueueSetting?: () => void; onView?: (view: PrsView) => void;
  /** Opens a workspace's view; `hostId`: the host it is on, when another host's copy tracks it (several hosts). */
  openWorkspace?: (workspaceId: string, hostId?: string | null) => void;
  /**
   * Every host's copy and the Assistant's host (one-pull-requests-page-over-every-host): with two or more the page
   * merges every host's read and sends each PR's actions to its owner. Absent or one: this copy only, as before.
   */
  copies?: readonly PrsCopy[];
  lead?: string | null;
  /** The owning workspace's waiting Needs-you item (Home's word and line), opening it on Home: the pane's line beside Open workspace. */
  waitingFor?: (workspaceId: string, prKey?: string) => Waiting | null;
  /** Whether a workspace tracking this PR waits on the developer (Home's Needs you), before the PR is read (invariant 874). */
  waitingForPr?: (key: string) => boolean;
};

export type PrsView = "list" | "stats" | "issues";
export type Waiting = { word: string | null; line: string; open: () => void };

const NO_COPIES: readonly PrsCopy[] = [];
const WIDE_LIST = 900;
const WIDE_PANE = 720;
const COLUMN_W = 200;
const POLL_MS = 60_000;
/** How soon the page reads again while the worker's search runs. */
const READING_MS = 1_500;
/** While a PR waits in a label queue, whose line moves with nothing else (invariant 1239). */
export const QUEUED_POLL_MS = 15_000;
/** How soon the page reads again: shortly while a search or a queued batch runs (a-page-batch-replies-once-queued). */
export const prsRefetchMs = (v: PrInboxView | undefined, now = Date.now()) => v?.reading || Object.values(v?.outcomes ?? {}).some(o => o.state === "running") ? READING_MS
  : queueMoving(v?.prs ?? [], now) ? QUEUED_POLL_MS : POLL_MS;


/** The page's outcome words: every action a batch runs, Undo's runs included, reads on its row while it runs and after (a-click-draws-in-its-frame). */
/** How long a queued batch waits for an outcome that is missing from a same-boot read: past the server's 10-minute keep. */
const QUEUED_KEEP_MS = 11 * 60_000;
const OUTCOME_ACTION: Record<string, Action | undefined> = Object.fromEntries(BATCH_ACTIONS.map(a => [a, a]));
export function toOutcome(key: string, o: PrInboxView["outcomes"][string]): Outcome | null {
  const action = OUTCOME_ACTION[o.action];
  if (!action) return null;
  if (o.state === "running") return { action, phase: "running" };
  if (o.state === "submitted") return { action, phase: "done", ...(o.queued ? { queued: true } : {}), ...(o.requested ? { requested: true } : {}), ...(o.why ? { why: o.why } : {}) };
  return { action, phase: "failed", reason: o.result || (o.state === "uncertain" ? `${changeNoun([parsePrKey(key)?.repo ?? ""]).site} didn't confirm it` : undefined), ...(o.state === "uncertain" ? { unconfirmed: true } : {}) };
}

/** The page's read, shared with the sidebar row's badge (one key). Merged over every host with several (`fleet`). */
function useInboxRead(on: boolean, fleet: PrsFleet | null = null) {
  const own = useRpc(prInboxRpc);
  const read = fleet ? fleet.read : own;
  // The first frame draws the list kept from the last visit while the read runs (a-click-draws-in-its-frame, F6).
  const hosts = fleet?.hosts ?? null;
  const [, late] = useState(0);
  useEffect(() => onKeptPrs(() => late(n => n + 1)), []);
  const kept = on ? keptPrs(hosts) : null;
  // The worker never waits on GitHub: while its search runs (`reading`) the page reads again shortly.
  const q = useQuery({ queryKey: prsPageKey(PRS_KEY, fleet), queryFn: () => read({}), enabled: on, structuralSharing: newestPrs, refetchInterval: q => prsRefetchMs(q.state.data), refetchIntervalInBackground: false, staleTime: 30_000, placeholderData: prev => prev ?? kept ?? undefined });
  useEffect(() => { if (q.data && !q.isPlaceholderData) notePrsRead(hosts, q.data); }, [q.data, q.isPlaceholderData, hosts]);
  // A worker still on its first read answers with nothing yet: the kept list stays up until a read that finished.
  const data = kept && q.data && q.data.at === null && q.data.reading ? kept : q.data;
  if (fleet && data) fleet.adopt(data);
  const isKept = isKeptPrs(data);
  // The kept copy never says a read is out (keptPrsView): while it is drawn, the page's own read is, or the worker's first one.
  return { data, error: q.error, kept: isKept, keptReading: isKept && (q.isFetching || !!q.data?.reading) };
}

type PrsPageProps = { theme: Theme; compact: boolean; params: PrsParams; deps: PrsDeps;
  /** The Stats view's body (StatsPage, embedded, given the page's one repository), drawn under the page header when `params.view` is "stats". */ stats?: (link: StatsRepoLink) => ReactNode };
/** The page, merged over every host with two or more (one-pull-requests-page-over-every-host); its pane reads route by PR. */
/** The Pull requests pane's narrowest width, and the list's beside it (px). */
const PR_PANE_MIN_PX = 360;
const PR_LIST_MIN_PX = 380;
/** The list | PR split; its side is where ⌘F stays the browser's find (findOwner). */
const SPLIT_ID = "follow-up-prs-split";

export function PrsPage(props: PrsPageProps) {
  useWordsDevice();
  const fleet = usePrsFleet(props.deps.copies ?? NO_COPIES, props.deps.lead ?? null);
  // Paseo's own sidebar while this page is open (docs/prs.md#paseos-sidebar): a phone's is a drawer, so there is no choice there.
  const [sidebar, setSidebar] = useViewChoice<string>("prs_sidebar", "hidden");
  const known = useSyncExternalStore(subscribeDisplay, () => displayValues() !== null, () => false);
  const box = useRef<View>(null);
  const can = Platform.OS === "web" && !props.compact;
  const hides = hidesSidebar({ can, known, choice: sidebar });
  // A review session has the queue where the sidebar would be.
  const [inSession, setInSession] = useState(false);
  useSidebarHidden(box, can && known && inSession ? true : hides);
  const closed = useSidebarClosed(can, hides === true);
  return <PrsFleetRouter fleet={fleet} alone={props.deps.copies?.[0]?.hostId}><View ref={box} testID="follow-up-prs-page" style={{ flex: 1 }}><PrsPageBody {...props} onSession={setInSession} deps={closed ? props.deps : { ...props.deps, leave: undefined }} fleet={fleet} sidebar={can ? { hidden: sidebar !== "shown", set: on => setSidebar(on ? "hidden" : "shown") } : null} /></View></PrsFleetRouter>;
}
function PrsPageBody({ theme, compact, params, deps, stats, fleet, sidebar, onSession }: PrsPageProps & { onSession: (on: boolean) => void; fleet: PrsFleet | null; sidebar: SidebarChoice | null }) {
  const c = theme.colors;
  const on = useFeatureOn("prs");
  // Issue triage starts off (invariant 1012): no Issues tab, and a saved or linked "issues" opens the list.
  const issuesOn = useFeatureOn("issues");
  const view: PrsView = params.view === "stats" || (params.view === "issues" && issuesOn) ? params.view : "list";
  // Both views read the list: Stats keeps its sections column, so the header holds its place (invariant 428).
  const query = useInboxRead(on, fleet);
  const pageKey = prsPageKey(PRS_KEY, fleet);
  const cache = useQueryClient();
  const toast = useToast();
  const ownRead = useRpc(prInboxRpc);
  const ownBatch = useRpc(prBatchRpc);
  const ownSeen = useRpc(prSeenRpc);
  const ownSections = useRpc(setPrSectionsRpc);
  const readFresh = fleet ? fleet.read : ownRead;
  const batch = (fleet ? fleet.batch : ownBatch) as typeof ownBatch;
  const seenRpc = fleet ? fleet.seen : ownSeen;
  const saveSections = (fleet ? fleet.saveSections : ownSections) as typeof ownSections;
  const openWorkspace = deps.openWorkspace;
  const openLink = useOpenLink();
  const now = useNow(30_000);
  useEffect(() => markPrsShown(), []);
  // Esc on the Stats view goes back to the list where it was (web).
  useEffect(() => {
    if (view !== "stats" || Platform.OS !== "web") return;
    const onKey = (e: { key: string }) => { if (e.key === "Escape") deps.onView?.("list"); };
    const d = (globalThis as { document?: { addEventListener(t: string, f: (e: { key: string }) => void): void; removeEventListener(t: string, f: (e: { key: string }) => void): void } }).document;
    d?.addEventListener("keydown", onKey); return () => d?.removeEventListener("keydown", onKey);
  }, [view, deps]);
  // One repository for List and Stats (invariant 428), saved per developer (invariant 500): a link's own repo shows for
  // its visit only, and a saved one with no open PRs any more reads as all repositories.
  const [chosenRepo, setRepo] = useViewChoice<string | null>("prs_repo", null, params.repo, params.n);
  const [issueRepos, setIssueRepos] = useState<{ choices: string[]; shown: string | null } | null>(null);
  const [statsRepos, setStatsRepos] = useState<{ choices: RepoChoice[]; shown: string | null } | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [open, setOpen] = useState<string | null>(params.item ?? null);
  // Files over the whole page (its All view's button), kept per developer. Esc gives the list back until the page is
  // left or the button pressed: it never changes the saved choice.
  const [wide, setWide] = useViewChoice<string | null>("prs_files_width", null, null, params.n);
  const [gaveBack, setGaveBack] = useState(false);
  const filesAll = useFilesView()[0] === "all";
  const full = !!open && filesAll && wide === "page" && !gaveBack;
  const saveWide = useRef(setWide); saveWide.current = setWide;
  const filesOver = useMemo(() => ({ full, setFull: (on: boolean) => { setGaveBack(false); saveWide.current(on ? "page" : null); } }), [full]);
  // The pane's share beside the list, saved per developer when a drag ends (every-divider-is-saved).
  const split = useSplitFraction("prs_pane_fraction");
  // A PR link's press while the page is kept mounted (invariant 462): its PR opens, past any focus or search.
  useEffect(() => { if (params.from === PR_FROM_LINK && params.item) { setOpen(params.item); setFocus(null); setSearch(""); } }, [params.n]); // eslint-disable-line react-hooks/exhaustive-deps
  // Which cards show all their rows (invariant 445): the page's, not a card's own state, so opening or closing the pane
  // (which draws the list in a split) never folds a card back to its first rows under the reader.
  const [shownAll, setShownAll] = useState<ReadonlySet<string>>(() => new Set());
  const [selecting, setSelecting] = useState(false);
  const [focus, setFocus] = useState<string | null>(null);
  const [width, setWidth] = useState(0); const [height, setHeight] = useState(0);
  const sized = (w: number, h: number) => { setWidth(w); setHeight(h); };
  const onSize = (e: LayoutChangeEvent) => sized(e.nativeEvent.layout.width, e.nativeEvent.layout.height);
  const [pending, setPending] = useState<Record<string, Outcome>>({});
  const [refreshing, setRefreshing] = useState(false);
  /** The keyboard's row (invariant 370): J/K move it, X selects it, M and A act on it when nothing is selected. */
  const [cursor, setCursor] = useState<string | null>(null);
  const [keysOpen, setKeysOpen] = useState(false);
  /** ⌘⇧C with the pane open presses the pane's own Copy link: its Copied state, and the key's toast (copiedKeyText). */
  const [copyPulse, setCopyPulse] = useState(0);
  /** The row menu open now (invariant 371): its row, where it opens (null: the phone's sheet) and where focus goes back. */
  const [menu, setMenu] = useState<{ key: string; anchor: MenuAnchor; returnTo: DomNode | null; keyboard?: boolean } | null>(null);
  /** Pick reviewers… shows the picker in this PR's pane (kept across the phone's list → PR screen). */
  const [picking, setPicking] = useKept<string | null>("prs:pick-reviewers", null);
  const dispatchOn = useFeatureOn("dispatch");
  const saveReviewers = useRpc(saveReviewersRpc);
  /** Where a range select (⇧J/K, ⇧click) started, and what was selected then. */
  const range = useRef<{ anchor: string; base: string[] } | null>(null);
  const rootRef = useRef<View>(null);
  useFirstWidth(compact ? 1 : width, sized, rootRef);
  /** Section edits made on the kept list: drawn at once, saved once the server's read lands. */
  const [heldOps, setHeldOps] = useState<readonly SectionOp[]>([]);
  const v = useMemo(() => query.data && heldOps.length ? { ...query.data, sections: heldOps.reduce(tryOp, query.data.sections) } : query.data, [query.data, heldOps]);
  const repo = view === "list" && chosenRepo && v && !v.prs.some(p => p.repo === chosenRepo) ? null : chosenRepo;
  // "/" searches the page (invariant 379): every section keeps its matches, in place, and its count follows.
  const [search, setSearch] = useState(""); const [searching, setSearching] = useState(false);
  const searchRef = useRef<import("react-native").TextInput | null>(null);
  // Open already: the caret goes back to it with its words selected, so typing starts a new search.
  const openSearch = () => { setSearching(true); const field = searchRef.current as unknown as { focus(): void; select?(): void } | null; field?.focus(); field?.select?.(); };
  // The worker's read carries whom Add reviewers asks (invariant 395), so the row names who the click asks.
  const read = useMemo(() => buildInbox(v ? { ...inboxInputOf(v, now), repo } : { prs: [], logins: [], now, repo }), [v, now, repo]);
  // Group by stack (docs/prs.md#group-by-stack), kept per developer like the page's other view choices (invariant 500).
  const [groupChoice, setGroupChoice] = useViewChoice<string | null>("prs_group", null);
  const grouped = groupChoice === GROUP_STACK;
  // Grouped (invariant 1101): the same sections, each stack's PRs together inside them.
  const inbox = useMemo(() => { const found = searchInbox(read, search); return grouped ? { ...found, sections: connectStacks(found) } : found; }, [read, search, grouped]);
  const setGrouped = (on: boolean) => setGroupChoice(on ? GROUP_STACK : null);
  /** The review box open on a PR, with its first verdict (invariant 384; the row's Submit review · N opens it too). */
  const [reviewing, setReviewing] = useState<{ key: string; event: ReviewEvent } | null>(null);
  const quoting = useQuoting();
  useEffect(() => { if (v) notePrsNoun(inbox.noun); }, [v === undefined, inbox.noun.Many]);
  const outcomes = useMemo(() => {
    const out: Record<string, Outcome> = {};
    for (const [k, o] of Object.entries(v?.outcomes ?? {})) { const x = toOutcome(k, o); if (x && !outcomeOver(x, inbox.rows.get(k))) out[k] = x; }
    return { ...out, ...pending };
  }, [v, pending, inbox]);

  // Invariant 489: rows never move under the pointer, and a press lands only on the PR it was aimed at. The layout is
  // held while the pointer is over the list (a quiet "N updates" applies it); a choice of the developer's own (focus,
  // search, repository) takes the new one at once.
  const steady = useSteadySections(drawnSections(inbox, focus, search.trim()), `${focus}|${search.trim()}|${repo}|${grouped}`, inbox.sections);
  const tr = useText();
  const navSections = useMemo(() => heldCounts(inbox.sections, steady.counts), [inbox.sections, steady.counts]);
  // The refused press's hint is drawn in the list's own bottom slot, never Paseo's top toast: that one covered the
  // page title and the List/Stats tabs (invariant 489).
  const [hint, setHint] = useState<{ text: string } | null>(null);
  useEffect(() => { if (!hint) return; const t = setTimeout(() => setHint(null), HINT_MS); return () => clearTimeout(t); }, [hint]);
  const shownRows = useMemo(() => previews(steady.sections, compact ? 0 : height - LIST_TOP), [steady.sections, compact, height]);
  const { guard, props: moveProps } = useMoveGuard(placedRows(steady.sections, shownAll, shownRows), () => setHint({ text: tr("prs.steady.movedHint") }));
  // The list kept from the last visit is drawn, never acted on (invariant 489): a press on it is held, drawn as pending,
  // and runs once when the server's read lands, if its PR is as it was pressed (offerOf).
  const kept = query.kept;
  const held = useRef<{ action: BatchKind; keys: string[]; reviewers?: string[]; was: string[] }[]>([]);
  const setView = (next: PrInboxView) => cache.setQueryData(pageKey, next);
  const refresh = () => { setRefreshing(true); readFresh({ fresh: true }).then(setView, e => toast.error(errorText(e))).finally(() => setRefreshing(false)); };
  /** Runs one action on some PRs through follow.pr-batch: the rows read "Approving…" at once, then the server's outcome. */
  /** The logins Pick reviewers… last asked per PR, so Retry asks the same people (never the saved list in their place). */
  const pickedLogins = useRef<Record<string, string[]>>({});
  /** Batches queued on the worker, settled from the outcomes each read brings (a-page-batch-replies-once-queued). */
  // Each knows the worker's boot it was queued under: a read from the same boot that lacks it is older than the batch
  // (wait), one from another boot means the worker restarted (unconfirmed). Past the server's keep, unconfirmed too.
  const queued = useRef(new Map<string, { keys: string[]; boot?: string; at: number; done: (results: BatchResult[]) => void }>());
  useEffect(() => {
    if (!v) return;
    for (const [id, q] of queued.current) {
      const r = batchResults(v.outcomes, id, q.keys, { queued: q.boot, read: v.boot, stale: Date.now() - q.at > QUEUED_KEEP_MS });
      if (r) { queued.current.delete(id); q.done(r); }
    }
  }, [v]);
  /** A merge has no Undo toast, so it says itself what happened, in the server's words (merged, queued or requested). */
  const sayMerged = (results: readonly BatchResult[]) => { const said = doneWords(results); if (said) pushToast("success", said); };
  const act = (action: BatchKind, keys: string[], reviewers?: string[], undoing = false) => {
    if (kept) {
      const same = (h: { action: BatchKind; reviewers?: string[] }) => h.action === action && `${h.reviewers ?? ""}` === `${reviewers ?? ""}`;
      // Another action on a PR that already has one held: which should win is the developer's to say, so neither is guessed.
      if (held.current.some(h => !same(h) && h.keys.some(k => keys.includes(k)))) return setHint({ text: tr("prs.steady.keptHint") });
      const mine = keys.filter(k => !held.current.some(h => h.keys.includes(k)));
      held.current.push({ action, keys: mine, reviewers, was: mine.map(k => offerOf(action, k, read, reviewers)) });
      const waits = OUTCOME_ACTION[action];
      if (waits) setPending(p => ({ ...p, ...Object.fromEntries(mine.map(k => [k, { action: waits, phase: "running", held: true } as Outcome])) }));
      return;
    }
    if (takesNames(action)) for (const k of keys) { if (reviewers?.length) pickedLogins.current[k] = reviewers; else delete pickedLogins.current[k]; }
    const shown = OUTCOME_ACTION[action];
    if (shown) setPending(p => ({ ...p, ...Object.fromEntries(keys.map(k => [k, { action: shown, phase: "running" } as Outcome])) }));
    const clear = () => setPending(p => { const n = { ...p }; for (const k of keys) delete n[k]; return n; });
    // Undo (invariant 372): one toast for the whole batch, whose Undo runs the inverse through follow.pr-batch. It
    // shows at once (undoFlow), and the forge's answer narrows it to what changed. An Undo's own run offers no Undo.
    // GitHub leaves out people it can't assign without an error, so the page says who (invariant 1468).
    const sayLeft = (rs: readonly BatchResult[]) => { const who = [...new Set(rs.flatMap(x => x.left ?? []))]; if (who.length) toast.show(`${tr("prs.add.left", { who: who.join(", ") })}.`, { variant: "warning" }); };
    const undoAction = (onUndo: () => void) => [{ label: "Undo", onPress: onUndo }];
    const undo = undoing ? null : undoFlow(action, keys, {
      push: (message, onUndo, waiting) => pushToast("success", message, undoAction(onUndo), { durationMs: waiting ? UNDO_WAIT_MS : UNDO_MS, keep: true }),
      update: (id, message, onUndo) => { updateToast(id, "success", message, undoAction(onUndo), { durationMs: UNDO_MS, keep: true }); },
      dismiss: dismissToast,
      run: (a, k, who) => act(a, k, who, true),
    });
    batch({ action, keys, ...(reviewers?.length ? { reviewers } : {}), ack: true }).then(async r => {
      if (r.refused.length) toast.show(r.refused.length === 1 ? r.refused[0]!.why : `${r.refused.length} weren't changed: ${r.refused[0]!.why}`, { variant: "warning" });
      // Queued: the reply came before GitHub's answers. The rows keep "running" until the outcomes settle the batch.
      if (r.batch && r.results.some(x => x.state === "running")) {
        queued.current.set(r.batch, { keys: r.results.map(x => x.key), boot: r.boot, at: Date.now(), done: results => {
          undo?.settle(results); sayLeft(results);
          if (action === "merge") sayMerged(results);
          // Assignees come with the pane's own read, which the worker has right by now.
          if (tagsPr(action)) void cache.invalidateQueries({ queryKey: ["follow-up", "pr-detail"] });
          clear();
          // Unconfirmed stays on its row (warning, Check), never cleared to nothing: the worker's own outcome is gone (a
          // restart, or past its keep). A PR a later batch took over (no reason) shows that batch's own outcome.
          const unsure = results.filter(x => x.state === "uncertain" && x.result);
          if (unsure.length) setPending(p => ({ ...p, ...Object.fromEntries(unsure.flatMap(x => { const o = toOutcome(x.key, { action, state: "uncertain", result: x.result, at: Date.now() }); return o ? [[x.key, o]] : []; })) }));
        } });
        // The reply's "running" goes into the page's read at once: a read started before the batch, or a local edit
        // of the read (markSeen, sections), would otherwise lack it and settle the batch as unconfirmed.
        await cache.cancelQueries({ queryKey: pageKey });
        cache.setQueryData<PrInboxView>(pageKey, old => old && { ...old, outcomes: { ...old.outcomes, ...queuedOutcomes(r.batch!, action, r.results) } });
        // The page's next read is one that answers once the batch ran, so the rows' final words arrive with the writes,
        // not a poll later; a failed one leaves the copy stale, and the usual read takes over.
        readFresh({ settle: true }).then(setView, () => void cache.invalidateQueries({ queryKey: pageKey }));
        return;
      }
      undo?.settle(r.results); sayLeft(r.results);
      if (action === "merge") sayMerged(r.results);
      // The server's outcome (follow.pr-inbox `outcomes`) takes over from the local "running" once it's read.
      await cache.invalidateQueries({ queryKey: pageKey });
      clear();
    }, e => {
      undo?.settle([]);
      toast.error(errorText(e));
      if (shown) setPending(p => ({ ...p, ...Object.fromEntries(keys.map(k => [k, { action: shown, phase: "failed", reason: errorText(e) } as Outcome])) }));
    });
  };
  // A PR opened from the kept copy is marked read once the server's read lands, at the version that was opened.
  const openedKept = useRef(new Map<string, number>());
  const markRead = (all: Map<string, number>) => {
    // Never back to an older version: another device may have read a newer one meanwhile.
    const marks = new Map([...all].filter(([key, at]) => (v?.seen[key] ?? 0) < at));
    if (!v || !marks.size) return;
    setView({ ...v, seen: { ...v.seen, ...Object.fromEntries(marks) } });
    for (const [key, updatedAt] of marks) seenRpc({ key, updatedAt }).catch(() => undefined);
  };
  const markSeen = (key: string) => {
    const row = inbox.rows.get(key);
    if (row?.unread) kept ? openedKept.current.set(key, row.pr.updatedAt) : markRead(new Map([[key, row.pr.updatedAt]]));
  };
  useEffect(() => {
    if (kept || !v) return;
    const marks = new Map(openedKept.current);
    openedKept.current.clear(); markRead(marks);
  }, [kept, v === undefined]);
  /**
   * One section edit (invariant 375): the gear, Add section and a card's fold all send the whole new value through
   * follow.set-pr-sections, which set_pr_sections runs with plan → confirm. Shown at once; a refusal puts it back.
   */
  const editSections = (...ops: SectionOp[]) => {
    if (!v) return;
    let next: PrSections;
    try { next = ops.reduce(applySectionOp, kept ? v.sections : query.data!.sections); } catch (e) { toast.error(errorText(e)); return; }
    if (kept) return setHeldOps(o => [...o, ...ops]);
    setView({ ...v, sections: next });
    // A new or changed filter is searched on the next read, so read now: its section shows its count in seconds.
    // The sidebar counts by its own copy once the page is closed or merged over hosts: it reads the saved value now.
    saveSections(next).then(saved => { void cache.invalidateQueries({ queryKey: BADGE_KEY }); const now = cache.getQueryData<PrInboxView>(pageKey); if (now) setView({ ...now, sections: saved }); if (filtersChanged(v.sections, saved)) void cache.invalidateQueries({ queryKey: pageKey }); },
      e => { toast.error(errorText(e)); void cache.invalidateQueries({ queryKey: pageKey }); });
  };
  // The server's read landed (or failed): what was pressed on the kept list runs now, once, or says why it didn't.
  const dropHeld = () => { const any = held.current.length + heldOps.length > 0; held.current = []; if (any) toast.error(tr("prs.steady.heldFailed")); };
  const leave = useRef(dropHeld); leave.current = dropHeld;
  useEffect(() => () => leave.current(), []);
  useEffect(() => {
    const presses = held.current;
    if (kept || !v && !query.error || !presses.length && !heldOps.length) return;
    const drop = presses.flatMap(h => h.keys);
    setPending(p => Object.fromEntries(Object.entries(p).filter(([k]) => !drop.includes(k))));
    setHeldOps([]);
    if (!v || realPrError(v.error) || v.waitUntil) return dropHeld();
    held.current = [];
    const changed: string[] = [];
    for (const h of presses) {
      const same = h.keys.filter((k, i) => offerOf(h.action, k, read, h.reviewers) === h.was[i]);
      changed.push(...h.keys.filter(k => !same.includes(k)));
      if (same.length) act(h.action, same, h.reviewers);
    }
    if (changed.length) {
      const prs = changed.map(prRef).join(", "); const { noun } = inbox;
      setHint({ text: drop.length === 1 ? tr("prs.steady.heldChanged", { pr: prs })
        : changed.length === 1 ? tr("prs.steady.heldSkippedOne", { noun: noun.short, prs }) : tr("prs.steady.heldSkipped", { count: changed.length, noun: noun.shorts, prs }) });
    }
    if (heldOps.length) editSections(...heldOps);
  }, [kept, v, query.error]);
  const savePref = (id: string, patch: SectionPref) => editSections({ op: "pref", id, patch });
  /** The gear open now: its section, where it opens (null: the phone's sheet) and where focus goes back. */
  const [gear, setGear] = useState<{ id: string; anchor: MenuAnchor; returnTo: DomNode | null } | null>(null);
  /** The section form: Add section (no id), or Rename… / Edit filter… on a custom one. */
  const [form, setForm] = useState<{ id?: string; field: "name" | "filter" } | null>(null);
  const toggle = (key: string) => {
    const next = selected.includes(key) ? selected.filter(k => k !== key) : [...selected, key];
    setSelected(next); setCursor(key); range.current = { anchor: key, base: next };
  };
  const clearSelection = () => { setSelected([]); range.current = null; };
  const openRow = (key: string) => { setCursor(key); markSeen(key); if (compact && deps.openPr && !params.item) deps.openPr(key); else setOpen(key); };
  // The rows as the list draws them (folds and pages are the sections' own), read at the key press or click.
  const drawn = (): { key: string; section: string }[] => {
    const root = rootRef.current as unknown as { querySelectorAll?(s: string): Iterable<{ getAttribute(n: string): string | null }> } | null;
    // A PR in a custom section is drawn twice; the walk takes it where it is first drawn.
    const seen = new Set<string>();
    return [...(root?.querySelectorAll?.("[data-pr-key]") ?? [])].map(el => ({ key: el.getAttribute("data-pr-key") ?? "", section: el.getAttribute("data-pr-section") ?? "" })).filter(r => r.key && !seen.has(r.key) && !!seen.add(r.key));
  };
  /** ⇧click or ⇧J/K: every row from where the range started to `to`, on top of what was selected then. */
  const extendTo = (to: string, order: readonly string[] = drawn().map(r => r.key)) => {
    const start = range.current ?? { anchor: cursor && order.includes(cursor) ? cursor : to, base: selected };
    range.current = start;
    setSelected(extendSelection({ order, base: start.base, anchor: start.anchor, to }));
    setCursor(to);
  };
  const running = (k: string) => outcomes[k]?.phase === "running";
  // The review session: Needs your review, one after another. GitHub's only, until GitLab's files show here.
  const [session, setSession] = useState(false);
  useEffect(() => { onSession(session); }, [session]);
  const reviewSection = inbox.sections.find(x => x.id === "review");
  const toReview = useMemo(() => (reviewSection?.rows ?? []).filter(r => forgeOf(r.pr.repo) === "github"), [reviewSection]);
  // A PR read in the session is told to the worker at once and to this page only on leaving: its list isn't on screen,
  // and drawing the page again would draw the PR being read and the one after it again too.
  const readInSession = useRef(new Map<string, number>());
  const seenInSession = (key: string, updatedAt: number) => {
    if (!inbox.rows.get(key)?.unread || kept) return;
    readInSession.current.set(key, updatedAt); seenRpc({ key, updatedAt }).catch(() => undefined);
  };
  const leaveSession = () => { setSession(false); markRead(readInSession.current); readInSession.current = new Map(); };
  const startReview = () => { setKeysOpen(false); setMenu(null); setSession(true); };
  const targets = keyTargets(selected, cursor && inbox.rows.has(cursor) ? cursor : null);
  const keyMerge = keyBatch("merge", targets, inbox, running);
  const keyApprove = keyBatch("approve", targets, inbox, running);
  const ctx: RowCtx = {
    theme, compact, now, inbox, grouped, navSections, selected, outcomes, open, selecting: selecting || selected.length > 0, toggle, openRow, act, savePref, guard,
    notice: <SteadyFloat theme={theme} hint={hint?.text} waiting={0} apply={steady.apply} />,
    openGear: (id, anchor, returnTo) => setGear({ id, anchor: compact ? null : anchor, returnTo }), gearId: gear?.id ?? null,
    addSection: canAddSection(inbox, v?.sections) ? () => setForm({ field: "name" }) : null,
    editFilter: id => setForm({ id, field: "filter" }),
    shownAll, shownRows, showAll: (id, on) => setShownAll(prev => { const next = new Set(prev); if (on) next.add(id); else next.delete(id); return next; }),
    setQueue: deps.openQueueSetting, openLink, openWorkspace, waitingFor: deps.waitingFor, waitingForPr: deps.waitingForPr, cursor, extendTo,
    retry: (row, action) => takesNames(action) ? act(action as BatchKind, [row.key], retryReviewers(action, pickedLogins.current[row.key])) : runPrimary(ctx, row, action),
    dispatchOn, menuKey: menu?.key ?? null,
    reviewing, openReview: (key, event) => { setReviewing(event ? { key, event } : null); if (event && open !== key) openRow(key); },
    openMenu: (key, anchor, returnTo, keyboard) => setMenu({ key, anchor: compact ? null : anchor, returnTo, keyboard }),
    picking, setPicking, startReview: toReview.length ? { count: toReview.length, open: startReview } : null,
    refresh: () => { refresh(); void cache.invalidateQueries({ queryKey: ["follow-up", "pr-detail"] }); }, refreshing: refreshing || !!v?.reading,
    rowReading: key => !(v && githubHeld(v, key, now)) && (refreshing || query.keptReading || !!v?.reading && (!v.readingKeys || v.readingKeys.includes(key))),
    pickReviewers: (key, reviewers, remember, kind = "reviewers") => {
      setPicking(null);
      const repo = parsePrKey(key)?.repo;
      // Remember's saved list is what the next picker starts from, so the cache takes the reply (as Settings' list does).
      if (remember && repo) saveReviewers({ repo, reviewers }).then(data => { cache.setQueryData(reviewerSettingsKey, data); setReviewerConfig(data.config); }, e => toast.error(errorText(e)));
      act(`add_${kind}`, [key], reviewers.map(r => r.login));
    },
  };
  /** The open menu's items and what each runs: the page's own paths (follow.pr-batch, the pane, Dispatch's form). */
  const menuRow = menu ? inbox.rows.get(menu.key) ?? null : null;
  const menuItems = menuRow ? prRowMenu({ row: menuRow, workspace: !!menuRow.pr.workspace && !!openWorkspace, dispatch: dispatchOn, noHover: compact }) : [];
  const pickItem = (item: RowMenuItem) => {
    const row = menuRow; if (!row) return;
    void runPrAction(item, {
      url: row.pr.url, title: row.pr.title, openLink,
      openWorkspace: row.pr.workspace && openWorkspace ? () => openWorkspace(row.pr.workspace!, row.pr.host) : undefined,
      act: action => act(action, [row.key]),
      pickReviewers: () => { setPicking(row.key); openRow(row.key); },
    });
  };
  const menuOpen: RowMenuOpen | null = menuRow && menuItems.length ? { s: { key: menuRow.key, title: menuRow.pr.title } as unknown as Workstream, anchor: menu!.anchor, sections: [{ key: "pr", items: menuItems }], returnTo: menu!.returnTo, keyboard: menu!.keyboard } : null;
  const gearSection = gear ? inbox.sections.find(s => s.id === gear.id) ?? null : null;
  const customs = inbox.sections.filter(s => s.custom);
  const gearItems = gearSection ? sectionMenu(gearSection, gearSection.custom ? { index: customs.indexOf(gearSection), of: customs.length } : null) : [];
  const gearOpen: RowMenuOpen | null = gearSection && gear ? { s: { key: gearSection.id, title: gearSection.name } as unknown as Workstream, anchor: gear.anchor, sections: [{ key: "section", items: gearItems }], returnTo: gear.returnTo } : null;
  const rowMenu = menuOpen ? <RowMenu menu={menuOpen} theme={theme} onClose={() => setMenu(null)} onPick={pickItem} />
    : gearOpen ? <RowMenu menu={gearOpen} theme={theme} onClose={() => setGear(null)} onPick={item => {
      const s = gearSection!;
      void runSectionAction(item, { id: s.id, customId: s.custom?.id, edit: editSections, form: field => setForm({ id: s.custom?.id, field }) });
    }} /> : null;
  const formDialog = form && v ? <SectionForm theme={theme} compact={compact} sections={v.sections} id={form.id} field={form.field} mixed={inbox.repos.some(r => forgeOf(r) !== "github")}
    onClose={() => setForm(null)} onSave={op => { editSections(op); setForm(null); }} /> : null;
  const listOn = !session && on && view === "list" && !compact && !!v && pageOffered(v);
  // The page's keys (desktop web, invariant 370): Home's walk (J/K, ↑/↓, Home/End, ↵/O, S) plus the page's own.
  /** What ⌘⇧C copies (copyLinks): the open PR's links (one the list doesn't hold: from its read), else the focused or cursor's row's. */
  const copyTarget = (at?: string | null) => {
    const key = open ?? at ?? cursor; const row = key ? inbox.rows.get(key) : undefined;
    const pr = row?.pr ?? cache.getQueriesData<PrDetail>({ queryKey: ["follow-up", "pr-detail", open] }).map(([, d]) => d?.pr).find(Boolean);
    return pr ? copyLinks(pr) : open ? keyCopyLinks(open) : null;
  };
  useListKeys({
    enabled: listOn, mode: "select", selectedKey: cursor, claimBody: true,
    order: () => drawn().map(r => r.key),
    scope: () => rootRef.current as unknown as { contains(n: unknown): boolean } | null,
    // With the pane open it follows the cursor, as Home's detail pane does.
    onSelect: key => { setCursor(key); if (open) { markSeen(key); setOpen(key); } },
    onOpen: key => openRow(key),
    onKeys: () => setKeysOpen(o => !o),
    reveal: () => undefined,
    onExtra: (e, { focused: at }) => {
      // ⌘⇧C / Ctrl+Shift+C: the open PR's link, else the cursor's row's, as Copy link copies it, and a toast that names
      // the link and the PR (copiedKeyText): with the pane open its button also shows Copied.
      if (copyLinkKey(e, isMac())) {
        if (open) { if (!e.repeat) setCopyPulse(n => n + 1); return true; }
        const key = open ?? at ?? cursor; const target = copyTarget(at);
        if (!key || !target || e.repeat) return !!target;
        void copyPrLink(target.url, tr, { said: tr(copiedKeyText(!!target.github), { ref: prRef(key) }) });
        return true;
      }
      const k = prsKey(e, false);
      if (!k) return false;
      const from = at ?? (cursor && drawn().some(r => r.key === cursor) ? cursor : null);
      const root = rootRef.current as unknown as { querySelector(s: string): { focus(o?: object): void } | null };
      switch (k) {
        case "extend-next": case "extend-prev": {
          const order = drawn().map(r => r.key);
          if (!order.length) return false;
          const i = from ? order.indexOf(from) : -1;
          const to = order[Math.max(0, Math.min(order.length - 1, i < 0 ? 0 : i + (k === "extend-next" ? 1 : -1)))]!;
          if (!range.current && from) range.current = { anchor: from, base: selected };
          extendTo(to, order);
          focusRow(root, to, () => undefined);
          return true;
        }
        case "section": {
          const to = nextSectionKey(drawn(), from);
          if (!to) return false;
          setCursor(to); if (open) { markSeen(to); setOpen(to); }
          focusRow(root, to, () => undefined);
          return true;
        }
        case "search": openSearch(); return true;
        // O on the PR that is open already, and ⇧O on it or the cursor's row; O on any other row opens that one here.
        case "site": {
          const to = copyTarget(at), url = e.shiftKey ? to?.github : open && (from ?? open) === open && to?.url;
          if (!url || e.repeat) return false;
          openLink(url); return true;
        }
        case "review": if (!toReview.length || e.repeat) return false; startReview(); return true;
        case "select": if (!from || e.repeat) return false; toggle(from); return true;
        case "merge": case "approve": {
          const b = k === "merge" ? keyMerge : keyApprove;
          if (!b || e.repeat) return false;
          // Words are being written on the open PR: the letter was for them (`a-typed-letter-is-never-a-verdict`).
          const pen = open && openBox(open, cache.getQueryData<ReviewView>(reviewKey(open))?.comments ?? []); if (pen) { askLine(open, pen.at, true); return true; }
          act(b.action, b.keys);
          if (selected.length) clearSelection();
          return true;
        }
        case "esc":
          if (full) { setGaveBack(true); return true; }
          if (open) { setOpen(null); if (from) focusRow(root, from, () => undefined); return true; }
          if (selected.length) { clearSelection(); return true; }
          return false;
      }
    },
  });
  // ⌘F / Ctrl+F opens the search too, wherever the list is drawn (a narrow window's as well).
  usePageFind(on && view === "list" && !!v && pageOffered(v) && inbox.rows.size > 0 && !(compact && params.item), {
    root: () => rootRef.current, field: () => searchRef.current, pane: `${SPLIT_ID}-side`, onFind: openSearch,
  });
  const sheet = keysOpen && listOn ? <KeysSheet theme={theme} label={`${inbox.noun.Many} keys`} keyWidth={84} onClose={() => setKeysOpen(false)} sections={prsKeysSheet({
    rows: drawn().length || [...inbox.rows.values()].length, sections: new Set(drawn().map(r => r.section)).size, pane: !!open, selected: selected.length,
    merge: keyMerge, approve: keyApprove, cursor, quote: quoting, review: toReview.length, graphite: !!copyTarget()?.github, threads: !!(globalThis as { document?: { querySelector(s: string): unknown } }).document?.querySelector("[data-threads]"),
  })} /> : null;

  // The phone's PR screen (params.item): the host's ← returns to the list.
  useEffect(() => { if (compact && params.item && !kept) markSeen(params.item); }, [compact, params.item, v === undefined, kept]);

  const toasts = <ToastHost theme={theme} compact={compact} />;
  const header = <PageHeader ctx={ctx} sidebar={sidebar} group={view === "list" && on ? { on: grouped, set: setGrouped } : null} view={view} meta={metaLine(v, now)} warn={!!v?.error || !!v?.waitUntil} repo={repo} onRepo={setRepo} deps={deps} statsRepos={statsRepos} issueRepos={issueRepos}
    selecting={selecting} onSelecting={() => { setSelecting(s => !s); clearSelection(); }} refreshing={refreshing || !!v?.reading} onRefresh={refresh} onSearch={openSearch} onKeys={listOn && Platform.OS === "web" ? () => setKeysOpen(o => !o) : undefined} />;
  if (session && v) return <View style={{ flex: 1, backgroundColor: c.surface0 }}>
    <ReviewSessionScreen theme={theme} compact={compact} now={now} rows={toReview} stacks={inbox.stacks} all={inbox.rows} prs={v.prs} logins={v.logins} onSeen={seenInSession} sort={reviewSection?.sort ?? "updated"} onSort={sort => savePref("review", { sort })} openLink={openLink} onOpen={key => { leaveSession(); openRow(key); }} onExit={leaveSession}
      pane={(row, width, queue) => <PrPane key={row.key + row.pr.headSha} ctx={ctx} row={row} width={width} phone={compact} session={queue} onSwitch={queue.go} />} />
    {toasts}
  </View>;
  if (view === "issues") return <View style={{ flex: 1, backgroundColor: c.surface0 }}>
    <IssuesView theme={theme} compact={compact} repo={repo} header={header} onRepos={setIssueRepos} openLink={openLink} openWorkspace={openWorkspace} />
    {toasts}
  </View>;
  if (view === "stats") {
    const body = <View style={{ flex: 1 }}>{stats?.({ repo, onRepo: setRepo, onChoices: setStatsRepos })}</View>;
    // The list's sections column stays (a press shows that section's list), so the header sits where List has it.
    const column = !compact && on && !!v && pageOffered(v) && inbox.rows.size > 0;
    return <View style={{ flex: 1, backgroundColor: c.surface0 }}>
      {column ? <View style={{ flex: 1, flexDirection: "row" }}>
        <SectionsColumn ctx={ctx} focus={null} onFocus={id => { setFocus(id); deps.onView?.("list"); }} />
        <View style={{ flex: 1, minWidth: 0 }}>{header}{body}</View>
      </View> : <>{header}{body}</>}
    </View>;
  }
  // Invariant 807 (`prs-open-pr-first`): an open PR never waits on the list. One the list holds opens in the list's own
  // pane; any other (a link's, a deep link's, one the list hasn't read yet) reads itself (LinkedPane) and draws beside
  // the list, which fills in when its read lands (invariant 462's pane, now in the split on desktop).
  // A first read that failed with nothing ever read is an error with Retry, never "nothing needs you" (no read, no claim).
  // The header's line already says GitHub's words (and links GitHub use), so the block doesn't repeat them.
  const failedEmpty = readFailedEmpty(v);
  const listLoading = !v || (v.at === null && v.reading) || failedEmpty;
  const listError = (query.error && !v) || failedEmpty ? <View style={{ padding: compact ? 16 : 20, gap: 12, alignItems: "flex-start" }}>
    <Text style={[text(c, compact).body, { color: c.statusDanger }]}>{`Couldn't read your ${inbox.noun.many}${failedEmpty ? "." : `: ${errorText(query.error)}`}`}</Text>
    <Button theme={theme} compact={compact} kind="secondary" icon="RotateCw" title={tr("common.retry")} onPress={refresh} loading={refreshing || !!v?.reading} />
  </View> : null;
  const targetOf = (key: string) => { const k = parsePrKey(key); return k ? prLinkOf(prUrl(k.repo, k.number)) : null; };
  if (!on) return <View style={{ flex: 1, backgroundColor: c.surface0 }}>{header}<OffPage theme={theme} compact={compact} noun={inbox.noun} onSettings={deps.openSettings} /></View>;

  if (compact && params.item) {
    const row = inbox.rows.get(params.item);
    const target = row ? null : targetOf(params.item);
    return <View style={{ flex: 1, backgroundColor: c.surface0 }}>
      {row ? <PrPane ctx={ctx} row={row} width={390} phone onSwitch={k => deps.openPr?.(k)} />
        : target ? <LinkedPane ctx={ctx} target={target} logins={v?.logins ?? []} width={390} phone onSwitch={k => deps.openPr?.(k)} />
        : <Text style={[text(c, true).body, { padding: 16 }]}>{`This ${inbox.noun.short} isn't in your list any more.`}</Text>}
      {!row && ctx.notice}
      {rowMenu}
      {toasts}
    </View>;
  }
  const loadingLabel = `Reading your ${inbox.noun.many} from ${inbox.noun.site}`;
  if (compact && listLoading) return <View style={{ flex: 1, backgroundColor: c.surface0 }}>{header}{listError ?? <PhoneListSkeleton theme={theme} label={loadingLabel} />}</View>;

  const openTarget = !compact && open && !inbox.rows.has(open) ? targetOf(open) : null;
  const openOnly = (open && !compact && (inbox.rows.has(open) || openTarget)) || null;
  if (!openOnly && v && !pageOffered(v)) return <View style={{ flex: 1, backgroundColor: c.surface0 }}>{header}<NothingToList theme={theme} compact={compact} noun={inbox.noun} /></View>;
  if (!openOnly && listLoading) return <View ref={rootRef} style={{ flex: 1, backgroundColor: c.surface0 }} onLayout={onSize}>
    {listError ? <>{header}{listError}</> : <ListSkeleton theme={theme} header={header} column wide={width - COLUMN_W - 2 * LIST_PAD >= WIDE_LIST} label={loadingLabel} />}
    {toasts}
  </View>;

  const empty = inbox.rows.size === 0;
  const typed = search.trim();
  const hits = new Set(inbox.sections.flatMap(s => s.rows.map(r => r.key))).size;
  const searchLine = !empty && (searching || search) ? <View style={{ flexDirection: "row", paddingHorizontal: compact ? 16 : 20, paddingBottom: compact ? 8 : 10 }}>
    <QueryField theme={theme} inputRef={searchRef} slashHint="/" value={search} onChange={setSearch} icon="Search" dense={compact} autoFocus
      placeholder={["Search titles, numbers, authors, repositories and workspaces", "Search"]}
      count={typed ? `${hits} found` : undefined} onEscape={() => { setSearch(""); setSearching(false); }} />
  </View> : null;
  const noMatch = typed && !hits ? <Text style={[text(c, compact).meta, { paddingHorizontal: compact ? 16 : 0, paddingVertical: 12 }]}>{`No ${inbox.noun.one} matches “${typed}”.`}</Text> : null;
  const paneRow = open && !compact ? inbox.rows.get(open) ?? null : null;
  // Custom sections follow the built-in ones as cards of their own, even empty (their card says why), unless hidden.
  const shownSections = steady.sections;
  const bar = selected.length > 0 ? <BatchBar ctx={ctx} onClear={() => { clearSelection(); if (compact) setSelecting(false); }} /> : null;
  const focusLine = focus ? <FocusLine theme={theme} compact={compact} name={inbox.sections.find(s => s.id === focus)?.name ?? ""} onClear={() => setFocus(null)} /> : null;

  if (compact) return <View ref={rootRef} style={{ flex: 1, backgroundColor: c.surface0 }}>
    <ScrollView {...moveProps} style={[STABLE_GUTTER, { flex: 1 }]} contentContainerStyle={{ paddingBottom: bar ? 168 : 48 }}>
      {header}
      {searchLine}
      {noMatch}
      {empty ? <EmptyPage theme={theme} compact repos={inbox.repos} noun={inbox.noun} /> : shownSections.map(s => <PhoneSection key={s.id} ctx={ctx} section={s} />)}
      {!empty && !focus && !typed && <AddSectionButton ctx={ctx} />}
    </ScrollView>
    {!bar && <SteadyFloat theme={theme} hint={hint?.text} waiting={0} apply={steady.apply} />}
    {bar && <View style={{ position: "absolute", left: 0, right: 0, bottom: 0, borderTopWidth: 1, borderTopColor: c.border, backgroundColor: c.surface0, paddingHorizontal: 16, paddingTop: 10, ...bottomInset(true) }}>
      <SteadyFloat theme={theme} hint={hint?.text} waiting={0} apply={steady.apply} />{bar}
    </View>}
    {rowMenu}
    {formDialog}
    {toasts}
  </View>;

  // The pane's width: the developer's saved share (every-divider-is-saved), else the default for this width.
  const paneW = sideWidth(split.fraction ?? prPaneFraction(width), width, PR_PANE_MIN_PX, PR_LIST_MIN_PX);
  const list = (narrowCounts: boolean) => listLoading
    ? listError ? <View style={{ flex: 1 }}>{header}{listError}</View> : <ListSkeleton theme={theme} header={header} column={false} wide={width - paneW - 2 * LIST_PAD >= WIDE_LIST} label={loadingLabel} />
    : v && !pageOffered(v) ? <View style={{ flex: 1 }}>{header}<NothingToList theme={theme} compact={compact} noun={inbox.noun} /></View>
    : <ListColumn ctx={ctx} header={header} bar={bar} empty={empty} counts={narrowCounts} sections={shownSections} focusLine={focusLine}
      add={narrowCounts && !focus && !typed} search={searchLine} noMatch={noMatch} hold={{ props: { ...steady.props, ...moveProps }, waiting: steady.waiting, apply: steady.apply, hint: hint?.text }} />;
  const fromLink = (key: string) => params.from === PR_FROM_LINK && params.item === key;
  const side = paneRow
    ? <PrPane ctx={ctx} row={paneRow} room={filesOver} width={paneW} copyPulse={copyPulse} onSwitch={k => { markSeen(k); setOpen(k); }} onClose={() => setOpen(null)}
      back={fromLink(paneRow.key) && canGoBack()} />
    : openTarget ? <LinkedPane ctx={ctx} target={openTarget} room={filesOver} copyPulse={copyPulse} logins={v?.logins ?? []} width={paneW} phone={false} onSwitch={k => { markSeen(k); setOpen(k); }} onClose={() => setOpen(null)} />
    : null;
  return <View ref={rootRef} style={{ flex: 1, backgroundColor: c.surface0 }} onLayout={onSize}>
    {side
      ? <DisplaySplit theme={theme} full={full} main={list(true)} side={side} field="prs_pane_fraction" state={split}
        defaultFraction={prPaneFraction} minSide={PR_PANE_MIN_PX} minMain={PR_LIST_MIN_PX} label={`Resize the ${inbox.noun.one} pane`} testID={SPLIT_ID} />
      : <View style={{ flex: 1, flexDirection: "row" }}>
        {!empty && <SectionsColumn ctx={ctx} focus={focus} onFocus={setFocus} />}
        {list(false)}
      </View>}
    {sheet}
    {rowMenu}
    {formDialog}
    {toasts}
  </View>;
}

const builtIn = (s: Section) => s.id !== "all" && !s.custom;

/** When the list last read GitHub, or why it can't; null while its first read is out (the header shows a skeleton bar). */
function metaLine(v: PrInboxView | undefined, now: number): string | null {
  if (!v) return null;
  if (v.waitUntil && v.waitUntil > now) return `GitHub limit low · updates again at ${dateText(new Date(v.waitUntil), [], { hour: "numeric", minute: "2-digit" })}`;
  // A GitLab host's error already names its host (server/pr-inbox.ts); GitHub's is said here.
  if (v.error) return /^GitLab\b/.test(v.error) ? v.error : `Couldn't read GitHub: ${v.error}`;
  // Invariant 819: no static loading words while the first read is out; the header draws a skeleton bar.
  return v.at ? `Updated ${ago(Math.max(0, now - v.at))} ago` : null;
}

type RowCtx = {
  /** The review session on Needs your review; null: nothing there it can go through. */ startReview: { count: number; open: () => void } | null;
  theme: Theme; compact: boolean; now: number; inbox: Inbox;
  /** Group by stack (invariant 1101): a stack's block in a section opens with its quiet line (`StackCaption`). */ grouped: boolean;
  /** The sections with the counts to show: held with the list while the pointer holds it (invariant 489). */ navSections: Inbox["sections"];
  selected: string[]; outcomes: Record<string, Outcome>; open: string | null;
  selecting: boolean; toggle: (key: string) => void; openRow: (key: string) => void; act: (action: BatchKind, keys: string[]) => void;
  /** Invariant 489: a row's own button runs through this, refused when its row just moved or another row took the press. */
  guard: (key: string, run: () => void) => void;
  /** Settings at a repository's Merge queue line (Set merge queue…, invariant 1234). */ setQueue?: () => void;
  /** Why a press was just refused, above the phone's dock: its PR page has no list to say it under. */ notice: ReactNode;
  savePref: (id: string, patch: SectionPref) => void; openLink: (url: string) => void; openWorkspace?: PrsDeps["openWorkspace"]; waitingFor?: (workspaceId: string, prKey?: string) => Waiting | null; waitingForPr?: (key: string) => boolean;
  /** The keyboard's row (desktop web). */ cursor?: string | null;
  /** ⇧click: select every row from where the range started to this one. */ extendTo?: (key: string) => void;
  /** Dispatch is on: Send to an agent opens its form. */ dispatchOn: boolean;
  /** The row whose menu is open (its ⋯ stays drawn). */ menuKey: string | null;
  /** Opens a row's menu (invariant 371): the ⋯, right-click, the menu key, a long-press. */
  openMenu: (key: string, anchor: MenuAnchor, returnTo: DomNode | null, keyboard?: boolean) => void;
  /** The PR whose pane shows the reviewer picker (Pick reviewers…). */ picking: string | null; setPicking: (key: string | null) => void;
  /** The review box (invariant 384): which PR's is open and its first verdict; null closes it. */
  reviewing: { key: string; event: ReviewEvent } | null; openReview: (key: string, event: ReviewEvent | null) => void;
  pickReviewers: FactsCtx["pickReviewers"];
  /** A failed outcome's Retry: the same action, and for Add reviewers the logins Pick reviewers… asked. */
  retry: (row: Row, action: Action) => void;
  /** The pane's Refresh: the page's own fresh read (pr_inbox fresh), and the open PR's pane read again. */
  refresh: () => void; refreshing: boolean;
  /** A read that brings this PR's row is out now, never another host's (the pane's "Checking merge status"). */ rowReading: (key: string) => boolean;
  /** Opens a section card's gear (invariant 375); the card whose gear is open keeps it drawn. */
  openGear: (id: string, anchor: MenuAnchor, returnTo: DomNode | null) => void; gearId: string | null;
  /** Add section's form, or null at the cap or where custom sections can't search (a GitLab-only page). */ addSection: (() => void) | null;
  /** A refused filter's Edit filter. */ editFilter: (customId: string) => void;
  /** The cards whose Show all is pressed, and its toggle (invariant 445). */ shownAll: ReadonlySet<string>; /** The rows each folded card shows (`previews`). */ shownRows: ReadonlyMap<string, number>; showAll: (id: string, on: boolean) => void;
};

/** A press with Shift held (react-native-web hands the DOM event over; native has none). */
const shiftPress = (e: unknown) => !!(e as { nativeEvent?: { shiftKey?: boolean } } | undefined)?.nativeEvent?.shiftKey;
/** The attributes the keyboard walk reads off a row: its id (focus) and its key and section (order, G). */
const rowKeys = (row: Row, section: string) => ({ nativeID: rowDomId(row.key), dataSet: { prKey: row.key, prSection: section } });
/** The keyboard's row: a bar on its left edge, so it reads with focus elsewhere and beside a selection's tint. */
function CursorMark({ ctx, row }: { ctx: RowCtx; row: Row }) {
  if (ctx.compact || ctx.cursor !== row.key) return null;
  return <View testID="follow-up-pr-cursor" pointerEvents="none" style={{ position: "absolute", left: 0, top: 6, bottom: 6, width: 3, borderRadius: 2, backgroundColor: ctx.theme.colors.accent }} />;
}

// ---------- header, sections column, count line ----------

/** The page's two-way switch: List or Stats (the host bar and the heading already name the page; say it once). */
function ViewSwitch({ theme, compact, view, onView, issues }: { theme: Theme; compact: boolean; view: PrsView; onView?: (v: PrsView) => void; issues: boolean }) {
  const tr = useText();
  const options: { value: PrsView; label: string }[] = [{ value: "list", label: tr("prs.views.list") }, { value: "stats", label: tr("prs.views.stats") }];
  if (issues) options.push({ value: "issues", label: tr("prs.views.issues") });
  return <Segmented theme={theme} compact={compact} value={view} onChange={v => onView?.(v)} options={options} />;
}

function PageHeader({ ctx, sidebar, group, view, meta, warn, repo, onRepo, deps, statsRepos, issueRepos, selecting, onSelecting, refreshing, onRefresh, onKeys, onSearch }: {
  /** The repositories Stats reads and the one it shows (its picker, invariant 428); null until Stats has read. */ statsRepos: { choices: RepoChoice[]; shown: string | null } | null;
  /** The Issues view's repositories and the one it shows (docs/prs.md#issues); null until it has read. */ issueRepos?: { choices: string[]; shown: string | null } | null;
  /** Opens the page's search ("/" from the keyboard). */ onSearch: () => void;
  /** The Display menu's choice; null on a phone. */ sidebar: SidebarChoice | null;
  /** Group by stack's switch: on the list from its first frame, so nothing moves when the read lands. */ group: { on: boolean; set: (on: boolean) => void } | null;
  ctx: RowCtx; view: PrsView; meta: string | null; warn: boolean; repo: string | null; onRepo: (r: string | null) => void; deps: PrsDeps;
  selecting: boolean; onSelecting: () => void; refreshing: boolean; onRefresh: () => void;
  /** The keys sheet's way in for the mouse (S from the keyboard), as on Home. */ onKeys?: () => void;
}) {
  const { theme, compact, inbox } = ctx; const c = theme.colors; const t = text(c, compact);
  const issuesOn = useFeatureOn("issues"); const tr = useText();
  const noun = inbox.noun.Many;
  const repos = inbox.repos;
  // A menu of All and each repository (invariant 421): a press opens it, only a pick filters.
  // Stats has no All: it reads one repository at a time, so its menu lists the repositories with stats (invariant 428).
  const picker = view === "issues"
    ? issueRepos && issueRepos.choices.length > 0 && <RepoMenu theme={theme} compact={compact} icon="BookMarked" value={issueRepos.shown} choices={issueRepos.choices.map(value => ({ value }))} onPick={r => { if (r) onRepo(r); }} />
    : view === "stats"
    ? statsRepos && statsRepos.choices.length > 0 && <RepoMenu theme={theme} compact={compact} icon="BookMarked" value={statsRepos.shown} choices={statsRepos.choices} onPick={r => { if (r) onRepo(r); }} />
    : repos.length > 1 && <RepoMenu theme={theme} compact={compact} value={repo} all="All repositories" choices={repos.map(value => ({ value }))} onPick={onRepo} />;
  // A GitHub limit or a failed read: "See GitHub use →" opens Follow-up activity's GitHub section (what spent it, since when).
  // On a phone the link takes its own line under the notice, so the notice and the repository menu keep their words.
  const useLink = warn && !!meta && !/^GitLab\b/.test(meta) && <ActivityLink theme={ctx.theme} touch={ctx.compact} title="See GitHub use →" section="github" testID="follow-up-prs-github-use" />;
  const metaText = <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1, minWidth: 0 }}>
    {meta === null
      ? <View style={{ height: t.meta.lineHeight, justifyContent: "center" }}><AfterDelay><Skeleton width={128} height={8} color={skeletonColor(c)} /></AfterDelay></View>
      : <Text numberOfLines={1} style={[t.meta, { flexShrink: 1 }, warn ? { color: warnInk(c) } : null]}>{meta}</Text>}
    {!compact && useLink}
  </View>;
  const sw = <ViewSwitch theme={theme} compact={compact} view={view} onView={deps.onView} issues={issuesOn} />;
  if (compact) return <View style={{ paddingHorizontal: 16, paddingTop: 10, paddingBottom: 6, gap: 8 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <View style={{ flex: 1, minWidth: 0 }}>{sw}</View>
      {view === "list" && inbox.rows.size > 0 && <Button theme={theme} compact kind="ghost" title={selecting ? "Done" : "Select"} onPress={onSelecting} />}
      {view === "list" && inbox.rows.size > 0 && <IconButton theme={theme} compact icon="Search" label="Search" onPress={onSearch} />}
      <IconButton theme={theme} compact icon="Settings" label={`${noun} settings`} onPress={() => deps.openSettings?.()} />
    </View>
    {/* Group by stack sits with the repository menu: the first row is full (List/Stats, Select, Search, Settings). */}
    {view === "list" ? (picker || group ? <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>{picker}{group && <GroupToggle theme={theme} compact on={group.on} onChange={group.set} />}{metaText}</View> : metaText) : picker || null}
    {view === "list" && useLink}
  </View>;
  return <View style={{ paddingHorizontal: 20, paddingTop: 16, paddingBottom: 10, gap: 8 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      {deps.leave && <LeavePrs theme={theme} to={deps.leave} />}
      <Text accessibilityRole="header" numberOfLines={1} style={[t.headline, { flex: 1, minWidth: 0 }]}>{view === "stats" ? `${noun} · Stats` : view === "issues" ? tr("issues.title") : noun}</Text>
      {view === "list" && inbox.rows.size > 0 && <IconButton theme={theme} icon="Search" label={`Search (${keyLabel("⌘F", isMac())} or /)`} onPress={onSearch} />}
      {view === "list" && onKeys && <IconButton theme={theme} icon="Keyboard" label="Keys (S)" onPress={onKeys} />}
      {view === "list" && <IconButton theme={theme} icon="RefreshCw" label={`Read ${inbox.noun.site} now`} spinning={refreshing} disabled={refreshing} onPress={onRefresh} />}
      {sidebar && <PrsDisplayMenu theme={theme} sidebar={sidebar} />}
      <IconButton theme={theme} icon="Settings" label={`${noun} settings`} onPress={() => deps.openSettings?.()} />
    </View>
    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", columnGap: 12, rowGap: 6 }}>
      {sw}
      {picker}
      {group && <GroupToggle theme={theme} compact={false} on={group.on} onChange={group.set} />}
      {view === "list" && metaText}
    </View>
  </View>;
}

/**
 * The sections column: each section's short name (`SECTION_NAV`, never cut: it wraps to a second line) and count.
 * A press shows only that section; a hidden section reads muted and a press brings it back.
 */
function SectionsColumn({ ctx, focus, onFocus }: { ctx: RowCtx; focus: string | null; onFocus: (id: string | null) => void }) {
  const { theme, inbox } = ctx; const c = theme.colors; const tr = useText();
  const item = (s: Section) => {
    const active = focus === s.id;
    const tally = sectionTally(s);
    const muted = tally === 0 || s.hidden;
    const press = () => s.hidden ? ctx.savePref(s.id, { hidden: false }) : onFocus(active ? null : s.id);
    return <Pressable key={s.id} accessibilityRole="button" aria-selected={active} accessibilityLabel={`${s.name}, ${tally === "refused" ? SECTION_WORDS.refused : tally === "reading" ? SECTION_WORDS.reading(s.custom?.filter ?? "") : tally}${s.hidden ? ", hidden. Show it" : ""}`} onPress={press}
      style={state => ({ ...focusRing(focused(state), c, true), flexDirection: "row", alignItems: "center", gap: 8, minHeight: 30, paddingVertical: 4, paddingHorizontal: 10, borderRadius: 6, backgroundColor: active ? c.surface2 : hovered(state) ? c.surface1 : "transparent" })}>
      <Text numberOfLines={2} style={{ flex: 1, minWidth: 0, color: muted ? c.foregroundMuted : c.foreground, fontSize: 13, lineHeight: 18, fontWeight: active ? "600" : "400" }}>{s.nav}</Text>
      {s.hidden ? <Icon name="EyeOff" size={12} color={c.foregroundMuted} />
        // A refused filter never reads as "0 match" (invariant 375); one not searched yet spins, never an empty count.
        : tally === "refused" ? <Icon name="CircleAlert" size={12} color={c.statusDanger} />
        : <Tally theme={theme} tally={tally} size={12} />}
    </Pressable>;
  };
  return <View accessibilityLabel="Sections" style={{ width: COLUMN_W, borderRightWidth: 1, borderRightColor: c.border, paddingHorizontal: 8, paddingTop: 20, gap: 1 }}>
    {ctx.navSections.filter(builtIn).map(item)}
    <View style={{ height: 1, backgroundColor: c.border, marginVertical: 8, marginHorizontal: 10 }} />
    {ctx.navSections.filter(s => !builtIn(s)).map(item)}
    {ctx.addSection && <Pressable accessibilityRole="button" accessibilityLabel="Add section" onPress={ctx.addSection}
      style={state => ({ ...focusRing(focused(state), c, true), flexDirection: "row", alignItems: "center", gap: 6, minHeight: 30, paddingVertical: 4, paddingHorizontal: 10, borderRadius: 6, backgroundColor: hovered(state) ? c.surface1 : "transparent" })}>
      <Icon name="Plus" size={13} color={c.foregroundMuted} /><Text style={{ color: c.foregroundMuted, fontSize: 13, lineHeight: 18 }}>Add section</Text>
    </Pressable>}
  </View>;
}

function FocusLine({ theme, compact, name, onClear }: { theme: Theme; compact: boolean; name: string; onClear: () => void }) {
  const c = theme.colors;
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: compact ? 16 : 20, paddingBottom: 8 }}>
    <Text style={{ color: c.foregroundMuted, fontSize: 12 }}>{`Showing ${name}`}</Text>
    <Button theme={theme} compact={compact} kind="ghost" title="Show all sections" onPress={onClear} />
  </View>;
}

function ListColumn({ ctx, header, bar, empty, counts, sections, focusLine, add, search, noMatch, hold }: { ctx: RowCtx; header: ReactNode; bar: ReactNode; empty: boolean; counts: boolean; sections: Section[]; focusLine: ReactNode;
  /** Invariant 489: the list's pointer handlers (hold, pointerdown), what the held layout keeps back, and a refused press's hint. */ hold: { props: object; waiting: number; apply: () => void; hint?: string };
  /** The search field under the header, and its "No PR matches" line (invariant 379). */ search: ReactNode; noMatch: ReactNode;
  /** Add section ends the cards (the sections column, which has it, isn't drawn: a PR is open). */ add: boolean }) {
  const { theme, inbox } = ctx; const c = theme.colors; const tr = useText();
  const [w, setW] = useState(0);
  const box = useFirstWidth(w, setW);
  const wide = w >= WIDE_LIST;
  const grid = pageGrid(sections, ctx, w - 2 * LIST_PAD);
  // One column header for the page (fu-406), held under the page header while the cards scroll, never one per card.
  const heads = wide && !empty && sections.some(s => !s.folded && s.count > 0);
  return <View ref={box} style={{ flex: 1, minWidth: 0 }} onLayout={(e: LayoutChangeEvent) => setW(e.nativeEvent.layout.width)}>
    {header}
    {search}
    {counts && !empty && <View accessibilityLabel="Sections" style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 4, rowGap: 2, paddingHorizontal: 20, paddingBottom: 8 }}>
      {countLine(ctx.navSections).map((x, i, all) => <Text key={x.id} accessibilityLabel={`${x.name}, ${x.text.split(" ").pop()}`} style={{ color: i === 0 ? c.foreground : c.foregroundMuted, fontSize: 12, lineHeight: 18, fontVariant: ["tabular-nums"] }}>{x.text}{i < all.length - 1 ? " ·" : ""}</Text>)}
    </View>}
    {focusLine}
    {bar && <View style={{ paddingHorizontal: 20, paddingBottom: 10 }}>{bar}</View>}
    <View style={{ flex: 1, minHeight: 0 }} {...hold.props}>
      <ScrollView style={[STABLE_GUTTER, { flex: 1 }]} contentContainerStyle={{ paddingHorizontal: LIST_PAD, paddingBottom: 48, gap: 12 }} stickyHeaderIndices={heads ? [0] : undefined}>
        {heads && <ColumnHeads theme={theme} grid={grid} />}
        {noMatch}
        {empty ? <EmptyPage theme={theme} compact={false} repos={inbox.repos} noun={inbox.noun} /> : sections.map(s => <SectionCard key={s.id} ctx={ctx} section={s} wide={wide} grid={grid} />)}
        {!empty && add && <AddSectionButton ctx={ctx} />}
      </ScrollView>
      <SteadyFloat theme={theme} hint={hold.hint} waiting={hold.waiting} apply={hold.apply} />
    </View>
  </View>;
}

/** Every row the list draws, in the page's order, with what its button does (invariant 489's press guard). */
function placedRows(sections: readonly Section[], shownAll: ReadonlySet<string>, shownRows: ReadonlyMap<string, number>): Placed[] {
  return sections.filter(s => !s.folded).flatMap(s => s.rows.slice(0, shownAll.has(s.id) ? PAGE.size : shownRows.get(s.id)).map(r => ({ key: r.key, section: s.id, action: r.primary?.label ?? null })));
}

/** A section edit drawn over the kept list; one that no longer fits it draws nothing (its save says why). */
const tryOp = (s: PrSections, op: SectionOp): PrSections => { try { return applySectionOp(s, op); } catch { return s; } };

/** How long a refused press's hint stays. */
const HINT_MS = 4000;

/**
 * Invariant 489's tray, docked under the list's scroll area (inside the hold, so pressing the pill never leaves it): a
 * refused press's hint, and what a read changed while the pointer held the list, as an elevated pill centred over the
 * list whose press (or the pointer leaving the list) draws the new order. Docked, never laid over the list: no row's
 * buttons or icons ever sit under it (an overlay at 1440 read as a cell of the row beneath), and it grows from the
 * bottom, so its showing never moves a row. Never at the top, where the title, the tabs and the column heads are.
 */
function SteadyFloat({ theme, hint, waiting, apply }: { theme: Theme; hint?: string; waiting: number; apply: () => void }) {
  const c = theme.colors; const tr = useText();
  if (!hint && waiting <= 0) return null;
  const words = waiting === 1 ? tr("prs.steady.oneUpdate") : tr("prs.steady.updates", { count: waiting });
  const lift = { shadowColor: "#000", shadowOpacity: isLight(c) ? 0.16 : 0.5, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 6 };
  return <View testID="follow-up-prs-steady-float" style={{ alignItems: "center", gap: 8, paddingTop: 8, paddingBottom: 12, paddingHorizontal: 12 }}>
    {!!hint && <View accessibilityRole="alert" testID="follow-up-prs-moved-hint" style={{ ...lift, flexDirection: "row", alignItems: "flex-start", gap: 8, maxWidth: 420, paddingVertical: 8, paddingHorizontal: 12, borderRadius: 8,
      borderWidth: 1, borderColor: c.statusWarning, backgroundColor: c.surface1 }}>
      <View style={{ marginTop: 2 }}><Icon name="TriangleAlert" size={14} color={c.statusWarning} /></View>
      <Text style={{ flexShrink: 1, color: c.foreground, fontSize: 13, lineHeight: 18 }}>{hint}</Text>
    </View>}
    {waiting > 0 && <Pressable accessibilityRole="button" accessibilityLabel={tr("prs.steady.showUpdates", { updates: words })} testID="follow-up-prs-updates" onPress={apply}
      style={state => ({ ...focusRing(focused(state), c, false), ...lift, flexDirection: "row", alignItems: "center", gap: 6, height: 30, paddingHorizontal: 14, borderRadius: 15,
        borderWidth: 1, borderColor: c.border, backgroundColor: hovered(state) ? c.surface2 : c.surface1 })}>
      <Icon name="ArrowUp" size={12} color={c.foregroundMuted} />
      <Text style={{ color: c.foreground, fontSize: 12, fontWeight: "500" }}>{words}</Text>
    </Pressable>}
  </View>;
}

function EmptyPage({ theme, compact, repos, noun }: { theme: Theme; compact: boolean; repos: string[]; noun: PageNoun }) {
  const c = theme.colors; const t = text(c, compact);
  return <View style={{ alignItems: compact ? "stretch" : "center", paddingTop: compact ? 32 : 96, paddingHorizontal: compact ? 16 : 0, gap: 10 }}>
    <View style={{ width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: withAlpha(c.statusSuccess, 0.14), alignSelf: compact ? "flex-start" : "center" }}>
      <Icon name="CheckCheck" size={20} color={c.statusSuccess} />
    </View>
    <Text style={[t.title, { textAlign: compact ? "left" : "center" }]}>{`No open ${noun.many} need you`}</Text>
    <Text style={[t.body, { color: c.foregroundMuted, maxWidth: 440, textAlign: compact ? "left" : "center" }]}>{`Nothing to review, merge or answer. ${noun.shorts} you open, review or are asked to review show here, sorted by what each one needs from you.`}</Text>
    {repos.length > 0 && <Text style={[t.meta, { textAlign: compact ? "left" : "center" }]}>{`Checked ${repos.slice(0, 2).join(" and ")}${repos.length > 2 ? ` and ${repos.length - 2} more` : ""}`}</Text>}
  </View>;
}

/** A direct route on a host with nothing the page lists (pageOffered): plain, naming only where it lists from. */
function NothingToList({ theme, compact, noun }: { theme: Theme; compact: boolean; noun: PageNoun }) {
  const c = theme.colors; const t = text(c, compact);
  return <View style={{ padding: compact ? 16 : 20, gap: 10, alignItems: "flex-start" }}>
    <Text style={t.title}>{`No ${noun.many} to show`}</Text>
    <Text style={[t.body, { color: c.foregroundMuted, maxWidth: 440 }]}>{`This page lists the ${noun.many} you're on from ${noun.site}. Sign in to ${noun.site} on this host (gh auth login) and they show here.`}</Text>
  </View>;
}

function OffPage({ theme, compact, noun, onSettings }: { theme: Theme; compact: boolean; noun: PageNoun; onSettings?: () => void }) {
  const c = theme.colors; const t = text(c, compact);
  return <View style={{ padding: compact ? 16 : 20, gap: 10, alignItems: "flex-start" }}>
    <Text style={t.title}>{`${noun.Many} is off`}</Text>
    <Text style={[t.body, { color: c.foregroundMuted, maxWidth: 440 }]}>{`Turn it on in Settings → Agents to see every open ${noun.short} you're on here. While it's off Follow-up reads nothing for it.`}</Text>
    {onSettings && <Button theme={theme} compact={compact} kind="secondary" icon="Settings" title="Open settings" onPress={onSettings} />}
  </View>;
}

// ---------- a section's card ----------

/** The page's one column template (every section card draws it, so each column sits at the same x down the page). */
/** `roomy`, `repo`: the list's width decides them (`wideLayout`); the title takes what the columns leave. */
type Grid = { cols: Column[]; widths: Partial<Record<Column | "repo", number>>; hoverAction: boolean; roomy: boolean; repo: boolean };
/** The list's side padding, around the cards (px). */
const LIST_PAD = 20;
/** What stands over the cards: the page's header, its search and the column heads (px, about). */
const LIST_TOP = 150;
function pageGrid(sections: readonly Section[], ctx: RowCtx, listWidth: number): Grid {
  const rows = sections.filter(s => !s.hidden && !s.folded).flatMap(s => s.rows);
  // The action column is drawn while some visible row shows its action at rest, and always on a roomy list; otherwise the
  // hover action floats over the row's right end, and the title and its meta line take that width.
  const layout = wideLayout(listWidth, ctx.inbox.repos.length > 1);
  const hoverAction = !layout.roomy && !rows.some(r => !!ctx.outcomes[r.key] || r.restful && !!r.primary);
  const cols = layout.roomy ? [...COLUMNS] : pageColumns(sections).filter(k => k !== "action" || !hoverAction);
  const widths: Grid["widths"] = { ...COL, action: actionWidth(rows, ctx), changes: changesWidth(rows.map(r => r.pr)), reviewers: Math.max(...rows.map(r => facesWidth(r.pr.reviewers.length)), COL.reviewers!) };
  if (layout.roomy) {
    // From the width alone, never from the rows in view: a filter or a refresh moves no column (`shareRoom`). Only a
    // count or a button longer than its column widens it.
    const base = { repo: layout.repo ? REPO_W : 0, reviewers: 92, status: COL.status!, changes: 84, updated: COL.updated!, action: 132 };
    const all = Object.values(base).filter(Boolean);
    const share = shareRoom(listWidth - 2 - ROW_PAD_L - ROW_PAD_R - LEAD_W - DOTS_W - all.reduce((n, w) => n + w + CELL_GAP, 2 * CELL_GAP), all.length - 2);
    Object.assign(widths, { repo: base.repo + share.each, reviewers: base.reviewers + share.reviewers, status: base.status + share.each, updated: base.updated + share.each,
      changes: Math.max(widths.changes!, base.changes + share.each), action: Math.max(widths.action!, base.action + share.action) });
  }
  return { cols, widths, hoverAction, ...layout };
}

/** A section's count beside its name: the number, or a spinner while its search hasn't run yet (never an empty count). */
function Tally({ theme, tally, size }: { theme: Theme; tally: ReturnType<typeof sectionTally>; size: number }) {
  const c = theme.colors;
  if (tally === "refused") return null;
  if (tally === "reading") return <Icon name="LoaderCircle" size={size} color={c.foregroundMuted} />;
  return <Text style={{ color: c.foregroundMuted, fontSize: size, fontVariant: ["tabular-nums"] }}>{tally}</Text>;
}
const tallyWords = (s: Section) => { const t = sectionTally(s); return t === "refused" ? SECTION_WORDS.refused : t === "reading" ? SECTION_WORDS.reading(s.custom?.filter ?? "") : String(t); };

/** The row a card keeps on its page (invariant 445): the open PR's, else the keyboard's; -1 when neither is on it. */
const followed = (ctx: RowCtx, section: Section) => { const k = ctx.open ?? ctx.cursor; return k ? section.rows.findIndex(r => r.key === k) : -1; };

function SectionCard({ ctx, section, wide, grid }: { ctx: RowCtx; section: Section; wide: boolean; grid: Grid }) {
  const { theme } = ctx; const c = theme.colors;
  const rails = useMemo(() => railLinks(section.rows), [section.rows]);
  const all = ctx.shownAll.has(section.id); const setAll = (on: boolean) => ctx.showAll(section.id, on);
  const folded = section.folded;
  const muted = section.id === "merging";
  return <View accessibilityLabel={section.name} style={{ borderWidth: 1, borderColor: c.border, borderRadius: 8, backgroundColor: c.surface0, overflow: "hidden" }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 12, paddingRight: 6, minHeight: 38, backgroundColor: withAlpha(c.foregroundMuted, isLight(c) ? 0.04 : 0.06), borderBottomWidth: folded ? 0 : 1, borderBottomColor: c.border }}>
      <Pressable accessibilityRole="button" aria-expanded={!folded} accessibilityLabel={`${section.name}, ${tallyWords(section)}`} onPress={() => ctx.savePref(section.id, { folded: !folded })} style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6, minHeight: 32 }}>
        <Icon name={folded ? "ChevronRight" : "ChevronDown"} size={13} color={c.foregroundMuted} />
        <Text accessibilityRole="header" style={{ color: muted ? c.foregroundMuted : c.foreground, fontSize: 13, lineHeight: 18, fontWeight: "600" }}>{section.name}</Text>
        <Tally theme={theme} tally={sectionTally(section)} size={12} />
        {section.custom && <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 12, fontFamily: MONO, marginLeft: 4 }}>{section.custom.filter}</Text>}
      </Pressable>
      {!folded && <SortLabel ctx={ctx} section={section} />}
      {section.id === "review" && <StartReview ctx={ctx} />}
      {section.id === "noreviewers" && <AskAll ctx={ctx} section={section} />}
      <GearButton ctx={ctx} section={section} />
    </View>
    {!folded && section.custom && !section.count && <CustomState ctx={ctx} section={section} />}
    {!folded && section.count > 0 && <>
      <PagedRows items={section.rows} open={all} onToggle={() => setAll(!all)} preview={ctx.shownRows.get(section.id)} resetKey={section.id} follow={followed(ctx, section)} theme={theme} compact={false} icon="GitPullRequest" noun={ctx.inbox.noun.many}
        row={(r, i) => <StackedRow key={r.key} ctx={ctx} row={r} first={i === 0} section={section} rail={rails.get(r.key)} left={wide ? ROW_PAD_L + LEAD_W + CELL_GAP : 36}
          draw={(first, rail) => wide ? <WideRow ctx={ctx} row={r} first={first} grid={grid} section={section.id} rail={rail} /> : <NarrowRow ctx={ctx} row={r} first={first} section={section.id} rail={rail} />} />} />
    </>}
  </View>;
}

function StartReview({ ctx }: { ctx: RowCtx }) {
  const tr = useText();
  return ctx.startReview && <SmallButton theme={ctx.theme} compact={ctx.compact} kind="primary" title={tr("prs.session.start", { count: ctx.startReview.count })} onPress={ctx.startReview.open} />;
}
/**
 * No reviewers yet's own button (invariant 395): asks every row on the card that names someone, each its own people,
 * in one click through follow.pr-batch (one Undo toast for all). Shown from two such rows; one row has its own button.
 */
function AskAll({ ctx, section }: { ctx: RowCtx; section: Section }) {
  // A row whose last run was an Undo (Review request taken back) can be asked again; any other outcome keeps it out.
  const keys = sectionAsks(section).filter(k => { const o = ctx.outcomes[k]; return !o || o.phase === "done" && isUndoAction(o.action); });
  if (keys.length < 2) return null;
  return <SmallButton theme={ctx.theme} compact={ctx.compact} title={ctx.compact ? `Add all ${keys.length}` : `Add reviewers to all ${keys.length}`} icon={ctx.compact ? undefined : "UserPlus"} onPress={() => ctx.act("add_reviewers", keys)} />;
}

// Wide columns (px). The title takes the free width; a column no visible section fills is left out (pageColumns).
// updated: fits "waiting 59m". action: the cap fits "Add 3 to merge queue" (invariant 829); actionWidth sizes the column to its widest label under it.
const COL: Partial<Record<Column, number>> = { reviewers: 72, status: 60, changes: 72, updated: 72, action: 180 };
/** The Repository column, on a roomy list (`wideLayout`). */
const REPO_W = 150;
const firstName = (r: InboxPr["reviewers"][number], row: Row) => reviewerName(r, row.me ?? []).split(" ")[0]!;
/** A wide row's side padding (its column heads match). */
const ROW_PAD_L = 12; const ROW_PAD_R = 6;
/** The gap between the wide row's cells (and its column heads, which must match). */
const CELL_GAP = 8;
const LEAD_W = 46;
/**
 * The action column as wide as its widest button (a label's glyphs at 12px semibold, its icon and padding), so a short
 * "Merge" leaves the rest to the title instead of a fixed width.
 */
function actionWidth(rows: readonly Row[], ctx: RowCtx): number {
  const labels = rows.map(r => { const o = ctx.outcomes[r.key]; return o ? outcomeButton(o).label : r.primary?.label ?? ""; });
  const longest = Math.max(0, ...labels.map(l => l.length));
  return Math.min(COL.action!, Math.max(64, 4 + 20 + 18 + Math.ceil(longest * 6.8)));
}
const HEADS: Partial<Record<Column, { label: string; align: "left" | "right" | "center" }>> = {
  reviewers: { label: "Reviewers", align: "left" },
  status: { label: "Status", align: "center" }, changes: { label: "Changes", align: "right" }, updated: { label: "Updated", align: "right" }, action: { label: "", align: "right" },
};

/**
 * The page's one column header (fu-406): drawn once above the cards and held under the page header while they scroll,
 * on the page's background, its cells at the rows' x (the cards' 1 px border included).
 */
function ColumnHeads({ theme, grid }: { theme: Theme; grid: Grid }) {
  const c = theme.colors;
  const { cols, widths } = grid;
  const style = { color: c.foregroundMuted, fontSize: 10, lineHeight: 14, fontWeight: "600" as const, letterSpacing: 0.5, textTransform: "uppercase" as const };
  return <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ flexDirection: "row", alignItems: "center", gap: CELL_GAP, paddingLeft: ROW_PAD_L + 1, paddingRight: ROW_PAD_R + 1, height: 28, marginBottom: -4, backgroundColor: c.surface0, borderBottomWidth: 1, borderBottomColor: c.border }}>
    <View style={{ width: LEAD_W }} />
    <Text style={[style, { flex: 1, minWidth: 0 }]}>Title</Text>
    {grid.repo && <Text style={[style, { width: widths.repo }]}>Repository</Text>}
    {cols.filter(k => widths[k]).map(k => <Text key={k} style={[style, { width: widths[k], textAlign: HEADS[k]!.align }]}>{HEADS[k]!.label}</Text>)}
    <View style={{ width: DOTS_W }} />
  </View>;
}

function Lead({ ctx, row, size }: { ctx: RowCtx; row: Row; size: number }) {
  const { theme, selected, selecting, toggle } = ctx; const c = theme.colors;
  const on = selected.includes(row.key);
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
    {selecting || on
      ? <Pressable {...hoverTitle(`Select ${refOf(row.pr.repo, row.pr.number)}`)} accessibilityRole="checkbox" aria-checked={on} accessibilityState={{ checked: on }} accessibilityLabel={`Select ${refOf(row.pr.repo, row.pr.number)}`} onPress={e => shiftPress(e) && ctx.extendTo ? ctx.extendTo(row.key) : ctx.guard(row.key, () => toggle(row.key))} hitSlop={8}
        style={{ width: 16, height: 16, borderRadius: 4, borderWidth: 1.5, borderColor: on ? c.accent : withAlpha(c.foregroundMuted, 0.7), backgroundColor: on ? c.accent : "transparent", alignItems: "center", justifyContent: "center" }}>
        {on && <Icon name="Check" size={11} color={c.accentForeground} />}
      </Pressable>
      : <View style={{ width: 16, alignItems: "center" }}>{row.unread && <View accessibilityLabel="Unread" style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.foreground }} />}</View>}
    <Disc theme={theme} name={row.pr.author.name} login={row.pr.author.login} repo={row.pr.repo} size={size} />
  </View>;
}


/**
 * One status glyph (a-status-icon-says-what-it-is): its tip (`statusTip`: the icon's name, its state and the PR's counts)
 * is its hover label (hoverTitle, invariant 1009: drawn by Follow-up, never a native title), its accessibility label
 * and, on touch, a tap's toast; before, the hover said nothing.
 */
function GlyphIcon({ theme, g, p, me, touch = false, size = 14 }: { theme: Theme; g: Glyph; p: InboxPr; me?: readonly string[]; touch?: boolean; size?: number }) {
  const c = theme.colors; const t = useText();
  const tip = statusTip(g, p, me ?? [], t);
  const node = useMemo(() => hoverTitle(tip).ref as never as Ref<View>, [tip]);
  // A slot the forge didn't fill holds its place in the column and draws nothing, like any unknown on the page.
  if (g.unknown) return <View style={{ width: 20 }} />;
  const icon = <Icon name={GLYPH_ICON[g.kind]} size={size} color={g.kind === "none" ? withAlpha(c.foregroundMuted, 0.5) : toneInk(c, g.tone)} />;
  if (touch) return <Pressable accessibilityRole="button" accessibilityLabel={tip} hitSlop={8} onPress={() => pushToast("info", tip)} style={{ width: 20, alignItems: "center" }}>{icon}</Pressable>;
  return <View ref={node} accessible accessibilityLabel={tip} style={{ width: 20, alignItems: "center" }}>{icon}</View>;
}

const PRIMARY_ICON: Partial<Record<Action, string>> = { merge: "GitMerge", approve: "Check", add_reviewers: "UserPlus", open: "ExternalLink", set_queue: "Settings", dequeue: "ListX", send_fix: "Send", retarget: "GitBranch" };

/** Runs a row's primary: Open opens the PR on its forge, every other one goes through follow.pr-batch. */
function runPrimary(ctx: RowCtx, row: Row, action: Action) {
  if (action === "open") { ctx.openLink(row.pr.url); return; }
  if (action === "set_queue") { ctx.setQueue?.(); return; }
  // Written comments are sent with the review, never dropped by a plain Approve (invariant 385).
  if (action === "approve" && row.reviewing) { ctx.openReview(row.key, startEvent({ mine: row.mine, review: row.section === "review" })); return; }
  // Nobody to suggest (invariant 395): the button reads Pick reviewers… and opens the picker in this PR's pane.
  if (action === "add_reviewers" && !row.preset) { ctx.setPicking(row.key); ctx.openRow(row.key); return; }
  if (action === "auto_merge" && row.pr.autoMerge) { ctx.act("auto_merge_off", [row.key]); return; }
  ctx.act(action, [row.key]);
}

/** The row's action cell: the section's primary, or what the click is doing or did. */
export function ActionCell({ ctx, row, show }: { ctx: RowCtx; row: Row; show: boolean }) {
  const { theme, compact, outcomes } = ctx; const c = theme.colors; const tr = useText();
  const o = outcomes[row.key];
  if (o) {
    // The row's word says what it's doing or did (outcomeWord); the cell never says it again (outcomeButton).
    const w = outcomeWord(o); const b = outcomeButton(o);
    if (b.spinning) return <SmallButton theme={theme} compact={compact} title={b.label} spinning disabled onPress={() => undefined} />;
    // An unconfirmed write may have gone through: never a blind Retry, a look at the PR instead.
    if (o.phase === "failed" && o.unconfirmed) return <SmallButton theme={theme} compact={compact} title={tr("prs.steady.check")} icon="ExternalLink" onPress={() => ctx.openLink(row.pr.url)} />;
    if (o.phase === "failed") return <SmallButton theme={theme} compact={compact} title="Retry" icon="RotateCcw" onPress={() => ctx.guard(row.key, () => ctx.retry(row, o.action))} />;
    return <View accessibilityLabel={w.text} style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", minHeight: compact ? 44 : 28 }}>
      <Icon name={o.action === "merge" ? (o.queued ? "ListChecks" : "GitMerge") : "Check"} size={14} color={toneInk(c, w.tone)} />
    </View>;
  }
  if (!row.primary || !show) return null;
  const primary = row.primary;
  // Send fix messages the developer's own agent (invariant 397) and Add reviewers follows who may request reviews
  // (Triage and up, invariant 395): neither needs merge rights.
  if (primary.action !== "open" && primary.action !== "approve" && primary.action !== "send_fix" && primary.action !== "add_reviewers" && !row.pr.canMerge && primary.action !== "ready") return null;
  return <SmallButton theme={theme} compact={compact} title={primary.label} kind="secondary"
    icon={compact ? undefined : row.reviewing && primary.action === "approve" ? "Send" : primary.action === "merge" && row.pr.queue && row.pr.queue.kind !== "none" ? "ListPlus" : PRIMARY_ICON[primary.action]} onPress={() => ctx.guard(row.key, () => runPrimary(ctx, row, primary.action))} />;
}



/** Whether the row's action cell draws a button at rest: a phone puts that button under the text (`NarrowRow`). */
function buttonAtRest(ctx: RowCtx, row: Row): boolean {
  const o = ctx.outcomes[row.key];
  // A phone has no hover, so a merge that isn't at rest elsewhere (a PR its queue would take while it waits) is here.
  return o ? o.phase !== "done" : !!row.primary && (row.restful || row.primary.action === "merge");
}
/**
 * The row's word. A PR in a queue with a page of its own (invariant 1234): the queue's line, a link to that page.
 */
function WordText({ ctx, row, word, style }: { ctx: RowCtx; row: Row; word: Row["word"]; style: TextStyle }) {
  const url = word.url;
  if (!url) return <Text numberOfLines={1} style={style}>{word.text}</Text>;
  return <Text numberOfLines={1} accessibilityRole="link" accessibilityLabel={`${word.text}: open the merge queue`} onPress={e => { e?.stopPropagation?.(); ctx.openLink(url); }}
    style={{ ...style, textDecorationLine: "underline" }}>{word.text}</Text>;
}

/** The row's word: its outcome while an action runs or after it, else the section's word. */
function rowWord(ctx: RowCtx, row: Row): Row["word"] {
  const o = ctx.outcomes[row.key];
  return o && o.phase !== "failed" ? outcomeWord(o) : row.word;
}

/** A failed action's reason, on a full line of its own under the row's line 2 (never clipped at the line's end). */
export function FailLine({ ctx, row }: { ctx: RowCtx; row: Row }) {
  const c = ctx.theme.colors; const tr = useText(); const o = ctx.outcomes[row.key]!;
  const verb = ({ merge: "Merge", approve: "Approve", auto_merge: "Auto-merge", add_reviewers: "Add reviewers", ready: "Ready for review", open: "Open", dequeue: tr("prs.queue.remove"), fast_track: tr("prs.queue.fastTrack") } as Partial<Record<Action, string>>)[o.action] ?? outcomeButton({ action: o.action, phase: "running" }).label;
  return <View accessibilityRole="alert" style={{ flexDirection: "row", alignItems: "flex-start", gap: 5 }}>
    <View style={{ marginTop: 2 }}><Icon name={o.unconfirmed ? "CircleHelp" : "CircleX"} size={12} color={o.unconfirmed ? c.statusWarning : c.statusDanger} /></View>
    {/* Unconfirmed: drawn whole, never cut (its advice ends the line, invariant 489). */}
    <Text numberOfLines={o.unconfirmed ? undefined : 2} style={{ flex: 1, color: o.unconfirmed ? warnInk(c) : c.statusDanger, fontSize: ctx.compact ? 13 : 12, lineHeight: ctx.compact ? 18 : 16 }}>{o.unconfirmed
      ? tr("prs.steady.notConfirmed", { verb, reason: unconfirmedReason(outcomeWord(o).text, tr("prs.steady.checkAdvice", { noun: changeNoun([repoOfKey(row.key)]).short })) })
      : `${verb} failed: ${outcomeWord(o).text}`}</Text>
  </View>;
}

/**
 * The wide meta line's separator. Its room is margin, never spaces: a space at either end of a flex item's text
 * collapses on the web ("Approved· Kai Doe").
 */
function MetaDot({ theme }: { theme: Theme }) {
  return <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 16, marginHorizontal: 4 }}>·</Text>;
}

/** One part of the wide row's meta line, after a " · " when something comes before it; it never shrinks. */
function MetaPart({ theme, lead, label, children }: { theme: Theme; lead: boolean; label?: string; children: ReactNode }) {
  const c = theme.colors;
  return <View accessibilityLabel={label} style={{ flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 0 }}>
    {lead && <MetaDot theme={theme} />}{children}
  </View>;
}

/**
 * A row's menu (invariant 371): right-click, the menu key or Shift+F10 on the row, a long-press on touch, and the ⋯
 * beside its action, drawn while the pointer or focus is on the row (or its menu is open), like the hover action.
 */
function usePrRowMenu(ctx: RowCtx, row: Row) {
  const open = useMemo(() => (_s: Workstream, anchor: MenuAnchor, node: DomNode | null, keyboard?: boolean) => ctx.openMenu(row.key, anchor, node, keyboard), [ctx.openMenu, row.key]); // eslint-disable-line react-hooks/exhaustive-deps
  return useRowMenuTrigger({ key: row.key, title: row.pr.title } as unknown as Workstream, open, ctx.compact);
}
/** The menu width the ⋯ slot holds on a desktop row, shown or not, so nothing moves when it appears. */
const DOTS_W = 28;
function MoreButton({ ctx, row, shown, always = false }: { ctx: RowCtx; row: Row; shown: boolean;
  /** The pane's head: always drawn, on a phone too, where no row is beside it (pr-page-offers-what-the-panels-offer). */ always?: boolean }) {
  const ref = useRef<View>(null);
  const on = always || shown || ctx.menuKey === row.key;
  if (ctx.compact && !always) return null;
  const at = (): MenuAnchor => { const b = (ref.current as unknown as DomNode | null)?.getBoundingClientRect?.() as { right?: number; left: number; bottom: number } | undefined; return b ? { x: (b.right ?? b.left) - 220, y: b.bottom + 4 } : null; };
  return <View ref={ref} collapsable={false} style={{ width: DOTS_W, alignItems: "center", opacity: on ? 1 : 0 }} pointerEvents={on ? "auto" : "none"}>
    <IconButton theme={ctx.theme} compact={ctx.compact} icon="Ellipsis" label={`More for ${refOf(row.pr.repo, row.pr.number)}`} onPress={() => ctx.guard(row.key, () => ctx.openMenu(row.key, at(), ref.current as unknown as DomNode | null))} />
  </View>;
}

/** Where a stacked row's other PRs sit outside the section it is drawn in (invariant 1101), for its place's tip. */
function elsewhereOf(ctx: RowCtx, row: Row, section: string) {
  return row.stack ? stackElsewhere(ctx.inbox.sections, section, row.stack.id) : [];
}

/**
 * A row as its section draws it; grouped by stack (invariant 1101), the first row of a stack's block opens with the
 * stack's quiet line (`StackCaption`), the rail running from it down through the block.
 */
function StackedRow({ ctx, row, first, section, rail, left, draw }: { ctx: RowCtx; row: Row; first: boolean; section: Section; rail?: { up: boolean; down: boolean }; left: number;
  draw: (first: boolean, rail?: { up: boolean; down: boolean }) => ReactNode }) {
  const opens = ctx.grouped && !!row.stack && !!rail && !rail.up && rail.down;
  if (!opens) return <>{draw(first, rail)}</>;
  const stack = ctx.inbox.stacks.get(row.key)?.prs ?? [row.pr];
  return <>
    <StackCaption theme={ctx.theme} compact={ctx.compact} stack={stack} elsewhere={stackElsewhere(ctx.inbox.sections, section.id, row.stack!.id)} left={left} first={first} />
    {draw(true, { up: true, down: true })}
  </>;
}

/** A section's sort, always shown in its header (invariant 1101): a press opens the section's settings, where it changes. */
function SortLabel({ ctx, section }: { ctx: RowCtx; section: Section }) {
  const { theme } = ctx; const c = theme.colors; const tr = useText();
  const ref = useRef<View>(null);
  const tip = tr("prs.stack.sortedBy", { sort: sortName(section.sort, section.id) });
  const at = (): MenuAnchor => { const b = (ref.current as unknown as DomNode | null)?.getBoundingClientRect?.() as { right?: number; left: number; bottom: number } | undefined; return b ? { x: (b.right ?? b.left) - 220, y: b.bottom + 4 } : null; };
  return <View ref={ref} collapsable={false}>
    <Pressable {...hoverTitle(tip)} accessibilityRole="button" accessibilityLabel={tip} onPress={() => ctx.openGear(section.id, at(), ref.current as unknown as DomNode | null)}
      style={state => ({ ...focusRing(focused(state), c), flexDirection: "row", alignItems: "center", gap: 4, minHeight: ctx.compact ? 44 : 26, paddingHorizontal: 6, borderRadius: 6, backgroundColor: hovered(state) ? c.surface1 : "transparent" })}>
      <Icon name="ArrowDownWideNarrow" size={12} color={c.foregroundMuted} />
      <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: 12 }}>{sortName(section.sort, section.id)}</Text>
    </Pressable>
  </View>;
}

/** What the merge queue says to do about a PR it can't land (invariant 1235), whole: a row is where it's acted on. */
function NextLine({ theme, compact, text }: { theme: Theme; compact: boolean; text: string }) {
  return <Text numberOfLines={3} style={{ color: theme.colors.foreground, fontSize: compact ? 13 : 12, lineHeight: compact ? 18 : 16 }}>{text}</Text>;
}

/** Why an agent stopped a merge, in its own words: up to three lines, so it can be read whole on a phone too. */
function WhyLine({ theme, compact, children }: { theme: Theme; compact: boolean; children: string }) {
  const c = theme.colors;
  return <RichText selectable={copyable} numberOfLines={3} tooltip={children} linkColor={c.foreground} style={{ color: c.foreground, fontSize: compact ? 13 : 12, lineHeight: compact ? 18 : 16 }}>{children}</RichText>;
}

function WideRow({ ctx, row, first, grid, section, rail, }: { ctx: RowCtx; row: Row; first: boolean; grid: Grid; section: string;
  /** Its place on its stack's rail (shared/pr-stacks.ts `railLinks`), when it is in a stack. */ rail?: { up: boolean; down: boolean } }) {
  const { cols, widths, hoverAction } = grid;
  // Invariant 287: the checkbox and the hover-only action are drawn while the pointer is anywhere in the row, its own
  // controls included (a nested Pressable would end the row's own hover).
  const hw = useHoverWithin();
  const { theme, now, inbox, selected, open } = ctx; const c = theme.colors;
  const p = row.pr; const on = selected.includes(row.key);
  const word = rowWord(ctx, row);
  const o = ctx.outcomes[row.key];
  const failed = o?.phase === "failed";
  const merged = p.state === "MERGED" || o?.action === "merge" && o.phase === "done";
  const draft = isOpenDraft(p);
  const asked = peopleFirst(p.reviewers), named = grid.roomy ? namedReviewers(asked.map(r => firstName(r, row)), widths.reviewers!) : 0;
  const revs = asked.slice(0, named || 3);
  // The hover action floats over the row's end: the cells under it (Changes, Updated) step aside while it shows, so
  // nothing reads half covered. Their words stay in the row's label and the pane.
  const floating = hoverAction && hw.shown && !!row.primary;
  const trigger = usePrRowMenu(ctx, row);
  const cell = (k: Column, state: unknown): ReactNode => {
    switch (k) {
      // A roomy list names each reviewer beside their face ("You" for the developer), every name whole; when they don't
      // all fit the row draws the faces alone, never a name cut to a letter.
      case "reviewers": return <View key={k} style={{ width: widths.reviewers, flexDirection: "row", alignItems: "center", gap: named ? 8 : 3, overflow: "hidden" }}>
        {revs.map(r => named
          ? <View key={r.login} style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1, minWidth: 0 }}>
            <Disc theme={theme} name={r.name ?? r.login} login={r.login} repo={p.repo} size={20} mark={r.state} team={r.team} />
            <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, color: c.foreground, fontSize: 12 }}>{firstName(r, row)}</Text>
          </View>
          : <Disc key={r.login} theme={theme} name={r.name ?? r.login} login={r.login} repo={p.repo} size={20} mark={r.state} team={r.team} />)}
        {p.reviewers.length > revs.length && <Text style={{ color: c.foregroundMuted, fontSize: 11 }}>{`+${p.reviewers.length - revs.length}`}</Text>}
      </View>;
      case "status": return <View key={k} style={{ width: widths.status, flexDirection: "row", justifyContent: "center", gap: 3 }}>
        {statusGlyphs(p, row.me).map(g => <GlyphIcon key={g.what} theme={theme} g={g} p={p} me={row.me} />)}
      </View>;
      case "changes": return <Text key={k} numberOfLines={1} style={{ width: widths.changes, textAlign: "right", fontSize: 12, fontVariant: ["tabular-nums"], opacity: floating ? 0 : 1 }}>
        {p.additions + p.deletions > 0 && <><Text style={{ color: c.statusSuccess }}>{`+${p.additions}`}</Text><Text style={{ color: c.foregroundMuted }}>{" "}</Text><Text style={{ color: c.statusDanger }}>{`−${p.deletions}`}</Text></>}
      </Text>;
      case "updated": return <Text key={k} {...hoverTitle(waitWords(p, now, section))} style={{ width: widths.updated, textAlign: "right", color: c.foregroundMuted, fontSize: 12, fontVariant: ["tabular-nums"], opacity: floating ? 0 : 1 }}>{age(p, now, section)}</Text>;
      case "action": return <View key={k} style={{ width: widths.action, paddingLeft: 4, alignItems: "flex-end" }}><ActionCell ctx={ctx} row={row} show={row.restful || hw.shown} /></View>;
      default: return null;
    }
  };
  return <View ref={trigger.ref} collapsable={false} {...hw.props}><Pressable {...rowKeys(row, section)} accessibilityRole="button" accessibilityLabel={rowLabel(row, now)} aria-selected={open === row.key} onPress={e => shiftPress(e) && ctx.extendTo ? ctx.extendTo(row.key) : ctx.openRow(row.key)}
    onLongPress={trigger.onLongPress} delayLongPress={trigger.onLongPress ? 450 : undefined}
    style={state => ({ ...focusRing(focused(state), c, true), flexDirection: "row", alignItems: "center", gap: CELL_GAP, paddingLeft: ROW_PAD_L, paddingRight: ROW_PAD_R, minHeight: 48, paddingVertical: 6,
      borderTopWidth: first ? 0 : 1, borderTopColor: c.border, backgroundColor: on ? withAlpha(c.accent, isLight(c) ? 0.07 : 0.12) : open === row.key ? c.surface2 : hw.shown ? c.surface1 : "transparent" })}>
    {state => <>
      {rail && <RailMark theme={theme} up={rail.up} down={rail.down} />}
      <CursorMark ctx={ctx} row={row} />
      <View style={{ width: LEAD_W }}><Lead ctx={{ ...ctx, selecting: ctx.selecting || hw.shown }} row={row} size={22} /></View>
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <Text numberOfLines={1} style={{ color: merged ? c.foregroundMuted : c.foreground, fontSize: 13, lineHeight: 18, fontWeight: row.unread ? "600" : "500" }}>{p.title}</Text>
        <View style={{ flexDirection: "row", alignItems: "center", minWidth: 0, minHeight: 16 }}>
          {/* Invariant 819: an action in flight turns beside its word, never a static "Approving…". */}
          {draft && <DraftMark muted={c.foregroundMuted} lineHeight={16} />}
          {!!word.text && <MetaPart theme={theme} lead={draft}>{o?.phase === "running" && <View style={{ marginRight: 4 }}><Spinner color={toneInk(c, word.tone)} size={11} /></View>}<WordText ctx={ctx} row={row} word={word} style={{ flexShrink: word.url ? 1 : 0, color: toneInk(c, word.tone), fontSize: 12, lineHeight: 16, fontWeight: o && !failed ? "600" : "400" }} /></MetaPart>}
          {row.stack && <MetaPart theme={theme} lead={draft || !!word.text}><StackPlace theme={theme} row={row} stack={inbox.stacks.get(row.key)?.prs} elsewhere={elsewhereOf(ctx, row, section)} /></MetaPart>}
          {p.threads.total > 0 && <MetaPart theme={theme} lead={draft || !!word.text || !!row.stack} ><Threads c={c} p={p} /></MetaPart>}
          {(draft || !!word.text || !!row.stack || p.threads.total > 0) && <MetaDot theme={theme} />}
          <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 12, lineHeight: 16 }}>{rowSubLine(row, inbox.oneRepo || grid.repo, inbox.matchedBy?.get(row.key))}</Text>
        </View>
        {!!row.next && <NextLine theme={theme} compact={false} text={row.next} />}
        {!!o?.why && <WhyLine theme={theme} compact={false}>{o.why}</WhyLine>}
        {failed && <FailLine ctx={ctx} row={row} />}
      </View>
      {grid.repo && <Text numberOfLines={1} style={{ width: grid.widths.repo, color: c.foregroundMuted, fontSize: 12 }}>{p.repo}</Text>}
      {cols.map(k => cell(k, state))}
      <MoreButton ctx={ctx} row={row} shown={hw.shown} />
      {floating && <View style={{ position: "absolute", right: DOTS_W + ROW_PAD_R + CELL_GAP, top: 0, bottom: 0, justifyContent: "center", paddingLeft: 16, paddingRight: 4,
        backgroundColor: on ? c.surface1 : open === row.key ? c.surface2 : c.surface1 }}><ActionCell ctx={ctx} row={row} show /></View>}
    </>}
  </Pressable></View>;
}

/**
 * The narrow row's meta line: #N and the word, then the columns folded in, glyphs in their tones, changes last. Each
 * part is whole: one that doesn't fit wraps onto a second line the box clips, so the line drops parts from the end
 * (changes first) and never draws half a number. In Needs your review the second line shows too, so a long team name
 * never costs the row its wait. Each part's dot stands before it, and a line's first dot falls outside the box.
 */
function MetaLine({ ctx, row, section }: { ctx: RowCtx; row: Row; section: string }) {
  const { theme, now, compact } = ctx; const c = theme.colors;
  const p = row.pr; const fs = compact ? 13 : 12; const lh = compact ? 18 : 17; const ic = 12;
  const word = rowWord(ctx, row);
  const o = ctx.outcomes[row.key];
  const num = { fontSize: fs, lineHeight: lh, fontVariant: ["tabular-nums"] as ("tabular-nums")[] };
  const parts: ReactNode[] = [
    isOpenDraft(p) && <DraftMark muted={c.foregroundMuted} size={ic} fontSize={fs} lineHeight={lh} />,
    <Text style={[num, { color: c.foregroundMuted }]}>{compactRef(p, ctx.inbox.oneRepo)}</Text>,
    !!ctx.inbox.matchedBy?.get(row.key) && <Text numberOfLines={1} style={{ maxWidth: compact ? 190 : 180, color: c.foregroundMuted, fontSize: fs, lineHeight: lh }}>{ctx.inbox.matchedBy.get(row.key)}</Text>,
    !!word.text && (o || narrowWord(row, false)) && <>{o?.phase === "running" && <Spinner color={toneInk(c, word.tone)} size={ic} />}<WordText ctx={ctx} row={row} word={word} style={{ maxWidth: compact ? 240 : 190, color: toneInk(c, word.tone), fontSize: fs, lineHeight: lh, fontWeight: o ? "600" : "400" }} /></>,
    p.threads.total > 0 && <Threads c={c} p={p} fontSize={fs} lineHeight={lh} />,
    <View style={{ flexDirection: "row", marginHorizontal: -4 }}>{statusGlyphs(p, row.me).filter(g => !g.unknown).map(g => <GlyphIcon key={g.what} theme={theme} g={g} p={p} me={row.me} touch={compact} size={ic} />)}</View>,
    // After the icons: the rail beside the row already shows the stack, and the approval must not be what is dropped.
    row.stack && <StackPlace theme={theme} row={row} stack={ctx.inbox.stacks.get(row.key)?.prs} elsewhere={elsewhereOf(ctx, row, section)} size={ic} fontSize={fs} lineHeight={lh} />,
    // A finger's press there is the row's: a phone's row page says it in full.
    <Text {...hoverTitle(compact ? null : waitWords(p, now, section))} style={[num, { color: c.foregroundMuted }]}>{age(p, now, section)}</Text>,
    p.additions + p.deletions > 0 && <Text style={num}><Text style={{ color: c.statusSuccess }}>{`+${p.additions}`}</Text> <Text style={{ color: c.statusDanger }}>{`−${p.deletions}`}</Text></Text>,
  ].filter(Boolean);
  return <View style={{ maxHeight: waits(p, section) ? lh * 2 : lh, overflow: "hidden" }}><View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", marginLeft: -17 }}>
    {parts.map((x, i) => <View key={i} style={{ flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 0, height: lh }}>
      <Text style={{ width: 14, textAlign: "center", color: c.foregroundMuted, fontSize: fs, lineHeight: lh }}>·</Text>{x}
    </View>)}
  </View></View>;
}

function NarrowRow({ ctx, row, first, section, rail }: { ctx: RowCtx; row: Row; first: boolean; section: string; rail?: { up: boolean; down: boolean } }) {
  const { theme, compact, open, selected } = ctx; const c = theme.colors;
  const hw = useHoverWithin(!compact);
  const p = row.pr; const on = selected.includes(row.key);
  const merged = p.state === "MERGED";
  const under = compact && buttonAtRest(ctx, row);
  const trigger = usePrRowMenu(ctx, row);
  return <View ref={trigger.ref} collapsable={false} {...hw.props}><Pressable {...rowKeys(row, section)} accessibilityRole="button" accessibilityLabel={rowLabel(row, ctx.now)} aria-selected={open === row.key} onPress={e => shiftPress(e) && ctx.extendTo ? ctx.extendTo(row.key) : ctx.openRow(row.key)}
    onLongPress={trigger.onLongPress} delayLongPress={trigger.onLongPress ? 450 : undefined}
    style={state => ({ ...focusRing(focused(state), c, true), flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: compact ? 12 : 10, paddingRight: compact ? 16 : 4, minHeight: compact ? 60 : 50, paddingVertical: compact ? 8 : 6,
      borderTopWidth: first ? 0 : 1, borderTopColor: c.border, backgroundColor: on ? withAlpha(c.accent, isLight(c) ? 0.07 : 0.12) : open === row.key ? c.surface2 : hw.shown ? c.surface1 : "transparent" })}>
    {state => <>
      {rail && <RailMark theme={theme} up={rail.up} down={rail.down} />}
      <CursorMark ctx={ctx} row={row} />
      <Lead ctx={{ ...ctx, selecting: ctx.selecting || (!compact && hw.shown) }} row={row} size={compact ? 24 : 22} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={compact ? 2 : 1} style={{ color: merged ? c.foregroundMuted : c.foreground, fontSize: compact ? 15 : 13, lineHeight: compact ? 20 : 18, fontWeight: row.unread ? "600" : "500" }}>{p.title}</Text>
        <MetaLine ctx={ctx} row={row} section={section} />
        {!!row.next && <NextLine theme={theme} compact={compact} text={row.next} />}
        {!!ctx.outcomes[row.key]?.why && <WhyLine theme={theme} compact={compact}>{ctx.outcomes[row.key]!.why!}</WhyLine>}
        {ctx.outcomes[row.key]?.phase === "failed" && <FailLine ctx={ctx} row={row} />}
        {/* A phone's button goes under the text: beside it, it took the width the approval and the status need. */}
        {under && <View style={{ flexDirection: "row", marginTop: 4 }}><ActionCell ctx={ctx} row={row} show /></View>}
      </View>
      {/* The same primary at rest on every size (docs/prs.md › Actions): a phone has no hover, so a hover-only one is
          in the row's pane and menu there. */}
      {!under && <ActionCell ctx={ctx} row={row} show={row.restful || hw.shown} />}
      <MoreButton ctx={ctx} row={row} shown={hw.shown} />
    </>}
  </Pressable></View>;
}

function PhoneSection({ ctx, section }: { ctx: RowCtx; section: Section }) {
  const { theme } = ctx; const c = theme.colors;
  const rails = useMemo(() => railLinks(section.rows), [section.rows]);
  const all = ctx.shownAll.has(section.id); const setAll = (on: boolean) => ctx.showAll(section.id, on);
  const folded = section.folded;
  // Named like the desktop card (SectionCard), so a section is found by its name at any size.
  return <View accessibilityLabel={section.name} style={{ marginTop: 6 }}>
    <View style={{ flexDirection: "row", alignItems: "center", paddingLeft: 16, paddingRight: 4 }}>
      <Pressable accessibilityRole="button" aria-expanded={!folded} accessibilityLabel={`${section.name}, ${tallyWords(section)}`} onPress={() => ctx.savePref(section.id, { folded: !folded })} style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6, minHeight: 44 }}>
        <Icon name={folded ? "ChevronRight" : "ChevronDown"} size={14} color={c.foregroundMuted} />
        <Text accessibilityRole="header" numberOfLines={1} style={{ flexShrink: 1, color: section.id === "merging" ? c.foregroundMuted : c.foreground, fontSize: 14, lineHeight: 20, fontWeight: "600" }}>{section.name}</Text>
        <Tally theme={theme} tally={sectionTally(section)} size={13} />
      </Pressable>
      {section.id === "review" && <StartReview ctx={ctx} />}
      {!folded && section.count > 1 && <SortLabel ctx={ctx} section={section} />}
      <GearButton ctx={ctx} section={section} />
    </View>
    {!folded && section.custom && !section.count && <CustomState ctx={ctx} section={section} />}
    {!folded && section.count > 0 && <View style={{ borderTopWidth: 1, borderBottomWidth: 1, borderColor: c.border }}>
      <PagedRows items={section.rows} open={all} onToggle={() => setAll(!all)} preview={PREVIEW} resetKey={section.id} follow={followed(ctx, section)} theme={theme} compact icon="GitPullRequest" noun={ctx.inbox.noun.many}
        row={(r, i) => <StackedRow key={r.key} ctx={ctx} row={r} first={i === 0} section={section} rail={rails.get(r.key)} left={40}
          draw={(first, rail) => <NarrowRow ctx={ctx} row={r} first={first} section={section.id} rail={rail} />} />} />
    </View>}
  </View>;
}

// ---------- custom sections (invariant 375) ----------

/** Add section is offered below the cap, and only where custom sections can search: GitHub (they're GitHub search words). */
function canAddSection(inbox: Inbox, sections: PrSections | undefined): boolean {
  if (!sections || sections.custom.length >= CUSTOM_MAX) return false;
  return inbox.repos.length === 0 || inbox.repos.some(r => forgeOf(r) === "github");
}

/** A section card's gear: Sort, Start folded, Hide, and a custom one's own (`sectionMenu`), drawn by Home's RowMenu. */
function GearButton({ ctx, section }: { ctx: RowCtx; section: Section }) {
  const ref = useRef<View>(null);
  const at = (): MenuAnchor => { const b = (ref.current as unknown as DomNode | null)?.getBoundingClientRect?.() as { right?: number; left: number; bottom: number } | undefined; return b ? { x: (b.right ?? b.left) - 220, y: b.bottom + 4 } : null; };
  return <View ref={ref} collapsable={false}>
    <IconButton theme={ctx.theme} compact={ctx.compact} icon="Settings2" label={`${section.name} settings`} onPress={() => ctx.openGear(section.id, at(), ref.current as unknown as DomNode | null)} />
  </View>;
}

/** An empty custom card says which: not searched yet, GitHub refused the filter (with its words), or nothing matches. */
function CustomState({ ctx, section }: { ctx: RowCtx; section: Section }) {
  const { theme, compact } = ctx; const c = theme.colors; const t = text(c, compact);
  const filter = section.custom!.filter;
  const pad = { paddingHorizontal: compact ? 16 : 14, paddingVertical: compact ? 12 : 12 };
  if (section.filterError) return <View accessibilityRole="alert" style={{ ...pad, gap: 8, alignItems: "flex-start", backgroundColor: withAlpha(c.statusDanger, isLight(c) ? 0.06 : 0.1) }}>
    <View style={{ flexDirection: "row", gap: 8, alignItems: "flex-start" }}>
      <Icon name="CircleAlert" size={14} color={c.statusDanger} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={[t.body, { fontWeight: "600" }]}>{SECTION_WORDS.refused}</Text>
        <Text style={[t.meta, { color: c.foreground }]}>{section.filterError}</Text>
      </View>
    </View>
    <Button theme={theme} compact={compact} kind="secondary" icon="Filter" title="Edit filter" onPress={() => ctx.editFilter(section.custom!.id)} />
  </View>;
  if (section.reading) return <Text style={[t.meta, pad]}>{SECTION_WORDS.reading(filter)}</Text>;
  return <Text style={[t.meta, pad]}>{SECTION_WORDS.none(filter)}</Text>;
}

function AddSectionButton({ ctx }: { ctx: RowCtx }) {
  if (!ctx.addSection) return null;
  return <View style={{ alignItems: "flex-start", paddingHorizontal: ctx.compact ? 16 : 0, paddingTop: ctx.compact ? 12 : 0 }}>
    <Button theme={ctx.theme} compact={ctx.compact} kind="ghost" icon="Plus" title="Add section" onPress={ctx.addSection} />
  </View>;
}

/**
 * Add section, Rename… and Edit filter…: one form, a name and a filter in GitHub's search words. It checks what the
 * server checks (`checkSection`) as you type, so Save is never offered for a value the server refuses.
 */
function SectionForm({ theme, compact, sections, id, field, mixed, onClose, onSave }: {
  theme: Theme; compact: boolean; sections: PrSections; id?: string; field: "name" | "filter";
  /** The page lists GitLab merge requests too: say plainly that the filter searches GitHub only. */ mixed: boolean;
  onClose: () => void; onSave: (op: SectionOp) => void;
}) {
  const c = theme.colors; const t = text(c, compact);
  const was = id ? sections.custom.find(x => x.id === id) : undefined;
  const [name, setName] = useState(was?.name ?? "");
  const [filter, setFilter] = useState(was?.filter ?? "");
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const check = checkSection(sections, { name, filter }, id);
  const save = () => { if (check.ok) onSave(id ? { op: "edit", id, name: check.name, filter: check.filter } : { op: "add", name: check.name, filter: check.filter }); };
  const title = !was ? "Add section" : field === "name" ? `Rename ${was.name}` : `Edit ${was.name}'s filter`;
  const box = (bad: boolean) => ({ minHeight: compact ? 44 : 34, paddingHorizontal: 10, borderRadius: 6, borderWidth: 1, color: c.foreground, backgroundColor: c.surface1,
    fontSize: compact ? 16 : 14, borderColor: bad ? c.statusDanger : c.border });
  const wrong = (f: "name" | "filter") => !check.ok && check.field === f && touched[f];
  return <Modal title={title} icon={<Icon name={was ? "Pencil" : "Plus"} size={18} color={c.foregroundMuted} />} open onOpenChange={o => { if (!o) onClose(); }}>
    <DialogFrame compact={compact} edge={c.border} scope={inner => <SubmitScope enabled={check.ok} onSubmit={save}>{inner}</SubmitScope>}
      contentContainerStyle={{ padding: compact ? 16 : 20, gap: compact ? 16 : 14, maxWidth: 520 }}
      footer={<View style={{ flexDirection: "row", gap: 8, paddingHorizontal: compact ? 16 : 20, paddingBottom: compact ? 16 : 20 }}>
        <Button shortcut={check.ok} theme={theme} compact={compact} kind="primary" icon="Check" title={was ? "Save" : "Add section"} disabled={!check.ok} onPress={save} />
        <Button theme={theme} compact={compact} kind="ghost" title="Cancel" onPress={onClose} />
      </View>}>
      <View style={{ gap: 6 }}>
        <Text style={t.label}>Name</Text>
        <Field value={name} onChangeText={setName} onBlur={() => setTouched(x => ({ ...x, name: true }))} autoFocus={field === "name"} maxLength={40}
          placeholder="Billing" accessibilityLabel="Section name" style={box(wrong("name"))} />
        {wrong("name") && !check.ok && <Text style={[t.small, { color: c.statusDanger }]}>{check.why}</Text>}
      </View>
      <View style={{ gap: 6 }}>
        <Text style={t.label}>Filter</Text>
        <Field value={filter} onChangeText={setFilter} onBlur={() => setTouched(x => ({ ...x, filter: true }))} autoFocus={field === "filter"} maxLength={200} autoCapitalize="none" autoCorrect={false}
          placeholder={SECTION_WORDS.example} accessibilityLabel={SECTION_WORDS.filterLabel} style={[box(wrong("filter")), { fontFamily: MONO }]} />
        {wrong("filter") && !check.ok
          ? <Text style={[t.small, { color: c.statusDanger }]}>{check.why}</Text>
          : <Text style={t.small}>{SECTION_WORDS.filterHelp}</Text>}
        {mixed && <Text style={t.small}>{SECTION_WORDS.githubOnly}</Text>}
      </View>
    </DialogFrame>
  </Modal>;
}

// ---------- the batch bar ----------

function BatchBar({ ctx, onClear }: { ctx: RowCtx; onClear: () => void }) {
  const { theme, compact, inbox, selected } = ctx; const c = theme.colors;
  const actions = batchOf(selected, inbox);
  const notes = actions.map(refusedLine).filter((x): x is string => !!x);
  const merge = actions.find(a => a.action === "merge");
  const first = merge?.first.length ? `Merges ${merge.first.map(k => `${prRef(k)}`).join(", ")} first` : null;
  return <View accessibilityLabel="Selection" style={{ gap: 6, ...(compact ? {} : { borderWidth: 1, borderColor: c.border, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: withAlpha(c.accent, isLight(c) ? 0.05 : 0.09) }) }}>
    {/* A phone keeps the count and Clear on one line and the actions on the next, so Clear never wraps alone. */}
    {(() => {
      const count = <Text style={{ color: c.foreground, fontSize: compact ? 14 : 13, fontWeight: "600", fontVariant: ["tabular-nums"], marginRight: 4 }}>{`${selected.length} selected`}</Text>;
      const buttons = actions.map((a, i) => <SmallButton key={a.action} theme={theme} compact={compact} title={a.label} kind={i === 0 ? "primary" : "secondary"} icon={a.action === "merge" ? "GitMerge" : a.action === "approve" ? "Check" : a.action === "add_reviewers" ? "UserPlus" : a.action === "send_fix" ? "Send" : a.action === "rerun_checks" ? "RotateCcw" : "Clock"}
        disabled={!a.keys.length} onPress={() => { ctx.act(a.action, a.keys); onClear(); }} />);
      const clear = <Button theme={theme} compact={compact} kind="ghost" title="Clear" onPress={onClear} />;
      if (compact) return <>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>{count}<View style={{ flex: 1 }} />{clear}</View>
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>{buttons}</View>
      </>;
      return <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>{count}{buttons}<View style={{ flex: 1 }} />{clear}</View>;
    })()}
    {(first || notes.length > 0) && <Text numberOfLines={compact ? 2 : 3} style={{ color: c.foregroundMuted, fontSize: compact ? 12 : 11, lineHeight: 16 }}>{[first, ...notes].filter(Boolean).join(" · ")}</Text>}
  </View>;
}

function PrPane({ ctx, row, width, phone = false, onSwitch, onClose, read, back, copyPulse = 0, room, session }: { /** In a review session: its bar has the title and the verdicts, so the pane is the PR alone. */ session?: { /** Whether a PR is in the queue: a stack whose every PR is there is drawn there, not twice. */ has: (key: string) => boolean };  /** Files over the whole page, the list aside (its All view's button). */ room?: { full: boolean; setFull: (full: boolean) => void }; ctx: RowCtx; row: Row; width: number; phone?: boolean; onSwitch: (key: string) => void; onClose?: () => void;
  /** Bumped by ⌘⇧C: Copy link presses itself. */ copyPulse?: number;
  /** The linked page's read (LinkedPane), so the pane draws it without reading again. */ read?: Description;
  
  /** Back to where a PR link was pressed (web, opened from a link). */ back?: boolean }) {
  const { theme, now, inbox } = ctx; const c = theme.colors;
  const compact = phone;
  const t = text(c, compact);
  const p = row.pr;
  // A linked PR (`read`) isn't in the list's read, so that one never checks it.
  const state = mergeState(row, now, !read && ctx.rowReading(row.key));
  const stack = inbox.stacks.get(row.key);
  const subject = subjectOfInbox(p, row.me);
  const own = useDescription(subject, !read);
  const description = read ?? own;
  // The anchor line's jumps: each section's place in the window against the scroller's, plus how far it has scrolled.
  const scroll = useRef<Measured & { scrollTo(o: { y: number; animated?: boolean }): void }>(null);
  const scrollY = useRef(0);
  const anchors: DetailAnchors = { description: useRef<View>(null), conversation: useRef<View>(null), files: useRef<View>(null) };
  // The held line's drawn height (taller on a phone, where its links are 44 px, or when it wraps), so a jump lands
  // with the section's heading below it, never under it.
  const anchorH = useRef(ANCHOR_H);
  const [heldH, setHeldH] = useState(ANCHOR_H);
  const heard = useRef(new Set<() => void>());
  const [onScroll] = useState(() => (hear: () => void) => { heard.current.add(hear); return () => { heard.current.delete(hear); }; });
  // The section in view is the picked tab (invariant 447): the last whose heading has reached the held line.
  const [active, setActive] = useState<Anchor>("description");
  // A pressed tab holds while its jump scrolls (a short last section can't reach the line, so the spy would pick the next).
  const held = useRef(0); const settle = useRef<ReturnType<typeof setTimeout>>(undefined); const ended = useRef(true); // at the end (or nothing to scroll)
  useEffect(() => () => clearTimeout(settle.current), []);
  useEffect(() => { setActive("description"); held.current = 0; ended.current = true; clearTimeout(settle.current); }, [row.key]);
  const spy = (atEnd: boolean) => {
    const root = scroll.current; if (!root || Date.now() < held.current) return;
    const order: Anchor[] = ["description", "conversation", "files"];
    if (atEnd) { const last = [...order].reverse().find(a => anchors[a].current); if (last) setActive(last); return; }
    root.measureInWindow((_x, top) => {
      let seen = 0; let pick: Anchor = "description"; let from = NaN, level = false;
      // On a wide pane the conversation stands beside the description: both are in view, so the one pressed stays picked.
      const show = () => setActive(was => level && pick === "description" && was === "conversation" ? was : pick);
      for (const a of order) {
        const el = anchors[a].current;
        if (!el) { seen++; continue; }
        el.measureInWindow((_ax, y) => {
          if (a === "description") from = y; else if (a === "conversation") level = y === from;
          if (y - top <= anchorH.current + ANCHOR_GAP + 4 && !(a === "conversation" && level)) pick = a;
          if (++seen === order.length && Date.now() >= held.current) show();
        });
      }
      if (seen === order.length) show();
    });
  };
  const jump = (to: Anchor) => {
    const target = anchors[to].current, root = scroll.current;
    if (!target || !root) return;
    setActive(to); held.current = Date.now() + 900;
    // Once the jump has settled, what is on screen decides again: a jump that was stopped or outrun never leaves its tab
    // picked. At the pane's end the pressed tab stays: a short last section can't reach the line.
    clearTimeout(settle.current); settle.current = setTimeout(() => { if (!ended.current) spy(false); }, 950);
    scrollToView(root, target, scrollY.current, anchorH.current + ANCHOR_GAP);
  };
  // The count's press, here or in a session's head: the first thread that isn't resolved, in the code where it stands there, else in Conversation.
  const asked = useAsked(row.key), read_ = description.detail;
  useEffect(() => {
    if (asked?.id !== FIRST_OPEN || !read_) return; askDone();
    const code = openInCode(read_, !!session); if (code) askLine(row.key, code); else jump("conversation");
  }, [asked, read_]); // eslint-disable-line react-hooks/exhaustive-deps
  // A landed comment on a phone (no DOM): its block scrolls under the held line, a little lower than a section jump.
  const reveal = (v: View) => { if (scroll.current) scrollToView(scroll.current, v as never, scrollY.current, anchorH.current + ANCHOR_GAP + 16); };
  // Esc closes the pane through the page's keys (invariant 370), so it closes the pane first, then the selection.
  const head = <View style={{ gap: 8, paddingHorizontal: compact ? 16 : 20, paddingTop: compact ? 12 : 16, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: c.border }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      {back && <BackButton theme={theme} />}
      <Icon name={prGlyph(p)} size={13} color={c.foregroundMuted} />
      <Text style={[t.meta, { flexShrink: 1 }]}>{`${p.repo} ${refOf(p.repo, p.number)}`}</Text>
      {isOpenDraft(p) && <DraftMark muted={c.foregroundMuted} fontSize={t.meta.fontSize} />}
      <Threads c={c} p={p} compact={compact} onPress={() => askLine(row.key, FIRST_OPEN)} />
      <View style={{ flex: 1 }} />
      <PrSites theme={theme} compact={compact} sites={prSites(p)} openLink={ctx.openLink} />
      <PaneCopyLink theme={theme} compact={compact} links={copyLinks(p)} prKey={row.key} pulse={copyPulse} />
      {/* The row's ⋯ menu (invariant 371): the same items and handlers, here where a phone has no row beside the pane. */}
      {!read && <MoreButton ctx={ctx} row={row} shown always />}
      {onClose && <IconButton theme={theme} icon="X" label="Close the pane (Esc)" onPress={onClose} />}
    </View>
    <PrHeadline theme={theme} compact={compact} p={p} title={p.title} now={now} detail={description.detail} />
    {!phone && <ActionsRow ctx={ctx} row={row} state={state} />}
  </View>;
  const rail = stack && stack.prs.length > 1 && !(session && stack.prs.every(p => session.has(prKey(p)))) ? <StackRail ctx={ctx} row={row} prs={stack.prs} compact={compact} onSwitch={onSwitch} /> : null;
  const anchorLine = description.detail && (description.detail.threads.length > 0 || description.detail.files.length > 0)
    ? <AnchorLine ctx={ctx} detail={description.detail} inCode={!!session} active={active} onJump={jump} onHeight={h => { anchorH.current = h; setHeldH(h); }} /> : null;
  const { waits } = useReview({ key: row.key, repo: p.repo, headSha: p.headSha }, !session);
  const filesRoom = useMemo(() => ({ all: !!session, held: anchorLine ? heldH : 0, full: room?.full, setFull: room?.setFull, onScroll, scroller: scroll }), [!anchorLine, heldH, room?.full, room?.setFull, !session]);
  const body = <ScrollView ref={scroll as never} style={[STABLE_GUTTER, { flex: 1 }]} contentContainerStyle={{ paddingBottom: phone ? 24 : waits.length ? UNSENT_ROOM : 48 }} stickyHeaderIndices={anchorLine ? [1] : undefined}
    scrollEventThrottle={32} onScroll={(e: { nativeEvent: { contentOffset: { y: number }; contentSize?: { height: number }; layoutMeasurement?: { height: number } } }) => {
      const n = e.nativeEvent; scrollY.current = n.contentOffset.y; for (const hear of heard.current) hear();
      spy(ended.current = !!n.contentSize && !!n.layoutMeasurement && n.contentOffset.y + n.layoutMeasurement.height >= n.contentSize.height - 4);
    }}>
    {session ? <View /> : head}
    {anchorLine}
    <View style={{ paddingHorizontal: compact ? 16 : 20, paddingTop: 14 }}>
      <FilesRoomContext.Provider value={filesRoom}><RevealContext.Provider value={reveal}><PrDetailBody ctx={ctx} s={subject} description={description} anchors={anchors} rail={rail} initialWidth={width - (compact ? 32 : 40)}
        edit={editLink(row)} facts={wide => <Facts ctx={ctx} row={row} state={state} compact={compact} folded={!wide} detail={description.detail} />} /></RevealContext.Provider></FilesRoomContext.Provider>
    </View>
  </ScrollView>;
  const waiting = !session && <Unsent ctx={{ theme, compact: phone }} k={row.key} all={waits} onSubmit={() => ctx.openReview(row.key, "comment")} />;
  if (!phone || session) return <View testID="follow-up-pr-pane" style={{ flex: 1, minWidth: 0, backgroundColor: c.surface0 }}>{body}{waiting}</View>;
  // Phone: the actions sit in the dock, under the content.
  return <View style={{ flex: 1 }}>
    {body}
    {ctx.notice}
    {waiting}
    <View style={{ borderTopWidth: 1, borderTopColor: c.border, paddingHorizontal: 16, paddingTop: 10, backgroundColor: c.surface0, ...bottomInset(true) }}>
      <ActionsRow ctx={{ ...ctx, compact: true }} row={row} state={state} dock />
    </View>
  </View>;
}


type PaneButton = { title: string; icon?: string; primary?: boolean; run: () => void;
  /** Its action, so the button that was pressed is the one that spins. */ action?: BatchKind;
  /** The ⋯ menu has it too (Pick reviewers…): a phone's dock leaves it out, so the dock's buttons read whole at 390. */ inMenu?: boolean };

/** The pane's actions for the row's section, each the same follow.pr-batch path as the row's own button. */
function paneButtons(ctx: RowCtx, row: Row): PaneButton[] {
  const p = row.pr;
  // An action the forge can't take here is left out (FORGE_ACTIONS): never a button that fails.
  const b: PaneButton[] = [];
  const add = (action: BatchKind, x: PaneButton) => { if (forgeActs(p.repo, action)) b.push({ ...x, action }); };
  if (p.state !== "OPEN") return b;
  // Approve is the review button's (ReviewButton), split with its other verdicts, on GitHub and GitLab (invariants 384, 410).
  // Auto-merge is the Status block's "Merge when ready" switch, never a second button here.
  if (row.primary?.action === "merge") add("merge", { title: row.primary.label, icon: "GitMerge", primary: true, run: () => ctx.act("merge", [row.key]) });
  // A PR in a label queue (invariant 1234), and one whose queue Follow-up doesn't know yet.
  if (row.primary?.action === "dequeue") add("dequeue", { title: row.primary.label, icon: "ListX", run: () => ctx.act("dequeue", [row.key]) });
  if (row.primary?.action === "set_queue" && ctx.setQueue) b.push({ title: row.primary.label, icon: "Settings", run: ctx.setQueue });
  if (row.section === "noreviewers" && row.primary?.action === "add_reviewers") {
    add("add_reviewers", { title: row.primary.label, icon: "UserPlus", primary: true, run: () => runPrimary(ctx, row, "add_reviewers") });
    // Someone else than whom the row names: the picker, one click away beside it.
    if (row.preset) add("add_reviewers", { title: "Pick others…", inMenu: true, run: () => ctx.setPicking(row.key) });
  }
  // A PR on a merged PR's branch (invariant 1014): Retarget is the one way forward, in place of Merge.
  if (row.primary?.action === "retarget") add("retarget", { title: row.primary.label, icon: "GitBranch", primary: true, run: () => ctx.act("retarget", [row.key]) });
  if (row.section === "drafts" && row.mine) add("ready", { title: "Ready for review", primary: true, run: () => ctx.act("ready", [row.key]) });
  // Its workspace has the fix queued (invariant 397): send it to the main agent from here, beside Open workspace.
  if (refuseWhy("send_fix", row) === null) add("send_fix", { title: "Send fix to its agent", icon: "Send", primary: !b.some(x => x.primary), run: () => ctx.act("send_fix", [row.key]) });
  return b;
}

function ActionsRow({ ctx, row, state, dock = false }: { ctx: RowCtx; row: Row; state: ReturnType<typeof mergeState>; dock?: boolean }) {
  const { theme, compact } = ctx; const c = theme.colors; const tr = useText();
  const p = row.pr;
  const buttons = paneButtons(ctx, row);
  const now = ctx.outcomes[row.key];
  const busy = now?.phase === "running";
  // A press held on the kept list says so where the status is; it sent nothing yet.
  const line: typeof state = now?.held ? outcomeWord(now) : state;
  const spins = (b: PaneButton) => busy && b.action === now.action;
  // Open workspace when a tracked workspace owns the PR, else Send to an agent: Dispatch's form with the PR and the
  // page's words, which starts nothing until the developer picks an action there (invariant 371).
  const workspace = p.workspace && ctx.openWorkspace ? { title: "Open workspace", icon: "PanelRightOpen", run: () => ctx.openWorkspace!(p.workspace!, p.host) }
    : ctx.dispatchOn ? { title: "Send to an agent", icon: "Bot", run: () => openNew({ source: p.url, note: sendWords(row) }) } : null;
  // The owning workspace waits on the developer: its Needs-you item, one press from here (Home's word and line).
  const waiting = p.workspace ? ctx.waitingFor?.(p.workspace, row.key) ?? null : null;
  // Failed checks, or a required one cancelled with nothing newer (invariant 855): Rerun one click beside the word that names them (invariant 476).
  const rerun = p.checks.state === "failed" || p.checks.cancelledNames?.length ? <PaneRerun theme={theme} compact={dock || compact} row={row} outcome={ctx.outcomes[row.key]} act={(a, keys) => ctx.act(a, keys)} /> : null;
  const stateWord = <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
      {line.checking ? <Spinner size={10} color={toneInk(c, line.tone)} label={line.text} /> : <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: toneInk(c, line.tone) }} />}
      <Text style={{ color: toneInk(c, line.tone), fontSize: compact ? 13 : 12, fontWeight: "600" }}>{line.text}</Text>
    </View>
    {rerun}
    {!!row.word.url && <Text accessibilityRole="link" onPress={() => ctx.openLink(row.word.url!)} style={{ color: c.foregroundMuted, fontSize: compact ? 13 : 12, textDecorationLine: "underline" }}>{tr("prs.queue.openQueue")}</Text>}
  </View>;
  // The queue's next step right under its line, on a PR it can't land (invariant 1235).
  const nextLine = row.next ? <NextLine theme={theme} compact={dock || compact} text={row.next} /> : null;
  // The review button (invariant 384): Approve split with Request changes… and Comment…, Approve… once written.
  const reviewTarget = { key: row.key, repo: p.repo, headSha: p.headSha, url: p.url, mine: row.mine, review: row.section === "review", open: p.state === "OPEN" };
  const reviewOn = forgeActs(p.repo, "approve") && p.state === "OPEN" && (row.section === "review" || !!row.reviewing);
  const review = reviewOn ? <ReviewButton ctx={{ theme, compact: dock || compact, openLink: ctx.openLink }} pr={reviewTarget} dock={dock} busy={busy}
    approve={row.section === "review" && !row.mine ? () => ctx.act("approve", [row.key]) : null}
    open={ctx.reviewing?.key === row.key ? ctx.reviewing.event : null} setOpen={e => ctx.openReview(row.key, e)} /> : null;
  // The dock (a phone) draws what the ⋯ menu doesn't have, so each button reads whole (pr-page-offers-what-the-panels-offer).
  const docked = buttons.filter(b => !b.inMenu);
  // A merge queue's buttons ("Remove from merge queue") are too long to share a phone's row: each on its own.
  const stacked = !review && !!workspace && docked.some(b => b.title.length > 16);
  if (dock) return <View style={{ gap: 8 }}>
    {stateWord}
    {nextLine}
    {waiting && <WaitingLine theme={theme} compact waiting={waiting} />}
    {(docked.length > 0 || workspace || review) && <View style={{ flexDirection: stacked ? "column" : "row", gap: 8 }}>
      {review}
      {docked.slice(0, 2).map(b => <View key={b.title} style={stacked ? undefined : { flex: 1 }}><Button theme={theme} compact kind={b.primary ? "primary" : "secondary"} icon={b.icon} title={b.title} grow loading={spins(b)} disabled={busy} onPress={b.run} /></View>)}
      {workspace && <View style={{ flex: stacked || docked.length || review ? undefined : 1 }}><Button theme={theme} compact kind="secondary" icon={workspace.icon} title={!stacked && (docked.length || review) ? (p.workspace ? "Workspace" : "Send to agent") : workspace.title} accessibilityLabel={workspace.title} grow={stacked || !docked.length && !review} onPress={workspace.run} /></View>}
    </View>}
  </View>;
  return <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, paddingTop: 2 }}>
    {review}
    {buttons.map(b => <Button key={b.title} theme={theme} kind={b.primary ? "primary" : "secondary"} icon={b.icon} title={b.title} loading={spins(b)} disabled={busy} onPress={b.run} />)}
    {stateWord}
    {nextLine && <View style={{ flexBasis: "100%" }}>{nextLine}</View>}
    <View style={{ flex: 1 }} />
    {/* Together, so a narrow pane cuts the waiting line short instead of pushing Open workspace to its own row. */}
    {(waiting || workspace) && <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 4, flexGrow: 1, flexBasis: waiting ? 260 : "auto", minWidth: 0 }}>
      {waiting && <WaitingLine theme={theme} compact={compact} waiting={waiting} />}
      {workspace && <View style={{ flexShrink: 0 }}><Button theme={theme} kind="ghost" icon={workspace.icon} title={workspace.title} onPress={workspace.run} /></View>}
    </View>}
  </View>;
}

/** The workspace's waiting item as one line: its word in amber, its ask muted; a press opens it on Home. */
function WaitingLine({ theme, compact, waiting }: { theme: Theme; compact: boolean; waiting: Waiting }) {
  const c = theme.colors;
  const label = waiting.word ? `${waiting.word}: ${waiting.line}` : waiting.line;
  return <Pressable accessibilityRole="link" accessibilityLabel={`Waiting on you. ${label}`} onPress={waiting.open}
    style={state => ({ ...focusRing(focused(state), c), flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1, minWidth: 0, maxWidth: compact ? undefined : 380,
      minHeight: compact ? 40 : 28, paddingHorizontal: 8, borderRadius: 6, backgroundColor: hovered(state) ? c.surface1 : "transparent" })}>
    <Icon name="CircleAlert" size={13} color={warnInk(c)} />
    <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: compact ? 13 : 12.5, color: c.foregroundMuted }}>
      {waiting.word && <Text style={{ color: warnInk(c), fontWeight: "600" }}>{`${waiting.word} · `}</Text>}{waiting.line}
    </Text>
  </Pressable>;
}


/** Below this width a stack rail's pill goes under its PR's title (invariant 448). */
const RAIL_STACK_BELOW = 560;

function StackRail({ ctx, row, prs, compact, onSwitch }: { ctx: RowCtx; row: Row; prs: InboxPr[]; compact: boolean; onSwitch: (key: string) => void }) {
  const { theme, now, inbox } = ctx; const c = theme.colors; const tr = useText();
  // Head at the top, base at the bottom by the trunk; a run of merged PRs is one row until opened (invariant 488).
  const [showMerged, setShowMerged] = useState(false);
  const items = railItems(prs, row.key, showMerged);
  const open = prs.filter(p => p.state === "OPEN");
  const merged = prs.filter(p => p.state === "MERGED").length;
  // Merging the highest PR whose row offers Merge merges the ones under it first (batchPlan); its Merge N is the run
  // from the base that is ready on its own terms (mergeCount), so the rail never offers to merge past a PR that isn't.
  const highestRow = open.map(p => inbox.rows.get(prKey(p))).filter(r => r?.primary?.action === "merge").pop();
  const highest = highestRow?.key;
  const count = highestRow ? open.findIndex(p => prKey(p) === highestRow.key) + 1 : 0;
  // A stack whose bottom sits on a merged PR's branch (invariant 1014): Retarget it in place of Merge stack.
  const stale = open.map(p => inbox.rows.get(prKey(p))).find(r => r?.primary?.action === "retarget");
  // A narrow rail (a phone, a slim pane) puts each PR's pill under its title (invariant 448): side by side, the pill
  // took the row and cut titles to a few letters.
  const [w, setW] = useState(0);
  const box = useFirstWidth(compact ? 1 : w, setW);
  const stacked = compact || (w > 0 && w < RAIL_STACK_BELOW);
  return <View ref={box} accessibilityLabel="Stack" onLayout={(e: LayoutChangeEvent) => setW(e.nativeEvent.layout.width)} style={{ borderWidth: 1, borderColor: c.border, borderRadius: 8, paddingVertical: 6 }}>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, paddingBottom: 4 }}>
      <Icon name="Layers" size={13} color={c.foregroundMuted} />
      <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: c.foregroundMuted, fontSize: 13 }}>
        <Text style={{ color: c.foreground, fontWeight: "600" }}>{`${tr("prs.stack.heading")} · ${stackLabel(prs)}`}</Text>{`  ${stackCounts({ open: open.length, merged }, tr)}`}
      </Text>
      {stale?.primary && <SmallButton theme={theme} compact={compact} title={stale.primary.label} icon="GitBranch" kind="secondary" onPress={() => ctx.act("retarget", [stale.key])} />}
      {highest && <SmallButton theme={theme} compact={compact} title={labelQueue(highestRow?.pr.queue) ? highestRow!.primary!.label : count === open.length ? `Merge stack · ${count}` : `Merge ${count} of ${open.length}`} icon="GitMerge" kind="secondary" onPress={() => ctx.act("merge", [highest])} />}
      <IconButton theme={theme} compact={compact} icon="Copy" label={tr("prs.stack.copy")} onPress={() => void copyStack(prs, tr)} />
    </View>
    {items.map((item, i) => {
      if (item.kind === "merged") return <Pressable key="merged" accessibilityRole="button" accessibilityState={{ expanded: item.expanded }}
        accessibilityLabel={tr(item.expanded ? "prs.stack.hideMergedLabel" : "prs.stack.mergedLabel", { count: item.count })} onPress={() => setShowMerged(v => !v)}
        style={state => ({ ...focusRing(focused(state), c, true), flexDirection: "row", alignItems: "stretch", gap: 8, marginHorizontal: 6, paddingHorizontal: 6, minHeight: compact ? 44 : 30, borderRadius: 6, backgroundColor: hovered(state) ? c.surface1 : "transparent" })}>
        <View style={{ width: 14, alignItems: "center" }}>
          <View style={{ flex: 1, ...(i > 0 && railLine(c)) }} />
          <Icon name="Layers" size={12} color={toneInk(c, "merged")} />
          <View style={{ flex: 1, ...railLine(c) }} />
        </View>
        <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Text numberOfLines={1} style={{ color: c.foregroundMuted, fontSize: compact ? 14 : 13 }}>{tr(item.expanded ? "prs.stack.hideMerged" : "prs.stack.merged", { count: item.count })}</Text>
          <Icon name={item.expanded ? "ChevronUp" : "ChevronDown"} size={12} color={c.foregroundMuted} />
        </View>
      </Pressable>;
      const p = item.pr;
      const key = prKey(p); const cur = key === row.key;
      const idx = prs.indexOf(p); const parent = idx > 0 ? prs[idx - 1]! : null;
      const pill = railPill(p, parent, now);
      const ink = toneInk(c, pill.tone);
      const m = p.state === "MERGED";
      const inList = inbox.rows.has(key);
      return <Pressable key={key} accessibilityRole="button" aria-selected={cur} disabled={!inList} accessibilityLabel={`${refOf(p.repo, p.number)} ${p.title}, ${pill.text}`} onPress={() => onSwitch(key)}
        style={state => ({ ...focusRing(focused(state), c, true), flexDirection: "row", alignItems: "stretch", gap: 8, marginHorizontal: 6, paddingHorizontal: 6, minHeight: compact ? 44 : 30, borderRadius: 6, backgroundColor: cur ? c.surface2 : hovered(state) && inList ? c.surface1 : "transparent" })}>
        <View style={{ width: 14, alignItems: "center" }}>
          <View style={{ flex: 1, ...(i > 0 && railLine(c)) }} />
          <View style={{ width: 10, height: 10, borderRadius: 5, borderWidth: 2, borderColor: ink, backgroundColor: m ? ink : c.surface0 }} />
          <View style={{ flex: 1, ...railLine(c) }} />
        </View>
        <View style={stacked ? { flex: 1, minWidth: 0, alignItems: "flex-start", gap: 3, paddingVertical: 6 } : { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text numberOfLines={stacked ? 2 : 1} style={{ ...(stacked ? { alignSelf: "stretch" } : { flex: 1 }), minWidth: 0, color: m ? c.foregroundMuted : c.foreground, fontSize: compact ? 14 : 13, lineHeight: compact ? 19 : 18, fontWeight: cur ? "600" : "400" }}>
            <Text style={{ color: c.foregroundMuted, fontVariant: ["tabular-nums"] }}>{`${refOf(p.repo, p.number)} `}</Text>{p.title}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            {!compact && <Threads c={c} p={p} />}
            <View style={{ paddingHorizontal: 7, paddingVertical: 1, borderRadius: 9, backgroundColor: withAlpha(pill.tone === "muted" ? c.foregroundMuted : ink, isLight(c) ? 0.12 : 0.18) }}>
              <Text numberOfLines={1} style={{ color: ink, fontSize: 11, lineHeight: 16, fontWeight: "600" }}>{pill.text}</Text>
            </View>
            {!compact && <Text style={{ minWidth: 28, textAlign: stacked ? "left" : "right", color: c.foregroundMuted, fontSize: 12, fontVariant: ["tabular-nums"] }}>{age(p, now)}</Text>}
          </View>
        </View>
      </Pressable>;
    })}
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginHorizontal: 6, paddingHorizontal: 6, minHeight: 22 }}>
      <View style={{ width: 14, alignItems: "center" }}><View style={{ width: 10, height: 2, backgroundColor: c.foregroundMuted }} /></View>
      <Text style={{ color: c.foregroundMuted, fontSize: 12, fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace" }}>{prs[0]!.baseRef}</Text>
    </View>
  </View>;
}


/** Back to where a PR link was pressed (invariant 462): the app's own history, so the place comes back as it was. */
function BackButton({ theme }: { theme: Theme }) {
  return <IconButton theme={theme} icon="ArrowLeft" label="Back" onPress={goBack} />;
}

/** How long Copy link shows Copied after a copy. */
const COPIED_MS = 1600;

/**
 * The PR page's Copy link, beside Open on GitHub: the row menu's copy (copyPrLink), quiet, since the button is its own
 * Copied state: a check and "Link copied" as its label for a moment, said to screen readers (native: announce; web: a
 * polite live region, as client/dismiss.tsx). A failed copy still says so in a toast.
 */
function CopyLinkButton({ theme, compact, url, label, icon = "Link", pulse = 0, said }: { theme: Theme; compact: boolean; url: string; label: string; icon?: string; pulse?: number;
  /** The key's toast (⌘⇧C, a pulse): what it copied. A click stays quiet, its Copied state under the pointer. */ said?: string }) {
  const tr = useText();
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (!copied) return; const id = setTimeout(() => setCopied(false), COPIED_MS); return () => clearTimeout(id); }, [copied]);
  const done = tr("needsYou.rowActions.linkCopied");
  const shown = (ok: boolean) => { if (!ok) return; setCopied(true); AccessibilityInfo.announceForAccessibility?.(done); };
  const press = () => void copyPrLink(url, tr, { quiet: true }).then(shown);
  // ⌘⇧C on the page (copyPulse): the same copy, so the key copies what the button copies, with its Copied state, and
  // a toast that says so (the eyes may be on the list, not the button).
  const seen = useRef(pulse);
  useEffect(() => { if (pulse === seen.current) return; seen.current = pulse; void copyPrLink(url, tr, { said }).then(shown); }, [pulse]); // eslint-disable-line react-hooks/exhaustive-deps
  return <View>
    {Platform.OS === "web" && <Text accessibilityLiveRegion="polite" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", opacity: 0 }}>{copied ? done : ""}</Text>}
    <IconButton theme={theme} compact={compact} icon={copied ? "Check" : icon} color={copied ? theme.colors.statusSuccess : undefined} label={copied ? done : label}
      onPress={press} />
  </View>;
}

/**
 * The head's one copy button (copyLinks): Copy Graphite link where the repository ships through Graphite, else Copy link,
 * its key in the tooltip where the page has keys. Copy GitHub link is in the pane's ⋯ menu (the row menu's item).
 */
function PaneCopyLink({ theme, compact, links, prKey, pulse = 0 }: { theme: Theme; compact: boolean; links: { url: string; github: string | null }; prKey: string; pulse?: number }) {
  const tr = useText();
  const copy = tr(copyLinkLabel(!!links.github));
  const said = tr(copiedKeyText(!!links.github), { ref: prRef(prKey) });
  return <CopyLinkButton theme={theme} compact={compact} url={links.url} pulse={pulse} said={said} label={compact || Platform.OS !== "web" ? copy : `${copy} (${keyLabel("⌘⇧C", isMac())})`} />;
}

/**
 * A PR opened from a link that the list doesn't hold (invariant 462): drawn at once from what Follow-up knows (its
 * repository and number, a title a hover's read already holds), Open on GitHub (or Graphite) in its head from the first
 * frame, and its read's progress in the body, whose reserved row shows the same button after FALLBACK_MS or at once on
 * a failed read. Once the read is in, the page's own pane (PrPane) with the list row the read carries (`linkedRow`);
 * a closed PR, which has no row, its title, state and detail.
 */
function LinkedPane({ ctx, room, target, logins, width, phone, onSwitch, onClose, copyPulse = 0 }: { ctx: RowCtx; room?: { full: boolean; setFull: (full: boolean) => void }; target: PrLinkTarget; logins: readonly string[]; width: number; phone: boolean; onSwitch: (key: string) => void; onClose?: () => void; copyPulse?: number }) {
  const { theme, now } = ctx; const c = theme.colors; const t = text(c, phone); const tr = useText();
  const subject: PrSubject = { key: target.key, repo: target.repo, number: target.number, url: target.url, headSha: "", updatedAt: 0 };
  const description = useDescription(subject);
    const [waited, setWaited] = useState(false);
  useEffect(() => { setWaited(false); const id = setTimeout(() => setWaited(true), FALLBACK_MS); return () => clearTimeout(id); }, [target.key]);
  const d = description.detail;
  // Before its read nobody knows whether its repository ships through Graphite, a Graphite link to it included: its forge alone.
  const [own] = prSites({ ...target, url: prUrl(target.repo, target.number) }), forge = d?.issue ? { ...own!, url: d.issue } : own!;
  const back = !phone && canGoBack();
  // The number is an issue's: its title and words, as its preview shows them, and the way to it on GitHub.
  if (d?.issue) issues.add(target.key);
  if (d?.pr) return <PrPane ctx={ctx} room={room} row={linkedRow(d.pr, logins.length ? logins : d.logins ?? [], now)} width={width} phone={phone} onSwitch={onSwitch} onClose={onClose} read={description} back={back} copyPulse={copyPulse} />;
  const failed = !!description.error;
  const fallback = fallbackShown({ loaded: !!d, failed, waited: waited ? FALLBACK_MS : 0 });
  const ref = refOf(target.repo, target.number);
  const openForge = fallback || d?.issue ? <Button theme={theme} compact={phone} kind="secondary" icon="ExternalLink" title={`Open on ${forge.site}`} onPress={() => ctx.openLink(forge.url)} /> : null;
  // The head as PrPane draws it, from the first frame: its line, the title (a skeleton until read), then the author line
  // and the actions row in skeleton, whose place takes the forge button after FALLBACK_MS (invariant 807).
  return <View testID="follow-up-pr-linked" style={{ flex: 1, minWidth: 0, backgroundColor: c.surface0 }}>
    <View style={{ gap: 8, paddingHorizontal: phone ? 16 : 20, paddingTop: phone ? 12 : 16, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: c.border }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        {back && <BackButton theme={theme} />}
        <Icon name={d?.issue ? "CircleDot" : prGlyph(d)} size={13} color={c.foregroundMuted} />
        <Text style={[t.meta, { flexShrink: 1 }]}>{`${target.repo} ${refOf(target.repo, target.number)}`}</Text>
        <View style={{ flex: 1 }} />
        <PrSites theme={theme} compact={phone} sites={[forge]} openLink={ctx.openLink} />
        <PaneCopyLink theme={theme} compact={phone} links={keyCopyLinks(target.key) ?? { url: d?.issue ?? target.url, github: null }} prKey={target.key} pulse={copyPulse} />
        {onClose && <IconButton theme={theme} icon="X" label="Close the pane (Esc)" onPress={onClose} />}
      </View>
      {d ? <>
        <PrHeadline theme={theme} compact={phone} p={null} title={d.title ?? `${changeNoun([target.repo]).One} ${ref}`} now={now} detail={d} />
        {d.state === "CLOSED" && <Text style={[t.meta, { fontWeight: "600" }]}>Closed</Text>}
        {d.issue && <View style={{ alignItems: "flex-start" }}>{openForge}</View>}
      </> : <PaneHeadSkeleton theme={theme} compact={phone} title actions={!phone || fallback} action={openForge} waiting={!phone && !!ctx.waitingForPr?.(target.key)} />}
    </View>
    {d ? <ScrollView style={[STABLE_GUTTER, { flex: 1 }]} contentContainerStyle={{ paddingHorizontal: phone ? 16 : 20, paddingTop: 14, paddingBottom: 48 }}>
      <PrDetailBody ctx={ctx} s={subject} description={description} initialWidth={width - (phone ? 32 : 40)} facts={() => null} />
    </ScrollView>
      : failed ? <View testID="follow-up-pr-failed" style={{ paddingHorizontal: phone ? 16 : 20, paddingTop: 14, gap: 10, alignItems: "flex-start" }}>
        <Text style={[t.body, { color: c.statusDanger }]}>{`Couldn't read ${ref}: ${errorText(description.error)}`}</Text>
        {description.retry && <Button theme={theme} compact={phone} kind="secondary" icon="RotateCw" title={tr("common.retry")} onPress={description.retry} />}
      </View>
      : <View style={{ paddingHorizontal: phone ? 16 : 20, paddingTop: 14 }}>
        <DescriptionSkeleton theme={theme} compact={phone} wide={!phone && width - 40 >= 680} label={`Reading ${ref} from ${changeNoun([target.repo]).site}`} />
      </View>}
  </View>;
}
