import test from "node:test";
import assert from "node:assert/strict";
import { FEATURES } from "../shared/features.mjs";
import { readFile } from "node:fs/promises";
import {
  SETTINGS_CATEGORIES, followingSummary, hasSavedCategory, isException, readCategory, readOpen, repoSummary, 
  workspaceRows, workspaceState, writeCategory, writeOpen, type KeyValue, type WorkspaceSetting,
} from "../shared/settings-nav";

const store = (): KeyValue & { data: Map<string, string> } => { const data = new Map<string, string>(); return { data, get: k => data.get(k) ?? null, set: (k, v) => { data.set(k, v); } }; };

test("categories: six, General first, in order (Pull requests keeps the id reviewers, Connections the id brief); every setting the old page had is still rendered (moved, not dropped)", async () => {
  assert.deepEqual(SETTINGS_CATEGORIES.map(c => c.id), ["general", "brief", "agents", "reviewers", "new", "display"]);
  const source = (await Promise.all(["client/settings.tsx", "client/display.tsx", "client/reviewers.tsx", "client/agents.tsx", "client/agents-page.tsx", "client/job-rows.tsx"].map(f => readFile(f, "utf8")))).join("\n");
  for (const label of ["settings.following.followEveryWorkspace", "settings.following.sendFixesToAgentsOnTheirOwn", "settings.following.pauseAutoSendAfter", "settings.following.repairsAtOnce", "settings.workspaces.followThisWorkspace", "settings.questions.whileAQuestionIsOpen", "settings.display.inTheSidebar", "settings.display.pillAboveTheMessageBox",
    "settings.display.flagAgentsThatNeedYou", "settings.display.flagMergedAndClosedPRs", "settings.agents.askAgentsToSayWhatTheyNeed", "settings.reviewers.everywhere", "Add reviewer", "settings.agents.approvePromptsForAgentsInBypassOr"]) assert.ok(source.includes(label), label);
  // Agents: what Follow-up does by itself, most changed first, what few change in one fold, then its own agents.
  const agents = await readFile("client/agents-page.tsx", "utf8");
  assert.match(agents, /function AgentsCategory[\s\S]*?<DoesSection [\s\S]*?<AgentSettings /);
  assert.match(agents, /function DoesSection[\s\S]*?<FollowRow [\s\S]*?sendFixesToAgentsOnTheirOwn[\s\S]*?<TasksRow [\s\S]*?askAgentsToSayWhatTheyNeed[\s\S]*?approvePromptsForAgentsInBypassOr[\s\S]*?<QuestionRow [\s\S]*?<MoreRows /);
  assert.match(agents, /<MoreRow [\s\S]*?pauseAutoSendAfter[\s\S]*?repairsAtOnce[\s\S]*?stillNeeded[\s\S]*?secretFiles[\s\S]*?archiveReview[\s\S]*?<WaitRow [\s\S]*?<OutsideRunsRow [\s\S]*?<\/MoreRow>/);
  for (const p of FEATURES.filter(f => f.part === "tasks")) assert.ok(agents.includes(`<FeatureSwitch id="${p.id}" look={part} />`), `${p.id} is inside Keep tasks moving`);
  // Connections: one list. Each service is drawn whatever Sources says, in Connected and in Add, whichever is so.
  const connections = await readFile("client/connections.tsx", "utf8");
  assert.match(connections, /connections\.connected"\)\} info=[\s\S]*?<GithubSignIn [\s\S]*?\n        <SlackSettings [\s\S]*?\n        <TelegramSettings [\s\S]*?<CompassRows [\s\S]*?<InputRows [\s\S]*?connections\.add"\)\}[^>]*>[\s\S]*?<GithubSignIn [\s\S]*?\n        <SlackSettings [\s\S]*?\n        <TelegramSettings [\s\S]*?\n        <OpenRow [\s\S]*?connections\.decides"\)\}[^>]*>[\s\S]*?<SendToPaseoRow [\s\S]*?<WorksWellRows /);
  assert.ok(/function PullRequestsCategory[\s\S]*<PrsSettings[\s\S]*<ShippingSettings[\s\S]*title=\{tr\("settings\.reviewers\.reviewerLists"\)\}[\s\S]*<PrStatsSettings/.test(source), "Pull requests holds them, in that order");
  // The Overseer's and AI priority's switches sit in their job rows, as feature switches (invariant 242).
  assert.ok(/overseer: "overseer", ranker: "ranker"/.test(source), "the Assistant and AI priority switches sit in their job rows");
  // Same RPCs as before: UI only.
  for (const rpc of ["followSettingsRpc", "setFollowSettingsRpc", "projectSettingsRpc", "setProjectTrackingRpc", "reviewerSettingsRpc", "saveReviewersRpc", "agentSettingsRpc", "setAgentSettingRpc"]) assert.ok(source.includes(rpc), rpc);
  assert.ok(!/SettingsSelect label="Workspace"/.test(source), "the 100-option workspace select is gone");
});

