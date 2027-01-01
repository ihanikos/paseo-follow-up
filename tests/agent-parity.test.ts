import { DEFAULT_HOME_VIEW } from "../shared/home-arrange";
import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { AgentActions, AGENT_TOOLS, PLANNED_TOOLS, READ_ONLY_TOOLS, SELF_PLANNED_TOOLS, TOOL_INPUT, type AgentActionDeps } from "../server/agent-actions";
import { PARITY, RPC_TOOLS } from "../server/agent-parity";
import { clientRpcs } from "./support/client-rpcs";
import { actionTools, toolList } from "../server/mcp.mjs";
import type { State } from "../shared/model";

/**
 * Tom (2026-11-10): "everything should be able to be done by an agent too". Every RPC the client calls (a button,
 * a switch, a settings field) needs an agent tool that does the same, or an explicit exemption with a reason. A new
 * developer RPC without an entry in server/agent-parity.ts PARITY fails here.
 */
const allToolNames = new Set<string>([...toolList(false, false, true, false, true).map((t: unknown[]) => t[0] as string), ...actionTools.map((t: unknown[]) => t[0] as string)]);

test("parity: every RPC the client calls has an agent tool, or an exemption with a reason", async () => {
  const rpcs = await clientRpcs();
  assert.ok(rpcs.size >= 40, `found only ${rpcs.size} client RPCs; the scan is broken`);
  const missing = [...rpcs].filter(([rpc]) => !PARITY[rpc]).map(([rpc, file]) => `${rpc} (${file})`);
  assert.deepEqual(missing, [], "add each to PARITY in server/agent-parity.ts with its agent tools, or { exempt: reason }");
  for (const [rpc, entry] of Object.entries(PARITY)) {
    assert.ok(rpcs.has(rpc.split("#")[0]), `PARITY has ${rpc}, which the client no longer calls: remove it`);
    if ("tools" in entry) for (const tool of entry.tools) assert.ok(allToolNames.has(tool), `${rpc}: ${tool} isn't an agent tool`);
    else assert.ok(("exempt" in entry ? entry.exempt : entry.pending).length >= 30, `${rpc}: an exemption needs a real reason`);
  }
});

test("parity: the bridge, the server and the annotations agree on every action tool", () => {
  const bridge = actionTools.map((t: unknown[]) => t[0] as string).sort();
  assert.deepEqual(bridge, [...AGENT_TOOLS].sort(), "server/mcp.mjs actionTools and AGENT_TOOLS list the same tools");
  for (const t of actionTools as [string, string, string, Record<string, unknown>, string[]][]) {
    const planned = PLANNED_TOOLS.includes(t[0] as never);
    // report_issue plans and confirms itself (server/report-issue/); its one-line description leaves the steps to its first reply.
    if (SELF_PLANNED_TOOLS.includes(t[0] as never)) { assert.ok(!planned && "confirm" in t[3] && "planId" in t[3], `${t[0]}: runs its own dry run and confirm`); continue; }
    assert.equal(planned, "confirm" in t[3] && "planId" in t[3], `${t[0]}: planned tools take planId and confirm`);
    if (planned) assert.match(t[1], /planId/, `${t[0]}: says it runs with confirm and the planId`);
    if (READ_ONLY_TOOLS.includes(t[0] as never)) assert.ok(!planned, `${t[0]}: a read is never planned`);
  }
  for (const t of RPC_TOOLS) assert.ok(t.kind !== "read" || READ_ONLY_TOOLS.includes(t.name as never), `${t.name}: reads are read-only tools`);
});

type Schema = Record<string, any>;
/** A schema and every alternative inside it, references followed. */
const variants = (s: Schema | undefined, root: Schema): Schema[] => {
  while (s?.$ref) s = (s.$ref as string).split("/").slice(1).reduce((o: any, k) => o?.[k], root);
  return !s || typeof s !== "object" ? [] : [s, ...[...s.anyOf ?? [], ...s.oneOf ?? [], ...s.allOf ?? []].flatMap((k: Schema) => variants(k, root))];
};
const valuesOf = (vs: Schema[]) => { const listed = vs.flatMap(v => v.enum ?? (v.const !== undefined ? [v.const] : [])); return listed.length ? new Set<unknown>([...listed, ...(vs.some(v => v.type === "null") ? [null] : [])]) : null; };
/**
 * Where the bridge's schema (what an agent is shown, and refused by before the worker hears of it) and the worker's
 * disagree: a field or a listed value only one of them has. An object or a string the bridge leaves open is fine: the
 * worker checks it and its error names the choices.
 */
