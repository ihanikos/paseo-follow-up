import test from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { OVERSEER_LABEL } from "../shared/overseer";
import { fakeServer, hangingHost, type Registered } from "./support/hanging-host";
import { FIXTURE } from "./support/sample-input";
import { seed } from "./support/seed";
import { serveWorkerPaseo } from "./support/worker-paseo";

// heard-words-allow-nothing on the real worker (contribute() from index.server.ts). Its own file: the host is made before
// anything imports the worker. Invented data only.
test("record_answer refuses a question and a card that were only answered by voice, and takes both once it is typed or the voice plugin vouches for it", { timeout: 120_000 }, async t => {
  const host = await hangingHost(); t.after(() => host.close());
  await seed(host.directory);
  await writeFile(join(host.directory, "overseer.json"), JSON.stringify({ version: 1, agentId: "moss-assistant", workspaceId: "wks-moss", startedAt: "2026-11-09T09:00:00.000Z", generation: 1, error: null }));
  const { default: contribute } = await import("../index.server");
  const { server, handlers } = fakeServer(), stop = contribute(server as never) as unknown as () => Promise<void>; t.after(() => stop());
  const agents: Record<string, object> = { "moss-assistant": { workspaceId: "wks-moss", labels: { [OVERSEER_LABEL]: "1" } }, [FIXTURE.agentId]: { workspaceId: FIXTURE.workspaceId, labels: {} } };
  let chat: object[] | null = [];
  const says = (text: string, id: string, later = 5) => chat!.push({ seqStart: chat!.length, timestamp: new Date(Date.now() + later).toISOString(), item: { type: "user_message", text, messageId: id } });
  const paseo = { agents: { ref: (id: string) => ({ refresh: async () => agents[id] ? { agent: { id, parentAgentId: null, provider: "pi", status: "idle", ...agents[id] } } : null, timeline: { refetch: async () => { if (!chat) throw new Error("Timeout"); return { entries: chat, hasOlder: false }; } } }) } };
  let vouches = false; const asked: unknown[][] = [];
  t.after(serveWorkerPaseo(paseo, { invokePluginRpc: (async (...of: unknown[]) => { asked.push(of); return { v: 1, counts: vouches }; }) as never }));
  const call = (name: string, input: unknown) => { const h = handlers.get(name) as Registered; return h.input.parseAsync(input).then(i => h.run(i, { paseo })) as Promise<any>; };
  const spoken = () => `[Ear, a plugin, wrote this message at ${new Date().toISOString()}. The person spoke to a speaker.]\n\nThe person said: \u201cyes, do it\u201d`;
  await call("follow.needs-you", { agentId: "moss-assistant", kind: "decision", ask: "Water the fern shelf today?", decisions: [{ question: "Water the fern shelf today?", options: [{ label: "Yes" }, { label: "Leave it" }], recommend: 0 }] });
  await call("follow.needs-you", { agentId: FIXTURE.agentId, kind: "action", ask: "Bring the clay pots in" });
  for (const [agentId, id] of [["moss-assistant", "Q1"], [FIXTURE.agentId, "card"]] as const) {
    const record = () => call("follow.record-answer", { agentId, id, choice: "A" });
    chat = [];
    says(spoken(), "0b1a2c3d-0000-4000-8000-000000000001");
    await assert.rejects(record(), /only spoke/, id); await assert.rejects(record(), /only spoke/, `${id}: nor the second time`);
    const kept: object[] = chat; chat = null; await assert.rejects(record(), /Try again/, id); chat = kept;
    // The Assistant's by voice, once the plugin says that it counts; the other agent's typed.
    if (id === "Q1") {
      const text = `[Paseo by voice, a plugin, wrote this message at ${new Date(Date.now() + 10_000).toISOString()}. The person spoke to ChatGPT.]\n\nThe person said: \u201cyes, do it\u201d`, message = "0b1a2c3d-0000-4000-8000-000000000002";
      says(text, message, 11_000); await assert.rejects(record(), /only spoke/, "it says no");
      const other = "0b1a2c3d-0000-4000-8000-000000000003"; vouches = true; chat.pop(); says(text, other, 11_000);
      assert.ok((await record()).question.answer, "it says yes"); assert.deepEqual(asked.at(-1), ["voice", "voice.vouch", { v: 1, agent: agentId, message: other, text }]);
      continue;
    }
    says("yes, do it", `msg_${Date.now() + 5}_a`);
    const done = await record(); assert.ok(id === "card" ? done.brief.state === "answered" : done.question.answer, id);
  }
});
