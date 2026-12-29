// `a-box-goes-in-the-picture`: a box drawn on a PNG of a GitHub PR's description goes with its comment as that picture
// with the box in red, uploaded to the PR's own repository; anything in the way leaves the comment as it is without one.
// Invented data only (acme/app #4417, a rate-limit PR by alice).
import { test } from "node:test";
import assert from "node:assert/strict";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { checkedApi } from "./support/checked-graphql";
import { readRgba, writePng } from "./support/png";
import { BoxPictures, type BoxPicturesDeps } from "../server/box-picture";
import { pairImages } from "../server/pr-images";
import { PrReviews } from "../server/pr-review";
import { DEVELOPER } from "../shared/actor";
import { blockOfThread, descriptionBlocks, descriptionThread, imageSection, reviewSections } from "../shared/pr-review";

const NOW = Date.parse("2026-05-04T09:00:00Z");
const KEY = "acme/app#4417", REPO_ID = 90210;
const SHOT = "https://github.com/user-attachments/assets/7d6c5b4a-1111-4222-8333-abcdefabcdef";
const SIGNED = "https://private-user-images.githubusercontent.com/1/2-7d6c5b4a-1111-4222-8333-abcdefabcdef.png?jwt=invented";
const UP = (n: number) => `https://github.com/user-attachments/assets/00000000-aaaa-4bbb-8ccc-00000000000${n}`;
const BODY = `Caps each client at 40 requests a second.\n\n![Limiter dashboard](${SHOT})\n\nReturns an error.`;
const HTML = `<p>Caps each client at 40 requests a second.</p><p><img src="${SIGNED}" alt="Limiter dashboard"></p><p>Returns an error.</p>`;
const BOX = { x: 0.5, y: 0.25, w: 0.25, h: 0.25 };
const PNG = writePng({ width: 720, height: 400, colorType: 2, sample: () => [250, 250, 250] });
const comment = (box: typeof BOX | null = BOX) => ({ id: "c1", image: { index: 1, alt: "Limiter dashboard", src: SHOT, ...(box ? { box } : {}) }, body: "Axis labels missing.", at: 1 });

type Sent = { url: string; auth: string; body: Buffer };
function world(o: { permission?: string; closed?: boolean; html?: string; pr?: object; bytes?: Uint8Array; answer?: (n: number) => Response | Promise<Response>; limitMs?: number; offline?: boolean } = {}) {
  const said: string[] = [], sent: Sent[] = [], read: string[] = [], asked: string[] = [];
  let now = NOW;
  const deps: BoxPicturesDeps = {
    graphql: checkedApi({ graphql: async (_repo: string, query: string) => { if (o.offline) throw new Error("no network"); asked.push(query); return { data: { repository: { databaseId: REPO_ID, isPrivate: !!o.pr, viewerPermission: o.permission ?? "WRITE", pullRequest: { body: BODY, bodyHTML: o.html ?? HTML, ...o.pr } } } }; } }).graphql,
    tokenFor: async () => "invented-token", now: () => now, limitMs: o.limitMs ?? 5_000, base: "https://uploads.example", log: line => { said.push(line); },
    image: async url => { read.push(url); if (o.closed && url === SHOT) throw new Error("HTTP 404"); return o.bytes ?? PNG; },
    fetch: (async (url: string, init: RequestInit) => {
      sent.push({ url: String(url), auth: new Headers(init.headers).get("authorization")!, body: Buffer.from(init.body as Uint8Array) });
      return o.answer ? o.answer(sent.length) : Response.json({ url: UP(sent.length) }, { status: 201 });
    }) as typeof fetch,
  };
  return { pictures: new BoxPictures(deps), said, sent, read, asked, later: (ms: number) => { now += ms; } };
}

