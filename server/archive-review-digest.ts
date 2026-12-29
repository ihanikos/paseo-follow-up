import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { opendir, readFile, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { MCP_CONFIG, type FinishGit } from "../shared/finish";
import { clipText } from "../shared/clip-text";
import { finishedPr, finishedQuestion, prState } from "../shared/finished";
import { messageSender, senderLabel } from "../shared/message-sender";
import { uncheckedLine, type Seen } from "../shared/archive-verdicts";
import type { Workspace } from "../shared/model";
import type { Agent } from "./daemon";
import { providerKind, baseProvider } from "../shared/provider-support";
import { parseLine, transcriptFile, type AgentRecordLite } from "./transcript";
import { runGit, type GitRun } from "./finish-git";

/**
 * What the weekly archive review's job reads: one text per workspace, made by Follow-up from disk and never written to
 * it. The reviewer has no tools and never sees a workspace, so nothing in a chat can make it act on one, and no
 * candidate's agent is loaded or messaged (reading a timeline through Paseo would load it).
 *
 * The reviewer knows only what is here, so the text says what isn't (`review-digest-says-what-is-missing`): anything
 * cut, unreadable or missing is listed at the top, and when it could hide an open ask or a promise it is a `gap`, listed
 * apart from routine omissions (tool output, reminders: a reviewer held one against a finished workspace). A gap keeps the
 * workspace from being Proven whatever the reviewer answers (shared/archive-verdicts.ts readVerdicts).
 *
 * Memory: chats are hundreds of MB on a busy host and this worker is shared. They are streamed line by line, one
 * workspace at a time; a line past LINE_BYTES is never held, and a chat's kept text never passes its budget.
 */
export const LINE_BYTES = 2 << 20;
/** Bytes read of one chat; past it the chat counts as not read whole. */
export const CHAT_BYTES = 256 << 20;
/** Characters of chat kept per workspace, shared by its agents. */
export const WORKSPACE_CHARS = 240_000;
/** Of its helpers' chats, together: a helper reports to its own agent, so little of it is needed. */
const HELPERS_CHARS = 40_000;
const MESSAGE_CHARS = 24_000;
const SYSTEM_CHARS = 400;
const IGNORED_MAX = 60;

/**
 * Whether a record too long to hold carries words of its own beside its tool output: a text block, or a plain string, as
 * `message.content`. One record can hold both. Read byte by byte, keeping no more than a key: depth 1 is the record,
 * 2 its message, 3 the content list, 4 a block. Not knowing (a record cut short) counts as words. It also takes the ids
 * of the tool calls it answers, wherever they are in it (`answers`): Claude Code's in a block, Codex's in its payload.
 */
class SpokenScan {
  private depth = 0; private inString = false; private escaped = false; private text: number[] = []; private last = "";
  private isKey = false; private path: string[] = []; private spoke = false;
  readonly answers: string[] = [];
  feed(b: Buffer): void {
    for (const c of b) {
      if (this.inString) {
        if (this.escaped) this.escaped = false; else if (c === 92) this.escaped = true;
        else if (c === 34) { this.inString = false; this.last = String.fromCharCode(...this.text); if (!this.isKey) this.value(); continue; }
        if (this.depth <= 4 && this.text.length < 200) this.text.push(c);
      } else if (c === 34) { this.inString = true; this.text = []; }
      else if (c === 58) this.path[this.depth] = this.last;
      else if (c === 123 || c === 91) { this.depth++; this.isKey = c === 123; if (this.depth <= 4) this.path[this.depth] = ""; this.kinds[this.depth] = c; }
      else if (c === 125 || c === 93) { this.depth--; this.isKey = false; }
      else if (c === 44) this.isKey = this.kinds[this.depth] === 123;
      if (c === 58 && !this.inString) this.isKey = false;
    }
  }
  private kinds: number[] = [];
  private value(): void {
    if (this.depth === 4 && this.path[2] === "content" && this.path[4] === "tool_use_id" || this.depth === 2 && this.path[1] === "payload" && this.path[2] === "call_id") this.answers.push(this.last);
    if (this.path[1] !== "message" || this.path[2] !== "content") return;
    if (this.depth === 2 || this.depth === 4 && this.path[4] === "type" && this.last === "text") this.spoke = true;
  }
  /** Only after the whole record was fed. */
  get spoken(): boolean { return this.spoke || this.depth !== 0 || this.inString; }
}

/** Calls `line` for each line of a file, `long` with the first bytes of one too long to hold whether it carries words, and the tool calls it answers. True when all of it was read. */
export async function streamLines(path: string, on: { line: (text: string) => void; long: (head: string, spoken: boolean, answers: readonly string[]) => void }, limits = { line: LINE_BYTES, file: CHAT_BYTES }): Promise<boolean> {
  let parts: Buffer[] = [], held = 0, over: SpokenScan | null = null, read = 0;
  const push = (b: Buffer) => {
    if (!b.length) return;
    if (over) { over.feed(b); return; }
    // A chunk is a view on the stream's own buffer: copy what is kept past this loop.
    if (held + b.length <= limits.line) { parts.push(Buffer.from(b)); held += b.length; return; }
    over = new SpokenScan(); for (const p of [...parts, b]) over.feed(p);
    parts = [Buffer.from(Buffer.concat([...parts, b]).subarray(0, 4_096))];
  };
  const end = () => {
    if (over) on.long(parts[0]!.toString("utf8"), over.spoken, over.answers); else if (held) on.line(Buffer.concat(parts, held).toString("utf8"));
    parts = []; held = 0; over = null;
  };
  for await (const chunk of createReadStream(path, { highWaterMark: 1 << 18 }) as AsyncIterable<Buffer>) {
    if (read + chunk.length > limits.file) return false;
    read += chunk.length;
    let from = 0;
    for (let at = chunk.indexOf(10); at >= 0; at = chunk.indexOf(10, from)) { push(chunk.subarray(from, at)); end(); from = at + 1; }
    push(chunk.subarray(from));
  }
  end();
  return true;
}

type Said = { who: string; at: string | null; text: string; developer: boolean };
export type Chat = { said: Said[]; /** What isn't in `said`, one line each; `gap`: it could hide an ask or a promise. */ missing: { line: string; gap: boolean }[]; startedAt: string | null };

/** A long line that can't be a message: tool output, or the harness's own records. */
const TOOL_LINE = /"tool_result"|"tool_use_id"|"function_call_output"|"type":"(?:attachment|file-history-snapshot|progress|system|queue-operation|event_msg|turn_context|session_meta|compacted)"/;
/** One that holds an output, so it should name the call it answers. */
const TOOL_OUTPUT = /"tool_result"|"function_call_output"/;
const ASKS = /^(?:AskUserQuestion|ExitPlanMode|request_user_input)$/;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const isJson = (line: string) => { try { JSON.parse(line); return true; } catch { return false; } };

/** One agent's chat as text: the developer's messages, the agent's, and what each asked through a tool. */
export async function readChat(path: string, budget: number, limits?: { line: number; file: number }): Promise<Chat> {
  const said: Said[] = [], missing: Chat["missing"] = [];
  let size = 0, startedAt: string | null = null, tools = 0, longTools = 0, long = 0, broken = 0, cut = 0, dropped = 0, droppedDeveloper = 0, hooks = 0;
  const asks = new Set<string>(), most = Math.min(MESSAGE_CHARS, Math.max(SYSTEM_CHARS + 1, budget));
  const evict = () => {
    while (size > budget && said.length > 1) {
      // The oldest agent text goes first; the developer's words only when nothing else is left.
      let at = said.findIndex(s => !s.developer);
      if (at < 0 || at === said.length - 1) at = 0;
      const [gone] = said.splice(at, 1);
      size -= gone!.text.length; if (gone!.developer) droppedDeveloper++; else dropped++;
    }
  };
  const add = (who: string, at: string | null, raw: string, developer: boolean, max = most) => {
    const text = raw.trim(); if (!text) return;
    // Both ends of a message past the cap: an ask is usually at one of them. The cut still counts.
    const kept = text.length <= max ? text : max > 2_000 ? `${text.slice(0, max / 2)}\n[… ${text.length - max} characters left out …]\n${text.slice(-max / 2)}` : clipText(text, max);
    if (text.length > max && max !== SYSTEM_CHARS) cut++;
    said.push({ who, at, text: kept, developer }); size += kept.length; evict();
  };
  const whole = await streamLines(path, {
    // Routine only when it is known to hold nothing but tool output, and not the answer to a question the agent asked.
    long: (head, spoken, answers) => {
      const answered = asks.size > 0 && (answers.length ? answers.some(id => asks.has(id)) : TOOL_OUTPUT.test(head));
      if (TOOL_LINE.test(head) && !spoken && !answered) longTools++; else long++;
    },
    line: line => {
      const at = /"timestamp":"([^"]{10,40})"/.exec(line)?.[1] ?? null;
      if (at && !startedAt) startedAt = at;
      const start = line.slice(0, 1);
      if (start !== "{" || !line.trimEnd().endsWith("}")) { if (line.trim()) broken++; return; }
      const items = parseLine(line);
      // It also gives nothing for a record with nothing to show, which is no gap; a record that isn't JSON is one.
      if (!items.length && !isJson(line)) { broken++; return; }
      if (/AskUserQuestion|ExitPlanMode|request_user_input/.test(line) || [...asks].some(id => line.includes(id))) for (const a of askParts(line)) {
        if (a.answer === undefined) { asks.add(a.id); add("Agent, asking the developer", at, a.text, false); }
        else if (asks.delete(a.id)) add("Developer, answering", at, a.answer, true);
      }
      for (const i of items) {
        if (i.type === "tool_call") { tools++; continue; }
        if (i.type === "assistant_message") { add("Agent", at, i.text ?? "", false); continue; }
        const s = messageSender(i.text ?? "");
        if (s.kind === "developer" || s.kind === "overseer-forward") add(s.kind === "developer" ? "Developer" : "Developer, through the Assistant", at, s.text, true);
        else if (s.kind === "follow-up" && s.what === "answer") add("Developer, answering in Follow-up", at, s.text, true);
        else if (s.kind === "follow-up" && s.what === "hook") hooks++;
        else if (s.kind === "agent") add(senderLabel(s) ?? "Another agent", at, s.text, false);
        else add(senderLabel(s) ?? "System", at, s.text, false, SYSTEM_CHARS);
      }
    },
  }, limits);
  const miss = (n: number, line: string, gap: boolean) => { if (n) missing.push({ line, gap }); };
  miss(whole ? 0 : 1, "The chat is too long: its end wasn't read", true);
  miss(droppedDeveloper, `${plural(droppedDeveloper, "older message", "older messages")} from the developer left out for length`, true);
  miss(dropped, `${plural(dropped, "older message", "older messages")} from the agent left out for length`, true);
  miss(cut, `${plural(cut, "long message", "long messages")} cut in the middle`, true);
  miss(long, `${plural(long, "message", "messages")} too large to read`, true);
  miss(broken, `${plural(broken, "line", "lines")} of the chat couldn't be read`, true);
  miss(said.length ? 0 : 1, "The chat has no messages Follow-up can read", true);
  miss(tools + longTools, `${plural(tools + longTools, "tool call or output", "tool calls and outputs")} not shown`, false);
  miss(hooks, `${plural(hooks, "Follow-up reminder", "Follow-up reminders")} not shown`, false);
  return { said, missing, startedAt };
}

