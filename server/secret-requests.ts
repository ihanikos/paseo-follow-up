import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  DEFAULT_SECRET_LIFETIME, SECRET_SOURCE, SECRET_WRITE_RPC, restorePem, secretLifetimeMs, secretRequestsFile, secretRow, shownPath,
  type RequestSecretsInput, type SecretLifetime, type SecretRequest,
} from "../shared/secret-requests";
import { ASSISTANT_KEY } from "../shared/model";
import { assistantOr } from "./assistant-caller";
import type { PluginCallResult } from "./call-plugin/index";
import { usageLines, validateName, validateValue, type SecretGuard, type SecretStore } from "./secret-core/index";

/**
 * Secret requests on this host (docs/needs-you.md#secret-requests, invariants 930, 930.2): what agents asked for, as
 * names, kinds and reasons, and after Write the file's path. Never a value: `write` hands the value to the store and
 * forgets it; nothing here keeps, logs or returns it.
 *
 * Each open request is one Follow-up row in its workspace's Needs you (`rows()`, published with the alerts the other
 * plugins send). A request lives on the agent's host: the app sends Write to the host that shows the row, so the file
 * is written on the machine the agent runs on.
 */

const FILE = "secret-requests.json";
/** Settled requests kept for re-asks ("already declined") and the status line, newest first. */
const KEEP_SETTLED = 200;
/** Open requests across every workspace; with KEEP_SETTLED it keeps the file under its 500-row cap. */
const MAX_OPEN = 300;

export type SecretRequestsDeps = {
  directory: string;
  store: SecretStore;
  guard: Pick<SecretGuard, "sync"> | null;
  lifetime(): Promise<SecretLifetime>;
  /**
   * The Assistant that runs now, or null. A request of the Assistant's own (ASSISTANT_KEY) outlives a restart: its row
   * and its message go to this one.
   */
  assistant?(): Promise<string | null>;
  /** Queues a message to the agent (the message queue, invariant 36). */
  tell(agentId: string, text: string): void;
  /** The rows changed: publish them. */
  changed(): void;
  /** This host by name (Paseo's label for it, else the machine's name): every row says where its file goes. */
  host(): string;
  now?: () => number;
  home?: string;
};

type Asker = { workspaceId: string; agentId: string; askedBy: "main" | "contributor"; agentTitle: string | null };

export class SecretRequests {
  private requests: SecretRequest[] = [];
  private loaded: Promise<void> | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  constructor(private d: SecretRequestsDeps) {}

