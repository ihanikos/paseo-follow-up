import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { archiveConfirm, flatItems, isMenuKey, laterChoices, RELEASE_TAIL_MS, sheetArmed, LATER_CHOICES, moveFocus, placeMenu, ROW_ACTIONS, rowMenu, type RowMenuInput } from "../shared/row-menu";
import { snoozeUntil } from "../shared/inbox";
import type { NeedItem } from "../shared/attention";
import type { ArchiveFacts } from "../shared/row-menu";
import { AGENT_TOOLS, controlWorkspace } from "../server/agent-actions";
import { listEntry, listEntrySchema } from "../shared/list";
import { pr, snapshot, workspace } from "./fixtures";

/**
 * Tom (2026-11-10): "when I right click on a workspace in the main dashboard [show] a context menu with quick actions",
 * and "something I would like in the context menu is the 'Later' option". The row menu lists only what applies to the
 * row, quick triage first, and every move maps to an agent tool (parity) and runs through runAction.
 */
const s = { key: "agent:a1", agentId: "a1", workspaceId: "workspace", title: "Migration rollout", agent: null };
const base: RowMenuInput = { s, flagged: false, w: workspace(), needs: [], branch: "tom/migration", canAsk: true };
const keys = (input: RowMenuInput) => rowMenu(input).map(sec => [sec.key, sec.items.map(i => i.key)] as const);
const hold: NeedItem = { kind: "hold", key: "hold", title: "Follow-up is paused", detail: "Paused" };
const send = (blocker: string | null): NeedItem => ({ kind: "send", key: "send:b1", batchId: "b1", title: "Send", tasks: ["Fix lint", "Rebase"], what: "2 repairs", blocker });
const retry = (exhausted: boolean): NeedItem => ({ kind: "retry", key: "retry:b2", batchId: "b2", title: "Retry", detail: "", exhausted });
const question = (id: string): NeedItem => ({ kind: "question", key: `question:${id}`, questionId: id, title: "Pick a rollout", detail: "Which one?", state: "stopped", big: null });

test("a flagged row leads with Later, today's four choices, then Sign off", () => {
  const menu = rowMenu({ ...base, flagged: true });
  assert.equal(menu[0].key, "triage");
  const [later, signOff] = menu[0].items;
  assert.equal(later.label, "Later");
  const morning = new Date(2026, 10, 10, 9, 0);
  assert.deepEqual(rowMenu({ ...base, flagged: true, now: morning })[0].items[0].children!.map(c => [c.arg, c.label]), laterChoices(morning).map(([id, label]) => [id, label]));
  assert.deepEqual(LATER_CHOICES.map(([id]) => id), ["hour", "tonight", "tomorrow", "next-event"], "the same choices as the detail pane and pill");
  for (const [id] of LATER_CHOICES) assert.ok(snoozeUntil(id, new Date()), `${id} goes through snoozeUntil`);
  assert.equal(signOff.action, "sign_off");
  assert.ok(!flatItems(menu).some(i => i.label.includes("& next")), "no Sign off & next: the menu doesn't open the row");
});

test("a quiet or snoozed row has no triage moves", () => {
  assert.ok(!keys(base).some(([k]) => k === "triage"));
  const snoozed = rowMenu({ ...base, flagged: true, snoozedUntil: "Tue 09:00" })[0].items;
  assert.deepEqual(snoozed.map(i => i.action), ["later", "bring_back", "sign_off"], "a snoozed row can change its time, come back now, or be signed off");
  assert.equal(snoozed[1].label, "Bring back now");
  assert.ok(!flatItems(rowMenu({ ...base, flagged: true })).some(i => i.action === "bring_back"), "only a snoozed row comes back");
  assert.equal(snoozed[0].hint, "Later until Tue 09:00", "the same words as the Undo bar and the pane");
  assert.ok(!keys({ ...base, flagged: true, s: { ...s, agentId: null } }).some(([k]) => k === "triage"), "no agent, nothing to snooze");
});