/** Questions an agent asked through its harness's own tool, and the answers they got. */
type AskPart = { id: string; text: string; answer?: undefined } | { id: string; text?: undefined; answer: string };
function askParts(line: string): AskPart[] {
  let j: any; try { j = JSON.parse(line); } catch { return []; }
  const text = (v: unknown) => typeof v === "string" ? v : JSON.stringify(v ?? "");
  const p = j?.payload;
  if (p?.type === "function_call" && ASKS.test(p.name)) return [{ id: String(p.call_id), text: text(p.arguments) }];
  if (p?.type === "function_call_output") return [{ id: String(p.call_id), answer: text(p.output) }];
  const content = j?.message?.content;
  if (!Array.isArray(content)) return [];
  return content.flatMap((c: any): AskPart[] => c?.type === "tool_use" && ASKS.test(c.name) ? [{ id: String(c.id), text: text(c.input) }]
    : c?.type === "tool_result" ? [{ id: String(c.tool_use_id), answer: Array.isArray(c.content) ? c.content.map((x: any) => x?.text ?? "").join("\n") : text(c.content) }] : []);
}

// ---------- git ----------

export type GitFacts = {
  head: string | null; branch: string | null; commits: string[]; ignored: string[]; ignoredMore: number;
  /** Of every ignored file, listed above or not, down to the names inside ignored folders: archiving deletes them with the worktree. */
  ignoredPrint: string;
  /** Ignored folders whose files weren't all checked, now or already for the verdict (`listIgnored`). */
  unlisted: string[];
  /** `.mcp.json` differs from its committed copy: the diff, and the file itself to put back if the workspace stays. */
  mcp: { diff: string; content: string; path: string } | null;
  failed: boolean;
};
export async function gitFacts(cwds: readonly string[], opts: { git?: GitRun; limits?: IgnoredLimits; /** Folders the verdict already couldn't check: left out again, so the rest compares. */ known?: readonly string[] } = {}): Promise<GitFacts> {
  const git = opts.git ?? runGit;
  const none: GitFacts = { head: null, branch: null, commits: [], ignored: [], ignoredMore: 0, ignoredPrint: "", unlisted: [], mcp: null, failed: false };
  let cwd: string | null = null;
  for (const c of cwds) if (await stat(c).then(s => s.isDirectory(), () => false)) { cwd = c; break; }
  if (!cwd) return { ...none, failed: true };
  let top: string;
  try { top = (await git(cwd, ["rev-parse", "--show-toplevel"])).trim(); } catch { return none; }
  try {
    const head = (await git(top, ["rev-parse", "HEAD"])).trim(), branch = (await git(top, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
    const status = await git(top, ["status", "--porcelain=v1", "-z", "--untracked-files=normal", "--", MCP_CONFIG]);
    const path = join(top, MCP_CONFIG);
    const mcp = status ? { diff: status.startsWith("??") ? "(not in git)" : await git(top, ["diff", "HEAD", "--", MCP_CONFIG]), content: await readFile(path, "utf8").catch(() => ""), path } : null;
    const commits = (await git(top, ["log", "-15", "--format=%h %cs %s"])).split("\n").filter(Boolean);
    const all = (await git(top, ["status", "--porcelain=v1", "-z", "--ignored", "--untracked-files=normal"])).split("\0").filter(l => l.startsWith("!! ")).map(l => l.slice(3)).filter(l => !/(?:^|\/)node_modules\/$/.test(l));
    const known = (opts.known ?? []).filter(f => all.includes(f)), inside = await listIgnored(top, all, opts.limits, known);
    return { head, branch, commits, ignored: all.slice(0, IGNORED_MAX), ignoredMore: Math.max(0, all.length - IGNORED_MAX), ignoredPrint: inside.print, unlisted: [...known, ...inside.unlisted], mcp, failed: false };
  } catch { return { ...none, failed: true }; }
}
/** For one ignored folder's names, and for all of a workspace's folders together (server CPU and disk are shared). */
export type IgnoredLimits = { names: number; ms: number };
export const IGNORED_LIMITS: IgnoredLimits = { names: 50_000, ms: 4_000 };
/** Folders that only hold installed packages: an install brings them back, and one can be a million files. */
const PACKAGES = new Set(["node_modules", "bower_components", "jspm_packages", "site-packages", "__pypackages__", ".pnpm-store", "Pods", ".tox", ".nox"]);
/** Files that say the same of their folder: a Python environment, and Composer's and Go's `vendor`. */
const PACKAGE_MARKS: Record<string, RegExp> = { "pyvenv.cfg": /./, "autoload.php": /^vendor$/, "modules.txt": /^vendor$/ };
/** The first bytes of a CACHEDIR.TAG (bford.info/cachedir): its folder is a cache its tool makes again (Cargo's target, pytest's). */
const CACHE_TAG = "Signature: 8a477f597d28d172789f06886806bc55";

/**
 * The names git ignores in a checkout, folders walked: git lists a wholly ignored folder as one entry, so a report written
 * into one would be deleted unseen. Names only, no contents: a build that writes the same files again changes nothing.
 * Folders of installed packages and tagged caches are one name each, links aren't followed. A folder past a limit, or that
 * can't be read, is `unlisted`: never taken as unchanged.
 */
export async function listIgnored(top: string, entries: readonly string[], limits: IgnoredLimits = IGNORED_LIMITS, skip: readonly string[] = []): Promise<{ print: string; unlisted: string[] }> {
  const until = performance.now() + limits.ms, all = createHash("sha256"), unlisted: string[] = [];
  for (const entry of [...entries].sort()) {
    all.update(`${entry}\0`);
    if (!entry.endsWith("/") || skip.includes(entry)) continue;
    const one = await walkNames(join(top, entry), limits.names, until).catch(() => null);
    if (one === null) unlisted.push(entry); else all.update(`${one}\0`);
  }
  return { print: all.digest("hex").slice(0, 24), unlisted };
}
/** Every name under a folder as one print; null past `most` names or `until`. */
async function walkNames(root: string, most: number, until: number): Promise<string | null> {
  const out = createHash("sha256"), todo = [root];
  let left = most;
  while (todo.length) {
    const dir = todo.pop()!, name = basename(dir);
    if (performance.now() >= until) return null;
    if (PACKAGES.has(name)) continue;
    const files: string[] = [], folders: string[] = [];
    for await (const e of await opendir(dir, { bufferSize: 512 })) {
      if (--left < 0) return null;
      (e.isDirectory() ? folders : files).push(e.name);
    }
    if (files.some(f => PACKAGE_MARKS[f]?.test(name)) || files.includes("CACHEDIR.TAG") && (await readFile(join(dir, "CACHEDIR.TAG"), "utf8")).startsWith(CACHE_TAG)) { out.update(`${dir.slice(root.length)}\0=\0`); continue; }
    out.update(`${dir.slice(root.length)}\0${files.sort().join("\0")}\0/${folders.sort().join("\0")}\0`);
    // A repository inside: its files count, not git's own.
    for (const f of folders) if (f !== ".git") todo.push(join(dir, f));
  }
  return out.digest("hex");
}

/** Git's own lines around a diff of this one file, and one JSON token: a key, a value, a word or punctuation. */
const DIFF_HEAD = /^(?:diff --git a\/\.mcp\.json b\/\.mcp\.json|index [0-9a-f]+\.\.[0-9a-f]+(?: \d+)?|--- (?:a\/\.mcp\.json|\/dev\/null)|\+\+\+ (?:b\/\.mcp\.json|\/dev\/null)|\\ No newline at end of file|\(not in git\)|)$/;
const JSON_TOKEN = /("[^"\\]*(?:\\.[^"\\]*)*")(\s*:)?|-?\d[\d.eE+-]*(?=[\s,\]}]|$)|(?:true|false|null)(?=[\s,\]}]|$)|[{}[\],\s]/y;
/**
 * An MCP config's diff for the reviewer (`mcp-values-hidden`): keys and shape stay, every other string and number goes,
 * whatever the layout (a value can hold a token). A line that isn't JSON tokens from end to end (a cut string, a comment)
 * can't be read safely, so all of it goes; so does the file's text git repeats after a hunk's `@@`.
 */
