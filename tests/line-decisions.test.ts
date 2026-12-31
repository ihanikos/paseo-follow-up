import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DEVELOPER } from "../shared/actor";
import { ASSISTANT_KEY } from "../shared/model";
import { slackSendInputSchema, slackSendRpc, telegramSendInputSchema, telegramSendRpc } from "../shared/contracts";
import { decisionReport } from "../shared/decision-report";
import { ChannelDecisions, DECISIONS_FILE, type Button, type DecisionQuestion, type DecisionText } from "../server/telegram-decisions";
import { BUTTON_MAX, buttonLabels, namesOption, parts, recommendedIn, SENT_TEXT_MAX, sendRefused, sideBySide, startsWithTitle } from "../server/line-decision";
import { messageBlocks, SlackInbound } from "../server/slack-inbound";
import { TelegramInbound } from "../server/telegram-inbound";
import { slackText } from "../server/slack-text";
import { botText } from "../server/telegram-text";
import { heldFixture } from "./support/held-plans";
import { fileTempDir, tempDir } from "./support/store-temp-dir";

// decisions-a-person-can-read: one message per decision, short buttons, and what isn't needed to choose stands behind a
// button. On Slack and Telegram alike. Every name, word and number here is invented.

type T = { after(fn: () => unknown): void };
const LINES: [string, DecisionText][] = [["telegram", botText], ["slack", slackText]];
const EXPORT: DecisionQuestion = { id: "Q1", title: "Which export format?", question: "CSV or JSON?", options: [{ letter: "A", label: "CSV" }, { letter: "B", label: "JSON" }], recommend: "B" };
const INVOICES: DecisionQuestion = { id: "Q1", title: "Resend the invoices", question: "Now or tonight?", options: [{ letter: "A", label: "Now" }, { letter: "B", label: "Tonight" }] };
const LOGO: DecisionQuestion = { id: "Q4", title: "The old logo", question: "Keep it?", options: [{ letter: "A", label: "Keep it" }, { letter: "B", label: "Take it out" }] };
const COMMAND = "Hi Dana,\n\n  run `make menu` & send *all* of <menu.txt>.\n\n@channel thanks!";

type Sent = { text: string; key: string; to: string | null | undefined; buttons: Button[][]; plain: boolean };
/** One line with its store on disk; `make` is the worker after a restart. `world` is what Follow-up holds of the questions. */
async function line(t: T, channel: string, text: DecisionText, over: { shown?: (words: string) => Promise<string | null>; send?: (key: string) => void; directory?: string; longest?: number; piece?: number; notes?: string[] } = {}) {
  const directory = over.directory ?? await tempDir(t, "line-decisions-");
  const sent: Sent[] = [], edits: { id: string; text: string; buttons: string[] }[] = [], answers: string[] = [], ids = new Map<string, string>();
  const f = { newest: null as string | null, world: new Map<string, DecisionQuestion>(), shown: over.shown ?? (async (words: string) => words) as (words: string) => Promise<string | null>, send: over.send, /** As both lines do it: what went comes back, and `after` is what happens before it is shown. */ after: null as (() => void) | null };
  const make = () => new ChannelDecisions<string>({
    directory, channel, text, bot: async () => "bot", cards: async () => [], name: async () => "acme", shown: words => f.shown(words),
    ...(channel === "slack" ? { threadOf: (r, id) => r.replyTo ?? id, newest: async () => f.newest } : {}), ...(over.longest ? { longest: over.longest } : {}), ...(over.piece ? { piece: over.piece } : {}),
    question: async (ws, id) => f.world.get(`${ws}/${id}`) ?? null,
    send: async (route, words, key, _by, buttons, _pictures, plain) => {
      f.send?.(key);
      if (ids.has(key)) return { id: ids.get(key)!, before: true };
      if (await f.shown(words) === null) return null;
      sent.push({ text: words, key, to: route.replyTo, buttons, plain: !!plain }); ids.set(key, `m${sent.length}`); f.newest = `m${sent.length}`;
      if (!f.after) return `m${sent.length}`;
      const read = { text: (await f.shown(words))!, labels: (await Promise.all(buttons.flat().map(async b => ({ text: await f.shown(b.text), data: b.data })))).flatMap(l => l.text === null ? [] : [{ text: l.text, data: l.data }]) };
      f.after();
      return { id: `m${sent.length}`, notes: over.notes, read };
    },
    edit: async (_c, id, words, buttons) => { edits.push({ id, text: words, buttons: (buttons ?? []).flat().map(b => b.text) }); },
    answer: async (ws, id, choice) => { answers.push(`${ws}/${id}/${choice}`); },
  });
  const item = (ws: string, q: DecisionQuestion, words?: string) => { f.world.set(`${ws}/${q.id}`, q); return { workspaceId: ws, questionId: q.id, question: q, ...(words ? { text: words } : {}) }; };
  return { d: make(), make, sent, edits, answers, f, item, directory };
}
const route = { chatId: "c1", bot: "bot", replyTo: "root" };
const labels = (s: Sent) => s.buttons.map(row => row.map(b => b.text));
const button = (s: Sent, label: RegExp) => s.buttons.flat().find(b => label.test(b.text))!.data;
/** An empty line between what explains and the options, as it goes out. */
const apart = (words: string) => words.replace("\nA.", "\n\nA.");
const THREE = ["The export can go out in two formats.\nA. CSV\nB. JSON", "The March invoices didn't arrive.\nA. Now\nB. Tonight", "The old logo is still on the login page.\nA. Keep it\nB. Take it out"] as const;

/** The three as they are read there: what each asks on top, in bold, and the pick in words. */
const said = (text: DecisionText) => [`${text.asks(EXPORT.title)}\n\n${apart(THREE[0])} (Recommended)`, `${text.asks(INVOICES.title)}\n\n${apart(THREE[1])}`, `${text.asks(LOGO.title)}\n\n${apart(THREE[2])}`] as const;

