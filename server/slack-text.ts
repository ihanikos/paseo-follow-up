import type { TextRun } from "../shared/links";
import { clipText } from "../shared/clip-text";
import type { StraightAnswer } from "../shared/straight";
import { partsList, straightWords } from "./line-notes";
import { SHOWS } from "./line-decision";
/**
 * What the Slack app says in the developer's DM. Only the worker sends these, so they live here, beside the line, and
 * never in `shared/text/` (every area there ships in the client bundle), as Telegram's do (server/telegram-text.ts).
 * Slack mrkdwn: the developer's and an agent's words go as text (`&`, `<`, `>` escaped), never as markup.
 */
const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const unescaped = (t: string) => t.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
/** A named link; a bare address links itself. */
const link = (url: string, text: string) => url === text ? esc(url) : `<${esc(url)}|${esc(text).replace(/\|/g, "/")}>`;
/** An option as the decision shows it; the agent's pick says Recommended, as the card does. */
const optionLine = (o: { letter: string; label: string }, recommend?: string | null) => `${o.letter}. ${o.label}${recommend === o.letter ? " (Recommended)" : ""}`;
/** A quote block: each line behind `>`. */
const quote = (t: string) => t.split("\n").map(l => `>${l}`).join("\n");

/** How to answer a decision from here: always its last line. */
const HOW = { press: "Press an option.", either: "Press an option, or reply in this thread with its letter or your own answer.", reply: "Reply in this thread with your answer." };

const straight = (name: string) => `Straight from *${esc(name)}*, because the Assistant can't answer now.`;

/**
 * Put the chat on an Android phone's home screen, as Settings shows it and slack_status gives it to an agent: one text for
 * both. Only what was tried on a phone (2026-12-24), so Android alone. Without the DM's own link there is no script yet.
 */
export function homeScreen(chat: string | null): { steps: string[]; link: { title: string; url: string } | null; script: string | null } {
  if (!chat) return { steps: ["Send your app one message in Slack first. Then the steps show here, with a line to copy."], link: null, script: null };
  return {
    steps: [
      "On Android, install the HTTP Shortcuts app. Google Play calls it HTTP Request Shortcuts.",
      "In it, create a new shortcut of the type Scripting Shortcut.",
      "Paste the line below as its whole script, and save.",
      "Long-press the shortcut and place it on the home screen.",
    ],
    link: { title: "HTTP Shortcuts on Google Play", url: "https://play.google.com/store/apps/details?id=ch.rmy.android.http_shortcuts" },
    script: `openUrl('${chat}', 'com.Slack');`,
  };
}

