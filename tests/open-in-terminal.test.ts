/**
 * ask-to-run-shows-the-command (invariant 1001). 2026-12-17, the developer: "Is there a way for follow up to display a
 * button that takes the user straight to the terminal tab with the command or something? A lot of the time agents ask
 * the user to run a command (that they can't), and I want an easier way for that in follow-up". The command is a field
 * of the ask (needs_you kind=action, a task blocked with need=action), one line, shown verbatim with Copy and Open in
 * terminal, which types it into a new terminal tab and focuses it, never pressing Enter.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pickBrief, validateNeedsYou, briefSchema } from "../shared/brief";
import { COMMAND_LINES_ERROR, TERMINAL_PANEL, canOpenTerminal, commandError, commandFromContext, knownTerminal, openInTerminal, terminalInFront, terminalName, typedClaim, type TerminalRef } from "../shared/terminal-command";
import { updateObligation } from "../server/obligations";
import { syncTaskQuestions } from "../server/questions";
import { isDoneOnly, isOpen } from "../shared/questions";
import type { Workspace } from "../shared/model";
import { clock, workspace } from "./fixtures";

const root = join(import.meta.dirname, "..");
const noPr = (ref: string) => { throw new Error(`no PR ${ref}`); };
const RUN = "gh auth login --hostname github.example.com";

test("needs_you takes an action's command as its own field, one line", () => {
  const call = validateNeedsYou({ ask: "Log in to the example forge so I can push", kind: "action", command: `  ${RUN}  ` }, noPr);
  assert.equal(call.command, RUN, "trimmed, otherwise verbatim");
  const brief = pickBrief({ agent: call });
  assert.equal(brief.command, RUN);
  assert.deepEqual(brief.moves.map(m => m.kind), ["done"], "Done stays the card's move");
  assert.equal(briefSchema.parse({ id: "brief:t", source: "agent", kind: "action", ask: "x", at: "2026-12-17T00:00:00Z", sourceLine: null }).command, null, "an older brief reads back with none");
});

test("a multi-line command is refused at the tool, never joined or cut", () => {
  assert.throws(() => validateNeedsYou({ ask: "Run the migration", kind: "action", command: "cd app\nnpm run migrate" }, noPr), { message: COMMAND_LINES_ERROR });
  assert.match(COMMAND_LINES_ERROR, /&&|script/, "the refusal says what to send instead");
  assert.throws(() => validateNeedsYou({ ask: "Pick one", kind: "decision", command: RUN }, noPr), /only for kind "action"/);
  assert.match(commandError("echo \u001b[2J") ?? "", /control characters/);
  assert.match(commandError("x".repeat(501)) ?? "", /500/);
  assert.equal(commandError("make deploy && make verify"), null);
  // the-card-shows-what-runs: nothing that acts in the terminal, can't be seen or turns the words around.
  for (const c of ["\t", "\u009b31m", "\u0085", "\u202e", "\u2066", "\u200f", "\u061c", "\u200b", "\u200d", "\u2060", "\ufeff", "\u00ad", "\u3164", "\ufe0f", "\u2028", "\u2029", "\u{e0041}"]) assert.match(commandError(`echo a${c}b`) ?? "", /what the card shows must be what runs/, JSON.stringify(c));
  for (const c of ["echo \u05e9\u05dc\u05d5\u05dd", "echo \u0645\u0631\u062d\u0628\u0627", "echo \u4f60\u597d caf\u00e9 cafe\u0301", "echo \u0928\u092e\u0938\u094d\u0924\u0947", "echo \u{1f680}", "awk '!seen[$0]++' a.txt | sort > \"b c\""]) assert.equal(commandError(c), null, c);
});

test("back-compat: one one-line sh block in an action's context becomes the command", () => {
  const call = validateNeedsYou({ ask: "Log in to the example forge", kind: "action", context: `The token expired. Run:\n\`\`\`sh\n$ ${RUN}\n\`\`\`` }, noPr);
  assert.equal(call.command, RUN, "the prompt sign is dropped");
  assert.equal(call.context, "The token expired.", "the lead-in pointing at the block goes with it: no \"Run:\"");
  assert.equal(commandFromContext(`Please run this in your terminal:\n\`\`\`sh\n${RUN}\n\`\`\``)?.context, null);
  assert.equal(commandFromContext(`The cache is stale, so run it.\n\`\`\`sh\n${RUN}\n\`\`\``)?.context, "The cache is stale, so run it.", "a sentence that only mentions running stays");
  // Nothing is guessed: two blocks, or a block of several lines, stay in the context as they were.
  const two = "```sh\nmake a\n```\nthen\n```sh\nmake b\n```";
  assert.equal(validateNeedsYou({ ask: "Run both builds", kind: "action", context: two }, noPr).command, undefined);
  assert.equal(commandFromContext("```bash\ncd app\nmake\n```"), null);
  assert.equal(validateNeedsYou({ ask: "Pick a cache", kind: "decision", decisions: [{ question: "Which?" }], context: "```sh\nmake\n```" }, noPr).command, undefined, "only an action takes one");
});

const MAIN = "main-agent";
const card = (w: Workspace) => w.questions.find(q => q.via === "task" && isOpen(q))!;

test("a task blocked on an action carries its command onto its Done card, kept in step in place", () => {
  const w = workspace({ prs: [], obligations: [] });
  const o = updateObligation(w, { title: "Forge login", status: "blocked", evidence: "Push failed: token expired.", ask: "Log in to the example forge", command: RUN, caller: MAIN });
  assert.equal(o.need, "action", "a command makes it an action");
  syncTaskQuestions(w, clock);
  const q = card(w);
  assert.ok(isDoneOnly(q));
  assert.equal(q.command, RUN);
  // A blocked update that leaves the command out keeps it; a new one replaces it on the same card.
  updateObligation(w, { id: o.id, status: "blocked", evidence: "Still blocked.", caller: MAIN });
  assert.equal(w.obligations[0].command, RUN);
  updateObligation(w, { id: o.id, status: "blocked", evidence: "Other host.", command: "gh auth refresh", caller: MAIN });
  syncTaskQuestions(w, clock);
  assert.equal(card(w).id, q.id, "same card, same id");
  assert.equal(card(w).command, "gh auth refresh");
  // "" clears it; a new ask without one drops it.
  updateObligation(w, { id: o.id, status: "blocked", evidence: "e", command: "", caller: MAIN });
  syncTaskQuestions(w, clock);
  assert.equal(card(w).command, undefined);
  updateObligation(w, { id: o.id, status: "blocked", evidence: "e", command: RUN, caller: MAIN });
  updateObligation(w, { id: o.id, status: "blocked", evidence: "e", ask: "Approve the deploy in the dashboard", caller: MAIN });
  assert.equal(w.obligations[0].command, undefined);
  // Leaving blocked drops it.
  updateObligation(w, { id: o.id, status: "blocked", evidence: "e", ask: "Log in again", command: RUN, caller: MAIN });
  updateObligation(w, { id: o.id, status: "pending", evidence: "e", caller: MAIN });
  assert.equal(w.obligations[0].command, undefined);
});

test("a task's command needs its own action ask", () => {
  const w = workspace({ prs: [], obligations: [] });
  assert.throws(() => updateObligation(w, { title: "Build", status: "pending", evidence: "e", command: RUN, caller: MAIN }), /blocked task's own ask/);
  assert.throws(() => updateObligation(w, { title: "Build", status: "blocked", evidence: "e", ask: "Which region?", need: "decision", command: RUN, caller: MAIN }), /need=action/);
  assert.throws(() => updateObligation(w, { title: "Build", status: "blocked", evidence: "e", ask: "Run it", command: "a\nb", caller: MAIN }), { message: COMMAND_LINES_ERROR });
});

test("Open in terminal types the command without Enter, in a tab named after it, and focuses it by the app's own ref", async () => {
  const writes: string[] = []; const created: unknown[] = []; const focused: string[] = [];
  const typed = new Map<string, string>();
  const r = await openInTerminal({
    create: async o => { created.push(o); return { id: "term-7", write: (d: string) => { writes.push(d); return d.length; } }; },
    focus: id => { focused.push(id); },
    workspaceId: "ws-1", command: RUN, typed,
  });
  assert.deepEqual(r, { id: "term-7", reused: false, focused: true, landed: null });
  assert.deepEqual(created, [{ workspaceId: "ws-1", name: "gh auth login" }], "the tab is named after the command");
  assert.deepEqual(writes, [RUN], "written once, literally");
  assert.ok(writes.every(w => !/[\r\n]/.test(w)), "never a newline, so nothing runs");
  assert.deepEqual(focused, ["term-7"]);
  // The app's list hears of a new terminal a moment after create: the focus is retried until it can open the tab.
  let refusals = 2; const waits: number[] = [];
  await openInTerminal({ create: async () => ({ id: "term-8", write: () => 0 }), focus: () => { if (refusals-- > 0) throw new Error("not listed yet"); },
    workspaceId: "ws-2", command: RUN, typed: new Map(), wait: async ms => { waits.push(ms); } });
  assert.equal(waits.length, 2);
  const slow = await openInTerminal({ create: async () => ({ id: "t", write: () => 0 }), focus: () => { throw new Error("not listed"); }, workspaceId: "w", command: RUN, typed: new Map(), wait: async () => undefined });
  assert.deepEqual(slow, { id: "t", reused: false, focused: false, landed: null }, "a focus that gives up still leaves the command typed, never an error");
  await assert.rejects(openInTerminal({ create: async () => { throw new Error("must not open"); }, focus: () => undefined, workspaceId: "w", command: "a\nb", typed: new Map() }), { message: COMMAND_LINES_ERROR });
});

test("a second Open in terminal reuses the same tab and never types the command twice", async () => {
  const writes: string[] = []; const focused: string[] = []; let made = 0;
  const typed = new Map<string, string>();
  const terminals = new Set<string>();
  const open = () => openInTerminal({
    create: async () => { const id = `term-${++made}`; terminals.add(id); return { id, write: (d: string) => { writes.push(d); return d.length; } }; },
    focus: id => { if (!terminals.has(id)) throw new Error("gone"); focused.push(id); },
    alive: id => terminals.has(id), workspaceId: "ws-1", command: RUN, typed, wait: async () => undefined,
  });
  assert.deepEqual(await open(), { id: "term-1", reused: false, focused: true, landed: null });
  assert.deepEqual(await open(), { id: "term-1", reused: true, focused: true, landed: null }, "the second press focuses the same tab");
  assert.deepEqual(await open(), { id: "term-1", reused: true, focused: true, landed: null });
  assert.deepEqual(writes, [RUN], "typed exactly once over three presses");
  assert.deepEqual(focused, ["term-1", "term-1", "term-1"]);
  // The developer closed that tab: the next press opens a new one and types the command there, once.
  terminals.delete("term-1");
  assert.deepEqual(await open(), { id: "term-2", reused: false, focused: true, landed: null });
  assert.deepEqual(writes, [RUN, RUN]);
  // While the app's list hasn't loaded (alive unknown), a known tab is still focused, not typed into again.
  const lists = new Map([[JSON.stringify(["ws-9", RUN]), "term-2"]]);
  const again = await openInTerminal({ create: async () => { throw new Error("must not create"); }, focus: id => { focused.push(id); }, alive: () => null, workspaceId: "ws-9", command: RUN, typed: lists });
  assert.deepEqual(again, { id: "term-2", reused: true, focused: true, landed: null });
});

test("a new terminal is focused, then gets the command once its prompt is drawn and still, so the shell never shows it twice", async () => {
  // The tab is focused first (its pane sizes the terminal; the shell redraws on that resize), then the prompt is awaited.
  const screens = ["", "", "dev@acme:~/a", "dev@acme:~/app$", "dev@acme:~/app$", "dev@acme:~/app$"]; const events: string[] = [];
  await openInTerminal({
    create: async () => ({ id: "t1", write: (d: string) => { events.push(`write:${d}`); return d.length; },
      capture: async () => { const screen = screens.shift() ?? "dev@acme:~/app$"; events.push(`read:${screen}`); return { lines: [screen] }; } }),
    focus: id => { events.push(`focus:${id}`); }, workspaceId: "w", command: RUN, typed: new Map(), wait: async () => undefined,
  });
  // Focus, then at least the settle window of reads (the pane mounts and resizes the terminal), then the write.
  const typedAt = events.indexOf(`write:${RUN}`);
  assert.equal(events[0], "focus:t1");
  assert.equal(events.filter(e => e.startsWith("write:")).length, 1);
  assert.equal(events.slice(0, typedAt).filter(e => e.startsWith("read:")).length, 12, "the settle window, the prompt already still");
  // A tab that couldn't be focused has no pane to wait for: the prompt alone decides.
  const quick: string[] = []; const seq = ["", "dev@acme:~/app$", "dev@acme:~/app$", "dev@acme:~/app$"];
  await openInTerminal({ create: async () => ({ id: "t3", write: (d: string) => { quick.push(`write:${d}`); return 0; }, capture: async () => { quick.push("read"); return { lines: [seq.shift() ?? "dev@acme:~/app$"] }; } }),
    focus: () => { throw new Error("not listed"); }, workspaceId: "w", command: RUN, typed: new Map(), wait: async () => undefined });
  assert.deepEqual(quick.slice(0, quick.indexOf(`write:${RUN}`) + 1), ["read", "read", "read", "read", `write:${RUN}`]);
  // A shell that never draws a prompt still gets the command after a few seconds.
  let reads = 0; const writes: string[] = [];
  await openInTerminal({ create: async () => ({ id: "t2", write: (d: string) => { writes.push(d); return 0; }, capture: async () => ({ lines: [String(reads++)] }) }),
    focus: () => undefined, workspaceId: "w", command: RUN, typed: new Map(), wait: async () => undefined });
  assert.deepEqual(writes, [RUN]); assert.ok(reads <= 60 + 20, "bounded: the prompt wait, then the tidy watch");
});

test("a late resize that draws the command twice is tidied with Ctrl+L, which runs nothing", async () => {
  const writes: string[] = []; let screen = ["dev@acme:~/app$ "];
  const r = await openInTerminal({
    create: async () => ({ id: "t9", write: (d: string) => { writes.push(d); if (d === RUN) screen = [`dev@acme:~/app$ ${RUN}`]; if (d === "\f") screen = [`dev@acme:~/app$ ${RUN}`]; return d.length; },
      capture: async () => ({ lines: screen }) }),
    focus: () => undefined, workspaceId: "w", command: RUN, typed: new Map(),
    // The pane resizes the terminal a while after the write: the shell's redraw leaves the old line above.
    wait: async () => { if (writes.includes(RUN) && !writes.includes("\f")) screen = [`dev@acme:~/app$ ${RUN.slice(0, 10)}`, RUN.slice(10), `dev@acme:~/app$ ${RUN}`]; },
  });
  await r.tidied;
  assert.deepEqual(writes, [RUN, "\f"], "typed once, then one Ctrl+L; never a newline or Enter");
  assert.ok(writes.every(w => !/[\r\n]/.test(w)));
});

test("the terminal tab is named after the command's leading words", () => {
  assert.equal(terminalName("gh auth login --hostname forge.example.com --web"), "gh auth login");
  assert.equal(terminalName("npm run build"), "npm run build");
  assert.equal(terminalName("FOO=1 BAR=2 make deploy-staging"), "make deploy-staging");
  assert.equal(terminalName("docker compose up -d"), "docker compose up");
  assert.equal(terminalName("./scripts/a-really-long-script-name-for-release.sh --dry"), "./scripts/a-really-long-script\u2026");
  assert.ok(terminalName("x".repeat(80)).length <= 32);
});

test("the focus uses the app's own ref from its list: Paseo finds a terminal by the ref's identity", () => {
  const own: TerminalRef = Object.freeze({ kind: "terminal", key: JSON.stringify(["host-b", "term-7"]), hostId: "host-b", id: "term-7" });
  const list: TerminalRef[] = [Object.freeze({ ...own, id: "term-1", key: "x" }), own];
  assert.equal(knownTerminal(list, "host-b", "term-7"), own, "the same object, not an equal one");
  assert.equal(knownTerminal(list, "host-a", "term-7"), null, "another host's terminal with the same id is not it");
  assert.equal(knownTerminal([], "host-b", "term-7"), null, "not listed yet");
});

test("the button shows only where the host can open and focus a terminal", () => {
  const modern = { create: async () => ({ id: "x", write: () => 0 }), ref: () => ({ focus: () => undefined }) };
  assert.equal(canOpenTerminal(modern, "host-a"), true);
  assert.equal(canOpenTerminal({ create: modern.create, ref: () => ({}) }, "host-a"), false, "a ref that can't focus (no reference API)");
  assert.equal(canOpenTerminal(undefined, "host-a"), false, "Paseo before terminals on the plugin API");
  assert.equal(canOpenTerminal({ create: modern.create, ref: () => { throw new Error("no host"); } }, "host-a"), false);
  assert.equal(canOpenTerminal(modern, null), false, "host not known yet");
});

test("every surface draws the command through the one row, and the tools and instructions say where it goes", async () => {
  for (const f of ["client/brief.tsx", "client/questions.tsx"]) assert.match(await readFile(join(root, f), "utf8"), /<CommandRow command=/, f);
  const mcp = await readFile(join(root, "server/mcp.mjs"), "utf8");
  assert.match(mcp.split("\n").find(l => l.includes('["needs_you",'))!, /command: \{ \.\.\.string, maxLength: 500/);
  assert.match(mcp.split("\n").find(l => l.includes('["update_obligation",'))!, /command: string/);
  const { needsYouInstruction } = await import("../shared/agent-text.mjs");
  assert.match(needsYouInstruction, /to run: command\)/);
});

/**
 * open-in-terminal-lands-on-typed-tab (2026-12-20, the developer: "I clicked open in terminal, it opened a terminal and
 * pasted it there, but routed me to a different terminal tab, one that was open from before, so I just waited and
 * waited and the text didn't apear in the terminal"). Paseo accepted the focus and left the older tab in front; the
 * card said "Typed in the terminal". What it types into is the tab the developer lands on, checked by id.
 */
