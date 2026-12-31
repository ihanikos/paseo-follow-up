// The installer's connection can drop after Paseo did what it was asked: applying an update reloads plugins. The reply is
// then lost, not negative. It was logged as a failed update while the new version ran, unwatched, so a broken one was
// never rolled back. The plugin list decides (server/update-watchdog.mjs). Invented versions only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileTempDir } from "./support/store-temp-dir";
import { run } from "../server/update-watchdog.mjs";
import { reasonForReport } from "../server/report-reason";
import { versionsSection, type FollowUpReportDeps } from "../server/report-issue-adapter";

const FROM = "3.1.0-beta.1", TO = "3.1.0-beta.2";
const INTEGRITY = "sha512-kM/c8bZm2HxcQQMwaiSMYCyjq+HTquHiLEbam/EyTedfZ9H+os1VcSNtQecqKxvKA/LyO+rOzm8ShRSOSy/QVQ==";
type Opts = {
  /** Which applies lose their reply, by version. */ lose?: string[];
  /** The apply doesn't land, or lands this long after the reply was lost. */ never?: boolean; late?: number;
  /** The new version fails to load. */ broken?: boolean;
  /** Paseo never answers again once the apply was sent. */ silent?: boolean;
  /** An answer that isn't a dropped connection. */ refuse?: string;
  registry?: boolean; loseRemove?: boolean; loseSource?: boolean;
};

async function install(o: Opts) {
  const directory = fileTempDir("dropped-reply-");
  let now = 1_000, version: string | null = FROM, from = "npm", due: { at: number; to: string } | null = null, sent = false;
  const calls: string[] = [];
  const settle = () => { if (due && now >= due.at) { version = due.to; due = null; } };
  const client = {
    previewPluginUpdates: async ({ target }: { target: { version: string } }) => {
      settle();
      if (o.silent && sent) throw new Error("connect ECONNREFUSED");
      if (target.version === version) return [{ id: "follow-up", outcome: "current" }];
      return [{ id: "follow-up", outcome: "update", proposal: { id: "follow-up", target: { kind: "npm", version: target.version, integrity: INTEGRITY, resolved: `https://r/${target.version}.tgz` } } }];
    },
    applyPluginUpdates: async ([p]: { target: { version: string } }[]) => {
      const to = p!.target.version; calls.push(`apply ${to}`); sent = true;
      if (o.refuse) throw new Error(o.refuse);
      if (!o.never) due = { at: now + (o.late ?? 0), to };
      settle();
      if (o.lose?.includes(to)) throw new Error("Connection closed");
      return [{ id: "follow-up", outcome: "updated" }];
    },
    removePlugin: async () => { calls.push("remove"); if (!version) throw new Error("Unknown plugin: follow-up"); version = null; if (o.loseRemove) { o.loseRemove = false; throw new Error("Connection closed"); } },
    installPluginSource: async ({ source }: { source: string }) => {
      calls.push(`install ${source}`);
      if (version) throw new Error('Plugin ID "follow-up" is already configured; choose another ID with --id');
      from = source.startsWith("npm:") ? "npm" : "registry"; version = from === "npm" ? source.split("@").pop()! : FROM;
      if (o.loseSource) { o.loseSource = false; throw new Error("Connection closed"); }
      return {};
    },
    listPlugins: async () => {
      settle();
      if (o.silent && sent) throw new Error("connect ECONNREFUSED");
      const bad = o.broken && version === TO;
      return version ? [{ id: "follow-up", status: bad ? "failed" : "running", error: bad ? "SyntaxError" : undefined, installation: { identity: { kind: "npm" }, currentRevision: version } }] : [];
    },
    close: async () => undefined,
  };
  const job = { directory, pluginId: "follow-up", from: FROM, to: TO, integrity: INTEGRITY, tarball: `https://r/${TO}.tgz`, clientEntry: "", daemon: {},
    ...(o.registry ? { registry: { url: "https://plugins.example.test", id: "acme/follow-up" }, packageName: "paseo-follow-up", settingsRoot: join(directory, "plugin-settings") } : {}) };
  const result = await run(job, { connect: async () => client, now: () => now, integrityOf: async () => INTEGRITY,
    sleep: async ms => { now += ms; settle(); if (version === TO && !o.broken) await writeFile(join(directory, "heartbeat.json"), JSON.stringify({ version: TO, at: now, error: null })); } });
  const log = (await readFile(join(directory, "updates.jsonl"), "utf8")).trim().split("\n").map(l => JSON.parse(l) as { event: string; reason?: string });
  return { result, events: log.map(e => e.event), reason: log.at(-1)!.reason, calls, version, from };
}

test("a-dropped-reply-is-not-an-answer: an update that landed is watched and counts as updated", async () => {
  const r = await install({ lose: [TO] });
  assert.deepEqual([r.result, r.events, r.version], ["updated", ["installing", "applied", "updated"], TO]);
  assert.deepEqual(r.calls, [`apply ${TO}`], "applied once");
});

