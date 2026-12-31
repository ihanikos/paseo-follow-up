import { CardsStore } from "../server/cards";
import { testStore, rm, tempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Store } from "../server/store";
import { InboxStore } from "../server/inbox";
import { LinkedStore } from "../server/linked";
import { AboutStore } from "../server/about";
import { RenameStore } from "../server/rename";
import { newEntry } from "../shared/inbox";
import { emptyWorkspaceLinks } from "../shared/linked";
import { workspace } from "./fixtures";

// Invariant a-mutation-copies-only-what-it-changes (it generalises a-send-never-clones-the-whole-state, #139). A store's
// mutation copies only the items it touches, keeps every unchanged item's saved (frozen) object, validates only what
// changed, and serialises the file once per real write; a mutation that changed nothing copies and writes nothing.
// 2026-11-13: InboxStore still copied, validated and stringified the whole inbox per mutation (live RSS 315 → 405 MB under
// agent turns), the second store with #139's bug. This file WALKS every writer of JSON in server/: a new one must either
// keep its collection on server/cow.ts (and get a row below that checks it) or carry an exemption with its reason.

type Item = Record<string, unknown>;
type Collected = {
  make(dir: string): Promise<{ mutate<T>(fn: (v: any) => T): Promise<T>; read(): Promise<any> }>;
  /** Puts `n` items into the collection. */
  seed(v: any, n: number): void;
  items(v: any): Record<string, Item>;
  /** Changes item `id` in place. */
  touch(v: any, id: string): void;
};
const rec = (v: any, field: string) => v[field] as Record<string, Item>;
const COPY_ON_ACCESS: Record<string, Collected> = {
  "server/store.ts": {
    make: async dir => { const s = testStore(Store, dir, 0, 0); return { mutate: fn => s.mutate(fn), read: () => s.snapshot() }; },
    seed: (v, n) => { for (let i = 0; i < n; i++) v.workspaces.push(workspace({ id: `w${i}`, title: `Synthetic ${i}` } as never)); },
    items: v => Object.fromEntries(v.workspaces.map((w: Item) => [w.id, w])),
    touch: (v, id) => { v.workspaces.find((w: Item) => w.id === id).goal = "Changed"; },
  },
  "server/inbox.ts": {
    make: async dir => { const s = testStore(InboxStore, dir); return { mutate: fn => s.mutate(fn), read: () => s.snapshot() }; },
    seed: (v, n) => { for (let i = 0; i < n; i++) v.entries[`a${i}`] = { ...newEntry(`a${i}`), seenKeys: Array.from({ length: 50 }, (_, k) => `k${k}`) }; },
    items: v => rec(v, "entries"),
    touch: (v, id) => { v.entries[id].seq = 9; },
  },
  "server/json-file-store.ts (linked.json)": {
    make: async dir => testStore(LinkedStore, dir) as never,
    seed: (v, n) => { for (let i = 0; i < n; i++) v.workspaces[`w${i}`] = emptyWorkspaceLinks(); },
    items: v => rec(v, "workspaces"),
    touch: (v, id) => { v.workspaces[id].candidates.push({ key: "ACME-1", seen: 1, firstSeen: "2026-11-13T00:00:00.000Z", retryAt: null, failures: 0, strong: true }); },
  },
  "server/json-file-store.ts (cards.json)": {
    make: async dir => testStore(CardsStore, dir) as never,
    seed: (v, n) => { for (let i = 0; i < n; i++) v.workspaces[`w${i}`] = { cards: [], removed: [] }; },
    items: v => rec(v, "workspaces"),
    touch: (v, id) => { v.workspaces[id].cards.push({ id: "c", title: "C", blocks: [{ type: "text", id: "b1", md: "x" }], by: "a", byTitle: null, createdAt: "2026-11-27T00:00:00.000Z", updatedAt: "2026-11-27T00:00:00.000Z", changed: {}, keep: false }); },
  },
  "server/json-file-store.ts (about.json)": {
    make: async dir => testStore(AboutStore, dir) as never,
    seed: (v, n) => { for (let i = 0; i < n; i++) v.entries[`w${i}`] = { workspaceId: `w${i}`, inputsHash: `h${i}`, generatedAt: "2026-11-13T00:00:00.000Z", gist: `Synthetic summary ${i}.`, overview: "", links: [], basis: { chat: true, source: "live", prs: 1, issues: [] }, failed: [], costUsd: null }; },
    items: v => rec(v, "entries"),
    touch: (v, id) => { v.entries[id].inputsHash = "changed"; },
  },
};

/**
 * Writers that keep JSON on disk but aren't a store of items: each is small, derived or rare, with why. A new writer
 * not listed here or above fails the walk.
 */
