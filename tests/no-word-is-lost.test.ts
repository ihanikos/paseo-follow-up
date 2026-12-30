/**
 * A developer types, saves, adds, sends, takes back, throws away, in two windows and on two computers, while the net, the
 * storage, the app, the worker and GitHub fail, in random orders over the real page and worker (support/words-world.ts).
 * After each run: every word typed is on screen, on disk or on GitHub, exactly once and on its line, or the developer deleted it.
 *
 * Limits of that rule, each named where it is let pass in words-world.ts:
 * - Two windows of one computer writing on the same line or in the same thread share one draft; one can clear the other's.
 * - The storage was full, the page said so and the app was closed: words that were never kept anywhere are gone.
 * - Words that a window already showed as waiting or sent, and that are pressed there again, go twice.
 * - A changed comment and what it was changed from can both stay, on purpose: the first words may go twice when both texts, unlike each other, were on the screen as the verdict was pressed.
 * - A window that still shows a Summary another one sent since: pressed there with another verdict or more words, it goes again.
 *
 * NOT covered, so a green run says nothing of these:
 * - A direct Submit with words only whose answer is lost and then a worker that restarts: it may go twice, since the try is only in memory.
 * - More than 500 things sent or deleted a day: the worker remembers no more of them.
 * - Words on their way to a phone's own storage (client/kept-device.ts): these windows have a browser's.
 * - Comments on the description, and a real browser: the files are drawn as a plain list here.
 */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { ALREADY } from "../shared/pr-review";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { World, type Place, type Step } from "./support/words-world";
import { act } from "./support/render";

const mulberry = (a: number) => () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
type Rnd = () => number;

// ---------- a run ----------

/** What the developer presses at random, and how often against one another. */
const PRESSES: [title: RegExp, often: number][] = [
  [/^(Add to review|Save|Send now)$/, 8], [/^(Comment|Approve|Request changes)$/, 4], [/^(Reply( · draft)?|Edit)$/, 4], [/^Undo( |$)/, 5], [/^(Delete|Cancel)$/, 1], [/^(Close|Skip|Suggest a change|Just a comment|Keep)$/, 0.6],
  [/^(Put it on another line|New commits came in)/, 4], [/^(Cap each card|Next$|Back to the list$|Go through)/, 1.5], [/^(More ways to review|Comment…|Approve…|Send( all)?$)/, 2], [/^Submit$/, 5], [/^Discard \d/, 6], [/^Discard review$/, 1.5],
];
type Kind = { windows: number[]; faults: boolean; pushes: boolean };
const KINDS: Kind[] = [{ windows: [0], faults: true, pushes: false }, { windows: [0], faults: true, pushes: true }, { windows: [0, 1], faults: true, pushes: true }, { windows: [0, 2], faults: true, pushes: true }, { windows: [0], faults: false, pushes: true }, { windows: [0, 1, 2], faults: true, pushes: true }];
/** What people do next, and how much more often than by chance: a review is opened to be sent or thrown away, and what was just added is changed again. */
const HABITS: [after: RegExp, then: RegExp, more: number][] = [
  [/^line/, /^type$/, 4], [/^type/, /^(Add to review|Save|Send now)$/, 4], [/^type/, /^net slow$/, 16], [/^net slow/, /^(Add to review|Save|Send now)$/, 14], [/^press (Save|Add to review|Send now)$/, /^key$/, 60], [/^full/, /^type$/, 3], [/^type/, /^(full|close)$/, 3], [/^(close|full|net gone)/, /^(full|net gone)$/, 16], [/^(close|full|net gone)/, /^open$/, 3], [/^open/, /^(Comment|Request changes)$/, 3], [/^press (Comment|Request changes)$/, /^type$/, 3], [/^press Edit$/, /^full$/, 3], [/^press (Add to review|Save|Send now)$/, /^Edit$/, 14], [/^press (Add to review|Save|Send now)$/, /^(key|Approve…|Send( all)?)$/, 5], [/^key/, /^Edit$/, 15], [/^key/, /^Delete$/, 6], [/^press Edit$/, /^type$/, 8],
  // Sent by itself: another one after it, a verdict right after it, Undo, or an answer that never comes.
  [/^press Send now$/, /^(Send now|Undo)$/, 8], [/^press Send now$/, /^(line|github)$/, 4], [/^press Send now$/, /^(Comment|Approve|Request changes)$/, 5], [/^press Send now$/, /^pass$/, 6], [/^github/, /^(pass|Send now|github)$/, 6], [/^pass/, /^(Send now|restart)$/, 3], [/^restart/, /^(pass|Send( all)?|Comment|Send now)$/, 4],
  [/^press (Approve…|Send( all)?)$/, /^(Discard review|Submit)$/, 5], [/^press Discard review$/, /^Discard \d/, 20], [/^press Discard \d/, /^restart$/, 5],
];
/**
 * Half the runs keep to one place where words are typed and to three things that go wrong. With everything allowed, the
 * few steps that a fault needs in a row hardly ever come in a row.
 */
