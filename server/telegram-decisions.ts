import { createHash } from "node:crypto";
import { jsonIfThere } from "./kept-file";
import { join } from "node:path";
import { writeFileAtomic } from "./atomic-write";
import { OTHER, cameBack, questionText, replacedBy, underTitle } from "../shared/questions";
import { clipText } from "../shared/clip-text";
import { clipLinked, linkify, type TextRun } from "../shared/links";
import { askPrs } from "../shared/presentation";
import { NotWhole, wholeInChat } from "./card-acts";
import { CardChanged, onALine, startButton, startsOf, type Shown } from "./held-plans";
import { buttonLabels, hasLine, namesOption, optionsApart, parts, recommendedIn, SHOWS, sideBySide, startsWithTitle } from "./line-decision";
import { botText } from "./telegram-text";
import { missingNote, type OutPicture } from "./telegram-pictures";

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
 *
 * buttons-under-the-assistants-message: the Assistant puts an agent's decision in its own words (`put`), and the buttons
 * go under that message, one message per decision. There a letter answers only when it can't mean anything else;
 * every other message goes to the Assistant.
 *
 * decisions-a-person-can-read: what a reader doesn't need to choose is never posted by itself. A text to send, and what
 * a new agent is told, stand behind a button and come into the chat on a press (`show`), whole.
 */

/** What this needs of a Follow-up question (shared/questions.ts). */
export type DecisionQuestion = {
  id: string; title: string; question: string; options: readonly { letter: string; label: string }[]; recommend?: string | null;
  answer?: { choice: string; words?: string; by?: string } | null; closed?: unknown;
  /** What the developer sends or pastes (an-ask-carries-its-text): behind a button. */
  text?: string;
  /** What it points at; a card's pictures go with it (`pictures`). */
  links?: readonly { card?: string; url?: string; label?: string }[];
  /** The starts its options run (a-press-runs-its-plan): said in the message. */
  plans?: unknown[];
  /** Not on a line, but for why it asks when the question only says its title again, and why a card came back (`cameBack`). */
  background?: string | null;
};

/**
 * Where it goes: a chat, through the bot connected now (Telegram's numeric ids by default; Slack's DM and message ts
 * are strings). Kept here only; never printed.
 */
export type DecisionRoute<C extends number | string = number> = { chatId: C; bot: string; replyTo?: C | null; /** The decisions its messages are about. */ asks?: readonly { workspaceId: string; questionId: string }[] };

/** What the line says about a decision: Telegram's HTML by default (server/telegram-text.ts), Slack's mrkdwn (server/slack-text.ts). */
export type DecisionText = {
  decision: (name: string, q: { title: string; question: string; options: readonly { letter: string; label: string; /** What stands on the lines below it. */ under?: string | null }[]; recommend?: string | null; cards?: readonly string[]; asked?: readonly TextRun[]; links?: readonly { url: string; label: string }[]; /** Sent again (`forward`'s `again`). */ again?: boolean }) => string;
  /** A text a press shows, alone in its message so it can be copied or forwarded as it is. `copied` reads one back. */
  decisionCopy: (text: string) => string;
  copied: (text: string) => string;
  /** What a decision asks, as a line of its own above its words. */
  asks: (title: string) => string;
  /** How many characters the line takes in one message, less room for the line added once it is answered. */
  max?: number;
  /** How many it takes with that line in it. */
  most?: number;
  /** The line has a style for the recommended option's button. */
  highlights?: boolean;
  /** A message as the developer reads it. */
  read: (text: string) => string;
  decided: (decision: string, how: { by: "here" | "paseo" | "agent"; letter: string | null; label: string | null; words?: string | null } | "closed" | /** The card changed and went out again, here or in another chat. */ "changed" | "changed elsewhere") => string;
  decisionSent: (letter: string, label: string) => string;
  decisionAlready: string;
  decisionClosed: string;
  decisionFailed: string;
  /** A press or a letter on a message whose card starts something else by now: nothing started, and the card was sent again, or couldn't be. */
  decisionStale: string;
  /** The message an option sends is longer than the line shows. */
  decisionNotWhole: string;
  decisionStaleUnsent: string;
  /** The same on a message in another chat or thread than the one the card went to. */
  decisionStaleElsewhere: string;
  escaped: (text: string) => string;
  /** The line over one that goes here because the Assistant is still out. */
  straight: (name: string) => string;
  decisionWhich: (open: number) => string;
  /** A typed letter for a question that took another's place here: it may have been meant for the old one. */
  decisionChanged: string;
  decisionNoSuchOption: (letters: readonly string[]) => string;
} & { [K in keyof typeof SHOWS]: (typeof SHOWS)[K] extends string ? string : (typeof SHOWS)[K] };

type Open<C> = {
  /** The button's handle (callback data is at most 64 bytes, so never the ids themselves). */
  token: string;
  chatId: C; bot: string; messageId: C;
  /** What a reply in its thread carries (Slack: the thread's root), when that isn't `messageId` (Telegram's reply-to). */
  thread?: C;
  workspaceId: string; questionId: string; agentId: string;
  /** The message as first sent (before the filter), so the settled one is the same words with its ending changed. */
  text: string;
  /** `start`: the button's short words on an option that starts work. `starts`: which starts the message showed there. */
  options: { letter: string; label: string; start?: string; starts?: string; /** Everything a press there does stands in the message (a-press-runs-any-plan). */ whole?: true; /** The line hid something of the message (redaction), so a press there does nothing. */ hidden?: true }[];
  at: number;
  settled: number | null;
  /** The question that took this one's place, once it closed that way. */
  replacedBy?: string;
  /**
   * Under a message of the Assistant's (`put`): that message's key. `text` is then its words (and what they point at)
   * alone, and `outcome` the line that says how this one ended. Until 2.12.0-beta.9 one message could ask several: they
   * share the key, in order.
   */
  put?: string; /** A card sent again (`forward`'s `again`), by the starts it showed. */ again?: string; /** Its card went out again, with other starts. */ stale?: true | "elsewhere"; title?: string; recommend?: string | null; outcome?: string; closed?: true;
  /** The message couldn't be rewritten when this one ended: a press tries again. */
  unsaid?: true;
  /** What its other buttons show: "t" its text to send, a letter what is told to the agent that option starts. */
  shows?: string[];
  /** What a press showed, and the messages it is in: once each. Without `done` a part didn't go, and a press sends the rest. */
  showed?: { what: string; ids: C[]; done?: true }[];
};
/** A decision to put under the Assistant's message; `question` null when there is none by that id. `text`: its own words, when several go. */
export type PutDecision = { workspaceId: string; questionId: string; question: DecisionQuestion | null; text?: string };
/**
 * `messages`: each that goes with this send, as the developer reads it, with its buttons and what stands behind them. One
 * that went out before under the key isn't among them: `duplicate` when that is all of them, else `before` names it.
 * `sent`: something is out, the opening line too. `notSent`: which didn't go, and why.
 */
