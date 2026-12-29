import { GROUP_TITLE, HOME_GROUPS, groupLines, quietFolds, type HomeGroupId, type HomeModel, type Workstream } from "./home";
import type { ArrangedHome } from "./home-arrange";
import { rowHit, type OmniboxItem, type RowHit, type SearchHit, type WorkspaceItem } from "./search";

/**
 * What HomeList draws, in order: one entry per row, header, fold and line (client/home-list.tsx). Pure, so the keyboard
 * walk's order (walkOrder, shared/list-keys.ts) is testable: it is exactly the rows drawn.
 */
export const QUIET_PAGE = 20;
/** Updates show this many rows, then "N more" (invariant 281): a day of news costs three rows, not twelve. */
export const UPDATES_SHOWN = 3;
/** The pages key that unfolds the Updates group. */
export const UPDATES_MORE = "__updates__";
export const BRIEF_KEY = "brief";
export const OVERSEER_KEY = "overseer";
export type Entry =
  | { type: "overseer"; key: string; pinned?: boolean }
  /** `rows`: the Updates header's rows, for its Read all (each row's own Read). */
  | { type: "header"; key: string; group: HomeGroupId; /** The fold this header toggles when it isn't its group's (the "to archive" filter). */ fold?: string; title: string; /** null: no number (Needs you holding only the invite, which counts nowhere). */ count: number | null; open: boolean; rows?: readonly Workstream[];
    /** Drawn only to hold the current row a filter hides (`here: "filtered"`): no count, nothing to fold. */
    holds?: true }
  /** Pinned, or a project under Grouping › Project: a quiet header like Paseo's sidebar sections. */
  | { type: "section"; key: string; title: string; count: number | null; open: boolean; project: string | null }
  /**
   * `here`: the current row where the list would otherwise hide it (the-current-row-is-always-drawn): "folded" under a
   * closed group, project, Quiet fold, page or the backlog line; "filtered" where Display's filters drop it.
   */
  | { type: "row"; key: string; s: Workstream; hit?: RowHit | null; here?: "folded" | "filtered" }
  | { type: "fold"; key: string; project: string; count: number; archivable: number; open: boolean }
  | { type: "more"; key: string; project: string; left: number }
  | { type: "result"; key: string; item: WorkspaceItem; index: number; s: Workstream; hit: RowHit; archived: boolean }
  | { type: "ask"; key: string; ask: string; index: number }
  | { type: "label"; key: string; text: string }
  | { type: "hold"; key: string; text: string }
  | { type: "empty"; key: string }
  | { type: "slot"; key: string }
  /** Decision Q8's raised Linear issues, first in Needs you (client/brief-since.tsx RaisedRows). */
  | { type: "raised"; key: string }
  | { type: "suggested"; key: string }
  /** A fresh install's backlog: one Needs-you line for every workspace whose only ask is it; open, their rows follow. */
  | { type: "backlog"; key: string; repairs: number; workspaces: number; open: boolean };

/** The backlog line's fold key (in `openProjects`, like a Quiet project's). */
export const BACKLOG_KEY = "backlog";
/** "12 repairs waiting for your OK": the backlog line's words. */
export const backlogTitle = (repairs: number) => `${repairs} repair${repairs === 1 ? "" : "s"} waiting for your OK`;
export const backlogLine = (workspaces: number) => `In ${workspaces} workspace${workspaces === 1 ? "" : "s"} · there when Auto-send turned on, so each waits for your Send`;

/** The line under an open Older header (briefs-from-closed-agents). */
export const OLDER_NOTE = "Closed agents with nothing new for 3 days. A row comes back when its agent runs again.";

/** A search hit on a workspace Follow-up has archived: a muted row with the Archive glyph, reading "Archived". */
export function archivedRow(hit: SearchHit): Workstream {
  return { key: hit.key, agentId: null, workspaceId: hit.key.startsWith("ws:") ? hit.key.slice(3) : null, title: hit.title, agent: null, project: null, group: "quiet", tier: null,
    icon: "Archive", tone: "muted", line: "Archived", word: null, badges: [], pr: null, at: null, readyToArchive: false, sig: `archived:${hit.key}` } as unknown as Workstream;
}

