/**
 * run-on-the-card: what the worker draws for a card, and what the card sends back. The terminal code is Paseo's own; here
 * the worker is given a fake stream and, where drawing is checked, the real @xterm/headless when this machine has Paseo.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { plainRows, applyChange, isSignIn, keptRows, keyInput, signInSeen, screenChange, screenOf, siteName, SCREEN_MAX, type DrawnRow, type Row, type Screen, type ScreenEvent } from "../shared/terminal-screen";
import { risksOf } from "../shared/hard-to-undo";
import { FLOOD_BYTES, TerminalScreens, xterm, type Connect, type TerminalClass } from "../server/terminal-screens";
import { replayRows } from "../server/terminal-ghostty";
import { until } from "./support/until";

const row = (t: string, wrap = false): DrawnRow => ({ runs: t ? [{ t }] : [], wrap });
const URL_ = "https://accounts.example.com/o/auth?client_id=123&scope=openid+email&state=made-up";

test("an address that wraps over rows is one link on each of them, and the button names its real host", () => {
  const cut = (n: number) => URL_.slice(n * 30, n * 30 + 30);
  const s = screenOf([row("Open this page:"), row(cut(0)), row(cut(1), true), row(cut(2), true), row("Then enter the code: ")], [4, 21]);
  assert.deepEqual(s.rows.slice(1, 4).map(r => r.map(x => x.u)), [[URL_], [URL_], [URL_]]);
  assert.equal(s.rows[4]![0]!.u, undefined);
  assert.equal(siteName(s.site), "accounts.example.com");
  assert.equal(siteName("https://bank.example@evil.example/login"), "evil.example", "the name before @ is not the host");
  const http = screenOf([row("Ready on http://preview.example.net:4100/checkout?from=card")], null);
  assert.equal(http.site, null, "only https gets a button"); assert.equal(http.rows[0]![1]!.u, "http://preview.example.net:4100/checkout?from=card", "it stays a link, whole");
  assert.equal(screenOf([row("First copy your one-time code: 7F3K-92QX")], null).code, "7F3K-92QX");
});

test("only rows that changed are sent, also when the screen scrolls, and the card ends with the same rows", () => {
  const screen = (lines: string[]): Screen => screenOf(lines.map(l => row(l)), [lines.length - 1, 0]);
  const lines = Array.from({ length: 40 }, (_, i) => `line ${i}`);
  let have: Row[] = [], before: Screen | null = null;
  const go = (l: string[]): ScreenEvent | null => { const now = screen(l), e = screenChange(before, now); if (e) { have = applyChange(have, e); before = now; } assert.deepEqual(have, now.rows); return e; };
  assert.equal(go(lines)!.set.length, 40);
  assert.equal(go(lines), null, "nothing moved: nothing sent");
  const scrolled = go([...lines.slice(3), "line 40", "line 41", "line 42"])!;
  assert.equal(scrolled.drop, 3); assert.equal(scrolled.set.length, 3);
  assert.equal(go(["cleared"])!.n, 1);
});

test("keys go as a terminal expects them; the system's own shortcuts are left alone", () => {
  const k = (key: string, o = {}) => keyInput({ key, ...o });
  assert.deepEqual([k("y"), k("Enter"), k("Backspace"), k("ArrowUp"), k("Tab", { shiftKey: true }), k("c", { ctrlKey: true }), k("d", { ctrlKey: true }), k("b", { altKey: true })], ["y", "\r", "\x7f", "\x1b[A", "\x1b[Z", "\x03", "\x04", "\x1bb"]);
  assert.deepEqual([k("v", { ctrlKey: true }), k("k", { metaKey: true }), k("Shift"), k("F5"), k("a", { isComposing: true })], [null, null, null, null, null]);
  assert.equal(k("@", { ctrlKey: true, altKey: true }), "@", "AltGr types a character");
});

test("a command that is hard to undo is named; a plain one isn't", () => {
  for (const [c, r] of [["sudo rm -rf /var/cache/builds", "files,admin"], ["git push --force origin main", "git"], ["psql -c 'DROP TABLE carts'", "data"], ["terraform apply", "remote"], ["kubectl delete pod web-1", "remote"], ["gcloud auth login", ""], ["npm run build", ""], ["git push origin main", ""]] as const) assert.equal(risksOf(c).join(), r, c);
});

/** A Paseo whose terminals print what the test says. */
function fakePaseo(over: { stream?: boolean } = {}) {
  const live = new Set<{ id: string; receive: (e: unknown) => void }>(); const n = { opened: 0, captured: 0 };
  const client = {
    ...(over.stream === false ? {} : { observeTerminal(id: string, receive: (e: unknown) => void) {
      const o = { id, receive }; live.add(o); n.opened++;
      queueMicrotask(() => { receive({ type: "replay", replay: { type: "begin", rows: 24, cols: 80 } }); receive({ type: "replay", replay: { type: "data", data: Buffer.from("$ ") } }); receive({ type: "replay", replay: { type: "end" } }); });
      return { ready: Promise.resolve({ error: null }), subscribe() {}, async release() { live.delete(o); } };
    } }),
    async captureTerminal() { n.captured++; return { lines: ["$ make deploy", "Apply? (y/N)", ""] }; },
  };
  return { n, live, connect: (async work => work(client as never)) as Connect, print: (s: string) => { for (const o of live) o.receive({ type: "output", data: Buffer.from(s) }); } };
}
/** Only what the stream logic needs: it keeps the text, on one row. */
const made = { now: 0, ever: 0 };
const Fake = xterm(class {
  text = ""; constructor() { made.now++; made.ever++; }
  write(d: Uint8Array, done?: () => void) { this.text += Buffer.from(d).toString(); queueMicrotask(() => done?.()); }
  dispose() { made.now--; }
  get buffer() { const text = this.text, cell = (c: string) => ({ getWidth: () => 1, getChars: () => c, getFgColor: () => 0, getBgColor: () => 0, isFgPalette: () => false, isFgRGB: () => false, isBgPalette: () => false, isBgRGB: () => false, isBold: () => 0, isDim: () => 0, isItalic: () => 0, isUnderline: () => 0, isInverse: () => 0, isInvisible: () => 0 });
    return { active: { length: 1, baseY: 0, cursorY: 0, cursorX: text.length, getNullCell: () => cell(""), getLine: () => ({ isWrapped: false, translateToString: () => text.trimEnd(), getCell: (x: number) => cell(text[x] ?? "") }) } }; }
} as unknown as TerminalClass);
const card = () => { let rows: Row[] = []; const events: ScreenEvent[] = []; return { events, text: () => rows.map(r => r.map(x => x.t).join("")).join("\n"), push: async (e: ScreenEvent) => { events.push(e); rows = applyChange(rows, e); } }; };

