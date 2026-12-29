/**
 * Where `no-word-is-lost` plays (tests/no-word-is-lost.test.ts): the page and the worker as they ship, with stand-ins only
 * for GitHub (review-hub.ts), the clock and the browser's storage. The client is bundled once and run anew for every
 * window, so each has its own memory, as two tabs, two computers and an app opened again have. What the developer does is a
 * list of steps, each a name and small numbers, so a run is told by its list: played again, or with steps left out.
 * Invented data only (acme/app #4417).
 */
import { createRequire } from "node:module";
import { join } from "node:path";
import { build } from "esbuild";
import { act, create, createElement as ce, theme, type Rendered, type TestNode } from "./render";
import { checkedApi } from "./checked-graphql";
import { NOW, pr as listed } from "./inbox-pr";
import { BODY, KEY, hub } from "./review-hub";
import { lineNow } from "../../server/line-moves";
import { PrReviews } from "../../server/pr-review";
import { ALREADY, type CodeLine } from "../../shared/pr-review";
import { DEVELOPER } from "../../shared/actor";
import { buildInbox } from "../../shared/pr-inbox";
import type { Disk } from "../../client/kept";

const heard = new WeakMap<object, { dead: unknown; f: (e: { key: string }) => void }>();
export type Step = [op: string, ...args: (string | number)[]];
type Ask = (repo: string, query: string, vars: Record<string, string>) => Promise<unknown>;
type Dir = { dir: string; track: <T extends { flush(): Promise<void> }>(s: T) => T };
type Side = "old" | "new";
/** Where words belong: on a line of code, in a thread, or the review's own. */
export type Place = { code: string; side: Side } | { thread: string } | "summary" | "other PR";
/** One word typed. `free`: the developer deleted it. `twice`: why it may go out twice: a named limit, set where it is let pass. */
type Word = { place: Place; /** The load of the page it was typed in. */ by: { yes: boolean }; on: Computer; free?: string; twice?: string; /** Where and in which text it was added once more, on a page that showed it as waiting or sent. */ again?: { place: Place; body: string }; /** Another window of that computer was open beside the one it was typed in. */ shared?: boolean; safe?: boolean; excused?: string; moved?: Place };

// ---------- the page, run anew for each window ----------

const PAGE = `
  export { ReviewSessionScreen } from "./client/review-session"; export { Files } from "./client/pr-detail"; export { FilesRoomContext } from "./client/pr-files-all"; export { ReviewButton, Unsent, useReview } from "./client/pr-review";
  export { PrsFleetRouter } from "./client/prs-fleet"; export { toastsNow, dismissToast } from "./client/toast-store"; export { textNow } from "./client/i18n"; export { QueryClient, QueryClientProvider } from "@tanstack/react-query";`;
/** The files drawn as a plain list: which rows are near the screen is no part of this. The threads, boxes and words in them are the page's own. */
const PLAIN_FILES = `export * from "./pr-files-all.tsx?real"; import { patchAllKey } from "./pr-files-all.tsx?real"; import { useQuery } from "@tanstack/react-query"; import { createElement } from "react"; import { View } from "react-native"; import { usePrRpc } from "./prs-fleet"; import { prPatchRpc } from "../shared/contracts";
  export function FilesAll({ s, files, threads = [], thread, writing }) { const read = usePrRpc(prPatchRpc), path = files[0].path; useQuery({ queryKey: patchAllKey(s, path), queryFn: () => read({ key: s.key, path }), staleTime: 3600000 });
    return createElement(View, { testID: "lines", writing }, ...threads.map(t => createElement(View, { key: t.id }, thread(t, "line")))); }`;
let bundle: Promise<string> | null = null;
const OWN = ["react-native", "@getpaseo/plugin/client/ui", "@getpaseo/plugin/client", "@getpaseo/plugin"];
const code = (root: string) => bundle ??= build({ stdin: { contents: PAGE, resolveDir: root, loader: "ts" }, bundle: true, write: false, format: "cjs", platform: "node", jsx: "automatic", logLevel: "silent", external: ["react", "react/*", ...OWN], define: { globalThis: "__page" },
  plugins: [{ name: "plain-files", setup(b) {
    b.onResolve({ filter: /pr-files-all(\.tsx\?real)?$/ }, a => ({ path: join(root, "client/pr-files-all.tsx"), ...(a.path.endsWith("?real") ? {} : { namespace: "plain" }) }));
    b.onLoad({ filter: /./, namespace: "plain" }, () => ({ contents: PLAIN_FILES, loader: "js", resolveDir: join(root, "client") }));
  } }] }).then(o => o.outputFiles[0]!.text);
/** The drawn view itself, the same object for as long as it is on the screen. */
const host = (n: TestNode) => (n as unknown as { _fiber: { stateNode: object } })._fiber.stateNode;
const natives: Record<string, unknown> = {};
for (const n of OWN) natives[n] = await import(n);

type App = Record<string, any>;
/** `room`: how much its storage takes in all; what is removed makes room again. */
type Computer = { files: Map<string, string>; full: boolean; room: number };
const size = (c: Computer) => [...c.files].reduce((n, [k, v]) => n + k.length + v.length, 0);
/** `hears`: the commit its list last read. `app`: this load of the page; null: closed. */
type Win = { n: number; on: Computer; app: App | null; view: "session" | "page"; r: Rendered | null; dead: { yes: boolean }; hears: number; client: any; armed: string[]; away: boolean; told: boolean; /** What Paseo's own toasts said since the last press. */ host: string[]; /** Comments on lines that were on GitHub when it last read the PR: threads on the real page. */ sees: string; setOpen?: unknown; /** The view of the field typed in last. */ focus?: object | undefined; /** Words typed anywhere before it was loaded. */ since?: number };

