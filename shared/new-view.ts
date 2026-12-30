import type { CompassPick } from "./dispatch";
import { UNDO_WINDOW_MS, againSource, parseSource, undoable, type DispatchPlan, type DispatchRecord, type DispatchSources, type SourceKind, type SourceRoute } from "./dispatch";
import type { LinearIssue } from "./linear-issues";
import { issueId, issueOrg, mayBeSame, refsOf, startOf } from "./linear-queue";
import { NEW_WORK } from "./new-name";
import { imageLine, imagesWord, ourLine } from "./images";

/**
 * New's dialog, as pure data (client/new.tsx draws it; tests/new-view.test.ts pins it): the left list (My issues, a
 * pasted source, "Start from your words", "Search all of Linear"), which row is selected and what it sends to the
 * preview, the action bar (⌘↵, ⌥↵, More with ⌥⇧↵, or Open it), the toast that follows a dispatch and the keys.
 * new-never-switches-the-project-silently: a row whose project is unknown says "which project?", never a guess. It
 * says it in the row's muted meta: the one amber ask is the preview's "Which project for …?" card (or the phone dock).
 */

export type RowTone = "plain" | "open";
export type NewRow =
  | { kind: "issue"; id: string; key: string; title: string; icon: string; state: string; age: string; route: { text: string; tone: RowTone }; tag: string | null; taken: boolean;
    /** A Compass suggestion's reason line ("Dana: renewal call Thu"): it sorts first in My issues and says why. */
    reason?: string | null;
    /** What starts it, when it isn't in the list the key is read from: a suggestion's own link. */
    source?: string }
  /** The last row while some listed issues already have a workspace: "N issues already have a workspace", opens in place. */
  | { kind: "fold"; id: "taken"; count: number; open: boolean; title: string }
  | { kind: "pasted"; id: "pasted"; key: string; title: string; icon: string; sourceKind: SourceKind; raw: string }
  | { kind: "words"; id: "words"; title: string; raw: string; /** Only images on the task field: how many. */ images?: number }
  | { kind: "search"; id: "search"; query: string };

/** Lucide names for Linear's state types: in progress is the half circle (Contrast). */
export function stateIcon(stateType: string | null): string {
  switch (stateType) {
    case "started": return "Contrast";
    case "unstarted": return "Circle";
    case "backlog": case "triage": return "CircleDashed";
    case "completed": return "CircleCheck";
    case "canceled": return "CircleX";
    default: return "Circle";
  }
}
/** The client draws Linear with its own mark (`KindGlyph`); "Ticket" stands in where only a Lucide name fits. */
const KIND_ICON: Record<SourceKind, string> = { linear: "Ticket", issue: "CircleDot", pr: "GitPullRequest", link: "Link", text: "Type" };
export const kindIcon = (kind: SourceKind) => KIND_ICON[kind];

/** Action icons are stored kebab-case (data, shared/dispatch.ts ACTION_ICONS); Lucide's names are Pascal-case. */
export const actionIcon = (icon: string) => icon.split("-").map(w => w.charAt(0).toUpperCase() + w.slice(1)).join("");

/** "now", "5m", "2h", "3d", "4w": the list's age column. */
export function shortAge(iso: string | null, now: number): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(at)) return "";
  const m = Math.max(0, Math.floor((now - at) / 60_000));
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  return d < 14 ? `${d}d` : `${Math.floor(d / 7)}w`;
}

/** A row's "→ project": the project ↵ would use, "which project?" when New would ask, or the live workspace that has it. */
export function routeText(route: SourceRoute | undefined): { text: string; tone: RowTone } {
  if (route?.existing) return { text: `${route.existing.title} · ${route.existing.state === "tracked" ? "running" : "open"}`, tone: "open" };
  if (!route?.project) return { text: "→ which project?", tone: "plain" };
  return { text: `→ ${route.project}`, tone: "plain" };
}

function issueRow(issue: LinearIssue, routes: Record<string, SourceRoute>, now: number, tag: string | null = null): NewRow {
  return { kind: "issue", id: issue.key, key: issue.key, title: issue.title, icon: stateIcon(issue.stateType), state: issue.state ?? "", age: shortAge(issue.updatedAt, now), route: routeText(routes[issue.key]), tag, taken: !!routes[issue.key]?.existing, source: startOf(issue) };
}