test("a-box-goes-in-the-picture: the description's PNG with the box in it goes to the PR's repository, once", async () => {
  const w = world();
  const [out] = await w.pictures.on(KEY, [comment()]);
  assert.equal(out!.image.drawn, UP(1));
  assert.equal(out!.image.src, SHOT, "the comment still knows whose picture it is");
  assert.deepEqual(w.read, [SHOT], "read as anyone would, never by the address GitHub signed for this reader");
  assert.equal(w.sent[0]!.url, `https://uploads.example/user-attachments/assets?name=image-box.png&content_type=image%2Fpng&repository_id=${REPO_ID}`);
  assert.equal(w.sent[0]!.auth, "bearer invented-token");
  const img = readRgba(w.sent[0]!.body);
  assert.deepEqual([img.width, img.height], [720, 400]);
  assert.deepEqual(img.at(450, 150), [250, 250, 250, 255], "what the box holds is untouched");
  assert.ok(Array.from({ length: 40 }, (_, i) => img.at(320 + i, 150)).some(([r, g]) => r! > 200 && g! < 110), "a red line left of it");
  // The review failed after that and is sent again.
  const [again] = await w.pictures.on(KEY, [comment()], true);
  assert.equal(again!.image.drawn, UP(1));
  assert.equal(w.sent.length, 1, "the same picture is not uploaded again");
  w.later(2 * 60 * 60_000);
  await w.pictures.on(KEY, [comment()]);
  assert.equal(w.sent.length, 2, "hours later the image may be another one");
});

test("two boxes on one image: read once, a picture each; a comment on the whole image has none", async () => {
  const w = world();
  const out = await w.pictures.on(KEY, [comment(), comment({ x: 0, y: 0, w: 1, h: 0.2 }), comment(null)]);
  assert.deepEqual(out.map(c => c.image.drawn), [UP(1), UP(2), undefined]);
  assert.equal(w.read.length, 1);
  assert.equal(w.asked.length, 1);
});

test("a-box-goes-in-the-picture: whatever goes wrong, the comment goes as it is without a picture", async () => {
  const same = [comment()];
  const cases: [string, Parameters<typeof world>[0], number][] = [
    ["no write access", { permission: "READ" }, 0],
    ["an attachment only some can open", { closed: true }, 0],
    ["not a PNG", { bytes: Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1]) }, 0],
    ["a broken PNG", { bytes: PNG.subarray(0, PNG.length - 30) }, 0],
    ["GitHub can't be read", { offline: true }, 0],
    ["the upload is refused", { answer: () => new Response("{}", { status: 404 }) }, 1],
    ["the upload fails", { answer: () => { throw new Error("socket hang up"); } }, 1],
    ["the answer is something else", { answer: () => Response.json({ url: "https://elsewhere.example/a.png" }) }, 1],
    ["the answer isn't JSON", { answer: () => new Response("<html>") }, 1],
    ["no answer in time", { answer: () => new Promise<Response>(() => undefined), limitMs: 300 }, 1],
  ];
  for (const [name, o, uploads] of cases) {
    const w = world(o);
    assert.deepEqual(await w.pictures.on(KEY, same), same, name);
    assert.equal(w.sent.length, uploads, name);
    assert.equal(w.said.length, 1, `${name}: the log says why`);
    assert.ok(!w.said[0]!.includes("jwt="), "never a signed address");
    if (name === "no write access") assert.equal(w.read.length, 0, "nothing is even read");
  }
});

test("a review that may be on GitHub already gets no new picture: nothing stands between looking for it and sending it", async () => {
  const w = world();
  assert.deepEqual(await w.pictures.on(KEY, [comment()], true), [comment()]);
  assert.deepEqual([w.asked.length, w.read.length, w.sent.length], [0, 0, 0]);
});