const PLACES: RegExp[] = [/^press (Comment|Approve|Request changes|Submit|More ways|Send|Approve…|Comment…|Discard|Undo)/, /^(line|press (Add to review|Send now|Save|Edit|Cancel|Put it|New commits)$)/, /^(line|press (Add to review|Send now|Undo|Comment|Approve|Send)$)/, /^press (Reply|Add to review|Send now|Undo|Edit|Cancel)/];
const TROUBLES: RegExp[] = [/^net/, /^full|^room/, /^restart/, /^push/, /^github/, /^(leave|esc)/, /^hear/, /^(away|back)/, /^(key|toast)/];
function narrowed(rnd: Rnd): (s: Step) => boolean {
  if (rnd() < 0.5) return () => true;
  const place = PLACES[Math.floor(rnd() * PLACES.length)]!, left = [...TROUBLES], some = [1, 2, 3].map(() => left.splice(Math.floor(rnd() * left.length), 1)[0]!);
  return s => { const is = s[0] === "press" ? `press ${s[2]}` : String(s[0]); return /^(open|close|type|pass|land)/.test(is) || place.test(is) || some.some(x => x.test(is)); };
}
/** Two comments on their way by themselves, and two things that go wrong there: by chance alone that hardly ever comes together. */
function twoGoing(rnd: Rnd, at: number): Step[] {
  const n = (x: number) => Math.floor(rnd() * x), how = () => ["lost", "fail", "lost", "fail", "late"][n(5)]!, one = (i: number): Step[] => [["line", at, i, "x"], ["type", at, 0, "new"], ["press", at, "Send now", 0]];
  return [["open", at, "session"], ...one(3), ...one(5), ["github", how(), n(3)], ["github", how(), n(3)], ["pass", 9000], ...[[["restart", rnd() < 0.5 ? "stop" : "kill"]], [["restart", "kill"]], [["pass", 60_000]], []][n(4)] as Step[]];
}
/** One more step, of those that can be done now. */
function next(w: World, k: Kind, rnd: Rnd, taste: (name: string) => number, last: Step | undefined): Step {
  const was = !last ? "" : last[0] === "press" || last[0] === "net" ? `${last[0]} ${last[2]}` : String(last[0]), habit = (what: string) => HABITS.reduce((x, [after, then, more]) => after.test(was) && then.test(what) ? x * more : x, 1) ** taste("habits");
  const n = (x: number) => Math.floor(rnd() * x), of = <T,>(xs: readonly T[]) => xs[n(xs.length)]!, can: [number, () => Step][] = [];
  const views = taste("session"), at = last && rnd() < (taste("habits") > 1 ? 0.85 : 0.5) && k.windows.includes(Number(last[1])) && ["press", "type", "net", "key", "line"].includes(String(last[0])) ? Number(last[1]) : of(k.windows), win = w.wins[at]!;
  if (!win.r) can.push([12 * habit("open"), () => ["open", at, rnd() < (views < 1 ? 0.15 : views > 1 ? 0.9 : 0.6) ? "session" : "page"]]);
  else {
    const fields = w.fields(win).filter(f => f.props.editable !== false).length, titles = w.titles(win);
    // What is typed while an answer is on its way is where words were lost before.
    if (fields) can.push([(w.held ? 20 : 9) * habit("type"), () => ["type", at, n(fields), of(["add", "add", "new", "clear"])]], [0.7 * taste("key") * habit("key"), () => ["key", at, n(fields)]]);
    can.push([(fields ? 1.5 : 10) * habit("line"), () => ["line", at, n(9), rnd() < 0.4 ? "move" : "x"]], [0.5, () => ["esc", at]], [0.6 * taste("leave"), () => ["leave", at]], [0.4, () => ["open", at, win.view === "page" ? "session" : "page"]], [1.5, () => ["hear", at]]);
    for (const title of new Set(titles)) { const often = PRESSES.find(p => p[0].test(title))?.[1]; if (often) can.push([often * taste(title) * habit(title), () => ["press", at, title, rnd() < 0.5 ? 0 : -1]]); }
    if (w.toasts(win).some(x => x.actions?.some(a => a.label === "Undo"))) can.push([3, () => ["toast", at]]);
  }
  if (win.app) can.push([taste("close") * habit("close"), () => ["close", at]]);
  can.push([1.2 * habit("pass"), () => ["pass", of([700, 3500, 9000, 9000, 60_000])]], [0.1, () => ["pass", 26 * 3600_000]]);
  if (w.held) can.push([3, () => ["land"]]);
  if (k.pushes) can.push([1, () => ["push", of(["above", "base", "change", "onto"]), n(5)]]);
  if (k.faults) {
    if (win.app) can.push([1.5 * taste("net"), () => ["net", at, of(["lost", "gone", "stuck"])]], [taste("net") * habit("net slow"), () => ["net", at, "slow"]], [win.away ? 2 : 0.3, () => [win.away ? "back" : "away", at]]);
    // The app is opened and its first change doesn't arrive.
    if (!win.app) can.push([0.5 * taste("net") * habit("net gone"), () => ["net", at, "gone"]]);
    const c = at === 2 ? 1 : 0; can.push([w.computers[c]!.full ? 2 : 0.5 * taste("full") * habit("full"), () => [w.computers[c]!.full ? "room" : "full", c]], [0.7 * taste("restart") * habit("restart"), () => ["restart", of(["stop", "kill"])]], [0.8 * taste("github") * habit("github"), () => ["github", of(["lost", "fail", "late"]), n(3)]]);
  }
  if (![...w.words.values()].some(o => o.place === "other PR")) can.push([taste("other"), () => ["other"]]);
  let r = rnd() * can.reduce((s, c) => s + c[0], 0); for (const [often, step] of can) if ((r -= often) < 0) return step();
  return can[0]![1]();
}

