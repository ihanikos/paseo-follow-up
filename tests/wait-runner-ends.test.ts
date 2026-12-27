import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, closeSync, existsSync, openSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";
import { rm, fileTempDir } from "./support/store-temp-dir";
import { until } from "./support/until";

/**
 * Invariant 1254, a-job-runner-always-ends. A user's background job left a 69 GB log: the runner (2.8.1) waited again for
 * as long as `kill -0` found the job's pid, so a live pid that `wait` refuses made it loop flat out, one error a pass.
 * These run the shipped runner itself, under each shell a host's `sh` can be.
 */
const RUNNER = readFileSync(new URL("../server/wait-runner.sh", import.meta.url), "utf8");
const SHELLS = ["sh", "bash"];
const LOG_LIMIT = 4096;
const skip = spawnSync("sh", ["-c", "command -v timeout"]).status === 0 ? false : "needs timeout(1), the only path that waits";
const noSetsid = spawnSync("sh", ["-c", "command -v setsid"]).status === 0 ? false : "needs setsid(1) to stand in for timeout's process group";

async function start(shell: string, runner: string, command: string, env = process.env) {
  const directory = fileTempDir("follow-runner-ends-");
  const job = join(directory, "job"); await mkdir(job);
  writeFileSync(join(job, "timeout"), "60"); writeFileSync(join(directory, "run-job.sh"), runner);
  const log = join(directory, "output.log"); const fd = openSync(log, "w");
  const child = spawn(shell, [join(directory, "run-job.sh"), job, directory, command], { stdio: ["ignore", fd, fd], detached: true, env });
  closeSync(fd);
  let ended = false; child.once("exit", () => { ended = true; });
  return {
    child, directory, size: () => statSync(log).size,
    /** The runner's receipt once it ended. A runner that spins fails here on its log, long before the hang guard. */
    async receipt() {
      await until(() => { assert.ok(statSync(log).size < LOG_LIMIT, `the runner's log grew past ${LOG_LIMIT} bytes`); return ended; }, "the runner ends");
      assert.ok(statSync(log).size < LOG_LIMIT, `the log is small: ${readFileSync(log, "utf8").slice(0, 300)}`);
      return JSON.parse(await readFile(join(job, "result.json"), "utf8")) as { exitCode: number; timedOut?: boolean };
    },
    async close() { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* ended */ } await rm(directory, { recursive: true, force: true }); },
  };
}

for (const shell of SHELLS) {
  test(`a-job-runner-always-ends: a live pid that isn't the runner's child ends the wait (${shell})`, { skip }, async () => {
    // Another live process stands in for the job's pid: `kill -0` finds it, `wait` refuses it.
    const other = spawn("sleep", ["60"], { stdio: "ignore" });
    const foreign = RUNNER.replace("job_pid=$!", `job_pid=${other.pid}`);
    assert.notEqual(foreign, RUNNER, "the runner takes the job's pid from $!");
    const run = await start(shell, foreign, "true");
    try {
      assert.deepEqual(await run.receipt(), { exitCode: 127 });
      assert.equal(other.exitCode, null, "the other process was alive throughout and is left alone");
    } finally { other.kill("SIGKILL"); await run.close(); }
  });

  test(`a-job-runner-always-ends: signals that keep landing during the wait don't make it spin (${shell})`, { skip }, async () => {
    // The job ignores the stop for a moment, so the signals land on a wait in progress, then as it ends.
    const run = await start(shell, RUNNER, `trap '' TERM INT HUP; sleep 0.2; : > ready; sleep 1; exit 3`);
    const signals = ["SIGTERM", "SIGINT", "SIGHUP"] as const; let sent = 0;
    let timer: NodeJS.Timeout | undefined;
    try {
      await until(() => { try { return statSync(join(run.directory, "ready")).isFile(); } catch { return false; } }, "the job starts");
      timer = setInterval(() => { try { process.kill(run.child.pid!, signals[sent++ % 3]); } catch { /* ended */ } }, 20);
      const receipt = await run.receipt();
      assert.ok(sent > 5, `${sent} signals landed`);
      assert.deepEqual(receipt, { exitCode: 3 }, "the job's own exit");
    } finally { clearInterval(timer); await run.close(); }
  });

  // 2026-12-25 (CI): bash's wait answered with the signal for a job that exited 3, or with -1 and forgot the exit for good. One job
  // showed it about once in five, so this runs enough of them that the old runner practically never passes.
  test(`a-stopped-job-keeps-its-own-exit: signals landing as jobs end never change the recorded exit (${shell})`, { skip }, async () => {
    const runs = await Promise.all(Array.from({ length: 24 }, () => start(shell, RUNNER, `trap '' TERM INT HUP; sleep 0.3; : > ready; until [ -e go ]; do sleep 0.05; done; sleep 0.2; exit 3`)));
    // No SIGINT: at one a millisecond bash itself now and then crashes or loops (rarely, with any runner).
    const signals = ["SIGTERM", "SIGHUP"] as const; const sent = runs.map(() => 0); let tick = 0;
    let timer: NodeJS.Timeout | undefined;
    try {
      await until(() => runs.every(run => existsSync(join(run.directory, "ready")) || run.child.exitCode !== null), "the jobs start");
      timer = setInterval(() => { tick++; runs.forEach((run, i) => { if (run.child.exitCode === null && run.child.kill(signals[tick % 2])) sent[i]++; }); }, 1);
      // No job may end before its runner was signalled, or a slow machine would pass this without testing a stop.
      await until(() => sent.every(n => n > 0), "every runner is signalled");
      for (const run of runs) writeFileSync(join(run.directory, "go"), "");
      const receipts = await Promise.all(runs.map(run => run.receipt()));
      assert.deepEqual(receipts, runs.map(() => ({ exitCode: 3 })));
    } finally { clearInterval(timer); await Promise.all(runs.map(run => run.close())); }
  });

  // timeout(1) ends alone when a stop lands after its fork but before it noted the command's pid. This one always does.
  test(`a-stopped-job-keeps-its-own-exit: a command timeout left behind is stopped too (${shell})`, { skip: skip || noSetsid }, async () => {
    const bin = fileTempDir("follow-runner-timeout-"); const fake = join(bin, "timeout");
    writeFileSync(join(bin, "left-behind"), `#!/bin/bash\ntrap 'exit 143' TERM\nshift 3\n"$@" &\nwait\n`); chmodSync(join(bin, "left-behind"), 0o755);
    writeFileSync(fake, `#!/bin/sh\nexec setsid "${join(bin, "left-behind")}" "$@"\n`); chmodSync(fake, 0o755);
    const run = await start(shell, RUNNER, `echo $$ > pid.tmp; mv pid.tmp pid; exec sleep 60`, { ...process.env, PATH: `${bin}:${process.env.PATH}` });
    let pid = 0;
    try {
      await until(() => { try { pid = Number(readFileSync(join(run.directory, "pid"), "utf8")); return pid > 0; } catch { return false; } }, "the command starts");
      run.child.kill("SIGTERM");
      assert.deepEqual(await run.receipt(), { exitCode: 143 });
      await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, "the command is stopped");
    } finally { if (pid) try { process.kill(pid, "SIGKILL"); } catch { /* stopped */ } await run.close(); await rm(bin, { recursive: true, force: true }); }
  });
}
