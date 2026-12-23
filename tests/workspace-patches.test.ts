// a-click-draws-in-its-frame (invariant 1143), for the moves that change a workspace's own fields. 2026-12-21, the
// click-timing audit (task ead72c6f, rows 14-20): Mark important took ~805 ms at a 300 ms round trip, the panel's
// Auto-send switch ~895 ms, and Stop following left the row on Home for seconds. Root cause: nothing on the client drew
// the move; runAction and the switch awaited the RPC, then the feed push (and a no-key invalidateQueries() refetched
// every query). Now the click puts a patch in client/pending-patches.ts and every surface reads through
// withPendingPatches (shared/optimistic-patches.ts), beside the removals and the answers in flight.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { FOLLOW, PASEO, endedFactAgents, factAgents, fits, heldFollows, settledFollows, settledPatches, withPendingPatches, withoutEndedFacts } from "../shared/optimistic-patches";
import { controlWorkspace } from "../server/agent-actions";
import { liveFacts } from "../server/inbox";
import type { InboxRow } from "../shared/inbox";
import { buildHome } from "../shared/home";
import { INVARIANTS } from "../shared/status-invariants";
import type { Workspace } from "../shared/model";
import type { State } from "../shared/model";
import { clock, pr, workspace } from "./fixtures";
import { act, create, createElement } from "./support/render";

const patches = await import("../client/pending-patches");
const toasts = await import("../client/toast-store");
const { useRowMenu } = await import("../client/row-actions");
const { createPaseoWorkspaces } = await import("../client/home-data");
const { QueryClientProvider } = await import("@tanstack/react-query");
const { testQueryClient } = await import("./support/query-client");
const { rpc, paseoHost } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown }; paseoHost: { set: (api: unknown) => void } };

const iso = (t = clock) => new Date(t).toISOString();
const clear = () => patches.settlePatches(Object.keys(patches.pendingPatches()));
const tick = () => new Promise(r => setTimeout(r, 0));
// Fictional: acme's lantern workspace, with a helper root agent and an open question (so Later has something to put off).
const question = { id: "Q1", title: "Which colour?", question: "Which colour should the lantern glow?", options: [{ letter: "A", label: "Amber" }, { letter: "B", label: "Blue" }], recommend: null, big: null, background: null, links: [], prKey: null, taskId: null, taskRevision: null, askedBy: "agent-lantern", askedAt: iso(), mode: "work-around", closed: null, answer: null };
const lantern = workspace({ id: "ws-lantern", title: "Lantern glow", mainAgentId: "agent-lantern", contributorAgentIds: ["agent-wick"], hold: "Paused by the developer", questions: [question], prs: [pr({ registeredAgentId: "agent-helper" } as never)] } as never);
const orchard = workspace({ id: "ws-orchard", title: "Orchard paths", mainAgentId: "agent-orchard", prs: [pr({ key: "example/app#2", number: 2, registeredAgentId: "agent-shared" } as never)] } as never);
const drawn = () => withPendingPatches(lantern, patches.pendingPatches());
const serverAfter = (input: Parameters<typeof controlWorkspace>[1]) => controlWorkspace({ workspaces: [structuredClone(lantern)] } as unknown as State, input, clock + 1000);

test("withPendingPatches: the same object when nothing applies; the patch merged when one does", () => {
  assert.equal(withPendingPatches(lantern, {}), lantern);
  const pending = { "ws-lantern/important": { at: clock, set: { important: { at: iso(), by: "developer" } } } };
  assert.equal(withPendingPatches(orchard, pending), orchard, "another workspace's patch");
  const out = withPendingPatches(lantern, pending);
  assert.notEqual(out, lantern); assert.ok(out.important);
  assert.equal(withPendingPatches(out, pending), out, "a copy that already shows it is kept");
  assert.equal(withPendingPatches(lantern, { [`${PASEO}ws-lantern/pin`]: { at: clock, set: { pinnedAt: iso() } } }), lantern, "Paseo's row's patch never touches Follow-up's record");
});