/**
 * Then the developer finishes, seeing only what the page shows: the net is back, and in every window that is open, then in
 * the app opened anew on each computer, what stands in a box is added, what has no line gets one, and Comment is pressed
 * until nothing is left. Words nobody shows any more are never sent this way, so they count as lost.
 */
async function finish(w: World): Promise<string> {
  w.log.push("--"); w.calm(); while (w.held) await w.do(["land"]);
  await w.do(["pass", 60_000]); const left: string[] = [];
  for (const x of w.wins) if (x.r) await w.do(["hear", x.n]);
  await w.do(["pass", 60_000]);
  for (let round = 0, was = -1; round < 8 && was !== w.sent().length; round++) {
    was = w.sent().length;
    for (const x of w.wins) if (x.app) { left.push(await send(w, x.n, "session")); await w.do(["close", x.n]); }
    for (const n of [0, 2]) for (const view of ["session", "page"] as const) { left.push(await send(w, n, view)); await w.do(["close", n]); }
  }
  return left.join(" ");
}
/** Works one view off; gives what it says is left there for the developer. */
async function send(w: World, n: number, view: "session" | "page"): Promise<string> {
  const x = w.wins[n]!, can = (t: string) => w.buttons(x, t).length > 0, tr = (k: string) => w.tr(x, k);
  if (!(x.r && x.view === view)) await w.do(["open", n, view]); await w.do(["hear", n]);
  // Words put away under a thread, or over a comment that waits, are where they were typed: behind its Reply or Edit.
  for (const title of ["Reply · draft", tr("prs.lines.edit")]) for (let i = 0; x.r && i < w.buttons(x, title).length; i++) {
    const had = w.fields(x).length; await w.do(["press", n, title, i]); if (w.fields(x).length <= had) continue;
    const go = ["prs.lines.add", "prs.lines.save"].map(tr).find(can); await w.do(["press", n, go ?? tr("prs.lines.cancel"), -1]); await w.do(["pass", 1500]);
  }
  let same = 0, last = "", asked = 0, looked = false;
  for (let i = 0; i < 60 && x.r; i++) {
    const there = await w.waiting(), went = (words: string[], box = true) => { const s = World.has([box ? there : "", ...w.sent().map(c => c.body)].join(" ")); return words.length > 0 && words.every(y => s.includes(y)); };
    const now = w.screen(x) + w.titles(x).join(); same = now === last ? same + 1 : 0; last = now;
    // Nothing to comment with: an approval still leads to words that were put away on a line.
    if (same > 1) { if (asked > 2 || view === "page" || !can("Approve")) break; asked++; if (can("Close")) await w.do(["press", n, "Close", 0]); await w.do(["press", n, "Approve", 0]); await w.do(["pass", 1500]); continue; }
    const fields = w.fields(x), add = ["prs.lines.add", "prs.lines.save"].map(tr).find(can);
    if (can(tr("prs.session.newCommits"))) { await w.do(["press", n, tr("prs.session.newCommits"), 0]); continue; }
    // "Sent or deleted already": the developer looks whether it is on GitHub.
    if (add && w.toasts(x).some(t => t.message.includes(ALREADY)) && went(World.has(fields.map(f => String(f.props.value)).join(" ")))) { await w.do(["press", n, tr("prs.lines.cancel"), 0]); continue; }
    // Typed in a window that stood open beside this one: the developer sees that they went there.
    const shared = fields.find(f => { const ws = World.has(String(f.props.value)); return ws.some(y => w.words.get(y)!.shared) && went(ws, !!add); });
    if (shared) { if (add) await w.do(["press", n, tr("prs.lines.cancel"), 0]); else await w.do(["type", n, fields.indexOf(shared), "clear"]); continue; }
    if (add) { await w.do(["press", n, add, 0]); await w.do(["pass", 1500]); continue; }
    // A box with nothing in it is in the way of what else was put away.
    if (can(tr("prs.lines.cancel")) && fields.every(f => !World.has(String(f.props.value)).length)) { await w.do(["press", n, tr("prs.lines.cancel"), 0]); continue; }
    if (can(tr("prs.lines.elsewhere"))) { await w.do(["press", n, tr("prs.lines.elsewhere"), 0]); await w.do(["line", n, 1, "x"]); continue; }
    if (w.screen(x).includes("The code this was about is gone.")) { await w.do(["line", n, 1, "move"]); if (!["prs.lines.add", "prs.lines.save"].map(tr).some(can)) { await w.do(["press", n, tr("prs.lines.cancel"), 0]); } continue; }
    if (fields.length && w.screen(x).includes(tr("prs.session.maybeWhy")) && went(World.has(String(fields[0]!.props.value)), false)) { await w.do(["type", n, 0, "clear"]); continue; }
    // "Part of this was sent already": the developer takes it out.
    if (fields.length && [w.screen(x), ...w.toasts(x).map(t => t.message)].some(m => m.includes("Part of this was sent already"))) {
      const v = String(fields[0]!.props.value), rest = v.split(/\s+/).filter(y => !went(World.has(y), false)).join(" ");
      if (rest !== v && World.has(v).some(y => went([y], false))) { await act(async () => { fields[0]!.props.onChangeText(rest); }); await w.do(["pass", 3500]); continue; }
    }
    // "Sent already": the developer sees them on GitHub, and lets go of them here.
    if (fields.length && [w.screen(x), ...w.toasts(x).map(t => t.message)].some(m => m.includes("These very words were sent already")) && went(World.has(String(fields[0]!.props.value)), false)) { await w.do(["type", n, 0, "clear"]); await w.do(["pass", 3500]); continue; }
    if (view === "page") {
      const open = w.titles(x).find(t => /^(Send( all)?|Approve…|Comment…)$/.test(t));
      if (can("Submit")) await w.do(["press", n, "Submit", 0]); else if (open) await w.do(["press", n, open, 0]);
      // A Summary that was typed here and not saved is in its box, also when nothing else waits.
      else if (!looked && can("More ways to review")) { looked = true; await w.do(["press", n, "More ways to review", 0]); } else break;
      await w.do(["pass", 1500]); continue;
    }
    if (can("Comment")) { await w.do(["press", n, "Comment", -1]); await w.do(["pass", 1500]); continue; }
    if (can("Undo")) { await w.do(["pass", 9000]); continue; }
    const row = w.titles(x).find(t => t.startsWith("Cap each card")); if (row && i < 50) { await w.do(["press", n, row, 0]); await w.do(["pass", 1500]); continue; }
    break;
  }
  await w.do(["pass", 9000]); if (!x.r) return "";
  const s = w.screen(x); return [tr("prs.lines.strays"), tr("prs.session.maybeWhy"), tr("prs.session.done.maybe")].some(t => s.includes(t)) ? s : "";
}