// ---------- the PR's one file, commit by commit ----------

const VERDICT = /^(Comment|Approve|Request changes|Submit|Send( all)?)$/;
type Line = [" " | "+" | "-", string];
const FIRST: Line[] = [[" ", "export function cap(card) {"], ["-", "  const most = 10;"], ["-", "  log(card);"], ["+", "  const most = 40;"], ["+", "  charge(card);"], ["+", "  retry(card);"], [" ", "  done(card);"], ["+", "  audit(card);"], [" ", "}"]];
const OTHER = "acme/app#4418", PATH = "src/limiter.ts", sha = (n: number) => `c0ffee${(n + 1).toString(16)}`, headOf = (s: string) => parseInt(s.slice(6), 16) - 1;
const side = (f: readonly Line[], s: Side) => f.filter(l => l[0] !== (s === "old" ? "+" : "-")).map(l => l[1]);
const patchOf = (f: readonly Line[]) => `@@ -1,${side(f, "old").length} +1,${side(f, "new").length} @@\n${f.map(l => l.join("")).join("\n")}`;

export class World {
  now = Date.parse("2027-01-05T09:00:00Z");
  readonly words = new Map<string, Word>(); readonly log: string[] = [];
  readonly heads: Line[][] = [FIRST];
  readonly hub = hub(); private worker!: PrReviews; private gen = { yes: false };
  private timers = new Map<number, { at: number; run: () => void; of: { yes: boolean } }>(); private ids = 0; private busy = 0; private late: (() => void)[] = []; private seq = 0;
  /** What the pages put on disk since the last step, and which last: windows that answer each other without end are a fault, not a long run. */
  private wrote = 0; private last: string[] = [];
  private wrotes(w: Win, k: string) { this.wrote++; this.last = [...this.last, `window ${w.n}: ${k}`].slice(-4); }
  /** Comments that were deleted with changed words put away under them. */
  private readonly dropped: { body: string[]; over: string[] }[] = [];
  readonly computers: Computer[] = [0, 1].map(() => ({ files: new Map(), full: false, room: 0 }));
  readonly wins: Win[]; /** What goes wrong at GitHub, one after the other: `skip` calls that change something there go well before each. */ private hubFaults: { how: string; skip: number }[] = [];
  constructor(private d: Dir, private source: string) {
    this.wins = [0, 1, 2].map(n => ({ n, on: this.computers[n === 2 ? 1 : 0]!, app: null, view: "session", r: null, dead: { yes: true }, hears: 0, client: null, armed: [], away: false, told: false, host: [], sees: "" }));
    this.hub.g.head = sha(0); this.onto(0); this.start();
  }
  /** What the PR goes into, and how often that was changed or rewritten: what a deleted line is counted on. */
  private rebased = 0; private get base() { return `main ${this.rebased}`; }
  private onto(n: number) { this.rebased = n; Object.assign(this.hub.g, { base: { name: "main", changes: n } }); }
  static async start(d: Dir, root = process.cwd()) { return new World(d, await code(root)); }

  // ---------- the clock ----------
  private set(of: { yes: boolean }, run: () => void, ms = 0) { const id = ++this.ids; this.timers.set(id, { at: this.now + Math.max(0, Number(ms) || 0), run, of }); return id; }
  private due(until: number) { let hit: [number, { at: number; run: () => void; of: { yes: boolean } }] | null = null; for (const e of this.timers) { if (e[1].of.yes) { this.timers.delete(e[0]); continue; } if (e[1].at <= until && (!hit || e[1].at < hit[1].at)) hit = e; } return hit; }
  /** Until nothing runs any more: no answer on its way but those held back, no timer that is due. */
  private async rest() {
    const began = process.uptime();
    await act(async () => { for (let calm = 0, n = 0; calm < 3; n++) {
      if (this.wrote > 300) throw new Error(`the pages never come to rest: ${this.last.join(", ")}`);
      // Rounds alone prove no loop: a slow disk under the worker takes many of them.
      if (n > 20_000 && process.uptime() - began > 60) throw new Error(`nothing came to rest for a minute, after ${this.wrote} writes`);
      const t = this.due(this.now); if (t) { this.timers.delete(t[0]); t[1].run(); calm = 0; }
      await new Promise(r => setImmediate(r)); calm = this.busy || t ? 0 : calm + 1; if (calm === 2) { await (this.worker.held as unknown as { tail: Promise<void> }).tail; await this.worker.flush(); }
    } });
    // What was just measured may draw more.
    let more = false; for (const w of this.wins) if (w.r && await this.measure(w)) more = true;
    if (more) await this.rest();
  }
  private readonly loops = new Map<number, number>(); /** How long the wait is that is being passed. */ private span = 0;
  async pass(ms: number) { this.span = ms; const end = this.now + ms; for (let t; (t = this.due(end));) { this.now = Math.max(this.now, t[1].at); await this.rest(); } this.now = end; await this.rest(); this.span = 0; }

