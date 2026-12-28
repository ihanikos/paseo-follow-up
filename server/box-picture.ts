/**
 * The picture a boxed comment on a GitHub PR's image goes with (docs/prs.md "Reviews on the description"): the
 * description's PNG with the box drawn into its pixels in red (`drawBoxOnPng`), put on GitHub as an attachment of the
 * PR's own repository. Loaded only when a review that holds a box is sent.
 *
 * GitHub documents no route for it. The request is the one its CLI makes since 2.99 (`gh --attach`,
 * internal/attachments/client.go in cli/cli): the bytes, posted to the upload host with the repository's id; write
 * access or a 404. It may stop working any day, so nothing depends on it: whatever goes wrong, or takes longer than
 * PICTURES_MS for the whole review, leaves that comment as it is without one (the original image, the box in words).
 *
 * What may be copied: an image anyone can open; and in a private repository also an attachment its own uploader put into
 * this description (`uploaderPutItIn`). GitHub signs a private attachment for whoever may see it, also when a PR in
 * another repository names it (POST /markdown under another repository's context, 2026-12-28), and says nowhere which
 * repository it belongs to. A copy of any other could show a private repository's picture to people who can't read that
 * repository, at an address somebody else chose. Its box goes in words.
 *
 * An attachment can't be taken back. So it goes last, right before the review's first write, after every refusal, and a
 * review sent again uses the address it already has.
 */
import { withGithub } from "./github-usage";
import { drawBoxOnPng } from "./png-box";
import { bodyImageSources, fetchPublicImage, pairImages } from "./pr-images";
import { cacheAge } from "../shared/cache-age";
import { parsePrKey } from "../shared/forge";
import { sniffImageType } from "../shared/images";
import type { ReviewComment, SentImage } from "../shared/pr-review";

/** What all of one review's pictures may take together. */
export const PICTURES_MS = 8_000;
/** The largest image GitHub takes (gh's own `maxImageBytes`). */
export const PICTURE_MAX_BYTES = 10 * 1024 * 1024;
/** How long an uploaded picture is used again for the same box: a review that failed and is sent again. */
export const PICTURE_KEEP_MS = 60 * 60_000;
const KEPT = 200;
/** The permissions GitHub takes an attachment from (gh's `uploadPermissions`). */
const MAY = ["ADMIN", "MAINTAIN", "WRITE"];
/** How many of a description's versions are read: with more, who put an image in can't be told. */
const VERSIONS = 50;
/** Where GitHub draws an image from that needs no signature. */
const OPEN_HOSTS = ["camo.githubusercontent.com", "user-images.githubusercontent.com"];
const ASSET = /^https:\/\/github\.com\/user-attachments\/assets\/[\w-]{1,80}$/;

export type BoxPicturesDeps = {
  graphql: (repo: string, query: string, variables: Record<string, string>) => Promise<Record<string, any>>;
  /** The token of the account the review goes out as (`OwnerToken`). It is sent to the upload host only. */
  tokenFor: (repo: string) => Promise<string>;
  /** Tests: the bytes of an image, the upload's own request, the clock and the limit. */
  image?: (url: string, timeoutMs: number) => Promise<Uint8Array>; fetch?: typeof fetch; now?: () => number; log?: (line: string) => void; limitMs?: number; base?: string;
};
type Pictured = Pick<ReviewComment, "image">;
type Version = { editedAt?: string | null; deletedAt?: string | null; editor?: Person; diff?: string | null } | null;
type Person = { __typename?: string; databaseId?: number | null } | null;
type Described = { body?: string | null; createdAt?: string | null; lastEditedAt?: string | null; author?: Person; userContentEdits?: { totalCount?: number; nodes?: Version[] | null } | null };
type Page = { id: number; closed: boolean; pr: Described; drawn: Record<string, string> };

const pageQuery = (number: number) => `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { databaseId isPrivate viewerPermission pullRequest(number: ${Math.trunc(number)}) { body bodyHTML createdAt lastEditedAt author { __typename ... on User { databaseId } } userContentEdits(first: ${VERSIONS}) { totalCount nodes { editedAt deletedAt editor { __typename ... on User { databaseId } } diff } } } } }`;

