import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { noteOpened, OPENED_MAX, openedPrs, submittedPrs, reconcileSubmittedStacks } from "../server/submissions";
import { PaseoGateway, type Daemon, type Agent, type withDaemon } from "../server/daemon";
import { applyDiscovery, extractHistory } from "../server/discovery";
import { workspace, pr, snapshot, clock } from "./fixtures";
import { rm, tempDir } from "./support/store-temp-dir";

const shell = (command: string, output: string, patch = {}) => ({ type: "tool_call", name: "Bash", status: "completed", error: null, detail: { type: "shell", command, output }, ...patch });
const url = (n: number, domain = "com") => `https://app.graphite.${domain}/github/pr/example/app/${n}`;
test("a-repair-goes-to-the-prs-agent: the ways agents really open a PR count: a here-document body, a captured link, a quoted substitution", () => {
  const link = "https://github.com/example/app/pull/4";
  for (const command of [
    `gh pr create --title Change --body "$(cat <<'EOF'\n## What\nIt's "done" (see #3)\nEOF\n)"`,
    `cat > body.md <<'EOF'\nIt's a fix; run it\nEOF\ngh pr create --draft --body-file body.md`,
    `U=$(gh pr create --draft --title "A change")\necho "$U"`, `U="$(gh pr create --draft)"; echo "$U"`,
    `cat <<-A > one; cat << "B" > two\n\tx\n\tA\ny\nB\nexport GH_TOKEN="$(gh auth token)"; U=$(GH_TOKEN="$T" timeout 60 gh pr create); echo $U`,
    `[ "$(git ls-remote origin x | cut -f1)" = $H ] && gh pr create --draft`, `(cd app && gh pr create)`, `if ! gh pr create; then exit 1; fi`, `grep -c x <<< "$B"; gh pr create`,
  ]) assert.deepEqual([openedPrs([shell(command, link)]), submittedPrs([shell(command, link)], "root", "example/app").length], [["example/app#4"], 1], command);
  for (const command of [
    `cat > run.sh <<'EOF'\ngh pr create --draft\nEOF`, `cat <<EOF\nnever ends\ngh pr create`, `python3 - <<'PY'\nprint("x")\ngh pr create\nPY\ngh pr view 4`,
    `echo '$(gh pr create)'`, `echo "run gh pr create"; gh pr view 4`, `echo "\\$(gh pr create)"`, `echo "$(gh pr view 4) ; gh pr create"`, `git commit -m "x; gh pr create" # $(gh pr create)`,
    `cat <<'A' "$(cat <<'B'\n;gh pr create\nB\n)"\n;gh pr create\nA`,
  ]) assert.deepEqual([openedPrs([shell(command, link)]), submittedPrs([shell(command, link)], "root", "example/app")], [[], []], command);
  const started = Date.now();
  openedPrs([shell("<<A ".repeat(20_000), link), shell(`"$(`.repeat(20_000), link), shell(`cat <<A\n${"x\n".repeat(50_000)}`, link), shell("((".repeat(20_000) + "gh", link)]);
  assert.ok(Date.now() - started < 2_000, "a long command is read in one go");
});
test("a-repair-goes-to-the-prs-agent: a command is read as the shell reads it, and an odd shape is no evidence", () => {
  const link = "https://github.com/example/app/pull/4", opened = (command: string) => [openedPrs([shell(command, link)]).length, submittedPrs([shell(command, link)], "root", "example/app").length];
  for (const command of [
    // Each substitution reads its own here-documents, before the ones waiting outside it.
    `cat <<A "$(cat <<B\nA\nB\n)"\ngh pr create\nA`, `cat <<A <(cat <<B\nA\nB\n)\ngh pr create\nA`, `x="$(cat <<B)"\ngh pr create\nB`,
    // A comment starts after an operator too.
    `true;# $(gh pr create)`, `true &# $(gh pr create)`, `true |# $(gh pr create)\ncat`, `(# $(gh pr create)\ntrue)`, `true; ((( 1 + (2<<1) ));# $(gh pr create)\ntrue)`,
    // The whole word ends a here-document; one that can't be read is no evidence.
    ...["7", "A-B", "E'O'F", "a.b", "\\A", "A#b", "''", "$X", "`x`"].map(word => `cat <<${word}\ngh pr create\n${word.replace(/['\\]/g, "")}`),
    `echo $'it\\'s\n;gh pr create\n'`, "gh pr create --draft --dry-run", `gh pr create --title "$(date)" --help`, "echo $((1 + 2)) gh pr create",
  ]) assert.deepEqual(opened(command), [0, 0], command);
  for (const command of [
    `gh pr create --body "$(printf -- --help)"`, "gh pr create --body $(printf -- --dry-run)", "gh pr create --help; gh pr create", "echo $((1<<2)); gh pr create", "echo a#b; gh pr create",
    `cat <<A "$(cat <<B\nA\nB\n)"\nx\nA\ngh pr create`, `cat <<7\nx\n7\ngh pr create`, "make 2>&1 | tail; gh pr create 2>&1", "\\gh pr create \\\n  --draft",
  ]) assert.deepEqual(opened(command), [1, 1], command);
  for (const command of ["(A=x);".repeat(20_000) + " true", "\n".repeat(100_000), "a#b\n#\n".repeat(20_000), `<<${"a".repeat(100_000)}$`, "A=x ".repeat(20_000), "((".repeat(20_000)]) {
    const start = performance.now(); opened(command);
    assert.ok(performance.now() - start < 1_000, `read in one go: ${command.slice(0, 12)}`);
  }
});
test("submission receipts distinguish authored work from mentions, reads, failures and dry runs", () => {
  const created = shell("cd /scratch/wt2a; gt submit --no-interactive --publish 2>&1 | tail -8", `feature: ${url(2)} (created)\nView your PR at ${url(2)}`);
  assert.deepEqual(submittedPrs([created], "root", "example/app"), [{ repo: "example/app", number: 2, agentId: "root", branch: "feature" }]);
  assert.equal(submittedPrs([shell("gt submit --publish", `View your PR at ${url(3)}`)], "root", "example/app")[0].number, 3, "truncated submit output still has a receipt");
  assert.equal(submittedPrs([shell("cd /scratch; gh pr create --title Change", "https://github.com/example/app/pull/4")], "root", "example/app")[0].number, 4);
  for (const item of [
    { type: "assistant_message", text: url(2) },
    shell("cat docs/pr-example.md", `feature: ${url(2)} (created)`),
    shell("gh pr view 2", url(2)),
    shell("cat 'quoted; gt submit'", `feature: ${url(2)} (created)`),
    shell(String.raw`python -c "print(\"; gt submit\")"`, `feature: ${url(2)} (created)`),
    shell("cat file # gt submit", `feature: ${url(2)} (created)`), shell("gt submit --help", `View your PR at ${url(2)}`),
    shell("gt submit --dry-run", `feature: ${url(2)} (created)`),
    shell("printf 'gt submit'", `feature: ${url(2)} (created)`),
    shell("gt submit", `feature: ${url(2)} (created)`, { status: "failed" }),
    shell("gt submit", `feature: ${url(2)} (created)`, { error: { message: "Unknown result" } }),
    shell("gt submit", "feature: https://app.graphite.com/github/pr/other/repo/2 (created)"),
    shell("gt submit", `feature: ${url(2)}fake (created)`),
  ]) assert.deepEqual(submittedPrs([item], "root", "example/app"), [], JSON.stringify(item));
  assert.equal(submittedPrs([shell(`cd /scratch; gt submit --publish; echo PR=2; printf 'footer'`, `feature: ${url(2)} (created)\nPR=2`)], "root", "example/app")[0].number, 2);
  assert.deepEqual(submittedPrs([created], "root", null), []);
  assert.deepEqual(extractHistory([{ type: "assistant_message", text: url(2) }]).candidates, ["example/app#2"], "current Graphite domain also appears as a candidate, without ownership");
});

