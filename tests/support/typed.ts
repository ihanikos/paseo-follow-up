let n = 0;
/** The id Paseo's app gives a message typed there: only such a one, or one Follow-up delivered for them, can allow something (only-their-message-counts). */
export const typedId = (): string => `msg_1766000000000_t${++n}`;
/** A line of a chat as Paseo hands it over: its time, and the same time in the id of one typed in the app, which says when they pressed Send. */
export function chatRow(item: unknown, at: number): { item: unknown; timestamp: string } {
  const id = (item as { messageId?: unknown } | null)?.messageId;
  return { item: typeof id === "string" && /^msg_\d{13}_/.test(id) ? { ...item as object, messageId: id.replace(/\d{13}/, String(at)) } : item, timestamp: new Date(at).toISOString() };
}
/** A whole chat, each line two seconds after the one before it, all before `now`. */
export const chatRows = (items: readonly unknown[], now: number) => items.map((item, i) => ({ seqStart: i, ...chatRow(item, now - 600_000 + i * 2_000) }));