export type Put<C> = { id: C | null; sent: boolean; messages: string[]; duplicate?: true; before?: string[]; notSent?: string[] };
/**
 * What a send put on the line, as its redaction left it then: the words, the captions in their order, and the labels of
 * the buttons that went. The read-back shows these; filtering again could give what later rules make of them.
 */
export type SentWords = { text: string; captions?: readonly string[]; labels?: readonly { text: string; data: string }[] };
/** A message that is out: its id, what went (`read`), and with pictures how many went and the notes about the others. `before`: it went earlier, under the same key. */
export type Out<C> = { id: C; pictures?: number; notes?: readonly string[]; before?: boolean; read?: SentWords };
/** Some of it went out and the rest didn't: the same key sends only the rest. */
export class PartlySent extends Error {}
/** What became of a message for the line itself. */
export type Went = "sent" | "nothing" | "refused";
/** `primary`: the recommended one, for a line that has a style for it (Slack). */
export type Button = { text: string; data: string; primary?: true };
type State<C> = { version: 1; open: Open<C>[] };

export const DECISIONS_FILE = "decisions.json";
const KEPT = 200;
/** A title or an answer in the lines under a message, and pictures in one album. */
const TITLE_MAX = 80, ALBUM_MAX = 10;
const KEEP_MS = 7 * 24 * 3_600_000;
/** A reply that is only an option's letter: "b", "B.", " B) ". */
const LETTER = /^\s*([a-z])\s*[.)]?\s*$/i;

export type DecisionsOptions<C extends number | string = number> = {
  /** The line's folder (decisions.json lives there). */
  directory: string;
  /** The connected bot, or null. A message sent by another bot is never edited or answered through this one. */
  bot: () => Promise<string | null>;
  /** Through the line's one outgoing path (filter, once per key); a reply to it threads to `agentId`. The id alone: all of it went, now. Null: not sent. */
  send: (route: DecisionRoute<C>, text: string, key: string, agentId: string, buttons: Button[][], pictures: readonly OutPicture[],
    /** The words are the developer's text to copy: a line with markup of its own (Slack) sends them as plain text. */
    plain?: boolean) => Promise<Out<C> | C | null>;
  /**
   * What the line shows of a text once it hid what it must (redaction); null: it can't say. A press does only what stood
   * there whole, so without this no option that does something is pressed on the line. `plain`: a button's label or a note, no markup.
   */
  shown?: (text: string, plain?: boolean) => Promise<string | null>;
  /** The question as it is now, for what a press shows of it. */
  question?: (workspaceId: string, questionId: string) => Promise<DecisionQuestion | null>;
  /** The most characters one message holds, and one that must stay in one piece to be copied. */
  longest?: number; piece?: number;
  /** The pictures on the card(s) the question points at, at most `room`, read when it is sent (none: text only), and the titles of the cards it had to cut (`left`), which the message names. */
  pictures?: (workspaceId: string, q: DecisionQuestion, room: number) => Promise<{ pictures: readonly OutPicture[]; left: readonly string[] }>;
  /**
   * The workspace's shown cards. A linked card whose pictures don't go along (it has none, or the line sends no pictures:
   * Slack) is named in the message, so nothing it points at is missing. Required, so no line can leave it out.
   */
  cards: (workspaceId: string) => Promise<readonly { id: string; title: string; pictures: boolean }[]>;
  /** The workspace's PRs, so one the question names is a link (an-ask-shows-its-links). None given: only what it links itself. */
  prs?: (workspaceId: string) => Promise<Parameters<typeof askPrs>[0]>;
  /** Rewrite a sent message (filtered), keeping only these buttons (none: all go). */
  edit: (chatId: C, messageId: C, text: string, buttons?: Button[][]) => Promise<void>;
  /** Record the developer's answer, as the card's send does (Engine.answer): a letter, or OTHER with their words. Throws when it can't (already answered). */
  answer: (workspaceId: string, questionId: string, choice: string, words?: string, /** What the message said the option starts: one that starts anything else throws CardChanged. */ shown?: Shown) => Promise<void>;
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
  /** There, the last message the line sent in a thread: a letter answers only what was said last. */
  newest?: (thread: C) => Promise<C | null>;
  channel?: string;
};

export class TelegramDecisions<C extends number | string = number> {
  private state: State<C> | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private readonly now: () => number;

  private readonly text: DecisionText;
  private readonly line: string;
  constructor(private readonly o: DecisionsOptions<NoInfer<C>>) { this.now = o.now ?? Date.now; this.text = o.text ?? botText; this.line = o.channel ?? "telegram"; }