  private now() { return (this.d.now ?? Date.now)(); }
  private iso() { return new Date(this.now()).toISOString(); }
  private path() { return join(this.d.directory, FILE); }
  private load(): Promise<void> {
    this.loaded ??= readFile(this.path(), "utf8").then(text => {
      const parsed = secretRequestsFile.safeParse(JSON.parse(text));
      if (parsed.success) this.requests = parsed.data.requests;
    }).catch(() => undefined);
    return this.loaded;
  }
  private async save(): Promise<void> {
    const open = this.requests.filter(r => r.state === "open");
    const settled = this.requests.filter(r => r.state !== "open").sort((a, b) => (b.settledAt ?? "").localeCompare(a.settledAt ?? "")).slice(0, KEEP_SETTLED);
    this.requests = [...open, ...settled];
    await mkdir(dirname(this.path()), { recursive: true });
    const temp = `${this.path()}.${randomBytes(4).toString("hex")}.tmp`;
    await writeFile(temp, JSON.stringify({ version: 1, requests: this.requests }, null, 2) + "\n", { mode: 0o600 });
    await rename(temp, this.path());
  }
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.chain.then(async () => { await this.load(); return work(); });
    this.chain = next.catch(() => undefined);
    return next;
  }

  /** Who a request belongs to now: the Assistant that runs now for the Assistant's own, else the agent that asked. */
  private async asker(r: Pick<SecretRequest, "workspaceId" | "agentId">): Promise<string> {
    return assistantOr(r, r.workspaceId === ASSISTANT_KEY ? await this.d.assistant?.().catch(() => null) ?? null : null);
  }

  /** Every request, for status and tests: names, kinds, states and paths. */
  async list(): Promise<readonly SecretRequest[]> { await this.load(); return this.requests; }

  /** The open requests as Needs-you rows. */
  async rows() {
    await this.load();
    const where = { host: this.d.host(), root: shownPath(this.d.store.root, this.d.home ?? homedir()) };
    return Promise.all(this.requests.filter(r => r.state === "open").map(async r => secretRow({ ...r, agentId: await this.asker(r) }, { ...where, assistant: r.workspaceId === ASSISTANT_KEY })));
  }

  /**
   * `request_secrets`: one row per secret. The same agent asking again for a name it has open gets the same row; a
   * name the developer declined for this agent is not asked again (the reply says so); a name already written is
   * asked again as a new row (a rotation).
   */
  ask(asker: Asker, input: Omit<RequestSecretsInput, "agentId">): Promise<{ asked: string[]; open: string[]; declined: string[]; text: string }> {
    return this.serial(async () => {
      for (const s of input.secrets) {
        const checked = validateName(s.name);
        if ("error" in checked) throw new Error(`${s.name}: ${checked.error}`);
      }
      if (this.requests.filter(r => r.state === "open").length + input.secrets.length > MAX_OPEN) throw new Error(`Too many open secret requests (${MAX_OPEN}). Wait for the developer to write or remove some, then ask again.`);
      const asked: string[] = [], open: string[] = [], declined: string[] = [];
      for (const s of input.secrets) {
        const mine = this.requests.filter(r => r.agentId === asker.agentId && r.workspaceId === asker.workspaceId && r.name === s.name);
        // The Assistant's own request is still open after a restart, whichever Assistant made it.
        const already = asker.workspaceId === ASSISTANT_KEY ? this.requests.filter(r => r.workspaceId === ASSISTANT_KEY && r.name === s.name) : mine;
        if (already.some(r => r.state === "open")) { open.push(s.name); continue; }
        const last = mine.filter(r => r.state !== "open").sort((a, b) => (b.settledAt ?? "").localeCompare(a.settledAt ?? ""))[0];
        if (last?.state === "declined") { declined.push(s.name); continue; }
        this.requests.push({
          id: randomBytes(8).toString("hex"), ...asker, name: s.name, kind: s.kind ?? "text", label: s.label ?? null,
          why: input.why, askedAt: this.iso(), state: "open", settledAt: null, path: null, reason: null,
        });
        asked.push(s.name);
      }
      if (asked.length) { await this.save(); this.d.changed(); }
      return { asked, open, declined, text: askReply(asked, open, declined) };
    });
  }

  /**
   * Write (the row's press, through `follow.alert-act`): checks the value against its kind, writes it to its file
   * through the store and tells the agent the path. The value goes nowhere else: errors name the secret, never quote
   * the value.
   */
  write(id: string, value: unknown): Promise<{ text: string }> {
    return this.serial(async () => {
      const r = this.requests.find(x => x.id === id);
      if (!r) throw new Error("That secret request is gone.");
      if (r.state !== "open") throw new Error(`${r.name} was already ${r.state === "written" ? "written" : r.state === "declined" ? "declined" : "closed"}.`);
      if (typeof value !== "string" || !value.trim()) throw new Error(`Paste ${r.name} in the field first, then press Write.`);
      const shaped = r.kind === "pem" ? restorePem(value) : value;
      const valid = validateValue(shaped, r.kind);
      if ("error" in valid) throw new Error(`${r.name}: ${valid.error}`);
      // The Assistant's record is never archived, so "until the workspace is archived" would keep its file for good.
      const chosen = await this.d.lifetime();
      const own = r.workspaceId === ASSISTANT_KEY;
      const lifetime = own && chosen === "archive" ? DEFAULT_SECRET_LIFETIME : chosen;
      let ref;
      try {
        ref = await this.d.store.write({ name: r.name, value: shaped, owner: { workspaceId: r.workspaceId, agentId: r.agentId }, ttlMs: secretLifetimeMs(lifetime), source: "agent-request" });
      } catch (error) {
        // The store's errors name paths and causes; the value is never in them, but say only the cause.
        throw new Error(`Couldn't write ${r.name}: ${error instanceof Error ? error.message.split("\n")[0] : "the file couldn't be written"}.`);
      }
      r.state = "written"; r.settledAt = this.iso(); r.path = ref.path;
      await this.save();
      await this.d.guard?.sync().catch(() => undefined);
      this.d.tell(await this.asker(r), writtenText(r.name, ref.path, lifetime, own));
      this.d.changed();
      return { text: `Wrote ${r.name} to ${shownPath(ref.path, this.d.home ?? homedir())}. The agent has the path.` };
    });
  }

  /**
   * Remove on the row: the request closes and no file is written. It sends the agent nothing (invariant 59); the agent
   * learns it if it asks again (`ask` answers that the developer removed it).
   */
  decline(id: string, reason = "removed"): Promise<string | null> {
    return this.serial(async () => {
      const r = this.requests.find(x => x.id === id && x.state === "open");
      if (!r) return null;
      r.state = "declined"; r.settledAt = this.iso(); r.reason = reason;
      await this.save();
      this.d.changed();
      return "Nothing was written.";
    });
  }

  /**
   * Housekeeping on the worker's tick: open requests whose workspace was archived (or is gone) close, every secret a
   * workspace owned is deleted with it, and expired files go (the store's `sweep`).
   */
  sweep(live: (workspaceId: string) => boolean): Promise<{ closed: number; removed: number }> {
    return this.serial(async () => {
      let closed = 0, removed = 0;
      const gone = new Set(this.requests.map(r => r.workspaceId).filter(id => !live(id)));
      for (const r of this.requests) if (r.state === "open" && gone.has(r.workspaceId)) { r.state = "closed"; r.settledAt = this.iso(); r.reason = "workspace archived"; closed++; }
      for (const workspaceId of gone) removed += (await this.d.store.removeOwnedBy({ workspaceId }).catch(() => [])).length;
      removed += (await this.d.store.sweep(this.now()).catch(() => [])).length;
      if (closed) { await this.save(); this.d.changed(); }
      if (removed) await this.d.guard?.sync().catch(() => undefined);
      return { closed, removed };
    });
  }
}