export type HomeFilter = HomeGroupId | "archivable";
/** The "to archive" filter's fold, kept apart from Quiet's. */
export const ARCHIVABLE_FOLD = "archivable";

export type ListEntriesInput = {
  model: HomeModel; closed: Set<string>; openProjects: Set<string>; pages: Record<string, number>;
  results: OmniboxItem[] | null | undefined; hits: Map<string, SearchHit> | null; filter: HomeFilter | null; overseer: boolean; touch: boolean; afterNeeds: boolean;
  /** Rows to draw last in Needs you (the archive review, the sources invite). `asks`: one of them is no mere suggestion, so a list with no Needs you header ends with them. */
  suggested?: boolean | "asks";
  /** The raised slot has a row that counts nowhere: the slot is drawn even at zero. */
  uncounted?: boolean;
  /**
   * The Display arrangement (shared/home-arrange.ts): Pinned, then status groups, projects or one flat list. Ignored
   * by a search's results; a status filter lists its group from `byGroup` (pinned rows included, filters kept).
   */
  arranged?: ArrangedHome | null;
  /**
   * The sidebar view's filter (every-home-list-pins-the-overseer): its Overseer row, kept only when the query is about
   * it, stays first above the results. Home's search has none (its ask row stands for the Overseer).
   */
  overseerInResults?: boolean;
  /**
   * The current row's key (the sidebar view: the open chat's row; Home: the selected row). The-current-row-is-always-
   * drawn: a fold, a page, Updates' cap or Display's filters never hide it; it shows where it would sit, under its
   * closed header or quietly among the rows a filter kept. A search's results and a status filter list only what was
   * asked for, so neither adds it.
   */
  current?: string | null;
};
export function listEntries(input: ListEntriesInput): Entry[] {
  const out = drawEntries(input);
  const { current, model, results, hits, filter } = input;
  if (!current || results || hits || filter) return quotaHintOnce(out);
  const s = model.byKey.get(current);
  if (!s || out.some(e => e.type === "row" && e.key === current)) return quotaHintOnce(out);
  return quotaHintOnce(placeFiltered(out, s, model, input.arranged ?? null));
}

/**
 * Invariant 494: the Smart Session line says the same thing on every quota-waiting row, so a group draws it once, on
 * its first quota row of each kind (readme or settings); the rest of that group's quota rows go without it. A header,
 * section or label starts a new group. A search's results are one group.
 */
export function quotaHintOnce(entries: Entry[]): Entry[] {
  let seen = new Set<string>();
  let changed = false;
  const out = entries.map(e => {
    if (e.type === "header" || e.type === "section" || e.type === "label") { seen = new Set(); return e; }
    if (e.type !== "row" && e.type !== "result") return e;
    const hint = e.s.quotaHint;
    if (!hint) return e;
    if (!seen.has(hint)) { seen.add(hint); return e; }
    changed = true;
    const { quotaHint: _, ...rest } = e.s;
    return { ...e, s: { ...rest, sig: `${e.s.sig}\u0001once` } };
  });
  return changed ? out : entries;
}

/**
 * Where a row Display's filters hide would sit: among its group's (or project's) rows in the list's order, under a
 * header that holds it alone when the filters left its group empty. Grouping › None: among every row, in order.
 */
