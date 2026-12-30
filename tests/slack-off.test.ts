// slack-off-means-zero (invariant 1110): the Slack line starts off. While it is off, the worker never loads the
// line's modules, reads its files or calls Slack, agents are not offered its tools, and a call by name gets the
// switch's words. Turning it on starts the line; turning it off stops it.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { featureById, featureOn } from "../shared/features.mjs";
import { featuresOff } from "../shared/agent-text.mjs";
import { displayPreferences } from "../shared/display";
import { SETTING_SCOPE } from "../shared/settings-sync";

const root = join(import.meta.dirname, "..");
const LAZY = ["server/slack.ts", "server/slack-socket.ts", "server/slack-api.ts", "server/slack-handover.ts", "server/slack-read-back.ts", "server/line-owner/index.ts"];

function valueImports(source: string): string[] {
  const src = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]*\/\/.*$/gm, "");
  const out: string[] = [];
  for (const m of src.matchAll(/(?:^|[;\n])[ \t]*(?:import|export)[ \t]+(type[ \t]+)?([\w$\s{},*]*?)\s*from\s*["']([^"']+)["']/g)) {
    if (m[1]) continue;
    const braces = m[2]!.match(/\{([^}]*)\}/);
    const outside = m[2]!.replace(/\{[^}]*\}/, "").replace(/,/g, "").trim();
    if (braces && !outside && braces[1]!.split(",").map(s => s.trim()).filter(Boolean).every(s => /^type\s/.test(s))) continue;
    out.push(m[3]!);
  }
  return out;
}
function resolveSpec(from: string, spec: string): string | null {
  if (!spec.startsWith(".")) return null;
  const base = join(dirname(from), spec);
  for (const c of [base, `${base}.ts`, `${base}.tsx`, `${base}.mjs`, join(base, "index.ts")]) if (/\.(tsx?|mjs|js)$/.test(c) && existsSync(c)) return c;
  return null;
}

test("slack-off-means-zero: the switch starts off, per machine, and takes both tools while off", () => {
  const f = featureById("slack")!;
  assert.equal(f.default, false);
  assert.equal(featureOn("slack", {}), false, "unset is off");
  assert.equal(featureOn("slack", null), false, "unknown is off for a feature that starts off");
  assert.equal(featureOn("slack", { enable_slack: true }), true);
  assert.equal("enable_slack" in displayPreferences.schema.parse({}), false, "unset is never written (invariant 1107)");
  assert.equal(featureOn("slack", displayPreferences.schema.parse({})), false, "unset reads off");
  assert.equal(SETTING_SCOPE.display.enable_slack, "machine", "the tokens are per host, so the switch is never copied");
  for (const tool of ["slack_status", "slack_act"]) {
    assert.ok(featuresOff(null).includes(tool), `${tool} is not offered while off`);
    assert.ok(!featuresOff({ enable_slack: true }).includes(tool), `${tool} is offered once on`);
  }
});

test("slack-off-means-zero: the worker's static imports never reach the line", async () => {
  const seen = new Set<string>();
  const parents = new Map<string, string>();
  const queue = [join(root, "index.server.ts")];
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of valueImports(await readFile(file, "utf8"))) {
      const next = resolveSpec(file, spec);
      if (next && !seen.has(next)) { if (!parents.has(next)) parents.set(next, file); queue.push(next); }
    }
  }
  for (const lazy of LAZY) {
    const hit = join(root, lazy);
    if (!seen.has(hit)) continue;
    const chain: string[] = [];
    for (let at: string | undefined = hit; at; at = parents.get(at)) chain.unshift(relative(root, at));
    assert.fail(`${lazy} loads at worker start (${chain.join(" -> ")}): import it with import() behind gate("slack:run")`);
  }
});

