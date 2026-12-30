import { join } from "node:path";
import { z } from "zod";
import { fitArgs, rangeArgs, sourceId, type RecipeId, type SourcesChange, type SourcesView } from "../shared/brief-sources";
import type { Alert } from "../shared/alerts";
import {
  countRead, INVITE_DETAIL, INVITE_KEY, INVITE_TITLE, inviteShown, scanCard, serverLabel, SOURCES_OFF_DETAIL, SOURCES_OFF_KEY, SOURCES_OFF_TITLE, testLine,
  type FoundRow, type TestOutcome,
} from "../shared/source-setup";
import { JsonFileStore } from "./json-file-store";
import { type AgentReader } from "./source-hosts";
import type { SourceDirectory } from "./source-tools";
import { linearArgs, linearReply } from "./linear-agent";
import { parseIssuePage } from "../shared/linear-issues";

/**
 * Setup by conversation's worker side (docs/morning-brief.md#setup-by-conversation, shared/source-setup.ts). The
 * Overseer runs these as agent tools after the developer's Set up; the cards in its chat call the same RPCs.
 *
 * - `scan`: what the agent CLIs (or mcpproxy) list, with health. Viewing: no turn, no read (nothing-runs-unset).
 * - `test`: one read of one server the developer is setting up (its listing turn first if no turn looked at it yet),
 *   shown as a count. An explicit action, like Check sources again.
 *
 * It only finds and reads. It never adds a server to an agent CLI, starts a login or takes a sign-in's address: the
 * developer connects a tool where their agents have it, and the next scan or test finds it
 * (setup-only-finds-connections).
 *
 * - The invite: one Needs-you row (a Follow-up-owned Home row) until a source is turned on or the developer removes it.
 */

const fileSchema = z.object({
  version: z.literal(1),
  /** The developer's last Set up (the panel shows setup while it's recent). */
  startedAt: z.string().nullable(),
  /** The last Build today's message from setup. */
  finishedAt: z.string().nullable(),
  /** The invite's Remove: recorded, never shown again (Undo clears it). */
  inviteRemovedAt: z.string().nullable(),
  /** The first time any source was turned on. */
  everOnAt: z.string().nullable(),
  /** Each server's last setup test, as its line. */
  tested: z.record(z.string(), z.object({ at: z.string(), line: z.string(), ok: z.boolean() })),
  /** A fresh install's Sources switch was written off by Follow-up (once) and nobody has set it since. */
  freshOff: z.boolean().default(false),
  /** When that one-time default was written (so it is written once). */
  freshOffAt: z.string().nullable().default(null),
  /** When the invite first showed: its row's age (never a fixed date). */
  inviteAt: z.string().nullable().default(null),
  /** "Sources is off" (`offRow`) was removed: never shown again (Undo clears it). */
  offRowRemovedAt: z.string().nullable().default(null),
});
type SetupFile = z.infer<typeof fileSchema>;
const empty = (): SetupFile => ({ version: 1, startedAt: null, finishedAt: null, inviteRemovedAt: null, everOnAt: null, tested: {}, freshOff: false, freshOffAt: null, inviteAt: null, offRowRemovedAt: null });
export class SourceSetupStore extends JsonFileStore<SetupFile> {
  constructor(directory: string) { super({ path: join(directory, "source-setup.json"), schema: fileSchema as never, empty }); }
}

/** One test read per recipe: the role it reads and the inputs it gives (each fitted to the tool's own schema). */
function testCall(recipe: RecipeId, props: readonly string[], now: number, timeZone: string): { role: string; args: Record<string, unknown> } {
  switch (recipe) {
    case "linear": return { role: "list_issues", args: { assignee: "me", limit: 25, first: 25 } };
    case "chat": return { role: "messages", args: { query: "to:me", keywords: "to:me", natural_language_query: "messages to me today", limit: 20 } };
    case "mail": return { role: "messages", args: { query: "is:unread", q: "is:unread", search: "is:unread", limit: 20 } };
    case "doc": return { role: "search", args: { query: "plan", q: "plan" } };
    case "calendar": return { role: "events", args: rangeArgs(props, new Date(now).toISOString(), new Date(now + 86_400_000).toISOString(), timeZone) };
  }
}

