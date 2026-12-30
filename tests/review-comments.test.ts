// review-comment-wording-follows-the-setting: Shipping PRs → Review comments (Fix with, the command, follows it unless Off). "reply" (the default,
// what every install did before) fixes then answers and closes the addressed threads; "fix" pushes the fix and leaves
// every GitHub comment to people, so no repair, hook or batch text asks the agent to reply or resolve; "off" sends no
// review-comment repairs at all. Fixtures are fictional.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { tasksFor } from "../server/tasks";
import { batchParagraph, batchInstructions, bridgeInstructions, workspaceText, ANSWER_THREADS, FIX_ONLY_LINE, GITLAB_ANSWERS_WAIT } from "../shared/agent-text.mjs";
import { THREAD_REPLY_WORDS, workspaceReviewComments, type ReviewComments } from "../shared/pr-workflow";
import { parseConfig, reviewCommentsFor, setPrWorkflowInputSchema } from "../shared/workflows";
import { clock, pr, snapshot, workspace } from "./fixtures";

const src = (path: string) => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const threads = [{ id: "t1", updatedAt: "2026-11-20T10:00:00Z" }, { id: "t2", updatedAt: "2026-11-20T11:00:00Z" }];
const review = (patch = {}) => workspace({ prs: [pr({ key: "acme/app#7", repo: "acme/app", number: 7, snapshot: snapshot({ threads, failedChecks: ["lint"], ...patch }) })] });
const titles = (w: ReturnType<typeof workspace>, comments: ReviewComments, fix: string | null) =>
  tasksFor(w, clock, { reviewFix: () => fix, reviewComments: () => comments });
// Every agent-facing text that carries review-comment wording, for one workflow.
const agentTexts = (workflow: Parameters<typeof batchParagraph>[0]) => [
  batchParagraph(workflow),
  batchInstructions(workflow),
  bridgeInstructions({ role: "main", brief: false, acting: false, overseeing: false, workflow }),
  workspaceText({ contributor: false, workflow, clientEntry: "/x", bridge: "/y" }),
];
const workflows = (comments: ReviewComments) => (["graphite", "github"] as const).flatMap(mode => [null, "/fix-pr", "/team-fix"].map(reviewFix => ({ mode, reviewFix, reviewComments: comments })));

test("upgrades keep today's behaviour: a saved config without the field reads Fix and reply, and the text is unchanged", () => {
  const old = parseConfig({ version: 1, default: "auto", reviewFix: { kind: "command", command: "/fix-pr" }, repos: { "acme/app": { workflow: "github" } } });
  assert.ok(old.workflows.every(w => w.reviewComments === "reply"));
  assert.equal(reviewCommentsFor(old, "acme/app"), "reply");
  // "reply" written or absent: byte-for-byte the text agents had before.
  for (const w of workflows("reply")) {
    const { reviewComments: _, ...before } = w;
    assert.equal(batchParagraph(w), batchParagraph(before));
    assert.equal(batchInstructions(w), batchInstructions(before));
  }
  const [task] = titles(review(), "reply", null).filter(t => t.kind === "review");
  assert.match(task.title, /then answer with pr_reply and pr_resolve$/, "the built-in repair asks for the answer, by the tools that send it or keep it");
});

test("answers go through Follow-up's tools in one wording, whatever the setting; GitLab has none, so they stay in the chat unless agents may reply", () => {
  for (const w of workflows("reply")) for (const text of agentTexts(w)) {
    assert.ok(text.includes(ANSWER_THREADS), `${w.mode} ${w.reviewFix}`);
    assert.doesNotMatch(text, /reply\/resolve|reply to each/, "no wording that a shell command would fit too");
  }
  for (const reviewFix of [null, "/team-fix"]) {
    const asks = { mode: "gitlab" as const, reviewFix }, may = { ...asks, gitlabReplies: true as const };
    for (const text of [batchParagraph(asks), batchInstructions(asks)]) { assert.ok(text.includes(GITLAB_ANSWERS_WAIT)); assert.doesNotMatch(text, /pr_reply|reply to each/); }
    for (const text of [batchParagraph(may), batchInstructions(may)]) { assert.match(text, /reply to each addressed discussion and resolve it with glab api/); assert.ok(!text.includes(GITLAB_ANSWERS_WAIT)); }
  }
  const lab = workspace({ prs: [pr({ key: "gitlab.example.com/acme/app#7", repo: "gitlab.example.com/acme/app", number: 7, snapshot: snapshot({ threads }) })] });
  const title = (gitlabReplies: boolean) => tasksFor(lab, clock, { reviewFix: () => null, reviewComments: () => "reply", gitlabReplies: () => gitlabReplies }).find(t => t.kind === "review")!.title;
  assert.match(title(false), /then put your answers in your last message$/);
  assert.match(title(true), /then reply and resolve$/);
});

