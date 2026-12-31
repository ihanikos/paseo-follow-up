/**
 * a-text-beside-a-command-explains-it (invariant 1213): with a command on the card, a text is its explanation, above the
 * command and plain, unless the ask says to send or paste it. Whatever the agent did, the card holds the rule.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { EXPLAINS_NOTE, explains } from "../shared/ask-text";
import { readFile } from "node:fs/promises";
import { QueryClientProvider } from "@tanstack/react-query";
import { testQueryClient } from "./support/query-client";
import { briefSchema } from "../shared/brief";
import { questionSchema, type Question } from "../shared/questions";
import { clock, workspace } from "./fixtures";
import { act, colors, create, createElement, theme, type Rendered, type TestNode } from "./support/render";

const WHY = "Your sign-in on dev-box expired overnight. Run the command, open the link it prints, and paste the code back.", NOTE = "Hi Dana,\n\nThe menu is frozen from Monday.";

test("a text beside a command explains it, unless the ask says to send or paste that text", () => {
  for (const ask of ["Sign in to Acme Cloud, so I can set up the preview", "Sign in, open the link and paste the code back", "Run this command and paste its code here", "Copy the link into your browser", "Turn off the old server", "Deploy, then paste it back"]) assert.equal(explains({ command: "acme login" }, ask), true, ask);
  for (const ask of ["Run the export, then send Dana the note below", "Publish it and paste this into the release page", "Close the shop and post the message in the team channel", "Run it, then reply with the text below", "Send this to Dana after it ran", "Run the import. The note for Dana is below.", "Run it and send Dana\u2019s team this note"]) assert.equal(explains({ command: "acme export" }, ask), false, ask);
  assert.equal(explains({ command: "acme export" }, "Run the export", "Then send Dana the note."), false, "the ask's own context says it"); assert.equal(explains({}, "Tell Dana the menu is frozen"), false, "no command: it is there to be sent");
});

const { QuestionBody } = await import("../client/questions"), { BriefCard } = await import("../client/brief");
const { rpc } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown } };
const words = (n: TestNode | string): string => typeof n === "string" ? n : n.children.map(words).join("\n");
const at = new Date(clock).toISOString(), clients: ReturnType<typeof testQueryClient>[] = []; test.after(() => { for (const c of clients) c.clear(); });
/** What the card says, and whether it has Copy text. */
async function card(el: unknown) {
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } }); clients.push(client); let r!: Rendered;
  await act(async () => { r = create(createElement(QueryClientProvider, { client }, el as never)); });
  try { return { said: words(r.root), copy: r.root.findAll((n: TestNode) => n.type === "Pressable" && /Copy text/.test(words(n))).length > 0 }; } finally { await act(async () => { r.unmount(); }); }
}
const question = (over: object) => { const q = questionSchema.parse({ id: "Q1", title: "Sign in to Acme Cloud", question: "Sign in to Acme Cloud, so I can set up the preview.", askedBy: "main-agent", askedAt: at, mode: "keep-building", need: "action", options: [{ letter: "A", label: "Done", consequence: "Tells the agent it's done." }], ...over });
  return card(createElement(QuestionBody, { workspace: workspace({ questions: [q] }), question: q, theme, now: clock, compact: false } as never)); };
const brief = (over: object) => { const w = workspace({}), b = briefSchema.parse({ id: "brief:a1", source: "agent", kind: "action", ask: "Sign in to Acme Cloud, so I can set up the preview", at, workspaceId: w.id, questionIds: [], decisions: [], moves: [{ kind: "done", label: "Done", prKey: null, url: null, agentId: null }], ...over });
  rpc.reply = name => name === "follow.inbox-brief" ? { brief: b } : null;
  return card(createElement(BriefCard, { item: { data: b }, theme: { colors }, layout: { compact: false }, agentId: "main-agent", deps: { signOff() {}, openNext() {}, openAgent() {}, openPanel() {}, workspace: () => w } } as never)); };

test("both cards: the explanation stands above the command without Copy; a text to send keeps its Copy under it", async () => {
  for (const [name, draw, says] of [["question", question, "question"], ["brief", brief, "ask"]] as const) {
    const why = await draw({ command: "acme auth login", text: WHY }); assert.ok(why.said.indexOf(WHY) >= 0 && why.said.indexOf(WHY) < why.said.indexOf("Copy"), `${name}: above the command`); assert.equal(why.copy, false, name);
    const note = await draw({ command: "acme export", text: NOTE, [says]: "Send Dana the note below once the export ran" }); assert.ok(note.said.indexOf(NOTE.slice(0, 8)) > note.said.indexOf("Copy"), `${name}: under the command`); assert.equal(note.copy, true, name);
    const alone = await draw({ text: NOTE, [says]: "Tell Dana the menu is frozen" }); assert.equal(alone.copy, true, `${name}: no command`);
    // The words of the rule are English; a text asked for by itself keeps its Copy in any language.
    const other = "Env\u00eda a Dana la nota de abajo"; assert.equal((await draw({ command: "acme export", text: NOTE, [says]: other })).copy, false, `${name}: another language, beside a command`); assert.equal((await draw({ text: NOTE, [says]: other })).copy, true, `${name}: another language, by itself`);
  }
});

test("the agent hears it in the reply to its call, from both tools that take a command and a text", async () => {
  assert.match(EXPLAINS_NOTE, /explanation/); assert.match(EXPLAINS_NOTE, /"paste this"/); assert.match(EXPLAINS_NOTE, /by itself, without the command/); assert.ok(EXPLAINS_NOTE.length < 260);
  const server = await readFile(new URL("../index.server.ts", import.meta.url), "utf8"); assert.equal(server.match(/\? EXPLAINS_NOTE : null/g)?.length, 2);
});
