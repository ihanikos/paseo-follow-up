import { testStore, rm, tempDir, fileTempDir } from "./support/store-temp-dir";
import test from "node:test";
import { attachSent, quiesce } from "./support/queue";
/** The messages that reached agents through the inbox's queue, as { text, messageId }. */
const sentOf = async (inbox: Inbox, dir: string) => { const sent = await attachSent(inbox, dir); return { get length() { return sent.length; }, map: <T>(f: (m: { text: string; messageId: string }) => T) => sent.map((text, i) => f({ text, messageId: sent.ids[i]! })), at: (i: number) => ({ text: sent[i]!, messageId: sent.ids[i]! }) }; };
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { briefQuestionsEvent, briefStep, collapsedLine, nothingNeededLine, extrasFit, isTight, FALLBACK_ASK, pickBrief, prState, validateNeedsYou, type Brief, type BriefContent, type NeedsYouCall, type NeedsYouRecord, type PrState } from "../shared/brief";
import type { Question } from "../shared/questions";
import { classify, type Sources } from "../server/inbox-classifier";
import { briefShare, finishIsQuiet, Inbox, type AgentInfo, type Directory, type GuardPause } from "../server/inbox";
import { pr, snapshot, workspace } from "./fixtures";
import { shipped } from "./support/shipped";
import { needsYouInstruction as NEEDS_YOU_INSTRUCTION, nudgeReason as NEEDS_YOU_NUDGE } from "../shared/agent-text.mjs";
import { tools as mcpTools } from "../server/mcp.mjs";
import { stopSaid } from "./support/stop-said";
import { hookEnv } from "./support/hook-env";
const toolDescription = (name: string) => mcpTools.find(t => t[0] === name)![1];

const T0 = "2026-11-08T10:00:00.000Z";
const at = (min: number) => new Date(Date.parse(T0) + min * 60_000).toISOString();
const decision: NeedsYouCall = { ask: "Pick how the export API is rate-limited", kind: "decision", context: "Tenant 7 made 81% of export calls.",
  decisions: [{ question: "Per-tenant buckets or one global bucket?", options: [{ label: "Per-tenant buckets", consequence: "60 req/min each" }, { label: "One global bucket" }, { label: "Per-tenant, behind a flag" }], recommend: 0 }] };
const prFacts: PrState = { key: "acme/app#813", number: 813, url: "https://example.invalid/pr/813", title: "CSV export", facts: [{ icon: "CircleCheck", label: "Required checks pass", tone: "ok" }, { icon: "UserCheck", label: "Approved · no conflicts", tone: "ok" }], mergeable: true, event: null };

// ---------- §5.2 precedence, one test per row ----------

test("§5.2 row 1: a permission takes the headline over a pause, an error and the agent's statement, which stays below", () => {
  const b = pickBrief({ permission: { title: "run the parcel-merge migration on staging", subagent: null }, paused: { note: null, resetsAt: null }, error: { message: "boom" }, agent: decision });
  assert.equal(b.source, "permission"); assert.equal(b.kind, "permission"); assert.equal(b.slim, true);
  assert.equal(b.ask, "Accept or deny: run the parcel-merge migration on staging");
  assert.deepEqual(b.moves, [], "Paseo's own prompt is the control (F9)");
  assert.equal(b.also?.ask, decision.ask);
  const sub = pickBrief({ permission: { title: "edit config.ts", subagent: { id: "sub1", title: "Reviewer" } } });
  assert.equal(sub.ask, "Subagent Reviewer asks: edit config.ts");
  assert.deepEqual(sub.moves.map(m => [m.kind, m.agentId]), [["open_subagent", "sub1"]]);
});
test("§5.2 row 1: a pause outranks an error, and an error outranks the agent's statement", () => {
  const paused = pickBrief({ paused: { note: "Stopped on step 4 of 6", resetsAt: "14:00" }, error: { message: "boom" }, agent: decision });
  assert.equal(paused.source, "paused"); assert.equal(paused.context, "Stopped on step 4 of 6"); assert.equal(paused.also?.ask, decision.ask);
  const error = pickBrief({ error: { message: "API error 529 · overloaded_error" }, agent: decision });
  assert.equal(error.source, "error"); assert.equal(error.mono, "API error 529 · overloaded_error");
  assert.deepEqual(error.moves.map(m => m.kind), ["retry", "copy_error"]);
  assert.equal(error.also?.ask, decision.ask);
});
test("§5.2 row 2: otherwise the agent's needs_you is the brief, with lettered options and its recommendation", () => {
  const b = pickBrief({ agent: decision });
  assert.equal(b.source, "agent"); assert.equal(b.kind, "decision"); assert.equal(b.slim, false); assert.equal(b.also, null);
  assert.deepEqual(b.decisions[0].options.map(o => o.letter), ["A", "B", "C"]);
  assert.equal(b.decisions[0].recommend, "A");
  assert.equal(b.sourceLine, null, "the card already says the agent asks it (a-source-line-says-something)");
});
test("§5.2 row 3: PR facts merge into the winning brief; a merge-ready review gets Squash & merge; alone, a PR event headlines", () => {
  const review = pickBrief({ agent: { ask: "Review and merge #813", kind: "review" }, pr: prFacts });
  assert.equal(review.source, "agent"); assert.equal(review.facts.length, 2);
  assert.deepEqual(review.moves.map(m => m.label), ["Squash & merge #813", "Open PR"]);
  assert.deepEqual(pickBrief({ agent: { ask: "Review #813", kind: "review" }, pr: { ...prFacts, mergeable: false } }).moves.map(m => m.kind), ["open_pr"], "no merge move when it can't merge");
  const error = pickBrief({ error: { message: "x" }, pr: prFacts });
  assert.deepEqual(error.facts, [], "a failed turn is about the turn: no CI state beside an API error");
  assert.equal(error.sourceLine, null);
  const followup = pickBrief({ pr: { ...prFacts, event: "Checks failed on #812 lint, unit-api" } });
  assert.equal(followup.source, "followup"); assert.equal(followup.ask, "Checks failed on #812 lint, unit-api");
  assert.equal(pickBrief({ pr: prFacts }).source, "none", "PR facts without an event never invent an ask");
  // Q: a merge-ready PR is still a "Needs you" brief, kind review.
  assert.equal(review.kind, "review");
});
// Tom (2026-11-10): an Action brief about something else showed the workspace's PR checks and review state.
// Root cause: pickBrief merged the agent's lead PR facts into every brief. Facts now come only from the PR a brief
// references: a review brief's PR, or a PR it links (with that PR's own facts). `brief-pr-facts-referenced`.
const other: PrState = { key: "acme/app#900", number: 900, url: "https://example.invalid/pr/900", title: "Retry budget", facts: [{ icon: "CircleX", label: "Checks failed · lint", tone: "bad" }], mergeable: false, event: null };
test("a brief shows PR facts only for a PR it references, never the lead PR by default", () => {
  const action = pickBrief({ agent: { ask: "Rotate the staging API key", kind: "action" }, pr: prFacts, prs: [prFacts, other] });
  assert.deepEqual(action.facts, [], "an Action brief about a key rotation shows no PR state");
  assert.equal(action.factsPr, null);
  assert.equal(action.sourceLine, null, "no source line");
  const decided = pickBrief({ agent: { ...decision, links: [{ label: "Retry budget", pr: other.key }] }, pr: prFacts, prs: [prFacts, other] });
  assert.deepEqual(decided.facts.map(f => f.label), ["Checks failed · lint"], "a linked PR shows its own facts, not the lead's");
  assert.equal(decided.factsPr, other.key);
  assert.equal(decided.sourceLine, null);
  const review = pickBrief({ agent: { ask: "Review #900", kind: "review", links: [{ label: "#900", pr: other.key }] }, pr: prFacts, prs: [prFacts, other] });
  assert.equal(review.factsPr, other.key); assert.deepEqual(review.moves.map(m => m.prKey), [other.key], "the review's moves act on the PR it's about");
  const gone = pickBrief({ agent: { ask: "Review #901", kind: "review", links: [{ label: "#901", pr: "acme/app#901" }] }, pr: prFacts, prs: [prFacts] });
  assert.deepEqual(gone.facts, [], "a linked PR Follow-up can't read shows nothing, not the lead PR's state");
  const lead = pickBrief({ agent: { ask: "Review and merge #813", kind: "review" }, pr: prFacts, prs: [prFacts, other] });
  assert.equal(lead.factsPr, prFacts.key, "a review that links nothing is about the agent's own PR");
});
// Tom (2026-11-10): an Action brief ("Rotate the staging API key") had no button; telling the agent it was done
// meant typing it. Done is the Action card's one move: it sends "Done: <ask>" as the developer and collapses the card.
test("Done: an Action brief's one move; reviews, decisions, errors and finishes don't get it", () => {
  assert.deepEqual(pickBrief({ agent: { ask: "Rotate the staging API key", kind: "action" } }).moves.map(m => [m.kind, m.label]), [["done", "Done"]]);
  assert.equal(pickBrief({ agent: { ask: "Review #813", kind: "review" }, pr: prFacts }).moves.some(m => m.kind === "done"), false);
  assert.equal(pickBrief({ agent: decision }).moves.some(m => m.kind === "done"), false);
  assert.equal(pickBrief({ agent: { ask: "Nothing needed.", kind: "done" } }).moves.length, 0);
  assert.equal(pickBrief({ error: { message: "x" }, agent: { ask: "Rotate the key", kind: "action" } }).moves.some(m => m.kind === "done"), false, "a failed turn isn't done");
});
test("§6 done: the open card collapses to Done · <ask>, once", () => {
  const b = open("brief:t1", pickBrief({ agent: { ask: "Rotate the staging API key", kind: "action" } }));
  const r = briefStep(b, { type: "done" }, at(2));
  assert.equal(r.brief!.state, "answered"); assert.equal(collapsedLine(r.brief!), "Done · Rotate the staging API key");
  assert.equal(briefStep(r.brief, { type: "done" }, at(3)).appends.length, 0);
});

