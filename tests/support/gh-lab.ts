// A computer's gh to try things on: the real gh in temporary folders, a session bus and a keyring of its own, and an
// invented GitHub. No account, code or token here exists; tokens are only ever compared as hashes, never printed.
import { createHash } from "node:crypto";
import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { GH_LEAST } from "../../server/github-accounts";
import { tempDir } from "./store-temp-dir";
import { until } from "./until";

/** The gh to try: another version with GH_LAB_BIN. */
export const GH = process.env.GH_LAB_BIN || "/usr/bin/gh";
const TOOLS = [GH, "/usr/bin/git", "/usr/bin/dbus-daemon", "/usr/bin/dbus-send", "/usr/bin/gnome-keyring-daemon"];
/** Whether this gh is that version or a newer one. */
export function ghFrom(major: number, minor: number): boolean { const v = /gh version (\d+)\.(\d+)/.exec(execFileSync(GH, ["--version"], { encoding: "utf8" })); return !!v && (Number(v[1]) > major || Number(v[1]) === major && Number(v[2]) >= minor); }
/** Why the lab can't run here, or false. */
export const noLab = TOOLS.some(t => !existsSync(t)) ? "needs gh, git, dbus-daemon and gnome-keyring-daemon" : ghFrom(...GH_LEAST) ? false : `needs gh ${GH_LEAST.join(".")} or newer`;
export const HOST = "github.localhost", CODE = "ACME-1234";
const hash = (text: string) => text ? createHash("sha256").update(text).digest("hex").slice(0, 12) : "none";