test("settledPatches: only a confirmed patch the server's copy shows", () => {
  const k = "ws-lantern/important";
  const set = { important: { at: iso(), by: "developer" } };
  const marked = { ...lantern, important: { at: iso(clock + 5), by: "developer" } };
  assert.deepEqual(settledPatches(marked, { [k]: { at: clock, set, settle: { important: Boolean } } }), [], "not confirmed yet");
  assert.deepEqual(settledPatches(lantern, { [k]: { at: clock, set, settle: { important: Boolean }, confirmed: true } }), [], "the server's copy doesn't show it");
  assert.deepEqual(settledPatches(marked, { [k]: { at: clock, set, settle: { important: Boolean }, confirmed: true } }), [k]);
  assert.ok(fits({ snooze: { until: "x", at: "y" } }, { snooze: { until: "x" } }) && !fits({ snooze: null }, { snooze: { until: "x" } }));
  assert.ok(fits({}, { important: null }), "absent is null");
});

/** The row menu over fake sources; control replies when the test says. */
async function rowMenu() {
  let answer!: { release: (v: unknown) => void; refuse: (e: unknown) => void };
  const asked: unknown[] = [];
  const reply = rpc.reply;
  rpc.reply = (_name, input) => { asked.push(input); return new Promise((release, refuse) => { answer = { release, refuse }; }); };
  const sources = { inbox: { rows: () => [], refresh: () => undefined, noteLater: () => undefined }, live: { get: (id: string) => [lantern, orchard].find(w => w.id === id), all: () => [lantern, orchard], refresh: () => undefined }, paseo: { get: () => undefined }, extras: { view: () => ({}) } };
  let menu!: ReturnType<typeof useRowMenu>;
  function Probe() { menu = useRowMenu({ sources: sources as never, openFull: () => undefined, openQuestion: () => undefined, overseerOn: false }); return null; }
  let r!: { unmount(): void };
  await act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(Probe, {}))) as never; });
  const s = { key: "ws:ws-lantern", agentId: null, workspaceId: "ws-lantern", title: "Lantern glow", agent: null, readyToArchive: false } as never;
  return { pick: (action: string, arg?: string) => menu.pick(s, { key: action, action, label: action, arg } as never), answer: () => answer, asked, end: () => { r.unmount(); rpc.reply = reply; } };
}

// Each move: what the drawn row shows on the click, and the server's own write for the same input (controlWorkspace).
const MOVES: { action: string; arg?: string; key: string; input: Parameters<typeof controlWorkspace>[1]; shows: (w: Workspace) => boolean }[] = [
  { action: "important", key: "important", input: { workspaceId: "ws-lantern", important: true }, shows: w => !!w.important },
  { action: "later_ws", arg: "hour", key: "snooze", input: { workspaceId: "ws-lantern", snooze: { until: "1h" } }, shows: w => !!w.snooze },
  { action: "make_main", arg: "agent-wick", key: "main", input: { workspaceId: "ws-lantern", mainAgentId: "agent-wick" }, shows: w => w.mainAgentId === "agent-wick" },
  { action: "clear_hold", key: "hold", input: { workspaceId: "ws-lantern", clearHold: true }, shows: w => w.hold === null },
];

for (const m of MOVES) test(`row menu ${m.action}: drawn on the click, kept until the server's copy shows it, gone on a refusal`, async () => {
  clear();
  for (const outcome of ["confirm", "refuse"] as const) {
    const menu = await rowMenu();
    try {
      menu.pick(m.action, m.arg);
      assert.ok(m.shows(drawn()), `${m.action}: drawn in the click's frame, before any reply`);
      assert.equal(menu.asked.length, 1);
      const k = `ws-lantern/${m.key}`;
      if (outcome === "refuse") {
        menu.answer().refuse(new Error("Activate this workspace before changing follow-up controls.")); await tick(); await tick();
        assert.ok(!(k in patches.pendingPatches()), "a refusal drops it");
        assert.equal(drawn(), lantern, "the row is as the server has it");
      } else {
        // The server's own write for what the click sent (a Later's until is the client's resolved time).
        const sent = menu.asked[0] as Parameters<typeof controlWorkspace>[1];
        assert.deepEqual(Object.keys(sent).sort(), Object.keys(m.input).sort());
        menu.answer().release(serverAfter(sent)); await tick(); await tick();
        assert.equal(patches.pendingPatches()[k]?.confirmed, true, "a reply confirms it");
        const server = serverAfter(sent);
        assert.ok(m.shows(server), "the server writes what the click drew");
        assert.deepEqual(settledPatches(server, patches.pendingPatches()), [k], "and its copy settles it");
      }
    } finally { menu.end(); clear(); }
  }
});

