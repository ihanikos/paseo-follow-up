// everything-in-needs-you-takes-a-reply and a-reply-never-carries-a-secret (docs/needs-you.md#reply-to-anything).
// 2026-12-22, the developer, after a secret request with nowhere to write: "it should be possible to reply to
// everything, every needs you item, every custom card". Every kind of row is listed in ROWS by its type, so a new kind
// fails here until it says how it is answered. Every string is invented.
import { tempDir, testStore } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { testQueryClient } from "./support/query-client";
import { act, create, createElement, theme, type Rendered, type TestNode } from "./support/render";
import { until } from "./support/until";
import { needsYou, type NeedItem } from "../shared/attention";
import { allQuestions } from "../shared/outside-run";
import { nobodyNeeds } from "../shared/nobody";
import { homeReplies, issueRef, replyKey, KEY_IN_REPLY, replyDraftKey, REPLY_ROUTES, replyMessage, replyRecipient, takesReply, withReply, repliedAt, REPLIES_KEPT, type ReplyTarget, type ReplyWorld } from "../shared/item-reply";
import { keyIn } from "../shared/secret-shape";
import { replyReader, sendReply, type ItemReplyDeps } from "../server/item-reply";
import { agentActor, DEVELOPER } from "../shared/actor";
import { secretRowDetail } from "../shared/secret-requests";
import { alertSchema, type Alert } from "../shared/alerts";
import { replyItemRpc } from "../shared/contracts";
import { RPC_TOOLS } from "../server/agent-parity";
import type { Workspace } from "../shared/model";
import { clock, workspace } from "./fixtures";

const { NeedsYouList } = await import("../client/needs-you");
const { AlertRows } = await import("../client/alert-rows");
const { ShownCard } = await import("../client/shown-cards");
const { PermissionBlock } = await import("../client/agent-live");
const { PrsCard } = await import("../client/card-prs");
const { forgetSentReplies } = await import("../client/item-reply");
const host = await import("./support/native/plugin-client.mjs" as string) as { rpcCalls: { name: string; input: any }[]; rpc: { reply: (name: string, input: unknown) => unknown }; paseoHost: { set(api: unknown): void } };

// Assembled here so no scanner reads a key in this file.
const KEY = ["gh", "p_", "Zx81Kq02Lm93Np74Rt65Vw56Yb47Cd38Ef29"].join("");
const t0 = new Date(clock).toISOString();
const secretField = { name: "value", label: "ACME_TOKEN", placeholder: "Paste the value", secret: true };

const ROWS: Record<NeedItem["kind"], NeedItem> = {
  question: { kind: "question", key: "question:Q1", questionId: "Q1", title: "Cap retries at 5?", detail: "" } as never,
  hold: { kind: "hold", key: "hold", title: "Follow-up is paused", detail: "You stopped the main agent." } as never,
  retry: { kind: "retry", key: "retry:b1", batchId: "b1", title: "A repair didn't finish", detail: "Needs credentials" } as never,
  capped: { kind: "capped", key: "capped:x", taskKey: "x", title: "Conflicts are still there", detail: "" } as never,
  person: { kind: "person", key: "person:x", taskKey: "x", title: "#1 waits on its reviewer", detail: "" } as never,
  finish: { kind: "finish", key: "finish", title: "Finish check", detail: "" } as never,
  send: { kind: "send", key: "send:b1", batchId: "b1", what: "1 repair", title: "1 repair ready", detail: "" } as never,
  stuck: { kind: "stuck", key: "stuck:t1", plugin: "Progress", title: "Ticket 4 is stuck", detail: "Waits for a login" },
  alert: { kind: "alert", key: "alert:follow-up/secret:r1abcdef", source: "follow-up", alertKey: "secret:r1abcdef", severity: "warning", label: "Write", failed: null, agentId: "helper", title: "ACME_TOKEN wanted", detail: "To read the build.", field: secretField } as never,
  answer: { kind: "answer", key: "answer:Q1", questionId: "Q1", title: "An answer may not have arrived", detail: "" },
  check: { kind: "check", key: "check:a", actionId: "a", title: "Merge of #1 unconfirmed", detail: "" },
  message: { kind: "message", key: "message:q1", itemId: "q1", title: "A message didn't go out", detail: "" },
  merge: { kind: "merge", key: "merge:example/app#1", prKey: "example/app#1", number: 1, title: "#1 can merge", detail: "" },
  reviewers: { kind: "reviewers", key: "reviewers:example/app#1", prKey: "example/app#1", number: 1, suggested: [], title: "#1 has no reviewers", detail: "" },
  group: { kind: "group", key: "group:reviewers", of: "reviewers", members: [1, 2].map(n => ({ kind: "reviewers", key: `reviewers:example/app#${n}`, prKey: `example/app#${n}`, number: n, suggested: [], title: `#${n} has no reviewers`, detail: "" })) as never, title: "2 PRs have no reviewers", detail: "" },
};

const quiet = async <T,>(f: () => Promise<T>) => { const kept = console.error; console.error = () => {}; try { return await f(); } finally { console.error = kept; } };
const draw = async (el: unknown) => { let r!: Rendered; await quiet(async () => act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, el)); })); return r; };
const pressable = (r: Rendered, label: RegExp) => r.root.findAll((n: TestNode) => typeof n.props?.onPress === "function" && label.test(String(n.props.accessibilityLabel ?? n.props.title ?? n.props.label ?? "")));
const press = (r: Rendered, label: RegExp) => { const n = pressable(r, label)[0]; assert.ok(n, `a control named ${label}`); return act(async () => { n.props.onPress(); }); };
const field = (r: Rendered, label: RegExp) => r.root.findAll((n: TestNode) => typeof n.props?.onChangeText === "function" && label.test(String(n.props.accessibilityLabel ?? "")))[0];
const type = async (r: Rendered, words: string) => { const f = field(r, /^Your reply about/); assert.ok(f, "the reply field is open"); await act(async () => { f.props.onChangeText(words); }); };
const said = (r: Rendered) => JSON.stringify(r.toJSON());
const answers = (over: (name: string) => unknown = () => ({ agentId: "a", agentTitle: "Build agent", at: t0 })) => { host.rpcCalls.length = 0; host.rpc.reply = over; forgetSentReplies(); };
const sentReplies = () => host.rpcCalls.filter(c => c.name === "follow.reply-item").map(c => c.input);
const homeAlert = (over: Partial<Alert> = {}): Alert => ({ source: "acme-sync", key: "mail", title: "Mail sign-in expired", detail: "Sign in again.", severity: "warning", since: t0, expiresAt: t0, failed: null, workspaceId: null, agentId: null, action: null, canReply: true, ...over } as Alert);

for (const compact of [false, true]) test(`every kind of row takes words, ${compact ? "phone" : "desktop"}`, async () => {
  for (const [kind, item] of Object.entries(ROWS) as [NeedItem["kind"], NeedItem][]) {
    const w = workspace({ prs: [] });
    answers();
    const r = await draw(createElement(NeedsYouList, { workspace: w, theme, compact, now: clock, rows: [item], actions: {} }));
    const reply = pressable(r, /^Reply about /);
    if (kind === "question") { assert.equal(takesReply(kind), false); assert.equal(reply.length, 0, "a question's own answer takes words"); continue; }
    assert.ok(reply.length > 0, `${kind}: has a Reply`);
    await press(r, /^Reply about /);
    // The focused field's ring is drawn outside its edge: without room it covers the buttons above.
    assert.ok(r.root.findAll((n: TestNode) => n.props?.style?.width === "100%" && n.props.style.marginTop >= 8 && n.findAll((f: TestNode) => /^Your reply about/.test(String(f.props?.accessibilityLabel ?? ""))).length > 0).length > 0, `${kind}: the open field keeps clear of the row above it`);
    await type(r, "Why now?");
    await press(r, /^Send reply$/);
    assert.deepEqual(sentReplies().map(i => [i.target, i.words]), [[{ workspaceId: w.id, key: item.key }, "Why now?"]], `${kind}: the words go with the item`);
    assert.match(said(r), /You replied · /, `${kind}: the row stays and says so`);
    await act(async () => { r.unmount(); });
  }
});

test("a retry sends the same reply id, a new reply a new one", async () => {
  let fail = true;
  answers(() => { if (fail) throw new Error("Lost the connection"); return { agentId: "a", agentTitle: null, at: t0 }; });
  const r = await draw(createElement(NeedsYouList, { workspace: workspace({ prs: [] }), theme, compact: false, now: clock, rows: [ROWS.hold], actions: {} }));
  await press(r, /^Reply about /); await type(r, "Go on"); await press(r, /^Send reply$/);
  assert.match(said(r), /Lost the connection/);
  assert.equal(field(r, /^Your reply about/)!.props.value, "Go on", "the words stay");
  fail = false;
  await press(r, /^Send reply$/);
  await press(r, /^Reply about /); await type(r, "Go on"); await press(r, /^Send reply$/);
  const ids = sentReplies().map(i => i.replyId);
  assert.equal(ids[0], ids[1]); assert.notEqual(ids[1], ids[2]);
  for (const i of sentReplies()) replyItemRpc.input.parse(i);
  await act(async () => { r.unmount(); });
});

