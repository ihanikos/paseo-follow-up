/**
 * The end of an agent's chat, as many rows as asked for. Paseo may hand over fewer than that (0.23 caps a page by rows
 * and by size), so a short page is never the chat's start: only `hasOlder` says so (`a-short-page-is-not-the-start`).
 * Older pages are read until there are enough rows.
 */
export type TailRow = { seqStart: number; item: unknown; timestamp?: string; turnId?: string };
type Cursor = { epoch: string; seq: number };
export type TailPage<E extends TailRow = TailRow> = { entries: readonly E[]; hasOlder?: boolean; startCursor?: Cursor | null; error?: string | null; gap?: boolean; staleCursor?: boolean };
/** `start`: whether `entries` reaches the chat's first row. */
export type ChatTail<E extends TailRow = TailRow> = { entries: E[]; start: boolean };

/** Rows too large for a page come one at a time; this many pages is far more than a tail is worth. */
export const TAIL_PAGES_MAX = 12;

/** The chat's pages, the newest first, each as long as `want` asks for by then or as Paseo gives. The last one has `start`. */
export async function* chatPages<E extends TailRow>(refetch: (options: Record<string, unknown>) => Promise<TailPage<E>>, want: () => number): AsyncGenerator<ChatTail<E>> {
  let cursor: Cursor | null = null;
  for (let limit = want(); limit > 0; limit = want()) {
    const page: TailPage<E> = await refetch({ direction: cursor ? "before" : "tail", ...(cursor ? { cursor } : {}), limit, projection: "canonical" });
    if (page.error || cursor && (page.gap || page.staleCursor)) throw new Error("The agent's chat couldn't be read");
    yield { entries: [...page.entries], start: !page.hasOlder };
    if (!page.hasOlder || !page.startCursor || cursor && (page.startCursor.epoch !== cursor.epoch || page.startCursor.seq >= cursor.seq)) return;
    cursor = page.startCursor;
  }
}

export async function chatTail<E extends TailRow>(refetch: (options: Record<string, unknown>) => Promise<TailPage<E>>, limit: number): Promise<ChatTail<E>> {
  const rows = new Map<number, E>();
  let start = false, pages = 0;
  for await (const page of chatPages(refetch, () => pages < TAIL_PAGES_MAX ? limit - rows.size : 0)) {
    for (const e of page.entries) rows.set(e.seqStart, e);
    pages++; start = page.start;
  }
  return { entries: [...rows.values()].sort((a, b) => a.seqStart - b.seqStart), start };
}
