import { join } from "node:path";
import { z } from "zod";
import { ALERT_SOURCES_MAX, actionFailure, alertId, alertLive, alertOrder, alertSchema, applySet, linkReply, pressInput, withoutValue, type Alert, type AttentionSetInput } from "../shared/alerts";
import { issueRef, oldIssueRefs, onlyOfKey, repliedAt, replyKey, repliesSchema, withReply, type Replies } from "../shared/item-reply";
import { questionHolders, type State, type Workspace } from "../shared/model";
import type { PluginCallResult } from "./call-plugin/index";
import { WriteBehind, type WriteHealth } from "./write-behind";

/**
 * What other plugins need the developer for (docs/needs-you.md#other-plugins, invariant 262
 * `another-plugin-s-ask-is-one-needs-you-row`). The worker's one holder of `follow.attention-set`'s sets:
 *
 * - An item about a workspace Follow-up tracks lives on that workspace (`Workspace.alerts`), so it is one of its
 *   Needs-you items on every surface (`needsYou`), counted, ranked and dismissed like the rest.
 * - An item of the Assistant's own (a secret it asked for) lives the same way on its record (ASSISTANT_KEY), so it shows
 *   where the Assistant's asks show and never as a Home-level row.
 * - Every other item (no workspace, or one Follow-up doesn't track) is a Home-level row, kept here and in
 *   `attention.json`, and pushed on `follow.home-feed` (`alerts`).
 * - A set writes only the workspaces whose items changed (a-mutation-copies-only-what-it-changes). Expiry needs no timer
 *   of its own: every reader drops an expired item (`alertLive`), and the inbox's 15 s tick prunes them (`prune`).
 * - The button calls the owning plugin's RPC through the kit's `callPlugin`. "Couldn't ask" is never "done": a failure
 *   is kept on the item and shown until the plugin sends the item again with something new, or clears it.
 */

const FILE = "attention.json";
const fileSchema = z.object({ version: z.literal(1), alerts: z.array(alertSchema).default([]), dismissed: z.array(z.string().max(600)).max(200).default([]),
  /** The developer's Replies about Home rows (shared/item-reply.ts), by `<source>/<key>`. */ replies: repliesSchema.default({}) });
type FileShape = z.infer<typeof fileSchema>;

export type AlertsStore = {
  snapshot(): Promise<Pick<State, "workspaces" | "assistant">>;
  mutateWorkspace<T>(id: string, work: (w: Workspace) => T | Promise<T>): Promise<T>;
};
export type CallPluginFn = (pluginId: string, method: string, input: unknown, call?: { timeoutMs?: number }) => Promise<PluginCallResult>;

/** What a press on a row that already left Needs you says. */
export const GONE_TEXT = "That item was already gone from Needs you, so nothing ran. The list is up to date now.";

/** How long the button waits for the plugin. Longer than a cross-plugin read: a fix can take a moment. */
export const ALERT_ACTION_TIMEOUT_MS = 10_000;

/** What a Home-level dismissal is pinned to: the item, what it says and how urgent; something new brings it back. */
export const homePrint = (a: Pick<Alert, "source" | "key" | "title" | "severity">) => `${alertId(a)}|${a.title}|${a.severity}`;