/**
 * Compass's suggestions first in My issues, each with its reason line (design §7: no section of its own). A suggestion
 * already listed moves up and gains its reason; one not assigned to the developer joins while its note is live, with
 * the compass glyph. A listed issue of another organization with its key isn't it, taken or not: the suggestion is then a
 * row of its own. Urgent ones first (they're in Needs you too), then the rest in the server's order.
 */
function withSuggestions(rows: NewRow[], issues: readonly LinearIssue[], picks: readonly CompassPick[], routes: Record<string, SourceRoute>): NewRow[] {
  if (!picks.length) return rows;
  const refOf = refsOf([...issues, ...picks]), first: NewRow[] = [], moved = new Set<string>();
  for (const p of picks) {
    const issue = issues.find(i => mayBeSame(i, p) && !moved.has(i.key)), listed = issue && rows.find(r => r.id === issue.key);
    if (issue) { moved.add(issue.key); if (listed?.kind === "issue") first.push({ ...listed, reason: p.reason }); continue; }
    // A listed issue's route is its own, never another organization's issue's.
    const route = issues.some(i => i.key === p.key) ? undefined : routes[p.key];
    if (route?.existing) continue;
    first.push({ kind: "issue", id: refOf(p), key: p.key, title: p.title, icon: "MessagesSquare", state: "", age: "", route: routeText(route), tag: null, taken: false, reason: p.reason, source: startOf(p) });
  }
  return [...first, ...rows.filter(r => !moved.has(r.id))];
}

/** "1 issue already has a workspace", "3 issues already have a workspace": the fold's words. */
export const takenWords = (n: number) => n === 1 ? "1 issue already has a workspace" : `${n} issues already have a workspace`;

/** Startable rows, then (when some are taken) the fold, then the taken rows once it's open. */
function withFold(rows: NewRow[], taken: NewRow[], open: boolean): NewRow[] {
  if (!taken.length) return rows;
  return [...rows, { kind: "fold", id: "taken", count: taken.length, open, title: takenWords(taken.length) }, ...(open ? taken : [])];
}

/** Every word of the query in the key or title (case-insensitive). */
export function matchesQuery(issue: Pick<LinearIssue, "key" | "title">, query: string): boolean {
  const hay = `${issue.key} ${issue.title}`.toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every(w => hay.includes(w));
}

/**
 * The left list and its default selection for what's in the field (a-taken-issue-is-not-a-suggestion): My issues lists
 * only issues you could start. One a live workspace already has (`routes[key].existing`, the server's one predicate)
 * folds into a last row, "N issues already have a workspace", that opens in place (`foldOpen`); preselection and ↑/↓ reach a
 * taken row only once it's open. `empty`: the line above the fold when nothing is left to start (the fold right
 * under it says how many).
 * - Empty: My issues, the first startable preselected (the right pane is never empty while Linear is there).
 * - A Linear key or link that is in the list: that row, tagged "From your link" (no duplicate row).
 * - Any other link or key: a Pasted row on top, selected, then My issues.
 * - Words: the issues they match (the best preselected), "Start from your words" second (so ↵ on a half-typed word never
 *   starts a PR on that word unless nothing matches), then "Search all of Linear for “…”" last.
 */
