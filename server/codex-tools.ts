import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheAge } from "../shared/cache-age";

/**
 * A Codex job is offered no tools (a-codex-job-is-offered-no-tools), and that is read from Codex's own request, never
 * assumed from our flags.
 *
 * Codex has no single "no tools" flag, and what it offers depends on its version, the model and the login. So before a
 * job runs, `codexPlan`:
 * 1. builds the settings that turn off every tool this Codex can turn off: the features it lists itself (a newer Codex
 *    refuses a name it doesn't know), and a copy of its model catalog without the tools a model brings along;
 * 2. runs that exact command against a model server of our own on 127.0.0.1, with a fixed prompt and invented logins,
 *    and reads which tools the request offers;
 * 3. refuses the job (`UnguardedError`) when any is left, or when it couldn't read a request.
 * The job's own text is in none of it, and no model is called. An answer (these tools, or none) is kept for CHECK_TTL_MS
 * per Codex version, model, effort and model provider. A check that failed is no answer: it refuses that job only, and the next job
 * checks again (`CheckFailedError`).
 */

/** A job that can't be guaranteed to have no tools; AiJobs reports it with the reason `unguarded`. */
export class UnguardedError extends Error {}
/** The check itself failed (a slow machine, a crash), so nothing is known about this Codex: never kept. */
export class CheckFailedError extends UnguardedError {
  constructor(version: string, output = "") {
    const said = lastWords(output);
    super(`Follow-up couldn't check which tools Codex ${version} gives a job, so this job didn't run${said ? ` (${said})` : ""}. The next job checks again.`);
  }
}
/** Codex refused the command or a setting itself: the same Codex will again, so that is an answer. */
const REFUSED = /unexpected argument|unrecognized subcommand|unknown feature|unknown configuration field|invalid value/i;
function lastWords(output: string): string {
  const lines = output.trim().split("\n");
  return (lines.find(line => /^error:/i.test(line)) ?? lines.at(-1) ?? "").slice(0, 100);
}
function notChecked(version: string, output: string): UnguardedError {
  return REFUSED.test(output) ? new UnguardedError(`Codex ${version} can't run a job without tools (${lastWords(output)}), so it didn't run. Update Codex, or pick another provider in Settings → Agents.`) : new CheckFailedError(version, output);
}

/** Codex features that give a model a tool, or a way to load one. Only the ones the installed Codex lists are passed. */
export const TOOL_FEATURES = ["shell_tool", "unified_exec", "code_mode", "code_mode_host", "view_image", "image_generation", "multi_agent", "multi_agent_v2",
  "goals", "sleep_tool", "memories", "apps", "plugins", "tool_suggest", "browser_use", "browser_use_external", "computer_use", "in_app_browser",
  "workspace_dependencies", "default_mode_request_user_input", "hooks"] as const;
/** The same for tools that are a setting. A Codex that no longer knows one says so, and it is left out (`checkedPlan`). */
export const TOOL_SETTINGS = [`web_search="disabled"`, "tools.update_plan.enabled=false", "tools.experimental_request_user_input.enabled=false"] as const;

/** `codex features list`: one feature a line, its name first. */
export const listedFeatures = (stdout: string) => new Set(stdout.split("\n").map(line => line.trim().split(/\s+/)[0]!).filter(name => /^[a-z][\w.]*$/.test(name)));

/** Codex's model catalog without the tools its models bring along, or null when it isn't one. `model`: keep only that entry, where it has one. */
export function plainCatalog(stdout: string, model: string): string | null {
  let models: unknown;
  try { models = (JSON.parse(stdout) as { models?: unknown }).models; } catch { return null; }
  if (!Array.isArray(models) || !models.length) return null;
  const mine = models.filter(m => m?.slug === model);
  return JSON.stringify({ models: (mine.length ? mine : models).map(entry => {
    const { tool_mode: _mode, multi_agent_version: _agents, ...rest } = entry as Record<string, unknown>;
    return { ...rest, apply_patch_tool_type: null, shell_type: "disabled", experimental_supported_tools: [], supports_search_tool: false, node_repl_disabled: true };
  }) });
}