/** `…/<uploader's account id>/<attachment id>-<uuid>.png?jwt=…`: seen, not promised by GitHub. */
const SIGNED = /^https:\/\/private-user-images\.githubusercontent\.com\/([1-9]\d{0,14})\/\d+-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.png\?jwt=/;
/**
 * Whether the person who uploaded this attachment is the one who first put it into this description: then they chose to
 * show it to the repository's readers. The uploader is the account id in the address GitHub signed; who put it in is in
 * the description's versions, each with its whole text and its editor. Any doubt is a no: another form of address, a
 * version missing or unreadable, an editor gone, or the attachment named there first as anything but an image.
 */
export function uploaderPutItIn(src: string, signed: string, pr: Described): boolean {
  const [, uploader, uuid] = SIGNED.exec(signed) ?? [];
  if (!uploader || src !== `https://github.com/user-attachments/assets/${uuid}`) return false;
  const edits = pr.userContentEdits, total = edits?.totalCount, nodes = edits?.nodes ?? [];
  let versions: { text: string; by: Person }[];
  if (total === 0 && pr.lastEditedAt === null) versions = [{ text: pr.body ?? "", by: pr.author ?? null }];
  else {
    // Newest first, down to the text the PR was opened with.
    if (!total || nodes.length !== total || nodes.at(-1)?.editedAt !== pr.createdAt) return false;
    const at = nodes.map(v => Date.parse(v?.editedAt ?? ""));
    if (nodes.some((v, i) => typeof v?.diff !== "string" || v.deletedAt || Number.isNaN(at[i]) || (i > 0 && at[i]! > at[i - 1]!))) return false;
    versions = nodes.map(v => ({ text: v!.diff!, by: v!.editor ?? null })).reverse();
  }
  const first = versions.find(v => v.text.toLowerCase().includes(uuid!));
  return !!first && bodyImageSources(first.text).includes(src) && first.by?.__typename === "User" && String(first.by.databaseId) === uploader;
}

export class BoxPictures {
  private kept = new Map<string, { url: string; at: number }>();
  private now: () => number;
  constructor(private d: BoxPicturesDeps) { this.now = d.now ?? Date.now; }