test("row menu not_important and bring_back_ws draw the field cleared", async () => {
  for (const [action, field] of [["not_important", "important"], ["bring_back_ws", "snooze"]] as const) {
    clear();
    const menu = await rowMenu();
    try {
      menu.pick(action);
      const was = { ...lantern, [field]: field === "snooze" ? { until: "next-event", at: iso(), keys: [] } : { at: iso(), by: "developer" } };
      assert.equal((withPendingPatches(was, patches.pendingPatches()) as Record<string, unknown>)[field], null, action);
    } finally { menu.end(); clear(); }
  }
});

test("Stop following: the workspace's row and its Follow-up flags leave on the click, as the worker's next pass leaves them", async () => {
  clear();
  const menu = await rowMenu();
  try {
    // Fictional: a Follow-up flag (red checks) on lantern's main agent and an agent's own question on its helper.
    const flag = (agentId: string, reason: string) => ({ agentId, workspaceId: "ws-lantern", title: "Main", workspaceTitle: "Lantern glow", multiRoot: false, status: "idle", delegatedFrom: null, resumesAt: null,
      lastActivityAt: iso(), needs: { since: iso(), reasons: [{ reason, at: iso(), detail: "Checks failed on #1", dedupeKey: `${reason}:1` }] }, snooze: null, signedOffAt: null, undoable: false, seq: 1, muteTurn: false, enable_finish_flags: true }) as unknown as InboxRow;
    const rows = [flag("agent-lantern", "ci"), flag("agent-helper", "question")];
    const before = buildHome({ rows, tracked: [lantern], paseo: [], now: clock });
    assert.ok(before.groups.find(g => g.id === "needs")?.items.some(i => i.agentId === "agent-lantern"), "the flag is in Needs you before");
    menu.pick("stop_following");
    const pending = patches.pendingPatches();
    assert.equal(drawn().enable_tracking, false, "unfollowed on the click");
    assert.deepEqual([...endedFactAgents(pending)].sort(), ["agent-helper", "agent-lantern"]);
    const after = buildHome({ rows: withoutEndedFacts(rows, endedFactAgents(pending)) as InboxRow[], tracked: [drawn()], paseo: [], now: clock });
    const needs = after.groups.find(g => g.id === "needs")?.items ?? [];
    assert.ok(!needs.some(i => i.agentId === "agent-lantern"), "Follow-up's flag left Needs you");
    assert.ok(needs.some(i => i.agentId === "agent-helper"), "the agent's own ask stays (invariant 1142)");
    assert.ok(!after.groups.flatMap(g => g.items).some(i => i.key === "ws:ws-lantern"), "no row of its own");
    menu.answer().release({}); await tick(); await tick();
    const held = heldFollows(patches.pendingPatches(), rows);
    assert.deepEqual(settledFollows(patches.pendingPatches(), [], new Set()), [], "a host that never had the agents' rows (another host's inbox) never settles it");
    assert.deepEqual(settledFollows(patches.pendingPatches(), rows, held), [], "settled only once the worker withdrew its flags");
    assert.deepEqual(settledFollows(patches.pendingPatches(), withoutEndedFacts(rows, endedFactAgents(pending)), held), [`ws-lantern/${FOLLOW}`]);
  } finally { menu.end(); clear(); }
});

