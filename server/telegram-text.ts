import type { TextRun } from "../shared/links";
import { clipText } from "../shared/clip-text";
import type { StraightAnswer } from "../shared/straight";
import { partsList, straightWords } from "./line-notes";
import { untag } from "./telegram-html";
import { SHOWS } from "./line-decision";
/**
 * What the Telegram bot says to whoever writes to it. Only the worker ever sends these, so they live here, beside
 * the bot, and never in `shared/text/` (every area there ships in the client bundle; the worker sent its earlier
 * bot replies as plain English the same way). The texts are fixed English, like the bot's errors in telegram.ts.
 */
const TRIES = 5, CODE_MINUTES = 10;
/** Telegram HTML: the developer's and an agent's words go as text, never as markup. */
const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const ASK = "In Paseo, open Follow-up's settings (Connections, Telegram)";
/** What is wrong with a token pasted into Settings' box, and what to do about it: never what was pasted. */
export const tokenText = {
  shape: { problem: "That isn't a bot token.", fix: "Copy BotFather's message about your new bot: the token is in it, digits, a colon, then letters." },
  several: { problem: "There is more than one token in that.", fix: "Paste only your bot's own." },
  refused: { problem: "Telegram refused this token.", fix: "In BotFather, send /token, pick your bot, and copy the token it answers with." },
  overtaken: { problem: "This token wasn't saved: the bot was disconnected, or another token was saved, while Telegram checked it.", fix: null },
  unreachable: { problem: "Couldn't reach Telegram.", fix: null },
} as const;
/** A named link; a bare address links itself. */
const link = (url: string, text: string) => url === text ? esc(url) : `<a href="${esc(url).replace(/"/g, "&quot;")}">${esc(text)}</a>`;
/** An option as the decision shows it; the agent's pick says Recommended, as the card does. */
const optionLine = (o: { letter: string; label: string }, recommend?: string | null) => `${o.letter}. ${o.label}${recommend === o.letter ? " (Recommended)" : ""}`;

const straight = (name: string) => `Straight from <b>${esc(name)}</b>, because the Assistant can't answer now.`;