export type SourceSetupDeps = {
  store: SourceSetupStore;
  tools: SourceDirectory;
  /** The brief's sources (server/brief-sources.ts): the rows, a check, a preview. */
  sources: { view(opts?: { check?: boolean }): Promise<SourcesView>; check(opts?: { list?: "none" | "wanted" | "all"; renew?: boolean }): Promise<void>; set(change: SourcesChange): Promise<SourcesView>; settled(): Promise<void> };
  /** The agent reader (null on an mcpproxy host): connectors, and one server's listing turn. */
  reader: () => AgentReader | null;
  timeZone?: () => string;
  now?: () => number;
};

/** How long after an install began its own first start may still write the default; later, an update wrote it. */
const FIRST_START_MS = 10 * 60_000;
/** Whether a new install's one-time default is still to be written (server/onboarding.ts). */
type FirstStart = { sourcesDue(): Promise<boolean>; sourcesSettled(): Promise<void> };

const oneLine = (e: unknown) => String((e as Error)?.message ?? e).split("\n")[0].replace(/\s+/g, " ").slice(0, 200);
/** A failed read's full message for the card's Details (SourceReadError's `detail`), when it says more than the reason. */
const readDetail = (e: unknown): string | null => { const d = (e as { detail?: unknown })?.detail; return typeof d === "string" && d.trim() ? d.slice(0, 4000) : null; };
export class SourceSetup {
  private writingDefault = false;
  constructor(private d: SourceSetupDeps) {}
  private now() { return this.d.now?.() ?? Date.now(); }
  private iso() { return new Date(this.now()).toISOString(); }

  /** Which listed servers are claude.ai connectors (their sign-in is on claude.ai). */
  private async connectors(): Promise<Set<string>> {
    const r = this.d.reader();
    if (!r || this.d.tools.host() === "mcpproxy") return new Set();
    return new Set((await r.servers().catch(() => [])).filter(s => s.connector).map(s => s.name));
  }

  /** What the developer's agents have: the CLIs' lists only, never a turn or a read. */
  async scan(): Promise<{ found: FoundRow[]; github: string | null }> {
    await this.d.sources.check({ list: "none" });
    const [view, connectors, file] = await Promise.all([this.d.sources.view(), this.connectors(), this.d.store.read()]);
    const card = scanCard({ sources: view.sources, connectors, tested: file.tested });
    return card;
  }