/** The rule: every word typed is on screen, on disk or on GitHub, exactly once and on its line, or the developer deleted it. */
async function judge(w: World, left: string): Promise<string[]> {
  const sent = w.sent(), bad: string[] = [], bodies = new Map<string, number>(), listed = World.has(left), waits = World.has(await w.waiting()), disk = World.has(w.computers.flatMap(c => [...c.files.values()]).join(" "));
  for (const [x, o] of w.words) {
    if (o.free || o.excused) continue;
    if (o.place === "other PR") { if (!World.has(await w.beside()).includes(x)) bad.push(`lost: ${x}, waiting for the review of another pull request`); continue; }
    const on = sent.filter(c => World.has(c.body).includes(x));
    if (!on.length) { if (!listed.includes(x)) bad.push(`lost ${o.place === "summary" ? "summary" : "thread" in o.place ? "reply" : "comment on a line"}: ${x}${waits.includes(x) ? " (the worker has it, no page sends it)" : disk.includes(x) ? " (on disk, no page shows it)" : ""}`); continue; }
    if (on.length > 1) { if (o.twice) passed.set(o.twice, (passed.get(o.twice) ?? 0) + 1); else bad.push(`twice: ${x}`); }
    const at = (c: typeof on[number], p: Place) => { const l = w.codeAt(c); return p === "summary" ? c.place === "summary" : p === "other PR" ? false : "thread" in p ? c.reply === p.thread : !!l && l.code === p.code && l.side === p.side; };
    // Named limit "pressed again": that second text stands on the line it was added on, and only beside the first one on its own line. A comment that moved back has no such first one.
    const asked = (c: typeof on[number]) => !!o.again && c.body.trim() === o.again.body && at(c, o.again.place) && on.some(y => y !== c && at(y, o.place));
    for (const c of on) {
      if (!at(c, o.place) && !asked(c)) bad.push(`elsewhere: ${x} belongs to ${JSON.stringify(o.place)}, is at ${JSON.stringify(c.reply ?? w.codeAt(c) ?? c.place)}`);
    }
  }
  return bad;
}

