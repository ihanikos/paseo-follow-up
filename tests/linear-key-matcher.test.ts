import { tempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { extractLinks, keysFromBranch, linearKeyMatches, linearKeysIn } from "../shared/about";
import { knownTeams, emptyLinkedFile } from "../shared/linked";
import { approvalCovers, startApproval, workspaceTitleFor } from "../shared/overseer";
import { Overseer, type OverseerPaseo } from "../server/overseer";
import type { State } from "../shared/model";
import type { Ledger, Sources } from "../server/inbox-classifier";
import { chatRows, typedId } from "./support/typed";

// Invariant 365: one Linear key matcher for free text. A model name, a piece of a UUID or a version is never a Linear
// key, and once Follow-up knows the Linear teams, only their keys count. Keyless work the developer asked for is
// never refused because their words happened to hold something key-shaped.

const ID = "5e0d71c2-a9c1-4820-b7f3-61d2c09e8a44";

test("model names, versions and id pieces are not Linear keys", () => {
  const prose = `Run it on Sonnet-5.5 or GEMINI-3, agent ${ID}, scope ${ID.toUpperCase()}, short id 5e0d71c2-a9c1-4820, ` +
    `also C0FE-2291 and fe7b-3310, plus GPT-7 and OPUS-5.`;
  assert.deepEqual(linearKeysIn([prose]), []);
  assert.deepEqual(linearKeysIn([prose], { anyCase: true }), []);
});

test("real keys still count, in capitals, deduped, in order", () => {
  assert.deepEqual(linearKeysIn(["ACME-12 then BETA-7, ACME-12 again (ACME-0 isn't one)."]), ["ACME-12", "BETA-7"]);
  assert.deepEqual(linearKeysIn(["fix ACME-12."]), ["ACME-12"]);
  // Lower case is a word, not a key, until Follow-up knows the team.
  assert.deepEqual(linearKeysIn(["start acme-12 and phase-2"]), []);
  assert.deepEqual(linearKeysIn(["start acme-12 and phase-2"], { teams: ["ACME"] }), ["ACME-12"]);
});

test("known teams decide: a key-shaped word of another team doesn't count", () => {
  assert.deepEqual(linearKeysIn(["ACME-12 and ROUND-2 and STEP-40"], { teams: ["ACME"] }), ["ACME-12"]);
  assert.deepEqual(linearKeysIn(["ACME-12 and ROUND-2"], { teams: [] }), ["ACME-12", "ROUND-2"], "no teams known: shape alone");
});

test("knownTeams reads Linear's team list and the Linear items Follow-up holds", () => {
  const file = emptyLinkedFile();
  file.teams = { keys: ["ACME"], at: "2026-11-02T08:00:00.000Z" };
  file.workspaces.w1 = { items: [{ key: "BETA-4", kind: "linear", url: null, title: null, status: null, statusTone: null, origin: "registered", by: null, why: null, firstSeen: "x", lastSeen: "x", checkedAt: null }], excluded: [], candidates: [] };
  assert.deepEqual(knownTeams(file).sort(), ["ACME", "BETA"]);
  assert.deepEqual(knownTeams(null), []);
});

test("extractLinks and branch keys skip the same things", () => {
  assert.deepEqual(extractLinks([`OPUS-5 handled ${ID}; see ACME-31`]).map(l => l.key), ["ACME-31"]);
  assert.deepEqual(keysFromBranch("dev/c0fe-2291-retry"), []);
  assert.deepEqual(keysFromBranch("dev/sonnet-5-retry"), []);
  assert.deepEqual(keysFromBranch("dev/acme-31-retry"), ["ACME-31"]);
});

test("the start gate: keyless work the developer approved isn't refused over key-shaped noise", () => {
  const card = "Follow-up answer D1 (Start a workspace for the export retry on Sonnet-5.5 (agent " + ID + ")?): A — Yes, start it";
  for (const [message, proposal] of [
    ["Start a new workspace for the export retry, use the Sonnet-5.5 agent", ""],
    [`yes`, `Start a workspace for the export retry? It would run on GEMINI-3 like agent ${ID}.`],
    [card, ""],
  ] as const) {
    const a = startApproval(message, proposal);
    assert.ok(a, message);
    assert.equal(a!.keys, null, `${message}: approves keyless work`);
    assert.ok(approvalCovers(a!, null), message);
  }
  // With teams known, a lower-case key the developer typed still names it.
  const typed = startApproval("start acme-12", "", ["ACME"])!;
  assert.deepEqual(typed.keys, ["ACME-12"]);
  assert.ok(!approvalCovers(typed, null));
  // "not acme-14" declines it with teams known, as "not ACME-14" does without.
  assert.deepEqual(startApproval("start ACME-12 but not ACME-14")!.declined, ["ACME-14"]);
  assert.deepEqual(startApproval("start acme-12 but not acme-14", "", ["ACME"])!.declined, ["ACME-14"]);
});

test("a task's title doesn't take a model name for its key", () => {
  assert.equal(workspaceTitleFor("rerun the export retry on Sonnet-5.5"), "Rerun the export retry on Sonnet-5.5");
  assert.equal(workspaceTitleFor("ACME-31 rerun the export retry"), "ACME-31 Rerun the export retry");
});

test("start_workspace end to end: approved keyless work plans, with teams from the linked file", async t => {
  const dir = await tempDir(t, "key-matcher-");
  const ledger: Ledger = [];
  const sources: Sources = { ledger: async () => ledger, defer: async () => false, session: async () => false, schedule: async () => false };
  let tail: unknown[] = [];
  let n = 0;
  const agents: Record<string, { workspaceId: string }> = {};
  const paseo = {
    workspaces: {
      async create() { const id = `w${++n}`; return { id, agents: { async create() { const aid = `a${n}`; agents[aid] = { workspaceId: id }; return { id: aid }; } } }; },
      ref: () => ({ refresh: async () => ({ archivedAt: null }) }),
    },
    agents: { ref: (id: string) => ({
      refresh: async () => agents[id] ? { agent: { id, workspaceId: agents[id].workspaceId, status: "idle", archivedAt: null, title: "Assistant", activeTurn: null } } : null,
      send: async () => undefined,
      timeline: { refetch: async () => ({ entries: chatRows(tail, Date.parse("2026-11-23T09:00:00.000Z")) }) },
    }) },
    projects: { list: async () => ({ entries: [{ projectId: "p", projectName: "acme-app" }] }) },
  } as unknown as OverseerPaseo;
  const inbox = { async list() { return { rows: [] }; }, async brief() { return null; }, async noteDelivery() {} };
  const overseer = new Overseer({ directory: dir, store: { snapshot: async () => ({ version: 1, workspaces: [] }) as unknown as State }, inbox, priorities: { read: async () => [] },
    enabled: async () => true, provider: "demo/claude", now: () => Date.parse("2026-11-23T09:00:00.000Z"), tight: async () => false, workspaces: async () => [], sources,
    linearTeams: async () => ["ACME"] } as never);
  await overseer.start(paseo);
  const ov = (await overseer.state()).agentId!;
  const start = async (args: Record<string, string>) => await overseer.act(paseo, ov, "start_workspace", { project: "acme-app", asked: (tail[0] as { text: string }).text, ...args }) as { planId: string | null; blockers: string[]; plan: { title: string } };

  tail = [{ type: "user_message", messageId: typedId(), text: `Start a new workspace for the export retry. Run it like agent ${ID} did, on ROUND-2 settings with Sonnet-5.5.` }];
  const keyless = await start({ task: "the export retry on Sonnet-5.5" });
  assert.deepEqual(keyless.blockers, []);
  assert.ok(keyless.planId);
  assert.doesNotMatch(keyless.plan.title, /^SONNET/);

  tail = [{ type: "user_message", messageId: typedId(), text: "start acme-12" }];
  assert.ok((await start({ task: "acme-12" })).planId, "a lower-case key of a known team");
  const other = await start({ task: "the export retry" });
  assert.equal(other.planId, null, "keyless work when only ACME-12 was approved");
});

/** Source files that hold a key-shaped regex: each is an exact parser of one whole token, never a scan of text. */
const EXACT_PARSERS: Record<string, number> = {
  "shared/about.ts": 3, // the matcher itself, a linear.app URL path, branch words
  "shared/linked.ts": 2, // linearKey (one pasted key) and knownTeams (keys Linear confirmed)
  "shared/issue-workspace.ts": 1, // issueLink: the key at the start of one issue link's last path segment. LINKS_IN beside it, a string this count doesn't see, finds whole issue links, never free keys
  "shared/rename.ts": 1, // one token of a name
  "shared/compass.ts": 1, // issueRef: is this whole ref an issue key
  "shared/contracts.ts": 1, // an RPC field holding one key
  "server/ranker.ts": 1, // a plan item's keys field, one key each
};

test("invariant 365: no second free-text Linear key regex", () => {
  const root = join(import.meta.dirname, "..");
  const files: string[] = [];
  const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.(ts|tsx|mjs)$/.test(f)) files.push(p); } };
  for (const d of ["shared", "server", "client"]) walk(join(root, d));
  files.push(join(root, "index.server.ts"), join(root, "index.client.tsx"));
  const shape = /\[A-Z(?:a-z)?\]\[A-Z(?:a-z)?0-9\](?:\{1,9\}|\*|\+)\)?-\(?\\d/g;
  const found: Record<string, number> = {};
  for (const f of files) {
    const hits = readFileSync(f, "utf8").match(shape)?.length ?? 0;
    if (hits) found[relative(root, f)] = hits;
  }
  for (const [file, count] of Object.entries(found)) {
    assert.ok(count <= (EXACT_PARSERS[file] ?? 0), `${file} has its own Linear key regex: read keys from text with linearKeyMatches/linearKeysIn (shared/about.ts)`);
  }
  assert.ok(linearKeyMatches("ACME-1").length === 1);
});