export function newRows(sources: Pick<DispatchSources, "linear" | "routes" | "compass"> | null, query: string, now: number, foldOpen = false, /** Images on the task field: with nothing typed they are the task (an-image-alone-is-enough). */ images = 0): { rows: NewRow[]; selected: string | null; empty: string | null } {
  const issues = sources?.linear.issues ?? [];
  const routes = sources?.routes ?? {};
  const isTaken = (i: LinearIssue) => !!routes[i.key]?.existing;
  const split = (list: readonly LinearIssue[]) => ({ free: list.filter(i => !isTaken(i)).map(i => issueRow(i, routes, now)), taken: list.filter(isTaken).map(i => issueRow(i, routes, now)) });
  const q = query.trim();
  if (!q) {
    const { free: mine, taken } = split(issues);
    const free = withSuggestions(mine, issues, sources?.compass ?? [], routes);
    if (images) { const raw = imageLine("task", images); return { rows: [{ kind: "words", id: "words", title: "The agent reads the task from it.", raw, images }, ...withFold(free, taken, foldOpen)], selected: "words", empty: null }; }
    // All taken: the fold is selected, so ↵ opens it.
    return { rows: withFold(free, taken, foldOpen), selected: free[0]?.id ?? (taken.length ? "taken" : null), empty: !free.length && taken.length ? "Nothing new to start." : null };
  }
  const parsed = parseSource(q);
  if (parsed.kind !== "text") {
    // A listed issue with no link isn't known to be the link's.
    // A pasted link is never a suggestion: its row comes first and selected, taken or not (Open is then ↵).
    const listed = parsed.kind === "linear" ? issues.find(i => parsed.url ? issueId(i) === issueId({ key: parsed.key!, url: parsed.url }) : i.key.toUpperCase() === parsed.key!.toUpperCase()) : undefined;
    const { free, taken } = split(issues.filter(i => i !== listed));
    if (listed) return { rows: [issueRow(listed, routes, now, "From your link"), ...withFold(free, taken, foldOpen)], selected: listed.key, empty: null };
    const pasted: NewRow = { kind: "pasted", id: "pasted", key: parsed.key ?? q, title: parsed.kind === "link" ? q : parsed.key ?? q, icon: kindIcon(parsed.kind), sourceKind: parsed.kind, raw: q };
    return { rows: [pasted, ...withFold(free, taken, foldOpen)], selected: "pasted", empty: null };
  }
  const { free: matches, taken } = split(issues.filter(i => matchesQuery(i, q)));
  const words: NewRow = { kind: "words", id: "words", title: parsed.title, raw: q };
  const search: NewRow = { kind: "search", id: "search", query: q };
  // Search all of Linear stays above the fold, so opening it never pushes the search down.
  const rows = withFold(matches.length ? [matches[0], words, ...matches.slice(1), search] : [words, search], taken, foldOpen);
  return { rows, selected: rows[0].id, empty: null };
}

/** What a row sends to the preview (`source`); null for the search row, which runs a search instead. */
export function rowSource(row: NewRow | null | undefined): string | null {
  if (!row) return null;
  switch (row.kind) {
    case "issue": return row.source ?? row.key;
    case "pasted": case "words": return row.raw;
    default: return null;
  }
}

/** ↑/↓ over the rows (the search row is a row too: ↵ on it searches). */
export function moveSelection(rows: readonly NewRow[], selected: string | null, delta: 1 | -1): string | null {
  if (!rows.length) return null;
  const at = rows.findIndex(r => r.id === selected);
  const next = at < 0 ? 0 : Math.min(rows.length - 1, Math.max(0, at + delta));
  return rows[next].id;
}

// ---------- the action bar ----------

/** An action's chord: ⌘↵ the first (green) one, ⌥↵ the second, ⌥⇧↵ the third; the rest have none. */
export type ActionKey = "⌘↵" | "⌥↵" | "⌥⇧↵";
export type BarButton = { id: string; name: string; icon: string; key: ActionKey | null };
/** The chords in the bar's order (the first, the second, the third action). */
export const ACTION_KEYS: readonly ActionKey[] = ["⌘↵", "⌥↵", "⌥⇧↵"];
/** A chord as this platform writes it: "⌘↵ / ⌥↵ / ⌥⇧↵" on a Mac, "Ctrl ↵ / Alt ↵ / Alt ⇧↵" elsewhere. */
export const actionKeyLabel = (key: ActionKey, mac: boolean) => mac ? key : key.replace("⌘", "Ctrl ").replace("⌥", "Alt ");
export type Bar =
  | { kind: "actions"; primary: BarButton | null; second: BarButton | null; more: BarButton[]; disabled: string | null }
  /**
   * The source already has a live workspace: Open it is the one filled button (⌘↵); starting another uses the same
   * outlined actions (two, ⌥↵ and ⌥⇧↵, then More) under the same gate as ever: an unresolved project or a blocker
   * disables them.
   */
  | { kind: "existing"; workspaceId: string; title: string; others: BarButton[]; more: BarButton[]; disabled: string | null };

/**
 * The bar for a plan. Its order never changes (the first action is always ⌘↵, the green one; the second ⌥↵; the rest
 * under More, the third with ⌥⇧↵); an ambiguous project or any blocker disables every action and says why in one line.
 */
/** The bar's reason while the plan is still read: ActionRow draws its buttons' shapes instead (invariant 819). */
export const PLAN_READING = "Reading…";

