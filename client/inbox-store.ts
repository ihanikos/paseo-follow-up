import { countNow } from "./count-pace";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { dismissRpc, inboxActRpc, inboxFeed, inboxListRpc } from "../shared/contracts";
import { openFeed, type Feed } from "./feeds";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import { NO_SUBAGENTS, withoutWithdrawnAsks, type InboxRow } from "../shared/inbox";
import type { Question } from "../shared/questions";
import { withSettledBrief } from "../shared/optimistic-answers";
import { endedFactAgents, heldFollows, settledFollows, withoutEndedFacts } from "../shared/optimistic-patches";
import { pendingPatches, settlePatches, subscribePendingPatches } from "./pending-patches";
import { onNoReviewRepos, setHandedBackPrs } from "../shared/pr-workflow";
import { subscribeDisplay } from "./display-store";
import { onVisible, whileVisible } from "./visibility";
import { createDoneWindows } from "./done-windows";
import { recallLastKnown, registerLastKnown } from "./last-known";
import { textNow } from "./i18n";
import { tellError } from "./toast-store";

type List = RpcOutput<typeof inboxListRpc>;
/**
 * The last sign-off or Later on this client, for the Undo bar and the pill (6 s). A Later keeps each row's earlier
 * snooze so Undo can put it back at once, and `until` for the bar's wording.
 */
export type Recent = { agentIds: string[]; label: string; at: number; batch: boolean } & ({ kind: "sign_off" } | { kind: "later"; until: string; prev: Record<string, InboxRow["snooze"]> }
  /** A workspace's own Later (no agent flag): `restore` puts back the workspace snooze it replaced. */
  | { kind: "later_ws"; until: string; restore: () => Promise<void>; /** The Home row's key, where focus goes after Undo. */ key?: string });
/** `seqs`: of the rows that were on screen, for an agent this store holds no row of yet. */
type SignOffOptions = { muteTurn?: boolean; seqs?: Readonly<Record<string, number>> };
/**
 * The backstop poll. Changes arrive sooner by push: an agent's status or attention changing in Paseo's agent stream
 * calls `nudge` (1.4.0). Nothing polls while the app is hidden; it refreshes once on return.
 */
const POLL_MS = 15_000;
/** The rows of an inbox that is off or not read yet: one frozen list, so a reader memoizing on rows sees no change. */
const NO_ROWS = Object.freeze([]) as unknown as InboxRow[];

/**
 * One shared poll of the inbox for every surface on this client. Sign-offs apply optimistically;
 * while the host is unreachable they queue with the seq they were made against and replay on
 * reconnect. The daemon drops a replay whose agent moved on, and that agent is reported as
 * "came back while offline" rather than silently cleared.
 */