export class Alerts {
  private home: Alert[] = [];
  private dismissed = new Set<string>();
  private replies: Replies = {};
  private loaded: Promise<void> | null = null;
  private writer: WriteBehind<FileShape>;
  /** When each source last sent: past ALERT_SOURCES_MAX, the one heard from longest ago goes. */
  private heard = new Map<string, number>();
  /** One change at a time: a set reads what is held, then writes it (two sets of one source never interleave). */
  private chain: Promise<unknown> = Promise.resolve();
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.chain.then(work);
    this.chain = next.catch(() => undefined);
    return next;
  }
  /** Called when the Home-level list changes (the worker pushes the home feed). */
  onHomeChanged: () => void = () => {};

  constructor(directory: string, private workspaces: AlertsStore, private callPlugin: CallPluginFn, private now: () => number = Date.now, health?: WriteHealth) {
    this.writer = new WriteBehind<FileShape>({ path: join(directory, FILE), encode: v => JSON.stringify(v), forget: () => { this.home = []; this.dismissed = new Set(); this.replies = {}; this.loaded = null; }, health });
  }

  private load(): Promise<void> {
    this.loaded ??= this.writer.read().then(text => {
      const parsed = fileSchema.safeParse(JSON.parse(text));
      if (!parsed.success) return;
      this.home = parsed.data.alerts.filter(a => alertLive(a, this.now()));
      this.dismissed = new Set(parsed.data.dismissed);
      this.replies = parsed.data.replies;
      for (const a of this.home) this.heard.set(a.source, Math.max(this.heard.get(a.source) ?? 0, Date.parse(a.since) || 0));
    }).catch(() => undefined);
    return this.loaded;
  }
  private save(): void { this.writer.set({ version: 1, alerts: this.home, dismissed: [...this.dismissed].slice(-200), replies: this.replies }); }

  /** The developer replied about a Home row: it says so from now on, whichever store the row comes from. */
  markReplied(id: string, title: string, at: string): Promise<void> {
    return this.serial(async () => { await this.load(); this.replies = withReply(this.replies, id, title, at); this.save(); this.onHomeChanged(); });
  }
  /** When the developer last replied about this Home row. */
  async repliedAt(id: string, title: string): Promise<string | null> { await this.load(); return repliedAt(this.replies, id, title); }
  /** A "Nobody's on it" row's: under its `ref`, or what it was called before (`oldIssueRefs`) while it is the only one of the `rows` with its key. */
  async repliedToIssue(n: { key: string; ref?: string; title: string }, rows: readonly { key: string }[]): Promise<string | null> {
    for (const issue of [issueRef(n), ...onlyOfKey(n, rows) ? oldIssueRefs(n) : []]) { const at = await this.repliedAt(replyKey({ issue }), n.title); if (at) return at; }
    return null;
  }

  /** Whether the workspace takes alerts on its own rows: tracked and not archived. */
  private static holds(w: Workspace | undefined): w is Workspace { return !!w && w.enable_tracking && !w.archived; }

  /** `follow.attention-set`: replaces `input.source`'s set. */
  set(input: AttentionSetInput): Promise<{ accepted: number; expiresAt: string }> { return this.serial(() => this.apply(input)); }
  private async apply(input: AttentionSetInput): Promise<{ accepted: number; expiresAt: string }> {
    await this.load();
    const now = this.now();
    this.heard.set(input.source, now);
    if (this.heard.size > ALERT_SOURCES_MAX) {
      const oldest = [...this.heard].sort((a, b) => a[1] - b[1])[0]![0];
      if (oldest !== input.source) await this.apply({ source: oldest, items: [] });
      this.heard.delete(oldest);
    }
    const state = await this.workspaces.snapshot();
    const { workspaces } = state;
    const holders = questionHolders(state);
    const byId = new Map(holders.map(w => [w.id, w]));
    // Everything this source holds now, wherever it is, so a resend keeps each item's `since` and `failed`.
    const held = [...this.home.filter(a => a.source === input.source), ...holders.flatMap(w => (w.alerts ?? []).filter(a => a.source === input.source))];
    // An item that names only its agent goes to the tracked workspace Follow-up already knows holds that agent, from
    // its own data: reading the agent from Paseo could wake a dormant one. An agent Follow-up doesn't know stays Home-level.
    const next = applySet(held, input, now).filter(a => a.source === input.source)
      .map(a => a.workspaceId || !a.agentId ? a : { ...a, workspaceId: workspaces.find(w => Alerts.holds(w) && (w.mainAgentId === a.agentId || !!w.contributorAgentIds?.includes(a.agentId!)))?.id ?? null });
    const onWorkspace = (a: Alert) => !!a.workspaceId && Alerts.holds(byId.get(a.workspaceId));
    // The workspaces that held or now hold one of this source's items: only those are written.
    const touched = new Set([...holders.filter(w => w.alerts?.some(a => a.source === input.source)).map(w => w.id), ...next.filter(onWorkspace).map(a => a.workspaceId!)]);
    for (const id of touched) {
      const mine = next.filter(a => a.workspaceId === id && onWorkspace(a));
      await this.workspaces.mutateWorkspace(id, w => {
        const rest = (w.alerts ?? []).filter(a => a.source !== input.source && alertLive(a, now));
        const all = [...rest, ...mine];
        if (all.length) w.alerts = all; else delete w.alerts;
      }).catch(() => undefined);
    }
    const homeNext = [...this.home.filter(a => a.source !== input.source && alertLive(a, now)), ...next.filter(a => !onWorkspace(a))];
    if (JSON.stringify(homeNext) !== JSON.stringify(this.home)) { this.home = homeNext; this.save(); this.onHomeChanged(); }
    return { accepted: next.length, expiresAt: new Date(now + (input.ttlMs ?? 900_000)).toISOString() };
  }

  /** The Home-level rows: live, not dismissed, critical first. */
  async homeRows(): Promise<Alert[]> {
    await this.load();
    const now = this.now();
    return this.home.filter(a => alertLive(a, now) && !this.dismissed.has(homePrint(a))).sort(alertOrder);
  }

  /** The agents a live item names: Follow-up's own paused inference for them steps aside (`besideAlert`, invariant 262). */
  async agents(): Promise<ReadonlySet<string>> {
    const { home, workspaces } = await this.list();
    return new Set([...home, ...workspaces.flatMap(w => w.alerts)].flatMap(a => a.agentId ? [a.agentId] : []));
  }

  /** Every live item, for agents (`alert_action`'s plan): Home-level ones and each tracked workspace's. */
  async list(): Promise<{ home: Alert[]; workspaces: { workspaceId: string; title: string | null; alerts: Alert[] }[] }> {
    const now = this.now();
    const workspaces = questionHolders(await this.workspaces.snapshot());
    return {
      home: await this.homeRows(),
      workspaces: workspaces.filter(w => Alerts.holds(w) && w.alerts?.some(a => alertLive(a, now)))
        .map(w => ({ workspaceId: w.id, title: w.title ?? null, alerts: w.alerts!.filter(a => alertLive(a, now)).sort(alertOrder) })),
    };
  }

  /** Finds a live item by source and key, wherever it is. */
  private async find(source: string, key: string): Promise<{ alert: Alert; workspaceId: string | null } | null> {
    await this.load();
    const now = this.now();
    const home = this.home.find(a => a.source === source && a.key === key && alertLive(a, now));
    if (home) return { alert: home, workspaceId: null };
    for (const w of questionHolders(await this.workspaces.snapshot())) {
      const a = w.alerts?.find(a => a.source === source && a.key === key && alertLive(a, now));
      if (a && Alerts.holds(w)) return { alert: a, workspaceId: w.id };
    }
    return null;
  }

  /** What the button would do, for an agent's dry run. */
  async plan(source: string, key: string): Promise<{ alert: Alert; workspaceId: string | null }> {
    const hit = await this.find(source, key);
    if (!hit) throw new Error(`${source}/${key} is no longer in Needs you.`);
    if (!hit.alert.action) throw new Error(`${hit.alert.title} has no button; ${source} said what to do in its own words.`);
    return hit;
  }

  /**
   * The row's button: calls `action.rpc` on `action.plugin` (the source itself) with `action.input`, plus the field's
   * `value` under `field.name` when one was typed. Kept on the item: a failure (shown on the row), or nothing on
   * success; the row stays until the plugin clears it. A link button (`opens: "link"`) answers the https url it got.
   *
   * The typed value is a secret, masked or not: it goes to the plugin and nowhere else. It is never kept on the item,
   * written, logged or put in the text this returns; a plugin's error that echoes it reads "[hidden]".
   */
  async act(source: string, key: string, value?: string): Promise<{ ok: boolean; gone?: boolean; text: string; url?: string }> {
    // A row the developer pressed that is already gone (the plugin cleared it; their screen was behind) is an answer,
    // not an error: the surface refreshes and says so (a-delta-feed-heals-itself). 2026-12-06: it threw, and nothing showed.
    if (!await this.find(source, key)) return { ok: false, gone: true, text: GONE_TEXT };
    const { alert, workspaceId } = await this.plan(source, key);
    const action = alert.action!;
    if (action.plugin !== alert.source) throw new Error("A button may only call the plugin that sent it.");
    if (value !== undefined && !action.field) throw new Error(`${alert.title} takes no input; press it without one.`);
    const typed = value?.trim() ? value : undefined;
    const result = await this.callPlugin(action.plugin, action.rpc, pressInput(action, typed), { timeoutMs: ALERT_ACTION_TIMEOUT_MS });
    const link = result.status === "ok" && action.opens === "link" ? linkReply(result.value, action.plugin, typed) : null;
    const reason = result.status !== "ok" ? actionFailure(result, action.plugin) : link && link.url === null ? link.failed : null;
    const failed = reason ? { at: new Date(this.now()).toISOString(), text: withoutValue(reason, typed).slice(0, 300) } : null;
    await this.serial(() => this.mark(alert, workspaceId, failed));
    if (failed) return { ok: false, text: failed.text };
    if (link?.url) return { ok: true, url: link.url, text: `${action.label}: open ${link.url}` };
    // Follow-up's own rows (secret requests) say what they did, from names and paths only.
    const own = action.plugin === "follow-up" && result.status === "ok" ? (result.value as { text?: unknown } | null)?.text : undefined;
    if (typeof own === "string") return { ok: true, text: withoutValue(own, typed) };
    return { ok: true, text: `${action.label}: done. The row goes once ${action.plugin} sees it fixed.` };
  }

  /**
   * After a Remove (not an Undo): tells the plugin when its action declares `dismissRpc` (the source only, like the
   * button), and says in one sentence what the Remove did beyond hiding the row.
   */
  async tellRemoved(source: string, key: string, workspaceId: string | null): Promise<string | null> {
    await this.load();
    const a = workspaceId
      ? questionHolders(await this.workspaces.snapshot()).find(w => w.id === workspaceId)?.alerts?.find(x => x.source === source && x.key === key)
      : this.home.find(x => x.source === source && x.key === key);
    if (!a || a.source === "follow-up") return null;
    const rpc = a.action?.plugin === a.source ? a.action.dismissRpc : undefined;
    if (!rpc) return `This only hides the row; ${a.source} still has it.`;
    const result = await this.callPlugin(a.source, rpc, a.action!.input ?? {}, { timeoutMs: ALERT_ACTION_TIMEOUT_MS });
    return result.status === "ok" ? `${a.source} was told to drop it.` : `This only hid the row: ${actionFailure(result, a.source)}`;
  }
  private async mark(target: Alert, workspaceId: string | null, failed: Alert["failed"]): Promise<void> {
    const same = (a: Alert) => a.source === target.source && a.key === target.key;
    if (!workspaceId) {
      const before = JSON.stringify(this.home);
      this.home = this.home.map(a => same(a) ? { ...a, failed } : a);
      if (JSON.stringify(this.home) !== before) { this.save(); this.onHomeChanged(); }
      return;
    }
    await this.workspaces.mutateWorkspace(workspaceId, w => {
      if (!w.alerts?.some(same)) return;
      w.alerts = w.alerts.map(a => same(a) ? { ...a, failed } : a);
    }).catch(() => undefined);
  }

  /** Remove on a Home-level row (follow.dismiss `alert`); `undo` brings it back. A workspace's item uses the workspace's dismiss. */
  dismissHome(source: string, key: string, undo = false): Promise<{ name: string }> { return this.serial(() => this.dismissNow(source, key, undo)); }
  private async dismissNow(source: string, key: string, undo: boolean): Promise<{ name: string }> {
    await this.load();
    const a = this.home.find(x => x.source === source && x.key === key);
    if (!a) throw new Error(`${source}/${key} is already gone from Needs you.`);
    const print = homePrint(a);
    if (undo) { if (!this.dismissed.delete(print)) throw new Error(`"${a.title}" isn't removed, so there is nothing to undo.`); }
    else { if (this.dismissed.has(print)) throw new Error(`"${a.title}" is already removed.`); this.dismissed.add(print); }
    this.save(); this.onHomeChanged();
    return { name: `"${a.title}"` };
  }

  /**
   * Drops expired items (the inbox's tick): from the Home-level list, and from the workspaces holding any. Cheap when
   * nothing expired: no write. Dismissals whose item is gone go too.
   */
  prune(): Promise<void> { return this.serial(() => this.pruneNow()); }
  private async pruneNow(): Promise<void> {
    await this.load();
    const now = this.now();
    const home = this.home.filter(a => alertLive(a, now));
    const prints = new Set(home.map(homePrint));
    const dismissed = new Set([...this.dismissed].filter(p => prints.has(p)));
    if (home.length !== this.home.length || dismissed.size !== this.dismissed.size) {
      const changed = home.length !== this.home.length;
      this.home = home; this.dismissed = dismissed; this.save();
      if (changed) this.onHomeChanged();
    }
    for (const w of questionHolders(await this.workspaces.snapshot())) {
      if (!w.alerts?.some(a => !alertLive(a, now))) continue;
      await this.workspaces.mutateWorkspace(w.id, d => {
        const live = (d.alerts ?? []).filter(a => alertLive(a, now));
        if (live.length) d.alerts = live; else delete d.alerts;
      }).catch(() => undefined);
    }
  }

  /** Writes what is pending (the worker's stop). */
  flush(): Promise<void> { return this.writer.flush().catch(() => undefined); }
}
