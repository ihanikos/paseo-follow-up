import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write";
import { OTHER, questionText, replacedBy } from "../shared/questions";
import { linkify, type TextRun } from "../shared/links";
import { askPrs } from "../shared/presentation";
import { botText } from "./telegram-text";
import type { OutPicture } from "./telegram-pictures";

/**
 * a-decision-asked-on-telegram-is-answered-there: a decision an agent opens (ask_question, a needs_you decision)
 * while it handles a question the developer asked on Telegram, or any open question while the developer is on
 * Telegram with that setting on, goes to the chat as one message with one button per option
 * (docs/channels.md#decisions), the agent's pick marked Recommended as on the card. A press, a reply with an option's
 * letter, or a reply in the developer's own words (the card's Something else) records the answer exactly like Paseo's
 * card does (Engine.answer, by the developer). A bare letter counts only while one decision is open in the chat; with
 * more, the bot asks which. Answered or closed anywhere else, the message says so and loses its buttons. A decision
 * about a card with pictures (invariant 1077) sends them as one album just before the question, so the options can be
 * compared on the phone; the buttons stay on the question. Nothing here loads before the first decision goes to Telegram.
 */

/** What this needs of a Follow-up question (shared/questions.ts). */
export type DecisionQuestion = {
  id: string; title: string; question: string; options: readonly { letter: string; label: string }[]; recommend?: string | null;
  answer?: { choice: string; words?: string } | null; closed?: unknown;
  /** What the developer sends or pastes (an-ask-carries-its-text): its own message, just before the question. */
  text?: string;
  /** What it points at; a card's pictures go with it (`pictures`). */
  links?: readonly { card?: string; url?: string; label?: string }[];
};

/**
 * Where it goes: a chat, through the bot connected now (Telegram's numeric ids by default; Slack's DM and message ts
 * are strings). Kept here only; never printed.
 */
export type DecisionRoute<C extends number | string = number> = { chatId: C; bot: string; replyTo?: C | null };

/** What the line says about a decision: Telegram's HTML by default (server/telegram-text.ts), Slack's mrkdwn (server/slack-text.ts). */
export type DecisionText = {
  decision: (name: string, q: { title: string; question: string; options: readonly { letter: string; label: string }[]; recommend?: string | null; cards?: readonly string[]; asked?: readonly TextRun[]; links?: readonly { url: string; label: string }[] }) => string;
  /** The text to send, alone in its message so it can be copied or forwarded as it is. */
  decisionCopy: (text: string) => string;
  decisionButton: (o: { letter: string; label: string }, recommend?: string | null) => string;
  decided: (decision: string, how: { by: "here" | "paseo"; letter: string | null; label: string | null; words?: string | null } | "closed") => string;
  decisionSent: (letter: string, label: string) => string;
  decisionAlready: string;
  decisionWhich: (open: number) => string;
  /** A typed letter for a question that took another's place here: it may have been meant for the old one. */
  decisionChanged: string;
  decisionNoSuchOption: (letters: readonly string[]) => string;
};

type Open<C> = {
  /** The button's handle (callback data is at most 64 bytes, so never the ids themselves). */
  token: string;
  chatId: C; bot: string; messageId: C;
  /** What a reply in its thread carries (Slack: the thread's root), when that isn't `messageId` (Telegram's reply-to). */
  thread?: C;
  workspaceId: string; questionId: string; agentId: string;
  /** The message as first sent (before the filter), so the settled one is the same words with its ending changed. */
  text: string;
  options: { letter: string; label: string }[];
  at: number;
  settled: number | null;
  /** The question that took this one's place, once it closed that way. */
  replacedBy?: string;
};
type State<C> = { version: 1; open: Open<C>[] };

const TEXT_IN_PASEO = "The text to send";
export const DECISIONS_FILE = "decisions.json";
const KEPT = 200;
const KEEP_MS = 7 * 24 * 3_600_000;
/** A reply that is only an option's letter: "b", "B.", " B) ". */
const LETTER = /^\s*([a-z])\s*[.)]?\s*$/i;