  /** One message per question (the key), and one more each time the card has other starts (`again`: it came back, or a press found it changed), with a button per option. False: it doesn't go (settled, there already, or filtered). Throws when it can't go now; tried again, it goes once. */
  forward(route: DecisionRoute<C>, agentId: string, workspaceId: string, q: DecisionQuestion, again?: boolean): Promise<boolean> {
    return this.post(route, agentId, workspaceId, q, false, again).then(r => r === "sent");
  }
  /**
   * The same because the Assistant is still out (still-out-after-ten-minutes-it-goes-straight), and saying so. "nothing":
   * it's answered, closed, or under a message of the Assistant's. "refused": it isn't on this line, so the Assistant still
   * says it (the filter dropped it, or it went out under the bot the line had before). Throws when it can't go now; tried
   * again, it goes once.
   */
  straight(route: DecisionRoute<C>, agentId: string, workspaceId: string, q: DecisionQuestion): Promise<Went> { return this.post(route, agentId, workspaceId, q, true); }
  private post(route: DecisionRoute<C>, agentId: string, workspaceId: string, q: DecisionQuestion, marked: boolean, again?: boolean): Promise<Went> {
    return this.locked(() => this.postNow(route, agentId, workspaceId, q, marked, again));
  }
  private async postNow(route: DecisionRoute<C>, agentId: string, workspaceId: string, q: DecisionQuestion, marked: boolean, anew?: boolean): Promise<Went> {
    const s = await this.read(), again = anew ? startsKey(q) : undefined;
    const here = s.open.filter(x => x.workspaceId === workspaceId && x.questionId === q.id);
    if (here.length && this.unsaved) await this.save(s);
    // Straight: what counts is this bot's, as in `put`. Open under the one the line had before, nobody sees it here.
    const seen = marked ? here.filter(x => x.bot === route.bot) : [];
    if (seen.some(x => !x.put && x.settled === null)) return "sent";
    if ((again ? here.some(x => x.again === again) : here.length) || q.answer || q.closed) return marked && !seen.length && !q.answer && !q.closed ? "refused" : "nothing";
    const options = optionsOf(q);
    const key = `decision:${workspaceId}:${q.id}${again ? `:${again}` : ""}`;
    const token = this.o.token?.() ?? handle(key, workspaceId, q.id);
    const album = await this.album(workspaceId, q);
    const cards = [...await this.unsent(workspaceId, q), ...album.left];
    // an-ask-shows-its-links: what the words name is a link in them; every other page the question links stands under it.
    const known = askPrs(this.o.prs ? await this.o.prs(workspaceId).catch(() => []) : [], q.links ?? []);
    // a-card-that-came-back says why above its question, and the question only when it says more than the title.
    // Why it asks stands under a title that says it all; without one, nothing does.
    const back = cameBack(q), under = underTitle(q.question, q.title), said = back ? under : under || q.background || "";
    const question = back && !said.startsWith(back) ? [back, said].filter(Boolean).join("\n") : said;
    const links = questionText(question, q.links ?? [], false, known.changes).below.flatMap(l => l.url ? [{ url: l.url, label: l.label?.trim() || l.url }] : []);
    const name = await this.o.name(workspaceId);
    const written = (question: string) => (marked ? `${this.text.straight(name)}\n` : "") + this.text.decision(name, { title: q.title, question, options: q.options.map(o => { const { label, under } = onALine(q, o); return { letter: o.letter, label, under }; }), recommend: q.recommend ?? null, cards, asked: linkify(question, known), links, ...(again ? { again: true } : {}) });
    // Too long for the line: what stands under the title gets shorter, never the title, the options or how to answer.
    let text = written(question);
    const over = () => this.text.read(text).length - (this.text.max ?? Infinity);
    for (let keep = question.length; keep && over() > 0;) { keep = Math.max(0, keep - over()); text = written(keep > 1 ? clipLinked(question, keep, known) : ""); }
    const buttons = this.buttons(token, options, q), shows = showsOf(q);
    await this.hide(options, text, q);
    const out = await this.withAlbum(album.pictures, with_ => this.out(route, text, key, agentId, buttons, with_));
    if (out === null) return "refused";
    const messageId = out.id;
    await this.keep(s, [{ token, chatId: route.chatId, bot: route.bot, messageId, ...(this.o.threadOf ? { thread: this.o.threadOf(route, messageId) } : {}), workspaceId, questionId: q.id, agentId, text, options, at: this.now(), settled: null, ...(shows.length ? { shows } : {}), ...(again ? { again } : {}) }]);
    // a-press-runs-its-plan: what its older messages showed is over. One that saw the card close said "Closed in Paseo", which is no longer so.
    if (again) await this.endStale(s, here.filter(x => (x.settled === null || x.closed && !x.stale) && x.bot === route.bot), s.open.at(-1)!);
    return "sent";
  }
  /** `now`: the message that has the card as it is. Only one place gets it; a message elsewhere points at Paseo. */
  private async endStale(s: State<C>, old: readonly Open<C>[], now: Open<C>): Promise<void> {
    const how = (x: Open<C>) => x.stale === true ? "changed" as const : "changed elsewhere" as const;
    for (const x of old) { x.settled = this.now(); x.stale = samePlace(x, now) || "elsewhere"; if (x.put) x.outcome = this.outcome(how(x)); }
    if (old.length) await this.save(s);
    for (const x of old) if (x.put) await this.redraw(s, x); else await this.o.edit(x.chatId, x.messageId, this.text.decided(x.text, how(x))).catch(error => this.o.log?.(`${this.line}: a decision's message couldn't be updated: ${why(error)}`));
    if (old.some(x => x.put)) await this.save(s);
  }
  /**
   * a-press-runs-its-plan: a press starts at most what its message showed. The card starts something else by now, so
   * nothing did: it goes out again once, where that message is, unless a message here shows it as it is. When it can't
   * go, the old message stays, so a press tries again.
   */
  private async sendAnew(s: State<C>, x: Open<C>, q: DecisionQuestion): Promise<string> {
    const shown = () => s.open.find(y => y !== x && y.settled === null && y.bot === x.bot && y.workspaceId === x.workspaceId && y.questionId === x.questionId && shows(y, q));
    if (!shown()) await this.postNow(this.routeOf(x), x.agentId, x.workspaceId, q, false, true).catch(error => this.o.log?.(`${this.line}: a changed decision couldn't go out again: ${why(error)}`));
    const now = shown();
    if (!now) return this.text.decisionStaleUnsent;
    if (x.settled === null) await this.endStale(s, [x], now);
    return this.stale(x);
  }
  /** Where a decision's message is, for the next one about it. */
  private routeOf(x: Open<C>): DecisionRoute<C> { return { chatId: x.chatId, bot: x.bot, replyTo: threadUnder(x), asks: [{ workspaceId: x.workspaceId, questionId: x.questionId }] }; }
  private stale(x: Open<C>): string { return x.stale === "elsewhere" ? this.text.decisionStaleElsewhere : this.text.decisionStale; }
  /** Where a question's last message here went, by the bot that is connected now: a card that comes back goes there. */
  async lastOf(workspaceId: string, questionId: string): Promise<{ at: number; route: DecisionRoute<C> } | null> {
    const bot = await this.o.bot();
    const x = (await this.read()).open.filter(x => x.bot === bot && x.workspaceId === workspaceId && x.questionId === questionId).reduce<Open<C> | null>((a, b) => a && a.at > b.at ? a : b, null);
    return x && { at: x.at, route: this.routeOf(x) };
  }