test("a token or another variable set for the command alone doesn't hide a submission", () => {
  const link = "https://github.com/example/app/pull/4";
  for (const command of ["GH_TOKEN=$(gh auth token -u someone) gh pr create --draft", 'cd wt && GH_TOKEN="$(gh auth token)" timeout 60 gh pr create', "A=1 B='two words' gh pr create", "export A=$B; gh pr create"])
    assert.deepEqual([submittedPrs([shell(command, link)], "root", "example/app").length, openedPrs([shell(command, link)])], [1, ["example/app#4"]], command);
  for (const command of ["echo A=1 gh pr create", "A=1 echo gh pr create", "A=1 gh pr view 4", "X='gh pr create' cat notes"])
    assert.deepEqual([submittedPrs([shell(command, link)], "root", "example/app"), openedPrs([shell(command, link)])], [[], []], command);
  const start = performance.now();
  openedPrs([shell(`A=${"$(x)".repeat(5_000)}${"B=$ ".repeat(5_000)}end`, link)]);
  assert.ok(performance.now() - start < 1_000, "a long command is read in one go");
});

test("what a call opened: any repository, never a PR it only updated or that was there before", () => {
  assert.deepEqual(openedPrs([shell("gt submit --stack", `low: ${url(2)} (updated)\nhigh: ${url(3)} (created)\nView your PR at ${url(3)}`)]), ["example/app#3"]);
  assert.deepEqual(openedPrs([shell("gh pr create", "https://github.com/Example/Other/pull/9\n"), shell("glab mr create", "!18 Title (branch)\nhttps://gitlab.com/Group/Sub/app/-/merge_requests/18")]), ["Example/Other#9", "gitlab.com/group/sub/app#18"]);
  assert.deepEqual(openedPrs([shell("gh pr create || true", 'a pull request for branch "x" into branch "main" already exists:\nhttps://github.com/example/app/pull/4')]), []);
  assert.deepEqual(openedPrs([shell("gh pr create", "https://github.com/example/app/pull/4", { status: "failed" }), { type: "assistant_message", text: url(2) }]), []);
});