export function actionBar(plan: Pick<DispatchPlan, "actions" | "where" | "blockers" | "existing"> | null): Bar {
  const buttons = (plan?.actions ?? []).map((a, i): BarButton => ({ id: a.id, name: a.name, icon: actionIcon(a.icon), key: ACTION_KEYS[i] ?? null }));
  const disabled = !plan ? PLAN_READING : plan.where.how === "ambiguous" ? "Pick a project first; the actions start there." : plan.blockers[0] ?? null;
  if (plan?.existing) {
    // Open it takes ⌘↵, so starting another takes the next two chords.
    const others = buttons.map((b, i) => ({ ...b, key: ACTION_KEYS[i + 1] ?? null }));
    return { kind: "existing", workspaceId: plan.existing.workspaceId, title: plan.existing.title, others: others.slice(0, 2), more: others.slice(2), disabled };
  }
  return { kind: "actions", primary: buttons[0] ?? null, second: buttons[1] ?? null, more: buttons.slice(2), disabled };
}

/**
 * The phone bar's line naming what the primary starts: "ACME-142 · acme/web from main · Opus 5.5 bypass". With no
 * project yet it is the key and "which project?" only: the agent, like From and the branch, fills in once a project is
 * picked (as on desktop), so the line never ends in an unlabelled name.
 */
/** `onHost`: "on dev-box" with Dispatch's Host row (invariant 505), after the project; null with one host. */
export function targetLine(plan: Pick<DispatchPlan, "source" | "where" | "base" | "agent"> & { agentPick?: DispatchPlan["agentPick"] } | null, onHost: string | null = null): string {
  if (!plan) return "";
  const what = plan.source.key ?? plan.source.title;
  const where = plan.where.projectName ? `${plan.where.projectName}${onHost ? ` ${onHost}` : ""}${plan.base ? ` from ${plan.base.name}` : ""}` : "which project?";
  // The agent and its mode: what starts, and with which permissions, is on screen before the click.
  const mode = plan.agentPick?.picked?.mode;
  return [what, where, plan.agent && plan.where.projectName ? `${plan.agent}${mode ? ` ${mode}` : ""}` : ""].filter(Boolean).join(" · ");
}

/**
 * What Try again puts in the task field: nothing for work that was only images (they are not kept), never our own title.
 * Several issues are their keys, then the first one's link as a sentence of its own: it says which organization's it is,
 * and the workspace's name and branch still come from the keys. The others are kept by key alone.
 */
export const retryOf = (r: Pick<DispatchRecord, "source" | "imagesOnly" | "also">) => {
  if (!r.also?.length) return r.imagesOnly ? "" : againSource(r.source);
  const keys = [r.source.key, ...r.also].join(", ");
  return issueOrg(r.source.url) ? `${keys}. ${r.source.key} is ${r.source.url}` : keys;
};
/** The source card's first line: "Linear · ACME-142", "GitHub issue · example/app#77", "Your words". */
export function sourceLine(source: Pick<DispatchPlan["source"], "kind" | "key" | "body">, images = 0): string {
  const n = images ? imagesWord(images) : "";
  if (source.kind === "text" && ourLine(source.body, images)) return images > 1 ? n : "Your image";
  return [sourceKind(source), n].filter(Boolean).join(" · ");
}
function sourceKind(source: Pick<DispatchPlan["source"], "kind" | "key">): string {
  if (source.kind === "text") return "Your words";
  if (source.kind === "linear") return `Linear · ${source.key}`;
  if (source.kind === "link") return "Link";
  return `${source.kind === "pr" ? "Pull request" : "GitHub issue"} · ${source.key}`;
}

// ---------- a dispatch, after the sheet closed ----------

/**
 * What fixes a failed dispatch: the agent step failed (a workspace had been made) → change the agent; a new worktree
 * failed → change its base. Anything else (a checkout, the project folder, Paseo down) has no field to change: Try
 * again is the remedy.
 */
export function failureRemedy(r: Pick<DispatchRecord, "state" | "workspace" | "prNumber" | "workspaceId" | "leftBehind">): { field: "agent" | "base"; label: string } | null {
  if (r.state !== "failed") return null;
  if (r.workspaceId || /archived/.test(r.leftBehind ?? "")) return { field: "agent", label: "Change agent" };
  if (r.workspace === "worktree" && !r.prNumber) return { field: "base", label: "Change base" };
  return null;
}

