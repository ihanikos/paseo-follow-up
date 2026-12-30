// a-card-stays-until-its-last-item-is-settled. 2026-12-22, the developer: a Needs you card in a chat had 2 items; he
// dismissed the first, and the whole card collapsed to "Removed · <its text>" with Show original. The second item, still
// open, was gone: "I expect it to still show the other one". Root cause: the chat drew the Needs you block only while the
// agent's own ask was open (client/brief.tsx ChatAsk), so whatever closed that ask took every other item with it, and an
// item that settled first just vanished. All text here is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { testQueryClient } from "./support/query-client";
import { briefSchema, type Brief } from "../shared/brief";
import type { Workspace } from "../shared/model";
import type { Question } from "../shared/questions";
import { pr, snapshot, workspace } from "./fixtures";
import { act, colors, create, createElement } from "./support/render";
import { until } from "./support/until";
import { testStore, rm, fileTempDir } from "./support/store-temp-dir";
import { Inbox } from "../server/inbox";
import { newEntry } from "../shared/inbox";
import { cardHolds, cardItemKeys } from "../shared/card-items";
import { shortPrLinks } from "../shared/links";
import { quiesce } from "./support/queue";

type Node = { type: unknown; props: Record<string, any>; children?: unknown[] };
const { contributeBrief } = await import("../client/brief");
const { rpc, rpcCalls } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown }; rpcCalls: { name: string }[] };

const T0 = "2026-12-22T09:00:00.000Z", T1 = "2026-12-22T09:05:00.000Z", T2 = "2026-12-22T09:10:00.000Z", LATER = "2099-01-01T00:00:00.000Z";
const ASK = "Approve the storage quota for the demo project";
const brief = (patch: Partial<Brief> = {}): Brief => briefSchema.parse({ id: "brief:s1", source: "agent", kind: "action", ask: ASK, at: T0, workspaceId: "workspace", questionIds: [], decisions: [], ...patch });
const alert = (key: string, title: string) => ({ source: "disk-watch", key, title, detail: "", severity: "warning", since: T0, expiresAt: LATER, agentId: "main-agent", action: null, failed: null });
const question = (id: string, title: string, patch: Partial<Question> = {}): Question => ({ id, title, question: `${title} Pick one.`, options: [{ letter: "A", label: "Blue" }, { letter: "B", label: "Green" }], recommend: "A", need: "decision", big: false, mode: "hold", askedAt: T0, askedBy: "main-agent", via: "ask", answer: null, closed: null, note: null, taskId: null, prKey: null, ...patch } as unknown as Question);
const answered = (choice = "B") => ({ choice, at: T1, by: "developer", delivery: { state: "sent", to: "main-agent", messageId: "m", at: T1, attempts: 1, reason: null } }) as unknown as Question["answer"];
const closedBy = (dismissed: boolean) => ({ at: T1, reason: "x", by: dismissed ? "developer" : null, ...(dismissed ? { dismissed: true } : {}) }) as unknown as Question["closed"];
const ws = (patch: Record<string, unknown> = {}): Workspace => workspace({ prs: [], ...patch } as never);
const gone = (key: string, title: string, at = T1) => ({ key: `alert:disk-watch/${key}`, print: `alert:disk-watch/${key}|${title}|warning`, title, at, by: "developer" as const });
const dismissedBrief = (patch: Partial<Brief> = {}) => brief({ state: "signed", outcome: "Dismissed", outcomeAt: T1, ...patch });

// React Query tells its readers on a timer, outside any act(): `ready` waits for what they draw, so that notice is noise here.
const said = console.error; console.error = (...a: unknown[]) => { if (!/not wrapped in act|testing environment/.test(String(a[0]))) said(...a); };

