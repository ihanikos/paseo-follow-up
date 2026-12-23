import type { TextRun } from "../shared/links";
import { partsList } from "./line-notes";
/**
 * What the Slack app says in the developer's DM. Only the worker sends these, so they live here, beside the line, and
 * never in `shared/text/` (every area there ships in the client bundle), as Telegram's do (server/telegram-text.ts).
 * Slack mrkdwn: the developer's and an agent's words go as text (`&`, `<`, `>` escaped), never as markup.
 */
const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** A named link; a bare address links itself. */
const link = (url: string, text: string) => url === text ? esc(url) : `<${esc(url)}|${esc(text).replace(/\|/g, "/")}>`;
/** An option as the decision shows it; the agent's pick says Recommended, as the card does. */
const optionLine = (o: { letter: string; label: string }, recommend?: string | null) => `${o.letter}. ${o.label}${recommend === o.letter ? " (Recommended)" : ""}`;
/** A quote block: each line behind `>`. */
const quote = (t: string) => t.split("\n").map(l => `>${l}`).join("\n");

export const slackText = {
  /** The first answer: whoever sent the one-time code is the one person the app talks to. */
  hello: "Hi, I'm your Paseo Assistant. This is our DM now: I answer only you, and I ignore everyone else.\n\nWrite or record a clip whenever you like. For example: _What needs me today?_",
  /** When redaction refuses such a line: that something is missing, without its name. */
  undeliveredPlain: "Part of that message didn't arrive.",
  /** The parts of a message that couldn't be delivered, by name, and forwarded text past the cap (invariant 1282). */
  undelivered: (parts: readonly string[], cut = 0) => [
    ...(parts.length ? [`${esc(partsList(parts))} didn't arrive: only text and one voice clip of your own per message reach Follow-up from Slack.`] : []),
    ...(cut ? [`What you forwarded was too long, so it was cut: its last ${cut.toLocaleString("en-US")} characters didn't arrive.`] : []),
  ].join("\n"),
  clipUnreadable: (why: string) => `Couldn't read that clip (${esc(why)}). Send it again, or type it.`,
  clipNeedsFfmpeg: "Couldn't transcribe that clip: AAC clips need ffmpeg on the host. Type it, or ask for ffmpeg to be installed there.",
  clipNeedsScope: "Couldn't fetch that clip: voice needs the app's files:read scope. Add it under OAuth & Permissions in your Slack app, reinstall it, then send the clip again.",
  clipFailed: (why: string) => `Couldn't transcribe that clip: ${esc(why.slice(0, 160))}`,
  /** A question asked on Slack, answered by the agent it went to (a-request-ends-where-it-started). */
  relayAnswer: (name: string, answer: string) => `*${esc(name)}* answered:\n\n${esc(answer)}`,
  relayInChat: (name: string) => `${esc(name)} answered in its own chat, and I couldn't read it from here. Open it in Paseo to see the answer.`,
  relayFailed: (name: string, why: string) => `${esc(name)} couldn't take your question${why ? ` (${esc(why)})` : ""}. Ask again, or open it in Paseo.`,
  relayStatus: (name: string) => `Still with ${esc(name)}. Its answer comes here as soon as it replies.`,
  /** A decision an agent opened: its question and lettered options, and how to answer from here. */
  decision: (name: string, q: { title: string; question: string; options: readonly { letter: string; label: string }[]; recommend?: string | null; /** Linked cards it can't send: named, to open in Paseo. */ cards?: readonly string[]; /** The question with its links (an-ask-shows-its-links), and the pages it links without naming them. */ asked?: readonly TextRun[]; links?: readonly { url: string; label: string }[] }) =>
    [`*${esc(name)}* needs a decision: *${esc(q.title)}*`, "", q.asked ? q.asked.map(r => r.url && r.url !== r.text ? link(r.url, r.text) : esc(r.text)).join("") : esc(q.question), ...(q.links?.length ? ["", ...q.links.map(l => link(l.url, l.label))] : []), ...(q.cards?.length ? ["", ...q.cards.map(c => `In Paseo: *${esc(c)}*`)] : []), ...(q.options.length ? ["", ...q.options.map(o => esc(optionLine(o, q.recommend)))] : []), "",
      q.options.length ? "Press an option, or reply in this thread with its letter or your own answer." : "Reply in this thread with your answer."].join("\n"),
  /** A decision's text to send, as it is: it goes as plain text (`reply`'s `plain`), so its `*`, `_` and backticks stay characters. */
  decisionCopy: (text: string) => text,
  decisionButton: (o: { letter: string; label: string }, recommend?: string | null) => optionLine(o, recommend).slice(0, 75),
  /** The decision's message once it's settled: the question stays, the way to answer becomes who answered what. */
  decided: (decision: string, how: { by: "here" | "paseo"; letter: string | null; label: string | null; words?: string | null } | "closed") => {
    const head = decision.slice(0, decision.lastIndexOf("\n") + 1);
    if (how === "closed") return `${head}Closed in Paseo.`;
    const choice = how.letter ? `*${esc(how.letter)}. ${esc(how.label ?? "")}*` : how.words ? `_${esc(how.words)}_` : null;
    if (how.by === "here") return how.letter ? `${head}You chose ${choice}.` : `${head}You answered: ${choice}`;
    return `${head}${choice ? `Answered in Paseo: ${choice}${how.letter ? "." : ""}` : "Answered in Paseo."}`;
  },
  decisionSent: (letter: string, label: string) => `Sent: ${letter}. ${label}`.slice(0, 190),
  decisionAlready: "Already answered.",
  decisionWhich: (open: number) => `${open === 2 ? "Two" : open} decisions are open here. Tap the option you mean on the one you're answering.`,
  decisionChanged: "That question has changed since. Tap the option you mean on the new one.",
  decisionNoSuchOption: (letters: readonly string[]) => `That isn't one of its options (${letters.join(", ")}). Reply with one of them, or with your own answer.`,
  quote,
  escaped: esc,
} as const;