test("Home's rows: Reply on every one somebody can answer, none where nobody can", async () => {
  const rows = { "another plugin's": homeAlert(), "an approval": homeAlert({ source: "follow-up", key: "approval/ap1", title: "Install acme-tools" }), "the sources invite": homeAlert({ source: "follow-up", key: "sources-invite", title: "Connect your sources" }),
    "a secret": homeAlert({ source: "follow-up", key: "secret:r1abcdef", title: "ACME_TOKEN wanted", action: { label: "Write", field: secretField } as never }) };
  for (const compact of [false, true]) for (const [name, a] of Object.entries(rows)) {
    answers();
    const r = await draw(createElement(AlertRows, { theme, compact, alerts: [a], onDismissed: () => {} }));
    await press(r, /^Reply about /); await type(r, "What is this for?"); await press(r, /^Send reply$/);
    assert.deepEqual(sentReplies().map(i => i.target), [{ alert: `${a.source}/${a.key}` }], name);
    await act(async () => { r.unmount(); });
    const off = await draw(createElement(AlertRows, { theme, compact, alerts: [{ ...a, canReply: false }], onDismissed: () => {} }));
    assert.equal(pressable(off, /^Reply about /).length, 0, `${name}: nobody would read it`);
    await act(async () => { off.unmount(); });
  }
});