  /** One read of one server, as a count. A server no turn has looked at gets its listing turn first. */
  async test(server: string): Promise<{ server: string; label: string; ok: boolean; count: number | null; noun: string; line: string; detail: string | null }> {
    const label = serverLabel(server);
    const done = async (o: TestOutcome) => {
      const line = testLine(o);
      await this.d.store.mutate(f => { f.tested[server] = { at: this.iso(), line, ok: o.ok }; });
      return { server, label, ok: o.ok, count: o.ok ? o.count : null, noun: o.ok ? o.noun : "items", line, detail: o.ok ? null : o.detail ?? null };
    };
    let view = await this.d.sources.view();
    let row = view.sources.find(s => s.server === server);
    if (!row) throw new Error(`${server} isn't one of the servers your agent CLI lists. Run sources_scan for the names.`);
    if (row.via === "pi" && row.health === "off" && row.live === "off") return done({ ok: false, error: row.adds });
    if (row.health === "sign-in") {
      // The health may predate a sign-in made outside Follow-up (/mcp in Claude Code): ask the CLI again first,
      // after any check already running (its health may be from before the sign-in).
      await this.d.sources.check({ list: "none", renew: true });
      view = await this.d.sources.view();
      row = view.sources.find(s => s.server === server) ?? row;
      if (row.health === "sign-in") return done({ ok: false, signIn: true });
    }
    const reader = this.d.reader();
    if (reader && this.d.tools.host() === "agent" && row.kind === "skipped") {
      await reader.listServers([server], "developer");
      await this.d.sources.check({ list: "none" });
      view = await this.d.sources.view();
      row = view.sources.find(s => s.server === server) ?? row;
    }
    const discovery = this.d.tools.cached() ?? await this.d.tools.discover();
    const m = discovery.matched.find(x => x.server === server);
    if (row.kind === "ask") {
      await this.d.sources.set({ preview: row.id });
      await this.d.sources.settled();
      const asked = (await this.d.sources.view()).sources.find(s => s.id === row!.id)?.asked;
      return done(asked?.error ? { ok: false, error: asked.error } : { ok: true, count: asked?.items.length ?? null, noun: "items" });
    }
    // A listing turn that failed says why (a signed-out CLI, a timeout), never "no tools".
    const listError = row.kind === "skipped" && /^Couldn't list its tools/.test(row.adds) ? row.adds.replace(/\.$/, "") : null;
    if (!m?.recipe) return done({ ok: false, error: listError ?? row.detail ?? "It has no tools Follow-up can read" });
    const props = (name: string) => discovery.tools.find(t => t.server === server && t.name === name)?.props ?? [];
    const plan = testCall(m.recipe, props(m.roles.events ?? ""), this.now(), this.d.timeZone?.() ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
    const tool = m.roles[plan.role];
    if (!tool) return done({ ok: false, error: "It has no tool for a test read" });
    const linear = m.recipe === "linear";
    const args = linear ? linearArgs(plan.role, discovery.tools.find(t => t.server === server && t.name === tool) ?? null, plan.args) : plan.args;
    try {
      let text = await this.d.tools.callTool(server, tool, fitArgs(props(tool), args), { reason: "setup: one test read", timeoutMs: 60_000, trigger: "developer" });
      if (linear && !parseIssuePage(text = linearReply(text)).readable) throw new Error("Linear's reply couldn't be read.");
      return done({ ok: true, ...countRead(m.recipe, text) });
    } catch (e) { return done({ ok: false, error: oneLine(e), detail: readDetail(e) }); }
  }

  // ---------- setup's own state and the invite ----------

  async started(): Promise<void> { await this.d.store.mutate(f => { f.startedAt = this.iso(); }); }
  async finished(): Promise<void> { await this.d.store.mutate(f => { f.finishedAt = this.iso(); }); }
  /** A source was turned on: the invite never shows again. */
  async noteOn(): Promise<void> { await this.d.store.mutate(f => { f.everOnAt ??= this.iso(); }); }
  /**
   * New installs start with Sources off (nothing runs unset): written once, at the first start of an install where no
   * earlier version ran (a-new-default-is-for-new-installs, `OnboardingFile.sourcesDefault`). `off` writes the switch;
   * the flag stays until anyone sets the switch (`switchSet`).
   */
  async freshDefault(first: FirstStart, off: () => Promise<void>): Promise<boolean> {
    if (!await first.sourcesDue()) return false;
    if ((await this.d.store.read()).freshOffAt) { await first.sourcesSettled(); return false; }
    this.writingDefault = true;
    try { await off(); } finally { this.writingDefault = false; }
    await this.d.store.mutate(f => { f.freshOff = true; f.freshOffAt = this.iso(); });
    await first.sourcesSettled();
    return true;
  }
  /** Sources was set by the developer or an agent: the fresh default no longer holds it. */
  async switchSet(first: FirstStart): Promise<void> { if (this.writingDefault) return; await first.sourcesSettled(); if ((await this.d.store.read()).freshOff) await this.d.store.mutate(f => { f.freshOff = false; }); }
  /**
   * Display was saved, from anywhere (`set_display`, another host), with Sources on or off: on after the default was
   * written means somebody turned it on, so an "off" after that is by hand. `at`: a save from before it says nothing.
   */
  async displaySaved(on: boolean, at = this.now()): Promise<void> { if (!on) return; const f = await this.d.store.read(); if (f.freshOff && f.freshOffAt && Date.parse(f.freshOffAt) <= at) await this.d.store.mutate(x => { x.freshOff = false; }); }
  /** Whether Sources is off only because of the fresh default (turning a source on then turns it on). */
  async heldOff(): Promise<boolean> { return (await this.d.store.read()).freshOff; }
  /** Each server's last setup test, as its line. */
  async testedLines(): Promise<Record<string, { at: string; line: string; ok: boolean }>> { return (await this.d.store.read()).tested; }
  async state(): Promise<{ startedAt: string | null; finishedAt: string | null; active: boolean; tested: Record<string, string> }> {
    const f = await this.d.store.read();
    const active = !!f.startedAt && this.now() - Date.parse(f.startedAt) < 2 * 60 * 60_000 && (!f.finishedAt || f.finishedAt < f.startedAt);
    return { startedAt: f.startedAt, finishedAt: f.finishedAt, active, tested: Object.fromEntries(Object.entries(f.tested).filter(([, t]) => t.ok).map(([k, t]) => [k, t.line])) };
  }

  /** The invite as a Follow-up-owned Home row, or null. */
  async invite(ctx: { hasData: boolean; anyOn: boolean; defaultsOn: boolean; setupOn: boolean }): Promise<Alert | null> {
    const f = await this.d.store.read();
    if (!inviteShown({ ...ctx, everOn: !!f.everOnAt, removedAt: f.inviteRemovedAt })) return null;
    let at = f.inviteAt;
    if (!at) { at = this.iso(); const first = at; await this.d.store.mutate(x => { x.inviteAt ??= first; }); }
    return { source: "follow-up", key: INVITE_KEY, workspaceId: null, agentId: null, title: INVITE_TITLE, detail: INVITE_DETAIL, severity: "warning",
      action: { label: "Set up", plugin: "follow-up", rpc: "follow.source-setup-start" }, since: at, expiresAt: "9999-12-31T00:00:00.000Z", failed: null };
  }
  /**
   * "Sources is off", in the invite's place: only where the one-time default was written long after the install began
   * (so by an update, never a new install's own), nobody set the switch since, and there are sources to read. `began`:
   * OnboardingStore.beganBeforeSourcesDefault. `on` throws when the setting can't be read: then there is no row.
   */
  async offRow(ctx: { began: () => Promise<string | null>; hasSources: boolean; on: () => Promise<boolean> }): Promise<Alert | null> {
    // The file first: while the default is being written the switch goes off before `freshOff` is noted.
    const f = await this.d.store.read();
    if (!f.freshOff || !f.freshOffAt) return null;
    // On, whichever way it was set: from here an "off" is somebody's choice.
    if (await ctx.on()) { await this.d.store.mutate(x => { x.freshOff = false; }); return null; }
    if (!ctx.hasSources || f.offRowRemovedAt) return null;
    const began = await ctx.began();
    if (!began || !(Date.parse(f.freshOffAt) - Date.parse(began) > FIRST_START_MS)) return null;
    return { source: "follow-up", key: SOURCES_OFF_KEY, workspaceId: null, agentId: null, title: SOURCES_OFF_TITLE, detail: SOURCES_OFF_DETAIL, severity: "warning",
      action: { label: "Turn on", plugin: "follow-up", rpc: "follow.set-feature", input: { id: "compass", on: true } }, since: f.freshOffAt, expiresAt: "9999-12-31T00:00:00.000Z", failed: null };
  }
  /** Its Remove (and Undo): recorded on the host, so it never comes back on any device. */
  async removeOffRow(undo = false): Promise<{ name: string }> {
    const f = await this.d.store.read();
    if (!undo && f.offRowRemovedAt) throw new Error(`"${SOURCES_OFF_TITLE}" is already removed.`);
    if (undo && !f.offRowRemovedAt) throw new Error(`"${SOURCES_OFF_TITLE}" isn't removed, so there is nothing to undo.`);
    await this.d.store.mutate(x => { x.offRowRemovedAt = undo ? null : this.iso(); });
    return { name: `"${SOURCES_OFF_TITLE}"` };
  }
  /** The invite's Remove (and its Undo): recorded on the host, so it never comes back on any device. */
  async removeInvite(undo = false): Promise<{ name: string }> {
    const f = await this.d.store.read();
    if (!undo && f.inviteRemovedAt) throw new Error(`"${INVITE_TITLE}" is already removed.`);
    if (undo && !f.inviteRemovedAt) throw new Error(`"${INVITE_TITLE}" isn't removed, so there is nothing to undo.`);
    await this.d.store.mutate(x => { x.inviteRemovedAt = undo ? null : this.iso(); });
    return { name: `"${INVITE_TITLE}"` };
  }
}

/** Whether any outside source is on now (an `mcp:` id turned on). */
export const anySourceOn = (on: Readonly<Record<string, boolean>>) => Object.entries(on).some(([id, v]) => v && id.startsWith("mcp:"));
export { sourceId };