  /** Cards a question links whose pictures don't go along: named, so nothing it points at is missing. */
  private async unsent(workspaceId: string, q: DecisionQuestion): Promise<string[]> {
    if (!q.links?.some(l => l.card)) return [];
    return (await this.o.cards(workspaceId).catch(() => [])).filter(c => q.links!.some(l => l.card === c.id) && !(c.pictures && this.o.pictures)).map(c => c.title);
  }
  private async album(workspaceId: string, q: DecisionQuestion, room = ALBUM_MAX): Promise<{ pictures: readonly OutPicture[]; left: readonly string[] }> {
    const none = { pictures: [], left: [] };
    return this.o.pictures ? this.o.pictures(workspaceId, q, room).catch(error => { this.o.log?.(`${this.line}: a decision's pictures couldn't be read: ${why(error)}`); return none; }) : none;
  }
  /**
   * The album failing (a network error, or anything else that throws) never keeps the question off the line: it goes
   * alone under the same key (a refused album already falls back to its words inside the send).
   */
  private async out(...what: Parameters<DecisionsOptions<C>["send"]>): Promise<Out<C> | null> {
    const r = await this.o.send(...what);
    return r === null ? null : typeof r === "object" ? r : { id: r, pictures: what[5].length };
  }
  private withAlbum(pictures: readonly OutPicture[], send: (with_: readonly OutPicture[]) => Promise<Out<C> | null>): Promise<Out<C> | null> {
    return send(pictures).catch(error => {
      if (!pictures.length) throw error;
      this.o.log?.(`${this.line}: a decision's pictures couldn't go; the question goes alone: ${why(error)}`);
      return send([]);
    });
  }
  private async keep(s: State<C>, sent: readonly Open<C>[]): Promise<void> {
    const now = this.now(), asking = new Set(s.open.flatMap(x => x.put && x.settled === null ? [x.put] : []));
    // One settled long ago stays while its message still asks another: the message is drawn from both.
    const all = [...s.open.filter(x => x.settled === null || now - x.settled < KEEP_MS || !!x.put && asking.has(x.put)), ...sent];
    // A message of `put`'s is kept with every decision it asks, or not at all: it is drawn from all of them.
    const from = Math.max(0, all.length - KEPT), puts = new Set(all.slice(from).flatMap(x => x.put ? [x.put] : []));
    s.open = all.filter((x, i) => i >= from || !!x.put && puts.has(x.put));
    // It went out, so its buttons work also when this fails: the sender hears so, and its next try only saves (`unsaved`).
    await this.save(s);
  }

