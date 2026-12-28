// Invariant 443 (`every-pr-image-shows`): every image in a PR's words (description, sent reviews, thread comments)
// loads for the pane through the daemon, from GitHub's signed hosts, its camo proxy, or another public host a read
// paired, and a private attachment's 300 s signature never leaves the pane holding an expired link. 2026-12-14, the
// developer: a private repository's PR showed its before/after screenshots, and the images in its comments, as link
// rows only. Invented data only.
import test from "node:test";
import { createServer as createHttpServer } from "node:http";
import { globalAgent } from "node:https";
import { connect, createServer, type AddressInfo, type Server } from "node:net";
import assert from "node:assert/strict";
import { register } from "node:module";
import { createElement as ce } from "react";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { checkedApi } from "./support/checked-graphql";
import { PrInbox, type PrInboxDeps } from "../server/pr-inbox";
import { fetchPublicImage, pairImages, publicAddress, publicLookup } from "../server/pr-images";

const NOW = Date.parse("2026-04-02T09:00:00Z");
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1]);
const SHOT = "https://github.com/user-attachments/assets/6a1f2c3d-4b5e-4f60-8a71-92b3c4d5e6f7";
const BUCKET = "https://storage.example-cloud.test/acme-shots/after.png?Expires=1900000000&Signature=abc";
const CAMO = "https://camo.githubusercontent.com/5f0e9d/68747470733a2f2f";
const BADGE = "https://static.acme-badges.test/ok.png";
const REVIEW_SHOT = "https://github.com/user-attachments/assets/0b1c2d3e-4f50-4617-8899-aabbccddeeff";
const THREAD_SHOT = "https://github.com/user-attachments/assets/11112222-3333-4444-5555-666677778888";
const signed = (id: string, n: number) => `https://private-user-images.githubusercontent.com/41/9${n}-${id}.png?jwt=t${n}`;

function pr(n: number) {
  return {
    body: `## Appendix\n\nBefore ![before](${SHOT})\n\nAfter <img width="640" alt="after" src="${BUCKET}">\n\n![ok](${BADGE})`,
    bodyHTML: `<h2>Appendix</h2><p>Before <a href="${signed("6a1f2c3d-4b5e-4f60-8a71-92b3c4d5e6f7", n)}"><img src="${signed("6a1f2c3d-4b5e-4f60-8a71-92b3c4d5e6f7", n)}" alt="before"></a></p>`
      + `<p>After <img width="640" alt="after" src="${CAMO}" data-canonical-src="${BUCKET.replace(/&/g, "&amp;")}"></p><p><img src="${BADGE}" alt="ok"></p>`,
    // GitHub's reply carries the PR's own state and update time, as the list's does (the pane stamps its kept read with them).
    state: "OPEN", updatedAt: "2026-04-02T08:30:00Z", headRefOid: "c0ffee1", headRefName: "feat/shots", viewerDidAuthor: false,
    submitted: { nodes: [{ id: "R1", body: `Looks off here ![crop](${REVIEW_SHOT})`, bodyHTML: `<p>Looks off here <img src="${signed("0b1c2d3e-4f50-4617-8899-aabbccddeeff", n)}"></p>`, state: "COMMENTED", url: "https://github.com/example/app/pull/318#r1", submittedAt: "2026-04-02T08:00:00Z", author: { login: "rin-q" } }] },
    reviewThreads: { totalCount: 1, pageInfo: { hasNextPage: false }, nodes: [{ id: "T1", isResolved: false, isOutdated: false, path: "web/list.tsx", line: 12, viewerCanReply: true, viewerCanResolve: true, viewerCanUnresolve: false,
      comments: { totalCount: 1, nodes: [{ id: "C1", body: `Same here:\n\n![row](${THREAD_SHOT})`, bodyHTML: `<p>Same here:</p><p><img src="${signed("11112222-3333-4444-5555-666677778888", n)}"></p>`, createdAt: "2026-04-02T08:10:00Z", url: "https://github.com/example/app/pull/318#c1", author: { login: "kai-dev" } }] } }] },
    files: { totalCount: 0, pageInfo: { hasNextPage: false }, nodes: [] },
  };
}

