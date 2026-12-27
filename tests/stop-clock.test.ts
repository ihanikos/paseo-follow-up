import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { STOP_BOOK, StopClock } from "../server/stop-clock";
import { MessageQueue } from "../server/message-queue";
import { parseAgentSettings } from "../shared/agent-settings";
import { emptyStopBook, parseStopBook, stopClock } from "../shared/stop-clock";
import type { Obligation, Workspace } from "../shared/model";
import { workspace } from "./fixtures";
import { tempDir, testStore } from "./support/store-temp-dir";

/**
 * The stop clock behind the main agent's list of tasks nothing moves, and what is left of the messages to a stopped
 * task's agent (dropped in 2.12): files and settings an older version wrote still load. Every string is invented.
 */
const t0 = Date.parse("2026-12-25T09:00:00Z");
const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();
const task: Obligation = { id: "task-moss", title: "Glaze the invented tiles", status: "working", afterPrs: [], evidence: "", enable_follow_up: false, revision: 1, workingAgentId: "potter", updatedAt: iso(t0 - 60 * MIN) };
function kiln(state: "idle" | "working" = "idle", patch: Partial<Obligation> = {}): Workspace {
  const w = workspace({ id: "kiln", mainAgentId: "lead", prs: [], obligations: [{ ...task, ...patch }] });
  w.taskAgents = { lead: { title: "Lead", state: "idle" }, potter: { title: "Potter", state, parentAgentId: "lead" } };
  return w;
}
const key = "kiln:task-moss";

test("a task keeps its first stop time, and loses it the moment something moves it", () => {
  let book = stopClock([kiln()], emptyStopBook(), t0);
  assert.equal(book.tasks[key]!.stoppedAt, iso(t0));
  book = stopClock([kiln()], book, t0 + 10 * MIN);
  assert.equal(book.tasks[key]!.stoppedAt, iso(t0));
  book = stopClock([kiln("working")], book, t0 + 11 * MIN);
  assert.deepEqual(book.tasks, {});
  book = stopClock([kiln()], book, t0 + 12 * MIN);
  assert.equal(book.tasks[key]!.stoppedAt, iso(t0 + 12 * MIN), "a new stop");
  assert.deepEqual(stopClock([kiln("idle", { status: "done" })], book, t0 + 13 * MIN).tasks, {}, "closed");
});

/** task-wakes.json as 2.11 wrote it. */
const old = { version: 1, mode: "dry-run", tasks: { [key]: { stoppedAt: iso(t0 - 90 * MIN), level: 2, lastAt: iso(t0 - 60 * MIN), lastTo: "lead", recheckHold: iso(t0 - 30 * MIN) }, "kiln:task-fern": { stoppedAt: iso(t0 - 90 * MIN), level: 0, movedAt: iso(t0 - 5 * MIN) } }, sent: { lead: [iso(t0 - MIN)] }, main: { kiln: iso(t0 - MIN) }, agents: {}, jobs: {} };

test("the book an older version wrote keeps its clocks; a task it saw move again starts a new one", () => {
  assert.deepEqual(parseStopBook(old), { version: 1, tasks: { [key]: { stoppedAt: iso(t0 - 90 * MIN), recheckHold: iso(t0 - 30 * MIN) } } });
});

test("the worker: an update keeps the clock and the list, and removes the old log; the switch off forgets both", async t => {
  const dir = await tempDir(t, "follow-stops-");
  await writeFile(join(dir, STOP_BOOK), JSON.stringify(old));
  await writeFile(join(dir, "task-wakes.jsonl"), "{}\n"); await writeFile(join(dir, "task-wakes.jsonl.1"), "{}\n");
  let now = t0, on = true, changed = 0;
  const clock = new StopClock(dir, { snapshot: async () => ({ workspaces: [kiln()] }) as never, enabled: async () => on, watches: async () => [], changed: () => { changed++; }, now: () => now });
  await clock.evaluate();
  assert.deepEqual(clock.nothingMoving("kiln").map(e => e.key), [`task-moss@${iso(t0 - 90 * MIN)}`], "said under the key it had, so never a second time");
  assert.deepEqual((await readdir(dir)).filter(f => f.startsWith("task-wakes")), [STOP_BOOK]);
  assert.deepEqual(Object.keys(JSON.parse(await readFile(join(dir, STOP_BOOK), "utf8"))), ["version", "tasks"]);
  now += 30_000; on = false; await clock.evaluate();
  assert.equal(clock.nothingMoving("kiln").length, 1, "one pass a minute at most");
  now += 30_000; await clock.evaluate();
  assert.deepEqual(clock.nothingMoving("kiln"), []); assert.equal(changed, 2);
  on = true; now += MIN; await clock.evaluate();
  assert.deepEqual(clock.nothingMoving("kiln"), [], "on again: a full wait, whatever moved meanwhile");
});

test("agents.json and queue.json with a stopped-task wake in them still load, without it", async t => {
  const { file, invalid } = parseAgentSettings({ version: 1, roles: {}, enable_task_wakes: false, task_wakes: { dry_run: false, per_hour: 5 }, enable_task_nudges: false });
  assert.deepEqual([file, invalid], [{ version: 1, roles: {}, enable_task_nudges: false }, []]);
  const dir = await tempDir(t, "follow-old-queue-");
  const item = (id: string, kind: string) => ({ id, kind, key: "kiln", ref: { workspaceId: "kiln", agentId: "lead" }, messageId: `m-${id}`, text: "Invented words", priority: "now", state: "queued", createdAt: iso(t0) });
  await writeFile(join(dir, "queue.json"), JSON.stringify({ version: 1, items: [item("a", "wake"), item("b", "message")], recent: [] }));
  const queue = testStore(MessageQueue, dir, {} as never);
  await queue.load();
  assert.deepEqual([...(queue as unknown as { items: Map<string, unknown> }).items.keys()], ["b"]);
});
