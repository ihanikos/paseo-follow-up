// Invariant 500 (`view-choices-are-kept`): a view choice the developer makes on Follow-up's pages (the Pull requests
// page's repository and tab, PR stats' period and sort, Follow-up activity's period) is saved per developer and
// survives a reload, an update and another device; a link's params apply to that visit only. 2026-12-15, the
// developer: "save my preferences in the PRs page, sorting options, repo, stuff like that ... I'm changing it to the
// same stuff over and over". The repository lived in memory (useKept), and the stats and usage periods and the sort
// were plain useState, back to the defaults on every open.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { AgentActions, type AgentActionDeps } from "../server/agent-actions";
import { displayPreferences } from "../shared/display";
import { mergeViewChoices, shownChoice, VIEW_CHOICE_KEYS, viewChoice } from "../shared/view-choices";
import type { State } from "../shared/model";

test("a saved choice shows when no link names one; a link's value shows for its visit; the developer's pick wins", () => {
  const saved = viewChoice({ view_choices: { stats_period: "30d", prs_repo: "acme/web" } }, "stats_period");
  assert.equal(saved, "30d");
  assert.equal(shownChoice("stats_period", { saved, fallback: "week" }), "30d", "reopened: the saved choice, not the default");
  assert.equal(shownChoice("stats_period", { link: "90d", saved, fallback: "week" }), "90d", "a link's period for its visit");
  assert.equal(shownChoice("stats_period", { link: "forever", saved, fallback: "week" }), "30d", "a link value no page knows is ignored");
  assert.equal(shownChoice("stats_period", { link: "90d", picked: { value: "last-week" }, saved, fallback: "week" }), "last-week");
  assert.equal(shownChoice<string | null>("prs_repo", { picked: { value: null }, saved: "acme/web", fallback: null }), null, "All repositories is a pick");
  assert.equal(shownChoice("stats_period", { fallback: "week" }), "week", "nothing saved: the default");
});

test("the Display document keeps parsing a choice a later version stops knowing, and reads drop it (invariant 7)", () => {
  const parsed = displayPreferences.schema.parse({ view_choices: { stats_period: "fortnight", stats_sort: "opened" } });
  assert.equal(viewChoice(parsed, "stats_period"), undefined);
  assert.equal(viewChoice(parsed, "stats_sort"), "opened");
  assert.equal(viewChoice(null, "prs_repo"), undefined);
});