test("the weekly archive review's card takes a Reply once opened: to the Assistant, done or failed, and the next review starts clean", async () => {
  const { reviewTitle } = await import("../shared/archive-review");
  const view = (patch = {}) => ({ id: "r1", state: "done", when: "Mon 09:00", at: "2026-01-05T09:00:00.000Z", count: 1, read: 1, later: 0, reason: null, rows: [{ workspaceId: "w1", title: "Export retries", verdict: "proven", line: "Goal met", state: "open", note: null, agentId: null }], ...patch });
  const row = (v: ReturnType<typeof view>, over = {}) => homeAlert({ source: "follow-up", key: "archive-review", title: reviewTitle(v), detail: null, review: v as never, ...over });
  for (const stacked of [false, true]) for (const v of [view(), view({ state: "failed", reason: "It stopped", rows: [] })]) {
    forgetSentReplies(); answers();
    const r = await draw(createElement(AlertRows, { theme, compact: stacked, stacked, alerts: [row(v)], onDismissed: () => {} }));
    assert.equal(pressable(r, /^Reply about /).length, 0, "the closed row is one line");
    await press(r, /^Archive review · /);
    await press(r, /^Reply about Archive review of 2026-01-05/); await type(r, "Keep the export one"); await press(r, /^Send reply$/);
    assert.deepEqual(sentReplies().map(i => i.target), [{ alert: "follow-up/archive-review" }], v.state);
    await act(async () => { r.unmount(); });
    const off = await draw(createElement(AlertRows, { theme, compact: stacked, stacked, alerts: [row(v, { canReply: false })], onDismissed: () => {} }));
    if (!pressable(off, /^Reply about /).length) await press(off, /^Archive review · /);
    assert.equal(pressable(off, /^Reply about /).length, 0, "nobody would read it");
    await act(async () => { off.unmount(); });
  }
  const to = replyRecipient({ alert: "follow-up/archive-review" }, world({ home: [row(view())] })); assert.ok(!("refusal" in to));
  assert.equal(to.agentId, "assistant-agent");
  assert.match(replyMessage({ alert: "follow-up/archive-review" }, to, "Keep it"), /^Reply about "Archive review of 2026-01-05" \(the weekly archive review; archive_review shows it; alert:follow-up\/archive-review\)\. It's still open\.\nKeep it$/);
  const next = view({ id: "r2", at: "2026-01-12T09:00:00.000Z" });
  assert.equal(repliedAt(withReply({}, "follow-up/archive-review", reviewTitle(view()), t0), "follow-up/archive-review", reviewTitle(next)), null);
});

test("a Nobody's-on-it row takes a Reply, on desktop and on a phone", async () => {
  const { NobodyRows } = await import("../client/brief-since");
  const need = { key: "EX-7", title: "Renewal email is broken", url: null, due: null, raisedTo: 1, at: t0, reasons: [{ from: "queue", line: "Raised Low → Urgent", source: "Linear queue", note: null }], canReply: true };
  for (const compact of [false, true]) {
    answers();
    const r = await draw(createElement(NobodyRows, { theme, compact, data: { needs: [need], timeZone: "UTC", revision: "1" }, onDismissed: () => {} }));
    await press(r, /^Reply about Renewal email/); await type(r, "Leave it for Dana"); await press(r, /^Send reply$/);
    assert.deepEqual(sentReplies().map(i => i.target), [{ issue: "EX-7" }]);
    await act(async () => { r.unmount(); });
  }
});

test("two organizations' issues with one key: the reply names, reaches and marks only the one it is about", async () => {
  const { NobodyRows } = await import("../client/brief-since");
  const url = (org: string) => `https://linear.app/${org}/issue/EX-7`;
  const raise = (org: string) => ({ key: "EX-7", title: "Renewal email is broken", url: url(org), priority: 1, priorityBefore: 4, due: null, at: t0, source: org });
  const rows = nobodyNeeds([raise("acme"), raise("globex")] as never, []);
  const [acme, globex] = rows.map(issueRef) as [string, string];
  assert.notEqual(acme, globex, "same key and same title, two names");
  // The worker: found by that name, sent with it, marked under it; the key alone could mean either, so nothing goes out.
  const x = world({ issues: rows });
  const { d, sent, marks } = deps(x);
  await sendReply(d, { target: { issue: globex }, words: "Leave it for Dana", replyId: "r1" }, DEVELOPER);
  assert.deepEqual(marks, [replyKey({ issue: globex })]);
  assert.ok(sent[0]![1]!.includes(globex) && !sent[0]![1]!.includes(acme), "the Assistant reads which one");
  await assert.rejects(sendReply(d, { target: { issue: "EX-7" }, words: "Which?", replyId: "r2" }, DEVELOPER), /already left Needs you/);
  // What can go with it (images) is asked under the same name.
  assert.deepEqual([await replyReader(d, { issue: globex }), await replyReader(d, { issue: "EX-7" })], ["assistant-agent", null]);
  assert.equal(sent.length, 1);
  // With one row of that key, an agent may name it by the key alone.
  const alone = replyRecipient({ issue: "EX-7" }, world({ issues: [rows[1]!] }));
  assert.equal("title" in alone && alone.title, rows[1]!.title);
  const held = withReply({}, marks[0]!, rows[1]!.title, t0);
  assert.deepEqual(rows.map(n => !!repliedAt(held, replyKey({ issue: issueRef(n) }), n.title)), [false, true]);
  // The app: opening one row's field leaves the other's closed and empty, and the press names that row.
  assert.notEqual(replyDraftKey({ issue: acme }), replyDraftKey({ issue: globex }));
  answers();
  const r = await draw(createElement(NobodyRows, { theme, compact: false, data: { needs: rows.map(n => ({ ...n, canReply: true })), timeZone: "UTC", revision: "1" } as never, onDismissed: () => {} }));
  const links = () => pressable(r, /^Reply about Renewal email/);
  const before = links().length; assert.ok(before >= 2);
  await act(async () => { links().at(-1)!.props.onPress(); });
  await type(r, "Leave it for Dana");
  assert.equal(new Set(r.root.findAll((n: TestNode) => typeof n.props?.onChangeText === "function").map((n: TestNode) => n.props.value)).size, 1, "one field, one draft");
  await press(r, /^Send reply$/);
  assert.deepEqual(sentReplies().map(i => i.target), [{ issue: globex }]);
  assert.equal(said(r).split("You replied").length - 1, 1, "only that row says so");
  await act(async () => { r.unmount(); });
});

test("a Nobody's-on-it row keeps the reply and the draft it had under its bare key", async t => {
  const { NobodyRows } = await import("../client/brief-since");
  const { setDraft, getDraft, clearDraft, moveDraft } = await import("../client/question-draft");
  const raise = (org: string) => ({ key: "EX-7", title: "Renewal email is broken", url: `https://linear.app/${org}/issue/EX-7`, priority: 1, priorityBefore: 4, due: null, at: t0, source: org });
  const rows = nobodyNeeds([raise("acme"), raise("globex")] as never, []), one = rows.slice(0, 1), old = replyDraftKey({ issue: "EX-7" });
  // The worker: marked by an older version, under the key.
  const { Alerts } = await import("../server/alerts");
  const store = testStore(Alerts, await tempDir(t, "issue-mark-"), {} as never, (async () => ({})) as never);
  await store.markReplied("issue:EX-7", one[0]!.title, t0);
  assert.equal(await store.repliedToIssue(one[0]!, one), t0);
  assert.equal(await store.repliedToIssue({ ...one[0]!, title: "Another issue" }, one), null);
  assert.deepEqual(await Promise.all(rows.map(n => store.repliedToIssue(n, rows))), [null, null], "two rows: nothing says which one it was about");
  await store.markReplied(replyKey({ issue: issueRef(one[0]!) }), one[0]!.title, t0);
  assert.deepEqual(await Promise.all(rows.map(n => store.repliedToIssue(n, rows))), [t0, null], "a mark that names its organization is that row's");
  // Marked while no link said whose it was.
  await store.markReplied("issue:/EX-7", "No link yet", t0);
  assert.equal(await store.repliedToIssue({ ...one[0]!, title: "No link yet" }, one), t0);
  // The app: words and pictures from before go along to the row's own name, once it is the only one they can be about.
  const { keptImages, setImages } = await import("../client/reply-draft");
  const now = replyDraftKey({ issue: issueRef(one[0]!) }), other = replyDraftKey({ issue: issueRef(rows[1]!) }), picture = { data: "aGk=", mimeType: "image/png" };
  answers(); setDraft(old, { noteOpen: true, words: "Leave it for Dana" }); setImages(old, [picture] as never);
  const client = testQueryClient();
  const view = (needs: typeof rows) => createElement(QueryClientProvider, { client }, createElement(NobodyRows, { theme, compact: false, data: { needs: needs.map(n => ({ ...n, canReply: true })), timeZone: "UTC", revision: "1" } as never, onDismissed: () => {} }));
  const shows = (words: string) => r.root.findAll((n: TestNode) => n.props?.value === words).length > 0;
  const r = await draw(view(rows));
  try {
    assert.ok(!shows("Leave it for Dana") && !!getDraft(old), "two rows: nothing says whose the words are");
    await act(async () => { r.update(view(one)); });
    assert.ok(shows("Leave it for Dana"));
    assert.deepEqual([getDraft(old), keptImages(old), keptImages(now)], [undefined, [], [picture]]);
    // Another organization's row comes in while they type: the field stays open with its words.
    await act(async () => { r.update(view(rows)); });
    assert.ok(shows("Leave it for Dana") && !getDraft(other));
    // Words typed since win over older ones.
    setDraft(old, { noteOpen: true, words: "Older" });
    await act(async () => { r.update(view(rows.slice(0, 1))); });
    assert.ok(shows("Leave it for Dana") && !shows("Older"));
    await press(r, /^Send reply$/);
    assert.deepEqual(sentReplies().map(i => i.target), [{ issue: issueRef(one[0]!) }]);
    // Those were passed over for good: Send emptied the row's draft, and they stay under the old name.
    await act(async () => { r.update(view(rows.slice(0, 1))); });
    assert.ok(!shows("Older") && !getDraft(now));
    assert.equal(getDraft(old)?.words, "Older", "still kept");
    const { readDraft } = await import("../shared/question-draft");
    assert.equal(readDraft(JSON.parse(JSON.stringify(getDraft(old))))?.passed, true, "a reload remembers it");
    // Another row with the key comes in while its pictures are read: nothing says whose the words are any more.
    setDraft(old, { noteOpen: true, words: "For which?" });
    let alone = true; const moving = moveDraft(old, now, () => alone); alone = false; await moving;
    assert.deepEqual([getDraft(now), getDraft(old)?.words], [undefined, "For which?"]);
    await moveDraft(old, now, () => true);
    assert.equal(getDraft(now)?.words, "For which?", "typed in again since, it can move");
    // An open field nobody typed in is no answer to them: they wait, and come once it is closed.
    clearDraft(now); setDraft(old, { noteOpen: true, words: "Still mine" }); setDraft(now, { noteOpen: true });
    await moveDraft(old, now); assert.deepEqual([getDraft(now)?.words, getDraft(old)?.passed], ["", undefined]);
    clearDraft(now); await moveDraft(old, now); assert.equal(getDraft(now)?.words, "Still mine");
    // Replied to on this row while both were there: what was typed before that isn't opened again once it is alone.
    clearDraft(now); setDraft(old, { noteOpen: true, words: "Before the reply" }, Date.parse("2026-11-10T08:00:00.000Z"));
    await act(async () => { r.update(view(rows)); });
    const replied = { ...one[0]!, repliedAt: "2026-11-10T09:00:00.000Z" };
    await act(async () => { r.update(view([replied])); });
    assert.deepEqual([getDraft(now), getDraft(old)?.words], [undefined, "Before the reply"]);
    await act(async () => { r.update(view([rows[1]!])); });
    assert.equal(getDraft(other)?.words, "Before the reply", "it can still be the other row's");
  } finally {
    await act(async () => { r.unmount(); });
    clearDraft(old); clearDraft(now); clearDraft(other); setImages(old, []); setImages(now, []);
  }
});

test("each old task in Still needed? takes its own Reply", async () => {
  answers();
  const a = homeAlert({ source: "follow-up", key: "still-needed", title: "Still needed?", tasks: [{ workspaceId: "w1", workspaceTitle: "Example", obligationId: "o1", title: "Tidy the docs", quietDays: 20, revision: 1 }] });
  const { StillNeededRow } = await import("../client/still-needed");
  const r = await draw(createElement(StillNeededRow, { theme, compact: true, stacked: true, alert: a, onAnswered: () => {} }));
  await act(async () => { r.root.findAll((n: TestNode) => typeof n.props?.onPress === "function" && n.props.accessibilityState?.expanded === false)[0]!.props.onPress(); });
  await press(r, /^Reply about Tidy the docs/); await type(r, "Half of it is"); await press(r, /^Send reply$/);
  assert.deepEqual(sentReplies().map(i => i.target), [{ workspaceId: "w1", task: "o1" }]);
  await act(async () => { r.unmount(); });
});

const card = { id: "plan", title: "Retry plan", blocks: [{ type: "text", id: "b1", md: "Cap at five." }], by: "a1", byTitle: null, createdAt: t0, updatedAt: t0, changed: {}, keep: false, freshness: { kind: "fresh", label: "" }, summary: "", contents: "" };
test("a shown card and a list of PRs in the chat take a Reply", async () => {
  answers();
  const w = { id: "w1", mainAgentId: "a1", shownCards: [], replies: { "card:plan": { at: t0, title: "Retry plan" } } };
  const r = await draw(createElement(ShownCard, { card, workspace: w, theme, compact: false, now: clock }));
  assert.match(said(r), /You replied · /, "the server's mark");
  await press(r, /^Reply about Retry plan/); await type(r, "Why five?"); await press(r, /^Send reply$/);
  assert.deepEqual(sentReplies().map(i => i.target), [{ workspaceId: "w1", card: "plan" }]);
  await act(async () => { r.unmount(); });
  const large = await draw(createElement(ShownCard, { card, workspace: w, theme, compact: false, now: clock, place: "large" }));
  assert.equal(pressable(large, /^Reply about /).length, 0, "opened large it has the reply box beside it, never two");
  await act(async () => { large.unmount(); });
  host.rpc.reply = () => { throw new Error("offline"); };
  const prs = await draw(createElement(PrsCard, { title: "Ready to merge", blocks: [], theme, compact: true, deps: { openPrs: () => {} }, about: { target: { workspaceId: "assistant", card: "ready" }, title: "Ready to merge" } }));
  assert.ok(pressable(prs, /^Reply about Ready to merge/).length > 0);
  await act(async () => { prs.unmount(); });
});

test("a permission ask: Deny and reply says so on both presses, denies first, then sends the words", async () => {
  answers();
  const order: string[] = [];
  host.rpc.reply = () => { order.push("words"); return { agentId: "a1", agentTitle: null, at: t0 }; };
  host.paseoHost.set({ agents: { ref: (id: string) => ({ respondToPermission: async (x: any) => { order.push(`${id}:${x.requestId}:${x.response.behavior}`); } }) } });
  const r = await draw(createElement(PermissionBlock, { p: { id: "p1", name: "Bash", title: "Run the migration" }, agentId: "a1", theme, compact: true, busy: false, primary: true, onRespond: () => assert.fail("the block's own Deny wasn't pressed") }));
  assert.equal(pressable(r, /^Reply/).length, 0, "never a plain Reply on an ask it denies");
  await press(r, /^Deny Run the migration and reply$/); await type(r, "Try it on a copy first");
  assert.equal(pressable(r, /^Send reply$/).length, 0);
  await press(r, /^Deny and send$/);
  await until(() => order.length === 2, "the denial and the words");
  assert.deepEqual(order, ["a1:p1:deny", "words"]);
  assert.deepEqual(sentReplies()[0].target, { agentId: "a1", permission: "Run the migration", request: "p1" });
  await act(async () => { r.unmount(); }); host.paseoHost.set({});
});

test("the app's own mark is about one item: a new item under its key, or the next permission of the same title, starts clean", async () => {
  answers();
  const w = workspace({ prs: [] });
  const row = (title: string) => draw(createElement(NeedsYouList, { workspace: w, theme, compact: false, now: clock, rows: [{ ...ROWS.hold, title }], actions: {} }));
  const a = await row(ROWS.hold.title);
  await press(a, /^Reply about /); await type(a, "Go on"); await press(a, /^Send reply$/);
  assert.match(said(a), /You replied/); await act(async () => { a.unmount(); });
  const b = await row("Follow-up is paused again, for something else");
  assert.doesNotMatch(said(b), /You replied/, "nobody replied to this one"); await act(async () => { b.unmount(); });

  answers(); host.paseoHost.set({ agents: { ref: () => ({ respondToPermission: async () => {} }) } });
  const ask = (id: string) => draw(createElement(PermissionBlock, { p: { id, name: "Bash" }, agentId: "a1", theme, compact: true, busy: false, primary: true, onRespond: () => {} }));
  const one = await ask("p1");
  await press(one, /and reply$/); await type(one, "Try a copy first"); await press(one, /^Deny and send$/);
  await until(() => sentReplies().length === 1, "the words"); await act(async () => { one.unmount(); });
  const two = await ask("p2");
  assert.doesNotMatch(said(two), /You replied/);
  await press(two, /and reply$/); await type(two, "half a thought"); await act(async () => { two.unmount(); });
  const three = await ask("p3");
  assert.equal(field(three, /^Your reply about/), undefined, "another ask's words never open here"); await act(async () => { three.unmount(); });
  const again = await ask("p2");
  assert.equal(field(again, /^Your reply about/)?.props.value, "half a thought", "its own draft is kept"); await act(async () => { again.unmount(); });
  host.paseoHost.set({});
});

test("a key typed in a secret row's Reply is never sent; one press puts it in the row's own field", async () => {
  answers();
  const r = await draw(createElement(NeedsYouList, { workspace: workspace({ prs: [] }), theme, compact: false, now: clock, rows: [ROWS.alert], actions: {} }));
  await press(r, /^Reply about /); await type(r, `here you go ${KEY}`);
  assert.match(said(r), /looks like/i);
  const send = pressable(r, /^Send reply$/)[0]!;
  await act(async () => { send.props.onPress(); });
  assert.deepEqual(sentReplies(), [], "nothing left the row");
  await press(r, /^Put it in the field$/);
  const own = r.root.findAll((n: TestNode) => typeof n.props?.onChangeText === "function" && n.props.accessibilityLabel === "ACME_TOKEN")[0]!;
  assert.equal(own.props.value, KEY);
  assert.ok(!String(field(r, /^Your reply about/)?.props.value ?? "").includes(KEY), "and left the reply");
  await act(async () => { r.unmount(); });
});

test("a secret row's draft stays in memory", async () => {
  const kept = new Map<string, string>();
  const g = globalThis as { localStorage?: unknown }; const before = g.localStorage;
  g.localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); }, key: (i: number) => [...kept.keys()][i] ?? null, get length() { return kept.size; } };
  try {
    answers();
    const r = await draw(createElement(NeedsYouList, { workspace: workspace({ prs: [] }), theme, compact: false, now: clock, rows: [{ ...ROWS.alert, key: "alert:follow-up/secret:r2abcdef" }], actions: {} }));
    await press(r, /^Reply about /); await type(r, `my ${KEY}`);
    await act(async () => { r.unmount(); });
    assert.ok(![...kept].some(([k, v]) => `${k}${v}`.includes(KEY)), "no key on the device");
    assert.match(replyDraftKey({ workspaceId: "w", key: "k" }, true), /^secret-reply:/);
  } finally { g.localStorage = before; }
});

