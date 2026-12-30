import { appendFile, readFile, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { parsePrKey, prKeyOf } from "../shared/forge";
import type { State } from "../shared/model";
import { realPrError } from "../shared/pr-error";
import { answeredAsks, askOfId, emptyOutdatedBook, openAsks, outdatedBookSchema, planOutdated, prsToRead, type AskCard, type AskClose, type AskLine, type AskMark, type OutdatedBook, type PrRead } from "../shared/outdated-closes";
import { writeFileAtomic } from "./atomic-write";
import type { GithubApi } from "./github-api";
import { withGithub } from "./github-usage";

/** An outdated ask waits days, so one pass every five minutes is plenty, whatever the engine's tick. */
export const OUTDATED_PASS_GAP_MS = 5 * 60_000;
/** A PR that couldn't be read waits this long; the others don't wait for it. */
export const OUTDATED_READ_RETRY_MS = 60 * 60_000;
export const OUTDATED_LOG = "outdated-asks.jsonl";
export const OUTDATED_BOOK = "outdated-asks.json";
export const OUTDATED_LOG_MAX_BYTES = 2_000_000;

const messageOf = (e: unknown) => e instanceof Error ? e.message : String(e);

type Found = Omit<PrRead, "readAt">;
/** Reads PRs by key: `found` what GitHub answered with, `failed` the keys nobody answered for (asked for again later). A key in neither can't be seen. */
export type AskPrReader = (keys: readonly string[]) => Promise<{ found: ReadonlyMap<string, Found>; failed: readonly string[] }>;

/**
 * Closes the asks a fact settled (shared/outdated-closes.ts has the rules). After an engine pass, at most every
 * OUTDATED_PASS_GAP_MS, it reads the PRs open asks name (each once; an open one again after a day), plans, keeps the
 * book in `outdated-asks.json` and says each new verdict once in `outdated-asks.jsonl`. While its dry run is on (off by
 * default) that log is all that happens. Nothing is sent to any agent and none is loaded.
 */
export class OutdatedAsks {
  private book: OutdatedBook | null = null;
  private saved = "";
  private lastPass = -Infinity;
  /** When each PR that couldn't be read was last tried. */
  private readonly unread = new Map<string, number>();
  private warned = "";
  /** Asks something they name is over for, and why that doesn't settle them: the last pass's. */
  private doubts: ReadonlyMap<string, string> = new Map();
  /** Passes and Undo take turns: both write the book. */
  private tail: Promise<unknown> = Promise.resolve();
  private queued = false;
  private readonly bookPath: string;
  readonly logPath: string;
  constructor(directory: string, private deps: {
    snapshot: () => Promise<Pick<State, "workspaces">>;
    settings: () => Promise<{ dryRun: boolean }>;
    /** Still needed?'s days (Settings, Agents), null for Never, and the tasks it lists (`<workspace>/<task>`). */
    quiet: () => Promise<{ days: number | null; tasks: ReadonlySet<string>; /** Its row is hidden for now. */ hidden: boolean }>;
    cards: () => Promise<{ cards: AskCard[]; loaded: (agentId: string) => boolean; running: ReadonlySet<string>; /** The agents in Later. */ later: ReadonlySet<string> }>;
    readPrs: AskPrReader;
    /** Writes one close; false when the ask changed since it was judged. */
    close: (c: AskClose) => Promise<boolean>;
    /** Opens it again; throws when it can't (the agent asked something newer). */
    reopen: (c: AskClose) => Promise<void>;
    /** Moves one to Still needed?, or back. */
    mark: (m: AskMark) => Promise<void>;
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
    void this.pass(now).then(() => { this.warned = ""; }, e => {
      const why = messageOf(e);
      if (why !== this.warned) console.warn(`[follow-up] outdated asks: pass skipped: ${why}`);
      this.warned = why;
    }).finally(() => { this.queued = false; });
  }

  /** One pass now (tests, and evaluate). */
  pass(now = this.now()): Promise<void> {
    return this.turn(async () => {
      const [{ dryRun }, quiet, state, found, book] = await Promise.all([this.deps.settings(), this.deps.quiet(), this.deps.snapshot(), this.deps.cards(), this.read()]);
      const asks = openAsks(state.workspaces, found.cards, found.loaded, found.running, found.later, now);
      // A PR some workspace tracks and just saw open needs no read of its own.
      const trackedOpen = new Set(state.workspaces.filter(w => w.enable_tracking && !w.archived).flatMap(w => w.prs.flatMap(p => p.snapshot?.complete && p.snapshot.state === "OPEN" && !realPrError(p.error) ? [p.key.toLowerCase()] : [])));
      for (const [k, at] of this.unread) if (now - at >= OUTDATED_READ_RETRY_MS) this.unread.delete(k);
      const due = prsToRead(asks, book, new Set([...trackedOpen, ...this.unread.keys()]), now);
      const prs = { ...book.prs };
      if (due.length) {
        const { found, failed } = await this.deps.readPrs(due).catch(error => { console.warn(`[follow-up] couldn't read the pull requests open asks name: ${messageOf(error)}`); return { found: new Map<string, Found>(), failed: due }; });
        for (const k of failed) this.unread.set(k, now);
        for (const k of due) if (!this.unread.has(k)) prs[k] = { ...(found.get(k) ?? { state: "MISSING", endedAt: null, openedAt: null }), readAt: now };
      }
      const plan = planOutdated(asks, answeredAsks(state.workspaces), { ...book, prs }, trackedOpen, { now, quietDays: quiet.days, dryRun, quietTasks: quiet.tasks, hidden: quiet.hidden, cards: found.cards });
      this.doubts = plan.doubts;
      const refused = new Set<string>();
      for (const c of plan.closes) {
        // Listed before it closes, so no ask ever goes without its Undo.
        plan.book.closes.push(c); await this.write(plan.book);
        if (!await this.deps.close(c).catch(() => false)) { refused.add(c.id); plan.book.closes.pop(); delete plan.book.said[c.id]; }
      }
      await this.write(plan.book);
      for (const m of plan.marks) await this.deps.mark(m).catch(e => console.warn(`[follow-up] couldn't move ${m.id}: ${e instanceof Error ? e.message : String(e)}`));
      await this.log(plan.lines.filter(l => l.event !== "close" || !refused.has(l.id)));
      if (plan.closes.length > refused.size || plan.marks.length) this.deps.changed?.();
    });
  }

  doubtOf(id: string): string | null { return this.doubts.get(id) ?? null; }

  /** What Follow-up closed in the last week, newest first. */
  async closed(now = this.now()): Promise<AskClose[]> {
    const book = await this.read();
    return book.closes.filter(c => now - Date.parse(c.at) < 7 * 86_400_000).sort((a, b) => b.at.localeCompare(a.at));
  }
  /** Still needed?'s Keep: back in Needs you, and not asked about again for another period. */
  keep(id: string): Promise<void> {
    return this.turn(async () => {
      const book = await this.read(), at = new Date(this.now()).toISOString(), { [id]: _old, ...old } = book.old;
      await this.write({ ...book, old, kept: { ...book.kept, [id]: at } });
      await this.deps.mark({ ...askOfId(id), quiet: null });
      await this.log([{ at, event: "keep", id, rule: "keep", reason: "Still needed." }]);
      this.deps.changed?.();
    });
  }
  /** The same for still_needed, which says so when the list can't be read and still answers with its tasks. */
  async listed(): Promise<{ closed?: Pick<AskClose, "id" | "workspaceId" | "title" | "reason" | "at">[]; closedError?: string }> {
    try { return { closed: (await this.closed()).map(({ id, workspaceId, title, reason, at }) => ({ id, workspaceId, title, reason, at })) }; }
    catch (error) { return { closedError: messageOf(error) }; }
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

  /** Only a missing file is an empty book: any other failure throws, so nothing writes over the Undos and the week's list it holds. */
  private async read(): Promise<OutdatedBook> {
    if (this.book) return this.book;
    try {
      const text = await readFile(this.bookPath, "utf8").catch(e => { if ((e as NodeJS.ErrnoException).code === "ENOENT") return null; throw e; });
      if (text === null) return this.book = emptyOutdatedBook();
      const book = outdatedBookSchema.parse(JSON.parse(text));
      this.saved = JSON.stringify(book);
      return this.book = book;
    } catch (error) {
      // The parser's own message can quote the file, which holds the asks' words: the log gets the kind of failure only.
      const kind = (error as NodeJS.ErrnoException).code ?? (error instanceof SyntaxError ? "not valid JSON" : "not in the expected form");
      throw new Error(`Follow-up can't read the list of asks it closed (${OUTDATED_BOOK}: ${kind}). Nothing was changed.`);
    }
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

/** The PR reader: one GraphQL query per gh account, for every PR asked about at once. An account that fails holds back only its own PRs. */
/** `issues`: the numbers may be issues too, which only GitHub has beside its pull requests. */
export function askPrReader(api: () => Pick<GithubApi, "graphql" | "groups" | "batch">, issues = false): AskPrReader {
  const field = (n: number) => issues ? `p${n}:issueOrPullRequest(number:${n}){... on Issue{state createdAt closedAt} ... on PullRequest{state createdAt closedAt title}}` : `p${n}:pullRequest(number:${n}){state createdAt closedAt title}`;
  return async keys => {
    const found = new Map<string, Found>(), failed: string[] = [];
    const prs = keys.flatMap(k => { const p = parsePrKey(k); return p ? [{ repo: p.repo, number: p.number }] : []; });
    const repos = [...new Set(prs.map(p => p.repo))], github = api();
    for (const group of github.groups?.(repos) ?? repos.map(r => [r])) try {
      const query = `query{${group.map((repo, r) => { const [owner, name] = repo.split("/"); return `r${r}:repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){${prs.filter(p => p.repo === repo).map(p => field(p.number)).join(" ")}}`; }).join(" ")}}`;
      const body = await withGithub({ path: "linked", priority: "background" }, () => github.batch?.(group, query) ?? github.graphql(group[0]!, query, {}));
      if (!body.data || (body.errors as { type?: string }[] | undefined)?.some(e => /^RATE_LIMIT/.test(e.type ?? ""))) throw new Error("GitHub gave no answer");
      group.forEach((repo, r) => { for (const p of prs) if (p.repo === repo) { const d = body.data[`r${r}`]?.[`p${p.number}`]; if (d?.state) found.set(prKeyOf(repo, p.number).toLowerCase(), { state: d.state, endedAt: d.closedAt ?? null, openedAt: d.createdAt ?? null, ...(d.title ? { title: d.title } : {}) }); } });
    } catch (error) {
      console.warn(`[follow-up] couldn't read the pull requests open asks name in ${group.length} ${group.length === 1 ? "repository" : "repositories"}: ${messageOf(error)}`);
      failed.push(...prs.filter(p => group.includes(p.repo)).map(p => prKeyOf(p.repo, p.number).toLowerCase()));
    }
    return { found, failed };
  };
}