test("invariant brief-pr-facts-referenced: no brief shows PR facts for a PR it doesn't reference", async () => {
  const { briefFactsViolations } = await import("../shared/status-invariants");
  const linkSets = [[], [{ label: "#900", pr: other.key }], [{ label: "#901", pr: "acme/app#901" }], [{ label: "docs", url: "https://example.invalid" }]];
  let checked = 0;
  for (const kind of ["action", "decision", "review", "done", "unknown"] as const) for (const links of linkSets) for (const blocking of [{}, { error: { message: "boom" } }, { paused: { note: null, resetsAt: "14:00" } }]) {
    const b = pickBrief({ ...blocking, agent: { ask: "Do the thing", kind: kind === "unknown" ? "action" : kind, links, ...(kind === "decision" ? { decisions: decision.decisions } : {}) }, pr: { ...prFacts, event: kind === "unknown" ? "Checks failed on #813" : null }, prs: [prFacts, other] });
    assert.deepEqual(briefFactsViolations({ ...b, id: "brief:t" }), [], `${kind} ${JSON.stringify(links)} ${Object.keys(blocking)}`); checked++;
  }
  assert.ok(checked >= 60);
  assert.deepEqual(briefFactsViolations({ id: "brief:x", kind: "action", source: "agent", facts: prFacts.facts, factsPr: prFacts.key, links: [] }), [{ id: "brief-pr-facts-referenced", detail: "brief:x shows acme/app#813's state but doesn't reference it" }]);
  assert.deepEqual(briefFactsViolations({ id: "brief:y", kind: "action", source: "agent", facts: prFacts.facts, factsPr: null, links: [] }), [{ id: "brief-pr-facts-referenced", detail: "brief:y shows PR state without naming the PR" }]);
});

test("§5.2 rows 4–5: with no extraction (out of scope) and nothing stated, the honest fallback, slim and quote-free", () => {
  const b = pickBrief({ extracted: null });
  assert.equal(b.source, "none"); assert.equal(b.kind, "unknown"); assert.equal(b.slim, true);
  assert.equal(b.ask, FALLBACK_ASK); assert.deepEqual(b.decisions, []); assert.deepEqual(b.moves, []);
  assert.equal(b.sourceLine, null, "the ask already points at the last message");
});
test("F7: a finish the agent states as done has no moves: nothing to sign off, one muted line", () => {
  const b = pickBrief({ agent: { ask: "Nothing needed. Daily plugin updates are scheduled for 09:30.", kind: "done" }, pr: prFacts });
  assert.deepEqual(b.moves, []); assert.deepEqual(b.facts, []);
  assert.equal(nothingNeededLine(b.ask), "Nothing needed · Daily plugin updates are scheduled for 09:30.");
  assert.equal(nothingNeededLine("Nothing needed."), "Nothing needed");
});

// ---------- §6 lifecycle, one test per row (pure steps) ----------

const content = (c: Partial<BriefContent> = {}) => ({ ...pickBrief({ agent: decision }), ...c });
const open = (id = "brief:t1", c?: Partial<BriefContent>) => briefStep(null, { type: "create", id, turnId: "t1", content: content(c), flagged: true, seq: 1 }, at(0)).brief!;
test("§6 create: a new brief is open and appended; one still open is collapsed first", () => {
  const first = briefStep(null, { type: "create", id: "brief:t1", turnId: "t1", content: content(), flagged: true, seq: 1 }, at(0));
  assert.equal(first.brief!.state, "open"); assert.deepEqual(first.appends.map(b => b.id), ["brief:t1"]);
  const second = briefStep(first.brief, { type: "create", id: "brief:t2", turnId: "t2", content: content(), flagged: true, seq: 2 }, at(5));
  assert.deepEqual(second.appends.map(b => [b.id, b.state]), [["brief:t1", "superseded"], ["brief:t2", "open"]]);
  const unflagged = briefStep(null, { type: "create", id: "brief:t3", turnId: "t3", content: content(), flagged: false, seq: 1 }, at(0)).brief!;
  assert.equal(unflagged.flagged, false);
  const linked = briefStep(null, { type: "create", id: "brief:t4", turnId: "t4", content: content(), flagged: true, seq: 1, questionIds: ["Q7"] }, at(0)).brief!;
  assert.equal(linked.decisions[0].id, "Q7", "decisions stored as questions carry the question id");
});
test("§6 option clicked: answered, the choice recorded, the row replaced in place", () => {
  const b = open();
  const r = briefStep(b, { type: "option", decisionId: "D1", choice: "B" }, at(3));
  assert.equal(r.brief!.state, "answered"); assert.equal(r.brief!.outcome, "You picked B · One global bucket");
  assert.equal(r.brief!.decisions[0].chosen, "B"); assert.equal(r.appends[0].id, b.id);
  assert.equal(briefStep(b, { type: "option", decisionId: "D1", choice: "Z" }, at(3)).brief, b, "an unknown option changes nothing");
});
test("§6 the developer's message from anywhere leaves the card open, a bare letter or a label too (invariant 280)", () => {
  const b = open();
  assert.equal(briefStep(b, { type: "message", text: "c" }, at(1)).brief, b);
  assert.equal(briefStep(b, { type: "message", text: "One global bucket." }, at(1)).brief, b);
  assert.equal(briefStep(b, { type: "message", text: "Let's talk about this first" }, at(1)).brief, b);
});
test("§6 Read (sign off) collapses to 'Read'; undo reopens it", () => {
  const signed = briefStep(open(), { type: "sign_off" }, at(1)).brief!;
  assert.equal(signed.state, "signed"); assert.equal(signed.outcome, "Read");
  const back = briefStep(signed, { type: "undo" }, at(2)).brief!;
  assert.equal(back.state, "open"); assert.equal(back.outcome, null);
  assert.equal(briefStep(open(), { type: "undo" }, at(2)).appends.length, 0, "undo only reopens a signed-off brief");
});
test("§6 a turn the developer didn't start leaves the open brief open; only a newer brief supersedes it", () => {
  const b = open();
  const r = briefStep(b, { type: "turn_start" }, at(1));
  assert.equal(r.brief!.state, "open"); assert.equal(r.appends.length, 0);
  const next = briefStep(b, { type: "create", id: "brief:t2", turnId: "t2", content: pickBrief({ agent: { ask: "Newer ask", kind: "action" } }), flagged: true, seq: 2 }, at(2));
  assert.equal(next.appends[0].state, "superseded"); assert.equal(next.appends[0].outcome, "The agent kept going");
});
test("§6 permission answered retires the slim permission brief, and no other", () => {
  const perm = open("brief:t1:permission:p1", pickBrief({ permission: { title: "x", subagent: null } }));
  assert.equal(briefStep(perm, { type: "permission_resolved" }, at(1)).brief!.state, "superseded");
  assert.equal(briefStep(open(), { type: "permission_resolved" }, at(1)).appends.length, 0);
});
test("§6 CI red or review threads on an idle agent refresh the open brief's facts in place", () => {
  const b = open("brief:t1", { factsPr: prFacts.key, facts: prFacts.facts });
  const r = briefStep(b, { type: "facts", prKey: prFacts.key, facts: [{ icon: "CircleX", label: "Checks failed · lint", tone: "bad" }] }, at(4));
  assert.equal(r.brief!.id, b.id); assert.equal(r.brief!.at, b.at, "the age doesn't reset"); assert.equal(r.brief!.facts[0].label, "Checks failed · lint");
});
test("§6 a PR's new state never lands on a brief about something else", () => {
  const red = [{ icon: "CircleX", label: "Checks failed · lint", tone: "bad" as const }];
  assert.equal(briefStep(open(), { type: "facts", prKey: prFacts.key, facts: red }, at(4)).appends.length, 0, "a brief with no PR stays without one");
  assert.equal(briefStep(open("brief:t1", { factsPr: other.key, facts: other.facts }), { type: "facts", prKey: prFacts.key, facts: red }, at(4)).appends.length, 0, "another PR's state doesn't replace this one's");
});

// ---------- needs_you validation (§7.1) ----------

test("needs_you validation mirrors ask_question: lengths, 2–5 options, a recommendation, kinds, links and PRs", () => {
  const resolvePr = (ref: string) => { if (ref === "813") return "acme/app#813"; throw new Error(`No registered PR matches ${ref}.`); };
  assert.deepEqual(validateNeedsYou({ ask: "  Merge #813  ", kind: "review", links: [{ label: "PR", pr: "813" }] }, resolvePr), { ask: "Merge #813", kind: "review", links: [{ label: "PR", pr: "acme/app#813" }] });
  const bad: [Partial<NeedsYouCall>, RegExp][] = [
    [{ ask: "" }, /ask is required/], [{ ask: "x".repeat(121) }, /120/], [{ kind: "maybe" as never }, /kind must be/],
    [{ kind: "action", decisions: decision.decisions }, /only for kind/],
    [{ decisions: [{ question: "q", options: [{ label: "only" }], recommend: 0 }] }, /2–5 options/],
    [{ decisions: [{ question: "q", options: [{ label: "a" }, { label: "b" }] }] }, /Recommend one option/],
    [{ decisions: [{ question: "q", options: [{ label: "a" }, { label: "b" }], recommend: 2 }] }, /index from 0 to 1/],
    [{ decisions: Array(4).fill({ question: "q" }) }, /at most 3/],
    [{ decisions: [{ question: "q", options: [{ label: "x".repeat(61) }, { label: "b" }], recommend: 0 }] }, /1–60/],
    [{ context: "x".repeat(401) }, /400/],
    [{ links: [{ label: "both", url: "https://a.example", path: "a.ts" }] }, /exactly one/],
    [{ links: [{ label: "ftp", url: "ftp://a.example" }] }, /http/],
    [{ links: [{ label: "PR", pr: "999" }] }, /No registered PR/],
  ];
  for (const [patch, error] of bad) assert.throws(() => validateNeedsYou({ ...decision, ...patch } as NeedsYouCall, resolvePr), error);
  assert.doesNotThrow(() => validateNeedsYou({ ask: "Name the new table", kind: "decision", decisions: [{ question: "What should the table be called?" }] }, resolvePr), "a free-text decision has no options");
});

