// Settings → Pull requests' repository rows as they are drawn (docs/settings.md#pull-requests), with the worker's
// answers held back. Every name is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, create, createElement, theme, type Rendered } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { until } from "./support/until";
import { emptyStatsSettings, statsRepoSettingsSchema, type SetPrStatsInput, type StatsSettingsView } from "../shared/pr-stats-settings";
import type { ReviewerEntry } from "../shared/reviewers";

const { PrStatsSettings } = await import("../client/pr-stats-settings");
const { ReviewerSettings } = await import("../client/reviewers");
const { ShippingSettings } = await import("../client/shipping");
const { IssueTriageSettings } = await import("../client/issue-triage-settings");
const { PrsSettings } = await import("../client/prs-entry");
const { publishDisplay } = await import("../client/display-store");
const { openFold } = await import("../client/fold");
const { SETTINGS_INDEX } = await import("../shared/settings-index.mjs");
const { rpc } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: any) => unknown } };
const REPO = "acme/web", PAUSED = "acme/docs";

async function drawn(Page: unknown) {
  let r!: Rendered; const client = testQueryClient();
  await act(() => { r = create(createElement(QueryClientProvider, { client }, createElement(Page, { theme, compact: false }))); });
  const settle = () => act(async () => { await new Promise(res => setImmediate(res)); });
  const shows = (words: string) => r.root.findAll(n => typeof n.type === "string" && [n.props.children].flat().join("") === words).length > 0;
  const seen = (what: string, check: () => boolean) => until(async () => { await settle(); return check(); }, what);
  const find = (prop: string, label: string) => r.root.findAll(n => typeof n.type !== "string" && typeof n.props[prop] === "function" && (n.props.accessibilityLabel ?? n.props.title) === label)[0];
  const press = (label: string) => act(async () => { find("onPress", label)!.props.onPress(); });
  const pick = (label: string) => r.root.findAll(n => typeof n.props.onValueChange === "function" && n.props.label === label)[0];
  /** The Enter scope around a field. */
  const scope = (label: string) => { let n = find("onChangeText", label) as any; while (n && typeof n.props.onSubmit !== "function") n = n.parent; return n!.props as { enabled: boolean }; };
  const refetch = () => act(async () => { await client.invalidateQueries(); });
  return { settle, shows, seen, find, press, pick, scope, refetch, unmount: () => act(() => r.unmount()) };
}

const view = (state: "on" | "paused" | "off"): StatsSettingsView => {
  const settings = statsRepoSettingsSchema.parse({ enable_stats: state === "on" });
  return { settings: emptyStatsSettings(), timeZone: "UTC", hours: { days: [1, 2, 3, 4, 5], from: 540, to: 1080 }, weekStart: 1, estimate: null,
    repos: [{ repo: REPO, state, settings: state === "off" ? null : settings }, { repo: PAUSED, state: "paused", settings: { ...settings, enable_stats: false } }] };
};

/** The page with every write held until `answer`; `refuse` makes it fail. */
async function stats(start: "on" | "paused") {
  let saved: "on" | "paused" | "off" = start, refuse = false, answer!: () => void;
  const held = new Promise<void>(res => { answer = res; }); const writes: SetPrStatsInput[] = [];
  rpc.reply = async (name, input) => {
    if (name === "follow.set-pr-stats") {
      writes.push(input); await held;
      if (refuse) throw new Error("the worker is restarting");
      saved = input.enable ? "on" : input.delete ? "off" : "paused";
    }
    return view(saved);
  };
  const d = await drawn(PrStatsSettings);
  const on = () => d.find("onChange", REPO)?.props.value as boolean | undefined;
  await d.seen("the row", () => on() !== undefined);
  return { ...d, on, writes, answer: (fail = false) => { refuse = fail; answer(); }, flip: (v: boolean) => act(async () => { d.find("onChange", REPO)!.props.onChange(v); }) };
}

