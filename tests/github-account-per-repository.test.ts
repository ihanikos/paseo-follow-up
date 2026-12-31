// Whose a repository's reads and writes are, when several GitHub accounts are signed in (invariant 394): kept for each
// repository, and a write goes out once, as the first account in order that can see it. Every name is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { GithubAuthError, KEPT_MAX, PIN_REPROBE_MS, UnsettledError, ghRun, httpApi } from "../server/github-api";
import { Github, GithubWriteError, ghWriteEnvironment } from "../server/github";
import { PrReviews } from "../server/pr-review";
import { QueueReads, type QueuedPr } from "../server/queue-reads";
import { checkedApi } from "./support/checked-graphql";
import { tempDir, trackPersistence } from "./support/store-temp-dir";

const REPLY = "mutation($thread: ID!) { resolveReviewThread(input: { threadId: $thread }) { thread { id isResolved } } }";
const ONLY = { "acme/app": ["alice"], "acme/ops": ["carol"], "acme/both": ["alice", "carol"] };
type Sees = Record<string, string[]>;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** GitHub with `sees`: who can see which repository. `sent`: every request, as `account what`. */
function github(sees: Sees, accounts = ["alice", "carol"]) {
  const sent: string[] = [], state = { now: 1_000_000, sees, down: new Map<string, () => Response | never>(), noToken: new Set<string>() };
  const api = httpApi({
    setup: null, env: {}, base: "http://github.test", now: () => state.now, log: () => {},
    status: async () => accounts.map(a => `Logged in to github.com account ${a} (keyring)`).join("\n"),
    tokens: Object.assign(async () => "t-active", { unmapped: async () => true }),
    accountToken: async account => { if (state.noToken.has(account!)) throw new GithubAuthError("gh gave no token", true); return `t-${account}`; },
    request: (async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
      const who = init.headers.authorization!.replace("bearer t-", ""), path = new URL(url).pathname;
      const may = (repo: string) => accounts.length < 2 || !!state.sees[repo]?.includes(who);
      if (path === "/graphql") {
        const { query, variables } = JSON.parse(init.body!) as { query: string; variables: Record<string, string> };
        const write = query.startsWith("mutation"), aliased = [...query.matchAll(/(r\d+):repository\(owner:"([^"]+)",name:"([^"]+)"\)/g)];
        sent.push(`${who} ${write ? "write" : aliased.length ? aliased.map(m => `${m[2]}/${m[3]}`).join("+") : `${variables.owner}/${variables.name}`}`);
        if (write) return may(variables.thread!) ? json(200, { data: { done: who } }) : json(200, { data: null, errors: [{ type: "NOT_FOUND", message: "no such node" }] });
        if (aliased.length) { const gone = aliased.filter(m => !may(`${m[2]}/${m[3]}`)); return json(200, { data: Object.fromEntries(aliased.map(m => [m[1], gone.includes(m) ? null : {}])), ...(gone.length ? { errors: gone.map(m => ({ type: "NOT_FOUND", path: [m[1]] })) } : {}) }); }
        return may(`${variables.owner}/${variables.name}`) ? json(200, { data: { repository: {} } }) : json(200, { data: { repository: null }, errors: [{ type: "NOT_FOUND" }] });
      }
      const repo = path.split("/").slice(2, 4).join("/"); sent.push(`${who} ${init.method === "GET" ? "" : "write "}${repo}`);
      const down = state.down.get(who); if (down) return down();
      return may(repo) ? json(200, { by: who }) : json(404, { message: "Not Found" });
    }) as unknown as typeof fetch,
  });
  const read = (repo: string) => api.rest(repo, `repos/${repo}/pulls/1`) as Promise<{ by: string }>;
  /** The account a gh CLI write (merge, review request) runs as. */
  const writes = async (repo: string) => (await ghWriteEnvironment(repo, r => api.tokenFor(r), {})).GH_TOKEN!.replace("t-", "");
  const since = async (fn: () => unknown) => { sent.length = 0; await fn(); return [...sent]; };
  return { api, sent, state, read, writes, since };
}

test("one owner, a repository only alice sees and one only carol sees: read and written in turn, with no wait and no refused read", async () => {
  const g = github(ONLY);
  await g.read("acme/app"); await g.read("acme/ops");
  assert.deepEqual(await g.since(async () => {
    for (let i = 0; i < 3; i++) {
      assert.equal((await g.read("acme/app")).by, "alice"); assert.equal((await g.read("acme/ops")).by, "carol");
      assert.equal(await g.writes("acme/app"), "alice"); assert.equal(await g.writes("acme/ops"), "carol");
    }
  }), ["alice acme/app", "carol acme/ops", "alice acme/ops", ...["alice acme/app", "carol acme/ops"], ...["alice acme/app", "carol acme/ops"]],
  "each read goes straight to its account; the first write as carol first asks whether alice can see the repository, once");
});