// ---------- the Inbox service: briefs at the real hook points ----------

const agent = (patch: Partial<AgentInfo> & { id: string }): AgentInfo => ({ workspaceId: "w1", parentAgentId: null, title: "Main", status: "idle", archivedAt: null, updatedAt: T0, lastUserMessageAt: null, requiresAttention: false, attentionReason: null, ...patch });
async function service(agents: AgentInfo[], o: { tails?: Record<string, unknown[]>; calls?: Record<string, NeedsYouRecord>; pr?: PrState | null; prs?: PrState[]; pauses?: GuardPause[]; now?: () => number; ledger?: Sources["ledger"]; callDelay?: number; settleMs?: number } = {}) {
  const dir = fileTempDir("brief-");
  const appended: { agentId: string; brief: Brief }[] = [];
  const directory: Directory = {
    async agents() { return agents; }, async workspaces() { return [{ id: "w1", name: "Synthetic workspace" }]; },
    async agent(id) { return agents.find(a => a.id === id) ?? null; }, async tail(id) { return o.tails?.[id] ?? []; }, async clearAttention() {},
  };
  let now = o.now ?? (() => Date.parse(at(1)));
  const inbox: Inbox = testStore(Inbox, dir, {
    enabled: async () => ({ enable_inbox: true, enable_inbox_pr_closed: true }), directory,
    sources: { ledger: o.ledger ?? (async () => (await inbox.store.snapshot()).ledger), defer: async () => false, session: async () => false, schedule: async () => false },
    guard: async () => o.pauses ?? null, graceMs: 5, permissionSettleMs: o.settleMs ?? 30_000, settleMs: 40, settleStepMs: 5, now: () => now(),
    briefs: { async sink(agentId, brief) { appended.push({ agentId, brief }); }, async call(id) { if (o.callDelay) await new Promise(r => setTimeout(r, o.callDelay)); return o.calls?.[id] ?? null; }, async pr(_id, event) { return o.pr ? { ...o.pr, event: event ?? null } : null; }, async prs() { return o.prs ?? (o.pr ? [o.pr] : []); } },
  });
  await inbox.store.mutate(s => { s.importedAt = T0; s.lastSeen = at(0); s.primedAt = T0; s.notifiedAt = T0; });
  return { inbox, dir, appended, setNow: (f: () => number) => { now = f; }, entry: async (id = "main") => (await inbox.store.snapshot()).entries[id], done: async () => { await quiesce(inbox); await rm(dir, { recursive: true, force: true }); } };
}
const main = { id: "main", workspaceId: "w1", parentAgentId: null };