test("category and open state persist per device; unknown or missing values fall back", () => {
  const s = store();
  assert.equal(readCategory(s), "general", "a device that never picked opens on General"); assert.equal(hasSavedCategory(s), false);
  writeCategory("reviewers", s); assert.equal(readCategory(s), "reviewers"); assert.equal(hasSavedCategory(s), true);
  s.set("follow-up.settings.category", "nonsense"); assert.equal(readCategory(s), "general");
  s.set("follow-up.settings.category", "following"); assert.equal(readCategory(s), "agents", "a device last on Following opens where its settings went"); assert.equal(hasSavedCategory(s), true);
  assert.equal(readOpen("reviewers", false, s), false); assert.equal(readOpen("reviewers", true, s), true, "no saved choice: the section's default");
  writeOpen("reviewers", true, s); assert.equal(readOpen("reviewers", false, s), true, "the developer's choice wins over the default");
  writeOpen("reviewers", false, s); assert.equal(readOpen("reviewers", true, s), false);
  const broken: KeyValue = { get() { throw new Error("blocked"); }, set() { throw new Error("blocked"); } };
  assert.throws(() => readCategory(broken), "custom stores may throw; deviceStorage itself never does");
});

test("Reviewers: each row says its names, or what it falls back to", () => {
  const omar = { login: "omar-example", name: "Omar" }, lena = { login: "lena-example", name: "Lena" }, team = { login: "acme/backend", name: null };
  assert.equal(repoSummary([team, omar], [lena]), "acme/backend, Omar");
  assert.equal(repoSummary([], [omar, lena, team]), "Uses the default (Omar, Lena +1)");
  assert.equal(repoSummary([], []), "Nobody; opens the picker");
});

test("Workspaces: search by title words, exceptions first, capped with the rest counted", () => {
  const w = (title: string, over: Partial<WorkspaceSetting> = {}): WorkspaceSetting => ({ id: title, title, enable_tracking: true, enable_auto_sends: true, optedOut: false, ...over });
  const all = [w("Billing seat sync"), w("Fern moss sync", { optedOut: true }), w("Alert routing", { enable_auto_sends: false }), w("Audit export", { enable_auto_sends: false, parked: true }), ...Array.from({ length: 60 }, (_, i) => w(`Synthetic ${String(i).padStart(2, "0")}`))];
  assert.equal(isException(all[3], true), false, "a resting pause isn't an exception");
  const r = workspaceRows(all, true, "", 10);
  assert.deepEqual(r.rows.slice(0, 2).map(x => x.title), ["Alert routing", "Fern moss sync"]);
  assert.equal(r.rows.length, 10); assert.equal(r.hidden, 54); assert.equal(r.total, 64); assert.equal(r.exceptions, 2);
  assert.equal(workspaceRows(all, true, "").rows.length, 25, "25 rows by default");
  assert.equal(workspaceRows(all, true, "synthetic").rows.length, 60, "while searching, every match shows"); assert.equal(workspaceRows(all, true, "synthetic").hidden, 0);
  assert.deepEqual(workspaceRows([w("B"), w("A", { dormant: true }), w("C")], true, "").rows.map(x => x.title), ["B", "C", "A"], "resting ones last");
  assert.deepEqual(workspaceRows(all, true, "sync").rows.map(x => x.title), ["Fern moss sync", "Billing seat sync"]);
  assert.deepEqual(workspaceRows(all, true, "seat BILLING").rows.map(x => x.title), ["Billing seat sync"]);
  assert.equal(workspaceState(all[1]), "Not followed"); assert.equal(workspaceState(all[3]), "Followed · repairs wait for you · paused while resting");
  assert.equal(followingSummary({ enable_follow_every: true, enable_auto_sends_default: true, workspaces: all }), "Following every workspace · 2 exceptions · Fixes sent on their own in new workspaces");
  assert.equal(followingSummary({ enable_follow_every: false, enable_auto_sends_default: false, workspaces: [] }), "Following chosen projects · no exceptions · Fixes wait for you in new workspaces");
});

test("desktop Agents page: its line says what is followed; the Helper agents header says its half once (phone list keeps both)", async () => {
  const { readFile } = await import("node:fs/promises");
  const s = await readFile("client/settings.tsx", "utf8");
  assert.match(s, /category === "agents" \? summaries\.follow : summaries\[category\]/); assert.match(s, /line && category !== "general" && category !== "brief"/, "Sources' line sits right above Sources, not above Slack");
  assert.match(s, /<CategoryList summaries=\{summaries\}/);
});

test("P3-21: Settings copy reads as settings: whole words, notes as notes, switches lined up", async () => {
  const brief = await readFile("client/morning-brief-settings.tsx", "utf8");
  assert.match(brief, /<Row key=\{row\.id\} \{\.\.\.head\} slot \/>/, "a row without a chevron keeps its slot, so the switches line up");
});
