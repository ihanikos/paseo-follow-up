import test from "node:test";
import assert from "node:assert/strict";
import type { z } from "zod";
import { AGENT_TOOLS, AgentActions, READ_ONLY_TOOLS, TOOL_INPUT, type AgentActionDeps, type AgentTool } from "../server/agent-actions";
import { BATCH_ON_A_CARD, OFF_CARD, ON_A_CARD, SETTING_FIELDS, actOption, refusedField, type CardTool, type CardWorld, type Said } from "../server/card-acts";
import { DISPLAY_KEYS } from "../shared/display";
import { BATCH_VERB, HELD, HELD_ELSEWHERE } from "../server/held-acts";
import { setPrWorkflowInputSchema, type PrWorkflowConfig } from "../shared/workflows";
import { setPrWorkflowRpc } from "../shared/contracts";
import { saveWorkflow, workflowShown } from "../server/workflow-words";
import type { BatchKind } from "../shared/pr-inbox";

// a-press-runs-any-plan: every tool is sorted, every field of a settings tool too, and the words say what would be done. Invented data only.

test("a new tool is put on the list once: on a card, or why not", () => {
  const on = Object.keys(ON_A_CARD), all = [...on, ...Object.keys(OFF_CARD), ...READ_ONLY_TOOLS], known = [...AGENT_TOOLS, "send_to_agent", "pr_step", "pr_answers"];
  assert.deepEqual(known.filter(t => !all.includes(t)), [], "put it in ON_A_CARD with the worker's words for it, or in OFF_CARD with why (server/card-acts.ts)");
  assert.deepEqual(all.filter((t, i) => all.indexOf(t) !== i), [], "on the list once");
  assert.deepEqual(all.filter(t => !known.includes(t)), [], "a tool that is gone");
});

test("nothing that merges, posts, closes or archives goes on a card", () => {
  for (const t of [...Object.keys(HELD), ...HELD_ELSEWHERE]) if (t !== "pr_batch") assert.ok(!(t in ON_A_CARD), t);
  for (const a of Object.keys(BATCH_ON_A_CARD)) assert.equal(BATCH_VERB[a as BatchKind], null, a);
  assert.match(String(ON_A_CARD.pr_batch!.say({ before: { runs: [{ key: "acme/app#12", head: "a" }] } }, { action: "merge" }, world())), /isn't something a card's option can do/);
});