function drift(server: Schema, bridge: Schema, root: Schema, at: string): string[] {
  const a = variants(server, root), b = variants(bridge, bridge), out: string[] = [];
  const av = valuesOf(a), bv = valuesOf(b);
  if (av && bv) { for (const v of av) if (!bv.has(v)) out.push(`${at}: the bridge refuses ${v}`); for (const v of bv) if (!av.has(v)) out.push(`${at}: the worker refuses ${v}`); }
  const pick = (vs: Schema[], k: string) => ({ anyOf: vs.flatMap(v => v.properties?.[k] ? [v.properties[k]] : []) }), names = (vs: Schema[]) => new Set(vs.flatMap(v => Object.keys(v.properties ?? {})));
  const an = names(a), bn = names(b);
  if (an.size && bn.size || at.indexOf(".") < 0) {
    for (const k of bn) if (!an.has(k)) out.push(`${at}.${k}: only in the bridge`);
    for (const k of an) out.push(...(bn.has(k) ? drift(pick(a, k), pick(b, k), root, `${at}.${k}`) : [`${at}.${k}: only in the worker`]));
  }
  const items = (vs: Schema[]) => ({ anyOf: vs.flatMap(v => v.items ? [v.items] : []) }), ai = items(a), bi = items(b);
  return ai.anyOf.length && bi.anyOf.length ? [...out, ...drift(ai, bi, root, `${at}[]`)] : out;
}
/** Fields only the worker takes, on purpose. */
const WORKER_ONLY: Record<string, string> = {
  "dispatch.dry_run": "taken and ignored, for calls written before every dispatch planned first",
  "pr_inbox.wait": "an agent's read always waits for the search: the default, and the only value",
  "set_brief_plan.person": "an old name of set_compass plan: who posts the plan is a Compass source now",
  "set_brief_plan.channels": "an old name of set_compass plan: where it is posted is a Compass source now",
};
test("parity: every action tool takes the same fields and values in the bridge and in the worker (invariant 3)", () => {
  const found = (actionTools as [string, string, string, Schema, string[]][]).flatMap(([name, , , properties]) => {
    const input = TOOL_INPUT[name as keyof typeof TOOL_INPUT]; assert.ok(input, `${name} has no input in the worker`);
    const schema = z.toJSONSchema(input, { io: "input", unrepresentable: "any" }) as Schema;
    return drift(schema, { type: "object", properties }, schema, name);
  });
  const known = Object.keys(WORKER_ONLY).map(k => `${k}: only in the worker`);
  assert.deepEqual(found.filter(f => !known.includes(f)), [], "give server/mcp.mjs and the tool's input in server/agent-parity.ts (or agent-actions.ts) the same fields and values");
  assert.deepEqual(known.filter(k => !found.includes(k)), [], "no longer different: drop it from WORKER_ONLY");
  // The check sees what it is for: a field, a value and a nested value left out.
  const has = z.toJSONSchema(z.strictObject({ op: z.enum(["on", "off"]), who: z.array(z.strictObject({ kind: z.enum(["a", "b"]) })) })) as Schema;
  assert.deepEqual(drift(has, { properties: { op: { enum: ["on"] }, who: { items: { properties: { kind: { enum: ["a", "b", "c"] } } } } } }, has, "t"), ["t.op: the bridge refuses off", "t.who[].kind: the worker refuses c"]);
  assert.deepEqual(drift(has, { properties: { op: {} } }, has, "t"), ["t.who: only in the worker"]);
});

test("the tools that had drifted take what their docs say: Move to npm needs no version", () => {
  const tool = (actionTools as [string, string, string, Schema, string[]][]).find(t => t[0] === "install_update")!;
  assert.deepEqual(tool[4], [], "version or npm: the worker says when neither is given");
});