const LISTED = {
  id: "PR_318", number: 318, title: "Show the shots", url: "https://github.com/example/app/pull/318", state: "OPEN", isDraft: false, updatedAt: "2026-04-02T08:30:00Z", additions: 4, deletions: 1, changedFiles: 1,
  baseRefName: "main", headRefName: "feat/shots", headRefOid: "c0ffee1", author: { login: "kai-dev" }, repository: { nameWithOwner: "example/app", viewerPermission: "WRITE" },
  reviewDecision: "REVIEW_REQUIRED", mergeStateStatus: "BLOCKED", mergeable: "MERGEABLE", isInMergeQueue: false, autoMergeRequest: null,
  commits: { nodes: [] }, reviewRequests: { nodes: [] }, latestReviews: { nodes: [] }, reviewThreads: { totalCount: 1, nodes: [] }, labels: { nodes: [] },
};
function inbox(dir: string, clock: { now: number }, reads: { n: number }, fetched: string[], listGate: Promise<void> = Promise.resolve()) {
  const deps: PrInboxDeps = {
    dir, now: () => clock.now, on: () => true, workspaceOf: async () => null,
    repoApi: checkedApi({ graphql: async () => { reads.n++; return { data: { repository: { pullRequest: pr(reads.n) } } }; } }),
    // The list knows the PR at this head and update time, so only the signature's age can move the kept read.
    api: checkedApi({ accounts: async () => ["kai-dev"], graphqlAs: async () => (await listGate, { data: { viewer: { login: "kai-dev" }, rateLimit: { remaining: 4990, limit: 5000, cost: 1, resetAt: "2026-04-02T10:00:00Z" }, open: { nodes: [LISTED] }, merged: { nodes: [] }, requested: { nodes: [] }, nodes: [LISTED] } }) }),
    act: async () => ({ state: "submitted", result: "ok" }),
    fetchImage: (async (url: string) => { fetched.push(url); return new Response(PNG); }) as typeof fetch,
  };
  return trackPersistence(dir, new PrInbox(deps));
}

test("every image in a PR's words pairs with an address the daemon loads: description, review and thread", async t => {
  const dir = await tempDir(t, "pr-images-");
  const clock = { now: NOW }; const reads = { n: 0 }; const fetched: string[] = [];
  const p = inbox(dir, clock, reads, fetched);
  const d = await p.detail("example/app#318");
  assert.deepEqual(d.images, {
    [SHOT]: signed("6a1f2c3d-4b5e-4f60-8a71-92b3c4d5e6f7", 1), [BUCKET]: CAMO, [BADGE]: BADGE,
    [REVIEW_SHOT]: signed("0b1c2d3e-4f50-4617-8899-aabbccddeeff", 1), [THREAD_SHOT]: signed("11112222-3333-4444-5555-666677778888", 1),
  });
  for (const url of Object.values(d.images)) assert.match((await p.image(url)).dataUrl, /^data:image\/png;base64,/, url);
  await assert.rejects(p.image("https://static.acme-badges.test/other.png"), /load here/, "a host GitHub doesn't own loads only what a read paired");
  await p.close();
});

test("a kept read holding a private image's signature is read again once it may have expired; its bytes aren't fetched twice", async t => {
  const dir = await tempDir(t, "pr-images-");
  const clock = { now: NOW }; const reads = { n: 0 }; const fetched: string[] = [];
  const p = inbox(dir, clock, reads, fetched);
  await p.read({ wait: true });
  const first = await p.detail("example/app#318");
  await p.image(first.images[SHOT]!);
  clock.now += 2 * 60_000;
  assert.equal((await p.detail("example/app#318")).images[SHOT], first.images[SHOT], "inside the signature's life the kept read stands");
  assert.equal(reads.n, 1);
  clock.now += 3 * 60_000;
  const again = await p.detail("example/app#318");
  assert.equal(reads.n, 2, "past it the pane reads again (one request)");
  assert.notEqual(again.images[SHOT], first.images[SHOT]);
  const before = fetched.length;
  await p.image(again.images[SHOT]!);
  assert.equal(fetched.length, before, "the same attachment, re-signed, comes from memory");
  await p.close();
});

