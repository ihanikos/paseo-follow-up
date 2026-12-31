import test from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, readdir, readFile, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { OPENED_FILE, OPENER_KEPT_MS, OPENERS_FILE, PrOpeners } from "../server/pr-openers";
import { onHandedTask, openedPrs, submittedPrs, reconcileSubmittedStacks } from "../server/submissions";
import { submitsPrs } from "../shared/opened-prs.mjs";
import { PaseoGateway, type Daemon, type Agent, type withDaemon } from "../server/daemon";
import { applyDiscovery, extractHistory } from "../server/discovery";
import { workspace, pr, snapshot, clock } from "./fixtures";
import { Store } from "../server/store";
import { rm, tempDir, testStore, trackPersistence } from "./support/store-temp-dir";

// The hook reads stdin unless told it is being imported.
process.env.FOLLOW_UP_HOOK_IMPORT = "1";
const { openedBy } = await import("../server/agent-hook.mjs" as string) as { openedBy: (tool: string, input: unknown, response: unknown) => string[] };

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

test("a link that may be another PR's credits nobody", () => {
  const at = (n: number) => `https://github.com/example/app/pull/${n}\n`, opened = (command: string, output = at(4)) => openedPrs([shell(command, output)]);
  for (const command of [
    // The line that says the PR was there already is cut off, or hidden and another command names it.
    "gh pr create --fill 2>&1 | tail -1", "gh pr create --fill 2>&1 | tail -n 1", "gh pr create --fill |& grep -o 'https.*'", "(gh pr create --fill 2>&1) | tail -1", 'echo "$(gh pr create 2>&1)" | tail -1', "U=$(gh pr create 2>&1 | tail -1); echo $U",
    "gh pr create --fill 2>/dev/null || gh pr view --json url -q .url", "gh pr create 2>/dev/null || cat url.txt", "gh pr create 2>/dev/null; gh pr view --json url -q .url", "glab mr create | tail -1",
  ]) assert.deepEqual(opened(command), [], command);
  assert.deepEqual(opened("gh pr create --fill && cat links.txt", at(4) + at(7)), []);
  assert.deepEqual(opened("gh pr create -R example/app; gh pr create -R example/app", at(4) + at(7)), ["example/app#4", "example/app#7"]);
  for (const command of ["gh pr create --fill 2>&1 | tail -3", "gh pr create | tee out.txt | cat", "gh pr create || exit 1", "gh pr create || true", "git log | head -1; gh pr create", 'B=$(git log | head -1) && gh pr create --title "$B"', "gh pr create 2>&1; echo done"])
    assert.deepEqual(opened(command), ["example/app#4"], command);
});

test("who opened a PR is kept beside the workspaces, first one said, and put on the PR whenever it gets registered", async t => {
  const dir = await tempDir(t, "follow-openers-"); await mkdir(join(dir, "hook-state"));
  let now = clock;
  const openers = () => trackPersistence(dir, new PrOpeners(dir, () => now)), first = openers();
  const created = (n: number) => shell("gh pr create", `https://github.com/Example/App/pull/${n}`);
  await first.read("potter", [created(4), created(5)]); await first.read("glazer", [created(5)]);
  // The hook's lines: any agent, GitLab too, and a torn one costs only itself.
  await writeFile(join(dir, "hook-state", OPENED_FILE), `${JSON.stringify({ a: "thrower", l: ["https://github.com/example/app/pull/6", "https://gitlab.com/Group/app/-/merge_requests/7"] })}\n{"a":"thr`);
  const w = workspace({ id: "kiln", mainAgentId: "lead", prs: [4, 5, 6, 8].map(n => pr({ key: `example/app#${n}`, number: n, registeredAgentId: "lead", snapshot: snapshot() })) });
  const off = workspace({ id: "off", enable_tracking: false, prs: [pr({ key: "example/app#4", number: 4 })] });
  const stamp = (o: PrOpeners) => o.stamp({ workspaces: [w, off] }, async (id, work) => work([w, off].find(x => x.id === id)!));
  assert.equal(await stamp(first), true);
  assert.deepEqual(w.prs.map(p => p.openedBy), ["potter", "potter", "thrower", undefined]); assert.equal(off.prs[0]!.openedBy, undefined);
  assert.equal(await stamp(first), false, "nothing new writes nothing");
  // Registered after a restart.
  await first.flush();
  w.prs.push(pr({ key: "gitlab.com/group/app#7", repo: "gitlab.com/group/app", number: 7, snapshot: snapshot() }));
  const second = openers(); await stamp(second); assert.equal(w.prs.at(-1)!.openedBy, "thrower");
  // Old ones go with the next write.
  now += OPENER_KEPT_MS + 1; await second.read("glazer", [created(9)]); await second.flush();
  assert.deepEqual(Object.keys(JSON.parse(await readFile(join(dir, OPENERS_FILE), "utf8"))), ["example/app#9"]);
});