test("§6 turn completed and flagged: a brief from needs_you, and the inbox detail becomes the ask", async () => {
  const s = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)) - 1000, turnId: "t1", call: decision } } });
  await s.inbox.turnStarted(main, "t1");
  await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
  const e = await s.entry();
  assert.equal(e.brief?.source, "agent"); assert.equal(e.brief?.id, "brief:t1"); assert.equal(e.brief?.flagged, true);
  assert.deepEqual(s.appended.map(a => [a.agentId, a.brief.state]), [["main", "open"]]);
  const rows = (await s.inbox.list()).rows;
  assert.equal(rows[0].brief?.ask, decision.ask);
  assert.deepEqual((await s.inbox.store.snapshot()).briefOrigins.map(o => o.origin), ["tool"]);
  await s.done();
});
test("§6 turn completed without needs_you: the honest fallback, recorded as fallback; a call from an earlier turn is ignored", async () => {
  const s = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(T0) - 3_600_000, turnId: "t0", call: decision } } });
  await s.inbox.turnStarted(main, "t1");
  await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
  assert.equal((await s.entry()).brief?.source, "none");
  assert.deepEqual(briefShare(await s.inbox.store.snapshot(), Date.parse(at(1))), { days: 7, total: 1, tool: 0, structured: 0, extraction: 0, fallback: 1 });
  await s.done();
});
test("§6 plugin reloaded mid-turn: the turn start is lost, but a needs_you made after the previous brief still counts", async () => {
  const s = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)) - 1000, turnId: null, call: decision } } });
  await s.inbox.store.mutate(st => { st.entries.main = { needs: null, snooze: null, signedOffAt: null, lastTomMessageAt: null, seq: 1, undo: null, enable_finish_flags: true, goneAt: null, seenKeys: [], lastEventAt: at(0), brief: { ...open("brief:t0"), at: at(0), state: "answered" }, agentId: "main", muteTurn: false }; });
  await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
  const e = await s.entry();
  assert.equal(e.brief?.source, "agent"); assert.equal(e.brief?.ask, decision.ask);
  await s.done();
});
test("§6 turn completed but not flagged (muted turn): an unflagged brief only if the agent stated one", async () => {
  for (const stated of [true, false]) {
    const s = await service([agent({ id: "main" })], { calls: stated ? { main: { at: Date.parse(at(1)), turnId: "t1", call: decision } } : {} });
    await s.inbox.store.mutate(st => { st.entries.main = { needs: null, snooze: null, signedOffAt: null, lastTomMessageAt: null, seq: 0, undo: null, enable_finish_flags: true, goneAt: null, seenKeys: [], lastEventAt: null, brief: null, agentId: "main", muteTurn: true }; });
    await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
    const e = await s.entry();
    assert.equal(e.needs, null);
    assert.equal(e.brief?.flagged ?? null, stated ? false : null);
    assert.equal((await s.inbox.store.snapshot()).briefOrigins.length, 0, "only flagged turns count toward adoption");
    await s.done();
  }
});
test("§6 turn failed: an error brief, with needs_you kept below it", async () => {
  const s = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)), turnId: "t1", call: decision } } });
  await s.inbox.turnEnded(main, { kind: "failed", error: { message: "API error 529 · overloaded_error" } }, "t1");
  const b = (await s.entry()).brief!;
  assert.equal(b.source, "error"); assert.equal(b.ask, "The turn failed: API error 529 · overloaded_error"); assert.equal(b.also?.ask, decision.ask);
  await s.done();
});
test("§6 paused at attention: a paused brief from Session Guard; a waiting pause makes none", async () => {
  const pause = (phase: string): GuardPause => ({ id: "g1", agentId: "main", phase, turnId: "t1", note: "Stopped on step 4 of 6", anchorResetsAt: "not a date" });
  for (const [phase, expected] of [["attention", "paused"], ["waiting", null]] as const) {
    const s = await service([agent({ id: "main" })], { pauses: [pause(phase)] });
    await s.inbox.turnEnded(main, { kind: "canceled", reason: "guard" }, "t1");
    const b = (await s.entry())?.brief ?? null;
    assert.equal(b?.source ?? null, expected);
    if (b) assert.deepEqual(b.facts, [], "an unreadable reset time shows no fact rather than a wrong one");
    await s.done();
  }
});
test("§6 permission pending: a slim brief after the grace; answered → superseded; a subagent's lands on the root", async () => {
  const s = await service([agent({ id: "main" }), agent({ id: "sub", parentAgentId: "main", title: "Reviewer" })]);
  await s.inbox.permissionRequested(main, { id: "p1", title: "Run migration 0042 on staging?" });
  let b = (await s.entry()).brief!;
  assert.equal(b.source, "permission"); assert.equal(b.slim, true);
  assert.deepEqual(s.inbox.pendingPermissions(), ["main"]);
  await s.inbox.permissionResolved(main, "p1");
  b = (await s.entry()).brief!;
  assert.equal(b.state, "superseded"); assert.deepEqual(s.inbox.pendingPermissions(), []);
  await s.inbox.permissionRequested({ id: "sub", workspaceId: "w1", parentAgentId: "main" }, { id: "p2", title: "Edit config.ts" });
  b = (await s.entry()).brief!;
  assert.equal(b.ask, "Subagent Reviewer asks: Edit config.ts"); assert.equal(b.moves[0].agentId, "sub");
  assert.equal((await s.entry("sub"))?.brief ?? null, null, "subagents never get their own brief");
  await s.done();
});
test("a permission answered while its brief is being built never leaves a stale row", async () => {
  const s = await service([agent({ id: "main" }), agent({ id: "sub", parentAgentId: "main", title: "Follow-up: Summary" })], { callDelay: 40 });
  const sub = { id: "sub", workspaceId: "w1", parentAgentId: "main" };
  const pending = s.inbox.permissionRequested(sub, { id: "p1", title: "Bash" });
  // The grace (5 ms) has passed and the brief is still reading its sources (40 ms) when the answer lands.
  await new Promise(r => setTimeout(r, 15));
  await s.inbox.permissionResolved(sub, "p1");
  await pending;
  const e = await s.entry();
  assert.equal(e?.needs ?? null, null, "no Needs-you row for an answered prompt");
  assert.notEqual(e?.brief?.state, "open", "no open 'asks: Bash' card");
  assert.deepEqual(s.inbox.pendingPermissions(), []);
  await s.done();
});
test("a permission row whose prompt Paseo no longer shows clears; one still showing, or unknown, stays", async () => {
  const agents = [agent({ id: "main", pendingPermissionIds: [] }), agent({ id: "sub", parentAgentId: "main", pendingPermissionIds: [] }),
    agent({ id: "other", pendingPermissionIds: ["q1"] }), agent({ id: "legacy" })];
  let clock = Date.parse(at(1));
  const s = await service(agents, { now: () => clock, settleMs: 30_000 });
  for (const [who, id] of [[{ id: "sub", workspaceId: "w1", parentAgentId: "main" }, "p1"], [{ id: "other", workspaceId: "w1", parentAgentId: null }, "q1"], [{ id: "legacy", workspaceId: "w1", parentAgentId: null }, "r1"]] as const)
    await s.inbox.permissionRequested(who, { id, title: "Bash" });
  await s.inbox.reconcilePermissions();
  assert.equal((await s.entry())?.brief?.state, "open", "inside the settle time nothing is checked");
  clock += 31_000;
  await s.inbox.reconcilePermissions();
  const main = await s.entry();
  assert.equal(main.needs, null); assert.equal(main.brief?.state, "superseded"); assert.equal(main.brief?.outcome, "Permission answered");
  assert.equal((await s.entry("other")).brief?.state, "open", "a prompt Paseo still shows keeps its row");
  assert.equal((await s.entry("legacy")).brief?.state, "open", "unknown pending prompts never clear a row");
  assert.deepEqual(s.inbox.pendingPermissions().sort(), ["legacy", "other"]);
  await s.done();
});
test("§6 new turn: only the developer's own message answers; anything else leaves the card open", async () => {
  const s = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)), turnId: "t1", call: decision } }, tails: { main: [{ type: "user_message", text: "B" }] } });
  await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
  await s.inbox.turnStarted(main, "t2");
  assert.equal((await s.entry()).brief?.state, "open", "a typed letter is the agent's to record (invariant 280)");
  await s.done();
  const reply = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)), turnId: "t1", call: decision } }, tails: { main: [{ type: "assistant_message", text: "Which one?" }, { type: "user_message", text: "Let me think, ask me after lunch" }] } });
  await reply.inbox.turnEnded(main, { kind: "completed" }, "t1");
  await reply.inbox.turnStarted(main, "t2");
  assert.equal((await reply.entry()).brief?.state, "open", "a developer reply leaves it open (invariant 280)");
  await reply.done();
  // Tom, 2026-11-10: another agent's message collapsed the card as "You replied". Paseo 0.15 stores it as an
  // agent_message tool call after the developer's previous message, which was mistaken for the reply.
  const cases: [string, unknown[]][] = [
    ["an agent message (Paseo 0.15 projection)", [{ type: "user_message", text: "B" }, { type: "assistant_message", text: "Done." }, { type: "tool_call", callId: "paseo-agent-message:m1", name: "agent_message", status: "completed", agentMessage: { event: "message", sender: { id: "other" }, text: "PR is up" } }]],
    ["an agent message (envelope text)", [{ type: "user_message", text: "<paseo-system version=\"1\" kind=\"agent-message\" source-agent-id=\"other\" message-id=\"m\">\nPR is up\n</paseo-system>" }]],
    ["a schedule or heartbeat", [{ type: "user_message", text: "B" }, { type: "tool_call", callId: "paseo-system:abc", name: "heartbeat", status: "completed" }]],
    ["a compaction continuation (no prompt in the tail yet)", [{ type: "user_message", text: "B" }, { type: "assistant_message", text: "Summary of the work so far" }]],
  ];
  cases.push(["a Follow-up batch prompt", [{ type: "user_message", text: "Workspace Follow-up batch fix-1: 2 repairs", messageId: "batch-1" }]]);
  for (const [label, tail] of cases) {
    const other = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)), turnId: "t1", call: decision } }, tails: { main: tail },
      ledger: async () => [{ agentId: "main", messageId: "batch-1", at: at(1) }] });
    await other.inbox.turnEnded(main, { kind: "completed" }, "t1");
    await other.inbox.turnStarted(main, "t2");
    assert.equal((await other.entry()).brief?.state, "open", label);
    await other.done();
  }
});
test("a developer message on a card with an open stored question leaves it open and notes the reply (invariant 280)", async () => {
  const replied: [string, string[]][] = [];
  const s = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)), turnId: "t1", call: decision, questionIds: ["Q20"] } }, tails: { main: [{ type: "user_message", text: "Unrelated: rename the staging banner" }] } });
  (s.inbox as unknown as { o: { briefs: { replied(a: string, ids: string[]): Promise<void> } } }).o.briefs.replied = async (a, ids) => { replied.push([a, ids]); };
  await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
  const before = s.appended.length;
  await s.inbox.turnStarted(main, "t2");
  assert.equal((await s.entry()).brief?.state, "open");
  assert.equal(s.appended.length, before, "the chat card isn't re-appended");
  assert.deepEqual(replied, [["main", ["Q20"]]]);
  await s.done();
});
// Issue #928 (invariant 995): the card's open asks are kept for the UserPromptSubmit hook from the moment the card opens,
// so the turn's start names them and the Stop hook never has to continue the turn for them.
test("issue #928: a card that opens notes its open asks; one that asks nothing notes none", async () => {
  for (const [call, questionIds, want] of [[decision, ["Q20"], ["Q20"]], [{ ask: "Rotate the staging API key", kind: "action" as const }, [], ["card"]], [{ ask: "Nothing needed: the export runs nightly now", kind: "done" as const }, [], []]] as const) {
    const asks: [string, string[]][] = [];
    const s = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)), turnId: "t1", call, questionIds: [...questionIds] } } });
    (s.inbox as unknown as { o: { briefs: { asks(a: string, ids: string[]): Promise<void> } } }).o.briefs.asks = async (a, ids) => { asks.push([a, ids]); };
    await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
    assert.deepEqual(asks.at(-1), ["main", want], call.ask);
    await s.done();
  }
});
test("repair: a card wrongly collapsed while its questions are open comes back open, in the inbox and the chat", async () => {
  const s = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)), turnId: "t1", call: decision, questionIds: ["Q20"] } } });
  await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
  // As a version before 2.7 stored it: any message collapsed the card to "You replied".
  await s.inbox.store.mutate(st => { const b = st.entries.main!.brief!; st.entries.main!.brief = { ...b, state: "answered", outcome: "You replied", outcomeAt: at(2) }; });
  assert.equal((await s.entry()).brief?.outcome, "You replied");
  assert.deepEqual(await s.inbox.reopenCollapsed(async () => new Set<string>()), [], "its questions are closed: stays answered");
  assert.deepEqual(await s.inbox.reopenCollapsed(async () => new Set(["Q20"])), ["main"]);
  assert.equal((await s.entry()).brief?.state, "open");
  assert.equal(s.appended.at(-1)?.brief.state, "open", "the chat card is re-appended open");
  assert.deepEqual(await s.inbox.reopenCollapsed(async () => new Set(["Q20"])), [], "idempotent");
  await s.done();
});
test("repair (invariant 302): a pointer card stored before the fold becomes its question, once, in the inbox and the chat", async () => {
  // As a version before the fold stored it: kind review, "Waiting on your answer to Q20", no linked question.
  const pointer: NeedsYouCall = { ask: "Waiting on your answer to Q20", kind: "review", links: [{ label: "#41", pr: "example/app#41" }] };
  const s = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)), turnId: "t1", call: pointer, questionIds: [] } } });
  await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
  assert.deepEqual((await s.entry()).brief?.questionIds, [], "stored as a pointer");
  const q20 = { id: "Q20", title: "Export rate limit", question: "How should the export API be rate-limited?", options: [{ letter: "A", label: "Per tenant", consequence: null }, { letter: "B", label: "Global", consequence: null }], recommend: "A", answer: null, closed: null } as unknown as Question;
  const seen: [string, string | null][] = [];
  assert.deepEqual(await s.inbox.foldPointers((agentId, workspaceId) => { seen.push([agentId, workspaceId]); return [{ ...q20, answer: { choice: "A", at: at(2), by: "developer" } } as unknown as Question]; }), [], "Q20 answered: plain text, stays");
  assert.deepEqual(await s.inbox.foldPointers(() => undefined), [], "no workspace questions: stays");
  assert.deepEqual(await s.inbox.foldPointers(() => [q20]), ["main"]);
  const b = (await s.entry()).brief!;
  assert.equal(b.state, "open");
  assert.equal(b.kind, "decision");
  assert.deepEqual(b.questionIds, ["Q20"]);
  assert.equal(b.ask, "Export rate limit", "named by the question");
  assert.deepEqual(b.decisions.map(d => [d.id, d.recommend, d.options.length]), [["Q20", "A", 2]]);
  assert.equal(s.appended.at(-1)?.brief.questionIds[0], "Q20", "the chat card is re-appended folded");
  assert.deepEqual(await s.inbox.foldPointers(() => [q20]), [], "idempotent");
  assert.equal(briefQuestionsEvent(b, [{ ...q20, answer: { choice: "B", at: at(3), by: "developer" } } as unknown as Question])?.answers.Q20?.choice, "B", "answering Q20 settles it");
  await s.done();
});
test("repair (invariant 302): a mixed or done card stored before the fold stays as it is", async () => {
  const q20 = { id: "Q20", title: "Export rate limit", question: "How?", options: [], recommend: null, answer: null, closed: null } as unknown as Question;
  for (const call of [{ ask: "Answer Q20, then merge #41", kind: "review" }, { ask: "Waiting on Q20", kind: "done" }] as NeedsYouCall[]) {
    const s = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)), turnId: "t1", call, questionIds: [] } } });
    await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
    assert.deepEqual(await s.inbox.foldPointers(() => [q20]), [], call.ask);
    await s.done();
  }
});
test("§6 sign off and undo (single and batch) update the brief and re-append it", async () => {
  const s = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)), turnId: "t1", call: decision } } });
  await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
  await s.inbox.act({ action: "sign_off", agentIds: ["main"] });
  assert.equal((await s.entry()).brief?.state, "signed");
  await s.inbox.act({ action: "undo", agentIds: ["main"] });
  assert.equal((await s.entry()).brief?.state, "open");
  assert.deepEqual(s.appended.map(a => a.brief.state), ["open", "signed", "open"]);
  await s.done();
});
test("an Action brief made while the agent's PR is in flight shows none of that PR's state", async () => {
  const s = await service([agent({ id: "main" })], { pr: prFacts, calls: { main: { at: Date.parse(at(1)), turnId: "t1", call: { ask: "Rotate the staging API key", kind: "action" } } } });
  await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
  const b = (await s.entry()).brief!;
  assert.equal(b.kind, "action"); assert.deepEqual(b.facts, []); assert.equal(b.sourceLine, null);
  await s.done();
});
test("invariant 280, the three paths on an Action card: an unrelated message leaves it open; Reply settles it (You replied, words tied to the card); record_answer card settles it", async () => {
  const actionCall = { ask: "Rotate the staging API key", kind: "action" as const };
  const s = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)), turnId: "t1", call: actionCall } }, tails: { main: [{ type: "user_message", text: "Unrelated: bump the banner copy" }] } });
  await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
  await s.inbox.turnStarted(main, "t2");
  const open = (await s.entry()).brief!;
  assert.equal(open.state, "open", "an unrelated chat message leaves the Action card open");
  const sent = await sentOf(s.inbox, s.dir);
  const after = await s.inbox.briefAction("main", { briefId: open.id, reply: "Rotated, but keep the old key for a day" });
  await s.inbox.idle();
  assert.equal(after.state, "answered"); assert.equal(after.outcome, "You replied");
  assert.deepEqual(sent.map(m => m.text), ["Reply to your card \"Rotate the staging API key\":\nRotated, but keep the old key for a day"]);
  await s.done();
  // Path 3: the agent records that the chat message answered its card.
  const r = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)), turnId: "t1", call: actionCall } } });
  await r.inbox.turnEnded(main, { kind: "completed" }, "t1");
  const recorded = await r.inbox.recordReply("main");
  assert.equal(recorded.state, "answered"); assert.equal(recorded.outcome, "You replied"); assert.equal(recorded.answeredBy, "developer");
  await assert.rejects(r.inbox.recordReply("main"), /no open card/);
  await r.done();
  // A card about a stored question is answered through the question, never as a bare reply.
  const q = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)), turnId: "t1", call: decision, questionIds: ["Q20"] } } });
  await q.inbox.turnEnded(main, { kind: "completed" }, "t1");
  await assert.rejects(q.inbox.briefAction("main", { briefId: (await q.entry()).brief!.id, reply: "Let's talk first" }), /asks Q20/);
  await assert.rejects(q.inbox.recordReply("main"), /record_answer with that question's id/);
  assert.equal((await q.entry()).brief?.state, "open");
  await q.done();
});
test("a-typed-command-reports-its-end: the row says when the ask's command failed, so an open card reads its brief again", async () => {
  const s = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)), turnId: "t1", call: { ask: "Rotate the staging API key", kind: "action" as const, command: "make rotate" } } } });
  await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
  const row = async () => (await s.inbox.list()).rows.find(r => r.agentId === "main")!;
  assert.equal((await row()).brief?.commandAt, undefined, "nothing ran yet");
  const id = (await s.entry()).brief!.id;
  await s.inbox.commandIs("main", id, { running: { at: at(2), terminal: "t1" } });
  assert.equal((await row()).brief?.commandAt, at(2), "it started");
  await s.inbox.commandIs("main", id, { ran: { code: 2, ms: 900, at: at(3) } });
  assert.equal((await row()).brief?.commandAt, at(3), "it failed");
  await s.done();
  // The card's own read is every 30 s: found in the real app (2026-12-28), an open card said nothing for that long.
  const card = readFileSync(new URL("../client/brief.tsx", import.meta.url), "utf8"), body = card.slice(card.indexOf("function BriefCardBody("));
  assert.ok(body.indexOf("useCommandNow(deps, agentId)") > 0 && body.indexOf("useCommandNow(deps, agentId)") < body.indexOf("  return"), "the one card every surface draws follows it (the chat, Home, Catch up, the panel)");
  for (const f of ["../index.client.tsx", "../client/home.tsx"]) assert.match(readFileSync(new URL(f, import.meta.url), "utf8"), /row: agentId => inbox\.rows\(\)[^\n]*rows: inbox,/, "and is handed the store its row comes from");
  assert.match(readFileSync(new URL("../index.server.ts", import.meta.url), "utf8"), /inbox\.commandIs\(agentId, brief\.id, now\);\n\s+if \(briefs\.length\) feeds\.inbox\(\);/, "and the worker pushes the row at once");
});
test("invariant 280: an unrelated message while an Action card is open keeps its Needs-you row and the count through the agent's turn", async () => {
  const actionCall = { ask: "Rotate the staging API key", kind: "action" as const };
  const main0 = agent({ id: "main" });
  const s = await service([main0], { calls: { main: { at: Date.parse(at(1)), turnId: "t1", call: actionCall } }, tails: { main: [{ type: "user_message", text: "Unrelated: bump the banner copy" }] } });
  await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
  const flagged = async () => (await s.inbox.list()).rows.filter(r => r.needs && r.agentId === "main");
  assert.equal((await flagged()).length, 1, "the Action card flags its row");
  await s.inbox.turnStarted(main, "t2");
  main0.status = "running";
  const during = await flagged();
  assert.equal(during.length, 1, "the row and the count stay while the agent works on the unrelated message");
  assert.equal(during[0].brief?.state, "open");
  // Done settles it: the row goes with the developer's "Done: <ask>" turn.
  await s.inbox.briefAction("main", { briefId: (await s.entry()).brief!.id, move: "done" });
  await s.inbox.idle();
  await s.inbox.turnStarted(main, "t3");
  assert.equal((await flagged()).length, 0, "Done clears the row");
  await s.done();
  // record_answer card settles it with no developer message after: its row goes too.
  const r = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)), turnId: "t1", call: actionCall } }, tails: { main: [{ type: "user_message", text: "Rotated it already this morning" }] } });
  await r.inbox.turnEnded(main, { kind: "completed" }, "t1");
  await r.inbox.turnStarted(main, "t2");
  assert.equal((await r.inbox.list()).rows.filter(x => x.needs && x.agentId === "main").length, 1);
  await r.inbox.recordReply("main");
  assert.equal((await r.inbox.list()).rows.filter(x => x.needs && x.agentId === "main").length, 0, "record_answer card clears the row");
  await r.done();
});
test("Done sends \"Done: <ask>\" as the developer, clears the flag's source, and is refused on any other card", async () => {
  const s = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)), turnId: "t1", call: { ask: "Rotate the staging API key", kind: "action" } } } });
  await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
  const id = (await s.entry()).brief!.id;
  const sent = await sentOf(s.inbox, s.dir);
  const after = await s.inbox.briefAction("main", { briefId: id, move: "done" });
  await s.inbox.idle();
  assert.equal(after.state, "answered"); assert.equal(after.outcome, "Done");
  assert.deepEqual(sent.map(m => m.text), ["Done: Rotate the staging API key"]);
  assert.deepEqual((await s.inbox.store.snapshot()).ledger.map(l => [l.messageId, l.by]), [[sent.at(0).messageId, "developer"]]);
  await assert.rejects(s.inbox.briefAction("main", { briefId: id, move: "done" }), /already answered/);
  await s.done();
  const d = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)), turnId: "t1", call: decision } } });
  await d.inbox.turnEnded(main, { kind: "completed" }, "t1");
  await assert.rejects(d.inbox.briefAction("main", { briefId: (await d.entry()).brief!.id, move: "done" }), /Only an Action brief/);
  await d.done();
});
test("§6 undo of a Later leaves the brief open and appends nothing", async () => {
  const s = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)), turnId: "t1", call: decision } } });
  await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
  await s.inbox.act({ action: "snooze", agentIds: ["main"], until: "next-event" });
  await s.inbox.act({ action: "undo", agentIds: ["main"] });
  const e = await s.entry();
  assert.equal(e.snooze, null); assert.ok(e.needs); assert.equal(e.brief?.state, "open");
  assert.deepEqual(s.appended.map(a => a.brief.state), ["open"]);
  await s.done();
});
test("§6 CI red on an idle agent: facts refresh an open brief, or an S5 brief is made", async () => {
  const w = workspace({ prs: [pr({ snapshot: snapshot({ failedChecks: ["lint"] }) })] });
  const red: PrState = { ...prFacts, facts: [{ icon: "CircleX", label: "Checks failed · lint", tone: "bad" }], event: null };
  const s = await service([agent({ id: w.mainAgentId })], { pr: red });
  await s.inbox.observeFollowUp({ workspaces: [w] } as never);
  const b = (await s.entry(w.mainAgentId)).brief!;
  assert.equal(b.source, "followup"); assert.match(b.ask, /^Checks failed on #\d+/);
  await s.done();
});
test("§6 an option click is the developer's message: ledger by developer, the classifier says tom, the flag clears", async () => {
  const s = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)), turnId: "t1", call: decision } } });
  await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
  const id = (await s.entry()).brief!.id;
  const sent = await sentOf(s.inbox, s.dir);
  const after = await s.inbox.briefAction("main", { briefId: id, decisionId: "D1", choice: "A" });
  await s.inbox.idle();
  assert.equal(after.state, "answered"); assert.match(sent.at(0).text, /^Follow-up answer D1 \(Per-tenant buckets or one global bucket\?\): A — Per-tenant buckets/);
  const ledger = (await s.inbox.store.snapshot()).ledger;
  assert.deepEqual(ledger.map(l => [l.messageId, l.by]), [[sent.at(0).messageId, "developer"]]);
  const sources: Sources = { ledger: async () => ledger, defer: async () => false, session: async () => false, schedule: async () => false };
  assert.equal(await classify({ text: sent.at(0).text, messageId: sent.at(0).messageId }, "main", Date.parse(at(1)), sources), "tom");
  assert.equal(await classify({ text: "repair batch", messageId: "m2" }, "main", Date.parse(at(1)), { ...sources, ledger: async () => [{ agentId: "main", messageId: "m2", at: at(1) }] }), "follow-up", "Follow-up's own sends stay automation");
  s.inbox["o"].directory.tail = async () => [{ type: "user_message", text: sent.at(0).text, messageId: sent.at(0).messageId }];
  await s.inbox.turnStarted(main, "t2");
  assert.equal((await s.entry()).needs, null, "the flag clears as the developer's message (#11)");
  await assert.rejects(s.inbox.briefAction("main", { briefId: id, decisionId: "D1", choice: "B" }), /already answered/);
  await assert.rejects(s.inbox.briefAction("main", { briefId: "brief:old", decisionId: "D1", choice: "B" }), /replaced by a newer one/);
  await s.done();
});
test("restart: Follow-up's own brief append bumps updatedAt, and the restart check doesn't re-flag because of it", async () => {
  // Regression guard: 1.1.0-beta.1 already reads Paseo's unread time, not updatedAt; this keeps the brief's append from ever counting.
  const s = await service([agent({ id: "main", updatedAt: at(30), status: "idle", requiresAttention: false })], { calls: { main: { at: Date.parse(at(1)), turnId: "t1", call: decision } } });
  await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
  await s.inbox.act({ action: "sign_off", agentIds: ["main"] });
  await s.inbox.store.mutate(st => { st.lastSeen = at(2); });
  s.setNow(() => Date.parse(at(40)));
  await s.inbox.start();
  const e = await s.entry();
  assert.equal(e.needs, null); assert.equal(e.brief?.state, "signed");
  await s.done();
});