type Run = { steps: Step[]; bad: string[]; log: string[]; sent: { body: string }[] };
/** How often a named limit let words go twice. */
const passed = new Map<string, number>(); let runs = 0, over = 0;
async function world(t: TestContext) { const dir = await tempDir(t, "words-"); runs++; return World.start({ dir, track: s => trackPersistence(dir, s as never) as never }); }
/** A step that never ends or throws is a fault of its own, with its steps and its seed. */
const broke = async (w: World, steps: Step[], e: unknown): Promise<Run> => { for (const x of w.wins) await w.do(["close", x.n]).catch(() => undefined); await w.stop().catch(() => undefined); return { steps, bad: [`broke: ${(e as Error).stack?.slice(0, 600)}`], log: w.log, sent: w.sent() }; };
const end = async (w: World, steps: Step[]): Promise<Run> => {
  let bad: string[]; try { bad = await judge(w, await finish(w)); } catch (e) { bad = [`broke: ${(e as Error).stack?.slice(0, 600)}`]; }
  for (const x of w.wins) await w.do(["close", x.n]).catch(() => undefined); await w.stop(); return { steps, bad, log: w.log, sent: w.sent() };
};
export async function replay(t: TestContext, steps: Step[], tell = false): Promise<Run> { const w = await world(t); w.tell = tell; try { for (const s of steps) await w.do(s); } catch (e) { return broke(w, steps, e); } return end(w, steps); }
/** Between a step in one window and one in another; by then the browser has told that one what was written. */
const MOMENT: Step = ["pass", 300];
async function random(t: TestContext, seed: number, first: Step[] = [], only?: Kind): Promise<Run> {
  const rnd = mulberry(seed * 2654435761), kind = only ?? KINDS[seed % KINDS.length]!, tastes = new Map<string, number>(), long = 8 + Math.floor(rnd() * 40), w = await world(t), steps: Step[] = [];
  // Some runs keep to what people do next, others hardly.
  const close = [0.5, 1, 1.7][Math.floor(rnd() * 3)]!;
  // Every run likes some steps more and leaves others out, so that rare ones meet.
  const taste = (name: string) => { if (name === "habits") return close; if (!only && seed % 3 === 1 && ["Send now", "github", "restart"].includes(name)) return name === "restart" ? 3 : 6; const k = name.replace(/\d+/g, ""); if (!tastes.has(k)) tastes.set(k, [0.2, 1, 1, 4][Math.floor(rnd() * 4)]!); return tastes.get(k)!; };
  const kept = only ? (s: Step) => /^(open|close|type)$/.test(String(s[0])) || s[0] === "press" && PLACES[0]!.test(`press ${s[2]}`) : narrowed(mulberry(seed * 40503 + 7));
  for (const s of first) if (await w.do(s)) steps.push(s);
  if (!only && kind.faults && seed % 3 === 1) for (const s of twoGoing(mulberry(seed * 7919), kind.windows[0]!)) { try { if (await w.do(s)) steps.push(s); } catch (e) { return broke(w, [...steps, s], e); } }
  for (let i = 0; i < long; i++) { let s = next(w, kind, rnd, taste, steps.at(-1)); for (let k = 0; k < 60 && !kept(s); k++) s = next(w, kind, rnd, taste, steps.at(-1)); try { if (await w.do(s)) { steps.push(s); if (only) { await w.do(MOMENT); steps.push(MOMENT); } } } catch (e) { return broke(w, [...steps, s], e); } }
  // What a worker wrote is only known to be good once another one has read it.
  if (kind.faults && rnd() < 0.4) { const s: Step = ["restart", "stop"]; if (await w.do(s)) steps.push(s); }
  if (steps.some((s, i) => s[0] === "press" && /^(Save|Add to review|Send now)$/.test(String(s[2])) && steps.slice(Math.max(0, i - 3), i).some(x => x[0] === "net" && x[2] === "slow") && /press,\d,Edit.*;type/.test(steps.slice(i + 1, i + 7).join(";")))) over++;
  return end(w, steps);
}
/** The same fault, of words in the same kind of box, in fewer steps: halves, quarters, … are left out for as long as it stays. */
async function shorter(t: TestContext, run: Run): Promise<Run> {
  const want = process.env.KIND ?? run.bad[0]?.split(":")[0]; let best = run;
  for (let size = Math.ceil(best.steps.length / 2); size >= 1; size = size === 1 ? 0 : Math.ceil(size / 2)) for (let i = 0; i < best.steps.length;) {
    const r = await replay(t, [...best.steps.slice(0, i), ...best.steps.slice(i + size)]); if (r.bad.some(b => b.split(":")[0] === want)) best = r; else i += size;
  }
  return best;
}
const SEEDS = Number(process.env.SEEDS ?? 8), FROM = Number(process.env.FROM ?? 1), MANY = Number(process.env.FAILS ?? 1);

