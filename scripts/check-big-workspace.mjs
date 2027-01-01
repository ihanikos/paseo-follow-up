// A big workspace costs what a small one does (a-big-workspace-costs-what-a-small-one-does), counted in the real app.
//
// An isolated daemon (never the user's) with invented data: a SMALL workspace (3 PRs, 5 tasks) and a BIG one (1,300 PRs,
// 700 tasks, 380 questions), both with the same chat. In one page, taking turns, each is opened, left alone while the
// same changes arrive, and scrolled. Then every workspace changes at once, then a reload whose start is frozen for a moment.
// It counts work, never milliseconds: React renders, Follow-up's function calls, elements restyled, reads and bytes. What
// is too much is in scripts/big-workspace-rules.mjs, whose tests run in CI; this needs a browser, so it runs by hand.
//
//   PLAYWRIGHT_CORE=<dir> CHROMIUM=<bin> HARNESS_PASEO=system ~/paseo-harness/tools/harness-slot \
//     node scripts/check-big-workspace.mjs [--root <dir>] [--plugin <unpacked plugin>] [--out <readings.json>]
//
// --root keeps the seeded data there and uses it again next time; --plugin measures another build.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync, openSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { createPaseoApi } from "@getpaseo/client";
import { harness, spawnDaemon, waitUntil } from "./harness.mjs";
import { harnessEnv, harnessConfig } from "./harness-env.mjs";
import { launchBrowser } from "./harness-browser.mjs";
import { linkRuntimeDeps } from "./plugin-deps.mjs";
import { freePort } from "./free-port.mjs";
import { HOME_MODEL_MARK, judge, table, readsIn } from "./big-workspace-rules.mjs";

const exec = promisify(execFile);
const arg = name => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? resolve(process.argv[i + 1]) : null; };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log("[big-workspace]", ...a);
/** PRs, tasks and questions of the big workspace (scripts/scale-seed.ts). */
const BIG = "1300,700,380";
const WORKSPACES = 40, TURNS = 80, ROUNDS = 2, CHANGES = 12, BURSTS = 3;

await harness();
const root = arg("root") ?? await mkdtemp(join(tmpdir(), "follow-big-workspace-"));
const home = join(root, "home"), data = join(home, "plugin-data/follow-up"), pristine = join(root, "pristine"), seeded = join(root, "created.json");
await mkdir(home, { recursive: true });
const port = await freePort(), url = `ws://127.0.0.1:${port}/ws`;
// GitHub can't be reached here (harnessEnv): a read of 1,300 PRs landing in one phase and not in the next would count as that phase's work.
const env = harnessEnv(root, { home, set: { PASEO_DAEMON_URL: url } });
const cli = async (...args) => JSON.parse((await exec("paseo", ["--home", home, "--json", ...args], { env, timeout: 600_000, maxBuffer: 8 << 20 })).stdout);
let daemon = null, client = null, browser = null;

async function start() {
  const plugins = await readFile(join(home, "config.json"), "utf8").then(t => JSON.parse(t).plugins, () => undefined);
  await writeFile(join(home, "config.json"), JSON.stringify(harnessConfig({ port, webUi: true, extra: plugins ? { plugins } : {} })));
  const out = openSync(join(root, "daemon.log"), "a");
  daemon = spawnDaemon(["daemon", "run", "--home", home], { env, stdio: ["ignore", out, out] });
  await waitUntil("the isolated daemon", async () => {
    if (daemon.exitCode !== null) throw new Error("the isolated daemon exited");
    client = new DaemonClient({ url, clientId: "big-workspace", clientType: "cli", reconnect: { enabled: false }, suppressSendErrors: true });
    try { await client.connect(); return true; } catch { return false; }
  }, { baseMs: 60_000 });
}
async function stop() {
  await client?.close().catch(() => {}); client = null;
  if (daemon && daemon.exitCode === null) { daemon.kill("SIGTERM"); await new Promise(r => daemon.once("exit", r)); }
  daemon = null;
}

