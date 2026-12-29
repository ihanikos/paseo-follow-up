// The review session on screen over a worker the test answers for (tests/review-session-screen.test.ts, tests/review-session-words.test.ts). Invented data only.
import { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { act, create, createElement, theme, type Rendered, type TestNode } from "./render";
import { testQueryClient } from "./query-client";
import { NOW, pr } from "./inbox-pr";
import { until } from "./until";
import { QueryClientProvider } from "@tanstack/react-query";
import { buildInbox, type InboxPr } from "../../shared/pr-inbox";
import type { HeldView, ReviewView } from "../../shared/pr-review";
import { prInboxRpc, prReviewActRpc, prReviewRpc } from "../../shared/contracts";

export const host = await import("./native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: any) => unknown } };
export const native = await import("./native/react-native.mjs" as string) as { Platform: { OS: string } };
const { ReviewSessionScreen } = await import("../../client/review-session");
const { createPrsFleet, PrsFleetRouter } = await import("../../client/prs-fleet");
const { forgetKept, readKept, writeKept } = await import("../../client/kept");
/** What the page keeps of the words. */
export const allMine = () => JSON.stringify(readKept("review-session-words", {}));
export const toasts = await import("../../client/toast-store");

export const A = "example/app#41", B = "example/app#42";
export type Act = { key: string; op: string; event?: HeldView["event"]; summary?: string; seen?: string[]; head?: string; hold?: string; listed?: string[] };
export const view = (key: string, o: Partial<ReviewView> = {}): ReviewView => ({ key, summary: "", head: "", comments: [], onGithub: 0, undoById: true, ...o });
export const held = (o: Partial<HeldView> = {}): HeldView => ({ id: "h1", state: "held", event: "approve", head: "sha41", at: NOW, left: 8000, ...o });
export const comment = { id: "c1", body: "Is this still true?", found: true, at: NOW, quote: { exact: "a line", before: "", after: "" } } as unknown as ReviewView["comments"][number];
/** A promise the test ends itself. */
export const later = <T,>() => { let ok!: (v: T) => void, no!: (e: Error) => void; const p = new Promise<T>((a, b) => { ok = a; no = b; }); return { p, ok, no }; };

export async function open(t: TestContext, o: { /** A computer's width; absent: a phone's. */ wideApp?: boolean; /** The PR under the bar, once the page has this width; absent: nothing. */ wide?: number; pane?: Parameters<typeof ReviewSessionScreen>[0]["pane"]; /** The same app, the session opened again. */ again?: boolean; /** The app started again: its own copy of the screen, and nothing in memory. */ load?: typeof ReviewSessionScreen; /** A second view beside this one, in the same app. */ beside?: { client: ReturnType<typeof testQueryClient>; clock: { now: number } }; prs?: InboxPr[]; act?: (a: Act) => unknown; ask?: (key: string, of?: { id: string; body: string }) => unknown; detail?: () => unknown;
  /** Over several computers: the page's router, as it is now. */ route?: () => { fleet: ReturnType<typeof createPrsFleet>; alone: string | undefined } } = {}) {
  if (!o.again && !o.beside) { if (!o.load) forgetKept(); t.mock.timers.enable({ apis: ["setTimeout"] }); }
  const clock = o.beside?.clock ?? { now: o.again ? 900_000 : 10_000 }; if (o.again) t.mock.restoreAll(); if (!o.beside) t.mock.method(performance, "now", () => clock.now);
  const writes: Act[] = [], asked: string[] = [], seen: string[] = [], details: string[] = [], opened: string[] = [], links: string[] = [], seenAt: [string, number][] = []; let reads = 0, exits = 0;
  const since: [string, string][] = [], worker: { act: (a: Act) => unknown; ask: (key: string, of?: { id: string; body: string }) => unknown; /** How many files a push changed; none: a computer that can't say. */ since?: () => unknown } = { act: o.act ?? (a => ({ review: view(a.key, a.op === "hold" ? { held: held({ id: a.hold, event: a.event }) } : {}) })), ask: o.ask ?? (key => view(key)) };
  host.rpc.reply = (name, input) => {
    if (name === "follow.pr-review-act") { writes.push(input); return worker.act(input); }
    if (name === "follow.pr-detail") { details.push(input.key); o.detail?.(); return { files: [], images: {}, links: {} }; }
    if (name === "follow.pr-review") { asked.push(input.key); return worker.ask(input.key, input.of); }
    if (name === "follow.pr-changed-since" && worker.since) { since.push([input.was, input.now]); return Promise.resolve(worker.since()).then(files => ({ files })); }
    throw new Error("not in this test");
  };
  const asks = { requested: "you" as const, reviewers: [{ login: "kai-dev", state: "waiting" as const }], author: { login: "rin-q", name: "Rin Quill" } };
  const client = o.beside?.client ?? testQueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["follow-up", "prs"], {});
  const invalidate = client.invalidateQueries.bind(client);
  client.invalidateQueries = ((f: any, x: any) => { if (f?.queryKey?.[1] === "prs" || String(f?.queryKey?.[1]).startsWith("pr-inbox")) reads++; return invalidate(f, x); }) as never;
  const tree = (prs: InboxPr[]) => {
    const inbox = buildInbox({ now: NOW, logins: ["kai-dev"], prs });
    const rows = inbox.sections.find(s => s.id === "review")!.rows;
    return createElement(QueryClientProvider, { client }, createElement(PrsFleetRouter as never, o.route?.() ?? { fleet: null }, createElement(o.load ?? ReviewSessionScreen, { theme, compact: !o.wideApp, now: NOW, rows, stacks: inbox.stacks, all: inbox.rows, prs, logins: ["kai-dev"], onSeen: (k: string, at: number) => { seen.push(k); seenAt.push([k, at]); }, sort: "updated", onSort() {}, openLink(url: string) { links.push(url); }, onOpen(k: string) { opened.push(k); }, onExit() { exits++; }, pane: o.pane ?? (() => null) })));
  };
  const prs = o.prs ?? [pr({ number: 41, ...asks, updatedAt: NOW - 1e6 }), pr({ number: 42, ...asks, updatedAt: NOW - 2e6 })];
  /** `first`, drawn; then everything it set going, until it rests. */
  const settle = async (first?: () => void) => {
    await act(async () => { first?.(); });
    await act(async () => { for (let i = 0; i < 12; i++) { t.mock.timers.tick(1); await new Promise(r => setImmediate(r)); } });
    await act(async () => { t.mock.timers.tick(1); });
  };
  let r!: Rendered;
  await settle(() => { r = create(tree(prs), { createNodeMock: () => ({ contains: () => true, checkVisibility: () => true, getClientRects: () => ({ length: 1 }), querySelector: () => null }) }); });
  if (o.wide) await settle(() => { for (const n of r.root.findAll(n => n.type === "View" && !!n.props.onLayout)) n.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: o.wide, height: 700 } } }); });
  let left = false; const leave = async () => { if (!left) { left = true; await act(() => r.unmount()); } };
  t.after(leave);
  const texts = () => { const out: string[] = []; const walk = (n: TestNode | string) => { if (typeof n === "string") out.push(n); else n.children.forEach(walk); }; walk(r.root); return out.join(" | "); };
  const buttons = (label: string) => r.root.findAll(n => n.type === "Pressable" && n.props.accessibilityLabel === label);
  return {
    client, clock, worker, since, writes, asked, seen, seenAt, details, opened, links, settle, leave, texts, get reads() { return reads; }, /** How often the session was left by its own way out. */ get exits() { return exits; },
    /** Time passes: the page's clock and its timers. */
    pass: async (ms: number) => { clock.now += ms; await settle(() => t.mock.timers.tick(ms)); },
    /** `after`: how long since the last thing (a finger is 600 ms). */
    press: async (label: string, at: "first" | "last" = "last", after = 600) => { clock.now += after; const b = buttons(label).at(at === "last" ? -1 : 0); assert.ok(b, `a button "${label}" in: ${texts()}`); await settle(() => { if (!b.props.disabled) b.props.onPress({ stopPropagation() {} }); }); },
    link: async (words: string) => { const l = r.root.findAll(n => n.type === "Text" && n.props.accessibilityRole === "link" && n.children.includes(words))[0]; assert.ok(l, `a link "${words}" in: ${texts()}`); await settle(() => l.props.onPress()); },
    /** What the buttons are called: a long press on a phone shows it. */ labels: () => r.root.findAll(n => typeof n.props.accessibilityLabel === "string").map(n => n.props.accessibilityLabel as string),
    /** Not there to press. */ off: (label: string) => !buttons(label).some(b => !b.props.disabled),
    field: () => r.root.findAll(n => n.type === "TextInput")[0]?.props.value as string | undefined,
    type: async (v: string) => { const f = r.root.findAll(n => n.type === "TextInput")[0]; assert.ok(f, `a field in: ${texts()}`); await settle(() => f.props.onChangeText(v)); },
    /** The open field's own way in: what was dictated lands a moment later. */ typing: () => r.root.findAll(n => n.type === "TextInput")[0]!.props.onChangeText as (v: string) => void,
    /** The page's copy of a PR's review, as its next read brings it. */
    fresh: async (key: string, v: ReviewView) => { await settle(() => client.setQueryData(["follow-up", "pr-review", key], v)); },
    toasts: () => toasts.toastsNow().map(x => x.message),
    update: async (next: InboxPr[]) => { await settle(() => r.update(tree(next))); },
    prs,
  };
}
export const holds = (w: Act[]) => w.filter(x => x.op === "hold");
/** Random orders tried; others by hand: FROM and SEEDS. */
export const FROM = Number(process.env.FROM ?? 0), SEEDS = Number(process.env.SEEDS ?? 30);
export const lost = () => { throw new Error("The connection was lost."); };