const list = (names: string[]) => names.join(", ");

export function askReply(asked: string[], open: string[], declined: string[]): string {
  const parts: string[] = [];
  if (asked.length) parts.push(`Asked the developer for ${asked.length === 1 ? `secret ${asked[0]}` : `${asked.length} secrets (${list(asked)})`} in Needs you.`);
  if (open.length) parts.push(`Already asked and still open: ${list(open)}.`);
  if (declined.length) parts.push(`The developer removed the request for ${list(declined)} without writing it; don't ask for ${declined.length === 1 ? "it" : "them"} again unless they ask you to.`);
  if (asked.length || open.length) parts.push("When one is written you get a message with its file's path. Keep working on what doesn't need it, and never ask for the value in chat.");
  // an-open-secret-shows-its-field-wherever-its-agent-asks: an action naming the secret folds into its row (shared/needs-block.ts).
  if (asked.length || open.length) parts.push(`Its row (field and Write) is the ask, in your chat and the sidebar. To stop and wait on it, end the turn with needs_you kind=action ask="Write ${[...asked, ...open][0]}", never a restatement.`);
  return parts.join(" ");
}

/** `assistant`: the Assistant's own request; its record has no workspace to archive. */
export function writtenText(name: string, path: string, lifetime: SecretLifetime, assistant = false): string {
  const days = lifetime === "archive" ? null : Number(lifetime.replace("d", ""));
  return [
    `Follow-up: the developer wrote secret ${name} to the file ${path} (you asked for it; the value is not in this conversation).`,
    ...usageLines(path),
    days ? `The file is deleted in ${days} ${days === 1 ? "day" : "days"}${assistant ? "" : " or when this workspace is archived"}.` : "The file is deleted when this workspace is archived.",
  ].join("\n");
}


type CallPlugin = (pluginId: string, method: string, input: unknown, call?: { timeoutMs?: number }) => Promise<PluginCallResult<any>>;

/**
 * The caller the alerts' buttons use: a press on Follow-up's own row (`plugin: "follow-up"`) runs the secret write in
 * this worker; every other plugin goes through `callPlugin`. The value is only in `input`, for this one call; a
 * failure's message names the secret, never the value.
 */
export function withSecretWrites<C extends CallPlugin>(callPlugin: C, requests: Pick<SecretRequests, "write">): C {
  return (async (plugin: string, method: string, input: unknown, call?: { timeoutMs?: number }) => {
    if (plugin !== SECRET_SOURCE) return callPlugin(plugin, method, input, call);
    if (method !== SECRET_WRITE_RPC) return { status: "absent", reason: "no-method" };
    const { request, value } = (input ?? {}) as { request?: unknown; value?: unknown };
    try { return { status: "ok", value: await requests.write(String(request ?? ""), value) }; }
    catch (error) { return { status: "unknown", reason: "error", message: error instanceof Error ? error.message : "The secret wasn't written." }; }
  }) as C;
}