test("a-box-goes-in-the-picture: an address GitHub signed for the reviewer is never read, so another private repository's image is never copied", async () => {
  // The description's author picks the address; GitHub signs it for a reviewer who can read that other repository.
  const w = world({ closed: true });
  assert.deepEqual(await w.pictures.on(KEY, [comment()]), [comment()], "the box goes in words");
  assert.deepEqual(w.read, [SHOT]);
  assert.equal(w.sent.length, 0);
  assert.match(w.said[0]!, /not an image anyone can open/);
  // Any other address that isn't the one written counts as made for this reader too.
  const other = world({ closed: true, html: HTML.replace("private-user-images.githubusercontent.com", "elsewhere.githubusercontent.com") });
  await other.pictures.on(KEY, [comment()]);
  assert.deepEqual([other.read, other.sent.length], [[SHOT], 0]);
  // GitHub's proxy reads what anyone can.
  const camo = "https://camo.githubusercontent.com/invented", open = world({ closed: true, html: `<img src="${camo}" data-canonical-src="${SHOT}">` });
  await open.pictures.on(KEY, [comment()]);
  assert.deepEqual([open.read, open.sent.length], [[camo], 1]);
});

// ---------- a private repository: only the uploader's own picture ----------

const OPENED = "2026-05-01T08:00:00Z", ALICE = { __typename: "User", databaseId: 1 }, BOB = { __typename: "User", databaseId: 2 };
const version = (editedAt: string, editor: object | null, diff: string | null = BODY, deletedAt: string | null = null) => ({ editedAt, editor, diff, deletedAt });
/** The versions newest first, as GitHub lists them. */
const versions = (nodes: object[], totalCount = nodes.length) => ({ createdAt: OPENED, lastEditedAt: "2026-05-03T08:00:00Z", author: ALICE, userContentEdits: { totalCount, nodes } });
const never = { createdAt: OPENED, lastEditedAt: null, author: ALICE, userContentEdits: { totalCount: 0, nodes: [] } };
const LATER = "2026-05-02T08:00:00Z", LAST = "2026-05-03T08:00:00Z", NONE = "Caps each client at 40 requests a second.";
const address = (path: string) => HTML.replace(SIGNED, `https://private-user-images.githubusercontent.com/${path}`);
const ID = "7d6c5b4a-1111-4222-8333-abcdefabcdef";

test("a-box-goes-in-the-picture: in a private repository a picture its uploader put into the description is drawn on", async () => {
  const cases: [string, object][] = [
    ["never edited: the author's own", never],
    ["the author's, and somebody else fixed a typo", versions([version(LATER, BOB, `${BODY} Fixed.`), version(OPENED, ALICE)])],
    ["somebody else's PR, the uploader added it later", { ...versions([version(LAST, BOB), version(LATER, ALICE), version(OPENED, BOB, NONE)]), author: BOB }],
  ];
  for (const [name, pr] of cases) {
    const w = world({ closed: true, pr }), [out] = await w.pictures.on(KEY, [comment()]);
    assert.deepEqual([out!.image.drawn, w.read], [UP(1), [SIGNED]], name);
  }
});

