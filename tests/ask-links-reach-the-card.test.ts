import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { foldedLinksNote } from "../shared/one-ask";
import { askQuestion, needsYouQuestions, questionLinksOf } from "../server/questions";
import { validateNeedsYou } from "../shared/brief";
import { QUESTIONS_LINKS_ERROR } from "../shared/one-ask";
import { questionText } from "../shared/questions";
import { clock, workspace } from "./fixtures";
import { tempDir } from "./support/store-temp-dir";

/**
 * 2026-12-18, the developer could not see the picture an ask was about: a needs_you decision carried
 * links:[{label, path}] to a render, and the question card on the phone showed only the options, no picture and no link.
 * A needs_you decision is drawn as the question it makes (one-needs-you-item-per-ask), and that question took the call's
 * context but not its links. Invariant ask-links-reach-the-card.
 */
const MAIN = "main-agent";
const noPr = (ref: string): string => { throw new Error(`no PR ${ref}`); };
const decision = { question: "Which export layout?", options: [{ label: "Wide" }, { label: "Narrow" }], recommend: 0 };

test("a decision needs_you writes carries the call's url and path links on its own question card", () => {
  const w = workspace({ prs: [] });
  const r = needsYouQuestions(w, MAIN, { kind: "decision", ask: "Pick the export layout", decisions: [decision],
    links: [{ label: "Both layouts", path: "renders/layouts.png" }, { label: "Spec", url: "https://example.com/spec" }] }, "work-around", clock, null);
  const q = w.questions.find(x => x.id === r.createdIds[0])!;
  assert.deepEqual(q.links, [{ path: "renders/layouts.png", label: "Both layouts" }, { url: "https://example.com/spec", label: "Spec" }]);
  // The card draws every link the question's text doesn't carry.
  assert.equal(questionText(q.question, q.links).below.length, 2);
});

test("every decision of one call gets the call's links", () => {
  const w = workspace({ prs: [] });
  const r = needsYouQuestions(w, MAIN, { kind: "decision", ask: "Pick the export layout and font", decisions: [decision, { question: "Which font?", options: [{ label: "Serif" }, { label: "Sans" }], recommend: 1 }],
    links: [{ label: "Both layouts", path: "renders/layouts.png" }] }, "work-around", clock, null);
  assert.equal(r.createdIds.length, 2);
  for (const id of r.createdIds) assert.deepEqual(w.questions.find(x => x.id === id)!.links, [{ path: "renders/layouts.png", label: "Both layouts" }]);
});

test("a PR link becomes the question's PR when tracked, and its page's link otherwise", () => {
  const tracked = (key: string) => key === "example/app#142";
  assert.deepEqual(questionLinksOf([{ label: "The PR", pr: "example/app#142" }, { label: "Its base", pr: "example/app#141" }], tracked),
    { links: [{ url: "https://github.com/example/app/pull/141", label: "Its base" }], pr: "example/app#142" });
  assert.deepEqual(questionLinksOf([{ label: "Upstream", pr: "acme/lib#7" }], tracked), { links: [{ url: "https://github.com/acme/lib/pull/7", label: "Upstream" }] });
});

test("a restated decision adds the links its open question lacks, once", () => {
  const w = workspace({ prs: [] });
  askQuestion(w, MAIN, { title: "Which export layout?", question: "Which export layout?", options: [{ letter: "A", label: "Wide" }, { letter: "B", label: "Narrow" }], recommend: "A" }, "work-around", clock);
  const call = { kind: "decision", ask: "Pick the export layout", decisions: [decision], links: [{ label: "Both layouts", path: "renders/layouts.png" }] };
  needsYouQuestions(w, MAIN, call, "work-around", clock, null);
  needsYouQuestions(w, MAIN, call, "work-around", clock, null);
  assert.equal(w.questions.length, 1);
  assert.deepEqual(w.questions[0].links, [{ path: "renders/layouts.png", label: "Both layouts" }]);
});

