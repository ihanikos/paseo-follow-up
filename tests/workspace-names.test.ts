import { noneThere } from "./support/keyed-paseo";
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { testStore, tempDir } from "./support/store-temp-dir";
import { DispatchService, DispatchStore, type DispatchDeps, type DispatchPaseo, type DispatchProject } from "../server/dispatch";
import { Overseer, type OverseerPaseo } from "../server/overseer";
import type { State } from "../shared/model";
import type { Ledger, Sources } from "../server/inbox-classifier";
import type { LinearIssue } from "../shared/linear-issues";
import { NAME_FROM_MAX, paseoNamesFrom, workspaceName } from "../shared/workspace-name";
import { chatRows, typedId } from "./support/typed";

// Invariant 458 (workspaces-get-paseo-s-name): a workspace Follow-up opens for work that is only the developer's words
// gets the AI name Paseo's own New workspace button gives (no title, the words as firstAgentContext); a title that
// carries an issue or PR key, or one the developer typed, is kept. Fixtures are fictional (ACME, acme/web).

const T0 = Date.parse("2026-12-14T10:00:00.000Z");
const WORDS = "Retry failed charges with exponential backoff. At most 5 tries, then park the charge for a person.";
const issue: LinearIssue = {
  id: "u-142", key: "ACME-142", title: "Retry failed charges", state: "In Progress", stateType: "started", priority: { value: 2, name: "High" },
  updatedAt: "2026-12-14T09:00:00.000Z", team: "ACME", teamName: "Acme Web", url: "https://linear.app/acme/issue/ACME-142", assigneeIsMe: true,
  branchName: "alice/acme-142-retry-failed-charges", description: "Charges that fail are never retried.", due: null, project: null, milestone: null, assignee: null, assigneeId: null,
  createdAt: null, creator: null, creatorId: null,
};
const projects: DispatchProject[] = [{ id: "web", name: "web", repo: "acme/web", worktree: true, path: "/work/web" }];

async function dispatcher(t: TestContext) {
  const creates: Record<string, unknown>[] = [];
  const paseo: DispatchPaseo = {
    workspaces: {
      create: async o => { creates.push(o); return { id: `ws-${creates.length}`, agents: { create: async () => ({ id: `agent-${creates.length}` }) } } as never; },
      archive: async () => undefined, ref: noneThere.workspaces.ref,
    },
    agents: noneThere.agents,
  };
  const deps: DispatchDeps = {
    store: testStore(DispatchStore, await tempDir(t, "workspace-names-")),
    linear: {
      list: async () => ({ status: "ok", issues: [issue], at: T0, more: false }),
      get: async key => key === issue.key ? issue : null,
      search: async () => ({ status: "ok", issues: [], at: T0, more: false }),
    },
    projects: async () => projects, learned: async () => ({}), existing: async () => null, defaultBase: async () => "main",
    agent: async () => ({ config: { provider: "claude" }, label: "Claude" }), multiplicity: async () => true,
    paseo: async () => paseo, now: () => T0,
  };
  const service = new DispatchService(deps);
  t.after(() => service.stop());
  return { service, creates };
}

test("458: Dispatch from the developer's words lets Paseo name the workspace, as its New workspace does", async t => {
  const { service, creates } = await dispatcher(t);
  await service.dispatch({ source: WORDS, projectId: "web" });
  await service.settle();
  assert.equal(creates.length, 1);
  assert.equal(creates[0].title, undefined, "no title: Paseo's AI name replaces only its own provisional one");
  assert.deepEqual(creates[0].firstAgentContext, { prompt: WORDS });
});

test("458: a title the developer typed, or one that carries an issue key, is kept", async t => {
  const { service, creates } = await dispatcher(t);
  await service.dispatch({ source: WORDS, projectId: "web", title: "Charge retries" });
  await service.dispatch({ source: "ACME-142", projectId: "web" });
  await service.settle();
  const byTitle = new Map(creates.map(c => [c.title, c]));
  assert.ok(byTitle.has("Charge retries"), "the typed title");
  assert.ok(byTitle.has("ACME-142 Retry failed charges"), "the issue's key and title: Follow-up links the workspace to the issue by it");
  for (const c of creates) assert.equal(c.firstAgentContext, undefined);
});

test("458: a record saved before the fix (no nameFrom) still starts, with its title", async t => {
  const { service, creates } = await dispatcher(t);
  const store = (service as unknown as { d: DispatchDeps }).d.store;
  await service.dispatch({ source: WORDS, projectId: "web" });
  // The queued record as an older version wrote it: no nameFrom field.
  await store.mutate(f => { for (const r of Object.values(f.records)) delete (r as { nameFrom?: unknown }).nameFrom; });
  await service.settle();
  assert.equal(creates.length, 1);
});

