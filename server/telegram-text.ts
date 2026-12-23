import type { TextRun } from "../shared/links";
import { partsList } from "./line-notes";
/**
 * What the Telegram bot says to whoever writes to it. Only the worker ever sends these, so they live here, beside
 * the bot, and never in `shared/text/` (every area there ships in the client bundle; the worker sent its earlier
 * bot replies as plain English the same way). The texts are fixed English, like the bot's errors in telegram.ts.
 */
const TRIES = 5, CODE_MINUTES = 10;
/** Telegram HTML: the developer's and an agent's words go as text, never as markup. */
const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const ASK = "In Paseo, ask the Assistant";
/** A named link; a bare address links itself. */
const link = (url: string, text: string) => url === text ? esc(url) : `<a href="${esc(url).replace(/"/g, "&quot;")}">${esc(text)}</a>`;
/** An option as the decision shows it; the agent's pick says Recommended, as the card does. */
const optionLine = (o: { letter: string; label: string }, recommend?: string | null) => `${o.letter}. ${o.label}${recommend === o.letter ? " (Recommended)" : ""}`;

export const botText = {
  /** How to pair, in telegram_act pair's and telegram_status's result (`pairing.say`); the Assistant passes it on word for word. */
  pairSteps: (bot: string, code: string) => `Tap this link on your phone, then tap Start. That's all: https://t.me/${bot}?start=${code}\nIf the link doesn't open, send the bot this code instead: ${code} (works for ${CODE_MINUTES} minutes).`,
  /** To someone not paired who wrote without a code (/start, or anything else), while pairing is possible. */
  askForCode: `Send me the code the Follow-up Assistant gave you. No code yet? ${ASK}: pair my Telegram.`,
  /** To a right pairing code. */
  paired: "Paired. Write or send a voice note here and it goes to your Assistant; its answers come back here.",
  /** After the paired answer, only while message reactions are on: what the bot's two reactions mean. */
  marks: "👀 means I have it, 👍 means the Assistant has it.",
  /** Last line of the paired answer: the /to command. */
  pairedTo: "/to sends to a workspace instead.",
  /** To a wrong pairing code; `left` is how many tries are left. */
  wrongCode: (left: number) => `That code doesn't match. Check it and send it again (${left} ${left === 1 ? "try" : "tries"} left), or ask the Assistant for a new one.`,
  /** Once a pairing code had its wrong tries. */
  usedUp: `That code doesn't match, and after ${TRIES} wrong tries it no longer works. ${ASK} for a new one: pair my Telegram.`,
  /** To the right pairing code after its 10 minutes. */
  expired: `That code has expired (codes work for ${CODE_MINUTES} minutes). ${ASK} for a new one: pair my Telegram.`,
  /** To something code-shaped when no pairing code is waiting. */
  unexpectedCode: `That isn't a code I'm expecting. ${ASK} for one: pair my Telegram.`,
  /** After pictures an agent sent (telegram_send) when some didn't go: how many, and why (Telegram's words or the file's). */
  picturesFailed: (count: number, why: string) => `(${count} ${count === 1 ? "picture" : "pictures"} couldn't be sent: ${why})`,
  /** When redaction refuses such a line: that something is missing, without its name. */
  undeliveredPlain: "Part of that message didn't arrive.",
  /** The parts of a message that couldn't be delivered, by name (invariant 1282). */
  undelivered: (parts: readonly string[]) => `${esc(partsList(parts))} didn't arrive: only text and voice notes reach Follow-up from Telegram.`,
  /** To someone already paired who sends /start or a pairing code again. */
  alreadyPaired: "Already connected. Just write or send a voice note.",
  /** A question asked on Telegram, answered by the agent it went to (a-request-ends-where-it-started). */
  relayAnswer: (name: string, answer: string) => `<b>${esc(name)}</b> answered:\n\n${esc(answer)}`,
  /** It answered in its own chat, and that answer couldn't be read. */
  relayInChat: (name: string) => `${esc(name)} answered in its own chat, and I couldn't read it from here. Open it in Paseo to see the answer.`,
  /** The question couldn't reach the agent. */
  relayFailed: (name: string, why: string) => `${esc(name)} couldn't take your question${why ? ` (${esc(why)})` : ""}. Ask again, or open it in Paseo.`,
  /**
   * A decision an agent opened (telegram-decisions): its question and lettered options, the agent's pick marked with
   * the card's word (app.optionList.recommended), and how to answer from here: a button, a letter, or own words
   * (the card's Something else).
   */
  decision: (name: string, q: { title: string; question: string; options: readonly { letter: string; label: string }[]; recommend?: string | null; /** Linked cards it can't send: named, to open in Paseo. */ cards?: readonly string[]; /** The question with its links (an-ask-shows-its-links), and the pages it links without naming them. */ asked?: readonly TextRun[]; links?: readonly { url: string; label: string }[] }) =>
    [`<b>${esc(name)}</b> needs a decision: <b>${esc(q.title)}</b>`, "", q.asked ? q.asked.map(r => r.url && r.url !== r.text ? link(r.url, r.text) : esc(r.text)).join("") : esc(q.question), ...(q.links?.length ? ["", ...q.links.map(l => link(l.url, l.label))] : []), ...(q.cards?.length ? ["", ...q.cards.map(c => `In Paseo: <b>${esc(c)}</b>`)] : []), ...(q.options.length ? ["", ...q.options.map(o => esc(optionLine(o, q.recommend)))] : []), "",
      q.options.length ? "Tap an option, or reply with its letter or your own answer." : "Reply to this message with your answer."].join("\n"),
  /** A decision's text to send, alone in its message (an-ask-carries-its-text). */
  decisionCopy: (text: string) => esc(text),
  /** A button: the option line as the message shows it. */
  decisionButton: (o: { letter: string; label: string }, recommend?: string | null) => optionLine(o, recommend).slice(0, 60),
  /** The decision's message once it's settled: the question stays, the way to answer becomes who answered what. */
  decided: (decision: string, how: { by: "here" | "telegram" | "paseo"; letter: string | null; label: string | null; words?: string | null } | "closed") => {
    const head = decision.slice(0, decision.lastIndexOf("\n") + 1);
    if (how === "closed") return `${head}Closed in Paseo.`;
    const choice = how.letter ? `<b>${esc(how.letter)}. ${esc(how.label ?? "")}</b>` : how.words ? `<i>${esc(how.words)}</i>` : null;
    if (how.by !== "paseo") return how.letter ? `${head}You chose ${choice}.` : `${head}You answered: ${choice}`;
    return `${head}${choice ? `Answered in Paseo: ${choice}${how.letter ? "." : ""}` : "Answered in Paseo."}`;
  },
  /** The toast on a button press. */
  decisionSent: (letter: string, label: string) => `Sent: ${letter}. ${label}`.slice(0, 190),
  decisionAlready: "Already answered.",
  /** A bare letter while more than one decision is open in the chat: which one isn't guessed. */
  decisionWhich: (open: number) => `${open === 2 ? "Two" : open} decisions are open here. Reply to the one you're answering.`,
  decisionChanged: "That question has changed since. Press the option you mean on the new one, or reply to it.",
  /** A reply with a letter that isn't one of the decision's options. */
  decisionNoSuchOption: (letters: readonly string[]) => `That isn't one of its options (${letters.join(", ")}). Reply with one of them, or with your own answer.`,
  /** No answer yet after a while: once, never silence. */
  relayStatus: (name: string) => `Still with ${esc(name)}. Its answer comes here as soon as it replies.`,
} as const;
