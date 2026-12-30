import test from "node:test";
import assert from "node:assert/strict";
import { actionBar, ambiguousNote, dispatchToast, failureRemedy, homeRecords, keyTarget, moveSelection, newKey, newRows, recordLine, routeText, rowSource, shortAge, targetLine } from "../shared/new-view";
import type { DispatchRecord, DispatchSources } from "../shared/dispatch";
import type { LinearIssue } from "../shared/linear-issues";

// New's dialog as pure data. Fixtures are fictional (ACME, acme/web, example/app).

const NOW = Date.parse("2026-11-20T12:00:00.000Z");
const issue = (key: string, title: string, over: Partial<LinearIssue> = {}): LinearIssue => ({
  id: `u-${key}`, key, title, state: "Todo", stateType: "unstarted", priority: null, updatedAt: "2026-11-20T10:00:00.000Z", team: key.split("-")[0],
  teamName: null, url: `https://linear.app/acme/issue/${key}`, assigneeIsMe: true, branchName: null, description: null, ...over,
}) as LinearIssue;
const sources: Pick<DispatchSources, "linear" | "routes"> = {
  linear: { status: "ok", at: NOW, more: false, issues: [issue("ACME-142", "Retry failed charges", { state: "In Progress", stateType: "started" }), issue("ACME-151", "Export the audit log as CSV"), issue("WEB-77", "Invoice PDF rounds VAT")] },
  routes: { "ACME-142": { project: "acme/web", guess: false, existing: null }, "ACME-151": { project: "acme/web", guess: false, existing: { workspaceId: "ws-1", title: "Audit export", state: "tracked" } }, "WEB-77": { project: null, guess: false, existing: null } },
};

test("an empty field lists the issues you could start, the first preselected; one with a workspace folds below", () => {
  const { rows, selected, empty } = newRows(sources, "", NOW);
  assert.equal(selected, "ACME-142");
  assert.equal(empty, null);
  assert.deepEqual(rows.map(r => r.kind === "issue" ? [r.key, r.icon, r.age, r.route.text, r.route.tone] : [r.id]), [
    ["ACME-142", "Contrast", "2h", "→ acme/web", "plain"],
    ["WEB-77", "Circle", "2h", "→ which project?", "plain"],
    ["taken"],
  ]);
  const open = newRows(sources, "", NOW, true);
  assert.deepEqual(open.rows.map(r => r.kind === "issue" ? [r.key, r.route.text, r.taken] : [r.id, r.kind === "fold" && r.title]), [
    ["ACME-142", "→ acme/web", false], ["WEB-77", "→ which project?", false], ["taken", "1 issue already has a workspace"], ["ACME-151", "Audit export · running", true],
  ]);
});

test("a pasted key that's in the list selects that row; any other paste is a Pasted row on top", () => {
  const listed = newRows(sources, "https://linear.app/acme/issue/ACME-151/export", NOW);
  assert.equal(listed.selected, "ACME-151");
  assert.deepEqual(listed.rows.map(r => r.id), ["ACME-151", "ACME-142", "WEB-77"], "a pasted link is never a suggestion: its row comes first, taken or not");
  assert.equal(listed.rows.find(r => r.id === "ACME-151")?.kind === "issue" && (listed.rows.find(r => r.id === "ACME-151") as { tag: string }).tag, "From your link");
  const gh = newRows(sources, "https://github.com/example/app/issues/77", NOW);
  assert.deepEqual([gh.selected, gh.rows[0].kind, rowSource(gh.rows[0])], ["pasted", "pasted", "https://github.com/example/app/issues/77"]);
});

test("words preselect the best matching issue, then Start from your words, and Search all of Linear last", () => {
  const typed = newRows(sources, "invoice", NOW);
  assert.deepEqual(typed.rows.map(r => r.id), ["WEB-77", "words", "search"]);
  assert.equal(typed.selected, "WEB-77");
  // A match a workspace already has folds, so words never preselect it.
  assert.deepEqual(newRows(sources, "export", NOW).rows.map(r => r.id), ["words", "search", "taken"]);
  const none = newRows(sources, "Rate-limit webhook retries per endpoint", NOW);
  assert.deepEqual(none.rows.map(r => r.id), ["words", "search"]);
  assert.equal(rowSource(none.rows[0]), "Rate-limit webhook retries per endpoint");
  assert.equal(rowSource(none.rows[1]), null);
  assert.equal(moveSelection(none.rows, "words", 1), "search");
  assert.equal(moveSelection(none.rows, "search", 1), "search");
  assert.equal(moveSelection(none.rows, "words", -1), "words");
});

