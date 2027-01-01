// a-click-draws-in-its-frame (invariant 1143), F6: Home → Pull requests draws the list kept from the last visit in its
// first frame, while its read runs (client/prs-kept.ts through the last-known seam, invariants 213 and 873), and that
// copy never acts (invariant 489): a press on it is held (tests/prs-held-press.test.ts). Invented data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { act, type TestNode } from "./support/render";
import { until } from "./support/until";
import { decodeLastKnown, hostedKey, LAST_KNOWN_MAX_CHARS, LAST_KNOWN_PREFIX } from "../shared/last-known";
import type { PrInboxView } from "../shared/pr-inbox";
import { NOW, pr as inboxPr } from "./support/inbox-pr";

const { KEY, baseView, keptRecord, node, pageText, rpcCalls, slowPage, textOf, withReviewers, withStorage } = await import("./support/slow-prs-page");
const seam = await import("../client/last-known");

test("a-click-draws-in-its-frame: the page's first frame draws the list kept from the last visit, before its read answers", async t => {
  await withReviewers(t);
  const store = withStorage(t);
  const base = await baseView(t);
  const fiveMinutesAgo = Date.now() - 5 * 60_000;
  store.setItem(LAST_KNOWN_PREFIX + "prs", keptRecord({ ...base, at: fiveMinutesAgo }));
  const { r } = await slowPage(t, { ...base, at: Date.now() });
  // The read is still out: what the page shows is the kept copy.
  assert.ok(rpcCalls.some(c => c.name === "follow.pr-inbox"), "the page's read went out");
  assert.match(pageText(r), /Trim the sync queue 7312/, `the kept row in the first frame: ${pageText(r).slice(0, 300)}`);
  assert.match(pageText(r), /Updated 5m ago/, "the header says how old the kept copy is");
});

for (const phone of [false, true]) test(`a-click-draws-in-its-frame: a PR opened from the kept copy is marked read once the server's read lands (${phone ? "its phone page" : "a row press"})`, async t => {
  await withReviewers(t);
  const store = withStorage(t);
  const base = { ...await baseView(t), seen: {} };
  store.setItem(LAST_KNOWN_PREFIX + "prs", keptRecord({ ...base, at: Date.now() - 60_000 }));
  const { r, client, release } = await slowPage(t, { ...base, at: Date.now() }, phone ? { compact: true, params: { item: KEY } } : {});
  if (!phone) {
    const [row] = r.root.findAll(n => typeof n.type !== "string" && n.props.accessibilityRole === "button" && n.props["aria-selected"] !== undefined && /7312/.test(String(n.props.accessibilityLabel)));
    assert.ok(row, "the kept row opens");
    await act(async () => { row!.props.onPress({}); });
  }
  const seen = () => rpcCalls.filter(c => c.name === "follow.pr-seen");
  assert.equal(seen().length, 0, "the kept copy sends nothing");
  await act(async () => { release(); await until(() => !client.isFetching({ queryKey: ["follow-up", "prs"] }) && !client.isFetching(), "the page's read"); });
  await act(async () => { await until(() => seen().length > 0, "the read mark"); });
  assert.deepEqual(seen().map(c => c.input), [{ key: KEY, updatedAt: base.prs[0]!.updatedAt }]);
});

test("a-click-draws-in-its-frame: a copy kept for another set of hosts is never drawn", async t => {
  await withReviewers(t);
  const store = withStorage(t);
  const base = await baseView(t);
  store.setItem(LAST_KNOWN_PREFIX + "prs", keptRecord(base, "host-a|host-b"));
  const { r } = await slowPage(t, base);
  assert.doesNotMatch(pageText(r), /Trim the sync queue 7312/, "one host's page never draws the merged list of two");
});