export type DispatchToastAction = "open" | "undo" | "retry";
export type DispatchToast = { tone: "info" | "success" | "warning"; message: string; actions: DispatchToastAction[]; done: boolean;
  /** A failure's button: its remedy (failureRemedy) or Try again, both reopening Dispatch on the source. */
  retry?: { label: string; field: "agent" | "base" | null } };

/**
 * The toast's short name for a dispatch: the source's key, else its title cut to 40 characters at a word, with no
 * bracket or punctuation left dangling before the "…" ("…audit log page (…" read as broken).
 */
export function shortTitle(r: Pick<DispatchRecord, "source" | "title">): string {
  if (r.source.key) return r.source.key;
  const t = r.title.trim();
  if (t.length <= 40) return t;
  const cut = t.slice(0, 41);
  const atWord = cut.lastIndexOf(" ") > 20 ? cut.slice(0, cut.lastIndexOf(" ")) : t.slice(0, 40);
  return `${atWord.replace(/[\s([{"'“‘,.;:·–-]+$/u, "")}…`;
}

/**
 * The toast that follows a dispatch once Dispatch has closed (dispatch-is-quick): "Starting <short title>…" while
 * it runs, then "Started" with Open workspace and Undo (inside the Undo window), or "didn't start: <why>" with the
 * remedy. `done` ends the follow: a settled record, or one queued because Paseo can't be reached, whose retries are
 * the worker's and whose progress Home's row shows.
 */
export function dispatchToast(r: DispatchRecord, now: number): DispatchToast {
  const name = shortTitle(r);
  if (r.state === "created") return { tone: "success", message: `Started ${name}`, actions: [...(r.workspaceId ? ["open" as const] : []), ...(undoable(r, now) ? ["undo" as const] : [])], done: true };
  if (r.state === "failed") {
    const remedy = failureRemedy(r);
    return { tone: "warning", message: `${name} didn't start: ${r.error ?? "unknown error"}`, actions: ["retry"], done: true, retry: remedy ? { label: remedy.label, field: remedy.field } : { label: "Try again", field: null } };
  }
  if (r.state === "queued" && r.error) return { tone: "info", message: `${name} is queued: Paseo can't be reached. Follow-up retries and Home shows it.`, actions: [], done: true };
  if (r.state === "undone" || r.state === "cancelled") return { tone: "info", message: `${name}: ${r.state}${r.leftBehind ? `. ${r.leftBehind}` : ""}`, actions: [], done: true };
  // A cut title already ends in "…": never two.
  return { tone: "info", message: `Starting ${name}${name.endsWith("…") ? "" : "…"}`, actions: [], done: false };
}

/** Home's row and the toast for a record: its one line, and whether Undo is still offered. */
export function recordLine(r: DispatchRecord, now: number): { title: string; line: string; tone: "busy" | "done" | "failed" | "quiet"; undo: boolean; minutesLeft: number } {
  const undo = undoable(r, now);
  const minutesLeft = undo ? Math.min((r.undoMs ?? UNDO_WINDOW_MS) / 60_000, Math.max(1, Math.ceil((Date.parse(r.undoUntil!) - now) / 60_000))) : 0;
  const where = `${r.actionName} · ${r.projectName}`;
  switch (r.state) {
    case "queued": return { title: r.title, line: r.error ? `${where} · waiting for Paseo` : `${where} · starting`, tone: "busy", undo: false, minutesLeft };
    case "creating": case "starting": return { title: r.title, line: `${where} · ${r.step ?? "starting"}`, tone: "busy", undo: false, minutesLeft };
    case "created": return { title: r.title, line: undo ? `${where} · started · Undo for ${minutesLeft} min` : `${where} · started`, tone: "done", undo, minutesLeft };
    case "failed": return { title: r.title, line: `Didn't start: ${r.error ?? "unknown error"} · ${where}`, tone: "failed", undo: false, minutesLeft };
    case "undone": return { title: r.title, line: r.leftBehind ? `${where} · undone. ${r.leftBehind}` : `${where} · undone, archived`, tone: "quiet", undo: false, minutesLeft };
    default: return { title: r.title, line: `${where} · cancelled`, tone: "quiet", undo: false, minutesLeft };
  }
}

/** Records Home shows: in progress, failed in the last hour, or still undoable. Newest first, at most 3. */
export function homeRecords(records: readonly DispatchRecord[], now: number): DispatchRecord[] {
  return records.filter(r => r.state === "queued" || r.state === "creating" || r.state === "starting"
    || (r.state === "failed" && now - Date.parse(r.at) < 60 * 60_000)
    || undoable(r, now)).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 3);
}
export const UNDO_MINUTES = UNDO_WINDOW_MS / 60_000;

