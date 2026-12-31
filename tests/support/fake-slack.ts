// A local fake of Slack for tests (docs/channels.md#slack): the few Web API methods Follow-up calls and a Socket Mode
// WebSocket, on 127.0.0.1. No dependency: the WebSocket side is a minimal RFC 6455 server (text, ping, close).
// Every id, name and token here is invented; tests and CI never call the real Slack.
import { createHash, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import type { AddressInfo } from "node:net";

export const FAKE_TEAM = { id: "T0ACME0001", name: "Acme Example" };
export const FAKE_APP = "A0ACME0042";
export const FAKE_BOT_USER = "U0ACMEB0T1";
export const FAKE_DEVELOPER = "U0DANA0007";
export const FAKE_DM = "D0ACMEDM01";
export type Stored = { type: string; user: string; text: string; ts: string; thread_ts?: string; bot_id?: string; team?: string; [f: string]: unknown };

export type Call = { method: string; token: string | null; body: Record<string, unknown> };
type Socket = { id: string; send(json: unknown): void; close(code?: number): void; acks: string[]; closed: boolean };

export type FakeSlack = {
  base: string;
  appToken: string;
  botToken: string;
  calls: Call[];
  /** Sockets opened (closed ones included), newest last. */
  sockets: Socket[];
  open(): number;
  /** Envelope ids acked over any socket. */
  acks(): string[];
  /** Sends an envelope over the newest open socket; returns its envelope id. */
  push(type: "events_api" | "interactive" | "slash_commands", payload: Record<string, unknown>, over?: { envelope_id?: string; retry_attempt?: number }): string;
  /** A Socket Mode "disconnect" (Slack asks the client to reconnect). */
  disconnect(reason?: string): void;
  /** Revoke both tokens: every call then answers invalid_auth. */
  revoke(): void;
  /** The next `count` calls of `method` fail this way. */
  fail(method: string, how: { error?: string; status?: number; retryAfter?: number }, count?: number): void;
  /** Every answer to `method` waits this long (a check in progress); 0 ends it. */
  slow(method: string, ms: number): void;
  /** The next call to `method` waits for its answer until the returned function is called. */
  hold(method: string): () => void;
  /** The next `count` answers to `method` send their headers and half their body, then nothing. */
  stall(method: string, count?: number): void;
  /** Withhold the hello on new sockets (a socket that never comes up). */
  holdHello(on: boolean): void;
  posts(): Call[];
  /** What the developer writes in the DM: kept in its history, and sent to an open socket. With none open it only waits in the history. Returns its ts. */
  say(text: string, o?: { thread_ts?: string; user?: string; files?: unknown[] }): string;
  /** The DM's history, as conversations.history and conversations.replies read it. */
  dm: Stored[];
  /** Another app-level token that works too (a second app). */
  accept(appToken: string): void;
  /** Another bot token in the same workspace that works too: `userId` is its bot (a second app's, or this app's after a reinstall). */
  acceptBot(botToken: string, userId: string): void;
  /** What the bot token may do, as auth.test's x-oauth-scopes header says it. */
  scopes: string[];
  /** Host a file; returns its url_private_download. scope: false answers as an app without files:read (a sign-in page); lie: no content-length. */
  file(name: string, bytes: Uint8Array, o?: { type?: string; scope?: boolean; lie?: boolean }): string;
  close(): Promise<void>;
};

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function frame(text: string | Buffer, opcode = 0x1): Buffer {
  const data = typeof text === "string" ? Buffer.from(text) : text;
  const head = data.length < 126 ? Buffer.from([0x80 | opcode, data.length])
    : data.length < 65536 ? Buffer.from([0x80 | opcode, 126, data.length >> 8, data.length & 0xff])
      : (() => { const b = Buffer.alloc(10); b[0] = 0x80 | opcode; b[1] = 127; b.writeBigUInt64BE(BigInt(data.length), 2); return b; })();
  return Buffer.concat([head, data]);
}

/** Parses complete client frames (always masked) off `buffer`; returns the rest. */
function parse(buffer: Buffer, on: (opcode: number, data: Buffer) => void): Buffer {
  for (;;) {
    if (buffer.length < 2) return buffer;
    const opcode = buffer[0] & 0x0f;
    let len = buffer[1] & 0x7f, at = 2;
    if (len === 126) { if (buffer.length < 4) return buffer; len = buffer.readUInt16BE(2); at = 4; }
    else if (len === 127) { if (buffer.length < 10) return buffer; len = Number(buffer.readBigUInt64BE(2)); at = 10; }
    const masked = (buffer[1] & 0x80) !== 0;
    const need = at + (masked ? 4 : 0) + len;
    if (buffer.length < need) return buffer;
    const mask = masked ? buffer.subarray(at, at + 4) : null;
    const data = Buffer.from(buffer.subarray(at + (masked ? 4 : 0), need));
    if (mask) for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
    on(opcode, data);
    buffer = buffer.subarray(need);
  }
}

/** `port`: the port to take (a harness daemon is pointed at it before this starts); 0, the default, picks a free one. */
export async function fakeSlack({ port: wanted = 0 }: { port?: number } = {}): Promise<FakeSlack> {
  const appToken = `xapp-1-${FAKE_APP}-1111111111-${"f".repeat(40)}`;
  const botToken = `xoxb-1111111111-2222222222-${"a".repeat(24)}`;
  const calls: Call[] = [];
  const sockets: Socket[] = [];
  const failures = new Map<string, { how: { error?: string; status?: number; retryAfter?: number }; count: number }>();
  const appTokens = new Set([appToken]), botTokens = new Map([[botToken, FAKE_BOT_USER]]);
  const slowed = new Map<string, number>(), stalls = new Map<string, number>();
  const holds = new Map<string, Promise<void>[]>();
  let closing = false, revoked = false, hold = false, ts = 1_700_000_000, last = 0;
  const dm: Stored[] = [];
  /** Real times, each later than the one before. */
  const nextTs = () => { last = Math.max(last + 1, Date.now() * 1000); return `${Math.floor(last / 1e6)}.${String(last % 1e6).padStart(6, "0")}`; };
  const raw = new Set<Duplex>();
  const scopes = ["chat:write", "im:history", "files:read"];
  const files = new Map<string, { bytes: Buffer; type: string; scope: boolean; lie: boolean }>();

  const reply = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(JSON.stringify(body));
  };

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const method = (req.url ?? "").replace(/^\/api\//, "").split("?")[0];
    // A file Slack hosts (url_private_download): served with the bot token only, as Slack does with files:read.
    if (method.startsWith("files/")) {
      const name = method.slice("files/".length), token = (req.headers.authorization ?? "").replace(/^Bearer /, "") || null;
      calls.push({ method: `file:${name}`, token, body: {} });
      const file = files.get(name);
      if (!file) return reply(res, 404, { ok: false, error: "file_not_found" });
      if (revoked || token !== botToken || !file.scope) { res.writeHead(200, { "content-type": "text/html" }); res.end("<html>sign in</html>"); return; }
      res.writeHead(200, { "content-type": file.type, ...(file.lie ? {} : { "content-length": String(file.bytes.length) }) });
      res.end(file.bytes);
      return;
    }
    const token = (req.headers.authorization ?? "").replace(/^Bearer /, "") || null;
    let body: Record<string, unknown> = {};
    const said = Buffer.concat(chunks).toString("utf8");
    try { body = !chunks.length ? {} : String(req.headers["content-type"]).startsWith("application/x-www-form-urlencoded") ? Object.fromEntries(new URLSearchParams(said)) : JSON.parse(said); } catch { body = {}; }
    calls.push({ method, token, body });
    const wait = slowed.get(method);
    if (wait) await new Promise(resolve => setTimeout(resolve, wait));
    await holds.get(method)?.shift();
    const stalled = stalls.get(method) ?? 0;
    if (stalled > 0) { stalls.set(method, stalled - 1); res.writeHead(200, { "content-type": "application/json" }); res.write('{"ok":true,'); return; }
    const f = failures.get(method);
    if (f && f.count > 0) {
      f.count--;
      if (f.how.status) return reply(res, f.how.status, { ok: false, error: f.how.error ?? "ratelimited" }, f.how.retryAfter ? { "retry-after": String(f.how.retryAfter) } : {});
      return reply(res, 200, { ok: false, error: f.how.error ?? "internal_error" });
    }
    if (revoked || (!appTokens.has(token ?? "") && !botTokens.has(token ?? ""))) return reply(res, 200, { ok: false, error: "invalid_auth" });
    if (method === "apps.connections.open") {
      if (!appTokens.has(token ?? "")) return reply(res, 200, { ok: false, error: "not_allowed_token_type" });
      const port = (server.address() as AddressInfo).port;
      return reply(res, 200, { ok: true, url: `ws://127.0.0.1:${port}/link/?ticket=${randomUUID()}` });
    }
    if (!botTokens.has(token ?? "")) return reply(res, 200, { ok: false, error: "not_allowed_token_type" });
    if (method === "auth.test") return reply(res, 200, { ok: true, url: "https://acme-example.slack.invalid/", team: FAKE_TEAM.name, team_id: FAKE_TEAM.id, user: "follow-up", user_id: botTokens.get(token!), bot_id: "B0ACME0001", is_enterprise_install: false }, { "x-oauth-scopes": scopes.join(",") });
    if (method === "chat.postMessage") return reply(res, 200, { ok: true, channel: body.channel, ts: `${++ts}.000100`, message: { text: body.text, ts: `${ts}.000100` } });
    if (method === "conversations.history" || method === "conversations.replies") {
      const after = (m: Stored) => Number(m.ts) > Number(body.oldest ?? 0), root = String(body.ts ?? ""), replies = (of: string) => dm.filter(m => m.thread_ts === of && m.ts !== of);
      const all = method === "conversations.replies" ? [...dm.filter(m => m.ts === root), ...replies(root).filter(after)]
        : dm.filter(m => after(m) && (!m.thread_ts || m.thread_ts === m.ts)).reverse().map(m => { const r = replies(m.ts); return r.length ? { ...m, thread_ts: m.ts, reply_count: r.length } : m; });
      const from = Number(body.cursor ?? 0), more = from + 3 < all.length; // small pages, so paging is always run
      return reply(res, 200, { ok: true, messages: all.slice(from, from + 3), has_more: more, response_metadata: { next_cursor: more ? String(from + 3) : "" } });
    }
    if (method === "chat.update") return reply(res, 200, { ok: true, channel: body.channel, ts: body.ts, text: body.text });
    return reply(res, 200, { ok: false, error: "unknown_method" });
  });

  server.on("upgrade", (req: IncomingMessage, socket: Duplex) => {
    // A socket that arrives while the fake closes would keep the server open for good.
    if (closing) { socket.destroy(); return; }
    raw.add(socket);
    socket.on("close", () => raw.delete(socket));
    const key = String(req.headers["sec-websocket-key"] ?? "");
    const accept = createHash("sha1").update(key + GUID).digest("base64");
    socket.write(["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${accept}`, "", ""].join("\r\n"));
    const s: Socket = {
      id: randomUUID(), acks: [], closed: false,
      send: json => { if (!s.closed) socket.write(frame(JSON.stringify(json))); },
      close: (code = 1000) => { if (s.closed) return; s.closed = true; const b = Buffer.alloc(2); b.writeUInt16BE(code); socket.write(frame(b, 0x8)); socket.end(); },
    };
    sockets.push(s);
    let pending: Buffer = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      pending = parse(Buffer.concat([pending, chunk]), (opcode, data) => {
        if (opcode === 0x8) { if (!s.closed) { s.closed = true; socket.write(frame("", 0x8)); socket.end(); } return; }
        if (opcode === 0x9) { socket.write(frame(data, 0xA)); return; }
        if (opcode !== 0x1) return;
        try { const m = JSON.parse(data.toString("utf8")); if (m?.envelope_id) s.acks.push(String(m.envelope_id)); } catch { /* not JSON */ }
      });
    });
    socket.on("close", () => { s.closed = true; });
    socket.on("error", () => { s.closed = true; });
    if (!hold) s.send({ type: "hello", num_connections: 1, debug_info: { host: "fake-slack" }, connection_info: { app_id: FAKE_APP } });
  });

  await new Promise<void>(resolve => server.listen(wanted, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const live = () => sockets.filter(s => !s.closed);
  return {
    base: `http://127.0.0.1:${port}/api`, appToken, botToken, calls, sockets, scopes, dm,
    say(text, o = {}) {
      const ts = nextTs(), user = o.user ?? FAKE_DEVELOPER, m: Stored = { type: "message", user, text, ts, team: FAKE_TEAM.id, ...(o.thread_ts ? { thread_ts: o.thread_ts } : {}), ...(o.files ? { files: o.files } : {}) };
      dm.push(m);
      live().at(-1)?.send({ envelope_id: randomUUID(), type: "events_api", payload: { ...dmEvent(text, { user, ts }), event: { ...m, channel: FAKE_DM, channel_type: "im" } } });
      return ts;
    },
    open: () => live().length,
    acks: () => sockets.flatMap(s => s.acks),
    push(type, payload, over = {}) {
      const s = live().at(-1);
      if (!s) throw new Error("No socket is open.");
      const envelope_id = over.envelope_id ?? randomUUID();
      s.send({ envelope_id, type, payload, accepts_response_payload: false, retry_attempt: over.retry_attempt ?? 0, retry_reason: "" });
      return envelope_id;
    },
    disconnect(reason = "refresh_requested") { live().at(-1)?.send({ type: "disconnect", reason, debug_info: { host: "fake-slack" } }); },
    revoke() { revoked = true; for (const s of live()) s.close(1000); },
    fail(method, how, count = 1) { failures.set(method, { how, count }); },
    accept(token) { appTokens.add(token); },
    acceptBot(token, userId) { botTokens.set(token, userId); },
    slow(method, ms) { slowed.set(method, ms); },
    hold(method) { let release!: () => void; holds.set(method, [...holds.get(method) ?? [], new Promise<void>(r => { release = r; })]); return release; },
    stall(method, count = 1) { stalls.set(method, count); },
    holdHello(on) { hold = on; },
    posts: () => calls.filter(c => c.method === "chat.postMessage" || c.method === "chat.update"),
    file: (name, bytes, o = {}) => { files.set(name, { bytes: Buffer.from(bytes), type: o.type ?? "audio/webm", scope: o.scope ?? true, lie: !!o.lie }); return `http://127.0.0.1:${port}/api/files/${name}`; },
    async close() {
      closing = true;
      for (const s of live()) s.close(1001);
      for (const r of raw) r.destroy();
      await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }); // a stalled answer never ends by itself
    },
  };
}