test("nothing is read, drawn or loaded unless a card with a running command is on screen", async t => {
  const p = fakePaseo(); let loads = 0; const s = new TerminalScreens(p.connect, async () => { loads++; return Fake; }); t.after(() => s.stop());
  assert.deepEqual([loads, p.n.opened, p.n.captured, s.loaded], [0, 0, 0, false], "nobody pressed Run");
  const a = card(), b = card(), offA = s.serve("t1", a.push), offB = s.serve("t1", b.push);
  await until(() => a.text() === "$" && b.text() === "$", "both cards see it");
  p.print("Apply? "); await until(() => /Apply/.test(a.text()) && /Apply/.test(b.text()), "and what comes next");
  assert.deepEqual([loads, p.n.opened, s.size], [1, 1, 1], "one stream for both");
  offA(); assert.equal(s.size, 1); offB();
  await until(() => !p.live.size && !made.now, "the last card left: the stream and its terminal are gone");
  assert.deepEqual([s.size, s.loaded], [0, false], "and the terminal code is let go");
});

test("a flood of output lets go of the stream and starts again from Paseo's own picture", async t => {
  const p = fakePaseo(), s = new TerminalScreens(p.connect, async () => Fake), a = card(); t.after(() => s.stop());
  s.serve("t1", a.push); await until(() => p.live.size === 1 && a.events.length > 0, "drawn");
  p.print("z".repeat(FLOOD_BYTES + 1)); await until(() => p.n.opened === 2 && p.live.size === 1, "the stream is opened again");
  assert.ok(!a.text().includes("z"), "the flood itself was never drawn"); assert.equal(made.now, 1);
});

test("without Paseo's terminal code, or its stream, the card gets plain rows", async t => {
  for (const [p, code] of [[fakePaseo(), null], [fakePaseo({ stream: false }), Fake]] as const) {
    const s = new TerminalScreens(p.connect, async () => code), a = card(); t.after(() => s.stop());
    const off = s.serve("t1", a.push); await until(() => a.text() === "$ make deploy\nApply? (y/N)", "plain rows");
    assert.equal(a.events.at(-1)!.cursor, null, "no cursor where it isn't known"); off();
    const n = p.n.captured; await new Promise(r => setImmediate(r)); assert.equal(p.n.captured, n);
  }
});