/** The chat's card on a store the test changes, as answers, dismissals and other surfaces do. */
async function chat(first: { row?: Brief; live?: Brief | null; w: Workspace }) {
  let row = first.row ?? first.live!, live = first.live === undefined ? row : first.live, w = first.w, v = 0;
  const subs = new Set<() => void>();
  rpc.reply = name => name === "follow.inbox-brief" ? { brief: live } : null;
  let Component!: unknown;
  contributeBrief({ addTimelineRenderer: (r: { Component: unknown }) => { Component = r.Component; return () => {}; } } as never,
    { signOff() {}, openNext() {}, openAgent() {}, openPanel() {}, workspace: () => w, row: () => ({ needs: { since: T0 }, status: "idle" }), live: { subscribe: (l: () => void) => { subs.add(l); return () => { subs.delete(l); }; }, version: () => v } } as never);
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } });
  const el = () => createElement(QueryClientProvider, { client }, createElement(Component as never, { item: { data: row }, theme: { colors }, layout: { compact: false }, agentId: "main-agent" } as never));
  let r!: { root: { findAll(f: (n: Node) => boolean): Node[] }; unmount(): void; update(e: unknown): void };
  const quiet = async (f: () => void) => { const orig = console.error; console.error = () => {}; try { await act(async () => { f(); }); } finally { console.error = orig; } };
  await quiet(() => { r = create(el()) as never; });
  const texts = () => r.root.findAll(n => typeof n.type === "string").flatMap(n => { const c = n.props.children; return (Array.isArray(c) ? c : [c]).filter((x): x is string => typeof x === "string"); });
  const card = {
    texts, text: () => texts().join("\n"),
    /** The header's count: the number right after "Needs you", or null without the block. */
    count: () => { const t = texts(); const i = t.indexOf("Needs you"); return i < 0 ? null : /^\d+$/.test(t[i + 1] ?? "") ? Number(t[i + 1]) : 0; },
    has: (s: string) => card.text().includes(s),
    order: (...words: string[]) => { const t = card.text(); const at = words.map(x => t.indexOf(x)); at.forEach((n, i) => assert.ok(n >= 0, `"${words[i]}" is drawn in:\n${t}`)); assert.deepEqual([...at].sort((a, b) => a - b), at, `in the order ${words.join(" | ")}:\n${t}`); },
    links: () => r.root.findAll(n => typeof n.type === "string" && n.props.accessibilityRole === "link"),
    press: async (label: RegExp) => { const n = r.root.findAll(n => typeof n.props.onPress === "function" && label.test(String(n.props.accessibilityLabel ?? "")))[0]; assert.ok(n, `a button ${label}`); await quiet(() => { n.props.onPress({ stopPropagation() {}, preventDefault() {} }); }); },
    settle: async (next: { row?: Brief; live?: Brief | null; w?: Workspace }) => {
      if (next.w) w = next.w;
      if (next.live !== undefined) live = next.live;
      if (next.row) { row = next.row; if (next.live === undefined) live = next.row; }
      v++;
      await quiet(() => { for (const l of subs) l(); r.update(el()); });
      await act(async () => { await client.invalidateQueries(); });
    },
    ready: (check: () => boolean, what: string) => until(async () => { await act(async () => {}); return check(); }, `${what} in:\n${card.text()}`),
    done: () => act(() => r.unmount()),
  };
  return card;
}

test("dismissing the agent's own ask leaves the card's other item, open and counted", async () => {
  const w = ws({ alerts: [alert("a", "The build disk is at 90%")] });
  const c = await chat({ live: brief(), w });
  try {
    await c.ready(() => c.count() === 2, "both items");
    await c.settle({ row: dismissedBrief({ beside: ["alert:disk-watch/a"] } as never) });
    await c.ready(() => c.count() === 1, "one item left");
    c.order("Needs you", "Removed", ASK, "The build disk is at 90%");
  } finally { await c.done(); }
});

const DISK = "The build disk is at 90%", CERT = "The staging certificate expires soon";
const A = alert("a", DISK), B = alert("b", CERT);
const keys = (...k: string[]) => ({ beside: k }) as never;

test("dismissing the other item first leaves the agent's ask, and the dismissed one is a line in its place", async () => {
  const c = await chat({ live: brief(), w: ws({ alerts: [A, B] }) });
  try {
    await c.ready(() => c.count() === 3, "three items");
    await c.settle({ w: ws({ alerts: [A, B], dismissed: [gone("a", DISK)] }) });
    await c.ready(() => c.count() === 2, "two left");
    c.order("Needs you", ASK, `Removed · ${DISK}`, CERT);
    // Undo: back in the same place, whole, and counted.
    await c.settle({ w: ws({ alerts: [A, B] }) });
    await c.ready(() => c.count() === 3, "the undone item back");
    c.order("Needs you", ASK, DISK, CERT);
    assert.ok(!c.has("Removed"), "no line left behind");
  } finally { await c.done(); }
});

