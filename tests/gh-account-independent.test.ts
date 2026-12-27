import { test } from "node:test";
import assert from "node:assert/strict";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { checkedApi } from "./support/checked-graphql";
import { httpApi, ghTokens, ghAccountToken, PIN_REPROBE_MS } from "../server/github-api";
import { PrInbox, type PrInboxDeps } from "../server/pr-inbox";
import { ghWriteEnvironment } from "../server/github";

// Invariant 394 whose-prs-never-depend-on-the-active-gh-account: every account, fixture data only.
const NOW = Date.parse("2026-04-02T12:00:00Z");
const STATUS = "github.com\n  ✓ Logged in to github.com account ivy-home (keyring)\n  - Active account: true\n\n  ✓ Logged in to github.com account oak-work (keyring)\n  - Active account: false\n";
const TOKENS: Record<string, string> = { "ivy-home": "tok-ivy", "oak-work": "tok-oak" };

/** gh as the readers see it: `auth token` without --user answers whichever account is active right now. */
function gh(active: { login: string }) {
  return async (_bin: string, args: string[]) => {
    if (args[0] === "auth" && args[1] === "token") { const at = args.indexOf("--user"); return `${TOKENS[at >= 0 ? args[at + 1] : active.login]}\n`; }
    throw new Error(`unexpected gh ${args.join(" ")}`);
  };
}
const ENV = { HOME: "/nonexistent", GH_ACCOUNT_MAP: "/nonexistent/map", PATH: "/usr/bin" };

/** A fresh worker (the token caches start empty, as after a restart) reading `repo`: the token it sent. */
async function ownerRead(active: { login: string }, repo: string, access: Record<string, string[]> = {}) {
  const run = gh(active);
  const sent: string[] = [];
  const api = httpApi({
    tokens: ghTokens(ENV, run), accountToken: ghAccountToken(ENV, run), status: async () => STATUS, env: ENV, base: "https://github.test",
    request: (async (_url: string, init: RequestInit) => {
      const token = (init.headers as Record<string, string>).authorization.replace("bearer ", ""); sent.push(token);
      const owner = repo.split("/")[0]; const ok = !access[owner] || access[owner].includes(token);
      return { status: ok ? 200 : 404, ok, text: async () => JSON.stringify(ok ? { data: { ok: true } } : { message: "Not Found" }) };
    }) as unknown as typeof fetch,
  });
  const reply = await api.rest(repo, `repos/${repo}`).catch(e => e);
  return { sent, reply };
}

test("an owner no account map names reads as the same account whichever gh account is active", async () => {
  const active = { login: "ivy-home" };
  const before = await ownerRead(active, "pine-labs/site");
  active.login = "oak-work";
  const after = await ownerRead(active, "pine-labs/site");
  assert.deepEqual(after.sent, before.sent, "switching gh's active account changes nothing a reader sends");
});

test("an unmapped owner only one account can read is found by trying the accounts, never by which one is active", async () => {
  for (const login of ["ivy-home", "oak-work"]) {
    const { reply } = await ownerRead({ login }, "pine-labs/site", { "pine-labs": ["tok-oak"] });
    assert.deepEqual(reply, { data: { ok: true } }, `read with ${login} active`);
  }
});

test("a kept account that loses access heals: the repository is probed again in order, at most once per PIN_REPROBE_MS", async () => {
  const run = gh({ login: "ivy-home" });
  let now = NOW; let readers = ["tok-ivy"]; const sent: string[] = [];
  const api = httpApi({
    tokens: ghTokens(ENV, run), accountToken: ghAccountToken(ENV, run), status: async () => STATUS, env: ENV, base: "https://github.test", now: () => now,
    request: (async (_url: string, init: RequestInit) => {
      const token = (init.headers as Record<string, string>).authorization.replace("bearer ", ""); sent.push(token);
      const ok = readers.includes(token);
      return { status: ok ? 200 : 404, ok, text: async () => JSON.stringify(ok ? { data: { ok: true } } : { message: "Not Found" }) };
    }) as unknown as typeof fetch,
  });
  const read = () => api.rest("pine-labs/site", "repos/pine-labs/site").then(r => r, e => e as Error);
  assert.deepEqual(await read(), { data: { ok: true } }); assert.deepEqual(sent, ["tok-ivy"], "kept: ivy-home");
  readers = ["tok-oak"]; sent.length = 0;
  assert.deepEqual(await read(), { data: { ok: true } }, "the kept account lost access: the next in order answers");
  assert.deepEqual(sent, ["tok-ivy", "tok-oak"]);
  sent.length = 0; await read();
  assert.deepEqual(sent, ["tok-oak"], "and is kept");
  readers = []; sent.length = 0; now += PIN_REPROBE_MS;
  assert.ok(await read() instanceof Error, "nobody can see it: the kept account's answer");
  assert.deepEqual(sent, ["tok-oak", "tok-ivy"], "probed once");
  sent.length = 0; await read(); await read();
  assert.deepEqual(sent, ["tok-oak", "tok-oak"], "then one read each until PIN_REPROBE_MS passes");
});