export function createInboxStore(client: PluginClientContext) {
  let data: List | null = null;
  /** The worker answered at least once (a kept list doesn't count). */
  let heard = false;
  /** `view()`'s cache; reset whenever `data` or the review modes change. */
  let shown: { rows: InboxRow[]; overseer: InboxRow | null } | null = null;
  let offlineSince: number | null = null;
  let failures = 0;
  let version = 0;
  let enabled = true;
  /** Agents with a sign-off or snooze on the wire. A second identical click (or a double-mounted popover) is dropped. */
  const inflight = new Set<string>();
  let pending: { agentId: string; seq: number }[] = [];
  /** Sign-offs still waiting when their rows were taken back: sent once this host's own list names their agent. */
  let aside: { agentId: string; seq: number }[] = [];
  let cameBack: string[] = [];
  let recent: Recent | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const listeners = new Set<() => void>();
  /** What the worker sent. */
  const fed = () => { version++; for (const l of listeners) l(); };
  /** What the developer did here: the sidebar's count follows at once (the-sidebar-count-wakes-once-per-burst). */
  const emit = () => { fed(); countNow(); };
  const dones = createDoneWindows(emit);
  const rpcList = (): Promise<List> => client.rpc(inboxListRpc, data?.etag ? { etag: data.etag } : {});
  const act = (input: RpcInput<typeof inboxActRpc>) => client.rpc(inboxActRpc, input);

  // a-client-restart-never-blanks-follow-up (invariant 213): the last client's rows draw the first frame. Kept without
  // its etag, so the first read is never answered "unchanged" against it; the feed's first event replaces it.
  // On the phone the records arrive a moment later (invariant 873): drawn then, unless the worker answered first.
  const seedKept = (kept: List) => { data = { ...kept, etag: undefined }; setHandedBackPrs(kept.handedBack ?? []); };
  const recalled = recallLastKnown("inbox", inboxListRpc.output, kept => { if (stopped || data) return; seedKept(kept); fed(); },
    () => { if (stopped || heard) return; data = null; shown = null; aside = [...aside, ...pending]; pending = []; setHandedBackPrs([]); fed(); });
  if (recalled.value) seedKept(recalled.value);
  const offKeep = registerLastKnown("inbox", () => data ? { ...data, etag: undefined, unchanged: undefined } : null);

  let feed: Feed | null = null;
  const pushed = () => feed?.live === true;
  /** Sign-offs queued while the worker was unreachable go out before the next read. */
  const flush = async () => {
    if (!pending.length) return;
    const queued = pending; pending = [];
    try {
      const result = await act({ action: "sign_off", agentIds: queued.map(p => p.agentId), seqs: Object.fromEntries(queued.map(p => [p.agentId, p.seq])) });
      cameBack = [...cameBack, ...result.results.filter(r => r.cameBack).map(r => r.agentId)];
      refuse(result.results, "read");
    } catch (error) { pending = [...queued, ...pending]; throw error; }
  };
  /** Stop followings in flight whose agents this inbox has had a row of. */
  let held: ReadonlySet<string> = new Set();
  const apply = (next: List) => {
      // Nothing changed since the answer this store holds: keep it, and only re-render if we were offline.
      if (next.unchanged && data) { if (offlineSince !== null || failures) { offlineSince = null; failures = 0; fed(); } return; }
      // Remembered before the rows change: only an inbox that had a Stop following's agents settles it (another host's never had them).
      const patches = pendingPatches();
      held = new Set([...held, ...heldFollows(patches, [...data?.rows ?? [], ...next.rows])].filter(k => k in patches));
      if (aside.length) {
        const ours = aside.filter(p => next.rows.some(r => r.agentId === p.agentId));
        dropRecent(aside.filter(p => !ours.includes(p)).map(p => p.agentId));
        pending = [...pending, ...ours]; aside = []; if (ours.length) void flush().catch(() => undefined);
      }
      data = next; heard = true; offlineSince = null; failures = 0; shown = null;
      // The worker's copy has moved on from a brief answered here (answered, or a newer one): nothing left to hold.
      if (answering.size) answering = new Map([...answering].filter(([id, at]) => next.rows.some(r => r.agentId === id && r.brief?.state === "open" && r.brief.at === at)));
      if (restoring.size) restoring = new Map([...restoring].filter(([id, h]) => next.rows.some(r => r.agentId === id && r.signedOffAt === h.signedOffAt)));
      setHandedBackPrs(next.handedBack ?? []);
      // A Stop following settles once the worker's rows no longer carry Follow-up's flags on its agents.
      settlePatches(settledFollows(patches, next.rows, held));
      // Rows signed off while offline stay hidden until the replay lands.
      fed();
  };
  // Paseo 0.15 polls the etag'd list; 0.16 gets it pushed (follow.inbox-feed) and polls nothing.
  const poll = async () => {
    try {
      await flush();
      const next = await rpcList();
      if (stopped || pushed()) return;
      apply(next);
    } catch {
      failures++;
      if (failures >= 2 && offlineSince === null) { offlineSince = Date.now(); fed(); }
    } finally { if (!stopped && !pushed()) { if (timer) clearTimeout(timer); timer = whileVisible(POLL_MS, () => void poll()); } }
  };
  /** After an action: the feed pushes the change by itself (only queued sign-offs go out); polling hosts read at once. */
  const refresh = () => { if (pushed()) { void flush().catch(() => undefined); return; } if (timer) clearTimeout(timer); void poll(); };
  let nudged: ReturnType<typeof setTimeout> | null = null;
  /** Something changed in Paseo: refresh soon, coalescing a burst of agent updates into one read. */
  const nudge = () => { if (nudged || stopped || pushed()) return; nudged = setTimeout(() => { nudged = null; refresh(); }, 750); };
  const unsubscribe = subscribeDisplay(values => {
    const on = values.enable_inbox !== false;
    if (on !== enabled) { enabled = on; emit(); if (on) refresh(); }
  });
  // The feed went down (the worker restarted): read now and poll until it is back.
  feed = openFeed(client, inboxFeed, {}, { event: next => { if (stopped) return; void flush().catch(() => undefined); apply(next); }, down: () => { if (timer) clearTimeout(timer); void poll(); }, up: () => { if (timer) clearTimeout(timer); timer = null; } });
  const offVisible = onVisible(refresh);
  // A repository flipping to No review (or back, on Undo) withdraws its add-reviewers asks on every surface at once.
  const offNoReview = onNoReviewRepos(() => { shown = null; emit(); });
  // a-click-draws-in-its-frame (invariant 1143): a Stop following in flight withdraws Follow-up's flags on its agents
  // at once, as the worker's next pass will (invariant 1142, client/pending-patches.ts).
  const offPatches = subscribePendingPatches(() => { shown = null; emit(); });
  if (!feed) void poll();

  /**
   * The rows every surface draws: the daemon's, minus add-reviewers asks for PRs the agent merges itself
   * (shared/inbox.ts withoutWithdrawnAsks). Cached per answer and per review-mode change, so selectors stay stable.
   */
  const ended = (r: InboxRow) => withoutEndedFacts([r], endedFactAgents(pendingPatches()))[0]!;
  const view = () => shown ??= { rows: (data?.rows ?? []).map(r => ended(restoredHere(answeredHere(settled(withoutWithdrawnAsks(r)))))), overseer: data?.overseer ? withoutWithdrawnAsks(data.overseer) : null };
  /** answering-is-optimistic: a row whose questions the developer answered reads as the server will make it (settleWith). */
  let workspaceOf: ((id: string) => { questions: readonly Pick<Question, "id" | "answer" | "closed">[] } | undefined) | null = null;
  const settled = (r: InboxRow): InboxRow => workspaceOf && r.workspaceId ? withSettledBrief(r, workspaceOf(r.workspaceId)) : r;
  /**
   * answering-is-optimistic: briefs the developer answered from a chat card (no question behind them) read as answered
   * until the worker's copy does, keyed by the brief's time so a newer brief is never hidden. A failed send lets go.
   */
  let answering = new Map<string, string | undefined>();
  // The answer goes out as the developer's message, which clears the flag (shared/inbox.ts, rule #11).
  const answeredHere = (r: InboxRow): InboxRow => r.brief?.state === "open" && answering.has(r.agentId) && answering.get(r.agentId) === r.brief.at ? { ...r, needs: null, snooze: null, brief: { ...r.brief, state: "answered" } } : r;
  /**
   * every-remove-is-instant: an agent's ask dismissed here keeps the row as it was (`dismissedFrom`), so its Undo puts it
   * back on the click. The restore holds while the worker's copy still shows the dismissal it undoes (same
   * `signedOffAt`), so a push sent before the Undo never takes it away; a refusal lets go.
   */
  const dismissedFrom = new Map<string, InboxRow>();
  let restoring = new Map<string, { from: InboxRow; signedOffAt: string | null | undefined }>();
  const restoredHere = (r: InboxRow): InboxRow => {
    const h = restoring.get(r.agentId);
    if (!h || r.signedOffAt !== h.signedOffAt) return r;
    // The dismissal's own marks go (server/inbox.ts undo); a brief that moved on since stays the worker's.
    const brief = r.brief && h.from.brief && r.brief.at === h.from.brief.at ? h.from.brief : r.brief;
    return { ...r, needs: h.from.needs, snooze: h.from.snooze, signedOffAt: h.from.signedOffAt, undoable: h.from.undoable, muteTurn: h.from.muteTurn, brief };
  };
  const patch = (agentIds: string[], change: (row: InboxRow) => InboxRow) => {
    if (!data) return;
    data = { ...data, rows: data.rows.map(r => agentIds.includes(r.agentId) ? change(r) : r) }; shown = null;
    emit();
  };
  const titleOf = (id: string) => { const r = data?.rows.find(x => x.agentId === id) ?? data?.unsorted?.find(x => x.agentId === id); return r ? r.workspaceTitle && r.multiRoot ? `${r.workspaceTitle} › ${r.title}` : r.workspaceTitle ?? r.title : "agent"; };

  const labelOf = (agentIds: string[]) => agentIds.length === 1 ? titleOf(agentIds[0]) : `${agentIds.length} agents`;

  function dropRecent(ids: readonly string[]) {
    if (!recent || !recent.agentIds.some(id => ids.includes(id))) return;
    const left = recent.agentIds.filter(id => !ids.includes(id));
    recent = left.length ? { ...recent, agentIds: left, label: labelOf(left), batch: recent.batch && left.length > 1 } : null;
  }
  const rowsOf = (agentIds: string[]) => new Map((data?.rows ?? []).filter(r => agentIds.includes(r.agentId)).map(r => [r.agentId, r]));
  /**
   * a-read-only-item-has-one-read (invariant 318): a Read or Later the worker refused puts the row back as it was and
   * says so, unless something new came meanwhile (`cameBack`): then the row just returns. A row the worker has sent
   * again since is left as sent. `before`/`drawn`: the row at the press and as the
   * press drew it.
   */
  function refuse(results: readonly { agentId: string; ok: boolean; cameBack: boolean }[], what: "read" | "later", before: ReadonlyMap<string, InboxRow> = new Map(), drawn: ReadonlyMap<string, InboxRow> = new Map()) {
    const ids = results.filter(r => !r.ok).map(r => r.agentId);
    if (!ids.length) return;
    const failed = results.filter(r => !r.ok && !r.cameBack).map(r => r.agentId), label = labelOf(failed);
    // The Undo keeps the ones that were done; the worker keeps a batch to undo only for more than one.
    dropRecent(ids);
    patch(ids, r => before.has(r.agentId) && drawn.get(r.agentId) === r ? before.get(r.agentId)! : r);
    if (failed.length) tellError(textNow()(what === "read" ? "needsYou.inbox.notRead" : "needsYou.inbox.notLater", { label }));
  }

  const signOffNow = async (agentIds: string[], options: SignOffOptions) => {
    const seqs: Record<string, number> = Object.fromEntries((data?.rows ?? []).filter(r => agentIds.includes(r.agentId)).map(r => [r.agentId, r.seq]));
    for (const id of agentIds) if (seqs[id] === undefined && options.seqs?.[id] !== undefined) seqs[id] = options.seqs[id];
    const at = new Date().toISOString(), before = rowsOf(agentIds);
    patch(agentIds, r => ({ ...r, needs: null, snooze: null, signedOffAt: at, undoable: true, muteTurn: !!options.muteTurn || r.muteTurn }));
    recent = { kind: "sign_off", agentIds, label: labelOf(agentIds), at: Date.now(), batch: agentIds.length > 1 };
    emit();
    const drawn = rowsOf(agentIds);
    try {
      const result = await act({ action: options.muteTurn ? "mute_turn" : "sign_off", agentIds, seqs });
      cameBack = [...cameBack, ...result.results.filter(r => r.cameBack).map(r => r.agentId)];
      refuse(result.results, "read", before, drawn);
    } catch {
      pending = [...pending.filter(p => !agentIds.includes(p.agentId)), ...agentIds.map(agentId => ({ agentId, seq: seqs[agentId] ?? 0 }))];
      return;
    }
    refresh();
  };

  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    version: () => version,
    enabled: () => enabled && (data?.enabled ?? true),
    data: () => data,
    heard: () => heard,
    // One empty list, never a fresh [] per call: readers memoize on it (Catch up's deck re-dealt every render).
    rows: () => (enabled && data?.enabled ? view().rows : NO_ROWS),
    /**
     * Every agent's subagent counts (invariant 316): apart from rows, which hold only flagged, running or signed-off
     * agents, so an idle main agent's "N subagents" stays. Not gated on the Needs-you inbox being on.
     */
    subagents: () => data?.subagents ?? NO_SUBAGENTS,
    /** The Overseer's own row: never in rows, never counted (1.4.0-beta.0). */
    overseer: () => view().overseer,
    offlineSince: () => offlineSince,
    cameBack: () => cameBack,
    clearCameBack() { cameBack = []; emit(); },
    recent: () => recent,
    clearRecent() { recent = null; emit(); },
    refresh,
    nudge,
    stop() { stopped = true; offKeep(); recalled.cancel(); feed?.stop(); offVisible(); offNoReview(); offPatches(); if (timer) clearTimeout(timer); if (nudged) clearTimeout(nudged); listeners.clear(); unsubscribe(); },

    /**
     * Dismiss an agent's ask (dismissing-anything-in-needs-you-sends-the-agent-nothing): it leaves Needs you at once and
     * the agent is sent nothing. The caller's toast carries Undo (`undo: true`), so no Undo bar here.
     */
    async dismiss(agentId: string, undo = false) {
      const row = data?.rows.find(r => r.agentId === agentId);
      if (!undo) {
        if (row) dismissedFrom.set(agentId, row);
        patch([agentId], r => ({ ...r, needs: null, snooze: null, signedOffAt: new Date().toISOString(), undoable: true })); emit();
      } else {
        const from = dismissedFrom.get(agentId);
        if (from && row) { restoring = new Map(restoring).set(agentId, { from, signedOffAt: row.signedOffAt }); shown = null; emit(); }
      }
      try { const out = await client.rpc(dismissRpc, { agentId, ...(undo ? { undo: true } : {}) }); if (undo) dismissedFrom.delete(agentId); return out; }
      catch (error) {
        if (undo && restoring.has(agentId)) { restoring = new Map(restoring); restoring.delete(agentId); shown = null; emit(); }
        // an-ask-action-shows-at-the-click: a refused dismiss puts the row back as it was (the toast says why).
        if (!undo && row && dismissedFrom.get(agentId) === row) { dismissedFrom.delete(agentId); patch([agentId], () => row); }
        throw error;
      }
      finally { refresh(); }
    },

    /** Sign off now; queue for replay when the host can't be reached. */
    async signOff(requested: string[], options: SignOffOptions = {}) {
      const agentIds = requested.filter(id => !inflight.has(id));
      if (!agentIds.length) return;
      for (const id of agentIds) inflight.add(id);
      try { await signOffNow(agentIds, options); } finally { for (const id of agentIds) inflight.delete(id); }
    },
    async snooze(requested: string[], until: string) {
      const agentIds = requested.filter(id => !inflight.has(id));
      if (!agentIds.length) return;
      for (const id of agentIds) inflight.add(id);
      try {
        // Only flagged rows take a Later (the daemon ignores the rest), so only they get an Undo.
        const flagged = (data?.rows ?? []).filter(r => agentIds.includes(r.agentId) && r.needs);
        const prev = Object.fromEntries(flagged.map(r => [r.agentId, r.snooze])), before = rowsOf(agentIds);
        patch(agentIds, r => ({ ...r, snooze: { until, at: new Date().toISOString() } }));
        if (flagged.length) recent = { kind: "later", agentIds: flagged.map(r => r.agentId), label: labelOf(flagged.map(r => r.agentId)), at: Date.now(), batch: false, until, prev };
        emit();
        const drawn = rowsOf(agentIds);
        refuse((await act({ action: "snooze", agentIds, until })).results, "later", before, drawn);
      } finally { for (const id of agentIds) inflight.delete(id); }
      refresh();
    },
    /** Bring back now: the rows leave Later for Needs you at once; the daemon confirms on the next read. */
    async unsnooze(requested: string[]) {
      const agentIds = requested.filter(id => !inflight.has(id));
      if (!agentIds.length) return;
      for (const id of agentIds) inflight.add(id);
      try {
        patch(agentIds, r => r.needs ? { ...r, snooze: null } : r);
        await act({ action: "unsnooze", agentIds });
      } finally { for (const id of agentIds) inflight.delete(id); }
      refresh();
    },
    /** A workspace Later, for the same Undo bar. */
    noteLater(label: string, until: string, restore: () => Promise<void>, key?: string) {
      recent = { kind: "later_ws", agentIds: [], label, at: Date.now(), batch: false, until, restore, key };
      emit();
    },
    /**
     * Read rows against the workspaces with the developer's answers overlaid (client/live.tsx): a row whose questions
     * are answered resolves on every surface at once. Emits only when a row actually reads differently.
     */
    settleWith(get: (workspaceId: string) => { questions: readonly Pick<Question, "id" | "answer" | "closed">[] } | undefined, subscribe: (listener: () => void) => () => void): () => void {
      workspaceOf = get; shown = null;
      const off = subscribe(() => {
        if (!shown) return;
        const before = shown.rows;
        shown = null;
        const after = view().rows;
        if (after.length !== before.length || after.some((r, i) => r.brief?.state !== before[i]?.brief?.state || r.needs !== before[i]?.needs)) fed();
      });
      emit();
      return () => { off(); workspaceOf = null; shown = null; };
    },
    /** A chat card's answer is on its way: its row reads as answered at once. Returns the rollback for a failed send. */
    holdAnswered(agentId: string): () => void {
      const at = data?.rows.find(r => r.agentId === agentId)?.brief?.at;
      answering = new Map(answering).set(agentId, at); shown = null; emit();
      return () => { if (!answering.has(agentId)) return; answering = new Map(answering); answering.delete(agentId); shown = null; emit(); };
    },
    /** Done's Undo windows (client/done-windows.ts): the pill says Done until that agent's toast ends. */
    noteDone: (agentId: string, cancel: () => void) => dones.note(agentId, cancel),
    endDone: (agentId: string) => dones.end(agentId),
    doneWindow: (agentId: string) => dones.has(agentId),
    async undo(agentIds?: string[]) {
      if (agentIds && dones.undo(agentIds)) return;
      if (!agentIds && recent?.kind === "later_ws") { const { restore } = recent; recent = null; emit(); await restore(); return; }
      const target = agentIds ?? recent?.agentIds ?? [];
      const batch = !agentIds && recent?.batch;
      // A Later's undo shows at once: each row gets its earlier snooze back before the daemon confirms.
      if (recent?.kind === "later") { const prev = recent.prev; patch(target.filter(id => id in prev), r => ({ ...r, snooze: prev[r.agentId] ?? null })); }
      recent = null;
      pending = pending.filter(p => !target.includes(p.agentId)); aside = aside.filter(p => !target.includes(p.agentId));
      emit();
      if (batch) await act({ action: "batch_undo" }); else if (target.length) await act({ action: "undo", agentIds: target });
      refresh();
    },
    async setFinishFlags(agentId: string, value: boolean) {
      patch([agentId], r => ({ ...r, enable_finish_flags: value }));
      await act({ action: "set_finish_flags", agentIds: [agentId], value }); refresh();
    },
    async unsortedSignOff(agentIds?: string[]) {
      if (data) { shown = null; data = { ...data, unsorted: agentIds ? data.unsorted?.filter(r => !agentIds.includes(r.agentId)) ?? null : null }; emit(); }
      await act({ action: "unsorted_sign_off", ...(agentIds ? { agentIds } : {}) }); refresh();
    },
    async unsortedFlag(agentIds: string[]) { await act({ action: "unsorted_flag", agentIds }); refresh(); },
    async batchUndo() { await act({ action: "batch_undo" }); refresh(); },
  };
}
export type InboxStore = ReturnType<typeof createInboxStore>;
