import test from "node:test";
import assert from "node:assert/strict";
import { Github } from "../server/github";
import type { GithubApi } from "../server/github-api";
import { GlabError } from "../server/gitlab";
import { checkedApi } from "./support/checked-graphql";
import { excludeStack } from "../server/exclusions";
import { missingPrError, registerPr } from "../server/register-pr";
import { excludeStackRpc } from "../shared/contracts";
import { workspace, pr, clock } from "./fixtures";

// register_pr checks a new PR exists before storing it (issue: a mistyped org was stored and shown as a dead, Closed PR).
const api = (answer: (variables: Record<string, unknown>) => unknown, calls: unknown[] = []): GithubApi => checkedApi({
  graphql: async (_repo: string, _query: string, variables: Record<string, string>) => { calls.push(variables); return answer(variables ?? {}); },
  rest: async () => { throw new Error("no REST here"); },
}) as unknown as GithubApi;

test("a repository no signed-in account can see is reported missing, in one read", async () => {
  const calls: unknown[] = [];
  const github = new Github(undefined, undefined, undefined, api(() => ({ data: { repository: null }, errors: [{ type: "NOT_FOUND", path: ["repository"], message: "Could not resolve to a Repository" }] }), calls), () => clock);
  assert.equal(await github.prExists("acme-typo/parser", 4417), "no-repo");
  assert.equal(calls.length, 1);
});

test("a Forgejo repository is never refused: GitHub not seeing it proves nothing (invariant 1004)", async () => {
  const missing = () => ({ data: { repository: null }, errors: [{ type: "NOT_FOUND", path: ["repository"], message: "Could not resolve to a Repository" }] });
  const calls: unknown[] = [];
  const known = new Github(undefined, undefined, undefined, api(missing, calls), () => clock);
  known.forgejo = { known: () => true, available: async () => true, observe: async () => new Map(), forget: () => {}, keep: () => undefined };
  assert.equal(await known.prExists("acme/forge-app", 3), "unknown");
  assert.equal(calls.length, 0, "a known Forgejo repository asks GitHub nothing");
  const installed = new Github(undefined, undefined, undefined, api(missing), () => clock);
  installed.forgejo = { known: () => false, available: async () => true, observe: async () => new Map(), forget: () => {}, keep: () => undefined };
  assert.equal(await installed.prExists("acme/forge-app", 3), "unknown", "a new repository may be on Forgejo");
  const gone = new Github(undefined, undefined, undefined, api(missing), () => clock);
  gone.forgejo = { known: () => false, available: async () => false, observe: async () => new Map(), forget: () => {}, keep: () => undefined };
  assert.equal(await gone.prExists("acme-typo/parser", 4417), "no-repo", "without the plugin GitHub's answer stands");
});

test("a PR number the repository doesn't have is reported missing", async () => {
  const github = new Github(undefined, undefined, undefined, api(() => ({ data: { repository: { pullRequest: null } }, errors: [{ type: "NOT_FOUND", path: ["repository", "pullRequest"] }] })), () => clock);
  assert.equal(await github.prExists("acme/parser", 99999), "no-pr");
});

test("a PR that exists is found, and a failed read never refuses", async () => {
  const found = new Github(undefined, undefined, undefined, api(() => ({ data: { repository: { pullRequest: { number: 7 } } } })), () => clock);
  assert.equal(await found.prExists("acme/parser", 7), "found");
  const failing = new Github(undefined, undefined, undefined, api(() => { throw new Error("socket hang up"); }), () => clock);
  assert.equal(await failing.prExists("acme/parser", 7), "unknown");
  const limited = new Github(undefined, undefined, undefined, api(() => ({ data: null, errors: [{ type: "RATE_LIMITED" }] })), () => clock);
  assert.equal(await limited.prExists("acme/parser", 7), "unknown");
});

test("GitHub off: nothing is read and nothing is refused", async () => {
  const calls: unknown[] = [];
  const github = new Github(undefined, undefined, undefined, api(() => ({}), calls), () => clock);
  github.setup = { current: async () => ({ on: false, off: "signed-out" }) as never, writeOff: async () => null };
  assert.equal(await github.prExists("acme/parser", 7), "unknown");
  assert.equal(calls.length, 0);
});