test("a gh CLI write acts as the first account that can see the repository, whichever gh account is active", async () => {
  const sent: string[] = [];
  for (const login of ["ivy-home", "oak-work"]) {
    const run = gh({ login });
    const api = httpApi({ tokens: ghTokens(ENV, run), accountToken: ghAccountToken(ENV, run), status: async () => STATUS, env: ENV, base: "https://github.test", request: (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch });
    const env = await ghWriteEnvironment("pine-labs/site", repo => api.tokenFor(repo), ENV);
    assert.equal(env.GH_REPO, "pine-labs/site");
    sent.push(env.GH_TOKEN!);
  }
  assert.deepEqual(sent, ["tok-ivy", "tok-ivy"], "the write's token doesn't follow the active account");
});

test("a gh auth status that lists no account is not an answer: the last list stands, nothing falls to the active account", async () => {
  let status = STATUS; let now = NOW;
  const api = httpApi({ tokens: async () => "x", accountToken: async () => "x", status: async () => status, env: ENV, now: () => now });
  assert.deepEqual(await api.accounts(), ["ivy-home", "oak-work"]);
  status = ""; now += 2 * 3_600_000;
  assert.deepEqual(await api.accounts(), ["ivy-home", "oak-work"], "a status that timed out keeps the accounts read before");
  const cold = httpApi({ tokens: async () => "x", accountToken: async () => "x", status: async () => "", env: ENV });
  await assert.rejects(cold.accounts(), "no list yet and none in the answer: an error, not an empty list");
  const explicit = httpApi({ tokens: async () => "x", accountToken: async () => "x", status: async () => "", env: { ...ENV, GH_TOKEN: "set" } });
  assert.deepEqual(await explicit.accounts(), [], "with an explicit token there is no gh account to list");
});

const pr = (n: number, author: string) => ({
  number: n, title: `Change ${n}`, url: `https://github.com/pine-labs/site/pull/${n}`, state: "OPEN", isDraft: false, updatedAt: "2026-04-02T09:00:00Z",
  additions: 1, deletions: 1, changedFiles: 1, baseRefName: "main", headRefName: `b${n}`, headRefOid: "abc1234", author: { login: author, name: author },
  repository: { nameWithOwner: "pine-labs/site", viewerPermission: "WRITE" }, reviewDecision: "REVIEW_REQUIRED", mergeStateStatus: "BLOCKED", mergeable: "MERGEABLE",
  isInMergeQueue: false, autoMergeRequest: null, commits: { nodes: [] }, reviewRequests: { nodes: [] }, latestReviews: { nodes: [] }, reviewThreads: { totalCount: 0, nodes: [] }, labels: { nodes: [] },
});
const reply = (login: string, n: number) => ({ data: { viewer: { login }, rateLimit: { remaining: 4990, limit: 5000, cost: 1, resetAt: "2026-04-02T13:00:00Z" }, open: { nodes: [pr(n, login)] }, merged: { nodes: [] }, requested: { nodes: [] } } });

function inbox(dir: string, api: PrInboxDeps["api"]) {
  return trackPersistence(dir, new PrInbox({ dir, now: () => NOW, on: () => true, workspaceOf: async () => null, repoApi: checkedApi({ graphql: async () => ({}) }), api, act: async () => ({ state: "submitted", result: "ok" }) }));
}

test("the PR page keeps an account's pull requests when that account's search fails, and says the read is partial", async t => {
  const dir = await tempDir(t, "gh-acct-");
  let oakFails = false;
  const page = inbox(dir, checkedApi({ accounts: async () => ["ivy-home", "oak-work"], graphqlAs: async account => {
    if (account === "oak-work" && oakFails) throw Object.assign(new Error("GitHub HTTP 504"), { status: 504 });
    return account === "ivy-home" ? reply("ivy-home", 11) : reply("oak-work", 22);
  } }));
  const first = await page.read({ wait: true });
  assert.deepEqual(first.prs.map(p => p.number).sort(), [11, 22]);
  oakFails = true;
  const second = await page.read({ fresh: true, wait: true });
  assert.deepEqual(second.prs.map(p => p.number).sort(), [11, 22], "the failing account's pull requests stay");
  assert.deepEqual([...second.logins].sort(), ["ivy-home", "oak-work"], "its login stays, so its own pull requests stay its own");
  assert.match(second.error ?? "", /last read/, "the page says part of it is from the last read");
});

test("the PR page never searches as gh's active account when the account list can't be read", async t => {
  const dir = await tempDir(t, "gh-acct-");
  const asked: (string | null)[] = [];
  let listed = true;
  const page = inbox(dir, checkedApi({ accounts: async () => { if (!listed) throw new Error("gh auth status answered nothing"); return ["ivy-home", "oak-work"]; },
    graphqlAs: async account => { asked.push(account); return account === "oak-work" ? reply("oak-work", 22) : reply(account ?? "whoever-is-active", 11); } }));
  await page.read({ wait: true });
  listed = false; asked.length = 0;
  const second = await page.read({ fresh: true, wait: true });
  assert.ok(!asked.includes(null), "no search as the ambient account");
  assert.deepEqual(second.prs.map(p => p.number).sort(), [11, 22], "the rows it had stay");
});
