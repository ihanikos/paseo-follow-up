import { clipText } from "../shared/clip-text";
import type { PairedUser } from "./telegram";

/**
 * a-line-answers-the-person-who-asked (docs/channels.md#who-asked): several people can be paired on Telegram, and what one
 * of them asked for never goes to another. Whose message it was is kept with the request; when that isn't known, only a
 * bot with one person has no doubt about it. Nobody here is picked because they wrote last.
 */

/**
 * The chat something for `chat` goes to, looked up when it goes out: theirs while they are paired, else null. Undefined:
 * nothing was kept about who asked, so the only person's. Null: it was kept that nobody knows (several were there), or
 * this already said so. It stays null, also once one person is left: never the one who happens to remain.
 */
export function askersChat(chat: string | number | null | undefined, paired: readonly PairedUser[]): number | null {
  if (chat === undefined) return paired.length === 1 ? paired[0]!.chatId : null;
  return chat === null ? null : paired.find(u => String(u.chatId) === String(chat))?.chatId ?? null;
}
/** What a route keeps until then: the asker's chat as it was kept with their request, paired still or not. */
export const keptChat = (chat: string | null | undefined, paired: readonly PairedUser[]): number | null => chat ? Number(chat) : askersChat(chat, paired);

const named = (to: string, paired: readonly PairedUser[]) => { const by = paired.filter(u => String(u.userId) === to); return by.length ? by : paired.filter(u => u.name === to); };
const oneLine = (text: string) => clipText(text.replace(/\s+/g, " ").trim(), 80);
/** What `to` calls one of them: the name when that, as a notice quotes it, means only this person (`personFor`); else the user id. */
const called = (u: PairedUser, paired: readonly PairedUser[]) => { const as = named(oneLine(u.name), paired); return as.length === 1 && as[0] === u ? u.name : String(u.userId); };
const people = (paired: readonly PairedUser[]) => paired.map(u => { const to = called(u, paired); return to === u.name ? to : `${to} (${u.name})`; }).join(", ");

/** Who telegram_send writes to: the one `to` names, else the only one. Throws rather than choose between several. */
export function personFor(to: string | undefined, paired: readonly PairedUser[]): PairedUser {
  if (!paired.length) throw new Error("Nobody is paired on Telegram yet. The developer pairs in Follow-up's Settings → Connections → Telegram.");
  if (!to) {
    if (paired.length === 1) return paired[0]!;
    throw new Error(`Nothing was sent: several people are paired, so say who it's for. Pass to: ${people(paired)}.`);
  }
  const who = named(to, paired);
  if (!who.length) throw new Error(`No paired person is called ${to}. Paired: ${people(paired)}.`);
  if (who.length > 1) throw new Error(`Nothing was sent: more than one paired person is called ${to}. Pass to: ${people(paired)}.`);
  return who[0]!;
}

/** What a notice about something asked on Telegram says about who asked (`askersChat`), for telegram_send's `to`; "" when it was the only person. */
export function whoAskedLine(chat: number | null, paired: readonly PairedUser[]): string {
  const u = paired.find(u => u.chatId === chat);
  if (!paired.length || paired.length === 1 && u) return "";
  if (paired.length === 1) return "\n\nWhoever asked for this isn't paired on Telegram any more, and someone else is: write nothing there. It's in Paseo.";
  return `\n\n${u ? `Several people are on Telegram, and this is for one of them: pass to: ${JSON.stringify(called(u, paired))} to telegram_send.`
    : `Several people are on Telegram, and Follow-up doesn't know which of them asked for this. Tell only the one you know asked; if you don't know, write nothing there: it's in Paseo.`}`;
}