function rpcFixture(over: Partial<AgentActionDeps> = {}) {
  const calls: { method: string; input: unknown }[] = []; const notes: string[] = [];
  const state = { version: 1, workspaces: [] } as unknown as State;
  let display = { revision: "r1", values: { enable_trust_bypass: true, enable_inbox: true } as Record<string, unknown> };
  const writes: unknown[] = [];
  const deps = {
    store: { snapshot: async () => state, mutate: async <T>(fn: (s: State) => T) => fn(state) },
    prActions: {} as AgentActionDeps["prActions"], engine: {} as AgentActionDeps["engine"],
    inbox: { list: async () => ({ enabled: true, rows: [] }), act: async () => ({ results: [] }), noteAction: async (by: string, agentId: string, action: string) => { notes.push(`${by}>${agentId}:${action}`); } },
    rpc: {
      async validate(method: string, input: unknown) { if (method === "follow.set-follow-settings" && (input as { activeWindowDays?: number }).activeWindowDays === 0) throw new Error("activeWindowDays must be at least 1"); return input; },
      async call(method: string, input: unknown) { calls.push({ method, input }); return { method }; },
    },
    display: { read: async () => display, write: async (revision: string, values: Record<string, unknown>) => { writes.push({ revision, values }); display = { revision: "r2", values }; return { status: "saved" }; } },
    ...over,
  } as AgentActionDeps;
  return { agent: new AgentActions(deps), calls, notes, writes };
}

test("a settings write is planned: the dry run shows before and the change and writes nothing; confirm runs the button's RPC", async () => {
  const f = rpcFixture();
  const plan = await f.agent.run("orchestrator", "set_follow_settings", { enable_auto_sends_default: false }) as { dryRun: boolean; planId: string; change: unknown; before: unknown };
  assert.equal(plan.dryRun, true);
  assert.deepEqual(plan.change, { enable_auto_sends_default: false });
  assert.deepEqual(plan.before, { method: "follow.follow-settings" }, "what Settings shows now");
  assert.deepEqual(f.calls.map(c => c.method), ["follow.follow-settings"], "the dry run only read");
  await assert.rejects(f.agent.run("someone-else", "set_follow_settings", { confirm: true, planId: plan.planId }), /different tool or agent/);
  await f.agent.run("orchestrator", "set_follow_settings", { confirm: true, planId: plan.planId });
  assert.deepEqual(f.calls.at(-1), { method: "follow.set-follow-settings", input: { enable_auto_sends_default: false } });
  assert.deepEqual(f.notes, ["agent:orchestrator>orchestrator:set_follow_settings"], "audited in the ledger as the agent");
  await assert.rejects(f.agent.run("orchestrator", "set_follow_settings", { confirm: true, planId: plan.planId }), /expired or was already used/);
});

test("reads run the RPC directly; the RPC's own contract rejects bad writes at the dry run", async () => {
  const f = rpcFixture();
  assert.deepEqual(await f.agent.run("a", "reviewer_settings", {}), { method: "follow.reviewer-settings" });
  await assert.rejects(f.agent.run("a", "set_follow_settings", { activeWindowDays: 0 }), /at least 1|too_small|>=1/);
  await f.agent.run("a", "answer_question", { workspaceId: "w", questionId: "Q1", choice: "A" });
  await f.agent.run("a", "rerank_priorities", {});
  await f.agent.run("a", "set_onboarding", { action: "skip" });
  assert.ok(!f.calls.some(c => ["follow.answer-question", "follow.rank-now", "follow.set-onboarding"].includes(c.method)), "planned: nothing runs before confirm");
});

test("inbox_act unsnooze: Bring back now is an agent move too, planned", async () => {
  const f = rpcFixture();
  const plan = await f.agent.run("orchestrator", "inbox_act", { action: "unsnooze", agentIds: ["a2"] }) as { planId: string };
  assert.deepEqual(f.calls, [], "planned: nothing runs before confirm");
  await f.agent.run("orchestrator", "inbox_act", { confirm: true, planId: plan.planId });
  assert.deepEqual(f.calls.at(-1), { method: "follow.inbox-act", input: { action: "unsnooze", agentIds: ["a2"] } });
});
test("never on yourself: an agent can't answer its own brief or act on its own inbox row", async () => {
  const f = rpcFixture();
  await assert.rejects(f.agent.run("me", "brief_action", { agentId: "me", briefId: "b", decisionId: "d1", choice: "A" }), /your own brief/);
  await assert.rejects(f.agent.run("me", "inbox_act", { action: "unsorted_sign_off", agentIds: ["me"] }), /not your own/);
  assert.deepEqual(f.calls, []);
});