test("random orders: every word typed is on screen, on disk or on GitHub, exactly once and on its line, or the developer deleted it", async t => {
  const fails: string[] = [];
  for (let seed = FROM; seed < FROM + SEEDS && fails.length < MANY; seed++) {
    const run = await random(t, seed); if (!run.bad.length) continue;
    const s = process.env.LONG ? run : await shorter(t, run);
    fails.push(`seed ${seed}: ${s.bad.join("; ")}\n  ${s.log.join(" · ")}\n  steps: ${JSON.stringify(s.steps)}`);
    if (MANY > 1) console.log(`ZZ ${fails.at(-1)}`);
  }
  if (process.env.SEEDS) console.log(`more typed over words whose Save is on its way: ${over} of ${runs} runs`);
  if (process.env.SEEDS) console.log(`words let go twice, by limit: ${JSON.stringify(Object.fromEntries(passed))} in ${runs} runs`);
  assert.equal(fails.length, 0, `\n${fails.join("\n\n")}`);
});

/** Two windows of one computer with the session open in both, and nothing but reviews: a verdict of one waits its 8 seconds while the other writes and presses, there and on the PR's own page. */
const BOTH: Step[] = [["open", 1, "session"], ["open", 0, "session"]], WAITS: Step[] = [...BOTH, ["press", 0, "Comment", 0], ["type", 0, 0, "add"], ["press", 0, "Comment", -1], ["open", 0, "page"], ["press", 0, "More ways to review", 0], ["press", 0, "Comment…", -1]], REVIEWS: Kind = { windows: [0, 1], faults: false, pushes: false };
test("random orders of two windows with the session open in both, one verdict waiting: no Summary is lost", async t => {
  // Twice is not judged here: a page that was open before still offers a Summary that went since, and the developer presses it (known, see above).
  const lost = (b: string) => !b.startsWith("twice");
  // Seeds 17 and 25 each find one of the two ways a Summary was lost here.
  const n = Number(process.env.BOTH ?? 9), from = Number(process.env.FROM ?? 17), fails: string[] = [];
  for (let seed = from; seed < from + n && fails.length < MANY; seed++) {
    const run = await random(t, seed, WAITS, REVIEWS); if (!run.bad.some(lost)) continue;
    const s = process.env.LONG ? run : await shorter(t, run); fails.push(`seed ${seed}: ${s.bad.join("; ")}\n  steps: ${JSON.stringify(s.steps)}`); if (MANY > 1) console.log(`ZZ ${fails.at(-1)}`);
  }
  assert.equal(fails.length, 0, `\n${fails.join("\n\n")}`);
});