test("the card collapses to the ask's one line only when its last item is settled, in either order, and an Undo opens it again", async () => {
  for (const askFirst of [true, false]) {
    const all = keys("alert:disk-watch/a", "alert:disk-watch/b");
    const c = await chat({ live: brief(), w: ws({ alerts: [A, B] }) });
    const one = { w: ws({ alerts: [A, B], dismissed: [gone("b", CERT)] }) }, both = { w: ws({ alerts: [A, B], dismissed: [gone("b", CERT), gone("a", DISK)] }) };
    const ask = { row: dismissedBrief(all) };
    try {
      await c.ready(() => c.count() === 3, "three items");
      const steps = askFirst ? [ask, one, both] : [one, both, ask];
      await c.settle(steps[0]!); await c.ready(() => c.count() === 2, "two left");
      await c.settle(steps[1]!); await c.ready(() => c.count() === 1, "one left");
      if (askFirst) c.order(`Removed · ${ASK}`, DISK, `Removed · ${CERT}`); else c.order(ASK, `Removed · ${DISK}`, `Removed · ${CERT}`);
      await c.settle(steps[2]!); await c.ready(() => c.count() === null, "the collapsed card");
      assert.ok(c.has(`Removed · ${ASK}`) && !c.has(DISK) && !c.has(CERT), c.text());
      await c.settle(askFirst ? one : { row: brief() });
      await c.ready(() => c.count() === 1, "the undone item back on its card");
    } finally { await c.done(); }
  }
});

test("however the agent's ask settles, the open item stays", async () => {
  const ways: [string, Partial<Brief>, string][] = [
    ["Done", { state: "answered", outcome: "Done" }, `Done · ${ASK}`],
    ["a reply, or the agent recording one", { state: "answered", outcome: "You replied" }, `You replied · ${ASK}`],
    ["signed off from Home, the phone or Telegram", { state: "signed", outcome: "Read" }, `Read · ${ASK}`],
    ["an answered permission", { source: "permission", kind: "permission", slim: true, state: "superseded", outcome: "Permission answered" }, "Permission answered · Allow the seed script"],
    ["a new turn", { state: "superseded", outcome: "The agent started a new turn" }, "Earlier ask"],
  ];
  for (const [how, end, line] of ways) {
    const c = await chat({ live: brief({ source: end.source ?? "agent", kind: end.kind ?? "action", slim: !!end.slim, ask: end.kind === "permission" ? "Accept or deny: Allow the seed script" : ASK }), w: ws({ alerts: [A] }) });
    try {
      await c.ready(() => c.count() === 2, how);
      // The live read lands first, the row's rewrite later (a sealed row never comes): either way the card stays.
      await c.settle({ live: brief({ ...end, ask: end.kind === "permission" ? "Accept or deny: Allow the seed script" : ASK, outcomeAt: T1, ...keys("alert:disk-watch/a") as object }) });
      await c.ready(() => c.count() === 1, how);
      c.order("Needs you", line, DISK);
    } finally { await c.done(); }
  }
});

test("an answered question is one line in its place, and the next question opens", async () => {
  const qs = (n: number) => [question("Q1", "Which colour?", n > 0 ? { answer: answered() } : {}), question("Q2", "Which size?", n > 1 ? { closed: closedBy(true) } : {}), question("Q3", "Which shape?", n > 2 ? { closed: closedBy(false) } : {})];
  const b = brief({ kind: "decision", questionIds: ["Q1", "Q2", "Q3"], ask: "Three calls on the badge" });
  const c = await chat({ live: b, w: ws({ questions: qs(0) }) });
  try {
    await c.ready(() => c.count() === 3, "three questions");
    await c.settle({ w: ws({ questions: qs(1) }) });
    await c.ready(() => c.count() === 2, "two questions");
    c.order("You picked B · Green · Which colour?", "Q2", "Q3");
    await c.settle({ w: ws({ questions: qs(2) }) });
    await c.ready(() => c.count() === 1, "one question");
    c.order("You picked B · Green · Which colour?", "Removed · Which size?", "Q3");
    await c.settle({ w: ws({ questions: qs(3) }), row: { ...b, state: "answered", outcome: "You picked B · Green", outcomeAt: T2, beside: ["question:Q1", "question:Q2", "question:Q3"] } as Brief });
    await c.ready(() => c.count() === null, "collapsed");
  } finally { await c.done(); }
  // Read back from a list that carries only the settled questions' links, a middle one settled first: its place holds.
  const lite = await chat({ live: b, w: ws({ questions: [qs(0)[0], qs(0)[2]], settled: { questions: 1 }, settledQuestions: [{ id: "Q2", title: "Which size?", options: [], answer: null, closed: { reason: "x", dismissed: true, at: T1 } }] }) });
  try {
    await lite.ready(() => lite.count() === 2, "two questions");
    lite.order("Q1", "Removed · Which size?", "Q3");
  } finally { await lite.done(); }
});

