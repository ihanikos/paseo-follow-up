import test from "node:test";
import assert from "node:assert/strict";
import { Github } from "../server/github";
import type { GithubApi } from "../server/github-api";
import { Forgejo, forgejoInstalled, forgejoSnapshot, forgejoPullSchema, FORGEJO_OPEN_READ_MS, FORGEJO_PLUGIN_ID, FORGEJO_UNAVAILABLE, type ForgejoCall } from "../server/forgejo";
import type { PluginCallResult } from "../server/call-plugin";
import { snapshotSchema } from "../shared/model";
import { prPresentation, checksState } from "../shared/pr-status";
import { checkedApi } from "./support/checked-graphql";
import { clock, pr, workspace } from "./fixtures";
import { testStore, tempDir } from "./support/store-temp-dir";
import { Store } from "../server/store";
import { Engine, type Gateway, type Runtime } from "../server/engine";
import { liveLine } from "../shared/attention";

// Invented data only: a Forgejo host at example.org, repository acme/app.
const REPO = "acme/app";
const forgejoPr = (number: number) => pr({ key: `${REPO}#${number}`, repo: REPO, number, snapshot: null });
const pull = (patch: Record<string, unknown> = {}) => ({
  title: "Add rate limits", url: `https://forgejo.example.org/${REPO}/pulls/42`, state: "open", head: "a".repeat(40),
  headBranch: "feat/limits", baseBranch: "main", mergeable: true,
  reviews: [{ user: "dana", state: "APPROVED" }],
  checks: [{ name: "build", state: "success" }, { name: "test", state: "success" }, { name: "lint", state: "success" }],
  checkState: "success", ...patch,
});

/** A GitHub that can't see the repository: GraphQL answers no repository (GitHub's 404 for a Forgejo repo). */
const notOnGithub = () => {
  const calls = { graphql: 0 };
  const api = checkedApi({ async graphql() { calls.graphql++; return { data: { repository: null } }; }, async rest() { return []; } } as unknown as GithubApi);
  return { api, calls };
};

const fakePlugin = (answer: (input: Parameters<ForgejoCall>[0]) => PluginCallResult<unknown>) => {
  const inputs: Parameters<ForgejoCall>[0][] = [];
  const call: ForgejoCall = async input => { inputs.push(input); return answer(input); };
  return { call, inputs };
};

test("a detail answer reads as a complete snapshot that passes the snapshot schema", () => {
  const { snapshot, error } = forgejoSnapshot(forgejoPullSchema.parse(pull({ state: "merged", mergedAt: "2026-01-01T09:00:00Z" })), new Date(clock).toISOString());
  assert.equal(error, null);
  assert.equal(snapshot.state, "MERGED");
  assert.equal(snapshot.complete, true);
  assert.equal(snapshot.checksSeen, 3);
  assert.equal(snapshot.reviewDecision, "APPROVED");
  assert.equal(snapshot.url, `https://forgejo.example.org/${REPO}/pulls/42`);
  assert.equal(snapshot.checksHead, "a".repeat(40));
  assert.doesNotThrow(() => snapshotSchema.parse(snapshot));
});

test("Forgejo Actions statuses map onto failed, running and passed", () => {
  const at = new Date(clock).toISOString();
  const failed = forgejoSnapshot(forgejoPullSchema.parse(pull({ checks: [{ context: "ci / test", status: "failure" }, { context: "ci / lint", status: "success" }] })), at).snapshot;
  assert.deepEqual(failed.failedChecks, ["ci / test"]);
  assert.equal(checksState(failed), "failed");
  const running = forgejoSnapshot(forgejoPullSchema.parse(pull({ checks: [{ name: "build", state: "pending" }] })), at).snapshot;
  assert.equal(checksState(running), "running");
  assert.equal(checksState(forgejoSnapshot(forgejoPullSchema.parse(pull()), at).snapshot), "passed");
  const conflicted = forgejoSnapshot(forgejoPullSchema.parse(pull({ mergeable: false })), at).snapshot;
  assert.equal(conflicted.conflict, true);
  const asked = forgejoSnapshot(forgejoPullSchema.parse(pull({ reviews: [{ user: "dana", state: "APPROVED" }, { user: "lee", state: "REQUEST_CHANGES", commit_id: "b".repeat(40) }] })), at).snapshot;
  assert.equal(asked.reviewDecision, "CHANGES_REQUESTED");
  assert.equal(asked.changesRequested?.by, "lee");
});

test("checks Forgejo couldn't read leave the status incomplete, never passed", () => {
  const { snapshot, error } = forgejoSnapshot(forgejoPullSchema.parse(pull({ checks: [], checkState: undefined, checksError: "statuses unavailable" })), new Date(clock).toISOString());
  assert.equal(snapshot.complete, false);
  assert.match(error!, /Forgejo checks unavailable/);
  assert.equal(prPresentation({ ...forgejoPr(42), snapshot, error } as never).label, "Status unavailable");
});

