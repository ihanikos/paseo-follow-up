import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { useRoutedRpc as useRpc } from "./fleet";
import { useJoinedRpc } from "./joined-reads";
import { getRpc } from "../shared/contracts";
import type { LiveStore } from "./live";
import { useToast } from "@getpaseo/plugin/client/ui";
import { acceptWorkspace, detailFailure } from "./live-copies";
export { openRowCopy } from "./live-copies";
import { workspaceKey } from "./keys";
import type { Workspace } from "../shared/model";
import { pendingAnswers, pendingKey, settlePendingAnswers, subscribePendingAnswers } from "./pending-answers";
import { settledAnswers, withPendingAnswers } from "../shared/optimistic-answers";
import { pendingRemovals, settleRemovals, subscribePendingRemovals } from "./pending-removals";
import { settledRemovals, withPendingRemovals } from "../shared/optimistic-removals";
import { pendingPatches, settlePatches, subscribePendingPatches } from "./pending-patches";
import { settledPatches, withPendingPatches } from "../shared/optimistic-patches";
import { detailBehind, isArchivedEntry, newerReadStamps, provisionalWorkspace, splitReadStamps, type ListWorkspace } from "../shared/list";
import { onReviewerConfig, reviewerConfig } from "../shared/reviewers";
import { noReviewReposVersion, onNoReviewRepos } from "../shared/pr-workflow";

const none = () => () => {};
/** How long a workspace's last full read stays after its view closes, so reopening it in the app session draws at once. */
export const DETAIL_KEEP_MS = 30 * 60_000;

/**
 * True while the workspace view draws the list copy (the-view-draws-before-its-read): a section that shows a detail
 * field the list leaves out draws a skeleton row in its place, shaped like it, and fills in place when the read lands.
 */
export const DetailPending = createContext(false);
export const useDetailPending = () => useContext(DetailPending);

/**
 * One workspace in full for the panel, the larger view, the pill's popover and Home's open row (1.4.0; full since
 * 2.0.1). The client's shared live store holds every followed workspace in its LIST form only (shared/list.ts,
 * a-list-carries-only-what-lists-draw): what Home, the pill and the sidebar draw, without deployment evidence, task
 * evidence or question background. A surface that draws detail makes one small read of its own workspace on open,
 * never a poll; when the list copy changes after that read, it reads once more; a mutation's invalidation re-reads it.
 */
type GetReply = { workspace: Workspace | null; revision?: number; error: string | null };
/** One read of a workspace; its list form also reaches every live store (acceptWorkspace), so no surface keeps an older one. */
export async function readWorkspace(read: (input: { workspaceId: string }) => Promise<GetReply>, workspaceId: string): Promise<GetReply> {
  const reply = await read({ workspaceId });
  if (reply.workspace) {
    acceptWorkspace(reply.workspace, reply.revision);
    // The worker's copy settles answers it recorded, or that were answered or withdrawn elsewhere (answering-is-optimistic).
    const settled = settledAnswers(reply.workspace, pendingAnswers(), pendingKey);
    if (settled.length) settlePendingAnswers(settled);
    const gone = settledRemovals(reply.workspace, pendingRemovals());
    if (gone.length) settleRemovals(gone);
    settlePatches(settledPatches(reply.workspace, pendingPatches()));
  }
  return reply;
}

/**
 * The server's copy a failed answer is checked against (a-failed-send-reconciles-with-the-server, sendAnswerChecked):
 * one fresh read, which also settles what it shows recorded on every surface.
 */
export function useAnswerRead(): (workspaceId: string) => Promise<Workspace | null> {
  const read = useRpc(getRpc);
  return useCallback(async (workspaceId: string) => (await readWorkspace(read, workspaceId)).workspace, [read]);
}

