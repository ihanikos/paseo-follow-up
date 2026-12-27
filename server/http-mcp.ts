import { constants, open, type FileHandle } from "node:fs/promises";
import { matchRecipe, parseReadTools, type ReadTool } from "../shared/brief-sources";
import { linearData } from "./linear-agent";
import { isWriteShaped } from "../shared/source-hosts";
import { mcpEndpointProblem, type McpEndpoint } from "../shared/http-mcp";

/**
 * The HTTP MCP host (sources-need-no-proxy, docs/morning-brief.md#sources): Follow-up's outside reads from one MCP
 * endpoint the developer configured (Settings → Connections → Another source, or `set_compass` `inputs.endpoint`), spoken to
 * in the worker over MCP's Streamable HTTP transport: initialize, `tools/list`, `tools/call`. No agent, no CLI, no
 * process per read. An aggregating endpoint (`<server>__<tool>` like mcpproxy's `/mcp/all`, or `<server>_<tool>`)
 * shows each server as its own source; a plain server's tools belong to one source, `endpoint` (`listedReadTools`).
 *
 * Read-only, like every host: a tool whose `readOnlyHint` is false is never listed, and a write-shaped name is never
 * called (SourceDirectory.read refuses it first, and so does `call`).
 *
 * The key: a file path in settings, never the key. The file must be a regular file (no link) that only its owner can
 * read or write (mode 0600 or 0400); it is opened once without following a link, checked and read through that one
 * open file, when a session opens, and kept only in this object's memory. No log, error or settings view carries it
 * (an endpoint's own error that echoes it has it replaced).
 *
 * A key goes only to the URL that was checked: a redirect is never followed (a 3xx is an error), and a session (its
 * key) belongs to the one endpoint configuration it was opened for. One deadline bounds a whole listing or read, and
 * a reply is bounded in bytes while it streams; an SSE answer settles as soon as it arrives.
 */

export type HttpFetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal; redirect: "manual" }) => Promise<Response>;

/** The source name of a plain (non-aggregating) endpoint's tools. */
export const PLAIN_SERVER = "endpoint";
/** A reply bigger than this is refused (the CLI host's own bound). */
export const MAX_REPLY_BYTES = 8 * 1024 * 1024;
/** `tools/list` pages followed at most. */
export const MAX_LIST_PAGES = 20;
/** A listing's bound: a dead endpoint costs a discovery this much before the usual hosts serve. */
export const LIST_TIMEOUT_MS = 10_000;
const PROTOCOL = "2025-06-18";

/** The endpoint couldn't be reached or refused the request (not a tool's own error): reads fall back to the usual hosts. */
export class EndpointUnreachable extends Error {
  constructor(readonly reason: unknown) { super((reason as Error)?.message ?? String(reason)); this.name = "EndpointUnreachable"; }
}

/** The endpoint answered that this key isn't good there (401 or 403). */
export class EndpointRefused extends Error { constructor(status: number) { super(`The endpoint refused the key (HTTP ${status}).`); this.name = "EndpointRefused"; } }

export class KeyFileError extends Error { constructor(message: string) { super(message); this.name = "KeyFileError"; } }

/**
 * The key, read from its file: opened once without following a link (O_NOFOLLOW; O_NONBLOCK so a FIFO can't hang
 * it), then checked and read through that same open file, so nothing swapped in after the check is ever read.
 */