test("a-dropped-reply-is-not-an-answer: a broken version whose reply was lost is rolled back", async () => {
  const r = await install({ lose: [TO], broken: true });
  assert.deepEqual([r.result, r.events, r.version], ["rolled-back", ["installing", "applied", "rolling-back", "rolled-back"], FROM]);
});

test("a-dropped-reply-is-not-an-answer: an update that lands a while later gets its full time to report in", async () => {
  const r = await install({ lose: [TO], late: 110_000 });
  assert.deepEqual([r.result, r.version], ["updated", TO]);
});

test("a-dropped-reply-is-not-an-answer: an update that never lands is failed, with the reason", async () => {
  const r = await install({ lose: [TO], never: true });
  assert.deepEqual([r.result, r.events, r.version, r.reason], ["failed", ["installing", "failed"], FROM, "Connection closed"]);
});

test("a-dropped-reply-is-not-an-answer: a Paseo that stops answering is never called failed with nothing checked", async () => {
  const r = await install({ lose: [TO], silent: true });
  // Watched to the end of the wait first (a-restart-is-not-a-bad-version): going back needs Paseo.
  assert.deepEqual(r.events, ["installing", "applied", "failed"]);
  assert.match(r.reason!, /stopped answering before the watch ended/);
});

test("a-dropped-reply-is-not-an-answer: a rollback whose reply was lost reads as rolled back", async () => {
  const r = await install({ lose: [FROM], broken: true });
  assert.deepEqual([r.result, r.events.at(-1), r.version], ["rolled-back", "rolled-back", FROM]);
});

test("a-dropped-reply-is-not-an-answer: a refusal is an answer, at once", async () => {
  const r = await install({ refuse: "npm error code E404" });
  assert.deepEqual([r.result, r.events, r.reason], ["failed", ["installing", "failed"], "npm error code E404"]);
});

for (const lost of ["loseRemove", "loseSource"] as const) test(`a-dropped-reply-is-not-an-answer: the switch from Paseo's plugin list (${lost})`, async () => {
  const r = await install({ registry: true, [lost]: true });
  assert.deepEqual([r.result, r.version, r.from], ["updated", TO, "npm"]);
  assert.deepEqual(r.calls, ["remove", `install npm:paseo-follow-up@${TO}`], "neither step runs twice");
});

test("a report's Last update says why, and never a path, a host or a token", () => {
  assert.equal(reasonForReport("Connection closed"), "Connection closed");
  assert.equal(reasonForReport("It didn't start within two minutes."), "It didn't start within two minutes.");
  assert.equal(reasonForReport(`Paseo still runs ${FROM}.`), `Paseo still runs ${FROM}.`);
  assert.equal(reasonForReport("npm error code E404"), "npm error code E404");
  assert.equal(reasonForReport(null), null);
  const cut: [string, string][] = [
    ["EACCES: permission denied, open '/Users/dana/Acme Files/follow-up/x.json'", "EACCES: permission denied, open …"],
    ["ENOENT: no such file, open 'C:\\Users\\dana\\Acme Files\\x.json'", "ENOENT: no such file, open …"],
    ["npm error 404 Not Found - GET https://npm.acme.example/paseo-follow-up", "npm error 404 Not Found - GET …"],
    ["getaddrinfo ENOTFOUND npm.acme.example", "getaddrinfo ENOTFOUND …"],
    ["getaddrinfo EAI_AGAIN dev-box", "getaddrinfo EAI_AGAIN …"],
    ["connect ECONNREFUSED dev-box:6767", "connect ECONNREFUSED …"],
    ["connect ECONNREFUSED 203.0.113.7", "connect ECONNREFUSED …"],
    ["connect ECONNREFUSED ::1:6767", "connect ECONNREFUSED …"],
    ["refused for alice@example.com", "refused for …"],
    ["401 with bearer abc123", "401 with bearer …"],
    ["login failed, token: abc123", "login failed, token: …"],
    ["login failed, password=abc123", "login failed, …"],
    ["got npm_a1B2c3D4e5F6g7H8i9J0k1L2m3N4", "got …"],
    ["/opt/acme/bin/paseo exited", ""],
  ];
  for (const [given, want] of cut) assert.equal(reasonForReport(given), want || null, given);
  assert.ok(reasonForReport("word ".repeat(200))!.length <= 161);
});

test("a report's Last update line carries that reason", async () => {
  const row = async (reason: string | null) => {
    const updates = async () => ({ version: TO, channel: "beta", installKind: "npm", mode: "auto", history: [{ at: 1, from: FROM, to: TO, result: "failed", reason }] });
    const s = await versionsSection({ updates, serverInfo: async () => ({ version: "0.22.4" }) } as unknown as FollowUpReportDeps);
    return Object.fromEntries(s.rows)["Last update"];
  };
  assert.equal(await row("connect ECONNREFUSED dev-box:6767"), `${FROM} \u2192 ${TO}, failed: connect ECONNREFUSED \u2026`);
  assert.equal(await row(null), `${FROM} \u2192 ${TO}, failed`);
});
