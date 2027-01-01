import test from "node:test";
import assert from "node:assert/strict";
import { coveredBy, saidNoSince } from "../server/their-word";
import { linkOf } from "../shared/link-end";

// the-assistant-acts-on-their-word: a link in their words ends before the punctuation, quotes and brackets behind it. Invented data only.

const KEY = "acme/boats#52", LINK = "https://github.com/acme/boats/pull/52", LAB = "https://gitlab.com/acme/boats/-/merge_requests/52", DOC = "https://docs.example.com/boats/plan";
const known = { workspaces: [], prs: [KEY, "acme/boats#53"] } as never;
const allows = (verb: "merge" | "approve" | "close", ...texts: string[]) => !!coveredBy(texts.map((text, i) => ({ id: `msg_${i}_a`, text, before: "" })) as never, { verb, targets: [{ kind: "pr", key: KEY, name: KEY }] } as never, known)[0]!.by;
const MARKS = ["?", "\u061f", "??", "?!", ".", "!", ":", "...", "\u2026", "?\"", "\"", "'", "\u201d?", "\u2019", ")", ")?", "]", "}?", ",", ";", "**", "`", "*?", "\uff1f"];

test("the link ends before what stands behind it; its own query, page and brackets stay", () => {
  for (const link of [LINK, LAB, DOC, `${LINK}/files`, `${LINK}#discussion_r1`, `${LINK}?w=1`, `${DOC}_(draft)`, `${DOC}?q=[a]`, `${DOC}/`, "https://hi.example.org/wiki/\u0939\u093f\u0928\u094d\u0926\u0940", "https://example.com/cafe\u0301", "https://example.com/\u{20000}\u{20001}", "https://example.com/\u{1f355}"]) for (const mark of ["", ...MARKS]) assert.equal(linkOf(link + mark), link, mark);
  const many = `${LINK}${"?)".repeat(50_000)}`, at = performance.now(); assert.equal(linkOf(many), LINK); assert.ok(performance.now() - at < 2_000);
});

test("a question with a link is a question, an order with a link stays an order", () => {
  for (const verb of ["merge", "approve", "close"] as const) {
    for (const page of ["", "/files", "#discussion_r1", "?w=1"]) {
      const link = `${LINK}${page}`;
      for (const end of ["", ".", "!", ",", "!!"]) assert.ok(allows(verb, `${verb} ${link}${end}`), `${verb} ${page}${end}`);
      for (const text of [`${verb} ${link}?`, `${verb} ${link} ?`, `${verb} ${link}??`, `${verb} ${link}?!`, `${verb} "${link}"?`, `${verb} '${link}'?`, `${verb} \u2018${link}?\u2019`, `${verb} (${link})?`, `${verb} (${link}?)`, `${verb} [${link}]?`, `${verb} <${link}>?`, `${verb} **${link}**?`, `Should I ${verb} ${link}?`, `did you ${verb} ${link}?`, `${verb} ${link}? not yet`]) assert.ok(!allows(verb, text), text);
    }
    for (const text of [`${verb} **${LINK}**`, `${verb} ${LINK}, please`, `${verb} ${LINK}\u2026`, `${verb} ${LINK}:`]) assert.ok(allows(verb, text), text);
    for (const text of [`never ${verb} ${LINK}? and ${verb} it`, `can you ${verb} ${LINK}? not yet`]) assert.ok(!allows(verb, text), text);
  }
});

test("a question with a link takes back an order before it, as any words Follow-up can't read do", () => {
  const other = LINK.replace("52", "53");
  for (const verb of ["merge", "approve", "close"] as const) {
    assert.ok(allows(verb, `${verb} #52`)); assert.ok(allows(verb, `${verb} #52`, `${verb} ${other}`));
    for (const asks of ["should I close", "did you close", "what about"]) for (const more of ["", " something is broken", " the other one still fails", " revert the last commit", " I want to see the other one again"]) {
      const text = `${asks} ${other}?${more}`; assert.ok(!allows(verb, `${verb} #52`, text), text); assert.ok(!allows(verb, `${verb} #52. ${text}`), text);
    }
  }
});

test("a question with a link ends a press that wasn't used yet as its words without the question mark do", () => {
  const ends = (text: string) => saidNoSince([{ id: "msg_1_a", text, before: "" }] as never, { kind: "pr", key: KEY, name: KEY } as never, 0, known);
  for (const text of [`why would you merge ${LINK}?`, `did Dana look at ${LINK}? something is broken`, `don't merge ${LINK}?`]) assert.ok(ends(text), text);
  for (const text of [`${LINK}?`, `thanks for ${LINK}?`, `is ${LINK.replace("52", "53")}? ready`]) assert.ok(!ends(text), text);
});
