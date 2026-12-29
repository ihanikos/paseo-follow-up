import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, readdir, readFile, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { testStore, tempDir, trackPersistence } from "./support/store-temp-dir";
import { Alerts, type AlertsStore, type CallPluginFn } from "../server/alerts";
import { SecretRequests, withSecretWrites, writtenText } from "../server/secret-requests";
import { createSecretStore, SecretGuard } from "../server/secret-core/index";
import { RPC_TOOLS } from "../server/agent-parity";
import { needsYou } from "../shared/attention";
import { ALERT_TTL } from "../shared/alerts";
import { requestSecretsInput, restorePem, secretRequestIdOf, SECRET_SOURCE } from "../shared/secret-requests";
import { questionPreferences } from "../shared/questions";
import type { Workspace } from "../shared/model";
import { clock, workspace } from "./fixtures";

// a-secret-value-goes-only-to-its-file (invariant 930) and agents-use-secrets-by-path (930.2), 2026-12-16: an agent
// asks with request_secrets, each secret is one Needs-you row with a masked field, and the value the developer pastes
// reaches its 0600 file and nothing else. Every value here is invented; the canary is random per run.

const CANARY = `sk_test_canary_${randomUUID().replace(/-/g, "")}`;
const WS = "ws-acme";

function fakeStore(list: Workspace[]): AlertsStore & { workspaces: Workspace[] } {
  const s = {
    workspaces: list,
    async snapshot() { return { workspaces: s.workspaces }; },
    async mutateWorkspace<T>(id: string, work: (w: Workspace) => T | Promise<T>): Promise<T> {
      const i = s.workspaces.findIndex(w => w.id === id);
      const draft = structuredClone(s.workspaces[i]!);
      const value = await work(draft);
      s.workspaces = s.workspaces.with(i, draft);
      return value;
    },
  };
  return s;
}

/** Everything written to the console while `work` runs. */
async function captureLogs<T>(work: () => Promise<T>): Promise<{ value: T; logs: string }> {
  const lines: string[] = [];
  const methods = ["log", "info", "warn", "error", "debug"] as const;
  const kept = methods.map(m => console[m]);
  for (const m of methods) console[m] = (...args: unknown[]) => { lines.push(args.map(a => typeof a === "string" ? a : JSON.stringify(a)).join(" ")); };
  try { return { value: await work(), logs: lines.join("\n") }; }
  finally { methods.forEach((m, i) => { console[m] = kept[i]!; }); }
}

/** Every file under `dir` but `skip`, read as text. */
async function filesUnder(dir: string, skip: (path: string) => boolean = () => false): Promise<string> {
  const names = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = names.filter(n => n.isFile()).map(n => join(n.parentPath, n.name)).filter(p => !skip(p));
  return (await Promise.all(files.map(p => readFile(p, "utf8").catch(() => "")))).join("\n");
}

async function setup(t: { after(fn: () => Promise<void> | void): void }) {
  const dir = await tempDir(t, "secret-requests-");
  const data = join(dir, "plugin-data");
  const root = join(dir, "paseo", "secrets");
  const workspaces = fakeStore([workspace({ id: WS, title: "acme-web", mainAgentId: "agent-main", contributorAgentIds: ["agent-helper"] } as Partial<Workspace>)]);
  const secrets = createSecretStore({ root });
  const told: { agentId: string; text: string }[] = [];
  const others: string[] = [];
  let lifetime: "1d" | "7d" | "30d" | "archive" = "30d";
  let alerts!: Alerts;
  const requests = new SecretRequests({
    directory: data, store: secrets, guard: null, lifetime: async () => lifetime,
    tell: (agentId, text) => told.push({ agentId, text }),
    changed: () => { published = Promise.all([published, publish()]); },
    host: () => "dev-box", home: dir,
  });
  let published: Promise<unknown> = Promise.resolve();
  trackPersistence(data, { flush: async () => { await published; } }); // before the alerts' own: it queues their last save
  const publish = async () => alerts.set({ source: SECRET_SOURCE, ttlMs: ALERT_TTL.max, items: await requests.rows() });
  const callPlugin = (async (plugin: string, method: string) => { others.push(`${plugin}:${method}`); return { status: "ok", value: {} }; }) as CallPluginFn;
  alerts = testStore(Alerts, data, workspaces, withSecretWrites(callPlugin, requests), () => clock);
  const main = { workspaceId: WS, agentId: "agent-main", askedBy: "main" as const, agentTitle: "Build agent" };
  const helper = { workspaceId: WS, agentId: "agent-helper", askedBy: "contributor" as const, agentTitle: "Docs helper" };
  const rows = async () => (await alerts.list()).workspaces.flatMap(w => w.alerts).filter(a => a.source === SECRET_SOURCE);
  const settle = () => publish();
  return { dir, data, root, workspaces, secrets, requests, alerts, told, others, main, helper, rows, settle, setLifetime: (l: typeof lifetime) => { lifetime = l; } };
}

