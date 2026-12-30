import test from "node:test";
import assert from "node:assert/strict";
import { until } from "./support/until";
import { compassShown, inputsShown, planShown, queueShown, shippingShown } from "../client/settings-shown";
import { applyCompassChange, emptyCompass, type CompassChange, type CompassSettings } from "../shared/compass";
import { clockFor } from "../shared/linear-queue";
import { applyPlanChange, applyQueueChange, effectivePlan, emptyMorningBrief, type BriefSettingsView, type PlanChange, type QueueChange } from "../shared/morning-brief";
import { applySourcesChange, type BriefSource, type SourcesView } from "../shared/brief-sources";
import { applyChange, emptyPrWorkflowConfig, workflowById, workflowFor, type PrWorkflowConfig, type PrWorkflowView, type SetPrWorkflowInput } from "../shared/workflows";

/**
 * a-click-draws-in-its-frame (invariant 1143): what a Settings copy shows on the click is what the server's own rule
 * writes for that change, so the reply never moves the control again.
 */
const NOW = Date.parse("2026-11-24T09:00:00Z");
const readers = { conversation: true, history: true, doc: true, tracker: true, calendar: true };

test("a-click-draws-in-its-frame: Compass's switches and selects show what set_compass writes", () => {
  const source = (id: string) => ({ id, label: id, who: { kind: "me" as const }, places: [{ kind: "conversation" as const, sub: "channel" as const, id: `C0${id.slice(2)}`, name: id }], roles: ["self" as const], instructions: "", enable_needs_you: true, enabled: true, addedBy: "developer", addedAt: "2026-11-01T09:00:00.000Z" });
  const settings: CompassSettings = { ...emptyCompass(), sources: [source("s-aaaa"), source("s-bbbb")] };
  for (const change of [{ source: { id: "s-bbbb", enabled: false } }, { cadence: "4h" }, { routing: { suggestions: "off" } }] as CompassChange[]) {
    const r = applyCompassChange(settings, change, { now: NOW, newId: () => "s-new1", by: "developer", readers });
    assert.ok(r.ok); assert.deepEqual(compassShown({ settings }, change).settings, r.settings, JSON.stringify(change));
  }
  for (const change of [{ remove: "s-aaaa" }, { source: { id: "s-aaaa", label: "New" } }, { instructions: "x" }] as CompassChange[])
    assert.deepEqual(compassShown({ settings }, change).settings, settings, `the server's to work out: ${JSON.stringify(change)}`);
});

test("a-click-draws-in-its-frame: a source's switch shows what set_brief_sources writes; Retry and Check change nothing", () => {
  const rows = [{ id: "gh", on: true, canToggle: true, kind: "builtin" }, { id: "mcp:chat", on: true, canToggle: true, kind: "recipe" }] as unknown as BriefSource[];
  const v = { sources: rows } as unknown as SourcesView;
  const r = applySourcesChange({}, rows, { on: { gh: false } }, NOW);
  assert.ok(r.ok); assert.deepEqual(inputsShown(v, { on: { gh: false } }).sources.map(x => x.on), [r.on.gh, true]);
  for (const c of [{ retry: "gh" }, { check: true }, { preview: "gh" }]) assert.equal(inputsShown(v, c), v);
});

const LINK = "https://claude.ai/artifact/aaaa"; const FOUND = "https://claude.ai/artifact/bbbb";
function briefView(plan: Partial<BriefSettingsView["plan"]> = {}): BriefSettingsView {
  const f = emptyMorningBrief();
  const p = { mode: "link" as const, link: LINK, linkAt: "2026-11-20T09:00:00.000Z", replaceWhenNewer: false, env: null,
    found: { url: FOUND, postedAt: null, where: null, foundAt: "2026-11-23T09:00:00.000Z", source: null }, previous: null, sources: [], unmoved: [], importedAt: null, ...plan };
  return { queue: f.queue, clock: { timeZone: "UTC", workdays: [], zoneFrom: "host" } as never, plan: { ...p, url: LINK, source: "link", read: { url: LINK, at: "x", title: "T", items: 1 } } as BriefSettingsView["plan"] };
}