  // ---------- the worker ----------
  private start() {
    const gen = this.gen = { yes: false }, { graphql } = this.hub.api as { graphql: Ask };
    this.hub.g.on = () => { const next = this.hubFaults[0]; if (!next || next.skip-- > 0) return undefined as never; this.hubFaults.shift(); const how = next.how; if (how === "late") this.set({ yes: false }, () => { void this.hub.g.land(); }, 5000); return how as never; };
    this.worker = this.d.track(new PrReviews({ dir: this.d.dir, now: () => this.now, timers: { set: (f, ms) => this.set(gen, f, ms), clear: id => { this.timers.delete(id as number); } }, kept: () => ({ body: BODY, pending: null, base: this.base }),
      ...checkedApi({ graphql: async (r: string, q: string, v: Record<string, string>) => { if (gen.yes) return new Promise<never>(() => undefined); this.busy++; try { return await graphql(r, q, v) as never; } finally { this.busy--; } } }) }));
    void this.worker.held.start();
  }
  /** What waits there now. */
  view() { return this.worker.view(KEY); }
  /** Each step's log line says what is on that window's screen after it. */ tell = false;
  /** What waits for the review of another pull request on the same worker: nothing done to this one may touch it. */
  async beside() { return ((await this.worker.view(OTHER).catch(() => null))?.comments ?? []).map(c => c.body).join(" "); }
  /** All its words in one text. */
  async waiting() { const v = await this.view().catch(() => null); /* A review the worker can't read any more shows nothing. */ if (!v) return ""; return [v.summary, ...v.comments.map(c => c.body)].join(" "); }
  private async answer(name: string, i: any, w: Win): Promise<unknown> {
    if (name === "follow.pr-review") return structuredClone(await this.worker.ask(KEY, i.of));
    if (name === "follow.pr-review-act") return structuredClone(await this.worker.act(i, DEVELOPER));
    if (name === "follow.pr-patch") return { key: KEY, path: i.path, patch: patchOf(this.heads.at(-1)!), why: null, head: sha(this.heads.length - 1) };
    if (name === "follow.pr-line-now") return { first: i.side === "old" && (this.rebased || i.was.endsWith("-")) ? null : lineNow(side(this.heads[headOf(i.was)]!, i.side), side(this.heads[headOf(i.now)]!, i.side), i.from, i.line - i.from + 1) };
    if (name === "follow.pr-detail") return this.detail(w);
    return {};
  }
  /** A call as the net carries it: `lost`: done, and its answer never comes; `gone`: it never arrives; `slow`: done, answered at the next `land`; `stuck`: it arrives only then. */
  private async call(name: string, i: any, w: Win, dead: { yes: boolean }) {
    if (dead.yes) return new Promise(() => undefined);
    const how = w.away ? "gone" : name === "follow.pr-review-act" ? w.armed.shift() : undefined, no = () => { throw new Error("The connection was lost."); };
    if (how === "gone") return no();
    const run = async () => { this.busy++; try { return await this.answer(name, i, w); } finally { this.busy--; } };
    if (how === "stuck") return new Promise((ok, bad) => this.late.push(() => { void run().then(ok, bad); }));
    const out = run(); if (how === "lost") { await out.catch(() => undefined); return no(); }
    if (how === "slow") { await out.catch(() => undefined); return new Promise(ok => this.late.push(() => ok(out))); }
    const v = await out; return dead.yes ? new Promise(() => undefined) : v;
  }