test("needs_you refuses url and path links beside questions alone, and says where they go", () => {
  assert.throws(() => validateNeedsYou({ ask: "Pick the export layout", kind: "decision", questions: ["Q1"], links: [{ label: "Both layouts", path: "renders/layouts.png" }] } as never, noPr),
    (e: Error) => e.message.includes(QUESTIONS_LINKS_ERROR) || e.message === QUESTIONS_LINKS_ERROR);
  assert.doesNotThrow(() => validateNeedsYou({ ask: "Pick the export layout", kind: "decision", questions: ["Q1"], links: [{ label: "The PR", pr: "#142" }] } as never, () => "example/app#142"));
});

test("a needs_you folded into cards it didn't make says its links aren't shown", () => {
  const src = readFileSync(new URL("../index.server.ts", import.meta.url), "utf8");
  assert.match(src, /noteOf\(\[[\s\S]{0,1200}folded \? FOLDED_CONTEXT_NOTE : null, foldedLinks,/);
  assert.match(foldedLinksNote([{ id: "Q4", via: "ask" }])!, /ask_question links and replaces=\["Q4"\]/);
  const task = foldedLinksNote([{ id: "Q5", via: "task", taskId: "task-1" }])!;
  assert.match(task, /update_obligation id="task-1" status=blocked links=/); assert.doesNotMatch(task, /replaces/);
  assert.match(foldedLinksNote([{ id: "Q5", via: "task", taskId: "task-1" }], { text: "Hi all." })!, /your text isn't on it\. Put it on Q5 with update_obligation id="task-1" status=blocked text="…"\./);
});

test("a linked picture inside the workspace shows as a picture card; outside, the reply says why; a text file stays a path", async t => {
  const { mkdir, writeFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { picturesAsCards, pictureCardId } = await import("../server/ask-pictures");
  const home = await tempDir(t, "ask-pictures-");
  const root = join(home, "acme-app"); await mkdir(join(root, "renders"), { recursive: true });
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  await writeFile(join(root, "renders/layouts.png"), png);
  await writeFile(join(root, "notes.md"), "# Layouts\n");
  await writeFile(join(home, "outside.png"), png);
  const shown: unknown[] = [];
  const cards = { show: async (_w: string, _a: unknown, input: unknown) => { shown.push(input); return {} as never; } };
  const out = await picturesAsCards([
    { label: "Both layouts", path: "renders/layouts.png" }, { label: "Notes", path: "notes.md" },
    { label: "Elsewhere", path: join(home, "outside.png") }, { label: "Spec", url: "https://example.com/spec" },
  ], { cards, workspaceId: "ws-1", author: { agentId: "main-agent", title: null, root } });
  assert.deepEqual(out.links, [{ card: pictureCardId("renders/layouts.png"), label: "Both layouts" }, { label: "Notes", path: "notes.md" }, { label: "Elsewhere", path: join(home, "outside.png") }, { label: "Spec", url: "https://example.com/spec" }]);
  assert.deepEqual(shown, [{ id: pictureCardId("renders/layouts.png"), title: "Both layouts", blocks: [{ type: "media", items: [{ src: "renders/layouts.png" }] }] }]);
  assert.equal(out.shown, true);
  assert.equal(out.notes.length, 1);
  assert.match(out.notes[0], /outside the workspace, so the card shows its path, not the picture/);
});

test("a picture card linked from a question draws at the column's width, on a phone too", async () => {
  const { cardLinkLead, isPictureCard, pictureBox } = await import("../shared/card-view");
  assert.equal(isPictureCard([{ id: "b1", type: "media", items: [{ src: { hash: "a".repeat(64), mime: "image/png", bytes: 1, name: "a.png", path: "a.png" } }] }] as never), true);
  assert.equal(isPictureCard([{ id: "b1", type: "text", md: "hi" }] as never), false);
  assert.deepEqual(pictureBox(358), { width: 358, height: 222 }, "a 390-wide phone's card column");
  assert.deepEqual(pictureBox(1440), { width: 1440, height: 240 }, "a wide column caps the height");
  // The picture drawn above the title row is its only copy: no 48 px thumbnail of the same image beside the title.
  const one = [{ id: "b1", type: "media", items: [{ src: { hash: "a".repeat(64), mime: "image/png", bytes: 1, name: "a.png", path: "a.png" } }] }] as never;
  assert.equal(cardLinkLead(one, "a.png"), "picture");
  assert.equal(cardLinkLead([{ id: "b1", type: "text", md: "hi" }, ...(one as unknown as unknown[])] as never, "a.png"), "thumb");
  assert.equal(cardLinkLead([{ id: "b1", type: "text", md: "hi" }] as never, null), "glyph");
  const link = readFileSync(new URL("../client/card-link.tsx", import.meta.url), "utf8");
  assert.match(link, /lead === "picture" \? null/, "the title row draws no thumbnail under a drawn picture");
  // Every surface that draws a question's context draws its card links (the pill keeps the one-line form).
  const ctx = readFileSync(new URL("../client/question-context.tsx", import.meta.url), "utf8");
  assert.match(ctx, /<CardLinkRow [^>]*dense=\{dense\}/);
});

test("an open question keeps its picture: a new picture at the same path gets a card of its own", async t => {
  const { writeFile } = await import("node:fs/promises");
  const { createHash } = await import("node:crypto");
  const { join } = await import("node:path");
  const { picturesAsCards, pictureCardId } = await import("../server/ask-pictures");
  const root = await tempDir(t, "ask-pictures-");
  const png = (n: number) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, n]);
  const cards = { show: async () => ({}) as never };
  const at = (held: string | null) => ({ cards, workspaceId: "ws-1", author: { agentId: MAIN, title: null, root }, held: () => held });
  await writeFile(join(root, "options.png"), png(2));
  const first = createHash("sha256").update(png(1)).digest("hex"), now = createHash("sha256").update(png(2)).digest("hex");
  const id = async (held: string | null) => ((await picturesAsCards([{ path: "options.png" }], at(held))).links[0] as { card?: string }).card;
  assert.equal(await id(null), pictureCardId("options.png"), "no open question shows it: replaced in place");
  assert.equal(await id(now), pictureCardId("options.png"), "the same picture again: the same card");
  assert.notEqual(await id(first), pictureCardId("options.png"));
});

test("show_card remove and card_action remove both ask cardHeld (its cases: ask-carries-what-it-points-at.test.ts)", () => {
  const src = readFileSync(new URL("../index.server.ts", import.meta.url), "utf8");
  assert.match(src, /action === "remove" && actorOf\(context\)\.kind === "agent" \? cardHeld\(id, w\.questions, await openAsk\(w\)\)/);
  assert.match(src, /input\.remove \? cardHeld\(String\(input\.id\), w\.questions, await openAsk\(w\)\)/);
});

test("a decision names each linked card its line can't send: on Telegram those without pictures, on Slack every one", async t => {
  const { TelegramDecisions } = await import("../server/telegram-decisions");
  const { slackText } = await import("../server/slack-text");
  const shown = [{ id: "plans", title: "Plans, side by side", pictures: false }, { id: "shots", title: "Three layouts", pictures: true }, { id: "other", title: "Not linked", pictures: false }];
  const q = { id: "Q1", title: "Which plan?", question: "Which plan?", options: [{ letter: "A", label: "Small" }], links: [{ card: "plans" }, { card: "shots" }] };
  const say = async (line: object) => {
    const sent: string[] = [];
    const d = new TelegramDecisions<string>({ directory: await tempDir(t, "ask-lines-"), bot: async () => "1", cards: async () => shown, edit: async () => undefined, answer: async () => undefined, name: async () => "acme",
      send: async (_route, text) => { sent.push(text); return "1"; }, ...line });
    assert.equal(await d.forward({ chatId: "5", bot: "1" }, MAIN, "ws-1", q), true);
    return sent[0].match(/In Paseo: .*/g);
  };
  assert.deepEqual(await say({ channel: "slack", text: slackText }), ["In Paseo: *Plans, side by side*", "In Paseo: *Three layouts*"]);
  assert.deepEqual(await say({ pictures: async () => ({ pictures: [], left: [] }) }), ["In Paseo: <b>Plans, side by side</b>"]);
});