test("set_display: trust bypass and the other Display switches, planned, merged into the current document", async () => {
  const f = rpcFixture();
  assert.deepEqual((await f.agent.run("a", "display_settings", {}) as { values: unknown }).values, { home_sort: "priority", sidebar_sort: "priority", home_view: DEFAULT_HOME_VIEW, home_active: "any", sidebar_active: "any", home_detail_fraction: 0.42, catch_up_rail_fraction: 0.28, search_shortcut: "mod-shift-k", open_workspace_on: "view", header_button_opens: "view", prs_files_view: "list", view_choices: {}, enable_pr_beside: false, language: "app", sidebar_rows: "one", enable_trust_bypass: true, enable_inbox: true, enable_ranker: true, enable_follow_up_sidebar_row: true, showSidebar: undefined });
  await assert.rejects(f.agent.run("a", "set_display", { values: { enable_everything: true } }), /unknown setting/);
  const same = await f.agent.run("a", "set_display", { values: { enable_inbox: true } }) as { planId: string | null };
  assert.equal(same.planId, null, "nothing changes, nothing to confirm");
  assert.equal((await f.agent.run("a", "set_display", { values: { enable_pr_beside: false } }) as { planId: string | null }).planId, null, "unset is off, as display_settings says");
  const plan = await f.agent.run("a", "set_display", { values: { enable_trust_bypass: false } }) as { planId: string; changes: unknown };
  assert.deepEqual(plan.changes, [{ key: "enable_trust_bypass", from: true, to: false }]);
  assert.deepEqual(f.writes, []);
  await f.agent.run("a", "set_display", { confirm: true, planId: plan.planId });
  assert.deepEqual(f.writes, [{ revision: "r1", values: { enable_trust_bypass: false, enable_inbox: true } }]);
});

test("use_sidebar_view: planned, audited, writes Display sidebar_view_request; set_display refuses that key (invariant 801)", async () => {
  const f = rpcFixture();
  await assert.rejects(f.agent.run("a", "set_display", { values: { sidebar_view_request: { at: new Date().toISOString(), by: "a" } } }), /use_sidebar_view/);
  const plan = await f.agent.run("orchestrator", "use_sidebar_view", {}) as { dryRun: boolean; planId: string; next: string };
  assert.equal(plan.dryRun, true);
  assert.match(plan.next, /confirm=true/);
  assert.deepEqual(f.writes, [], "the dry run writes nothing");
  const before = Date.now();
  const out = await f.agent.run("orchestrator", "use_sidebar_view", { confirm: true, planId: plan.planId }) as { older: string };
  const written = (f.writes as { values: { sidebar_view_request: { at: string; by: string }; enable_inbox: boolean } }[])[0].values;
  assert.equal(written.enable_inbox, true, "merged into the current document");
  assert.equal(written.sidebar_view_request.by, "orchestrator");
  assert.ok(Date.parse(written.sidebar_view_request.at) >= before - 1000);
  assert.match(out.older, /Settings → Sidebar → View → Follow-up: Needs you/, "older Paseo: names the place");
  assert.deepEqual(f.notes, ["agent:orchestrator>orchestrator:use_sidebar_view"], "audited in the ledger as the agent");
});

test("use_sidebar_view view=default: the request names Paseo's default view; the plan says which (one-click-sidebar-where-paseo-allows-it)", async () => {
  const f = rpcFixture();
  const plan = await f.agent.run("orchestrator", "use_sidebar_view", { view: "default" }) as { planId: string; view: string; next: string };
  assert.equal(plan.view, "Paseo's default sidebar");
  assert.match(plan.next, /view=default/);
  await f.agent.run("orchestrator", "use_sidebar_view", { confirm: true, planId: plan.planId });
  const written = (f.writes as { values: { sidebar_view_request: { view?: string } } }[])[0].values;
  assert.equal(written.sidebar_view_request.view, "default");
  const fu = await f.agent.run("orchestrator", "use_sidebar_view", {}) as { planId: string };
  await f.agent.run("orchestrator", "use_sidebar_view", { confirm: true, planId: fu.planId });
  assert.equal((f.writes as { values: { sidebar_view_request: { view?: string } } }[])[1].values.sidebar_view_request.view, "follow-up", "no view: Follow-up's, as before");
  await assert.rejects(f.agent.run("orchestrator", "use_sidebar_view", { view: "other" }));
});

