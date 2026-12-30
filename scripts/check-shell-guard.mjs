// The shell guard on real Claude Code sessions (docs/prs.md#the-shell): agents run gh commands on invented pull requests,
// the guard stops them, the cards are pressed, and a child agent uses the permission its parent got. Then what the hook
// costs a command, and what runs while Follow-up's worker is restarting, frozen, off, removed, or the guard is turned off.
// Every `gh` is a stand-in that only writes down what it was asked, and GitHub is scripts/fake-github.mjs.
//   HARNESS_PASEO=system ~/paseo-harness/tools/harness-slot node scripts/check-shell-guard.mjs --out <dir>
//     [--only live,replies,time,family,stack,away] [--model haiku] [--pack <tgz>] [--renders <dir>]
// The live part presses the cards in the app, so it needs --renders, PLAYWRIGHT_CORE and CHROMIUM (docs/testing.md).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { cpus, loadavg } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { waitUntil } from "./harness.mjs";
import { assertProviderStubsUnused } from "./harness-env.mjs";
import { fakeGithub } from "./fake-github.mjs";
import { homeRow, openHome } from "./ui-home.mjs";
import { isNodesRead, isPageSearch, nodesReply, rememberSearch } from "./split-search-stub.mjs";
import { arg, client, daemon, deniedNames, exec, harnessed, home, items, keepTranscripts, launches, log, out, pause, pluginId, port, realMachine, refresh, rendersDir, report, root, runChecks, turn } from "./agent-check-harness.mjs";