async function assistant(t: TestContext) {
  const dir = await tempDir(t, "workspace-names-ov-");
  const ledger: Ledger = [];
  const sources: Sources = { ledger: async () => ledger, defer: async () => false, session: async () => false, schedule: async () => false };
  const creates: Record<string, unknown>[] = [];
  let n = 0;
  const tail = [{ type: "user_message", messageId: typedId(), text: "Start a workspace for the charge retries." }];
  const paseo = {
    workspaces: {
      async create(o: Record<string, unknown>) { creates.push(o); const id = `w${++n}`; return { id, agents: { async create() { return { id: `a${n}` }; } } }; },
      ref: () => ({ refresh: async () => ({ archivedAt: null }) }),
    },
    agents: { ref: (id: string) => ({
      refresh: async () => ({ agent: { id, workspaceId: "w1", status: "idle", archivedAt: null, title: "Assistant", activeTurn: null } }),
      send: async () => undefined,
      timeline: { refetch: async () => ({ entries: chatRows(tail, T0) }) },
    }) },
    projects: { list: async () => ({ entries: [{ projectId: "p", projectName: "acme-web" }] }) },
  } as unknown as OverseerPaseo;
  const inbox = { async list() { return { rows: [] }; }, async brief() { return null; }, async noteDelivery() {} };
  const overseer = new Overseer({ directory: dir, store: { snapshot: async () => ({ version: 1, workspaces: [] }) as unknown as State }, inbox, priorities: { read: async () => [] },
    enabled: async () => true, provider: "demo/claude", now: () => T0, tight: async () => false, workspaces: async () => [], sources } as never);
  await overseer.start(paseo);
  creates.length = 0;
  const ov = (await overseer.state()).agentId!;
  const start = async (args: Record<string, unknown>) => {
    const plan = await overseer.act(paseo, ov, "start_workspace", { project: "acme-web", asked: tail[0]!.text, ...args }) as { planId: string | null; blockers: string[] };
    assert.ok(plan.planId, plan.blockers.join(" "));
    await overseer.act(paseo, ov, "start_workspace", { confirm: true, planId: plan.planId });
    return creates.at(-1)!;
  };
  return { start };
}

test("458: the Assistant's start_workspace without New's dispatch names work with no issue the same way", async t => {
  const a = await assistant(t);
  const words = await a.start({ task: "retry failed charges with backoff" });
  assert.equal(words.title, undefined);
  assert.deepEqual(words.firstAgentContext, { prompt: "retry failed charges with backoff" });
  const keyed = await a.start({ linear_key: "ACME-142" });
  assert.match(String(keyed.title), /^ACME-142\b/, "an issue keeps its key in the title");
  assert.equal(keyed.firstAgentContext, undefined);
  const titled = await a.start({ task: "retry failed charges with backoff", title: "Charge retries" });
  assert.equal(titled.title, "Charge retries", "a title the developer asked for is kept");
});

test("458: the rule", () => {
  assert.deepEqual(workspaceName("Fallback", WORDS), { firstAgentContext: { prompt: WORDS } });
  assert.deepEqual(workspaceName("Fallback", "  "), { title: "Fallback" });
  assert.deepEqual(workspaceName("Fallback", null), { title: "Fallback" });
  assert.equal(paseoNamesFrom({ kind: "text", words: WORDS }), WORDS);
  assert.equal(paseoNamesFrom({ kind: "text", words: WORDS, typedTitle: "Mine" }), null);
  for (const kind of ["linear", "issue", "pr", "link"]) assert.equal(paseoNamesFrom({ kind, words: WORDS }), null, kind);
  assert.equal(paseoNamesFrom({ kind: "text", words: "x".repeat(NAME_FROM_MAX + 50) })!.length, NAME_FROM_MAX);
});

// The class: every place Follow-up creates a workspace names it through workspaceName, or is a workspace of Follow-up's
// own with a fixed name that says what it is for.
const FIXED: Record<string, string> = {
  "server/whole-paseo.ts:?": "passes on the options its caller named, on the worker's connection (a workspace without a project)",
  "server/lasting-api.ts:?": "passes on the options its caller named, on the worker's connection (an-rpc-s-client-ends-with-it)",
  "server/overseer.ts:OVERSEER_TITLE": "the Assistant's own home workspace: its name is the Assistant's",
  "server/job-agent.ts:JOBS_TITLE": "Follow-up's background jobs workspace",
  "server/report-issue/session.ts:title": "Report an issue's workspace: \"Bug: …\" says it is a report about Follow-up, tracked by id",
};
function files(dir: string): string[] {
  return readdirSync(dir).flatMap(f => { const p = join(dir, f); return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx|mjs)$/.test(f) ? [p] : []; });
}
test("458: every workspace Follow-up creates is named through workspaceName or is a listed fixed one", () => {
  const root = join(import.meta.dirname, "..");
  const sources = [join(root, "index.server.ts"), ...files(join(root, "server")), ...files(join(root, "shared"))].filter(f => !/-source\.ts$/.test(f));
  const seen = new Set<string>();
  for (const file of sources) {
    const rel = relative(root, file);
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (!/\bworkspaces\.create\(/.test(line)) continue;
      if (/workspaceName\(/.test(line)) continue;
      const m = /workspaces\.create\(\{\s*title(?:\s*:\s*(\w+))?/.exec(line);
      const title = m ? m[1] ?? "title" : "?";
      const key = `${rel}:${title}`;
      assert.ok(FIXED[key], `${key} creates a workspace without workspaceName (shared/workspace-name.ts): name it through it, or list it in FIXED with why its name is fixed`);
      seen.add(key);
    }
  }
  for (const key of Object.keys(FIXED)) assert.ok(seen.has(key), `${key} is listed but no longer creates a workspace`);
});
