import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import { looksLikeSvg, safeSvg, sniffImageType, MAX_IMAGE_BYTES } from "../shared/images";

/**
 * Images in a PR's words (invariant 443, `every-pr-image-shows`): the description, each sent review and each thread
 * comment. GitHub writes an image's working address only in the rendered HTML (`bodyHTML`), so each image the Markdown
 * names is paired with the one GitHub drew, and the daemon reads its bytes for the pane as a data URL. The client never
 * fetches a forge or a third-party host itself, and no token ever reaches it.
 *
 * - `private-user-images` / `user-images`: an attachment GitHub signed. A private repository's signature lasts 300 s
 *   (measured 12-14: the JWT's exp − nbf), so the pane's kept read re-reads once it is older than SIGNED_FRESH_MS.
 * - `camo.githubusercontent.com`: GitHub's own proxy for an image on any other host (a screenshot in a bucket, a
 *   badge). Reading it tells the other host nothing GitHub's page wouldn't.
 * - Any other https host GitHub drew as it is, or a GitLab description's image off GitLab: read by the daemon only
 *   when a read of the PR paired it (`PrImages.known`), only from a public address (`publicAddress`), never through a
 *   redirect to a private one.
 */
export const SIGNED_HOSTS = ["private-user-images.githubusercontent.com", "user-images.githubusercontent.com"];
export const GITHUB_IMAGE_HOSTS = [...SIGNED_HOSTS, "camo.githubusercontent.com"];
/** A signed link older than this is re-read before the pane loads it (GitHub's lasts 300 s). */
export const SIGNED_FRESH_MS = 4 * 60_000;
/** Image bytes the daemon keeps, by the source as written (stable across re-signing): at most this many bytes. */
export const IMAGE_CACHE_BYTES = 16 * 1024 * 1024;

const IMG_TAG = /<img\b[^>]*>/gi;
const attr = (tag: string, name: string) => { const m = tag.match(new RegExp(`\\b${name}=["']([^"']*)["']`, "i")); return m ? m[1]!.replace(/&amp;/g, "&") : null; };
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
/**
 * The images a Markdown body names, `![alt](src)` and `<img src>`, in order, as GitHub draws them: an HTML comment's
 * aren't drawn (a bot's hidden state), and an `<img>`'s `&amp;` is the `&` GitHub keeps in `data-canonical-src`.
 */
export function bodyImageSources(body: string): string[] {
  return [...body.replace(/<!--[\s\S]*?-->/g, "").matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)>?[^)]*\)|<img\b[^>]*\bsrc=["']([^"']+)["']/gi)].map(m => m[1] ?? m[2]!.replace(/&amp;/g, "&"));
}
const https = (u: string) => { try { return new URL(u).protocol === "https:"; } catch { return false; } };

/**
 * Pairs each image the Markdown names with the address GitHub drew for it: by the original address camo keeps
 * (`data-canonical-src`), by the same address, or by the attachment's id (a `user-attachments/assets/<uuid>` is drawn as
 * a signed `…-<uuid>.png`). What stays unpaired pairs in order only when both lists are the same length; otherwise
 * nothing is guessed. Only https addresses are kept.
 */
export function pairImages(body: string, html: string): Record<string, string> {
  const inBody = bodyImageSources(body);
  if (!inBody.length) return {};
  const drawn = [...html.matchAll(IMG_TAG)].map(m => ({ src: attr(m[0], "src") ?? "", canonical: attr(m[0], "data-canonical-src") })).filter(d => d.src);
  const out: Record<string, string> = {};
  const used = new Set<number>();
  inBody.forEach(src => {
    if (src in out) return;
    const id = src.match(UUID)?.[0]?.toLowerCase();
    const i = drawn.findIndex((d, j) => !used.has(j) && (d.canonical === src || d.src === src || (!!id && d.src.toLowerCase().includes(id))));
    if (i >= 0) { used.add(i); out[src] = drawn[i]!.src; }
  });
  if (inBody.length === drawn.length) inBody.forEach((src, i) => { if (!(src in out) && !used.has(i)) { used.add(i); out[src] = drawn[i]!.src; } });
  for (const [k, v] of Object.entries(out)) if (!https(v)) delete out[k];
  return out;
}

const PRIVATE = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]] as const) PRIVATE.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["::", 127], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8], ["64:ff9b::", 96]] as const) PRIVATE.addSubnet(net, bits, "ipv6");
/** Whether an address is on the public internet (not loopback, private, link-local, CGNAT, multicast or reserved). */
export function publicAddress(address: string): boolean {
  const family = isIP(address);
  if (!family) return false;
  if (family === 6 && /^::ffff:/i.test(address)) return publicAddress(address.slice(7));
  return !PRIVATE.check(address, family === 4 ? "ipv4" : "ipv6");
}

/** How long one image may take, its bytes included. */
export const IMAGE_LIMIT_MS = 15_000;

