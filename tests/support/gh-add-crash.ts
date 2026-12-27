// A worker adding an account that stops dead: `code`, while gh waits for the person; `switch`, after the sign-in and
// before the computer's gh is put back. Prints gh's process and "at the point", then waits to be killed.
import { execFile, spawn } from "node:child_process";
import { GithubAccounts } from "../../server/github-accounts";
import { GH, HOST } from "./gh-lab";

const point = process.argv[2], { LAB_DIR, ...env } = process.env, alive = setInterval(() => undefined, 1_000);
const accounts = new GithubAccounts({ dir: LAB_DIR!, binary: () => GH, env, host: HOST, run: (bin, args, e) => new Promise(done => {
  if (args[1] === "switch") { console.log("at the point"); return; }
  execFile(bin, args, { env: e }, (error, stdout, stderr) => done({ code: error ? 1 : 0, out: `${stdout}${stderr}` }));
}) });
const opened = await accounts.open();
if (typeof opened === "string") throw new Error(opened);
const gh = spawn(GH, ["auth", "login", "--hostname", HOST, "--web"], { env: opened.env, stdio: ["ignore", "pipe", "pipe"] });
console.log(`gh ${gh.pid}`);
gh.stderr.on("data", d => { if (point === "code" && /one-time code/i.test(String(d))) console.log("at the point"); });
gh.on("close", () => void opened.close(() => true).then(() => clearInterval(alive)));