test("a-box-goes-in-the-picture: in a private repository any doubt about who put the picture there means words, and nothing is uploaded", async () => {
  const cases: [string, NonNullable<Parameters<typeof world>[0]>][] = [
    ["somebody else's picture in the author's text", { pr: { ...never, author: BOB } }],
    ["somebody else edited it in, and the author fixed a typo after", { pr: versions([version(LAST, ALICE), version(LATER, BOB), version(OPENED, ALICE, NONE)]) }],
    ["somebody else named it first in words, the uploader made it an image", { pr: versions([version(LATER, ALICE), version(OPENED, BOB, `See ${SHOT}`)]) }],
    ["its uploader named it only in words first", { pr: versions([version(LATER, BOB), version(OPENED, ALICE, `See ${SHOT}`)]) }],
    ["in another letter case first", { pr: versions([version(LATER, ALICE), version(OPENED, BOB, BODY.replace(ID, ID.toUpperCase()))]) }],
    ["the editor who counts is gone", { pr: versions([version(LATER, ALICE), version(OPENED, null)]) }],
    ["the author is gone", { pr: { ...never, author: null } }],
    ["a bot put it there", { pr: { ...never, author: { __typename: "Bot", databaseId: 1 } } }],
    ["an editor without an id", { pr: { ...never, author: { __typename: "User" } } }],
    ["more versions than were read", { pr: versions([version(LATER, ALICE), version(OPENED, ALICE)], 51) }],
    ["the first version is missing", { pr: versions([version(LATER, ALICE)]) }],
    ["a deleted version", { pr: versions([version(LATER, ALICE), version(OPENED, ALICE, BODY, LAST)]) }],
    ["a version without its text", { pr: versions([version(LATER, ALICE, null), version(OPENED, ALICE)]) }],
    ["a version that is null", { pr: { ...versions([]), userContentEdits: { totalCount: 2, nodes: [null, version(OPENED, ALICE)] } } }],
    ["versions out of order", { pr: versions([version(LATER, ALICE), version(LAST, ALICE), version(OPENED, ALICE)]) }],
    ["edited, but no versions", { pr: versions([]) }],
    ["no versions in the answer", { pr: { ...never, userContentEdits: null } }],
    ["no version names it", { pr: versions([version(LATER, ALICE, NONE), version(OPENED, ALICE, NONE)]) }],
    ["an address without an account", { pr: never, html: address(`2-${ID}.png?jwt=invented`) }],
    ["an account that isn't a number", { pr: never, html: address(`alice/2-${ID}.png?jwt=invented`) }],
    ["more in the address than expected", { pr: never, html: address(`1/x/2-${ID}.png?jwt=invented`) }],
    ["no signature", { pr: never, html: address(`1/2-${ID}.png`) }],
    ["another host", { pr: never, html: HTML.replace("private-user-images", "private-images") }],
    ["another picture's address", { pr: never, html: address("1/2-ffffffff-1111-4222-8333-abcdefabcdef.png?jwt=invented") }],
  ];
  for (const [name, o] of cases) {
    const w = world({ closed: true, ...o });
    assert.deepEqual(await w.pictures.on(KEY, [comment()]), [comment()], name);
    assert.deepEqual([w.read, w.sent.length], [[SHOT], 0], name);
  }
});

test("in a public repository even the uploader's own closed picture goes in words", async () => {
  const w = world({ closed: true, html: HTML });
  await w.pictures.on(KEY, [comment()]);
  assert.deepEqual([w.read, w.sent.length], [[SHOT], 0]);
});

// ---------- the review that carries it ----------

const FILES = [{ path: "src/limiter.ts", changeType: "MODIFIED" }];
async function review(t: Parameters<typeof tempDir>[0], w: ReturnType<typeof world>, o: { mine?: boolean; files?: typeof FILES; refuseOnce?: boolean } = {}) {
  const dir = await tempDir(t, "box-picture-"), log: string[] = [], bodies: string[] = [];
  let pending: { id: string; there: { id: string; body: string; path: string }[] } | null = null;
  const api = checkedApi({ graphql: async (_repo: string, query: string, v: Record<string, string>) => {
    if (query.includes("addPullRequestReviewThread(")) {
      if (o.refuseOnce) { o.refuseOnce = false; log.push("refused"); return { errors: [{ type: "UNPROCESSABLE", message: "Not now" }] }; }
      log.push("thread"); bodies.push(v.body!); const id = `C${pending!.there.length + 1}`; pending!.there.push({ id, body: v.body!, path: v.path! });
      return { data: { addPullRequestReviewThread: { thread: { id: `T${id}`, comments: { nodes: [{ id }] } } } } };
    }
    if (query.includes("addPullRequestReview(")) {
      if (/event:/.test(query)) { log.push("review"); bodies.push(v.body!); return { data: { addPullRequestReview: { pullRequestReview: { id: "R", url: null, state: "COMMENTED" } } } }; }
      log.push("start"); pending = { id: "R", there: [] }; return { data: { addPullRequestReview: { pullRequestReview: { id: "R" } } } };
    }
    if (query.includes("submitPullRequestReview(")) {
      log.push("submit");
      return { data: { submitPullRequestReview: { pullRequestReview: { id: "R", url: null, state: "COMMENTED" } } } };
    }
    log.push("read");
    return { data: { repository: { pullRequest: { id: "PR_4417", state: "OPEN", headRefOid: "c0ffee1", viewerDidAuthor: o.mine ?? false, body: BODY, files: { nodes: o.files ?? FILES },
      reviews: { nodes: pending ? [{ id: pending.id, body: "", viewerDidAuthor: true, commit: { oid: "c0ffee1" }, comments: { totalCount: pending.there.length, nodes: pending.there.map(c => ({ ...c, originalLine: null, replyTo: null })) } }] : [] } } } } };
  } });
  const r = trackPersistence(dir, new PrReviews({ dir, now: () => NOW, graphql: api.graphql, kept: () => ({ body: BODY, pending: null }),
    pictures: async (key, comments, again) => { log.push("pictures"); return w.pictures.on(key, comments, again); } }));
  await r.act({ key: KEY, op: "add", image: 1, box: BOX, body: "Axis labels missing." }, DEVELOPER);
  return { r, log, bodies };
}

