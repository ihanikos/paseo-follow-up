import test from "node:test";
import assert from "node:assert/strict";
import { coveredBy, type Act, type Known, type Said, type Target } from "../server/their-word";

// the-assistant-acts-on-their-word: what counts as the developer saying it. Invented data only.

const pr = (n: number, repo = "acme/app"): Target => ({ kind: "pr", key: `${repo}#${n}`, name: `${repo}#${n}` });
const ws = (key: string, name: string): Target => ({ kind: "workspace", key, name });
const KNOWN: Known = {
  workspaces: [{ key: "w1", title: "Refunds export" }, { key: "w2", title: "Search and replace" }, { key: "w3", title: "Login" }, { key: "w4", title: "Login page" }, { key: "w5", title: "Old demo" }, { key: "far:w9", title: "Old demo" }],
  prs: ["acme/app#12", "acme/app#13", "acme/app#14", "acme/app#21", "acme/site#21"],
};
const say = (text: string | string[], before = ""): Said[] => [text].flat().map((t, i) => ({ id: `m${i + 1}`, text: t, before }));
const by = (said: Said[], act: Act) => coveredBy(said, act, KNOWN).map(c => c.by);
const merge = (...n: number[]): Act => ({ verb: "merge", targets: n.map(x => pr(x)) });

test("an instruction with the act's own verb and the name of what it is about counts", () => {
  for (const text of ["merge #12", "Merge #12.", "ok, merge acme/app#12", "please merge PR 12", "can you merge #12?", "go ahead and merge #12 now", "merge https://github.com/acme/app/pull/12", "thanks! merge #12", "merge #12 and tell me when it's done", "land #12 please"])
    assert.deepEqual(by(say(text), merge(12)), ["m1"], text);
  assert.deepEqual(by(say("merge #12, #13 and #14"), merge(12, 13, 14)), ["m1", "m1", "m1"]);
  assert.deepEqual(by(say(["merge #12", "thanks"]), merge(12)), ["m1"], "an earlier message of the same turn");
  assert.deepEqual(by(say(["merge #12", "and #13?", "merge #13"]), merge(12, 13)), ["m1", "m3"]);
});

test("a question, a no, a condition or another verb doesn't", () => {
  for (const text of ["what's new?", "is #12 merged?", "should we merge #12?", "don't merge #12", "merge #12 if Dana agrees", "merge #12, but rename it first", "when Dana is back, merge #12", "Dana said merge #12", "I merged #12", "merge everything except #12", "merge #12's parent", "look at #12", "approve #12", "merge", "merge all the green ones", "merge 12 PRs", "maybe merge #12", "merge the one that blocks #12", "\"merge #12\"", "> merge #12", "the note says `merge #12`", "merge #120"])
    assert.deepEqual(by(say(text), merge(12)), [null], text);
  assert.deepEqual(by(say("merge #12"), { verb: "archive", targets: [pr(12)] }), [null]);
  assert.deepEqual(by(say("merge #12"), merge(12, 13)), ["m1", null], "one PR is that PR");
});

test("a later no takes it back, for what it names or for all; a later yes gives it again", () => {
  assert.deepEqual(by(say(["merge #12 and #13", "wait"]), merge(12, 13)), [null, null]);
  assert.deepEqual(by(say(["merge #12 and #13", "not #13 yet"]), merge(12, 13)), ["m1", null]);
  assert.deepEqual(by(say(["merge #12", "don't archive Login"]), merge(12)), ["m1"], "a no about something else");
  assert.deepEqual(by(say(["merge #12", "no", "ok merge #12"]), merge(12)), ["m3"]);
  assert.deepEqual(by(say("no. merge #13"), merge(12, 13)), [null, "m1"]);
  assert.match(coveredBy(say(["merge #12", "wait, not yet"]), merge(12), KNOWN)[0]!.why, /You wrote "wait, not yet" after that\./);
});

