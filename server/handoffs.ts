import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write";
import { handoffReport, type HandoffEvent, type HandoffOrigin } from "../shared/handoff";
import type { RelayOrigin } from "../shared/relay";
import { cacheAge } from "../shared/cache-age";

/**
 * assistant-hands-big-work-to-a-workspace (docs/ai-roles.md#big-work-goes-to-a-workspace): the workspaces the Assistant
 * handed work to, and where the developer asked for it. When one exists, finishes (declare_done) or asks the developer
 * something, Follow-up tells the Assistant once, with the workspace's name and link, so it can tell the developer
 * where they asked (chat, Telegram, Slack). The ask itself stays the workspace's own Needs-you card: nothing is copied.
 *
 * `handoffs.json` holds only ids, a title, the channel and whose chat it was; nothing runs while it is empty (one read, then memory).
 */

export const HANDOFFS_FILE = "handoffs.json";
/** Kept: the newest this many, none older than this. */
const HANDOFFS_KEPT = 100;
const HANDOFFS_KEEP_MS = 30 * 24 * 3_600_000;

type Handoff = {
  id: string;
  dispatchId: string | null;
  workspaceId: string | null;
  agentId: string | null;
  title: string;
  origin: HandoffOrigin;
  at: number;
  /** What the Assistant was told already: "started", "done:<n>", "ask:<question id>". */
  told: string[];
  /** Not big work handed over: only its start is said, where they asked. */
  startOnly?: true;
  /** the-start-is-said-where-they-asked: Follow-up's own line there, for its Undo. */
  line?: SentLine;
};
type HandoffsState = { version: 1; handoffs: Handoff[] };

/** The line that says what started, on Slack or Telegram. */
export type SentLine = { chat: string; message: string };

export type HandoffsOptions = {
  directory: string;
  /** Sends the Assistant one message, once per key (the message queue's `enqueueOnce`); `chat`: whose work it is on Telegram, as kept (shared/relay.ts). */
  tell(text: string, key: string, chat: string | null | undefined): Promise<void>;
  /** The workspace's link in the Paseo app, or null when it can't be built (shared/handoff.ts `workspaceLink`). */
  link(workspaceId: string): Promise<string | null>;
  /** The workspace's name as Home shows it. */
  name(workspaceId: string): Promise<string>;
  /**
   * Says on that line what started, with an Undo button that carries `undo` (the dispatch id). Null: it can't be said
   * there now, so the Assistant is told instead.
   */
  say?(origin: RelayOrigin, start: { name: string; link: string | null; undo: string }, key: string): Promise<SentLine | null>;
  /** Writes that line anew, without its button. */
  resay?(origin: RelayOrigin, line: SentLine, undone: { name: string; kept: string | null }): Promise<void>;
  now?: () => number;
  log?: (line: string) => void;
};

export class Handoffs {
  private state: HandoffsState | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private readonly now: () => number;
  constructor(private readonly o: HandoffsOptions) { this.now = o.now ?? Date.now; }

  /** One change at a time, in order. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  /**
   * The Assistant started a handoff: through New's dispatch (`dispatchId`, its workspace comes later through `created`)
   * or directly (`workspaceId`, told at once).
   */
  started(input: { dispatchId?: string; workspaceId?: string; agentId?: string; title: string; origin: HandoffOrigin; startOnly?: true }): Promise<void> {
    return this.serial(async () => {
      const s = await this.read();
      const h: Handoff = { id: input.dispatchId ?? input.workspaceId ?? `${this.now()}`, dispatchId: input.dispatchId ?? null, workspaceId: input.workspaceId ?? null, agentId: input.agentId ?? null, title: input.title, origin: input.origin, at: this.now(), told: [], ...(input.startOnly ? { startOnly: true as const } : {}) };
      // Remembered by its claim already, with where the quoted message came from: that is where they asked.
      const was = s.handoffs.find(x => x.id === h.id);
      if (was) Object.assign(h, { workspaceId: h.workspaceId ?? was.workspaceId, agentId: h.agentId ?? was.agentId, origin: was.origin ?? h.origin, told: was.told, ...(was.line ? { line: was.line } : {}) });
      s.handoffs = [...s.handoffs.filter(x => x.id !== h.id), h];
      await this.save(s);
      if (h.workspaceId) await this.report(s, h, "started", { kind: "started" });
    });
  }

  /** New's dispatch created the workspace (its afterCreate): a handoff waiting for it learns where it is. */
  created(input: { dispatchId: string; workspaceId: string; agentId: string | null }): Promise<void> {
    return this.serial(async () => {
      const s = await this.read();
      const h = s.handoffs.find(x => x.dispatchId === input.dispatchId);
      if (!h || h.workspaceId) return;
      h.workspaceId = input.workspaceId; h.agentId = input.agentId;
      await this.save(s);
      await this.report(s, h, "started", { kind: "started" });
    });
  }