test("the end of a turn keeps the PRs it opened on the open tasks its agent has, and reads nothing for anyone else", async () => {
  const task = (id: string, workingAgentId: string, patch = {}) => ({ id, title: id, status: "working" as const, afterPrs: [], evidence: "", enable_follow_up: false, revision: 0, workingAgentId, ...patch });
  const w = workspace({ id: "kiln", mainAgentId: "lead", obligations: [task("a", "potter"), task("b", "glazer", { linked: [{ agentId: "potter", title: null, at: "2026-12-25T09:00:00Z" }] }), task("c", "glazer"), task("d", "potter", { status: "done" })] });
  let reads = 0, writes = 0;
  const store = { snapshot: async () => structuredClone({ version: 1, workspaces: [w] }), mutateWorkspace: async (_id: string, work: (x: typeof w) => unknown) => { writes++; return work(w); } } as never;
  const opens = (...n: number[]) => async () => { reads++; return n.map(x => shell("gh pr create", `https://github.com/example/app/pull/${x}`)); };
  const kept = () => w.obligations.map(o => o.opened ?? []);
  await noteOpened(store, "lead", opens(1)); await noteOpened(store, "stranger", opens(1));
  assert.deepEqual([reads, writes], [0, 0]);
  await noteOpened(store, "potter", opens());
  assert.deepEqual([reads, writes], [1, 0], "a turn that opened nothing writes nothing");
  await noteOpened(store, "potter", opens(4)); await noteOpened(store, "potter", opens(4, 5));
  assert.deepEqual(kept(), [["example/app#4", "example/app#5"], ["example/app#4", "example/app#5"], [], []]);
  await noteOpened(store, "glazer", opens(...Array.from({ length: OPENED_MAX + 3 }, (_, i) => 100 + i)));
  assert.deepEqual([kept()[2]!.length, kept()[2]!.at(-1)], [OPENED_MAX, `example/app#${102 + OPENED_MAX}`]);
  w.enable_tracking = false; reads = 0;
  await noteOpened(store, "potter", opens(6));
  assert.equal(reads, 0, "a workspace nobody follows");
});