/** The tools a model request offers: its `tools`, and any an input item carries (some models get theirs that way). */
export function offeredTools(request: unknown): string[] {
  const body = request as { tools?: unknown; input?: unknown } | null;
  const names = (tools: unknown): string[] => !Array.isArray(tools) ? [] : tools.flatMap(t => Array.isArray(t?.tools) && t.tools.length ? names(t.tools) : [String(t?.name ?? t?.function?.name ?? t?.type ?? "unnamed")]);
  return [...new Set([...names(body?.tools), ...(Array.isArray(body?.input) ? body.input.flatMap(item => names((item as { tools?: unknown } | null)?.tools)) : [])])];
}

const CHECK_TTL_MS = 60 * 60_000;
const CHECK_TIMEOUT_MS = 20_000;
export type Cli = { command: string; prefix: string[]; env: NodeJS.ProcessEnv; signal: AbortSignal };
type Ran = { code: number | null; stdout: string; stderr: string };

/** Runs one Codex command to its end, in its own process group; it is killed when the job stops or after CHECK_TIMEOUT_MS. */
function run(cli: Cli, args: string[], opts: { env?: NodeJS.ProcessEnv; stdin?: string } = {}): Promise<Ran> {
  return new Promise((resolve, reject) => {
    if (cli.signal.aborted) return reject(new Error("Stopped."));
    const child = spawn(cli.command, [...cli.prefix, ...args], { cwd: tmpdir(), detached: true, stdio: ["pipe", "pipe", "pipe"], env: opts.env ?? cli.env });
    let stdout = "", stderr = "";
    const kill = () => { try { if (child.pid) process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); } };
    const timer = setTimeout(kill, CHECK_TIMEOUT_MS);
    const end = () => { clearTimeout(timer); cli.signal.removeEventListener("abort", kill); };
    cli.signal.addEventListener("abort", kill, { once: true });
    child.stdout.setEncoding("utf8").on("data", d => { stdout += d; if (stdout.length > 16_000_000) kill(); });
    child.stderr.setEncoding("utf8").on("data", d => { stderr = (stderr + d).slice(-4000); });
    child.on("error", error => { end(); reject(error); });
    child.on("close", code => { end(); if (cli.signal.aborted) reject(new Error("Stopped.")); else resolve({ code, stdout, stderr }); });
    child.stdin.on("error", () => undefined);
    child.stdin.end(opts.stdin ?? "");
  });
}

/** A model server on 127.0.0.1 that keeps what each request offers (null: a request it couldn't read) and answers "ok". */
async function modelServer(): Promise<{ url: string; offers: (string[] | null)[]; close: () => void }> {
  const offers: (string[] | null)[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", d => chunks.push(d));
    req.on("end", () => {
      // Codex asks for a WebSocket first and retries for seconds unless it hears 426; then it sends the request over HTTP.
      const model = /\/responses$/.test((req.url ?? "").split("?")[0]!);
      if (req.method !== "POST" || !model) { res.writeHead(model ? 426 : 404, { "content-type": "application/json" }); return res.end("{}"); }
      try { offers.push(offeredTools(JSON.parse(Buffer.concat(chunks).toString("utf8")))); } catch { offers.push(null); }
      const item = { type: "message", role: "assistant", id: "m1", content: [{ type: "output_text", text: "ok" }] };
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const event of [{ type: "response.created", response: { id: "r1" } }, { type: "response.output_item.done", output_index: 0, item }, { type: "response.completed", response: { id: "r1", output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } }]) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      res.end();
    });
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, offers, close: () => { server.closeAllConnections(); server.close(); } };
}