// Assembled in parts, as KEY is.
const j = (...parts: string[]) => parts.join("");
const AWS = j("wJalrXUtnFEMI/K7MDENG", "/bPxRfiCYEXAMPLEKEY"), B62 = j("Zx81Kq02Lm93Np74", "Rt65Vw56Yb47Cd38"), HEX = j("9f8e7d6c5b4a3928", "1706f5e4d3c2b1a0");
const PEM = "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEF\nAASCBKcwggSjAgEAAoIBAQC7";
test("on a secret's row the secret is refused whatever its shape, and all of it moves to the field", () => {
  // Each: what is pasted, and what moves.
  const cases: [string, string][] = [
    ...[KEY, j("sk", "_live_", "4eC39HqLyjWDarjtT1zd"), j("AKI", "AIOSFODNN7EXAMPLE"), B62, HEX, AWS].flatMap((k): [string, string][] => [[k, k], [`"${k}"`, k], [` ${k}\n`, k], [`it is ${k}`, k]]),
    [`ACME_TOKEN: ${B62}`, B62], [`ACME_TOKEN=${AWS}`, AWS], [`ACME_TOKEN="${B62}"`, B62], ["ACME_TOKEN=abcdefghijklmnopqrstuv", "abcdefghijklmnopqrstuv"], ["ACME_TOKEN=9f8e7d6c5b4a39281706", "9f8e7d6c5b4a39281706"],
    ['ACME_TOKEN="correct horse battery"', "correct horse battery"], ["export STAGING_PASSWORD=hunter2horse", "hunter2horse"], ["ACME_TOKEN: hunter2", "hunter2"],
    [`Bearer ${B62}`, B62], [`Authorization: Bearer ${HEX}`, HEX],
    ["abcdefghijklmnopqrstuv", "abcdefghijklmnopqrstuv"],
    [j("postgres://app:Zx81Kq02", "Lm93@db.example.com/app"), j("postgres://app:Zx81Kq02", "Lm93@db.example.com/app")],
    [PEM, PEM], [`here: ${PEM}`, PEM], [`${PEM}\n-----END PRIVATE KEY-----`, `${PEM}\n-----END PRIVATE KEY-----`], [`${PEM}\n-----END PRIVATE KEY-----\nthanks`, `${PEM}\n-----END PRIVATE KEY-----`],
    ["-----BEGIN PGP PRIVATE KEY BLOCK-----\nabc\n-----END PGP PRIVATE KEY BLOCK-----", "-----BEGIN PGP PRIVATE KEY BLOCK-----\nabc\n-----END PGP PRIVATE KEY BLOCK-----"],
    [`{"type":"account","private_key":"${PEM.replaceAll("\n", "\\n")}\\n-----END PRIVATE KEY-----\\n"}`, `{"type":"account","private_key":"${PEM.replaceAll("\n", "\\n")}\\n-----END PRIVATE KEY-----\\n"}`],
  ];
  for (const [text, moves] of cases) {
    assert.equal(keyIn(text, "ACME_TOKEN"), moves, text);
    const rest = text.split(moves).join("").trim();
    assert.equal(keyIn(rest, "ACME_TOKEN"), null, `nothing of it is left: ${rest}`);
  }
});
test("an ordinary reply on a secret's row goes through", () => {
  const hash = "3f2b8c1d9e0a7b6c5d4e3f2a1b0c9d8e7f6a5b4c", uuid = "550e8400-e29b-41d4-a716-446655440000";
  for (const ok of ["why do you need this?", "tomorrow", hash, `it broke at ${hash}`, `acme/app@${hash}`, uuid, `run ${uuid}`,
    "https://example.com/acme/app/actions/runs/1234567890123?check_suite_focus=true&token_kind=short", "https://example.com:8443/acme/app@v2", "see https://example.com/a and https://example.com/b",
    "/srv/acme/config/production/tokens-2026-12.json", "read /srv/acme/config/production/tokens-2026-12.json", "~/acme/config/staging.env", "src/components/UserCard2/getUserByIdAndName.tsx",
    "use ACME_TOKEN from the vault", "ACME_STAGING_API_TOKEN", "ACME_TOKEN=$OTHER_TOKEN", "ACME_TOKEN=${OTHER_TOKEN}", "set ACME_TOKEN=/etc/acme/token", "ACME_TOKEN=<your token>", "ACME_TOKEN: why do you need it?", "ACME_TOKEN: expired",
    "acme-exporter@example-project.iam.gserviceaccount.com", `sha256:${"0f3a9c1e".repeat(8)}`, `example/app@sha256:${"0f3a9c1e".repeat(8)}`, "sk-learn is fine", "npm_config_registry is wrong", "bearer authentication is off", "use acme-export-api-7d9f8b6c5d-x2k9p for it", "call getUserByIdAndNameFromCache2 first", "it's v2.10.0-beta.9, see #12 and EX-1234"]) assert.equal(keyIn(ok, "ACME_TOKEN"), null, ok);
});