  // ---------- a window ----------
  private load(w: Win) {
    const dead = w.dead = { yes: false }, files = w.on.files, on = w.on; w.told = false; w.since = this.seq; w.away = false;
    // The browser tells the other windows of this computer a moment later.
    const told = (key: string) => { for (const x of this.wins) if (x !== w && x.on === on && x.app && heard.get(x)?.dead === x.dead) { const h = heard.get(x)!; this.set(x.dead!, () => h.f({ key }), 1); } };
    const localStorage: Disk = { get length() { return files.size; }, key: i => [...files.keys()][i] ?? null, getItem: k => files.get(k) ?? null,
      setItem: (k, v) => { if (dead.yes) return; if (on.full && size(on) - (files.has(k) ? k.length + files.get(k)!.length : 0) + k.length + v.length > on.room) throw new Error("QuotaExceededError"); if (files.get(k) !== v) { files.set(k, v); this.wrotes(w, k); told(k); } }, removeItem: k => { if (!dead.yes && files.delete(k)) { this.wrotes(w, k); told(k); } } };
    const real = Date, world = this; class Clock extends real { constructor(...a: []) { if (a.length) super(...a); else super(world.now); } static override now() { return world.now; } }
    const setT = (f: () => void, ms?: number) => this.set(dead, f, ms), clear = (id: number) => { this.timers.delete(id); };
    // The page looks again by itself while a comment is on its way. A long wait has fewer of those looks: they are all the same.
    const every = (f: () => void, ms: number) => { let on = 0; const id = -(++this.ids), again = () => { on = this.set(dead, () => { again(); f(); }, Math.max(Number(ms) || 0, this.span / 40)); this.loops.set(id, on); }; again(); return id; }, stop = (id: number) => { this.timers.delete(this.loops.get(id)!); this.loops.delete(id); };
    let n = 0; const crypto = { getRandomValues: (b: Uint8Array) => { for (let i = 0; i < b.length; i++) b[i] = (w.n * 71 + this.ids * 13 + ++n * 37) & 255; this.ids++; return b; }, randomUUID: () => `00000000-0000-4000-8000-${String(++this.ids).padStart(12, "0")}` };
    const Rand = Object.create(Math, { random: { value: () => (++this.ids * 0.61803398875) % 1 } });
    const page = Object.create(globalThis, Object.fromEntries(Object.entries({ localStorage, addEventListener: (t: string, f: (e: { key: string }) => void) => { if (t === "storage") heard.set(w, { dead, f }); }, crypto, performance: { now: () => world.now - 1.7e12 }, Date: Clock, setTimeout: setT, clearTimeout: clear, setInterval: every, clearInterval: stop }).map(([k, value]) => [k, { value, writable: true, configurable: true }]))) as Record<string, any>, callers = new Map<string, (i: unknown) => unknown>();
    w.host = []; const hosted = { error: (m: string) => { w.host.push(m); }, show() {}, success() {}, info() {} };
    const ui = { ...natives["@getpaseo/plugin/client/ui"] as object, useToast: () => hosted }, client = { ...natives["@getpaseo/plugin/client"] as object, useToast: () => hosted, useRpc: (c: { name: string }) => { if (!callers.has(c.name)) callers.set(c.name, i => this.call(c.name, structuredClone(i), w, dead)); return callers.get(c.name); } };
    const req = createRequire(join(process.cwd(), "tests/x.js")), m = { exports: {} as App };
    new Function("module", "exports", "require", "__page", "Date", "performance", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "crypto", "Math", "localStorage", this.source)(m, m.exports, (id: string) => id === "@getpaseo/plugin/client" ? client : id === "@getpaseo/plugin/client/ui" ? ui : natives[id] ?? req(id), page, Clock, page.performance, setT, clear, every, stop, crypto, Rand, localStorage);
    w.app = m.exports; w.client = new w.app.QueryClient({ defaultOptions: { queries: { retry: false } } }); w.client.setQueryData(["follow-up", "prs"], {});
  }
  private row(w: Win) { return { ...listed({ number: 4417, repo: "acme/app", title: "Cap each card", author: { login: "rin-q", name: "Rin Quill" }, requested: "you", reviewers: [{ login: "kai-dev", state: "waiting" }], headSha: sha(w.hears), updatedAt: NOW - 1e6 + w.hears, pushedAt: NOW - 2e6 + w.hears }) }; }
  private detail(_: Win) { return { key: KEY, base: this.base, body: BODY, images: {}, links: {}, assignees: [], linked: [], checks: [], checksTotal: 0, reviews: [], threadsTotal: 1, threadsCursor: null, filesTotal: 1, filesCursor: null, mine: false, state: "OPEN", files: [{ path: PATH, change: "modified", additions: 4, deletions: 2 }],
    threads: [{ id: "PRRT_kw1", path: PATH, line: 5, side: "new", resolved: false, outdated: false, canReply: true, canResolve: false, canUnresolve: false, more: 0, comments: [{ id: "first", author: "rin-q", name: "Rin Quill", body: "Fine like this?", at: NOW - 1e6, url: "" }, ...this.sent().filter(c => c.reply === "PRRT_kw1").map((c, i) => ({ id: `sent${i}`, author: "kai-dev", name: "Kai", body: c.body, at: NOW, url: "" }))] }] }; }
  private tree(w: Win) {
    w.sees = this.sent().filter(c => c.place === "comment").map(c => c.body).join(" ");
    const A = w.app!, p = this.row(w), ctx = { theme, compact: false, now: this.now, openLink() {} };
    const pane = (head: string) => ce(A.FilesRoomContext.Provider, { value: { all: true, held: 0 } }, ce(A.Files, { ctx, s: { key: KEY, repo: "acme/app", number: 4417, url: p.url, headSha: head, updatedAt: p.updatedAt, me: ["kai-dev"] }, detail: this.detail(w), queryKey: ["detail"] }));
    const inbox = buildInbox({ now: NOW, logins: ["kai-dev"], prs: [p] }), target = { key: KEY, repo: "acme/app", headSha: p.headSha, url: p.url, mine: false, review: true, open: true };
    const Page = w.setOpen as undefined | ((x: { target: object }) => unknown) ?? (w.setOpen = ({ target }: { target: object }) => { const [open, setOpen] = (createRequire(import.meta.url)("react") as typeof import("react")).useState(null); const { waits } = A.useReview(target); return ce("View", {}, ce(A.ReviewButton, { ctx, pr: target, approve() {}, open, setOpen }), ce(A.Unsent, { ctx, k: KEY, all: waits, onSubmit: () => (setOpen as unknown as (v: string) => void)("comment") })); });
    const body = w.view === "page" ? ce("View", {}, ce(Page, { target }), pane(p.headSha)) : ce(A.ReviewSessionScreen, { theme, compact: false, now: this.now, rows: inbox.sections.find(s => s.id === "review")!.rows, stacks: inbox.stacks, all: inbox.rows, prs: [p], logins: ["kai-dev"], onSeen() {}, sort: "updated", onSort() {}, openLink() {}, onOpen() {}, onExit() {}, pane: (row: { pr: { headSha: string } }) => pane(row.pr.headSha) });
    return ce(A.QueryClientProvider, { client: w.client }, ce(A.PrsFleetRouter, { fleet: null }, body));
  }
  /** React Native tells every view its size once. */
  private measured = new WeakSet<object>();
  private async measure(w: Win) {
    const n = w.r!.root.findAll(x => typeof x.type === "string" && !!x.props.onLayout && !this.measured.has(host(x))); if (!n.length) return false;
    await act(async () => { for (const x of n) { this.measured.add(host(x)); x.props.onLayout({ nativeEvent: { layout: { width: 560, height: 1440 } } }); } }); return true;
  }
  /** The page drawn: the session, or the PR's own page. In the app that is open, or a new load of it. */
  private async open(w: Win, view: Win["view"]) {
    if (w.r) await this.leave(w);
    if (!w.app) this.load(w); w.view = view; w.hears = this.heads.length - 1; w.setOpen = undefined;
    await act(async () => { w.r = create(this.tree(w), { createNodeMock: () => ({ contains: () => true, checkVisibility: () => true, getClientRects: () => ({ length: 1 }), querySelector: () => null }) }); }); await this.rest();
  }
  private async leave(w: Win) { await this.blur(w); await act(async () => { w.r!.unmount(); }); w.r = null; await this.rest(); }
  /** The app is gone, at once: nothing it still does reaches anybody, and what is on this computer is all that is left. */
  private async close(w: Win) {
    if (!w.app) return; this.unkept(w); w.dead.yes = true; w.armed = []; if (w.r) await act(async () => { w.r!.unmount(); }); w.r = null; w.app = null; await this.rest();
  }
  /** Words this window couldn't keep, and said so, go away with it. Those that were ever kept or saved anywhere don't. */
  private unkept(w: Win) { if (w.told) for (const o of this.words.values()) if (!o.safe && o.by === w.dead) o.excused = "the page said it couldn't keep them"; }

