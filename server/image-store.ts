import { randomUUID } from "node:crypto";
import { copyFile, link, lstat, mkdir, open, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { attachmentImagePath, base64Bytes, IMAGE_EXTENSIONS, NOT_AN_ATTACHMENT, imageUploadsSchema, MAX_IMAGE_BYTES, sniffImageType, WRONG_TYPE, type ImageRef, type ImageUpload } from "../shared/images";

/**
 * Pasted images on disk (every-agent-field-takes-images): `plugin-data/follow-up/images/<id>.<ext>`, files 0600. A
 * queue item (queue.json) or a dispatch record (dispatch.json) keeps only the refs, never the bytes. A file is removed
 * when its message is delivered or cancelled (MessageQueue.settle), or its dispatch is created or failed; a worker start
 * removes every file no item references (sweep). Nothing leaves the host except to the agent.
 */
export const IMAGES_DIR = "images";
/**
 * The pictures of recorded answers (an-image-alone-is-enough): a second link to the same file, so the queue still
 * clears its own after delivery and the answered card can show what was sent. Bounded: the oldest go past either cap,
 * and the card then says the picture is no longer kept.
 */
export const ANSWER_IMAGES_DIR = "answer-images";
export const ANSWER_IMAGES_MAX = 200;
export const ANSWER_IMAGES_BYTES = 100 * 1024 * 1024;
export const ANSWER_IMAGE_GONE = "That picture is no longer kept.";

export class ImageStore {
  readonly dir: string;
  readonly answers: string;
  /** Saved by this worker: a sweep that runs meanwhile never takes one whose ref is still on its way to a file. */
  private readonly fresh = new Set<string>();
  constructor(directory: string) { this.dir = join(directory, IMAGES_DIR); this.answers = join(directory, ANSWER_IMAGES_DIR); }

  private path(ref: Pick<ImageRef, "id" | "mimeType">): string { return join(this.dir, `${ref.id}.${IMAGE_EXTENSIONS[ref.mimeType]}`); }

  /** Writes each upload (validated again: caps, type by its bytes) and returns the refs. Nothing is kept on a refusal. */
  async save(uploads: readonly ImageUpload[] | undefined): Promise<ImageRef[]> {
    if (!uploads?.length) return [];
    const list = imageUploadsSchema.parse(uploads);
    const decoded = list.map(u => ({ u, bytes: Buffer.from(u.data, "base64") }));
    for (const { u, bytes } of decoded) {
      const sniffed = sniffImageType(bytes.subarray(0, 16));
      if (!sniffed || sniffed !== u.mimeType) throw new Error(WRONG_TYPE);
    }
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const refs: ImageRef[] = [];
    try {
      for (const { u, bytes } of decoded) {
        const ref: ImageRef = { id: randomUUID(), mimeType: u.mimeType, bytes: bytes.length, name: u.name.slice(0, 200) || "image" }; // blind-cut-ok: a file name, never read as a sentence
        this.fresh.add(ref.id);
        await writeFile(this.path(ref), bytes, { mode: 0o600, flag: "wx" });
        refs.push(ref);
      }
    } catch (error) { await this.remove(refs); throw error; }
    return refs;
  }

  /** The images as Paseo's `images` field takes them. A missing file is left out (logged), never a failed send. */
  async read(refs: readonly ImageRef[] | undefined): Promise<{ data: string; mimeType: string }[]> {
    const out: { data: string; mimeType: string }[] = [];
    for (const ref of refs ?? []) {
      try { out.push({ data: (await readFile(this.path(ref))).toString("base64"), mimeType: ref.mimeType }); }
      catch (error) { console.warn(`[follow-up] pasted image ${ref.id} is missing: ${(error as NodeJS.ErrnoException).code ?? String(error)}`); }
    }
    return out;
  }

  async remove(refs: readonly Pick<ImageRef, "id" | "mimeType">[] | undefined): Promise<void> {
    for (const ref of refs ?? []) { this.fresh.delete(ref.id); await rm(this.path(ref), { force: true }).catch(() => undefined); }
  }

  private answerPath(ref: Pick<ImageRef, "id" | "mimeType">): string { return join(this.answers, `${ref.id}.${IMAGE_EXTENSIONS[ref.mimeType]}`); }
  /**
   * Keeps these images for the answer about to record them; `drop` if it doesn't, `trim` once it did, so an answer that
   * is refused never costs another its picture. Best effort: an answer never fails over its picture.
   */
  async keep(refs: readonly ImageRef[]): Promise<void> {
    if (!refs.length) return;
    try {
      await mkdir(this.answers, { recursive: true, mode: 0o700 });
      for (const ref of refs) await link(this.path(ref), this.answerPath(ref)).catch(() => copyFile(this.path(ref), this.answerPath(ref)));
    } catch (error) { console.warn(`[follow-up] an answer's picture wasn't kept: ${(error as NodeJS.ErrnoException).code ?? "unknown error"}`); }
  }
  /** Which of a recorded answer's pictures are still kept. */
  async kept(refs: readonly ImageRef[]): Promise<ImageRef[]> {
    const there = await Promise.all(refs.map(ref => stat(this.answerPath(ref)).then(() => true, () => false)));
    return refs.filter((_, i) => there[i]);
  }
  /** Puts a recorded answer's kept pictures back for the queue, which cleared its own copies when the first send arrived. */
  async restore(refs: readonly ImageRef[]): Promise<void> {
    if (!refs.length) return;
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    for (const ref of refs) {
      this.fresh.add(ref.id);
      await link(this.answerPath(ref), this.path(ref)).catch(() => copyFile(this.answerPath(ref), this.path(ref)))
        .catch(error => console.warn(`[follow-up] an answer's picture can't go again: ${(error as NodeJS.ErrnoException).code ?? "unknown error"}`));
    }
  }
  async drop(refs: readonly ImageRef[]): Promise<void> { for (const ref of refs) await rm(this.answerPath(ref), { force: true }).catch(() => undefined); }
  /** Past either cap the oldest pictures go. */
  async trim(): Promise<void> {
    const files = (await Promise.all((await readdir(this.answers).catch(() => [] as string[])).map(async name => { const s = await stat(join(this.answers, name)).catch(() => null); return s ? { name, at: s.mtimeMs, bytes: s.size } : null; }))).filter(f => f !== null).sort((a, b) => b.at - a.at);
    let bytes = 0;
    for (const [i, f] of files.entries()) { bytes += f.bytes; if (i >= ANSWER_IMAGES_MAX || bytes > ANSWER_IMAGES_BYTES) await rm(join(this.answers, f.name), { force: true }).catch(() => undefined); }
  }
  /** A recorded answer's picture (follow.answer-image). `ref` is an id and type the contract checked, never a path. */
  async answerImage(ref: Pick<ImageRef, "id" | "mimeType">): Promise<{ mimeType: ImageRef["mimeType"]; data: string }> {
    try { return { mimeType: ref.mimeType, data: (await readFile(this.answerPath(ref))).toString("base64") }; }
    catch { throw new Error(ANSWER_IMAGE_GONE); }
  }

  /**
   * Worker start: removes every file whose id no live item references. Returns how many went. `referenced` is asked only
   * when there are files, and one that throws removes nothing: what it couldn't read may name them.
   */
  async sweep(referenced: () => Promise<Iterable<string>>): Promise<number> {
    let names: string[];
    try { names = await readdir(this.dir); } catch { return 0; }
    if (!names.length) return 0;
    const keep = new Set([...await referenced(), ...this.fresh]);
    let removed = 0;
    for (const name of names) {
      if (keep.has(name.replace(/\.[^.]+$/, ""))) continue;
      await rm(join(this.dir, name), { force: true }).then(() => { removed++; }, () => undefined);
    }
    return removed;
  }
}

/** The images a chat line's inbound.json still holds (collected, or in a batch not delivered yet). No file: none. */
export async function lineImageIds(path: string): Promise<string[]> {
  let text: string;
  try { text = await readFile(path, "utf8"); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  const ids: string[] = [];
  try { JSON.parse(text, (key, value) => { if (key === "images" && Array.isArray(value)) for (const i of value) if (typeof i?.id === "string") ids.push(i.id); return value; }); } catch { /* a broken file: the line starts empty too */ }
  return ids;
}

/**
 * An agent tool's image argument: a local file path the caller gives, checked before anything else happens (a regular
 * readable file, an image type by its first bytes, under the cap). Refuses with the reason.
 */
export async function readImageFile(path: string): Promise<ImageUpload> {
  if (typeof path !== "string" || !path.trim()) throw new Error("An image is a local file path.");
  const name = path.split(/[\\/]/).pop() || "image";
  let info;
  try { info = await lstat(path); } catch { throw new Error(`${name} can't be read: no such file.`); }
  if (!info.isFile()) throw new Error(`${name} isn't a regular file.`);
  if (info.size > MAX_IMAGE_BYTES) throw new Error(`${name} is ${(info.size / 1024 / 1024).toFixed(1)} MB; the most is 5 MB.`);
  let handle;
  try { handle = await open(path, "r"); } catch { throw new Error(`${name} can't be read.`); }
  try {
    const bytes = await handle.readFile();
    if (bytes.length > MAX_IMAGE_BYTES) throw new Error(`${name} is ${(bytes.length / 1024 / 1024).toFixed(1)} MB; the most is 5 MB.`);
    const mimeType = sniffImageType(bytes.subarray(0, 16));
    if (!mimeType) throw new Error(`${name}: ${WRONG_TYPE}`);
    const data = bytes.toString("base64");
    if (base64Bytes(data) !== bytes.length) throw new Error(`${name} can't be read.`);
    return { name, mimeType, data };
  } finally { await handle.close(); }
}

/** Every path an agent tool was given, read and checked; the whole call is refused on the first bad one. */
export async function readImageFiles(paths: unknown): Promise<ImageUpload[] | undefined> {
  if (paths === undefined || paths === null) return undefined;
  if (!Array.isArray(paths)) throw new Error("images is a list of local file paths.");
  const list = [];
  for (const p of paths) list.push(await readImageFile(String(p)));
  return imageUploadsSchema.parse(list);
}

/**
 * An image Paseo attached to a message (follow.attachment-image, images in agent text). Read only when the source has
 * Paseo's attachment shape (shared/images.ts attachmentImagePath) and its real path, symlinks resolved, is where Paseo
 * writes them: `paseo-attachments` in the daemon's home, or, before Paseo kept them there, a folder of the OS temp dir;
 * then the same checks as an agent tool's image (a regular file, an image by its bytes, its extension's type, at most
 * 5 MB). Anything else is refused with the reason, before a byte is read. `temp` is for tests.
 */
export async function readAttachmentImage(src: string, home: string, temp: string = tmpdir()): Promise<{ mimeType: ImageUpload["mimeType"]; data: string }> {
  const path = attachmentImagePath(src);
  if (!path) throw new Error(NOT_AN_ATTACHMENT);
  let real: string;
  try { real = await realpath(path); } catch { throw new Error("That image is no longer on this machine."); }
  if (attachmentImagePath(real) !== real || !(await under(real, home, IN_HOME) || await under(real, temp, IN_TEMP))) throw new Error(NOT_AN_ATTACHMENT);
  const image = await readImageFile(real);
  const ext = real.slice(real.lastIndexOf(".") + 1).toLowerCase().replace("jpeg", "jpg");
  if (IMAGE_EXTENSIONS[image.mimeType] !== ext) throw new Error(NOT_AN_ATTACHMENT);
  return { mimeType: image.mimeType, data: image.data };
}

/** Paseo's names under its home (its attachment-files.js), the image types Follow-up shows: the file directly in the one folder. */
const IN_HOME = /^paseo-attachments[\\/][0-9a-f]{64}\.(?:png|jpg|gif|webp)$/;
/** An older Paseo's in the OS temp dir: `paseo-attachments[-x]/[user-<uid>/]<64 hex>.<ext>`. */
const IN_TEMP = /^paseo-attachments(?:-[A-Za-z0-9_]{1,40})?[\\/](?:user-\d{1,10}[\\/])?[0-9a-f]{64}\.(?:png|jpe?g|gif|webp)$/;

/** Whether `real` is a file of `folder` (its own symlinks resolved) whose path from there is exactly `shape`. */
async function under(real: string, folder: string, shape: RegExp): Promise<boolean> {
  let root: string;
  try { root = (await realpath(folder)).replace(/[\\/]+$/, ""); } catch { return false; }
  return real.startsWith(root) && /^[\\/]/.test(real.slice(root.length)) && shape.test(real.slice(root.length + 1));
}