export async function readKeyFile(path: string): Promise<string> {
  let fh: FileHandle;
  try { fh = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (e) {
    const code = (e as { code?: string }).code;
    throw new KeyFileError(code === "ENOENT" ? "The key file doesn't exist." : code === "ELOOP" ? "The key file must be a regular file, not a link or a folder." : "The key file can't be read.");
  }
  let key: string;
  try {
    const st = await fh.stat();
    if (!st.isFile()) throw new KeyFileError("The key file must be a regular file, not a link or a folder.");
    if ((st.mode & 0o077) !== 0) throw new KeyFileError("The key file must be readable by its owner only (chmod 600).");
    if (typeof process.getuid === "function" && st.uid !== process.getuid()) throw new KeyFileError("The key file must belong to the user Paseo runs as.");
    if (st.size > 16 * 1024) throw new KeyFileError("The key file is too big to hold a key.");
    try { key = (await fh.readFile("utf8")).trim(); } catch { throw new KeyFileError("The key file can't be read."); }
  } finally { await fh.close().catch(() => undefined); }
  if (!key) throw new KeyFileError("The key file is empty.");
  if (/[\r\n\0]/.test(key)) throw new KeyFileError("The key file must hold one line.");
  return key;
}

/** One JSON-RPC message out of a Streamable HTTP reply: plain JSON, or the SSE stream's message with this id. */
type Reply = { result?: unknown; error?: { message?: string } };
const pickReply = (m: unknown, id: number) => (m && typeof m === "object" && (m as { id?: unknown }).id === id ? m as Reply : null);
/** One SSE event's JSON-RPC answer with this id, or null. */
function sseEvent(event: string, id: number): Reply | null {
  const data = event.split(/\r?\n/).filter(l => l.startsWith("data:")).map(l => l.slice(5).replace(/^ /, "")).join("\n");
  if (!data) return null;
  try { return pickReply(JSON.parse(data), id); } catch { return null; }
}
export function replyMessage(contentType: string, body: string, id: number): Reply {
  const pick = (m: unknown) => pickReply(m, id);
  if (/text\/event-stream/i.test(contentType)) {
    for (const event of body.split(/\r?\n\r?\n/)) { const m = sseEvent(event, id); if (m) return m; }
    throw new Error("The endpoint's reply had no answer to the request.");
  }
  const parsed = JSON.parse(body) as unknown;
  const m = Array.isArray(parsed) ? parsed.map(pick).find(Boolean) : pick(parsed);
  if (!m) throw new Error("The endpoint's reply had no answer to the request.");
  return m;
}

/** A listed tool: the source it belongs to, and the name to call it by. */
type Listed = { tool: ReadTool; wire: string };

/**
 * `tools/list` → read tools. Each tool's `_meta` (`paseo-mcp-proxy/server`, `paseo-mcp-proxy/tool`) names its
 * server and upstream name exactly when the endpoint gives it; without it, through both aggregating namings:
 * - `<server>__<tool>` (mcpproxy's `/mcp/all`): split at the first `__`; the endpoint's own unprefixed tools are
 *   skipped beside them.
 * - `<server>_<tool>` (one underscore, lowercased; a name that isn't `^[a-z][a-z0-9_]{0,63}$`, like a hyphenated
 *   server id, is normalized and ends in `_<hex>`): the split is ambiguous, so it is inferred (`singleSplit`).
 * - Neither: a plain server's tools, one source (`endpoint`).
 */
export function listedReadTools(tools: readonly unknown[]): Listed[] {
  const rows = tools.filter((t): t is Record<string, unknown> => !!t && typeof t === "object" && typeof (t as { name?: unknown }).name === "string");
  const aggregating = rows.some(t => /^[^_].*?__./.test(t.name as string));
  const named: { row: Record<string, unknown>; server: string; name: string }[] = [];
  // The endpoint says each tool's server and upstream name in `_meta`: exact, so it wins; its own tools (no `_meta`) are skipped.
  if (rows.some(t => metaOf(t))) {
    for (const t of rows) { const m = metaOf(t); if (m) named.push({ row: t, ...m }); }
  } else if (aggregating) {
    for (const t of rows) {
      const wire = (t.name as string).trim(); const at = wire.indexOf("__");
      if (at > 0 && at < wire.length - 2) named.push({ row: t, server: wire.slice(0, at), name: wire.slice(at + 2) });
    }
  } else named.push(...singleSplit(rows));
  const out: Listed[] = [];
  const seen = new Set<string>();
  for (const { row, server, name } of named) {
    if (isWriteShaped(name) || isWriteShaped(row.name as string) || seen.has(`${server}:${name}`)) continue;
    // parseReadTools drops readOnlyHint false and keeps the schema's shape, the mcpproxy host's own rules.
    const [tool] = parseReadTools(JSON.stringify([{ ...row, server_name: server, name }]));
    if (tool) { seen.add(`${server}:${name}`); out.push({ tool, wire: (row.name as string).trim() }); }
  }
  return out;
}

/** The `_meta` keys an endpoint names a tool's server and upstream tool by (the MCP Proxy plugin's endpoint). */
export const META_SERVER = "paseo-mcp-proxy/server", META_TOOL = "paseo-mcp-proxy/tool";
function metaOf(t: Record<string, unknown>): { server: string; name: string } | null {
  const m = t._meta as Record<string, unknown> | undefined;
  const server = typeof m?.[META_SERVER] === "string" ? (m[META_SERVER] as string).trim() : "";
  const name = typeof m?.[META_TOOL] === "string" ? (m[META_TOOL] as string).trim() : "";
  return server && name && server.length <= 200 && name.length <= 200 ? { server, name } : null;
}

const HASHED = /_[0-9a-f]{1,8}$/;
/** Segment prefixes a single-underscore name is tried under (`acme`, `acme_chat`, `acme_chat_search`), at most four segments. */
const PREFIX_SEGMENTS = 4;

/**
 * One-underscore names: which prefix is the server. Every prefix of up to PREFIX_SEGMENTS segments that two tools (or
 * one tool with a recipe fit) share is a candidate; its tools' remainders (the `_<hex>` suffix dropped when every one
 * of them carries it: a normalized server id hashes all its tools) are matched against the recipes. Candidates that
 * fit a recipe claim their tools, longest prefix first; the rest group under their first segment. When nothing fits a
 * recipe, the endpoint is read as one plain server (`endpoint`) with its names as they are, as before.
 */
export function singleSplit(rows: readonly Record<string, unknown>[]): { row: Record<string, unknown>; server: string; name: string }[] {
  const names = rows.map(r => (r.name as string).trim());
  // Each prefix's tools, gathered in the one pass over the names (linear: no rescan of every name per prefix).
  const members = new Map<string, number[]>();
  names.forEach((n, i) => {
    const seg = n.split("_");
    for (let k = 1; k < Math.min(seg.length, PREFIX_SEGMENTS + 1); k++) {
      const prefix = seg.slice(0, k).join("_");
      let idx = members.get(prefix); if (!idx) members.set(prefix, idx = []);
      if (n.length > prefix.length + 1) idx.push(i);
    }
  });
  const remainders = (prefix: string, idx: number[]) => {
    const rest = idx.map(i => names[i].slice(prefix.length + 1));
    return rest.length && rest.every(r => HASHED.test(r) && r.replace(HASHED, "")) ? rest.map(r => r.replace(HASHED, "")) : rest;
  };
  const fit = [...members].map(([prefix, idx]) => {
    const rest = remainders(prefix, idx);
    const tools: ReadTool[] = idx.map((i, j) => ({ ...(parseReadTools(JSON.stringify([{ ...rows[i], server_name: prefix, name: rest[j] }]))[0] ?? { server: prefix, name: rest[j], description: "", props: [], required: [] }) }));
    return { prefix, idx, rest, recipe: matchRecipe(tools) };
  }).filter(c => c.recipe).sort((a, b) => b.prefix.length - a.prefix.length);
  if (!fit.length) return rows.map((row, i) => ({ row, server: PLAIN_SERVER, name: names[i] }));
  const claimed = new Map<number, { server: string; name: string }>();
  for (const c of fit) {
    if (c.idx.some(i => claimed.has(i))) continue;
    c.idx.forEach((i, j) => claimed.set(i, { server: c.prefix, name: c.rest[j] }));
  }
  return rows.map((row, i) => {
    const got = claimed.get(i);
    if (got) return { row, ...got };
    const at = names[i].indexOf("_");
    return at > 0 ? { row, server: names[i].slice(0, at), name: names[i].slice(at + 1) } : { row, server: PLAIN_SERVER, name: names[i] };
  });
}

/**
 * A tool's reply as text: its text blocks; an error result throws its first line (mcpproxy's map[] wrapping undone),
 * the key replaced before the line is cut (`errorLine`).
 */
export function callText(result: unknown, key = ""): string {
  const r = (result ?? {}) as { content?: { type?: string; text?: string }[]; isError?: boolean; structuredContent?: unknown };
  const text = (r.content ?? []).map(b => b?.text ?? "").join("\n");
  if (r.isError) throw new Error(errorLine(text.split("\n").find(l => l.trim()) ?? "The tool returned an error.", key));
  const linear = linearData(r.structuredContent);
  if (linear) return linear;
  const wrapped = /^\[map\[text:([\s\S]*) type:text\]\]$/.exec(text.trim());
  if (wrapped) return wrapped[1];
  return text || (r.structuredContent !== undefined ? JSON.stringify(r.structuredContent) : "");
}

type Session = { id: string | null; key: string; for: string };

export class HttpMcpHost {
  private session: Session | null = null;
  /** A session being opened, and the configuration it is for: a request for another configuration never waits on it. */
  private opening: { for: string; p: Promise<Session> } | null = null;
  private nextId = 1;
  private wire = new Map<string, string>();
  /** Requests sent, for tests. */
  requests = 0;
  constructor(private config: () => Promise<McpEndpoint | null>, private fetcher: HttpFetch = (url, init) => fetch(url, init), private listTimeoutMs = LIST_TIMEOUT_MS, private readKey: (path: string) => Promise<string> = readKeyFile) {}

  /** The endpoint in use (null when none is set or it is invalid). */
  async endpoint(): Promise<McpEndpoint | null> {
    const c = await this.config();
    return c && !mcpEndpointProblem(c) ? c : null;
  }

  private headers(c: McpEndpoint, key: string, sessionId: string | null): Record<string, string> {
    const h: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": PROTOCOL };
    h[c.header.toLowerCase()] = c.header.toLowerCase() === "authorization" ? `Bearer ${key}` : key;
    if (sessionId) h["mcp-session-id"] = sessionId;
    return h;
  }

  /** One POST carrying the key: only to the checked URL (a redirect is an error, never followed), within the deadline. */
  private async post(c: McpEndpoint, key: string, sessionId: string | null, message: object, deadline: number): Promise<Response> {
    this.requests++;
    const res = await this.fetcher(c.url, { method: "POST", headers: this.headers(c, key, sessionId), body: JSON.stringify(message), signal: deadlineSignal(deadline), redirect: "manual" });
    if ((res.status >= 300 && res.status < 400) || res.type === "opaqueredirect") {
      await res.body?.cancel().catch(() => undefined);
      throw new Error(`The endpoint answered with a redirect (HTTP ${res.status || "3xx"}); Follow-up never sends the key to another address. Set the URL it redirects to.`);
    }
    return res;
  }

  private async open(c: McpEndpoint, deadline: number): Promise<Session> {
    const key = await this.readKey(c.keyFile);
    try {
      const id = this.nextId++;
      const res = await this.post(c, key, null, { jsonrpc: "2.0", id, method: "initialize", params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "paseo-follow-up", version: "1" } } }, deadline);
      const m = await readReply(res, id);
      if (m.error) throw new Error(`The endpoint refused to start a session: ${errorLine(m.error.message, key)}`);
      const sessionId = res.headers.get("mcp-session-id");
      // The initialized notification: a 202 with no body; its failure doesn't stop a stateless endpoint.
      await this.post(c, key, sessionId, { jsonrpc: "2.0", method: "notifications/initialized" }, deadline).then(r => r.body?.cancel()).catch(() => undefined);
      return { id: sessionId, key, for: sig(c) };
    } catch (e) { throw redact(e, key); }
  }

  /** The session for this configuration: the open one, the one being opened for it, or a new one (never another configuration's). */
  private sessionFor(c: McpEndpoint, deadline: number): Promise<Session> {
    const k = sig(c);
    if (this.session?.for === k) return Promise.resolve(this.session);
    if (this.opening?.for !== k) {
      const p: Promise<Session> = this.open(c, deadline)
        .then(s => { if (this.opening?.p === p) this.session = s; return s; })
        .finally(() => { if (this.opening?.p === p) this.opening = null; });
      this.opening = { for: k, p };
    }
    return byDeadline(this.opening.p, deadline);
  }

  /**
   * One request on the session; a session the endpoint forgot (404) or a key that changed (401) opens a new one once.
   * `then` maps the result while the key is known, so no error out of here carries it.
   */
  private async request<R>(method: string, params: object, deadline: number, then: (result: unknown, key: string) => R): Promise<R> {
    const c = await this.endpoint();
    if (!c) throw new Error("No MCP endpoint is set.");
    for (let attempt = 0; ; attempt++) {
      const s = await this.sessionFor(c, deadline);
      try {
        const id = this.nextId++;
        const res = await this.post(c, s.key, s.id, { jsonrpc: "2.0", id, method, params }, deadline);
        if ((res.status === 404 || res.status === 401) && attempt === 0) { await res.body?.cancel(); if (this.session === s) this.session = null; continue; }
        const m = await readReply(res, id);
        if (m.error) throw new RpcError(errorLine(m.error.message, s.key) || "The endpoint returned an error.");
        return then(m.result, s.key);
      } catch (e) { throw redact(e, s.key); }
    }
  }

  /** Every read tool the endpoint lists (following `nextCursor`), within one deadline; a listing longer than MAX_LIST_PAGES fails. */
  async tools(timeoutMs = this.listTimeoutMs): Promise<ReadTool[]> {
    const deadline = Date.now() + timeoutMs;
    const all: unknown[] = [];
    let cursor: string | undefined;
    for (let page = 0; ; page++) {
      if (page === MAX_LIST_PAGES) throw new Error(`The endpoint's tool list runs past ${MAX_LIST_PAGES} pages, so Follow-up can't read all of it.`);
      const r = await this.request("tools/list", cursor ? { cursor } : {}, deadline, x => x) as { tools?: unknown[]; nextCursor?: unknown };
      all.push(...(r?.tools ?? []));
      cursor = typeof r?.nextCursor === "string" && r.nextCursor ? r.nextCursor : undefined;
      if (!cursor) break;
    }
    const listed = listedReadTools(all);
    this.wire = new Map(listed.map(l => [`${l.tool.server}:${l.tool.name}`, l.wire]));
    return listed.map(l => l.tool);
  }

  /** One read of a listed tool. */
  async call(server: string, tool: string, args: Record<string, unknown>, timeoutMs: number): Promise<string> {
    if (isWriteShaped(tool)) throw new Error(`${tool} changes things, so Follow-up never calls it.`);
    const wire = this.wire.get(`${server}:${tool}`);
    if (!wire) throw new Error(`${tool} isn't one of ${server}'s read tools.`);
    try { return await this.request("tools/call", { name: wire, arguments: args }, Date.now() + timeoutMs, (r, key) => { try { return callText(r, key); } catch (e) { throw new ToolError((e as Error).message); } }); }
    catch (e) { throw e instanceof RpcError || e instanceof ToolError ? e : new EndpointUnreachable(e); }
  }
}

