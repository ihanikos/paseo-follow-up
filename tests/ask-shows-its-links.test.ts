import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { askQuestion, needsYouLinks, settleTaskAsks, syncTaskQuestions } from "../server/questions";
import { updateObligation } from "../server/obligations";
import { TelegramDecisions } from "../server/telegram-decisions";
import { slackText } from "../server/slack-text";
import { changeOfUrl, refsNamed, type Change } from "../shared/change-refs";
import { linkify } from "../shared/links";
import { pointsOutside } from "../shared/points-at";
import { askPrs } from "../shared/presentation";
import { questionText } from "../shared/questions";
import { clock, pr, snapshot, workspace } from "./fixtures";
import { tempDir } from "./support/store-temp-dir";

/**
 * Invariant an-ask-shows-its-links. 2026-12-22, the developer, on a blocked task whose ask said "(links below)" while its
 * three PR links sat in the task's evidence, where no card shows them: "What's 'below'???". Every name here is invented.
 */
const MAIN = "main-agent";
const url = (repo: string, n: number) => `https://github.com/acme/${repo}/pull/${n}`;
const URLS = [83, 84, 85].map(n => url("acme-sandbox", n));
const ASK = "Get Dana to approve acme-sandbox #83, #84, #85 (links below), then put the merge label on #85 only";
const EVIDENCE = `All three are green and wait for a review: ${URLS.join(" , ")}.`;
const tracked = (repo: string, number: number, state: "OPEN" | "MERGED" = "OPEN") => pr({ key: `acme/${repo}#${number}`, repo: `acme/${repo}`, number, snapshot: snapshot({ url: url(repo, number), state }) });
const change = (repo: string, number: number): Change => ({ repo: `acme/${repo}`, number, url: url(repo, number) });
const linksIn = (text: string, w: { prs: Parameters<typeof askPrs>[0] }, links: { url?: string }[]) => linkify(text, askPrs(w.prs, links)).filter(r => r.url).map(r => [r.text, r.url]);
const LINKED = [["acme-sandbox #83", URLS[0]], ["#84", URLS[1]], ["#85", URLS[2]], ["#85", URLS[2]]];
const blocked = (extra: object = {}) => ({ title: "Sandbox reviews", status: "blocked" as const, need: "action" as const, ask: ASK, caller: MAIN, ...extra });

test("the live shape: links in the task's evidence make every number in its ask a link, and \"links below\" isn't refused", () => {
  const w = workspace({ prs: [] });
  updateObligation(w, blocked({ evidence: EVIDENCE }));
  syncTaskQuestions(w, clock);
  const q = w.questions[0]!;
  assert.deepEqual(q.links.map(l => [l.label, l.url]), URLS.map((u, i) => [`acme-sandbox #${83 + i}`, u]));
  assert.deepEqual(linksIn(q.question, w, q.links), LINKED);
  // "(links below)": they stand there too, though each number is a link in the words.
  assert.deepEqual(questionText(q.question, q.links, false, askPrs(w.prs, q.links).changes).below, q.links);
  // The workspace's own PRs as well.
  const ours = workspace({ prs: [83, 84, 85].map(n => tracked("acme-sandbox", n)) });
  updateObligation(ours, blocked({ evidence: "Green." }));
  syncTaskQuestions(ours, clock);
  assert.deepEqual(ours.questions[0]!.links.map(l => changeOfUrl(l.url)?.number), [83, 84, 85], "through the workspace's own PR links, Graphite's here");
  // Words that don't send the reader below: a named link isn't repeated; one the text doesn't name stays as a chip.
  const plain = ASK.replace(" (links below)", "");
  assert.deepEqual(questionText(plain, q.links, false, askPrs(w.prs, q.links).changes).below, []);
  const extra = [...q.links, { url: url("menu", 7), label: "menu #7" }];
  assert.deepEqual(questionText(plain, extra, false, askPrs(w.prs, extra).changes).below, [extra[3]]);
});