test("a choice merges into the saved ones; null forgets one; an unknown key or value is refused", () => {
  assert.deepEqual(mergeViewChoices({ prs_repo: "acme/web", usage_period: "today" }, { stats_sort: "merged" }), { prs_repo: "acme/web", usage_period: "today", stats_sort: "merged" });
  assert.deepEqual(mergeViewChoices({ prs_repo: "acme/web" }, { prs_repo: null }), {});
  assert.throws(() => mergeViewChoices({}, { colour: "blue" }), /unknown choice colour/);
  assert.throws(() => mergeViewChoices({}, { prs_view: "grid" }), /prs_view can't be/);
});

test("agent parity: display_settings reads the choices and set_display sets one, planned, keeping the others", async () => {
  let display = { revision: "r1", values: { view_choices: { prs_repo: "acme/web", stats_period: "30d" } } as Record<string, unknown> };
  const writes: { values: Record<string, unknown> }[] = [];
  const agent = new AgentActions({
    store: { snapshot: async () => ({ version: 1, workspaces: [] }) as unknown as State, mutate: async <T>(fn: (s: State) => T) => fn({ version: 1, workspaces: [] } as unknown as State) },
    inbox: { list: async () => ({ enabled: true, rows: [] }), act: async () => ({ results: [] }), noteAction: async () => undefined },
    rpc: { validate: async (_m: string, input: unknown) => input, call: async () => ({}) },
    display: { read: async () => display, write: async (_r: string, values: Record<string, unknown>) => { writes.push({ values }); display = { revision: "r2", values }; return { status: "saved" }; } },
  } as unknown as AgentActionDeps);
  const read = await agent.run("a", "display_settings", {}) as { values: { view_choices: unknown } };
  assert.deepEqual(read.values.view_choices, { prs_repo: "acme/web", stats_period: "30d" });
  await assert.rejects(agent.run("a", "set_display", { values: { view_choices: { stats_period: "forever" } } }), /stats_period can't be/);
  const plan = await agent.run("a", "set_display", { values: { view_choices: { stats_sort: "merged", prs_repo: null } } }) as { planId: string };
  assert.equal(writes.length, 0, "a plan writes nothing");
  await agent.run("a", "set_display", { confirm: true, planId: plan.planId });
  assert.deepEqual(writes[0]!.values.view_choices, { stats_period: "30d", stats_sort: "merged" });
});

/**
 * Display as 2.11 reads it, its values written out: a value it doesn't know in `prs_files_view` refuses the whole
 * document, so settings sync to a host still on 2.11 stops and a move back to 2.11 loses Display. An unknown key
 * inside `view_choices` is only dropped.
 */
const DISPLAY_2_11 = z.object({ prs_files_view: z.enum(["list", "tree"]).optional(), view_choices: z.object({ prs_repo: z.string().optional(), prs_view: z.string().optional(), stats_period: z.string().optional() }).optional() });

test("all-files-read-in-one-scroll: All is saved where 2.11 still reads the document, for the page and for an agent", async () => {
  let display = { revision: "r1", values: { prs_files_view: "tree", view_choices: { prs_repo: "acme/web" } } as Record<string, unknown> };
  const agent = new AgentActions({
    store: { snapshot: async () => ({ version: 1, workspaces: [] }) as unknown as State, mutate: async <T>(fn: (s: State) => T) => fn({ version: 1, workspaces: [] } as unknown as State) },
    inbox: { list: async () => ({ enabled: true, rows: [] }), act: async () => ({ results: [] }), noteAction: async () => undefined },
    rpc: { validate: async (_m: string, input: unknown) => input, call: async () => ({}) },
    display: { read: async () => display, write: async (_r: string, values: Record<string, unknown>) => { display = { revision: `${display.revision}+`, values }; return { status: "saved" }; } },
  } as unknown as AgentActionDeps);
  const set = async (v: string) => { const plan = await agent.run("a", "set_display", { values: { prs_files_view: v } }) as { planId: string | null }; if (plan.planId) await agent.run("a", "set_display", { confirm: true, planId: plan.planId }); return plan.planId; };
  const shown = async () => { const read = await agent.run("a", "display_settings", {}) as { values: { prs_files_view: string }; files_views: string[] }; assert.deepEqual(read.files_views, ["list", "tree", "all"]); return read.values.prs_files_view; };
  await set("all");
  const old = DISPLAY_2_11.safeParse(display.values);
  assert.ok(old.success, "2.11 reads the document");
  assert.deepEqual(old.data, { prs_files_view: "tree", view_choices: { prs_repo: "acme/web" } }, "and shows its own last choice");
  assert.equal(await shown(), "all");
  assert.equal(await set("all"), null, "already so: nothing changes");
  await set("tree");
  assert.equal(await shown(), "tree", "picking the kept value again still leaves All");
  assert.equal(displayPreferences.schema.safeParse({ prs_files_view: "all" }).success, false, "nothing can write it there");
  await assert.rejects(set("grid"), /prs_files_view/);
});

/**
 * The class: every view choice on these pages goes through useViewChoice. A choice held in useState or useKept (memory
 * only) resets on a reload, an update or another device.
 */
test("every view choice on the Pull requests, PR stats and activity pages is a saved choice, never local state", () => {
  const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
  const local = /use(?:State|Kept)<\s*(?:Period|SortKey|UsagePeriod|"list" \| "stats")\s*>|useKept<string \| null>\("prs:repo"/;
  for (const f of ["client/prs.tsx", "client/pr-stats.tsx", "client/usage-stats.tsx", "client/activity.tsx", "index.client.tsx"]) assert.doesNotMatch(read(f), local, `${f}: a view choice held locally resets on reload`);
  const uses = (f: string) => [...read(f).matchAll(/useViewChoice<[^>]*>\("(\w+)"/g)].map(m => m[1]);
  const all = new Set(["client/prs.tsx", "client/pr-stats.tsx", "client/usage-stats.tsx", "client/activity.tsx", "index.client.tsx", "client/agent-tree.tsx", "client/pr-detail.tsx", "client/archive-review.tsx"].flatMap(uses));
  // All sits over the list or tree kept in prs_files_view, so one hook saves both.
  if (/const patch = filesViewPatch\(v\)[^]*?writeDisplay\(client, patch\)/.test(read("client/pr-detail.tsx"))) all.add("prs_files");
  assert.deepEqual([...all].sort(), [...VIEW_CHOICE_KEYS].sort(), "every saved choice has a control, and every control a saved choice");
  assert.match(read("client/activity.tsx"), /useViewChoice<UsagePeriod>\("usage_period"/);
});