test("question_settings and set_question_mode: the questions document Settings writes, planned and confirmed (invariant 437)", async () => {
  let doc = { revision: "q1", values: { mode: "work-around" } as Record<string, unknown> };
  const writes: unknown[] = [];
  const f = rpcFixture({ questions: { read: async () => doc, write: async (revision: string, values: Record<string, unknown>) => { writes.push({ revision, values }); doc = { revision: "q2", values }; return { status: "saved" }; } } } as Partial<AgentActionDeps>);
  const read = await f.agent.run("a", "question_settings", {}) as { mode: string; modes: { id: string }[] };
  assert.equal(read.mode, "work-around");
  assert.deepEqual(read.modes.map(m => m.id), ["stop", "work-around", "keep-building"]);
  assert.equal((await f.agent.run("a", "set_question_mode", { mode: "work-around" }) as { planId: string | null }).planId, null, "nothing changes");
  const plan = await f.agent.run("a", "set_question_mode", { mode: "stop" }) as { planId: string; changes: unknown };
  assert.deepEqual(plan.changes, [{ key: "mode", from: "work-around", to: "stop" }]);
  assert.deepEqual(writes, [], "a plan writes nothing");
  await f.agent.run("a", "set_question_mode", { confirm: true, planId: plan.planId });
  assert.deepEqual(writes, [{ revision: "q1", values: { mode: "stop" } }]);
  assert.ok(PLANNED_TOOLS.includes("set_question_mode" as never) && READ_ONLY_TOOLS.includes("question_settings" as never));
});

test("set_question_mode hides the Still needed? row and shows it again, planned like the setting (invariant 1165.3)", async () => {
  let doc = { revision: "q1", values: { mode: "stop", still_needed_after: "30d" } as Record<string, unknown> };
  const f = rpcFixture({ questions: { read: async () => doc, write: async (_: string, values: Record<string, unknown>) => { doc = { revision: `${doc.revision}+`, values }; return { status: "saved" }; } } } as Partial<AgentActionDeps>);
  const set = async (args: Record<string, unknown>) => { const before = doc; const plan = await f.agent.run("a", "set_question_mode", args) as { planId: string }; assert.ok(plan.planId); assert.equal(doc, before, "a plan writes nothing"); await f.agent.run("a", "set_question_mode", { confirm: true, planId: plan.planId }); };
  const until = async () => (await f.agent.run("a", "question_settings", {}) as { still_needed_hidden_until: string | null }).still_needed_hidden_until;
  assert.equal(await until(), null);
  await set({ still_needed_hide: "2w" });
  const days = (Date.parse((await until())!) - Date.now()) / 86_400_000;
  assert.ok(days > 13.9 && days <= 14, `${days} days`); assert.equal(doc.values.still_needed_after, "30d"); assert.equal(doc.values.mode, "stop");
  await set({ still_needed_hide: "show" }); assert.equal(await until(), null);
  await set({ still_needed_hide: "2w" }); await set({ still_needed_after: "7d" });
  assert.equal(await until(), null, "a new period shows the row again");
  // Hidden by the developer between an agent's plan and its confirm: the new period still shows the row.
  const plan = await f.agent.run("a", "set_question_mode", { still_needed_after: "14d" }) as { planId: string; changes: { key: string }[] };
  assert.deepEqual(plan.changes.map(c => c.key), ["still_needed_after"]);
  doc = { revision: "q9", values: { ...doc.values, still_needed_hidden_until: new Date(Date.now() + 86_400_000).toISOString() } };
  await f.agent.run("a", "set_question_mode", { confirm: true, planId: plan.planId });
  assert.equal(await until(), null); assert.equal(doc.values.still_needed_after, "14d");
});

test("set_question_mode turns the Assistant's own ideas back to asking, and never on: that is the developer's press alone (invariant 1612)", async () => {
  let values: Record<string, unknown> = { mode: "stop" };
  const f = rpcFixture({ questions: { read: async () => ({ revision: "q1", values }), write: async (_: string, next: Record<string, unknown>) => { values = next; return { status: "saved" }; } } } as Partial<AgentActionDeps>);
  assert.equal((await f.agent.run("a", "question_settings", {}) as { own_ideas: string }).own_ideas, "ask");
  await assert.rejects(f.agent.run("a", "set_question_mode", { own_ideas: "do" }), /only the developer turns on/);
  values = { mode: "stop", own_ideas: "do" };
  const { planId } = await f.agent.run("a", "set_question_mode", { own_ideas: "ask" }) as { planId: string };
  await f.agent.run("a", "set_question_mode", { confirm: true, planId });
  assert.deepEqual(values, { mode: "stop", own_ideas: "ask" });
});