  // ---------- what is on a window's screen ----------
  tr(w: Win, k: string, o?: object): string { return w.app!.textNow()(k, o); }
  private nodes(w: Win, f: (n: TestNode) => boolean) { return w.r!.root.findAll(f); }
  private titled(n: TestNode, title: string) { return n.props.accessibilityLabel === title || n.findAll(x => x.type === "Text" && x.children.includes(title)).length > 0; }
  buttons(w: Win, title: string) { return this.nodes(w, n => n.type === "Pressable" && !n.props.disabled && this.titled(n, title)); }
  /** The words of every button that can be pressed there now. */
  titles(w: Win): string[] { return this.nodes(w, n => n.type === "Pressable" && !n.props.disabled).map(n => n.props.accessibilityLabel ?? n.findAll(x => x.type === "Text" && x.children.some(c => typeof c === "string")).flatMap(x => x.children.filter(c => typeof c === "string"))[0] ?? ""); }
  fields(w: Win) { return this.nodes(w, n => n.type === "TextInput"); }
  /** All that is read on it, fields too. */
  screen(w: Win): string { return this.texts(w).join(" | "); }
  private texts(w: Win): string[] { const out: string[] = []; const walk = (n: TestNode | string) => { if (typeof n === "string") { out.push(n); return; } if (n.type === "TextInput") out.push(String(n.props.value ?? "")); n.children.forEach(walk); }; walk(w.r!.root); return out; }
  /** All that is read on it outside the fields. */
  private read(w: Win): string { const out: string[] = []; const walk = (n: TestNode | string) => { if (typeof n === "string") out.push(n); else if (n.type !== "TextInput") n.children.forEach(walk); }; walk(w.r!.root); return out.join(" | "); }
  toasts(w: Win): { id: string; message: string; actions?: { label: string; onPress(): void }[] }[] { return [...w.app!.toastsNow(), ...w.host.map((message, i) => ({ id: `host${i}`, message }))]; }
  private up(n: TestNode | null, f: (p: any) => boolean) { for (; n; n = n.parent) if (f(n.props ?? {})) return n; return null; }
  /** Whose text a field holds: the box or reply it is in, and the words of the comment it changes. */
  private about(n: TestNode): { place: Place; was: string; line?: CodeLine; key: string } {
    const b = this.up(n, p => !!p.box && !!p.onGone)?.props; if (b) return { place: { code: b.box.line.code[0], side: b.box.line.side }, was: b.note?.body ?? "", line: b.box.line, key: "box" };
    const r = this.up(n, p => !!p.n && !!p.redraw)?.props; if (r) return { place: { thread: r.n.reply }, was: r.n.body, key: "reply" };
    const t = this.up(n, p => !!p.thread && !!p.onAct)?.props; if (t) return { place: { thread: t.thread.id }, was: "", key: "thread" };
    return { place: "summary", was: "", key: "summary" };
  }