// ---------- keys (desktop web) ----------

export type NewKey = "up" | "down" | "primary" | "second" | "third" | "instructions" | "close";
type KeyLike = { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; repeat?: boolean; isComposing?: boolean };

/**
 * Dispatch's keys. ⌘↵ (Ctrl+↵ off a Mac) runs the first, green action wherever focus is in the sheet; ⌥↵ the second
 * and ⌥⇧↵ the third, likewise. Plain ↵ also runs the first, except inside the note or an edit field (`editing`), where
 * it types, and on a focused button, link or other control (`control`), which it activates; ⇧↵ is a new line in the task field. ↑↓ move the list from the field until the task has more than one line
 * (`lines`), then they move the caret. ⌘I shows the instructions, Esc closes. A held Enter never starts twice. Picking
 * closes the sheet, so there are no keys for a result.
 */
export function newKey(e: KeyLike, mac: boolean, o: { editing: boolean; lines?: boolean; control?: boolean; list?: boolean }): NewKey | null {
  if (e.isComposing) return null;
  const mod = mac ? e.metaKey : e.ctrlKey;
  // In a picker's search field (`list`, invariant 866) Escape is the list's: it clears the query, then closes the list.
  if (e.key === "Escape") return o.list ? null : "close";
  if (mod && e.key.toLowerCase() === "i") return "instructions";
  if (e.key === "Enter") {
    if (e.repeat) return null;
    if (mod && !e.altKey && !e.shiftKey) return "primary";
    if (e.metaKey || e.ctrlKey) return null;
    if (e.altKey) return e.shiftKey ? "third" : "second";
    // A focused control (the second action, More, a row, a chip) keeps its own Enter: native activation wins.
    if (o.editing || o.control || e.shiftKey) return null;
    return "primary";
  }
  if (o.editing) return null;
  if (e.key.startsWith("Arrow") && o.lines) return null;
  if (e.key === "ArrowDown" && !mod) return "down";
  if (e.key === "ArrowUp" && !mod) return "up";
  return null;
}

/** The task field's DOM id: the one text field whose plain ↵ runs the green action. */
export const NEW_FIELD_ID = "follow-up-new-field";
type FocusLike = { tagName?: string; id?: string; value?: string; isContentEditable?: boolean; getAttribute?(name: string): string | null } | null | undefined;
const CONTROL_TAGS = new Set(["BUTTON", "A", "SELECT", "SUMMARY"]);
const CONTROL_ROLES = new Set(["button", "link", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "checkbox", "radio", "switch", "tab"]);
/**
 * What the sheet's key listener reads off the focused element: `editing` (a text field other than the task field),
 * `control` (a button, link or other control whose own Enter must run, never the green action) and `lines` (the task
 * field holds more than one line, so arrows move the caret).
 */
export function keyTarget(t: FocusLike): { editing: boolean; control: boolean; lines: boolean } {
  const tag = (t?.tagName ?? "").toUpperCase();
  const field = t?.id === NEW_FIELD_ID;
  const editing = !field && (tag === "TEXTAREA" || tag === "INPUT" || !!t?.isContentEditable);
  const role = t?.getAttribute?.("role") ?? "";
  const control = !field && !editing && (CONTROL_TAGS.has(tag) || CONTROL_ROLES.has(role));
  return { editing, control, lines: field && !!t?.value?.includes("\n") };
}

/**
 * The "which project" note: a heading, then the reason without the heading's question (resolveWhere's reasons start
 * with it, for agents reading a dry run), then that a team's pick is saved, when it is (`Where.saved`), said once.
 */
export function ambiguousNote(team: string | null | undefined, reason: string | null | undefined, saved = false): { ask: string; note: string } {
  const ask = team ? `Which project for ${team}?` : "Which project?";
  let said = (reason ?? "").trim();
  for (const q of [ask, "Which project?"]) if (said.startsWith(q)) said = said.slice(q.length).trim();
  if (!team) return { ask, note: said };
  const where = `Change it in Settings → ${NEW_WORK}.`;
  return { ask, note: /saved for /.test(said) ? `${said} ${where}` : [said, saved && `Your pick is saved for ${team}.`, where].filter(Boolean).join(" ") };
}
