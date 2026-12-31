import type { Workspace } from "../shared/model";
import { fillLinkedTitles, localTitles, titleKey, type TitleIndex } from "../shared/local-titles";
import { join } from "node:path";
import { JsonFileStore } from "./json-file-store";
import { liveSources } from "./about";
import { sourceDirectory, type SourceDirectory } from "./source-tools";
import { answersLink, issueOrg, mayBeSame } from "../shared/issue-workspace";
import { LIMITS, LINKED_FULL, TEAMS_TTL_MS, applyCheck, classifyHere, emptyWorkspaceLinks, excludeItem, keepsOut, lessTrusted, linkedView, noteAsked, noteRefs, askedFailed, dropAsked, sameAsked, waitsOn, waitingFor, outcomeId, type Asked, setTeams, dueChecks, emptyLinkedFile, linkedFileSchema, workspaceLinksSchema, linkedSearchIndex, migrateAboutLinks, takeBudget, teamOf, toneOf, unexcludeItem, upsertItem, type LinearIssueFacts, type LinkedFile, type LinkedItem, type LinkRef, type LinkedView, type WorkspaceLinks } from "../shared/linked";

/**
 * linked.json beside state.json (see shared/linked.ts). Read from disk on each use and never held whole in the worker:
 * it is small and read rarely (a panel open, one drain per observe cycle). Writes are serialized and atomic.
 */
export class LinkedStore extends JsonFileStore<LinkedFile> {
  constructor(directory: string) {
    super({ path: join(directory, "linked.json"), schema: linkedFileSchema as never, empty: emptyLinkedFile, collections: { workspaces: { kind: "record", item: workspaceLinksSchema } } });
  }
}

/** Daemon-side Linear reads. `issue` returns null for "not found" and throws when Linear couldn't be read. */
export type LinkedSources = {
  issue(key: string, url?: string | null): Promise<LinearIssueFacts | null>;
  /**
   * Whether one of the Linear servers lists this link's organization: `issue(key, url)` then reads it there, whatever the
   * first server's teams or its word on the key. Absent or false: the first server answers, as for a key.
   */
  reads?(key: string, url: string): Promise<boolean>;
  teams(): Promise<string[]>;
};

/** `linear:list_teams` text: JSON with team objects carrying `key`, or anything with "key": "ACME" pairs. */
export function parseLinearTeams(text: string): string[] {
  const keys = new Set<string>();
  const visit = (v: unknown) => {
    if (Array.isArray(v)) { v.forEach(visit); return; }
    if (!v || typeof v !== "object") return;
    const k = (v as { key?: unknown }).key;
    if (typeof k === "string" && /^[A-Z][A-Z0-9]{1,9}$/.test(k)) keys.add(k);
    for (const x of Object.values(v)) if (x && typeof x === "object") visit(x);
  };
  try { visit(JSON.parse(text)); } catch { for (const m of text.matchAll(/"key"\s*:\s*"([A-Z][A-Z0-9]{1,9})"/g)) keys.add(m[1]); }
  return [...keys].sort();
}

export type LinkedDeps = {
  store: LinkedStore;
  sources: LinkedSources;
  /** The resource governor's background threshold: no checks while the VM is short of room. */
  roomForBackground?(): Promise<boolean>;
  workspaces?: () => Promise<readonly Workspace[]>;
  titlesChanged?: (titles: TitleIndex) => Promise<void>;
  now?: () => number;
};

/**
 * The Linear check queue. Drained on the observe cadence: nothing to do (the steady state) costs one small file read;
 * otherwise at most LIMITS.checksPerDrain reads, within a daily budget, plus the team list once a day.
 */
export class LinkedService {
  private draining: Promise<{ checked: number; skipped: string | null }> | null = null;
  /** The last link call, or drain, on each workspace's key that isn't done. */
  private turns = new Map<string, Promise<unknown>>();
  constructor(private deps: LinkedDeps) {}
  private now() { return (this.deps.now ?? Date.now)(); }