test("factAgents agrees with the worker's liveFacts: an agent still on a followed workspace keeps its facts", () => {
  const shared = { ...lantern, prs: [...lantern.prs, pr({ key: "example/app#3", number: 3, registeredAgentId: "agent-shared" } as never)] };
  const ended = factAgents(shared, [shared, orchard]);
  assert.deepEqual(ended.sort(), ["agent-helper", "agent-lantern"]);
  const live = liveFacts({ workspaces: [{ ...shared, enable_tracking: false }, orchard] } as never, []);
  for (const id of ended) assert.deepEqual(live.get(id), [], `${id}: the worker withdraws its facts too`);
});

test("Pin, Unpin and a rename draw on Paseo's row at once and settle on Paseo's copy", async () => {
  clear();
  let push!: (u: unknown) => void;
  const client = { paseo: { workspaces: {
    subscribe: (f: (u: unknown) => void) => { push = f; return () => undefined; },
    list: async () => ({ entries: [{ id: "ws-lantern", title: "Lantern glow", pinnedAt: null }], pageInfo: { nextCursor: null }, subscription: { release: async () => undefined } }),
    ref: () => ({ refresh: async () => null }),
  } } };
  const list = createPaseoWorkspaces(client as never);
  try {
    await tick(); await tick();
    const row = list.get("ws-lantern")!;
    assert.equal(list.get("ws-lantern"), row, "no patch: the same row");
    const pin = patches.patchNow("ws-lantern", "pin", { pinnedAt: iso() }, { pinnedAt: Boolean }, PASEO);
    assert.ok(list.get("ws-lantern")!.pinnedAt, "pinned on the click");
    assert.equal(list.get("ws-lantern"), list.get("ws-lantern"), "one object per row and patch set");
    assert.ok(list.all().find(w => w.id === "ws-lantern")!.pinnedAt);
    const named = patches.patchNow("ws-lantern", "name", { name: "Lantern light" }, undefined, PASEO);
    assert.equal(list.get("ws-lantern")!.name, "Lantern light", "renamed on the click");
    pin.confirm(); named.drop();
    assert.equal(list.get("ws-lantern")!.name, "Lantern glow", "a refused rename puts the name back");
    push({ kind: "upsert", workspace: { id: "ws-lantern", title: "Lantern glow", pinnedAt: iso() } });
    assert.deepEqual(Object.keys(patches.pendingPatches()), [], "Paseo's copy shows the pin: settled");
  } finally { await list.stop(); clear(); }
});

test("runAction's optimistic patch is drawn before the work starts, confirmed on success, dropped on a failure", async () => {
  clear();
  let seen: unknown;
  const ok = toasts.runAction({ label: "Mark important", success: null, optimistic: () => patches.patchNow("ws-lantern", "important", { important: { at: iso(), by: "developer" } }), run: async () => { seen = drawn().important; } });
  assert.ok(drawn().important, "drawn synchronously, before runAction's first await");
  assert.equal(await ok, true); assert.ok(seen);
  assert.equal(patches.pendingPatches()["ws-lantern/important"]?.confirmed, true);
  clear();
  const bad = await toasts.runAction({ label: "Mark important", success: null, failure: "Couldn't mark it", optimistic: () => patches.patchNow("ws-lantern", "important", { important: { at: iso(), by: "developer" } }), run: async () => { throw new Error("offline"); } });
  assert.equal(bad, false);
  assert.equal(drawn(), lantern, "a failure puts it back");
});

test("a newer patch of the same key is never confirmed or dropped by an older request", () => {
  clear();
  const first = patches.patchNow("ws-lantern", "important", { important: { at: iso(), by: "developer" } });
  const second = patches.patchNow("ws-lantern", "important", { important: null });
  first.drop(); first.confirm();
  assert.equal(withPendingPatches({ ...lantern, important: { at: iso(), by: "developer" } }, patches.pendingPatches()).important, null, "the newer one still draws");
  assert.equal(patches.pendingPatches()["ws-lantern/important"]?.confirmed, undefined);
  second.drop(); clear();
});