const world = (over: Partial<ReplyWorld> & { w?: Workspace; items?: any } = {}): ReplyWorld => ({ workspaces: [over.w ?? workspace({ prs: [] })], home: [], issues: [], items: () => Object.values(ROWS), assistant: "assistant-agent", alive: () => true, card: () => null, ...over });
const to = (t: ReplyTarget, x: ReplyWorld) => { const r = replyRecipient(t, x); return "refusal" in r ? r.refusal : r.agentId; };

test("who gets the words: the agent that asked, else the main agent, else the Assistant", () => {
  const w = workspace({ prs: [], outsideRun: { agentId: "runner", asks: [] }, questions: [{ id: "Q1", askedBy: "asker" }] } as never);
  for (const [kind, item] of Object.entries(ROWS)) {
    const got = to({ workspaceId: w.id, key: item.key }, world({ w }));
    const want = kind === "question" ? /answer it with Something else/ : kind === "alert" ? /^helper$/ : kind === "stuck" ? /^runner$/ : kind === "answer" ? /^asker$/ : /^main-agent$/;
    assert.match(got, want, kind);
  }
  assert.equal(to({ workspaceId: w.id, key: ROWS.alert.key }, world({ w, alive: a => a !== "helper" })), "main-agent", "the asker is gone");
  const plan = { title: "Retry plan", by: "a1" };
  assert.equal(to({ workspaceId: w.id, card: "plan" }, world({ w, card: () => plan })), "a1");
  assert.equal(to({ workspaceId: w.id, card: "plan" }, world({ w, card: () => plan, alive: () => false })), "main-agent");
  assert.equal(to({ workspaceId: "assistant", card: "ready" }, world({ card: () => plan })), "assistant-agent");
  assert.equal(to({ alert: "acme-sync/mail" }, world({ home: [homeAlert()] })), "assistant-agent");
  assert.equal(to({ alert: "acme-sync/mail" }, world({ home: [homeAlert({ agentId: "helper" })] })), "helper");
  assert.match(to({ alert: "acme-sync/mail" }, world({ home: [homeAlert()], assistant: null })), /Assistant is off/);
  const issues = [{ key: "EX-7", title: "Renewal email is broken", reasons: [{ line: "Raised Low → Urgent", source: "Linear queue" }] }];
  assert.equal(to({ issue: "EX-7" }, world({ issues })), "assistant-agent");
  assert.match(to({ issue: "EX-7" }, world({ issues, assistant: null })), /Assistant is off/);
  assert.equal(homeReplies(homeAlert(), world({ assistant: null })), false);
  assert.match(to({ workspaceId: w.id, key: "gone" }, world({ w })), /already left Needs you/);
  assert.match(to({ workspaceId: w.id, card: "gone" }, world({ w })), /no longer shown/);
  assert.equal(Object.keys(REPLY_ROUTES).length, Object.keys(ROWS).length);
});