  /**
   * One at a time for each workspace's key, in the order they came: what is given on purpose is read, then written, and
   * one given meanwhile would be judged by what was there before. A slow read holds up its own key only.
   */
  private inTurn<T>(workspaceId: string, key: string, work: () => Promise<T>): Promise<T> {
    const id = `${workspaceId} ${key}`, turn = (this.turns.get(id) ?? Promise.resolve()).then(work, work);
    const done = () => { if (this.turns.get(id) === turn) this.turns.delete(id); };
    this.turns.set(id, turn); turn.then(done, done);
    return turn;
  }

  drain(): Promise<{ checked: number; skipped: string | null }> {
    this.draining ??= this.run().finally(() => { this.draining = null; });
    return this.draining;
  }

  private async run(): Promise<{ checked: number; skipped: string | null }> {
    const file = await this.deps.store.read();
    const pending = Object.values(file.workspaces).some(w => w.candidates.length || w.asked?.length);
    if (!pending) return { checked: 0, skipped: null };
    if (this.deps.roomForBackground && !await this.deps.roomForBackground().catch(() => true)) return { checked: 0, skipped: "memory" };
    const now = this.now();
    if (!file.teams || now - Date.parse(file.teams.at) > TEAMS_TTL_MS) {
      const keys = await this.deps.sources.teams().catch(() => null);
      // An unreadable team list keeps the old one; without any, candidates wait (they never render meanwhile).
      if (keys?.length) await this.deps.store.mutate(f => setTeams(f, keys, now));
    }
    let checked = 0, capped = false;
    // The first server is asked for a key once, also when a link it answers for has the same one.
    const byKey = new Map<string, CheckResult>(), byLink = new Map<string, CheckResult>(), told = new Set<string>();
    // Given on purpose first. Null: no room for another check now, so it waits on.
    const read: Read = async (key, link) => {
      const [seen, id] = link ? [byLink, outcomeId(key, link)] as const : [byKey, key] as const, had = seen.get(id);
      if (had) return had;
      if (checked >= LIMITS.checksPerDrain || (capped ||= !await this.deps.store.mutate(f => takeBudget(f, this.now())))) return null;
      checked++;
      const result = await this.check(key, link); seen.set(id, result); return result;
    };
    for (const [workspaceId, ws] of Object.entries((await this.deps.store.read()).workspaces)) for (const key of new Set(ws.asked?.map(a => a.key))) {
      // A link call that has the key now settles what waits with it: the other keys don't wait for its read.
      if (!this.turns.has(`${workspaceId} ${key}`)) await this.inTurn(workspaceId, key, () => this.settle(workspaceId, key, read, true));
    }
    if (capped) return { checked, skipped: "daily-cap" };
    const due = checked < LIMITS.checksPerDrain ? dueChecks(await this.deps.store.read(), now, LIMITS.checksPerDrain - checked) : [];
    for (const { key, url } of due) {
      const link = await this.linkRead(key, url), had = link ? undefined : byKey.get(key);
      if (told.has(key) && !link && !url) continue; // That answer settled the key too.
      if (!had && !await this.deps.store.mutate(f => takeBudget(f, this.now()))) return { checked, skipped: "daily-cap" };
      const result = had ?? await this.check(key, link);
      if (!link) byKey.set(key, result);
      // An answer used again is about this link only: it already counted for the key and what else waits on it.
      await this.deps.store.mutate(f => applyCheck(f, key, result, this.now(), !link && told.has(key) ? url : link, url ?? null, !!link));
      if (!link) told.add(key);
      checked++;
    }
    return { checked, skipped: null };
  }