// A Summary typed on the PR's own page while another window's verdict waits its 8 seconds is in the browser only: the worker
// refuses to save it, and the verdict given with it too. The press takes the page's copy, so the words stay the session's own.
for (const verdict of ["Comment", "Approve"] as const) test(`a Summary of the PR's own page, sent from another window with ${verdict} while a first verdict waits: it is kept, and goes once`, async t => {
  for (const typed of [[["type", 0, 0, "clear"], ["type", 0, 0, "add"]], [["type", 0, 0, "add"]], []] as Step[][]) {
    // Then nothing more; the other window presses too, with the same words in its box; or it is taken back.
    for (const then of [[], [["press", 0, "Submit", -1]], [["press", 1, "Undo", -1]], [["pass", 300], ["press", 1, "Undo", -1]]] as Step[][]) {
      const run = await replay(t, [...WAITS, ...typed, ["pass", 300], ["press", 1, verdict, -1], ...then]); assert.deepEqual(run.bad, [], JSON.stringify([typed, then]));
    }
  }
});

// After a no the PR shows the other window's review on its way, with an Undo of its own. The words this window typed are none of its.
test("a verdict is refused as another window's waits; an Undo that comes too late for that one never takes these words with it", async t => {
  const run = await replay(t, [...BOTH, ["press", 0, "Comment", 0], ["type", 0, 0, "add"], ["press", 0, "Comment", -1], ["press", 1, "Comment", 0], ["pass", 6500], ["type", 1, 0, "new"], ["press", 1, "Comment", -1], ["pass", 300], ["press", 1, "Undo #4417", 0]]);
  assert.deepEqual(run.bad, []);
});