test("fix moves appear only when they apply", () => {
  const all = keys({ ...base, needs: [hold, send(null), retry(false)] }).find(([k]) => k === "fix")!;
  assert.deepEqual(all[1], ["clear_hold", "send_repairs:b1", "retry_batch:b2"]);
  assert.equal(rowMenu({ ...base, needs: [send(null)] }).find(x => x.key === "fix")!.items[0].label, "Send 2 repairs");
  assert.ok(!keys({ ...base, needs: [send("The agent is busy"), retry(true)] }).some(([k]) => k === "fix"), "a blocked send and an exhausted retry are hidden");
  assert.ok(!keys({ ...base, w: null, needs: [hold] }).some(([k]) => k === "fix"), "untracked rows have nothing to fix");
});

test("open questions get an Answer each, at most two", () => {
  const answer = rowMenu({ ...base, needs: [question("Q3"), question("Q4"), question("Q5")] }).find(x => x.key === "answer")!;
  assert.deepEqual(answer.items.map(i => [i.label, i.hint]), [["Answer Q3", "Pick a rollout"], ["Answer Q4", "Pick a rollout"]]);
});

test("copy, Summary, main agent and Stop following", () => {
  const prs = [pr(), pr({ key: "example/app#2", number: 2, snapshot: snapshot({ url: "https://github.com/example/app/pull/2" }) }), pr({ key: "example/app#3", number: 3, snapshot: snapshot({ state: "MERGED", url: "https://github.com/example/app/pull/3" }) })];
  const tidy = rowMenu({ ...base, w: workspace({ prs }) }).find(x => x.key === "tidy")!.items;
  assert.deepEqual(tidy.map(i => i.key), ["copy_name", "copy_id", "copy_branch", "rename_ai", "rewrite_summary", "stop_following"]);
  assert.ok(tidy.find(i => i.key === "stop_following")!.confirm, "Stop following asks first");
  const roots = workspace({ contributorAgentIds: ["a2"] }), makeMain = (w: RowMenuInput["w"], agentId: string) => flatItems(rowMenu({ ...base, w, s: { ...s, agentId, agent: "Reviewer" } })).some(i => i.action === "make_main");
  const other = rowMenu({ ...base, w: roots, s: { ...s, agentId: "a2", agent: "Reviewer" } }).find(x => x.key === "tidy")!.items;
  assert.ok(other.some(i => i.action === "make_main" && i.arg === "a2" && i.label === "Make Reviewer the main agent…" && !!i.confirm), "handing over the main role asks first");
  for (const w of [roots, listEntrySchema.parse(listEntry(roots))]) for (const [id, offered] of [["a2", true], ["child", false]] as const) {
    assert.equal(makeMain(w as RowMenuInput["w"], id), offered, `${id}: offered to another root agent alone, from the whole record and the list's`);
    const change = () => controlWorkspace({ workspaces: [structuredClone(roots)] } as never, { workspaceId: roots.id, mainAgentId: id });
    if (offered) assert.equal(change().mainAgentId, id); else assert.throws(change, /isn't one of this workspace's root agents/);
  }
  assert.ok(!rowMenu({ ...base, s: { ...s, agentId: "main-agent", agent: "Main" } }).find(x => x.key === "tidy")!.items.some(i => i.action === "make_main"), "already main");
  assert.ok(!flatItems(rowMenu({ ...base, w: workspace({ enable_tracking: false }) })).some(i => i.action === "stop_following"));
  assert.ok(!flatItems(rowMenu({ ...base, canAsk: false })).some(i => i.action === "ask_overseer"));
});

/**
 * The developer (2026-12-01): "Copy workspace name (or id if that's a thing), in the context menu of right clicking on
 * the workspace". Invariant 194: every row with a workspace copies its name and its id, on every surface that draws
 * the shared row menu (Home, search, the sidebar view, the panel's ⋯), beside Copy branch name.
 */
