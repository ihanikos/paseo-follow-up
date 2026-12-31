import test from "node:test";
import assert from "node:assert/strict";
import { writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { PrWorkflowStore } from "../server/pr-workflow";
import { SETTABLE_STEPS, replyChoice, stepAllowed } from "../shared/pr-steps";
import { applyChange, emptyPrWorkflowConfig, parseConfig, setPrWorkflowInputSchema, workflowFor, type PrWorkflowConfig, type SetPrWorkflowInput } from "../shared/workflows";
import { workflowWords } from "../server/workflow-words";
import { tempDir, testStore } from "./support/store-temp-dir";

// a-pr-step-needs-permission, what is saved: a workflow's `steps` hold only what the developer set. Invented data only.

const REPO = "example/app";
const after = (config: PrWorkflowConfig, ...changes: SetPrWorkflowInput[]) => { const c = structuredClone(config); for (const change of changes) applyChange(c, setPrWorkflowInputSchema.parse(change), []); return c; };
const of = (config: PrWorkflowConfig, repo = REPO) => workflowFor(config, repo, []).workflow;
/** A file from before `steps`, with every choice in it made. */
const existing = () => parseConfig({ version: 2, workflows: [{ id: "team-review", name: "Team review", ship: "github", mergeMethod: "squash", review: "team", reviewComments: "reply", reviewFix: { kind: "command", command: "/tidy" } }], rule: { own: "team-review", other: "team-review" }, repos: {} });

test("a new file, one from before and No review: each step on its own, on and off again", () => {
  for (const [name, start] of [["new", emptyPrWorkflowConfig()], ["existing", existing()], ["no review", after(emptyPrWorkflowConfig(), { repo: REPO, review: "none" })]] as const) {
    assert.equal(of(start).steps, undefined, `${name}: nothing is set by itself`);
    for (const step of SETTABLE_STEPS.filter(s => s !== "reply")) {
      const on = after(start, { edit: { workflow: of(start).id, steps: { [step]: "agent" } } });
      assert.deepEqual(of(on).steps, { [step]: "agent" }, name); assert.equal(stepAllowed(of(on), step), true);
      for (const other of SETTABLE_STEPS.filter(s => s !== step)) assert.equal(stepAllowed(of(on), other), stepAllowed(of(start), other), `${name}: ${step} says nothing of ${other}`);
      assert.equal(stepAllowed(of(after(on, { edit: { workflow: of(on).id, steps: { [step]: "ask" } } })), step), false);
    }
  }
});

test("a change names only its own steps and settings, the others stay", () => {
  const id = of(existing()).id, two = after(existing(), { edit: { workflow: id, steps: { labels: "agent" } } }, { edit: { workflow: id, steps: { reviewers: "ask" } } });
  assert.deepEqual(of(two).steps, { labels: "agent", reviewers: "ask" });
  assert.deepEqual(of(after(two, { edit: { workflow: id, mergeMethod: "rebase" } })).steps, { labels: "agent", reviewers: "ask" });
  assert.deepEqual(after(two, { define: { name: "Second", from: id, steps: { close: "agent" } } }).workflows.at(-1)!.steps, { close: "agent", labels: "agent", reviewers: "ask" });
});

test("one repository moves alone, onto a workflow that fits when there is one, and null puts the rule's back", () => {
  const one = after(existing(), { repo: REPO, steps: { ready: "agent" } }), both = after(one, { repo: "example/web", steps: { ready: "agent" } });
  assert.equal(stepAllowed(of(one), "ready"), true); assert.equal(stepAllowed(of(one, "example/web"), "ready"), false);
  assert.equal(both.workflows.length, 2, "the second repository reuses it"); assert.equal(of(both).id, of(both, "example/web").id);
  assert.equal(of(both).mergeMethod, "squash"); assert.equal(of(both).name, "Agents do more");
  assert.equal(of(after(both, { repo: REPO, steps: null })).id, "team-review");
  assert.throws(() => after(existing(), { steps: { ready: "agent" } }), /Name the repository/);
});

test("the replies' choice is open until somebody answers it, and a saved Fix and reply or command is no answer", () => {
  assert.equal(replyChoice(of(emptyPrWorkflowConfig())), "open"); assert.equal(replyChoice(of(existing())), "open");
  const id = of(existing()).id, set = (reply: "agent" | "ask") => of(after(existing(), { edit: { workflow: id, steps: { reply } } }));
  assert.equal(replyChoice(set("agent")), "agent"); assert.equal(replyChoice(set("ask")), "ask");
  for (const reviewComments of ["fix", "off"] as const) assert.equal(replyChoice({ ...set("agent"), reviewComments }), "off");
});

test("a word or a step this version doesn't know is kept and allows nothing; steps that are no list cost no other setting", () => {
  const raw = (steps: unknown) => parseConfig({ ...existing(), workflows: [{ ...existing().workflows[0], steps }] });
  const newer = raw({ ready: "sometimes", teleport: "agent" });
  assert.deepEqual(of(newer).steps, { ready: "sometimes", teleport: "agent" });
  for (const step of SETTABLE_STEPS.filter(s => s !== "reply")) assert.equal(stepAllowed(of(newer), step), false);
  for (const broken of ["agent", ["ready"], { ready: true }]) { const w = of(raw(broken)); assert.equal(w.steps, undefined); assert.equal(w.mergeMethod, "squash"); }
  assert.equal(setPrWorkflowInputSchema.safeParse({ repo: REPO, steps: { teleport: "agent" } }).success, false);
  assert.equal(setPrWorkflowInputSchema.safeParse({ repo: REPO, steps: { ready: "sometimes" } }).success, false);
});

test("the file on disk gets steps only once one is set, and the app always hears that this version has them", async t => {
  const directory = await tempDir(t, "pr-step-settings-"), path = join(directory, "pr-workflow.json");
  await writeFile(path, JSON.stringify(existing()));
  const open = () => testStore(PrWorkflowStore, directory, { gtInstalled: async () => false, signedIn: async () => false, initialised: async () => false } as never), store = open();
  assert.deepEqual((await store.view([REPO])).workflows[0]!.steps, {});
  await store.mutate(c => applyChange(c, { repo: REPO, mergeMethod: "rebase" }, [])); await store.flush();
  assert.equal((await readFile(path, "utf8")).includes("steps"), false);
  await store.mutate(c => applyChange(c, { repo: REPO, steps: { close: "agent" } }, [])); await store.flush();
  assert.deepEqual(workflowFor(await open().read(), REPO, []).workflow.steps, { close: "agent" }, "after a restart");
});

test("No review brings labels and not assignees: that switch adds them, and taking it back leaves the labels", () => {
  const none = after(emptyPrWorkflowConfig(), { repo: REPO, review: "none" }), id = of(none).id, can = (c: PrWorkflowConfig) => [stepAllowed(of(c), "labels"), stepAllowed(of(c), "assignees")];
  const on = after(none, { edit: { workflow: id, steps: { labels: "agent" } } }), off = after(on, { edit: { workflow: id, steps: { labels: null } } });
  assert.deepEqual([can(none), can(on), can(off)], [[true, false], [true, true], [true, false]]);
  assert.equal(of(off).steps, undefined, "nothing is set again");
  assert.deepEqual(can(after(none, { edit: { workflow: id, steps: { labels: "ask" } } })), [false, false], "asking for both stays theirs to choose");
});

test("a card says which steps, where, and what is so now", () => {
  const at = { config: existing(), logins: [] }, words = (change: SetPrWorkflowInput, config = at.config) => { const w = workflowWords(change, { ...at, config }); assert.ok(w && typeof w !== "string"); return w; };
  const more = words({ repo: REPO, steps: { reviewers: "agent", labels: "agent" } });
  assert.equal(more.label, "Let agents ask for reviews and change labels and assignees in example/app by themselves"); assert.match(more.detail, /Now that isn't set, so they ask first/);
  const on = after(existing(), { repo: REPO, steps: { labels: "agent" } });
  assert.match(words({ repo: REPO, steps: { labels: "ask" } }, on).label, /Agents change labels and assignees after asking \(now by themselves\)/);
  assert.match(words({ define: { name: "Second", steps: { close: "agent" } } }).detail, /agents may close and reopen by themselves/);
});

test("a card says the choice about replies, the first one too, and nothing once it is so", () => {
  const said = (change: SetPrWorkflowInput, config: PrWorkflowConfig) => { const w = workflowWords(change, { config, logins: [] }); return w && typeof w !== "string" ? w.label : w; };
  const ask = { repo: REPO, steps: { reply: "ask" as const } }, asked = after(existing(), ask);
  assert.match(said(ask, existing())!, /Replies to review comments: after asking \(now not chosen yet\)/);
  assert.match(said({ repo: REPO, steps: { reply: "agent" } }, asked)!, /repl(y|ies)/i);
  assert.equal(said(ask, asked), null);
  // Another step's "ask" is compared as it is saved, so it was always said.
  for (const step of SETTABLE_STEPS.filter(s => s !== "reply")) assert.match(said({ repo: REPO, steps: { [step]: "ask" } }, existing())!, /after asking \(now as Review says\)/, step);
  assert.match(said(ask, after(existing(), { repo: REPO, reviewComments: "fix" }))!, /after asking/, "also where it has no effect yet");
  // Review comments itself changes: said once, there.
  assert.doesNotMatch(said({ repo: REPO, reviewComments: "fix" }, asked)!, /Replies to review comments/);
});

test("a workflow made with some steps is known again with the ones it took over, or without one that was taken back", () => {
  const start = after(existing(), { edit: { workflow: "team-review", steps: { labels: "agent" } } });
  for (const steps of [{ close: "agent" }, { labels: null }, undefined] as const) {
    const define = { define: { name: "Copy", from: "team-review", mergeMethod: "rebase" as const, ...(steps ? { steps } : {}) } } as SetPrWorkflowInput;
    assert.equal(workflowWords(define, { config: after(start, define), logins: [] }), null, JSON.stringify(steps));
    assert.ok(workflowWords(define, { config: start, logins: [] }));
  }
});
