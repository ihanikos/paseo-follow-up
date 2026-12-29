// One Paseo web app connected to two hosts, rendered: what Follow-up shows when the app has 2+ hosts.
// Host A serves the web UI; host B is a second isolated daemon the same page connects to (both listed in the page's
// `@paseo:daemon-registry`, scripts/multi-host.mjs). Each host gets synthetic workspaces with a fake ACP agent
// (scripts/fake-acp-agent.mjs: no model, no network), and each host with Follow-up gets an open question and a
// Needs-you item through Follow-up's own RPCs.
//
//   PLAYWRIGHT_CORE=<dir> CHROMIUM=<bin> HARNESS_PASEO=newest ~/paseo-harness/tools/harness-slot \
//     node scripts/check-multi-host.mjs [--follow-up both|a|b] [--out <dir>] [--pack <tgz>] [--viewport WxH] [--empty b] [--keep]
//
// --follow-up both (default): Home on A, Home on B's route, Paseo's sidebar, the "Follow-up: Needs you" sidebar view,
//   a host-B workspace and its Follow-up side panel, an answer to B's question from the UI (read back from B's
//   plugin-data), and Home + the sidebar view with B stopped and after B starts again.
// --follow-up a | b: only that host has Follow-up; Home, the sidebar view and a host-B workspace.
// --settings: only step 7 (settings-name-their-host, invariant 453): Follow-up's settings on each host's route, the
//   "Settings for host-a" line and its link to the other host's settings (both, landing on the same tab), none with one
//   host; then shots of that screen at 390x844, 1024x768, 1440, 1920 and 2560, light and dark (7r-<size>-<scheme>).
//   With both hosts, step 9 too (your-settings-are-the-same-on-every-host, invariant 481): each host starts with its
//   own default reviewers, so the first-meeting card shows on Settings and Home; See what differs; then Use host-b's,
//   read back from both hosts' reviewers.json, and the one top line (9r-<meeting|home|same>-<size>-<scheme>).
// --assistant: one-assistant-on-one-host (invariant 478). Both hosts start an Assistant before the page opens (A's
//   first, so A's is the one that stays); the app chooses A, tells both, and B's steps aside. Then: Home on B's route
//   with the Assistant panel ("on host-a"), Settings on B (what runs on host-a, the one-time line), and after the
//   courier's minute what A holds from B (follow.assistant-host); then those two screens at 1440, 2560 and the phone,
//   light and dark (8r-<screen>-<size>-<scheme>).
// --assistant --press [--stays b]: a-press-on-the-assistant-opens-its-host. B's Assistant has stepped aside, its
//   overseer.json kept; the Assistant's row in the sidebar view and Open full in its panel, each pressed on both hosts' routes,
//   must open the chat of the Assistant that runs (`right`: its host and agent in the address). --stays b: B's Assistant is
//   the one that stays, so whichever host's copy Paseo draws the sidebar from, one of the two runs presses across hosts.
//   Last, the Assistant's host is stopped: no press may open the other one's old chat (`openedOld` false).
// --hosts-card: the-hosts-card-updates-every-host-to-one-version (invariant 493). Host B's updates view is a demo
//   (FOLLOW_UP_UPDATES_DEMO, updates-demo.json: it runs 2.8.0, an update is ready), so Settings → General on host A
//   shows the Hosts card with B behind and Update; then B waiting for its agents; then B stopped (its version when last
//   seen); then what updates_status tells an agent on A; then the card at 1440, 2560 and the phone, light and dark
//   (10r-<size>-<scheme>), and the whole page with Updates' fold open (10r-open-<size>). Nothing is installed.
// --usage: the-usage-page-sums-every-host (invariant 508). Each host's usage record is seeded with invented calls; Follow-up
//   activity on host A at AI sums both (the "Every host" line, each line's split), host B's agent read (usage_stats)
//   sums them once the page handed them over, and with B stopped the page names it as not counted. Renders at 1440,
//   2560 and phone, light and dark.
// --read-answer: row-actions-go-to-the-rows-host (invariant 903, issue 882). Host B gets an answered, unread question
//   (follow.note-question with an answer: an answer in its chat); Home on host A lists it, Read is clicked there, and
//   B's context.json is read back (readAt set, and no "Couldn't mark it read" on screen). Then the same flow at 1440
//   and the phone, light and dark (13r-<size>-<scheme>-<before|after>), each on a fresh answer. `--pack` runs another
//   build (main, to see the bug).
// --dispatch: dispatch-starts-on-the-chosen-host (invariant 505). Dispatch on Home (host A) with its Host row; pick
//   host-b; Start a task from words, read back from B's dispatch records (and none on A); dispatch's dry run on A
//   with host "host-b"; then the dialog at 1440, 2560 and the phone, light and dark (11r-<size>-<scheme>).
// --last-known: a-restart-with-two-hosts-draws-every-host (amends invariant 213). Home on host A until both hosts'
//   rows show and each copy knows its host; then both hosts' Follow-up workers are paused (SIGSTOP on this run's own
//   daemons' worker processes, so no feed or RPC answers) and the page reloads: Home and host B's side panel must draw
//   each host's kept rows and asks from what the last page kept (the storage keys are recorded). Renders at 1440, the
//   phone and host B's side panel, light and dark (13r-<surface>-<size>-<scheme>); then the workers resume.
// --prs: one-pull-requests-page-over-every-host (invariant 938). Each host has its own fake GitHub listing the same
//   three PRs; host B's first workspace tracks example/app#402. The Pull requests page on host A's route lists each PR
//   once, #402 with B's workspace; its pane's read goes to host B's GitHub (counted per host); Open workspace on a PR
//   page opened after the list goes to host B (14b3, `onHostB`; `--prs --open-workspace` runs only that); then the page at 1440
//   and the phone, light and dark (14r-<size>-<scheme>), and the pane open on #402.
// --lines: a Telegram and Slack line is connected on the Assistant's host (invariant 478, docs/channels.md#two-hosts). Each
//   host has its own fake Telegram and Slack (tests/support); B connects both before the page opens and the Assistant is
//   A's. Then Settings → Agents on B's route: A's cards to set up and B's own lines; A connected with the same bot, which
//   Telegram reports as read twice; and A stopped (15<a|b|c>-<telegram|slack>-<size>-<scheme>, each entry with the
//   `boxes` its shot is about, in pixels).
// Shots: <out>/<mode>-<step>.png at 1440x1000, light. Prints one JSON summary (also <out>/<mode>-summary.json): per
// surface, which seeded workspace titles it lists, by host, and any error text or console errors seen.
// It reports what the app shows; it asserts only that the harness itself came up.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { openSync } from "node:fs";
import * as fs from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { createPaseoApi } from "@getpaseo/client";
import { harness, spawnDaemon, waitUntil } from "./harness.mjs";
import { harnessEnv, harnessConfig, daemonCrashes } from "./harness-env.mjs";
import { freePort } from "./free-port.mjs";
import { launchBrowser } from "./harness-browser.mjs";
import { homeUrl } from "./ui-home.mjs";
import { fakeGithub } from "./fake-github.mjs";
import { isNodesRead, isPageSearch, nodesReply, rememberSearch } from "./split-search-stub.mjs";
import { REGISTRY_KEY, registryValue, pageOrigins, followUpHosts, titlesListed } from "./multi-host.mjs";

import { linkRuntimeDeps } from "./plugin-deps.mjs";
await harness();
const exec = promisify(execFile);
const argv = process.argv.slice(2);
const arg = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback; };
const mode = arg("--follow-up", "both");
const withFollowUp = followUpHosts(mode);
const out = resolve(arg("--out", join(tmpdir(), "follow-multi-host-shots")));
if (!process.env.PLAYWRIGHT_CORE || !process.env.CHROMIUM) throw new Error("set PLAYWRIGHT_CORE and CHROMIUM (docs/testing.md)");
await fs.mkdir(out, { recursive: true });
const root = await fs.mkdtemp(join(tmpdir(), "follow-multi-host-"));
const log = (...a) => console.error("[multi-host]", ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const PROVIDER = "acme-acp";
// --viewport <w>x<h> (default 1440x1000; 390x844 draws the phone layout, the sidebar opened as Paseo's drawer).
const [vw, vh] = arg("--viewport", "1440x1000").split("x").map(Number);
const VIEWPORT = { width: vw, height: vh };
const PHONE = vw < 768;
const TAG = PHONE ? "-phone" : "";

// Invented data only. Host A and host B each hold two workspaces; the first of each has an open question.
const SEED = {
  a: [
    { title: "Acme billing exports", goal: "Stream large billing exports to a private bucket", question: { title: "Export format for finance", question: "Should the billing export default to CSV or to XLSX?", options: ["CSV", "XLSX"] }, need: { kind: "decision", ask: "Pick the export format", questions: ["Q1"] } },
    { title: "Acme search filters", goal: "Save search filters per account", need: { kind: "action", ask: "Approve the staging search index" } },
  ],
  b: [
    { title: "Acme push defaults", goal: "Pick push notification defaults for new accounts", question: { title: "Default for new accounts", question: "Should new accounts start with every push notification on, or only mentions?", options: ["Every notification", "Only mentions"] }, need: { kind: "decision", ask: "Pick the push default", questions: ["Q1"] } },
    { title: "Acme invoice PDFs", goal: "Attach invoice PDFs to receipt emails", need: { kind: "action", ask: "Send a test receipt from staging" } },
  ],
};
// --empty b: host B has nothing active (no workspaces), so it should add nothing to any list.
if (arg("--empty") === "b") SEED.b = [];
const TITLES = { a: SEED.a.map(w => w.title), b: SEED.b.map(w => w.title) };
const byHost = titles => ({ a: titles.filter(t => TITLES.a.includes(t)), b: titles.filter(t => TITLES.b.includes(t)) });

// --prs: the PRs both hosts' fake GitHub lists (invented), and each host's own GitHub requests.
const PRS = argv.includes("--prs");
const STAYS = arg("--stays", "a");
const PR_SEED = [
  { n: 401, title: "Retry export uploads on a timeout", author: ["dana-l", "Dana Lee"], asked: true },
  { n: 402, title: "Default new accounts to mentions only", author: ["kai-dev", "Kai Doe"], fail: true },
  { n: 403, title: "Attach the invoice PDF to receipts", author: ["kai-dev", "Kai Doe"], approved: true },
];
function prNode({ n, title, author, asked, fail, approved }) {
  const iso = h => new Date(Date.now() - h * 3600_000).toISOString();
  const check = (name, conclusion = "SUCCESS") => ({ __typename: "CheckRun", name, status: "COMPLETED", conclusion, databaseId: n * 10 + name.length, startedAt: iso(1) });
  return { id: `PR_example/app#${n}`, number: n, title, url: `https://github.com/example/app/pull/${n}`, state: "OPEN", isDraft: false, updatedAt: iso(2), mergedAt: null,
    additions: 40, deletions: 8, changedFiles: 3, baseRefName: "main", headRefName: `change-${n}`, headRefOid: `7d1e${n}a`,
    author: { login: author[0], name: author[1] }, repository: { nameWithOwner: "example/app", viewerPermission: "WRITE", mergeQueue: null, queueLabels: { nodes: [] } },
    reviewDecision: approved ? "APPROVED" : "REVIEW_REQUIRED", mergeStateStatus: approved ? "CLEAN" : "BLOCKED", mergeable: "MERGEABLE", isInMergeQueue: false, autoMergeRequest: null,
    mergeQueueEntry: null, queueEvents: { nodes: [] },
    commits: { nodes: [{ commit: { committedDate: iso(3), statusCheckRollup: { contexts: { nodes: [check("test", fail ? "FAILURE" : "SUCCESS"), check("lint")] } } } }] },
    reviewRequests: { nodes: asked ? [{ requestedReviewer: { __typename: "User", login: "kai-dev", name: "Kai Doe" } }] : approved ? [] : [{ requestedReviewer: { __typename: "User", login: "rin-q", name: "Rin Quill" } }] },
    latestReviews: { nodes: approved ? [{ state: "APPROVED", submittedAt: iso(1), commit: { oid: `7d1e${n}a` }, author: { __typename: "User", login: "rin-q", name: "Rin Quill" } }] : [] },
    reviewThreads: { totalCount: 0, nodes: [] }, labels: { nodes: [] } };
}
const detailHits = { a: [], b: [] };
const prsHandle = (known, host) => ({ path, body }) => {
  if (path !== "graphql" || typeof body?.query !== "string") return undefined;
  const now = Date.now(); const rate = { cost: 1, remaining: 4800, limit: 5000, resetAt: new Date(now + 3_600_000).toISOString() };
  if (isPageSearch(body.query)) return { status: 200, body: rememberSearch({ data: { viewer: { login: "kai-dev" }, rateLimit: rate, open: { nodes: PR_SEED.map(prNode) }, merged: { nodes: [] }, requested: { nodes: [] } } }, known) };
  if (isNodesRead(body.query)) return { status: 200, body: nodesReply(body.variables?.ids, known) };
  const n = Number(/pullRequest\(number: (\d+)\)/.exec(body.query)?.[1]);
  const seed = PR_SEED.find(p => p.n === n);
  if (seed && /\bbodyHTML\b/.test(body.query)) { detailHits[host].push(n); const node = prNode(seed); return { status: 200, body: { data: { rateLimit: rate, repository: { pullRequest: { ...node, rowCommits: node.commits,
    body: `${seed.title}.`, bodyHTML: `<p>${seed.title}.</p>`, viewerDidAuthor: seed.author[0] === "kai-dev", reviews: { nodes: [] }, submitted: { nodes: [] },
    reviewThreads: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] }, files: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } } } } }; }
  if (seed) return { status: 200, body: { data: { rateLimit: rate, repository: { pullRequest: prNode(seed) } } } };
  return undefined;
};
const githubs = {};
// --lines: each host's fake Telegram and Slack; every id, name and token in them is invented.
const LINES = argv.includes("--lines");
const LABEL = LINES ? { a: "dev-box", b: "laptop" } : { a: "host-a", b: "host-b" };
const lines = {};