export type DecisionsOptions<C extends number | string = number> = {
  /** The line's folder (decisions.json lives there). */
  directory: string;
  /** The connected bot, or null. A message sent by another bot is never edited or answered through this one. */
  bot: () => Promise<string | null>;
  /** Through the line's one outgoing path (filter, once per key); a reply to it threads to `agentId`. Null: not sent. */
  send: (route: DecisionRoute<C>, text: string, key: string, agentId: string, buttons: { text: string; data: string }[][], pictures: readonly OutPicture[],
    /** The words are the developer's text to copy: a line with markup of its own (Slack) sends them as plain text. */
    plain?: boolean) => Promise<C | null>;
  /** The pictures on the card(s) the question points at, read when it is sent (none: text only). */
  pictures?: (workspaceId: string, q: DecisionQuestion) => Promise<readonly OutPicture[]>;
  /**
   * The workspace's shown cards. A linked card whose pictures don't go along (it has none, or the line sends no pictures:
   * Slack) is named in the message, so nothing it points at is missing. Required, so no line can leave it out.
   */
  cards: (workspaceId: string) => Promise<readonly { id: string; title: string; pictures: boolean }[]>;
  /** The workspace's PRs, so one the question names is a link (an-ask-shows-its-links). None given: only what it links itself. */
  prs?: (workspaceId: string) => Promise<Parameters<typeof askPrs>[0]>;
  /** Rewrite a sent message (filtered), dropping its buttons. */
  edit: (chatId: C, messageId: C, text: string) => Promise<void>;
  /** Record the developer's answer, as the card's send does (Engine.answer): a letter, or OTHER with their words. Throws when it can't (already answered). */
  answer: (workspaceId: string, questionId: string, choice: string, words?: string) => Promise<void>;
  /** The workspace's name, for "<name> needs a decision". */
  name: (workspaceId: string) => Promise<string>;
  now?: () => number;
  token?: () => string;
  log?: (line: string) => void;
  /** What the line says (Telegram's by default) and its name in log lines. */
  text?: DecisionText;
  /**
   * Lines that post a decision inside a thread (Slack): what a reply there carries, the thread's root rather than the
   * decision's own id. In such a thread only an option's letter answers; other words are a message to the agent.
   */
  threadOf?: (route: DecisionRoute<C>, messageId: C) => C;
  channel?: string;
};

export class TelegramDecisions<C extends number | string = number> {
  private state: State<C> | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private readonly now: () => number;

  private readonly text: DecisionText;
  private readonly line: string;
  constructor(private readonly o: DecisionsOptions<NoInfer<C>>) { this.now = o.now ?? Date.now; this.text = o.text ?? botText; this.line = o.channel ?? "telegram"; }