/** The workspaces, their agents and the two equal chats, made through a real daemon, then Follow-up's own data beside them. */
async function seed() {
  const fixture = join(root, "fixture"); await mkdir(fixture, { recursive: true });
  await writeFile(join(fixture, "paseo-plugin.json"), JSON.stringify({ id: "followup-fixture", requirements: { paseo: ">=0.11.0" } }));
  await writeFile(join(fixture, "index.server.ts"), await readFile("scripts/fixture-provider.ts", "utf8"));
  await start(); await cli("plugin", "install", fixture);
  const api = createPaseoApi(client), created = [];
  for (let i = 0; i < WORKSPACES; i++) {
    const path = join(root, "projects", `w${i}`); await mkdir(path, { recursive: true });
    const w = await api.workspaces.create({ title: `Synthetic workspace ${i}`, source: { kind: "directory", path } });
    const agent = await w.agents.create({ config: { provider: "followup-fixture/fixture", model: "fixture", modeId: "default" }, title: `Synthetic agent ${i}` });
    created.push({ workspaceId: w.id, agentId: agent.id, agentIds: [agent.id] });
  }
  const call = (k, name, detail) => ({ item: { type: "tool_call", callId: `${name}-${k}`, name, status: "completed", error: null, detail } });
  const turn = t => [
    call(t, "Bash", { type: "shell", command: `npm test -- ledger-${t}`, output: "41 passed", exitCode: 0 }),
    { item: { type: "assistant_message", text: `Step ${t}: the **billing export** now retries.\n\n- read \`ledger/export.ts\`\n- added a bounded backoff\n- ran 41 tests\n\n\`\`\`ts\nawait retry(() => send(row), { tries: 3 });\n\`\`\`\n\nNext I check the reconcile job.` } },
    ...(t % 4 ? [] : [call(t, "mcp__paseo__follow_ask_question", { type: "unknown", input: { title: `Which retry policy for ledger ${t}?`, question: `The ledger job ${t} fails twice a day. Which retry policy should it use?`, options: [{ label: "Retry three times" }, { label: "Page someone" }] }, output: { ok: true, id: `Q${1 + t / 4 % 2}` } })]),
  ];
  await writeFile(join(home, "fixture-scripts.json"), JSON.stringify(Object.fromEntries(Array.from({ length: TURNS }, (_, t) => [`Continue with part ${t}`, turn(t)]))));
  for (let t = 0; t < TURNS; t++) {
    await Promise.all(created.slice(0, 2).map(c => client.sendMessage(c.agentId, `Continue with part ${t}`, { messageId: `part-${c.agentId}-${t}` })));
    await sleep(150); // the scripted turn's own length: a message sent into a running turn would interrupt it
  }
  await sleep(2000); await stop();
  await mkdir(pristine, { recursive: true }); await writeFile(join(root, "agents.json"), JSON.stringify(created));
  await exec("npx", ["tsx", "scripts/scale-seed.ts", join(pristine, "state.json"), join(root, "agents.json"), "3", "0", join(pristine, "inbox.json"), "--live-sized"], { timeout: 300_000, env: { ...env, SCALE_BIG: BIG } });
  await writeFile(join(pristine, "updates.json"), JSON.stringify({ mode: "off", enable_whats_new: false }));
  await writeFile(seeded, JSON.stringify(created));
}

async function packed() {
  const plugin = join(root, "plugin"); await rm(plugin, { recursive: true, force: true }); await mkdir(plugin);
  const [pack] = JSON.parse((await exec("npm", ["pack", "--json", "--pack-destination", root], { timeout: 300_000 })).stdout);
  await exec("tar", ["-xzf", join(root, pack.filename), "--strip-components=1", "-C", plugin]); await linkRuntimeDeps(plugin);
  return plugin;
}

/** Runs in the page before the app: React's own commits and renders, long tasks, and (on the reload) one frozen moment. */
const COUNTERS = () => {
  const w = window; w.__n = { commits: 0, renders: 0, long: 0 };
  new PerformanceObserver(l => { w.__n.long += l.getEntries().length; }).observe({ entryTypes: ["longtask"] });
  // A component that rendered in this commit has PerformedWork (1) set; an unchanged subtree keeps its child.
  const count = f => { for (; f; f = f.sibling) { if (f.flags & 1 && [0, 1, 11, 15].includes(f.tag)) w.__n.renders++; if (f.child && f.child !== f.alternate?.child) count(f.child); } };
  w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = { supportsFiber: true, renderers: new Map(), inject: () => 1, checkDCE() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, onCommitFiberRoot: (_id, r) => { w.__n.commits++; count(r.current); } };
  // A big install freezes for a second or two as it starts, just while the kept list is being opened (invariant 1292).
  if (sessionStorage.getItem("freeze-start")) {
    const open = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function (...a) { if (String(a[0]).startsWith("follow-up")) setTimeout(() => { const end = performance.now() + 1500; while (performance.now() < end); }, 0); return open.apply(this, a); };
  }
};

