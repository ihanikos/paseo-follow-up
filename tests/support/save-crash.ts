// A worker that is killed around a save (tests/files-before-the-lock.test.ts). It changes a setting on its real store
// and says each step on stdout; SAVE_CRASH says where it stops and waits to be killed: "answered" (the change is
// accepted, its write hasn't begun), "syncing" (the write is in its fsync) or "landed".
import { open } from "node:fs/promises";
import { join } from "node:path";
import { AgentSettingsStore } from "../../server/agent-settings";

const dir = process.env.SAVE_DIR!, point = process.env.SAVE_CRASH!;
const say = (line: string) => process.stdout.write(`${line}\n`);
// Stays until it is killed, or the test that started it is gone (killed too, it can't end this one).
const parent = process.ppid;
setInterval(() => { if (process.ppid !== parent) process.exit(); }, 500);
const store = new AgentSettingsStore(dir, { delayMs: point === "answered" ? 3_600_000 : 0 });
if (point === "syncing") {
  const probe = await open(join(dir, "probe"), "w"); const proto = Object.getPrototypeOf(probe); await probe.close();
  proto.sync = () => { say("syncing"); return new Promise(() => undefined); };
}
await store.setAgentMessagesPerHour(77);
if (point === "answered") say("answered");
if (point === "landed") { await store.flush(); say("landed"); }