const NOT_PUBLIC = "That image's host isn't on the public internet.";
type Lookup = (host: string, cb: (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void) => void;
const systemLookup: Lookup = (host, cb) => dnsLookup(host, { all: true }, cb);
/**
 * A connection's own lookup that answers only with public addresses. Node asks for one address or, where it tries several
 * (`autoSelectFamily`, on since Node 20), for all of them (`all`): one given then is "Invalid IP address: undefined".
 */
export const publicLookup = (look: Lookup) => (host: string, opts: { all?: boolean }, cb: (err: Error | null, address: string | LookupAddress[], family?: number) => void): void => look(host, (err, list) => {
  const no = err ?? (!list.length || list.some(a => !publicAddress(a.address)) ? new Error(NOT_PUBLIC) : null);
  if (no) cb(no, opts.all ? [] : "", 4); else if (opts.all) cb(null, list); else cb(null, list[0]!.address, list[0]!.family);
});
/**
 * An image from another host, read by the daemon: https only, every address it resolves to public (checked in the
 * connection's own lookup, so no second resolution can differ; one given as a number is never looked up, so it is checked
 * before the request), at most 3 redirects (each checked the same way), image
 * bytes at most MAX_IMAGE_BYTES, 15 s in all. No cookies or tokens are sent.
 */
export function fetchPublicImage(url: string, o: { lookup?: Lookup; timeoutMs?: number } = {}): Promise<Uint8Array> {
  const look = o.lookup ?? systemLookup;
  const deadline = Date.now() + (o.timeoutMs ?? IMAGE_LIMIT_MS);
  const once = (u: URL, hops: number): Promise<Uint8Array> => new Promise((resolve, reject) => {
    if (u.protocol !== "https:") { reject(new Error("Only https images load here.")); return; }
    const host = u.hostname.replace(/^\[|\]$/g, "");
    if (isIP(host) && !publicAddress(host)) { reject(new Error(NOT_PUBLIC)); return; }
    const req = request(u, {
      method: "GET", headers: { accept: "image/*", "user-agent": "paseo-follow-up" }, timeout: Math.max(1, deadline - Date.now()),
      lookup: publicLookup(look) as never,
    }, res => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        if (hops >= 3) { reject(new Error("The image redirects too many times.")); return; }
        let next: URL; try { next = new URL(res.headers.location, u); } catch { reject(new Error("The image redirects nowhere.")); return; }
        once(next, hops + 1).then(resolve, reject); return;
      }
      if (status !== 200) { res.resume(); reject(new Error(`The image's host answered ${status}.`)); return; }
      const chunks: Buffer[] = []; let size = 0;
      res.on("data", (c: Buffer) => { size += c.length; if (size > MAX_IMAGE_BYTES) { req.destroy(new Error("The image is over 5 MB.")); return; } chunks.push(c); });
      res.on("end", () => resolve(new Uint8Array(Buffer.concat(chunks))));
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new Error("The image's host didn't answer in time.")));
    req.on("error", reject);
    req.end();
  });
  return once(new URL(url), 0);
}

/** Bytes as a data URL, or an error when they aren't an image Follow-up draws or are over the cap. */
export function imageDataUrl(bytes: Uint8Array): string {
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw new Error("The image is over 5 MB.");
  const type = sniffImageType(bytes.subarray(0, 16));
  if (!type && looksLikeSvg(bytes)) {
    // A review bot's badge (invariant 490): drawn only when nothing in it can run or reach out (`safeSvg`).
    if (!safeSvg(new TextDecoder().decode(bytes))) throw new Error("That SVG image holds script or outside links, so it isn't drawn.");
    return `data:image/svg+xml;base64,${Buffer.from(bytes).toString("base64")}`;
  }
  if (!type) throw new Error("That link isn't an image.");
  return `data:${type};base64,${Buffer.from(bytes).toString("base64")}`;
}

/**
 * What the daemon knows of the pane's images: which source each address it paired stands for (so a re-signed address
 * finds the bytes already read), the addresses a read paired (only those load from a host GitHub doesn't own), and the
 * bytes, by source, oldest dropped past IMAGE_CACHE_BYTES. In memory only; nothing is stored.
 */
export class PrImages {
  private sources = new Map<string, string>();
  private bytes = new Map<string, string>();
  private size = 0;
  constructor(private max = IMAGE_CACHE_BYTES) {}
  /** A read's pairs: remembered so the address loads, and what it stands for. */
  learn(pairs: Record<string, string>) {
    for (const [src, url] of Object.entries(pairs)) { this.sources.delete(url); this.sources.set(url, src); }
    while (this.sources.size > 2000) this.sources.delete(this.sources.keys().next().value!);
  }
  known(url: string) { return this.sources.has(url); }
  sourceOf(url: string) { return this.sources.get(url) ?? url; }
  cached(url: string): string | null {
    const src = this.sourceOf(url); const hit = this.bytes.get(src);
    if (hit !== undefined) { this.bytes.delete(src); this.bytes.set(src, hit); }
    return hit ?? null;
  }
  keep(url: string, dataUrl: string) {
    const src = this.sourceOf(url);
    if (dataUrl.length > this.max) return;
    const old = this.bytes.get(src); if (old !== undefined) { this.size -= old.length; this.bytes.delete(src); }
    this.bytes.set(src, dataUrl); this.size += dataUrl.length;
    for (const [k, v] of this.bytes) { if (this.size <= this.max) break; this.bytes.delete(k); this.size -= v.length; }
  }
}