  // ---------- what the developer does ----------
  static has(text: string) { return [...text.matchAll(/w\d+(?=\.)/g)].map(m => m[0]); }
  private onDisk(c: Computer) { return World.has([...c.files.values()].join(" ")); }
  /** On GitHub: clearing a copy of it deletes nothing there. */
  private went(x: string) { return this.sent().some(s => World.has(s.body).includes(x)); }
  private let(go: Iterable<string>, why: string) { for (const x of go) { const o = this.words.get(x); if (o) o.free = why; } }
  private async press(w: Win, b: TestNode | undefined) {
    if (!b) return false;
    w.host = []; this.now += 700; await act(async () => { b.props.onPress?.({ stopPropagation() {}, preventDefault() {} }); }); await this.rest(); return true;
  }
  private async type(w: Win, i: number, how: string) {
    const f = this.fields(w)[i]; if (!f || f.props.editable === false) return false;
    if (host(f) !== w.focus) await this.blur(w); w.focus = host(f);
    const x = `w${++this.seq}`, was = String(f.props.value ?? ""), next = how === "clear" ? "" : how === "new" || !was ? `${x}.` : `${was} ${x}.`, about = this.about(f), kept = World.has(about.was);
    if (next) this.words.set(x, { place: about.place, by: w.dead, on: w.on });
    const there = World.has(await this.waiting()), now = World.has(next);
    this.let(World.has(was).filter(y => !now.includes(y) && !kept.includes(y) && !this.went(y) && !(about.place !== "summary" && there.includes(y))), "typed over");
    this.now += 700; await act(async () => { f.props.onChangeText(next); }); await this.rest(); return next || "nothing";
  }
  /** Pressing anywhere, the field that was typed in hears that it was left. */
  private async blur(w: Win) { for (const f of this.fields(w)) if (f.props.onBlur && host(f) === w.focus) await act(async () => { f.props.onBlur({}); }); await this.rest(); }
  /** Presses a button by its words, and knows what that says about the words beside it. */
  private async button(w: Win, title: string, i: number) {
    if (!this.buttons(w, title).at(i)) return false;
    await this.blur(w);
    const t = (k: string) => this.tr(w, k), b = this.buttons(w, title).at(i); if (!b) return true;
    const box = this.up(b, p => !!p.box && !!p.onGone) ?? this.up(b, p => !!p.n && !!p.redraw) ?? this.up(b, p => !!p.thread && !!p.onAct), all = box?.findAll(n => n.type === "TextInput") ?? [], f = all[0], now = World.has(all.map(x => x.props.value).join(" ")), was = f ? World.has(this.about(f).was) : [];
    // One that went by itself stands on the page as a thread while its box is still open: more typed there and added is a second text; the very same words again are a fault.
    // Named limit: this window showed the words as waiting or sent, beside the field they are in as well, before this press. Pressed all the same, they go twice as asked.
    const shown = `${this.read(w)} ${w.sees}`, gone = World.has([box ? await this.waiting() : "", ...this.sent().map(c => c.body)].join(" "));
    for (const x of World.has((box ? all : this.fields(w)).map(n => n.props.value).join(" "))) { const o = this.words.get(x)!; if ((o.shared || o.on !== w.on || !!box && World.has(w.sees).includes(x) && !this.sent().some(c => c.body.trim() === String(f?.props.value).trim())) && gone.includes(x) && World.has(shown).includes(x)) { o.twice = "pressed again"; if (f && [t("prs.lines.add"), t("prs.lines.now")].includes(title)) o.again = { place: this.about(f).place, body: String(f.props.value).trim() }; } }
    // Named limit: a changed comment and what it was changed from can both stay, as two texts. Only when both, unlike each other, are on this screen as the verdict is pressed.
    if (VERDICT.test(title)) { const out = new Set(this.sent().map(c => c.body)), texts = [...new Set(this.texts(w))].filter(s => !out.has(s)); for (const [x, o] of this.words) if (texts.filter(s => World.has(s).includes(x)).length > 1) o.twice ??= "two versions shown"; }
    if (title === t("prs.lines.cancel") && f) { const there = World.has(await this.waiting()); this.let(now.filter(x => !was.includes(x) && !there.includes(x) && !this.went(x)), "Cancel"); for (const x of now) delete this.words.get(x)!.moved; }
    if (f && [t("prs.lines.add"), t("prs.lines.save"), t("prs.lines.now")].includes(title)) { this.let(was.filter(x => !now.includes(x)), "saved without them"); for (const x of now) { const o = this.words.get(x)!; if (o.moved) { o.place = o.moved; delete o.moved; } } }
    if (title === t("prs.lines.justComment") && f) this.let(World.has(String(f.props.value)), "Just a comment");
    // Told that these very words went out already, the developer adds them once more.
    if (f && [t("prs.lines.add"), t("prs.lines.now")].includes(title) && this.toasts(w).some(x => x.message.includes(ALREADY))) for (const x of now) this.words.get(x)!.twice = "pressed again";
    if (title === t("prs.lines.delete")) {
      // What was typed over it and put away goes with it, and comes back with its Undo.
      const id = this.up(b, x => !!x.n?.body)?.props.n.id, body = World.has(this.deleting(b)), over = id ? World.has([...w.on.files].filter(([k]) => k.endsWith(`:${id}`) && k.includes(":edit-")).map(([, v]) => v).join(" ")).filter(x => !body.includes(x) && !this.went(x)) : [];
      if (over.length) this.dropped.push({ body, over }); this.let([...body, ...over], "Delete");
    }
    // The Summary in the review's own box goes with it, also what the worker didn't have yet: it is on screen beside the button.
    if (/^Discard \d/.test(title)) this.let(World.has([await this.ending(), ...(this.up(b, p => !!p.review && !!p.start && !!p.onClose)?.findAll(n => n.type === "TextInput") ?? []).map(n => String(n.props.value))].join(" ")), "Discard");
    return this.press(w, b);
  }
  /** What Discard throws away: not the comments that are on their way by themselves. */
  private async ending() { const v = await this.view().catch(() => null); return v ? [v.summary, ...v.comments.filter(c => !c.alone || c.alone.state === "returned").map(c => c.body)].join(" ") : ""; }
  /** The text a Delete stands under. */
  private deleting(b: TestNode) { const p = this.up(b, x => !!x.n?.body || !!x.x?.key)?.props; return p?.n?.body ?? p?.x?.words ?? ""; }
  private async line(w: Win, i: number, move: boolean) {
    const l = this.nodes(w, n => n.props.testID === "lines" && !!n.props.writing)[0]; if (!l) return false;
    const f = this.heads[headOf(this.subject(w))]!, [kind, text] = f[i % f.length]!, s: Side = kind === "-" ? "old" : "new", at = f.slice(0, (i % f.length) + 1).filter(x => x[0] !== (s === "old" ? "+" : "-")).length;
    const held = this.fields(w).filter(n => this.about(n).key === "box"), typed = World.has(held.map(n => n.props.value).join(" ")), changed = typed.some(x => !World.has(this.about(held[0]!).was).includes(x)), placing = this.buttons(w, this.tr(w, "prs.lines.cancel")).find(b => this.up(b, p => !!p.onPlace)?.props.placing);
    this.now += 700; const place: Place = { code: text, side: s };
    // The comment goes to that line, and what was typed over it with it.
    if (placing) { const n = this.up(placing, p => !!p.onPlace)!.props.n; for (const x of World.has([n.body, ...[...w.on.files].filter(([k]) => k.endsWith(`:${n.id}`) && k.includes(":edit-")).map(([, v]) => v)].join(" "))) this.words.get(x)!.place = place; }
    // A box whose Add is on its way stays on its lines: only one that went is moved.
    const on = () => { const n = this.fields(w).find(n => this.about(n).key === "box"); return n ? JSON.stringify(this.up(n, p => !!p.box?.line && !!p.setBusy)?.props.box.line) : ""; }, from = on();
    await act(async () => { l.props.writing.open({ path: PATH, side: s, line: at, code: [text] }, move); }); await this.rest();
    if (!placing && changed && move && on() !== from) for (const x of typed) this.words.get(x)!.moved = place;
    return `${s} "${text.trim()}"`;
  }
  async stop() { await this.worker.close(); this.gen.yes = true; }
  /** Nothing goes wrong from here on. */
  calm() { this.hubFaults = []; for (const w of this.wins) { w.armed = []; w.away = false; } for (const c of this.computers) c.full = false; }
  get held() { return this.late.length; }
  /** The commit whose lines are on its screen: that of the patch it read, which may be newer than the page's. */
  private subject(w: Win): string {
    const p = w.client.getQueryCache().findAll({ queryKey: ["follow-up", "pr-patch-all", KEY] }).filter((q: any) => q.getObserversCount() > 0 && q.state.data?.head).at(-1); if (p) return p.state.data.head;
    return this.nodes(w, n => !!n.props.detail && !!n.props.s?.headSha)[0]?.props.s.headSha ?? sha(w.hears);
  }