test("a new field of a settings tool is sorted: a card can change it, or only a person", () => {
  const fieldsOf = (tool: AgentTool) => tool === "set_display" ? [...DISPLAY_KEYS] : Object.keys(((TOOL_INPUT[tool] as unknown as { shape: Record<string, z.ZodType> }).shape)).filter(k => !["planId", "confirm"].includes(k));
  for (const [tool, sorted] of Object.entries(SETTING_FIELDS)) {
    const all = [...sorted.card, ...sorted.never];
    assert.deepEqual(all.slice().sort(), fieldsOf(tool as AgentTool).sort(), `${tool}: put the field in card, or in never when only a person sets it: a secret's file, or whom a chat line answers (server/card-acts.ts)`);
    assert.deepEqual(all.filter((f, i) => all.indexOf(f) !== i), []);
    assert.equal(refusedField(tool as AgentTool, { [sorted.card[0]!]: 1 }), null);
    assert.match(refusedField(tool as AgentTool, { [sorted.card[0]!]: 1, brand_new: 1 })!, /brand_new can't be changed from a card/);
  }
  assert.match(refusedField("set_compass", { inputs: { endpoint: {} } })!, /in Follow-up's Settings/);
});

const NOW = Date.parse("2026-11-23T09:00:00.000Z");
const world = (more: Partial<CardWorld> = {}): CardWorld => ({ state: { version: 1, workspaces: [] } as never, rows: [], now: NOW, timeZone: "Europe/Lisbon", workflows: null, ...more });
const say = (tool: CardTool, reply: object, args: object = {}, w = world()) => ON_A_CARD[tool]!.say(reply, args, w) as Said;
const said = (tool: CardTool, reply: object, args: object = {}, w = world()) => { const s = say(tool, reply, args, w); assert.equal(typeof s, "object", String(s)); const o = actOption([{ ...s, detail: s.detail ?? "" }]); assert.equal(typeof o, "object", String(o)); return o as { label: string; consequence?: string }; };

test("pull requests: whom, on which, and on which commit", () => {
  const rows = [{ pr: "acme/app#12", reviewers: ["dana"], blockers: [] }, { pr: "acme/app#13", reviewers: ["lee", "sam", "dana"], blockers: [] }, { pr: "acme/app#14", reviewers: [], blockers: ["Reviewers already assigned."] }];
  assert.deepEqual(said("add_reviewers", { rows }), { label: "Ask 3 reviewers on 2 PRs", consequence: "dana: acme/app#12. lee, sam and dana: acme/app#13." });
  assert.deepEqual(said("add_reviewers", { rows: rows.slice(0, 1) }), { label: "Ask dana to review acme/app#12" });
  const failed = (head: string) => ({ rows: [{ pr: "acme/app#12", head, failed: ["lint", "test"], blockers: [] }] });
  assert.deepEqual(said("rerun_checks", failed("a1")), { label: "Rerun the failed checks on acme/app#12", consequence: "acme/app#12: lint, test." });
  assert.notEqual(say("rerun_checks", failed("a1")).items[0]!.exact, say("rerun_checks", failed("b2")).items[0]!.exact, "a new commit is another plan");
  const repairs = (head: string) => ({ workspace: "Refunds", batchId: "b1", tasks: [{ key: "checks:12", title: "Fix the failing lint on #12", head }] });
  assert.deepEqual(said("send_repairs", repairs("a1")), { label: 'Send 1 thing to fix to "Refunds"', consequence: "Fix the failing lint on #12." });
  assert.notEqual(say("send_repairs", repairs("a1")).items[0]!.exact, say("send_repairs", repairs("b2")).items[0]!.exact);
  assert.equal(said("pr_batch", { before: { runs: [{ key: "acme/app#12", head: "a", reviewers: ["dana"] }] } }, { action: "add_reviewers", keys: ["acme/app#12"] }).label, "Ask dana to review acme/app#12");
});

test("the list: what, until when, and only what the card saw", () => {
  const rows = (seq: number) => [{ agentId: "a-1", seq, needs: { reasons: [] }, snooze: null }] as never, reply = { rows: [{ agentId: "a-1", title: "Agent", workspace: "Menu", headline: "Finished", blockers: [] }] };
  assert.deepEqual(said("read", reply, { agentIds: ["a-1"] }, world({ rows: rows(3) })), { label: 'Mark "Menu" as read', consequence: "Finished." });
  assert.notEqual(say("read", reply, {}, world({ rows: rows(3) })).items[0]!.exact, say("read", reply, {}, world({ rows: rows(4) })).items[0]!.exact, "something new came since");
  const later = (until: string, now = NOW) => say("snooze", reply, { until }, world({ rows: rows(3), now }));
  assert.equal(later("1h").label, 'Put "Menu" off for 1 hour');
  assert.equal(later("next-event").label, 'Put "Menu" off until something new happens');
  assert.match(later("tomorrow").label, /^Put "Menu" off until Tue,? 24 Nov,? 09:00$/);
  assert.equal(later("1h").items[0]!.exact, later("1h", NOW + 60_000).items[0]!.exact, "an hour from the press");
  assert.equal(later("tomorrow").items[0]!.exact, later("tomorrow", NOW + 60_000).items[0]!.exact);
  assert.notEqual(later("tomorrow").items[0]!.exact, later("tomorrow", NOW + 86_400_000).items[0]!.exact, "another day's tomorrow");
  const w = world({ state: { version: 1, workspaces: [{ id: "w1", title: "Menu", prs: [], batches: [], obligations: [{ id: "o1", title: "Rename the menu", status: "waiting", revision: 7 }], questions: [{ id: "Q2", title: "Wide or tall?", question: "Wide or tall?", options: [{ letter: "A", label: "Wide" }], answer: null, closed: null }] }] } as never });
  assert.equal(said("keep_or_drop_task", {}, { workspaceId: "w1", obligationId: "o1", answer: "drop" }, w).label, 'Drop the task "Rename the menu" of "Menu"');
  assert.deepEqual(ON_A_CARD.keep_or_drop_task!.now!({ workspaceId: "w1", expectedRevision: 3 }, w), { workspaceId: "w1" });
  assert.equal(ON_A_CARD.waive_task!.now!({ workspaceId: "w1", obligationId: "o1", expectedRevision: 3 }, w).expectedRevision, 7);
  assert.equal(said("dismiss_question", {}, { workspaceId: "w1", questionId: "Q2" }, w).label, 'Dismiss "Menu"\'s question "Wide or tall?"');
  const answer = say("answer_question", {}, { workspaceId: "w1", questionId: "Q2", choice: "a", words: "Keep it short." }, w);
  assert.deepEqual([answer.label, answer.sends!.text], ['Answer Menu\'s question "Wide or tall?"', "A. Wide\nKeep it short."]);
});

test("settings: each value, and what it is now", () => {
  assert.deepEqual(said("set_display", { changes: [{ key: "home_sort", from: "priority", to: "recent" }] }, { values: { home_sort: "recent" } }), { label: "Change a setting: Home sort: recent (now priority)" });
  assert.deepEqual(said("set_display", { changes: [{ key: "home_view", from: { grouping: "status", show: { time: true, pr: true } }, to: { grouping: "project", show: { time: false, pr: true } } }, { key: "enable_overseer", from: true, to: false }] }, { values: { home_view: {}, enable_overseer: false } }),
    { label: "Change 3 settings", consequence: "Home view grouping: project (now status). Home view show time: off (now on). Overseer: off (now on)" });
  assert.match(String(ON_A_CARD.set_display!.say({ changes: [] }, { values: { sidebar_view_request: {} } }, world())), /can't be changed from a card/);
  assert.equal(said("save_reviewers", { change: { repo: "acme/app", reviewers: [{ login: "dana" }] }, before: { config: { repos: { "acme/app": [{ login: "lee" }] }, defaults: [] } } }).consequence, "Now lee.");
  assert.equal(said("set_feature", { change: { id: "prs", on: false }, before: { features: [{ id: "prs", label: "Pull requests", on: true, does: "Lists them.", off: "The page goes away." }] } }).label, "Turn Pull requests off");
  assert.match(String(ON_A_CARD.set_feature!.say({ change: { id: "prs", on: false }, before: { features: [{ id: "prs", label: "Pull requests", on: false }] } }, {}, world())), /nothing left to do/);
});

test("two settings changes on one option never touch the same thing: the second would undo the first, or be refused after it", () => {
  const act = (tool: CardTool, reply: object, args: object = {}) => ({ ...say(tool, reply, args), detail: "", tool });
  const display = (key: string, from: unknown, to: unknown) => act("set_display", { changes: [{ key, from, to }] }, { values: { [key]: to } });
  const compass = (change: object) => act("set_compass", { change, before: { settings: { sources: [{ id: "s-1", label: "Plans", enabled: true }, { id: "s-2", label: "Notes", enabled: true }], instructions: "", glossary: [], expiry: {}, routing: {}, cadence: "2h" }, brief: { queue: {} } } });
  const reviewers = (repo: string) => act("save_reviewers", { change: { repo, reviewers: [{ login: "dana" }] }, before: { config: { repos: {}, defaults: [] } } });
  const refused = (...acts: ReturnType<typeof act>[]) => /Put both into one call/.test(String(actOption(acts)));
  // Each writes the whole view, so the second would bring back what the first changed.
  assert.ok(refused(display("home_view", { grouping: "status" }, { grouping: "project" }), display("home_view", { show: { time: true } }, { show: { time: false } })));
  assert.ok(!refused(display("home_sort", "priority", "recent"), display("sidebar_rows", "one", "four")));
  assert.ok(refused(compass({ instructions: "Daily." }), compass({ instructions: "Weekly." }))); assert.ok(!refused(compass({ instructions: "Daily." }), compass({ cadence: "4h" })));
  assert.ok(refused(compass({ source: { id: "s-1", enabled: false } }), compass({ remove: "s-1" }))); assert.ok(!refused(compass({ remove: "s-1" }), compass({ remove: "s-2" })));
  assert.ok(!refused(compass({ source: { label: "One", places: [] } }), compass({ source: { label: "Two", places: [] } })), "one call adds one source");
  assert.ok(refused(reviewers("acme/app"), reviewers("acme/app"))); assert.ok(!refused(reviewers("acme/app"), reviewers("acme/web")));
});

const flow = (id: string, name: string, more: object = {}) => ({ id, name, ship: "auto", mergeMethod: "squash", review: "team", reviewComments: "fix", reviewFix: { kind: "builtin" }, ...more });
const flows = (more: object = {}, repos: object = {}) => ({ version: 2, workflows: [flow("team", "Team"), flow("solo", "Solo", { review: "none", ...more })], rule: { own: "team", other: "team" }, repos }) as unknown as PrWorkflowConfig;
const works = (config: PrWorkflowConfig) => world({ workflows: { config, logins: ["dana"] } });

test("how pull requests ship: what merges or posts by itself is said in plain words, from and to", () => {
  const ship = (change: object, config = flows()) => said("set_pr_workflow", { change }, {}, works(config));
  assert.deepEqual(ship({ repo: "acme/app", mergeMethod: "rebase" }), { label: "Change a setting for acme/app: Merge method: rebase (now squash)" });
  assert.deepEqual(ship({ repo: "acme/app", review: "none" }), { label: "Let agents merge their own pull requests in acme/app without asking you", consequence: "Now they ask first. What the repository asks for before a merge still holds, like an approval." });
  // A merge queue or a rule of the repository can still wait for a person: the setting is about asking the developer, never about a review.
  for (const config of [flows(), flows({}, { "acme/app": { mergeQueue: { kind: "label", label: "land-it" } } })]) for (const change of [{ repo: "acme/app", review: "none" }, { repo: "acme/app", workflow: "Solo" }, { edit: { workflow: "team", review: "none" } }, { rule: { own: "solo" } }, { define: { name: "Fast", from: "solo" } }]) assert.doesNotMatch(JSON.stringify(ship(change, config)), /without a review|a person reviews and merges them/i, JSON.stringify(change));
  // "Fix and reply" alone: agents prepare, the developer sends. Only their own pick of the step lets agents send.
  assert.deepEqual(ship({ repo: "acme/app", reviewComments: "reply" }), { label: "Change 1 setting for acme/app", consequence: "Review comments: agents prepare their replies, and you send them (now agents only push the fix, and people write the comments)." });
  assert.deepEqual(ship({ repo: "acme/app", reviewComments: "reply", steps: { reply: "agent" } }), { label: "Let agents reply and close review threads on GitHub in acme/app by themselves", consequence: "Now they only push the fix, and people write the comments." });
  assert.match(ship({ repo: "acme/app", review: "team" }, flows({}, { "acme/app": { workflow: "solo" } })).label, /Review: a person reviews and merges \(now agents merge their own pull requests\)/);
  const pick = ship({ repo: "acme/app", workflow: "Solo" });
  assert.equal(pick.label, "Let agents merge their own pull requests in acme/app without asking you, and use the workflow \"Solo\" in acme/app");
  assert.match(pick.consequence!, /"Solo" \(now "Team"\) holds: agents merge their own pull requests without asking you; agents only push the fix.*; merge method squash; /);
  const all = ship({ edit: { workflow: "team", review: "none" } }, flows({}, { "acme/web": { workflow: "team" } }));
  assert.match(all.label, /in acme\/web, your own repositories and every other repository without asking you/);
  assert.match(ship({ rule: { own: "solo" } }).label, /in your own repositories without asking you/);
  const back = ship({ repo: "acme/app", workflow: null }, flows({}, { "acme/app": { workflow: "solo" } }));
  assert.equal(back.label, 'Use the workflow "Team" in acme/app', "where is always said");
  assert.match(ship({ edit: { workflow: "team", mergeMethod: "rebase" } }, flows({}, { "acme/web": { workflow: "team" } })).consequence!, /Merge method: rebase \(now squash\) for acme\/web, your own repositories and every other repository\./);
  const queue = { kind: "label", label: "ship-it", needsYou: "stuck" };
  const parts = JSON.stringify(ship({ repo: "acme/app", mergeQueue: { kind: "label", label: "land-it" } }, flows({}, { "acme/app": { mergeQueue: queue } })));
  assert.match(parts, /land-it \(now ship-it\)/); assert.doesNotMatch(parts, /stuck/, "the label it doesn't name stays");
  assert.match(JSON.stringify(ship({ repo: "acme/app", mergeQueue: { kind: "graphite", label: "ship-it" } }, flows({}, { "acme/app": { mergeQueue: queue } }))), /not set \(now stuck\)/, "what another kind of queue drops is said too");
  assert.match(String(ON_A_CARD.set_pr_workflow!.say({ change: { repo: "acme/app", mergeMethod: "squash" } }, {}, works(flows()))), /nothing left to do/);
  assert.match(String(ON_A_CARD.set_pr_workflow!.say({ change: { repo: "acme/app", review: "none" } }, {}, world())), /couldn't be read/);
});

test("a workflow is compared by what it holds, not by its name", () => {
  const exact = (change: object, config: PrWorkflowConfig) => say("set_pr_workflow", { change }, {}, works(config)).items.map(i => i.exact), pick = { repo: "acme/app", workflow: "Solo" };
  assert.deepEqual(exact(pick, flows()), exact(pick, flows()));
  assert.notDeepEqual(exact(pick, flows()), exact(pick, flows({ reviewComments: "reply" })));
  assert.notDeepEqual(exact({ edit: { workflow: "team", mergeMethod: "rebase" } }, flows()), exact({ edit: { workflow: "team", mergeMethod: "rebase" } }, flows({}, { "acme/web": { workflow: "team" } })), "another repository is on it now");
  const define = { define: { name: "Fast", review: "none" } }, made = flows(); made.workflows.push(flow("fast", "Fast", { review: "none" }) as never);
  assert.match(say("set_pr_workflow", { change: define }, {}, works(flows())).detail!, /"Fast" holds: /);
  assert.match(String(ON_A_CARD.set_pr_workflow!.say({ change: define }, {}, works(made))), /nothing left to do/, "it is there already");
  const unnamed = { define: { from: "solo", mergeMethod: "rebase" } }, copied = flows(); copied.workflows.push(flow("solo-copy", "Solo copy", { review: "none", mergeMethod: "rebase" }) as never);
  assert.match(String(ON_A_CARD.set_pr_workflow!.say({ change: unnamed }, {}, works(copied))), /nothing left to do/, "one without a name too");
});

test("put off is done only when it was put off by this press", () => {
  const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
  const shows = (snooze: object | null) => ON_A_CARD.snooze_workspace!.shows!({ snooze: { until: at(240) } }, { until: "4h" }, world({ state: { version: 1, workspaces: [{ id: "w1", title: "Menu", snooze }] } as never }), NOW - 60_000)("w1");
  assert.equal(shows({ until: at(239), at: at(-1), keys: [] }), null);
  assert.equal(shows({ until: at(30), at: at(-210), keys: [] }), undefined, "an earlier one still runs");
  assert.equal(shows({ until: at(-60), at: at(-300), keys: [] }), undefined, "an earlier one ran out");
  assert.equal(shows(null), undefined);
});

// Every setting on the list, by what its own read answers: [the change, what is set now, what is named, to what, from what].
type Sample = [change: object, before: object, what: RegExp, to: RegExp, from: RegExp | null];
const row = { id: "s-plan1", label: "Team plan", who: { name: "Dana" }, places: ["#plans"], roles: ["plan"], instructions: "Read the top.", enable_needs_you: false, enabled: true };
const compass = { settings: { sources: [row], instructions: "Weekly.", glossary: [], routing: { suggestions: "off", urgentStrength: "high" }, expiry: { undatedDays: 7 }, cadence: "2h" }, plan: { mode: "compass", link: null }, brief: { queue: { chatHours: 24 } } };
const queue = (key: string, to: unknown, from: unknown, what: RegExp, toWords: RegExp, fromWords: RegExp): Sample => [{ [key]: to }, { queue: { [key]: from }, clock: {} }, what, toWords, fromWords];
const SAMPLES: Partial<Record<AgentTool, Record<string, Sample>>> = {
  set_display: Object.fromEntries(SETTING_FIELDS.set_display!.card.map(k => [k, [{ [k]: "tall" }, { [k]: "wide" }, new RegExp(k.replace(/^enable_/, "").replace(/_/g, " "), "i"), /tall/, /now wide/]])),
  set_brief_settings: {
    states: queue("states", ["started"], ["unstarted"], /States/, /started/, /now unstarted/), sweepAt: queue("sweepAt", "08:30", "07:00", /Sweep at/, /08:30/, /now 07:00/), timeZone: queue("timeZone", "Europe/Lisbon", null, /Time zone/, /Lisbon/, /now not set/),
    workdays: queue("workdays", ["mon", "tue"], ["mon"], /Workdays/, /mon, tue/, /now mon/), since: queue("since", "day", "read", /Since/, /day/, /now read/), chatHours: queue("chatHours", 12, 24, /Chat hours/, /12/, /now 24/), calendarDays: queue("calendarDays", 3, 1, /Calendar days/, /3/, /now 1/),
  },
  set_compass: {
    source: [{ source: { id: "s-plan1", enabled: false } }, compass, /Source "Team plan"/, /off/, /now on/], remove: [{ remove: "s-plan1" }, compass, /Source "Team plan"/, /removed/, /now on/],
    instructions: [{ instructions: "Daily." }, compass, /Instructions/, /Daily/, /now Weekly/], glossary: [{ glossary: [{ words: "the menu", means: { workspace: "w1" } }] }, compass, /Glossary/, /the menu/, /now none/], expiry: [{ expiry: { undatedDays: 3 } }, compass, /Expiry undated days/, /3/, /now 7/],
    routing: [{ routing: { suggestions: "new-only" } }, compass, /Routing suggestions/, /new-only/, /now off/], cadence: [{ cadence: "4h" }, compass, /Cadence/, /4h/, /now 2h/], plan: [{ plan: { mode: "link" } }, compass, /Plan mode/, /link/, /now compass/], queue: [{ queue: { chatHours: 12 } }, compass, /Queue chat hours/, /12/, /now 24/],
  },
  save_reviewers: { repo: [{ repo: "acme/web", reviewers: [{ login: "dana" }] }, { config: { repos: {}, defaults: [{ login: "lee" }] } }, /reviewers for acme\/web/, /dana/, /Now the default list: lee/], reviewers: [{ repo: null, reviewers: [{ login: "dana" }] }, { config: { repos: {}, defaults: [{ login: "lee" }] } }, /default reviewers/, /dana/, /Now lee/] },
  set_feature: { id: [{ id: "prs", on: true }, { features: [{ id: "prs", label: "Pull requests", on: false }] }, /Pull requests/, /on/, /Now off/], on: [{ id: "prs", on: false }, { features: [{ id: "prs", label: "Pull requests", on: true }] }, /Pull requests/, /off/, /Now on/] },
};
const SHIPS: Record<string, [change: object, config: PrWorkflowConfig, what: RegExp, to: RegExp, from: RegExp | null]> = {
  repo: [{ repo: "acme/app", mergeMethod: "rebase" }, flows(), /acme\/app: Merge method/, /rebase/, /now squash/], workflow: [{ repo: "acme/app", workflow: null }, flows({}, { "acme/app": { workflow: "solo" } }), /in acme\/app/, /workflow "Team"/, /now "Solo"/],
  define: [{ define: { name: "Fast" } }, flows(), /Make the workflow "Fast"/, /merge method squash/, null], edit: [{ edit: { workflow: "team", mergeMethod: "rebase" } }, flows(), /workflow "Team"/, /rebase/, /now squash/], delete: [{ delete: { workflow: "team", moveTo: "solo" } }, flows(), /Delete the workflow "Team"/i, /merge their own pull requests in your own repositories and every other repository/, /Now they ask first\. What the repository asks for/],
  rule: [{ rule: { other: "solo" } }, flows(), /every other repository/, /workflow "Solo"/, /now "Team"/], setting: [{ repo: "acme/app", setting: "graphite" }, flows(), /acme\/app: Shipping tool/, /Graphite/, /now Auto/], mergeMethod: [{ repo: "acme/app", mergeMethod: "merge" }, flows(), /acme\/app: Merge method/, /merge/, /now squash/],
  reviewFix: [{ repo: "acme/app", reviewFix: { kind: "command", command: "/tidy" } }, flows(), /acme\/app: Review fixes/, /\/tidy/, /now Follow-up's own steps/], reviewComments: [{ repo: "acme/app", reviewComments: "off" }, flows(), /acme\/app/, /sent no review comments/, /now agents only push the fix/], review: [{ repo: "acme/app", review: "none" }, flows(), /acme\/app/, /without asking you/, /Now they ask first\. What the repository asks for/],
  steps: [{ repo: "acme/app", steps: { reviewers: "agent" } }, flows(), /acme\/app/, /Let agents ask for reviews .* by themselves/, /Now that isn't set, so they ask first/],
  default: [{ default: "github" }, flows(), /for your own repositories and every other repository: Shipping tool/, /GitHub/, /now Auto/], deploy: [{ repo: "acme/app", deploy: { project: "acme-shop" } }, flows(), /acme\/app: Deploy check project/, /acme-shop/, /now not set/], mergeQueue: [{ repo: "acme/app", mergeQueue: { kind: "none" } }, flows({}, { "acme/app": { mergeQueue: { kind: "github" } } }), /acme\/app: Merge queue kind/, /none/, /now github/],
};
test("a workflow picked for a repository is a change where the rule picks the same one, and so is the pick going away", () => {
  const rule = flows(), own = flows({}, { "acme/app": { workflow: "team" } }), set = { repo: "acme/app", workflow: "Team" }, back = { repo: "acme/app", workflow: null };
  const on = said("set_pr_workflow", { change: set }, {}, works(rule)), off = said("set_pr_workflow", { change: back }, {}, works(own));
  assert.equal(on.label, 'Keep acme/app on the workflow "Team", whatever the rule says'); assert.match(on.consequence!, /^Now it follows the rule, which picks "Team" too\. "Team" holds: /);
  assert.equal(off.label, 'Let acme/app follow the rule for its workflow'); assert.match(off.consequence!, /^Now "Team" is picked for it, and the rule picks "Team" too\. "Team" holds: /);
  assert.match(String(ON_A_CARD.set_pr_workflow!.say({ change: set }, {}, works(own))), /nothing left to do/); assert.match(String(ON_A_CARD.set_pr_workflow!.say({ change: back }, {}, works(rule))), /nothing left to do/);
});

test("the save itself refuses when a workflow isn't what the card showed any more", async () => {
  const pick = { repo: "acme/app", workflow: "Solo" }, card = ON_A_CARD.set_pr_workflow!, logins = ["dana"], at = (config: PrWorkflowConfig) => ({ config, logins }), shown = { shown: workflowShown(pick, at(flows())) };
  assert.equal(typeof shown.shown, "string");
  const same = flows(); saveWorkflow(same, { ...pick, ...shown } as never, logins); assert.equal(same.repos["acme/app"]!.workflow, "solo");
  // Edited between the check and the save.
  const edited = flows({ reviewComments: "reply" }), was = structuredClone(edited);
  assert.throws(() => saveWorkflow(edited, { ...pick, ...shown } as never, logins), /changed since the card showed it/); assert.deepEqual(edited, was);
  // The save would do the same, but it isn't what the card said it is now: somebody chose something else since.
  const one = { repo: "acme/app", mergeQueue: { kind: "label" as const, label: "land-it" } }, before = flows({}, { "acme/app": { mergeQueue: { kind: "label", label: "ship-it" } } }), since = flows({}, { "acme/app": { mergeQueue: { kind: "label", label: "hold-it" } } });
  assert.throws(() => saveWorkflow(since, { ...one, shown: workflowShown(one, at(before)) } as never, logins), /^Error: Merge queue for acme\/app changed since this card\. Nothing was changed\.$/); assert.equal((since.repos["acme/app"]!.mergeQueue as { label: string }).label, "hold-it");
  // Something else on the same option changed another repository: this one still does what it said.
  const other = flows({}, { "acme/web": { workflow: "solo" } }); saveWorkflow(other, { ...pick, ...shown } as never, logins); assert.equal(other.repos["acme/app"]!.workflow, "solo");
  // Settings and agents say nothing of a card.
  const plain = flows({ reviewComments: "reply" }); saveWorkflow(plain, pick as never, logins); assert.equal(plain.repos["acme/app"]!.workflow, "solo");
  // A workflow that is there already isn't on the card, so the press doesn't make a second one.
  const again = { repo: "acme/app", workflow: "Solo", define: { name: "Solo", from: "Solo", review: "none" as const } }, said2 = { shown: workflowShown(again, at(flows())) }, once = flows();
  saveWorkflow(once, { ...again, ...said2 } as never, logins); assert.deepEqual([once.workflows.map(w => w.name), once.repos["acme/app"]!.workflow], [["Team", "Solo"], "solo"]);
  const gone = { repo: "acme/app", workflow: "Solo", delete: { workflow: "Old" } }, all = flows();
  saveWorkflow(all, { ...gone, shown: workflowShown(gone, at(flows())) } as never, logins); assert.equal(all.repos["acme/app"]!.workflow, "solo");
  // A part of the merge queue or of the deploy check: the card, its check and the save all mean it with the rest as saved.
  const queue = { kind: "label", label: "ship-it", check: "queue / gate", needsYou: "stuck" }, { buildShaEnv, ...base } = { gcpProject: "acme-prod", serviceLabel: "app=shop", servicePrefix: "acme-shop-", roles: ["web"], registry: "us-docker.pkg.dev", imagePath: "acme-prod/images", images: ["web"], buildShaEnv: "BUILT_FROM" };
  const saved = () => flows({}, { "acme/app": { mergeQueue: { ...queue }, deploy: { ...base, buildShaEnv } } });
  for (const [part, is] of [[{ mergeQueue: { kind: "label", label: "land-it" } }, { mergeQueue: { ...queue, label: "land-it" }, deploy: { ...base, buildShaEnv } }], [{ deploy: { ...base, roles: ["web", "jobs"] } }, { mergeQueue: queue, deploy: { ...base, roles: ["web", "jobs"], buildShaEnv } }]] as const) {
    const change = { repo: "acme/app", ...part }, went = saved(), seen = { shown: workflowShown(change as never, at(saved())) };
    const words = card.say({ change }, change, works(saved())) as { label: string; detail?: string };
    assert.doesNotMatch(`${words.label} ${words.detail}`, /stuck|gate|BUILT_FROM/, "nothing is said to go");
    saveWorkflow(went, { ...change, ...seen } as never, logins, true); assert.deepEqual(went.repos["acme/app"], is);
    // The part that stays was changed after the card: it would save something the card didn't show.
    const later = saved(); (later.repos["acme/app"] as any).mergeQueue.needsYou = "held"; (later.repos["acme/app"] as any).deploy.buildShaEnv = "MADE_FROM";
    assert.throws(() => saveWorkflow(later, { ...change, ...seen } as never, logins, true), /changed since this card/);
  }
  // A new label that is one of the saved ones: the card says why, and has nothing to press.
  assert.match(String(card.say({ change: { repo: "acme/app", mergeQueue: { kind: "label", label: "stuck" } } }, {}, works(saved()))), /One label can't mean two things/);
  // It goes with the call, and what it checks is no field of the change.
  assert.doesNotMatch(JSON.stringify(card.say({ change: { ...pick, ...shown } }, pick, works(flows()))), /can't be changed from a card/);
  assert.equal(setPrWorkflowRpc.input.safeParse({ ...pick, ...shown }).success, true);
  assert.equal(setPrWorkflowInputSchema.safeParse({ ...pick, ...shown }).success, false, "no agent gives it itself");
});

test("every setting a card can change names what, from what and to what", () => {
  const check = (at: string, o: { label: string; consequence?: string }, what: RegExp, to: RegExp, from: RegExp | null) => {
    const all = `${o.label}\n${o.consequence ?? ""}`;
    for (const re of [what, to, ...(from ? [from] : [])]) assert.match(all, re, at);
    assert.doesNotMatch(all, /\b(?:there|it)\b/i, `${at}: a name, not "there" or "it"`);
  };
  for (const [tool, sorted] of Object.entries(SETTING_FIELDS)) for (const field of sorted.card) {
    const at = `${tool}.${field}`;
    if (tool === "set_pr_workflow") { const s = SHIPS[field]; assert.ok(s, `${at}: put a sample here`); check(at, said("set_pr_workflow", { change: s[0], before: {} }, {}, works(s[1])), s[2], s[3], s[4]); continue; }
    const s = SAMPLES[tool as AgentTool]?.[field]; assert.ok(s, `${at}: put a sample here`);
    const [change, before] = s as [Record<string, unknown>, Record<string, unknown>, RegExp, RegExp, RegExp];
    check(at, tool === "set_display" ? said("set_display", { changes: Object.keys(change).map(key => ({ key, from: before[key], to: change[key] })) }, { values: change }) : said(tool as AgentTool, { change, before }), s[2], s[3], s[4]);
    if (tool !== "set_display") assert.match(String(ON_A_CARD[tool as AgentTool]!.say({ change, before: null }, {}, world())), /What is set now couldn't be read/, at);
  }
});

test("the dry run the card holds is the tool's own, and from then on only a press runs it", async () => {
  const pinned: boolean[] = [];
  const deps = { store: { snapshot: async () => ({ version: 1, workspaces: [] }) }, inbox: { noteAction: async () => undefined }, engine: {}, prActions: {}, pins: { read: async () => ({ title: "Menu", pinnedAt: null }), set: async (_id: string, on: boolean) => { pinned.push(on); return { pinnedAt: "now" }; } } } as unknown as AgentActionDeps;
  const actions = new AgentActions(deps), args = { workspaceId: "w1", pinned: true };
  const { planId } = await actions.run("a-1", "pin_workspace", args) as { planId: string };
  assert.equal(actions.toCard("a-2", planId), null, "another agent's");
  assert.deepEqual(actions.toCard("a-1", planId), { tool: "pin_workspace", args });
  await assert.rejects(actions.run("a-1", "pin_workspace", { ...args, confirm: true, planId }), /on a card: the developer's press there runs it/);
  const { reply, run } = await new AgentActions(deps).dry("a-1", "pin_workspace", args);
  assert.equal(said("pin_workspace", reply).label, 'Pin "Menu"');
  assert.deepEqual(pinned, []);
  await run(() => undefined);
  assert.deepEqual(pinned, [true]);
});

test("what the worker adds to a call goes with it, and a run says when it begins", async () => {
  const calls: unknown[] = [], order: string[] = [];
  const rpc = { validate: async (_m: string, input: unknown) => input, call: async (method: string, input: unknown) => { order.push(method); calls.push(input); return {}; } };
  const actions = new AgentActions({ store: { snapshot: async () => ({ version: 1, workspaces: [] }) }, inbox: { noteAction: async () => undefined }, engine: {}, prActions: {}, rpc } as unknown as AgentActionDeps);
  const { run } = await actions.dry("a-1", "answer_question", { workspaceId: "w1", questionId: "Q3", choice: "A" }, { asked: "Wide or tall?", askedText: "" });
  await run(() => order.push("began"));
  assert.deepEqual(order, ["began", "follow.answer-question"]);
  assert.deepEqual(calls, [{ workspaceId: "w1", questionId: "Q3", choice: "A", words: undefined, action: "send", asked: "Wide or tall?", askedText: "" }]);
  await assert.rejects(actions.run("a-1", "answer_question", { workspaceId: "w1", questionId: "Q3", choice: "A", asked: "x" }), /asked/, "no agent gives it itself");
});