test("questions, an action and a permission on one card settle one by one", async () => {
  const perm = brief({ source: "permission", kind: "permission", slim: true, ask: "Accept or deny: run the seed script" });
  const w = (q: boolean, a: boolean) => ws({ alerts: [A], questions: [question("Q1", "Which colour?", q ? { answer: answered() } : {})], ...(a ? { dismissed: [gone("a", DISK)] } : {}) });
  const c = await chat({ live: perm, w: w(false, false) });
  try {
    await c.ready(() => c.count() === 3, "three kinds");
    await c.settle({ row: { ...perm, state: "superseded", outcome: "Permission answered", outcomeAt: T1, beside: ["alert:disk-watch/a", "question:Q1"] } as Brief });
    await c.ready(() => c.count() === 2, "two left");
    c.order("Permission answered", "Q1", DISK);
    await c.settle({ w: w(false, true) });
    await c.ready(() => c.count() === 1, "one left");
    c.order("Permission answered", "Q1", `Removed · ${DISK}`);
    await c.settle({ w: w(true, true) });
    await c.ready(() => c.count() === null, "collapsed");
  } finally { await c.done(); }
});

test("a reload draws the same card: the open item, the lines, the count", async () => {
  const w = ws({ alerts: [A, B], dismissed: [gone("a", DISK)] });
  const c = await chat({ live: dismissedBrief(keys("alert:disk-watch/a", "alert:disk-watch/b")), w });
  try {
    await c.ready(() => c.count() === 1, "the open item after a reload");
    c.order("Needs you", `Removed · ${ASK}`, `Removed · ${DISK}`, CERT);
  } finally { await c.done(); }
});

test("a closed card never opens again for an item that arrived later, nor once the agent asked something newer", async () => {
  const closed = dismissedBrief(keys("alert:disk-watch/a"));
  const settledA = { dismissed: [gone("a", DISK)] };
  const c = await chat({ live: closed, w: ws({ alerts: [A, B], ...settledA }) });
  try { await act(async () => {}); await act(async () => {}); assert.equal(c.count(), null, "B came after the card closed"); assert.ok(!c.has(CERT)); }
  finally { await c.done(); }
  const reads = rpcCalls.filter(x => x.name === "follow.inbox-brief").length;
  const older = await chat({ row: closed, live: brief({ id: "brief:s2" }), w: ws({ alerts: [A] }) });
  try {
    await until(() => rpcCalls.filter(x => x.name === "follow.inbox-brief").length > reads, "the live read");
    await act(async () => {}); await act(async () => {});
    assert.equal(older.count(), null, "the newer card carries what is open");
  } finally { await older.done(); }
});

/** A PR on the card, ready to merge until `patch` says otherwise. */
const onCard = (patch: object = {}) => ws({ alerts: [A], prs: [pr({ snapshot: snapshot({ reviewDecision: "APPROVED", graphiteMergeStatus: "READY_TO_MERGE", mergeStateStatus: "CLEAN", mergeable: true, observedAt: new Date().toISOString(), ...patch } as never) })] });

test("a merged PR's row leaves its Done line in place", async () => {
  const c = await chat({ live: brief(), w: onCard() });
  try {
    await c.ready(() => c.count() === 3 && c.has("Merge #1"), "the PR's row");
    await c.settle({ w: onCard({ state: "MERGED" }) });
    await c.ready(() => c.count() === 2 && c.has("Done · "), "its line");
    assert.ok(!c.has("Merge #1"), c.text());
    c.order(ASK, DISK, "Done · ", " is approved");
  } finally { await c.done(); }
});

