// A picture scene leaves what Follow-up stores as it found it, also when it fails (scripts/keep-settings.mjs): scenes
// named together share one daemon, so what one leaves changed is what the next one draws.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileTempDir } from "./support/store-temp-dir";
import { keepSettings } from "../scripts/keep-settings.mjs";

const DATA = "plugin-data/follow-up", DISPLAY = "plugin-settings/follow-up";
/** A daemon's home, with a worker that holds its settings in memory and writes them when it stops. */
function host(name: string, display = true) {
  const home = join(fileTempDir("keep-settings-"), name);
  const write = (path: string, text: string) => { mkdirSync(join(home, path, ".."), { recursive: true }); writeFileSync(join(home, path), text); };
  // Two that were missed once: a part's own choice while Keep tasks moving is off, and a repository's saved team.
  write(`${DATA}/agents.json`, `{"enable_keep_tasks":false,"enable_task_nudges":true}`);
  write(`${DATA}/pr-stats/settings.json`, `{"repos":{"example/app":{"team":"everyone"}}}`);
  if (display) write(`${DISPLAY}/display.json`, `{"revision":4,"values":{"sidebar_rows":"one"}}`);
  const read = () => Object.fromEntries([DATA, DISPLAY].flatMap(d => (readdirSync(join(home, d), { recursive: true }) as string[]).filter(f => /\./.test(f)).map(f => [`${d}/${f}`, readFileSync(join(home, d, f), "utf8")])).sort());
  let on = true, memory = "", starting = 0;
  const cli = async (_: string, verb: string) => {
    if (verb === "disable") { on = false; if (memory) write(`${DATA}/agents.json`, memory); memory = ""; }
    else { on = true; starting = 2; }
  };
  const call = async () => { if (!on || starting-- > 0) throw new Error("the worker is starting"); return {}; };
  const change = async () => {
    memory = `{"enable_keep_tasks":true,"enable_task_nudges":false}`;
    write(`${DATA}/pr-stats/settings.json`, `{"repos":{"example/app":{"team":"dana-dev"}}}`);
    write(`${DATA}/updates-demo.json`, "{}"); write(`${DISPLAY}/display.json`, `{"revision":5,"values":{"sidebar_rows":"four"}}`);
    return "drawn";
  };
  return { home, cli, call, change, read, on: () => on };
}

test("a scene leaves every stored file as it was, and the worker running", async () => {
  const h = host("ok"), before = h.read();
  assert.equal(await keepSettings(h, h.change), "drawn");
  assert.deepEqual(h.read(), before);
  assert.ok(h.on()); await h.call();
  assert.deepEqual(readdirSync(h.home).sort(), ["plugin-data", "plugin-settings"], "the copy is gone");
});

test("so does one that fails, and its own error is the one shown", async () => {
  const h = host("fails"), before = h.read();
  await assert.rejects(keepSettings(h, async () => { await h.change(); throw new Error("the page never drew"); }), /the page never drew/);
  assert.deepEqual(h.read(), before);
});

test("settings Paseo had not stored yet are gone again", async () => {
  const h = host("fresh", false);
  await keepSettings(h, h.change);
  assert.ok(!existsSync(join(h.home, DISPLAY)));
});

test("every Settings scene that writes a setting keeps the settings", () => {
  const files = readdirSync("scripts/shots").filter(f => /^settings-.*\.mjs$/.test(f));
  const loose = files.filter(f => { const text = readFileSync(`scripts/shots/${f}`, "utf8"); return /call\("follow\.(set|save)-|"set_\w+"|settings\.display\.write/.test(text) && !text.includes("keepSettings("); });
  assert.deepEqual(loose, []);
});