  /** One message per question (the key), with a button per option. False: not sent now (nothing to retry: Paseo has it). */
  forward(route: DecisionRoute<C>, agentId: string, workspaceId: string, q: DecisionQuestion): Promise<boolean> {
    return this.locked(async () => {
      const s = await this.read();
      if (s.open.some(x => x.workspaceId === workspaceId && x.questionId === q.id) || q.answer || q.closed) return false;
      const options = q.options.map(o => ({ letter: o.letter, label: o.label }));
      const token = this.o.token?.() ?? Math.random().toString(36).slice(2, 10);
      const cards: string[] = q.links?.some(l => l.card) ? (await this.o.cards(workspaceId).catch(() => [])).filter(c => q.links!.some(l => l.card === c.id) && !(c.pictures && this.o.pictures)).map(c => c.title) : [];
      const key = `decision:${workspaceId}:${q.id}`;
      // Its own message, so a long press copies or forwards exactly it. When it can't go, the question says where it is.
      if (q.text) await this.o.send(route, this.text.decisionCopy(q.text), `${key}:text`, agentId, [], [], true).then(id => { if (id === null) cards.push(TEXT_IN_PASEO); }, error => {
        this.o.log?.(`${this.line}: a decision's text couldn't go; the question names it: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
        cards.push(TEXT_IN_PASEO);
      });
      // an-ask-shows-its-links: what the words name is a link in them; every other page the question links stands under it.
      const known = askPrs(this.o.prs ? await this.o.prs(workspaceId).catch(() => []) : [], q.links ?? []);
      const links = questionText(q.question, q.links ?? [], false, known.changes).below.flatMap(l => l.url ? [{ url: l.url, label: l.label?.trim() || l.url }] : []);
      const text = this.text.decision(await this.o.name(workspaceId), { title: q.title, question: q.question, options, recommend: q.recommend ?? null, cards, asked: linkify(q.question, known), links });
      const buttons = options.map(o => [{ text: this.text.decisionButton(o, q.recommend), data: `qa:${token}:${o.letter}` }]);
      const pictures = this.o.pictures ? await this.o.pictures(workspaceId, q).catch(error => { this.o.log?.(`${this.line}: a decision's pictures couldn't be read: ${String((error as Error)?.message ?? error).slice(0, 200)}`); return []; }) : [];
      // The album failing (a network error, or anything else that throws) never keeps the question off the line: it
      // goes alone under the same key (a refused album already falls back to its words inside the send).
      const send = (with_: readonly OutPicture[]) => this.o.send(route, text, key, agentId, buttons, with_);
      const messageId = await send(pictures).catch(error => {
        if (!pictures.length) throw error;
        this.o.log?.(`${this.line}: a decision's pictures couldn't go; the question goes alone: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
        return send([]);
      }).catch(error => { this.o.log?.(`${this.line}: a decision couldn't go out: ${String((error as Error)?.message ?? error).slice(0, 200)}`); return null; });
      if (messageId === null) return false;
      const now = this.now();
      s.open = [...s.open.filter(x => x.settled === null || now - x.settled < KEEP_MS), { token, chatId: route.chatId, bot: route.bot, messageId, ...(this.o.threadOf ? { thread: this.o.threadOf(route, messageId) } : {}), workspaceId, questionId: q.id, agentId, text, options, at: now, settled: null }].slice(-KEPT);
      await this.save(s);
      return true;
    });
  }

  /** A button press (`qa:<token>:<letter>`). Returns the toast. */
  press(chatId: C, data: string): Promise<string | null> {
    const m = /^qa:([a-z0-9]+):([A-Z])$/.exec(data);
    return m ? this.choose(chatId, x => x.token === m[1], m[2]) : Promise.resolve(null);
  }

  /**
   * Whether a typed message belongs to a decision here, so it never reaches an agent as a message: any text replying to
   * an open decision's message, or a bare letter (not a reply) one of the chat's open decisions offers.
   */
  async claims(chatId: C, replyTo: C | null, text: string): Promise<boolean> {
    if (!text.trim()) return false;
    const open = await this.openIn(chatId);
    const letter = LETTER.exec(text)?.[1]?.toUpperCase();
    // A reply belongs to the message it replies to: a decision's, or (anything else) not ours. In a thread (Slack) only
    // an option's letter is an answer.
    if (replyTo !== null) {
      const here = open.filter(x => replyKey(x) === replyTo);
      return here.some(x => x.thread === undefined || (!!letter && x.options.some(o => o.letter === letter)));
    }
    return !!letter && open.some(x => x.options.some(o => o.letter === letter));
  }

  /**
   * A message `claims` accepted. A reply answers that decision: an option's letter picks it, other words are the
   * developer's own answer (Something else). A bare letter answers the chat's only open decision; with more open, it
   * answers none and the bot asks which. Returns what the bot says back, if anything.
   */
  async typed(chatId: C, replyTo: C | null, text: string): Promise<string | null> {
    const open = await this.openIn(chatId);
    const letter = LETTER.exec(text)?.[1]?.toUpperCase() ?? null;
    const here = replyTo !== null ? open.filter(x => replyKey(x) === replyTo) : [];
    // Two open in one thread (Slack): a letter there could be either, so the line asks which (a button says it).
    if (here.length > 1) return this.text.decisionWhich(here.length);
    const replied = here[0];
    // The same once one took the other's place: the letter may be for the one the developer read (an-ask-carries-its-text).
    if (replied?.thread !== undefined && letter && await this.tookPlace(replied)) return this.text.decisionChanged;
    if (replied) {
      if (letter && replied.options.some(o => o.letter === letter)) { await this.choose(chatId, x => x.token === replied.token, letter); return null; }
      if (letter && replied.options.length) return this.text.decisionNoSuchOption(replied.options.map(o => o.letter));
      await this.choose(chatId, x => x.token === replied.token, OTHER, text.trim());
      return null;
    }
    const offering = open.filter(x => !!letter && x.options.some(o => o.letter === letter));
    if (replyTo !== null || !letter || !offering.length) return null;
    if (open.length > 1) return this.text.decisionWhich(open.length);
    if (await this.tookPlace(offering[0])) return this.text.decisionChanged;
    await this.choose(chatId, x => x.token === offering[0].token, letter);
    return null;
  }

  /**
   * Follow-up's questions changed (the store's save): a decision answered or closed anywhere else updates its message
   * once and loses its buttons. Costs one read of decisions.json, and only once one was sent.
   */
  questionsChanged(workspaces: readonly { id: string; questions?: readonly DecisionQuestion[] }[]): Promise<void> {
    return this.locked(async () => {
      const s = await this.read();
      const bot = await this.o.bot();
      let dirty = false;
      for (const x of s.open.filter(x => x.settled === null && x.bot === bot)) {
        const q = workspaces.find(w => w.id === x.workspaceId)?.questions?.find(q => q.id === x.questionId);
        if (q && !q.answer && !q.closed) continue;
        const choice = q?.answer?.choice ?? null;
        const option = x.options.find(o => o.letter === choice) ?? null;
        const text = q?.answer ? this.text.decided(x.text, { by: "paseo", letter: option?.letter ?? null, label: option?.label ?? null, words: q.answer.words ?? null }) : this.text.decided(x.text, "closed");
        try { await this.o.edit(x.chatId, x.messageId, text); } catch (error) { this.o.log?.(`${this.line}: a decision's message couldn't be updated: ${String((error as Error)?.message ?? error).slice(0, 200)}`); }
        const next = q?.answer ? null : replacedBy(q?.closed);
        if (next) x.replacedBy = next;
        x.settled = this.now(); dirty = true;
      }
      if (dirty) await this.save(s);
    });
  }

  private choose(chatId: C, which: (x: Open<C>) => boolean, letter: string, words?: string): Promise<string | null> {
    return this.locked(async () => {
      const s = await this.read();
      const x = s.open.find(x => x.chatId === chatId && which(x));
      if (!x || x.bot !== await this.o.bot()) return null;
      const option = x.options.find(o => o.letter === letter);
      if (!option && letter !== OTHER) return null;
      if (x.settled !== null) return this.text.decisionAlready;
      try { await this.o.answer(x.workspaceId, x.questionId, letter, words); } catch (error) {
        // Answered or closed in Paseo a moment ago: the store's change updates the message.
        this.o.log?.(`${this.line}: a decision's answer wasn't taken: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
        return this.text.decisionAlready;
      }
      x.settled = this.now();
      await this.save(s);
      const how = option ? { by: "here" as const, letter, label: option.label } : { by: "here" as const, letter: null, label: null, words: words ?? null };
      await this.o.edit(x.chatId, x.messageId, this.text.decided(x.text, how)).catch(() => undefined);
      return option ? this.text.decisionSent(letter, option.label) : null;
    });
  }

  /** Whether this decision took the place of one that also went to this chat (in its thread, on a threaded line). */
  private async tookPlace(x: Open<C>): Promise<boolean> {
    return (await this.read()).open.some(o => o.replacedBy === x.questionId && o.workspaceId === x.workspaceId && o.chatId === x.chatId && o.bot === x.bot && o.thread === x.thread);
  }

  private async openIn(chatId: C): Promise<Open<C>[]> {
    const bot = await this.o.bot();
    return (await this.read()).open.filter(x => x.chatId === chatId && x.settled === null && x.bot === bot);
  }

  private locked<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }
  private async read(): Promise<State<C>> {
    if (this.state) return this.state;
    try {
      const s = JSON.parse(await readFile(join(this.o.directory, DECISIONS_FILE), "utf8")) as State<C>;
      this.state = s?.version === 1 && Array.isArray(s.open) ? s : { version: 1, open: [] };
    } catch { this.state = { version: 1, open: [] }; }
    return this.state;
  }
  private async save(s: State<C>): Promise<void> {
    await writeFileAtomic(join(this.o.directory, DECISIONS_FILE), JSON.stringify(s), { mkdir: true });
  }
}

/** What a reply to this decision carries: its thread's root on a threaded line, else its own id. */
const replyKey = <C>(x: Open<C>): C => x.thread ?? x.messageId;

/** The same engine for any line (Slack passes its text, its channel and string ids). */
export { TelegramDecisions as ChannelDecisions };