export const slackText = {
  /** The first answer: whoever sent the one-time code is the one person the app talks to. */
  hello: "Hi, I'm your Paseo Assistant. This is our DM now: I answer only you, and I ignore everyone else.\n\nWrite or record a clip whenever you like. For example: _What needs me today?_",
  /** When redaction refuses such a line: that something is missing, without its name. */
  undeliveredPlain: "Part of that message didn't arrive.",
  /** The parts of a message that couldn't be delivered, by name, and forwarded text past the cap (invariant 1282). */
  undelivered: (parts: readonly string[], cut = 0) => [
    ...(parts.length ? [`${esc(partsList(parts))} didn't arrive: only text, images and one voice clip of your own per message reach Follow-up from Slack.`] : []),
    ...(cut ? [`What you forwarded was too long, so it was cut: its last ${cut.toLocaleString("en-US")} characters didn't arrive.`] : []),
  ].join("\n"),
  /** Images that couldn't be fetched, with why (`failedLines`), and why each time. */
  imagesFailed: (lines: string) => esc(lines),
  imageNeedsScope: "your Slack app can't read files. Under OAuth & Permissions add the files:read bot scope, reinstall the app, then send it again",
  imageNoAccess: "Slack doesn't let the app open it. Save it and send it to the app yourself",
  imageElsewhere: "it isn't a file in Slack. Save it and send it to the app yourself",
  imageFetchFailed: (why: string) => `Slack didn't send the file (${why.slice(0, 160)}). Send it again`,
  imagesNotTaken: (n: number, who: string) => `${n === 1 ? "The image" : `The ${n} images`} didn't arrive: ${esc(who)} can't take images. The rest of the message did.`,
  clipUnreadable: (why: string) => `Couldn't read that clip (${esc(why)}). Send it again, or type it.`,
  clipNeedsFfmpeg: "Couldn't transcribe that clip: AAC clips need ffmpeg on the host. Type it, or ask for ffmpeg to be installed there.",
  clipNeedsScope: "Couldn't fetch that clip: voice needs the app's files:read scope. Add it under OAuth & Permissions in your Slack app, reinstall it, then send the clip again.",
  clipFailed: (why: string) => `Couldn't transcribe that clip: ${esc(why.slice(0, 160))}`,
  /** What goes here without the Assistant, because it's still out (shared/straight.ts): whose words these are, and why. */
  straight,
  /** An agent's answer that way, with what they asked. */
  straightAnswer: (a: StraightAnswer) => [straight(a.name), `You asked: ${esc(clipText(a.ask, 200))}`, "", a.kind === "answered" ? esc(straightWords(a.text)) : a.kind === "unread" ? `*${esc(a.name)}* answered only in its own chat in Paseo.` : `*${esc(a.name)}* couldn't be asked${a.text ? `: ${esc(a.text)}` : "."}`].join("\n"),
  /** the-start-is-said-where-they-asked: the Assistant started it, under it an Undo button; then what Undo did. */
  started: (name: string, url: string | null) => `Started ${url ? link(url, name) : `*${esc(name)}*`}. You can undo it for an hour.`,
  undone: (name: string, kept: string | null) => `Undone: *${esc(name)}*. ${kept ? esc(kept) : "Its workspace is archived."}`,
  /** A decision an agent opened: its question and lettered options, and how to answer from here. */
  decision: (name: string, q: { title: string; question: string; options: readonly { letter: string; label: string; under?: string | null }[]; recommend?: string | null; /** Linked cards it can't send: named, to open in Paseo. */ cards?: readonly string[]; /** The question with its links (an-ask-shows-its-links), and the pages it links without naming them. */ asked?: readonly TextRun[]; links?: readonly { url: string; label: string }[]; /** Sent again: a letter in the thread may be for the older message, so only a press counts. */ again?: boolean }) =>
    [`*${esc(name)}* needs a decision: *${esc(q.title)}*`, ...(q.question ? ["", q.asked ? q.asked.map(r => r.url && r.url !== r.text ? link(r.url, r.text) : esc(r.text)).join("") : esc(q.question)] : []), ...(q.links?.length ? ["", ...q.links.map(l => link(l.url, l.label))] : []), ...(q.cards?.length ? ["", ...q.cards.map(c => `In Paseo: *${esc(c)}*`)] : []), ...(q.options.length ? ["", ...q.options.flatMap(o => [esc(optionLine(o, q.recommend)), ...(o.under ? [esc(o.under)] : [])])] : []), "",
      q.options.length ? q.again ? HOW.press : HOW.either : HOW.reply].join("\n"),
  /** A text a press shows, as it is: it goes as plain text (`reply`'s `plain`), so its `*`, `_` and backticks stay characters. */
  decisionCopy: (text: string) => text,
  copied: (text: string) => text,
  /** What a decision asks, above its words. A `*` in it would end the bold, so it is one that Slack doesn't read. */
  asks: (title: string) => `*${esc(title).replaceAll("*", "\u2217")}*`,
  highlights: true,
  /** The decision's message once it's settled: the question stays, the way to answer becomes who answered what. */
  decided: (decision: string, how: { by: "here" | "paseo" | "agent"; letter: string | null; label: string | null; words?: string | null } | "closed" | "changed" | "changed elsewhere") => {
    const head = decision.slice(0, decision.lastIndexOf("\n") + 1);
    if (how === "closed") return `${head}Closed in Paseo.`;
    if (how === "changed") return `${head}This card has changed since, so nothing is done from here. It was sent again as it is now.`;
    if (how === "changed elsewhere") return `${head}This card has changed since, so nothing is done from here. It is in Paseo as it is now.`;
    const where = how.by === "agent" ? "Answered" : "Answered in Paseo"; // an agent: the Assistant recorded the developer's words
    const choice = how.letter ? `*${esc(how.letter)}. ${esc(how.label ?? "")}*` : how.words ? `_${esc(how.words)}_` : null;
    if (how.by === "here") return how.letter ? `${head}You chose ${choice}.` : `${head}You answered: ${choice}`;
    return `${head}${choice ? `${where}: ${choice}${how.letter ? "." : ""}` : `${where}.`}`;
  },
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
  decisionWhich: (open: number) => `${open === 2 ? "Two" : open} decisions are open here. Tap the option you mean on the one you're answering.`,
  /** On an app that somebody else runs, before the person said that their answers count (docs/channels.md#slack-moved). */
  unproven: "Answers here don't count yet, because somebody else runs this app. Answer it in Paseo, or switch on \"My answers in Slack count\" there, in Settings, Slack.",
  /** The same decision there: to read, with a link to where it can be answered. */
  answerInPaseo: (decision: string, url: string | null) => {
    const at = decision.lastIndexOf("\n"), asks = Object.values(HOW).includes(decision.slice(at + 1)) ? decision.slice(0, at + 1) : `${decision}\n\n`;
    return `${asks}${url ? link(url, "Answer it in Paseo") : "Answer it in Paseo"}. Answers here don't count yet.`;
  },
  decisionChanged: "That question has changed since. Tap the option you mean on the new one.",
  decisionNoSuchOption: (letters: readonly string[]) => `That isn't one of its options (${letters.join(", ")}). Reply with one of them, or with your own answer.`,
  quote,
  escaped: esc,
  unescaped,
  /** A message as it is read, for the agent that sent it. */
  read: unescaped,
} as const;