const EXEMPT: Record<string, string> = {
  "server/line-owner/files.ts": "who has a Slack app (invariant 1424): one record of five fields and one decision file per move, written whole when the app changes hands, shared with another plugin's process; no collection in memory to copy",
  "server/cli-reads.ts": "one Pi read run's files (its calls, its results, our extension) in a folder of its own, removed when the run ends; not a store",
  "server/ai-jobs.ts": "a Pi job's prompt (invariant 1194) or a Codex job's model catalog (invariant 1199): one private file in the job's own temp folder, removed with it; not a store",
  "server/job-guard.ts": "a Claude job's settings (invariant 1194): one private file in the job's own temp folder, removed with it; not a store",
  "server/codex-tools.ts": "the Codex tool check (invariant 1199): a model catalog and an invented login in the check's own temp folder, removed with it; not a store",
  "server/secret-requests.ts": "secret-requests.json (invariant 930): a few hundred small rows, no secret values, written whole on each ask, Write or Remove; no mutation copies a collection",
  "server/secret-core/store.ts": "the vendored secret store (paseo-plugin-kit): one 0600 file per secret plus its small index, written atomically; no collection in memory to copy",
  "server/secret-core/guard-service.ts": "the vendored secrets guard (paseo-plugin-kit): the hook script and the list of folders it went into, rewritten whole when the hook goes in or out",
  "server/secret-core/claude-hooks.ts": "the vendored hook installer (paseo-plugin-kit): Claude Code's own settings.json, edited in place with a backup; not Follow-up's store",
  "server/archive-review.ts": "archive-review.json is saved through the shared JsonFileStore (copy on access); its own writes are a finished run's report, whole, and a .mcp.json put back",
  "server/fleet.ts": "fleet.json (one-assistant-on-one-host, invariant 478): the app's choice (at most FLEET_HOSTS_MAX hosts), the retired note, at most OUTBOX_MAX queued sends and 20 expired ones, saved whole on the app's tell, a send or an ack; fleet-rows.json: other hosts' rows, rewritten only when they change or every 10 minutes; no mutation copies a large collection",
  "server/github-usage.ts": "GitHub request counts (invariant 439): rows appended per minute, pruned to 24 h, saved whole at most once a minute by a debounced timer; no mutation copies a collection",
  "server/job-runs.ts": "the job register (invariant 440): one small record per background job (about ten), saved whole at most once a minute by a debounced timer, like github-usage.json; no mutation copies a collection",
  "server/tools-off-cards.ts": "the agents whose chat has the tools-off card (invariant 913): a list of ids capped at 500, replaced whole on each card (a new array, never mutated in place), one write at a time; at most one write per agent ever",
  "server/session-capabilities.ts": "what the last session on each provider said it takes (invariant 484): one small record per provider (a handful), written only when a provider's answer changes (an unchanged answer writes nothing), one write at a time; no mutation copies a collection",
  "server/report-local.ts": "a report delivered to a workspace (invariant 470): one Markdown file per task, written once and appended per occurrence; no collection in memory to copy",
  "server/report-issue/session.ts": "the kit's default reports file store (vendored from paseo-plugin-kit), which Follow-up never builds: server/report-send.ts passes its own JsonFileStore for reports.json",
  "server/replied-open.ts": "the reply and open-ask notes (invariants 280, 995): a few ids for one agent, written when a card asks or the developer's free text leaves it open, deleted once none is",
  "server/client-drops.ts": "an append-only capped log of client drop reports (invariant 266); it holds no collection in memory to copy",
  "server/stop-clock.ts": "task-wakes.json: one small record per task nothing moves, built whole by a pure function at most once a minute and written only when it changed; no mutation copies a collection",
  "server/agent-hooks.ts": "the provider's settings.json/hooks.json, written on install and lease renewals only",
  "server/agent-settings.ts": "Settings → Agents (a few hundred bytes), written on the developer's change",
  "server/background-agents.ts": "a list of background agent ids, written when one appears",
  "server/helper-workspaces.ts": "a small map of workspace id to two flags, replaced whole when a mark changes",
  "server/daemon.ts": "a recovery context file, written once per recovery batch",
  "server/cards.ts": "media a card shows, one content-addressed file written once (never mutated), not a JSON store; cards.json is a JsonFileStore (row above)",
  "server/image-store.ts": "pasted images, one file written once per image (write-once, never mutated), not a JSON store",
  "server/gitlab-review.ts": "one temporary SVG per boxed image, written for glab's upload and removed right after; not a store",
  "server/history-cache.ts": "one write per discovery pass that found new history (tens of KB), not per mutation",
  "server/job-agent.ts": "an AI job's prompt file, once per job",
  "server/memory.ts": "heartbeat.json's memory field (under 1 KB), once a minute",
  "server/onboarding.ts": "onboarding flags (bytes), on the developer's click",
  "server/overseer.ts": "overseer.json (bytes) on lifecycle changes; the digest is derived output written on change",
  "server/hosts-seen.ts": "hosts-seen.json (invariant 493): the Hosts card's small summary of at most HOSTS_CARD_MAX hosts, saved whole only when what it says changes; no mutation copies a collection",
  "server/settings-sync.ts": "settings-sync.json (invariant 481): one small stamp per synced setting (a hash, a time, a host), saved whole when a stamp changes, which is when a setting changed; no mutation copies a collection",
  "server/plugin-move.ts": "the one-time 1.x move record",
  "server/pr-workflow.ts": "Settings → Pull requests → How they ship (bytes), on the developer's change",
  "server/priorities.ts": "the ranker's output (≈12 KB), once per ranking run",
  "server/ranker.ts": "the ranker's own state (bytes), once per run",
  "server/release-notes.ts": "What's new seen markers, on the developer's click",
  "server/reviewer-config.ts": "Settings → Pull requests → Reviewers (bytes), on the developer's change",
  "server/context-requests.ts": "Catch up's More context asks: at most 50 small records, replaced one at a time on the developer's ask or an agent's reply",
  "server/session-tools.ts": "hook-state/swept-native.json: one number (how many native session records the sweep removed), rewritten only at worker start when the sweep removed some; no collection",
  "server/scopes.ts": "derived per-agent scopes for hooks (≈14 KB), rewritten only when they change",
  "server/terminal-runs.ts": "terminal-runs/<id>/run.json (invariant 1537): one small record per open tab (bytes), saved whole when that run starts, is told or worked; no collection",
  "server/terminal-output.ts": "one text file per command that ended, written once and never read back",
  "server/trust-bypass.ts": "a JSONL audit line per decision",
  "server/updates.ts": "update records, on an install",
  "server/wait-jobs.ts": "one Wait job's record, per job",
  "server/write-behind.ts": "the write-behind writer agents.json, pr-workflow.json, reviewers.json and inbox.json save through (no JSON of its own)",
  "server/write-through.ts": "the user-config writer the files above call (no JSON of its own)",
  "server/atomic-write.ts": "the atomic temp-file writer its callers use (no JSON or store of its own)",
};

