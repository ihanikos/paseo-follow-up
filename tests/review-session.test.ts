// a-review-session-goes-one-by-one (invariant 1465): the queue, what a key means there, and what the worker says about a
// held review as the queue shows it. Invented data only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { again, askIn, ASK_MS, back, decide, doneCount, forward, go, heard, joined, leftWhy, locked, nextTodo, queueOrder, SESSION_KEYS, sessionKey, sessionPress, settled, showsFirst, startReview, synced, undoing, undone, type ReviewSession } from "../shared/review-session";
import { buildInbox, prKey } from "../shared/pr-inbox";
import { NEW_COMMITS } from "../shared/pr-review";
import { english } from "../shared/i18n";
import { NOW, pr } from "./support/inbox-pr";

const src = (f: string) => readFile(join(import.meta.dirname, "..", f), "utf8");
const four = () => startReview(["a", "b", "c", "d"]);
const letters = [..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .,/?'"];

test("with the box open no letter is ever a verdict, wherever focus went (a-typed-letter-is-never-a-verdict)", () => {
  for (const key of letters) for (const shiftKey of [false, true]) {
    assert.equal(sessionPress({ key, shiftKey }, { typing: true, box: true }), null, `"${key}" types in the box`);
    assert.equal(sessionPress({ key, shiftKey }, { typing: false, box: true }), "box", `"${key}" with focus elsewhere goes back to the box`);
    assert.equal(sessionPress({ key, shiftKey }, { typing: true, box: false }), null, `"${key}" types in any other field`);
  }
  for (const key of ["Enter", "ArrowLeft", "ArrowRight"]) assert.equal(sessionPress({ key }, { typing: false, box: true }), null, `${key} moves nothing under an open box`);
  assert.equal(sessionPress({ key: "Escape" }, { typing: true, box: true }), "close-box");
  assert.equal(sessionPress({ key: "Escape" }, { typing: false, box: true }), "close-box", "Esc closes the box first, the session after");
  assert.equal(sessionPress({ key: "Escape" }, { typing: false, box: false }), "leave");
});
test("the screen takes its keys from sessionPress alone, so no second path can turn a letter into a verdict", async () => {
  const code = await src("client/review-session.tsx");
  assert.equal(code.match(/sessionPress\(/g)?.length, 1);
  assert.ok(!/sessionKey\(/.test(code), "the plain key table is only read through sessionPress");
});
test("the keys: one each, none with ⌘ but ⌘Z, and the keys window lists every one", () => {
  const plain: Record<string, string> = { a: "approve", r: "request_changes", c: "comment", z: "undo", j: "skip", k: "back", ArrowRight: "skip", ArrowLeft: "back", f: "file", s: "keys", Escape: "leave", Enter: "enter", o: "site" };
  for (const [key, what] of Object.entries(plain)) assert.equal(sessionKey({ key }), what);
  assert.equal(sessionKey({ key: "A", shiftKey: true }), "approve-words");
  assert.equal(sessionKey({ key: "F", shiftKey: true }), "file-back"); assert.equal(sessionKey({ key: "O", shiftKey: true }), "site");
  for (const mod of ["metaKey", "ctrlKey", "altKey"]) for (const key of ["a", "r", "c", "j", "k", "f", "s"]) assert.equal(sessionKey({ key, [mod]: true }), null, `${mod}+${key} isn't the session's`);
  assert.equal(sessionKey({ key: "z", metaKey: true }), "undo");
  const listed = SESSION_KEYS.map(([k]) => k).join(" ");
  for (const k of ["A", "⇧A", "C", "R", "Z", "J", "K", "F", "⇧F", "N", "⇧N", "E", "O", "⇧O", "S", "Esc"]) assert.ok(listed.includes(k), `${k} is in the window`);
  for (const [, what] of SESSION_KEYS) assert.ok(!english(what).startsWith("prs."), what);
});

test("a verdict or a skip opens the next one; skipped ones come back at the end", () => {
  let s = decide(four(), "approve");
  assert.equal(s.at, "b"); assert.deepEqual(s.marks.a, { kind: "sending", verdict: "approve" });
  s = forward(s); assert.equal(s.at, "c"); assert.equal(s.marks.b?.kind, "skipped");
  s = decide(decide(s, "comment", "See the note."), "request_changes", "No.");
  assert.equal(s.at, null, "the end"); assert.equal(doneCount(s), 3, "skipped is not done");
  const more = again(s); assert.equal(more.at, "b"); assert.equal(doneCount(more), 3);
  assert.equal(back(s).at, "d", "Back from the end is the last one");
});
test("a jump ahead comes round to the ones passed over", () => {
  const s = decide(go(four(), "c"), "approve"); assert.equal(s.at, "d");
  assert.equal(decide(s, "approve").at, "a"); assert.equal(go(s, "zz").at, "d");
});
test("one PR, none, and sixty", () => {
  assert.equal(decide(startReview(["a"]), "approve").at, null); assert.equal(startReview([]).at, null);
  let s = startReview(Array.from({ length: 60 }, (_, i) => `p${i}`)); const seen: string[] = [];
  while (s.at) { seen.push(s.at); s = decide(s, "approve"); }
  assert.equal(new Set(seen).size, 60);
});
test("the list changes under a session: what's on screen stays, new ones go last, gone ones say why", () => {
  const s = synced(go(four(), "b"), ["e", "b", "d"], k => ({ why: `gone ${k}` }));
  assert.equal(s.at, "b"); assert.deepEqual(s.order, ["a", "b", "c", "d", "e"]);
  assert.deepEqual(s.marks, { a: { kind: "gone", why: "gone a" }, c: { kind: "gone", why: "gone c" } });
  assert.equal(synced(s, ["e", "b", "d"], k => ({ why: `gone ${k}` })), s, "nothing new, nothing redrawn");
  assert.deepEqual(synced(s, ["e", "b", "d"], k => ({ why: `gone ${k}`, ...(k === "a" ? { why: "Merged", left: null } : {}) })).marks.a, { kind: "gone", why: "Merged", left: null }, "why it left is of now");
  assert.deepEqual(synced(s, ["a", "e", "b", "d"], k => ({ why: `gone ${k}` })).marks, { c: s.marks.c }, "missing from one read only: to do again");
  const sent = heard(decide(four(), "approve"), "a", { state: "sent", event: "approve" });
  assert.equal(synced(sent, ["b", "c", "d"], () => ({ why: "x" })).marks.a?.kind, "sent", "a reviewed one leaves the list and stays Approved");
});

test("what the worker says becomes the queue's mark: held and going, gone out, or back with its words and why", () => {
  const s = decide(four(), "request_changes", "Can it use whole cents?");
  for (const state of ["held", "sending"] as const) assert.equal(heard(s, "a", { state, event: "request_changes" }).marks.a?.kind, "sending");
  assert.deepEqual(heard(s, "a", { state: "sent", event: "request_changes" }).marks.a, { kind: "sent", verdict: "request_changes", words: "Can it use whole cents?" });
  const returned = heard(s, "a", { state: "returned", event: "request_changes", why: NEW_COMMITS });
  assert.deepEqual(returned.marks.a, { kind: "failed", verdict: "request_changes", words: "Can it use whole cents?", why: NEW_COMMITS });
  assert.equal(returned.at, "b", "the PR on screen stays");
  assert.equal(nextTodo(returned, "d"), "a", "it is to do again"); assert.equal(doneCount(returned), 0);
});
test("one the session doesn't know of (the app was closed): the PR's unsent words come with it", () => {
  const s: ReviewSession = four();
  assert.deepEqual(heard(s, "c", { state: "returned", event: "comment", why: "No." }, "Kept there").marks.c, { kind: "failed", verdict: "comment", words: "Kept there", why: "No." });
  assert.equal(heard(s, "c", undefined), s);
  assert.equal(heard(decide(s, "approve"), "a", undefined).marks.a, undefined, "taken back elsewhere: to do again");
});
test("one nobody answered about, and one being taken back, isn't to do and isn't done", () => {
  for (const kind of ["unknown", "undoing"] as const) {
    const s = settled(decide(four(), "comment", "One thing."), "a", { kind, verdict: "comment", words: "One thing.", id: "h1" });
    assert.equal(doneCount(s), 0); assert.equal(locked(s.marks.a), true); assert.equal(nextTodo(s, "d"), "b", "never opened for a second verdict");
    // Told only once no verdict of this session is on its way there (the screen asks with the Undo that names it first).
    assert.equal(heard(s, "a", undefined).marks.a, undefined, "the worker holds none: to do again, never locked for good");
  }
  const left = settled(four(), "a", { kind: "gone", why: "merged" });
  assert.equal(heard(left, "a", undefined), left, "one that left the list stays gone");
  for (const left of ["draft", "byYou", "approved", "notAsked"] as const) assert.equal(locked({ kind: "gone", why: "", left }), false, `${left}: open still, so it takes a review`);
  for (const left of [null, undefined]) assert.equal(locked({ kind: "gone", why: "", left }), true, "merged, closed, or nothing known");
  for (const kind of ["failed", "sent", "skipped"]) assert.equal(locked({ kind } as never), false, kind);
});
test("a verdict shows first what would go with it unseen", () => {
  assert.equal(showsFirst("approve", "", 0), false);
  assert.equal(showsFirst("approve", "Nice.", 0), true); assert.equal(showsFirst("approve", "", 2), true);
  assert.equal(showsFirst("approve", "", null), true, "not read yet what waits");
  assert.equal(showsFirst("comment", "", 0), true); assert.equal(showsFirst("request_changes", "", 0), true);
});
test("why a PR left says only what is known", () => {
  const me = ["kai-dev"], asked = { requested: "you" as const, author: { login: "rin-q", name: "Rin Quill" } };
  const why = (o: object) => leftWhy(pr({ number: 41, ...asked, ...o }), me);
  assert.equal(why({ state: "MERGED" }), "merged"); assert.equal(why({ state: "CLOSED" }), "closed"); assert.equal(why({ draft: true }), "draft");
  assert.equal(why({ yourReview: { state: "commented", at: NOW } }), "byYou", "reviewed on github.com");
  assert.equal(why({ decision: "approved" }), "approved"); assert.equal(why({ requested: null }), "notAsked", "removed as a reviewer");
  assert.equal(leftWhy(undefined, me), null); assert.equal(why({}), null);
  for (const k of ["merged", "closed", "draft", "byYou", "approved", "notAsked", "gone"]) assert.ok(!english(`prs.session.left.${k}` as never).startsWith("prs."), k);
});
test("marking a PR read never draws the session again; the list hears of it on leaving", async () => {
  // 2026-12-27: it did, a second after each PR opened, and the verdict given right then took 600 ms and more to show the next.
  const code = await src("client/prs.tsx");
  assert.match(code, /onSeen=\{seenInSession\}/); assert.match(code, /onExit=\{leaveSession\}/);
  const body = code.slice(code.indexOf("const seenInSession ="), code.indexOf("const leaveSession ="));
  assert.ok(/seenRpc\(/.test(body) && !/setView|markRead|markSeen/.test(body));
});
test("the PR drawn ahead loads no image until it is on screen", async () => {
  assert.match(await src("client/review-session.tsx"), /<OutOfSight\.Provider value=\{r\.key !== lit\}>/);
  assert.match(await src("client/pr-detail.tsx"), /enabled: enabled && !unseen && !!detail\.data/);
});
test("Undo brings the PR back as it was", () => {
  const back = undoing(decide(decide(four(), "approve"), "approve"), "a", { verdict: "approve", id: "h1" });
  assert.equal(back.at, "a"); assert.equal(locked(back.marks.a), true, "no verdict until the worker said it never goes");
  const s = undone(back, "a");
  assert.equal(s.at, "a"); assert.equal(s.marks.a, undefined); assert.equal(s.marks.b?.kind, "sending");
});
test("the worker is asked less and less often, never in a tight loop", () => {
  for (let i = 0; i < ASK_MS.length; i++) assert.ok(askIn(i + 1) >= askIn(i));
  assert.ok(askIn(0) >= 1_000); assert.equal(askIn(500), 60_000);
});
test("the page neither waits nor sends by itself: it holds through the worker, on the commit seen", async () => {
  const code = await src("client/review-session.tsx");
  assert.ok(/op: "hold"/.test(code) && /op: "undo"/.test(code)); assert.ok(!/op: "submit"/.test(code));
  assert.ok(/head, op: "hold"/.test(code));
});

test("the queue keeps a stack together, its base first", () => {
  const by = { login: "rin-q", name: "Rin Quill" }, asked = { author: by, requested: "you" as const, reviewers: [{ login: "kai-dev", state: "waiting" as const }] };
  const inbox = buildInbox({ now: NOW, logins: ["kai-dev"], prs: [
    pr({ number: 41, ...asked, headRef: "x-1", baseRef: "main", updatedAt: NOW - 9e6 }), pr({ number: 42, ...asked, headRef: "x-2", baseRef: "x-1", updatedAt: NOW - 1e6 }),
    pr({ number: 43, ...asked, headRef: "x-3", baseRef: "x-2", updatedAt: NOW - 5e6 }), pr({ number: 44, ...asked, headRef: "y", baseRef: "main", updatedAt: NOW - 2e6 }),
  ] });
  const review = inbox.sections.find(x => x.id === "review")!;
  const got = queueOrder(review.rows, "updated", inbox.stacks).map(r => r.pr.number);
  assert.deepEqual([...got].sort(), [41, 42, 43, 44]);
  const i = got.indexOf(41); assert.deepEqual(got.slice(i, i + 3), [41, 42, 43]);
});
test("a stack stands in one place, base first, whatever comes in during a session (a-stack-stands-once)", () => {
  const chain = (id: string, ...n: number[]) => { const prs = n.map((number, i) => pr({ number, headRef: `${id}-${i}`, baseRef: i ? `${id}-${i - 1}` : "main" })); return prs.map(p => [prKey(p), { id, prs }] as const); };
  const stacks = new Map([...chain("x", 51, 52, 53, 54, 55), ...chain("y", 61, 62)]), k = (n: number) => prKey(pr({ number: n })), n = (s: ReviewSession) => s.order.map(x => Number(x.split("#")[1]));
  const live = (...x: number[]) => x.map(k), open = go(startReview(live(71, 52, 54, 72)), k(54));
  const s = synced(open, live(51, 52, 53, 54, 55, 73, 71, 72), () => ({ why: "" }), stacks);
  assert.deepEqual(n(s), [71, 51, 52, 53, 54, 55, 72, 73], "each in its place in the stack; one of no stack goes last"); assert.equal(s.at, k(54), "the PR on screen stays");
  assert.deepEqual(n(synced(open, live(62, 61, 71, 52, 54, 72), () => ({ why: "" }), stacks)), [71, 52, 54, 72, 61, 62], "a whole new stack goes last, together");
  // Every subset of the stack there at the start, the rest coming one by one in any of three orders.
  for (let had = 1; had < 31; had++) for (const way of [[51, 52, 53, 54, 55], [55, 54, 53, 52, 51], [53, 55, 51, 54, 52]]) {
    const first = [71, ...[51, 52, 53, 54, 55].filter((_, i) => had >> i & 1), 72]; let now = startReview(live(...first)); const seen = [...first];
    for (const x of way.filter(x => !first.includes(x))) { seen.push(x); now = synced(now, live(...seen), () => ({ why: "" }), stacks); }
    assert.deepEqual(n(now), [71, 51, 52, 53, 54, 55, 72], `had ${first}, came ${way}`);
  }
});
test("another order during a session: what is decided stays first, and the rest of its stack stays with it", () => {
  const prs = [81, 82, 83].map((number, i) => pr({ number, headRef: `z-${i}`, baseRef: i ? `z-${i - 1}` : "main" })), stacks = new Map(prs.map(p => [prKey(p), { id: "z", prs }])), k = (n: number) => prKey(pr({ number: n }));
  assert.deepEqual(joined([k(81)], [k(91), k(82), k(83)], stacks), [81, 82, 83, 91].map(k));
});
test("no session for GitLab's merge requests until their files show here", async () => {
  assert.match(await src("client/prs.tsx"), /toReview = useMemo\(\(\) => .*filter\(r => forgeOf\(r\.pr\.repo\) === "github"\)/);
});