test("statistics: a repository's switch shows on before the worker answers, and stays on", async () => {
  const d = await stats("paused");
  try {
    await d.flip(true);
    await d.seen("on while the write is out", () => d.on() === true);
    d.answer();
    await d.settle(); await d.settle();
    assert.equal(d.on(), true);
    assert.deepEqual(d.writes, [{ repo: REPO, enable: true }]);
  } finally { d.answer(); await d.unmount(); }
});

test("statistics: turning a repository off asks first, then shows paused before the worker answers", async () => {
  const d = await stats("on");
  try {
    await d.flip(false);
    await d.settle();
    assert.equal(d.on(), true, "nothing changes before the answer to the question");
    assert.equal(d.writes.length, 0);
    await d.press("Turn off, keep data");
    await d.seen("paused while the write is out", () => d.on() === false);
    assert.deepEqual(d.writes, [{ repo: REPO, enable: false }]);
  } finally { d.answer(); await d.unmount(); }
});

test("statistics: a refused switch goes back to what the worker holds", async () => {
  const d = await stats("paused");
  try {
    await d.flip(true);
    await d.seen("on while the write is out", () => d.on() === true);
    d.answer(true);
    await d.seen("the switch back off", () => d.on() === false);
  } finally { d.answer(); await d.unmount(); }
});

test("statistics: adding a repository that is listed says whether it is on or paused", async () => {
  const d = await stats("on");
  try {
    await d.press("Another repository");
    const type = (q: string) => act(async () => { d.find("onChangeText", "Search repositories")!.props.onChangeText(q); });
    await type(REPO);
    assert.ok(d.shows(`${REPO} is already on.`), "it is on: nothing to turn on");
    await type(PAUSED);
    assert.ok(d.shows(`${PAUSED} is already listed above (paused): turn its switch on.`));
  } finally { d.answer(); await d.unmount(); }
});

test("reviewers: a repository whose last reviewer is taken out keeps its row until the page closes", async () => {
  let list: ReviewerEntry[] = [{ login: "bob", name: null }];
  rpc.reply = async (name, input) => {
    if (name === "follow.save-reviewers") list = input.reviewers;
    // Known only from its own list, so the worker stops naming it once that is empty.
    return { config: { version: 1, defaults: [], repos: list.length ? { [REPO]: list } : {} }, repos: list.length ? [REPO] : [] };
  };
  openFold(`reviewers.repo.${REPO}`);
  const d = await drawn(ReviewerSettings);
  try {
    await d.seen("bob", () => !!d.find("onPress", "Remove bob"));
    await d.press("Remove bob");
    await d.seen("bob gone", () => !list.length && !d.find("onPress", "Remove bob"));
    assert.ok(d.shows(REPO), "the row is still there");
    assert.ok(d.find("onPress", `Add reviewer to ${REPO}`), "still open, to add someone else");
  } finally { await d.unmount(); }
});

test("adding a repository: why what was typed can't be used is said even while others match", async () => {
  openFold("stats.add");
  const d = await stats("on");
  try {
    const type = (q: string) => act(async () => { d.find("onChangeText", "Search repositories")!.props.onChangeText(q); });
    rpc.reply = async () => ({ ...view("on"), repos: [...view("on").repos, { repo: "acme/web-shop", state: "off", settings: null }] });
    await d.refetch();
    await type(REPO);
    await d.seen("the one that matches", () => !!d.find("onPress", "Pick acme/web-shop"));
    assert.ok(d.shows(`${REPO} is already on.`), "the typed one's own words, beside the match");
  } finally { d.answer(); await d.unmount(); }
});

test("statistics: a paused repository's own options open, so it can be set before it goes on again", async () => {
  openFold(`stats.repo.${PAUSED}`);
  const d = await stats("on");
  try {
    await d.seen("its options", () => d.shows("Hidden from stats"));
  } finally { d.answer(); await d.unmount(); }
});