  /** Does one step; false when there is nothing to do it on. */
  async do(step: Step): Promise<boolean> {
    this.wrote = 0; this.last = [];
    // Going to another window, the field typed in hears that it was left.
    if (typeof step[1] === "number" && ["open", "type", "press", "line"].includes(step[0])) for (const x of this.wins) if (x.n !== step[1] && x.r) await this.blur(x);
    const [op, ...a] = step, w = this.wins[Number(a[0])]!, disk = this.computers.map(c => this.onDisk(c)); let out: unknown = true;
    if (op === "open") out = w.r && w.view === a[1] ? false : await this.open(w, a[1] as Win["view"]).then(() => true);
    else if (op === "close") out = w.app ? await this.close(w).then(() => true) : false;
    else if (op === "leave") out = w.r ? await this.leave(w).then(() => true) : false;
    else if (op === "type") out = w.r ? await this.type(w, Number(a[1]), String(a[2])) : false;
    else if (op === "press") out = w.r ? await this.button(w, String(a[1]), Number(a[2])) : false;
    else if (op === "toast") { const x = w.app ? this.toasts(w).findLast(x => x.actions?.some(y => y.label === "Undo")) : undefined, before = World.has(await this.waiting()); out = !!x; if (x) { this.now += 700; await act(async () => { x.actions!.find(y => y.label === "Undo")!.onPress(); }); await this.rest(); const now = World.has(await this.waiting()); for (const d of this.dropped) if (d.body.some(y => now.includes(y) && !before.includes(y))) for (const y of d.over) { const o = this.words.get(y)!; if (o.free === "Delete") delete o.free; } for (const y of now) { const o = this.words.get(y)!; if (!before.includes(y) && o.free === "Delete") delete o.free; } } }
    else if (op === "line") out = w.r ? await this.line(w, Number(a[1]), a[2] === "move") : false;
    else if (op === "esc") { const l = w.r && this.nodes(w, n => n.props.testID === "lines" && !!n.props.writing)[0]; out = !!l; if (l) { await act(async () => { l.props.writing.close(); }); await this.rest(); } }
    // Escape in a field puts its box away.
    else if (op === "key") { const f = w.r && this.fields(w)[Number(a[1])]; out = !!f?.props.onKeyPress; if (out) { await act(async () => { f!.props.onKeyPress({ nativeEvent: { key: "Escape" }, preventDefault() {}, stopPropagation() {} }); }); await this.rest(); } }
    else if (op === "hear") { out = !!w.r; if (w.r) { w.hears = this.heads.length - 1; await act(async () => { w.r!.update(this.tree(w)); void w.client.invalidateQueries({ queryKey: ["follow-up", "pr-review", KEY] }); }); await this.rest(); } }
    else if (op === "net") { /* Also before the app is opened: its first change is the one that fails. */ w.armed = [String(a[1])]; }
    else if (op === "away") { out = !!w.app && !w.away; w.away = true; } else if (op === "back") { out = w.away; w.away = false; }
    else if (op === "land") { out = this.late.length > 0; const l = this.late; this.late = []; await act(async () => { for (const f of l) f(); }); await this.rest(); }
    else if (op === "pass") await this.pass(Number(a[0]));
    else if (op === "full") { const c = this.computers[Number(a[0])]!; out = !c.full; c.full = true; c.room = size(c); } else if (op === "room") { const c = this.computers[Number(a[0])]!; out = c.full; c.full = false; }
    else if (op === "restart") { if (a[0] === "kill") { await this.worker.flush(); this.worker.held.stop(); } else await this.worker.close(); this.gen.yes = true; this.start(); await this.rest(); }
    else if (op === "other") {
      const x = `w${++this.seq}`; this.words.set(x, { place: "other PR", by: { yes: true }, on: this.computers[0]!, safe: true });
      await this.worker.act({ key: OTHER, op: "add", id: `other${x}`, line: { path: PATH, side: "new", line: 1, code: ["export {};"] }, head: sha(0), body: `${x}.` } as never, DEVELOPER); await this.rest(); out = `${x}.`;
    }
    else if (op === "github") this.hubFaults.push({ how: String(a[0]), skip: Number(a[1] ?? 0) });
    else if (op === "push") this.push(String(a[0]), Number(a[1]));
    else throw new Error(`no such step: ${op}`);
    if (out !== false) this.log.push(`${step.join(" ")}${typeof out === "string" ? ` -> ${out}` : ""}`);
    for (const x of this.wins) if (x.app && this.toasts(x).some(y => y.message === this.tr(x, "prs.words.notKept"))) x.told = true;
    // Named limit, until it is fixed: what is typed under a thread or on a line is one draft for all windows of a computer, so one that was open before writes over it, or clears it, unseen.
    this.computers.forEach((c, i) => { const left = this.onDisk(c); for (const y of disk[i]!) { const o = this.words.get(y)!; if (o.place !== "summary" && !left.includes(y) && this.wins.some(x => x.on === c && x.app && x.dead !== o.by && Number(y.slice(1)) > x.since!)) o.free ??= "gap: one draft, two windows"; } });
    if (this.tell && out !== false && w?.r) this.log.push(`      ${this.screen(w).replace(/^.*?Updated \| /, "").slice(0, 700)}${this.toasts(w).map(x => ` !! ${x.message}`).join("")}`);
    for (const o of this.words.values()) if (!o.by.yes && this.wins.some(x => x.app && x.dead !== o.by && x.on === this.wins.find(y => y.dead === o.by)?.on)) o.shared = true;
    await this.look(); return out !== false;
  }
  private push(how: string, i: number) {
    const f = [...this.heads.at(-1)!], n = this.heads.length;
    // Another base, no commit: the old side starts from another file.
    if (how === "onto") { this.onto(this.rebased + 1); f.splice(1, 0, ["-", `  before${this.rebased}(card);`]); this.heads[n - 1] = f; return; }
    if (how === "above") f.unshift(["+", `import { part${n} } from "./part${n}";`]);
    else if (how === "base") f.unshift([" ", `// cards, part ${n}`]); // the branch it goes into moved, and was merged in
    else { const at = f.flatMap((l, k) => l[0] === "+" ? [k] : [])[i % Math.max(1, f.filter(l => l[0] === "+").length)]; if (at !== undefined) f[at] = ["+", `  part${n}(card);`]; }
    this.heads.push(f); this.hub.g.head = sha(n);
  }
  /** Which words are kept somewhere by now: from here on they may never be lost, whatever the page says. */
  private async look() {
    for (const c of this.sent().slice(this.stood.length)) this.stood.push(this.stands(c));
    const all = [await this.waiting(), ...this.computers.flatMap(c => [...c.files.values()]), ...this.sent().map(s => s.body)].join(" "); for (const x of World.has(all)) { const o = this.words.get(x); if (o) o.safe = true; } }
  /** All that went out: each review's own words, and each comment. */
  sent() { return this.hub.g.sent.flatMap(r => [...r.body ? [{ body: r.body, place: "summary" as const, commit: r.commit, line: null as number | null, side: undefined as string | undefined, reply: undefined as string | undefined }] : [], ...r.comments.map(c => ({ body: c.body, place: "comment" as const, commit: r.commit, line: c.line, side: c.side, reply: c.reply }))]).map((c, at) => ({ ...c, at })); }
  /** The code each sent comment stood on when it went: another base may come after it. */
  private readonly stood: ({ side: Side; code: string | undefined } | null)[] = [];
  codeAt(c: { at: number }) { return this.stood[c.at] ?? null; }
  private stands(c: { commit: string; line: number | null; side?: string | undefined }) { const s: Side = c.side === "LEFT" ? "old" : "new"; return c.line === null ? null : { side: s, code: side(this.heads[headOf(c.commit)]!, s)[c.line - 1] }; }
}