function app(tabs: string[], front: string) {
  // A workspace layout as Paseo's useWorkspaceLayout reports it: terminal tabs by id, one focused.
  const state = { tabs: tabs.map(id => ({ id: `tab-${id}`, paneId: "main", panelId: TERMINAL_PANEL, params: { terminalId: id } })), panes: [{ id: "main", kind: "main" }], focusedTabId: `tab-${front}` };
  return state;
}

test("Open in terminal lands the developer on the tab it typed into, checked by id, bringing it forward when the focus left another tab in front", async () => {
  // The bug's shape: the focus call returns, the older terminal stays in front.
  const state = app(["old"], "old"); const fronted: string[] = []; const events: string[] = [];
  const r = await openInTerminal({
    create: async () => { state.tabs.push({ id: "tab-new", paneId: "main", panelId: TERMINAL_PANEL, params: { terminalId: "new" } }); return { id: "new", write: (d: string) => { events.push(`write:${d}`); return 0; } }; },
    focus: () => { events.push("focus"); /* accepted, but nothing moved */ },
    landed: id => terminalInFront(state, id), front: id => { fronted.push(id); events.push("front"); state.focusedTabId = `tab-${id}`; },
    workspaceId: "w", command: RUN, typed: new Map(), wait: async () => undefined,
  });
  assert.equal(r.landed, true, "in front by id once brought forward");
  assert.deepEqual(fronted, ["new"]);
  assert.ok(events.indexOf("front") < events.indexOf(`write:${RUN}`), "brought forward before the command is typed");
  assert.equal(typedClaim(r.landed), "front");
  // A layout that never lets it come forward: typed all the same, and the card must not claim it is in front.
  const stuck = app(["old"], "old");
  const miss = await openInTerminal({
    create: async () => { stuck.tabs.push({ id: "tab-n2", paneId: "main", panelId: TERMINAL_PANEL, params: { terminalId: "n2" } }); return { id: "n2", write: () => 0 }; },
    focus: () => undefined, landed: id => terminalInFront(stuck, id), front: () => undefined,
    workspaceId: "w", command: RUN, typed: new Map(), wait: async () => undefined,
  });
  assert.equal(miss.landed, false); assert.equal(typedClaim(miss.landed), "behind");
  // A focus that moves the developer off the tab while the shell starts is caught by the read after the write.
  const late = app(["old"], "old"); let writes = 0;
  const moved = await openInTerminal({
    create: async () => { late.tabs.push({ id: "tab-n3", paneId: "main", panelId: TERMINAL_PANEL, params: { terminalId: "n3" } }); return { id: "n3", write: () => { writes++; late.focusedTabId = "tab-old"; return 0; } }; },
    focus: () => { late.focusedTabId = "tab-n3"; }, landed: id => terminalInFront(late, id), front: id => { late.focusedTabId = `tab-${id}`; },
    workspaceId: "w", command: RUN, typed: new Map(), wait: async () => undefined,
  });
  assert.equal(moved.landed, true); assert.equal(late.focusedTabId, "tab-n3"); assert.equal(writes, 1);
  // A second press confirms the remembered tab the same way.
  const typed = new Map([[JSON.stringify(["w", RUN]), "n3"]]); late.focusedTabId = "tab-old";
  const again = await openInTerminal({ create: async () => { throw new Error("must not create"); }, focus: () => undefined, landed: id => terminalInFront(late, id), front: id => { late.focusedTabId = `tab-${id}`; }, workspaceId: "w", command: RUN, typed, wait: async () => undefined });
  assert.deepEqual(again, { id: "n3", reused: true, focused: true, landed: true });
});