test("the list's search landing after the pane's first read keeps that read while its signature lives", async t => {
  // 2026-12-19: CI on a slow runner re-read at 2 min. `read()` never waits on GitHub, so the list's search could land
  // after the pane's first read; the kept read had stamped no update time (0) and the list's then never matched it.
  const dir = await tempDir(t, "pr-images-");
  const clock = { now: NOW }; const reads = { n: 0 }; const fetched: string[] = [];
  let release!: () => void; const gate = new Promise<void>(r => { release = r; });
  const p = inbox(dir, clock, reads, fetched, gate);
  await p.read();
  const first = await p.detail("example/app#318");
  release();
  await p.read({ wait: true });
  clock.now += 2 * 60_000;
  assert.equal((await p.detail("example/app#318")).images[SHOT], first.images[SHOT], "inside the signature's life the kept read stands");
  assert.equal(reads.n, 1);
  clock.now += 3 * 60_000;
  assert.notEqual((await p.detail("example/app#318")).images[SHOT], first.images[SHOT], "past it the pane reads again");
  assert.equal(reads.n, 2);
  await p.close();
});

test("pairing matches by attachment id and camo's original address, and guesses nothing when the counts differ", () => {
  const body = `![a](${SHOT}) \`![not an image](x)\` ![b](${BUCKET})`;
  const html = `<p><img src="${signed("6a1f2c3d-4b5e-4f60-8a71-92b3c4d5e6f7", 3)}"> <code>![not an image](x)</code> <img src="${CAMO}" data-canonical-src="${BUCKET.replace(/&/g, "&amp;")}"></p>`;
  assert.deepEqual(pairImages(body, html), { [SHOT]: signed("6a1f2c3d-4b5e-4f60-8a71-92b3c4d5e6f7", 3), [BUCKET]: CAMO });
  assert.deepEqual(pairImages("![x](https://acme.test/a.png) ![y](https://acme.test/b.png)", '<img src="https://camo.githubusercontent.com/zz">'), {});
  assert.deepEqual(pairImages("![x](http://acme.test/a.png)", '<img src="http://acme.test/a.png">'), {}, "https only");
});

test("another host's image is read only from a public address", async () => {
  for (const a of ["127.0.0.1", "10.2.3.4", "169.254.169.254", "192.168.1.9", "100.64.0.1", "::1", "fd00::1", "::ffff:10.0.0.1", "0.0.0.0"]) assert.equal(publicAddress(a), false, a);
  for (const a of ["93.184.216.34", "2606:2800:220:1::1"]) assert.equal(publicAddress(a), true, a);
  await assert.rejects(fetchPublicImage("https://inside.acme.test/a.png", { lookup: (_h, cb) => cb(null, [{ address: "10.0.0.7", family: 4 }]) }), /public internet/);
  await assert.rejects(fetchPublicImage("http://acme.test/a.png"), /https/);
});

test("in the PR pane an image in a comment draws from what the daemon read, fitted to the column; one it couldn't read stays a link", async () => {
  register("./support/native/hooks.mjs", import.meta.url);
  type Node = { type: unknown; props: Record<string, any> };
  const { create, act } = await import("react-test-renderer" as string) as { create: (el: unknown) => { root: { findAll(f: (n: Node) => boolean): Node[] } }; act: (f: () => Promise<void> | void) => Promise<void> };
  const { TextImage, PrImagesContext, fitSize, FIT_MAX_H } = await import("../client/text-image");
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const DATA = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  const uris = (r: { root: { findAll(f: (n: Node) => boolean): Node[] } }) => r.root.findAll(n => typeof n.type === "string" && n.props?.source?.uri !== undefined).map(n => n.props.source.uri);
  let r!: ReturnType<typeof create>;
  await act(async () => { r = create(ce(PrImagesContext.Provider, { value: { [THREAD_SHOT]: DATA } }, ce(TextImage as never, { alt: "row", src: THREAD_SHOT, open: () => undefined } as never), ce(TextImage as never, { alt: "gone", src: REVIEW_SHOT, open: () => undefined } as never))); });
  assert.deepEqual(uris(r), [DATA]);
  assert.ok(r.root.findAll(n => n.props?.accessibilityRole === "link" && /gone/.test(String(n.props.accessibilityLabel))).length > 0, "the one not read is the link chip");
  assert.deepEqual(fitSize(700, { width: 2600, height: 1300 }), { width: 700, height: 350 }, "a wide screenshot fits the column");
  assert.deepEqual(fitSize(700, { width: 300, height: 200 }), { width: 300, height: 200 }, "never past its own pixels");
  assert.equal(fitSize(700, { width: 800, height: 2400 }).height, FIT_MAX_H, "a tall one stops at the cap, its shape kept");
  assert.deepEqual(fitSize(358, { width: 1600, height: 900 }), { width: 358, height: 201 }, "a phone's column");
});