  /**
   * The comments, those with a box carrying their picture's address (`drawn`) where there is one. Never throws, and
   * answers within the limit. `again`: this review may have reached GitHub already, so only what is up there is used.
   */
  async on<C extends Pictured>(key: string, comments: readonly C[], again = false): Promise<(C & { image?: SentImage })[]> {
    const until = Date.now() + (this.d.limitMs ?? PICTURES_MS), stop = new AbortController();
    const urls = new Map<C, string>(), boxed = comments.filter(c => c.image?.box);
    for (const c of boxed) { const k = this.kept.get(nameOf(key, c)); if (k && cacheAge(this.now(), k.at) < PICTURE_KEEP_MS) urls.set(c, k.url); }
    const left = again ? [] : boxed.filter(c => !urls.has(c));
    if (left.length) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<string>(resolve => { timer = setTimeout(() => { stop.abort(); resolve("it took too long"); }, until - Date.now()); });
      const why = await Promise.race([late, this.draw(key, left, urls, until, stop.signal).catch(e => (e as Error).message)]);
      clearTimeout(timer); stop.abort();
      // Never the image's address: a signed one opens it.
      if (why) (this.d.log ?? console.warn)(`[follow-up] A box on ${key} went in words, without its picture: ${why}`);
    }
    return comments.map(c => urls.has(c) ? { ...c, image: { ...c.image!, drawn: urls.get(c)! } } : c);
  }

  private async draw<C extends Pictured>(key: string, comments: readonly C[], urls: Map<C, string>, until: number, stop: AbortSignal): Promise<string | null> {
    const repo = parsePrKey(key)!.repo, page = await this.page(key);
    if (stop.aborted) return null;
    if (typeof page === "string") return page;
    let why: string | null = null;
    const read = new Map<string, Promise<Uint8Array | null>>();
    // One after another: a 4K picture is 33 MB while it is drawn on.
    for (const c of comments) {
      const { src, box } = c.image!, url = page.drawn[src];
      if (!url) { why = "GitHub doesn't draw that image"; continue; }
      // GitHub's own proxy reads what anyone can. An address signed for this reader only for its uploader's own picture;
      // the rest is asked for as written, as anyone would.
      const from = OPEN_HOSTS.includes(new URL(url).hostname) || (page.closed && uploaderPutItIn(src, url, page.pr)) ? url : src;
      if (!read.has(src)) read.set(src, (this.d.image ?? ((u, timeoutMs) => fetchPublicImage(u, { timeoutMs })))(from, until - Date.now()).catch(e => { why = from === url ? (e as Error).message : "not an image anyone can open, nor surely one its uploader put there"; return null; }));
      const bytes = await read.get(src)!;
      if (stop.aborted) return null;
      if (!bytes) continue;
      if (sniffImageType(bytes.subarray(0, 16)) !== "image/png") { why = "only a PNG is drawn on"; continue; }
      const png = await drawBoxOnPng(Buffer.from(bytes), box!);
      if (stop.aborted) return null;
      if (!png || png.length > PICTURE_MAX_BYTES) { why = "that PNG can't be drawn on"; continue; }
      const at = await this.upload(repo, page.id, png, stop);
      // One no: the next would hear the same.
      if (!at.url) return at.why;
      this.kept.set(nameOf(key, c), { url: at.url, at: this.now() });
      if (this.kept.size > KEPT) this.kept.delete(this.kept.keys().next().value!);
      if (stop.aborted) return null;
      urls.set(c, at.url);
    }
    return why;
  }

  /** The repository's id and, for each image the description names, the address GitHub draws it from now. Words: why nothing can be uploaded there. */
  private async page(key: string): Promise<Page | string> {
    const { repo, number } = parsePrKey(key)!, [owner, name] = repo.split("/");
    const out = await withGithub({ path: "pr-actions" }, () => this.d.graphql(repo, pageQuery(number), { owner: owner!, name: name! }));
    const r = out?.data?.repository, pr = r?.pullRequest;
    if (!pr || !Number.isInteger(r.databaseId)) return `GitHub didn't return the PR: ${out?.errors?.[0]?.message ?? "no answer"}`;
    if (!MAY.includes(r.viewerPermission)) return "no write access to the repository";
    return { id: r.databaseId, closed: r.isPrivate === true, pr, drawn: pairImages(String(pr.body ?? ""), String(pr.bodyHTML ?? "")) };
  }

  private async upload(repo: string, id: number, png: Buffer, stop: AbortSignal): Promise<{ url?: string; why: string }> {
    // A test's or a harness's GitHub takes its uploads too: a made-up token never leaves for the real one.
    const base = this.d.base ?? process.env.FOLLOW_UP_GITHUB_API ?? "https://uploads.github.com";
    const url = `${base.replace(/\/$/, "")}/user-attachments/assets?${new URLSearchParams({ name: "image-box.png", content_type: "image/png", repository_id: String(id) })}`;
    const token = await this.d.tokenFor(repo);
    if (stop.aborted) return { why: "it took too long" };
    const response = await (this.d.fetch ?? fetch)(url, { method: "POST", redirect: "error", signal: stop, body: new Uint8Array(png),
      headers: { authorization: `bearer ${token}`, accept: "application/vnd.github+json", "content-type": "application/octet-stream", "user-agent": "paseo-follow-up" } });
    if (!response.ok) { await response.body?.cancel(); return { why: `the upload got HTTP ${response.status}` }; }
    const at = (await response.json() as { url?: unknown } | null)?.url;
    return typeof at === "string" && ASSET.test(at) ? { url: at, why: "" } : { why: "the upload's answer had no address" };
  }
}

/** One box on one image of one PR. */
const nameOf = (key: string, c: Pictured) => JSON.stringify([key, c.image!.src, c.image!.box]);