// ---------- the words, the letters and the buttons ----------

test("the buttons of one decision look alike: every label when all are short, else letters alone, never cut", () => {
  const of = (...labels: string[]) => buttonLabels(labels.map((label, i) => ({ letter: "ABC"[i]!, label })));
  assert.deepEqual(of("Now", "Tonight"), ["A. Now", "B. Tonight"]);
  assert.deepEqual(of("Resend them now", "Wait until every address is checked"), ["A", "B"]);
  for (let n = 1; n < 60; n++) { const label = "x".repeat(n); assert.deepEqual(of("Now", label), n > BUTTON_MAX - 3 ? ["A", "B"] : ["A. Now", `B. ${label}`]); }
});

test("the recommended option's own line says so once, inside its markup, and one named only in passing has no line", () => {
  const at = (words: string, letter = "B") => recommendedIn(words, letter, ["A", "B"]);
  assert.equal(at("Two ways:\nA. CSV\nB. JSON. It keeps the types.\nBoth are quick."), "Two ways:\nA. CSV\nB. JSON. It keeps the types. (Recommended)\nBoth are quick.");
  assert.equal(at("*B.* JSON"), "*B.* JSON (Recommended)"); assert.equal(at("(B) JSON"), "(B) JSON (Recommended)");
  assert.equal(at("<blockquote>A. CSV\n<b>B. JSON</b></blockquote>"), "<blockquote>A. CSV\n<b>B. JSON (Recommended)</b></blockquote>");
  for (const words of ["B. JSON (Recommended)", "B. JSON, recommended by the agent"]) assert.equal(at(words), words);
  assert.equal(at("B. JSON, not recommended for Excel"), "B. JSON, not recommended for Excel (Recommended)");
  for (const words of ["CSV (A) or JSON (B)?", "(A) or (B)?", "A) CSV or B) JSON", "(A) CSV or (B) JSON", "Plan B is JSON"]) for (const letter of ["A", "B"]) assert.equal(at(words, letter), null, words);
});

test("the title is left out only when the words start with it", () => {
  for (const words of ["Which export format?", "*Which export format?*\nCSV or JSON.", "which  export format: CSV or JSON"]) assert.equal(startsWithTitle(words, "Which export format?"), true, words);
  for (const words of ["CSV or JSON? Which export format?", "Which export formats do you want?", "Which export format is a question for you.", "Which export"]) assert.equal(startsWithTitle(words, "Which export format?"), false, words);
});

test("an option counts as named only where the words clearly say its letter", () => {
  for (const words of ["A. CSV", "x\nA) CSV", "*A.* CSV", "<b>A.</b> CSV", "- A: CSV", "> A. CSV", "A - CSV", "CSV (A) or JSON (B)", "`A.` CSV", "\u2022 A. CSV", "Keep it (A)\nor not (B)", "A) CSV B)"]) assert.equal(namesOption(words, "A"), true, words);
  for (const words of ["A new export", "Plan A is CSV", "CSV or JSON?", "B. JSON", "A.", "A-team decides", "Vitamin A. Or not", "KA) x", "A)\nB)", "(A) (B)", "Pick:\n(A)\n(B)", "A) B) JSON"]) assert.equal(namesOption(words, "A"), false, words);
});

test("short buttons stand side by side, long ones under each other, and none is lost", () => {
  const rows = (...texts: string[]) => sideBySide(texts.map(text => ({ text }))).map(r => r.map(b => b.text));
  assert.deepEqual(rows("A", "B", "C"), [["A", "B", "C"]]);
  assert.deepEqual(rows("A. Now", "B. Tonight"), [["A. Now", "B. Tonight"]]);
  assert.deepEqual(rows("A. Start 1 workspace", "B. Not now"), [["A. Start 1 workspace"], ["B. Not now"]]);
  assert.deepEqual(rows(..."ABCDEFG").flat(), [..."ABCDEFG"]);
});

test("a long text is split at line ends and all of it is there, an emoji never in two", () => {
  const text = Array.from({ length: 90 }, (_, i) => `Step ${i}: keep the totals of page ${i}.`).join("\n");
  const some = parts(text, 500);
  assert.ok(some.length > 5 && some.every(p => p.length <= 500));
  assert.equal(some.join("\n"), text);
  for (const lead of ["", "x"]) { const cut = parts(lead + "\u{1F680}".repeat(75), 37); assert.equal(cut.join(""), lead + "\u{1F680}".repeat(75)); for (const p of cut) assert.doesNotMatch(p, /\p{Cs}/u); }
});

test("slack: the recommended option's button has the primary style, and what a button shows is in a row of its own", () => {
  const rows = messageBlocks("x", [{ text: "A", data: "qa:t1:A" }, { text: "B", data: "qa:t1:B", primary: true }, { text: "Show the text to copy", data: "qs:t1:t" }]).slice(1) as { elements: { style?: string }[] }[];
  assert.deepEqual(rows.map(r => r.elements.map(e => e.style)), [[undefined, "primary"], [undefined]]);
});