test("without paseo-forgejo installed nothing changes and the plugin is never called", async () => {
  const { api } = notOnGithub();
  const plain = new Github(undefined, undefined, undefined, api, () => clock);
  const before = await plain.observe([forgejoPr(42)]);
  const { api: api2 } = notOnGithub();
  const github = new Github(undefined, undefined, undefined, api2, () => clock);
  const plugin = fakePlugin(() => ({ status: "ok", value: pull() }));
  let listReads = 0;
  github.forgejo = new Forgejo(async () => { listReads++; return false; }, plugin.call, () => clock);
  const after = await github.observe([forgejoPr(42)]);
  assert.deepEqual(after.get(`${REPO}#42`), before.get(`${REPO}#42`), "the same observation as with no Forgejo reader");
  assert.equal(plugin.inputs.length, 0, "no call to a plugin that isn't installed");
  assert.equal(listReads, 1);
});

test("the plugin list is never read while GitHub reads every PR", async () => {
  const api = checkedApi({ async graphql() { return { data: { repository: null } }; }, async rest() { return []; } } as unknown as GithubApi);
  const github = new Github(undefined, undefined, undefined, api, () => clock);
  let listReads = 0;
  github.forgejo = new Forgejo(async () => { listReads++; return true; }, fakePlugin(() => ({ status: "ok", value: pull() })).call, () => clock);
  // A merged PR with a complete status is final: GitHub isn't asked and neither is Forgejo or the plugin list.
  await github.observe([pr({ snapshot: { ...pr().snapshot!, state: "MERGED" } })]);
  assert.equal(listReads, 0);
});

test("a PR GitHub can't read is read through paseo-forgejo, and its repository then skips GitHub", async () => {
  let now = clock;
  const { api, calls } = notOnGithub();
  const github = new Github(undefined, undefined, undefined, api, () => now);
  const plugin = fakePlugin(input => ({ status: "ok", value: pull({ url: `https://forgejo.example.org/${input.owner}/${input.repo}/pulls/${input.number}` }) }));
  github.forgejo = new Forgejo(async () => true, plugin.call, () => now);
  const first = (await github.observe([forgejoPr(42)])).get(`${REPO}#42`)!;
  assert.equal(first.error, null);
  assert.equal(first.snapshot!.state, "OPEN");
  assert.equal(first.snapshot!.complete, true);
  assert.equal(first.snapshot!.checksSeen, 3);
  assert.deepEqual(plugin.inputs, [{ owner: "acme", repo: "app", number: 42, kind: "pull", force: false }]);
  assert.equal(calls.graphql, 1);

  // Next pass: GitHub isn't asked again for this repository, and a background read keeps its pace.
  calls.graphql = 0;
  await github.observe([forgejoPr(42), forgejoPr(43)], { background: true });
  assert.equal(calls.graphql, 0, "a known Forgejo repository never goes to GitHub");
  assert.deepEqual(plugin.inputs.map(i => i.number), [42, 43], "42 is within its pace; 43 is new");
  now += FORGEJO_OPEN_READ_MS;
  await github.observe([forgejoPr(42)], { background: true });
  assert.equal(plugin.inputs.length, 3, "an open PR is read again once its pace is up");
  await github.observe([forgejoPr(42)], { background: true, fresh: new Set([`${REPO}#42`]) });
  assert.equal(plugin.inputs.at(-1)!.force, true, "a Refresh asks the plugin for a fresh read");
});

test("a failed plugin read keeps the known status; a removed plugin hands the repository back to GitHub", async () => {
  let answer: PluginCallResult<unknown> = { status: "ok", value: pull() };
  let installed = true;
  const { api, calls } = notOnGithub();
  const github = new Github(undefined, undefined, undefined, api, () => clock);
  github.forgejo = new Forgejo(async () => installed, async () => answer, () => clock);
  await github.observe([forgejoPr(42)]);
  answer = { status: "unknown", reason: "timeout", message: "timed out" };
  const kept = (await github.observe([forgejoPr(42)])).get(`${REPO}#42`)!;
  assert.equal(kept.snapshot!.state, "OPEN", "the known status stays");
  assert.equal(kept.error, FORGEJO_UNAVAILABLE);
  installed = false;
  calls.graphql = 0;
  await github.observe([forgejoPr(42)]);
  assert.equal(calls.graphql, 1, "with the plugin gone the repository is read on GitHub again");
});

test("an answer that isn't a pull request leaves GitHub's observation as it was", async () => {
  const { api } = notOnGithub();
  const github = new Github(undefined, undefined, undefined, api, () => clock);
  github.forgejo = new Forgejo(async () => true, async () => ({ status: "ok", value: { nothing: true } }), () => clock);
  const seen = (await github.observe([forgejoPr(42)])).get(`${REPO}#42`)!;
  assert.equal(seen.snapshot, null);
  assert.match(seen.error!, /unavailable/i);
});