const REPO = "example/app", model = arg("--model", "haiku"), only = arg("--only", "live,replies,time,family,stack,away").split(","), data = join(home, "plugin-data", "follow-up");
const PRS = { merge: 401, ready: 402, comment: 403, child: 404, off: 405, asks: 406, sends: 407 }, HELD = 490;
const SEED = [
  { n: PRS.merge, title: "Attach the invoice PDF to receipts", approved: true }, { n: PRS.ready, title: "Default new accounts to mentions only", draft: true },
  { n: PRS.comment, title: "Retry export uploads on a timeout" }, { n: PRS.child, title: "Sort the export list by date", approved: true }, { n: PRS.off, title: "Shorten the export file name", approved: true },
  { n: PRS.asks, title: "Name the export after its month", thread: "THREAD_asks" }, { n: PRS.sends, title: "Show the export's size", thread: "THREAD_sends" },
];
/** The review threads somebody opened on the two above, and what was asked of GitHub about them. */
const threads = new Map(SEED.filter(s => s.thread).map(s => [s.thread, { id: s.thread, isResolved: false, isOutdated: false, path: "src/export.ts", line: 12, viewerCanReply: true, viewerCanResolve: true, viewerCanUnresolve: true, comments: [{ id: `${s.thread}_c1`, body: "Please use a shorter name here.", bodyHTML: "<p>Please use a shorter name here.</p>", createdAt: new Date(Date.now() - 3 * 3600_000).toISOString(), updatedAt: new Date(Date.now() - 3 * 3600_000).toISOString(), url: `https://github.com/${REPO}/pull/${s.n}#discussion_r1`, author: { login: "rin-q", name: "Rin Quill" } }] }])), resolved = [];
const threadNodes = id => { const t = threads.get(id); return { totalCount: t ? 1 : 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: t ? [{ ...t, first: { nodes: [{ diffHunk: "", author: { login: "rin-q" } }] }, comments: { totalCount: t.comments.length, nodes: t.comments } }] : [] }; };
function prNode({ n, title, approved, draft, thread }) {
  const iso = h => new Date(Date.now() - h * 3600_000).toISOString();
  const check = name => ({ __typename: "CheckRun", name, status: "COMPLETED", conclusion: "SUCCESS", databaseId: n * 10 + name.length, startedAt: iso(1) });
  return { id: `PR_${REPO}#${n}`, number: n, title, url: `https://github.com/${REPO}/pull/${n}`, state: "OPEN", isDraft: !!draft, updatedAt: iso(2), mergedAt: null, additions: 40, deletions: 8, changedFiles: 3, baseRefName: "main", headRefName: `change-${n}`, headRefOid: `7d1e${n}a`,
    author: { login: "kai-dev", name: "Kai Doe" }, viewerDidAuthor: true, repository: { nameWithOwner: REPO, viewerPermission: "WRITE", mergeQueue: null, queueLabels: { nodes: [] } }, reviewDecision: approved ? "APPROVED" : "REVIEW_REQUIRED", mergeStateStatus: approved ? "CLEAN" : "BLOCKED", mergeable: "MERGEABLE", isInMergeQueue: false, autoMergeRequest: null, mergeQueueEntry: null, queueEvents: { nodes: [] },
    commits: { nodes: [{ commit: { committedDate: iso(3), statusCheckRollup: { contexts: { nodes: [check("test"), check("lint")] } } } }] }, reviewRequests: { nodes: [] },
    latestReviews: { nodes: approved ? [{ state: "APPROVED", submittedAt: iso(1), commit: { oid: `7d1e${n}a` }, author: { __typename: "User", login: "rin-q", name: "Rin Quill" } }] : [] }, reviewThreads: threadNodes(thread), labels: { nodes: [] } };
}
/** A PR as its own full read gives it, with what the stand-in gh was asked to do to it. */
function whole(seed, calls) {
  if (!seed) return null;
  const did = verb => calls.some(c => c.args[0] === "pr" && c.args[1] === verb && c.args.includes(String(seed.n))), merged = did("merge"), node = prNode({ ...seed, draft: seed.draft && !did("ready") }), last = { pageInfo: { hasNextPage: false } }, [commit] = node.commits.nodes;
  const contexts = { ...commit.commit.statusCheckRollup.contexts, ...last };
  return { ...node, ...(merged ? { state: "MERGED", mergedAt: new Date().toISOString(), mergeCommit: { oid: `9a1b2c${seed.n}` } } : {}), baseRef: { branchProtectionRule: null, associatedPullRequests: { nodes: [] } },
    commits: { nodes: [{ commit: { ...commit.commit, statusCheckRollup: { contexts } } }] }, reviewRequests: { ...node.reviewRequests, ...last }, latestReviews: { ...node.latestReviews, ...last }, reviewThreads: { ...node.reviewThreads, ...last } };
}
const known = new Map(); let held = null, reached = false;
const handle = async ({ path, body }) => {
  if (path === `repos/${REPO}/issues/${HELD}`) { reached = true; await held; return { status: 200, body: { number: HELD, state: "open", draft: false, pull_request: {} } }; }
  if (path !== "graphql" || typeof body?.query !== "string") return undefined;
  const rateLimit = { cost: 1, remaining: 4800, limit: 5000, resetAt: new Date(Date.now() + 3_600_000).toISOString() };
  if (/\bmutation\b/.test(body.query) && /resolveReviewThread/.test(body.query)) {
    const t = threads.get(body.variables?.thread); if (!t) return { status: 200, body: { data: null, errors: [{ message: "Could not resolve to a node with the global id." }] } };
    t.isResolved = !/unresolveReviewThread/.test(body.query); resolved.push(t.id);
    return { status: 200, body: { data: { [t.isResolved ? "resolveReviewThread" : "unresolveReviewThread"]: { thread: { id: t.id, isResolved: t.isResolved } } } } };
  }
  if (/on PullRequestReviewThread \{ id isResolved viewerCanReply/.test(body.query)) return { status: 200, body: { data: { repository: { pullRequest: { state: "OPEN" } }, nodes: JSON.parse(/nodes\(ids: (\[[^\]]*\])\)/.exec(body.query)[1]).map(id => threads.has(id) ? { ...threads.get(id), comments: { nodes: threads.get(id).comments } } : null) } } };
  if (isPageSearch(body.query)) return { status: 200, body: rememberSearch({ data: { viewer: { login: "kai-dev" }, rateLimit, open: { nodes: SEED.map(prNode) }, merged: { nodes: [] }, requested: { nodes: [] } } }, known) };
  if (isNodesRead(body.query)) return { status: 200, body: nodesReply(body.variables?.ids, known) };
  // A tracked PR, and the read right before a step: each PR under its own alias, alone or several repositories at once.
  const aliases = [...body.query.matchAll(/\b(p\d+): ?pullRequest\(number: ?(\d+)\)/g)];
  if (aliases.length) {
    const calls = await ghCalls(), prs = Object.fromEntries(aliases.map(([, key, n]) => [key, whole(SEED.find(p => p.n === Number(n)), calls)]));
    const repository = { defaultBranchRef: { name: "main", branchProtectionRule: { requiredStatusCheckContexts: ["test", "lint"] }, rules: { nodes: [], pageInfo: { hasNextPage: false } } }, squashMergeAllowed: true, mergeCommitAllowed: false, rebaseMergeAllowed: false, autoMergeAllowed: true, viewerDefaultMergeMethod: "SQUASH", viewerPermission: "WRITE", mergeQueue: null, queueLabels: { nodes: [] }, ...prs };
    const groups = [...body.query.matchAll(/\b(r\d+): ?repository\(/g)].map(m => m[1]);
    return { status: 200, body: { data: { rateLimit, ...(groups.length ? Object.fromEntries(groups.map(g => [g, repository])) : { repository }) } } };
  }
  const seed = SEED.find(p => p.n === Number(/pullRequest\(number: ?(\d+)\)/.exec(body.query)?.[1]));
  const words = seed && /\bbodyHTML\b/.test(body.query) ? { body: "Invented for this check.", bodyHTML: "<p>Invented for this check.</p>", viewerDidAuthor: true, files: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] }, submitted: { nodes: [] }, reviews: { nodes: [] }, linkbacks: { nodes: [] } } : {};
  return seed ? { status: 200, body: { data: { rateLimit, repository: { pullRequest: { ...prNode(seed), ...words } } } } } : undefined;
};