test("every-pr-image-shows: a connection gets its host's address in the form Node asks for, one or all, and never a private one", async () => {
  // Node 20 and later ask for all of them; one given instead failed every image off GitHub ("Invalid IP address: undefined").
  const two = [{ address: "2606:2800:220:1::1", family: 6 }, { address: "93.184.216.34", family: 4 }];
  const ask = (all: boolean, list: typeof two) => new Promise<unknown[]>(resolve => publicLookup((_h, cb) => cb(null, list))("img.acme.test", { all }, (...a) => resolve(a)));
  assert.deepEqual(await ask(true, two), [null, two]);
  assert.deepEqual(await ask(false, two), [null, "2606:2800:220:1::1", 6]);
  for (const all of [true, false]) {
    assert.match(String((await ask(all, [...two, { address: "10.0.0.7", family: 4 }]))[0]), /public internet/);
    assert.match(String((await ask(all, []))[0]), /public internet/);
  }
  // The whole read: its connection goes to the address given (one set aside for documentation, where nothing answers).
  await assert.rejects(fetchPublicImage("https://img.acme.test/a.png", { timeoutMs: 400, lookup: (_h, cb) => cb(null, [{ address: "203.0.113.9", family: 4 }]) }),
    e => { assert.doesNotMatch((e as Error).message, /Invalid IP address/); return true; });
});

test("every-pr-image-shows: an address given as a number is held to the same rule, also after a redirect, and nothing connects to it", async t => {
  let reached = 0;
  const listen = async (server: Server, host: string) => { await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, host, resolve); }); t.after(() => { server.close(); }); return (server.address() as AddressInfo).port; };
  const inside = () => createServer(socket => { reached++; socket.on("error", () => undefined); socket.destroy(); });
  // A machine without IPv6 has no ::1 to listen on; the address is refused there all the same.
  const v4 = await listen(inside(), "127.0.0.1"), v6 = await listen(inside(), "::1").catch(() => v4);
  // The words it was refused with and how many connections arrived, for each.
  const tried = async (url: string) => { const before = reached, why = await fetchPublicImage(url, { timeoutMs: 2_000 }).then(() => "read", e => (e as Error).message); return [why, reached - before]; };
  const refused = ["That image's host isn't on the public internet.", 0];
  const closed = { "a private v4": `https://127.0.0.1:${v4}/a.png`, "::1": `https://[::1]:${v6}/a.png`, "a v4 inside a v6": `https://[::ffff:127.0.0.1]:${v4}/a.png`, "a v4 as one number": `https://2130706433:${v4}/a.png` };
  // A host that answers with a redirect there. Its connection is this test's own, plain, to a server here.
  let to = "", asked = 0;
  const hop = await listen(createHttpServer((_req, res) => { asked++; res.writeHead(302, { location: to, connection: "close" }).end(); }), "127.0.0.1");
  const agent = globalAgent as unknown as { createConnection: (o: { host?: string }, ...rest: unknown[]) => unknown }, real = agent.createConnection;
  agent.createConnection = function (o, ...rest) { return o.host === "hop.acme.test" ? connect(hop, "127.0.0.1") : real.call(this, o, ...rest); };
  t.after(() => { agent.createConnection = real; });
  const got: Record<string, unknown> = {}, want: Record<string, unknown> = {};
  for (const [name, url] of Object.entries(closed)) {
    got[name] = await tried(url); to = url; got[`a redirect to ${name}`] = await tried("https://hop.acme.test/a.png");
    want[name] = want[`a redirect to ${name}`] = refused;
  }
  assert.deepEqual(got, want);
  assert.equal(asked, Object.keys(closed).length, "each redirect was followed up to its check");
});