test("invariant every-workspace-row-copies-its-name-and-id", () => {
  const copies = (input: RowMenuInput) => flatItems(rowMenu(input)).filter(i => i.action.startsWith("copy_")).map(i => [i.label, i.arg]);
  assert.deepEqual(copies(base), [["Copy workspace name", "Migration rollout"], ["Copy workspace ID", "workspace"], ["Copy branch name", "tom/migration"]]);
  assert.deepEqual(copies({ ...base, w: null, branch: null }), [["Copy workspace name", "Migration rollout"], ["Copy workspace ID", "workspace"]], "an untracked row copies too");
  assert.deepEqual(copies({ ...base, s: { ...s, workspaceId: null }, w: null, branch: null }), [], "no workspace, nothing to copy");
  for (const id of ["copy_name", "copy_id"] as const) assert.ok("exempt" in ROW_ACTIONS[id], `${id} only copies text`);
});

test("nothing destructive without a confirm; no merge in the menu", () => {
  const items = flatItems(rowMenu({ ...base, flagged: true, needs: [hold, send(null), question("Q1")], archive: facts() }), "later");
  for (const i of items) assert.ok(!/merge/i.test(i.label), i.label);
  for (const i of items.filter(i => ["stop_following", "archive", "make_main"].includes(i.action))) assert.ok(i.confirm, `${i.action} asks first`);
});

/**
 * Tom (2026-11-22): "Can we add an option to archive a workspace from the follow-up context menu?" Archive sends
 * Paseo's own archive request, only after the confirm step, and the confirm says what Paseo's archive really does.
 */
const facts = (over: Partial<ArchiveFacts> = {}): ArchiveFacts => ({ kind: "worktree", ownedWorktree: true, dirty: false, diff: null, ahead: 0, running: false, ...over });

test("Archive workspace… is last in tidy for any row Paseo lists, tracked or not", () => {
  const tidy = rowMenu({ ...base, archive: facts() }).find(x => x.key === "tidy")!.items;
  assert.equal(tidy.at(-1)!.key, "archive");
  assert.deepEqual([tidy.at(-1)!.label, tidy.at(-1)!.icon, tidy.at(-1)!.action], ["Archive workspace…", "Archive", "archive"]);
  const untracked = rowMenu({ ...base, w: null, archive: facts() }).find(x => x.key === "tidy")!.items;
  assert.ok(untracked.some(i => i.action === "archive"), "an untracked workspace can be archived too");
  assert.ok(!flatItems(rowMenu({ ...base, archive: null })).some(i => i.action === "archive"), "no host archive, or Paseo doesn't list it: no item");
  assert.ok(!flatItems(rowMenu({ ...base, s: { ...s, workspaceId: null }, archive: facts() })).some(i => i.action === "archive"), "no workspace, nothing to archive");
});

test("a row ready to archive leads with Archive, first in triage, and not again in tidy", () => {
  const menu = rowMenu({ ...base, s: { ...s, readyToArchive: true }, archive: facts() });
  assert.equal(menu[0].key, "triage");
  assert.equal(menu[0].items[0].key, "archive");
  assert.equal(flatItems(menu).filter(i => i.action === "archive").length, 1);
  const flagged = rowMenu({ ...base, s: { ...s, readyToArchive: true }, flagged: true, archive: facts() })[0].items;
  assert.deepEqual(flagged.map(i => i.action), ["archive", "later", "sign_off"], "Archive first, then the flag's own triage");
});