/** AbortSignal.timeout (Node 17.3+; the project's lib types predate it) for what is left before `deadline`. */
const deadlineSignal = (deadline: number): AbortSignal => (AbortSignal as unknown as { timeout(ms: number): AbortSignal }).timeout(Math.max(1, deadline - Date.now()));
/** The endpoint answered, with a JSON-RPC error: its own words, not a reason to fall back. */
class RpcError extends Error {}
/** The tool answered with an error result: its own words, not a reason to fall back. */
class ToolError extends Error {}
/** The error with the key replaced, wherever an endpoint's words echoed it. */
function redact(e: unknown, key: string): unknown {
  if (key && e instanceof Error && e.message.includes(key)) e.message = e.message.split(key).join("[key]");
  return e;
}
const sig = (c: McpEndpoint) => JSON.stringify([c.url, c.keyFile, c.header]);
/**
 * An endpoint's words as one error line: the key replaced FIRST, then cut to 200 characters, so a key that crosses
 * the cut never leaves a part of itself behind. Every error text from an endpoint goes through here; `key` is required
 * so no path can skip it.
 */
function errorLine(s: unknown, key: string): string {
  const text = String(s ?? "");
  return (key ? text.split(key).join("[key]") : text).split("\n")[0].slice(0, 200);
}
/**
 * A shared opening, bounded by this caller's own deadline: a request waiting on a session another request is opening
 * gives up at its deadline (TimeoutError), not the opener's; the opening itself goes on for the request that started it.
 */
