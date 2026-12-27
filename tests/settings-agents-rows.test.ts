// Settings → Agents as it is drawn (docs/settings.md#agents): the fold counts everything changed inside it, the
// background-jobs switch says what Paseo does itself, and a job nothing here can run still opens to its settings.
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, create, createElement, theme, type Rendered } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { until } from "./support/until";
import { questionPreferences } from "../shared/questions";
import { resolveRole, roleSummary } from "../shared/agent-settings";
import { jobRow } from "../shared/job-rows";
import { WAIT_HOST_NOTE, WAIT_NOT_ATTACHED, WAIT_NO_TOOLS_NOTE } from "../shared/wait";
import { waitStatus } from "../server/wait";

const { rpc, settingsHost } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: any) => unknown }; settingsHost: { set(state: unknown): void } };
const { MoreRows, WaitRow } = await import("../client/agents-page");
const { JobRow } = await import("../client/job-rows");

async function draw(t: TestContext, type: unknown, props: object): Promise<Rendered> {
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } }); let r!: Rendered;
  await act(async () => { r = create(createElement(QueryClientProvider, { client }, createElement(type, { theme, compact: false, ...props }))); });
  t.after(async () => { await act(async () => r.unmount()); client.clear(); });
  return r;
}
const words = (r: Rendered) => JSON.stringify(r.toJSON());

for (const [name, days, want] of [["hidden for now", 1, 1], ["hidden until a day that passed", -1, 0]] as const)
  test(`the fold counts Still needed ${name} as ${want} changed`, async t => {
    rpc.reply = () => new Promise(() => {});
    const values = questionPreferences.schema.parse({ still_needed_hidden_until: new Date(Date.now() + days * 86_400_000).toISOString() });
    const questions = { status: "ready", values, revision: "1", saving: false, save: async () => true };
    settingsHost.set(questions); t.after(() => settingsHost.set({ data: undefined }));
    const r = await draw(t, MoreRows, { data: { workspaces: [] }, change: {}, questions });
    const [fold] = r.root.findAll(n => typeof n.type !== "string" && n.props.id === "agents.more"); assert.ok(fold);
    assert.equal(fold.props.changed, want);
  });

test("on a host that runs background jobs itself, the switch says so on or off, and never as a warning", async t => {
  for (const on of [true, false]) {
    rpc.reply = async () => ({ roles: [], invalid: [], wait: waitStatus(on, null, true) });
    const r = await draw(t, WaitRow, {});
    await until(async () => { await act(async () => { await new Promise(res => setImmediate(res)); }); return !!r.toJSON(); }, "the row is drawn");
    assert.ok(words(r).includes(WAIT_HOST_NOTE), `switch ${on ? "on" : "off"}`);
    assert.ok(!words(r).includes(WAIT_NOT_ATTACHED));
    assert.equal(r.root.findAll(n => n.props.accessibilityRole === "alert").length, 0);
  }
});

test("a Wait that is on and not attached still warns", async t => {
  rpc.reply = async () => ({ roles: [], invalid: [], wait: { enable_wait: true, active: false, reason: "no-agent-tools", host: false } });
  const r = await draw(t, WaitRow, {});
  await until(async () => { await act(async () => { await new Promise(res => setImmediate(res)); }); return !!r.toJSON(); }, "the row is drawn");
  assert.ok(words(r).includes(`${WAIT_NOT_ATTACHED} ${WAIT_NO_TOOLS_NOTE}`));
  assert.ok(r.root.findAll(n => n.props.accessibilityRole === "alert").length > 0);
});

test("a job no provider here can run opens to its cost and settings, with no model to pick", async t => {
  const role = { ...resolveRole({ version: 1, roles: {} }, "ranker"), summary: "" }; role.summary = roleSummary(role);
  const providers = [{ id: "other", label: "Other", available: true, reason: null, defaultMode: null, modes: [], models: [{ id: "m", label: "M", isDefault: true, thinking: [] }] }];
  const row = jobRow(role, { providers, error: null, fetchedAt: null } as never);
  assert.equal(row.blocked, true);
  let pressed = 0;
  const props = { row, r: role, catalog: providers, loading: false, busy: false, onToggle: () => { pressed++; }, enabled: false, save: () => {}, extra: () => "its limits", first: true };
  const closed = await draw(t, JobRow, { ...props, open: false });
  const opener = (r: Rendered) => r.root.findAll(n => typeof n.type !== "string" && typeof n.props.onPress === "function" && n.props.label === `Show ${row.title}'s settings`)[0];
  assert.ok(opener(closed), "a way in"); opener(closed)!.props.onPress(); assert.equal(pressed, 1);
  assert.ok(!words(closed).includes(`${row.title} model:`), "no model button");
  const open = await draw(t, JobRow, { ...props, open: true });
  assert.ok(words(open).includes("its limits")); assert.ok(words(open).includes(row.cost!));
  assert.equal(open.root.findAll(n => ["Provider", "Model", "Effort"].includes(n.props.label)).length, 0, "no pickers");
});