test("no Linear: the list is empty and words still work", () => {
  const missing = { linear: { status: "missing" as const, issues: [] as [], at: NOW, error: "Linear isn't connected.", more: false as const }, routes: {} };
  assert.deepEqual(newRows(missing, "", NOW), { rows: [], selected: null, empty: null });
  assert.equal(newRows(null, "Fix the login page", NOW).selected, "words");
});

const where = (how: "rule" | "ambiguous") => ({ projectId: how === "rule" ? "web" : null, projectName: how === "rule" ? "acme/web" : null, how, reason: "", guess: false, candidates: [] });
const actions = [{ id: "pr", name: "Create PR", icon: "git-pull-request", description: "" }, { id: "plan", name: "Plan as artifact", icon: "file-text", description: "" }, { id: "investigate", name: "Investigate", icon: "search", description: "" }];

test("the bar: ⌘↵ is always the first (green) action, ⌥↵ the second, ⌥⇧↵ the third under More; ambiguous blocks every action", () => {
  const bar = actionBar({ actions, where: where("rule"), blockers: [], existing: null });
  assert.equal(bar.kind, "actions");
  if (bar.kind !== "actions") return;
  assert.deepEqual([bar.primary?.name, bar.primary?.key, bar.primary?.icon, bar.second?.key, bar.more.map(m => [m.id, m.key]), bar.disabled], ["Create PR", "⌘↵", "GitPullRequest", "⌥↵", [["investigate", "⌥⇧↵"]], null]);
  // A fourth action has no key: three Enter chords are the whole map (Paseo keeps every digit chord for itself).
  const four = actionBar({ actions: [...actions, { id: "open", name: "Just open", icon: "folder-open", description: "" }], where: where("rule"), blockers: [], existing: null });
  assert.deepEqual(four.kind === "actions" && four.more.map(m => m.key), ["⌥⇧↵", null]);
  const blocked = actionBar({ actions, where: where("ambiguous"), blockers: ["Pick a project."], existing: null });
  assert.equal(blocked.kind === "actions" && blocked.disabled, "Pick a project first; the actions start there.");
  // A source with a live workspace: Open it is the green one (⌘↵), and starting another keeps ⌥↵ and ⌥⇧↵.
  const open = actionBar({ actions, where: where("rule"), blockers: [], existing: { workspaceId: "ws-1", title: "Audit export", state: "tracked" } });
  assert.deepEqual([open.kind, open.kind === "existing" && open.others.map(b => b.key)], ["existing", ["⌥↵", "⌥⇧↵"]]);
});

test("the phone bar names what the primary starts", () => {
  assert.equal(targetLine({ source: { kind: "linear", key: "ACME-142", title: "Retry" } as never, where: where("rule"), base: { name: "main", reason: "" }, agent: "Opus 5.5 bypass" }), "ACME-142 · acme/web from main · Opus 5.5 bypass");
  // D-P3-5: with no project the line is the key and the question; the agent fills in with the project, as on desktop.
  assert.equal(targetLine({ source: { kind: "linear", key: "WEB-31", title: "Invoice" } as never, where: where("ambiguous"), base: null, agent: "Fixture agent" }), "WEB-31 · which project?");
});

const record = (over: Partial<DispatchRecord>): DispatchRecord => ({
  id: "d1", at: "2026-11-20T11:59:00.000Z", by: "developer", source: { kind: "linear", key: "ACME-142", title: "Retry failed charges", url: null },
  actionId: "pr", actionName: "Create PR", projectId: "web", projectName: "acme/web", workspace: "worktree", base: "main", branch: "acme-142", prNumber: null,
  title: "ACME-142 Retry failed charges", agentLabel: "Claude", agent: null, promptHash: "x", prompt: null, state: "queued", step: null, workspaceId: null, agentId: null,
  error: null, leftBehind: null, attempts: 0, nextTryAt: null, undoUntil: null, ...over,
});

test("Home shows dispatches in progress, recent failures and undoable ones, with Undo's minutes", () => {
  const created = record({ id: "c", state: "created", workspaceId: "ws-1", undoUntil: new Date(NOW + 4.5 * 60_000).toISOString() });
  const old = record({ id: "o", state: "created", workspaceId: "ws-2", undoUntil: new Date(NOW - 1).toISOString() });
  const failedLong = record({ id: "f", state: "failed", at: "2026-11-20T09:00:00.000Z", error: "x" });
  assert.deepEqual(homeRecords([created, old, failedLong, record({ id: "q" })], NOW).map(r => r.id).sort(), ["c", "q"]);
  assert.deepEqual([recordLine(created, NOW).undo, recordLine(created, NOW).minutesLeft, recordLine(created, NOW).line], [true, 5, "Create PR · acme/web · started · Undo for 5 min"]);
  // A server clock a little ahead never offers more than the window.
  assert.equal(recordLine(record({ id: "f", state: "created", workspaceId: "ws-3", undoUntil: new Date(NOW + 10 * 60_000 + 40).toISOString() }), NOW).minutesLeft, 10);
});