test("two agents noted at the same moment are both kept, and the first one said stays", async t => {
  const dir = await tempDir(t, "follow-openers-"), o = trackPersistence(dir, new PrOpeners(dir, () => clock));
  await o.note("thrower", ["example/app#9"]); // the record is in memory from here
  await Promise.all([o.note("potter", ["example/app#1", "example/app#3"]), o.note("glazer", ["example/app#2", "example/app#3"])]);
  await o.flush();
  const kept = JSON.parse(await readFile(join(dir, OPENERS_FILE), "utf8")) as Record<string, { agentId: string }>;
  assert.deepEqual(Object.values(kept).map(x => x.agentId), ["thrower", "potter", "potter", "glazer"]);
});

test("only a missing record is an empty one: one that can't be read is never written over, and the hook's lines wait for it", async t => {
  const dir = await tempDir(t, "follow-openers-"), file = join(dir, OPENERS_FILE), lines = join(dir, "hook-state", OPENED_FILE); await mkdir(join(dir, "hook-state"));
  const kept = JSON.stringify({ "example/app#4": { agentId: "potter", at: clock } }), line = `${JSON.stringify({ a: "thrower", l: ["https://github.com/example/app/pull/6"] })}\n`;
  // A folder in its place: a read that fails with something else than "not there", as too many open files would.
  await mkdir(file); await writeFile(lines, line);
  const o = trackPersistence(dir, new PrOpeners(dir, () => clock));
  await assert.rejects(o.note("glazer", ["example/app#5"]), { code: "EISDIR" });
  await assert.rejects(o.take(), { code: "EISDIR" });
  assert.equal(await readFile(lines, "utf8"), line);
  await rmdir(file); await writeFile(file, kept);
  await o.note("glazer", ["example/app#4", "example/app#5"]); await o.take(); await o.flush();
  assert.deepEqual(Object.entries(JSON.parse(await readFile(file, "utf8")) as Record<string, { agentId: string }>).map(([k, v]) => [k, v.agentId]), [["example/app#4", "potter"], ["example/app#5", "glazer"], ["example/app#6", "thrower"]]);
  // Damaged for good: kept beside it, and a new one starts.
  await writeFile(file, '{"example/app#4":{"ag');
  const again = trackPersistence(dir, new PrOpeners(dir, () => clock)); await again.note("glazer", ["example/app#9"]); await again.flush();
  assert.deepEqual([Object.keys(JSON.parse(await readFile(file, "utf8"))), await readFile(`${file}.unread`, "utf8")], [["example/app#9"], '{"example/app#4":{"ag']);
});