test("plain rows: a wrapped address is one whole link, and one that may be cut is none", () => {
  const url = `https://accounts.example.com/auth?client=${"a".repeat(70)}`, wrapped = [url.slice(0, 40), url.slice(40, 80), url.slice(80)];
  const shown = (lines: string[]) => { const s = screenOf(plainRows(lines), null); return { site: s.site, links: [...new Set(s.rows.flat().flatMap(r => r.u ?? []))] }; };
  assert.deepEqual(shown(["Go to:", ...wrapped, "", "Code: "]), { site: url, links: [url] });
  // Only one row is that wide: the next one may belong to it or not, so nothing is offered.
  assert.deepEqual(shown(["Go to:", wrapped[0]!, "bbb", ""]), { site: null, links: [] });
  assert.deepEqual(shown(["Go to:", "https://example.com/start", "", "Code: "]).links, ["https://example.com/start"], "an empty row ends it");
  assert.deepEqual(shown(["https://example.com/number/1", "https://example.com/number/2"]).links.length, 2, "a list of addresses stays a list");
  assert.deepEqual(shown(["see https://example.com/a now, it is the longest", "next"]).links, ["https://example.com/a"]);
});

test("once it ended, nothing of a sign-in is left: only the rows above its address, and none for a command that is one", () => {
  const url = "https://accounts.example.com/o/oauth2/auth?state=made-up", lines = ["$ make deploy", "Applying 3 changes", "", url, "Enter the code: 4/made-up", "Error: refused"];
  const at = (l: string[]) => screenOf(l.map(x => row(x)), null).rows, text = (rows: Row[]) => rows.map(r => r.map(x => x.t).join(""));
  const sign = signInSeen(null, at(lines), 0); assert.equal(sign, url);
  assert.deepEqual(text(at(lines).slice(0, keptRows(at(lines), sign))), ["$ make deploy", "Applying 3 changes"]);
  const pushed = screenChange(null, screenOf(lines.map(x => row(x)), null), sign)!; assert.deepEqual([pushed.keep, pushed.sign], [2, true], "every push says it, so no card judges it");
  // Its address scrolled away: what is left all came after it, also when another sign-in follows.
  const later = at([...lines.slice(4), "https://login.example.com/device", "Code: "]), still = signInSeen(sign, later, 4);
  assert.equal(still, url); assert.equal(keptRows(later, still), 0);
  // The address was still being printed at the first look.
  assert.equal(signInSeen(signInSeen(null, at([url.slice(0, 40)]), 0), at([url]), 0), url);
  const plain = at(["Preview: https://preview.example.net/checkout", "Error: 1 test failed"]);
  assert.equal(signInSeen(null, plain, 0), null); assert.equal(keptRows(plain, null), 2, "any other address changes nothing");
  assert.deepEqual(["gcloud auth login --no-browser", "aws sso login", "gh auth login", "git commit -m 'fix login'", "make deploy"].map(isSignIn), [true, true, true, false, false]);
});

test("the worker is told once that a terminal showed a sign-in", async t => {
  const p = fakePaseo(), told: string[] = [], s = new TerminalScreens(p.connect, async () => Fake, id => { told.push(id); }), a = card(); t.after(() => s.stop());
  s.serve("t1", a.push); await until(() => p.live.size === 1 && a.events.length > 0, "drawn"); assert.deepEqual(told, []);
  p.print("https://accounts.example.com/login?state=made-up "); await until(() => told.length > 0, "told"); p.print("more"); await until(() => /more/.test(a.text()), "and goes on"); assert.deepEqual(told, ["t1"]);
});

test("Paseo 0.23's screen, written out as terminal text: rows, looks and the cursor", () => {
  const e = "\x1b[";
  // Recorded from libghostty-vt 1.1.0.
  assert.deepEqual(replayRows(`${e}?7l${e}3g${e}Hab${e}0m${e}38;5;1mcdef${e}0m\r\n${e}0m${e}38;5;1mgh${e}0m\r\n${e}0m${e}1m${e}38;2;1;2;3m${e}48;5;200mX${e}0m${e}7mY${e}0m 漢\r\n字漢字\r\n$ ${e}4;3H${e}0m`), {
    rows: [[{ t: "ab" }, { t: "cdef", f: 1 }], [{ t: "gh", f: 1 }], [{ t: "X", f: "#010203", b: "#ff00d7", s: 1 }, { t: "Y", f: "back", b: "text" }, { t: " 漢" }], [{ t: "字漢字" }], [{ t: "$ " }]], cursor: [4, 3] });
  assert.deepEqual(replayRows(`${e}?7l${e}3g${e}Habcd\r\n\r\n${e}1;4Hd${e}0m`), { rows: [[{ t: "abcd" }], [], []], cursor: [1, 5] }, "a full row: the cursor waits behind its last letter");
  assert.deepEqual(replayRows(`${e}?25l${e}3g${e}Hbehind\r\n${e}2;2H${e}0m${e}?1049h${e}3g${e}H\r\n${e}1CALT\r\n${e}2;4HT${e}0m`), { rows: [[], [{ t: " ALT" }], []], cursor: [2, 5] }, "a full-screen program covers what was there");
  assert.deepEqual(replayRows(`${e}H${e}8mhush${e}0m\x1b]8;;https://docs.example.com\x1b\\docs\x1b]8;;\x1b\\${e}1;9H`).rows, [[{ t: "    docs" }]]);
});