  private check(key: string, link: string | null): Promise<CheckResult> {
    return this.deps.sources.issue(key, link).then(found => ({ found }), (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }));
  }

  /** The link to read an issue by, when a server lists its organization; else null, and the key is read on the first server. */
  private async linkRead(key: string, url: string | null | undefined): Promise<string | null> {
    return url && await this.deps.sources.reads?.(key, url).catch(() => false) ? url : null;
  }

  /** All title lookups share this index; filling blanks is idempotent and never changes link ownership. */
  async backfill(): Promise<number> {
    const workspaces = await this.deps.workspaces?.() ?? [];
    const file = await this.deps.store.read();
    const titles = localTitles(workspaces, file);
    const filled = await this.deps.store.mutate(f => fillLinkedTitles(f, titles));
    await this.deps.titlesChanged?.(titles);
    return filled;
  }

  /**
   * An explicit link: an agent's link_item (origin registered, by its id) or the developer's Add link (manual). A Linear
   * key is confirmed with Linear first: unknown keys and non-team prefixes are refused, not stored. When Linear can't be
   * read the link or key waits in the workspace's `asked`, in the order given, and the drain tries it for about a day and
   * a half (`noteAsked`, `askedFailed`). A PR is refused: it has register_pr. A link names its
   * issue's organization: it is read on a server that lists it, whose word is final. With none here, the first server's
   * answer counts only when it is that organization's: else the link is kept as given, the reply says it wasn't checked,
   * and it never takes the place of an issue linked here with its key. It is
   * always read: what an earlier check of its key, or a passing sighting of it, came to doesn't refuse it. `key`: the
   * Linear issue this link was already read as, so a link at a tracker's own address is that issue and no web page.
   */
  async link(workspaceId: string, raw: string, opts: { origin: "registered" | "manual"; by: string; why?: string | null; title?: string | null; key?: string }): Promise<LinkResult> {
    const read = classifyHere(raw, (await this.deps.store.read()).workspaces[workspaceId]), c = read?.kind === "link" && opts.key ? { kind: "linear" as const, key: opts.key, url: read.url } : read;
    if (!c) return { ok: false, reason: "Not a link or a Linear key. Give an http(s) URL or a key like ACME-2468." };
    if (c.kind === "pr") return { ok: false, reason: `${c.key} is a pull request, not a linked item. Register it with register_pr.` };
    const ask = { origin: opts.origin, by: opts.by, why: opts.why?.slice(0, 140) ?? null, title: opts.title?.slice(0, 200) ?? null, at: new Date(this.now()).toISOString() };
    if (c.kind !== "linear") return this.add(workspaceId, c, ask, null, undefined, null);
    return this.inTurn(workspaceId, c.key, () => this.linkIssue(workspaceId, c, ask));
  }

  private async linkIssue(workspaceId: string, c: { key: string; url: string | null }, ask: Ask): Promise<LinkResult> {
    // What waits with its key was given first, so it goes first.
    if ((await this.waiting(workspaceId, c.key)).length) await this.settle(workspaceId, c.key);
    const result = await this.attempt(workspaceId, c, ask);
    if (typeof result === "object") return result;
    let behind = false;
    const no = await this.deps.store.mutate(f => {
      const ws = f.workspaces[workspaceId] ??= emptyWorkspaceLinks();
      const why = removedSince(ws, c, ask) ? "excluded" : noteAsked(ws, { key: c.key, url: c.url, ...ask });
      if (!why && c.url) delete f.rejected[outcomeId(c.key, c.url)];
      behind = waitingFor(ws, c.key).length > 1;
      return !why ? null : why === "full" ? `Linear couldn't be read just now, and ${c.key} couldn't be queued. Try again later.` : refusal(why, c.key, ws);
    });
    if (no) return { ok: false, reason: no };
    return { ok: true, pending: true, key: c.key, message: `Linear couldn't be read just now. ${c.key} is queued and shows once Linear confirms it. ${behind ? `What was linked here before it with that key may go first, up to a day and a half each; it is tried as long itself` : "It is tried for about a day and a half"}: if it doesn't show by then, link it again, and the reply says why.` };
  }

  /** Everything given on purpose that waits with this key, in the order it was given, again while one goes: it may have held up an earlier one. `due`: the drain's turn, so only what is due and a failure counts. */
  private async settle(workspaceId: string, key: string, read?: Read, due = false): Promise<void> {
    const had = new Map<string | null, CheckResult>();
    read ??= async (k, l) => had.get(l) ?? had.set(l, await this.check(k, l)).get(l)!;
    for (let left = Infinity, waiting = await this.waiting(workspaceId, key); waiting.length < left; left = waiting.length, waiting = await this.waiting(workspaceId, key)) for (const q of waiting) {
      if (due && q.retryAt && Date.parse(q.retryAt) > this.now()) continue;
      const result = await this.attempt(workspaceId, q, q, q, read);
      // Linked: `add` took it off. Refused: it goes, and linking it again says why.
      if (typeof result === "object" && !result.ok) await this.deps.store.mutate(f => { const ws = f.workspaces[workspaceId]; if (ws) dropAsked(ws, q); });
      else if (result === "failed" && due) await this.deps.store.mutate(f => { const ws = f.workspaces[workspaceId]; if (ws) askedFailed(ws, q, this.now()); });
    }
  }

  private async waiting(workspaceId: string, key: string): Promise<Asked[]> { return waitingFor((await this.deps.store.read()).workspaces[workspaceId], key); }

  /**
   * One Linear link or key given on purpose, linked or refused: the same way at once and when it waited (`queued`). Else
   * "failed" when Linear couldn't be read, or "waits" when something that waits with its key is in its way (`waitsOn`).
   */
  private async attempt(workspaceId: string, c: { key: string; url: string | null }, ask: Ask, queued: Asked | null = null, read: Read = (k, l) => this.check(k, l)): Promise<LinkResult | "failed" | "waits"> {
    const now = this.now(), file = await this.deps.store.read(), ws = file.workspaces[workspaceId], waiting = waitingFor(ws, c.key);
    const at = queued ? waiting.findIndex(a => sameAsked(a, queued)) : waiting.length;
    if (at < 0) return "waits"; // Removed, or overtaken, since.
    if (waitsOn(waiting.filter((_, i) => i !== at), { ...c, origin: ask.origin }, waiting.slice(0, at))) return "waits";
    if (!c.url && file.rejected[c.key]) return { ok: false, reason: `Linear has no issue ${c.key}.` };
    if (!c.url && file.teams && !file.teams.keys.includes(teamOf(c.key))) return { ok: false, reason: `${teamOf(c.key)} isn't a Linear team here (teams: ${file.teams.keys.join(", ") || "none"}).` };
    const items = ws?.items.filter(i => i.key === c.key) ?? [], mine = items.find(i => mayBeSame(i, c));
    let facts: LinearIssueFacts | null = null, note: string | undefined;
    // One kept with no link doesn't say the link is right: that is checked, and kept unchecked only when it can't be.
    if (!mine || c.url && !issueOrg(mine.url)) {
      const link = await this.linkRead(c.key, c.url);
      // One kept unchecked never takes the place of another issue that is here or waits before it.
      const others = waiting.slice(0, at).filter((a, i) => a.url ? !mayBeSame(a, c) : !waitsOn(waiting.slice(0, i), a));
      // No server lists its organization and another issue was given before it: that one goes first, and no check is spent
      // until it has (unless all that is before it waits for this one).
      if (c.url && !link && queued && !others.every(a => waitsOn([queued], a, []))) return "waits";
      const result = await read(c.key, link);
      if (!result) return "waits";
      const about = "found" in result && result.found && answersLink(result.found, c.url, !!link) ? result.found : null;
      // Nothing is known of it yet, whichever servers are: it waits and is tried again.
      if ("error" in result) return "failed";
      if (!about && c.url && !link) {
        // Nor does an agent's take the place of one the developer linked by its key: nothing says that it is the same issue.
        if (items.length && !mine) return { ok: false, reason: `This link couldn't be checked, and ${otherStays(c.key)}` };
        if (mine && lessTrusted(ask.origin, mine.origin)) return { ok: false, reason: `This link couldn't be checked, and ${c.key} is already linked here by its key, so that one stays. The developer can add this link in the Linked items list.` };
        if (others.length) return { ok: false, reason: `This link couldn't be checked, and another ${c.key} linked here before it waits for Linear, so that one stays. Once it shows, the developer can remove it in the Linked items list and add this link there.` };
        note = "It couldn't be checked: no Linear connection here is known to have its organization.";
      } else if (!about) { await this.deps.store.mutate(f => applyCheck(f, c.key, result, now, link, c.url)); return { ok: false, reason: `Linear has no issue ${c.key}.` }; }
      facts = about;
    }
    return this.add(workspaceId, { ...c, kind: "linear" }, ask, facts, note, queued);
  }

  private async add(workspaceId: string, c: { kind: LinkedItem["kind"] | "pr"; key: string; url: string | null }, ask: Ask, facts: LinearIssueFacts | null, note: string | undefined, queued: Asked | null): Promise<LinkResult> {
    // A title is a nicety: without the workspaces it is linked all the same, or what Linear said would be read again.
    const titles = localTitles(await this.deps.workspaces?.().catch(() => []) ?? [], await this.deps.store.read());
    const result = await this.deps.store.mutate(f => {
      const ws = f.workspaces[workspaceId] ??= emptyWorkspaceLinks();
      if (queued && !ws.asked?.some(a => sameAsked(a, queued)) || removedSince(ws, c, ask)) return { ok: false as const, reason: excludedReason(c.key) };
      const r = upsertItem(ws, {
        key: c.key, kind: c.kind as LinkedItem["kind"], url: facts?.url ?? c.url, title: facts?.title ?? ask.title ?? (ws.items.some(i => i.key === c.key && mayBeSame(i, c) && i.title) ? null : titles.get(titleKey(c.url ?? c.key))?.title) ?? null, origin: ask.origin, by: ask.by, why: ask.why, byLink: c.kind === "linear" && !!c.url,
        ...(facts ? { status: facts.state, statusTone: toneOf(facts.state), checkedAt: new Date(this.now()).toISOString() } : {}),
      }, this.now());
      if (!r.ok) return { ok: false as const, reason: refusal(r.reason, c.key, ws) };
      if (c.kind === "linear") dropAsked(ws, queued, { key: c.key, origin: ask.origin });
      return { ok: true as const, pending: false as const, key: c.key, item: r.item, created: r.created, ...(note ? { note } : {}) };
    });
    await this.backfill().catch(() => 0);
    return result;
  }

  /** Removes an item and remembers it, so nothing adds it back (only the developer re-adding it, or Undo). A Linear link removes its own organization's issue only. `other`: another organization's issue with the key stays. */
  unlink(workspaceId: string, raw: string, by: string, reason: string | null): Promise<{ removed: LinkedItem | null; key: string; other: boolean }> {
    return this.deps.store.mutate(f => {
      const ws = f.workspaces[workspaceId] ??= emptyWorkspaceLinks();
      // An item kept under the link itself (a plain link, whatever the link reads as now) goes by that.
      const c = ws.items.some(i => i.key === raw.trim()) ? null : classifyHere(raw, ws), key = c?.key ?? raw.trim();
      const removed = excludeItem(ws, key, by, reason, this.now(), c?.kind === "linear" ? c.url : null);
      return { removed, key, other: ws.items.some(i => i.key === key) };
    });
  }

  /** Undo a removal, named as `unlink` takes it: the exclusion goes and the item comes back as it was. False when it can't (`unexcludeItem`). */
  undo(workspaceId: string, raw: string): Promise<boolean> {
    return this.deps.store.mutate(f => {
      const ws = f.workspaces[workspaceId], c = ws?.excluded.some(e => e.key === raw.trim()) ? null : classifyHere(raw, ws);
      return !!ws && unexcludeItem(ws, c?.key ?? raw.trim(), null, c?.kind === "linear" ? c.url : null);
    });
  }

  async view(workspaceId: string, derived: Parameters<typeof linkedView>[2]): Promise<LinkedView> {
    await this.backfill();
    return linkedView(workspaceId, (await this.deps.store.read()).workspaces[workspaceId], derived);
  }

  /** Home's search index: one read of linked.json, made only while the developer searches. */
  async searchIndex(): Promise<ReturnType<typeof linkedSearchIndex>> {
    return linkedSearchIndex(await this.deps.store.read());
  }

  /** Passive sightings (shared/linked-extract.ts), one write for the whole batch. Nothing to note costs nothing. */
  async note(batch: ReadonlyMap<string, readonly LinkRef[]>): Promise<{ items: number; candidates: number }> {
    if (![...batch.values()].some(r => r.length)) return Promise.resolve({ items: 0, candidates: 0 });
    const titles = localTitles(await this.deps.workspaces?.() ?? [], await this.deps.store.read(), [...batch.values()].flat());
    const result = await this.deps.store.mutate(f => {
      let items = 0, candidates = 0;
      for (const [workspaceId, refs] of batch) { const n = noteRefs(f, workspaceId, refs.map(ref => ({ ...ref, title: titles.get(titleKey(ref.raw))?.title ?? ref.title })), this.now()); items += n.items; candidates += n.candidates; }
      fillLinkedTitles(f, titles);
      return { items, candidates };
    });
    await this.deps.titlesChanged?.(titles);
    return result;
  }

  /** One-time carry-over of verified Summary links (shared/linked.ts migrateAboutLinks). */
  migrate(about: () => Promise<Record<string, { links: { kind: string; key: string; url: string | null; title: string | null; state?: string | null }[] }>>): Promise<{ items: number; candidates: number }> {
    return this.deps.store.read().then(async file => {
      if (file.migrations.includes("about-links-1")) return { items: 0, candidates: 0 };
      const entries = await about().catch(() => ({}));
      return this.deps.store.mutate(f => migrateAboutLinks(f, entries, this.now()));
    });
  }
}