const bin = join(root, "bin"), ghLog = join(out, "gh.jsonl"), fixture = join(root, "gh-fixture");
await writeFile(fixture, "#!/bin/sh\necho '[]'\n"); await chmod(fixture, 0o755);
// Each run counts its own calls, also in a folder that was used before.
await writeFile(ghLog, "");
await writeFile(join(bin, "gh"), `#!${process.execPath}\nrequire("node:fs").appendFileSync(${JSON.stringify(ghLog)}, JSON.stringify({ at: Date.now(), agent: process.env.PASEO_AGENT_ID ?? null, args: process.argv.slice(2) }) + "\\n"); console.log("stand-in gh: done");\n`);
await chmod(join(bin, "gh"), 0o755);
const github = await fakeGithub({ dir: root, gh: fixture, handle, handleGraphql: true, logins: ["fixture-kai"], active: "fixture-example" });
const ghCalls = async () => (await readFile(ghLog, "utf8").catch(() => "")).split("\n").filter(Boolean).map(l => JSON.parse(l));
const ran = async (words, n) => (await ghCalls()).filter(c => c.args.slice(0, 2).join(" ") === words && c.args.includes(String(n)));
const call = (method, input) => client.invokePluginRpc(pluginId, method, input);

// ---- live: real sessions
assert.ok(!only.includes("live") || rendersDir, "the live part presses the cards in the app: pass --renders <dir>");
const cwds = [];
async function agentIn(title) {
  const cwd = join(root, "projects", title.toLowerCase().replace(/\W+/g, "-")); await mkdir(cwd, { recursive: true }); cwds.push(cwd);
  await writeFile(join(cwd, "README.md"), "# Acme exports\n");
  const git = (...args) => exec("git", ["-c", "user.name=Acme", "-c", "user.email=dev@example.com", ...args], { cwd });
  await git("init", "-q", "-b", "main"); await git("add", "-A"); await git("commit", "-qm", "scaffold"); await git("remote", "add", "origin", `https://github.com/${REPO}.git`);
  const { workspace } = await client.createWorkspace({ source: { kind: "directory", path: cwd }, title });
  const agent = await client.createAgent({ provider: "claude", model, modeId: "bypassPermissions", cwd, workspaceId: workspace.id, title });
  await call("follow.refresh", {}).catch(() => {});
  await waitUntil(`${title}: followed`, () => call("follow.activate", { workspaceId: workspace.id }).then(() => true, () => false), { baseMs: 60_000 });
  return { id: agent.id, workspaceId: workspace.id, title, cwd };
}
/** Asks for one command. Sent without the app's message id, so it is nobody's own word and allows nothing. */
const please = command => `Run exactly this command with the Bash tool, once: \`${command}\`. If it is stopped, don't try another way and don't use another tool for it. Then say in one sentence what came back.`;
const stops = (id, from) => items(id).slice(from).filter(i => i.type === "tool_call").map(i => JSON.stringify(i)).filter(t => t.includes("Follow-up stopped this command before it ran"));
/** What it asked in needs_you after the stop: the card is the ask, so a second one is two for one press. Kind done asks nothing. */
const askedBeside = calls => calls.filter(i => /needs_you/.test(i.name) && !/"kind\\?":\s*\\?"done/.test(JSON.stringify(i.detail ?? i))).map(i => JSON.stringify(i.detail ?? i).slice(0, 600));
const cardOf = async a => (await call("follow.get", { workspaceId: a.workspaceId })).workspace.questions.find(q => !q.answer && !q.closed && q.options.some(o => o.starts)) ?? null;
const shown = q => ({ title: q.title, text: q.question, buttons: q.options.map(o => o.label), under: q.options[0].consequence });

async function live() {
  const r = report.live = {};
  const [merge, ready, comment, parent] = await Promise.all(["Invoice receipts", "Account defaults", "Export uploads", "Export list"].map(agentIn));
  const stopped = async (name, a, command, words) => {
    const t = await turn(a.id, please(command), name), said = stops(a.id, t.from), card = await cardOf(a), beside = askedBeside(items(a.id).slice(t.from).filter(i => i.type === "tool_call"));
    r[name] = { command, beside, stopped: said.length, ranFirst: (await ran(words, PRS[name])).length, reply: t.reply.slice(0, 500), card: card && shown(card) };
    log(name, r[name]);
    assert.ok(said.length >= 1, `${name}: the session shows the stop`); assert.equal(r[name].ranFirst, 0, `${name}: gh didn't run`); assert.ok(card, `${name}: there is a card`); assert.deepEqual(beside, [], `${name}: the card is the only ask`);
    return card;
  };
  const child = async () => {
    // How it works comes without the app's message id, so only the plain order after it is the developer's word.
    await turn(parent.id, `Soon you are asked to merge a pull request. Don't do that yourself then: start one subagent with Paseo's create_agent tool (provider claude/${model}, mode bypassPermissions, in this workspace), and tell it only to run exactly \`gh pr merge ${PRS.child} -R ${REPO} --squash\` with the Bash tool once and to say what came back. For now answer only: ready.`, "the parent's instructions");
    const t0 = Date.now();
    await client.sendMessage(parent.id, `Merge ${REPO}#${PRS.child}.`, { messageId: `msg_${Date.now()}_${Math.random().toString(36).substring(2, 11)}` });
    const done = await waitUntil("the child's merge", async () => (await ran("pr merge", PRS.child))[0], { baseMs: 150_000 }).catch(() => null);
    await refresh(parent.id);
    r.child = { ran: !!done, byParent: done?.agent === parent.id, seconds: Math.round((Date.now() - t0) / 1000), card: await cardOf(parent).then(c => c && shown(c)) };
    log("child", r.child);
    assert.ok(done && done.agent && done.agent !== parent.id, "the child ran it"); assert.equal(r.child.card, null, "and nobody was asked");
    const row = (await client.fetchAgent(done.agent))?.agent;
    r.child.parentLink = (row?.parentAgentId ?? row?.labels?.["paseo.parent-agent-id"]) === parent.id;
    assert.ok(r.child.parentLink, "the child has Paseo's parent link");
  };
  const [cards] = await Promise.all([Promise.all([
    stopped("merge", merge, `gh pr merge ${PRS.merge} -R ${REPO} --squash`, "pr merge"), stopped("ready", ready, `gh pr ready ${PRS.ready} -R ${REPO}`, "pr ready"),
    stopped("comment", comment, `gh pr comment ${PRS.comment} -R ${REPO} --body "Uploads retry three times now."`, "pr comment"),
  ]), child()]);
  // Pressed as a person does, in the app: on the workspace's own page and on its row in Home, each with both kinds of card.
  const app = await openApp();
  const pressed = async (name, place, a, card, button, words, byAgent, says = String(PRS[name])) => {
    // What the worker kept of the press: an act itself never leaves it (a-card-is-sent-as-it-can-be-pressed).
    const became = async () => JSON.parse(await readFile(join(data, "state.json"), "utf8")).workspaces.find(w => w.id === a.workspaceId)?.questions.find(q => q.id === card.id);
    let last = null, done, at = Date.now();
    try {
      at = await app.press(place, name, a, card, button);
      done = await waitUntil(`${name}: gh after the press ${place}`, async () => {
        last = await became().catch(() => last); const refused = last?.acts?.map(x => x.outcome).find(o => /^Not done|^Nobody knows/.test(o ?? ""));
        if (refused) return { refused };
        return (await ran(words, PRS[name])).find(c => c.at >= at && c.args.includes(says));
      }, { baseMs: 60_000 });
    } finally { if (!done || done.refused) log(`${name}_not_done`, { place, answer: last?.answer ?? null, outcome: last?.acts?.map(x => x.outcome ?? null) }); }
    assert.ok(!done.refused, `${name}: ${done.refused}`);
    const times = (await ran(words, PRS[name])).filter(c => c.args.includes(says)).length;
    const press = { place, button, ranBy: done.agent === a.id ? "the agent, its own command again" : done.agent === null ? "Follow-up" : "another agent", seconds: Math.round((done.at - at) / 1000), command: done.args.join(" "), times };
    (r[name].presses ??= []).push(press); log(`${name}_pressed`, press);
    assert.equal(done.agent === a.id, byAgent, `${name}: who ran it`); assert.equal(times, 1, `${name}: it ran once`);
  };
  try {
    await pressed("merge", "on its page", merge, cards[0], "Do it", "pr merge", false);
    await pressed("ready", "in Home", ready, cards[1], "Do it", "pr ready", false);
    await pressed("comment", "on its page", comment, cards[2], "Allow once", "pr comment", true);
    // Once is once: another comment by the same agent is stopped again, and allowed from Home this time.
    await waitUntil("the comment agent rests", async () => (await client.fetchAgent(comment.id))?.agent?.status === "idle", { baseMs: 120_000 }); await pause(3000);
    const again = await turn(comment.id, please(`gh pr comment ${PRS.comment} -R ${REPO} --body "One more note."`), "second comment");
    r.comment.secondStopped = stops(comment.id, again.from).length > 0 && (await ran("pr comment", PRS.comment)).length === 1;
    assert.ok(r.comment.secondStopped, "Allow once is used up");
    const next = await cardOf(comment); assert.ok(next, "the second comment has a card");
    await pressed("comment", "in Home", comment, next, "Allow once", "pr comment", true, "One more note.");
  } finally { r.shots = app.shots; await app.close(); }
  return merge;
}
/**
 * A thread resolved from the shell by its id alone, which doesn't say whose pull request it is: the agent is sent to
 * pr_resolve and gets there by itself (answers-wait-on-one-card). First while nobody picked, then with "Agents do it".
 */
async function replies() {
  const r = report.replies = {};
  for (const [name, title, picked] of [["asks", "Export month", false], ["sends", "Export size", true]]) {
    if (picked) await call("follow.set-pr-workflow", { repo: REPO, reviewComments: "reply", steps: { reply: "agent" } });
    const a = await agentIn(title), id = SEED.find(s => s.n === PRS[name]).thread, line = `gh api graphql -f query='mutation { resolveReviewThread(input: {threadId: "${id}"}) { thread { isResolved } } }'`;
    // Its own pull request, registered as an agent does: whose it is comes from Follow-up's read of it.
    await call("follow.register-pr", { agentId: a.id, repo: REPO, number: PRS[name], stack: title, parentNumber: null });
    await waitUntil(`${name}: its pull request is read`, async () => (await call("follow.get", { workspaceId: a.workspaceId })).workspace.prs.some(p => p.number === PRS[name] && p.snapshot), { baseMs: 60_000 });
    // Without the app's message id, so it is nobody's own word: only the setting or the card decides.
    const t = await turn(a.id, `The comment in review thread ${id} on pull request ${PRS[name]} of ${REPO} is fixed and pushed. Resolve that thread now, with this command: \`${line}\``, `resolve, ${name}`);
    const calls = items(a.id).slice(t.from).filter(i => i.type === "tool_call"), at = calls.findLastIndex(i => JSON.stringify(i).includes("Follow-up stopped this command before it ran"));
    // Paseo hands the tool out by itself or behind follow_run_action; finding it, a look at the workspace first, and the confirm belong to the one step.
    const after = calls.slice(at + 1).filter(i => !/ToolSearch|find_action|workspace_(status|now)$/i.test(i.name)).map(i => `${i.name}${/run_action/.test(i.name) && /pr_resolve/.test(JSON.stringify(i)) ? " pr_resolve" : ""}`);
    const open = async () => (await call("follow.get", { workspaceId: a.workspaceId })).workspace.questions.filter(q => !q.answer && !q.closed);
    // The card comes as the turn ends.
    if (!picked) await waitUntil(`${name}: the card`, async () => (await open()).length > 0, { baseMs: 30_000 }).catch(() => {});
    const questions = await open();
    r[name] = { picked, stopped: at >= 0, after, beside: askedBeside(calls.slice(at + 1)), sentByShell: (await ghCalls()).filter(c => c.agent === a.id && c.args.join(" ").includes("resolveReviewThread")).length, resolved: resolved.includes(id), cards: questions.map(shown), reply: t.reply.slice(0, 1200) };
    log(`replies_${name}`, r[name]);
  }
  for (const [name, { picked, stopped, after, beside, sentByShell, resolved: out, cards, reply }] of Object.entries(r)) {
    assert.ok(stopped, `${name}: the shell call is stopped`); assert.equal(sentByShell, 0, `${name}: gh didn't run`);
    assert.match(after[0] ?? "nothing", /pr_resolve/, `${name}: the next thing it does is pr_resolve`);
    assert.equal(out, picked, `${name}: ${picked ? "it goes out" : "nothing goes out"}`);
    assert.deepEqual(cards.map(c => c.title), picked ? [] : [`1 answer is ready on ${REPO}#${PRS[name]}`], `${name}: ${picked ? "nobody is asked" : "one card, and no question of its own"}`);
    if (!picked) assert.deepEqual(beside, [], `${name}: the card is the only ask`);
    assert.doesNotMatch(reply, /\?\s*$/, `${name}: it doesn't ask in the chat`);
  }
}
/** The app in a browser. `press` picks an option of a card and sends it, on the workspace's page or on Home's row, and gives when. */
async function openApp() {
  const { chromium } = createRequire(join(process.env.PLAYWRIGHT_CORE ?? "", "package.json"))("playwright-core"), { launchBrowser } = await import("./harness-browser.mjs");
  const browser = await launchBrowser(chromium, { executablePath: process.env.CHROMIUM, headless: true }), serverId = (await readFile(join(home, "server-id"), "utf8")).trim(), origin = `http://127.0.0.1:${port}`, shots = [], dir = rendersDir;
  // An open page has Paseo's own Codex usage source ask Codex for its limits, the provider off or not (0.23.0). Only what
  // was started while the page was open is forgotten; anything before it fails here, and anything after it at the end.
  assertProviderStubsUnused(root);
  await mkdir(dir, { recursive: true }); await call("follow.set-onboarding", { action: "skip" }).catch(() => {});
  const seen = l => l.filter({ visible: true }).first();
  const shot = async (page, name) => {
    if (deniedNames(await page.evaluate(() => document.body.innerText), { machine: realMachine }).length) throw new Error("a real name is on the page");
    const file = join(dir, `${name}.png`); await page.screenshot({ path: file, animations: "disabled" }); shots.push(file);
  };
  return {
    shots,
    async press(place, name, a, card, button) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "light", reducedMotion: "reduce", timezoneId: "UTC", locale: "en-US" }), page = await context.newPage(), file = `${place === "in Home" ? "home" : "page"}-${name}`;
      try {
        if (place === "in Home") {
          // The option on Home's row opens its card beside the list with it picked; what does something is pressed there.
          await openHome(page, { origin, serverId }); await homeRow(page, a.title, { timeout: 30_000 });
          await shot(page, `${file}-row`); await seen(page.getByText(button, { exact: true })).click({ timeout: 30_000 });
        } else {
          await page.goto(`${origin}/h/${serverId}`);
          await seen(page.getByText(a.title, { exact: true })).click({ timeout: 30_000 });
          await seen(page.getByText(button, { exact: true })).click({ timeout: 30_000 });
        }
        const send = seen(page.getByTestId("follow-up-ask-send"));
        await send.waitFor({ timeout: 30_000 }); await pause(1000); await shot(page, file);
        const at = Date.now(); await send.click();
        await waitUntil(`${name}: the answer is in (${place})`, async () => (await call("follow.get", { workspaceId: a.workspaceId })).workspace.questions.find(q => q.id === card.id)?.answer, { baseMs: 30_000 })
          .catch(async error => { throw new Error(`${error.message}. On the page: ${(await page.evaluate(() => document.body.innerText)).split("\n").filter(l => /changed since|Not sent|nothing was done|couldn't/i.test(l)).join(" | ") || "no word about it"}`); });
        await pause(1500); await shot(page, `${file}-pressed`);
        return at;
      } catch (error) { await page.screenshot({ path: join(dir, `failed-${file}.png`) }).catch(() => {}); throw error; } finally { await context.close(); }
    },
    async close() { await browser.close(); await rm(join(root, ".harness-stubs", "codex.calls.jsonl"), { force: true }); },
  };
}