/**
 * The worker as it is (server/held-reviews.ts, tests/held-reviews.test.ts): one hold a PR, a new one replaces it; an Undo
 * that names its hold takes back that one only, also before it arrives. `held`, `sum`, `log`: what it has and was told.
 */
export function real() {
  const has: Record<string, HeldView> = {}, sum: Record<string, string> = {}, log: string[] = [], taken = new Set<string>(), went = new Set<string>();
  const v = (key: string) => view(key, { summary: sum[key] ?? "", ...(has[key] ? { held: has[key] } : {}) });
  const act = (a: Act) => {
    const w = has[a.key]; log.push([a.op, a.event, a.head, a.summary].filter(x => x !== undefined).join(" "));
    const there = sum[a.key]?.trim() ?? "", unseen = !!a.seen && !a.summary!.includes(there) && !a.seen.some(x => x.trim() === there);
    if (unseen && a.op === "summary") return { review: v(a.key), unseen };
    if (unseen && a.op === "hold" && !taken.has(a.hold!)) throw new Error("Something was written in this review since you looked. Read it, then send.");
    if (a.op === "hold" && !taken.has(a.hold!)) { if (w?.state === "sending") throw new Error("on its way"); sum[a.key] = a.summary ?? ""; has[a.key] = held({ id: a.hold, event: a.event, head: a.head }); }
    if (a.op === "summary") { if (w?.state === "held" || w?.state === "sending") throw new Error("about to go"); sum[a.key] = a.summary ?? ""; }
    if (a.op !== "undo") return { review: v(a.key) };
    const undone = w?.id === a.hold ? w!.state === "held" : !went.has(a.hold!);
    if (undone) { taken.add(a.hold!); if (w?.id === a.hold) delete has[a.key]; }
    return { review: v(a.key), undone };
  };
  return { has, sum, log, v, act, send: (key: string) => { const w = has[key]; if (w?.state !== "held") return; has[key] = { ...w, state: "sent", left: 0 }; went.add(w.id); sum[key] = ""; } };
}
export type Real = ReturnType<typeof real>;
export async function openReal(t: TestContext, o: { onAct?: (m: Real, a: Act) => unknown } = {}) {
  const m = real(); const s = await open(t, { ask: k => m.v(k), act: a => o.onAct ? o.onAct(m, a) : m.act(a) }); return { m, s };
}
export const comments = (s: { press(l: string): Promise<void>; type(v: string): Promise<void> }, words: string, verdict = "Comment") => s.press(verdict).then(() => s.type(words)).then(() => s.press(verdict));
