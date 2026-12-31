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

test("running the account test directly leaves both CLI settings files untouched", { timeout: 90_000 }, async t => {
  const home = await tempDir(t, "fu-developer-");
  const claude = join(home, ".claude"), codex = join(home, ".codex");
  mkdirSync(claude); mkdirSync(codex);
  const settings = join(claude, "settings.json"), config = join(codex, "config.toml");
  writeFileSync(settings, '{"theme":"dark"}');
  writeFileSync(config, 'model = "example"\n');
  // A direct invocation has no hermetic-env preload. Never give the child the real home.
  const run = spawnSync(process.execPath, ["--import", "tsx", "--test", "--test-name-pattern=which account a provider", "tests/background-ai-with-room.test.ts"], {
    env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, PASEO_HOME: join(home, ".paseo"), CLAUDE_CONFIG_DIR: claude, CODEX_HOME: codex },
    encoding: "utf8", timeout: 60_000,
  });
  assert.deepEqual([readFileSync(settings, "utf8"), readFileSync(config, "utf8")], ['{"theme":"dark"}', 'model = "example"\n']);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /which account a provider/);
});