test("set_display: the one sidebar row is a planned Display switch, and display_settings reads it on by default", async () => {
  const f = rpcFixture();
  const read = await f.agent.run("a", "display_settings", {}) as { values: Record<string, unknown> };
  assert.equal(read.values.sidebar_rows, "one", "unset reads as the default, one row");
  const plan = await f.agent.run("a", "set_display", { values: { sidebar_rows: "four" } }) as { planId: string; changes: unknown };
  assert.deepEqual(plan.changes, [{ key: "sidebar_rows", from: "one", to: "four" }]);
  assert.deepEqual(f.writes, [], "a plan writes nothing");
  await f.agent.run("a", "set_display", { confirm: true, planId: plan.planId });
  assert.equal((f.writes.at(-1) as unknown as { values: Record<string, unknown> }).values.sidebar_rows, "four");
});

test("set_display: 2.9.0's enable_one_sidebar_row still works and lands on sidebar_rows", async () => {
  const f = rpcFixture();
  const plan = await f.agent.run("a", "set_display", { values: { enable_one_sidebar_row: false } }) as { planId: string; changes: unknown };
  assert.deepEqual(plan.changes, [{ key: "sidebar_rows", from: "one", to: "four" }]);
  await f.agent.run("a", "set_display", { confirm: true, planId: plan.planId });
  const saved = (f.writes.at(-1) as unknown as { values: Record<string, unknown> }).values;
  assert.equal(saved.sidebar_rows, "four");
  assert.equal("enable_one_sidebar_row" in saved, false, "the old key is never saved");
});

test("set_display: 2.8's showSidebar still works and lands on enable_follow_up_sidebar_row", async () => {
  const f = rpcFixture();
  const plan = await f.agent.run("a", "set_display", { values: { showSidebar: false } }) as { planId: string; changes: unknown };
  assert.deepEqual(plan.changes, [{ key: "enable_follow_up_sidebar_row", from: true, to: false }]);
  await f.agent.run("a", "set_display", { confirm: true, planId: plan.planId });
  assert.equal((f.writes.at(-1) as { values: Record<string, unknown> }).values.enable_follow_up_sidebar_row, false);
  assert.equal("showSidebar" in (f.writes.at(-1) as { values: Record<string, unknown> }).values, false, "the old name is never written");
});

/**
 * Home's order is a Display setting (2.1): the sort menu and set_display write the same host document, so an agent
 * can set it when asked and the developer's order follows them across devices (home-sort-is-a-display-setting).
 */
/**
 * Display's arrangement (2.5, sidebar-view-is-paseo-s-sidebar-plus-follow-up-s-line): Grouping, Title, Show and the
 * filters are one Display value, home_view, that set_display sets like the menu does. A partial value merges, so an
 * agent asked to group by project never clears the developer's filters.
 */
test("home_view round-trips through set_display, and a partial value merges", async () => {
  const f = rpcFixture();
  await assert.rejects(f.agent.run("a", "set_display", { values: { home_view: { grouping: "loudest" } } }), /home_view/);
  const plan = await f.agent.run("a", "set_display", { values: { home_view: { grouping: "project", show: { branch: true } } } }) as { planId: string; changes: { key: string; to: unknown }[] };
  assert.deepEqual(plan.changes.map(c => c.key), ["home_view"]);
  assert.deepEqual(plan.changes[0]!.to, { ...DEFAULT_HOME_VIEW, grouping: "project", show: { ...DEFAULT_HOME_VIEW.show, branch: true } }, "the rest keeps its value; Show merges item by item");
  await f.agent.run("a", "set_display", { confirm: true, planId: plan.planId });
  assert.equal(((f.writes.at(-1) as { values: { home_view: { grouping: string } } }).values).home_view.grouping, "project");
});

