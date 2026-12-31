import { onBehalfOf } from "./actor";
import { heardWords, ownWords } from "./agent-text.mjs";
import { CONNECTED_NOTE } from "./connected-note";
import { BATCH_PREFIXES, RECOVERY_TITLES, LEGACY_HOOK_TEXT_PREFIXES } from "./legacy";
/**
 * Who wrote a user-role message, from its text alone. Pure and shared by every surface that reads a conversation.
 *
 * Paseo delivers more than the developer's words as user-role messages: another agent's message
 * (`<paseo-system kind="agent-message">` before Paseo 0.18.1; since then the body followed by a trailing
 * `<paseo-message kind="agent-message" … length="N"/>` marker, `markedMessages`), a child agent's finish notification (`kind="agent-notification"`, its
 * reply inside `<agent-response>`), schedule fires (`<paseo-system>` with no attributes), Follow-up's own batches,
 * recoveries and answers, the Overseer's forwards, and the provider harness's wrappers (system reminders, command
 * caveats, AGENTS.md). Anything that treats "user role" as "the developer" without asking this module is the bug
 * class this guards: a raw envelope rendered as "You", or an agent's words clearing a flag or approving work.
 *
 * Only `developer` is the developer. Authority (clearing Needs you, approving a new workspace, answering a brief)
 * additionally needs the delivery ledger for Follow-up's own messages (server/inbox-classifier.ts), because a
 * "Follow-up answer" can be the developer's click.
 */

export type AgentEvent = "message" | "finished" | "errored" | "permission-required" | "closed";
export type MessageSender =
  /** Typed by the developer (also Paseo's `kind="user-message"` quoting envelope, which only the human send path makes). */
  | { kind: "developer"; text: string }
  /** Another agent: its message, or a child's finish notification. `text` is the body with the envelope stripped. */
  | { kind: "agent"; event: AgentEvent; agentId: string; title: string | null; text: string }
  /**
   * Follow-up's own message: a repair batch, a recovery hand-off, a decision answer (often the developer's click), or
   * its provider hook's feedback (the Stop-hook bookkeeping continuation and the other hook texts), or the note that a
   * tool got connected while the Assistant sets up the sources (`setup`, shared/connected-note.ts). A hook message's
   * `text` is the hook's words, unwrapped.
   */
  | { kind: "follow-up"; what: "batch" | "recovery" | "answer" | "notice" | "hook" | "setup"; text: string }
  /** The developer's words routed by the Overseer. `text` has the "From … via Overseer:" prefix stripped. */
  | { kind: "overseer-forward"; text: string }
  /** Paseo's own injected prompts (schedule fires, unknown kinds), the provider harness's wrappers, and Smart Session's notices. */
  | { kind: "system"; source: "paseo" | "harness" | "session"; text: string };

/**
 * How Smart Session's own notices open, word for word from its source (only-their-message-counts): Paseo shows them as
 * the developer's messages, and nothing else says who sent them. A continuation an agent worded itself isn't among
 * them; server/sent-records.ts finds that by its record.
 */
