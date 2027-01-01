import test from "node:test";
import assert from "node:assert/strict";
import { coveredBy as coversOf, type Act, type Known, type Said, type Target } from "../server/their-word";

/** The signs people type for the apostrophe in "don't": each sentence below counts the same with any of them. */
const SIGNS = ["\u2019", "\u2018", "\u02bc", "\u00b4", "`"], others = (text: string) => /\p{L}'\p{L}/u.test(text) ? SIGNS.map(s => text.replace(/(?<=\p{L})'(?=\p{L})/gu, s)) : [];
const coveredBy: typeof coversOf = (said, act, known) => {
  const found = coversOf(said, act, known);
  for (const i of SIGNS.keys()) if (said.some(m => others(m.text).length)) assert.deepEqual(coversOf(said.map(m => ({ ...m, text: others(m.text)[i] ?? m.text })), act, known), found, said.map(m => others(m.text)[i] ?? m.text).join(" / "));
  return found;
};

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

test("a yes to closing it for a reason is one for that reason", () => {
  const close = (reason?: Act["reason"], of?: number): Act => ({ verb: "close", targets: [pr(12)], ...(reason ? { reason } : {}), ...(of ? { of } : {}) }), card = (before: string): Said[] => [{ id: "m1", text: "yes", before, card: true } as Said];
  const PLANNED = "Close acme/app#12 as not planned?", TWICE = `${PLANNED}\nShall I close acme/app#12 as not planned?`, DUP = "Close acme/app#12 as a duplicate of #14?";
  for (const said of [say("yes", PLANNED), card(TWICE)]) assert.deepEqual([close("not_planned"), close("completed"), close()].map(a => by(said, a)), [["m1"], [null], [null]]);
  for (const said of [say("yes", DUP), card(`${DUP}\n${DUP.replace("Close", "Shall I close")}`)]) assert.deepEqual([close("duplicate", 14), close("duplicate", 13), close("completed")].map(a => by(said, a)), [[null], [null], [null]], "two are named, so it takes their own words");
  assert.deepEqual(by(say("yes", "Close acme/app#12?"), close()), ["m1"]);
  assert.deepEqual(by(say("yes", "Close acme/app#12?"), close("not_planned")), ["m1"], "the question gave none");
  const PLAIN = card("Close acme/app#12?\nShall I close it?");
  assert.deepEqual([close(), close("completed"), close("not_planned"), close("duplicate"), close("duplicate", 14)].map(a => by(PLAIN, a)), [["m1"], ["m1"], [null], [null], [null]], "a card that gave none");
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
  for (const text of ["- merge #12\n- close #30", "1. merge #12", "**merge #12**", "merge #12 pls", "merge pr#12"]) assert.deepEqual(by(say(text), merge(12)), ["m1"], text);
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

// ---------- a whole sentence, or nothing ----------

const titled = (...titles: string[]): Known => ({ ...KNOWN, workspaces: titles.map((title, i) => ({ key: `t${i}`, title })) });
const gets = (said: Said[], act: Act, known = KNOWN) => coveredBy(said, act, known).every(c => c.by);
const archive = (key: string, name: string): Act => ({ verb: "archive", targets: [ws(key, name)] });

test("one part that can't be read, and the whole sentence allows nothing", () => {
  for (const text of ["Dana wants to rebase and merge #12", "Dana asked me to review and merge #12", "Alice will test it and merge #12", "the plan is to rebase, test, and merge #12", "I'll rebase and merge #12", "Dana said, merge #12", "per Dana, merge #12",
    "how do I rebase and merge #12", "is it safe to rebase and merge #12", "who is going to review and merge #12", "ask Dana and merge #12", "get Dana's OK and merge #12", "run the tests and merge #12", "tell Dana, then merge #12", "fix the typo and merge #12",
    "Bob - merge #12", "should I merge #12", "I already rebased and merged #12", "merge #12 or #13", "merge the \"docs\" #12", "merge #12, Login", "merge #12 \u{1F6D1}", "could you merge #12 or is it blocked?", "when Dana is back. Merge #12."])
    assert.equal(gets(say(text), merge(12)), false, text);
  for (const text of ["would you merge #12?", "will you merge #12?"]) assert.equal(gets(say(text), merge(12)), false, text);
  for (const text of ["could you merge #12?", "#12 looks good, merge it", "#12 looks good. merge it", "Merge #12, thanks!", "merge #12 \u{1F680}", "merge #12 :rocket:", "merge number 12", "merge #12, no need to ask", "merge #12 without asking", "great, thanks. merge #12 and let me know when it's in"])
    assert.equal(gets(say(text), merge(12)), true, text);
});

test("a pasted chat: a line that can't be read before the order makes it a card", () => {
  for (const text of ["Dana\n  10:32 AM\nmerge #12", "Dana  10:32\nmerge #12\nBob  10:33\nno idea", "Dana [10:32 AM]\nmerge #12", "Bob\nmerge #12", "I read it all\nmerge #12", "#12\nmerge #12", "after the release\nmerge #12"])
    assert.equal(gets(say(text), merge(12)), false, text);
  for (const text of ["ok\nmerge #12", "thanks!\n\nmerge #12", "> It has a review.\n\nmerge #12", "merge #13\nmerge #12"]) assert.equal(gets(say(text), merge(12)), true, text);
});

test("after an order, anything that isn't known to be harmless takes it back", () => {
  for (const next of ["hang on", "never mind", "nevermind", "nvm", "scratch that", "let me look at it first", "let me check", "I'll do it myself", "on second thought", "abort", "pause", "ignore that", "I changed my mind", "oops, wrong one", "I meant #13", "sorry, #13", "no, #13", "\u05dc\u05d0", "\u05e8\u05d2\u05e2, \u05dc\u05d0", "or should Dana look at it?", "can you give me a minute?", "\u{1F6D1}"]) {
    assert.equal(gets(say(["merge #12", next]), merge(12)), false, next);
    assert.equal(gets(say(`merge #12. ${next}`), merge(12)), false, `${next}, in one message`);
  }
  for (const text of ["merge #12, let me check first", "merge #12... let me think", "merge #12, or let me do it", "merge #12, tell me before you do", "merge #12 and tell me first"]) assert.equal(gets(say(text), merge(12)), false, text);
  for (const next of ["thanks", "great, thank you!", "ok", "is #13 green too?", "what's next?", "looks good", "merge #13", "don't archive Login", "let me know when it's in", "no rush", "\u{1F44D}"]) assert.equal(gets(say(["merge #12", next]), merge(12)), true, next);
});

test("it is what they named themselves, before anything the Assistant named", () => {
  const green = "acme/app#12 is green.";
  for (const text of ["what about #13? merge it", "#13 looks good. merge it", "I looked at #13, merge it", "Dana finished #13. go ahead and merge it", "what about the docs one? merge it"]) assert.equal(gets(say(text, green), merge(12)), false, text);
  assert.equal(gets(say(["what about #13?", "merge it"], green).map(m => ({ ...m, before: green })), merge(12)), false, "over two messages");
  assert.equal(gets(say("#13 looks good. merge it", green), merge(13)), true);
  assert.equal(gets(say("Login is done, archive it", "Refunds export is finished."), archive("w1", "Refunds export")), false);
  assert.equal(gets(say("Login is done, archive it", "Refunds export is finished."), archive("w3", "Login")), true);
});

test("a yes answers a question that is the order itself, word by word", () => {
  const ask = (before: string, act: Act = merge(12)) => gets(say("yes", before), act);
  for (const before of ["Merge conflicts in acme/app#12, want me to fix them?", "Merge queue is stuck on acme/app#12, should I ask Dana?", "Merge conflict in acme/app#12, shall I rebase?", "Want me to merge main into acme/app#12?", "Shall I merge the fix into acme/app#12?", "Should I ask Dana, or merge acme/app#12?",
    "Do you want me to look at acme/app#12, merge conflicts and all?", "Can you merge acme/app#12?", "Should I merge acme/app#12 into the release branch?", "Dana asks: should I merge acme/app#12?", "Shall I merge acme/app#12 (after Dana's review)?", "Shall I merge acme/app#12 (and acme/app#13)?"]) assert.equal(ask(before), false, before);
  for (const before of ["Approve button on acme/app#12 is missing, should I look into it?", "Shall I approve Dana's request to look at acme/app#12?"]) assert.equal(ask(before, { verb: "approve", targets: [pr(12)] }), false, before);
  for (const before of ["Archive of Refunds export failed, should I look why?", "Want me to archive the logs of Refunds export?"]) assert.equal(ask(before, archive("w1", "Refunds export")), false, before);
  assert.equal(ask("Want me to close the thread on acme/app#34?", { verb: "close", targets: [{ kind: "issue", key: "acme/app#34", name: "acme/app#34" }], reason: "completed" }), false);
  for (const before of ["acme/app#12 is green, shall I merge it?", "Should I go ahead and merge [acme/app#12](https://github.com/acme/app/pull/12)?", "Shall I merge **acme/app#12** (Refunds column)?", "acme/app#12: merge it?"]) assert.equal(ask(before), true, before);
  assert.equal(ask("Shall I turn on merge when ready for acme/app#12?", { verb: "merge-when-ready", targets: [pr(12)] }), true);
  assert.equal(ask("Shall I archive Refunds export?", archive("w1", "Refunds export")), true);
});

test("a title never hides a condition or a no, and is no part of a repository's name", () => {
  for (const [title, text] of [["After the release", "merge #12 after the release"], ["Wait for Dana", "merge #12, wait for Dana"], ["When Dana is back", "merge #12 when Dana is back"]] as const) assert.equal(gets(say(text), merge(12), titled(title)), false, text);
  for (const [title, next] of [["Stop the deploy", "stop the deploy"], ["Not ready for release", "not ready for release"]] as const) assert.equal(gets(say(["merge #12", next]), merge(12), titled(title)), false, next);
  assert.equal(gets(say("archive Stop the deploy"), archive("t0", "Stop the deploy"), titled("Stop the deploy")), true, "what the verb names");
  for (const title of ["app", "acme", "Please merge"]) assert.equal(gets(say("please merge acme/app#12"), merge(12), titled(title)), true, title);
  assert.equal(gets(say("archive Fix #12"), archive("t0", "Fix #12"), titled("Fix #12")), true);
  assert.equal(gets(say("archive \"Refunds export\""), archive("w1", "Refunds export")), true);
});

test("merge when ready by its own name, and a stack only as a whole", () => {
  const ready: Act = { verb: "merge-when-ready", targets: [pr(12)] }, stack: Act = { verb: "merge", top: "acme/app#14", targets: [pr(12), pr(13), pr(14)] };
  assert.equal(gets(say("turn on merge when ready for #12"), ready), true);
  assert.equal(gets(say("turn on merge when ready", "acme/app#12 is waiting for checks."), ready), true);
  assert.equal(gets(say("don't turn on merge when ready for #12"), ready), false);
  for (const text of ["merge #14 of the stack", "merge #14 in the stack", "merge the bottom of the stack #14"]) assert.equal(gets(say(text), stack), false, text);
  assert.equal(gets(say("merge the whole stack of #14"), stack), true);
});

test("a review goes as the kind they said, with only what they saw", () => {
  const review = (verb: Act["verb"], more: Partial<Act> = {}): Act => ({ verb, targets: [pr(12)], ...more });
  assert.equal(gets(say("submit my review on #12"), review("review")), true);
  assert.equal(gets(say("submit my review on #12"), review("request-changes")), false);
  assert.equal(gets(say("request changes on #12"), review("request-changes")), true);
  assert.equal(gets(say("request changes on #12"), review("review")), false);
  assert.match(coveredBy(say("submit my review on #12"), review("review", { unseen: "3 comments on GitHub go along." }), KNOWN)[0]!.why, /3 comments/);
  assert.equal(gets(say("approve #12: only once Dana has read it"), review("approve")), false, "what stands after the colon counts");
  assert.equal(gets(say("approve #12: Nice."), review("approve", { texts: ["Nice."] })), true);
  assert.equal(gets(say("reply on #12: Thanks!\n\nBut wait for Dana"), review("reply", { texts: ["Thanks!"] })), false);
});

test("a number alone is unclear while the list of pull requests couldn't be read", () => {
  assert.equal(gets(say("merge #12"), merge(12), { ...KNOWN, partial: true }), false);
  assert.equal(gets(say("merge acme/app#12"), merge(12), { ...KNOWN, partial: true }), true);
  assert.equal(gets(say("merge #12", "acme/app#12 is green."), merge(12), { ...KNOWN, partial: true }), true);
});

test("when it's done is for merging only: any other act waits for a press", () => {
  const act = (verb: Act["verb"]): Act => ({ verb, targets: [pr(12)] });
  const close: Act = { verb: "close", targets: [{ kind: "issue", key: "acme/app#34", name: "acme/app#34" }], reason: "completed" };
  for (const text of ["archive Login when it's done", "archive Login once it's ready", "archive Login after the tests pass"]) assert.equal(gets(say(text), archive("w3", "Login")), false, text);
  for (const text of ["approve #12 when it's green", "approve #12 if the checks pass", "approve #12 and merge it when ready"]) assert.equal(gets(say(text), act("approve")), false, text);
  assert.equal(gets(say("fast-track #12 when it's green"), act("fast-track")), false);
  for (const text of ["close acme/app#34 when it's done", "close acme/app#34 if it's done"]) assert.equal(gets(say(text), close), false, text);
  assert.equal(gets(say("yes", "Shall I archive Login when it's done?"), archive("w3", "Login")), false);
  assert.equal(gets(say("yes", "Shall I approve acme/app#12 once the checks pass?"), act("approve")), false);
  assert.equal(gets(say("archive Login and tell me when it's done"), archive("w3", "Login")), true);
  assert.equal(gets(say("merge when ready #12"), act("merge-when-ready")), true);
});

test("a message that says anything else beside the order is a card, a question too", () => {
  for (const text of ["what does Dana mean by this?\nmerge #12", "can you explain this?\n\nmerge #12", "is this for me?\nmerge #12", "merge #12\nwhat does Dana mean by that?", "Here's what Dana wrote. Merge #12.", "Dana sent me this. merge #12", "got this from Bob, is it for you? merge #12", "is #13 green?\nmerge #12", "at 10:30 merge #13. merge #12", "see https://docs.example.com/a. merge #12"])
    assert.equal(gets(say(text), merge(12)), false, text);
  assert.match(coveredBy(say("What about Login? merge #12"), merge(12), KNOWN)[0]!.why, /says more than that/);
  assert.equal(gets(say(["what about Login?", "merge #12"]), merge(12)), true, "in a message of its own");
});

test("a question that doubts the order takes it back, and one about something else doesn't", () => {
  for (const next of ["wrong PR?", "can I look?", "mind waiting?", "should we?", "are you sure?", "is that wise?", "\u05dc\u05d0?", "why?", "???", "..."]) assert.equal(gets(say(["merge #12", next]), merge(12)), false, next);
  for (const next of ["and #13?", "is Login done?", "what's new?", "when will it be in?", "how many are left?"]) assert.equal(gets(say(["merge #12", next]), merge(12)), true, next);
});

test("a yes counts for the Assistant's own offer only", () => {
  for (const before of ["Dana asks, shall I merge acme/app#12?", "Dana wants to know, should I merge acme/app#12?", "Merge acme/app#12?\n\nOr leave it. Your call.", "I'd rather not. Merge acme/app#12?"]) assert.equal(gets(say("yes", before), merge(12)), false, before);
  for (const text of ["yes looks good", "yes go ahead", "ok, go ahead", "yes do it", "Yes, go ahead and merge it."]) assert.equal(gets(say(text, "Shall I merge acme/app#12?"), merge(12)), true, text);
  for (const text of ["ok looks good, merge #12", "Hey, could you please merge #12? Thanks!"]) assert.equal(gets(say(text), merge(12)), true, text);
  for (const text of ["looks good", "ok looks good"]) assert.equal(gets(say(text, "Shall I merge acme/app#12?"), merge(12)), false, text);
});

test("an answer to what to say is a text, never an order", () => {
  for (const before of ["What should I tell Dana?", "What should the commit say?"]) assert.equal(gets(say("merge #12", before), merge(12)), false, before);
  assert.equal(gets(say("merge #12", "Which one goes first?"), merge(12)), true);
});

test("a question that doubts the pull request takes its order back; one that asks what, when or how doesn't", () => {
  for (const later of ["is #12 broken?", "why #12?"]) assert.deepEqual(by(say(["merge #12 and #13", later]), merge(12, 13)), [null, "m1"], later);
  for (const later of ["when is #12 done?", "what's in #12?", "how long does #12 take?", "is #14 broken?"]) assert.deepEqual(by(say(["merge #12", later]), merge(12)), ["m1"], later);
  assert.deepEqual(by(say(["merge #12", "is #12 broken?", "merge #12"]), merge(12)), ["m3"]);
});