function placeFiltered(out: Entry[], s: Workstream, model: HomeModel, arranged: ArrangedHome | null): Entry[] {
  const order = new Map(model.groups.flatMap(g => g.items).map((x, i) => [x.key, i] as const));
  const mine = order.get(s.key) ?? Infinity;
  const row: Entry = { type: "row", key: s.key, s, hit: null, here: "filtered" };
  const list = [...out];
  const grouping = arranged && arranged.sections.some(x => x.kind !== "group") ? arranged.sections.some(x => x.kind === "project") ? "project" : "none" : "status";
  const isHead = (e: Entry) => e.type === "header" || (e.type === "section" && e.key !== "h:pinned");
  const after = (e: Entry) => e.type === "row" && (order.get(e.key) ?? -1) > mine;
  // Skip Pinned: its rows keep their own order and its section is no place for an unpinned row.
  const start = (() => { const p = list.findIndex(e => e.key === "h:pinned"); if (p < 0) return 0; const next = list.findIndex((e, i) => i > p && isHead(e)); return next < 0 ? list.length : next; })();
  if (grouping === "none") {
    const at = list.findIndex((e, i) => i >= start && after(e));
    list.splice(at < 0 ? list.length : at, 0, row);
    return list;
  }
  // Quiet folds per project (quietFolds): its block is its project's fold, when the filters left that fold a row.
  const fold = s.group === "quiet" && grouping === "status" ? list.findIndex(e => e.type === "fold" && e.project === (s.project ?? "Other")) : -1;
  if (fold >= 0) {
    const end = list.findIndex((e, i) => i > fold && (isHead(e) || e.type === "fold"));
    const stop = end < 0 ? list.length : end;
    const at = list.findIndex((e, i) => i > fold && i < stop && after(e));
    list.splice(at < 0 ? (list[stop - 1]?.type === "more" ? stop - 1 : stop) : at, 0, row);
    return list;
  }
  const headKey = grouping === "project" ? `h:project:${s.project ?? "Other"}` : `h:${s.group}`;
  const head = list.findIndex(e => e.key === headKey);
  if (head >= 0) {
    const end = list.findIndex((e, i) => i > head && isHead(e));
    const stop = end < 0 ? list.length : end;
    const at = list.findIndex((e, i) => i > head && i < stop && after(e));
    list.splice(at < 0 ? stop : at, 0, row);
    return list;
  }
  const holder: Entry = grouping === "project"
    ? { type: "section", key: headKey, title: s.project ?? "Other", count: null, open: true, project: null }
    : { type: "header", key: headKey, group: s.group, title: GROUP_TITLE[s.group], count: 0, open: true, holds: true };
  // Status groups keep Home's order; a project with nothing else shown goes last.
  const rank = HOME_GROUPS.indexOf(s.group);
  const before = grouping === "status" ? list.findIndex((e, i) => i >= start && e.type === "header" && HOME_GROUPS.indexOf(e.group) > rank) : -1;
  list.splice(before < 0 ? list.length : before, 0, holder, row);
  return list;
}