/** What a read of one workspace follows: a live store, or a card's view of one. */
export type WorkspaceSource = Pick<LiveStore, "subscribe" | "get" | "revisionOf"> & Partial<Pick<LiveStore, "refresh">>;
export function useWorkspace(live: WorkspaceSource | undefined, workspaceId: string, options: { enabled?: boolean } = {}) {
  const enabled = (options.enabled ?? true) && !!workspaceId;
  const read = useJoinedRpc(getRpc);
  // The list copy only says when to read again: a change listed after this read re-reads once. By list revision
  // (a-delta-feed-heals-itself, invariant 290): another plugin's row or a dismissal moves no updatedAt, and the view
  // kept drawing a row the worker had dropped. An older worker sends no revision, and updatedAt decides.
  const listed = useSyncExternalStore(live?.subscribe ?? none, () => enabled ? live?.get(workspaceId) ?? null : null, () => null);
  const listedAt = listed?.updatedAt ?? null;
  const listedRevision = useSyncExternalStore(live?.subscribe ?? none, () => enabled ? live?.revisionOf?.(workspaceId) : undefined, () => undefined);
  // The last full read stays for the app session's reopen (DETAIL_KEEP_MS): opening the workspace again draws it at
  // once and reads in the background (stale-while-revalidate), never a poll.
  const query = useQuery({ queryKey: workspaceKey(workspaceId), queryFn: () => readWorkspace(read, workspaceId), enabled, staleTime: 15_000, gcTime: DETAIL_KEEP_MS, refetchOnWindowFocus: false });
  const readAt = query.data?.workspace?.updatedAt ?? null;
  const readRevision = query.data?.workspace ? query.data.revision : undefined;
  const { refetch, isFetching } = query;
  useEffect(() => {
    if (enabled && !isFetching && query.data?.workspace && detailBehind({ listedRevision, readRevision, listedAt, readAt })) void refetch();
  }, [enabled, listedAt, readAt, listedRevision, readRevision, isFetching, refetch]); // eslint-disable-line react-hooks/exhaustive-deps
  // answering-is-optimistic: the full copy reads the developer's answers in flight as answered, as the list store does.
  const pending = useSyncExternalStore(subscribePendingAnswers, pendingAnswers, pendingAnswers);
  const read$ = enabled ? query.data?.workspace ?? null : null;
  // Read stamps (when each PR was last checked) come from the list copy, pushed by the feed after a read lands, so a
  // newer check never needs this workspace read again (invariant 150, opening-reads-the-workspace-once).
  const stamps = useMemo(() => listed ? splitReadStamps(listed).stamps : null, [listed]);
  // every-remove-is-instant: and its removals in flight, so a removed card or dismissed item is gone on the click.
  const removed = useSyncExternalStore(subscribePendingRemovals, pendingRemovals, pendingRemovals);
  // a-click-draws-in-its-frame: and its patches in flight, so a row-menu move or the Auto-send switch draws on the click.
  const patched = useSyncExternalStore(subscribePendingPatches, pendingPatches, pendingPatches);
  const base = useMemo(() => read$ && newerReadStamps(withPendingPatches(withPendingRemovals(withPendingAnswers(read$, pending, pendingKey), removed), patched), stamps), [read$, pending, removed, patched, stamps]);
  // Needs you is computed with the reviewer lists (shared/reviewers.ts, shared/pr-workflow.ts): when they change, the
  // copy already read is drawn again as a new object, so what was memoised on it is computed again, with no read.
  // Anything else keeps the object (a list push with no newer stamp redraws nothing).
  const reviewers = useSyncExternalStore(onReviewerConfig, reviewerConfig, reviewerConfig);
  const noReview = useSyncExternalStore(onNoReviewRepos, noReviewReposVersion, noReviewReposVersion);
  const drawn = useRef<{ base: Workspace | null; reviewers: unknown; noReview: unknown; out: Workspace | null } | null>(null);
  const workspace = useMemo(() => {
    const last = drawn.current;
    const out = !base || !last || last.base !== base ? base : last.reviewers !== reviewers || last.noReview !== noReview ? { ...base } : last.out;
    drawn.current = { base, reviewers, noReview, out };
    return out;
  }, [base, reviewers, noReview]);
  // the-view-draws-before-its-read: until the first full read answers, the view draws the list copy in full shape.
  const firstFrame = useMemo(() => !base && listed && !isArchivedEntry(listed) ? provisionalWorkspace(listed as ListWorkspace) : null, [base, listed]);
  return {
    workspace,
    /** What the workspace view draws: the full read, else the list copy shaped as one (`partial` says which). */
    shown: workspace ?? firstFrame,
    /** `shown` is the list copy: detail (task notes, the next message, sheets) waits for the read. */
    partial: !workspace && !!firstFrame,
    /** Why there is no workspace to show: the read failed or found none (null while reading, or when disabled). */
    failure: detailFailure({ enabled, workspace, error: query.error, reply: query.data }),
    /** Nothing to show yet: the read hasn't answered and the list has no copy. */
    pending: !workspace && !firstFrame && query.isPending && enabled,
    error: query.error,
    loadError: query.data?.error ?? null,
    refetching: query.isRefetching,
    refetch: () => { live?.refresh?.(); return query.refetch(); },
  };
}

/**
 * A sheet that waits for the full read (PR sheet, question sheet): opened while reading, it appears when the read
 * answers; if the read fails, Follow-up's error toast says so and the request closes, instead of a click doing nothing. `what`: the
 * words before the reason.
 */
export function useDetailGate(failure: string | null, open: boolean, close: () => void, what = "Couldn't open it"): void {
  const toast = useToast();
  useEffect(() => {
    if (open && failure) { toast.error(`${what}: ${failure}`); close(); }
  }, [open, failure]); // eslint-disable-line react-hooks/exhaustive-deps
}