test("home_sort round-trips through set_display and display_settings", async () => {
  const f = rpcFixture();
  await assert.rejects(f.agent.run("a", "set_display", { values: { home_sort: "loudest" } }), /home_sort/);
  const same = await f.agent.run("a", "set_display", { values: { home_sort: "priority" } }) as { planId: string | null };
  assert.equal(same.planId, null, "unset reads as the default order, so choosing it changes nothing");
  const plan = await f.agent.run("a", "set_display", { values: { home_sort: "recent" } }) as { planId: string; changes: unknown };
  assert.deepEqual(plan.changes, [{ key: "home_sort", from: "priority", to: "recent" }, { key: "sidebar_sort", from: "priority", to: "recent" }], "home_sort alone sets both surfaces");
  assert.deepEqual(f.writes, [], "a dry run first");
  await f.agent.run("a", "set_display", { confirm: true, planId: plan.planId });
  assert.deepEqual(f.writes.at(-1), { revision: "r1", values: { enable_trust_bypass: true, enable_inbox: true, home_sort: "recent", sidebar_sort: "recent" } });
  assert.equal((await f.agent.run("a", "display_settings", {}) as { values: { home_sort: string } }).values.home_sort, "recent");
});

// 2.6: the sidebar view's own order. An agent names the surface: sidebar_sort alone moves only the sidebar, and both
// keys set them apart; home_sort alone (what agents sent before) still sets both.
test("sidebar_sort: an agent sets one surface's order without moving the other", async () => {
  const f = rpcFixture();
  const sidebar = await f.agent.run("a", "set_display", { values: { sidebar_sort: "recent" } }) as { planId: string; changes: unknown };
  assert.deepEqual(sidebar.changes, [{ key: "sidebar_sort", from: "priority", to: "recent" }]);
  await f.agent.run("a", "set_display", { confirm: true, planId: sidebar.planId });
  const apart = await f.agent.run("a", "set_display", { values: { home_sort: "name", sidebar_sort: "recent" } }) as { planId: string; changes: unknown };
  assert.deepEqual(apart.changes, [{ key: "home_sort", from: "priority", to: "name" }], "the sidebar already reads Recent");
  await f.agent.run("a", "set_display", { confirm: true, planId: apart.planId });
  const values = (await f.agent.run("a", "display_settings", {}) as { values: { home_sort: string; sidebar_sort: string } }).values;
  assert.deepEqual([values.home_sort, values.sidebar_sort], ["name", "recent"]);
  await assert.rejects(f.agent.run("a", "set_display", { values: { sidebar_sort: "loudest" } }), /sidebar_sort/);
});

test("header_button_opens (invariant 352): an agent reads the default and changes what the header button opens", async () => {
  const f = rpcFixture();
  const read = await f.agent.run("a", "display_settings", {}) as { values: { header_button_opens: string }; header_button_opens: string[] };
  assert.equal(read.values.header_button_opens, "view");
  assert.deepEqual(read.header_button_opens, ["view", "side"]);
  const plan = await f.agent.run("a", "set_display", { values: { header_button_opens: "side" } }) as { planId: string; changes: unknown };
  assert.deepEqual(plan.changes, [{ key: "header_button_opens", from: "view", to: "side" }]);
  await f.agent.run("a", "set_display", { confirm: true, planId: plan.planId });
  assert.equal((await f.agent.run("a", "display_settings", {}) as { values: { header_button_opens: string } }).values.header_button_opens, "side");
  await assert.rejects(f.agent.run("a", "set_display", { values: { header_button_opens: "sidebar" } }), /header_button_opens/);
});

test("sidebar_active and home_active (invariant 294): an agent sets one surface's Active filter, the other stays", async () => {
  const f = rpcFixture();
  const sidebar = await f.agent.run("a", "set_display", { values: { sidebar_active: "7" } }) as { planId: string; changes: unknown };
  assert.deepEqual(sidebar.changes, [{ key: "sidebar_active", from: "any", to: "7" }]);
  await f.agent.run("a", "set_display", { confirm: true, planId: sidebar.planId });
  const values = (await f.agent.run("a", "display_settings", {}) as { values: { home_active: string; sidebar_active: string } }).values;
  assert.deepEqual([values.home_active, values.sidebar_active], ["any", "7"]);
  await assert.rejects(f.agent.run("a", "set_display", { values: { home_active: "3" } }), /home_active/);
});

/**
 * Home's divider (side-panes-are-resizable): the width the developer drags is the Display setting
 * home_detail_fraction, so an agent reads it with display_settings and sets it with set_display (planned, bounded).
 */