function drawEntries({ model, closed, openProjects, pages, results, hits, filter, overseer, touch, afterNeeds, suggested = false, uncounted = false, arranged = null, overseerInResults = false, current = null }: ListEntriesInput): Entry[] {
  const out: Entry[] = [];
  // the-current-row-is-always-drawn: a fold, page or cap that hides the current row still draws it.
  const live = !results && !hits && !filter ? current : null;
  const folded = (items: readonly Workstream[]) => { const s = live ? items.find(x => x.key === live) : undefined; if (s) out.push({ type: "row", key: s.key, s, hit: null, here: "folded" }); };
  if (results) {
    // Search ignores the sort and the groups: ranked by match, archived ones last under their own label.
    let archivedShown = false;
    if (overseer && overseerInResults) out.push({ type: "overseer", key: OVERSEER_KEY });
    results.forEach((item, index) => {
      if (item.ask !== undefined) {
        // The ask row closes the list; with no match it follows the "no match" line.
        if (index === 0) out.push({ type: "label", key: "l:none", text: "No workspace, branch or PR matches." });
        out.push({ type: "ask", key: item.key, ask: item.ask, index });
        return;
      }
      if (item.hit.group === "archived" && !archivedShown) { archivedShown = true; out.push({ type: "label", key: "l:archived", text: "Archived" }); }
      const live = model.byKey.get(item.key);
      const s = live ?? archivedRow(item.hit);
      out.push({ type: "result", key: `r:${item.provider}:${item.key}`, item, index, s, hit: rowHit(item.hit, s), archived: !live });
    });
    if (!results.length && !out.length) out.push({ type: "label", key: "l:none", text: "No workspace, branch or PR matches." });
    return out;
  }
  const arrange = filter ? null : arranged;
  const hitOf = (s: Workstream) => { const h = hits?.get(s.key); return h ? rowHit(h, s) : null; };
  if (filter === "archivable") {
    const source = arranged ? arranged.byGroup : model.groups;
    const rows = source.flatMap(g => g.items).filter(s => s.readyToArchive);
    // Its own fold key: drawn as Quiet's header, it once folded Quiet for good (#727).
    const open = !!hits || !closed.has(ARCHIVABLE_FOLD);
    // Its header carries Archive N on every screen (finished workspaces leave): a phone draws it too, open.
    out.push({ type: "header", key: "h:archivable", group: "quiet", fold: ARCHIVABLE_FOLD, title: "Ready to archive", count: rows.length, open: open || touch, rows });
    if (open || touch) for (const s of rows) out.push({ type: "row", key: s.key, s, hit: hitOf(s) });
    else folded(rows);
    if (hits && !out.some(e => e.type === "row")) out.push({ type: "label", key: "l:none", text: "No workspace matches." });
    else if (!hits && !rows.length) out.push({ type: "label", key: "l:empty", text: "Nothing ready to archive right now." });
    return out;
  }
  // Pinned: the Overseer first, then pinned workspaces' rows. With nothing pinned (or a host without pins), the
  // Overseer stays on top on its own, as before pins.
  if (arrange?.pinned?.length) {
    out.push({ type: "section", key: "h:pinned", title: "Pinned", count: null, open: true, project: null });
    if (overseer) out.push({ type: "overseer", key: OVERSEER_KEY, pinned: true });
    for (const s of arrange.pinned) out.push({ type: "row", key: s.key, s, hit: hitOf(s) });
  } else if (overseer && !filter) out.push({ type: "overseer", key: OVERSEER_KEY });
  // Raised issues (Q8) are Needs-you items with no workspace row: they open the group, or make it when it has no rows.
  const raised = model.raised ?? 0;
  const slot = !hits && (raised > 0 || uncounted);
  if (arrange && arrange.sections.some(x => x.kind !== "group")) {
    // No Needs you header here: what has no row of its own leads the list.
    if (slot) out.push({ type: "raised", key: "s:raised" });
    for (const x of arrange.sections) {
      const open = !!hits || !closed.has(x.key);
      if (x.kind === "project") out.push({ type: "section", key: `h:${x.key}`, title: x.title, count: x.count, open, project: x.title });
      if (!open && x.kind === "project") { folded(x.items); continue; }
      for (const s of x.items) out.push({ type: "row", key: s.key, s, hit: hitOf(s) });
    }
    if (suggested === "asks" && !hits) out.push({ type: "suggested", key: "s:suggested" });
    if (hits && !out.some(e => e.type === "row")) out.push({ type: "label", key: "l:none", text: "No workspace matches." });
    else if (!out.some(e => e.type === "row")) out.push(arrange.hidden ? { type: "label", key: "l:filtered", text: "No workspace matches these filters." } : { type: "empty", key: "l:nothing" });
    return out;
  }
  // A status filter lists its group whole (pinned rows included) but keeps what Display's filters hide hidden, so
  // the badge's count is the rows shown.
  const base = filter && arranged ? arranged.byGroup.map(g => ({ ...g, count: groupLines(g.items) }))
    : arrange ? arrange.sections.map(x => ({ id: x.group!, title: x.title, items: x.items, count: x.count })) : model.groups.map(g => ({ ...g, count: groupLines(g.items) }));
  const suggest = suggested && !hits;
  const groups = (raised || slot || suggest) && !base.some(g => g.id === "needs") ? [{ id: "needs" as const, title: GROUP_TITLE.needs, items: [] as Workstream[], count: 0 }, ...base] : base;
  for (const g of groups) {
    if (filter && g.id !== filter) continue;
    const open = !!filter || !!hits || !closed.has(g.id);
    const extra = g.id === "needs" && !hits ? raised : 0;
    // Phones with one group filtered: the chip above already says "N Needs you ×"; no header repeating it.
    if (!(touch && filter)) out.push({ type: "header", key: `h:${g.id}`, group: g.id, title: g.title, count: g.id === "needs" && (suggest || slot) && !(g.count + extra) ? null : g.count + extra, open, ...(g.id === "updates" ? { rows: g.items } : {}) });
    if (!open) { folded(g.items); if (g.id === "needs" && afterNeeds && !filter) out.push({ type: "slot", key: "s:afterNeeds" }); continue; }
    if (slot && g.id === "needs") out.push({ type: "raised", key: "s:raised" });
    // One hold line per machine, once, at the top of Sending (the model has it only while Sending has rows).
    if (g.id === "sending" && model.hold) out.push({ type: "hold", key: "l:hold", text: model.hold });
    // briefs-from-closed-agents: Older says why its rows are there, since their ages alone can't.
    if (g.id === "older") out.push({ type: "label", key: "l:older", text: OLDER_NOTE });
    if (g.id !== "quiet") {
      // A search shows its hits as rows; otherwise a fresh install's backlog is one line, its rows under it when open.
      const backlog = hits ? [] : g.items.filter(s => s.backlog);
      const rows = g.items.filter(s => !backlog.includes(s));
      // Updates fold after UPDATES_SHOWN ("N more") in the whole list; their own filter and a search list them all.
      const cap = g.id === "updates" && !filter && !hits && !pages[UPDATES_MORE] ? UPDATES_SHOWN : Infinity;
      for (const s of rows.slice(0, cap)) out.push({ type: "row", key: s.key, s, hit: hitOf(s) });
      folded(rows.slice(cap));
      if (rows.length > cap) out.push({ type: "more", key: "m:updates", project: UPDATES_MORE, left: rows.length - cap });
      if (backlog.length) {
        const bopen = openProjects.has(BACKLOG_KEY);
        out.push({ type: "backlog", key: "b:backlog", repairs: backlog.reduce((n, s) => n + (s.backlog ?? 0), 0), workspaces: backlog.length, open: bopen });
        if (bopen) for (const s of backlog) out.push({ type: "row", key: s.key, s, hit: null }); else folded(backlog);
      }
      if (g.id === "needs" && suggest) out.push({ type: "suggested", key: "s:suggested" });
      if (g.id === "needs" && afterNeeds && !filter) out.push({ type: "slot", key: "s:afterNeeds" });
      continue;
    }
    for (const f of quietFolds(g.items)) {
      const fopen = !!hits || openProjects.has(f.project);
      out.push({ type: "fold", key: `f:${f.project}`, project: f.project, count: f.items.length, archivable: f.archivable, open: fopen });
      if (!fopen) { folded(f.items); continue; }
      const shown = (pages[f.project] ?? 1) * QUIET_PAGE;
      for (const s of f.items.slice(0, shown)) out.push({ type: "row", key: s.key, s, hit: hitOf(s) });
      folded(f.items.slice(shown));
      if (f.items.length > shown) out.push({ type: "more", key: `m:${f.project}`, project: f.project, left: f.items.length - shown });
    }
  }
  // Nothing followed yet says so and how to start, instead of a blank list under the pinned rows (a first run lands here).
  if (hits && !out.some(e => e.type === "row")) out.push({ type: "label", key: "l:none", text: "No workspace matches." });
  // Only when the list has nothing at all: raised issues (Needs you's own rows) are something.
  else if (filter && !hits && !out.some(e => e.type === "row" || e.type === "fold" || e.type === "raised" || e.type === "suggested")) out.push({ type: "label", key: "l:empty", text: `Nothing in ${GROUP_TITLE[filter]} right now.` });
  else if (!filter && !hits && (arrange ? !arrange.sections.length && !arrange.pinned?.length : model.groups.every(g => !g.items.length)) && !raised && !slot) out.push(arrange?.hidden ? { type: "label", key: "l:filtered", text: "No workspace matches these filters." } : { type: "empty", key: "l:nothing" });
  return out;
}