export const maskMcp = (diff: string) => diff.split("\n").map(line => {
  if (DIFF_HEAD.test(line)) return line;
  const hunk = /^@@ [-+\d, ]+ @@/.exec(line);
  if (hunk) return hunk[0];
  const sign = /^[+\- ]/.exec(line)?.[0] ?? "";
  let out = sign;
  for (JSON_TOKEN.lastIndex = sign.length; JSON_TOKEN.lastIndex < line.length;) {
    const m = JSON_TOKEN.exec(line);
    if (!m) { JSON_TOKEN.lastIndex = 0; return `${sign}\u2026`; }
    out += m[2] ? m[0] : m[1] ? '"\u2026"' : /^[-\d]/.test(m[0]) ? "\u2026" : m[0];
  }
  JSON_TOKEN.lastIndex = 0;
  return out;
}).join("\n");

// ---------- what the verdict saw ----------

const print = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 24);
/** Where an agent's chat is on disk (null: there is none). It throws when Paseo can't be asked, and nothing is judged then. */
export type Locate = (agentId: string) => Promise<string | null>;
/** The real one: the agent's record as Paseo has it, in its provider's own home when a custom provider has one. Loads no agent. */
export const chatFile = (recordOf: (agentId: string) => Promise<AgentRecordLite | null>): Locate => async agentId => {
  const record = await recordOf(agentId);
  if (!record) return null;
  const env = providerKind(record.provider)?.env ?? {};
  return transcriptFile({ ...record, provider: baseProvider(record.provider) }, { ...(env.CLAUDE_CONFIG_DIR ? { claude: env.CLAUDE_CONFIG_DIR } : {}), ...(env.CODEX_HOME ? { codex: env.CODEX_HOME } : {}) });
};
export async function seenNow(w: Workspace, agents: readonly Agent[], git: FinishGit, facts: GitFacts, locate: Locate): Promise<Seen> {
  const chats: unknown[] = [];
  for (const id of chatIds(w, agents)) {
    const file = await locate(id);
    const a = agents.find(x => x.id === id);
    chats.push([id, a?.lastUserMessageAt ?? null, file ? await stat(file).then(s => s.size, () => -1) : null]);
  }
  return {
    chats: print(chats), prs: print(w.prs.map(p => [p.key, prState(p), p.snapshot?.mergedAt ?? null]).sort()),
    tasks: print(w.obligations.map(o => [o.id, o.status, o.title]).sort()), questions: print((w.questions ?? []).map(q => [q.id, !!q.answer, !!q.closed]).sort()),
    git: print([facts.head, git.state, git.changed, git.unpushed, git.stash, !!git.noGit]), ignored: facts.ignoredPrint, unlisted: facts.unlisted, mcp: print(facts.mcp ? [facts.mcp.diff, facts.mcp.content] : null),
  };
}
const childOf = (a: Agent) => a.parentAgentId ?? a.labels?.["paseo.parent-agent-id"] ?? null;
/** Every agent whose chat counts: the ones Paseo lists, plus the main agent and contributors Follow-up remembers. */
export const chatIds = (w: Workspace, agents: readonly Agent[]): string[] => [...new Set([w.mainAgentId, ...(w.contributorAgentIds ?? []), ...agents.map(a => a.id)].filter((x): x is string => !!x))].sort();