// ---------- R1: the card fits above the composer ----------

test("R1: phones and short windows use the tight layout; a roomy desktop window shows everything", () => {
  const b = pickBrief({ agent: decision });
  const full = { ...b, facts: prFacts.facts };
  assert.equal(isTight(full, true, 844), true);
  assert.equal(isTight(full, false, 1200), false);
  assert.equal(isTight(full, false, 700), true, "a desktop window shorter than the card");
});

test("R1: on a 390×844 phone, context and facts stay inline when the card fits; Details only when they'd overflow", () => {
  const b = pickBrief({ agent: decision });
  assert.equal(extrasFit({ ...b, facts: prFacts.facts }, 844), true);
  const crowded = { ...b, decisions: [...b.decisions, ...b.decisions], facts: prFacts.facts };
  assert.equal(extrasFit(crowded, 844), false);
});

test("a superseded fallback reads as 'no ask was stated', not as an earlier ask", () => {
  const fb = { ...pickBrief({}), state: "superseded" as const, outcome: "The agent kept going" };
  assert.equal(collapsedLine(fb), "No ask was stated · the agent kept going");
  const d = { ...pickBrief({ agent: decision }), state: "superseded" as const, outcome: "The agent kept going" };
  assert.match(collapsedLine(d), /^Earlier ask, the agent kept going: /);
});