test("when it's ready is not now, and now is not when it's ready", () => {
  const ready: Act = { verb: "merge-when-ready", targets: [pr(12)] };
  for (const text of ["merge #12 when it's ready", "merge #12 once the checks pass", "turn on auto-merge for #12", "merge #12 when it's green", "merge #12 when ready"]) {
    assert.deepEqual(by(say(text), ready), ["m1"], text);
    assert.deepEqual(by(say(text), merge(12)), [null], text);
  }
  assert.deepEqual(by(say("merge #12"), ready), [null]);
});

test("it, them or a yes counts only when the Assistant's last message named exactly that", () => {
  assert.deepEqual(by(say("merge it", "acme/app#12 is green."), merge(12)), ["m1"]);
  assert.deepEqual(by(say("yes", "acme/app#12 is green. Merge it?"), merge(12)), ["m1"]);
  assert.deepEqual(by(say("yes please", "Should I merge #12 and #13?"), merge(12, 13)), ["m1", "m1"]);
  for (const [text, before] of [["merge it", ""], ["merge it", "#12 and #13 are green."], ["merge it", "#13 is green."], ["yes", "#12 is green."], ["yes", "Merge #12, or close it?"], ["yes, but rename it first", "Merge #12?"], ["ok", "Merge #12?"], ["thanks", "Merge #12?"], ["yes. and what about the docs?", "Merge #12?"]] as const)
    assert.deepEqual(by(say(text, before), merge(12)), [null], `${text} after "${before}"`);
  assert.deepEqual(by(say("merge it", "#12 and #13 are green."), merge(12, 13)), [null, null], "it is one");
  assert.deepEqual(by(say("merge them", "#12 and #13 are green."), merge(12, 13)), ["m1", "m1"]);
  assert.deepEqual(by(say("merge them", "#12, #13 and #14 are green."), merge(12, 13)), [null, null], "not all of them");
});

test("a bare yes answers the question that was asked, and only one that offers the act", () => {
  for (const before of ["Shall I merge acme/app#12?", "acme/app#12 is approved. Shall I merge it?", "Want me to merge acme/app#12? The checks are green."])
    assert.deepEqual(by(say("yes", before), merge(12)), ["m1"], before);
  for (const before of ["I won't merge acme/app#12. OK?", "Did you want me to wait before merging acme/app#12?", "Should I not merge acme/app#12?", "I'm merging acme/app#12 tomorrow, right?", "I can merge acme/app#12.", "Merge acme/app#12? Or should I ask Dana?", "Did Dana merge acme/app#12?", "Is it fine that I didn't merge acme/app#12?", "Should Dana merge acme/app#12?", "Is acme/app#12 ready to merge?"])
    assert.deepEqual(by(say("yes", before), merge(12)), [null], before);
});

test("what somebody else asked for, after a colon, is not theirs; a list and marks don't hide their own", () => {
  for (const text of ["Alice asked: merge #12", "Dana: merge #12", "Dana wrote:\nmerge #12", "Dana: it's green. Merge #12.", "From the thread:\n\nlooks good\nmerge #12"]) assert.deepEqual(by(say(text), merge(12)), [null], text);
  for (const text of ["- merge #12\n- close #30", "1. merge #12", "**merge #12**", "merge #12 pls", "merge pr#12", "at 10:30 merge #13. merge #12", "see https://docs.example.com/a. merge #12"]) assert.deepEqual(by(say(text), merge(12)), ["m1"], text);
});

test("a workspace whose title is one of the words here hides nothing", () => {
  const known: Known = { ...KNOWN, workspaces: [{ key: "w1", title: "Merge" }, { key: "w2", title: "Close it" }, { key: "w3", title: "wait" }] };
  assert.deepEqual(coveredBy(say("merge #12"), merge(12), known).map(c => c.by), ["m1"]);
  assert.deepEqual(coveredBy(say(["merge #12", "wait"]), merge(12), known).map(c => c.by), [null]);
  assert.deepEqual(coveredBy(say("archive Merge"), { verb: "archive", targets: [ws("w1", "Merge")] }, known).map(c => c.by), [null], "unsure is a card");
});