test("how they ship: a repository known only from its pick keeps its row when it goes back to the rule", async () => {
  const w = { id: "team-review", name: "Team review", ship: "github", mergeMethod: "squash", review: "team", reviewComments: "reply", reviewFix: { kind: "builtin" }, repos: 1 };
  const solo = { ...w, id: "solo", name: "Solo", review: "none", repos: 0 };
  let picked = true;
  const row = () => ({ repo: REPO, workflow: "solo", workflowFrom: "repo", setting: "github", inherits: false, detected: "github", effective: "github", reason: "", path: null, mergeMethod: "squash", reviewFix: w.reviewFix, reviewComments: "reply", review: "none", deploy: null, github: null, canMerge: null, queue: null, queueSetting: null });
  rpc.reply = async (name, input) => {
    if (name === "follow.set-pr-workflow") picked = input.workflow !== null;
    return name.endsWith("pr-workflow") ? { gt: { installed: false, signedIn: false }, workflows: [w, solo], rule: { own: "team-review", other: "team-review" }, logins: [], default: "github", reviewFix: w.reviewFix, reviewComments: "reply", repos: picked ? [row()] : [] } : {};
  };
  const d = await drawn(ShippingSettings);
  try {
    await d.seen("the row", () => !!d.pick(REPO));
    await act(async () => { d.pick(REPO)!.props.onValueChange("__rule"); });
    await d.seen("the write", () => !picked);
    await d.settle(); await d.settle();
    assert.equal(d.pick(REPO)?.props.value, "__rule", "still there, on the rule");
  } finally { await d.unmount(); }
});

test("adding a repository: Enter picks nothing while why the typed one can't be used shows; a press on the match does", async () => {
  openFold("stats.add");
  const d = await stats("on");
  try {
    rpc.reply = async () => ({ ...view("on"), repos: [...view("on").repos, { repo: "acme/web-shop", state: "off", settings: null }] });
    await d.refetch();
    const type = (q: string) => act(async () => { d.find("onChangeText", "Search repositories")!.props.onChangeText(q); });
    const enter = () => d.scope("Search repositories").enabled;
    await type("web-shop");
    await d.seen("one match", () => !!d.find("onPress", "Pick acme/web-shop"));
    assert.equal(enter(), true, "one match and nothing wrong: Enter picks it");
    assert.ok(!d.shows("Use owner/repo, like example/app."), "a word that finds something is only a search");
    await type(REPO);
    assert.ok(d.shows(`${REPO} is already on.`));
    assert.equal(enter(), false);
    assert.ok(d.find("onPress", "Pick acme/web-shop"), "still there to press");
  } finally { d.answer(); await d.unmount(); }
});

test("statistics: Everyone shows at once, and a refused one goes back to the saved people", async () => {
  openFold(`stats.repo.${REPO}`);
  const people = view("on"); people.repos[0]!.settings!.team = { kind: "people", logins: ["dana-dev", "omar-example"] };
  let refuse!: () => void; const held = new Promise<void>((_, no) => { refuse = () => no(new Error("the worker is restarting")); });
  rpc.reply = async name => { if (name === "follow.set-pr-stats") await held; return people; };
  const d = await drawn(PrStatsSettings);
  try {
    await d.seen("the team", () => d.pick("Team")?.props.value === "people");
    await act(async () => { d.pick("Team")!.props.onValueChange("everyone"); });
    await d.seen("Everyone while the write is out", () => d.pick("Team")!.props.value === "everyone");
    refuse();
    await d.seen("the saved people again", () => d.pick("Team")!.props.value === "people" && d.find("onChangeText", "Team logins")?.props.value === "dana-dev, omar-example");
  } finally { refuse(); await d.unmount(); }
});