test("home_detail_fraction round-trips through set_display and display_settings", async () => {
  const f = rpcFixture();
  await assert.rejects(f.agent.run("a", "set_display", { values: { home_detail_fraction: 0.95 } }), /home_detail_fraction/);
  const same = await f.agent.run("a", "set_display", { values: { home_detail_fraction: 0.42 } }) as { planId: string | null };
  assert.equal(same.planId, null, "unset reads as the default share, so choosing it changes nothing");
  const plan = await f.agent.run("a", "set_display", { values: { home_detail_fraction: 0.55 } }) as { planId: string; changes: unknown };
  assert.deepEqual(plan.changes, [{ key: "home_detail_fraction", from: 0.42, to: 0.55 }]);
  assert.deepEqual(f.writes, [], "a dry run first");
  await f.agent.run("a", "set_display", { confirm: true, planId: plan.planId });
  assert.deepEqual(f.writes.at(-1), { revision: "r1", values: { enable_trust_bypass: true, enable_inbox: true, home_detail_fraction: 0.55 } });
  assert.equal((await f.agent.run("a", "display_settings", {}) as { values: { home_detail_fraction: number } }).values.home_detail_fraction, 0.55);
});

/** The search-from-anywhere key (every-shortcut-is-configurable-and-never-paseo-s) is a Display field agents can set. */
test("search_shortcut round-trips through set_display and display_settings", async () => {
  const f = rpcFixture();
  await assert.rejects(f.agent.run("a", "set_display", { values: { search_shortcut: "mod-k" } }), /search_shortcut/);
  const same = await f.agent.run("a", "set_display", { values: { search_shortcut: "mod-shift-k" } }) as { planId: string | null };
  assert.equal(same.planId, null, "unset reads as the default key, so choosing it changes nothing");
  const plan = await f.agent.run("a", "set_display", { values: { search_shortcut: "none" } }) as { planId: string; changes: unknown };
  assert.deepEqual(plan.changes, [{ key: "search_shortcut", from: "mod-shift-k", to: "none" }]);
  await f.agent.run("a", "set_display", { confirm: true, planId: plan.planId });
  assert.equal((await f.agent.run("a", "display_settings", {}) as { values: { search_shortcut: string } }).values.search_shortcut, "none");
});

test("set_updates enable_whats_new: Settings → General's What's new switch, planned and audited like mode and channel", async () => {
  const f = rpcFixture();
  const plan = await f.agent.run("orchestrator", "set_updates", { enable_whats_new: false }) as { dryRun: boolean; planId: string; change: unknown; before: unknown };
  assert.equal(plan.dryRun, true);
  assert.deepEqual(plan.change, { enable_whats_new: false });
  assert.deepEqual(f.calls.map(c => c.method), ["follow.updates"], "the dry run only read updates_status");
  await f.agent.run("orchestrator", "set_updates", { confirm: true, planId: plan.planId });
  assert.deepEqual(f.calls.at(-1), { method: "follow.set-updates", input: { enable_whats_new: false } });
  assert.deepEqual(f.notes, ["agent:orchestrator>orchestrator:set_updates"], "audited in the ledger as the agent");
  const tool = actionTools.find((t: unknown[]) => t[0] === "set_updates") as unknown as [string, string, string, Record<string, unknown>];
  assert.ok("enable_whats_new" in tool[3] && /What's new/.test(tool[1]), "the tool takes and describes the switch");
});

/** Invariant 199: Follow-up's language is a Display setting, so an agent reads and sets it like the developer's picker. */
test("language round-trips through set_display: Same as Paseo or a shipped language, planned", async () => {
  const f = rpcFixture();
  const read = await f.agent.run("a", "display_settings", {}) as { values: { language: string }; languages: string[] };
  assert.equal(read.values.language, "app");
  assert.deepEqual(read.languages, ["app", "en"]);
  await assert.rejects(f.agent.run("a", "set_display", { values: { language: "tr" } }), /language must be app, en/);
  assert.equal((await f.agent.run("a", "set_display", { values: { language: "app" } }) as { planId: string | null }).planId, null);
  const plan = await f.agent.run("a", "set_display", { values: { language: "en" } }) as { planId: string; changes: unknown };
  assert.deepEqual(plan.changes, [{ key: "language", from: "app", to: "en" }]);
  assert.deepEqual(f.writes, []);
  await f.agent.run("a", "set_display", { confirm: true, planId: plan.planId });
  assert.equal((f.writes.at(-1) as unknown as { values: { language: string } }).values.language, "en");
});