test("a repository both can see: written as alice, also when the last account read with was carol, and read as alice from then on", async () => {
  const g = github(ONLY);
  await g.read("acme/ops"); assert.equal((await g.read("acme/both")).by, "carol", "the owner's last account is the first guess");
  assert.deepEqual(await g.since(async () => assert.equal(await g.writes("acme/both"), "alice")), ["alice acme/both"]);
  assert.deepEqual(await g.since(async () => { await g.read("acme/both"); await g.writes("acme/both"); }), ["alice acme/both"]);
  // A thread's reply or resolve goes over the same client, and so does an issue report's POST.
  const h = github(ONLY); await h.read("acme/ops"); await h.read("acme/both");
  assert.deepEqual(await h.since(() => h.api.graphql("acme/both", REPLY, { thread: "acme/both" })), ["alice acme/both", "alice write"]);
  const i = github(ONLY); await i.read("acme/ops"); await i.read("acme/both");
  assert.deepEqual(await i.since(() => i.api.send("acme/both", "POST", "repos/acme/both/issues", {})), ["alice acme/both", "alice write acme/both"]);
});

test("a write is never tried again as another account", async () => {
  const g = github({ ...ONLY }); await g.read("acme/both"); g.state.sees["acme/both"] = ["carol"];
  const reply = await g.since(async () => assert.equal((await g.api.graphql("acme/both", REPLY, { thread: "acme/both" })).errors[0].type, "NOT_FOUND"));
  assert.deepEqual(reply, ["alice write"]);
  assert.deepEqual(await g.since(async () => assert.equal((await g.api.send("acme/both", "POST", "repos/acme/both/issues", {})).status, 404)), ["alice write acme/both"]);
});

