import test from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fakeServer, hangingHost, HUNG_TOOLS, type Registered } from "./support/hanging-host";
import { FIXTURE } from "./support/sample-input";
import { seed } from "./support/seed";
import { until } from "./support/until";
import { serveWorkerPaseo } from "./support/worker-paseo";

/**
 * Invariant 111 on the real worker (contribute() from index.server.ts): a message the developer sends to the agent of a
 * followed workspace another plugin made in the background arrives. Paseo's plain lists leave the agent out, which the
 * message queue took for "archived", so it cancelled the message. One still queued at a restart waits while Paseo doesn't
 * answer for that workspace: no answer isn't "archived" either. Its own file: the host is made before anything
 * imports the worker. Every name is invented.
 */
test("a message to an agent in a followed background workspace is sent, not cancelled as archived", { timeout: 120_000 }, async t => {
  const host = await hangingHost(); t.after(() => host.close());
  for (const tool of HUNG_TOOLS) await writeFile(join(host.root, "bin", tool), "#!/bin/sh\nexit 1\n"); // away, instead of holding start-up
  await seed(host.directory);
  const KEPT = "Queued before the restart.", at = new Date().toISOString();
  await writeFile(join(host.directory, "queue.json"), JSON.stringify({ version: 1, items: [{ id: `message:${FIXTURE.agentId}:kept`, kind: "message", key: FIXTURE.workspaceId, ref: { agentId: FIXTURE.agentId }, messageId: "msg-kept", text: KEPT, state: "queued", createdAt: at }] }));
  const { default: contribute } = await import("../index.server");
  const agent = { id: FIXTURE.agentId, workspaceId: FIXTURE.workspaceId, provider: "claude", cwd: host.root, title: "Acme helper agent", labels: {}, status: "idle", activeTurn: null, createdAt: "2026-01-05T00:00:00Z", archivedAt: null, lastUserMessageAt: null, pendingPermissions: [] };
  type Ask = { includeBackground?: boolean; filter?: { includeBackground?: boolean } } | undefined;
  const page = <T>(entries: T[]) => ({ entries: structuredClone(entries), pageInfo: { hasMore: false, nextCursor: null } });
  const shown = (o: Ask) => !!(o?.includeBackground || o?.filter?.includeBackground), sent: { to: string; text: string }[] = [];
  let away = true;
  const calls = {
    getLastServerInfoMessage: () => ({ version: "0.23.0", features: { backgroundWorkspaces: true } }),
    fetchWorkspaces: async (o: Ask) => { if (away && shown(o)) throw new Error("Paseo didn't answer"); return page(shown(o) ? [{ id: FIXTURE.workspaceId, name: "Acme helper", projectId: null, background: true }] : []); },
    fetchAgents: async (o: Ask) => page(shown(o) ? [{ agent }] : []),
    fetchAgent: async (id: string) => id === agent.id ? { agent: structuredClone(agent) } : null,
    listProjects: async () => ({ projects: [] }),
    fetchAgentTimeline: async () => ({ entries: [], startCursor: null, endCursor: null, epoch: "e", reset: false, hasOlder: false, hasNewer: false, error: null, gap: false, staleCursor: false }),
    listProviderSubagents: async () => ({ subagents: [] }),
    sendMessage: async (to: string, text: string) => { sent.push({ to, text }); },
  };
  const paseo = { agents: { ref: () => ({ refresh: async () => ({ agent }) }) } };
  t.after(serveWorkerPaseo(paseo, calls as unknown as Record<string, () => Promise<unknown>>));
  const { server, handlers } = fakeServer(); (server as { before: unknown }).before = () => () => undefined;
  const stop = contribute(server as never) as unknown as () => Promise<void>; t.after(() => stop());
  const call = async <T>(name: string, input: unknown) => { const h = handlers.get(name) as Registered; return await h.run(await h.input.parseAsync(input), { paseo }) as T; };

  type Queue = { items: { state: string; text?: string; reason?: string | null }[]; recent: { state: string; reason?: string | null }[] };
  const queue = () => call<Queue>("follow.queue-list", {});
  await until(() => queue().then(q => q.items.some(i => !!i.reason) || q.recent.length > 0, () => false), "the queued message is looked at", 30_000);
  assert.deepEqual([sent, (await queue()).recent], [[], []], "Paseo hasn't answered: neither sent nor cancelled");
  away = false;
  await until(async () => sent.some(m => m.text.includes(KEPT)) || (await queue()).recent.some(i => i.state === "cancelled"), "the queued message settles", 60_000);
  assert.equal(sent.filter(m => m.to === agent.id && m.text.includes(KEPT)).length, 1, JSON.stringify((await queue()).recent));

  const TEXT = "Send the lunch menu, please.";
  await until(() => call("follow.catch-up-note", { agentId: agent.id, workspaceId: FIXTURE.workspaceId, cardKey: "card-1", text: TEXT }).then(() => true, () => false), "the worker takes the note", 30_000);
  await until(async () => sent.some(m => m.text.includes(TEXT)) || (await queue()).recent.some(i => i.state === "cancelled"), "the message settles", 30_000);
  assert.equal(sent.filter(m => m.to === agent.id && m.text.includes(TEXT)).length, 1, JSON.stringify((await queue()).recent));
});
