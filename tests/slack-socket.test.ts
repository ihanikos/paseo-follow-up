// The Slack channel's Socket Mode transport (docs/channels.md#slack), against a local fake (tests/support/fake-slack.ts).
// Every id, name and token here is invented; nothing calls the real Slack.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { appKey, envelopeKey, MAX_TRIES, SlackSocket, type Envelope } from "../server/slack-socket";
import { slackApi } from "../server/slack-api";
import { dmEvent, FAKE_APP, fakeSlack, type FakeSlack } from "./support/fake-slack";
import { tempDir } from "./support/store-temp-dir";
import { until } from "./support/until";

function socket(fake: FakeSlack, dir: string, over: Partial<ConstructorParameters<typeof SlackSocket>[0]> = {}) {
  const got: Envelope[] = [];
  const logs: string[] = [];
  const hellos: (string | null)[] = [];
  let token: string | null = fake.appToken;
  const s = new SlackSocket({
    token: async () => token, journalFile: join(dir, "inbox.json"), backoff: { min: 20, max: 200 }, helloMs: 2_000,
    api: t => slackApi({ token: t, base: fake.base, timeoutMs: 2_000 }),
    onEnvelope: async e => { got.push(e); }, onHello: app => hellos.push(app), log: line => logs.push(line), random: () => 1, ...over,
  });
  return { s, got, logs, hellos, setToken: (t: string | null) => { token = t; s.wake(); } };
}

test("slack socket: connects with the app token, says connected on hello, journals then acks each event", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const dir = await tempDir(t, "slack-sock-");
  const { s, got, hellos } = socket(fake, dir);
  s.start(); t.after(() => s.stop());
  await until(() => s.status().state === "connected", "connected");
  assert.deepEqual(hellos, [FAKE_APP], "the hello's app id reaches the channel (the DM link needs it)");
  assert.equal(fake.calls.filter(c => c.method === "apps.connections.open")[0].token, fake.appToken, "the socket opens with the app-level token");
  const a = fake.push("events_api", dmEvent("first"));
  const b = fake.push("events_api", dmEvent("second"));
  await until(() => got.length === 2, "both events");
  assert.deepEqual(got.map(e => e.payload?.event?.text), ["first", "second"]);
  await until(() => fake.acks().includes(a) && fake.acks().includes(b), "both acked");
  const saved = JSON.parse(await readFile(join(dir, "inbox.json"), "utf8"));
  assert.equal(saved.app, appKey(fake.appToken));
  assert.ok(!JSON.stringify(saved).includes(fake.appToken) && !JSON.stringify(saved).includes(fake.botToken), "the journal never holds a token");
});

test("slack socket: a retry of the same event (new envelope, same event_id) is handled once", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const dir = await tempDir(t, "slack-sock-");
  const { s, got } = socket(fake, dir);
  s.start(); t.after(() => s.stop());
  await until(() => s.status().state === "connected");
  const event = dmEvent("once", { event_id: "Ev0ONCE0001" });
  const first = fake.push("events_api", event);
  const again = fake.push("events_api", event, { retry_attempt: 1 });
  await until(() => fake.acks().includes(first) && fake.acks().includes(again), "both acked (Slack stops retrying)");
  await until(() => got.length >= 1);
  assert.equal(got.length, 1, "one handling");
  assert.equal(envelopeKey({ type: "events_api", payload: event }), "ev:Ev0ONCE0001");
});

test("slack socket: a handler that throws is retried, then set aside after MAX_TRIES without blocking the next", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const dir = await tempDir(t, "slack-sock-");
  let tries = 0;
  const handled: string[] = [];
  const { s, logs } = socket(fake, dir, { onEnvelope: async e => { if (e.payload?.event?.text === "bad") { tries++; throw new Error(`broke with ${fake.botToken}`); } handled.push(e.payload?.event?.text); } });
  s.start(); t.after(() => s.stop());
  await until(() => s.status().state === "connected");
  fake.push("events_api", dmEvent("bad"));
  fake.push("events_api", dmEvent("good"));
  await until(() => handled.includes("good"), "the next event", 15_000);
  assert.equal(tries, MAX_TRIES);
  assert.deepEqual(await s.backlog(), { pending: 0, failed: 1 });
  assert.ok(logs.every(l => !l.includes(fake.appToken)), "logs never carry the app token");
});

test("slack socket: Slack's disconnect reconnects at once; a closed socket backs off and comes back", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const dir = await tempDir(t, "slack-sock-");
  const { s } = socket(fake, dir);
  s.start(); t.after(() => s.stop());
  await until(() => s.status().state === "connected");
  fake.disconnect();
  await until(() => fake.sockets.length === 2 && s.status().state === "connected", "a fresh socket after refresh");
  assert.equal(s.status().failures, 0, "a refresh isn't a failure");
  fake.sockets.at(-1)!.close(1011);
  await until(() => fake.sockets.length === 3 && s.status().state === "connected", "back after a drop");
});