test("Archive's confirm says what Paseo's archive does to this workspace", () => {
  const item = flatItems(rowMenu({ ...base, archive: facts() })).find(i => i.action === "archive")!;
  assert.equal(item.confirm, "Archive Migration rollout?\nIts agents stop, its terminals close and it leaves your workspace list.\nPaseo deletes its worktree folder. The branch and its commits stay, but files that are only in that folder are gone for good.\nPaseo can restore it later, without those files.");
  assert.equal(archiveConfirm("example-app", facts({ dirty: true, diff: { additions: 12, deletions: 1 }, ahead: 2 })),
    "Archive example-app?\nIts agents stop, its terminals close and it leaves your workspace list.\nPaseo deletes its worktree folder.\nUncommitted changes (12 added lines, 1 deleted line) are lost.\n2 unpushed commits stay on the local branch.\nPaseo can restore the workspace later, without those changes and files that are only in that folder.");
  assert.match(archiveConfirm("x", facts({ dirty: null, diff: { additions: 0, deletions: 4 } })), /Uncommitted changes \(4 deleted lines\) are lost/, "unknown dirty with a diff counts as dirty, as Paseo's warning does");
  assert.equal(archiveConfirm("x", facts({ dirty: null, diff: null })).split("\n")[2], "Paseo deletes its worktree folder, with any uncommitted changes in it. The branch and its commits stay, but files that are only in that folder are gone for good.",
    "git status not read yet: the line never promises the worktree is clean");
  assert.match(archiveConfirm("x", facts({ running: true })), /^Archive x\?\nAn agent is working in it now\. Archiving stops it and the other agents/);
  assert.equal(flatItems(rowMenu({ ...base, archive: facts({ dirty: true, diff: { additions: 3, deletions: 0 } }) })).find(i => i.action === "archive")!.confirmLoss,
    "Uncommitted changes (3 added lines) are lost.", "the loss line is marked, so the confirm draws it in the danger colour");
  assert.equal(flatItems(rowMenu({ ...base, archive: facts() })).find(i => i.action === "archive")!.confirmLoss, undefined, "nothing lost, nothing marked");
  assert.match(archiveConfirm("x", facts({ kind: "directory" })), /\nIts folder stays, and Paseo can restore it later\.$/);
  for (const kind of ["directory", "checkout", "local_checkout"] as const)
    assert.doesNotMatch(archiveConfirm("x", facts({ kind, dirty: true, ahead: 3 })), /worktree|uncommitted|unpushed/, `${kind}: Paseo deletes no folder`);
  assert.doesNotMatch(archiveConfirm("x", facts({ ownedWorktree: false, dirty: true })), /deletes/, "a worktree Paseo can't prove it owns is left in place");
});

test("parity: every row action names an agent tool, or why it needs none", () => {
  for (const [id, entry] of Object.entries(ROW_ACTIONS)) {
    if ("tool" in entry) assert.ok((AGENT_TOOLS as readonly string[]).includes(entry.tool), `${id}: ${entry.tool} isn't an agent tool`);
    else assert.ok(entry.exempt.length > 10, `${id}: an exemption needs a reason`);
  }
});