test("request_secrets' contract: env-style names, at most 8, each once, and a why", () => {
  const ok = (secrets: unknown, why = "Run the payment tests") => requestSecretsInput.safeParse({ agentId: "a", why, secrets }).success;
  assert.equal(ok([{ name: "STRIPE_SECRET_KEY" }, { name: "GCP_SA", kind: "json", label: "Service account JSON" }]), true);
  assert.equal(ok([{ name: "has space" }]), false);
  assert.equal(ok([{ name: "A" }, { name: "A" }]), false, "each name once");
  assert.equal(ok(Array.from({ length: 9 }, (_, i) => ({ name: `K${i}` }))), false);
  assert.equal(ok([{ name: "K" }], ""), false, "a why is required");
  assert.equal(ok([{ name: "K", value: "sk_test_example123" }]), false, "a value is never part of the ask");
});

test("each secret is one Needs-you row with a masked field and Write, on every surface's model", async t => {
  const s = await setup(t);
  const out = await s.requests.ask(s.main, { why: "Run the payment tests against test mode", secrets: [{ name: "STRIPE_SECRET_KEY", label: "Secret key" }, { name: "SONIOX_API_KEY" }] });
  assert.deepEqual(out.asked, ["STRIPE_SECRET_KEY", "SONIOX_API_KEY"]);
  assert.match(out.text, /never ask for the value in chat/);
  await s.settle();
  const rows = await s.rows();
  assert.equal(rows.length, 2);
  const row = rows.find(r => r.title.startsWith("STRIPE_SECRET_KEY"))!;
  assert.equal(row.action?.plugin, SECRET_SOURCE);
  assert.equal(row.action?.field?.secret, true);
  assert.equal(row.action?.field?.submitLabel, "Write");
  // Every row names who asked, the file it will be (the store's folder, a new folder, the secret's name) and the host.
  assert.equal(row.detail, "Run the payment tests against test mode. Asked by the main agent. Saved to ~/paseo/secrets/…/STRIPE_SECRET_KEY on dev-box. The agent never sees the value.");
  // A phone draws a field row with its button under the title, never inline where the field squeezes the title out.
  const needsYouSource = readFileSync(new URL("../client/needs-you.tsx", import.meta.url), "utf8");
  assert.match(readFileSync(new URL("../client/alert-press.tsx", import.meta.url), "utf8"), /<View style=\{\{ flexShrink: 0 \}\}>\{button\(press, busy, shape\)\}<\/View>/);
  // The row's line shows whole (who asked, where it goes), a long one on a press of its words (nothing-opens-itself-in-needs-you).
  assert.match(readFileSync(new URL("../client/alert-rows.tsx", import.meta.url), "utf8"), /const whole = secret \|\|[^]*numberOfLines=\{read \? undefined : most\}/);
  assert.match(needsYouSource, /item\.kind === "alert" && item\.field\?\.secret \? undefined : 3/);
  assert.match(needsYouSource, /const inline = compact[^\n]*!\(item\.kind === "alert" && \(item\.failed \|\| item\.field\)\)/);
  // The workspace's Needs you (Home, panel, pill and phone all read it) has the row with its field.
  const items = needsYou(s.workspaces.workspaces[0]!, clock).filter(i => i.kind === "alert");
  assert.equal(items.length, 2);
  assert.ok(items.every(i => i.kind === "alert" && i.field?.secret));
  // Asking again while open is the same row; a contributor's ask names who asked.
  assert.deepEqual((await s.requests.ask(s.main, { why: "again", secrets: [{ name: "STRIPE_SECRET_KEY" }] })).open, ["STRIPE_SECRET_KEY"]);
  await s.requests.ask(s.helper, { why: "Build the docs preview", secrets: [{ name: "DOCS_TOKEN" }] });
  await s.settle();
  assert.match((await s.rows()).find(r => r.title === "DOCS_TOKEN")!.detail!, /^Build the docs preview\. Asked by Docs helper\. Saved to ~\/paseo\/secrets\/…\/DOCS_TOKEN on dev-box\./);
});