test("Fix only: no repair title, hook, bridge or batch text asks the agent to reply to or resolve a thread", () => {
  for (const fix of [null, "/fix-pr", "/team-fix"]) {
    const repairs = titles(review(), "fix", fix).filter(t => t.kind === "review");
    assert.equal(repairs.length, 1, "the fix itself is still sent");
    assert.doesNotMatch(repairs[0].title, THREAD_REPLY_WORDS, repairs[0].title);
    assert.ok(repairs[0].title.includes(FIX_ONLY_LINE), "it says people own every comment");
  }
  for (const w of workflows("fix")) for (const text of agentTexts(w)) {
    assert.doesNotMatch(text, THREAD_REPLY_WORDS, `${w.mode} ${w.reviewFix}: ${text.match(THREAD_REPLY_WORDS)?.[0]}`);
    assert.ok(text.includes(FIX_ONLY_LINE), `${w.mode} ${w.reviewFix}`);
  }
  // The checks the words are held to really do name a reply under the default.
  for (const w of workflows("reply")) assert.match(batchParagraph(w), THREAD_REPLY_WORDS);
});

test("Off: Follow-up sends no review-comment repair, for threads or changes requested; other repairs still go", () => {
  for (const patch of [{}, { threads: [], reviewDecision: "CHANGES_REQUESTED" }]) {
    const tasks = titles(review(patch), "off", "/fix-pr");
    assert.deepEqual(tasks.filter(t => t.kind === "review"), [], "no review repair");
    assert.ok(tasks.some(t => t.kind === "checks"), "the failed check is still a repair");
  }
  for (const w of workflows("off")) for (const text of agentTexts(w)) assert.doesNotMatch(text, /review comment|THREAD_REPLY|reply\/resolve|unresolved/i, `${w.mode} ${w.reviewFix}`);
});

test("one workspace, several repositories: any Fix only repository keeps every reply out; all off says nothing", () => {
  assert.equal(workspaceReviewComments(["reply", "fix"]), "fix");
  assert.equal(workspaceReviewComments(["off", "fix"]), "fix");
  assert.equal(workspaceReviewComments(["off", "off"]), "off");
  assert.equal(workspaceReviewComments(["reply", "off"]), "reply");
  assert.equal(workspaceReviewComments([]), "reply");
});

test("default and per repository, set by people and agents alike (set_pr_workflow takes the same input)", async () => {
  assert.equal(setPrWorkflowInputSchema.parse({ reviewComments: "fix" }).reviewComments, "fix");
  assert.equal(setPrWorkflowInputSchema.parse({ repo: "acme/app", reviewComments: null }).reviewComments, null);
  assert.throws(() => setPrWorkflowInputSchema.parse({ reviewComments: "sometimes" }));
  const config = parseConfig({ reviewComments: "fix", repos: { "acme/app": { reviewComments: "off" } } });
  assert.equal(reviewCommentsFor(config, "Acme/App"), "off", "the repository's own setting wins");
  assert.equal(reviewCommentsFor(config, "acme/web"), "fix", "others use the default");
  assert.match(await src("server/mcp.mjs"), /reviewComments: \{ type: \["string", "null"\], enum: \["reply", "fix", "off", null\] \}/);
  const server = await src("index.server.ts");
  assert.match(server, /reviewComments: repo => prWorkflow\.reviewComments\(repo\)/, "the engine words repairs by it");
  // Settings and set_pr_workflow change it through the same function.
  assert.match(server, /prWorkflow\.mutate\(config => saveWorkflow\(config, input, reviewRules\(\)\.logins, namesParts\(context\)\)\)/);
  // The hook and the stdio bridge are built from the same text (scripts/build.mjs inlines shared/agent-text.mjs).
  for (const f of ["server/hook-source.ts", "server/mcp-source.ts"]) assert.ok((await src(f)).includes(FIX_ONLY_LINE), f);
});

test("Settings: the choice is the row named Review comments, first; Fix with (the command) follows it, hidden under Off", async () => {
  const ui = await src("client/shipping.tsx");
  assert.match(ui, /label="Review comments" value=\{now\}\n\s*hint=\{[^\n]*REVIEW_COMMENTS_LABELS\[now\]\.hint\}/, "the choice carries the name, and its own line once one is picked");
  assert.doesNotMatch(ui, /What agents do/);
  // Each workflow: the choice comes first, and Fix with only when the choice isn't Off.
  assert.match(ui, /<ReviewCommentsSelect w=\{w\}[\s\S]{0,300}\{w\.reviewComments !== "off" && <Lined \{\.\.\.sub\}><ReviewFixSelect label="Fix with"/);
  assert.doesNotMatch(ui, /<ReviewFixSelect label="Review comments"/);
  // The agent tool uses the same words.
  const mcp = await src("server/mcp.mjs");
  assert.match(mcp, /reviewComments reply\/fix\/off/);
  assert.match(mcp, /reviewFix/);
});