test("slack-off-means-zero: the line is built only behind its switch, and every RPC asks the switch first", async () => {
  const src = await readFile(join(root, "index.server.ts"), "utf8");
  const uses = [...src.matchAll(/slackChannel\(\)/g)].map(m => src.slice(src.lastIndexOf("\n", m.index) + 1, src.indexOf("\n", m.index)).trim());
  // The sync behind its gate and slackOn behind its gate: nothing else builds the line.
  assert.equal(uses.length, 2, uses.join("\n"));
  assert.match(src, /if \(await gate\("slack:run"\)\) \{\n\s+\(await slackChannel\(\)\)\.start\(\);/);
  // Off stops everything the line built and forgets it: a build still loading never starts (the generation), the
  // relay's timer ends, and the next on builds anew (CodeRabbit on #1111).
  const off = src.slice(src.indexOf("} else if (slackKept) {"), src.indexOf("}).catch(error => telegramLog(`slack: ${"));
  for (const step of ["slackGeneration++", "slackInboundKept?.stop(); slackInboundKept = null; slackInboundMade = null;", "slackRelayKept?.stop(); slackRelayKept = null; slackRelayMade = null;", "slackKept = null; slackMade = null;", "await line.stop();"]) assert.ok(off.includes(step), `off: ${step}`);
  assert.match(src, /if \(stopped \|\| generation !== slackGeneration\) \{ inbound\.stop\(\); throw/);
  // Asked for while off, it refuses and keeps nothing: a kept refusal would answer every message after the next on.
  assert.match(src, /const slackInbound = \(\): Promise<[^\n]*> => !slackKept \? Promise\.reject\(new Error\("The Slack line isn't on\."\)\) : slackInboundMade \?\?=/);
  // The conversation's parts (inbound, decisions, the relay) only reuse the built line, never build it.
  assert.match(src, /const slackBuilt = \(\) => \{ if \(!slackKept\) throw/);
  assert.match(src, /const slackOn = async \(\) => \{\n\s+if \(!await gate\("slack:run"\)\) throw new Error\(featureOffMessage\("slack"\)\);/);
  for (const rpc of ["slackStatusRpc", "slackActRpc", "slackSendRpc"]) assert.match(src, new RegExp(`handle\\(rpc\\.${rpc}, async [^\\n]*\\n?[^\\n]*slackOn\\(\\)`), `${rpc} asks the switch`);
  // A switch change starts or stops it, from Settings, set_feature or another device's Display write.
  assert.match(src, /if \(id === "slack"\) void slackSync\(\);/);
  assert.match(src, /displaySettings\.subscribe\(\(\) => \{ void displayFeed\.changed\(\); void slackSync\(\); \}\)/);
});

test("slack-off-means-zero: a move is answered with nothing while off, and nobody is asked unless the Slack plugin is there", async () => {
  const src = await readFile(join(root, "index.server.ts"), "utf8");
  // The switch is asked before anything of the line is loaded or built; off, the plugin hears there is no app to move.
  assert.match(src, /handle\(slackHandoverRpc, async input => \{ await requireReady\(\); if \(await gate\("slack:run"\)\) \{ await slackOn\(\); return \(await slackHandover\(\)\)\.answer\(input\); \} return \{ has: false, app: null, team: null, given: null \}; \}\);/);
  assert.match(src, /handle\(slackInRpc, async \(input, context\) => \{ if \(actorOf\(context\)\.kind === "agent"\) throw [^;]+; await requireReady\(\); await slackOn\(\); return \(await slackHandover\(\)\)\.passedOn\(input\); \}\);/);
  // Follow-up offers itself only where that plugin has a folder, and stops with the line.
  assert.equal([...src.matchAll(/\.offer\(\)/g)].length, 1);
  assert.match(src, /if \(existsSync\(join\(dirname\(directory\), SLACK_PLUGIN\)\)\) void slackHandover\(\)\.then\(h => h\.offer\(\)\)/);
  assert.match(src, /slackGeneration\+\+;\n\s+slackHandoverKept\?\.stop\(\); slackHandoverKept = null;/);
});

test("slack-off-means-zero: Settings reads the line's status only while the switch is on", async () => {
  const src = await readFile(join(root, "client", "slack-settings.tsx"), "utf8");
  assert.match(src, /const feature = useFeature\("slack", host\);\n  const on = feature\.on,/);
  assert.match(src, /queryKey: KEY, enabled: on,/, "the status query waits for the switch");
  assert.equal([...src.matchAll(/read\(\{\}\)/g)].length, 1, "one status read, the query's");
  // A pasted token goes to the worker once, with a plain call: a React Query mutation would keep it in its cache. The
  // box is masked and emptied with the answer, and what is said about it is the worker's words, never the text.
  assert.match(src, /await send\(\{ text: value, box \}\)/);
  assert.equal([...src.matchAll(/slackTokenRpc/g)].length, 2, "the import and its one use");
  assert.doesNotMatch(src, /mutationFn:[^\n]*(send|text: value)/);
  assert.match(src, /if \(!paste\.retry\) hold\(box, ""\);/);
  assert.match(src, /secureTextEntry/);
  // Setting up never sends anyone to the Assistant.
  assert.doesNotMatch(src, /openAssistant|request_secrets|app_token_file/);
});

test("slack-off-means-zero: off, nothing of the line runs; a decision keeps its thread; decisions survive a restart", async () => {
  const src = await readFile(join(root, "index.server.ts"), "utf8");
  // Decision updates ask the switch (and need the line built) before touching Slack.
  assert.match(src, /store\.onChanged = async state => \{ await slackQuestionsBefore\(state\); if \(slackDecisionsMade && slackKept && !stopped\) void gate\("slack:run"\)/);
  // A decision goes to the thread its request was asked in (the saved route), not the newest DM's. An answer goes to the
  // Assistant, which is told the thread (tests/answers-back.test.ts).
  assert.match(src, /reply: async \(text, key, agentId, root, buttons, plain\) => \(await slackInbound\(\)\)\.reply\(text, key, await lineAuthor\(agentId\), root, buttons, plain\),/);
  assert.match(await readFile(join(root, "server", "slack-asks.ts"), "utf8"), /key, agentId, route\.replyTo \?\? null, there \? buttons\.flat\(\) : \[\], plain\)/);
  // After a restart the relay is built for a decision too (it reads its saved routes), not only on a request change.
  const decided = src.slice(src.indexOf("const slackAsked = async (agentId: string) => {"));
  assert.match(decided.slice(0, 900), /\(await slackRelay\(\)\)\.routeFor\(agentId, requests\)/);
  assert.doesNotMatch(decided.slice(0, 900), /!slackRelayMade/);
  // Back on, work left from before runs through the same gated path.
  assert.match(src, /void slackRelayChanged\(\)\.catch/);
  // The inbound side answers only the line's member.
  assert.match(src, /member: async \(\) => \(await line\.developer\(\)\)\?\.user \?\? null,/);
  // Decisions posted in a thread match replies by the thread's root.
  assert.match(src, /threadOf: \(route, ts\) => route\.replyTo \?\? ts,/);
});