/** An invented ChatGPT login: Codex offers some tools only with one. Nothing in it is anyone's. */
function inventedLogin(): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const token = `${part({ alg: "RS256", typ: "JWT" })}.${part({ exp: 4102444800, email: "job@example.com", "https://api.openai.com/auth": { chatgpt_plan_type: "pro", chatgpt_account_id: "example", chatgpt_user_id: "example" } })}.${part("none")}`;
  return JSON.stringify({ auth_mode: "chatgpt", OPENAI_API_KEY: null, tokens: { id_token: token, access_token: token, refresh_token: "example", account_id: "example" }, last_refresh: new Date().toISOString() });
}

/** What a job adds to its command, and the model catalog (JSON) its `catalog` file must hold. */
export type CodexPlan = { flags: (catalog: string) => string[]; catalog: string | null };
/** The full `codex exec` arguments for a folder, with what the plan adds (ai-jobs.ts codexArgs). */
export type CodexArgs = (cwd: string, extra: string[]) => string[];

/**
 * What the real request offers with `plan`, on the two logins that differ: the developer's own Codex folder with a
 * provider of ours, and an empty folder with an invented ChatGPT login. The developer's login goes to neither.
 */
export async function offeredWith(cli: Cli, args: CodexArgs, plan: CodexPlan): Promise<string[]> {
  const local = "127.0.0.1,localhost";
  const env: NodeJS.ProcessEnv = { ...cli.env, NO_PROXY: [cli.env.NO_PROXY, local].filter(Boolean).join(","), no_proxy: [cli.env.no_proxy, local].filter(Boolean).join(",") };
  const check = async (login: "own-folder" | "chatgpt") => {
    const dir = await mkdtemp(join(tmpdir(), "follow-up-job-check-"));
    const server = await modelServer();
    try {
      const catalog = join(dir, "models.json");
      if (plan.catalog) await writeFile(catalog, plan.catalog, { mode: 0o600 });
      const to = JSON.stringify(`${server.url}/v1`);
      const provider = login === "own-folder"
        ? ["-c", `model_provider="follow_up_check"`, "-c", `model_providers.follow_up_check={name="Follow-up check",base_url=${to},wire_api="responses",experimental_bearer_token="example"}`]
        : ["-c", `model_provider="openai"`, "-c", `openai_base_url=${to}`, "-c", `chatgpt_base_url=${JSON.stringify(`${server.url}/chatgpt`)}`, "--disable", "enable_request_compression"];
      const own: NodeJS.ProcessEnv = { ...env };
      if (login === "chatgpt") {
        await writeFile(join(dir, "auth.json"), inventedLogin(), { mode: 0o600 });
        for (const key of ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN", "OPENAI_BASE_URL"]) delete own[key];
        own.CODEX_HOME = dir;
      }
      const ran = await run(cli, args(dir, [...plan.flags(catalog), ...provider]), { env: own, stdin: "Reply with ok." });
      if (!server.offers.length || server.offers.includes(null)) throw new UncheckedError(ran.stderr || ran.stdout);
      return server.offers.flatMap(offer => offer!);
    } finally { server.close(); await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
  };
  return [...new Set((await Promise.all([check("own-folder"), check("chatgpt")])).flat())];
}
class UncheckedError extends Error {}

/**
 * The features and the model catalog of the installed Codex. `codex features list` and `codex debug models` load the
 * developer's config.toml, which a job ignores (`--ignore-user-config`): a config Codex can't load must not stop jobs
 * that would run fine. So the features, the same with any config, are asked in an empty Codex folder, and so is the
 * catalog Codex ships with, when the developer's own folder (the newest catalog) gives none.
 */
async function codexKnows(cli: Cli, version: string, model: string): Promise<{ features: Ran; catalog: string }> {
  const empty = await mkdtemp(join(tmpdir(), "follow-up-job-check-"));
  try {
    const env = { ...cli.env, CODEX_HOME: empty };
    const [features, live] = await Promise.all([run(cli, ["features", "list"], { env }), run(cli, ["debug", "models"])]);
    if (features.code !== 0) throw notChecked(version, features.stderr);
    const own = plainCatalog(live.stdout, model);
    if (own) return { features, catalog: own };
    const bundled = await run(cli, ["debug", "models", "--bundled"], { env });
    const catalog = plainCatalog(bundled.stdout, model);
    // Without the catalog a model keeps its own tools, which would read as an answer about this Codex.
    if (!catalog) throw notChecked(version, bundled.stderr);
    return { features, catalog };
  } finally { await rm(empty, { recursive: true, force: true }).catch(() => undefined); }
}

async function checkedPlan(cli: Cli, version: string, model: string, args: CodexArgs): Promise<CodexPlan> {
  const { features, catalog } = await codexKnows(cli, version, model);
  const listed = listedFeatures(features.stdout);
  const off = TOOL_FEATURES.filter(name => listed.has(name)).flatMap(name => ["--disable", name]);
  let settings: string[] = [...TOOL_SETTINGS];
  for (;;) {
    const kept = settings;
    const plan: CodexPlan = { catalog, flags: path => [...off, ...kept.flatMap(s => ["-c", s]), "-c", `model_catalog_json=${JSON.stringify(path)}`] };
    let offered: string[];
    try { offered = await offeredWith(cli, args, plan); }
    catch (error) {
      if (!(error instanceof UncheckedError)) throw error;
      // A Codex that dropped a setting names it: leave it out and look again. What it turned off is still checked.
      const unknown = /unknown configuration field `([\w.]+)`/.exec(error.message)?.[1];
      settings = kept.filter(s => s.split("=")[0] !== unknown);
      if (settings.length < kept.length) continue;
      throw notChecked(version, error.message);
    }
    if (!offered.length) return plan;
    const names = offered.map(name => name.replace(/[^\w.-]/g, "").slice(0, 40)).slice(0, 4).join(", ");
    throw new UnguardedError(`Codex ${version} still gives a job tools (${names}), so it didn't run. Update Codex or Follow-up, or pick another provider in Settings → Agents.`);
  }
}

type Check = { at: number; answer: Promise<CodexPlan>; done: boolean; waiting: number; stop: AbortController };
const checks = new Map<string, Check>();
/** The checked plan for one Codex job; throws `UnguardedError` when a job there would be offered a tool. */
export async function codexPlan(cli: Cli, input: { model: string; thinking: string | null; endpoint: string[] }, args: CodexArgs, now = Date.now): Promise<CodexPlan> {
  const said = await run(cli, ["--version"]);
  const version = /\d+\.\d+\.\d+\S*/.exec(said.stdout)?.[0];
  if (!version) throw new CheckFailedError("(unknown version)", said.stderr);
  const key = JSON.stringify([cli.command, cli.prefix, version, input.model, input.thinking, input.endpoint, cli.env.CODEX_HOME ?? cli.env.HOME ?? null]);
  for (const [k, c] of checks) if (c.done && cacheAge(now(), c.at) >= CHECK_TTL_MS) checks.delete(k);
  let check = checks.get(key);
  if (!check) {
    const stop = new AbortController();
    const made: Check = check = { at: now(), done: false, waiting: 0, stop, answer: checkedPlan({ ...cli, signal: stop.signal }, version, input.model, args) };
    checks.set(key, made);
    made.answer.then(() => { made.done = true; }, error => {
      made.done = true;
      if ((!(error instanceof UnguardedError) || error instanceof CheckFailedError) && checks.get(key) === made) checks.delete(key);
    });
  }
  return waitFor(check, cli.signal, () => { if (checks.get(key) === check) checks.delete(key); });
}

/** A job's wait on a check other jobs may share: a job that stops leaves alone, and the check stops with its last job. */
function waitFor(check: Check, signal: AbortSignal, forget: () => void): Promise<CodexPlan> {
  check.waiting++;
  return new Promise<CodexPlan>((resolve, reject) => {
    const leave = () => {
      if (check.waiting === 1 && !check.done) { forget(); check.stop.abort(); }
      reject(new Error("Stopped."));
    };
    if (signal.aborted) return leave();
    signal.addEventListener("abort", leave, { once: true });
    check.answer.then(resolve, reject).finally(() => signal.removeEventListener("abort", leave));
  }).finally(() => { check.waiting--; });
}