test("the agent reads what the words are about, and that it still waits", () => {
  const x = world(); const target = { workspaceId: "workspace", key: ROWS.alert.key };
  const r = replyRecipient(target, x); assert.ok(!("refusal" in r));
  const m = replyMessage(target, r, " Why do you need this? ");
  assert.match(m, /^Reply about "ACME_TOKEN wanted" \(your secret request; alert:follow-up\/secret:r1abcdef\)\. It's still open\./);
  assert.match(m, /\nWhy do you need this\?$/);
});

const deps = (x: ReplyWorld) => {
  const sent: string[][] = []; const marks: string[] = [];
  const d: ItemReplyDeps = { world: async () => x, look: async () => false, taken: async () => null, send: async (a, t, id, by) => { sent.push([a.agentId, t, id, by]); return true; }, mutate: async (id, work) => { const w = x.workspaces.find(w => w.id === id)!; work(w); marks.push(...Object.keys(w.replies ?? {})); }, markHome: async id => { marks.push(id); }, now: () => clock };
  return { d, sent, marks };
};
test("a reply is marked and settles nothing; an agent's isn't marked; a key is refused without quoting it", async () => {
  const w = workspace({ prs: [], hold: "You stopped the main agent." });
  const key = needsYou(w, clock).find(i => i.kind === "hold")!.key;
  const x = world({ w, items: (y: Workspace) => [...needsYou(y, clock), ROWS.alert] });
  const { d, sent, marks } = deps(x);
  await sendReply(d, { target: { workspaceId: w.id, key }, words: "Wait for me", replyId: "r1" }, DEVELOPER);
  assert.equal(sent.length, 1); assert.deepEqual(marks, [key]);
  const after = needsYou(w, clock).find(i => i.key === key);
  assert.ok(after, "still in Needs you"); assert.equal(after!.replied, t0);
  await sendReply(d, { target: { workspaceId: w.id, key: ROWS.alert.key }, words: "Mine too", replyId: "r2" }, agentActor("other"));
  assert.deepEqual(marks, [key], "You replied is the developer's");
  await assert.rejects(sendReply(d, { target: { workspaceId: w.id, key: ROWS.alert.key }, words: `it's ${KEY}`, replyId: "r3" }, DEVELOPER), (e: Error) => e.message === KEY_IN_REPLY && !e.message.includes(KEY));
  await assert.rejects(sendReply(d, { target: { workspaceId: w.id, key }, words: "me", replyId: "r4" }, agentActor("main-agent")), /would go to you/);
  await assert.rejects(sendReply(d, { target: { agentId: "a1", permission: "Run it" }, words: "no", replyId: "r5" }, agentActor("other")), /respond_to_permission/);
  assert.equal(sent.length, 2);
});

test("the agent an item names is looked up when the kept list lacks it, and nobody else gets its words", async () => {
  const w = workspace({ prs: [] });
  const target = { workspaceId: w.id, key: ROWS.alert.key };
  const permission = { agentId: "a1", permission: "Run it", request: "p1" };
  // The list as it is before its first read: it knows nobody.
  const run = async (t: ReplyTarget, look: ItemReplyDeps["look"], x = world({ w, alive: () => false })) => { const { d, sent } = deps(x); const asked: string[] = []; await sendReply({ ...d, look: id => { asked.push(id); return look(id); } }, { target: t, words: "Why?", replyId: "r9" }, DEVELOPER); return { to: sent[0]![0], asked }; };
  assert.deepEqual(await run(target, async id => id === "helper"), { to: "helper", asked: ["helper"] }, "the agent that asked, not the main agent");
  assert.deepEqual(await run(permission, async () => true), { to: "a1", asked: ["a1"] }, "a denial's words go out after the denial did");
  assert.equal((await run(target, async () => false)).to, "main-agent", "gone for certain: the main agent");
  assert.equal((await run(target, async () => { throw new Error("no daemon"); })).to, "helper", "not knowing is not gone");
  assert.deepEqual(await run(target, async () => assert.fail("a known agent is never asked about"), world({ w })), { to: "helper", asked: [] });
  await assert.rejects(run(permission, async () => false), /gone/);
  assert.equal((await run({ alert: "acme-sync/mail" }, async () => true, world({ alive: () => false, home: [homeAlert({ agentId: "helper" })] }))).to, "helper", "a Home row's agent before the Assistant");
});

test("marks are bounded, and a new item under an old key starts clean", () => {
  let r = {}; for (let i = 0; i < REPLIES_KEPT + 5; i++) r = withReply(r, `k${i}`, "t", new Date(clock + i).toISOString());
  assert.equal(Object.keys(r).length, REPLIES_KEPT); assert.equal(repliedAt(r, "k0", "t"), null);
  assert.equal(repliedAt(withReply({}, "hold", "Paused", t0), "hold", "Paused again"), null);
});

test("why an agent wants a secret is never cut", () => {
  const why = `Reads the nightly build's logs ${"so the failing step can be found ".repeat(8)}`.slice(0, 280).trim() + " end";
  const detail = secretRowDetail({ why, askedBy: "helper", agentTitle: "Build agent", kind: "text", name: "ACME_TOKEN" } as never, { root: "/srv/secrets", host: "dev-box" } as never);
  assert.ok(detail.startsWith(why), "whole reason");
  assert.equal(alertSchema.parse({ ...homeAlert(), detail }).detail, detail);
});

test("an agent replies to all the same things: reply_item, and a turn-end card with brief_action", () => {
  const tool = RPC_TOOLS.find(t => t.name === "reply_item")!;
  assert.equal(tool.kind, "planned");
  for (const [input, target] of [[{ workspaceId: "w", key: "hold" }, { workspaceId: "w", key: "hold" }], [{ workspaceId: "w", task: "o1" }, { workspaceId: "w", task: "o1" }], [{ workspaceId: "w", card: "plan" }, { workspaceId: "w", card: "plan" }], [{ alert: "acme-sync/mail" }, { alert: "acme-sync/mail" }], [{ issue: "EX-7" }, { issue: "EX-7" }]] as const)
    assert.deepEqual(replyItemRpc.input.parse(tool.toRpc!({ ...tool.input.parse({ ...input, words: "Why?" }) as object })).target, target);
  assert.equal(RPC_TOOLS.find(t => t.name === "brief_action")!.input.safeParse({ agentId: "a", briefId: "b", reply: "Why?" }).success, true);
});

// 2026-12-23, review of #1206: ways a Reply lost words, sent them twice or brought back what was sent.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const imagesOf = (r: Rendered) => { const f = r.root.findAll((n: TestNode) => typeof n.props?.model?.add === "function")[0]; assert.ok(f, "the reply's image field"); return f.props.model as { images: unknown[]; add(i: unknown[]): Promise<void>; remove(id: string): void }; };
const paste = (r: Rendered, name = "one.png") => act(async () => { await imagesOf(r).add([{ name, mimeType: "image/png", bytes: 70, read: async () => PNG }]); });
const rowOf = (item: NeedItem) => draw(createElement(NeedsYouList, { workspace: workspace({ prs: [] }), theme, compact: false, now: clock, rows: [item], actions: {} }));
const held = (over: Partial<NeedItem>) => ({ ...ROWS.hold, ...over }) as NeedItem;
const sentWith = (over?: (name: string) => unknown) => answers(name => name === "follow.image-support" ? { ok: true, provider: "Claude", reason: null } : over ? over(name) : { agentId: "a", agentTitle: null, at: t0 });

test("a long reply goes whole, and so does a long key moved to the field", async () => {
  sentWith();
  const long = `${"why this one? ".repeat(300)}the end`;
  const r = await rowOf(held({ key: "hold:long" }));
  await press(r, /^Reply about /); await type(r, long);
  assert.equal(field(r, /^Your reply about/)!.props.value, long);
  await press(r, /^Send reply$/);
  assert.equal(sentReplies()[0]!.words, long);
  await act(async () => { r.unmount(); });
  const body = (n: number) => `-----BEGIN PRIVATE KEY-----\n${`${"MIIEvQIBADANBgkqhkiG9w0BAQEF".repeat(2)}\n`.repeat(n)}-----END PRIVATE KEY-----`;
  const s = await rowOf({ ...ROWS.alert, key: "alert:follow-up/secret:r3abcdef", alertKey: "secret:r3abcdef" } as never);
  const own = () => s.root.findAll((n: TestNode) => typeof n.props?.onChangeText === "function" && n.props.accessibilityLabel === "ACME_TOKEN")[0]!;
  await press(s, /^Reply about /); await type(s, body(50));
  await press(s, /^Put it in the field$/);
  assert.equal(own().props.value, body(50), "whole");
  // Longer than the field's own limit: refused with its reason, never cut, and it stays where it was typed.
  await press(s, /^Reply about /); await type(s, body(100));
  assert.equal(pressable(s, /^Put it in the field$/).length, 0);
  assert.match(said(s), /longer than the field takes/);
  assert.equal(field(s, /^Your reply about/)!.props.value, body(100));
  await act(async () => { s.unmount(); });
});

test("a cancelled or sent Reply takes its images with it", async () => {
  sentWith();
  const r = await rowOf(held({ key: "hold:images" }));
  for (const [done, label] of [["cancelled", /^Close the reply without sending$/], ["sent", /^Send reply$/]] as const) {
    await press(r, /^Reply about /); await type(r, "Like this"); await paste(r);
    assert.equal(imagesOf(r).images.length, 1);
    await press(r, label);
    await press(r, /^Reply about /);
    assert.equal(imagesOf(r).images.length, 0, `${done}: the next reply starts without it`);
    await press(r, /^Close the reply without sending$/);
  }
  await act(async () => { r.unmount(); });
});

test("words typed in another copy while a Reply sends stay", async () => {
  const { setDraft, getDraft } = await import("../client/question-draft");
  const { setImages, keptImages } = await import("../client/reply-draft");
  let land!: () => void;
  sentWith(() => new Promise(res => { land = () => res({ agentId: "a", agentTitle: null, at: t0 }); }));
  const item = held({ key: "hold:copies" });
  const r = await rowOf(item);
  await press(r, /^Reply about /); await type(r, "First"); await press(r, /^Send reply$/);
  const key = replyDraftKey({ workspaceId: workspace({ prs: [] }).id, key: item.key });
  await act(async () => { setDraft(key, { words: "First, and one more thing" }, Date.now() + 5); });
  setImages(key, [{ name: "later.png", mimeType: "image/png", data: PNG }]);
  await act(async () => { land(); });
  assert.equal(getDraft(key)?.words, "First, and one more thing");
  assert.equal(keptImages(key)?.length, 1, "and so does an image added there");
  assert.equal(field(r, /^Your reply about/)!.props.editable, true, "and can be sent");
  await act(async () => { r.unmount(); });
});

test("a retry with other images is a new send", async () => {
  let fail = true;
  sentWith(() => { if (fail) throw new Error("Lost the connection"); return { agentId: "a", agentTitle: null, at: t0 }; });
  const r = await rowOf(held({ key: "hold:retry" }));
  await press(r, /^Reply about /); await type(r, "Like this"); await paste(r);
  await press(r, /^Send reply$/); await press(r, /^Send reply$/);
  await paste(r, "two.png"); fail = false; await press(r, /^Send reply$/);
  const ids = sentReplies().map(i => i.replyId);
  assert.equal(ids[0], ids[1], "the same payload, the same id"); assert.notEqual(ids[1], ids[2]);
  await act(async () => { r.unmount(); });
});

test("an image alone is a reply: it sends in a plain line, keeps through a failure and leaves an empty field", async () => {
  let fail = true, landed!: () => void;
  sentWith(() => { if (fail) throw new Error("Lost the connection"); return { agentId: "a", agentTitle: null, at: t0 }; });
  const r = await rowOf(held({ key: "hold:image-alone" }));
  const send = () => pressable(r, /^Send reply$/)[0]!;
  await press(r, /^Reply about /);
  assert.equal(send().props.disabled, true, "nothing to send yet");
  // Still being read: nothing goes, with words or without.
  await act(async () => { void imagesOf(r).add([{ name: "one.png", mimeType: "image/png", bytes: 70, read: () => new Promise(res => { landed = () => res(PNG); }) }]); });
  await type(r, "Like this"); assert.equal(send().props.disabled, true, "an image still being read is never left behind");
  await type(r, ""); await act(async () => { landed(); });
  await until(() => imagesOf(r).images.length === 1 && !send().props.disabled, "the image");
  await press(r, /^Send reply$/);
  assert.match(said(r), /Lost the connection/);
  assert.equal(imagesOf(r).images.length, 1, "a failed send keeps the image");
  assert.equal(field(r, /^Your reply about/)!.props.value, "", "and types nothing for the developer");
  fail = false; await press(r, /^Send reply$/);
  const went = sentReplies();
  assert.deepEqual(went.map(i => [i.words, i.images?.length]), [["The message is the attached image.", 1], ["The message is the attached image.", 1]]);
  assert.equal(went[0]!.replyId, went[1]!.replyId, "the same reply, once");
  for (const i of went) replyItemRpc.input.parse(i);
  assert.equal(field(r, /^Your reply about/), undefined, "sent, so the field closes"); assert.match(said(r), /You replied/);
  await press(r, /^Reply about /); assert.equal(imagesOf(r).images.length, 0);
  await act(async () => { r.unmount(); });
});

test("Deny and reply takes an image alone, after the denial", async () => {
  const order: string[] = [];
  answers(name => name === "follow.image-support" ? { ok: true, provider: "Claude", reason: null } : (order.push("reply"), { agentId: "a", agentTitle: null, at: t0 }));
  const { ItemReplyForm, ItemReplyLink } = await import("../client/item-reply");
  const reply = { target: { agentId: "a1", permission: "Run it", request: "p-image" }, title: "Run it", deny: async () => { order.push("deny"); } } as never;
  const r = await draw(createElement("View" as never, {}, createElement(ItemReplyLink, { reply, theme, compact: true }), createElement(ItemReplyForm, { reply, theme, compact: true })));
  await press(r, /^Deny and reply/); await paste(r); await press(r, /^Deny and send$/);
  assert.deepEqual(order, ["deny", "reply"]); assert.equal(sentReplies()[0]!.words, "The message is the attached image.");
  await act(async () => { r.unmount(); });
});

test("reply_item with images and no words sends the same line; with neither it is refused", async t => {
  const { AgentActions } = await import("../server/agent-actions");
  const { fileTempDir, rm } = await import("./support/store-temp-dir");
  const { writeFile } = await import("node:fs/promises"); const { join } = await import("node:path");
  const root = fileTempDir("follow-reply-image-"); t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "acme-chart.png"); await writeFile(path, Buffer.from(PNG, "base64"));
  const went: { words: string; images?: unknown[] }[] = [];
  const agent = new AgentActions({ store: { snapshot: async () => ({ version: 1, workspaces: [] }) }, prActions: {}, engine: {}, inbox: { list: async () => ({ enabled: true, rows: [] }), noteAction: async () => undefined },
    rpc: { validate: async (_m: string, input: unknown) => replyItemRpc.input.parse(input), call: async (_m: string, input: { words: string }) => { went.push(input); return { agentId: "a", agentTitle: null, at: t0 }; } } } as never);
  const args = { alert: "acme-sync/mail", images: [path] };
  const { planId } = await agent.run("other", "reply_item" as never, args) as { planId: string };
  await agent.run("other", "reply_item" as never, { ...args, confirm: true, planId });
  assert.deepEqual(went.map(i => [i.words, i.images?.length]), [["The message is the attached image.", 1]]);
  await assert.rejects(agent.run("other", "reply_item" as never, { alert: "acme-sync/mail" }), /reply_item/);
});