export const botText = {
  escaped: esc,
  /** A message as it is read, for the agent that sent it. */
  read: untag,
  /** How to pair, beside the code in the status (`pairing.say`): for the developer's screen, never an agent's. */
  pairSteps: (bot: string, code: string) => `Tap this link on your phone, then tap Start. That's all: https://t.me/${bot}?start=${code}\nIf the link doesn't open, send the bot this code instead: ${code} (works for ${CODE_MINUTES} minutes).`,
  /** To someone not paired who wrote without a code (/start, or anything else), while pairing is possible. */
  askForCode: `Send me the code Follow-up shows you in Paseo. No code yet? ${ASK} and get one there.`,
  /** To a right pairing code. */
  paired: "Paired. Write or send a voice note here and it goes to your Assistant; its answers come back here.",
  /** After the paired answer, only while message reactions are on: what the bot's two reactions mean. */
  marks: "👀 means I have it, 👍 means the Assistant has it.",
  /** Last line of the paired answer: the /to command. */
  pairedTo: "/to sends to a workspace instead.",
  /** To a wrong pairing code; `left` is how many tries are left. */
  wrongCode: (left: number) => `That code doesn't match. Check it and send it again (${left} ${left === 1 ? "try" : "tries"} left), or get a new one in Follow-up's settings.`,
  /** Once a pairing code had its wrong tries. */
  usedUp: `That code doesn't match, and after ${TRIES} wrong tries it no longer works. ${ASK} and get a new one.`,
  /** To the right pairing code after its 10 minutes. */
  expired: `That code has expired (codes work for ${CODE_MINUTES} minutes). ${ASK} and get a new one.`,
  /** To something code-shaped when no pairing code is waiting. */
  unexpectedCode: `That isn't a code I'm expecting. ${ASK} and get one there.`,
  /** After pictures an agent sent (telegram_send) when some didn't go: how many, and why (Telegram's words or the file's). */
  picturesFailed: (count: number, why: string) => `(${count} ${count === 1 ? "picture" : "pictures"} couldn't be sent: ${why})`,
  /** When redaction refuses such a line: that something is missing, without its name. */
  undeliveredPlain: "Part of that message didn't arrive.",
  /** The parts of a message that couldn't be delivered, by name (invariant 1282). */
  undelivered: (parts: readonly string[]) => `${esc(partsList(parts))} didn't arrive: only text, images and voice notes reach Follow-up from Telegram.`,
  /** Images that couldn't be fetched, with why (`failedLines`). */
  imagesFailed: (lines: string) => esc(lines),
  imageFetchFailed: (why: string) => `Telegram didn't send the file (${why.slice(0, 160)}). Send it again`,
  imagesNotTaken: (n: number, who: string) => `${n === 1 ? "The image" : `The ${n} images`} didn't arrive: ${esc(who)} can't take images. The rest of the message did.`,
  /** To someone already paired who sends /start or a pairing code again. */
  alreadyPaired: "Already connected. Just write or send a voice note.",
  /** What goes here without the Assistant, because it's still out (shared/straight.ts): whose words these are, and why. */
  straight,
  /** An agent's answer that way, with what they asked. */
  straightAnswer: (a: StraightAnswer) => [straight(a.name), `You asked: ${esc(clipText(a.ask, 200))}`, "", a.kind === "answered" ? esc(straightWords(a.text)) : a.kind === "unread" ? `<b>${esc(a.name)}</b> answered only in its own chat in Paseo.` : `<b>${esc(a.name)}</b> couldn't be asked${a.text ? `: ${esc(a.text)}` : "."}`].join("\n"),
  /** the-start-is-said-where-they-asked: the Assistant started it, under it an Undo button; then what Undo did. */
  started: (name: string, url: string | null) => `Started ${url ? link(url, name) : `<b>${esc(name)}</b>`}. You can undo it for an hour.`,
  undone: (name: string, kept: string | null) => `Undone: <b>${esc(name)}</b>. ${kept ? esc(kept) : "Its workspace is archived."}`,
  /**
   * A decision an agent opened (telegram-decisions): its question and lettered options, the agent's pick marked with
   * the card's word (app.optionList.recommended), and how to answer from here: a button, a letter, or own words
   * (the card's Something else).
   */
  decision: (name: string, q: { title: string; question: string; options: readonly { letter: string; label: string; under?: string | null }[]; recommend?: string | null; /** Linked cards it can't send: named, to open in Paseo. */ cards?: readonly string[]; /** The question with its links (an-ask-shows-its-links), and the pages it links without naming them. */ asked?: readonly TextRun[]; links?: readonly { url: string; label: string }[] }) =>
    [`<b>${esc(name)}</b> needs a decision: <b>${esc(q.title)}</b>`, ...(q.question ? ["", q.asked ? q.asked.map(r => r.url && r.url !== r.text ? link(r.url, r.text) : esc(r.text)).join("") : esc(q.question)] : []), ...(q.links?.length ? ["", ...q.links.map(l => link(l.url, l.label))] : []), ...(q.cards?.length ? ["", ...q.cards.map(c => `In Paseo: <b>${esc(c)}</b>`)] : []), ...(q.options.length ? ["", ...q.options.flatMap(o => [esc(optionLine(o, q.recommend)), ...(o.under ? [esc(o.under)] : [])])] : []), "",
      q.options.length ? "Tap an option, or reply with its letter or your own answer." : "Reply to this message with your answer."].join("\n"),
  /** A text a press shows, alone in its message (an-ask-carries-its-text): every character as it went in. */
  decisionCopy: (text: string) => esc(text),
  copied: untag,
  max: 3800,
  most: 4096,
  /** What a decision asks, above its words. */
  asks: (title: string) => `<b>${esc(title)}</b>`,
  /** The decision's message once it's settled: the question stays, the way to answer becomes who answered what. */
  decided: (decision: string, how: { by: "here" | "telegram" | "paseo" | "agent"; letter: string | null; label: string | null; words?: string | null } | "closed" | "changed" | "changed elsewhere") => {
    const head = decision.slice(0, decision.lastIndexOf("\n") + 1);
    if (how === "closed") return `${head}Closed in Paseo.`;
    if (how === "changed") return `${head}This card has changed since, so nothing is done from here. It was sent again as it is now.`;
    if (how === "changed elsewhere") return `${head}This card has changed since, so nothing is done from here. It is in Paseo as it is now.`;
    const where = how.by === "agent" ? "Answered" : "Answered in Paseo"; // an agent: the Assistant recorded the developer's words
    const choice = how.letter ? `<b>${esc(how.letter)}. ${esc(how.label ?? "")}</b>` : how.words ? `<i>${esc(how.words)}</i>` : null;
    if (how.by !== "paseo" && how.by !== "agent") return how.letter ? `${head}You chose ${choice}.` : `${head}You answered: ${choice}`;
    return `${head}${choice ? `${where}: ${choice}${how.letter ? "." : ""}` : `${where}.`}`;
  },
  /** The toast on a button press. */
  decisionSent: (letter: string, label: string) => `Sent: ${letter}. ${label}`.slice(0, 190),
  decisionAlready: "Already answered.",
  decisionClosed: "That question is closed.",
  /** The answer couldn't be recorded, and nobody else gave one. */
  decisionFailed: "That didn't go through, so nothing was sent. Try again, or answer it in Paseo.",
  /** a-press-runs-its-plan: the card starts something its message didn't say. */
  decisionNotWhole: "Nothing was done: not all of it is shown here. Open its card in Paseo to read it and press.",
  ...SHOWS,
  decisionStale: "That card has changed since, so nothing was done. It was sent again as it is now.",
  decisionStaleUnsent: "That card has changed since, so nothing was done. It couldn't be sent again: open it in Paseo.",
  decisionStaleElsewhere: "That card has changed since, so nothing was done. Open it in Paseo.",
  /** A bare letter while more than one decision is open in the chat: which one isn't guessed. */
  decisionWhich: (open: number) => `${open === 2 ? "Two" : open} decisions are open here. Reply to the one you're answering.`,
  decisionChanged: "That question has changed since. Press the option you mean on the new one, or reply to it.",
  /** A reply with a letter that isn't one of the decision's options. */
  decisionNoSuchOption: (letters: readonly string[]) => `That isn't one of its options (${letters.join(", ")}). Reply with one of them, or with your own answer.`,
  /** No answer yet after a while: once, never silence. */
  relayStatus: (name: string) => `Still with ${esc(name)}. Its answer comes here as soon as it replies.`,
} as const;