for (const [channel, text] of LINES) {
  test(`${channel}: the options the words don't name get a line, with the letter`, async t => {
    const { d, sent, item } = await line(t, channel, text);
    await d.put(route, "a1", "Which format do you want for <i>all</i> of it?".replace(/<\/?i>/g, channel === "slack" ? "_" : "$&"), "k1", [item("ws-a", { ...EXPORT, options: [{ letter: "A", label: "CSV, one file & small" }, { letter: "B", label: "JSON" }] })]);
    assert.match(sent[0]!.text, /\?\n\nA\. CSV, one file &amp; small\nB\. JSON \(Recommended\)$/);
    await d.put(route, "a1", "Two ways:\nA. CSV\nThe other keeps the types.", "k2", [item("ws-b", EXPORT)]);
    assert.match(sent[1]!.text, /types\.\n\nB\. JSON \(Recommended\)$/, "only the one that is missing");
    assert.deepEqual(sent[1]!.buttons.flat().map(b => !!b.primary), [false, true]);
    assert.deepEqual(labels(sent[1]!), [["A. CSV", "B. JSON"]]);
    await d.put(route, "a1", "CSV (A) or JSON (B)?", "k3", [item("ws-c", EXPORT)]);
    assert.match(sent[2]!.text, /\(B\)\?\n\nA\. CSV\nB\. JSON \(Recommended\)$/, "named in passing: the pick still says so, in a line of its own");
  });

  test(`${channel}: a decision starts with what it asks, in bold, unless its words do, and keeps it once answered`, async t => {
    const { d, sent, edits, item } = await line(t, channel, text), q = { ...EXPORT, title: "Send *.csv\nor <json>?" };
    await d.put(route, "a1", "Two ways.\nA. CSV\nB. JSON", "k1", [item("ws-a", q)]);
    const top = channel === "slack" ? "*Send \u2217.csv or &lt;json&gt;?*" : "<b>Send *.csv or &lt;json&gt;?</b>";
    assert.equal(sent[0]!.text, `${top}\n\nTwo ways.\n\nA. CSV\nB. JSON (Recommended)`);
    await d.press("c1", button(sent[0]!, /^A/)); assert.ok(edits[0]!.text.startsWith(`${top}\n\nTwo ways.`));
    await d.put(route, "a1", "Which export format?\nA. CSV\nB. JSON", "k2", [item("ws-b", EXPORT)]);
    assert.equal(sent[1]!.text, "Which export format?\n\nA. CSV\nB. JSON (Recommended)");
  });

  test(`${channel}: one label too long for a button makes all of that decision's buttons letters`, async t => {
    const { d, sent, item } = await line(t, channel, text);
    await d.put(route, "a1", "x", "k1", [item("ws-a", { ...INVOICES, options: [{ letter: "A", label: "Now" }, { letter: "B", label: "Once every address has been checked" }], recommend: "B", text: "Hi." })]);
    assert.deepEqual(labels(sent[0]!), [["A", "B"], ["Show the text to copy"]]);
    assert.match(sent[0]!.text, /\nA\. Now\nB\. Once every address has been checked \(Recommended\)$/);
  });

  // ---------- one decision, one message ----------

  test(`${channel}: three decisions are three messages in order, each with its own words and buttons, after one opening line`, async t => {
    const { d, sent, answers, edits, item } = await line(t, channel, text);
    const r = await d.put(route, "a1", "Three things from today.", "k1", [item("ws-a", EXPORT, THREE[0]), item("ws-b", INVOICES, THREE[1]), item("ws-c", LOGO, THREE[2])]);
    assert.deepEqual(sent.map(s => s.text), ["Three things from today.", ...said(text)]);
    assert.deepEqual(sent.map(s => [s.to, s.buttons.flat().length]), [["root", 0], ["root", 2], ["root", 2], ["root", 2]]);
    for (const title of [EXPORT.title, INVOICES.title, LOGO.title]) assert.equal(sent.filter(s => s.text.includes(text.asks(title))).length, 1, "each title on its own message only");
    assert.equal(r!.id, "m2");
    assert.equal(r!.messages.length, 4);
    assert.equal(r!.messages[2], `${text.read(said(text)[1])}\n\n[A. Now] [B. Tonight]`);
    assert.match(r!.messages[1]!, channel === "slack" ? /\n\n\[A\. CSV\] \[B\. JSON \(highlighted\)\]$/ : /\n\n\[A\. CSV\] \[B\. JSON\]$/);
    await d.press("c1", button(sent[2]!, /Tonight/));
    assert.deepEqual(answers, ["ws-b/Q1/B"]);
    assert.deepEqual(edits.map(e => [e.id, e.text.startsWith(`${said(text)[1]}\n\nYou chose`), e.buttons]), [["m3", true, []]], "only its own message changes");
    const again = await d.put(route, "a1", "Three things from today.", "k1", [item("ws-a", EXPORT, THREE[0]), item("ws-b", INVOICES, THREE[1]), item("ws-c", LOGO, THREE[2])]);
    assert.equal(sent.length, 4); assert.equal(again!.duplicate, true);
    assert.equal((await d.put(route, "a1", THREE[2], "k1", [item("ws-c", LOGO)]))!.duplicate, true, "one of them alone under that key too"); assert.equal(sent.length, 4);
    assert.deepEqual([again!.messages, again!.sent, again!.id], [[], true, "m2"], "it went before, and nothing is said to have gone now");
  });

  test(`${channel}: the second message fails: the first stays answerable, the error says so, and the same key sends only the rest`, async t => {
    let fails = "ws-b"; const l = await line(t, channel, text, { send: key => { if (fails && key.includes(fails)) throw new Error("no network"); } });
    const items = [l.item("ws-a", EXPORT, THREE[0]), l.item("ws-b", INVOICES, THREE[1]), l.item("ws-c", LOGO, THREE[2])];
    await assert.rejects(l.d.put(route, "a1", "Three things.", "k1", items), /^Error: Q1 in ws-a went out, with buttons that work\. The rest didn't: no network Send it again with the same key/);
    assert.deepEqual(l.sent.map(s => s.text), ["Three things.", said(text)[0]]);
    await l.d.press("c1", button(l.sent[1]!, /CSV/));
    assert.deepEqual(l.answers, ["ws-a/Q1/A"]);
    fails = "";
    const r = await l.make().put(route, "a1", "Three things.", "k1", [{ ...items[0]!, question: { ...EXPORT, answer: { choice: "A" } } }, items[1]!, { ...items[2]!, question: { ...LOGO, closed: { reason: "gone" } } }]);
    assert.deepEqual(l.sent.map(s => s.text), ["Three things.", said(text)[0], said(text)[1]], "after a restart too, and nothing twice");
    assert.deepEqual([r!.duplicate, r!.notSent], [undefined, ["Q4 in ws-c is closed."]], "one that closed meanwhile is said, not sent");
    assert.deepEqual([r!.before, r!.messages], [["Q1 in ws-a"], [`${text.read(said(text)[1])}\n\n[A. Now] [B. Tonight]`]], "what went before is named, and only what goes now is shown");
  });

  test(`${channel}: the contract names everything a send answers`, () => {
    const went = { sent: true, ...(channel === "slack" ? { ts: null } : { messageId: null }), messages: ["Three things."], before: ["Q1 in ws-a"], notSent: ["Q4 in ws-c is closed."] };
    assert.deepEqual((channel === "slack" ? slackSendRpc : telegramSendRpc).output.parse(went), went);
  });

  test(`${channel}: Paseo dies between two sends, before the first was saved: the next try sends each once`, async t => {
    const l = await line(t, channel, text), items = [l.item("ws-a", EXPORT, THREE[0]), l.item("ws-b", INVOICES, THREE[1])];
    (l.d as unknown as { keep: () => Promise<void> }).keep = async () => { throw new Error("gone"); };
    await assert.rejects(l.d.put(route, "a1", "", "k1", items), /gone/);
    const next = l.make(); await next.put(route, "a1", "", "k1", items);
    assert.deepEqual(l.sent.map(s => s.text), said(text).slice(0, 2));
    for (const s of l.sent) await next.press("c1", button(s, /^A/));
    assert.deepEqual(l.answers, ["ws-a/Q1/A", "ws-b/Q1/A"]);
  });

  test(`${channel}: one that isn't open stops them all before anything goes, and so does one too long for the line`, async t => {
    const { d, sent, item } = await line(t, channel, text, { longest: 700 });
    await assert.rejects(d.put(route, "a1", "Two.", "k1", [item("ws-a", EXPORT, THREE[0]), item("ws-b", { ...INVOICES, closed: {} }, THREE[1])]), /Nothing was sent: Q1 in ws-b is closed/);
    await assert.rejects(d.put(route, "a1", "Two.", "k1", [item("ws-a", EXPORT, THREE[0]), item("ws-b", INVOICES, "word ".repeat(130))]), /Nothing was sent: the message for Q1 in ws-b is longer than this line takes/);
    assert.equal(sent.length, 0);
  });

  test(`${channel}: the opening line went and the redaction holds every decision back: something was sent`, async t => {
    const l = await line(t, channel, text, { shown: async words => /export|March/.test(words) ? null : words });
    const items = [l.item("ws-a", EXPORT, THREE[0]), l.item("ws-b", INVOICES, THREE[1])];
    const dry = await l.d.put(route, "a1", "Two things.", "k1", items, { dry: true }), r = await l.d.put(route, "a1", "Two things.", "k1", items);
    assert.deepEqual([dry!.sent, r!.sent, r!.id, r!.messages, r!.notSent!.length], [false, true, null, ["Two things."], 2]);
    const again = await l.make().put(route, "a1", "Two things.", "k1", items);
    assert.deepEqual([l.sent.length, again!.sent, again!.messages], [1, true, []], "the same key doesn't say it again");
  });

  test(`${channel}: the sender sees the buttons as they went out: a label the redaction changed, and none it dropped`, async t => {
    const l = await line(t, channel, text, { shown: async words => words === "B. Tonight" ? null : words.replaceAll("Now", "[hidden]") });
    const r = await l.d.put(route, "a1", "When?", "k1", [l.item("ws-b", INVOICES)]);
    assert.match(r!.messages[0]!, /\n\n\[A\. \[hidden\]\]$/);
  });

  test(`${channel}: the sender sees what went, not what the rules of a moment later would make of it`, async t => {
    const note = "(1 picture couldn't be sent: [hidden].png can't be read)", l = await line(t, channel, text, { notes: [note] });
    const before = async (words: string) => words === "B. Tonight" ? null : words.replaceAll("Now", "[hidden]");
    for (const [i, later] of [async () => null, async (words: string) => words.replace(/invoices|hidden|couldn't/g, "[gone]")].entries()) {
      l.f.shown = before; l.f.after = () => { l.f.shown = later; };
      const r = await l.d.put(route, "a1", "", `k${i}`, [l.item(`ws-${i}`, INVOICES, "The invoices.")]);
      assert.equal(r!.messages[0], `${note}\n\n${text.read(l.sent.at(-1)!.text).trimEnd().replaceAll("Now", "[hidden]")}\n\n[A. [hidden]]`);
    }
    l.f.shown = before; l.f.after = () => { l.f.shown = async () => null; };
    const r = await l.d.put(route, "a1", "Two things, Now.", "k9", [l.item("ws-8", INVOICES, "One."), l.item("ws-9", LOGO, "Two.")]);
    assert.equal(r!.messages[0], "Two things, [hidden].", "the opening line too");
  });

  test(`${channel}: a dry run gives the same messages, and sends and keeps nothing`, async t => {
    const { d, sent, item, directory } = await line(t, channel, text);
    const items = [item("ws-a", { ...EXPORT, text: COMMAND }, THREE[0]), item("ws-b", INVOICES, THREE[1])];
    const dry = await d.put(route, "a1", "Two things.", "k1", items, { dry: true });
    assert.equal(sent.length, 0); await assert.rejects(readFile(join(directory, DECISIONS_FILE)), /ENOENT/);
    const real = await d.put(route, "a1", "Two things.", "k1", items);
    assert.deepEqual(dry!.messages, real!.messages); assert.equal(dry!.id, null); assert.equal(real!.duplicate, undefined);
    assert.ok(dry!.messages[1]!.endsWith(`[Show the text to copy]\n\n[Show the text to copy] shows:\nThe text to copy, for "Which export format?":\n${COMMAND}`), dry!.messages[1]);
  });

  // ---------- the text to paste ----------

  test(`${channel}: a text to paste is never posted by itself; a press shows it once, alone and exactly as it is`, async t => {
    const { d, make, sent, answers, item, f } = await line(t, channel, text);
    await d.put(route, "a1", THREE[0], "k1", [item("ws-a", { ...EXPORT, text: COMMAND })]);
    assert.equal(sent.length, 1); assert.doesNotMatch(sent[0]!.text, /Dana|In Paseo/);
    assert.deepEqual(labels(sent[0]!).at(-1), ["Show the text to copy"]);
    const press = button(sent[0]!, /Show the text/);
    assert.equal(await d.press("c1", press), null);
    assert.equal(sent.length, 3);
    assert.equal(text.read(sent[1]!.text), 'The text to copy, for "Which export format?":');
    assert.equal(text.copied(sent[2]!.text), COMMAND);
    assert.deepEqual(sent.slice(1).map(s => [s.to, s.plain, s.buttons.length]), [[channel === "slack" ? "root" : "m1", false, 0], [channel === "slack" ? "root" : "m1", true, 0]]);
    assert.match(await d.press("c1", press) ?? "", /here already/); assert.match(await make().press("c1", press) ?? "", /here already/, "after a restart too");
    assert.equal(sent.length, 3); assert.deepEqual(answers, [], "it answers nothing");
    // A letter still counts after it: what was shown is about this decision.
    const at = channel === "slack" ? "root" : "m1";
    assert.equal(await d.claims("c1", at, "b"), true); await d.typed("c1", at, "b"); assert.deepEqual(answers, ["ws-a/Q1/B"]);
    assert.match(await d.press("c1", press) ?? "", /^Already answered\. It is on its card/);
    if (channel === "slack") { await d.put(route, "a1", THREE[1], "k2", [item("ws-b", INVOICES)]); f.newest = "other"; assert.equal(await d.claims("c1", "root", "a"), false, "something else was said since"); }
  });

  test(`${channel}: the line over the text went and the text didn't: the next press sends only the text`, async t => {
    let fails = true; const { d, sent, item } = await line(t, channel, text, { send: key => { if (fails && key.startsWith("show:") && key.endsWith(":1")) throw new Error("no network"); } });
    await d.put(route, "a1", THREE[0], "k1", [item("ws-a", { ...EXPORT, text: COMMAND })]);
    const press = button(sent[0]!, /Show/);
    assert.match(await d.press("c1", press) ?? "", /couldn't be sent\. Press the button again/); assert.equal(sent.length, 2);
    fails = false; assert.equal(await d.press("c1", press), null);
    assert.deepEqual(sent.slice(1).map(s => text.copied(s.text)), [text.copied(sent[1]!.text), COMMAND]);
  });

  test(`${channel}: a press that can't show it says why: closed, answered in Paseo, gone, too long, held back; a stranger's gets nothing`, async t => {
    const { d, sent, item, f } = await line(t, channel, text, { piece: 40 }), q = { ...EXPORT, text: "Short." };
    await d.put(route, "a1", THREE[0], "k1", [item("ws-a", q)]);
    const press = button(sent[0]!, /Show/), now = (x: DecisionQuestion) => { f.world.set("ws-a/Q1", x); return d.press("c1", press); };
    assert.match(await now({ ...q, closed: {} }) ?? "", /question is closed/); assert.match(await now({ ...q, answer: { choice: "A" } }) ?? "", /Already answered/);
    assert.match(await now({ ...q, text: undefined }) ?? "", /has changed since/); assert.match(await now({ ...q, text: "x".repeat(41) }) ?? "", /can't be shown here\. Open its card/);
    f.shown = async () => null; assert.match(await now(q) ?? "", /can't be shown here/); f.shown = async w => w;
    f.world.delete("ws-a/Q1"); assert.match(await d.press("c1", press) ?? "", /closed/);
    assert.equal(await d.press("c2", press), null); assert.equal(await d.press("c1", press.replace(/t$/, "A")), null, "nothing is told there");
    assert.equal(sent.length, 1);
    await now(q); await now({ ...q, text: "Another." });
    assert.deepEqual(sent.map(s => s.text).filter(x => !x.includes("Which")), ["Short.", "Another."], "a text that changed is shown anew");
  });

  test(`${channel}: when a part of the text is hidden, the line over it says to copy it from the card`, async t => {
    const { d, sent, item } = await line(t, channel, text, { shown: async w => w.replaceAll("hunter2", "[hidden]") });
    const r = await d.put(route, "a1", THREE[0], "k1", [item("ws-a", { ...EXPORT, text: "login --password hunter2" })]);
    await d.press("c1", button(sent[0]!, /Show/));
    assert.match(text.read(sent[1]!.text), /Part of it is hidden here, so copy it from the card in Paseo:$/);
    assert.match(r!.messages[0]!, /Part of it is hidden here[^]*login --password \[hidden\]$/); assert.doesNotMatch(r!.messages[0]!, /hunter2/);
  });

  // ---------- an option that starts work ----------

  const start = async (t: T, tasks: Record<string, unknown>[][], shown?: (words: string) => Promise<string | null>) => {
    const f = await heldFixture(t), sent: { text: string; buttons: Button[][] }[] = [], w = { shown: shown ?? (async (x: string) => x) as (x: string) => Promise<string | null> };
    const d = new ChannelDecisions<string>({ shown: x => w.shown(x), directory: fileTempDir("line-start-"), channel, text, bot: async () => "bot", cards: async () => [], name: async () => "Assistant", edit: async () => undefined, piece: 600,
      question: async (_ws, id) => await f.question(id) ?? null,
      send: async (_r, words, _k, _by, buttons) => { sent.push({ text: words, buttons }); return `m${sent.length}`; },
      answer: async (ws, id, choice, words, seen) => { await f.parts.engine.answer(ws, id, choice, words, "send", DEVELOPER, [], undefined, undefined, seen); } });
    const options = [];
    for (const of of tasks) options.push({ label: "Yes", approves: await Promise.all(of.map(async x => (await f.plan({ project: "acme/app", ...x })).askPlanId!)) });
    const id = await f.card("Start on it?", [...options, { label: "Not now" }]);
    const put = async () => d.put(route, "a1", "The export page is free.", "k1", [{ workspaceId: ASSISTANT_KEY, questionId: id, question: await f.question(id) }]);
    return { f, d, sent, id, put, w, press: (label: RegExp) => d.press("c1", sent[0]!.buttons.flat().find(b => label.test(b.text))!.data) };
  };
  const LONG = Array.from({ length: 30 }, (_, i) => `- Step ${i}: keep the old <totals> of page ${i} & test them.`).join("\n");

  test(`${channel}: a start is one line; what is told stands whole behind a button, and the press still starts that plan once`, async t => {
    const { f, d, sent, put, press } = await start(t, [[{ title: "Export as CSV", task: LONG }]]);
    const r = await put();
    assert.equal(sent[0]!.text.split("\n")[0], text.asks("Start on it?"));
    assert.equal(text.read(sent[0]!.text).split("\n").slice(2).join("\n").trimEnd(), 'The export page is free.\n\nA. Start 1 workspace in acme/app: "Export as CSV" (Recommended)\nIt also gets instructions from the Assistant.\n\nB. Not now');
    assert.deepEqual(sent[0]!.buttons.map(row => row.map(b => b.text)), [["A. Start 1 workspace"], ["B. Not now"], ["Show its instructions"]]);
    assert.ok(r!.messages[0]!.includes("- Step 29: keep the old <totals> of page 29 & test them."), "the sender sees what stands behind it");
    assert.equal(await press(/Show/), null);
    const told = sent.slice(1).map(s => text.copied(s.text));
    assert.ok(told.length > 1); assert.equal(told.join("\n"), `The instructions if you pick A, for "Start on it?":\n\nIt is told, in the Assistant's words:\n${LONG}`, "whole, without quote marks");
    assert.deepEqual(f.made, [], "looking starts nothing");
    await press(/Start/); await d.press("c1", sent[0]!.buttons[0]![0]!.data); await f.settle();
    assert.equal(f.made.length, 1); assert.match((f.made as { prompt: string }[])[0]!.prompt, /Step 29/);
  });

  test(`${channel}: instructions that fit are one message, and whose words they are stays clear without quote marks`, async t => {
    const { sent, put, press } = await start(t, [[{ title: "Totals", task: "First the totals.\n> as in March\n\nThen the colours." }]]);
    await put(); await press(/^Show its instructions$/);
    assert.equal(sent.length, 2);
    const whole = text.copied(sent[1]!.text);
    assert.ok(whole.startsWith('The instructions if you pick A, for "Start on it?":\n\nIt is told, in the Assistant\'s words:\nFirst the totals.\n> as in March\n\nThen the colours.'), whole);
  });

  test(`${channel}: only what isn't the usual is said under a start, and one without instructions has no button`, async t => {
    const plain = await start(t, [[{ linear_keys: ["ACME-12"] }]]); await plain.put();
    assert.match(text.read(plain.sent[0]!.text), /A\. Start 1 workspace in acme\/app: ACME-12 \(Recommended\)\n+B\. Not now/);
    assert.equal(plain.sent[0]!.buttons.flat().some(b => /Show/.test(b.text)), false);
    const own = await start(t, [[{ linear_keys: ["ACME-12"], base: "release", title: "Footer pass" }], [{ linear_keys: ["ACME-14"], task: "Totals first." }], [{ linear_keys: ["ACME-20"], task: "Colours first." }]]); await own.put();
    assert.match(text.read(own.sent[0]!.text), /ACME-12 \(Recommended\)\nNamed "Footer pass", on a new branch from release\.\n/);
    assert.deepEqual(own.sent[0]!.buttons.flat().map(b => b.text).filter(x => /Show/.test(x)), ["Show B's instructions", "Show C's instructions"]);
  });

  test(`${channel}: every name of several workspaces stands there whole; when they don't fit, the press says to open the card`, async t => {
    const name = (i: number) => `Page ${i}: move the old settings over to the new page, one by one`;
    const some = await start(t, [[0, 1].map(i => ({ title: name(i), task: `Page ${i}.` }))]); await some.put();
    for (const i of [0, 1]) assert.ok(text.read(some.sent[0]!.text).includes(name(i)), name(i));
    const many = structuredClone(await some.f.question(some.id)), one = many.plans![0] as { id: string };
    many.plans = Array.from({ length: 13 }, (_, i) => ({ ...one, id: `${i}-many-plan` }));
    await some.d.put(route, "a1", "x", "k2", [{ workspaceId: ASSISTANT_KEY, questionId: many.id, question: many }]);
    assert.match(some.sent[1]!.text, /A\. Start 13 workspaces.*\nNot all of it fits here, so this button doesn't start it\. Open its card in Paseo\./);
    assert.match(await some.d.press("c1", some.sent[1]!.buttons[0]![0]!.data) ?? "", /^Nothing was done: not all of it is shown here\. Open its card/); await some.f.settle(); assert.deepEqual(some.f.made, []);
    await some.press(/Start 2/); await some.f.settle(); assert.equal((some.f.made as unknown[]).length, 2);
  });

  test(`${channel}: a start whose name, project or instructions are partly hidden isn't started from here`, async t => {
    for (const word of ["Refunds", "acme/app", "release", "totals"]) {
      const s = await start(t, [[{ title: "Refunds page", base: "release", task: "Keep the totals." }]], async w => w.replaceAll(word, "[hidden]")); await s.put();
      assert.match(await s.press(/Start/) ?? "", /^Nothing was done/, word); await s.f.settle(); assert.deepEqual(s.f.made, [], word);
      if (word === "totals") { await s.press(/Show/); assert.match(text.read(s.sent[1]!.text), /Part of it is hidden here, so read it on the card/); }
    }
  });

  test(`${channel}: what is told is only ever the plan the message holds`, async t => {
    const { d, sent, f, id, press } = await start(t, [[{ title: "Refunds page", task: "Keep the totals." }]]), q = structuredClone(await f.question(id));
    (q.plans![0] as { id: string }).id = "another-plan-1";
    await d.put(route, "a1", "x", "k1", [{ workspaceId: ASSISTANT_KEY, questionId: id, question: q }]);
    assert.match(await press(/Show/) ?? "", /has changed since, so this isn't shown/); assert.equal(sent.length, 1);
  });

  // ---------- where Follow-up posts by itself, and what is on disk ----------

  test(`${channel}: one Follow-up posts itself says its title and question once, with the same buttons and nothing before it`, async t => {
    const { d, sent, item, f } = await line(t, channel, text);
    f.world.set("ws-a/Q1", { ...EXPORT, question: "Which export format?", text: COMMAND });
    await d.forward(route, "a1", "ws-a", f.world.get("ws-a/Q1")!);
    assert.equal(sent.length, 1); assert.equal(sent[0]!.text.split("Which export format?").length, 2);
    assert.deepEqual(labels(sent[0]!), [["A. CSV", "B. JSON"], ["Show the text to copy"]]);
    await d.press("c1", button(sent[0]!, /Show/)); assert.equal(text.copied(sent[2]!.text), COMMAND);
    item("ws-b", INVOICES); assert.equal(await d.straight(route, "a1", "ws-b", INVOICES), "sent");
    assert.match(sent[3]!.text, /Straight from/);
  });

  test(`${channel}: a file of the version before works, a message with two decisions in it too, and that version reads a new one`, async t => {
    const directory = await tempDir(t, "line-decisions-old-"), at = Date.now();
    const old = (token: string, ws: string, q: DecisionQuestion, more: object) => ({ token, chatId: "c1", bot: "bot", messageId: "m90", thread: "root", workspaceId: ws, questionId: q.id, agentId: "a1", text: "Two things.\n\n", options: q.options, at, settled: null, title: q.title, recommend: q.recommend ?? null, ...more });
    await writeFile(join(directory, DECISIONS_FILE), JSON.stringify({ version: 1, open: [old("old1", "ws-a", EXPORT, { put: "k0" }), old("old2", "ws-b", INVOICES, { put: "k0" }), old("old3", "ws-c", LOGO, { put: "k9", messageId: "m91", text: "The logo?\n\n" })] }));
    const { d, edits, answers, sent, item } = await line(t, channel, text, { directory });
    assert.match(await d.press("c1", "qa:old2:B") ?? "", /^Sent: B\. Tonight/); assert.match(await d.press("c1", "qa:old3:A") ?? "", /^Sent/);
    assert.deepEqual(answers, ["ws-b/Q1/B", "ws-c/Q4/A"]);
    assert.match(edits[0]!.text, /^Two things\.\n\n1\. Which export format\?\n2\. Resend the invoices: You chose .*B\. Tonight/); assert.deepEqual(edits[0]!.buttons, ["1A. CSV", "1B. JSON (Recommended)"]);
    assert.equal((await d.put(route, "a1", "Two things.", "k0", [item("ws-a", EXPORT, THREE[0]), item("ws-b", INVOICES, THREE[1])]))!.duplicate, true, "sent then, so not again now");
    await d.put(route, "a1", "", "k2", [item("ws-d", { ...EXPORT, text: COMMAND }, THREE[0]), item("ws-e", LOGO, THREE[2])]);
    assert.equal(sent.length, 2);
    const file = JSON.parse(await readFile(join(directory, DECISIONS_FILE), "utf8"));
    assert.equal(file.version, 1);
    // What that version reads of an entry: one decision by its own key, whose words it draws with how it ended.
    for (const x of file.open.slice(3)) { assert.equal(file.open.filter((y: { put: string }) => y.put === x.put).length, 1); for (const k of ["token", "chatId", "bot", "messageId", "workspaceId", "questionId", "agentId", "text", "options", "at"]) assert.ok(x[k] !== undefined, k); assert.match(x.text, /\n\n$/); }
  });
}

// ---------- the real lines ----------

test("slack: a press on Show is the member's only, and the text comes as plain text that mentions and formats nothing", async t => {
  const posts: Record<string, unknown>[] = []; let n = 0; const pressed: string[] = [];
  const api = { postMessage: async (a: Record<string, unknown>) => { posts.push(a); return { channel: "D1", ts: `1700000300.00000${++n}` }; } };
  const inbound = new SlackInbound({ directory: await tempDir(t, "slack-in-"), app: async () => "app1", member: async () => "U1", withApi: async fn => fn(api as never), deliver: async () => undefined, decide: { press: async (_dm, v) => { pressed.push(v); return null; }, claims: async () => false, typed: async () => null } });
  t.after(() => inbound.stop());
  await inbound.greet({ dm: "D1", ts: "1700000200.000001", user: "U1" });
  await inbound.press({ dm: "D1", user: "U2", value: "qs:t1:t", ts: "1", key: "p1" } as never); assert.deepEqual(pressed, []);
  await inbound.press({ dm: "D1", user: "U1", value: "qs:t1:t", ts: "1", key: "p2" } as never); await inbound.press({ dm: "D1", user: "U1", value: "qs:t1:t", ts: "1", key: "p2" } as never);
  assert.deepEqual(pressed, ["qs:t1:t"]);
  const words = "<!channel> <@U1> *all* `x` https://example.com/a\n  :smile: a & b"; posts.length = 0;
  await inbound.reply(slackText.decisionCopy(words), "k", { kind: "assistant" }, "1700000200.000001", [], true);
  assert.deepEqual(posts[0]!.blocks, [{ type: "section", text: { type: "plain_text", text: words, emoji: false } }]);
  assert.equal(posts[0]!.mrkdwn, false); assert.match(posts[0]!.text as string, /^&lt;!channel&gt; &lt;@U1&gt;/);
});

test("telegram: a press on Show reaches the decision, and the text comes back as it went in, without a link preview", async t => {
  const calls: { text: string; o: Record<string, unknown> }[] = []; const pressed: string[] = [];
  const api = { answerCallbackQuery: async () => true, sendMessage: async (_c: number, text: string, o: Record<string, unknown>) => { calls.push({ text, o }); return { message_id: calls.length }; } };
  const inbound = new TelegramInbound({ directory: await tempDir(t, "tg-in-"), withApi: async (fn: (a: never) => unknown) => fn(api as never), deliver: async () => undefined, decide: { press: async (_c: number, d: string) => { pressed.push(d); return null; }, claims: async () => false, typed: async () => null } } as never);
  t.after(() => inbound.stop());
  await inbound.press({ updateId: 5, id: "x", chatId: 7, name: "Dana", data: "qs:t1:A" } as never); assert.deepEqual(pressed, ["qs:t1:A"]);
  const words = "<b>all</b> *x* `y` _z_ https://example.com/a\n  a & b @dana";
  await inbound.reply(7, botText.decisionCopy(words), "k", { kind: "assistant" });
  assert.equal(botText.copied(calls[0]!.text), words); assert.doesNotMatch(calls[0]!.text, /<b>/);
  assert.deepEqual(calls[0]!.o.link_preview_options, { is_disabled: true });
});

// ---------- how they are sent ----------

test("both tools take one decision with the text, or two or three each with its own; anything else is told how", () => {
  const at = (n: number, text?: string) => Array.from({ length: n }, (_, i) => ({ workspaceId: `ws-${i}`, questionId: "Q1", ...(text ? { text } : {}) }));
  for (const [tool, schema] of [["slack_send", slackSendInputSchema], ["telegram_send", telegramSendInputSchema]] as const) {
    // As the call goes: the plain shape, then the worker's own check.
    const go = (x: object) => { const r = schema.safeParse({ key: "k", ...x }); assert.equal(r.success, true, JSON.stringify(x)); return sendRefused(tool, r.data!); };
    for (const x of [{ text: "x", decisions: at(1) }, { decisions: at(2, "x") }, { text: "Two things.", decisions: at(3, "x"), dry_run: true }, { text: "x", dry_run: true }]) assert.equal(go(x), null, JSON.stringify(x));
    for (const x of [{ decisions: at(1) }, { decisions: at(1, "x") }, { text: "x", decisions: at(1, "x") }, { text: "x", decisions: at(2) }, { decisions: [...at(1, "x"), ...at(1)] }, { text: "x", decisions: at(4, "x") }, { text: "x", decisions: [] }, { text: " ", decisions: at(1), dry_run: true }]) {
      assert.ok(go(x)?.startsWith(`${tool}: arguments One decision: text is its words, and decisions is [{ workspaceId, questionId }]; two or 3, the most at once: decisions is [{ workspaceId, questionId, text }, ...], each`), JSON.stringify(x));
    }
    assert.equal(go({ decisions: [...at(1, "x"), ...at(1, "x".repeat(SENT_TEXT_MAX + 1))] }), `${tool}: decisions.1.text One decision's text is at most ${SENT_TEXT_MAX} characters.`);
    assert.match(go({}) ?? "", tool === "slack_send" ? /^slack_send: arguments Send text\.$/ : /^telegram_send: arguments Send text, images or both\.$/);
  }
});

test("the notice about open decisions says how to write them: the most urgent first, three at most, in plain words", () => {
  const item = (id: string) => ({ id, workspaceId: "ws-a", name: "Acme", agentId: "a1", thread: "1700000001.000100", link: null, title: "Which format?", question: "CSV or JSON?", options: [{ letter: "A", label: "CSV" }], recommend: null, links: [], cards: [], hasText: id === "Q1" });
  const one = decisionReport({ line: "slack", items: [item("Q1")] }), four = decisionReport({ line: "slack", items: ["Q1", "Q2", "Q3", "Q4"].map(item) });
  assert.match(one, /each option on a line of its own with its letter/); assert.match(one, /No issue key or PR number without what it is about/); assert.match(one, /which a button under your message shows them/);
  assert.match(one, /decisions: \[\{"workspaceId":"ws-a","questionId":"Q1"\}\]/); assert.doesNotMatch(one, /most urgent|goes just before/);
  assert.match(four, /most urgent first, one to 3 at a time, and the rest once they answered/); assert.match(four, /"questionId":"Q2","text":"its words"/);
});

test("the worker gives both lines the question as it is now, and passes a dry run on", async () => {
  const src = await readFile("index.server.ts", "utf8");
  for (const tool of ["telegram", "slack"]) assert.match(src, new RegExp(`handle\\(rpc\\.${tool}SendRpc, async [^\\n]+\\n[^\\n]*await mustGo\\("${tool}_send"`), "a wrong call is told how before anything is read or sent, a dry run too");
  // What went comes back from the send, for the read-back only: nothing filters it a second time, and no tool answers it raw.
  assert.equal(src.split("const { read, ...went } = await inbound.reply(").length, 3); assert.equal((src + await readFile("server/slack-asks.ts", "utf8")).split("before: !!r.duplicate, read: r.read }").length, 3);
  assert.equal(src.split("question: decisionNow").length, 3); assert.equal(src.split("items, { dry })").length, 3);
});