  /** Where Follow-up itself says that this start happened, or null: then the Assistant says it. */
  async saidOn(dispatchId: string): Promise<HandoffOrigin> {
    return this.o.say ? this.serial(async () => (await this.read()).handoffs.find(x => x.dispatchId === dispatchId)?.origin ?? null) : null;
  }

  /** Undone, from that line or anywhere else: the line says so. `kept`: why the workspace stayed. */
  undone(dispatchId: string, kept: string | null): Promise<void> {
    return this.serial(async () => {
      const h = (await this.read()).handoffs.find(x => x.dispatchId === dispatchId);
      if (h?.line && h.origin) await this.o.resay?.(h.origin, h.line, { name: h.title, kept }).catch(error => this.o.log?.(`a start's line couldn't be updated: ${String((error as Error)?.message ?? error).slice(0, 200)}`));
    });
  }
  /** Whether the Undo pressed in this chat is that start's own. */
  pressedIn(chat: string, dispatchId: string): Promise<boolean> {
    return this.serial(async () => (await this.read()).handoffs.some(x => x.dispatchId === dispatchId && x.line?.chat === chat));
  }

  /**
   * A handed-over workspace's agent opened questions for the developer (ask_question, needs_you decisions). Those that
   * belong on a line go to the Assistant with the others there instead (server/decision-bundle.ts).
   */
  asked(workspaceId: string | null, questions: readonly { id: string; title: string }[]): Promise<void> {
    if (!workspaceId || !questions.length) return Promise.resolve();
    return this.serial(async () => {
      const s = await this.read();
      const h = s.handoffs.find(x => x.workspaceId === workspaceId && !x.startOnly);
      if (!h) return;
      for (const q of questions) await this.report(s, h, `ask:${q.id}`, { kind: "asks", question: q.title });
    });
  }

  /** Where the developer asked for a handed-over workspace's work; null when that was in Paseo, or nobody handed it over. */
  originOf(workspaceId: string): Promise<HandoffOrigin> {
    return this.serial(async () => (await this.read()).handoffs.find(x => x.workspaceId === workspaceId && !x.startOnly)?.origin ?? null);
  }

  /** A handed-over workspace declared Done (and it held: no blockers). Each later Done is told again. */
  done(workspaceId: string | null, summary: string | null): Promise<void> {
    if (!workspaceId) return Promise.resolve();
    return this.serial(async () => {
      const s = await this.read();
      const h = s.handoffs.find(x => x.workspaceId === workspaceId && !x.startOnly);
      if (!h) return;
      await this.report(s, h, `done:${h.told.filter(t => t.startsWith("done:")).length + 1}`, { kind: "done", summary });
    });
  }

  private async report(s: HandoffsState, h: Handoff, what: string, event: HandoffEvent): Promise<void> {
    if (h.told.includes(what) || !h.workspaceId) return;
    // Right after its start, Paseo's name for it is the first message cut in the middle of a word.
    const [name, link] = await Promise.all([event.kind === "started" ? h.title : this.o.name(h.workspaceId).catch(() => h.title), this.o.link(h.workspaceId).catch(() => null)]);
    const key = `handoff:${h.id}:${what}`;
    if (event.kind === "started" && h.origin && h.dispatchId && this.o.say) {
      const line = await this.o.say(h.origin, { name: name || h.title, link, undo: h.dispatchId }, key).catch(error => { this.o.log?.(`a start couldn't be said where they asked: ${String((error as Error)?.message ?? error).slice(0, 200)}`); return null; });
      if (line) h.line = line;
    }
    if (!h.line || event.kind !== "started") await this.o.tell(handoffReport({ name: name || h.title, link, origin: h.origin, event }), key, h.origin?.chat);
    h.told.push(what);
    await this.save(s);
  }

  private async read(): Promise<HandoffsState> {
    if (this.state) return this.state;
    try {
      const s = JSON.parse(await readFile(join(this.o.directory, HANDOFFS_FILE), "utf8")) as HandoffsState;
      this.state = s?.version === 1 && Array.isArray(s.handoffs) ? s : { version: 1, handoffs: [] };
    } catch { this.state = { version: 1, handoffs: [] }; }
    return this.state;
  }
  private async save(s: HandoffsState): Promise<void> {
    const now = this.now();
    s.handoffs = s.handoffs.filter(h => cacheAge(now, h.at) < HANDOFFS_KEEP_MS).slice(-HANDOFFS_KEPT);
    await writeFileAtomic(join(this.o.directory, HANDOFFS_FILE), JSON.stringify(s), { mkdir: true });
  }
}