  /**
   * The Assistant's decisions, in its words (`by`: the Assistant), each in a message of its own with its buttons right
   * under it. One: `text` is its words. Several: each brings its own, and `text` is an opening line or empty. Once per
   * key, each of them too: a send that fails in the middle leaves what went out answerable, and the same key sends only
   * the rest. Throws when one isn't open any more and nothing went yet; null when the filter dropped it. `dry`: what
   * would go, and nothing goes.
   */
  put(route: DecisionRoute<C>, by: string, text: string, key: string, items: readonly PutDecision[], o: { dry?: boolean } = {}): Promise<Put<C> | null> {
    return this.locked(async () => {
      const s = await this.read(), several = items.length > 1;
      const each = items.filter((x, i) => items.findIndex(y => y.workspaceId === x.workspaceId && y.questionId === x.questionId) === i)
        .map(x => ({ ...x, key: several ? `${key}:${x.workspaceId}:${x.questionId}` : key, words: (several ? x.text ?? "" : text).trim() }));
      // `key` itself: one message that asked several, sent before each had its own. One asked alone may have gone among several.
      const sent = (x: { workspaceId: string; questionId: string }) => s.open.find(y => y.put === `${key}:${x.workspaceId}:${x.questionId}`) ?? s.open.find(y => y.put === key);
      const had = each.filter(sent), saves = had.length > 0 && this.unsaved && !o.dry;
      if (saves) await this.save(s);
      const over = each.filter(x => !sent(x)).flatMap(({ workspaceId, questionId, question: q }) => {
        const why = !q ? `No question ${questionId} in ${workspaceId}.` : q.answer ? `${questionId} in ${workspaceId} is already answered (${said(q)}).` : q.closed ? `${questionId} in ${workspaceId} is closed.`
          : s.open.some(x => !x.put && x.settled === null && x.bot === route.bot && x.workspaceId === workspaceId && x.questionId === questionId) ? `${questionId} in ${workspaceId} is on this line already, with its buttons.` : null;
        return why ? [{ workspaceId, questionId, why }] : [];
      });
      if (over.length && !had.length) throw new Error(`Nothing was sent: ${over.map(x => x.why).join(" ")} Send it again without ${over.length > 1 ? "them" : "it"}.`);
      const notSent = over.map(x => x.why), messages: string[] = [];
      // All of them are written before the first one goes, so one that can't go stops them all.
      const ready = [];
      for (const x of each) if (!sent(x) && !over.some(y => y.workspaceId === x.workspaceId && y.questionId === x.questionId)) ready.push(await this.compose(route, by, x.key, x.workspaceId, x.questionId, x.question!, x.words));
      let went = had.length > 0, id: C | null = null;
      if (several && text.trim() && !had.length) {
        const out = o.dry ? null : await this.out(route, text.trim(), `${key}:opening`, by, [], []);
        if (!o.dry) { if (out === null) return null; went = true; }
        if (!out?.before) messages.push(await this.asRead(text.trim(), [], null, 0, [], out?.read));
      }
      const out: string[] = [], before = had.map(y => `${y.questionId} in ${y.workspaceId}`);
      for (const x of each) {
        const kept = sent(x), name = `${x.questionId} in ${x.workspaceId}`;
        if (kept) { id ??= kept.messageId; continue; }
        const next = ready.find(y => y.open.workspaceId === x.workspaceId && y.open.questionId === x.questionId);
        if (!next) continue;
        const { open, pictures, buttons } = next;
        const words = (pictures: number, notes: readonly string[] = [], went?: SentWords) => this.asRead(open.text.trimEnd(), buttons, x.question, pictures, notes, went);
        if (o.dry) { const note = missingNote(pictures); messages.push(await words(pictures.filter(p => "bytes" in p).length, note ? [note] : [])); continue; }
        try {
          const gone = await this.withAlbum(pictures, with_ => this.out(route, open.text.trimEnd(), x.key, by, buttons, with_));
          if (gone === null) { notSent.push(`${name} was held back by this line's redaction.`); continue; }
          open.messageId = gone.id; if (this.o.threadOf) open.thread = this.o.threadOf(route, gone.id);
          went = true; id ??= gone.id; out.push(name);
          if (gone.before) before.push(name); else messages.push(await words(gone.pictures ?? 0, gone.notes, gone.read));
          await this.keep(s, [open]);
        } catch (error) {
          if (!went || !several) throw error;
          throw new PartlySent(`${out.length || had.length ? `${[...had.map(y => `${y.questionId} in ${y.workspaceId}`), ...out].join(", ")} went out, with buttons that work.` : "Only the opening line went out."} The rest didn't: ${why(error)} Send it again with the same key and the same decisions, and only the rest goes.`);
        }
      }
      if (!o.dry && !went) return null;
      const all = had.length === each.length && !saves;
      return { id, sent: !o.dry, messages, ...(all ? { duplicate: true as const } : before.length ? { before } : {}), ...(notSent.length ? { notSent } : {}) };
    });
  }
  /** One decision's message: what it asks, the words, a line for each option they don't name, what stays in Paseo, and its buttons. */
  private async compose(route: DecisionRoute<C>, by: string, key: string, workspaceId: string, questionId: string, q: DecisionQuestion, words: string): Promise<{ open: Open<C>; buttons: Button[][]; pictures: readonly OutPicture[] }> {
    const album = await this.album(workspaceId, q), missing = [...await this.unsent(workspaceId, q), ...album.left], options = optionsOf(q), shows = showsOf(q);
    // a-press-runs-its-plan: what a press does is always said in the worker's words, whatever the Assistant wrote.
    // The recommended one says so in its line. One the words name only in passing gets a line then, and the others beside it.
    const letters = q.options.map(o => o.letter), pick = letters.find(l => l === q.recommend && !startsOf(q as Startable, l) && namesOption(words, l)), marked = pick ? recommendedIn(words, pick, letters) : words;
    const lines = q.options.filter(o => startsOf(q as Startable, o.letter) || !namesOption(words, o.letter) || marked === null && !hasLine(words, o.letter, letters)).map(o => { const { label, under } = onALine(q, o); return { line: `${o.letter}. ${label}${q.recommend === o.letter ? " (Recommended)" : ""}`, under }; });
    const title = q.title.replace(/\s+/g, " ").trim();
    const text = [...(startsWithTitle(this.text.read(words), title) ? [] : [this.text.asks(title)]), optionsApart(marked ?? words, letters), ...(lines.length ? [this.text.escaped(lines.map(l => [l.line, l.under].filter(Boolean).join("\n")).join(lines.some(l => l.under) ? "\n\n" : "\n"))] : []), ...(missing.length ? [missing.map(m => this.text.escaped(`In Paseo: ${m}`)).join("\n")] : []), ""].join("\n\n");
    if (this.text.read(text).length + ENDING_ROOM > (this.o.longest ?? Infinity)) throw new Error(`Nothing was sent: the message for ${questionId} in ${workspaceId} is longer than this line takes. Say it in fewer words.`);
    const token = handle(key, workspaceId, questionId);
    await this.hide(options, text.trimEnd(), q);
    return { buttons: this.buttons(token, options, q), pictures: album.pictures, open: {
      token, chatId: route.chatId, bot: route.bot, messageId: route.chatId, workspaceId, questionId, agentId: by, text, options, at: this.now(), settled: null, put: key,
      ...(shows.length ? { shows } : {}), title: q.title, recommend: q.recommend ?? null,
    } };
  }
  /** Its options side by side, and below them what a press shows. */
  private buttons(token: string, options: Open<C>["options"], q: DecisionQuestion): Button[][] {
    const shows = showsOf(q), starting = shows.filter(w => w !== TEXT).length, labels = buttonLabels(options.map(o => ({ letter: o.letter, label: o.start ?? o.label })));
    return [
      ...sideBySide(options.map((o, i): Button => ({ text: labels[i]!, data: `qa:${token}:${o.letter}`, ...(q.recommend === o.letter ? { primary: true as const } : {}) }))),
      ...sideBySide(shows.map((w): Button => ({ text: w === TEXT ? this.text.showText : this.text.showTold(starting > 1 ? w : null), data: `qs:${token}:${w}` }))),
    ];
  }
  /** A message for the one who sends it: as the developer reads it, then its buttons and what each of the others shows. `went`: what the send says went; without it (a dry run) the line's redaction as it is now. */
  private async asRead(text: string, buttons: readonly (readonly Button[])[] = [], q: DecisionQuestion | null = null, pictures = 0, notes: readonly string[] = [], went?: SentWords): Promise<string> {
    const seen = went ? went.text : this.o.shown ? await this.o.shown(text).catch(() => null) : text;
    if (seen === null) return "(This line's redaction holds this message back.)";
    // A label and a note pass the line's redaction on their own, as they do when they go out: one it drops isn't there.
    const plain = async (t: string) => this.o.shown ? this.o.shown(t, true).catch(() => null) : t;
    const rows = (await Promise.all(buttons.map(async row => (await Promise.all(row.map(async b => { const label = went ? went.labels?.find(l => l.data === b.data)?.text ?? null : await plain(b.text); return label === null ? "" : `[${label}${b.primary && this.text.highlights ? " (highlighted)" : ""}]`; }))).filter(Boolean).join(" ")))).filter(Boolean).join("\n");
    const behind = [];
    if (q) for (const b of buttons.flat()) if (b.data.startsWith("qs:")) { const it = await this.behind(q, b.data.slice(b.data.lastIndexOf(":") + 1)); if (it) behind.push(`[${b.text}] shows:\n${"refused" in it ? this.text.showRefused : it.messages.map(m => m.text).join("\n")}`); }
    return [pictures ? `(${pictures} ${pictures === 1 ? "picture" : "pictures"} just before it)` : "", ...(went ? notes : await Promise.all(notes.map(plain))).map(n => n ?? ""), this.text.read(seen).trimEnd(), rows, ...behind].filter(Boolean).join("\n\n");
  }
  /**
   * What a button shows of a card, whole, as the messages it goes in (unescaped; `plain`: every character stays as it is),
   * or that it can't go on this line. Null: nothing there. A text to copy is alone in its message, under a line that
   * says what it is; instructions are read, so they stand under theirs in one message.
   */
  private async behind(q: DecisionQuestion, what: string): Promise<{ messages: { text: string; plain: boolean }[] } | { refused: true } | null> {
    const raw = what === TEXT ? q.text : onALine(q, { letter: what, label: "" }).brief;
    if (!raw) return null;
    const copy = this.text.decisionCopy(raw), kept = await this.o.shown?.(copy).catch(() => null) ?? null, max = this.o.piece ?? PIECE;
    if (kept === null) return { refused: true };
    const seen = this.text.copied(kept), title = clipText(q.title, TITLE_MAX), hidden = kept !== copy;
    if (what !== TEXT) return { messages: parts(`${this.text.toldLine(what, title, hidden)}\n\n${seen}`, max).map(text => ({ text, plain: true })) };
    // A text to copy stays in one piece: half of a command does something else.
    return seen.length > max ? { refused: true } : { messages: [{ text: this.text.textLine(title, hidden), plain: false }, { text: seen, plain: true }] };
  }
  /**
   * A press on a button that shows something: what stands behind it (`behind`), in the decision's thread, as the card
   * has it now. Once: what went out before a failure isn't sent again. Answers nothing.
   */
  private show(chatId: C, token: string, what: string): Promise<string | null> {
    return this.locked(async () => {
      const s = await this.read(), x = s.open.find(x => x.chatId === chatId && x.token === token), t = this.text;
      if (!x || !x.shows?.includes(what) || x.bot !== await this.o.bot()) return null;
      if (x.settled !== null) return x.stale ? t.showChanged : x.closed ? t.showClosed : t.showAnswered;
      const q = this.o.question ? await this.o.question(x.workspaceId, x.questionId).catch(() => undefined) : undefined;
      if (q === undefined) return t.showFailed;
      if (!q || q.closed) return t.showClosed;
      if (q.answer) return t.showAnswered;
      // What is told belongs to the start this message shows: another plan is never shown for it.
      if (what !== TEXT && x.options.find(o => o.letter === what)?.starts !== startsOf(q as Startable, what)) return t.showChanged;
      const it = await this.behind(q, what);
      if (!it) return t.showChanged;
      if ("refused" in it) return t.showRefused;
      const id = `${what}:${createHash("sha256").update(it.messages.map(m => m.text).join("\n")).digest("hex").slice(0, 12)}`, before = x.showed?.find(y => y.what === id);
      if (before?.done) return t.shownAlready;
      const now = before ?? { what: id, ids: [] as C[] };
      let told: string | null = null;
      try {
        for (const [i, m] of it.messages.entries()) {
          const sent = await this.out({ chatId: x.chatId, bot: x.bot, replyTo: x.thread ?? x.messageId }, m.plain ? t.decisionCopy(m.text) : t.escaped(m.text), `show:${x.token}:${id}:${i}`, x.agentId, [], [], m.plain);
          if (sent === null) { told = t.showRefused; break; }
          if (!now.ids.includes(sent.id)) now.ids.push(sent.id);
        }
        if (!told) now.done = true;
      } catch (error) { this.o.log?.(`${this.line}: what a decision shows couldn't go: ${why(error)}`); told = t.showFailed; }
      if (now.ids.length) {
        if (!before) (x.showed ??= []).push(now);
        await this.save(s).catch(error => this.o.log?.(`${this.line}: what a decision showed couldn't be saved: ${why(error)}`));
      }
      return told;
    });
  }