test("a row that leaves without proof it is done leaves no line, never a false Done", async () => {
  const ways: [string, Workspace][] = [
    ["a new commit, its checks running", onCard({ head: "second", checksPending: true })],
    ["a red check", onCard({ head: "second", failedChecks: [{ name: "unit", url: "" }] })],
    ["a conflict", onCard({ head: "second", conflict: true })],
    ["changes requested", onCard({ reviewDecision: "CHANGES_REQUESTED" })],
    ["closed without a merge", onCard({ state: "CLOSED" })],
    ["no longer tracked", ws({ alerts: [A] })],
  ];
  for (const [how, w] of ways) {
    const c = await chat({ live: brief(), w: onCard() });
    try {
      await c.ready(() => c.count() === 3 && c.has("Merge #1"), how);
      await c.settle({ w });
      await c.ready(() => c.count() === 2 && !c.has("Merge #1"), how);
      assert.ok(!c.has("Done") && !c.has("is approved"), `${how}:\n${c.text()}`);
      c.order(ASK, DISK);
    } finally { await c.done(); }
  }
  // An alert its source took back, and one replaced by a newer: neither says it was done.
  const c = await chat({ live: brief(), w: ws({ alerts: [A, B] }) });
  try {
    await c.ready(() => c.count() === 3, "three items");
    await c.settle({ w: ws({ alerts: [B] }) });
    await c.ready(() => c.count() === 2, "two left");
    assert.ok(!c.has("Done") && !c.has(DISK), c.text());
    await c.settle({ w: ws({ alerts: [alert("b2", "The staging certificate expired")] }) });
    await c.ready(() => c.has("The staging certificate expired"), "its replacement");
    assert.ok(!c.has("Done") && !c.has(CERT), c.text());
  } finally { await c.done(); }
});

test("Done on the ask takes it off the count at the click, and the card holds its frame while Undo is offered", async () => {
  const b = brief({ moves: [{ kind: "done", label: "Done", prKey: null, url: null, agentId: null }] });
  const c = await chat({ live: b, w: ws({ alerts: [A] }) });
  try {
    await c.ready(() => c.count() === 2, "both items");
    await c.press(/^Done/);
    await c.ready(() => c.count() === 1, "one left at the click");
    c.order("Needs you", `Done · ${ASK}`, DISK);
  } finally { await c.done(); }
  const alone = await chat({ live: b, w: ws() });
  try {
    await alone.ready(() => alone.count() === 1, "the ask");
    await alone.press(/^Done/);
    await alone.ready(() => alone.count() === 0 && alone.has(`Done · ${ASK}`), "its line, uncounted, in a frame Undo can bring back");
  } finally { await alone.done(); }
});

test("the agent's own words under a dismissed blocker stay while that card is the current one", async () => {
  const b = { kind: "error" as const, source: "error" as const, ask: "The turn failed: network", also: { ask: "Then approve the quota", context: null } };
  const c = await chat({ live: brief(b), w: ws() });
  try {
    await c.ready(() => c.count() === 1 && c.has("Then approve the quota"), "both");
    await c.settle({ row: dismissedBrief(b) });
    await c.ready(() => c.count() === null, "collapsed");
    await c.ready(() => c.has("Then approve the quota"), "the agent's words");
  } finally { await c.done(); }
});

test("a settled line shows a pasted PR URL as its short link", async () => {
  const url = "https://github.com/example/app/pull/123";
  for (const alerts of [[A], []]) {
    const c = await chat({ live: dismissedBrief({ ask: `Review ${url} before the demo`, ...keys("alert:disk-watch/a") as object }), w: ws({ alerts }) });
    try {
      await c.ready(() => (c.count() === 1) === alerts.length > 0, "the card");
      assert.ok(!c.has(url), `no raw URL:\n${c.text()}`);
      assert.ok(c.has("#123"), c.text());
      assert.equal(c.links().length, 1, "it is a link");
    } finally { await c.done(); }
  }
});