test("a GitLab merge request the host answers 404 for is missing; glab missing is unknown", async () => {
  const github = new Github(undefined, undefined, undefined, api(() => ({})), () => clock);
  github.gitlab = async () => ({ observe: async () => new Map(), readNow: async () => { throw new GlabError("Not found", 404); } });
  assert.equal(await github.prExists("gitlab.example.com/acme/parser", 4), "no-pr");
  github.gitlab = async () => ({ observe: async () => new Map(), readNow: async () => { throw new GlabError("glab missing", null, true); } });
  assert.equal(await github.prExists("gitlab.example.com/acme/parser", 4), "unknown");
});

// The other half: a PR registered by mistake can be taken out on its own, audited, without its stack.
test("exclude_stack takes prs: only those PRs leave, with a reason, and the stack stays registrable", () => {
  const wrong = pr({ key: "acme-typo/parser#4417", repo: "acme-typo/parser", number: 4417, stack: "Parser fix" });
  const right = pr({ key: "acme/parser#4417", repo: "acme/parser", number: 4417, stack: "Parser fix" });
  const w = workspace({ prs: [wrong, right], obligations: [
    { id: "verify", title: "Verify the parser after deploy", status: "waiting", afterPrs: [wrong.key, right.key], evidence: "", enable_follow_up: true, revision: 1 },
  ] as never });
  excludeStack(w, "Parser fix", "Registered under a mistyped org", [], "2026-01-01T11:00:00Z", [wrong.key]);
  assert.deepEqual(w.prs.map(p => p.key), [right.key]);
  assert.deepEqual(w.obligations[0].afterPrs, [right.key], "a task keeps its other PRs and loses the wrong ref");
  assert.equal(w.excludedStacks.length, 1);
  assert.deepEqual(w.excludedStacks[0].prs.map(p => p.key), [wrong.key]);
  assert.equal(w.excludedStacks[0].reason, "Registered under a mistyped org");
  // The right PR can still be registered in that stack; the wrong one can't come back.
  registerPr(w, "main-agent", { repo: "acme/parser", number: 4418, stack: "Parser fix" });
  assert.throws(() => registerPr(w, "main-agent", { repo: "acme-typo/parser", number: 4417, stack: "Parser fix" }), /excluded/);
});

test("excluding one PR refuses while a task waits only on it or a PR stacks on it", () => {
  const wrong = pr({ key: "acme-typo/parser#5", repo: "acme-typo/parser", number: 5, stack: "Parser fix" });
  const child = pr({ key: "acme-typo/parser#6", repo: "acme-typo/parser", number: 6, stack: "Parser fix", parent: wrong.key });
  const only = workspace({ prs: [wrong], obligations: [{ id: "only", title: "Check rollout", status: "waiting", afterPrs: [wrong.key], evidence: "", enable_follow_up: true, revision: 1 }] as never });
  assert.throws(() => excludeStack(only, "Parser fix", "Wrong slug", [], "now", [wrong.key]), /only/);
  excludeStack(only, "Parser fix", "Wrong slug", ["only"], "now", [wrong.key]);
  assert.equal(only.prs.length, 0); assert.equal(only.obligations.length, 0);
  const stacked = workspace({ prs: [wrong, child] });
  assert.throws(() => excludeStack(stacked, "Parser fix", "Wrong slug", [], "now", [wrong.key]), /dependent PRs/);
  excludeStack(stacked, "Parser fix", "Wrong slug", [], "now", [wrong.key, child.key]);
  assert.equal(stacked.prs.length, 0);
  assert.throws(() => excludeStack(workspace({ prs: [wrong] }), "Parser fix", "Wrong slug", [], "now", ["acme/parser#404"]), /not registered/);
});

test("the exclude_stack RPC takes prs", () => {
  assert.equal(excludeStackRpc.input.safeParse({ agentId: "main-agent", stack: "Parser fix", reason: "Wrong slug", obligationIds: [], prs: ["acme-typo/parser#4417"] }).success, true);
});

test("register_pr's refusal names the slug and how to check it; found or uncertain stores as before", () => {
  assert.match(missingPrError("no-repo", "acme-typo/parser", 4417)!, /No repository acme-typo\/parser .*acme-typo\/parser#4417 wasn't registered.*git remote get-url origin/);
  assert.match(missingPrError("no-pr", "acme/parser", 99999)!, /acme\/parser has no PR 99999/);
  assert.equal(missingPrError("found", "acme/parser", 7), null);
  assert.equal(missingPrError("unknown", "acme/parser", 7), null);
});