test("a-click-draws-in-its-frame: the queue's settings show what set_brief_settings writes", () => {
  const v = briefView();
  for (const change of [{ sweepAt: "09:00" }, { since: "workday" }, { states: ["backlog", "started"] }, { workdays: ["Sun", "Mon"] }, { chatHours: 72 }, { calendarDays: 1 }] as QueueChange[])
    assert.deepEqual(queueShown(v, change).queue, applyQueueChange(v.queue, change));
});

test("a-click-draws-in-its-frame: a time zone or workday pick moves the clock the page names with it", () => {
  const v = briefView();
  const shown = queueShown(v, { timeZone: "Asia/Jerusalem" });
  assert.deepEqual(shown.clock, { ...clockFor(shown.queue, null), zoneFrom: "setting" });
  assert.equal(shown.clock.timeZone, "Asia/Jerusalem");
  assert.ok(shown.clock.workdays.includes("Sun") && !shown.clock.workdays.includes("Fri"), "its usual week");
  assert.deepEqual(queueShown(v, { workdays: ["Mon"] }).clock.workdays, ["Mon"]);
  // Automatic: which zone that is, only the server knows; the old one stays until it answers.
  assert.equal(queueShown(shown, { timeZone: null }).clock.timeZone, "Asia/Jerusalem");
});

test("a-click-draws-in-its-frame: the plan's mode and Replace when newer show the plan the server would use; a pasted link waits", () => {
  const v = briefView(); const file = emptyMorningBrief();
  for (const change of [{ mode: "off" }, { mode: "compass" }, { replaceWhenNewer: true }] as PlanChange[]) {
    const r = applyPlanChange({ ...file.plan, mode: v.plan.mode, link: v.plan.link, linkAt: v.plan.linkAt, replaceWhenNewer: v.plan.replaceWhenNewer }, change, NOW);
    assert.ok(r.ok);
    const eff = effectivePlan({ plan: r.plan, found: v.plan.found, previous: null }, null);
    const shown = planShown(v, change).plan;
    assert.deepEqual([shown.mode, shown.replaceWhenNewer, shown.url, shown.source], [r.plan.mode, r.plan.replaceWhenNewer, eff.url, eff.source], JSON.stringify(change));
    assert.equal(shown.read, null, "the title read was another plan's");
  }
  assert.equal(planShown(v, { mode: "link", link: "https://claude.ai/artifact/cccc" }), v);
});

/** The view `PrWorkflow.view` builds from a config, for the fields a pick can change. */
function shippingView(config: PrWorkflowConfig, repos: string[], logins: string[]): PrWorkflowView {
  const rows = repos.map(repo => { const { workflow: w, from } = workflowFor(config, repo, logins);
    return { repo, workflow: w.id, workflowFrom: from, setting: w.ship, inherits: from !== "repo", detected: "github", effective: w.ship === "auto" ? "github" : w.ship, reason: "", path: null,
      mergeMethod: w.mergeMethod, reviewFix: w.reviewFix, reviewComments: w.reviewComments, review: w.review, deploy: null, github: null, canMerge: null, queue: null, queueSetting: config.repos[repo]?.mergeQueue ?? null }; });
  const other = workflowById(config, config.rule.other);
  return { gt: { installed: true, signedIn: true }, workflows: config.workflows.map(w => ({ ...w, repos: rows.filter(r => r.workflow === w.id).length })), rule: { ...config.rule }, logins, default: other.ship, reviewFix: other.reviewFix, reviewComments: other.reviewComments, repos: rows } as PrWorkflowView;
}