function byDeadline<T>(p: Promise<T>, deadline: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" })), Math.max(0, deadline - Date.now()));
    p.then(v => { clearTimeout(timer); resolve(v); }, e => { clearTimeout(timer); reject(e); });
  });
}

/**
 * The JSON-RPC answer to `id`: read in bounded byte chunks (the body is cancelled once it passes MAX_REPLY_BYTES, so
 * a chunked reply with no length is never buffered whole); an SSE stream settles as soon as its answer arrives, even
 * while the endpoint keeps the stream open.
 */
async function readReply(res: Response, id: number): Promise<Reply> {
  if (!res.ok) { await res.body?.cancel().catch(() => undefined); throw res.status === 401 || res.status === 403 ? new EndpointRefused(res.status) : new Error(`The endpoint answered HTTP ${res.status}.`); }
  const contentType = res.headers.get("content-type") ?? "";
  if (Number(res.headers.get("content-length") ?? 0) > MAX_REPLY_BYTES) { await res.body?.cancel().catch(() => undefined); throw new Error("The endpoint's reply is too big."); }
  const sse = /text\/event-stream/i.test(contentType);
  const reader = res.body?.getReader();
  let text = "";
  if (reader) {
    const decoder = new TextDecoder();
    let bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > MAX_REPLY_BYTES) throw new Error("The endpoint's reply is too big.");
        text += decoder.decode(value, { stream: true });
        if (sse) {
          for (let end = /\r?\n\r?\n/.exec(text); end; end = /\r?\n\r?\n/.exec(text)) {
            const m = sseEvent(text.slice(0, end.index), id);
            text = text.slice(end.index + end[0].length);
            if (m) return m;
          }
        }
      }
      text += decoder.decode();
    } finally { await reader.cancel().catch(() => undefined); }
  }
  return replyMessage(contentType, text, id);
}
