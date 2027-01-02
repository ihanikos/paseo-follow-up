import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { tempDir } from "./support/store-temp-dir";

/**
 * tests-have-their-own-home. 2026-12-24: a test imported server/daemon.ts before it set PASEO_HOME, so the worker it
 * started ran on the developer's ~/.paseo and replaced the live worker's tools-instance.json. tests/hermetic-env.mjs now
 * gives every test file a home of its own. A stand-in plays the developer's home here, never the real one.
 */
test("a worker started by a test that imports the server first writes nothing in the developer's home", { timeout: 90_000 }, async t => {
  const developer = await tempDir(t, "fu-developer-");
  const live = join(developer, ".paseo", "plugin-data", "follow-up", "tools-instance.json");
  mkdirSync(join(live, ".."), { recursive: true }); writeFileSync(live, '{"instance":"live"}');
  const files = () => readdirSync(developer, { recursive: true }).map(String).sort();
  const before = files();
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: developer, PASEO_HOME: join(developer, ".paseo"), CLAUDE_CONFIG_DIR: join(developer, ".claude"), CODEX_HOME: join(developer, ".codex"), XDG_CONFIG_HOME: join(developer, ".config"),
    // Which account and model a job runs on: a test that asks must not get the developer's answer.
    ANTHROPIC_API_KEY: "invented", ANTHROPIC_BASE_URL: "http://models.example.com", ANTHROPIC_MODEL: "acme-1", CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CODE_OAUTH_TOKEN: "invented", OPENAI_BASE_URL: "http://models.example.com", OPENAI_API_KEY: "invented", CODEX_API_KEY: "invented" };
  delete env.NODE_TEST_CONTEXT; // or node takes this run for a part of its own
  const run = spawnSync(process.execPath, ["--import", "tsx", "--test", "--import", "./tests/hermetic-env.mjs", "tests/fixtures/worker-imported-first.ts"], { env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const wrote = /WROTE (\{.*\})/.exec(run.stdout + run.stderr);
  assert.ok(wrote, "the worker ran and says where it wrote");
  const { home, paseoHome, account } = JSON.parse(wrote[1]!) as { home: string; paseoHome: string; account: string[] };
  assert.deepEqual(account.filter(k => k in env && /^(ANTHROPIC_|OPENAI_|CODEX_API_KEY|CLAUDE_CODE_(USE_|OAUTH_TOKEN))/.test(k)), [], "no account or model of the developer's");
  assert.deepEqual(files(), before, "no file added or removed");
  assert.equal(readFileSync(live, "utf8"), '{"instance":"live"}', "the live worker's id stays");
  assert.ok(!home.startsWith(developer) && paseoHome === join(home, ".paseo"), `${home}, ${paseoHome}`);
  assert.equal(existsSync(home), false, "the file's home goes when it ends");
});

test("a test file's home and Paseo home are its own", () => {
  assert.match(homedir(), /fu-home-/);
  assert.equal(process.env.PASEO_HOME, join(homedir(), ".paseo"));
});

test("with the preload, a test file and its children get a home and config dirs of their own, whatever they inherit", async t => {
  const developer = await tempDir(t, "fu-developer-");
  const inherited = { HOME: developer, USERPROFILE: developer, PASEO_HOME: join(developer, ".paseo"), CLAUDE_CONFIG_DIR: join(developer, ".claude"), CLAUDE_SECURESTORAGE_CONFIG_DIR: join(developer, ".claude"), CODEX_HOME: join(developer, ".codex"), GH_CONFIG_DIR: join(developer, "gh"),
    XDG_CONFIG_HOME: join(developer, ".config"), XDG_DATA_HOME: join(developer, ".local/share"), XDG_STATE_HOME: join(developer, ".local/state"), XDG_CACHE_HOME: join(developer, "cache") };
  // Each process says what it sees and writes where a CLI's settings would go; the second is a plain child of the first.
  const says = `const { mkdirSync, writeFileSync } = require("node:fs"), { join } = require("node:path"), home = require("node:os").homedir();
    const claude = process.env.CLAUDE_CONFIG_DIR ?? join(home, ".claude"); mkdirSync(claude, { recursive: true }); writeFileSync(join(claude, "settings.json"), "{}");
    console.log(JSON.stringify({ home, env: Object.fromEntries(${JSON.stringify(Object.keys(inherited))}.flatMap(k => process.env[k] === undefined ? [] : [[k, process.env[k]]])) }));`;
  const run = spawnSync(process.execPath, ["--import", "./tests/hermetic-env.mjs", "-e", `${says} require("node:child_process").spawnSync(process.execPath, ["-e", ${JSON.stringify(says)}], { stdio: "inherit" });`],
    { env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, ...inherited }, encoding: "utf8", timeout: 60_000 });
  assert.equal(run.status, 0, run.stderr);
  const seen = run.stdout.trim().split("\n").map(line => JSON.parse(line) as { home: string; env: Record<string, string> });
  assert.equal(seen.length, 2, run.stdout + run.stderr);
  for (const { home, env } of seen) {
    assert.match(home, /fu-home-/);
    assert.deepEqual(env, { HOME: home, USERPROFILE: home, PASEO_HOME: join(home, ".paseo") });
  }
  assert.deepEqual(readdirSync(developer), [], "nothing was written in the inherited home");
});

test("running the account test file directly passes whatever the shell and both CLI settings files say, and leaves them untouched", { timeout: 90_000 }, async t => {
  const home = await tempDir(t, "fu-developer-");
  const claude = join(home, ".claude"), codex = join(home, ".codex");
  mkdirSync(claude); mkdirSync(codex);
  const settings = join(claude, "settings.json"), config = join(codex, "config.toml");
  // Both send their CLI to another account, so a test that reads them gets another answer too.
  const before = ['{"env":{"ANTHROPIC_BASE_URL":"http://gateway.example.com"}}', 'model_provider = "gateway"\n'];
  writeFileSync(settings, before[0]!); writeFileSync(config, before[1]!);
  // A direct invocation has no hermetic-env preload. Never give the child the real home.
  const run = spawnSync(process.execPath, ["--import", "tsx", "--test", "tests/background-ai-with-room.test.ts"], {
    env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, PASEO_HOME: join(home, ".paseo"), CLAUDE_CONFIG_DIR: claude, CODEX_HOME: codex,
      // The shell may name another account too.
      ANTHROPIC_API_KEY: "invented", CLAUDE_CODE_USE_BEDROCK: "1", OPENAI_BASE_URL: "http://gateway.example.com" },
    encoding: "utf8", timeout: 60_000,
  });
  assert.deepEqual([readFileSync(settings, "utf8"), readFileSync(config, "utf8")], before);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /which account a provider/);
});
