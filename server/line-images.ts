import type { ImageStore } from "./image-store";
import { imageSupport } from "./image-support";
import { backoffMs, undeliveredInput, type Forward } from "../shared/channel";
import { IMAGE_TYPES, MAX_IMAGE_BYTES, MAX_IMAGES, MAX_MESSAGE_IMAGE_BYTES, mb, sniffImageType, WRONG_TYPE, type ImageRef } from "../shared/images";
import { NotRead } from "./kept-file";
import { partsList } from "./line-notes";

/**
 * The images the developer sends or forwards on a chat line (Slack, Telegram), fetched and kept for the agent
 * (docs/channels.md#images-on-a-line). One download at a time, streamed, at most 5 MB, an image by its first bytes. The
 * file goes to the pasted images' store (server/image-store.ts); the line's inbound.json, then queue.json, keep only its
 * ref, and the file is removed once the agent has it. An image that can't be fetched comes back with why, so the line
 * says so (invariant 1282).
 */

/** Where one copy of a picture is: a Slack URL or a Telegram file id. `smaller`: a copy the service made. */
export type PictureSource = { at: string; smaller?: true };
/** A picture waiting to be fetched. `words` names it when it can't be; `forward`: which of its message's forwards it came in. */
export type Picture = { name: string; words: string; bytes: number; type: string; sources: PictureSource[]; forward?: number };
export type LineImage = ImageRef & { forward?: number };
export type FailedPicture = { words: string; why: string };

/** This picture can't be delivered as it is (too large, no image): never tried again. `message` finishes "It didn't arrive: ". */
export class PictureRefused extends Error {
  constructor(message: string) { super(message); this.name = "PictureRefused"; }
}

export const IMAGE_MAX_MS = 2 * 60_000;
/** The most pictures one collected item holds: 4 of 5 MB are 20 MB, so no item ever passes what one message takes. */
export const ITEM_IMAGES = Math.floor(MAX_MESSAGE_IMAGE_BYTES / MAX_IMAGE_BYTES);
const TRIES = 3;

/** Whether the original can go as it is, by what the service says of it (its bytes decide in the end). */
export const goesAsIs = (p: { bytes: number; type: string }) => p.bytes <= MAX_IMAGE_BYTES && (!p.type || (IMAGE_TYPES as readonly string[]).includes(p.type));
const refusal = (p: { bytes: number; type: string }) => p.bytes > MAX_IMAGE_BYTES ? `it is ${mb(p.bytes)}, and the most is ${mb(MAX_IMAGE_BYTES)}` : p.type && !goesAsIs(p) ? onlyTypes : "there is no file to fetch";
const onlyTypes = `it can't be read. ${WRONG_TYPE.replace(/\.$/, "")} reach your agents`;

/** Whether `next` may join a batch: one message to an agent takes 6 images, 20 MB in all. */
export function imagesFit(batch: readonly { images?: readonly ImageRef[] }[], next: { images?: readonly ImageRef[] }): boolean {
  if (!next.images?.length) return true;
  const all = [...batch.flatMap(i => i.images ?? []), ...next.images];
  return all.length <= MAX_IMAGES && all.reduce((n, i) => n + i.bytes, 0) <= MAX_MESSAGE_IMAGE_BYTES;
}

/** An item's images as they go: its own, then each forward's, the order their names have in the text. */
export const inOrder = (images: readonly LineImage[] = []): LineImage[] => [...images].sort((a, b) => (a.forward ?? -1) - (b.forward ?? -1));
/** An item's image names where channelInput reads them: its own beside its words, a forwarded one in its forward. */
export function imageNames(i: { images?: readonly LineImage[]; forwards?: readonly Forward[] }): { images?: string[]; forwards?: Forward[] } {
  const names = (at?: number) => (i.images ?? []).filter(x => x.forward === at).map(x => x.name);
  return { ...(names().length ? { images: names() } : {}), ...(i.forwards ? { forwards: i.forwards.map((f, at) => names(at).length ? { ...f, images: names(at) } : f) } : {}) };
}

/**
 * One batch as `agent` can take it: whole, or its words alone when its provider takes no images (`noImages`: who), with a
 * line saying so that is nobody's words (`ownWords`). An agent nobody could look up gets it whole: the send decides.
 */
export function batchFor(agent: Parameters<typeof imageSupport>[0], text: string, images: ImageRef[]): { text: string; images: ImageRef[]; noImages?: string } {
  const support = images.length && agent?.provider ? imageSupport(agent) : null;
  if (!support || support.ok) return { text, images };
  const who = support.provider ?? "this agent";
  return { text: `${text}\n\n${undeliveredInput([`${images.length === 1 ? "an image" : `${images.length} images`}: ${who} can't take images`])}`, images: [], noImages: who };
}

/** A download's bytes, at most `max` of them, counted as they arrive. */
export async function collect(pieces: AsyncIterable<Uint8Array>, max: number): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let total = 0;
  for await (const piece of pieces) {
    total += piece.length;
    if (total > max) throw new PictureRefused(`it is larger than ${mb(max)}`);
    parts.push(piece);
  }
  return Buffer.concat(parts, total);
}

