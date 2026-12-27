// tests/tests-have-their-own-home.test.ts runs this: the server is imported before the test sets up its host, so
// server/daemon.ts has already read PASEO_HOME. It says where the worker wrote.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import contribute from "../../index.server";
import { paseoHome } from "../../server/daemon";
import { fakeServer, hangingHost, HUNG_TOOLS, type Registered } from "../support/hanging-host";

const home = homedir();
test("a worker imported before its test's host starts", { timeout: 60_000 }, async t => {
  const host = await hangingHost(); t.after(() => host.close());
  for (const tool of HUNG_TOOLS) writeFileSync(join(host.root, "bin", tool), "#!/bin/sh\nexit 1\n");
  const { server, handlers } = fakeServer();
  const stop = contribute(server as never) as unknown as () => Promise<void>; t.after(() => stop());
  const get = handlers.get("follow.get") as Registered;
  await get.run(await get.input.parseAsync({ workspaceId: "ws-none" }), { paseo: {} }); // answers once start-up is over
  assert.ok(existsSync(join(paseoHome, "plugin-data", "follow-up", "tools-instance.json")), "the worker wrote its instance");
  process.stderr.write(`WROTE ${JSON.stringify({ home, paseoHome, account: Object.keys(process.env).filter(k => /^(ANTHROPIC|OPENAI|CODEX|CLAUDE_CODE)_/.test(k)) })}\n`);
});