export type LinkResult = { ok: false; reason: string } | { ok: true; pending: true; key: string; message: string } | { ok: true; pending: false; key: string; item: LinkedItem; created: boolean; /** What the developer or agent should know about it. */ note?: string };
type Ask = Pick<Asked, "origin" | "by" | "why" | "title" | "at">;
/** Removed after it was given, while Linear was read: the removal is the later word. */
const removedSince = (ws: WorkspaceLinks, c: { key: string; url: string | null }, ask: Ask) => ws.excluded.some(e => e.at > ask.at && keepsOut(e, c));
type Read = (key: string, link: string | null) => Promise<CheckResult | null>;
type CheckResult = { found: LinearIssueFacts | null } | { error: string };
const otherStays = (key: string) => `another organization's ${key} is linked here, so that one stays. The developer can remove it in the Linked items list and add this link there.`;
const excludedReason = (key: string) => `${key} was removed from this workspace's linked items, so it stays out. The developer can add it back in the Linked items list.`;
const refusal = (why: "excluded" | "cap" | "other" | "waiting", key: string, ws: WorkspaceLinks): string => why === "cap" ? LINKED_FULL : why === "other" ? `Not linked: ${otherStays(key)}`
  // A removal the developer already took back stands until Linear confirms it.
  : why === "waiting" || ws.asked?.some(a => a.key === key && a.origin === "manual") ? `Not linked: the developer linked ${key} here, and it waits for Linear, so that one stands. If yours is another issue, the developer can add it in the Linked items list instead.` : excludedReason(key);

/** The live reads, through mcpproxy like the Summary: Linear's get_issue and list_teams. */
export function liveLinkedSources(tools: SourceDirectory = sourceDirectory(), byLink?: { /** The server that lists the link's organization, or null. */ serverOf(key: string, url: string): Promise<string | null>; get(key: string, server: string): Promise<LinearIssueFacts | null> }): LinkedSources {
  const about = liveSources(tools);
  return {
    async reads(key, url) { return !!await byLink?.serverOf(key, url); },
    async issue(key, url) {
      const server = url && byLink ? await byLink.serverOf(key, url) : null;
      // Turned off or signed out since `reads`: another server's issue with the key isn't this link's.
      if (url && byLink && !server) throw new Error("No Linear server here lists this link's organization now.");
      const i = server ? await byLink!.get(key, server) : await about.linear(key); return i ? { title: i.title, state: i.state, url: i.url } : null;
    },
    async teams() {
      return parseLinearTeams(await tools.call("linear", "list_teams", {}, { reason: "which Linear keys are real", timeoutMs: 45_000, fit: false, trigger: "background" }));
    },
  };
}