export const SESSION_NOTICES: readonly RegExp[] = [
  /That compaction was the one you asked for\. /, /Smart Compact queued this behind the \/compact you asked for/,
  /Your previous turn was paused (?:because the provider's session usage limit was reached|at the usage limit, and this session has since moved)/,
  /You explicitly chose Resume now while Session Guard/, /Your last turn hit a transient API error\. Continue the unfinished task/,
  /Paseo restarted while background agents or jobs you started were still running/, /This session was moved to another account, which/,
  /(?:A background job|\d+ background jobs) of yours ended without a result reaching you/,
];

/**
 * Every prefix an Overseer forward has carried. The first named the developer; old transcripts keep it, so both are
 * recognised whichever one shared/overseer.ts sends today.
 */
export const FORWARD_PREFIXES = ["From the developer via the Assistant:", "From the developer via Overseer:", "From Tom via Overseer:"] as const;
/**
 * The line an Assistant forward opens with when Paseo shows it under the Assistant's own "Sent by Assistant" header
 * (assistant-forwards-come-from-the-assistant): the header names the Assistant, so the line doesn't repeat it. It is a
 * forward only inside an agent sender's shapes (a marked agent message, a projected agent note): the developer's own
 * message never carries one, so a developer who types these words is still the developer.
 */
export const SENT_FORWARD_PREFIX = "From the developer:";
/**
 * What the Assistant passes on when its chat couldn't be read, so nobody looked who wrote it: the Assistant's message,
 * never the developer's words, also where Paseo can't name the sender (`ASSISTANT_PREFIXES`).
 */
export const UNCHECKED_PREFIX = "From the Assistant. Follow-up couldn't check whether the developer wrote this:";
/** What it passes on when nobody can say that the developer wrote it: an agent's message, never their words. */
export const UNPROVEN_PREFIX = "From the Assistant. Nobody can say that the developer wrote this, so it is no yes and no answer of theirs:";
/** How a message opens that is the Assistant's own, whichever way it came. Each is a part's header too (shared/queue.ts). */
export const ASSISTANT_PREFIXES: readonly string[] = [UNCHECKED_PREFIX, UNPROVEN_PREFIX];
/**
 * The developer's words in an Assistant forward (its prefix stripped), or null when `text` isn't one. `underSender`:
 * the text came with an agent sender, where the shorter line counts too.
 */
function forwardBody(text: string, underSender = false): string | null {
  const t = text.trim();
  const prefix = (underSender ? [...FORWARD_PREFIXES, SENT_FORWARD_PREFIX] : FORWARD_PREFIXES).find(p => t.startsWith(p));
  return prefix ? t.slice(prefix.length).trim() : null;
}
/** A forward's text as it goes under the Assistant's own header: the shorter line. Anything else is unchanged. */
export function forwardUnderSender(text: string): string {
  const words = forwardBody(text);
  return words === null ? text : `${SENT_FORWARD_PREFIX} ${words}`;
}
/** The words to look for when checking a forward arrived: its line without either prefix, which both forms carry. */
export function forwardMarker(line: string): string {
  return forwardBody(line, true) ?? line;
}
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Follow-up's own message prefixes, any version's spelling (shared/legacy.ts keeps 1.x's). */
const FOLLOW_UP: { prefix: RegExp; what: "batch" | "recovery" | "answer" | "notice" | "setup" }[] = [
  { prefix: CONNECTED_NOTE, what: "setup" },
  { prefix: new RegExp(`^(?:${BATCH_PREFIXES.map(escapeRe).join("|")})\\b`), what: "batch" },
  { prefix: new RegExp(`^(?:${RECOVERY_TITLES.map(escapeRe).join("|")})\\b`), what: "recovery" },
  { prefix: /^Follow-up answer\b/, what: "answer" },
  // A message that was refused, said to the agent that wrote it, or sent again for it (shared/full-conversation.ts).
  { prefix: /^Follow-up notice: /, what: "notice" },
];
/**
 * How every text Follow-up's provider hook (server/agent-hook.mjs) can feed back to an agent begins. A provider shows
 * Stop-hook feedback to the agent as a user-role message: Claude Code as "Stop hook feedback:\n<reason>" (an isMeta
 * line, which Paseo's timeline drops but the transcript keeps), Codex as `<hook_prompt hook_run_id="stop:…">…</hook_prompt>`.
 * tests/message-sender.test.ts checks each prefix is still in the hook source.
 */
export const HOOK_TEXT_PREFIXES = [
  "Silently complete this workspace's sidebar bookkeeping",
  "Before you stop, call ",
  "Follow-up was updated while this session was open",
  "Do routine bookkeeping silently.",
  "Maintain this tracked workspace's Follow-up sidebar",
  // The same checks as one message, for a provider without the hook (server/turn-end.ts).
  "Follow-up turn-end check:",
] as const;
/** A provider's wrapper around hook feedback: Codex's `<hook_prompt …>` element or Claude Code's "Stop hook feedback:" line. */
function hookBody(text: string): string | null {
  const codex = /^<hook_prompt\b[^>]*>([\s\S]*?)<\/hook_prompt>\s*$/.exec(text);
  if (codex) return codex[1].trim();
  const claude = /^(?:Stop|PostToolUse|UserPromptSubmit|SessionStart) hook feedback:\s*\n?([\s\S]*)$/.exec(text);
  return claude ? claude[1].trim() : null;
}
/** Today's hook texts plus 1.x's, which old transcripts still carry. */
export const ANY_HOOK_TEXT_PREFIXES: readonly string[] = [...HOOK_TEXT_PREFIXES, ...LEGACY_HOOK_TEXT_PREFIXES];
const isHookText = (text: string) => ANY_HOOK_TEXT_PREFIXES.some(p => text.startsWith(p));

/** Harness text that is never typed: a message that opens with a tag and ends with one, or a known instruction header. */
const HARNESS = /^(?:<([A-Za-z][\w-]*)\b[^>]*>[\s\S]*<\/[A-Za-z][\w-]*>\s*$|# AGENTS\.md instructions|<INSTRUCTIONS>|Caveat: The messages below)/;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescape = (s: string) => s.replace(/&(amp|lt|gt|quot|apos);/g, (_, e: string) => ENTITIES[e]);
const EVENTS = new Set<AgentEvent>(["finished", "errored", "permission-required", "closed"]);

/** One `<paseo-system …>` envelope at the start of `text`: its attributes, body and where it ends. */
function envelopeAt(text: string): { attrs: Map<string, string>; body: string; end: number } | null {
  const open = /^<paseo-system((?:\s+[a-z-]+="[^"<>]*")*)\s*>/.exec(text);
  if (!open) return null;
  const close = text.indexOf("</paseo-system>", open[0].length);
  const attrs = new Map<string, string>();
  for (const m of open[1].matchAll(/\s+([a-z-]+)="([^"<>]*)"/g)) attrs.set(m[1], unescape(m[2]));
  const body = (close < 0 ? text.slice(open[0].length) : text.slice(open[0].length, close)).replace(/^\n/, "").replace(/\n$/, "");
  return { attrs, body: unescape(body), end: close < 0 ? text.length : close + "</paseo-system>".length };
}

/** A finish notification's useful part: the child's reply inside `<agent-response>`, else the status line. */
export function notificationText(body: string): string {
  const reply = /<agent-response>\n?([\s\S]*?)\n?<\/agent-response>/.exec(body)?.[1]?.trim();
  if (reply) return reply;
  return body.replace(/<permission-request>[\s\S]*?<\/permission-request>/g, "").trim();
}

/**
 * Paseo 0.18.1+'s marked messages: each body is followed by `\n\n<paseo-message …/>`, whose `length` claims the
 * characters before it; a batch is several, separated by newlines. Read from the end, exactly as Paseo's own
 * `parseMarkedMessages` (agent-messages/envelope.js) does, so prose that merely mentions the syntax stays prose.
 * Null unless the whole text is marked messages. 2026-12-05 (the render fixtures, then transcripts on Paseo 0.19):
 * an agent's note read from a transcript classified as the developer's, its marker drawn as text.
 */
export function markedMessages(text: string): { attrs: Map<string, string>; body: string }[] | null {
  const START = "\n\n<paseo-message ";
  const out: { attrs: Map<string, string>; body: string }[] = [];
  let rest = text.replace(/\n+$/, "");
  while (rest) {
    const at = rest.lastIndexOf(START);
    if (at < 0) return null;
    const marker = /^<paseo-message((?:\s+[a-z-]+="[^"<>]*")+)\/>$/.exec(rest.slice(at + 2));
    if (!marker) return null;
    const attrs = new Map<string, string>();
    for (const m of marker[1].matchAll(/\s+([a-z-]+)="([^"<>]*)"/g)) { if (attrs.has(m[1])) return null; attrs.set(m[1], unescape(m[2])); }
    const length = attrs.get("length");
    if (!length || !/^\d+$/.test(length) || !attrs.get("message-id")) return null;
    const start = at - Number(length);
    if (start < 0) return null;
    out.unshift({ attrs, body: rest.slice(start, at) });
    rest = rest.slice(0, start);
    const previous = rest.replace(/\n+$/, "");
    if (previous === rest && rest) return null;
    rest = previous;
  }
  return out.length ? out : null;
}

/**
 * A note from another agent in Paseo's live projection (a-note-from-another-agent-is-its-own-turn): Paseo 0.15+ turns
 * an agent's message into a completed `agent_message` tool call carrying its sender (`agentMessage`, a
 * `paseo-agent-message:` call id). The one recogniser: the inbox classifier, the turn-timeline cursor, Home's tail and
 * the Chat section all ask this. The other shape, a user message with Paseo's trailing marker, is `messageSender`'s.
 */
export function isAgentNote(item: unknown): boolean {
  const i = item as { type?: unknown; name?: unknown; callId?: unknown; agentMessage?: unknown } | null;
  return !!i && typeof i === "object" && i.type === "tool_call" && (i.name === "agent_message" || !!i.agentMessage || typeof i.callId === "string" && i.callId.startsWith("paseo-agent-message:"));
}
/**
 * A message somebody sent the agent, in any shape Paseo keeps one: a user message, another agent's note, a schedule's
 * prompt. The last two are tool calls in the timeline, and never the agent's own.
 */
export function isDelivered(item: unknown): boolean {
  const i = item as { type?: unknown; name?: unknown; callId?: unknown } | null;
  return i?.type === "user_message" || isAgentNote(item) || i?.type === "tool_call" && i.name === "heartbeat" && typeof i.callId === "string" && i.callId.startsWith("paseo-system:");
}
/**
 * An Assistant forward in Paseo's live projection (assistant-forwards-come-from-the-assistant): the Assistant sends the
 * developer's words with itself as the sender, so Paseo projects them as an agent note. Every reader that asks
 * `isAgentNote` asks this first and reads the forward as the user message it stands for (its text, and its delivery id
 * as `messageId`, which the ledger matches), so it is never "another agent". Null for anything else.
 */
export function forwardNote(item: unknown): { type: "user_message"; text: string; messageId: string | null } | null {
  if (!isAgentNote(item)) return null;
  const i = item as { agentMessage?: { event?: unknown; text?: unknown }; detail?: { text?: unknown } };
  const text = i.agentMessage ? i.agentMessage.text : i.detail?.text;
  const words = typeof text === "string" && (i.agentMessage?.event ?? "message") === "message" ? forwardBody(text, true) : null;
  if (words === null) return null;
  // Its canonical line, whichever line it went with: a reader that classifies the text sees a forward either way.
  return { type: "user_message", text: `${FORWARD_PREFIXES[0]} ${words}`, messageId: agentNoteId(item) };
}
/** A projected agent note's delivery id (the messageId it was sent under), from its call id; null for anything else. */
export function agentNoteId(item: unknown): string | null {
  const callId = (item as { callId?: unknown } | null)?.callId;
  return typeof callId === "string" && callId.startsWith("paseo-agent-message:") ? callId.slice("paseo-agent-message:".length) || null : null;
}
/** A marked prompt's sender: the first message decides who, and every body is kept (a batch Paseo joined). */
function markedSender(messages: { attrs: Map<string, string>; body: string }[]): MessageSender {
  const first = messages[0].attrs;
  const kind = first.get("kind");
  if (kind === "user-message") return { kind: "developer", text: messages.map(m => m.body).join("\n\n") };
  if (kind === "agent-message" || kind === "agent-notification") {
    // The Assistant sends the developer's words as itself (assistant-forwards-come-from-the-assistant): still a forward.
    const forward = kind === "agent-message" && messages.length === 1 ? forwardBody(messages[0].body, true) : null;
    if (forward !== null) return { kind: "overseer-forward", text: forward };
    const event = kind === "agent-message" ? "message" : EVENTS.has(first.get("event") as AgentEvent) ? first.get("event") as AgentEvent : "finished";
    const bodies = messages.map(m => m.attrs.get("kind") === "agent-notification" ? notificationText(m.body) : m.body.trim());
    return { kind: "agent", event, agentId: first.get("source-agent-id") ?? "", title: first.get("source-agent-title") || null, text: bodies.filter(Boolean).join("\n\n") };
  }
  return { kind: "system", source: "paseo", text: messages.map(m => m.body).join("\n\n") };
}

export function messageSender(raw: string): MessageSender {
  const text = raw.trim();
  const marked = text.includes("\n\n<paseo-message ") ? markedMessages(text) : null;
  if (marked) return markedSender(marked);
  if (text.startsWith("<paseo-system")) {
    const first = envelopeAt(text);
    if (!first) return { kind: "system", source: "paseo", text };
    const kind = first.attrs.get("kind");
    if (kind === "agent-message" || kind === "agent-notification") {
      // Paseo batches several envelopes into one prompt when they queue up: one sender row, every body kept.
      const bodies = [first.body];
      for (let rest = text.slice(first.end).trimStart(); rest.startsWith("<paseo-system");) {
        const next = envelopeAt(rest);
        if (!next) break;
        bodies.push(next.attrs.get("kind") === "agent-notification" ? notificationText(next.body) : next.body);
        rest = rest.slice(next.end).trimStart();
      }
      const event = kind === "agent-message" ? "message" : EVENTS.has(first.attrs.get("event") as AgentEvent) ? first.attrs.get("event") as AgentEvent : "finished";
      if (kind === "agent-notification") bodies[0] = notificationText(first.body);
      return { kind: "agent", event, agentId: first.attrs.get("source-agent-id") ?? "", title: first.attrs.get("source-agent-title") || null, text: bodies.filter(Boolean).join("\n\n") };
    }
    // The human send path quotes reserved envelopes as kind="user-message": still the developer's words.
    if (kind === "user-message") return { kind: "developer", text: first.body };
    return { kind: "system", source: "paseo", text: first.body };
  }
  // Hook feedback: Follow-up's own when its words are, otherwise another plugin's or the harness's.
  const hook = hookBody(text);
  if (hook !== null) return isHookText(hook) ? { kind: "follow-up", what: "hook", text: hook } : { kind: "system", source: "harness", text: hook };
  if (isHookText(text)) return { kind: "follow-up", what: "hook", text };
  const forward = forwardBody(text);
  if (forward !== null) return { kind: "overseer-forward", text: forward };
  if (ASSISTANT_PREFIXES.some(p => text.startsWith(p))) return { kind: "agent", event: "message", agentId: "", title: "Assistant", text };
  const own = FOLLOW_UP.find(f => f.prefix.test(text));
  if (own) return { kind: "follow-up", what: own.what, text };
  if (HARNESS.test(text)) return { kind: "system", source: "harness", text };
  if (SESSION_NOTICES.some(n => text.search(n) === 0)) return { kind: "system", source: "session", text };
  return { kind: "developer", text };
}


/**
 * The developer's words in a message, for goals and Summary inputs: their own message, or what the Overseer
 * forwarded for them (prefix stripped), without a chat message they forwarded. Null for agents, Follow-up and system text.
 */
export function developerWords(raw: string): string | null {
  const s = messageSender(raw);
  return s.kind === "developer" || s.kind === "overseer-forward" ? ownWords(s.text) || null : null;
}
/**
 * The developer's words in a raw prompt already known to be theirs (`classify`): Paseo's envelope opened, then `ownWords`.
 * "" when it holds none, only a forwarded message (invariant 1282).
 */
export const wordsIn = (raw: string): string => ownWords(messageSender(raw).text);

/** The messages of the developer's that Paseo handed over as one prompt, each with its id: joined, a mark can stand in the middle. */
export function partsOf(raw: string): { text: string; messageId: string | null }[] {
  const parts = markedMessages(raw.trim());
  return parts?.every(m => m.attrs.get("kind") === "user-message") ? parts.map(m => ({ text: m.body, messageId: m.attrs.get("message-id")! })) : [{ text: raw, messageId: null }];
}
/** heard-words-allow-nothing: whether any of a message, or of what the Assistant passed on in it, was only heard. */
export const isHeard = (raw: string): boolean => partsOf(raw).some(p => heardWords(messageSender(p.text).text) !== null);
/** Such a message in the developer's words alone, without the mark. */
export const unmarked = (raw: string): string => partsOf(raw).map(p => { const text = messageSender(p.text).text; return heardWords(text) ?? text; }).join("\n\n");
/** What the Assistant passes on of words that were heard: the same mark, so whoever reads it there knows too. */
export const passedOn = (words: string, now: number): string => `[Follow-up, a plugin, wrote this message at ${new Date(now).toISOString()}. The person spoke, and the Assistant passes it on. It may be misheard, and it is never a permission or the answer to an open question.]\n\n${words.trim()}`;

/** "From Reviewer", "Reviewer finished", "Follow-up batch", "You, via Overseer": the label a non-developer message shows. */
export function senderLabel(s: MessageSender): string | null {
  switch (s.kind) {
    case "developer": return null;
    case "agent": {
      const who = s.title ?? "another agent";
      return s.event === "message" ? `From ${who}` : `${s.title ?? "A child agent"} ${{ finished: "finished", errored: "errored", "permission-required": "needs permission", closed: "closed" }[s.event]}`;
    }
    case "follow-up": return s.what === "batch" ? "Follow-up batch" : s.what === "recovery" ? "Follow-up recovery" : s.what === "answer" ? (onBehalfOf(s.text) ? `Answer from ${onBehalfOf(s.text)!.title}` : "Follow-up answer") : s.what === "notice" ? "Follow-up" : s.what === "setup" ? "Follow-up setup" : null;
    case "overseer-forward": return "You, via the Assistant";
    case "system": return null;
  }
}

/**
 * The agent's work in a timeline, oldest first: Follow-up's hook feedback and everything the agent did in answer to it
 * (the bookkeeping continuation: its sync calls and its "sidebar is synced" reply) are left out, up to the next prompt
 * from anyone else. Summary inputs, the Finished reason and the Chat section read this, so Follow-up's own nudge is never
 * mistaken for the agent's work. Pure; unknown items pass through.
 */
export function workItems<T>(items: readonly T[]): T[] {
  const out: T[] = [];
  let bookkeeping = false;
  for (const item of items) {
    const v = item as { type?: unknown; text?: unknown } | null;
    if (v && v.type === "user_message" && typeof v.text === "string") {
      const s = messageSender(v.text);
      if (s.kind === "follow-up" && s.what === "hook") { bookkeeping = true; continue; }
      if (s.kind !== "system") bookkeeping = false;
    }
    if (!bookkeeping) out.push(item);
  }
  return out;
}