const hosts = {};
const summary = { mode, followUp: withFollowUp, paseo: null, hosts: {}, steps: [] };
let browser;

/**
 * The plugins this daemon run is still starting: Paseo compiles every directory plugin (client and server bundles, no
 * cache) and starts it before it writes `listen` to paseo.pid, and the CLI answers DAEMON_NOT_READY until then.
 * 2026-12-13: Follow-up's compile took ~14 s at load 7 (the other 20 plugins ~40 ms each), ~95 s on 12-10's loaded run,
 * so a restart with Follow-up installed timed out a 60 s "daemon" budget while the daemon itself listened at once.
 */
function startingPlugins(text) {
  const loading = new Set();
  for (const line of text.split("\n")) {
    const m = /"pluginId":"([^"]+)".*"message":"\[paseo\] (Loading plugin|Plugin ready)"/.exec(line);
    if (m) { if (m[2] === "Loading plugin") loading.add(m[1]); else loading.delete(m[1]); }
  }
  return [...loading];
}
async function startDaemon(h) {
  const offset = await fs.stat(h.logFile).then(s => s.size, () => 0);
  const since = async () => (await fs.readFile(h.logFile, "utf8").catch(() => "")).slice(offset);
  h.daemon = spawnDaemon(["daemon", "run", "--home", h.home], { env: h.env, stdio: ["ignore", openSync(h.logFile, "a"), openSync(h.logFile, "a")] });
  const alive = () => assert.equal(h.daemon.exitCode, null, `host ${h.name}'s daemon exited`);
  // 1. The daemon itself: listening (seconds).
  await waitUntil(`host ${h.name}'s daemon listening`, async () => { alive(); return (await since()).includes("Server listening on"); }, { baseMs: 60_000 });
  // 2. Its plugins compiled and started: only then does the CLI answer (a-restart-waits-for-plugin-start).
  const listenedAt = Date.now();
  try {
    await waitUntil(`host ${h.name}'s plugins started`, async () => { alive(); try { await h.cli("workspace", "ls"); return true; } catch { return false; } }, { baseMs: Number(process.env.MULTI_HOST_PLUGIN_START_MS) || 240_000 });
  } catch (error) {
    const pending = startingPlugins(await since());
    throw new Error(`${error.message}; still starting: ${pending.join(", ") || "none named in daemon.log"} (Paseo compiles each directory plugin on every start)`);
  }
  log(`host ${h.name}: listening, plugins started ${Math.round((Date.now() - listenedAt) / 1000)} s later`);
}
async function stopDaemon(h) {
  await h.client?.close().catch(() => {}); h.client = null;
  if (h.daemon && h.daemon.exitCode === null) {
    h.daemon.kill("SIGTERM");
    for (let i = 0; i < 40 && h.daemon.exitCode === null; i++) await sleep(250);
    if (h.daemon.exitCode === null) h.daemon.kill("SIGKILL");
  }
}
async function connect(h) {
  h.client = new DaemonClient({ url: h.url, clientId: `follow-multi-host-${h.name}`, clientType: "cli", reconnect: { enabled: false }, suppressSendErrors: true });
  await h.client.connect();
}
const call = (h, method, input) => h.client.invokePluginRpc("follow-up", method, input);
/** --lines: both lines on one host, each with its person. */
async function connectLines(h, slack = true) {
  const fake = lines[h.name], alice = 7001;
  const { status } = await call(h, "follow.telegram-token", { text: fake.telegram.token });
  fake.telegram.push({ message: { message_id: 1, date: 1_700_000_000, chat: { id: alice, type: "private" }, from: { id: alice, is_bot: false, first_name: "Alice" }, text: `/start ${status.pairing.code}` } });
  await waitUntil(`Telegram on ${h.name}`, async () => (await call(h, "follow.telegram-status", {})).paired.length === 1, { baseMs: 60_000 });
  if (!slack) return;
  await call(h, "follow.set-feature", { id: "slack", on: true });
  for (const box of ["app", "bot"]) await call(h, "follow.slack-token", { text: fake.slack[`${box}Token`], box });
  const { FAKE_DEVELOPER } = await import("../tests/support/fake-slack.ts");
  await call(h, "follow.slack-act", { action: "user", user: FAKE_DEVELOPER });
  await waitUntil(`Slack on ${h.name}`, async () => (await call(h, "follow.slack-status", {})).transport.state === "connected", { baseMs: 60_000 });
}
const readState = async h => JSON.parse(await fs.readFile(join(h.home, "plugin-data", "follow-up", "state.json"), "utf8").catch(() => "null"));