test("slack socket: a refused token is unauthorized and nothing runs until the token changes", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const dir = await tempDir(t, "slack-sock-");
  const { s, setToken, logs } = socket(fake, dir);
  setToken(`xapp-1-A0WRONG001-0000000000-${"0".repeat(40)}`);
  s.start(); t.after(() => s.stop());
  await until(() => s.status().state === "unauthorized", "unauthorized");
  const opens = fake.calls.filter(c => c.method === "apps.connections.open").length;
  await new Promise(r => setImmediate(r));
  assert.equal(fake.calls.filter(c => c.method === "apps.connections.open").length, opens, "no hammering");
  assert.match(s.status().lastError ?? "", /invalid_auth/);
  assert.ok(logs.every(l => !l.includes("xapp-1-A0WRONG001")), "the token never reaches a log line");
  setToken(fake.appToken);
  await until(() => s.status().state === "connected", "connected after the token changed");
});

test("slack socket: a wake that lands while the token is being read is never lost", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const dir = await tempDir(t, "slack-sock-");
  let token = `xapp-1-A0WRONG001-0000000000-${"0".repeat(40)}`, reads = 0, release: (() => void) | null = null;
  const { s } = socket(fake, dir, { token: async () => {
    const read = token; // what was on disk when the read began
    if (++reads === 2) await new Promise<void>(resolve => { release = resolve; });
    return read;
  } });
  s.start(); t.after(() => { release?.(); return s.stop(); });
  // The second read is the loop's own, right after the refusal: hold it, and change the token meanwhile.
  await until(() => release !== null, "the read held");
  token = fake.appToken; s.wake(); release!();
  await until(() => s.status().state === "connected", "connected with the new token");
});

test("slack socket: a failed open backs off with the error in plain words; no token means off and no request", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const dir = await tempDir(t, "slack-sock-");
  const { s, setToken } = socket(fake, dir);
  setToken(null);
  s.start(); t.after(() => s.stop());
  await until(() => s.status().state === "off", "off");
  assert.equal(fake.calls.length, 0, "off makes no request");
  fake.fail("apps.connections.open", { status: 503, error: "service_unavailable" });
  setToken(fake.appToken);
  await until(() => s.status().failures === 1, "one failure");
  assert.equal(s.status().state === "backoff" || s.status().state === "connected", true);
  await until(() => s.status().state === "connected", "connected after the backoff");
});

test("slack socket: a socket that never says hello counts as a failure", async t => {
  const fake = await fakeSlack(); t.after(() => fake.close());
  const dir = await tempDir(t, "slack-sock-");
  fake.holdHello(true);
  const { s } = socket(fake, dir, { helloMs: 50 });
  s.start(); t.after(() => s.stop());
  await until(() => s.status().failures >= 1, "a failure");
  assert.equal(s.status().state, "backoff");
  fake.holdHello(false);
  await until(() => s.status().state === "connected", "connected once hello comes");
});

test("slack socket: a backoff carries its reason as a short code, so Settings can say it in plain words", async t => {
  const { slackBackoffReason } = await import("../shared/slack");
  const cases: [{ error?: string; status?: number; retryAfter?: number }, string, string | null][] = [
    [{ status: 429, error: "ratelimited", retryAfter: 30 }, "ratelimited", "ratelimited"],
    [{ status: 500, error: "internal_error", retryAfter: 30 }, "server_error", "unavailable"],
    [{ status: 400, error: "acme_unheard_of", retryAfter: 30 }, "acme_unheard_of", null],
  ];
  for (const [how, reason, known] of cases) {
    const fake = await fakeSlack(); t.after(() => fake.close());
    const dir = await tempDir(t, "slack-sock-");
    fake.fail("apps.connections.open", how);
    const { s } = socket(fake, dir);
    s.start(); t.after(() => s.stop());
    await until(() => s.status().state === "backoff" && s.status().failures === 1, `backoff on ${how.error}`);
    assert.equal(s.status().reason, reason);
    assert.equal(slackBackoffReason(s.status().reason), known, "a known code maps to a sentence; an unknown one shows Slack's words");
    assert.ok((s.status().retryInMs ?? 0) >= 30_000, "Slack's Retry-After is the wait the sentence names");
    if (!known) assert.match(s.status().lastError ?? "", /acme_unheard_of/, "the raw words stay for the fallback");
    await s.stop();
  }
  for (const code of ["network", "closed", "no_hello", "service_unavailable", "fatal_error", "request_timeout"]) assert.ok(slackBackoffReason(code), code);
});