test("keys: ⌘↵ runs the green action wherever focus is, ⌥↵ the second, ⌥⇧↵ the third; ↵ outside a field; no result-screen keys", () => {
  const k = (key: string, m: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; repeat: boolean }> = {}, o: { editing: boolean; lines?: boolean } = { editing: false }) =>
    newKey({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...m }, true, o);
  assert.deepEqual([k("Enter", { metaKey: true }), k("Enter"), k("Enter", { altKey: true }), k("Enter", { altKey: true, shiftKey: true }), k("Enter", { shiftKey: true }), k("ArrowDown"), k("i", { metaKey: true }), k("Escape")],
    ["primary", "primary", "second", "third", null, "down", "instructions", "close"]);
  // A task of more than one line keeps its arrows for the caret; ↵ still starts.
  assert.deepEqual([k("ArrowUp", {}, { editing: false, lines: true }), k("Enter", {}, { editing: false, lines: true })], [null, "primary"]);
  // In the note or a picker's field, ↵ is the field's; the chords still run the actions.
  assert.deepEqual([k("Enter", {}, { editing: true }), k("Enter", { metaKey: true }, { editing: true }), k("Enter", { altKey: true }, { editing: true }), k("Enter", { altKey: true, shiftKey: true }, { editing: true })], [null, "primary", "second", "third"]);
  // Off a Mac the modifier is Ctrl; ⌘ there is not it.
  const pc = (m: Partial<{ metaKey: boolean; ctrlKey: boolean }>) => newKey({ key: "Enter", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...m }, false, { editing: true });
  assert.deepEqual([pc({ ctrlKey: true }), pc({ metaKey: true })], ["primary", null]);
  assert.equal(newKey({ key: "i", metaKey: false, ctrlKey: true, altKey: false, shiftKey: false }, false, { editing: false }), "instructions");
  // A held Enter never starts twice; there is no result screen, so ⌘Z is Paseo's again.
  assert.deepEqual([k("Enter", { metaKey: true, repeat: true }), k("Enter", { repeat: true }), k("z", { metaKey: true })], [null, null, null]);
});

test("a focused button keeps its own Enter: plain ↵ runs the green action only when no other control has focus; the chords still run", () => {
  const el = (tagName: string, attrs: Record<string, string> = {}, extra: Record<string, unknown> = {}) => ({ tagName, getAttribute: (n: string) => attrs[n] ?? null, ...extra });
  // What the sheet's listener reads off the focused element.
  assert.deepEqual(keyTarget(el("DIV", { role: "button" })), { editing: false, control: true, lines: false }, "a Pressable (the second action, More, a row)");
  assert.deepEqual(keyTarget(el("BUTTON")), { editing: false, control: true, lines: false });
  assert.deepEqual(keyTarget(el("A", { href: "#" })), { editing: false, control: true, lines: false });
  for (const role of ["link", "menuitem", "option", "checkbox", "switch", "tab", "radio"]) assert.equal(keyTarget(el("DIV", { role })).control, true, role);
  assert.deepEqual(keyTarget(el("TEXTAREA", {}, { id: "follow-up-new-field", value: "one\ntwo" })), { editing: false, control: false, lines: true }, "the task field keeps ↵ for the green action");
  assert.deepEqual(keyTarget(el("TEXTAREA", {}, { id: "note" })), { editing: true, control: false, lines: false });
  assert.deepEqual(keyTarget(el("DIV", {}, { isContentEditable: true })), { editing: true, control: false, lines: false });
  assert.deepEqual(keyTarget(el("BODY")), { editing: false, control: false, lines: false }, "nothing focused");
  assert.deepEqual(keyTarget(null), { editing: false, control: false, lines: false });
  // On a focused control, plain ↵ is the control's (native activation); the chords and Esc still belong to the sheet.
  const on = (m: Partial<{ metaKey: boolean; altKey: boolean; shiftKey: boolean }> = {}, key = "Enter") => newKey({ key, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...m }, true, { editing: false, control: true });
  assert.deepEqual([on(), on({ metaKey: true }), on({ altKey: true }), on({ altKey: true, shiftKey: true }), on({}, "Escape"), on({}, "ArrowDown")], [null, "primary", "second", "third", "close", "down"]);
});