test("a name that could be another one is a card: two repositories, two workspaces, another host's", () => {
  assert.deepEqual(by(say("merge #21"), merge(21)), [null]);
  assert.deepEqual(by(say("merge acme/app#21"), merge(21)), ["m1"]);
  assert.deepEqual(by(say("merge acme/site#21"), merge(21)), [null]);
  assert.deepEqual(by(say("merge app#12"), merge(12)), [null], "a repository without its owner");
  assert.deepEqual(coveredBy(say("merge gitlab.acme.dev/web/shop!49 and !49"), { verb: "merge", targets: [pr(49, "gitlab.acme.dev/web/shop")] }, KNOWN).map(c => c.by), ["m1"], "GitLab's");
  const archive = (...t: Target[]): Act => ({ verb: "archive", targets: t });
  assert.deepEqual(by(say("archive Refunds export"), archive(ws("w1", "Refunds export"))), ["m1"]);
  assert.deepEqual(by(say("archive the Search and replace workspace and Login"), archive(ws("w2", "Search and replace"), ws("w3", "Login"))), ["m1", "m1"]);
  assert.deepEqual(by(say("archive Login page"), archive(ws("w3", "Login"))), [null], "the longer name is another workspace");
  assert.deepEqual(by(say("archive Old demo"), archive(ws("w5", "Old demo"))), [null], "another host has one too");
  assert.match(coveredBy(say("archive Old demo"), archive(ws("w5", "Old demo")), KNOWN)[0]!.why, /Several workspaces/);
  assert.deepEqual(by(say("archive the finished ones"), archive(ws("w1", "Refunds export"))), [null]);
});

test("a stack goes along only when they said so", () => {
  const act: Act = { verb: "merge", top: "acme/app#14", targets: [pr(12), pr(13), pr(14)] };
  assert.deepEqual(by(say("merge #14"), act), [null, null, "m1"]);
  assert.deepEqual(by(say("merge #14 and its stack"), act), ["m1", "m1", "m1"]);
  assert.deepEqual(by(say("merge #13 and its stack"), act), [null, "m1", null]);
});

test("a text that is posted is theirs, or was shown to them whole", () => {
  const reply = (text: string): Act => ({ verb: "reply", targets: [pr(12)], texts: [text] });
  assert.deepEqual(by(say("reply on #12: Fixed, don't merge it yet."), reply("Fixed, don't merge it yet.")), ["m1"]);
  assert.deepEqual(by(say("reply on #12: Fixed."), reply("Fixed, and thanks.")), [null]);
  assert.deepEqual(by(say("reply on #12"), reply("Fixed.")), [null]);
  assert.deepEqual(by(say("yes", "Reply on #12 with this?\n\n> Fixed in the last push."), reply("Fixed in the last push.")), ["m1"]);
  assert.deepEqual(by(say("yes", "Reply on #12 that it is fixed?"), reply("Fixed in the last push.")), [null]);
  assert.deepEqual(by(say("approve #12"), { verb: "approve", targets: [pr(12)] }), ["m1"]);
  assert.deepEqual(by(say("approve #12"), { verb: "approve", targets: [pr(12)], texts: ["Nice."] }), [null]);
});

test("an issue closes for the reason they gave", () => {
  const issue: Target = { kind: "issue", key: "acme/app#34", name: "acme/app#34" }, close = (reason: Act["reason"], of?: number): Act => ({ verb: "close", targets: [issue], reason, ...(of ? { of } : {}) });
  assert.deepEqual(by(say("close acme/app#34"), close("completed")), ["m1"]);
  assert.deepEqual(by(say("close acme/app#34"), close("not_planned")), [null]);
  assert.deepEqual(by(say("close acme/app#34 as not planned"), close("not_planned")), ["m1"]);
  assert.deepEqual(by(say("close acme/app#34 as a duplicate of #30"), close("duplicate", 30)), ["m1"]);
  assert.deepEqual(by(say("close acme/app#34 as a duplicate of #30"), close("duplicate", 31)), [null]);
  assert.deepEqual(by(say("close #34"), close("completed")), [null], "no repository");
  assert.deepEqual(by(say("close #34", "acme/app#34 is done."), close("completed")), ["m1"]);
});