test("how they ship: a kept row shows a new pick before the worker answers, and a refused one goes back to the rule", async () => {
  const w = { id: "team-review", name: "Team review", ship: "github", mergeMethod: "squash", review: "team", reviewComments: "reply", reviewFix: { kind: "builtin" }, repos: 1 };
  const solo = { ...w, id: "solo", name: "Solo", review: "none", repos: 0 };
  let picked = true, refuse: (() => void) | undefined;
  const row = { repo: REPO, workflow: "solo", workflowFrom: "repo", setting: "github", inherits: false, detected: "github", effective: "github", reason: "", path: null, mergeMethod: "squash", reviewFix: w.reviewFix, reviewComments: "reply", review: "none", deploy: null, github: null, canMerge: null, queue: null, queueSetting: null };
  rpc.reply = async (name, input) => {
    if (name === "follow.set-pr-workflow") { if (input.workflow === null) picked = false; else await new Promise((_, no) => { refuse = () => no(new Error("the worker is restarting")); }); }
    return name.endsWith("pr-workflow") ? { gt: { installed: false, signedIn: false }, workflows: [w, solo], rule: { own: "team-review", other: "team-review" }, logins: [], default: "github", reviewFix: w.reviewFix, reviewComments: "reply", repos: picked ? [row] : [] } : {};
  };
  const d = await drawn(ShippingSettings);
  try {
    await d.seen("the row", () => !!d.pick(REPO));
    await act(async () => { d.pick(REPO)!.props.onValueChange("__rule"); });
    await d.seen("the write", () => !picked);
    await d.settle(); await d.settle();
    await act(async () => { d.pick(REPO)!.props.onValueChange("solo"); });
    await d.seen("the write is out", () => !!refuse);
    assert.equal(d.pick(REPO)?.props.value, "solo", "shown while the write is out");
    refuse!();
    await d.seen("back on the rule", () => d.pick(REPO)?.props.value === "__rule");
  } finally { refuse?.(); await d.unmount(); }
});

test("Issue triage: while it is off its settings are one closed row, which Settings search opens; on, they stand there", async () => {
  let on = false;
  rpc.reply = async name => name === "follow.features" ? { features: [{ id: "issues", on }] } : {};
  publishDisplay({ enable_issues: false } as never);
  const labels = SETTINGS_INDEX.find(e => e.id === "reviewers.pull-requests.only-these-labels")!;
  let d = await drawn(IssueTriageSettings);
  try {
    await d.seen("the row", () => d.shows("Repositories, issues, labels and buttons"));
    assert.ok(!d.shows(labels.label), "closed");
    await act(async () => { labels.folds.forEach(openFold); });
    await d.seen("opened by the search pick", () => d.shows(labels.label));
  } finally { await d.unmount(); }
  on = true; publishDisplay({ enable_issues: true } as never);
  d = await drawn(IssueTriageSettings);
  try {
    await d.seen("its settings", () => d.shows(labels.label));
    assert.ok(!d.shows("Repositories, issues, labels and buttons"), "no fold around them");
  } finally { await d.unmount(); }
});

test("Issue triage: a refused change goes back to what is saved", async () => {
  rpc.reply = async name => name === "follow.features" ? { features: [{ id: "issues", on: true }] } : name.includes("display") ? { status: "unavailable" } : {};
  publishDisplay({ enable_issues: true, issue_triage: { lookalikes: true, queue: "open" } } as never);
  const d = await drawn(IssueTriageSettings);
  const value = () => d.find("onChange", "Suggest a likely duplicate")?.props.value;
  try {
    await d.seen("the switch", () => value() === true);
    act(() => { d.find("onChange", "Suggest a likely duplicate")!.props.onChange(false); });
    assert.equal(value(), false, "shown at the click");
    await d.seen("back on", () => value() === true);
    assert.equal(d.pick("Which issues")!.props.value, "open", "and nothing else moved");
  } finally { await d.unmount(); }
});

test("off keeps the settings under it in reach: Issue triage's own, and whether Paseo's sidebar shows", async () => {
  rpc.reply = async name => name === "follow.features" ? { features: [{ id: "issues", on: false }, { id: "prs", on: false }] } : {};
  publishDisplay({ enable_prs: false, enable_issues: false } as never);
  for (const [Page, words] of [[IssueTriageSettings, ["Repositories, issues, labels and buttons"]], [PrsSettings, ["Hide Paseo's sidebar on the page"]]] as const) {
    const d = await drawn(Page);
    try { await d.settle(); for (const w of words) assert.ok(d.shows(w), `"${w}" while it is off`); } finally { await d.unmount(); }
  }
});