  /**
   * a-press-runs-any-plan: marks the options that do something when the line doesn't show the message as it is, or can't
   * show all of what they start. What is told behind its button counts too.
   */
  private async hide(options: Open<C>["options"], text: string, q: DecisionQuestion): Promise<void> {
    const doing = options.filter(o => o.starts), same = async (t: string) => await this.o.shown?.(t).catch(() => null) === t;
    if (!doing.length) return;
    const all = await same(text);
    for (const o of doing) { const { whole, brief } = onALine(q, o); if (!all || !whole || brief && !await same(this.text.decisionCopy(brief))) o.hidden = true; }
  }
  /**
   * A message of `put`'s as it stands: its words and how its decision ended. One from before each had its own message
   * lists several by number, with the buttons of those still open as they were drawn then.
   */
  private draw(asks: readonly Open<C>[]): { text: string; buttons: Button[][] } {
    const many = asks.length > 1, words = asks[0]!.text;
    const line = (x: Open<C>, i: number) => { const title = clipText(x.title ?? "", TITLE_MAX); return `${i + 1}. ${this.text.escaped(title)}${x.outcome ? `${/[?!.]$/.test(title) ? "" : ":"} ${x.outcome}` : ""}`; };
    return {
      text: (many ? words + asks.map(line).join("\n") : words + (asks[0]!.outcome ?? "")).trimEnd(),
      buttons: !many ? [] : asks.flatMap((x, i) => x.settled !== null ? [] : x.options.map(o => {
        const n = `${i + 1}`;
        return [{ text: clipText(`${n}${o.letter}. ${o.start ?? o.label}${!o.start && x.recommend === o.letter ? " (Recommended)" : ""}`, 60), data: `qa:${x.token}:${o.letter}` }];
      })),
    };
  }

  /** Rewrite a message of `put`'s. One that can't be rewritten now is tried again at the next press. */
  private async redraw(s: State<C>, of: Open<C>): Promise<boolean> {
    const asks = s.open.filter(x => x.put === of.put), { text, buttons } = this.draw(asks);
    let error: unknown = null;
    try { await this.o.edit(of.chatId, of.messageId, text, buttons); } catch (e) { error = e ?? "failed"; }
    if (error) this.o.log?.(`${this.line}: a decision's message couldn't be updated: ${why(error)}`);
    for (const x of asks) if (x.settled !== null) { if (error) x.unsaid = true; else delete x.unsaid; }
    return !error;
  }