test("installed means listed and on", () => {
  assert.equal(forgejoInstalled(null), false);
  assert.equal(forgejoInstalled([{ id: "other" }]), false);
  assert.equal(forgejoInstalled([{ id: FORGEJO_PLUGIN_ID, enabled: false }]), false);
  assert.equal(forgejoInstalled([{ id: FORGEJO_PLUGIN_ID, status: "error" }]), false);
  assert.equal(forgejoInstalled([{ id: FORGEJO_PLUGIN_ID, enabled: true, status: "running" }]), true);
});

test("GitHub off speaks only for a workspace with a PR on GitHub: all-Forgejo has no line, mixed and all-GitHub do", async t => {
  const root = await tempDir(t, "follow-forgejo-off-");
  const github2 = pr({ key: "example/app#2", number: 2, snapshot: null });
  const store = testStore(Store, root);
  await store.mutate(s => {
    s.workspaces.push(workspace({ id: "forgejo", prs: [forgejoPr(42), forgejoPr(43)] }));
    s.workspaces.push(workspace({ id: "mixed", prs: [forgejoPr(44), github2] }));
    s.workspaces.push(workspace({ id: "github", prs: [pr()] }));
  });
  let reads = 0;
  const github = new Github(undefined, undefined, undefined, checkedApi({ graphql: async () => { reads++; return {}; }, rest: async () => { reads++; return {}; } }), () => clock);
  github.setup = { current: async () => ({ on: false, off: "missing" }), writeOff: async () => "missing" } as unknown as Github["setup"];
  // paseo-forgejo knows acme/app and nothing on example/app.
  github.forgejo = new Forgejo(async () => true, async input => input.owner === "acme" ? { status: "ok", value: pull() } : { status: "unknown", reason: "error", message: "not found" }, () => clock);
  const runtime: Runtime = { busy: false, reason: null, archived: false };
  const gateway: Gateway = { prepareRecovery: async () => ({ agentId: "r", contextPath: "/r" }), observe: async () => runtime, send: async () => undefined, label: async () => undefined };
  await new Engine(store, github, gateway, () => clock).tick();
  const byId = new Map((await store.snapshot()).workspaces.map(w => [w.id, w]));
  assert.equal(reads, 0, "GitHub off: no GitHub read");
  const forgejoOnly = byId.get("forgejo")!;
  assert.equal(forgejoOnly.githubOff ?? null, null, "every PR is on Forgejo: no GitHub-off line");
  assert.ok(forgejoOnly.prs.every(p => p.snapshot?.complete), "its PRs are read through paseo-forgejo");
  assert.doesNotMatch(liveLine(forgejoOnly, clock).text ?? "", /GitHub not connected/);
  const mixed = byId.get("mixed")!;
  assert.equal(mixed.githubOff, "missing", "a GitHub PR beside Forgejo ones keeps the line");
  assert.ok(mixed.prs.find(p => p.repo === REPO)!.snapshot?.complete);
  assert.equal(byId.get("github")!.githubOff, "missing", "all-GitHub: the line as before");
  assert.match(liveLine(byId.get("github")!, clock).text ?? "", /GitHub not connected/);
});

test("a-map-by-id-forgets-what-is-gone: a PR no longer tracked leaves the Forgejo reader, a tracked one isn't read again", async t => {
  const store = testStore(Store, await tempDir(t, "forgejo-forgets-"));
  const { call, inputs } = fakePlugin(() => ({ status: "ok", value: pull({ state: "merged", mergedAt: "2026-01-01T09:00:00Z" }) }));
  const github = new Github(undefined, undefined, undefined, notOnGithub().api, () => clock);
  const reader = new Forgejo(async () => true, call, () => clock);
  github.forgejo = reader;
  const idle: Runtime = { busy: false, reason: "", archived: false };
  const gateway = { observe: async () => idle } as unknown as Gateway;
  await store.mutate(state => { state.workspaces = [workspace({ id: "w1", prs: [forgejoPr(1), forgejoPr(2)] }), workspace({ id: "w2", prs: [forgejoPr(3)] })]; });
  const engine = new Engine(store, github, gateway, () => clock);
  await engine.tick({ background: true });
  assert.equal(reader.held(), 3);
  const reads = inputs.length;
  await store.mutate(state => { state.workspaces[0]!.prs = [forgejoPr(1)]; state.workspaces[1]!.archived = true; });
  await engine.tick({ background: true });
  assert.equal(reader.held(), 1, "the PR taken off and the archived workspace's PR are dropped");
  assert.equal(inputs.length, reads, "and the merged PR still tracked isn't read again");
});