// ---------- R2: the Stop-hook nudge ----------

test("R2: the nudge decision covers called, not called, already nudged, permission pending, subagent, setting off and inbox off", async () => {
  process.env.FOLLOW_UP_HOOK_IMPORT = "1";
  // @ts-expect-error plain JS hook, generated into hook-source.ts
  const { shouldNudge } = await import("../server/agent-hook.mjs");
  const base = { provider: "claude", brief: { enable_inbox: true, enable_brief_nudge: true, pending: [] }, agentId: "a1", contributor: false, recovery: false, subagent: false, stopHookActive: false, turn: { startedAt: 1000, workAt: 1500, stopped: false }, called: null };
  assert.equal(shouldNudge(base), true, "not called");
  assert.equal(shouldNudge({ ...base, turn: { startedAt: 1000, stopped: false } }), false, "a words-only turn (needs-you-only-after-a-changing-turn)");
  assert.equal(shouldNudge({ ...base, called: { at: 2000 } }), false, "called this turn");
  assert.equal(shouldNudge({ ...base, called: { at: 500 } }), true, "a call from an earlier turn doesn't count");
  assert.equal(shouldNudge({ ...base, turn: { startedAt: 1000, stopped: true } }), false, "already nudged this turn");
  assert.equal(shouldNudge({ ...base, stopHookActive: true }), false, "stop_hook_active: never loops");
  assert.equal(shouldNudge({ ...base, brief: { ...base.brief, pending: ["a1"] } }), false, "permission pending");
  assert.equal(shouldNudge({ ...base, subagent: true }), false, "subagent");
  assert.equal(shouldNudge({ ...base, contributor: true }), false, "contributor");
  assert.equal(shouldNudge({ ...base, recovery: true }), false, "recovery");
  assert.equal(shouldNudge({ ...base, brief: { ...base.brief, enable_brief_nudge: false } }), false, "setting off");
  assert.equal(shouldNudge({ ...base, brief: { ...base.brief, enable_inbox: false } }), false, "inbox off");
  assert.equal(shouldNudge({ ...base, brief: null }), false, "unknown state never nudges");
  // one-turn-end-decision: the provider never decides the nudge. Until 2.6 a Codex root agent got the instruction only,
  // from the hook and the event alike, so it was never nudged (Codex's Stop hook blocks like Claude's).
  for (const provider of ["codex", "opencode", "copilot"]) assert.equal(shouldNudge({ ...base, provider }), true, `${provider} root agents are nudged like Claude's`);
  assert.equal(shouldNudge({ ...base, turn: null }), false, "no turn marker, no nudge");
});

async function hookHome(t: { after: (f: () => Promise<void>) => void }, brief: object) {
  const root = await tempDir(t, "brief-hook-");
  const directory = join(root, "plugin-data/follow-up"); await mkdir(join(directory, "hook-state"), { recursive: true });
  await writeFile(join(directory, "agent-hook.mjs"), shipped("agent-hook.mjs"));
  await writeFile(join(directory, "hooks-enabled.json"), JSON.stringify({ expiresAt: Date.now() + 60_000, clientEntry: "/fixture/client.js" }));
  await writeFile(join(directory, "state.json"), JSON.stringify({ workspaces: [] }));
  await writeFile(join(directory, "brief.json"), JSON.stringify(brief));
  const fire = (event: object, env: Record<string, string> = {}) => new Promise<string>((ok, bad) => {
    const child = spawn(process.execPath, [join(directory, "agent-hook.mjs")], { env: hookEnv({ FOLLOW_UP_HOOK_IMPORT: "", PASEO_AGENT_ID: "a1", FOLLOW_UP_BRIEF: "claude", FOLLOW_UP_RECOVERY: "", ...env }), stdio: ["pipe", "pipe", "pipe"] });
    let out = ""; child.stdout.on("data", c => out += c); child.once("error", bad); child.once("exit", () => ok(out.trim()));
    child.stdin.end(JSON.stringify({ session_id: "s1", ...event }));
  });
  return { directory, fire };
}
test("R2: the installed hook nudges an untracked Claude Code root agent once per turn and never loops", async t => {
  const h = await hookHome(t, { enable_inbox: true, enable_brief_nudge: true, pending: [] });
  assert.equal(await h.fire({ hook_event_name: "UserPromptSubmit", prompt: "do it" }), "", "untracked agents get no sidebar instructions");
  await h.fire({ hook_event_name: "PostToolUse", tool_name: "Edit", tool_input: { file_path: "notes.txt" } });
  const first = JSON.parse(await h.fire({ hook_event_name: "Stop" }));
  assert.equal(first.decision, undefined, "never a block on Claude (invariant 246)"); assert.equal(stopSaid(first), NEEDS_YOU_NUDGE);
  assert.equal(await h.fire({ hook_event_name: "Stop", stop_hook_active: true }), "", "the continuation stops");
  assert.equal(await h.fire({ hook_event_name: "Stop" }), "", "at most one nudge per turn");
  await h.fire({ hook_event_name: "UserPromptSubmit", prompt: "next" });
  await new Promise(r => setTimeout(r, 5));
  await writeFile(join(h.directory, "hook-state", "needs-you-a1.json"), JSON.stringify({ at: Date.now() + 1, turnId: null, call: {} }));
  assert.equal(await h.fire({ hook_event_name: "Stop" }), "", "called this turn: no nudge");
  assert.equal(await h.fire({ hook_event_name: "UserPromptSubmit", prompt: "x" }, { FOLLOW_UP_BRIEF: "" }), "");
  assert.equal(await h.fire({ hook_event_name: "Stop" }, { FOLLOW_UP_BRIEF: "" }), "", "not launched as a brief root (subagent or contributor): nothing");
  assert.equal(await h.fire({ hook_event_name: "Stop", agent_id: "task-1" }), "", "Claude Code subagents never");
});
test("invariant 203: a turn that settled its batch draws no needs_you nudge; an older settle doesn't count", async t => {
  const h = await hookHome(t, { enable_inbox: true, enable_brief_nudge: true, pending: [] });
  await writeFile(join(h.directory, "hook-state", "settled-a1.json"), JSON.stringify({ workspaceId: "w1", at: Date.now() - 60_000, outcome: "completed" }));
  await h.fire({ hook_event_name: "UserPromptSubmit", prompt: "fix the check" });
  await h.fire({ hook_event_name: "PostToolUse", tool_name: "Edit", tool_input: { file_path: "check.txt" } });
  assert.equal(stopSaid(await h.fire({ hook_event_name: "Stop" })), NEEDS_YOU_NUDGE, "a settle from an earlier turn isn't this turn's");
  await h.fire({ hook_event_name: "UserPromptSubmit", prompt: "next repair" });
  await writeFile(join(h.directory, "hook-state", "settled-a1.json"), JSON.stringify({ workspaceId: "w1", at: Date.now() + 1, outcome: "completed" }));
  assert.equal(await h.fire({ hook_event_name: "Stop" }), "", "a repair that acknowledged its batch already reported back: no continuation");
});
test("one-turn-end-decision: the installed hook nudges an untracked Codex root agent too, once per turn", async t => {
  const h = await hookHome(t, { enable_inbox: true, enable_brief_nudge: true, pending: [] });
  const codex = { FOLLOW_UP_BRIEF: "codex", FOLLOW_UP_PROVIDER: "codex" };
  await h.fire({ hook_event_name: "UserPromptSubmit", prompt: "do it", turn_id: "t1" }, codex);
  await h.fire({ hook_event_name: "PostToolUse", turn_id: "t1", tool_name: "Bash", tool_input: { command: "touch notes.txt" } }, codex);
  const first = JSON.parse(await h.fire({ hook_event_name: "Stop", turn_id: "t1", stop_hook_active: false, last_assistant_message: "Done." }, codex));
  assert.equal(first.decision, "block", "Codex continues only through a block (invariant 246)"); assert.equal(first.reason, NEEDS_YOU_NUDGE);
  assert.equal(await h.fire({ hook_event_name: "Stop", turn_id: "t1", stop_hook_active: true }, codex), "", "Codex's continuation stops");
});
test("R2: setting off or inbox off means the hook stays silent for untracked agents", async t => {
  for (const brief of [{ enable_inbox: true, enable_brief_nudge: false }, { enable_inbox: false, enable_brief_nudge: true }]) {
    const h = await hookHome(t, brief);
    await h.fire({ hook_event_name: "UserPromptSubmit", prompt: "go" });
    assert.equal(await h.fire({ hook_event_name: "Stop" }), "");
  }
});