// a-failed-read-is-not-nothing: the list was taken for empty, then deleted.
test("what the hook said is still there after a read of it failed", async t => {
  const dir = await tempDir(t, "follow-openers-"), hooks = join(dir, "hook-state"), lines = join(hooks, OPENED_FILE); await mkdir(hooks);
  const said = (agent: string, n: number) => `${JSON.stringify({ a: agent, l: [`https://github.com/example/app/pull/${n}`] })}\n`;
  await writeFile(lines, said("glazer", 4)); await chmod(lines, 0);
  if (await readFile(lines).then(() => true, () => false)) return t.skip("this user may read every file");
  const o = trackPersistence(dir, new PrOpeners(dir, () => clock));
  await assert.rejects(o.take(), /couldn't read .*EACCES/);
  // Said meanwhile: it waits behind the first, and neither is lost.
  await writeFile(lines, said("thrower", 5));
  for (const f of await readdir(hooks)) await chmod(join(hooks, f), 0o600);
  await o.take(); await o.take(); await o.flush();
  const kept = JSON.parse(await readFile(join(dir, OPENERS_FILE), "utf8")) as Record<string, { agentId: string }>;
  assert.deepEqual(Object.entries(kept).map(([k, v]) => [k, v.agentId]), [["example/app#4", "glazer"], ["example/app#5", "thrower"]]);
  assert.deepEqual(await readdir(hooks), []);
});

test("nothing-from-before-the-lock-is-kept: an opener the previous worker saved as it stopped is still there after the next one", async t => {
  const dir = await tempDir(t, "follow-openers-"), file = join(dir, OPENERS_FILE), save = (...n: number[]) => writeFile(file, JSON.stringify(Object.fromEntries(n.map(i => [`example/app#${i}`, { agentId: "potter", at: clock }]))));
  await save(4);
  const state = testStore(Store, dir, 20); state.awaitLock();
  const o = trackPersistence(dir, new PrOpeners(dir, () => clock));
  await assert.rejects(o.note("glazer", ["example/app#9"]), /nothing was saved/);
  await save(4, 5);
  const release = await state.lock();
  await o.note("glazer", ["example/app#5", "example/app#9"]); await o.flush();
  assert.deepEqual(Object.entries(JSON.parse(await readFile(file, "utf8")) as Record<string, { agentId: string }>).map(([k, v]) => [k, v.agentId]), [["example/app#4", "potter"], ["example/app#5", "potter"], ["example/app#9", "glazer"]]);
  await release();
});

test("a command without gh, gt or glab in it is never read letter by letter", () => {
  const command = (text: string) => ({ toString: () => text, get length(): number { throw new Error("read letter by letter"); } }) as unknown as string;
  assert.equal(submitsPrs(command("cat <<'E'\nthe high night light\nE\nnpm test")), null);
  assert.throws(() => submitsPrs(command("cd app && gh pr create")), /letter by letter/);
  assert.deepEqual(submitsPrs("cd app && gt submit"), { gh: false, gt: true, glab: false });
});

test("a turn is read at its end for the PRs it opened only for an agent on somebody's open task", () => {
  const task = (id: string, workingAgentId: string, patch = {}) => ({ id, title: id, status: "working" as const, afterPrs: [], evidence: "", enable_follow_up: false, revision: 0, workingAgentId, ...patch });
  const w = workspace({ id: "kiln", mainAgentId: "lead", obligations: [task("b", "glazer", { linked: [{ agentId: "potter", title: null, at: "2026-12-25T09:00:00Z" }] }), task("d", "thrower", { status: "done" })] });
  const on = (id: string) => onHandedTask({ workspaces: [w] }, id);
  assert.deepEqual(["lead", "stranger", "thrower", "glazer", "potter"].map(on), [false, false, false, true, true]);
  w.enable_tracking = false; assert.equal(on("potter"), false, "a workspace nobody follows");
});

test("the hook says which PRs a command opened when it runs, from each provider's own answer, and nothing else", () => {
  const link = "https://github.com/example/app/pull/4", make = { command: "GH_TOKEN=$(token) gh pr create --title 'Glaze'" };
  assert.deepEqual(openedBy("Bash", make, { stdout: `${link}\n`, stderr: "", interrupted: false }), [link]);
  assert.deepEqual(openedBy("shell", { command: ["bash", "-lc", make.command] }, JSON.stringify({ output: `${link}\n`, metadata: { exit_code: 0 } })), [link]);
  assert.deepEqual(openedBy("exec_command", { cmd: make.command }, `${link}\n`), [link]);
  for (const [tool, input, response] of [
    ["Bash", { command: "gh pr view 4" }, { stdout: link }], ["Read", make, { stdout: link }], ["Bash", make, { stdout: link, interrupted: true }],
    ["shell", make, { output: link, metadata: { exit_code: 1 } }], ["Bash", make, undefined], ["Bash", {}, null], ["Bash", make, { stdout: `a pull request already exists:\n${link}` }],
  ] as const) assert.deepEqual(openedBy(tool, input, response), []);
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
  const noted = end.indexOf("if (onHandedTask(now, event.agent.id)) await turnRead()"), gone = end.indexOf("if (!agentTrackedWorkspace(await store.snapshot(), event.agent.id))");
  assert.ok(noted > 0 && noted < gone, "a helper that opened a PR is usually in none");
  assert.match(end.slice(0, noted), /const turnRead = \(\) => inboxDirectory\.turnItems!\(event\.agent\.id, /, "from this turn's one read");
});