test("every surface reads the overlay: the live store, useWorkspace, Home's model, and the panel's switch", async () => {
  const src = (f: string) => readFile(new URL(`../client/${f}`, import.meta.url), "utf8");
  assert.match(await src("live.tsx"), /withPendingPatches\(withPendingRemovals\(withPendingAnswers\(w, pending, pendingKey\), removed\), patched\)/);
  assert.match(await src("live.tsx"), /subscribePendingPatches\(emit\)/);
  assert.match(await src("workspace-data.ts"), /withPendingPatches\(withPendingRemovals\(withPendingAnswers\(read\$, pending, pendingKey\), removed\), patched\)/);
  assert.match(await src("inbox-store.ts"), /const ended = \(r: InboxRow\) => withoutEndedFacts\(\[r\], endedFactAgents\(pendingPatches\(\)\)\)\[0\]!;\s*const view = \(\) => shown \?\?= \{ rows: \(data\?\.rows \?\? \[\]\)\.map\(r => ended\(/, "every surface's rows lose a Stop following's flags");
  assert.match(await src("inbox-store.ts"), /subscribePendingPatches\(\(\) => \{ shown = null; emit\(\); \}\)/);
  const panel = await src("panel.tsx");
  assert.match(panel, /const setAuto = \(next: boolean\) => \{ const p = patchNow\(w\.id, "auto", \{ enable_auto_sends: next \}\)/);
  assert.equal([...panel.matchAll(/onAuto=\{setAuto\} autoPending=\{false\}/g)].length, 2, "both headers flip on the click and are never disabled while the write is out");
  const rows = await src("row-actions.ts");
  for (const action of ["important", "not_important", "bring_back_ws", "clear_hold", "make_main", "stop_following", "pin", "unpin"])
    assert.match(rows, new RegExp(`case "${action}": (?:\\{[\\s\\S]{0,400}?)?return runAction\\(\\{ label: [^,]+, optimistic: `), `${action} declares its patch`);
  assert.match(rows, /optimistic: \(\) => patchNow\(workspaceId, "snooze", \{ snooze: \{ until,/, "a workspace Later declares its patch (putOff)");
  assert.match(await src("rename.tsx"), /optimistic: named\(workspaceId, title\)/);
});

test("no click refetches every query: invalidateQueries always names what changed", async () => {
  const dir = new URL("../client/", import.meta.url);
  const bare: string[] = [];
  for (const f of await readdir(dir, { recursive: true }) as string[]) {
    if (!/\.tsx?$/.test(f)) continue;
    const text = await readFile(new URL(f, dir), "utf8");
    for (const [i, line] of text.split("\n").entries()) if (/invalidateQueries\(\s*\)/.test(line)) bare.push(`client/${f}:${i + 1}`);
  }
  assert.deepEqual(bare, [], "a no-key invalidateQueries() refetches every query on screen");
});

test("the status invariant holds", () => {
  const inv = INVARIANTS.find(i => i.id === "a-click-draws-in-its-frame");
  assert.ok(inv, "a-click-draws-in-its-frame is in INVARIANTS");
  assert.equal(inv!.check(lantern, clock), null);
});

test("every host's copy of Follow-up shares the page's one patch store", async () => {
  clear();
  // Paseo evaluates each host's bundle apart: a second evaluation of the module stands in for another host's copy.
  const other = await import(`../client/pending-patches.ts?host=${Date.now()}`) as typeof patches;
  assert.notEqual(other.patchNow, patches.patchNow, "a separate module evaluation");
  let heard = 0;
  const off = patches.subscribePendingPatches(() => { heard++; });
  try {
    const p = other.patchNow("ws-lantern", "important", { important: { at: iso(), by: "developer" } });
    assert.ok(drawn().important, "a move another host's copy ran draws in the merged lists too");
    assert.ok(heard > 0, "and wakes this copy's subscribers");
    p.drop();
    assert.equal(drawn(), lantern, "a refusal there puts it back here");
  } finally { off(); clear(); }
});