/** The pictures that didn't arrive, one line per reason: "An image (plan.png) didn't arrive: <why>." */
export function failedLines(failed: readonly FailedPicture[]): string {
  const by = new Map<string, string[]>();
  for (const f of failed) by.set(f.why, [...by.get(f.why) ?? [], f.words]);
  return [...by].map(([why, words]) => `${partsList(words)} didn't arrive: ${why.replace(/\.$/, "")}.`).join("\n");
}

export type LineImagesOptions = {
  store: Pick<ImageStore, "save" | "remove">;
  /** One copy's bytes, at most `max` (more throws PictureRefused). `signal` ends it. */
  load: (at: string, max: number, signal: AbortSignal) => Promise<Uint8Array>;
  /** A failure another try can't change. */
  final: (error: unknown) => boolean;
  /** Why, finishing "It didn't arrive: ". */
  why: (error: unknown) => string;
  retryMs: number;
  /** How long one picture may take, its tries included. */
  ms?: number;
  log?: (line: string) => void;
};

export class LineImages {
  private last: Promise<unknown> = Promise.resolve();
  private readonly stopping = new AbortController();
  constructor(private readonly o: LineImagesOptions) {}
  stop(): void { this.stopping.abort(); }
  remove(refs: readonly ImageRef[]): Promise<void> { return this.o.store.remove(refs); }

  /** Every picture, stored, or named with why it isn't. It rejects only when the line's own files can't be read now (NotRead), and then keeps none: they are all fetched again. */
  async get(pictures: readonly Picture[]): Promise<{ images: LineImage[]; failed: FailedPicture[] }> {
    const images: LineImage[] = [], failed: FailedPicture[] = [];
    for (const p of pictures) {
      const run = this.last.then(() => this.one(p));
      this.last = run.catch(() => undefined);
      try { images.push({ ...await run, ...(p.forward !== undefined ? { forward: p.forward } : {}) }); } catch (error) {
        if (error instanceof NotRead) { await this.remove(images).catch(() => undefined); throw error; }
        this.o.log?.(`an image couldn't be fetched: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
        failed.push({ words: p.words, why: error instanceof PictureRefused ? error.message : this.o.why(error) });
      }
    }
    return { images, failed };
  }

  private async one(p: Picture): Promise<ImageRef> {
    if (!p.sources.length) throw new PictureRefused(refusal(p));
    const abort = new AbortController(), ms = this.o.ms ?? IMAGE_MAX_MS;
    let end!: (error: Error) => void;
    const over = new Promise<never>((_, reject) => { end = error => { abort.abort(); reject(error); }; });
    over.catch(() => undefined);
    const timer = setTimeout(() => end(new PictureRefused(`it took longer than ${Math.max(1, Math.round(ms / 60_000))} min to download. Send it again`)), ms);
    (timer as { unref?: () => void }).unref?.();
    const stop = () => end(new Error("Follow-up is stopping."));
    if (this.stopping.signal.aborted) stop(); else this.stopping.signal.addEventListener("abort", stop, { once: true });
    try {
      const { bytes, smaller } = await Promise.race([this.bytes(p, abort.signal), over]);
      const type = sniffImageType(bytes.subarray(0, 16))!;
      const [ref] = await this.o.store.save([{ name: `${p.name.slice(0, 150) || "image"}${smaller ? " (a smaller copy)" : ""}`, mimeType: type, data: Buffer.from(bytes).toString("base64") }]); // blind-cut-ok: a file name, never read as a sentence
      return ref;
    } finally { clearTimeout(timer); this.stopping.signal.removeEventListener("abort", stop); }
  }

  /** The first copy that is an image Follow-up takes; a refused one gives way to the next, a failed download goes again. */
  private async bytes(p: Picture, signal: AbortSignal): Promise<{ bytes: Uint8Array; smaller: boolean }> {
    let refused: unknown;
    for (const source of p.sources) {
      for (let attempt = 1; ; attempt++) {
        try {
          const bytes = await this.o.load(source.at, MAX_IMAGE_BYTES, signal);
          if (!sniffImageType(bytes.subarray(0, 16))) throw new PictureRefused(onlyTypes);
          return { bytes, smaller: !!source.smaller };
        } catch (error) {
          if (error instanceof PictureRefused) { refused ??= error; break; }
          if (error instanceof NotRead || signal.aborted || attempt >= TRIES || this.o.final(error)) throw error;
          await new Promise<void>(resolve => {
            const done = () => { clearTimeout(t); signal.removeEventListener("abort", done); resolve(); };
            const t = setTimeout(done, backoffMs(attempt, { min: this.o.retryMs, max: 15_000 }));
            (t as { unref?: () => void }).unref?.();
            signal.addEventListener("abort", done, { once: true });
          });
        }
      }
    }
    throw refused;
  }
}