try {
  const pack = arg("--pack") ? resolve(arg("--pack")) : join(root, JSON.parse((await exec("npm", ["pack", "--json", "--pack-destination", root], { timeout: 180_000 })).stdout)[0].filename);
  const plugin = join(root, "follow-up"); await fs.mkdir(plugin);
  await exec("tar", ["-xzf", pack, "--strip-components=1", "-C", plugin]);
  await linkRuntimeDeps(plugin);
  const bin = join(root, "bin"); await fs.mkdir(bin);
  await fs.copyFile("scripts/fake-acp-agent.mjs", join(bin, "fake-acp-agent.mjs"));
  const ports = { a: await freePort(), b: await freePort() };
  if (PRS) {
    const gh = join(bin, "gh"); await fs.writeFile(gh, "#!/bin/sh\necho '[]'\n"); await fs.chmod(gh, 0o755);
    for (const name of ["a", "b"]) { const d = join(root, `github-${name}`); await fs.mkdir(d, { recursive: true }); githubs[name] = await fakeGithub({ dir: d, gh, handle: prsHandle(new Map(), name), handleGraphql: true, logins: ["fixture-kai"], active: "fixture-example" }); }
  }

  if (LINES) {
    const { fakeTelegram } = await import("../tests/support/fake-telegram.ts"), { fakeSlack } = await import("../tests/support/fake-slack.ts");
    for (const name of ["a", "b"]) lines[name] = { telegram: await fakeTelegram(), slack: await fakeSlack() };
  }
  for (const name of ["a", "b"]) {
    const dir = join(root, name), home = join(dir, "home"); await fs.mkdir(home, { recursive: true });
    const port = ports[name], url = `ws://127.0.0.1:${port}/ws`;
    const acme = { extends: "acp", label: "Acme ACP", description: "A fictional ACP agent (harness only)", command: [process.execPath, join(bin, "fake-acp-agent.mjs")], env: { FAKE_ACP_RECORD: join(dir, "acp-record.jsonl") } };
    // The page is served by A; B accepts it as a browser origin.
    await fs.writeFile(join(home, "config.json"), JSON.stringify(harnessConfig({ port, webUi: name === "a", providers: { [PROVIDER]: acme }, cors: pageOrigins(ports.a) })));
    // --assistant: the Assistant runs on the fictional ACP agent (FOLLOW_UP_OVERSEER_PROVIDER, harness only).
    const env = harnessEnv(dir, { home, ...(PRS ? { strip: githubs[name].strip } : {}), set: { ...(PRS ? { ...githubs[name].env, PATH: `${bin}:${process.env.PATH}` } : {}), PASEO_DAEMON_URL: url, PASEO_RELAY_ENABLED: "false", ...(name === "a" ? { PASEO_WEB_UI_ENABLED: "true" } : {}), ...(LINES ? { FOLLOW_UP_TELEGRAM_API: lines[name].telegram.base, FOLLOW_UP_SLACK_API: lines[name].slack.base } : {}), ...(argv.includes("--assistant") || LINES ? { FOLLOW_UP_OVERSEER_PROVIDER: `${PROVIDER}/acme-1` } : {}), ...(argv.includes("--hosts-card") && name === "b" ? { FOLLOW_UP_UPDATES_DEMO: "1" } : {}) } });
    const cli = async (...args) => JSON.parse((await exec("paseo", ["--home", home, "--json", ...args], { env, timeout: 600_000, maxBuffer: 8 << 20 })).stdout);
    const h = hosts[name] = { name, dir, home, port, url, env, cli, logFile: join(dir, "daemon.log"), followUp: withFollowUp.includes(name) };
    // --settings: the two hosts were set up differently before they met (invariant 481): each has its own default
    // reviewers on disk before its worker first starts, so neither value carries a stamp and the app asks once.
    if (argv.includes("--settings") && withFollowUp.length === 2) {
      const data = join(home, "plugin-data", "follow-up"); await fs.mkdir(data, { recursive: true });
      await fs.writeFile(join(data, "reviewers.json"), JSON.stringify({ version: 1, repos: {}, defaults: [{ login: name === "a" ? "alice" : "bob", name: null }], migratedAt: new Date(Date.now() - 86_400_000).toISOString() }));
    }
    await startDaemon(h);
    if (h.followUp) await cli("plugin", "install", plugin);
    await connect(h);
    h.serverId = (await fs.readFile(join(home, "server-id"), "utf8")).trim();
    summary.hosts[name] = { label: LABEL[name], followUp: h.followUp, workspaces: TITLES[name] };
  }
  summary.paseo = (await exec("paseo", ["--version"], { env: hosts.a.env })).stdout.trim();

  // Seed: workspaces and agents on both hosts (Paseo's own), Follow-up's question and Needs-you where it runs.
  for (const name of ["a", "b"]) {
    const h = hosts[name]; const api = createPaseoApi(h.client);
    if (h.followUp) {
      await waitUntil(`Follow-up's worker on ${name}`, async () => { try { await call(h, "follow.set-onboarding", { action: "finish" }); return true; } catch { return false; } }, { baseMs: 60_000 });
      await call(h, "follow.set-follow-settings", { enable_follow_every: false });
    }
    h.workspaces = [];
    for (const [i, w] of SEED[name].entries()) {
      const dir = join(h.dir, "projects", `acme-${name}-${i}`); await fs.mkdir(dir, { recursive: true });
      const ws = await api.workspaces.create({ title: w.title, source: { kind: "directory", path: dir } });
      const agent = await ws.agents.create({ config: { provider: `${PROVIDER}/acme-1`, modeId: "default" }, title: `${w.title} agent` });
      h.workspaces.push({ title: w.title, workspaceId: ws.id, agentId: agent.id });
      if (!h.followUp) continue;
      await waitUntil(`tracking ${w.title}`, async () => { try { await call(h, "follow.activate", { workspaceId: ws.id }); return true; } catch { return false; } }, { baseMs: 30_000 });
      await call(h, "follow.enroll", { workspaceId: ws.id, agentId: agent.id, goal: w.goal });
      if (w.question) await call(h, "follow.ask-question", { agentId: agent.id, ...w.question, options: w.question.options.map((label, k) => ({ letter: "AB"[k], label })), recommend: "A" });
      await call(h, "follow.needs-you", { agentId: agent.id, ...w.need });
      // --prs: host B's first workspace tracks example/app#402.
      if (PRS && name === "b" && i === 0) await call(h, "follow.register-pr", { agentId: agent.id, repo: "example/app", number: 402, stack: "Push defaults" });
    }
    summary.hosts[name].serverId = h.serverId;
  }
  // --assistant: two Assistants before the app has met both hosts (A's first: the one started first stays).
  if (LINES) await connectLines(hosts.b);
  if (argv.includes("--assistant") || LINES) for (const name of LINES ? ["a"] : STAYS === "b" ? ["b", "a"] : ["a", "b"]) { await call(hosts[name], "follow.overseer-start", {}); await sleep(1500); }
  log("seeded", JSON.stringify(Object.fromEntries(Object.entries(hosts).map(([n, h]) => [n, h.workspaces.map(w => w.title)]))));

  // The page: served by A, with both hosts in its registry before the app's first script.
  const ORIGIN = `http://localhost:${ports.a}`;
  const registry = registryValue([{ serverId: hosts.a.serverId, label: LABEL.a, port: ports.a }, { serverId: hosts.b.serverId, label: LABEL.b, port: ports.b }]);
  const { chromium } = createRequire(join(process.env.PLAYWRIGHT_CORE, "package.json"))("playwright-core");
  browser = await launchBrowser(chromium, { executablePath: process.env.CHROMIUM, headless: true });
  const context = await browser.newContext({ viewport: VIEWPORT, colorScheme: "light", reducedMotion: "reduce", timezoneId: "UTC", locale: "en-US" });
  await context.addInitScript(([key, value]) => { try { if (!localStorage.getItem(key)) localStorage.setItem(key, value); } catch {} }, [REGISTRY_KEY, registry]);
  const page = await context.newPage();
  const consoleErrors = [];
  page.on("console", m => { if (m.type() === "error") consoleErrors.push(m.text().slice(0, 300)); });
  page.on("pageerror", e => consoleErrors.push(`pageerror: ${String(e.message).slice(0, 300)}`));

  // What a region lists: the seeded titles found in visible text there, by host.
  const boxesIn = async scope => scope.locator("text=/Acme /").evaluateAll(els => els.map(e => { const r = e.getBoundingClientRect(); return { text: (e.innerText || e.textContent || "").trim(), x: r.x, y: r.y, width: r.width, height: r.height }; }));
  const ALL = [...TITLES.a, ...TITLES.b];
  const sidebarRegion = async () => { const box = await page.getByTestId("sidebar-nav-scroll").first().boundingBox().catch(() => null); return box ? { left: box.x, right: box.x + box.width } : { left: 0, right: 320 }; };
  const listedIn = async (scope, region = null) => byHost(titlesListed(await boxesIn(scope), ALL, region));
  const errorText = async () => (await page.locator("text=/error|failed|not available|disconnected|offline|unreachable|couldn.t/i").evaluateAll(els => els.filter(e => e.getBoundingClientRect().width > 0).map(e => (e.innerText || "").trim().slice(0, 160)))).filter(Boolean).slice(0, 8);

  async function step(id, what, work) {
    const file = `${mode}${arg("--empty") ? "-empty" : ""}${arg("--squeeze") ? `-squeeze-${arg("--squeeze")}` : ""}-${id}${TAG}.png`; const entry = { id, what, shot: file };
    const errorsBefore = consoleErrors.length;
    try { Object.assign(entry, (await work()) ?? {}); }
    catch (error) { entry.error = String(error.message ?? error).split("\n")[0].slice(0, 400); }
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(out, file) }).catch(e => { entry.shotError = String(e.message).slice(0, 200); });
    entry.url = page.url().replace(ORIGIN, "");
    entry.errorText = await errorText().catch(() => []);
    entry.consoleErrors = [...new Set(consoleErrors.slice(errorsBefore))].slice(0, 6);
    for (const h of Object.values(hosts)) { const crashes = daemonCrashes(await fs.readFile(h.logFile, "utf8").catch(() => "")); if (crashes.length) entry[`crashes_${h.name}`] = crashes.slice(-3); }
    summary.steps.push(entry); log(JSON.stringify(entry));
    return entry;
  }
  const settle = (ms = 4000) => page.waitForTimeout(ms);
  const closeSheets = async () => { await page.getByRole("button", { name: "Close", exact: true }).last().click({ timeout: 1500 }).catch(() => {}); };
  const goHome = async serverId => { await page.goto(homeUrl(ORIGIN, serverId)); await closeSheets(); await settle(6000); };
  const homeList = async () => {
    const search = page.getByRole("textbox", { name: /Search/ }).first();
    const box = await search.boundingBox({ timeout: 10_000 }).catch(() => null);
    // The strip's text carries Home's Needs-you number (invariant 402: one number over every host).
    const strip = await page.getByRole("toolbar", { name: "Status", exact: true }).first().innerText({ timeout: 3000 }).catch(() => null);
    return { onHome: !!box, strip: strip?.replace(/\s+/g, " ") ?? null, home: box ? await listedIn(page, { left: box.x - 40, right: VIEWPORT.width }) : null, paseoSidebar: await listedIn(page, await sidebarRegion()) };
  };
  // Catch up on a host's route: how many cards its deck deals, and which seeded titles it shows.
  const catchUp = async serverId => {
    await page.goto(`${homeUrl(ORIGIN, serverId)}?param.view=catchup&param.n=${Date.now()}`); await closeSheets(); await settle(5000);
    const text = (await page.locator("body").innerText({ timeout: 5000 }).catch(() => "")).replace(/\s+/g, " ");
    return { deck: text.match(/\b\d+ of \d+\b/)?.[0] ?? null, nothingNeeds: /Nothing needs you/i.test(text), catchUp: await listedIn(page, { left: 0, right: VIEWPORT.width }) };
  };
  const pickSidebarView = async () => {
    await page.goto(`${ORIGIN}/settings/sidebar`); await settle(3000);
    await page.getByText("Default view", { exact: true }).first().click({ timeout: 15_000 });
    await settle(800);
    const options = await page.getByText(/^Follow-up: Needs you/).filter({ visible: true }).allInnerTexts();
    const menu = await page.getByRole("menuitem").filter({ visible: true }).allInnerTexts().catch(() => []);
    await page.getByText("Follow-up: Needs you", { exact: true }).filter({ visible: true }).last().click({ timeout: 10_000 });
    await settle(1000);
    return { viewOptions: options.length, menu: menu.map(t => t.trim()).filter(Boolean) };
  };
  // Phones: the sidebar is Paseo's drawer, opened from its menu button.
  // A plugin screen shows a back arrow, not the menu button: from one, go to Paseo's main page and open the drawer there.
  const openDrawer = async () => { if (!PHONE) return;
    const view = page.getByTestId("plugin-sidebar-view").first();
    if (await view.isVisible().catch(() => false)) return;
    let menu = page.getByRole("button", { name: /sidebar|menu|navigation/i }).first();
    if (!(await menu.isVisible().catch(() => false))) { await page.goto(ORIGIN); await closeSheets(); await settle(4000); menu = page.getByRole("button", { name: /sidebar|menu|navigation/i }).first(); }
    if (await menu.isVisible().catch(() => false)) await menu.click({ timeout: 5000 }).catch(() => {});
    else await page.mouse.click(34, 36); // Paseo's phone header: the menu glyph sits top left
    await settle(1500); };
  // --squeeze auto|short|zero: the sidebar view's frame with no definite height (auto), a very short one (120px) or none (1px), as a
  // desktop app's sidebar may give it; what the view draws must still be one list, nothing drawn over anything.
  const SQUEEZE = arg("--squeeze");
  const squeeze = async () => { if (!SQUEEZE) return; await page.evaluate(how => {
    const el = document.querySelector('[data-testid="plugin-sidebar-view"]'); if (!el) return;
    el.style.flex = "none"; el.style.height = how === "short" ? "120px" : how === "zero" ? "1px" : "auto"; el.style.overflow = "visible";
  }, SQUEEZE); await settle(800); };
  // Visible texts in the view drawn over one another: what #627's stacked host headers looked like.
  const overlaps = async view => view.evaluate(root => {
    const boxes = [...root.querySelectorAll("div, span")].filter(e => e.childElementCount === 0 && (e.textContent || "").trim())
      .map(e => ({ t: e.textContent.trim().slice(0, 40), r: e.getBoundingClientRect() })).filter(b => b.r.width > 0 && b.r.height > 0);
    const out = [];
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i].r, b = boxes[j].r;
      const w = Math.min(a.right, b.right) - Math.max(a.left, b.left), h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (w > 4 && h > Math.min(a.height, b.height) * 0.5) out.push([boxes[i].t, boxes[j].t]);
    }
    return out.slice(0, 10);
  });
  const viewList = async () => {
    await squeeze();
    const view = page.getByTestId("plugin-sidebar-view").first();
    const present = await view.isVisible().catch(() => false);
    const box = present ? await view.boundingBox().catch(() => null) : null;
    return { sidebarView: present, listed: present ? await listedIn(view) : null, viewHeight: box?.height ?? null,
      hostHeaders: present ? await view.getByText(/^host-[ab]$/).count().catch(() => 0) : null, overlaps: present ? await overlaps(view).catch(e => String(e)) : null };
  };
  // Opens a workspace by its title in whatever sidebar shows; when that sidebar doesn't list it (the sidebar view lists
  // only one host's Follow-up workspaces), it goes to the workspace's route and says so.
  const openSidebarTitle = async title => {
    const view = page.getByTestId("plugin-sidebar-view").first();
    const scope = (await view.isVisible().catch(() => false)) ? view : page;
    const row = scope.getByText(title).first();
    if (await row.isVisible().catch(() => false)) { await row.click({ timeout: 15_000 }); await settle(5000); return { via: "sidebar" }; }
    const ws = Object.values(hosts).flatMap(h => h.workspaces.map(w => ({ ...w, serverId: h.serverId }))).find(w => w.title === title);
    await page.goto(`${ORIGIN}/h/${ws.serverId}/workspace/${ws.workspaceId}`); await settle(6000);
    return { via: "route (not in the sidebar)" };
  };
  const openSidePanel = async () => {
    await page.keyboard.press("Control+k"); await page.keyboard.type("Follow-up: open in the side panel");
    const item = page.getByText("Follow-up: open in the side panel").first();
    const found = await item.waitFor({ timeout: 8000 }).then(() => true, () => false);
    if (found) await page.keyboard.press("Enter"); else await page.keyboard.press("Escape");
    await settle(5000);
    return { commandFound: found };
  };
  const [bQuestion] = SEED.b; const bTitle = bQuestion?.title ?? TITLES.a[0];
  const bQ1 = async () => (await readState(hosts.b))?.workspaces?.find(w => w.id === hosts.b.workspaces[0].workspaceId)?.questions?.find(q => q.id === "Q1") ?? null;
  const aQ1 = async () => (await readState(hosts.a))?.workspaces?.find(w => w.id === hosts.a.workspaces[0].workspaceId)?.questions?.find(q => q.id === "Q1") ?? null;

  await page.goto(ORIGIN); await closeSheets(); await settle(8000);
  summary.registryAfterLoad = await page.evaluate(key => { try { return JSON.parse(localStorage.getItem(key) ?? "null")?.map(h => ({ serverId: h.serverId, label: h.label, connections: h.connections?.map(c => c.endpoint ?? c.type) })); } catch { return "unreadable"; } }, REGISTRY_KEY);

  // 7. settings-name-their-host (invariant 453): which host a settings screen is for, and the way to the other's.
  const settingsUrl = (serverId, screen = "projects") => `${ORIGIN}/settings/hosts/${serverId}/plugins/follow-up/${screen}`;
  const hostBar = async () => {
    const bar = page.getByTestId("follow-up-settings-host").filter({ visible: true }).first(); // Paseo keeps the screen it left mounted, hidden
    const shown = await bar.isVisible().catch(() => false);
    return { hostBar: shown ? (await bar.innerText()).replace(/\s+/g, " ").trim() : null };
  };
  const goSettings = async (serverId, screen) => { await page.goto(settingsUrl(serverId, screen)); await closeSheets(); await settle(6000); return { ...(await hostBar()), onHost: Object.values(hosts).find(h => page.url().includes(h.serverId))?.name ?? null }; };
  // Invariant 481: hosts that keep settings the same show one line and no link (only a host on an older Follow-up keeps
  // its link), so a missing link is the expected state there, recorded rather than failed.
  const followLink = async to => {
    const link = page.getByTestId(`follow-up-settings-host-${to.serverId}`).filter({ visible: true }).first();
    if (!(await link.isVisible().catch(() => false))) return { ...(await hostBar()), link: "none: settings are kept the same on every host (invariant 481)" };
    await link.click({ timeout: 10_000 }); await settle(5000);
    return { ...(await hostBar()), onHost: Object.values(hosts).find(h => page.url().includes(h.serverId))?.name ?? null, screen: page.url().split("/").pop() };
  };
  const settingsSteps = async () => {
    if (mode === "both") {
      await step("7a-settings-host-a", "Follow-up settings (General) on host A: names host-a, links to host-b", async () => goSettings(hosts.a.serverId, "projects"));
      await step("7b-settings-link-to-b", "Its link opens host B's settings", async () => followLink(hosts.b));
      await step("7c-settings-agents-host-b", "Agents tab on host B: names host-b, links to host-a", async () => goSettings(hosts.b.serverId, "agents"));
      await step("7d-settings-link-to-a", "Its link opens host A's Agents tab", async () => followLink(hosts.a));
    } else {
      const fu = hosts[withFollowUp[0]];
      await step("7a-settings-one-host", `Follow-up settings on host ${fu.name}, the only host with Follow-up: no host line`, async () => goSettings(fu.serverId, "projects"));
    }
    const fu = hosts[withFollowUp[0]];
    for (const [size, viewport] of [["phone", { width: 390, height: 844 }], ["1024", { width: 1024, height: 768 }], ["1440", { width: 1440, height: 1000 }], ["1920", { width: 1920, height: 1080 }], ["2560", { width: 2560, height: 1440 }]]) {
      for (const scheme of ["light", "dark"]) {
        await page.setViewportSize(viewport); await page.emulateMedia({ colorScheme: scheme });
        await step(`7r-${size}-${scheme}`, `Settings on host ${fu.name} at ${size}, ${scheme}`, async () => goSettings(fu.serverId, "projects"));
      }
    }
    await page.setViewportSize(VIEWPORT); await page.emulateMedia({ colorScheme: "light" });
  };

  // --repro dispatch (mode both): a one-shot request in Home's route (`?new=<nonce>`, Dispatch) must act once. Opens
  // Dispatch from the sidebar's row, closes it, then does what remounts Home without asking for Dispatch: switches host
  // with Paseo's host picker (it carries the params), restarts that host (the screen waits, then shows again: Paseo 0.21
  // keeps the client mounted across the reconnect, getpaseo/paseo#12827, older hosts mount it again), and
  // clicks the Assistant. Each step records whether Dispatch's dialog is open (one-shot-route-requests-act-once).
  const REPRO = arg("--repro");
  // 8. one-assistant-on-one-host (invariant 478).
  const readJson = async (h, file) => JSON.parse(await fs.readFile(join(h.home, "plugin-data", "follow-up", file), "utf8").catch(() => "null"));
  const openAssistant = async serverId => {
    // Follow-up's own route to the Assistant (a one-shot request, invariant 452), never Paseo's sidebar row for the
    // Assistant's workspace, which opens its chat; the click below is only the fallback.
    await page.goto(`${ORIGIN}/h/${serverId}/plugin/follow-up/surface/follow-up?param.item=overseer`); await closeSheets(); await settle(6000);
    if (await page.getByTestId("follow-up-assistant-host").filter({ visible: true }).count()) {
      const meta = page.getByTestId("follow-up-assistant-host").filter({ visible: true }).first();
      return { header: (await meta.innerText()).trim(), onHost: Object.values(hosts).find(h => page.url().includes(h.serverId))?.name ?? null };
    }
    await goHome(serverId); await openDrawer();
    // Follow-up's own Assistant row (Home's list, right of Paseo's sidebar on desktop; the drawer's sidebar view on a
    // phone), never Paseo's sidebar row for the Assistant's workspace, which opens its chat.
    const rows = page.getByText("Assistant", { exact: true }).filter({ visible: true });
    for (let i = 0; i < await rows.count(); i++) {
      const ours = await rows.nth(i).evaluate(e => !!e.closest('[data-testid="plugin-sidebar-view"]') || !e.closest('[data-testid="sidebar-nav-scroll"]')).catch(() => false);
      if (ours) { await rows.nth(i).click({ timeout: 15_000 }).catch(() => {}); break; }
    }
    await settle(5000);
    const meta = page.getByTestId("follow-up-assistant-host").filter({ visible: true }).first();
    return { header: await meta.innerText({ timeout: 5000 }).then(t => t.trim(), () => null), onHost: Object.values(hosts).find(h => page.url().includes(h.serverId))?.name ?? null };
  };
  // Whose list draws each project group named like the Assistant's ("overseer-home"): Follow-up's sidebar view
  // (plugin-sidebar-view) or Paseo's own workspace tree (sidebar-nav-scroll), with the rows each group holds.
  const projectGroups = async () => page.evaluate(() => [...document.querySelectorAll("*")]
    .filter(e => e.childElementCount === 0 && e.textContent?.trim() === "overseer-home" && e.offsetParent !== null)
    .map(e => ({ inFollowUpView: !!e.closest('[data-testid="plugin-sidebar-view"]'), inPaseoTree: !!e.closest('[data-testid="sidebar-nav-scroll"]'),
      testIds: (() => { const ids = []; for (let n = e.parentElement; n && ids.length < 6; n = n.parentElement) { const id = n.getAttribute("data-testid"); if (id) ids.push(id); } return ids; })() })));
  const assistantSettings = async serverId => {
    const r = await goSettings(serverId, "projects");
    const line = await page.getByTestId("follow-up-settings-assistant").filter({ visible: true }).first().innerText({ timeout: 5000 }).catch(() => null);
    const notice = await page.getByTestId("follow-up-settings-assistant-notice").filter({ visible: true }).first().innerText({ timeout: 2000 }).catch(() => null);
    return { ...r, assistantLine: line, notice };
  };
  const fleetFiles = async () => ({
    fleetA: (await readJson(hosts.a, "fleet.json"))?.record ?? null, fleetB: (await readJson(hosts.b, "fleet.json"))?.record ?? null,
    retiredB: (await readJson(hosts.b, "fleet.json"))?.retired ?? null,
    overseerB: await call(hosts.b, "follow.overseer-status", {}).then(s => ({ agentId: s.agentId, workspaceId: s.workspaceId }), e => String(e.message)),
  });
  // Presses on the Assistant from both hosts' routes: which host's chat each one opened.
  const pressSteps = async () => {
    const stays = hosts[STAYS], other = hosts[STAYS === "a" ? "b" : "a"];
    const status = h => readJson(h, "overseer.json").then(s => ({ agentId: s.agentId, workspaceId: s.workspaceId }));
    await step("17a-one-stays", `The app settles on host ${STAYS}'s Assistant; host ${other.name}'s stepped aside, its overseer.json kept`, async () => {
      const picked = await pickSidebarView(); await goHome(other.serverId);
      await waitUntil("the other Assistant stepped aside", async () => !!(await readJson(other, "fleet.json"))?.retired, { baseMs: 60_000 });
      return { ...picked, runs: await status(stays), old: await status(other) };
    });
    const runs = await status(stays), old = await status(other);
    const opened = async () => { await settle(7000); const url = decodeURIComponent(page.url());
      const text = await page.locator("body").innerText().catch(() => "");
      return { right: url.includes(stays.serverId) && (url.includes(runs.workspaceId) || url.includes(runs.agentId)), openedOld: url.includes(old.workspaceId) || url.includes(old.agentId), onHost: Object.values(hosts).find(h => url.includes(h.serverId))?.name ?? null, archivedNote: /archived/i.test(text) }; };
    const pressRow = () => page.getByTestId("plugin-sidebar-view").first().getByText("Assistant", { exact: true }).filter({ visible: true }).first().click({ timeout: 15_000 });
    const panelOn = async h => { await page.goto(`${ORIGIN}/h/${h.serverId}/plugin/follow-up/surface/follow-up?param.view=overseer&param.n=${Date.now()}`); await closeSheets(); await settle(6000); };
    const openFull = () => page.getByRole("button", { name: /^Open full/ }).filter({ visible: true }).first().click({ timeout: 15_000 });
    // Inside the app, never a page load: what Settings told the page has to still be there when the press comes.
    const inApp = async path => { await page.evaluate(p => { history.pushState(null, "", p); dispatchEvent(new PopStateEvent("popstate")); }, path); await settle(6000); };
    for (const h of [other, stays]) {
      await step(`17b-row-on-${h.name}`, `The Assistant's row in the sidebar view, on host ${h.name}'s route`, async () => {
        await goHome(h.serverId); await openDrawer();
        await pressRow(); return opened();
      });
      await step(`17c-open-full-on-${h.name}`, `Open full in the Assistant's panel, on host ${h.name}'s route`, async () => {
        await panelOn(h); await openFull(); return opened();
      });
    }
    // Settings publishes the same hosts its own way: opened and left again, a press still goes to the same chat.
    const settingsAndBack = async () => {
      await page.evaluate(() => { globalThis.__samePage = true; }); await inApp(settingsUrl(other.serverId, "agents"));
      const inSettings = await hostBar(); await page.goBack(); await settle(6000);
      return { ...inSettings, samePage: await page.evaluate(() => globalThis.__samePage === true) };
    };
    await step("17e-row-after-settings", `Settings opened and left on host ${other.name}'s route, then the Assistant's row`, async () => {
      await goHome(other.serverId); await openDrawer(); const was = await settingsAndBack(); await openDrawer(); await pressRow(); return { ...was, ...(await opened()) };
    });
    await step("17f-open-full-after-settings", `The Assistant's panel on host ${other.name}'s route, Settings opened and left, then Open full`, async () => {
      await panelOn(other); const was = await settingsAndBack(); await openFull(); return { ...was, ...(await opened()) };
    });
    // Its host stopped: whatever still shows on the other host's route, no press opens that one's old chat. That route
    // is opened first: once stopped, the host may be the one that served the page.
    await goHome(other.serverId); await openDrawer(); await stopDaemon(stays);
    await step("17d-its-host-stopped", `Host ${stays.name} stopped, on host ${other.name}'s route: the row if it shows, then the panel's Open full if it shows`, async () => {
      await settle(8000);
      const row = page.getByTestId("plugin-sidebar-view").first().getByText("Assistant", { exact: true }).filter({ visible: true }).first();
      const rowShown = await row.isVisible().catch(() => false); let afterRow = null;
      if (rowShown) { await row.click({ timeout: 5000 }); afterRow = await opened(); }
      const full = page.getByRole("button", { name: /^Open full/ }).filter({ visible: true }).first();
      const fullShown = await full.isVisible().catch(() => false);
      if (fullShown) await full.click({ timeout: 5000 });
      const checked = [rowShown && "the row", fullShown && "Open full"].filter(Boolean).join(" and ");
      return { rowShown, afterRow, fullShown, checked: checked || `only that nothing on host ${other.name}'s route offers the Assistant`, ...(await opened()) };
    });
  };
  const assistantSteps = async () => {
    await step("8a-assistant-on-b-route", "Home on host B's route, the Assistant opened: the panel says it lives on host-a", async () => ({ ...(await openAssistant(hosts.b.serverId)), ...(await fleetFiles()) }));
    await step("8b-settings-on-b", "Settings on host B: what runs on host-a, and that B's own Assistant stopped", async () => assistantSettings(hosts.b.serverId));
    await step("8c-courier", "After the courier's minute: host A holds host B's rows (follow.assistant-host on A)", async () => {
      await goHome(hosts.a.serverId); await settle(70_000);
      const view = await call(hosts.a, "follow.assistant-host", {}).catch(e => String(e.message));
      const onB = await call(hosts.b, "follow.assistant-host", {}).catch(e => String(e.message));
      return { onA: view, onB };
    });
    for (const [size, viewport] of [["phone", { width: 390, height: 844 }], ["1440", { width: 1440, height: 1000 }], ["2560", { width: 2560, height: 1440 }]]) {
      for (const scheme of ["light", "dark"]) {
        await page.setViewportSize(viewport); await page.emulateMedia({ colorScheme: scheme });
        await step(`8r-panel-${size}-${scheme}`, `The Assistant from host B's route at ${size}, ${scheme}`, async () => ({ ...(await openAssistant(hosts.b.serverId)), groups: await projectGroups() }));
        await step(`8r-settings-${size}-${scheme}`, `Settings on host B at ${size}, ${scheme}`, async () => assistantSettings(hosts.b.serverId));
      }
    }
    await page.setViewportSize(VIEWPORT); await page.emulateMedia({ colorScheme: "light" });
  };
  // 10. the-hosts-card-updates-every-host-to-one-version (invariant 493): every host's version on Settings → General.
  const bDemo = async view => fs.writeFile(join(hosts.b.home, "plugin-data", "follow-up", "updates-demo.json"), JSON.stringify(view));
  const hostsCard = async () => {
    const card = page.getByTestId("follow-up-hosts-card").filter({ visible: true }).first();
    const shown = await card.isVisible().catch(() => false);
    return { hostsCard: shown ? (await card.innerText()).replace(/\s+/g, " ").trim().slice(0, 600) : null, updateAll: await page.getByTestId("follow-up-hosts-update-all").filter({ visible: true }).count() };
  };
  const hostsCardSteps = async () => {
    await bDemo({ version: "2.8.0", installKind: "npm", mode: "notify", phase: { kind: "available", version: "2.8.1", publishedAt: null } });
    await step("10a-card-ready", "Settings → General on host A: the Hosts card, host-b behind with Update", async () => { const r = await goSettings(hosts.a.serverId, "projects"); await settle(3000); return { ...r, ...(await hostsCard()) }; });
    for (const [size, viewport] of [["1440", { width: 1440, height: 1000 }], ["2560", { width: 2560, height: 1440 }], ["phone", { width: 390, height: 844 }]]) for (const scheme of ["light", "dark"]) {
      await page.setViewportSize(viewport); await page.emulateMedia({ colorScheme: scheme });
      await step(`10r-${size}-${scheme}`, `The Hosts card at ${size}, ${scheme}`, async () => { await goSettings(hosts.a.serverId, "projects"); await settle(2000); return hostsCard(); });
      // The whole page with Updates' fold open, as tall as its scroller: which rows say they are every host's.
      if (scheme === "light" || size === "2560") continue;
      await page.emulateMedia({ colorScheme: "light" });
      await step(`10r-open-${size}`, `General with two hosts, Updates' fold open, at ${size}`, async () => {
        await goSettings(hosts.a.serverId, "projects"); await settle(2000);
        const fold = page.getByRole("button", { name: / versions · / }).filter({ visible: true }).first();
        if (await fold.getAttribute("aria-expanded") !== "true") await fold.click();
        await page.mouse.move(2, 2); // its tooltip would cover the first row
        const tall = await page.evaluate(() => Math.max(...[...document.querySelectorAll("*")].filter(el => el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)).map(el => el.scrollHeight - el.clientHeight), 0));
        await page.setViewportSize({ width: viewport.width, height: Math.min(viewport.height + tall + 40, 7000) });
        return { everyHost: await page.getByText(/The same on every host\.$/).filter({ visible: true }).count() };
      });
    }
    await page.setViewportSize(VIEWPORT); await page.emulateMedia({ colorScheme: "light" });
    await bDemo({ version: "2.8.0", installKind: "npm", mode: "notify", phase: { kind: "waiting", version: "2.8.1", busy: "2 agents are mid-turn", idleAt: null, capAt: "+86400000", capped: false } });
    await step("10b-card-waiting", "Host B waits for its agents: Update now", async () => { await goSettings(hosts.b.serverId, "projects"); await settle(3000); return hostsCard(); });
    await step("10c-agent-view", "updates_status's hosts on host A (follow.updates)", async () => ({ hostsOnA: (await call(hosts.a, "follow.updates", {}).catch(e => ({ error: String(e.message) })))?.hosts ?? null }));
    await stopDaemon(hosts.b);
    await step("10d-card-b-offline", "Host B stopped: its version when last seen", async () => { await goSettings(hosts.a.serverId, "projects"); await settle(4000); return hostsCard(); });
    for (const scheme of ["light", "dark"]) { await page.emulateMedia({ colorScheme: scheme }); await step(`10r-offline-${scheme}`, `B offline, ${scheme}`, async () => { await goSettings(hosts.a.serverId, "projects"); await settle(2000); return hostsCard(); }); }
    await page.emulateMedia({ colorScheme: "light" });
  };
  // 15. a line is connected on the Assistant's host (invariant 478, docs/channels.md#two-hosts).
  const lineShots = async (state, what, { sizes, open = true }) => {
    for (const [size, viewport, schemes] of sizes) for (const scheme of schemes) for (const app of ["Telegram", "Slack"]) {
      await page.setViewportSize(viewport); await page.emulateMedia({ colorScheme: scheme });
      await step(`${state}-${app.toLowerCase()}-${size}-${scheme}`, `${what} (${app}, ${size}, ${scheme})`, async () => {
        if (open) await goSettings(hosts.b.serverId, "agents");
        const headings = page.getByText(new RegExp(`^${app}( on laptop)?$`)).filter({ visible: true });
        await headings.first().waitFor({ timeout: 60_000 });
        await settle(1500);
        await headings.first().evaluate(el => el.scrollIntoView({ block: "start" }));
        await settle(500);
        // What the shot is about, from this app's heading down (the other app's section is above it).
        const boxes = [], from = (await headings.first().boundingBox()).y;
        for (const marks of [headings, ...["line-on", "line-elsewhere", ...(state === "15b" && app === "Telegram" ? ["telegram-status"] : [])].map(id => page.getByTestId(id))]) for (const el of await marks.filter({ visible: true }).all()) {
          const b = await el.boundingBox();
          if (b && b.y >= from && b.y + b.height < viewport.height) boxes.push([b.x - 5, b.y - 5, b.width + 10, b.height + 10].map(v => Math.max(0, Math.round(v))).join(","));
        }
        return { titles: await headings.allInnerTexts(), boxes, overflow: await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1) };
      });
    }
    await page.setViewportSize(VIEWPORT); await page.emulateMedia({ colorScheme: "light" });
  };
  const DESKTOP = [String(VIEWPORT.width), VIEWPORT], DESKTOP_BOTH = [...DESKTOP, ["light", "dark"]], [width, height] = "390x844".split("x").map(Number), PHONE_DARK = ["phone", { width, height }, ["dark"]];
  const lineSteps = async () => {
    await goSettings(hosts.b.serverId, "agents"); await settle(8000);
    await lineShots("15a", "Settings on laptop's route: dev-box's cards to set up, and the lines laptop already had", { sizes: [DESKTOP_BOTH, PHONE_DARK] });
    lines.a.telegram.fail("getUpdates", 409, "Conflict: terminated by other getUpdates request", 100_000);
    const { FAKE_DEVELOPER } = await import("../tests/support/fake-slack.ts");
    await call(hosts.a, "follow.telegram-token", { text: lines.a.telegram.token });
    await call(hosts.a, "follow.set-feature", { id: "slack", on: true });
    for (const box of ["app", "bot"]) await call(hosts.a, "follow.slack-token", { text: lines.a.slack[`${box}Token`], box });
    await call(hosts.a, "follow.slack-act", { action: "user", user: FAKE_DEVELOPER });
    await waitUntil("the conflict", async () => (await call(hosts.a, "follow.telegram-status", {})).transport.state === "conflict", { baseMs: 60_000 });
    await lineShots("15b", "Both connected: laptop's can be disconnected in one press", { sizes: [DESKTOP_BOTH, PHONE_DARK] });
    await goSettings(hosts.b.serverId, "agents"); await settle(4000);
    await stopDaemon(hosts.a); await settle(6000);
    await lineShots("15c", "dev-box stopped", { sizes: [[...DESKTOP, ["light"]]], open: false });
  };
  // 9. your-settings-are-the-same-on-every-host (invariant 481): the first-meeting card where the hosts already
  // differ (Settings and Home), what differs, the developer's pick carried to both hosts, then the one top line.
  const meeting = async () => {
    const card = page.getByTestId("follow-up-settings-meeting").filter({ visible: true }).first();
    const shown = await card.isVisible().catch(() => false);
    return { meetingCard: shown ? (await card.innerText()).replace(/\s+/g, " ").trim().slice(0, 400) : null };
  };
  const sameLine = async () => ({ sameLine: await page.getByTestId("follow-up-settings-same").filter({ visible: true }).first().innerText({ timeout: 3000 }).catch(() => null) });
  // What each worker holds for the reviewers (follow.settings-sync): the value hash, when and from which host.
  const syncViews = async () => Object.fromEntries(await Promise.all(Object.values(hosts).map(async h => { const v = await call(h, "follow.settings-sync", {}).catch(e => String(e.message)); return [h.name, typeof v === "string" ? v : { reviewers: Object.fromEntries(Object.entries(v.fields).filter(([k]) => k.startsWith("reviewers."))), choice: v.choice }]; })));
  // The app's side (client/settings-sync.ts keeps it on globalThis): which copies it has, what it found unsettled.
  const appSync = async () => page.evaluate(() => { const s = globalThis.__followUpSettingsSync; return s ? { copies: s.copies.map(c => ({ hostId: c.hostId, label: c.label, online: c.online, client: !!c.client })), views: [...s.views.keys()], older: [...s.older], state: { synced: s.state.synced.length, unsettled: s.state.unsettled.map(d => d.key), offer: s.state.offer.map(o => o.label), pending: s.state.pending } } : null; }).catch(e => String(e.message));
  const reviewersOn = async () => Object.fromEntries(await Promise.all(Object.values(hosts).map(async h => [h.name, (await readJson(h, "reviewers.json"))?.defaults?.map(r => r.login) ?? null])));
  const sameSettingsSteps = async () => {
    const SIZES = [["1440", { width: 1440, height: 1000 }], ["2560", { width: 2560, height: 1440 }], ["phone", { width: 390, height: 844 }]];
    await step("9a-meeting-settings", "Settings on host A: the hosts differ, so the one-time card asks which to keep", async () => { const r = await goSettings(hosts.a.serverId, "projects"); await settle(4000); return { ...r, ...(await meeting()), reviewers: await reviewersOn(), sync: await syncViews(), app: await appSync() }; });
    await step("9b-meeting-home", "Home on host A: the same card", async () => { await goHome(hosts.a.serverId); return meeting(); });
    await step("9c-meeting-details", "What differs: open by default for three or fewer", async () => {
      await goSettings(hosts.a.serverId, "projects"); await settle(3000);
      // Three differences or fewer show open; a longer list opens on See what differs.
      const toggle = page.getByTestId("follow-up-settings-meeting-details").filter({ visible: true }).first();
      if (await toggle.isVisible().catch(() => false)) { await toggle.click({ timeout: 10_000 }); await settle(800); }
      return { list: await page.getByTestId("follow-up-settings-meeting-list").filter({ visible: true }).first().innerText({ timeout: 3000 }).catch(() => null) };
    });
    for (const [size, viewport] of SIZES) for (const scheme of ["light", "dark"]) {
      await page.setViewportSize(viewport); await page.emulateMedia({ colorScheme: scheme });
      await step(`9r-meeting-${size}-${scheme}`, `The card on Settings at ${size}, ${scheme}`, async () => { await goSettings(hosts.a.serverId, "projects"); return meeting(); });
      await step(`9r-home-${size}-${scheme}`, `The card on Home at ${size}, ${scheme}`, async () => { await goHome(hosts.a.serverId); return meeting(); });
    }
    await page.setViewportSize(VIEWPORT); await page.emulateMedia({ colorScheme: "light" });
    await step("9d-use-host-b", "Use host-b's: both hosts take B's reviewers and the card leaves", async () => {
      await goSettings(hosts.a.serverId, "projects"); await settle(3000);
      await page.getByTestId(`follow-up-settings-use-${hosts.b.serverId}`).filter({ visible: true }).first().click({ timeout: 10_000 });
      let reviewers = null;
      for (let i = 0; i < 20; i++) { await settle(1500); reviewers = await reviewersOn(); if (reviewers.a?.[0] === "bob" && reviewers.b?.[0] === "bob") break; }
      return { reviewers, ...(await meeting()), ...(await sameLine()) };
    });
    for (const [size, viewport] of SIZES) for (const scheme of ["light", "dark"]) {
      await page.setViewportSize(viewport); await page.emulateMedia({ colorScheme: scheme });
      await step(`9r-same-${size}-${scheme}`, `Settings once both hosts match, at ${size}, ${scheme}`, async () => { const r = await goSettings(hosts.b.serverId, "projects"); return { ...r, ...(await sameLine()), ...(await meeting()) }; });
    }
    await page.setViewportSize(VIEWPORT); await page.emulateMedia({ colorScheme: "light" });
  };

  // 11. dispatch-starts-on-the-chosen-host (invariant 505): Dispatch on Home (host A) shows the Host row with two
  // hosts; picking host-b moves the dialog there, and Start creates the workspace on B (read back from B's records).
  const dispatchDialog = () => page.getByRole("dialog", { name: "Dispatch" }).filter({ visible: true }).first();
  const openDispatch = async () => { await page.goto(`${homeUrl(ORIGIN, hosts.a.serverId)}?param.new=${Date.now()}`); await closeSheets(); await settle(6000); return dispatchDialog().waitFor({ timeout: 15_000 }).then(() => true, () => false); };
  const hostRow = async () => {
    const row = page.getByTestId("follow-up-new-host").filter({ visible: true }).first();
    if (!(await row.isVisible().catch(() => false))) return { hostRow: null };
    const chips = await row.locator('[role="radio"]').evaluateAll(els => els.map(e => ({ label: e.getAttribute("aria-label"), checked: e.getAttribute("aria-checked"), text: e.textContent })));
    return { hostRow: chips, why: await page.getByTestId("follow-up-new-host-why").filter({ visible: true }).first().innerText({ timeout: 2000 }).catch(() => null) };
  };
  const recordsOn = async h => (await call(h, "follow.dispatch-records", {}).catch(e => ({ records: [], error: String(e.message) }))).records?.map(r => ({ title: r.title ?? r.source?.title ?? null, state: r.state ?? r.status ?? null })) ?? null;
  const dispatchSteps = async () => {
    // The Host row is part of the preview, so it shows once there is a source: type the task first.
    const describe = async () => { await page.getByPlaceholder("Describe the task, or paste a link").filter({ visible: true }).first().fill("Acme: add a CSV export for invoices"); await settle(4000);
      // On a phone the preview is the next step: tap the source row to open it.
      if ((page.viewportSize()?.width ?? 1440) < 600) { await page.getByRole("button", { name: /^Start from your words/ }).filter({ visible: true }).first().click({ timeout: 8000 }).catch(() => {}); await settle(3000); } };
    const pickHostChip = async h => { await page.getByTestId(`follow-up-new-host-${h.serverId}`).filter({ visible: true }).first().click({ timeout: 8000 }); await settle(4000); };
    await step("11a-host-row", "Dispatch on Home (host A), a task typed: the Host row with both hosts and why one is picked", async () => { const opened = await openDispatch(); await describe(); return { opened, ...(await hostRow()) }; });
    await step("11a2-pick-a", "Pick host-a: the projects are A's", async () => { await pickHostChip(hosts.a); return hostRow(); });
    await step("11b-pick-b", "Pick host-b: the dialog's projects and preview come from B", async () => { await pickHostChip(hosts.b); return hostRow(); });
    await step("11c-start-on-b", "Pick B's project and Start: the workspace is created on host B", async () => {
      const project = page.getByRole("button", { name: /^Start in acme-b-0/ }).filter({ visible: true }).first();
      const picked = await project.click({ timeout: 8000 }).then(() => true, () => false); await settle(5000);
      const go = page.getByRole("button", { name: /^Create PR/ }).filter({ visible: true }).first();
      const started = await go.click({ timeout: 8000 }).then(() => true, () => false);
      const onB = await waitUntil("B's dispatch record", async () => { const r = await recordsOn(hosts.b); return r?.length ? r : null; }, { baseMs: 30_000 }).catch(() => []);
      return { picked, started, onB, onA: await recordsOn(hosts.a) };
    });
    // What the agent tools say: dispatch's dry run on A names both hosts (follow.agent-act, the tool's own path).
    await step("11d-agent-dry-run", "dispatch's dry run on host A with host: host-b", async () => ({ dryRun: await call(hosts.a, "follow.agent-act", { agentId: hosts.a.workspaces[0].agentId, tool: "dispatch", args: { source: "Acme: add a CSV export for invoices", host: "host-b" } }).catch(e => ({ error: String(e.message) })) }));
    for (const [size, viewport] of [["1440", { width: 1440, height: 1000 }], ["2560", { width: 2560, height: 1440 }], ["phone", { width: 390, height: 844 }]]) for (const scheme of ["light", "dark"]) {
      await page.setViewportSize(viewport); await page.emulateMedia({ colorScheme: scheme });
      await step(`11r-${size}-${scheme}`, `Dispatch's Host row at ${size}, ${scheme}`, async () => { const opened = await openDispatch(); await describe(); return { opened, ...(await hostRow()) }; });
    }
    await page.setViewportSize(VIEWPORT); await page.emulateMedia({ colorScheme: "light" });
  };

  // 12. the-usage-page-sums-every-host (invariant 508): invented calls in each host's usage record, summed on the page.
  const usageSteps = async () => {
    const now = Date.now();
    const rec = (o) => JSON.stringify({ v: 1, at: new Date(now - o.min * 60_000).toISOString(), kind: o.kind ?? "job", name: o.name, trigger: o.trigger ?? "background", provider: "claude",
      model: o.model ?? "claude-haiku-4-5", workspaceId: o.ws ?? null, ok: true, reason: null, inputTokens: o.tokens, cachedInputTokens: 0, outputTokens: Math.round(o.tokens / 10), costUsd: o.cost ?? o.tokens / 1e6, durationMs: 1200 });
    const seed = {
      a: [{ name: "about", min: 20, tokens: 30_000 }, { name: "about", min: 70, tokens: 26_000 }, { name: "rank", min: 50, tokens: 90_000 },
        { name: "auto-send", kind: "agent-turn", ws: hosts.a.workspaces[0]?.workspaceId, min: 15, tokens: 420_000, model: "claude-sonnet-4-5", cost: 1.4 }],
      b: [{ name: "auto-send", kind: "agent-turn", ws: hosts.b.workspaces[0]?.workspaceId, min: 35, tokens: 610_000, model: "claude-sonnet-4-5", cost: 2.1 },
        { name: "compass-extract", min: 80, tokens: 120_000, model: "claude-sonnet-4-5" }, { name: "about", min: 40, tokens: 18_000 }],
    };
    for (const name of ["a", "b"]) await fs.writeFile(join(hosts[name].home, "plugin-data", "follow-up", "usage.jsonl"), seed[name].map(rec).join("\n") + "\n");
    const openUsage = async () => { await page.goto(`${homeUrl(ORIGIN, hosts.a.serverId)}?param.view=activity&param.section=ai&param.period=today&param.n=${Date.now()}`); await closeSheets(); await settle(8000); };
    const aiText = async () => (await page.getByTestId("activity-ai").filter({ visible: true }).first().innerText({ timeout: 10_000 }).catch(() => "")).replace(/\s+/g, " ").slice(0, 600);
    const hostsLine = async () => (await page.getByTestId("usage-hosts").filter({ visible: true }).first().innerText({ timeout: 5000 }).catch(() => null));
    const agentRead = async h => { const r = await call(h, "follow.agent-act", { agentId: h.workspaces[0].agentId, tool: "usage_stats", args: { period: "today" } }).catch(e => ({ error: String(e.message) }));
      const s = r?.result ?? r?.output ?? r; return { tokens: s?.tokens ?? null, calls: s?.calls ?? null, hosts: s?.hosts?.map(x => ({ label: x.label, counted: x.counted, reason: x.reason, tokens: x.tokens })) ?? null, error: s?.error ?? null }; };
    await step("12a-usage-every-host", "Follow-up activity on host A at AI: every host summed", async () => { await openUsage(); return { hostsLine: await hostsLine(), ai: await aiText() }; });
    await step("12b-agent-read-b", "usage_stats on host B after the page handed the numbers over", async () => ({ b: await agentRead(hosts.b), a: await agentRead(hosts.a) }));
    for (const [size, viewport] of [["1440", { width: 1440, height: 1000 }], ["2560", { width: 2560, height: 1440 }], ["phone", { width: 390, height: 844 }]]) for (const scheme of ["light", "dark"]) {
      await page.setViewportSize(viewport); await page.emulateMedia({ colorScheme: scheme });
      await step(`12r-${size}-${scheme}`, `Follow-up activity's AI over both hosts at ${size}, ${scheme}`, async () => { await openUsage(); return { hostsLine: await hostsLine() }; });
    }
    await page.setViewportSize(VIEWPORT); await page.emulateMedia({ colorScheme: "light" });
    await stopDaemon(hosts.b);
    await step("12c-usage-b-stopped", "Follow-up activity on host A with host B stopped: B named, not counted", async () => { await openUsage(); return { hostsLine: await hostsLine(), ai: await aiText() }; });
  };

  // --last-known: what a reload draws while neither host's Follow-up worker can answer.
  const workerPids = async h => {
    // This run's own daemon's descendants that run a plugin worker: only processes this script started.
    const kids = async pid => { const out = []; const list = await fs.readFile(`/proc/${pid}/task/${pid}/children`, "utf8").catch(() => "");
      for (const c of list.trim().split(/\s+/).filter(Boolean).map(Number)) { out.push(c, ...(await kids(c))); } return out; };
    const all = await kids(h.daemon.pid);
    const found = [];
    for (const pid of all) { const cmd = (await fs.readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "")).replace(/\0/g, " "); if (/follow-up/.test(cmd)) found.push({ pid, cmd: cmd.slice(0, 160) }); }
    return found;
  };
  const pauseWorkers = async (signal) => { const done = {}; for (const h of Object.values(hosts)) { const ws = await workerPids(h); for (const w of ws) { try { process.kill(w.pid, signal); } catch {} } done[h.name] = ws.length; } return done; };
  const keptKeys = async () => page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith("follow-up:last-known:")).sort());
  const lastKnownSteps = async () => {
    await step("13a-home-live", "Home on host A with both hosts answered", async () => {
      await goHome(hosts.a.serverId);
      const both = await waitUntil("both hosts' rows on Home", async () => { const r = await homeList(); return r.home?.a?.length && r.home?.b?.length ? r : null; }, { baseMs: 90_000 }).catch(() => null);
      const here = {}; for (const h of Object.values(hosts)) here[h.name] = (await call(h, "follow.fleet-facts", {}).catch(() => null))?.fleet?.here === h.serverId;
      return { ...(both ?? (await homeList())), hereKnown: here };
    });
    let paused = null;
    try {
      await step("13b-home-after-reload", "Reload with both workers paused: Home draws both hosts' kept rows", async () => {
        paused = await pauseWorkers("SIGSTOP");
        await page.reload(); await closeSheets(); await settle(8000);
        return { paused, ...(await homeList()), kept: await keptKeys() };
      });
      const [bWs] = hosts.b.workspaces;
      const panelB = async () => { await page.goto(`${ORIGIN}/h/${hosts.b.serverId}/workspace/${bWs.workspaceId}`); await closeSheets(); await settle(6000); return openSidePanel(); };
      await step("13c-panel-b-after-reload", "Host B's side panel with both workers paused", async () => ({ ...(await panelB()), listed: await listedIn(page, { left: 0, right: VIEWPORT.width }) }));
      for (const [size, viewport] of [["1440", { width: 1440, height: 1000 }], ["phone", { width: 390, height: 844 }]]) for (const scheme of ["light", "dark"]) {
        await page.setViewportSize(viewport); await page.emulateMedia({ colorScheme: scheme });
        await step(`13r-home-${size}-${scheme}`, `Home after a reload, workers paused, ${size}, ${scheme}`, async () => { await page.goto(homeUrl(ORIGIN, hosts.a.serverId)); await closeSheets(); await settle(6000); return await homeList(); });
        if (size === "1440") await step(`13r-panel-${size}-${scheme}`, `Host B's side panel after a reload, workers paused, ${scheme}`, async () => ({ ...(await panelB()) }));
      }
      await page.setViewportSize(VIEWPORT); await page.emulateMedia({ colorScheme: "light" });
    } finally { await pauseWorkers("SIGCONT"); }
    await step("13d-home-resumed", "Workers resumed: Home from the feeds again", async () => { await goHome(hosts.a.serverId); await settle(8000); return await homeList(); });
  };

  // 14. one-pull-requests-page-over-every-host (invariant 938).
  const prsUrl = (serverId, params = {}) => `${ORIGIN}/h/${serverId}/plugin/follow-up/surface/prs?${new URLSearchParams({ ...Object.fromEntries(Object.entries(params).map(([k, v]) => [`param.${k}`, v])), "param.n": String(Date.now()) })}`;
  // Which host's GitHub each PR description read reached (the pane's read goes to the PR's owner).
  const detailReads = () => ({ a: [...detailHits.a], b: [...detailHits.b] });
  const paneWords = async () => { const t = (await page.locator("body").innerText({ timeout: 5000 }).catch(() => "")).replace(/\s+/g, " "); return { openWorkspace: /Open workspace/.test(t), sendToAgent: /Send to an agent/.test(t) }; };
  const prsList = async () => {
    const text = (await page.locator("body").innerText({ timeout: 5000 }).catch(() => "")).replace(/\s+/g, " ");
    const once = Object.fromEntries(PR_SEED.map(p => [p.n, (text.match(new RegExp(p.title, "g")) ?? []).length]));
    return { titles: once, sendFix: /Send fix/.test(text) };
  };
  // --open-workspace: only this. The PR's page is a new one that draws the list an earlier page read (#1296).
  const openWorkspaceStep = () => step("14b3-open-workspace", "The list, Home, the list again, #402: Open workspace opens it on host B", async () => {
    const [ws] = hosts.b.workspaces;
    const openPrs = async ms => { await page.getByRole("button", { name: /^Pull requests/ }).filter({ visible: true }).last().click({ timeout: 10_000 }); await settle(ms); };
    await goHome(hosts.a.serverId);
    await openPrs(8000);
    const listed = await prsList();
    await page.goBack(); await settle(2000);
    const home = page.url().replace(ORIGIN, "");
    // Within the list's 30 s, so the new page reads nothing of its own.
    await openPrs(2000);
    await page.getByText(PR_SEED.find(p => p.n === 402).title).filter({ visible: true }).first().click({ timeout: 10_000 }); await settle(3000);
    const prPage = page.url().replace(ORIGIN, "");
    await page.screenshot({ path: join(out, `${mode}-14b3-before${TAG}.png`) });
    await page.getByRole("button", { name: "Open workspace", exact: true }).filter({ visible: true }).first().click({ timeout: 10_000 }); await settle(5000);
    return { listed, home, prPage, onHostB: page.url().includes(`/h/${hosts.b.serverId}/workspace/${ws.workspaceId}`) };
  });
  const prsSteps = async () => {
    if (argv.includes("--open-workspace")) return void await openWorkspaceStep();
    await step("14a-prs-host-a", "The Pull requests page on host A's route: each PR once, #402 with host B's workspace", async () => {
      await page.goto(prsUrl(hosts.a.serverId)); await closeSheets(); await settle(10_000);
      const b = await call(hosts.b, "follow.pr-inbox", {}).catch(e => ({ error: String(e?.message ?? e) }));
      const r = b?.result ?? b?.output ?? b;
      return { ...(await prsList()), bTracks402: r?.prs?.find(p => p.number === 402)?.workspace ?? r?.error ?? null, detailReads: detailReads() };
    });
    await step("14b-prs-pane-402", "#402's pane: its read goes to host B's GitHub", async () => {
      detailHits.a.length = 0; detailHits.b.length = 0;
      await page.goto(prsUrl(hosts.a.serverId, { item: "example/app#402" })); await closeSheets(); await settle(8000);
      return { detailReads: detailReads(), ...(await paneWords()) };
    });
    await step("14b2-prs-pane-401", "#401's pane (no workspace tracks it): its read goes to the lead's GitHub", async () => {
      detailHits.a.length = 0; detailHits.b.length = 0;
      await page.goto(prsUrl(hosts.a.serverId, { item: "example/app#401" })); await closeSheets(); await settle(8000);
      return { detailReads: detailReads(), ...(await paneWords()) };
    });
    await openWorkspaceStep();
    await step("14c-prs-host-b", "The same page on host B's route: the same rows", async () => { await page.goto(prsUrl(hosts.b.serverId)); await closeSheets(); await settle(8000); return prsList(); });
    for (const [size, viewport] of [["1440", { width: 1440, height: 1000 }], ["phone", { width: 390, height: 844 }]]) for (const scheme of ["light", "dark"]) {
      await page.setViewportSize(viewport); await page.emulateMedia({ colorScheme: scheme });
      await step(`14r-list-${size}-${scheme}`, `The merged page at ${size}, ${scheme}`, async () => { await page.goto(prsUrl(hosts.a.serverId)); await closeSheets(); await settle(7000); return prsList(); });
      if (size === "1440") await step(`14r-pane-${size}-${scheme}`, `#402's pane at ${size}, ${scheme}`, async () => { await page.goto(prsUrl(hosts.a.serverId, { item: "example/app#402" })); await closeSheets(); await settle(7000); return { ...(await prsList()), ...(await paneWords()) }; });
    }
    await page.setViewportSize(VIEWPORT); await page.emulateMedia({ colorScheme: "light" });
  };

  // --read-answer (invariant 903): Read on another host's answer, from Home on host A.
  const readAnswerSteps = async () => {
    // B's second workspace: no open question there, so its row's ask is the answer (one row per workspace, invariant 279).
    const bWs = hosts.b.workspaces[1];
    const contextOnB = async () => JSON.parse(await fs.readFile(join(hosts.b.home, "plugin-data", "follow-up", "context.json"), "utf8").catch(() => "null"));
    const asks = ["Which bucket should the invoice exports go to?", "Should the export keep the old column order?", "Is the nightly export run in UTC?", "Do refunds go in the same file?", "Should an empty month still write a file?"];
    let n = 0;
    const seedAnswer = async () => {
      const question = asks[n++ % asks.length];
      const out = await call(hosts.b, "follow.note-question", { agentId: bWs.agentId, question, answer: "The private exports bucket in the staging account. The public one is read-only." });
      return { question, id: out?.requestId ?? null };
    };
    // The Read on the answer's row: hover the row (its chips show on hover), then the visible Read nearest below its text.
    // The Read chip on the answer's row in Home's list (not Paseo's sidebar, which lists the same title further left).
    const readOn = async () => {
      const titles = page.getByText(bWs.title, { exact: true }).filter({ visible: true });
      await titles.first().waitFor({ timeout: 20_000 });
      const rows = await titles.evaluateAll(els => els.map(e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y + r.height / 2 }; }));
      const at = rows.sort((a, b) => b.x - a.x)[0];
      const reads = page.getByText("Read", { exact: true }).filter({ visible: true });
      const boxes = await reads.evaluateAll(els => els.map(e => { const r = e.getBoundingClientRect(); return { y: r.y + r.height / 2, x: r.x + r.width / 2 }; }));
      const pick = boxes.map((b, i) => ({ ...b, i, d: Math.abs(b.y - at.y) })).filter(b => b.y > at.y - 20 && b.d < 140).sort((a, b) => a.d - b.d)[0];
      if (!pick) return { clicked: false, reads: boxes.length, rowAt: at };
      await reads.nth(pick.i).click({ timeout: 5000 });
      await settle(1500);
      return { clicked: true, reads: boxes.length, buttonAt: pick, rowAt: at };
    };
    const after = async id => {
      const failed = await page.getByText(/Couldn.t mark it read/).filter({ visible: true }).allInnerTexts().catch(() => []);
      const landed = await waitUntil("readAt on host B", async () => (await contextOnB())?.requests?.find(r => r.id === id)?.readAt ?? null, { baseMs: 15_000 }).catch(() => null);
      return { readAtOnB: landed, failedToast: failed.map(t => t.replace(/\s+/g, " ").slice(0, 160)) };
    };
    let seeded = await seedAnswer();
    await step("13a-answer-row", "Home on host A: host B's answered question, unread", async () => { await goHome(hosts.a.serverId); return { ...seeded, row: (await page.getByText(bWs.title, { exact: true }).filter({ visible: true }).count()), readButtons: await page.getByRole("button", { name: /^Read\b/ }).filter({ visible: true }).count() }; });
    await step("13b-read", "Read clicked on host A's Home: marked read on host B", async () => ({ ...(await readOn()), ...(await after(seeded.id)) }));
    for (const [size, viewport] of [["1440", { width: 1440, height: 1000 }], ["phone", { width: 390, height: 844 }]]) for (const scheme of ["light", "dark"]) {
      await page.setViewportSize(viewport); await page.emulateMedia({ colorScheme: scheme });
      seeded = await seedAnswer();
      await step(`13r-${size}-${scheme}-before`, `Host B's answer on host A's Home at ${size}, ${scheme}`, async () => { await goHome(hosts.a.serverId); return { question: seeded.question, row: (await page.getByText(bWs.title, { exact: true }).filter({ visible: true }).count()), readButtons: await page.getByRole("button", { name: /^Read\b/ }).filter({ visible: true }).count() }; });
      await step(`13r-${size}-${scheme}-after`, `After Read at ${size}, ${scheme}`, async () => ({ ...(await readOn()), ...(await after(seeded.id)) }));
    }
    await page.setViewportSize(VIEWPORT); await page.emulateMedia({ colorScheme: "light" });
  };

  if (argv.includes("--last-known")) {
    if (mode !== "both") throw new Error("--last-known needs --follow-up both");
    await lastKnownSteps();
  } else if (PRS) {
    if (mode !== "both") throw new Error("--prs needs --follow-up both");
    await prsSteps();
  } else if (argv.includes("--read-answer")) {
    if (mode !== "both") throw new Error("--read-answer needs --follow-up both");
    await readAnswerSteps();
  } else if (argv.includes("--usage")) {
    if (mode !== "both") throw new Error("--usage needs --follow-up both");
    await usageSteps();
  } else if (argv.includes("--hosts-card")) {
    if (mode !== "both") throw new Error("--hosts-card needs --follow-up both");
    await hostsCardSteps();
  } else if (argv.includes("--dispatch")) {
    if (mode !== "both") throw new Error("--dispatch needs --follow-up both");
    await dispatchSteps();
  } else if (LINES) {
    await lineSteps();
  } else if (argv.includes("--assistant")) {
    if (mode !== "both") throw new Error("--assistant needs --follow-up both");
    await (argv.includes("--press") ? pressSteps() : assistantSteps());
  } else if (argv.includes("--settings")) {
    await settingsSteps();
    if (mode === "both") await sameSettingsSteps();
  } else if (REPRO === "dispatch") {
    const dialog = () => page.getByRole("dialog", { name: "Dispatch" }).filter({ visible: true });
    const dispatchOpen = async (ms = 4000) => dialog().first().waitFor({ timeout: ms }).then(() => true, () => false);
    const closeDispatch = async () => { await page.getByRole("button", { name: "Close Dispatch" }).filter({ visible: true }).first().click({ timeout: 3000 }).catch(() => page.keyboard.press("Escape")); await settle(800); return !(await dispatchOpen(500)); };
    const params = () => Object.fromEntries([...new URL(page.url()).searchParams].filter(([k]) => k.startsWith("param.")));
    const pickHost = async label => { await page.getByTestId("plugin-host-filter-trigger").first().click({ timeout: 10_000 }); await settle(600); await page.getByText(label, { exact: true }).filter({ visible: true }).last().click({ timeout: 5000 }); await settle(5000); };
    const [aWs] = hosts.a.workspaces;
    await step("r1-dispatch-from-row", "Dispatch from the sidebar's row on a host-A workspace", async () => {
      await page.goto(`${ORIGIN}/h/${hosts.a.serverId}/workspace/${aWs.workspaceId}`); await closeSheets(); await settle(6000);
      const row = page.locator('[data-testid*="follow-up-new"]').filter({ visible: true }).first();
      const viaRow = await row.click({ timeout: 8000 }).then(() => true, () => false);
      if (!viaRow) await page.goto(`${homeUrl(ORIGIN, hosts.a.serverId)}?param.new=${Date.now()}`);
      return { viaRow, opened: await dispatchOpen(15_000), params: params() };
    });
    await step("r2-closed", "Dispatch closed", async () => ({ closed: await closeDispatch(), params: params() }));
    await step("r3-switch-to-b", "Paseo's host picker → host-b (nothing asked for Dispatch)", async () => { await pickHost("host-b"); return { onHostB: page.url().includes(hosts.b.serverId), dispatchOpen: await dispatchOpen(), params: params() }; });
    await closeDispatch();
    await step("r4-switch-to-a", "Paseo's host picker → host-a", async () => { await pickHost("host-a"); return { onHostA: page.url().includes(hosts.a.serverId), dispatchOpen: await dispatchOpen(), params: params() }; });
    await closeDispatch();
    await step("r5-assistant-on-home", "Click the Assistant row on Home (host A)", async () => {
      await page.getByText("Assistant", { exact: true }).filter({ visible: true }).first().click({ timeout: 8000 }); await settle(3000);
      return { dispatchOpen: await dispatchOpen(), params: params() };
    });
    await closeDispatch();
    await pickHost("host-b"); await closeDispatch();
    await stopDaemon(hosts.b);
    await step("r6-b-stopped", "Host B stopped while its Home is on screen", async () => ({ dispatchOpen: await dispatchOpen(1000), params: params() }));
    await startDaemon(hosts.b); await connect(hosts.b);
    await step("r7-b-back", "Host B back: its Home shows again (nothing asked for Dispatch)", async () => { await settle(20_000); return { dispatchOpen: await dispatchOpen(), params: params() }; });
    summary.replayed = summary.steps.filter(s => s.id >= "r3" && s.dispatchOpen).map(s => s.id);
    const json = JSON.stringify(summary, null, 2);
    await fs.writeFile(join(out, `${mode}-repro-dispatch.json`), json);
    console.log(json);
  } else if (mode === "both") {
    // 1. Home on A, Home on B's route, Paseo's own sidebar.
    await step("1a-home-host-a", "Follow-up Home on host A's route", async () => { await goHome(hosts.a.serverId); return await homeList(); });
    await step("1b-home-host-b", "Follow-up Home on host B's route (/h/<B>/plugin/follow-up/...)", async () => { await goHome(hosts.b.serverId); return await homeList(); });
    await step("1d-catch-up-host-a", "Catch up on host A's route", async () => catchUp(hosts.a.serverId));
    await step("1e-catch-up-host-b", "Catch up on host B's route", async () => catchUp(hosts.b.serverId));
    await step("1c-paseo-sidebar", "Paseo's own workspace sidebar (default view)", async () => { await page.goto(ORIGIN); await closeSheets(); await settle(6000); return { paseoSidebar: await listedIn(page, await sidebarRegion()) }; });
    // 2. The "Follow-up: Needs you" sidebar view.
    await step("2-sidebar-view", "Sidebar view picker → Follow-up: Needs you, on Home (host A)", async () => { const picked = await pickSidebarView(); await goHome(hosts.a.serverId); await openDrawer(); return { ...picked, ...(await viewList()) }; });
    // 3. A host-B workspace from the sidebar view, then its Follow-up side panel.
    await step("3a-host-b-workspace", `Host B's "${bTitle}" opened from the sidebar view`, async () => ({ ...(await openSidebarTitle(bTitle)), onHostB: page.url().includes(hosts.b.serverId) }));
    await step("3b-host-b-panel", `Follow-up side panel on host B's "${bTitle}"`, async () => { const r = await openSidePanel(); const panelText = (await page.locator("text=/Needs you|Default for new accounts|Only mentions/").allInnerTexts().catch(() => [])).slice(0, 6); return { ...r, onHostB: page.url().includes(hosts.b.serverId), panelText }; });
    // 4. Answer B's question from where it shows; read back from both hosts' plugin-data.
    await step("4-answer-host-b", "Answer host B's Q1 (Only mentions) from the UI", async () => {
      const tried = [];
      const chip = async (where) => {
        const scope = where === "view" ? page.getByTestId("plugin-sidebar-view").first() : page;
        const option = scope.getByRole("button", { name: /Only mentions/ }).filter({ visible: true }).first();
        if (!(await option.count())) { tried.push(`${where}: no "Only mentions" button`); return false; }
        await option.click({ timeout: 5000 }); tried.push(`${where}: clicked "Only mentions"`);
        const send = page.getByRole("button", { name: /^Send/ }).filter({ visible: true }).first();
        if (await send.count()) { await send.click({ timeout: 5000 }).catch(() => {}); tried.push(`${where}: clicked Send`); }
        return true;
      };
      let clicked = await chip("page");
      if (!clicked) { await goHome(hosts.b.serverId); clicked = await chip("home-b"); }
      if (!clicked) { await goHome(hosts.a.serverId); clicked = await chip("view"); }
      const landed = await waitUntil("B's Q1 answer", async () => (await bQ1())?.answer ?? null, { baseMs: 15_000 }).catch(() => null);
      return { tried, answerOnB: landed, aQ1Answer: (await aQ1())?.answer ?? null };
    });
    // 5. B stopped, then started again.
    await stopDaemon(hosts.b);
    await step("5a-home-b-stopped", "Home on host A with host B stopped", async () => { await goHome(hosts.a.serverId); await settle(5000); return await homeList(); });
    // An unreachable host's section says so, never that it has no workspaces (app-wide-surfaces-cover-every-host).
    await step("5a2-catch-up-b-stopped", "Catch up on host A with host B stopped", async () => catchUp(hosts.a.serverId));
    await step("5b-view-b-stopped", "Sidebar view with host B stopped", async () => {
      const view = page.getByTestId("plugin-sidebar-view").first();
      const said = async re => (await view.locator(`text=${re}`).count().catch(() => 0)) > 0;
      await openDrawer();
      return { ...(await viewList()), saysUnreachable: await said("/Can.t reach (this host right now|host-b)/"), saysEmpty: await said("/No workspaces on this host/") };
    });
    await step("5c-home-b-route-stopped", "Home on host B's route with host B stopped", async () => { await goHome(hosts.b.serverId); return await homeList(); });
    await startDaemon(hosts.b); await connect(hosts.b);
    await step("5d-home-b-restarted", "Home on host A after host B started again (30 s)", async () => { await goHome(hosts.a.serverId); await settle(30_000); return await homeList(); });
    await step("5e-view-b-restarted", "Sidebar view after host B started again", async () => viewList());
  } else {
    // 6. Only one host has Follow-up.
    const fu = hosts[withFollowUp[0]];
    await step("6a-home", `Follow-up Home on host ${fu.name}'s route (the only host with Follow-up)`, async () => { await goHome(fu.serverId); return await homeList(); });
    await step("6a3-catch-up", `Catch up on host ${fu.name}'s route`, async () => catchUp(fu.serverId));
    if (mode === "b") await step("6a2-home-host-a-route", "Follow-up Home on host A's route (A has no Follow-up)", async () => { await goHome(hosts.a.serverId); return await homeList(); });
    await step("6b-sidebar-view", "Sidebar view picker → Follow-up: Needs you", async () => { const picked = await pickSidebarView(); await goHome(fu.serverId); await openDrawer(); return { ...picked, ...(await viewList()) }; });
    await step("6c-host-b-workspace", `Host B's "${bTitle}" workspace`, async () => ({ ...(await openSidebarTitle(bTitle)), onHostB: page.url().includes(hosts.b.serverId) }));
    await step("6d-host-b-panel", `Follow-up side panel on host B's "${bTitle}"`, async () => ({ ...(await openSidePanel()), onHostB: page.url().includes(hosts.b.serverId) }));
  }
  summary.consoleErrorCount = consoleErrors.length;
  const json = JSON.stringify(summary, null, 2);
  await fs.writeFile(join(out, `${mode}-summary.json`), json);
  console.log(json);
} finally {
  await browser?.close().catch(() => {});
  for (const h of Object.values(hosts)) await stopDaemon(h);
  for (const g of Object.values(githubs)) await g.close().catch(() => {});
  for (const l of Object.values(lines)) for (const fake of Object.values(l)) await fake.close().catch(() => {});
  if (!argv.includes("--keep")) await fs.rm(root, { recursive: true, force: true }); else log(`kept ${root}`);
}