test("the thread shows the picture with the box, and Follow-up reads it back to the description's image", async t => {
  const w = world(), { r, log, bodies } = await review(t, w);
  await r.act({ key: KEY, op: "submit", event: "comment" }, DEVELOPER);
  assert.deepEqual(log.slice(-4), ["pictures", "start", "thread", "submit"], "after every refusal, before the first write");
  assert.match(bodies[0]!, new RegExp(`<img src="${UP(1)}" width="360" alt="Limiter dashboard \\(red box: [a-z, ]+\\)" data-from="${SHOT}">\n\nAxis labels missing\\.\n<!-- follow-up:box v1 image=1 `));
  const read = descriptionThread(bodies[0]!)!;
  assert.deepEqual([read.image!.index, read.image!.src, read.image!.alt, read.image!.box, read.words], [1, SHOT, "Limiter dashboard", BOX, "Axis labels missing."]);
  // As the first real review went: the place in bold before the words, the image's plain name.
  const first = bodies[0]!.replace(/ \(red box: [^)]*\)/, "").replace("Axis", "**In the box drawn above (middle, about a quarter of the width):** Axis");
  assert.notEqual(first, bodies[0]);
  assert.deepEqual(descriptionThread(first), read);
  assert.equal(blockOfThread(descriptionBlocks(BODY), read), 1, "under the image it is about");
  assert.deepEqual(pairImages(bodies[0]!, `<img src="${SIGNED.replace("7d6c5b4a", "ffffffff")}">`)[SHOT], undefined, "the picture never stands in for the description's own image");
});

test("a PR with no changed files: the picture is in the review's text, and the pane draws the box once", async t => {
  const { r, bodies } = await review(t, world(), { files: [] });
  await r.act({ key: KEY, op: "submit", event: "comment" }, DEVELOPER);
  const [sec] = reviewSections(bodies[0]!);
  assert.ok(sec?.kind === "box");
  assert.deepEqual([sec.src, sec.at, sec.box, sec.alt, sec.words], [SHOT, UP(1), BOX, "Limiter dashboard", "Axis labels missing."], "the box goes on the description's own image; the drawn one stands in when that is gone");
});