test("every row action runs through runAction", async () => {
  const source = await readFile(join("client", "row-actions.ts"), "utf8");
  // putOff (later-goes-where-the-need-is) is the one path of every Later: each of its writes is a runAction.
  assert.equal(source.slice(source.indexOf("export async function putOff"), source.indexOf("export function useRowMenu")).match(/return runAction\(/g)?.length, 2);
  const body = source.slice(source.indexOf("switch (item.action)"));
  const cases = [...body.matchAll(/case "(\w+)":([\s\S]*?)(?=\n\s*(?:case "|\/\/ |}\n))/g)];
  assert.deepEqual(cases.map(m => m[1]).sort(), Object.keys(ROW_ACTIONS).sort(), "one case per action");
  for (const [, id, code] of cases) assert.match(code, /runAction\(|putOff\(/, `${id} doesn't go through runAction`);
});

test("the browser's menu is replaced on rows only", async () => {
  for (const f of (await readdir("client")).filter(f => /\.tsx?$/.test(f))) {
    const source = await readFile(join("client", f), "utf8");
    // One exception: a PR link's long-press on a phone browser opens its preview sheet (invariant 461), so the
    // browser's link menu that the same hold raises is the one thing that press replaces.
    for (const m of source.matchAll(/(\w+)(?:\?)?\.addEventListener\("contextmenu"/g)) if (!(f === "pr-link.tsx" && m[1] === "n")) assert.equal(m[1], "node", `${f}: contextmenu is listened to on ${m[1]}, not a row`);
  }
});

test("menu placement stays inside the viewport", () => {
  const vp = { width: 1000, height: 700 }; const size = { width: 256, height: 300 };
  assert.deepEqual(placeMenu({ x: 100, y: 100 }, size, vp), { left: 100, top: 100 });
  assert.deepEqual(placeMenu({ x: 900, y: 600 }, size, vp), { left: 644, top: 300 }, "flips left and up near the corner");
  assert.deepEqual(placeMenu({ x: 5, y: 5 }, { width: 256, height: 900 }, vp), { left: 8, top: 8 }, "taller than the viewport: pinned to the margin");
});

test("keyboard: arrows wrap, Home and End jump, the menu key and Shift+F10 open", () => {
  assert.equal(moveFocus(0, 4, "ArrowUp"), 3);
  assert.equal(moveFocus(3, 4, "ArrowDown"), 0);
  assert.equal(moveFocus(2, 4, "Home"), 0);
  assert.equal(moveFocus(0, 4, "End"), 3);
  assert.equal(moveFocus(-1, 4, "ArrowDown"), 0, "pointer open: nothing active, Down starts at the top");
  assert.equal(moveFocus(-1, 4, "ArrowUp"), 3);
  assert.ok(isMenuKey({ key: "ContextMenu" }));
  assert.ok(isMenuKey({ key: "F10", shiftKey: true }));
  assert.ok(!isMenuKey({ key: "F10" }));
});

test("the long-press that opens the sheet never picks an item (bug: long-pressing a held row resumed it)", () => {
  assert.equal(sheetArmed(null, 10_000), false, "the opening touch is still down");
  assert.equal(sheetArmed(10_000, 10_000), false, "the lift itself, and its synthesized click");
  assert.equal(sheetArmed(10_000, 10_000 + RELEASE_TAIL_MS - 1), false);
  assert.equal(sheetArmed(10_000, 10_000 + RELEASE_TAIL_MS), true, "a fresh tap after the lift");
});

test("Later after 18:00 has no Tonight: it would land after Tomorrow 09:00", () => {
  assert.deepEqual(laterChoices(new Date(2026, 10, 10, 17, 59)).map(([id]) => id), ["hour", "tonight", "tomorrow", "next-event"]);
  assert.deepEqual(laterChoices(new Date(2026, 10, 10, 18, 0)).map(([id]) => id), ["hour", "tomorrow", "next-event"]);
});

/**
 * Tom (2026-11-12): right-click on a row in the Follow-up sidebar view opened the desktop app's Copy/Paste/Select All
 * menu, because that HomeList was rendered without `menu`, so its rows never listened for contextmenu
 * (useRowMenuTrigger only binds with an opener). Class fix: `menu` is required on HomeList (and onMenu on its rows),
 * and every HomeList in the client passes the shared row menu (every-list-row-has-the-row-menu).
 */
test("invariant every-list-row-has-the-row-menu: every HomeList passes the shared row menu", async () => {
  const dir = join(import.meta.dirname, "..", "client");
  const files = (await readdir(dir)).filter(f => f.endsWith(".tsx"));
  const uses: string[] = [];
  for (const f of files) {
    const source = await readFile(join(dir, f), "utf8");
    for (const m of source.matchAll(/<HomeList\b([\s\S]*?)\/>/g)) {
      uses.push(f);
      assert.match(m[1], /\bmenu=\{/, `${f}: a HomeList without menu opens the platform's own context menu on right-click`);
      assert.match(source, /\buseRowMenu\(/, `${f}: the menu is the shared useRowMenu, so every list offers the same moves`);
    }
  }
  assert.ok(uses.includes("home.tsx") && uses.includes("sidebar-view.tsx"), `HomeList surfaces found: ${uses.join(", ")}`);
  const list = await readFile(join(dir, "home-list.tsx"), "utf8");
  assert.match(list, /\n {2}menu: \{/, "menu is required on HomeListProps");
  assert.match(list, /onMenu: OpenRowMenu;/, "a Row always gets its opener");
});

test("the sidebar view's menu hides what needs Home's omnibox instead of showing it dead", async () => {
  const source = await readFile(join(import.meta.dirname, "..", "client", "sidebar-view.tsx"), "utf8");
  const call = source.match(/useRowMenu\(\{([^}]*)\}\)/)?.[1] ?? "";
  assert.ok(call && !/prefillAsk/.test(call), "no omnibox in the sidebar, so no prefillAsk");
  // Without prefillAsk, canAsk is false (row-actions.ts), and the menu has no Ask the Overseer item.
  assert.ok(!flatItems(rowMenu({ ...base, canAsk: false, flagged: true, needs: [question("Q1"), hold] })).some(i => i.action === "ask_overseer"));
});

/**
 * Every label is sentence case ("Rewrite summary", not "Rewrite Summary"): after the first word, a capital is only a
 * proper name or an acronym. Built from the fullest menu (every section, Later's children, the agent's own name).
 */
test("row menu labels are sentence case", () => {
  const agentRow = { ...s, agent: "Reviewer", agentId: "a2" };
  const w = { ...workspace({ prs: [pr({ key: "example/app#1", number: 1, snapshot: snapshot({ url: "https://example.test/1", state: "OPEN" }) })] }), mainAgentId: "a1", enable_tracking: true };
  const items = flatItems(rowMenu({ ...base, s: agentRow, w, flagged: true, needs: [question("Q1"), send(null), retry(false), hold] }), "later");
  assert.ok(items.some(i => i.action === "rewrite_summary") && items.length > 10, items.map(i => i.label).join(" | "));
  const proper = new Set(["PR", "AI", "Assistant", "Reviewer"]);
  for (const item of items)
    for (const word of item.label.replace(/[…?]/g, "").split(/\s+/).slice(1))
      assert.ok(!/^\p{Lu}/u.test(word) || proper.has(word) || /^Q\d+$/.test(word) || /^\p{Lu}{2,}$/u.test(word) || /^\d/.test(word),
        `"${item.label}": "${word}" isn't sentence case`);
});

test("P2-9: one gear per workspace view; the header's settings move into its More menu", async () => {
  assert.ok(!flatItems(rowMenu(base)).some(i => i.action === "settings"), "a list row's menu has no Follow-up settings");
  const menu = rowMenu({ ...base, settings: true });
  const item = flatItems(menu).find(i => i.action === "settings");
  assert.equal(item?.label, "Follow-up settings");
  assert.equal(menu.find(sec => sec.items.includes(item!))?.key, "go", "with the other places to go");
  const header = await readFile("client/header.tsx", "utf8");
  assert.ok(/\{more \?\? <IconButton icon="Settings"/.test(header), "the header draws its gear only when there's no More menu");
  assert.ok(/openSettings \}\);/.test(await readFile("client/panel-menu.tsx", "utf8")), "the panel's More passes openSettings to the row menu");
});

test("P2-4: the per-workspace switch is called Auto-send at every width", async () => {
  const header = await readFile("client/header.tsx", "utf8");
  assert.ok(/<Switch [^>]*label=\{tr\("app\.header\.autoSend"\)\}/.test(header), "the header's switch says Auto-send");
  assert.ok(!/label=\{[^}]*"Auto"[^}]*\}/.test(header), "never a shortened \"Auto\"");
  for (const f of ["client/settings.tsx", "client/onboarding.tsx"]) assert.ok(!(await readFile(f, "utf8")).includes("Send repairs automatically"), `${f}: one name, Auto-send`);
});