test("where the app can't say which tab is in front, the card names the tab instead of claiming it is in front", async () => {
  assert.equal(terminalInFront({ tabs: [], focusedTabId: null }, "t"), null, "a workspace this client's layout doesn't know");
  assert.equal(terminalInFront(null, "t"), null);
  assert.equal(terminalInFront(app(["a", "b"], "a"), "b"), false);
  assert.equal(terminalInFront(app(["a", "b"], "b"), "b"), true);
  const r = await openInTerminal({ create: async () => ({ id: "x", write: () => 0 }), focus: () => undefined, landed: () => null, workspaceId: "w", command: RUN, typed: new Map(), wait: async () => undefined });
  assert.equal(typedClaim(r.landed), "unconfirmed");
  const words = await readFile(join(root, "shared/text/needs-you.ts"), "utf8");
  assert.match(words, /typedTab: \["Typed in the terminal tab \\u201c\{\{name\}\}\\u201d\. Press Enter there to run it\."/);
  assert.match(words, /typedBehind: \["Typed in the terminal tab \\u201c\{\{name\}\}\\u201d, but it isn't in front\./);
  const card = await readFile(join(root, "client/command-row.tsx"), "utf8");
  assert.match(card, /claim === "front" \? t\("needsYou\.command\.typed"\)/, "\"Typed in the terminal\" only for a confirmed landing");
  assert.match(card, /typedTab/); assert.match(card, /typedBehind/);
});

test("the app's terminal list is read for the workspace's own host, so another host's terminal error never empties it", async () => {
  // Paseo's useTerminals throws when any host it reaches reports a terminal error; unscoped, the boundary dropped the
  // list and every focus failed while the card said the command was in front.
  const card = await readFile(join(root, "client/command-row.tsx"), "utf8");
  assert.match(card, /useTerminals!\(\{ hosts: \[hostId\] \}\)/);
  assert.doesNotMatch(card, /useTerminals!\(\)/);
});

test("the landing check ends on a read, never a wait: a tab that comes forward during a last wait is not reported behind", async () => {
  // Reuse path, a layout that never shows the tab: whatever the check returns was read last, not before a final pause.
  const log: string[] = [];
  const typed = new Map([[JSON.stringify(["w", RUN]), "t1"]]);
  const r = await openInTerminal({ create: async () => { throw new Error("must not create"); }, focus: () => undefined,
    landed: () => { log.push("read"); return false; }, front: () => undefined,
    workspaceId: "w", command: RUN, typed, wait: async () => { log.push("wait"); } });
  assert.equal(r.landed, false);
  assert.equal(log.at(-1), "read", `the check ends on a read: ${log.join(",")}`);
});

test("the typed terminal is remembered as soon as the command is written, before the landing check settles", async () => {
  // Another row with the same command, pressed while the check after the write runs, must find this terminal.
  const typed = new Map<string, string>(); const key = JSON.stringify(["w", RUN]); let written = false; const seen: (string | undefined)[] = [];
  await openInTerminal({ create: async () => ({ id: "n", write: () => { written = true; return 0; } }), focus: () => undefined,
    landed: () => { if (written) seen.push(typed.get(key)); return true; },
    workspaceId: "w", command: RUN, typed, wait: async () => undefined });
  assert.ok(seen.length > 0, "the check runs after the write");
  assert.deepEqual([...new Set(seen)], ["n"], "remembered before the check after the write");
});

test("a new press clears the card's earlier landing claim, so the line waits for this press's own check", async () => {
  const card = await readFile(join(root, "client/command-row.tsx"), "utf8");
  const open = card.slice(card.indexOf("const open = () => {"), card.indexOf("void openInTerminal("));
  assert.match(open, /CLAIM\.delete\(key!?\)/, "the claim is cleared before the new press's check starts");
});

test("a-typed-command-reports-its-end: the new tab starts what the worker prepared, and a plain terminal without it", async () => {
  const start = { command: "/bin/sh", args: ["/data/launch.sh", "/data/run", "gh"] };
  const open = async (prepare: () => Promise<typeof start | null>) => {
    const made: Record<string, unknown>[] = []; const writes: string[] = [];
    await openInTerminal({ create: async o => { made.push(o); return { id: "t", write: d => { writes.push(d); return d.length; } }; }, focus: () => undefined, workspaceId: "w", command: RUN, typed: new Map(), prepare, wait: async () => { await new Promise(r => setImmediate(r)); } });
    assert.deepEqual(writes, [RUN], "typed, never run"); return made[0];
  };
  const plain = { workspaceId: "w", name: "gh auth login" };
  assert.deepEqual(await open(async () => start), { ...plain, ...start });
  assert.deepEqual(await open(async () => null), plain, "a shell that can't report");
  assert.deepEqual(await open(async () => { throw new Error("no such RPC"); }), plain, "an older Follow-up on that host");
  assert.deepEqual(await open(() => new Promise(() => undefined)), plain, "no answer in time");
});
