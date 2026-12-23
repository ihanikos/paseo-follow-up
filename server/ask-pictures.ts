import { createHash } from "node:crypto";
import { open, readFile } from "node:fs/promises";
import { isVideo } from "../shared/cards";
import { clipText } from "../shared/clip-text";
import { resolveInside, sniffMedia, type Author, type Cards } from "./cards";

/**
 * Invariant ask-links-reach-the-card: a picture an ask links by path shows as a picture on its question card. A path
 * inside the asking agent's workspace that reads as an image becomes a card of that picture (`show_card`'s own copy,
 * so the client reads it by hash like any card image) and the link points at the card; the question card draws it at
 * its column's width. Anything else stays a path link, and a path that can't show says why in the tool's reply.
 */
export type AskLink = { url?: string; path?: string; card?: string; label?: string };

/** The card id for a linked picture: stable per path, so asking again replaces it instead of adding one. */
export const pictureCardId = (path: string, version = "") => `pic-${createHash("sha256").update(path + version).digest("hex").slice(0, 12)}`;

export async function picturesAsCards<L extends AskLink>(links: readonly L[], at: { cards: Pick<Cards, "show">; workspaceId: string; author: Author;
  /** The picture (its hash) an open question already shows on this card, or null: a new picture at the same path then gets a card of its own, so the older question keeps the one it asked about. */
  held?: (cardId: string) => string | null }): Promise<{ links: (L | AskLink)[]; notes: string[]; shown: boolean }> {
  const out: (L | AskLink)[] = []; const notes: string[] = []; let shown = false;
  for (const link of links) {
    if (!link.path) { out.push(link); continue; }
    const found = await resolveInside(at.author.root, link.path);
    if (!found.ok) {
      // Only a path that names a picture by its name is worth a note; a code file outside the workspace is still a path.
      if (/\.(png|jpe?g|gif|webp)$/i.test(link.path)) notes.push(`${found.reason}, so the card shows its path, not the picture. Save the picture inside your workspace and link that path.`);
      out.push(link); continue;
    }
    const handle = await open(found.abs, "r").catch(() => null);
    const head = new Uint8Array(16);
    if (handle) { try { await handle.read(head, 0, 16, 0); } finally { await handle.close(); } }
    const mime = handle ? sniffMedia(head) : null;
    if (!mime || isVideo(mime)) { out.push(link); continue; }
    const held = at.held?.(pictureCardId(link.path)) ?? null;
    const hash = held && createHash("sha256").update(await readFile(found.abs)).digest("hex");
    const id = pictureCardId(link.path, held && hash !== held ? `\n${hash}` : "");
    const name = link.path.split(/[\\/]/).pop() || link.path;
    try {
      await at.cards.show(at.workspaceId, at.author, { id, title: clipText(link.label?.trim() || name, 80), blocks: [{ type: "media", items: [{ src: link.path }] }] });
      shown = true;
      out.push({ card: id, ...(link.label ? { label: link.label } : {}) });
    } catch (error) {
      notes.push(`${link.path} couldn't show as a picture (${(error as Error).message}), so the card shows its path.`);
      out.push(link);
    }
  }
  return { links: out, notes, shown };
}