/** A DM message event from `user` in `team` (defaults: the invented developer in the invented workspace). */
export function dmEvent(text: string, o: { user?: string; team?: string; channel_type?: string; channel?: string; ts?: string; event_id?: string; bot_id?: string; subtype?: string; thread_ts?: string; files?: unknown[] } = {}) {
  const ts = o.ts ?? `${1_700_000_000 + Math.floor(Math.random() * 1e6)}.000200`;
  return {
    token: "unused", team_id: o.team ?? FAKE_TEAM.id, api_app_id: FAKE_APP, type: "event_callback", event_id: o.event_id ?? `Ev${randomUUID().replace(/-/g, "").slice(0, 10).toUpperCase()}`, event_time: 1_700_000_000,
    event: { type: "message", channel: o.channel ?? FAKE_DM, channel_type: o.channel_type ?? "im", user: o.user ?? FAKE_DEVELOPER, text, ts, team: o.team ?? FAKE_TEAM.id,
      ...(o.bot_id ? { bot_id: o.bot_id } : {}), ...(o.subtype ? { subtype: o.subtype } : {}), ...(o.thread_ts ? { thread_ts: o.thread_ts } : {}), ...(o.files ? { files: o.files } : {}) },
  };
}

/** A Block Kit button press (block_actions) from `user` in `team`. */
export function pressPayload(value: string, o: { user?: string; team?: string; channel?: string; ts?: string; trigger_id?: string } = {}) {
  return {
    type: "block_actions", trigger_id: o.trigger_id ?? randomUUID(), api_app_id: FAKE_APP,
    user: { id: o.user ?? FAKE_DEVELOPER, team_id: o.team ?? FAKE_TEAM.id }, team: { id: o.team ?? FAKE_TEAM.id },
    channel: { id: o.channel ?? "D0ACMEDM01" }, container: { type: "message", channel_id: o.channel ?? "D0ACMEDM01", message_ts: o.ts ?? "1700000001.000100", is_ephemeral: false },
    message: { ts: o.ts ?? "1700000001.000100" },
    actions: [{ type: "button", action_id: "follow-up", block_id: "b", value, action_ts: "1700000002.000000" }],
  };
}