test("a-click-draws-in-its-frame: every Shipping PRs pick shows what set_pr_workflow writes", () => {
  const repos = ["alice/site", "example/app", "example/lib"]; const logins = ["alice"];
  const start = (): PrWorkflowConfig => { const c = emptyPrWorkflowConfig(); applyChange(c, { repo: "example/lib", workflow: "agent-merges" }, logins); applyChange(c, { edit: { workflow: "agent-merges", steps: { comment: "agent", reply: "agent" } } }, logins); return c; };
  const changes: SetPrWorkflowInput[] = [
    { rule: { own: "agent-merges" } }, { rule: { other: "agent-merges" } },
    { repo: "example/app", workflow: "agent-merges" }, { repo: "example/lib", workflow: null }, { repo: "alice/site", workflow: "agent-merges" },
    { repo: "example/app", mergeQueue: { kind: "github" } }, { repo: "example/app", mergeQueue: null },
    { edit: { workflow: "team-review", ship: "graphite" } }, { edit: { workflow: "team-review", name: "Ours" } }, { edit: { workflow: "agent-merges", review: "team", mergeMethod: "rebase" } },
    { edit: { workflow: "team-review", reviewComments: "off", reviewFix: { kind: "command", command: "/fix-pr" } } }, { default: "graphite" },
    { edit: { workflow: "team-review", steps: { labels: "agent" } } }, { edit: { workflow: "agent-merges", reviewComments: "reply", steps: { reply: "ask", close: "ask" } } },
  ];
  for (const change of changes) {
    const config = start(); const before = shippingView(config, repos, logins);
    applyChange(config, change, logins);
    assert.deepEqual(shippingShown(before, change), shippingView(config, repos, logins), JSON.stringify(change));
  }
});

test("a-click-draws-in-its-frame: a second repository's setup pick never undoes the first one's before its reply", () => {
  const before = shippingView(emptyPrWorkflowConfig(), ["example/app", "example/lib"], []);
  const first = shippingShown(before, { repo: "example/app", setting: "graphite" });
  const both = shippingShown(first, { repo: "example/lib", setting: "github" });
  assert.deepEqual(both.repos.map(x => [x.repo, x.setting, x.effective, x.inherits]), [["example/app", "graphite", "graphite", false], ["example/lib", "github", "github", false]]);
});

test("a-click-draws-in-its-frame: setup's pick for one repository shows its shipping tool on the click", () => {
  const config = emptyPrWorkflowConfig(); const before = shippingView(config, ["example/app"], []);
  const [row] = shippingShown(before, { repo: "example/app", setting: "graphite" }).repos;
  assert.deepEqual([row!.setting, row!.inherits, row!.effective], ["graphite", false, "graphite"]);
  assert.deepEqual(shippingShown(before, { define: { from: "team-review", name: "Copy" } }), before, "a new workflow is the server's to name");
});

test("a-click-draws-in-its-frame: an older Shipping reply never puts back the review rules Needs you reads", async () => {
  const { act, create, createElement, theme } = await import("./support/render");
  const { testQueryClient } = await import("./support/query-client");
  const { QueryClientProvider } = await import("@tanstack/react-query");
  const { ShippingSettings } = await import("../client/shipping");
  const { reviewRules } = await import("../shared/pr-workflow");
  const { rpc } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown } };
  const prior = rpc.reply; const config = emptyPrWorkflowConfig(); const replies: (() => void)[] = [];
  rpc.reply = (name, input) => {
    if (name !== "follow.set-pr-workflow") return name === "follow.pr-workflow" ? shippingView(config, ["example/app"], []) : null;
    applyChange(config, input as SetPrWorkflowInput, []); const v = structuredClone(shippingView(config, ["example/app"], []));
    return new Promise(res => replies.push(() => res(v)));
  };
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } });
  let r!: ReturnType<typeof create>;
  await act(async () => { r = create(createElement(QueryClientProvider, { client }, createElement(ShippingSettings, { theme, compact: false }))); });
  // Each step waits for what it needs on screen or sent, never for a number of turns: a loaded runner takes more of them.
  const soon = (check: () => boolean, what: string) => until(async () => { await act(async () => { await new Promise(res => setImmediate(res)); }); return check(); }, what);
  const select = () => r.root.findAll(n => n.props.value === config.rule.other && typeof n.props.onValueChange === "function" && /everyone else/i.test(String(n.props.label)))[0];
  const pick = async (id: string) => { const sent = replies.length; await soon(() => !!select(), "the rule's select"); await act(async () => { select()!.props.onValueChange(id); }); await soon(() => replies.length > sent, "the pick is sent"); };
  const first = config.rule.other;
  await pick("agent-merges"); await pick(first);
  assert.equal(replies.length, 2);
  await act(async () => { replies[1]!(); }); const now = reviewRules().other;
  await act(async () => { replies[0]!(); });
  assert.equal(reviewRules().other, now, "the newest choice's rules stay");
  await act(async () => { r.unmount(); }); client.clear(); rpc.reply = prior;
});