test("a key moved to the field while a Write runs stays there", async () => {
  const { putInField } = await import("../client/field-handoff");
  let land!: () => void;
  sentWith(() => new Promise(res => { land = () => res({ ok: true, text: "Written", url: null }); }));
  const r = await rowOf({ ...ROWS.alert, key: "alert:follow-up/secret:r4abcdef", alertKey: "secret:r4abcdef" } as never);
  const own = () => r.root.findAll((n: TestNode) => typeof n.props?.onChangeText === "function" && n.props.accessibilityLabel === "ACME_TOKEN")[0]!;
  await act(async () => { own().props.onChangeText("the first value"); });
  await press(r, /^Submit: /);
  await act(async () => { assert.ok(putInField("follow-up/secret:r4abcdef", KEY)); });
  await act(async () => { land(); });
  assert.equal(own().props.value, KEY);
  await act(async () => { r.unmount(); });
});

// The rest of that review: who a Reply reaches, and the mark it leaves.
const REPLIED = /You replied · /;
const marked = (w: Workspace, key: string, title: string) => ({ ...w, replies: withReply(w.replies, key, title, t0) });

test("a reviewers group keeps its mark after a reload, wherever the rows are grouped", async () => {
  const { groupedNeeds } = await import("../shared/attention");
  const members = [1, 2].map(n => ({ kind: "reviewers", key: `reviewers:example/app#${n}`, prKey: `example/app#${n}`, number: n, suggested: ["alice"], title: `#${n} has no reviewers`, detail: "" })) as unknown as NeedItem[];
  const [group] = groupedNeeds(workspace({ prs: [] }), members);
  assert.equal(group!.kind, "group");
  const w = marked(workspace({ prs: [] }), group!.key, group!.title);
  assert.equal(groupedNeeds(w, members)[0]!.replied, t0);
  assert.equal(groupedNeeds(w, [...members, { ...members[0]!, key: "reviewers:example/app#3", prKey: "example/app#3", number: 3 } as NeedItem])[0]!.replied, undefined, "a group of other PRs is a new ask");
  // Every surface groups through it: the store's list and the two that hold a clicked row.
  const { readFileSync } = await import("node:fs");
  for (const f of ["../client/needs-you.tsx", "../shared/attention.ts"]) {
    const src = readFileSync(new URL(f, import.meta.url), "utf8").replace(/^export const groupedNeeds.*$/m, "");
    assert.doesNotMatch(src, /[^\w]groupNeeds\(/, `${f} groups through groupedNeeds`);
  }
});

test("a card's saved mark is drawn after a reload: in a chat, and beside the reply box of a large card", async () => {
  answers();
  const { ReplyMark } = await import("../client/item-reply");
  const { chatCardReply } = await import("../client/moments");
  const w = marked(workspace({ prs: [] }), "card:ready", "Ready to merge");
  assert.deepEqual(chatCardReply({ id: "ready", title: "Ready to merge", workspaceId: w.id }, w), { target: { workspaceId: w.id, card: "ready" }, title: "Ready to merge", repliedAt: t0 });
  assert.equal(chatCardReply({ id: "ready", title: "Ready to merge", workspaceId: null }, null).repliedAt, null);
  const r = await draw(createElement(ReplyMark, { reply: chatCardReply({ id: "ready", title: "Ready to merge", workspaceId: w.id }, w), theme, compact: false }));
  assert.match(said(r), REPLIED);
  assert.equal(pressable(r, /./).length, 0, "the box beside it is the form");
  await act(async () => { r.unmount(); });
  const none = await draw(createElement(ReplyMark, { reply: { target: { workspaceId: w.id, card: "other" }, title: "Other" }, theme, compact: false }));
  assert.equal(none.toJSON(), null, "nobody replied: nothing drawn");
  await act(async () => { none.unmount(); });
  // The boxes that send about an item each draw it.
  const { readFileSync } = await import("node:fs");
  for (const f of ["../client/shown-cards.tsx", "../client/view-r.tsx"]) assert.match(readFileSync(new URL(f, import.meta.url), "utf8"), /<ReplyMark /, f);
});

test("image support is asked about the item, so the worker checks the agent that gets the words", async () => {
  for (const from of [ROWS.stuck, ROWS.answer, ROWS.alert, ROWS.hold]) {
    sentWith();
    const key = `${from.key}:images`, item = { ...from, key } as NeedItem;
    const r = await rowOf(item);
    await press(r, /^Reply about /); await paste(r);
    await until(() => host.rpcCalls.some(c => c.name === "follow.image-support"), "the question");
    assert.deepEqual(host.rpcCalls.find(c => c.name === "follow.image-support")!.input, { target: { kind: "reply", about: { workspaceId: workspace({ prs: [] }).id, key } } });
    await press(r, /^Close the reply without sending$/);
    await act(async () => { r.unmount(); });
  }
  const { imageSupportRpc } = await import("../shared/contracts");
  imageSupportRpc.input.parse({ target: { kind: "reply", about: { workspaceId: "w", card: "plan" } } });
  imageSupportRpc.input.parse({ target: { kind: "agent", agentId: "a" } });
  const { ReplyBox } = await import("../client/reply-box");
  const box = await draw(createElement(ReplyBox, { theme, compact: false, agentName: "the agent", target: { kind: "agent", agentId: "gone" }, about: { workspaceId: "w1", card: "plan" }, onSend: async () => {} }));
  assert.deepEqual(imagesOf(box) && (box.root.findAll((n: TestNode) => typeof n.props?.model?.add === "function")[0]!.props.model as { target: unknown }).target, { kind: "reply", about: { workspaceId: "w1", card: "plan" } });
  await act(async () => { box.unmount(); });
});

test("the reader of an item is the agent a send would reach", async () => {
  const { replyReader } = await import("../server/item-reply");
  const w = workspace({ prs: [], outsideRun: { agentId: "runner" } } as never);
  const plan = { title: "Retry plan", by: "maker" };
  const read = (x: ReplyWorld, t: ReplyTarget, look: ItemReplyDeps["look"]) => replyReader({ world: async () => x, look }, t);
  const nobody = world({ w, alive: () => false, card: () => plan });
  assert.equal(await read(nobody, { workspaceId: w.id, key: "stuck:t1" }, async () => true), "runner");
  assert.equal(await read(nobody, { workspaceId: w.id, card: "plan" }, async () => true), "maker");
  assert.equal(await read(nobody, { workspaceId: w.id, card: "plan" }, async () => false), "main-agent", "its maker is gone");
  assert.equal(await read(nobody, { workspaceId: w.id, key: "left" }, async () => true), null);
});

test("a Progress question's asker gets a reply about its answer", () => {
  const run = { plugin: "Progress", title: "Run", now: null, done: 0, total: 0, stuck: [], outputs: [], finished: null, agentId: "runner", startedAt: t0, updatedAt: t0,
    asks: [{ id: "Q7", title: "Cap", question: "Cap at five?", options: [], recommend: null, big: null, background: null, askedAt: t0, mode: "answer", answeredThere: false, askedBy: "helper" }] };
  const w = workspace({ prs: [], questions: [], outsideRun: run } as never);
  const q = allQuestions(w)[0]!;
  assert.equal(q.askedBy, "helper", "the fixture's asker");
  const item = { kind: "answer", key: `answer:${q.id}`, questionId: q.id, title: "Your answer: Failed", detail: "" } as NeedItem;
  assert.equal(to({ workspaceId: w.id, key: item.key }, world({ w, items: () => [item] })), "helper");
});

test("a retry of a reply that was taken marks what it was about, never what took its place", async () => {
  const w = workspace({ prs: [] });
  const item = { ...ROWS.hold, title: "Paused for the release" } as NeedItem;
  let items: NeedItem[] = [item];
  const taken = new Map<string, { agentId: string; workspaceId: string | null; title: string }>();
  let lost = true; const sent: string[] = []; const home: string[] = [];
  const x = () => world({ w, items: () => items, home: [homeAlert({ title: items[0]!.title })] });
  const d: ItemReplyDeps = { world: async () => x(), look: async () => false, taken: async id => taken.get(id) ?? null,
    send: async (to, text, id) => { if (!taken.has(id)) { sent.push(text); taken.set(id, { agentId: to.agentId, workspaceId: to.workspaceId, title: to.title }); } if (lost) throw new Error("disk full"); return true; },
    mutate: async (_id, work) => { work(w); }, markHome: async (_id, title) => { home.push(title); }, now: () => clock };
  for (const target of [{ workspaceId: w.id, key: "hold" }, { alert: "acme-sync/mail" }] as ReplyTarget[]) {
    lost = true; items = [item]; const id = `id-${"key" in target}`;
    await assert.rejects(sendReply(d, { target, words: "Wait", replyId: id }, DEVELOPER), /disk full/);
    lost = false; items = [{ ...item, title: "Paused for something else" } as NeedItem];
    const got = await sendReply(d, { target, words: "Wait", replyId: id }, DEVELOPER);
    assert.equal(got.agentId, "key" in target ? "main-agent" : "assistant-agent");
  }
  assert.equal(repliedAt(w.replies, "hold", "Paused for the release"), t0);
  assert.equal(repliedAt(w.replies, "hold", "Paused for something else"), null);
  assert.deepEqual(home, ["Paused for the release"]);
  assert.equal(sent.length, 2, "each went once");
  // The item left meanwhile: the reply was taken, so its retry says so instead of "nothing was sent".
  items = [];
  assert.equal((await sendReply(d, { target: { workspaceId: w.id, key: "hold" }, words: "Wait", replyId: "id-true" }, DEVELOPER)).agentId, "main-agent");
  // Taken so long ago that nobody remembers what it was about: nothing is marked.
  const forgot = { ...d, taken: async () => null, send: async () => false };
  items = [ROWS.finish]; await sendReply(forgot, { target: { workspaceId: w.id, key: "finish" }, words: "Wait", replyId: "old" }, DEVELOPER);
  assert.equal(repliedAt(w.replies, "finish", ROWS.finish.title), null);
});

test("an agent whose confirm failed confirms the same plan again, with the same reply id", async () => {
  const { AgentActions } = await import("../server/agent-actions");
  const ids: string[] = []; let fail = true;
  const agent = new AgentActions({ store: { snapshot: async () => ({ version: 1, workspaces: [] }) }, prActions: {}, engine: {}, inbox: { list: async () => ({ enabled: true, rows: [] }), noteAction: async () => undefined },
    rpc: { validate: async (_m: string, input: unknown) => input, call: async (_m: string, input: { replyId: string }) => { ids.push(input.replyId); if (fail) throw new Error("disk full"); return { agentId: "a", agentTitle: null, at: t0 }; } } } as never);
  const run = (a: Record<string, unknown>, tool = "reply_item") => agent.run("other", tool as never, a);
  const plan = async (a: Record<string, unknown>, tool?: string) => (await run(a, tool) as { planId: string }).planId;
  const args = { alert: "acme-sync/mail", words: "Why?" };
  const planId = await plan(args);
  await assert.rejects(run({ ...args, confirm: true, planId }), (e: Error) => /disk full/.test(e.message) && e.message.includes(planId));
  fail = false;
  await run({ ...args, confirm: true, planId });
  assert.equal(ids.length, 2); assert.equal(ids[0], ids[1]);
  await assert.rejects(run({ ...args, confirm: true, planId }), /already used/, "a confirm that went is used up");
  // Every other planned tool still takes a new dry run: running it twice may do it twice.
  fail = true; const other = { alert: "acme-sync/mail" }; const id = await plan(other, "dismiss_item");
  await assert.rejects(run({ ...other, confirm: true, planId: id }, "dismiss_item"), /disk full/);
  await assert.rejects(run({ ...other, confirm: true, planId: id }, "dismiss_item"), /already used/);
});

test("an agent Paseo says is gone stops being offered; one it can't answer for doesn't", async () => {
  const { DaemonDirectory } = await import("../server/directory");
  let answer: () => Promise<unknown> = async () => null;
  const page = async () => ({ entries: [], pageInfo: { hasMore: false, nextCursor: null } });
  const client = { fetchAgents: page, fetchWorkspaces: page, listProjects: async () => ({ projects: [] }), fetchAgent: () => answer() };
  const directory = new DaemonDirectory((async (work: (c: unknown) => unknown) => work(client)) as never, () => clock);
  await directory.read();
  assert.equal(directory.isGone("helper"), false, "never asked");
  directory.lookup(["helper"]);
  await until(() => directory.isGone("helper"), "Paseo's answer");
  answer = async () => { throw new Error("no daemon"); };
  await directory.live(client as never, "other").catch(() => undefined);
  assert.equal(directory.isGone("other"), false, "not knowing is not gone");
  answer = async () => ({ agent: { id: "helper", status: "idle", workspaceId: "w1", labels: {} } });
  await directory.live(client as never, "helper");
  assert.equal(directory.isGone("helper"), false, "seen again");
});

test("words typed in the press's own millisecond stay, and the same words sent are cleared", async () => {
  const { setDraft, getDraft } = await import("../client/question-draft");
  let land!: () => void;
  sentWith(() => new Promise(res => { land = () => res({ agentId: "a", agentTitle: null, at: t0 }); }));
  const item = held({ key: "hold:same-ms" }), key = replyDraftKey({ workspaceId: workspace({ prs: [] }).id, key: "hold:same-ms" });
  const r = await rowOf(item);
  await press(r, /^Reply about /); await type(r, "First"); await press(r, /^Send reply$/);
  // Stamped no later than the press, as a change in its own millisecond is: the words decide, not the clock.
  await act(async () => { setDraft(key, { words: "First, and more" }, 1); });
  await act(async () => { land(); });
  assert.equal(getDraft(key)?.words, "First, and more");
  await press(r, /^Send reply$/); await act(async () => { land(); });
  assert.equal(getDraft(key), undefined, "sent as they are: gone");
  await act(async () => { r.unmount(); });
});

test("two images whose short print collides are still two images", async () => {
  const { wordsPrint } = await import("../shared/question-draft");
  // Same length and the same 32-bit print: found by search, so the pair is checked here rather than trusted.
  const seen = new Map<string, string>(); let pair: [string, string] | null = null;
  for (let i = 0; !pair && i < 400_000; i++) { const s = i.toString(36).padStart(8, "A"); const p = wordsPrint(s); const was = seen.get(p); if (was) pair = [was, s]; else seen.set(p, s); }
  assert.ok(pair, "a colliding pair");
  const { useSendItemReply } = await import("../client/item-reply");
  sentWith(() => { throw new Error("Lost the connection"); });
  let send!: ReturnType<typeof useSendItemReply>;
  const r = await draw(createElement(function Probe() { send = useSendItemReply(); return null; }, {}));
  for (const data of [pair[0], pair[0], pair[1]]) await assert.rejects(send({ target: { workspaceId: "w", key: "print" }, title: "T" }, "Same", [{ data, mimeType: "image/png" }]));
  const ids = sentReplies().map(i => i.replyId);
  assert.equal(ids[0], ids[1]); assert.notEqual(ids[1], ids[2]);
  await act(async () => { r.unmount(); });
});

test("a reply finds its row by the issue's name in any case, as Remove does", () => {
  const need = (key: string, ref: string) => ({ key, ref, title: `${ref} title`, url: null, due: null, raisedTo: 1, at: t0, reasons: [] });
  const x = world({ issues: [need("EX-7", "acme/EX-7"), need("EX-7", "globex/EX-7"), need("EX-9", "acme/EX-9"), need("ACME/APP#42", "/ACME/APP#42")] as never });
  const found = (issue: string) => { const r = replyRecipient({ issue }, x); return "refusal" in r ? null : r.title; };
  assert.deepEqual(["GLOBEX/ex-7", "ex-9", "acme/app#42", "ex-7"].map(found), ["globex/EX-7 title", "acme/EX-9 title", "/ACME/APP#42 title", null], "a key two rows have still names neither");
});