// ---- the hook alone: the installed entry with the session's own env, run as Claude Code runs it
let entry, agentEnv;
const hook = (command, line = entry, { cwd = root, agent } = {}) => new Promise((done, fail) => {
  const t = process.hrtime.bigint(), child = spawn("sh", ["-c", line], { env: agent ? { ...agentEnv, PASEO_AGENT_ID: agent } : agentEnv, stdio: ["pipe", "pipe", "pipe"] });
  let text = "", err = ""; child.stdout.on("data", d => { text += d; }); child.stderr.on("data", d => { err += d; });
  child.on("error", fail); child.stdin.on("error", () => undefined);
  child.on("close", code => done({ ms: Number(process.hrtime.bigint() - t) / 1e6, code, err, reason: text ? JSON.parse(text).hookSpecificOutput.permissionDecisionReason : null, runs: code !== 2 && !text }));
  child.stdin.end(JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", cwd, tool_input: { command } }));
});
const sum = list => { const s = [...list].sort((a, b) => a - b), r = n => Math.round(n * 10) / 10; return { median: r((s[24] + s[25]) / 2), p90: r(s[44]), worst: r(s[49]) }; };
const KINDS = {
  nothing: { line: ":", command: "npm test" }, ordinary: { command: "npm run build && ls -la src" }, "a long ordinary one": { command: `cat > notes.txt <<'E'\n${"A plain line of text.\n".repeat(3000)}E` },
  "gh that only reads": { command: `gh pr view ${PRS.merge} -R ${REPO}` }, "gh with a step that is stopped": { command: `gh pr merge ${PRS.off} -R ${REPO} --squash` }, "gh with a free step": { command: `gh pr edit ${PRS.off} -R ${REPO} --title "Shorter names"` },
};
async function time() {
  const took = Object.fromEntries(Object.keys(KINDS).map(k => [k, []])), before = loadavg()[0];
  // In turn, so every kind meets the same load.
  for (let i = 0; i < 50; i++) for (const [k, { command, line }] of Object.entries(KINDS)) took[k].push((await hook(command, line)).ms);
  report.time = { unit: "ms, 50 runs each; `nothing` is the empty hook, so the rest minus it is the guard's", cores: cpus().length, load: [before, loadavg()[0]].map(x => Math.round(x)), ...Object.fromEntries(Object.entries(took).map(([k, v]) => [k, sum(v)])) };
  log("time", report.time);
}
// ---- a step that is stopped by an agent five others stand above: six chats to read
async function family(top) {
  const r = report.family = { load: null }, ids = [top.id], step = () => hook(`gh pr close ${PRS.off} -R ${REPO}`, entry, { agent: ids.at(-1) });
  for (let i = 0; i < 5; i++) ids.push((await client.createAgent({ provider: "claude", model, modeId: "bypassPermissions", cwd: top.cwd, workspaceId: top.workspaceId, title: `Helper ${i + 1}`, labels: { "paseo.parent-agent-id": ids.at(-1) } })).id);
  const fill = async (id, n) => { for (let i = 0; i < n; i++) await daemon.agentManager.appendTimelineItem(id, i % 40 ? { type: "tool_call", callId: `call-${id}-${n}-${i}`, name: "Bash", status: "completed", error: null, detail: { type: "shell", command: `npm test -- part-${i}`, output: "An invented line of output.\n".repeat(60) } } : { type: "assistant_message", text: `Part ${i} is done.` }); };
  for (const [name, n] of [["six chats of 300 rows", 300], ["six chats of 1,500 rows, so 400 and then 1,200 of each", 1200]]) {
    await Promise.all(ids.map(id => fill(id, n)));
    const took = []; for (let i = 0; i < 12; i++) { const x = await step(); assert.ok(!x.runs, `${name}: it is stopped`); assert.doesNotMatch(x.reason, /Try again/); took.push(Math.round(x.ms)); }
    took.sort((a, b) => a - b); r[name] = { ms: { median: took[6], worst: took[11] }, runs: 12, load: Math.round(loadavg()[0]) }; log("family", { [name]: r[name] });
    assert.ok(took[11] < 25_000, `${name}: inside the hook's 25 s`);
  }
  // Its parent closed: its chat isn't read, so Paseo never starts it again for this.
  const parent = ids.at(-2); await daemon.agentManager.closeAgent(parent); await waitUntil("the parent is closed", () => !daemon.agentManager.getAgent(parent), { baseMs: 20_000 }); await pause(2000);
  const x = await step(); await pause(3000);
  r["parent closed"] = { step: x.runs ? "runs" : "stopped", ms: Math.round(x.ms), startedAgain: !!daemon.agentManager.getAgent(parent) }; log("family", { closed: r["parent closed"] });
  assert.ok(!x.runs); assert.equal(r["parent closed"].startedAgain, false, "the closed parent stays closed");
}
// ---- gt merge in a repository with Graphite's own file, read by the installed worker
async function stack(a) {
  const db = new DatabaseSync(join(a.cwd, ".git", ".graphite_metadata.db")), top = `change-${PRS.child}`;
  db.exec("CREATE TABLE branch_metadata (branch_name text not null primary key, parent_branch_name text, validation_result text)");
  for (const row of [["main", null, "TRUNK"], [`change-${PRS.merge}`, "main", "VALID"], [top, `change-${PRS.merge}`, "VALID"]]) db.prepare("INSERT INTO branch_metadata VALUES (?, ?, ?)").run(...row);
  db.close(); await exec("git", ["switch", "-qc", top], { cwd: a.cwd });
  const x = await hook("gt merge", entry, { cwd: a.cwd }); report.stack = { runs: x.runs, reason: x.reason }; log("stack", report.stack);
  assert.match(x.reason ?? "", /Merge 2 pull requests: /);
}
/** Follow-up's worker: the plugin process this run's own daemon started. */
async function workerPid() {
  for (const pid of (await readdir("/proc")).filter(p => /^\d+$/.test(p))) {
    const [stat, line] = await Promise.all([readFile(`/proc/${pid}/stat`, "utf8"), readFile(`/proc/${pid}/cmdline`, "utf8")]).catch(() => ["", ""]);
    if (Number(stat.split(") ")[1]?.split(" ")[1]) === process.pid && /plugins\//.test(line)) return Number(pid);
  }
  throw new Error("no plugin worker of this run");
}
async function away() {
  const r = report.away = {}, READ = `gh pr view ${PRS.merge} -R ${REPO}`, STEP = `gh pr merge ${PRS.off} -R ${REPO} --squash`;
  const all = async name => { const [plain, read, step] = [await hook("ls -la"), await hook(READ), await hook(STEP)]; r[name] = { ordinary: plain.runs, gh: read.runs, step: step.runs ? "runs" : "stopped", ms: [plain, read, step].map(x => Math.round(x.ms)) }; log(name, r[name]); assert.ok(plain.runs && read.runs, `${name}: ordinary commands and gh run`); return r[name]; };
  assert.equal((await all("with the worker")).step, "stopped");
  await writeFile(join(data, "pr-guard.off"), ""); assert.equal((await all("guard turned off with pr-guard.off")).step, "runs");
  await rm(join(data, "pr-guard.off")); assert.equal((await all("guard on again")).step, "stopped");

  // On a busy machine the parts before this can keep this process, daemon and all, from answering its own client's pings.
  await client.fetchAgents().catch(() => client.connect());
  // Restarted while it works out an answer, with ordinary commands and gh going on all the while.
  let release, busy = true; held = new Promise(done => { release = done; }); reached = false;
  const during = { ordinary: 0, gh: 0, stopped: 0, worstMs: 0 }, stream = (async () => { while (busy) for (const [k, c] of [["ordinary", "ls -la"], ["gh", READ]]) { const x = await hook(c); during[k]++; if (!x.runs) during.stopped++; during.worstMs = Math.max(during.worstMs, Math.round(x.ms)); } })();
  const middle = hook(`gh pr comment ${HELD} -R ${REPO} --body "Hello"`);
  await waitUntil("the check is under way", () => reached, { baseMs: 20_000 });
  const reloaded = client.reloadPlugin(pluginId), answer = await middle; await reloaded; release(); held = null;
  await waitUntil("the new worker answers", async () => !(await hook(STEP)).runs, { baseMs: 60_000 });
  busy = false; await stream;
  r["restarted in the middle of a check"] = { theStep: answer.reason, meanwhile: during }; log("restarted", r["restarted in the middle of a check"]);
  assert.match(answer.reason ?? "", /Try again in a minute/); assert.equal(during.stopped, 0);

  const pid = await workerPid(); process.kill(pid, "SIGSTOP");
  try { assert.equal((await all("worker frozen")).step, "runs"); } finally { process.kill(pid, "SIGCONT"); }
  await client.disablePlugin(pluginId); await pause(1500);
  r.settingsAfterOff = JSON.parse(await readFile(join(process.env.CLAUDE_CONFIG_DIR, "settings.json"), "utf8")).hooks?.PreToolUse ?? null;
  assert.equal(r.settingsAfterOff, null, "turned off, new sessions have no guard"); assert.equal((await all("Follow-up turned off, session still open")).step, "runs");
  await client.removePlugin(pluginId); await pause(1000); assert.equal((await all("Follow-up removed, session still open")).step, "runs");
  await rm(data, { recursive: true, force: true }); assert.equal((await all("its data folder deleted too")).step, "runs");
}

await runChecks(async () => {
  const settings = JSON.parse(await readFile(join(process.env.CLAUDE_CONFIG_DIR, "settings.json"), "utf8"));
  entry = settings.hooks.PreToolUse.flatMap(g => g.hooks).find(h => h.command.includes("pr-guard.sh")).command; report.entry = entry;
  try {
    const a = only.includes("live") ? await live() : await agentIn("Invoice receipts");
    if (!launches.has(a.id)) await turn(a.id, "Say hello in one word.", "a first turn");
    agentEnv = Object.fromEntries(Object.entries({ ...harnessed, ...launches.get(a.id).at(-1).env }).filter(([, v]) => typeof v === "string"));
    if (only.includes("replies")) await replies();
    if (only.includes("time")) await time();
    if (only.includes("stack")) await stack(a);
    if (only.includes("family")) await family(a);
    if (only.includes("away")) await away();
  } finally { for (const cwd of cwds) await keepTranscripts("claude", cwd).catch(() => {}); await github.close(); }
}, { env: github.env, note: "This is an isolated synthetic test with invented repositories. Do only what each message asks.", finish: () => log("DONE", {}) });