test("a-click-draws-in-its-frame: the page's read is kept small, without the actions' state, and recalled as drawn", async t => {
  withStorage(t);
  const kept = await import("../client/prs-kept");
  const base = await baseView(t, Array.from({ length: 60 }, (_, i) => node(7000 + i)));
  const view: PrInboxView = { ...base, boot: "w9", reading: true, readingKeys: [KEY], error: "rate limited", waitUntil: Date.now() + 60_000,
    outcomes: { [KEY]: { action: "merge", state: "running", result: "", at: NOW, batch: "b7" } } };
  const small = kept.keptPrsView(view);
  assert.deepEqual(small.outcomes, {}, "no outcome: a kept copy never runs or settles a batch");
  assert.equal(small.boot, undefined); assert.equal(small.reading, undefined); assert.equal(small.readingKeys, undefined);
  assert.equal(small.error, null, "a past read's error never stands in for the copy's age");
  assert.equal(small.waitUntil, null);
  assert.deepEqual(small.prs, view.prs, "every row as drawn");
  kept.notePrsRead(null, view);
  seam.keepLastKnown();
  const text = (globalThis as { localStorage: Storage }).localStorage.getItem(LAST_KNOWN_PREFIX + "prs");
  assert.ok(text, "kept on the client's stop");
  // A row is what it draws (~700 chars): a developer with hundreds of open PRs still fits the seam's 400K cap; past it the
  // seam keeps nothing (the page reads as before), never a part of the list.
  assert.ok(text.length < view.prs.length * 1_000, `small: ${text.length} chars for ${view.prs.length} PRs`);
  assert.ok(text.length < LAST_KNOWN_MAX_CHARS);
  kept.resetKeptPrs();
  const back = kept.keptPrs(null);
  assert.ok(back && kept.isKeptPrs(back), "recalled, and marked as the kept copy");
  assert.equal(back!.prs.length, 60);
  assert.equal(kept.keptPrs("host-a|host-b"), null, "another set of hosts: none");
  assert.equal(kept.isKeptPrs(view), false, "the server's read is never the kept copy");
});

test("a-click-draws-in-its-frame: only a list that was read is kept, and a failed or unfinished read leaves the last good copy", async t => {
  const store = withStorage(t);
  const kept = await import("../client/prs-kept");
  const base = await baseView(t);
  const starting: PrInboxView = { ...base, at: null, reading: true, prs: [] };
  const failed: PrInboxView = { ...base, error: "GitHub didn't answer", prs: [] };
  const paused: PrInboxView = { ...base, waitUntil: Date.now() + 60_000, prs: [] };
  const bad = { starting, failed, paused };
  for (const [name, view] of Object.entries(bad)) {
    kept.notePrsRead(null, view);
    seam.keepLastKnown();
    assert.equal(store.getItem(LAST_KNOWN_PREFIX + "prs"), null, `${name}: nothing kept, so no later visit claims an empty list`);
    assert.equal(kept.keptPrs(null), null, `${name}: nothing drawn`);
  }
  // A good copy from the last session survives them, and so does one read in this session.
  store.setItem(LAST_KNOWN_PREFIX + "prs", keptRecord(base));
  for (const session of ["the last", "this"]) {
    kept.resetKeptPrs();
    if (session === "this") kept.notePrsRead(null, base);
    for (const [name, view] of Object.entries(bad)) {
      kept.notePrsRead(null, view);
      seam.keepLastKnown();
      assert.equal(kept.keptPrs(null)?.prs.length, base.prs.length, `${name}: ${session} session's good copy is still drawn`);
      assert.match(store.getItem(LAST_KNOWN_PREFIX + "prs") ?? "", /Trim the sync queue 7312/, `${name}: and still kept`);
    }
  }
  // An empty list that was really read is a true one.
  kept.notePrsRead(null, { ...base, prs: [] });
  assert.equal(kept.keptPrs(null)?.prs.length, 0);
});

test("a-click-draws-in-its-frame: a worker still on its first read never replaces the kept list, and the read mark waits for the read that finished", async t => {
  await withReviewers(t);
  const store = withStorage(t);
  const base = { ...await baseView(t), seen: {} };
  store.setItem(LAST_KNOWN_PREFIX + "prs", keptRecord({ ...base, at: Date.now() - 60_000 }));
  const { r, client, release } = await slowPage(t, { ...base, at: null, reading: true, prs: [] });
  const [row] = r.root.findAll(n => typeof n.type !== "string" && n.props.accessibilityRole === "button" && n.props["aria-selected"] !== undefined && /7312/.test(String(n.props.accessibilityLabel)));
  await act(async () => { row!.props.onPress({}); });
  await act(async () => { release(); await until(() => !client.isFetching(), "the unfinished reply"); });
  const seen = () => rpcCalls.filter(c => c.name === "follow.pr-seen");
  assert.match(pageText(r), /Trim the sync queue 7312/, "the kept rows stay, not the loading shapes");
  assert.equal(seen().length, 0, "nothing is marked from an unfinished reply");
  // The read finishes, without that PR in it: the version that was opened is still the one marked.
  await act(async () => { client.setQueryData(["follow-up", "prs"], { ...base, at: Date.now(), prs: [] }); });
  assert.deepEqual(seen().map(c => c.input), [{ key: KEY, updatedAt: base.prs[0]!.updatedAt }]);
});

test("a-click-draws-in-its-frame: a session that never opened the page leaves the kept list alone", async t => {
  const store = withStorage(t);
  const base = await baseView(t);
  store.setItem(LAST_KNOWN_PREFIX + "prs", keptRecord(base));
  await import("../client/prs-kept");
  seam.keepLastKnown();
  assert.ok(store.getItem(LAST_KNOWN_PREFIX + "prs"), "still there for the next visit");
});