test("the server records what the card held as its ask closes, and an Undo drops the record", async () => {
  const dir = fileTempDir("card-items-");
  const w = ws({ alerts: [A, B], dismissed: [gone("a", DISK)] });
  const inbox: Inbox = testStore(Inbox, dir, {
    enabled: async () => ({ enable_inbox: true, enable_inbox_pr_closed: true }), now: () => Date.parse(T2),
    directory: { async agents() { return []; }, async workspaces() { return []; }, async agent() { return null; }, async tail() { return []; }, async clearAttention() {} },
    sources: { ledger: async () => [], defer: async () => false, session: async () => false, schedule: async () => false }, guard: async () => null,
    briefs: { async sink() {}, async call() { return null; }, async pr() { return null; }, beside: (agentId: string, b: Brief) => cardItemKeys(w, agentId, b, Date.parse(T2)) },
  } as never);
  try {
    await inbox.store.mutate(s => { s.importedAt = T0; s.entries["main-agent"] = { ...newEntry("main-agent"), needs: { since: T0, reasons: [{ reason: "finished", at: T0, detail: ASK, dedupeKey: "finished" }] }, brief: brief() } as never; });
    const stored = async () => (await inbox.store.snapshot()).entries["main-agent"]!.brief!;
    await inbox.dismiss("main-agent", false);
    assert.equal((await stored()).state, "signed");
    assert.deepEqual([...(await stored()).beside!].sort(), ["alert:disk-watch/a", "alert:disk-watch/b"], "the open one, and the one already settled (its Undo can still bring it back)");
    await inbox.dismiss("main-agent", true);
    assert.equal((await stored()).state, "open");
    assert.equal((await stored()).beside, undefined);
  } finally { await quiesce(inbox); await rm(dir, { recursive: true, force: true }); }
});

test("a command that runs as the card's ask closes stays on it, with what it still asks", async () => {
  const q = (id: string, patch: object) => question(id, `Start ${id}`, { askedBy: "main-agent", ...patch });
  const w = ws({ questions: [q("Q3", { need: "action", command: "npm run dev", options: [{ letter: "A", label: "Done" }], recommend: null, running: { terminal: "t1", at: T0 } }), q("Q4", {})] });
  const beside = cardItemKeys(w, "main-agent", brief(), Date.parse(T2));
  assert.deepEqual([...beside].sort(), ["question:Q3", "question:Q4"]);
  assert.deepEqual(cardItemKeys({ ...w, mainAgentId: "other" } as never, "main-agent", brief(), Date.parse(T2)), [], "another agent's stays out");
  const c = await chat({ live: brief(), w });
  try {
    await c.ready(() => c.has("Start Q3") && c.has("Start Q4"), "both");
    await c.settle({ row: brief({ state: "answered", outcome: "You replied", outcomeAt: T1, beside } as never) });
    await c.ready(() => !c.has(ASK) || c.has("You replied"), "its ask closed");
    c.order("Needs you", "Start Q4"); assert.ok(c.has("Start Q3"), c.text());
  } finally { await c.done(); }
});

test("a card that settles before the server's copy says so keeps every item, and an alike group is one line", () => {
  assert.equal(cardHolds(null, "anything"), true);
  assert.equal(cardHolds(["question:Q4"], "answer:Q4"), true, "a failed answer's row belongs with its question");
  assert.equal(cardHolds(["question:Q4"], "question:Q5"), false);
  assert.equal(shortPrLinks("See https://github.com/example/app/pull/12, then [the plan](https://github.com/example/app/pull/13)."),
    "See [#12](https://github.com/example/app/pull/12), then [the plan](https://github.com/example/app/pull/13).");
  assert.equal(shortPrLinks("https://gitlab.com/example/app/-/merge_requests/7"), "[!7](https://gitlab.com/example/app/-/merge_requests/7)");
  const url = (n: number) => `https://github.com/example/app/pull/${n}`;
  assert.equal(shortPrLinks(`[${url(12)}](${url(12)})`), `[#12](${url(12)})`, "a link whose words are its own address");
  assert.equal(shortPrLinks(`${url(12)},${url(13)}`), `[#12](${url(12)}),[#13](${url(13)})`, "two with only a comma between");
  assert.equal(shortPrLinks(`(${url(12)}) and [${url(13)}]`), `([#12](${url(12)})) and [[#13](${url(13)})]`, "in brackets");
  for (const kept of [`[see ${url(12)}](${url(12)})`, `[${url(12)} the plan](${url(12)})`]) assert.equal(shortPrLinks(kept), kept, "words of its own stay");
  assert.equal(shortPrLinks(`${url(12)}/files?w=1#diff-1.`), `[#12](${url(12)}/files?w=1#diff-1).`);
  assert.equal(shortPrLinks("https://example.com/docs"), "https://example.com/docs");
});