test("the dispatch toast: Starting while it runs, Started with Open workspace and Undo, didn't start with Try again", () => {
  const t = (over: Partial<DispatchRecord>) => dispatchToast(record(over), NOW);
  assert.deepEqual(t({ state: "queued" }), { tone: "info", message: "Starting ACME-142…", actions: [], done: false });
  assert.deepEqual(t({ state: "starting", workspaceId: "ws-1" }), { tone: "info", message: "Starting ACME-142…", actions: [], done: false });
  assert.deepEqual(t({ state: "created", workspaceId: "ws-1", undoUntil: new Date(NOW + 600_000).toISOString() }), { tone: "success", message: "Started ACME-142", actions: ["open", "undo"], done: true });
  // Undo only inside its window; no workspace, no Open.
  assert.deepEqual(t({ state: "created", workspaceId: "ws-1", undoUntil: new Date(NOW - 1).toISOString() }).actions, ["open"]);
  // A failure's button is its remedy (failureRemedy), which reopens Dispatch on the source with that field open.
  assert.deepEqual(t({ state: "failed", error: "Provider claude isn't available.", leftBehind: "The workspace was archived again; nothing is left behind." }),
    { tone: "warning", message: "ACME-142 didn't start: Provider claude isn't available.", actions: ["retry"], done: true, retry: { label: "Change agent", field: "agent" } });
  assert.deepEqual(t({ state: "failed", error: "Paseo refused the workspace.", prNumber: 77 }).retry, { label: "Try again", field: null });
  // Paseo out of reach: the toast says so and hands over to Home's row (the retry is the worker's; nothing polls on).
  assert.deepEqual(t({ state: "queued", error: "Paseo can't be reached.", attempts: 1 }), { tone: "info", message: "ACME-142 is queued: Paseo can't be reached. Follow-up retries and Home shows it.", actions: [], done: true });
  // Words have no key: the title, cut short.
  const words = dispatchToast(record({ source: { kind: "text", key: null, title: "Make the invoice export stream rows instead of building the whole file", url: null }, title: "Make the invoice export stream rows instead of building the whole file" }), NOW);
  assert.equal(words.message, "Starting Make the invoice export stream rows…", "cut at a word, never mid-word");
  // A cut never ends on an opening bracket or punctuation: "…audit log page (…" read as broken in the renders.
  const numbered = dispatchToast(record({ state: "created", workspaceId: "ws-1", source: { kind: "text", key: null, title: "x", url: null }, title: "Add a CSV export to the audit log page (12)" }), NOW);
  assert.equal(numbered.message, "Started Add a CSV export to the audit log page…");
  assert.equal(dispatchToast(record({ source: { kind: "text", key: null, title: "x", url: null }, title: "Short words (3)" }), NOW).message, "Starting Short words (3)…");
});

test("ages and routes", () => {
  assert.deepEqual([shortAge("2026-11-20T11:59:40.000Z", NOW), shortAge("2026-11-20T11:55:00.000Z", NOW), shortAge("2026-11-17T12:00:00.000Z", NOW), shortAge(null, NOW)], ["now", "5m", "3d", ""]);
  // D-P3-3: an unknown project is muted in the row; the amber ask is the preview's card, said once.
  assert.deepEqual(routeText(undefined), { text: "→ which project?", tone: "plain" });
});

test("the which-project note never says the heading or the saved line twice", () => {
  assert.deepEqual(ambiguousNote(null, "Which project?"), { ask: "Which project?", note: "" });
  assert.deepEqual(ambiguousNote("OPS", "Which project for OPS? Your pick is saved for OPS."), { ask: "Which project for OPS?", note: "Your pick is saved for OPS. Change it in Settings → Dispatch." });
  assert.deepEqual(ambiguousNote("OPS", "The project saved for OPS isn't in Paseo any more. Pick one for this start."), { ask: "Which project for OPS?", note: "The project saved for OPS isn't in Paseo any more. Pick one for this start. Change it in Settings → Dispatch." });
  assert.deepEqual(ambiguousNote("OPS", null, true), { ask: "Which project for OPS?", note: "Your pick is saved for OPS. Change it in Settings → Dispatch." });
});

test("a failure offers the field that fixes it: the agent after a workspace was made, the base for a new worktree", () => {
  const f = { state: "failed", workspace: "worktree", prNumber: null, workspaceId: null, leftBehind: "Nothing was created." } as const;
  assert.deepEqual(failureRemedy(f), { field: "base", label: "Change base" });
  assert.deepEqual(failureRemedy({ ...f, leftBehind: "The workspace was archived again; nothing is left behind." }), { field: "agent", label: "Change agent" });
  assert.equal(failureRemedy({ ...f, prNumber: 170 }), null);
  assert.equal(failureRemedy({ ...f, workspace: "local" }), null);
  assert.equal(failureRemedy({ ...f, state: "created" }), null);
});