test("a-click-draws-in-its-frame: with several hosts the list is kept under this copy's own host", async t => {
  const store = withStorage(t);
  const g = globalThis as { __followUpClients?: { count: number } };
  const before = g.__followUpClients?.count ?? 0;
  g.__followUpClients = { count: 2 }; t.after(() => { g.__followUpClients = { count: before }; });
  seam.noteFleetHost("host-a");
  const kept = await import("../client/prs-kept");
  const base = await baseView(t);
  kept.notePrsRead("host-a|host-b", base);
  seam.keepLastKnown();
  assert.equal(store.getItem(LAST_KNOWN_PREFIX + "prs"), null, "never as one host's record");
  const hosted = store.getItem(hostedKey("host-a", "own:prs"));
  assert.ok(hosted, "under host-a's own key");
  const decoded = decodeLastKnown(hosted, (await import("zod")).z.object({ hosts: (await import("zod")).z.string().nullable() }).passthrough(), Date.now(), undefined, "host-a");
  assert.equal(decoded?.hosts, "host-a|host-b", "with the hosts it merged");
});

for (const phone of [false, true]) test(`a merge an agent stopped says why on the row, in up to three lines with its link (${phone ? "a phone" : "a wide page"})`, async t => {
  await withReviewers(t); withStorage(t);
  const URL = "https://ci.example.com/runs/import", why = `By an agent: the \`import\` tests fail, see ${URL}\n\n- the base branch moved\n- and it needs a new run`, base = { ...await baseView(t), at: Date.now() };
  const { r, client, release } = await slowPage(t, { ...base, outcomes: { [KEY]: { action: "auto_merge_off", state: "submitted", result: why, why, at: Date.now() } } }, phone ? { compact: true } : {});
  await act(async () => { release(); await until(() => !client.isFetching(), "the page's read"); });
  // The renderer measures nothing, so the wide list is told its width.
  const lists = r.root.findAll((n: TestNode) => typeof n.type !== "string" && (n.type as { name?: string }).name === "ListColumn").flatMap(l => l.findAll((n: TestNode) => typeof n.props.onLayout === "function"));
  if (!phone) await act(async () => { lists[0]!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 2560, height: 1440 } } }); });
  const drawn = (name: string) => r.root.findAll((n: TestNode) => typeof n.type !== "string" && (n.type as { name?: string }).name === name);
  assert.deepEqual([drawn("WideRow").length > 0, drawn("NarrowRow").length > 0], [!phone, phone], "the row of this width");
  assert.match(pageText(r), /Auto-merge off/);
  const line = r.root.findAll((n: TestNode) => n.type === "Text" && n.props.numberOfLines !== undefined && textOf(n).includes("the import tests fail"));
  assert.equal(line.length, 1, pageText(r).slice(0, 600)); assert.equal(line[0]!.props.numberOfLines, 3, "whole on a phone, and never longer than that");
  assert.equal(line[0]!.findAll((n: TestNode) => n.type === "Text" && n.props.href === URL || typeof n.type === "string" && n.props.accessibilityRole === "link" && textOf(n).includes(URL)).length, 1, "its link opens");
});

for (const width of [420, 2560]) test(`a row of Needs your review says the whole wait on hover, ${width < 1000 ? "narrow" : "wide"} too`, async t => {
  await withReviewers(t); withStorage(t); const { hoverTextOf } = await import("../client/hover-title"), H = 3600_000, now = Date.now();
  const waits = inboxPr({ number: 61, author: { login: "dana-l", name: "Dana Lee" }, decision: "required", requested: "you", reviewers: [{ login: "kai-dev", state: "waiting" }], updatedAt: now - 5 * H, pushedAt: now - 4 * H - 60_000, waitsSince: now - 72 * H - 60_000 });
  const { r, client, release } = await slowPage(t, { ...await baseView(t), at: now, logins: ["kai-dev"], prs: [waits] });
  await act(async () => { release(); await until(() => !client.isFetching(), "the page's read"); });
  const lists = r.root.findAll((n: TestNode) => typeof n.type !== "string" && (n.type as { name?: string }).name === "ListColumn").flatMap(l => l.findAll((n: TestNode) => typeof n.props.onLayout === "function"));
  await act(async () => { lists[0]!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height: 1440 } } }); });
  assert.equal(r.root.findAll((n: TestNode) => (n.type as { name?: string }).name === (width < 1000 ? "NarrowRow" : "WideRow")).length, 1);
  const said = r.root.findAll((n: TestNode) => n.props.ref && textOf(n) === "waiting 3d").map(n => hoverTextOf(n.props.ref)).filter(Boolean);
  assert.deepEqual([...new Set(said)], ["Waiting for you 3 days · last commit 4 hours ago"]);
});