test("the same ask with no link anywhere is refused, and the reply says what to add", () => {
  const w = workspace({ prs: [] });
  assert.throws(() => updateObligation(w, blocked({ evidence: "All three are green." })), (e: Error) => {
    assert.match(e.message, /where acme-sandbox #83, acme-sandbox #84, acme-sandbox #85 are/);
    assert.match(e.message, /links:\[\{label:"acme-sandbox #83", url:"https:/);
    assert.match(e.message, /evidence/);
    return true;
  });
  assert.equal(w.obligations.length, 0);
  // Two of three known: the third is still nowhere.
  assert.throws(() => updateObligation(w, blocked({ evidence: `${URLS[0]} ${URLS[1]}` })), /where acme-sandbox #85 is/);
  assert.throws(() => askQuestion(w, MAIN, { title: "Merge?", question: "Merge the PRs linked below?" }, "work-around", clock), /links:\[\{label/);
  assert.throws(() => needsYouLinks({ kind: "action", ask: ASK }, w, MAIN), /acme-sandbox #83/);
  assert.doesNotThrow(() => updateObligation(w, blocked({ evidence: "Green.", links: [] })));
});

test("\"below\" that names a thing counts; \"below\" that compares or places doesn't", () => {
  const POINTS = ["Approve all three (links below)", "Approve the PRs linked below", "Merge the PRs I listed below.", "Paste this below", "Merge the issues below?", "Approve the PRs above, then tell me", "Send Dana the reply (text below)",
    "Run the command (see below)", "Sign the form described below, then tell me", "Fill it in. (below)", "Merge both PRs linked below today?", "Send Dana the links below with a short note", "Get Dana to approve them, links are below."];
  const FAIR = ["Should we alert when latency is below 50 ms?", "The budget is below the limit. Raise it?", "Should the links below the fold load late?", "Keep errors below 1%?", "Should issues below 50 points be hidden?",
    "Did the total fall below zero?", "Should the banner sit below the header?", "Is anything below average dropped?", "Should the page show links below?", "Drop numbers below ten?", "Paste this below:\nnpm run menu", "Paste this below: npm run menu"];
  assert.deepEqual(POINTS.filter(q => !pointsOutside({ question: q })), [], "missed");
  assert.deepEqual(FAIR.filter(q => pointsOutside({ question: q }, true)).map(q => `${q} -> ${pointsOutside({ question: q }, true)}`), [], "false alarms");
  assert.equal(pointsOutside({ question: ASK }, false, true), null);
});

test("a question that replaces one keeps the links its words still name or point at", () => {
  for (const [first, second, kept] of [["Merge the two PRs linked below?", "Merge both PRs linked below today?", 2], ["Merge acme-sandbox #83?", "Merge acme-sandbox #83 today?", 1], ["Merge acme-sandbox #83?", "Drop the banner?", 0]] as const) {
    const w = workspace({ prs: [] });
    const links = URLS.slice(0, Math.max(1, kept)).map(u => ({ url: u }));
    const old = askQuestion(w, MAIN, { title: "Merge?", question: first, links }, "work-around", clock);
    const id = (old as { id?: string }).id ?? w.questions[0]!.id;
    askQuestion(w, MAIN, { title: "Merge today?", question: second }, "work-around", clock, { supersedes: id });
    assert.deepEqual(w.questions.at(-1)!.links.map(l => l.url), URLS.slice(0, kept), second);
  }
  // Found, not given: the new question finds it again.
  const w = workspace({ prs: [] });
  updateObligation(w, { title: "Other reviews", status: "waiting", evidence: URLS[0], caller: MAIN });
  askQuestion(w, MAIN, { title: "Merge?", question: "Merge acme-sandbox #83?" }, "work-around", clock);
  askQuestion(w, MAIN, { title: "Merge today?", question: "Merge acme-sandbox #83 today?" }, "work-around", clock, { supersedes: w.questions[0]!.id });
  assert.deepEqual(w.questions.map(q => q.links.map(l => l.url)), [[URLS[0]], [URLS[0]]]);
});

test("a number two repositories share is no link; its links stand under it with their repository's name", () => {
  const w = workspace({ prs: [] });
  updateObligation(w, blocked({ ask: "Approve #83 (links below)", evidence: `${url("menu", 83)} and ${url("kitchen", 83)}` }));
  syncTaskQuestions(w, clock);
  const q = w.questions[0]!;
  assert.deepEqual(linksIn(q.question, w, q.links), []);
  assert.deepEqual(questionText(q.question, q.links, false, askPrs(w.prs, q.links).changes).below.map(l => l.label), ["menu #83", "kitchen #83"]);
  // One of the two is the workspace's own PR: still no guess.
  const ours = workspace({ prs: [tracked("menu", 83)] });
  assert.deepEqual(linksIn("Approve #83", ours, [{ url: url("kitchen", 83) }]), []);
  assert.deepEqual(linksIn("Approve kitchen #83", ours, [{ url: url("kitchen", 83) }]), [["kitchen #83", url("kitchen", 83)]]);
});

test("how a reference reads: a list says its repository once, a stranger's number is nobody's", () => {
  const known = [change("acme-sandbox", 83), change("acme-sandbox", 84), change("menu", 84), change("menu", 12)];
  const read = (text: string) => refsNamed(text, known).map(r => r.found ? `${r.found.repo}#${r.found.number}` : r.among.length);
  assert.deepEqual(read("acme-sandbox #83, #84 and menu PR #84"), ["acme/acme-sandbox#83", "acme/acme-sandbox#84", "acme/menu#84"]);
  assert.deepEqual(read("acme/menu#12, menu#12, re-check #12, merge #12"), Array(4).fill("acme/menu#12"));
  assert.deepEqual(read("#84"), [2]);
  assert.deepEqual(read("Approve menu #84, then merge #84"), ["acme/menu#84", "acme/menu#84"], "placed once, the same number later is the same PR");
  assert.deepEqual(read("other-repo #12"), [1], "no link: the one it could be is a chip");
  assert.deepEqual(read("other-repo #83 and #12"), [1, 1], "a list after such a word is as unsure");
  assert.deepEqual(read("other-repo #99, acme/other#12"), [0, 0]);
  assert.deepEqual(read("&#83; page.html#83 #83abc !83"), [0]);
});

test("a hyphenated word before a number may be a repository: no link in the words, a chip under them, nothing missing", () => {
  for (const word of ["docs-only", "one-line", "read-only", "well-tested", "long-running"]) {
    const w = workspace({ prs: [tracked("menu", 83)] });
    const q = askQuestion(w, MAIN, { title: "Merge", question: `Merge the ${word} #83?` }, "work-around", clock).question;
    assert.deepEqual(linksIn(q.question, w, q.links), [], word);
    assert.deepEqual(questionText(q.question, q.links, false, askPrs(w.prs, q.links).changes).below.map(l => l.label), ["menu #83"], word);
    updateObligation(w, blocked({ ask: `Approve the ${word} #83 (links below)`, evidence: "Green." }));
    syncTaskQuestions(w, clock);
    assert.deepEqual(w.questions.at(-1)!.links.map(l => l.label), ["menu #83"], word);
    assert.throws(() => updateObligation(w, blocked({ title: "Other", ask: `Approve the ${word} #84 (links below)`, evidence: "Green." })), /#84 is/);
  }
  // It is a repository after all: another task links it, so that one is the link.
  const w = workspace({ prs: [tracked("menu", 83)] });
  updateObligation(w, { title: "Sandbox reviews", status: "waiting", evidence: EVIDENCE, caller: MAIN });
  const q = askQuestion(w, MAIN, { title: "Merge", question: "Merge acme-sandbox #83?" }, "work-around", clock).question;
  assert.deepEqual(linksIn(q.question, w, q.links), [["acme-sandbox #83", URLS[0]]]);
});

test("a task stored before the rule gets its links when the store reads it, with no write by its agent", () => {
  const w = workspace({ prs: [] });
  updateObligation(w, blocked({ evidence: EVIDENCE }));
  syncTaskQuestions(w, clock);
  const q = w.questions[0]!; q.links = [];
  const id = q.id;
  assert.equal(settleTaskAsks(w), true);
  assert.deepEqual(w.questions.map(x => [x.id, x.links.length]), [[id, 3]]);
  assert.equal(settleTaskAsks(w), false, "settled: nothing to write again");
  assert.equal(w.obligations[0]!.links, undefined, "the task keeps only the links its agent gave");
});

test("new evidence on the same ask doesn't take its links away; a new ask lets them go", () => {
  const w = workspace({ prs: [] });
  const o = updateObligation(w, blocked({ evidence: EVIDENCE }));
  updateObligation(w, { id: o.id, status: "blocked", evidence: "Dana is back on Monday.", caller: MAIN });
  syncTaskQuestions(w, clock);
  assert.deepEqual(w.questions[0]!.links.map(l => l.url), URLS);
  updateObligation(w, { id: o.id, status: "blocked", ask: "Tell Dana the reviews can wait", caller: MAIN });
  syncTaskQuestions(w, clock);
  assert.deepEqual(w.questions[0]!.links, []);
});

test("evidence that changes under one ask doesn't pile up links, and a PR that ended goes unless the ask names it", () => {
  const cards = (ask: string, evidence: string[], prs: Parameters<typeof askPrs>[0] = []) => {
    const w = workspace({ prs: [tracked("menu", 1)] });
    const o = updateObligation(w, blocked({ ask, evidence: evidence[0] }));
    for (const e of evidence.slice(1)) updateObligation(w, { id: o.id, status: "blocked", evidence: e, caller: MAIN });
    assert.equal(o.links, undefined, "only the agent's own links are stored as its own");
    w.prs = prs as typeof w.prs;
    syncTaskQuestions(w, clock);
    return w.questions[0]!.links.map(l => l.label);
  };
  const eight = [1, 2, 3, 4, 5, 6, 7, 8].map(n => `Prep in ${url("menu", n)}`);
  assert.deepEqual(cards("Approve the budget", eight), ["menu #8"]);
  assert.deepEqual(cards("Approve menu #3 and the budget", eight), ["menu #8", "menu #3"]);
  const gone = [`Prep in ${url("menu", 1)} and ${url("menu", 2)}`, "Dana is back Monday"], merged = [tracked("menu", 1, "MERGED")];
  assert.deepEqual(cards("Approve the budget", gone, merged), []);
  assert.deepEqual(cards("Approve both (links below)", gone, merged), ["menu #2"]);
  assert.deepEqual(cards("Approve menu #1 (links below)", gone, merged).sort(), ["menu #1", "menu #2"]);
});

test("questions and needs_you find a PR another task here links; a tracked PR needs no stored link; an ended one is history", () => {
  const w = workspace({ prs: [tracked("menu", 12)] });
  updateObligation(w, { title: "Sandbox reviews", status: "waiting", evidence: EVIDENCE, caller: MAIN });
  const q = askQuestion(w, MAIN, { title: "Merge order", question: "Merge acme-sandbox #84 before menu #12?" }, "work-around", clock).question;
  assert.deepEqual(q.links.map(l => l.label), ["acme-sandbox #84"]);
  assert.deepEqual(linksIn(q.question, w, q.links).map(r => r[0]), ["acme-sandbox #84", "menu #12"]);
  assert.deepEqual(needsYouLinks({ kind: "action", ask: ASK }, w, MAIN).links?.map(l => l.url), URLS);
  // The agent's own links stay first; the ones it left out join them.
  assert.deepEqual(needsYouLinks({ kind: "action", ask: "Approve acme-sandbox #83 and #84", links: [{ label: "The first", url: URLS[0] }] }, w, MAIN).links?.map(l => l.label), ["The first", "acme-sandbox #84"]);
  const merged = workspace({ prs: [tracked("acme-sandbox", 83, "MERGED")] });
  updateObligation(merged, blocked({ ask: "Tell Dana the reviews can wait", evidence: EVIDENCE }));
  syncTaskQuestions(merged, clock);
  assert.deepEqual(merged.questions[0]!.links.map(l => l.label), ["acme-sandbox #84", "acme-sandbox #85"]);
});

test("Telegram and Slack: each number is a link in the text, and the rest stand under it", async t => {
  const links = [...URLS.map((u, i) => ({ url: u, label: `acme-sandbox #${83 + i}` })), { url: "https://example.com/a?b=1&c=2", label: "Notes <1>" }];
  const sent: string[] = [];
  const make = async (slack: boolean) => new TelegramDecisions<string>({ directory: await tempDir(t, "ask-links-"), cards: async () => [], prs: async () => [], bot: async () => "1", edit: async () => {}, answer: async () => {}, name: async () => "acme", now: () => clock,
    ...(slack ? { text: slackText } : {}), send: async (_r, text) => { sent.push(text); return `m${sent.length}`; } });
  for (const slack of [false, true]) await (await make(slack)).forward({ chatId: "5", bot: "1" }, MAIN, "ws-1", { id: "Q1", title: "Reviews", question: ASK, options: [], links });
  assert.match(sent[0]!, new RegExp(`approve <a href="${URLS[0]}">acme-sandbox #83</a>, <a href="${URLS[1]}">#84</a>, <a href="${URLS[2]}">#85</a> \\(links below\\)`));
  assert.match(sent[0]!, /\n<a href="https:\/\/example\.com\/a\?b=1&amp;c=2">Notes &lt;1&gt;<\/a>\n/);
  assert.match(sent[1]!, new RegExp(`approve <${URLS[0]}\\|acme-sandbox #83>, <${URLS[1]}\\|#84>`));
  assert.match(sent[1]!, /\n<https:\/\/example\.com\/a\?b=1&amp;c=2\|Notes &lt;1&gt;>\n/);
  assert.equal([...(await readFile("index.server.ts", "utf8")).matchAll(/cards: decisionCards, prs: decisionPrs/g)].length, 2, "both lines read the workspace's PRs");
});