test("a write waits for GitHub's own answer on who can see the repository: none goes out on a limit, no network, no token or no account", async () => {
  const cases: [string, (g: ReturnType<typeof github>) => void, RegExp][] = [
    ["a limit", g => g.state.down.set("alice", () => new Response("{}", { status: 403, headers: { "retry-after": "60" } })), /Couldn't check which GitHub account can see acme\/both: .*Nothing was sent/],
    ["no network", g => g.state.down.set("alice", () => { throw new Error("fetch failed"); }), /fetch failed.*Nothing was sent/],
    ["no token from gh", g => g.state.noToken.add("alice"), /gh gave no token.*Nothing was sent/],
    ["nobody sees it", g => { g.state.sees = {}; }, /^None of the GitHub accounts signed in here can see acme\/both\. Nothing was sent\.$/],
  ];
  for (const [name, set, says] of cases) {
    const g = github({ ...ONLY }); set(g);
    await assert.rejects(g.api.graphql("acme/both", REPLY, { thread: "acme/both" }), (e: Error) => e instanceof UnsettledError && says.test(e.message), name);
    assert.ok(!g.sent.some(s => /write/.test(s)), `${name}: nothing was sent`);
  }
  // A login GitHub refuses is one that doesn't work here: the next account that can see it writes.
  const g = github(ONLY); g.state.down.set("alice", () => json(401, {})); assert.equal(await g.writes("acme/both"), "carol");
});

test("a repository settled before keeps its account while an earlier one can't answer, and is asked about again at the next write", async () => {
  const limited = () => new Response("{}", { status: 403, headers: { "retry-after": "60" } });
  const failures: [string, (g: ReturnType<typeof github>) => void][] = [
    ["a limit", g => g.state.down.set("alice", limited)], ["no network", g => g.state.down.set("alice", () => { throw new Error("fetch failed"); })],
  ];
  const send = (g: ReturnType<typeof github>) => g.since(() => g.api.graphql("acme/ops", REPLY, { thread: "acme/ops" }));
  for (const [name, set] of failures) {
    const g = github({ ...ONLY }); await g.read("acme/ops");
    assert.deepEqual(await send(g), ["alice acme/ops", "carol write"]);
    g.state.now += 11 * 60_000; set(g);
    assert.deepEqual(await send(g), ["alice acme/ops", "carol write"], `${name}: goes out as carol, once`);
    // Two minutes on, well inside PIN_REPROBE_MS: the failed look didn't count, so alice is asked again.
    g.state.now += 2 * 60_000; g.state.down.clear(); g.state.sees["acme/ops"] = ["alice", "carol"];
    assert.deepEqual(await send(g), ["alice acme/ops", "alice write"], `${name}: alice can see it now`);
  }
  // gh without a token for alice: her cached one was refused, and gh gives no other.
  const t = github({ ...ONLY }); await t.read("acme/ops"); await send(t);
  t.state.now += 11 * 60_000; t.state.noToken.add("alice"); t.state.down.set("alice", () => json(401, {}));
  assert.deepEqual(await send(t), ["alice acme/ops", "carol write"]);
  // Only read as carol, never settled: a guess, so nothing goes out.
  const g = github({ ...ONLY }); await g.read("acme/ops"); g.state.now += 11 * 60_000; g.state.down.set("alice", limited); g.state.now += 60_000;
  assert.deepEqual(await g.since(() => assert.rejects(g.api.graphql("acme/ops", REPLY, { thread: "acme/ops" }), UnsettledError)), ["alice acme/ops"]);
});

test("a merge whose account can't be told says that nothing was sent, not that GitHub may have it", async () => {
  const github = new Github(async () => { throw new UnsettledError("None of the GitHub accounts signed in here can see acme/app. Nothing was sent."); });
  await assert.rejects(github.retarget({ repo: "acme/app", number: 7 }, "main"), (e: GithubWriteError) => e instanceof GithubWriteError && !e.uncertain && /can see acme\/app/.test(e.message));
});

test("one account, or one that sees everything: no request more than the reads themselves", async () => {
  const repos = ["acme/app", "acme/ops", "acme/both", "globex/site"];
  const all = Object.fromEntries(repos.map(r => [r, ["alice", "carol"]]));
  for (const [accounts, who] of [[["alice"], "active"], [["alice", "carol"], "alice"]] as const) {
    const g = github(all, [...accounts]);
    assert.deepEqual(await g.since(async () => { for (let i = 0; i < 2; i++) for (const r of repos) { await g.read(r); assert.equal(await g.writes(r), "alice"); } }), [...repos, ...repos].map(r => `${who} ${r}`));
    assert.deepEqual(g.api.groups!(repos), [repos], "their pull requests still share a query");
  }
  // An owner's repositories only carol sees: alice is asked about the first, as before, not about each.
  const g = github({ "acme/a": ["carol"], "acme/b": ["carol"], "acme/c": ["carol"] });
  assert.deepEqual(await g.since(async () => { for (const r of ["a", "b", "c"]) await g.read(`acme/${r}`); }), ["alice acme/a", "carol acme/a", "carol acme/b", "carol acme/c"]);
});

test("a repository nobody can see costs one read until the accounts are due again, and what is kept has a bound", async () => {
  const g = github({}); const gone = () => g.read("acme/gone").catch(() => undefined);
  assert.equal((await g.since(gone)).length, 2);
  assert.equal((await g.since(async () => { await gone(); await gone(); })).length, 2);
  g.state.now += PIN_REPROBE_MS; assert.equal((await g.since(gone)).length, 2);
  const h = github({ "acme/ops": ["carol"], ...Object.fromEntries(Array.from({ length: KEPT_MAX }, (_, i) => [`acme/r${i}`, ["alice"]])) });
  await h.read("acme/ops"); for (let i = 0; i < KEPT_MAX; i++) await h.read(`acme/r${i}`);
  assert.deepEqual(await h.since(() => h.read("acme/ops")), ["alice acme/ops", "carol acme/ops"], "the one kept longest ago was let go, and is found again");
});

test("queries over several repositories: one for each account, and one that came back empty is asked by itself", async () => {
  const g = github(ONLY); const repos = Object.keys(ONLY);
  const pass = async () => { for (const group of g.api.groups!(repos)) await g.api.batch!(group, `query{${group.map((r, i) => `r${i}:repository(owner:"${r.split("/")[0]}",name:"${r.split("/")[1]}"){id}`).join(" ")}}`); };
  assert.deepEqual(await g.since(pass), ["alice acme/app+acme/ops+acme/both"]);
  assert.deepEqual(await g.since(pass), ["alice acme/app+acme/both", "alice acme/ops", "carol acme/ops"]);
  assert.deepEqual(await g.since(pass), ["alice acme/app+acme/both", "carol acme/ops"]);
});

test("the queue's read asks for each account's repositories apart", async () => {
  const asked: string[][] = [];
  const api = checkedApi({ graphql: async () => ({}), groups: (repos: string[]) => repos.map(r => [r]), batch: async (repos: string[]) => { asked.push(repos); return { data: {} }; } });
  const prs = ["acme/app", "acme/ops"].map((repo, i) => ({ repo, number: i + 1, head: "a1", base: "main", labels: ["queue"], queue: { kind: "label", label: "queue" }, state: { state: "queued" } }) as unknown as QueuedPr);
  await new QueueReads(api, { tracked: async () => prs, waited: () => new Map(), resting: () => false, spent: () => {} }, () => 1_000_000).tick();
  assert.deepEqual(asked, [["acme/app"], ["acme/ops"]]);
});

test("a review is read to be sent only once it is settled whose it is", async t => {
  const order: string[] = [];
  const dir = await tempDir(t, "review-as-");
  const reviews = trackPersistence(dir, new PrReviews({ dir, settle: async repo => { order.push(`settle ${repo}`); },
    graphql: checkedApi({ graphql: async () => { order.push("read"); throw new Error("stop here"); } }).graphql }));
  await assert.rejects(reviews.act({ key: "acme/both#3", op: "submit", event: "comment", summary: "Looks good" } as never, "developer" as never));
  assert.deepEqual(order.slice(0, 2), ["settle acme/both", "read"]);
});

/** A computer whose gh renews its logins: each renewal ends the token before. `gh`: what it was asked, in turn. */
function renewing(accounts = ["alice"]) {
  const r = { accounts, active: accounts[0]!, turn: 1, gh: [] as string[], sent: [] as string[], gives: true };
  const give = (who: string) => { r.gh.push(who); if (!r.gives || !r.accounts.includes(who)) throw new GithubAuthError(`No GitHub token for ${who}`, true); return `${who} ${r.turn}`; };
  const api = httpApi({
    setup: null, env: {}, base: "http://github.test", log: () => {}, status: async () => r.accounts.map(a => `Logged in to github.com account ${a} (keyring)`).join("\n"),
    tokens: Object.assign(async () => give(r.active), { unmapped: async () => true }), accountToken: async account => give(account ?? r.active),
    request: (async (_url: string, init: { headers: Record<string, string> }) => { const token = init.headers.authorization!.replace("bearer ", ""); r.sent.push(token); return token.endsWith(` ${r.turn}`) ? json(200, { data: {} }) : json(401, {}); }) as unknown as typeof fetch,
  });
  return Object.assign(r, { api, read: () => api.rest("acme/app", "repos/acme/app/pulls/1") });
}

test("a gh CLI write gets the login gh has now, not the one the last read used", async () => {
  for (const accounts of [["alice"], ["alice", "carol"]]) {
    const r = renewing(accounts); await r.read(); r.turn = 2;
    assert.equal((await ghWriteEnvironment("acme/app", repo => r.api.tokenFor(repo), {})).GH_TOKEN, "alice 2");
    r.turn = 3; assert.equal(await r.api.tokenFor("acme/app"), "alice 3", "asked again for the next one");
  }
  const r = renewing(); await r.read(); r.gh.length = 0;
  assert.deepEqual([await Promise.all([1, 2, 3].map(() => r.api.tokenFor("acme/app"))), r.gh], [["alice 1", "alice 1", "alice 1"], ["alice"]], "three at once share one question");
});

test("a write is one account's by name: another one signed in on the computer meanwhile never stands in, and no login means nothing is sent", async () => {
  const r = renewing(); await r.read();
  r.accounts = ["alice", "bob"]; r.active = "bob";
  assert.equal(await r.api.tokenFor("acme/app"), "alice 1");
  r.turn = 2; r.sent.length = 0; await r.api.graphql("acme/app", REPLY, { thread: "acme/app" });
  assert.deepEqual(r.sent, ["alice 1", "alice 2"], "a refused token is asked for once more, as the same account");
  r.accounts = ["bob"];
  await assert.rejects(r.api.tokenFor("acme/app"), (e: Error) => e instanceof UnsettledError && /alice.*Nothing was sent/.test(e.message));
  assert.equal(await r.api.tokenFor("acme/app"), "bob 2", "alice signed out: the next write asks who is signed in now");
  r.gives = false; r.sent.length = 0;
  await assert.rejects(r.api.tokenFor("acme/app"), UnsettledError); r.gives = true;
  assert.deepEqual([await r.api.tokenFor("acme/app"), r.sent], ["bob 2", []], "no answer isn't kept");
});

test("waiting for gh ends in time also when gh won't be stopped, as while it renews a login", async t => {
  const dir = await tempDir(t as never, "gh-renews-"), bin = join(dir, "gh");
  await writeFile(bin, "#!/bin/sh\ntrap '' TERM\ni=0; while [ $i -lt 40 ]; do sleep 0.1; i=$((i+1)); done\necho late\n", { mode: 0o755 });
  const at = Date.now();
  await assert.rejects(ghRun(bin, ["auth", "token"], { PATH: process.env.PATH }, 200), (e: { killed?: boolean }) => e.killed === true);
  assert.ok(Date.now() - at < 3_000, `${Date.now() - at} ms`);
});