async function measure() {
  const created = JSON.parse(await readFile(seeded, "utf8")); const [big, small, ...others] = created;
  const plugin = arg("plugin") ?? await packed();
  await start(); await cli("plugin", "remove", "follow-up").catch(() => {});
  await rm(data, { recursive: true, force: true }); await cp(pristine, data, { recursive: true });
  await cli("plugin", "install", plugin);
  const rpc = (name, input) => client.invokePluginRpc("follow-up", name, input);
  await waitUntil("Follow-up's worker", () => rpc("follow.list", {}).then(() => true, () => false), { baseMs: 60_000 });

  const { chromium } = createRequire(join(process.env.PLAYWRIGHT_CORE, "package.json"))("playwright-core");
  browser = await launchBrowser(chromium, { executablePath: process.env.CHROMIUM });
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 960 }, colorScheme: "dark" })).newPage();
  await page.addInitScript(COUNTERS);
  const cdp = await page.context().newCDPSession(page), tracer = await browser.newBrowserCDPSession();
  await cdp.send("Network.enable"); await cdp.send("Profiler.enable");
  await cdp.send("Profiler.startPreciseCoverage", { callCount: true, detailed: false });

  // The socket, read from the browser's own frames so that counting adds no work to the page.
  const methods = new Map(); let traffic = { reads: {}, bytes: {}, asked: [] }, pieces = [];
  const heard = text => {
    let m; try { m = JSON.parse(text); } catch { return false; }
    const i = m.message ?? m, p = i.payload ?? i, name = methods.get(p.subscriptionId) ?? methods.get(p.requestId);
    if (name && i.type === "plugin.rpc.subscribe.response") methods.set(p.subscriptionId, name); // the host names the subscription
    if (name) traffic.bytes[name] = (traffic.bytes[name] ?? 0) + text.length;
    if (name && i.type === "plugin.rpc.event") traffic.pushes = (traffic.pushes ?? 0) + 1;
    return true;
  };
  cdp.on("Network.webSocketFrameSent", e => {
    if (e.response.opcode !== 1) return;
    const m = JSON.parse(e.response.payloadData), i = m.message ?? m, p = i.payload ?? i, name = p.method ?? p.name;
    if (p.pluginId !== "follow-up" || !name || /unsubscribe/.test(i.type)) return;
    for (const id of [p.subscriptionId, p.requestId]) if (id) methods.set(id, name);
    traffic.reads[name] = (traffic.reads[name] ?? 0) + 1; traffic.asked.push({ name, input: p.input ?? null });
  });
  cdp.on("Network.webSocketFrameReceived", e => {
    if (e.response.opcode === 1) return void heard(e.response.payloadData);
    // Paseo 0.22 sends a big reply in binary pieces, each behind a short header (first byte 0x31).
    const piece = Buffer.from(e.response.payloadData, "base64"), at = piece.subarray(0, 200).indexOf('{"type"');
    if (at >= 0) pieces = [{ head: at, piece }]; else if (pieces.length) pieces.push({ head: pieces[0].head, piece });
    if (pieces.length && heard(Buffer.concat(pieces.map(x => x.piece.subarray(x.head))).toString("utf8"))) pieces = [];
  });
  // Home's model is found in the built client by a name only it reads: the bundle keeps property names, not function names.
  await cdp.send("Debugger.enable");
  const marked = new Map();
  const modelRange = async script => {
    if (!marked.has(script.scriptId)) {
      const { scriptSource } = await cdp.send("Debugger.getScriptSource", { scriptId: script.scriptId }); const at = scriptSource.indexOf(HOME_MODEL_MARK);
      const inside = script.functions.map(f => f.ranges[0]).filter(x => at >= 0 && x.startOffset <= at && x.endOffset > at).sort((a, b) => (a.endOffset - a.startOffset) - (b.endOffset - b.startOffset));
      if (inside.length) marked.set(script.scriptId, inside[0].startOffset);
    }
    return marked.get(script.scriptId);
  };
  let restyled = 0;
  tracer.on("Tracing.dataCollected", x => { for (const e of x.value) if (e.name === "UpdateLayoutTree") restyled += e.args?.elementCount ?? 0; });

  /** What `run` cost, in counts. */
  const cost = async run => {
    await cdp.send("Profiler.takePreciseCoverage"); restyled = 0; traffic = { reads: {}, bytes: {}, asked: [] };
    await page.evaluate(() => { window.__n.commits = window.__n.renders = window.__n.long = 0; });
    await tracer.send("Tracing.start", { transferMode: "ReportEvents", traceConfig: { includedCategories: ["devtools.timeline"], excludedCategories: ["*"] } });
    await run();
    const traced = new Promise(r => tracer.once("Tracing.tracingComplete", r)); await tracer.send("Tracing.end"); await traced;
    const { result } = await cdp.send("Profiler.takePreciseCoverage");
    let calls = 0, models = 0;
    for (const script of result.filter(x => /\/follow-up\/index\.client\.js/.test(x.url))) {
      const model = await modelRange(script);
      for (const f of script.functions) { calls += f.ranges[0].count; if (f.ranges[0].startOffset === model) models += f.ranges[0].count; }
    }
    return { ...await page.evaluate(() => ({ ...window.__n })), calls, models, restyled, pushes: traffic.pushes ?? 0, reads: Object.values(traffic.reads).reduce((a, b) => a + b, 0), bytes: Object.values(traffic.bytes).reduce((a, b) => a + b, 0) };
  };

  traffic = { reads: {}, bytes: {}, asked: [] };
  await page.goto(`http://127.0.0.1:${port}/`);
  await waitUntil("the whole list on the first open", () => (traffic.bytes["follow.workspaces-feed"] ?? 0) > 10_000, { baseMs: 60_000 });
  await sleep(5000);
  const first = { reads: traffic.reads, bytes: traffic.bytes };
  const server = client.getLastServerInfoMessage()?.serverId;
  const open = async w => {
    await page.evaluate(p => { history.pushState({}, "", p); dispatchEvent(new PopStateEvent("popstate")); }, `/h/${server}/workspace/${w.workspaceId}`);
    await page.getByText(`Continue with part ${TURNS - 1}`, { exact: true }).last().waitFor({ timeout: 120_000 }); await sleep(2500);
  };
  let tick = 0;
  /** The same changes for either workspace: its own task moves, and another agent takes a turn. */
  const changes = async w => {
    for (let k = 0; k < CHANGES; k++) {
      await rpc("follow.obligation", { agentId: w.agentId, id: "t3", status: tick++ % 2 ? "waiting" : "pending", evidence: `Checked ${tick}` });
      if (k % 3 === 0) await client.sendMessage(others[tick % others.length].agentId, `Synthetic: tick ${tick}`, { messageId: `tick-${tick}` });
      await sleep(600);
    }
    await sleep(1500);
  };
  const scroll = async () => { await page.mouse.move(720, 420); for (let i = 0; i < 96; i++) { await page.mouse.wheel(0, i < 48 ? -300 : 300); await sleep(16); } await sleep(1000); };

  // Once unmeasured each: a first open also loads what the next ones share.
  for (const w of [small, big]) { await open(w); await scroll(); }
  const rounds = [];
  for (let r = 0; r < ROUNDS; r++) for (const [size, w] of [["small", small], ["big", big]]) {
    for (const [phase, run] of [["open", () => open(w)], ["idle", () => changes(w)], ["scroll", scroll]]) { const c = await cost(run); rounds.push({ size, phase, ...c }); log(size, phase, JSON.stringify(c)); }
  }
  // Every workspace moves at once: its task, and its agent takes a turn (Paseo's own updates reach the count too).
  const bursts = [];
  for (let n = 0; n < BURSTS; n++) {
    const c = await cost(async () => {
      await Promise.all(others.flatMap((w, k) => [rpc("follow.obligation", { agentId: w.agentId, id: "t3", status: n % 2 ? "pending" : "waiting", evidence: `Burst ${n}.${k}` }), client.sendMessage(w.agentId, `Synthetic: burst ${n}.${k}`, { messageId: `burst-${n}-${k}-${Date.now()}` })]));
      await sleep(3000);
    });
    bursts.push(c); log("burst", JSON.stringify(c));
  }

  await waitUntil("the big list to be kept", () => page.evaluate(() => new Promise(r => { const q = indexedDB.open("follow-up-last-known"); q.onerror = () => r(false); q.onsuccess = () => { try { const k = q.result.transaction("records").objectStore("records").count(); k.onsuccess = () => { q.result.close(); r(k.result > 0); }; } catch { q.result.close(); r(false); } }; })), { baseMs: 60_000 }).catch(() => log("the big list was never kept"));
  await sleep(35_000); // past LARGE_KEEP_MS, so the copy holds the burst too
  await page.evaluate(() => sessionStorage.setItem("freeze-start", "1"));
  traffic = { reads: {}, bytes: {}, asked: [] };
  await page.reload(); await page.getByText(`Continue with part ${TURNS - 1}`, { exact: true }).last().waitFor({ timeout: 120_000 }); await sleep(6000);
  const reload = { reads: readsIn(traffic.asked), bytes: traffic.bytes, list: traffic.asked.filter(a => /^follow\.(workspaces-feed|list)$/.test(a.name)).map(a => ({ name: a.name, since: a.input?.since ?? null })) };
  return { rounds, bursts, first, reload };
}

let failed = 1;
try {
  if (!existsSync(seeded)) { log("seeding"); await seed(); }
  const readings = await measure();
  if (arg("out")) await writeFile(arg("out"), JSON.stringify(readings, null, 1));
  const problems = judge(readings);
  console.log(table(readings)); for (const p of problems) console.log(`FAIL ${p}`);
  if (!problems.length) console.log("PASS a big workspace costs what a small one does");
  failed = problems.length ? 1 : 0;
} finally {
  await browser?.close().catch(() => {}); await stop().catch(() => {});
  if (!arg("root")) await rm(root, { recursive: true, force: true });
}
process.exit(failed);
