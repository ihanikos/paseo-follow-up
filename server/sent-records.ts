import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { cacheAge } from "../shared/cache-age";
import { heardWords } from "../shared/agent-text.mjs";
import { messageSender, partsOf, SESSION_NOTICES } from "../shared/message-sender";
import { ENVELOPE_SEPARATOR } from "../shared/queue";
import { idsOf, type Message, type Sources } from "./inbox-classifier";

/**
 * only-their-message-counts (docs/ai-roles.md): whose message this is, for a permission. It counts as the developer's when
 * they typed it in Paseo's app or Follow-up's own list says that it delivered it for them. Anything else asks first, and so
 * does a message that holds a text recorded here for this agent, or any while a record can't be read.
 */
export type Sent = { ids: readonly string[]; texts: readonly string[] };

/** The app's own ids, the same on 0.15.2, 0.22.4 and 0.23.0 (scripts/check-who-sent.mjs). */
export const APP_MESSAGE_ID = /^(?:msg_\d{10,}_[a-z0-9]+|draft_msg_\d{10,}_[a-z0-9]+:initial-message)$/;
/** A record this short ("go on") can stand inside a sentence of theirs, so it has to be whole lines of the message. */
const SHORT = 40;

const flat = (t: string) => t.replace(/\s+/g, " ").trim();
const lines = (t: string) => `\n${t.split("\n").map(flat).filter(Boolean).join("\n")}\n`;
/** Whether a message is, or holds as one part, a recorded text. */
export function isSent(message: Message, sent: Sent): boolean {
  if (idsOf(message).some(id => sent.ids.includes(id))) return true;
  const text = flat(message.text), each = lines(message.text);
  return SESSION_NOTICES.some(n => n.test(text)) || sent.texts.some(t => { const f = flat(t); return !!f && (f.length < SHORT ? text === f || each.includes(lines(t)) : text.includes(f)); });
}
/** The strict check behind every permission. */
export async function isTheirs(message: Message, agentId: string, sources: Sources): Promise<boolean> {
  try {
    const ids = idsOf(message), delivered = (await sources.ledger()).some(l => l.agentId === agentId && !l.action && l.by === "developer" && !!l.messageId && ids.includes(l.messageId));
    if (!delivered && !ids.some(id => APP_MESSAGE_ID.test(id))) return false;
    // Follow-up can join its own next words to what it delivers for them; nobody can tell the parts apart here.
    if (delivered && message.text.split(ENVELOPE_SEPARATOR).some(p => ["batch", "recovery", "notice", "hook", "setup"].includes((messageSender(p) as { what?: string }).what ?? ""))) return false;
    return !isSent(message, await sources.sent?.(agentId) ?? { ids: [], texts: [] });
  } catch (error) {
    console.warn(`[follow-up] couldn't check who sent a message, so it allows nothing: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
    return false;
  }
}

/** Whether a program is known to have sent it: by Follow-up's own list, or a record of what others sent. One that can't be read says nothing. */
export async function programSent(message: Message, agentId: string, sources: Sources): Promise<boolean> {
  const ids = idsOf(message), listed = (await sources.ledger().catch(() => [])).filter(l => l.agentId === agentId && !l.action && !!l.messageId && ids.includes(l.messageId));
  if (listed.length && listed.every(l => l.by !== "developer")) return true;
  return isSent(message, await sources.sent?.(agentId).catch(() => null) ?? { ids: [], texts: [] });
}

/** How the voice plugin's messages begin. Only a reason to ask it: anybody can write this. */
const VOICE = /^\[Paseo by voice, a plugin, wrote this message at (\S+)\. /;
/**
 * What they answered stood in the chat this long before the plugin got their words: they were still speaking then. Known
 * limit: it says nothing about whether it was read out to them.
 */
const SPEAKING_MS = 5_000;
/**
 * spoken-counts-as-typed: what they said in one message of the voice plugin, when that plugin vouches for this very
 * message, and a time by which they hadn't said it yet. Null for any other message, and when nobody can say.
 */
export async function vouchedFor(message: Message, agentId: string, sources: Pick<Sources, "vouched">): Promise<{ words: string; at: number } | null> {
  const parts = partsOf(message.text), text = parts[0]!.text.trim(), mark = parts.length === 1 && sources.vouched ? VOICE.exec(text) : null;
  if (!mark) return null;
  const words = heardWords(text)?.trim(), at = Date.parse(mark[1]!) - SPEAKING_MS;
  // Words in the shape of a program's message, a card's answer included, are never what somebody typed either.
  if (!words || !Number.isFinite(at) || messageSender(words).kind !== "developer") return null;
  // Only the row's own ids, never one in its text.
  for (const id of new Set(idsOf(message))) if (await sources.vouched!(agentId, id, text).catch(() => false)) return { words, at };
  return null;
}
/** One read of a chat asks about the same message several times. Short, because their switch counts at once. */
const VOUCH_KEPT_MS = 3_000;
/** Asks the voice plugin. No answer, another answer and an older plugin without the call all mean no. */
export function voucher(call: (plugin: string, method: string, input: unknown) => Promise<{ status: string; value?: unknown }>, now: () => number = Date.now): NonNullable<Sources["vouched"]> {
  const kept = new Map<string, { at: number; is: Promise<boolean> }>();
  return (agent, message, text) => {
    for (const [k, v] of kept) if (cacheAge(now(), v.at) >= VOUCH_KEPT_MS) kept.delete(k);
    const key = JSON.stringify([agent, message, text]), had = kept.get(key);
    if (had) return had.is;
    const is = call("voice", "voice.vouch", { v: 1, agent, message, text }).then(r => { const a = r.status === "ok" ? r.value as { v?: unknown; counts?: unknown } | null : null; return a?.v === 1 && a.counts === true; }, () => false);
    kept.set(key, { at: now(), is });
    return is;
  };
}

const gone = (e: unknown) => (e as NodeJS.ErrnoException | null)?.code === "ENOENT";
/** A record in a form this code doesn't know isn't read halfway. */
const known = (ok: boolean, file: string) => { if (!ok) throw new Error(`${file} isn't in a form Follow-up knows`); };
const isText = (v: unknown): v is string => typeof v === "string";
type Row = Record<string, unknown>;

function smartSession(file: any): (agentId: string) => Sent {
  known(file?.version === 1 && Array.isArray(file.items), "compactions.json");
  return agentId => ({ ids: [], texts: (file.items as Row[]).filter(i => i?.agentId === agentId).flatMap(i => {
    known(i.continuationMessage === null || i.continuationMessage === undefined || isText(i.continuationMessage), "compactions.json");
    return isText(i.continuationMessage) ? [i.continuationMessage] : [];
  }) });
}
function defer(file: any): (agentId: string) => Sent {
  known(file?.version === 1 && Array.isArray(file.items), "Defer's queue.json");
  return agentId => {
    // One still waiting or called off never went out, so the same words are the developer's own.
    const mine = (file.items as Row[]).filter(i => i?.agentId === agentId && i.state !== "pending" && i.state !== "cancelled");
    known(mine.every(i => isText(i.text) && isText(i.id)), "Defer's queue.json");
    return { ids: mine.map(i => i.id as string), texts: mine.map(i => i.text as string) };
  };
}
function guard(file: any): (agentId: string) => Sent {
  known(file?.version === 1 && Array.isArray(file.pauses), "Session Guard's state.json");
  return agentId => ({ ids: (file.pauses as Row[]).filter(p => p?.agentId === agentId).map(p => { known(isText(p.id), "Session Guard's state.json"); return p.id as string; }), texts: [] });
}

/** Reads the records of one agent. A program that isn't installed has no file, and that is no error. */
export function sentReader(paseoHome: string): (agentId: string) => Promise<Sent> {
  const kept = new Map<string, { is: string; of: Map<string, Sent> }>();
  // The files hold every agent's, some megabytes: only this agent's lines stay in memory, until the file changes.
  const read = async (path: readonly string[], parse: (file: unknown) => (agentId: string) => Sent, agentId: string): Promise<Sent> => {
    const file = join(paseoHome, "plugin-data", ...path), at = await stat(file).catch(e => { if (gone(e)) return null; throw e; });
    if (!at) return { ids: [], texts: [] };
    const is = `${at.ino}:${at.mtimeMs}:${at.size}`, had = kept.get(file), found = had?.is === is ? had.of.get(agentId) : undefined;
    if (found) return found;
    const sent = parse(JSON.parse(await readFile(file, "utf8")))(agentId), of = had?.is === is && had.of.size < 20 ? had.of : new Map<string, Sent>();
    kept.set(file, { is, of: of.set(agentId, sent) });
    return sent;
  };
  const schedules = async (agentId: string): Promise<Sent> => {
    const directory = join(paseoHome, "schedules"), files = (await readdir(directory).catch(e => { if (gone(e)) return []; throw e; })).filter(f => f.endsWith(".json"));
    const texts = await Promise.all(files.map(async f => {
      // Deleted since the listing: it sent nothing that is still to come, and what it sent before says so itself.
      const raw = await readFile(join(directory, f), "utf8").catch(e => { if (gone(e)) return null; throw e; });
      if (raw === null) return [];
      const s = JSON.parse(raw) as { prompt?: unknown; target?: Row; runs?: unknown };
      known(isText(s?.prompt) && Array.isArray(s.runs), "a schedule");
      return s.target?.agentId === agentId || (s.runs as Row[]).some(r => r?.agentId === agentId) ? [s.prompt as string] : [];
    }));
    return { ids: [], texts: texts.flat() };
  };
  return async agentId => {
    const all = await Promise.all([read(["smart-session", "compactions.json"], smartSession, agentId), read(["defer", "queue.json"], defer, agentId), read(["session-guard", "state.json"], guard, agentId), schedules(agentId)]);
    return { ids: all.flatMap(s => s.ids), texts: all.flatMap(s => s.texts) };
  };
}

/** Dictation marks a recording as sent right after Paseo took the message. */
const SENT_WITHIN = 60_000;
/**
 * The words the developer sent to this agent with Dictation's Send: its recording says that it was stopped with Send for
 * this very agent. They count when they are the whole message, spaces aside: what else stood in the box can turn them
 * around ("Please don't"). Dictation keeps its record for a day, so only what allows something may depend on it.
 */
export const dictated = (paseoHome: string) => async (agentId: string, text: string, at: number): Promise<string | null> => (await recorded(paseoHome, agentId, text, at))?.words ?? null;
/** When that recording began, by this host's clock. Its record doesn't hold the press of Send, which came after this. */
export const dictatedAfter = (paseoHome: string) => async (agentId: string, text: string, at: number): Promise<number | null> => (await recorded(paseoHome, agentId, text, at))?.began ?? null;
/** Which recording a message goes with, and a time no message with it can be earlier than: each one counts for one message (`saidBefore`). */
export const recordingOf = (paseoHome: string) => async (agentId: string, text: string, at: number): Promise<{ id: string; from: number } | null> => {
  const r = await recorded(paseoHome, agentId, text, at);
  return r && { id: r.id, from: Math.max(r.began ?? -Infinity, r.insertedAt - SENT_WITHIN) };
};
/** The same words can be recorded twice: never one that began after the message came, and of the rest the one sent nearest to it. */
async function recorded(paseoHome: string, agentId: string, text: string, at: number): Promise<{ id: string; words: string; began: number | null; insertedAt: number } | null> {
  const directory = join(paseoHome, "dictation", "recordings"), said = flat(text);
  let best: { id: string; words: string; began: number | null; insertedAt: number; off: number } | null = null;
  for (const id of await readdir(directory).catch(() => [])) {
    const r = await readFile(join(directory, id, "meta.json"), "utf8").then(raw => JSON.parse(raw) as Row, () => null);
    if (r?.intent !== "send" || r.state !== "done" || typeof r.target !== "string" || !r.target.startsWith("agent:") || !r.target.endsWith(`:${agentId}`)) continue;
    const words = isText(r.text) ? r.text.trim() : "";
    if (!words || typeof r.insertedAt !== "number" || said !== flat(words)) continue;
    const off = Math.abs(r.insertedAt - at), began = typeof r.createdAt === "number" ? r.createdAt : null;
    if (off <= SENT_WITHIN && !(began !== null && began > at) && (!best || off < best.off)) best = { id, words, began, insertedAt: r.insertedAt, off };
  }
  return best;
}