// ---------- the text ----------

/** The size of a workspace's chats on disk: a cheap stand-in for its digest's, to read the short ones first. */
export async function chatBytes(w: Workspace, agents: readonly Agent[], locate: Locate): Promise<number> {
  let n = 0;
  for (const id of chatIds(w, agents)) { const file = await locate(id).catch(() => null); if (file) n += await stat(file).then(s => s.size, () => 0); }
  return n;
}

export type Digest = { text: string; /** Why this workspace can't be Proven whatever the reviewer says, or null. */ gap: string | null };
const list = (lines: string[]) => lines.length ? lines.map(l => `- ${l}`) : ["- Nothing"];
const quote = (text: string) => text.split("\n").map(l => `> ${l}`).join("\n");

export async function writeDigest(o: { w: Workspace; title: string; agents: readonly Agent[]; git: FinishGit; facts: GitFacts; locate: Locate; limits?: { line: number; file: number }; chars?: number }): Promise<Digest> {
  const { w, facts } = o;
  const out: string[] = [], missing: { line: string; gap: boolean }[] = [], chats: string[] = [];
  const ids = chatIds(w, o.agents), roots = ids.filter(id => { const a = o.agents.find(x => x.id === id); return !a || !childOf(a) || !ids.includes(childOf(a)!); });
  const budget = Math.floor((o.chars ?? WORKSPACE_CHARS) / Math.max(1, roots.length)), helper = Math.min(12_000, Math.floor(HELPERS_CHARS / Math.max(1, ids.length - roots.length)));
  const listed: string[] = [];
  for (const id of ids) {
    const a = o.agents.find(x => x.id === id), main = id === w.mainAgentId, child = !roots.includes(id);
    const name = `${a?.title?.trim() || id}${main ? " (main agent)" : child ? " (helper of another agent here)" : ""}`;
    // Never the error's own words: one about an MCP server can quote its command line, keys included (`mcp-values-hidden`).
    listed.push(`- ${clipText(name, 150)}: ${a ? a.status : "archived or gone from Paseo's list"}${a?.lastError ? ", its last turn ended in an error" : ""}`);
    const file = await o.locate(id);
    if (!file) { missing.push({ line: `Chat of ${name}: not found on disk`, gap: !child }); continue; }
    const chat = await readChat(file, child ? helper : budget, o.limits).catch((): Chat => ({ said: [], missing: [{ line: "couldn't be read", gap: true }], startedAt: null }));
    // A helper reports to its own agent, so what is cut from its chat hides no ask of the developer's.
    for (const m of chat.missing) missing.push({ line: `Chat of ${name}: ${m.line.charAt(0).toLowerCase()}${m.line.slice(1)}`, gap: m.gap && !child });
    if (!child && a && chat.startedAt && Date.parse(chat.startedAt) - Date.parse(a.createdAt) > 3_600_000) missing.push({ line: `Chat of ${name}: starts more than an hour after the agent did, so an earlier part may be missing`, gap: true });
    chats.push(`## Chat of ${name}`, "", ...chat.said.flatMap(s => [`**${s.who}**${s.at ? ` · ${s.at.slice(0, 16).replace("T", " ")}` : ""}`, quote(s.text), ""]));
  }
  if (!roots.length) missing.push({ line: "No agent chat is known for this workspace", gap: true });
  if (facts.failed) missing.push({ line: "Git's details couldn't be read", gap: true });
  if (facts.unlisted.length) missing.push({ line: uncheckedLine(facts.unlisted), gap: true });
  if (facts.ignoredMore) missing.push({ line: `${facts.ignoredMore} more ignored files not listed`, gap: false });
  out.push(`# ${clipText(o.title, 200)}`, "", `id: ${w.id}`, "", "## What Follow-up left out", "", ...list(missing.filter(m => m.gap).map(m => `${m.line} (this alone rules out proven)`)), "",
    "Also left out, and no reason against proven:", ...list(missing.filter(m => !m.gap).map(m => m.line)), "",
    "## Facts Follow-up read", "", "Agents:", ...listed, "", "Pull requests:",
    ...(w.prs.length ? w.prs.map(p => `- ${p.key} ${finishedPr(p) ? prState(p) : `${prState(p)} (not finished)`}${p.snapshot?.mergedAt ? ` ${p.snapshot.mergedAt.slice(0, 16)}` : ""}: ${clipText(p.snapshot?.title ?? "", 200)}`) : ["- none"]), "", "Tasks:",
    ...(w.obligations.length ? w.obligations.map(t => `- ${t.id} ${t.status}: ${clipText(t.title, 300)}${t.evidence ? ` (evidence: ${clipText(t.evidence, 400)})` : ""}`) : ["- none"]), "", "Questions to the developer:",
    ...((w.questions ?? []).length ? w.questions!.map(q => `- ${q.id} ${finishedQuestion(q) ? "settled" : "open"}: ${clipText(q.title, 300)}`) : ["- none"]), "", "Git:",
    ...(o.git.noGit ? ["- not a git checkout; the folder stays when the workspace is archived"] : [`- branch ${facts.branch ?? "unknown"}, nothing uncommitted, every commit pushed or covered by a merged pull request, no stash`]),
    ...(facts.commits.length ? ["- newest commits:", ...facts.commits.map(c => `  - ${clipText(c, 200)}`)] : []),
    ...(facts.ignored.length ? ["- files git ignores, deleted with the worktree:", ...facts.ignored.map(f => `  - ${clipText(f, 200)}`)] : []),
    ...(facts.mcp ? ["- .mcp.json has an uncommitted edit (values hidden). Archiving drops it:", quote(clipText(maskMcp(facts.mcp.diff), 6_000))] : []), "", ...chats);
  return { text: `${out.join("\n")}\n`, gap: missing.find(m => m.gap)?.line ?? null };
}
