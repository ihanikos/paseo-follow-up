// Loaded before every test file (npm test): a run from inside a live Paseo agent session must match CI, so the
// session's Follow-up and Paseo variables (FOLLOW_UP_CLI, PASEO_AGENT_ID, PASEO_HOME…) never leak into tests or
// the hooks and bridges they spawn. Tests that need one set it themselves.
for (const key of Object.keys(process.env)) if (/^(FOLLOW_UP_|FOLLOW_UP_|PASEO_)/.test(key)) delete process.env[key];
// Nor do the variables that choose the account, endpoint or model a CLI runs on (server/account-room.ts, server/job-models.ts).
for (const key of Object.keys(process.env)) if (/^(ANTHROPIC_|OPENAI_|CODEX_API_KEY$|CLAUDE_CODE_(USE_|OAUTH_TOKEN))/.test(key)) delete process.env[key];
// And each test file gets a home of its own, removed when it ends, with its Paseo home in it (tests-have-their-own-home,
// tests/tests-have-their-own-home.test.ts). server/daemon.ts reads PASEO_HOME once, at import. 2026-12-24: a test imported
// it before setting its own; PASEO_HOME was only deleted here, so the worker it started ran on the developer's ~/.paseo
// and replaced the live worker's tools-instance.json, and live agents were told their tools were gone.
let removeHome;
{
  const { mkdtempSync, realpathSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const home = realpathSync(mkdtempSync(join(tmpdir(), "fu-home-")));
  // These name the developer's own folders ahead of HOME.
  for (const key of ["CLAUDE_CONFIG_DIR", "CLAUDE_SECURESTORAGE_CONFIG_DIR", "CODEX_HOME", "GH_CONFIG_DIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"]) delete process.env[key];
  // os.homedir() reads USERPROFILE on Windows.
  Object.assign(process.env, { HOME: home, USERPROFILE: home, PASEO_HOME: join(home, ".paseo") });
  removeHome = () => { try { rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }); } catch { /* a child still writes there: the temp dir's own cleanup takes it */ } };
  process.on("exit", removeHome);
}
// Every Store write is also validated whole and compared with the per-workspace validation it uses in the worker.
process.env.FOLLOW_UP_STORE_FULL_VALIDATION = "1";
// A file's run ends when its tests end (docs/testing.md, tests/test-run-ends.test.ts). 2026-12-06: three render tests
// failed before their unmount and the views they left mounted kept their timers, so their files never exited and CI's
// verify sat for 4 h 20 min. Once every test in the file has finished, anything still keeping it alive past a grace
// is a leak: say so and exit failed. The grace is 2 min: some files (rpc-ack, rpc-cached) wind down for over a minute
// on main, and still end on their own. Node's --test-force-exit was tried and dropped: it cancels markdown.test.ts's
// async tests. The timer is unref'd, so a file that exits on its own never waits for it.
export const LEAK_GRACE_MS = Number(process.env.TEST_LEAK_GRACE_MS ?? 120_000);
if (process.env.NODE_TEST_CONTEXT?.startsWith("child")) {
  const { after } = await import("node:test");
  after(() => {
    setTimeout(() => {
      process.stderr.write(`[tests] every test in this file finished ${LEAK_GRACE_MS / 1000} s ago, but something still keeps it running (a view left mounted, a timer, a socket): failing instead of hanging. Unmount in a finally.\n`);
      process.exit(1);
    }, LEAK_GRACE_MS).unref();
  });
}
// A test run never outlives its launcher (invariant 296, tests/test-run-ends.test.ts). 2026-12-06: systemd-oomd killed
// all of Paseo with ~260 tsx processes alive (an esbuild each). A kill no handler sees (SIGKILL from an agent's tool
// timeout or the OOM killer) on `npm test` or `tsx --test` left node's test runner orphaned, and it went on through
// every remaining file. In a normal run every launcher above (npm, sh, tsx, the runner for a file) outlives what it
// started, so an ancestor that is gone means this run was killed: the runner stops through its own SIGTERM path, which
// ends its files, and a file exits. The walk stops below the session leader (an agent's shell, a terminal) and pid 1,
// and a pid is matched with its start time, so a reused pid is still gone. Linux reads /proc; without it (macOS) `ps`
// says the same (the session leader is the process whose state has "s"), one call a second for every ancestor.
{
  const { readFileSync } = await import("node:fs");
  const { spawnSync } = await import("node:child_process");
  // HERMETIC_PROBE=ps takes the macOS path on Linux too (tests/test-run-ends.test.ts runs it there).
  const proc = process.env.HERMETIC_PROBE !== "ps" && (() => { try { readFileSync("/proc/self/stat"); return true; } catch { return false; } })();
  const ps = (fields, pids) => {
    const r = spawnSync("ps", ["-o", fields, "-p", pids.join(",")], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" }, timeout: 5_000 });
    if (r.error || r.signal || (r.status !== 0 && r.status !== 1)) return null;
    if (r.status === 1 && (r.stderr ?? "").trim() !== "") return null;
    return (r.stdout ?? "").split("\n").map(l => l.trim()).filter(Boolean);
  };
  /** { ppid, leader, start } for a live pid; null if it's gone or can't be read. */
  const stat = pid => {
    if (proc) {
      try { const s = readFileSync(`/proc/${pid}/stat`, "utf8"); const f = s.slice(s.lastIndexOf(")") + 2).split(" "); return { ppid: Number(f[1]), leader: Number(f[3]) === pid, start: f[19] }; }
      catch { return null; }
    }
    const lines = ps("ppid=,state=,lstart=", [pid]);
    const m = lines ? /^(\d+)\s+(\S+)\s+(.+)$/.exec(lines[0] ?? "") : null;
    return m ? { ppid: Number(m[1]), leader: m[2].includes("s"), start: m[3] } : null;
  };
  /** Each listed pid's start, by pid; a gone one is missing. Returns null if the probe itself failed. */
  const starts = pids => {
    if (proc) return new Map(pids.flatMap(pid => { const s = stat(pid); return s ? [[pid, s.start]] : []; }));
    const lines = ps("pid=,lstart=", pids);
    if (!lines) return null;
    return new Map(lines.flatMap(l => { const m = /^(\d+)\s+(.+)$/.exec(l); return m ? [[Number(m[1]), m[2]]] : []; }));
  };
  const ancestors = [];
  for (let pid = process.ppid; pid > 1 && ancestors.length < 16;) {
    const s = stat(pid); if (!s || s.leader) break;
    ancestors.push({ pid, start: s.start }); pid = s.ppid;
  }
  if (ancestors.length) setInterval(() => {
    const now = starts(ancestors.map(a => a.pid));
    if (!now) return;
    const gone = ancestors.find(a => now.get(a.pid) !== a.start);
    if (!gone) return;
    process.stderr.write(`[tests] the process that started this run (pid ${gone.pid}) is gone, so this run was killed: stopping instead of running on as an orphan.\n`);
    if (process.env.NODE_TEST_CONTEXT?.startsWith("child")) process.exit(1);
    // A signal nothing handles ends the process without its exit handlers.
    removeHome();
    process.kill(process.pid, "SIGTERM");
    setTimeout(() => process.exit(1), 5_000).unref();
  }, 1_000).unref();
}
// Generated files are built, not committed (AGENTS.md, Hard rules): build them when one is missing or older than a
// source. Test files start in parallel, so the first takes a lock (a directory) and builds; the rest wait for it. A
// worktree that links another checkout's node_modules never ran npm install's prepare, so this is where it gets them.
{
  const { existsSync, mkdirSync, readdirSync, rmSync, statSync } = await import("node:fs");
  const root = new URL("../", import.meta.url);
  const mtime = path => statSync(new URL(path, root)).mtimeMs;
  // shared/list-fingerprint.ts and shared/settings-index.mjs are built too (scripts/generated-files.mjs, invariant
  // 1073): the fingerprint hashes the list schemas (shared/), the index reads the settings screens (client/), so any
  // change there rebuilds them (build.mjs takes ~2 s). server/vendored/ is built from the installed runtime
  // dependencies (scripts/vendor-ascii.mjs), so a lockfile change rebuilds it.
  const { BUILT_FILES } = await import("../scripts/generated-files.mjs");
  const outputs = BUILT_FILES.filter(p => /\.(ts|mjs|cjs)$/.test(p));
  const walk = dir => readdirSync(new URL(dir, root), { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(`${dir}${e.name}/`) : /\.(ts|tsx|mjs|mts)$/.test(e.name) ? [`${dir}${e.name}`] : []);
  const inputs = ["server/mcp.mjs", "server/agent-hook.mjs", "server/overseer-prompt.md", "server/wait-runner.sh", "server/pr-guard.sh", "server/pr-guard-hook.mjs", "server/update-watchdog.mjs", "scripts/build.mjs", "scripts/inline.mjs",
    "scripts/list-fingerprint.ts", "scripts/settings-index.mjs", "scripts/vendor-ascii.mjs", "package.json", "package-lock.json", ...walk("shared/"), ...walk("client/")].filter(p => !outputs.includes(p));
  const stale = () => { const newest = Math.max(...inputs.filter(p => existsSync(new URL(p, root))).map(mtime)); return outputs.some(p => !existsSync(new URL(p, root)) || mtime(p) < newest); };
  const lock = new URL("server/.generated-build.lock", root);
  const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  for (let tries = 0; stale() && tries < 600; tries++) {
    let mine = false;
    try { mkdirSync(lock); mine = true; } catch { if (Date.now() - statSync(lock, { throwIfNoEntry: false })?.mtimeMs > 60_000) rmSync(lock, { recursive: true, force: true }); }
    if (!mine) { sleep(100); continue; }
    try {
      if (stale()) {
        const { execFileSync } = await import("node:child_process");
        execFileSync(process.execPath, ["scripts/build.mjs"], { cwd: new URL(".", root), stdio: "inherit" });
      }
    } finally { rmSync(lock, { recursive: true, force: true }); }
  }
}