test("a-secret-value-goes-only-to-its-file: Write puts the canary in its 0600 file and nowhere else", async t => {
  const s = await setup(t);
  await s.requests.ask(s.main, { why: "Transcribe with Soniox", secrets: [{ name: "SONIOX_API_KEY" }] });
  await s.settle();
  const row = (await s.rows())[0]!;
  const { value: reply, logs } = await captureLogs(async () => {
    // A double press: the second finds the row written.
    const first = await s.alerts.act(SECRET_SOURCE, row.key, CANARY);
    const second = await s.alerts.act(SECRET_SOURCE, row.key, CANARY).catch(e => ({ ok: false, text: String(e) }));
    return { first, second };
  });
  assert.equal(reply.first.ok, true, reply.first.text);
  assert.match(reply.first.text, /Wrote SONIOX_API_KEY to .*SONIOX_API_KEY\. The agent has the path\./);
  const written = (await s.requests.list()).find(r => r.name === "SONIOX_API_KEY")!;
  assert.equal(written.state, "written");
  assert.equal(await readFile(written.path!, "utf8"), CANARY, "the file holds the value exactly");
  assert.equal((await stat(written.path!)).mode & 0o777, 0o600);
  // The agent got the path and how to use it, never the value.
  assert.equal(s.told.length, 1);
  assert.equal(s.told[0]!.agentId, "agent-main");
  assert.ok(s.told[0]!.text.includes(written.path!));
  assert.match(s.told[0]!.text, /\$\(cat /);
  assert.match(s.told[0]!.text, /deleted in 30 days or when this workspace is archived/);
  // Nowhere else: every reply, every log line, every Follow-up file, the alerts' state and the store's index.
  const everywhere = [JSON.stringify(reply), logs, JSON.stringify(s.told), JSON.stringify(s.workspaces.workspaces), JSON.stringify(await s.alerts.list()),
    await filesUnder(s.dir, p => p === written.path)].join("\n");
  assert.ok(!everywhere.includes(CANARY), "the canary is only in its file");
  assert.deepEqual(await s.rows(), [], "the row leaves Needs you");
  assert.deepEqual(s.others, [], "no other plugin was called");
});

test("a value that fails its check, a failed write and a Remove keep the canary out and write nothing", async t => {
  const s = await setup(t);
  await s.requests.ask(s.main, { why: "Sign the release", secrets: [{ name: "SIGNING_KEY", kind: "pem" }, { name: "SA_JSON", kind: "json" }, { name: "DEPLOY_TOKEN" }] });
  await s.settle();
  const rows = await s.rows();
  const key = (name: string) => rows.find(r => r.title.startsWith(name))!.key;
  const { value, logs } = await captureLogs(async () => [
    await s.alerts.act(SECRET_SOURCE, key("SIGNING_KEY"), CANARY),
    await s.alerts.act(SECRET_SOURCE, key("SA_JSON"), `{"key": "${CANARY}"`),
  ]);
  assert.ok(value.every(r => !r.ok));
  assert.match(value[0]!.text, /SIGNING_KEY/);
  assert.match(value[1]!.text, /SA_JSON/);
  // A folder that stopped being writable: the write fails with the name, the row stays.
  await mkdir(s.root, { recursive: true, mode: 0o700 });
  await chmod(s.root, 0o500);
  const failed = await captureLogs(() => s.alerts.act(SECRET_SOURCE, key("DEPLOY_TOKEN"), CANARY));
  await chmod(s.root, 0o700);
  assert.equal(failed.value.ok, false);
  assert.match(failed.value.text, /Couldn't write DEPLOY_TOKEN/);
  // Remove declines quietly: nothing is sent to the agent (invariant 59), and asking again says it was removed.
  const id = secretRequestIdOf(`${SECRET_SOURCE}/${key("DEPLOY_TOKEN")}`)!;
  assert.equal(await s.requests.decline(id), "Nothing was written.");
  const again = await s.requests.ask(s.main, { why: "Deploy", secrets: [{ name: "DEPLOY_TOKEN" }] });
  assert.deepEqual(again.declined, ["DEPLOY_TOKEN"]);
  assert.match(again.text, /removed the request for DEPLOY_TOKEN/);
  assert.deepEqual(s.told, [], "no message: nothing was written");
  const everywhere = [JSON.stringify(value), logs, JSON.stringify(failed), JSON.stringify(s.workspaces.workspaces), JSON.stringify(await s.alerts.list()), await filesUnder(s.dir)].join("\n");
  assert.ok(!everywhere.includes(CANARY), "the canary is nowhere: not in a reply, a log, a row or a file");
  assert.equal((await s.secrets.list()).length, 0, "nothing was written");
});

test("a PEM pasted into the one-line field gets its line breaks back", () => {
  const pem = "-----BEGIN PRIVATE KEY-----\nMIIEexampleexampleexampleexample\nAAAAexampleexampleexampleexample\n-----END PRIVATE KEY-----\n";
  const flat = pem.replace(/\n/g, "");
  const restored = restorePem(flat);
  assert.match(restored, /^-----BEGIN PRIVATE KEY-----\n/);
  assert.match(restored, /\n-----END PRIVATE KEY-----\n$/);
  assert.equal(restored.replace(/\n/g, ""), flat);
  assert.equal(restorePem(pem), pem, "a PEM with its breaks is kept as it came");
  assert.equal(restorePem("sk_test_example123"), "sk_test_example123");
});

test("archiving a workspace closes its open requests and deletes its secrets; the lifetime is the setting's", async t => {
  const s = await setup(t);
  s.setLifetime("1d");
  await s.requests.ask(s.main, { why: "Tests", secrets: [{ name: "WRITTEN_KEY" }, { name: "OPEN_KEY" }] });
  await s.settle();
  const row = (await s.rows()).find(r => r.title === "WRITTEN_KEY")!;
  assert.equal((await s.alerts.act(SECRET_SOURCE, row.key, "sk_test_example123")).ok, true);
  const ref = (await s.secrets.list())[0]!;
  assert.ok(ref.expiresAt - ref.createdAt === 24 * 60 * 60_000, "1 day from the setting");
  assert.match(s.told[0]!.text, /deleted in 1 day/);
  const out = await s.requests.sweep(id => id !== WS);
  assert.equal(out.closed, 1);
  assert.equal(out.removed, 1);
  assert.equal((await s.secrets.list()).length, 0);
  await assert.rejects(stat(ref.path), "the file is gone");
  assert.equal((await s.requests.list()).find(r => r.name === "OPEN_KEY")!.reason, "workspace archived");
});

test("agents can't fill a secret row: alert_action refuses a value for follow-up/secret rows", () => {
  const tool = RPC_TOOLS.find(t => t.name === "alert_action")!;
  assert.match(tool.guard!({ id: "follow-up/secret:abc123def456", value: "sk_test_example123" }, "agent-main")!, /developer's to fill/);
  assert.equal(tool.guard!({ id: "acme-sync/mail", value: "123456" }, "agent-main"), null, "another plugin's field stays an agent action");
});

test("the lifetime setting defaults to 30 days and lives in the synced questions document", () => {
  assert.equal(questionPreferences.schema.parse({}).secret_lifetime, "30d");
  assert.equal(writtenText("K", "/home/user/.paseo/secrets/abc/K", "archive").includes("deleted when this workspace is archived"), true);
});

test("agents-use-secrets-by-path: the guard serves the hook and the rules only while it holds the root's lease", async t => {
  const dir = await tempDir(t, "secret-guard-wiring-");
  const root = join(dir, "secrets");
  const other = new SecretGuard({ pluginId: "attach-secrets", store: createSecretStore({ root }), paseoHome: join(dir, "paseo") });
  const ours = new SecretGuard({ pluginId: "follow-up", store: createSecretStore({ root }), paseoHome: join(dir, "paseo") });
  await other.start();
  await ours.start();
  assert.equal(ours.rules(), null, "Attach Secrets holds the lease: Follow-up appends no second copy of the rules");
  await other.stop();
  await ours.tick();
  assert.match(ours.rules()!, /never open the file with a read tool/, "Follow-up takes over the rules");
  await ours.stop();
});