  /** A button press: an option (`qa:<token>:<letter>`), or something to show (`qs:<token>:<what>`). Returns the toast. */
  press(chatId: C, data: string): Promise<string | null> {
    const shows = /^qs:([a-z0-9]+):(t|[A-Z])$/.exec(data);
    if (shows) return this.show(chatId, shows[1]!, shows[2]!);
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
    if (letter && await this.staleHere(chatId, replyTo)) return true;
    if (this.assistants(open, replyTo)) return !!letter && !!await this.meant(chatId, replyTo, letter);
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
    const stale = letter && await this.staleHere(chatId, replyTo);
    if (stale) return this.stale(stale);
    // Claimed as the letter of one the Assistant asked: that one's, or it ended a moment ago and the line says so.
    const under = open.filter(x => replyKey(x) === replyTo);
    if (replyTo !== null && (under.length ? under.some(x => x.put) : (await this.read()).open.some(x => x.put && x.chatId === chatId && replyKey(x) === replyTo))) {
      const x = letter && await this.meant(chatId, replyTo, letter), told = x ? await this.pick(chatId, x, letter) : under.length ? this.text.decisionChanged : this.text.decisionAlready;
      return told;
    }
    const here = replyTo !== null ? open.filter(x => replyKey(x) === replyTo) : [];
    // Two open in one thread (Slack): a letter there could be either, so the line asks which (a button says it).
    if (here.length > 1) return this.text.decisionWhich(here.length);
    const replied = here[0];
    // The same once one took the other's place: the letter may be for the one the developer read (an-ask-carries-its-text).
    if (replied?.thread !== undefined && letter && await this.tookPlace(replied)) return this.text.decisionChanged;
    if (replied) {
      if (letter && replied.options.some(o => o.letter === letter)) return this.pick(chatId, replied, letter);
      if (letter && replied.options.length) return this.text.decisionNoSuchOption(replied.options.map(o => o.letter));
      await this.choose(chatId, x => x.token === replied.token, OTHER, text.trim());
      return null;
    }
    const offering = open.filter(x => !!letter && x.options.some(o => o.letter === letter));
    if (replyTo !== null || !letter || !offering.length) return null;
    if (open.length > 1) return this.text.decisionWhich(open.length);
    if (await this.tookPlace(offering[0])) return this.text.decisionChanged;
    return this.pick(chatId, offering[0]!, letter);
  }
  /** A typed letter: what the line says back, or nothing once it went (the message shows it). */
  private async pick(chatId: C, x: Open<C>, letter: string): Promise<string | null> {
    const told = await this.choose(chatId, y => y.token === x.token, letter);
    return told === this.text.decisionSent(letter, x.options.find(o => o.letter === letter)!.label) ? null : told;
  }
  /** A reply to a message whose card went out again since (Telegram: on a threaded line the new one is in that thread). */
  private async staleHere(chatId: C, replyTo: C | null): Promise<Open<C> | null> {
    return replyTo === null ? null : (await this.read()).open.find(x => x.stale && x.thread === undefined && x.chatId === chatId && x.messageId === replyTo) ?? null;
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
      const redraw = new Map<string, Open<C>>();
      for (const x of s.open.filter(x => x.settled === null && x.bot === bot)) {
        const q = workspaces.find(w => w.id === x.workspaceId)?.questions?.find(q => q.id === x.questionId);
        if (q && !q.answer && !q.closed) continue;
        const choice = q?.answer?.choice ?? null;
        const option = x.options.find(o => o.letter === choice) ?? null;
        const how = q?.answer ? { by: x.put && q.answer.by === "agent" ? "agent" as const : "paseo" as const, letter: option?.letter ?? null, label: option?.label ?? null, words: q.answer.words ?? null } : "closed" as const;
        if (how === "closed") x.closed = true;
        if (x.put) { x.outcome = this.outcome(how); redraw.set(x.put, x); }
        else try { await this.o.edit(x.chatId, x.messageId, this.decided(x.text, how)); } catch (error) { this.o.log?.(`${this.line}: a decision's message couldn't be updated: ${String((error as Error)?.message ?? error).slice(0, 200)}`); }
        const next = q?.answer ? null : replacedBy(q?.closed);
        if (next) x.replacedBy = next;
        x.settled = this.now(); dirty = true;
      }
      for (const x of redraw.values()) await this.redraw(s, x);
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
      if (x.settled !== null) {
        if (x.unsaid && await this.redraw(s, x)) { await this.save(s); return null; } // the line under the message says it now
        return x.stale ? this.stale(x) : x.closed ? this.text.decisionClosed : this.text.decisionAlready;
      }
      if (option?.hidden && !words?.trim()) return this.text.decisionNotWhole;
      try { await this.o.answer(x.workspaceId, x.questionId, ...(x.options.length || !words ? [letter, words] as const : [words, undefined] as const), option && { starts: option.starts, label: option.label, whole: !!option.whole && !option.hidden }); } catch (error) {
        if (error instanceof CardChanged) return this.sendAnew(s, x, error.question);
        if (error instanceof NotWhole) return this.text.decisionNotWhole;
        // Answered or closed in Paseo a moment ago: the store's change updates the message.
        this.o.log?.(`${this.line}: a decision's answer wasn't taken: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
        const because = String((error as Error)?.message ?? error);
        return /already answered/.test(because) ? this.text.decisionAlready : /withdrawn|dismissed|was closed/.test(because) ? this.text.decisionClosed : this.text.decisionFailed;
      }
      // The Assistant may have put it again in a later message: both say it, and neither keeps its buttons.
      const same = s.open.filter(y => y.settled === null && y.put && y.bot === x.bot && y.workspaceId === x.workspaceId && y.questionId === x.questionId);
      x.settled = this.now();
      const how = option ? { by: "here" as const, letter, label: option.label } : { by: "here" as const, letter: null, label: null, words: words ?? null };
      for (const y of same) { y.settled = x.settled; y.outcome = this.outcome(how); }
      await this.save(s);
      for (const y of same) await this.redraw(s, y);
      if (same.length) await this.save(s);
      if (!x.put) await this.o.edit(x.chatId, x.messageId, this.decided(x.text, how)).catch(() => undefined);
      return option ? this.text.decisionSent(letter, option.label) : null;
    });
  }

  /** Its message with how it ended. Words of theirs that don't fit in it are shown shorter; the recorded answer has them whole. */
  private decided(text: string, how: Parameters<DecisionText["decided"]>[1]): string {
    const all = this.text.decided(text, how), over = this.text.read(all).length - (this.text.most ?? Infinity);
    if (over <= 0 || typeof how === "string" || !how.words) return all;
    const keep = new Intl.Segmenter().segment(how.words).containing(Math.max(0, how.words.length - over - 1))?.index ?? 0;
    return this.text.decided(text, { ...how, words: clipText(how.words, keep + 1) });
  }
  /** How one ended, as a line of its own; the developer's own words cut to a line. */
  private outcome(how: Parameters<DecisionText["decided"]>[1]): string {
    return this.text.decided("", typeof how === "string" ? how : { ...how, label: how.label && clipText(how.label, TITLE_MAX), words: how.words && clipText(how.words.replace(/\s+/g, " ").trim(), TITLE_MAX) });
  }

  /** Whether a message here is read by `put`'s rule: it answers something the Assistant asked, or could. */
  private assistants(open: readonly Open<C>[], replyTo: C | null): boolean {
    return open.some(x => x.put && (replyTo === null || replyKey(x) === replyTo));
  }
  /**
   * The one decision of the Assistant's that a letter alone can mean: it replies to a message that asks only that one.
   * In a thread (Slack) a reply names no message, so only that decision is open there and nothing was said after it.
   */
  private async meant(chatId: C, replyTo: C | null, letter: string): Promise<Open<C> | null> {
    if (replyTo === null) return null;
    const here = (await this.openIn(chatId)).filter(x => replyKey(x) === replyTo);
    const x = here.at(-1);
    if (!x?.put || !x.options.some(o => o.letter === letter) || here.some(y => y.workspaceId !== x.workspaceId || y.questionId !== x.questionId)) return null;
    if ((await this.read()).open.filter(y => y.put === x.put).length > 1 || await this.tookPlace(x)) return null;
    if (x.thread === undefined || !this.o.newest) return x;
    // What a press showed of it came after it, and is still about it.
    const last = await this.o.newest(x.thread);
    return last === x.messageId || last !== null && x.showed?.some(y => y.ids.includes(last)) ? x : null;
  }

  /** Whether this decision took the place of one that also went to this chat (in its thread, on a threaded line). */
  private async tookPlace(x: Open<C>): Promise<boolean> {
    // Its own older message counts too: what a card sent again starts is what changed.
    return (await this.read()).open.some(o => (o.replacedBy === x.questionId || !!x.again && o.questionId === x.questionId && o.at < x.at) && o.workspaceId === x.workspaceId && o.chatId === x.chatId && o.bot === x.bot && o.thread === x.thread);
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
    const s = await jsonIfThere<State<C>>(join(this.o.directory, DECISIONS_FILE));
    return this.state ??= s?.version === 1 && Array.isArray(s.open) ? s : { version: 1, open: [] };
  }
  /** The last save failed: what is known here isn't all on disk yet. */
  private unsaved = false;
  private async save(s: State<C>): Promise<void> {
    this.unsaved = true;
    await writeFileAtomic(join(this.o.directory, DECISIONS_FILE), JSON.stringify(s), { mkdir: true });
    this.unsaved = false;
  }
}

/** What a button shows besides an option's letter: the text to send. */
const TEXT = "t";
/** The most characters of one message that is copied whole (Slack's section). */
const PIECE = 3_000;
/** Room under a message for the line that says how it ended. */
const ENDING_ROOM = 200;
/** What of a card stands behind buttons: what each option's new agent is told, and its text to send. */
const showsOf = (q: DecisionQuestion): string[] => [...q.options.flatMap(o => onALine(q, o).brief ? [o.letter] : []), ...(q.text ? [TEXT] : [])];
const why = (error: unknown) => String((error as Error)?.message ?? error).slice(0, 200);
/** A decision's button handle: from the message's key, so one sent just before a crash is known again. */
const handle = (key: string, workspaceId: string, questionId: string) => createHash("sha256").update(JSON.stringify([key, workspaceId, questionId])).digest("hex").slice(0, 12);
/** An answer in a few words, for the Assistant. */
const optionsOf = (q: DecisionQuestion) => q.options.map(o => { const start = startButton(q, o.letter); const starts = startsOf(q as Startable, o.letter); return { letter: o.letter, label: o.label, ...(start ? { start } : {}), ...(starts ? { starts } : {}), ...(starts && wholeInChat(q as Startable, o.letter) ? { whole: true as const } : {}) }; });
type Startable = Parameters<typeof startsOf>[0];
/** Whether a message shows exactly what each option starts now. */
const shows = <C>(x: Open<C>, q: DecisionQuestion) => q.options.every(o => (x.options.find(y => y.letter === o.letter)?.starts ?? "") === startsOf(q as Startable, o.letter));
/** One state of a card, by the starts on it: it is sent again once for each. */
const startsKey = (q: DecisionQuestion) => createHash("sha256").update(q.options.map(o => startsOf(q as Startable, o.letter)).join(";")).digest("hex").slice(0, 12);
/** Whether both are in one chat and thread. */
const samePlace = <C>(a: Open<C>, b: Open<C>) => a.chatId === b.chatId && threadUnder(a) === threadUnder(b);
/** The thread a message is in, to send another there; null for one that began its own. */
const threadUnder = <C>(x: Open<C>): C | null => x.thread === undefined || x.thread === x.messageId ? null : x.thread;
const said = (q: DecisionQuestion) => { const o = q.options.find(o => o.letter === q.answer!.choice); return o ? `${o.letter}. ${o.label}` : clipText(q.answer!.words ?? q.answer!.choice, TITLE_MAX); };
/** What a reply to this decision carries: its thread's root on a threaded line, else its own id. */
const replyKey = <C>(x: Open<C>): C => x.thread ?? x.messageId;

/** The same engine for any line (Slack passes its text, its channel and string ids). */
export { TelegramDecisions as ChannelDecisions };