test("PRs submitted from a real secondary worktree are discovered after the workspace branch merged and its original owner disappeared", async t => {
  const root = await tempDir(t, "follow-cross-worktree-");
  const exec = promisify(execFile); const git = (...args: string[]) => exec("git", ["-C", root, ...args]);
  await git("init", "-b", "workspace-branch"); await git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-m", "Fixture");
  const secondary = join(root, "scratch", "wt2a"); await git("worktree", "add", "-b", "new-bottom", secondary);
  const w = workspace({ mainAgentId: "old-owner", prs: [pr({ snapshot: snapshot({ state: "MERGED", headBranch: "workspace-branch" }) })] });
  const a = { id: "current-root", workspaceId: w.id, labels: {}, archivedAt: null, lastUserMessageAt: "new-turn", status: "running", createdAt: "2026-01-01" } as Agent;
  let calls = 0; let items = [shell(`cd ${secondary}; gt submit --no-interactive --publish`, `new-bottom: ${url(2)} (created)\nnew-top: ${url(3)} (created)` )];
  const client = {
    fetchAgents: async () => ({ entries: [{ agent: a }, { agent: { ...a, id: "child", labels: { "paseo.parent-agent-id": a.id } } }], pageInfo: { hasMore: false } }),
    fetchWorkspaces: async () => ({ entries: [{ id: w.id, name: w.title, projectId: "project" }], pageInfo: { hasMore: false } }),
    listProjects: async () => ({ projects: [{ projectId: "project", projectKey: "remote:github.com/example/app", projectKind: "git" }] }),
    fetchAgentTimeline: async (id: string) => { assert.equal(id, a.id); calls++; return { entries: items.map((item, seqStart) => ({ item, seqStart })), hasOlder: false, error: null, gap: false, staleCursor: false }; },
  } as unknown as Daemon;
  const gateway = new PaseoGateway((async work => work(client)) as typeof withDaemon);
  const state = { version: 1 as const, workspaces: [w] };
  applyDiscovery(state, await gateway.discover(state), clock);
  assert.equal((await git("branch", "--show-current")).stdout.trim(), "workspace-branch");
  assert.equal((await exec("git", ["-C", secondary, "branch", "--show-current"])).stdout.trim(), "new-bottom");
  assert.deepEqual(w.prs.map(p => p.number), [1, 2, 3]); assert.equal(w.mainAgentId, "current-root", "the live root takes over from the vanished owner");
  assert.deepEqual(w.contributorAgentIds ?? [], []); assert.ok(w.prs.slice(1).every(p => p.registeredAgentId === a.id));
  applyDiscovery(state, await gateway.discover(state), clock); assert.equal(calls, 1); assert.equal(w.prs.length, 3);
  items = [...items, shell(`cd ${secondary}; gh pr create --title Another`, "https://github.com/example/app/pull/4")];
  gateway.markDirty(a.id); applyDiscovery(state, await gateway.discover(state), clock);
  assert.deepEqual(w.prs.map(p => p.number), [1, 2, 3, 4]); assert.equal(calls, 2);
});

test("automatic receipts preserve exclusions, explicit registrations and another workspace's ownership", () => {
  const w = workspace({ completion: { summary: "Old work finished", declaredAt: new Date(clock).toISOString() }, excludedStacks: [{ name: "Excluded", reason: "Not ours", excludedAt: "then", prs: [pr({ key: "example/app#3", number: 3 })], obligations: [] }] });
  const other = workspace({ id: "other", prs: [pr({ key: "example/app#4", number: 4 })] });
  const state = { version: 1 as const, workspaces: [w, other] };
  applyDiscovery(state, [{ id: w.id, title: w.title, mainAgentId: w.mainAgentId, messageAt: null, submissions: [1, 2, 3, 4].map(number => ({ repo: "example/app", number, agentId: "root", branch: "new" })) }], clock);
  assert.deepEqual(w.prs.map(p => p.number), [1, 2]); assert.equal(w.prs[0].registeredAgentId, undefined); assert.equal(w.completion, null);
  w.prs[1].snapshot = snapshot({ headBranch: "bottom", base: "main" });
  w.prs.push(pr({ key: "example/app#5", number: 5, discoveredFromSubmission: true, stack: "top", snapshot: snapshot({ headBranch: "top", base: "bottom" }) }));
  reconcileSubmittedStacks(w); assert.equal(w.prs.at(-1)!.parent, "example/app#2"); assert.equal(w.prs.at(-1)!.stack, "bottom");
  w.prs.at(-1)!.discoveredFromSubmission = false; w.prs.at(-1)!.stack = "Explicit"; w.prs.at(-1)!.parent = null;
  reconcileSubmittedStacks(w); assert.equal(w.prs.at(-1)!.stack, "Explicit"); assert.equal(w.prs.at(-1)!.parent, null);
});

test("the worker reads what a turn opened before it lets go of an agent in none of its workspaces", async () => {
  const source = await readFile(new URL("../index.server.ts", import.meta.url), "utf8");
  const end = source.slice(source.indexOf("const settled = stoppedPrompts.turnEnded(event.agent.id"));
  const noted = end.indexOf("await noteOpened(store, event.agent.id, turnRead)"), gone = end.indexOf("if (!agentTrackedWorkspace(await store.snapshot(), event.agent.id))");
  assert.ok(noted > 0 && noted < gone, "a helper that opened a PR is usually in none");
  assert.match(end.slice(0, noted), /const turnRead = \(\) => inboxDirectory\.turnItems!\(event\.agent\.id, /, "from this turn's one read");
});