// ---------- the instruction and the bridge ----------

test("the bridge's instruction and the hook's nudge match the shared wording exactly (§7.2)");
test("needs_you reaches an untracked root agent while the inbox is on, never otherwise, with the instruction", async t => {
  const root = await tempDir(t, "brief-mcp-");
  const directory = join(root, "plugin-data/follow-up"); await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "hooks-enabled.json"), JSON.stringify({ expiresAt: Date.now() + 60_000 }));
  await writeFile(join(directory, "state.json"), JSON.stringify({ workspaces: [] }));
  const ask = (env: Record<string, string>) => new Promise<any[]>((ok, bad) => {
    const child = spawn(process.execPath, [resolve("server/mcp.mjs")], { env: hookEnv({ PASEO_HOME: root, PASEO_AGENT_ID: "a1", FOLLOW_UP_RECOVERY: "", FOLLOW_UP_BRIEF: "", ...env }), stdio: ["pipe", "pipe", "pipe"] });
    let out = ""; child.stdout.on("data", c => out += c); child.once("error", bad); child.once("exit", () => ok(out.trim().split("\n").map(l => JSON.parse(l))));
    child.stdin.end([{ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, { jsonrpc: "2.0", id: 2, method: "tools/list" }].map(r => JSON.stringify(r)).join("\n") + "\n");
  });
  await writeFile(join(directory, "brief.json"), JSON.stringify({ enable_inbox: true, enable_brief_nudge: true }));
  const on = await ask({ FOLLOW_UP_BRIEF: "claude" });
  assert.deepEqual(on[1].result.tools.map((x: { name: string }) => x.name), ["needs_you"]);
  assert.equal(on[0].result.instructions, NEEDS_YOU_INSTRUCTION);
  assert.deepEqual((await ask({}))[1].result.tools, [], "not launched as a root agent");
  assert.deepEqual((await ask({ FOLLOW_UP_BRIEF: "claude", FOLLOW_UP_RECOVERY: "1" }))[1].result.tools, [], "recovery");
  await writeFile(join(directory, "brief.json"), JSON.stringify({ enable_inbox: false, enable_brief_nudge: true }));
  assert.deepEqual((await ask({ FOLLOW_UP_BRIEF: "claude" }))[1].result.tools, [], "inbox off");
});
test("prState reads the agent's newest open PR and only says merge-ready when it is", () => {
  const ready = workspace({ prs: [pr({ snapshot: snapshot({ reviewDecision: "APPROVED" }) })] });
  const s = prState(ready, ready.mainAgentId)!;
  assert.equal(s.mergeable, true); assert.deepEqual(s.facts.map(f => f.label), ["Required checks pass", "Approved · no conflicts"]);
  assert.equal(prState(workspace({ prs: [pr({ snapshot: snapshot({ reviewDecision: "APPROVED", conflict: true }) })] }), ready.mainAgentId)!.mergeable, false);
  assert.equal(prState(null, "x"), null);
});
test("343: an event that names its PR shows that PR's facts, led by why the card is there", () => {
  const conflict = pr({ key: "example/app#7", number: 7, snapshot: snapshot({ conflict: true }) });
  const newest = pr({ key: "example/app#9", number: 9, snapshot: snapshot({ draft: true }) });
  const w = workspace({ prs: [conflict, newest] });
  const s = prState(w, w.mainAgentId, "Merge conflict to fix on #7")!;
  assert.equal(s.number, 7, "the named PR, not the newest");
  assert.equal(s.facts[0]!.label, "Conflicts with its base", "the reason leads the chips");
  assert.equal(prState(w, w.mainAgentId)!.number, 9, "no PR named: the newest, as before");
});

// ---------- F7: "Nothing needed" and still-running turns don't flag ----------

const doneCall: NeedsYouCall = { ask: "Nothing needed. Background verification is still running.", kind: "done" };
test("F7 (1): a turn ending with needs_you kind=done doesn't flag: no inbox flag, an unflagged muted brief", async () => {
  const s = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)), turnId: "t1", call: doneCall } } });
  await s.inbox.turnStarted(main, "t1");
  await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
  const e = await s.entry();
  assert.equal(e.needs, null, "no Needs-you flag");
  assert.equal(e.brief?.kind, "done"); assert.equal(e.brief?.flagged, false); assert.deepEqual(e.brief?.moves, []);
  assert.equal((await s.inbox.list()).rows.find(r => r.agentId === "main")?.needs ?? null, null);
  await s.done();
});
test("F7 (1): an older open flag and its card stay when a later turn says nothing is needed", async () => {
  const s = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)), turnId: "t1", call: decision } } });
  await s.inbox.turnStarted(main, "t1");
  await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
  const before = await s.entry();
  assert.ok(before.needs); assert.equal(before.brief?.kind, "decision");
  // The developer didn't answer; an automated continuation ends with kind=done.
  const later = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)), turnId: "t2", call: doneCall } } });
  await later.inbox.store.mutate(st => { st.entries.main = before; });
  await later.inbox.turnEnded(main, { kind: "completed" }, "t2");
  const after = await later.entry();
  assert.deepEqual(after.needs, before.needs, "the decision flag stays");
  assert.equal(after.brief?.id, before.brief?.id, "the decision card isn't replaced");
  await s.done(); await later.done();
});
test("needs-you-only-after-a-changing-turn: a words-only turn keeps the still-asking card; a changed one replaces it", async () => {
  const s = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)), turnId: "t1", call: decision } } });
  await s.inbox.turnStarted(main, "t1");
  await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
  const before = await s.entry();
  assert.equal(before.brief?.kind, "decision");
  // The developer asks a question; the agent answers in words, never nudged to call needs_you: its card still stands.
  const words = await service([agent({ id: "main", status: "idle" })], { tails: { main: [{ type: "user_message", text: "Why the in-memory cache?" }] } });
  await words.inbox.store.mutate(st => { st.entries.main = before; });
  await words.inbox.turnStarted(main, "t2");
  await words.inbox.turnEnded(main, { kind: "completed" }, "t2");
  const kept = await words.entry();
  assert.equal(kept.brief?.id, before.brief?.id, "the decision card isn't replaced by No ask stated");
  assert.equal(kept.brief?.state, "open");
  // A turn that changed something and still stated nothing gets the honest fallback, as before.
  const work = await service([agent({ id: "main", status: "idle" })], { tails: { main: [{ type: "user_message", text: "Switch to Redis." }, { type: "tool_call", callId: "e1", name: "edit" }] } });
  await work.inbox.store.mutate(st => { st.entries.main = before; });
  await work.inbox.turnStarted(main, "t3");
  await work.inbox.turnEnded(main, { kind: "completed" }, "t3");
  assert.equal((await work.entry()).brief?.source, "none", "a changed turn's silence is news");
  await s.done(); await words.done(); await work.done();
});
test("F7 (2): while Paseo shows the agent running, a plain finish adds nothing", async () => {
  const s = await service([agent({ id: "main", status: "running" })]);
  await s.inbox.turnStarted(main, "t1");
  await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
  const e = await s.entry();
  assert.equal(e.needs, null); assert.equal(e.brief ?? null, null);
  await s.done();
});
test("F7 (2b): Paseo still says running at the turn-end instant, then goes idle: the finish flags", async () => {
  const agents = [agent({ id: "main", status: "running" })];
  const s = await service(agents);
  await s.inbox.turnStarted(main, "t1");
  setTimeout(() => { agents[0] = { ...agents[0], status: "idle" }; }, 10);
  await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
  const e = await s.entry();
  assert.deepEqual(e.needs?.reasons.map(r => r.reason), ["finished"]);
  await s.done();
});
test("F7 (3): a turn without needs_you on an idle agent still flags as finished", async () => {
  const s = await service([agent({ id: "main", status: "idle" })]);
  await s.inbox.turnStarted(main, "t1");
  await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
  const e = await s.entry();
  assert.deepEqual(e.needs?.reasons.map(r => r.reason), ["finished"]);
  assert.equal(e.brief?.source, "none");
  await s.done();
});
test("newest-brief-decides: an agent's done resolves its older \"No ask stated\" finish, flag and card", async () => {
  // beta.4 live: turn -47 ended without needs_you (source none, "No ask stated"); turns -48..-63 each said kind=done,
  // and the stale card stayed the row's open, flagged ask for hours.
  const s = await service([agent({ id: "main", status: "idle" })]);
  await s.inbox.turnStarted(main, "t1");
  await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
  const stored = await s.entry();
  assert.deepEqual(stored.needs?.reasons.map(r => r.reason), ["finished"]); assert.equal(stored.brief?.source, "none");
  // A PR flag raised meanwhile is its own fact and stays.
  const before = structuredClone(stored);
  before.needs!.reasons.push({ reason: "pr_merged", at: at(2), detail: "#240 merged", dedupeKey: "pr_merged" });
  const later = await service([agent({ id: "main", status: "idle" })], { calls: { main: { at: Date.parse(at(3)), turnId: "t2", call: doneCall } } });
  await later.inbox.store.mutate(st => { st.entries.main = before; });
  await later.inbox.turnStarted(main, "t2");
  await later.inbox.turnEnded(main, { kind: "completed" }, "t2");
  const after = await later.entry();
  assert.deepEqual(after.needs?.reasons.map(r => r.reason), ["pr_merged"], "the stale finish flag is resolved; the merge stays");
  assert.equal(after.brief?.kind, "done", "the newest brief decides"); assert.equal(after.brief?.source, "agent");
  // With nothing else flagged, the row leaves Needs you.
  const alone = await service([agent({ id: "main", status: "idle" })], { calls: { main: { at: Date.parse(at(3)), turnId: "t2", call: doneCall } } });
  await alone.inbox.store.mutate(st => { st.entries.main = { ...before, needs: { ...before.needs!, reasons: before.needs!.reasons.filter(r => r.reason === "finished") } }; });
  await alone.inbox.turnStarted(main, "t2");
  await alone.inbox.turnEnded(main, { kind: "completed" }, "t2");
  assert.equal((await alone.entry()).needs, null);
  await s.done(); await later.done(); await alone.done();
});
test("F7: finishIsQuiet covers done, running and the unknown case", () => {
  assert.equal(finishIsQuiet("done", "idle"), true);
  assert.equal(finishIsQuiet("done", "running"), true);
  assert.equal(finishIsQuiet(null, "running"), true);
  assert.equal(finishIsQuiet(null, "idle"), false, "nothing stated: we don't know, so it flags");
  assert.equal(finishIsQuiet("decision", "running"), false, "an ask still flags while background work runs");
  assert.equal(finishIsQuiet(null, null), false);
});
test("F7 (4): the nudge and the tool say kind=done won't flag", () => {
  assert.match(NEEDS_YOU_NUDGE, /won't flag/); assert.match(toolDescription("needs_you"), /won't flag/);
});