async function writers(): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir("server", { recursive: true })) {
    const path = join("server", String(entry));
    if (!path.endsWith(".ts") || path.endsWith("-source.ts")) continue;
    const text = await readFile(path, "utf8");
    if (/writeFile\(|atomic\(/.test(text)) out.push(path);
  }
  return out.sort();
}

test("a-mutation-copies-only-what-it-changes: every JSON writer in server/ is a copy-on-access store or a listed exemption", async () => {
  const covered = new Set([...Object.keys(COPY_ON_ACCESS).map(k => k.split(" ")[0]), ...Object.keys(EXEMPT)]);
  const unknown = (await writers()).filter(f => !covered.has(f));
  assert.deepEqual(unknown, [], "a new store must use server/cow.ts (and get a COPY_ON_ACCESS row here) or be exempted with a reason");
  for (const f of ["server/linked.ts", "server/about.ts", "server/rename.ts"]) assert.match(await readFile(f, "utf8"), /extends JsonFileStore</, `${f} keeps its file on the shared store`);
});

for (const [name, s] of Object.entries(COPY_ON_ACCESS)) {
  test(`a-mutation-copies-only-what-it-changes: ${name}`, async t => {
    const dir = await tempDir(t, "follow-store-copies-");
    const store = await s.make(dir);
    await store.mutate(v => s.seed(v, 40));
    const before = await store.read();
    await store.mutate(v => s.touch(v, Object.keys(s.items(v))[7]));
    const after = await store.read();
    const ids = Object.keys(s.items(before));
    const touched = ids[7];
    assert.notEqual(s.items(after)[touched], s.items(before)[touched], "the touched item is new");
    assert.deepEqual(ids.filter(id => id !== touched && s.items(after)[id] !== s.items(before)[id]), [], "every other item is the saved object");
    assert.ok(Object.isFrozen(s.items(after)[touched]), "the saved item is frozen");
    // Reading every item without changing one: the same saved value comes back.
    const reread = await store.read();
    await store.mutate(v => { for (const item of Object.values(s.items(v))) void JSON.stringify(item).length; });
    assert.equal(await store.read(), reread, "a mutation that changed nothing keeps the saved value");
  });
}

test("a-mutation-copies-only-what-it-changes: searching every workspace inside a mutation copies none of them", async t => {
  const { Store } = await import("../server/store");
  const { workspace, pr } = await import("./fixtures");
  const root = await tempDir(t, "follow-cow-find-");
  const store = testStore(Store, root);
  await store.mutate(s => { s.workspaces = Array.from({ length: 50 }, (_, i) => workspace({ id: `ws-${i}`, title: `Workspace ${i}`, prs: [pr({ key: `example/app#${i + 1}`, number: i + 1 })] })); });
  const original = structuredClone; let clones = 0;
  globalThis.structuredClone = ((v: unknown, o?: Parameters<typeof structuredClone>[1]) => { clones++; return original(v, o); }) as typeof structuredClone;
  try {
    await store.mutate(s => { const w = s.workspaces.find(w => w.id === "ws-40" && w.enable_tracking); if (w) w.title = "Renamed"; });
  } finally { globalThis.structuredClone = original; }
  assert.equal(clones, 1, `one workspace copied (the one renamed), not every one the search passed: ${clones}`);
  assert.equal((await store.snapshot()).workspaces[40].title, "Renamed");
});