export async function ghLab(t: { after(fn: () => unknown): void }) {
  const root = await tempDir(t as never, "gh-lab-"), at = (name: string) => join(root, name);
  for (const name of ["home", "computer", "run", "follow-up", "bin"]) await mkdir(at(name), { mode: 0o700 });
  // Who the person says yes as on GitHub's page; null: nobody has yet.
  // `lives`: how many seconds an expiring login's token works, for a gh that asks for one (2.108). `revokes`: how
  // GitHub answers gh's sign-out (2.106): 204, or what it says instead. `seen`: what was asked, without a token.
  const github = { as: null as string | null, tokens: new Map<string, string>(), renews: new Map<string, string>(), hosts: new Set<string>(), lives: 8 * 3600, revokes: 204, renewed: 0, seen: [] as string[] };
  let made = 0, expiring = false;
  const grant = (login: string, renewable: boolean) => {
    const token = `gho_invented${++made}`.padEnd(40, "0"); github.tokens.set(token, login);
    const more = renewable ? { refresh_token: `ghr_invented${made}`.padEnd(40, "0"), expires_in: github.lives, refresh_token_expires_in: 180 * 86400 } : null;
    if (more) github.renews.set(more.refresh_token, login);
    return { access_token: token, token_type: "bearer", scope: "repo,read:org,gist", ...more };
  };
  const server = createServer((req, res) => {
    let sent = ""; req.on("data", d => { sent += d; }); req.on("end", () => {
      const url = new URL(req.url!, "http://api"); github.hosts.add(url.hostname);
      const json = (value: unknown, status = 200) => void res.writeHead(status, { "content-type": "application/json", "x-oauth-scopes": "repo, read:org, gist" }).end(status === 204 ? undefined : JSON.stringify(value));
      const form = new URLSearchParams(sent); github.seen.push(`${req.method} ${url.pathname.replace(/applications\/\w+/, "applications/gh")}`);
      if (url.pathname === "/login/device/code") { expiring = /offline_access/.test(form.get("scope") ?? ""); return json({ device_code: "device-invented", user_code: CODE, verification_uri: `http://${HOST}/login/device`, expires_in: 15 * 60, interval: 1 }); }
      if (url.pathname === "/login/oauth/access_token") {
        if (form.get("grant_type") === "refresh_token") {
          const old = form.get("refresh_token")!, login = github.renews.get(old); github.renews.delete(old);
          if (login) github.renewed++;
          return json(login ? grant(login, true) : { error: "bad_refresh_token" });
        }
        return json(github.as ? grant(github.as, expiring) : { error: "authorization_pending" });
      }
      if (req.method === "DELETE" && /^\/(api\/v3\/)?applications\/\w+\/token$/.test(url.pathname)) {
        if (github.revokes !== 204) return json({ message: "Invented trouble" }, github.revokes);
        return github.tokens.delete((JSON.parse(sent) as { access_token: string }).access_token) ? json(null, 204) : json({ message: "Not Found" }, 404);
      }
      const login = github.tokens.get(String(req.headers.authorization).replace(/^\w+ /, ""));
      if (!login) return json({ message: "Bad credentials" }, 401);
      json(url.pathname.endsWith("graphql") ? { data: { viewer: { login } } } : { login });
    });
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // A clipboard that works, as on a desk: gh then says its code in other words (2.101), unless it is told not to use it.
  await writeFile(at("bin/xclip"), `#!/bin/sh\ncat >> ${at("copied")}\n`, { mode: 0o755 });
  const plain = { PATH: `${at("bin")}:/usr/bin:/bin`, HOME: at("home"), XDG_RUNTIME_DIR: at("run"), XDG_DATA_HOME: at("home/data"), XDG_CONFIG_HOME: at("home/config") };
  const started: ChildProcess[] = []; t.after(() => { for (const child of started) child.kill(); });
  const bus = spawn("/usr/bin/dbus-daemon", ["--session", "--nofork", "--nopidfile", "--print-address=1", `--address=unix:path=${at("run/bus")}`], { env: plain, stdio: ["ignore", "pipe", "ignore"] }); started.push(bus);
  const address = await new Promise<string>((ok, no) => { bus.stdout!.once("data", d => ok(String(d).trim())); bus.once("exit", () => no(new Error("no session bus"))); });
  const keyring = spawn("/usr/bin/gnome-keyring-daemon", ["--foreground", "--unlock", "--components=secrets"], { env: { ...plain, DBUS_SESSION_BUS_ADDRESS: address }, stdio: ["pipe", "ignore", "ignore"] }); started.push(keyring);
  keyring.stdin!.end("invented");
  // It says nothing once it is up; the bus knows.
  const owned = () => new Promise<boolean>(done => execFile("/usr/bin/dbus-send", ["--session", "--print-reply", "--dest=org.freedesktop.DBus", "/", "org.freedesktop.DBus.NameHasOwner", "string:org.freedesktop.secrets"], { env: { ...plain, DBUS_SESSION_BUS_ADDRESS: address }, timeout: 5_000 }, (_e, out) => done(/true/.test(out))));
  await until(owned, "the keyring");
  // A git login saved on the computer for the same host, as `gh auth setup-git` or a person leaves one.
  await writeFile(at("home/.gitconfig"), `[credential]\n\thelper = store\n[credential "https://${HOST}"]\n\thelper = store\n`);
  await writeFile(at("home/.git-credentials"), `http://alice:invented@${HOST}\nhttps://alice:invented@${HOST}\n`, { mode: 0o600 });
  const env = { ...plain, DBUS_SESSION_BUS_ADDRESS: address, GH_CONFIG_DIR: at("computer"), HTTP_PROXY: base, HTTPS_PROXY: "http://127.0.0.1:9", FOLLOW_UP_GH_BIN: GH, GH_LAB_BIN: GH, DISPLAY: ":invented", GH_PROMPT_DISABLED: "1", NO_COLOR: "1" };
  /** The computer's own gh, as a person or an extension runs it. */
  const gh = (...args: string[]) => new Promise<{ code: number; out: string }>(done => execFile(GH, args, { env, timeout: 20_000 }, (error, stdout, stderr) => done({ code: error ? Number(error.code) || 1 : 0, out: `${stdout}${stderr}`.trim() })));
  const signIn = async (login: string, ...more: string[]) => { github.as = login; const { code } = await gh("auth", "login", "--hostname", HOST, "--web", ...more); github.as = null; if (code) throw new Error(`${login} couldn't sign in`); };
  const token = async (...more: string[]) => { const said = await gh("auth", "token", "--hostname", HOST, ...more); return said.code ? "none" : hash(said.out); };
  /** What the computer's gh answers now; tokens as hashes. `kept`: what its file says, in any order: a switch writes the same lines in another one. */
  const answers = async () => ({ plain: await token(), secure: await token("--secure-storage"), status: hash((await gh("auth", "status", "--hostname", HOST)).out.replace(/\d{4}-\d\d-\d\dT\S+/g, "")), kept: hash((await readFile(at("computer/hosts.yml"), "utf8").catch(() => "")).split("\n").sort().join("\n")), git: hash(await readFile(at("home/.git-credentials"), "utf8").catch(() => "")) });
  /** What gh put on the clipboard. */
  const copied = () => readFile(at("copied"), "utf8").catch(() => "");
  return { copied, env, dir: at("follow-up"), base, github, gh, signIn, token, answers };
}