// A verdict that never went puts its words back as typed. They say what the worker had then (client/review-session.tsx `follow`): their
// save may have to wait for another window's verdict, and by then the worker has that window's newer words, which nobody here has seen.
test("a verdict never went, and another window's waits: the words put back never go over what that window typed meanwhile", async t => {
  const run = await replay(t, [["open", 1, "session"], ["open", 0, "session"], ["press", 0, "Comment", 0], ["type", 0, 0, "add"], ["press", 0, "Comment", -1], ["open", 0, "page"], ["press", 0, "More ways to review", 0], ["press", 0, "Comment…", -1], ["press", 0, "Approve", -1], ["type", 0, 0, "clear"],
    ["press", 0, "Submit", 0], ["press", 1, "Approve", -1], ["pass", 4000], ["press", 1, "Undo", -1], ["press", 1, "Comment", -1], ["type", 1, 0, "new"]]);
  assert.deepEqual(run.bad, []);
});

// The storage takes no more just as words that an earlier load of this page left are changed here, and the net is gone, so the
// worker hasn't got them either. What is on disk is then all there is of them, so it stays until the new ones are
// (client/review-words.ts `keep`). Deleted first, they were gone with the app.
test("the storage is full and the net gone while a Summary typed before is changed: the words of before are never lost", async t => {
  assert.deepEqual((await replay(t, [["open", 0, "session"], ["press", 0, "Comment", 0], ["type", 0, 0, "new"], ["close", 0], ["full", 0], ["net", 0, "gone"], ["open", 0, "session"], ["press", 0, "Comment", 0], ["type", 0, 0, "add"], ["close", 0]])).bad, []);
});

// Runs by their lists, told step by step: STEPS='[["open",0,"session"], …]', or several by name: STEPS='{"undo":[…],"kill":[…]}' (QUIET=1: only what is wrong; SHORT=1: in few steps, for the kind of fault in KIND).
const told = process.env.STEPS ? JSON.parse(process.env.STEPS) as Step[] | Record<string, Step[]> : {};
for (const [name, steps] of Object.entries(Array.isArray(told) ? { "one run": told } : told)) test(name, async t => {
  let run = await replay(t, steps, !process.env.QUIET); if (process.env.SHORT && run.bad.length) { run = await shorter(t, run); console.log(`SHORT ${name}: ${JSON.stringify(run.steps)}`); } console.log(process.env.QUIET ? `ZZ ${name}: ${run.bad.join(", ") || "all there"} | ${run.sent.map(x => JSON.stringify(x.body)).join(" + ")}` : `${run.log.join("\n")}\n${JSON.stringify(run.sent, null, 1)}`); assert.deepEqual(run.bad, []);
});