test("2026-11-10 stale error: a new turn supersedes a card that only reported the last turn's failure; one with open questions stays", () => {
  const failed = open("brief:t9", { kind: "error" });
  const next = briefStep(failed, { type: "turn_start" }, at(5));
  assert.equal(next.brief?.state, "superseded");
  assert.equal(next.brief?.outcome, "The agent started a new turn");
  const asked = { ...open("brief:t10", { kind: "error" }), questionIds: ["Q3"] };
  assert.equal(briefStep(asked, { type: "turn_start" }, at(5)).brief?.state, "open");
  assert.equal(briefStep(open("brief:t11", { kind: "decision" }), { type: "turn_start" }, at(5)).brief?.state, "open", "a decision waits for the developer");
});

// only-developer-acts-as-developer: an agent answering another agent's card (brief_action, agent parity) acts for the
// developer but is not the developer. The ledger records the agent, the message names it, the flag stays, and the
// classifier never reads the answer as the developer's.
test("an agent's brief answer is recorded as that agent, never the developer, and doesn't clear the flag", async () => {
  const s = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)), turnId: "t1", call: decision } } });
  await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
  const id = (await s.entry()).brief!.id;
  const sent = await sentOf(s.inbox, s.dir);
  const actor = { kind: "agent" as const, agentId: "helper-1", title: "Release captain" };
  await s.inbox.briefAction("main", { briefId: id, decisionId: "D1", choice: "A" }, actor);
  await s.inbox.idle();
  const ledger = (await s.inbox.store.snapshot()).ledger;
  assert.deepEqual(ledger.filter(l => l.messageId === sent.at(0).messageId).map(l => l.by), ["agent:helper-1"], "the ledger names the agent");
  assert.match(sent.at(0).text, /Answered by Release captain \(agent helper-1\) for the developer\./, "the message says who answered");
  const sources: Sources = { ledger: async () => ledger, defer: async () => false, session: async () => false, schedule: async () => false };
  assert.notEqual(await classify({ text: sent.at(0).text, messageId: sent.at(0).messageId }, "main", Date.parse(at(1)), sources), "tom");
  s.inbox["o"].directory.tail = async () => [{ type: "user_message", text: sent.at(0).text, messageId: sent.at(0).messageId }];
  await s.inbox.turnStarted(main, "t2");
  assert.ok((await s.entry()).needs, "the flag stays: only the developer's own answer clears it");
  await s.done();
});
test("an agent's inbox_act is recorded against each row it touched as that agent", async () => {
  const s = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)), turnId: "t1", call: decision } } });
  await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
  await (s.inbox.act as (...a: unknown[]) => Promise<unknown>)({ action: "mute_turn", agentIds: ["main"] }, { kind: "agent", agentId: "helper-1", title: "Release captain" });
  const ledger = (await s.inbox.store.snapshot()).ledger;
  assert.deepEqual(ledger.filter(l => l.agentId === "main" && l.action).map(l => [l.by, l.action]), [["agent:helper-1", "mute_turn"]]);
  await s.done();
});
// no-record-answer-loop (invariant 432). 2026-12-13, an outside report: a turn that stated nothing left the fallback card
// ("It didn't say what it needs from you"); the developer's next message noted it as `card`; the agent answered with
// needs_you done, yet its turn end still said "Your card is still open: … record_answer with id \"card\"", and
// record_answer refused ("no open card"). That bookkeeping turn ended without needs_you, left a new fallback card, and
// the next message started it again. One rule says which card takes record_answer "card": cardHoldsRow.
test("invariant 432: a developer message after a turn that stated nothing notes no card to record", async () => {
  const replied: [string, string[]][] = [];
  const s = await service([agent({ id: "main" })], { tails: { main: [{ type: "user_message", text: "Unrelated: rename the staging banner" }] } });
  (s.inbox as unknown as { o: { briefs: { replied(a: string, ids: string[]): Promise<void> } } }).o.briefs.replied = async (a, ids) => { replied.push([a, ids]); };
  await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
  assert.equal((await s.entry()).brief?.source, "none", "the fallback card");
  await s.inbox.turnStarted(main, "t2");
  assert.deepEqual(replied.at(-1), ["main", []], "nothing for the agent to record");
  await assert.rejects(s.inbox.recordReply("main"), /no open card/, "and record_answer agrees there is no card");
  await s.done();
});
test("an-ask-can-be-taken-back: after a done the older ask stands, and withdraw_question \"card\" closes it with the reason", async () => {
  const ask = { ask: "Get dana or lee to approve #12 and #14", kind: "action" as const };
  const s = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)), turnId: "t1", call: ask } } });
  await s.inbox.turnStarted(main, "t1"); await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
  const before = await s.entry();
  // The next turn says nothing is needed.
  const later = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)), turnId: "t2", call: doneCall } } });
  await later.inbox.store.mutate(st => { st.entries.main = before; });
  await later.inbox.turnEnded(main, { kind: "completed" }, "t2");
  assert.equal((await later.inbox.standingCard("main"))?.id, before.brief!.id, "the finish didn't close it, so the reply can name it");
  assert.equal((await later.inbox.withdrawCard("main", "Both are  merged.")).state, "superseded");
  const e = await later.entry();
  assert.equal(e.brief?.outcome, "The agent took this back · Both are merged"); assert.equal(e.needs, null); assert.notEqual(e.brief?.answeredBy, "developer", "never the developer's answer");
  assert.equal(await later.inbox.standingCard("main"), null);
  await assert.rejects(later.inbox.withdrawCard("main", "Again."), /no open card to withdraw/);
  // A card about stored questions closes through them.
  await later.inbox.store.mutate(st => { st.entries.main = { ...before, brief: { ...before.brief!, questionIds: ["Q4"] } }; });
  assert.equal(await later.inbox.standingCard("main"), null, "its questions are named on their own");
  await assert.rejects(later.inbox.withdrawCard("main", "Settled."), /asks Q4: call withdraw_question with that question's id/);
  await s.done(); await later.done();
});
test("a card that closes after a later turn sealed it leaves the hook's note of open asks, and its collapsed line says it was taken back", async () => {
  for (const how of ["withdraw", "reply"] as const) {
    const asks: string[][] = [];
    const s = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)), turnId: "t1", call: { ask: "Approve the harbor map", kind: "action" as const } } } });
    (s.inbox as unknown as { o: { briefs: { asks(a: string, ids: string[]): Promise<void> } } }).o.briefs.asks = async (_a, ids) => { asks.push(ids); };
    await s.inbox.turnStarted(main, "t1"); await s.inbox.turnEnded(main, { kind: "completed" }, "t1"); assert.deepEqual(asks.at(-1), ["card"]);
    await s.inbox.turnStarted(main, "t2");
    const b = how === "withdraw" ? await s.inbox.withdrawCard("main", "It merged") : await s.inbox.recordReply("main");
    assert.deepEqual(asks.at(-1), [], how);
    if (how === "withdraw") assert.equal(collapsedLine(b), "The agent took this back \u00b7 It merged");
    await s.done();
  }
});
test("invariant 432: record_answer \"card\" takes exactly the cards a developer message notes", async () => {
  for (const [call, takes] of [[{ ask: "Rotate the staging API key", kind: "action" as const }, true], [{ ask: "Nothing needed: the export runs nightly now", kind: "done" as const }, false]] as const) {
    const replied: [string, string[]][] = [];
    const s = await service([agent({ id: "main" })], { calls: { main: { at: Date.parse(at(1)), turnId: "t1", call } }, tails: { main: [{ type: "user_message", text: "Thanks" }] } });
    (s.inbox as unknown as { o: { briefs: { replied(a: string, ids: string[]): Promise<void> } } }).o.briefs.replied = async (a, ids) => { replied.push([a, ids]); };
    await s.inbox.turnEnded(main, { kind: "completed" }, "t1");
    await s.inbox.turnStarted(main, "t2");
    assert.deepEqual(replied.at(-1)?.[1], takes ? ["card"] : [], `${call.kind}: noted`);
    if (takes) assert.equal((await s.inbox.recordReply("main")).state, "answered");
    else await assert.rejects(s.inbox.recordReply("main"), /no open card/);
    await s.done();
  }
});