test("a-box-goes-in-the-picture: read back, the developer's own words and the image's own name are whole, also where they look like ours", () => {
  const read = (section: string) => { const [sec] = reviewSections(section); assert.ok(sec?.kind === "box"); return [sec.alt, sec.words]; };
  const image = { index: 1, src: SHOT, box: BOX }, whole = { index: 1, src: SHOT };
  for (const words of ["**In the image above:** the axis has no unit.", "**On the image above:** too small.", "**In the box drawn above (left):** no."]) {
    assert.deepEqual(read(imageSection({ ...image, alt: "Limiter", drawn: UP(1) }, words)), ["Limiter", words], "beside a picture with the box in it");
    assert.deepEqual(read(imageSection({ ...image, alt: "Limiter" }, words)), ["Limiter", words], "after the place in words: only ours goes");
    assert.deepEqual(read(imageSection({ ...whole, alt: "Limiter" }, words)), ["Limiter", words], "on the whole image");
  }
  for (const alt of ["Limiter (red box: the old one)", "(red box: draft)", ""]) {
    assert.deepEqual(read(imageSection({ ...image, alt, drawn: UP(1) }, "Hm.")), [alt, "Hm."], "only the place we added goes");
    assert.deepEqual(read(imageSection({ ...image, alt }, "Hm.")), [alt, "Hm."], "nothing was added");
    assert.deepEqual(read(imageSection({ ...whole, alt }, "Hm.")), [alt, "Hm."]);
  }
});

test("the plan says that a box may go as a picture of its own, uploads nothing, and keeps the texts as they are", async t => {
  for (const files of [FILES, []]) {
    const w = world(), { r, log } = await review(t, w, { files });
    const plan = await r.plan({ key: KEY, op: "submit", event: "comment" }, DEVELOPER);
    assert.match(plan.pictures ?? "", /^1 box may go as a copy of its image with the box drawn in red/);
    assert.match(plan.threads?.[0]?.body ?? plan.body!, /\*\*In the image above, /, "what goes when it can't");
    assert.deepEqual([w.asked.length, w.read.length, w.sent.length, log.includes("pictures")], [0, 0, 0, false]);
  }
  const { r } = await review(t, world());
  await r.act({ key: KEY, op: "add", image: 1, body: "The whole image." }, DEVELOPER);
  await r.act({ key: KEY, op: "add", image: 1, box: { x: 0, y: 0, w: 1, h: 0.2 }, body: "Another." }, DEVELOPER);
  assert.match((await r.plan({ key: KEY, op: "hold", event: "comment", head: "c0ffee1" }, DEVELOPER)).pictures ?? "", /^2 boxes may go as copies of their images/);
  const plain = await review(t, world());
  await plain.r.act({ key: KEY, op: "discard" }, DEVELOPER);
  await plain.r.act({ key: KEY, op: "add", image: 1, body: "The whole image." }, DEVELOPER);
  assert.equal((await plain.r.plan({ key: KEY, op: "submit", event: "comment" }, DEVELOPER)).pictures, undefined, "no box, nothing to say");
});

test("a refused review uploads nothing, and one sent again after a failure uses the picture it has", async t => {
  const own = world(), a = await review(t, own, { mine: true });
  await assert.rejects(a.r.act({ key: KEY, op: "submit", event: "approve" }, DEVELOPER));
  assert.equal(own.sent.length, 0, "a refusal comes first");
  const w = world(), b = await review(t, w, { refuseOnce: true });
  await assert.rejects(b.r.act({ key: KEY, op: "submit", event: "comment" }, DEVELOPER), /Nothing is lost/);
  await b.r.act({ key: KEY, op: "submit", event: "comment" }, DEVELOPER);
  assert.equal(b.log.filter(x => x === "refused").length, 1);
  assert.equal(w.sent.length, 1, "one upload for both tries");
  assert.equal(b.bodies.length, 1, "the comment went once");
  assert.ok(b.bodies[0]!.includes(UP(1)));
});

test("no picture: the review goes exactly as before", async t => {
  const { r, bodies } = await review(t, world({ answer: () => new Response("{}", { status: 422 }) }));
  await r.act({ key: KEY, op: "submit", event: "comment" }, DEVELOPER);
  assert.match(bodies[0]!, new RegExp(`<img src="${SHOT}" width="360" alt="Limiter dashboard">\n\n\\*\\*In the image above, `));
});
