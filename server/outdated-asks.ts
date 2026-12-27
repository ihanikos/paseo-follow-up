import { appendFile, readFile, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { parsePrKey, prKeyOf } from "../shared/forge";
import type { State } from "../shared/model";
import { answeredAsks, emptyOutdatedBook, openAsks, outdatedBookSchema, planOutdated, prsToRead, type AskCard, type AskClose, type AskLine, type OutdatedBook, type PrRead } from "../shared/outdated-closes";
import { writeFileAtomic } from "./atomic-write";
import type { GithubApi } from "./github-api";
import { withGithub } from "./github-usage";

/** An outdated ask waits days, so one pass every five minutes is plenty, whatever the engine's tick. */
export const OUTDATED_PASS_GAP_MS = 5 * 60_000;
/** After a read of the PRs that failed whole, the next one waits. */
export const OUTDATED_READ_RETRY_MS = 60 * 60_000;
export const OUTDATED_LOG = "outdated-asks.jsonl";
export const OUTDATED_BOOK = "outdated-asks.json";
export const OUTDATED_LOG_MAX_BYTES = 2_000_000;

type Found = Omit<PrRead, "readAt">;
/** Reads PRs by key; one GitHub answered without is left out. Throws when nothing could be read. */
export type AskPrReader = (keys: readonly string[]) => Promise<ReadonlyMap<string, Found>>;

/**
 * Closes the asks a fact settled (shared/outdated-closes.ts has the rules). After an engine pass, at most every
 * OUTDATED_PASS_GAP_MS, it reads the PRs open asks name (each once; an open one again after a day), plans, keeps the
 * book in `outdated-asks.json` and says each new verdict once in `outdated-asks.jsonl`. While its dry run is on (it ships
 * on) that log is all that happens. Nothing is sent to any agent and none is loaded.
 */
export class OutdatedAsks {
  private book: OutdatedBook | null = null;
  private saved = "";
  private lastPass = -Infinity;
  private readFailedAt = -Infinity;
  /** Passes and Undo take turns: both write the book. */
  private tail: Promise<unknown> = Promise.resolve();
  private queued = false;
  private readonly bookPath: string;
  readonly logPath: string;
  constructor(directory: string, private deps: {
    snapshot: () => Promise<Pick<State, "workspaces">>;
    settings: () => Promise<{ dryRun: boolean }>;
    /** Still needed?'s days (Settings, Agents), null for Never. */
    quietDays: () => Promise<number | null>;
    cards: () => Promise<{ cards: AskCard[]; loaded: (agentId: string) => boolean; running: ReadonlySet<string> }>;
    readPrs: AskPrReader;
    /** Writes one close; false when the ask changed since it was judged. */
    close: (c: AskClose) => Promise<boolean>;
    /** Opens it again; throws when it can't (the agent asked something newer). */
    reopen: (c: AskClose) => Promise<void>;
    changed?: () => void;
    now?: () => number;
  }) {
    this.bookPath = join(directory, OUTDATED_BOOK);
    this.logPath = join(directory, OUTDATED_LOG);
  }
  private now() { return this.deps.now?.() ?? Date.now(); }
  private turn<T>(work: () => Promise<T>): Promise<T> { const next = this.tail.then(work); this.tail = next.catch(() => undefined); return next; }

  /** Called after every engine pass: starts a pass when one is due and never holds the engine. */
  async evaluate(): Promise<void> {
    const now = this.now();
    if (this.queued || now - this.lastPass < OUTDATED_PASS_GAP_MS) return;
    this.lastPass = now; this.queued = true;
    void this.pass(now).catch(e => console.warn(`[follow-up] outdated asks: ${e instanceof Error ? e.message : String(e)}`)).finally(() => { this.queued = false; });
  }

  /** One pass now (tests, and evaluate). */
  pass(now = this.now()): Promise<void> {
    return this.turn(async () => {
      const [{ dryRun }, quietDays, state, found, book] = await Promise.all([this.deps.settings(), this.deps.quietDays(), this.deps.snapshot(), this.deps.cards(), this.read()]);
      const asks = openAsks(state.workspaces, found.cards, found.loaded, found.running);
      // A PR some workspace tracks and just saw open needs no read of its own.
      const trackedOpen = new Set(state.workspaces.filter(w => w.enable_tracking && !w.archived).flatMap(w => w.prs.flatMap(p => p.snapshot?.complete && p.snapshot.state === "OPEN" && !p.error ? [p.key.toLowerCase()] : [])));
      const due = now - this.readFailedAt < OUTDATED_READ_RETRY_MS ? [] : prsToRead(asks, book, trackedOpen, now);
      const prs = { ...book.prs };
      if (due.length) try {
        const read = await this.deps.readPrs(due);
        for (const k of due) prs[k] = { ...(read.get(k) ?? { state: "MISSING", endedAt: null, openedAt: null }), readAt: now };
      } catch (error) { this.readFailedAt = now; console.warn(`[follow-up] couldn't read the pull requests open asks name: ${error instanceof Error ? error.message : String(error)}`); }
      const plan = planOutdated(asks, answeredAsks(state.workspaces), { ...book, prs }, trackedOpen, { now, quietDays, dryRun });
      const refused = new Set<string>();
      for (const c of plan.closes) {
        // Listed before it closes, so no ask ever goes without its Undo.
        plan.book.closes.push(c); await this.write(plan.book);
        if (!await this.deps.close(c).catch(() => false)) { refused.add(c.id); plan.book.closes.pop(); delete plan.book.said[c.id]; }
      }
      await this.write(plan.book);
      await this.log(plan.lines.filter(l => l.event !== "close" || !refused.has(l.id)));
      if (plan.closes.length > refused.size) this.deps.changed?.();
    });
  }

  /** What Follow-up closed in the last week, newest first. */
  async closed(now = this.now()): Promise<AskClose[]> {
    const book = await this.read();
    return book.closes.filter(c => now - Date.parse(c.at) < 7 * 86_400_000).sort((a, b) => b.at.localeCompare(a.at));
  }
  /** Undo: the ask is back as it was, and is never closed by Follow-up again. */
  undo(id: string): Promise<AskClose> {
    return this.turn(async () => {
      const book = await this.read(), c = (await this.closed()).find(x => x.id === id);
      if (!c) throw new Error("That isn't something Follow-up closed in the last week, so there is nothing to undo.");
      await this.deps.reopen(c);
      const at = new Date(this.now()).toISOString();
      await this.write({ ...book, closes: book.closes.filter(x => x.id !== id), undone: { ...book.undone, [id]: at } });
      await this.log([{ at, event: "undone", id, rule: "undo", reason: c.reason }]);
      this.deps.changed?.();
      return c;
    });
  }

  private async read(): Promise<OutdatedBook> {
    if (this.book) return this.book;
    try { this.book = outdatedBookSchema.parse(JSON.parse(await readFile(this.bookPath, "utf8"))); this.saved = JSON.stringify(this.book); }
    catch { this.book = emptyOutdatedBook(); }
    return this.book;
  }
  private async write(book: OutdatedBook): Promise<void> {
    this.book = book;
    const text = JSON.stringify(book);
    if (text === this.saved) return;
    await writeFileAtomic(this.bookPath, text, { mode: 0o600 });
    this.saved = text;
  }
  private async log(lines: readonly AskLine[]): Promise<void> {
    if (!lines.length) return;
    const size = await stat(this.logPath).then(s => s.size, () => 0);
    if (size > OUTDATED_LOG_MAX_BYTES) await rename(this.logPath, `${this.logPath}.1`).catch(() => undefined);
    await appendFile(this.logPath, lines.map(l => `${JSON.stringify(l)}\n`).join(""), { mode: 0o600 }).catch(() => undefined);
  }
}

/** The PR reader: one GraphQL query per gh account, for every PR asked about at once. */
export function askPrReader(api: () => Pick<GithubApi, "graphql" | "groups" | "batch">): AskPrReader {
  return async keys => {
    const out = new Map<string, Found>();
    const prs = keys.flatMap(k => { const p = parsePrKey(k); return p ? [{ repo: p.repo, number: p.number }] : []; });
    const repos = [...new Set(prs.map(p => p.repo))], github = api();
    for (const group of github.groups?.(repos) ?? repos.map(r => [r])) {
      const query = `query{${group.map((repo, r) => { const [owner, name] = repo.split("/"); return `r${r}:repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){${prs.filter(p => p.repo === repo).map(p => `p${p.number}:pullRequest(number:${p.number}){state createdAt closedAt}`).join(" ")}}`; }).join(" ")}}`;
      const body = await withGithub({ path: "linked", priority: "background" }, () => github.batch?.(group, query) ?? github.graphql(group[0]!, query, {}));
      if (!body.data || (body.errors as { type?: string }[] | undefined)?.some(e => /^RATE_LIMIT/.test(e.type ?? ""))) throw new Error("GitHub gave no answer");
      group.forEach((repo, r) => { for (const p of prs) if (p.repo === repo) { const d = body.data[`r${r}`]?.[`p${p.number}`]; if (d?.state) out.set(prKeyOf(repo, p.number).toLowerCase(), { state: d.state, endedAt: d.closedAt ?? null, openedAt: d.createdAt ?? null }); } });
    }
    return out;
  };
}
