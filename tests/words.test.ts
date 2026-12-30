// a-word-is-a-word-in-any-script (#1641). Follow-up compared people's text by its Latin letters only, so a sentence in
// Hebrew, Korean or Russian had no words at all: a second request was lost, look-alikes were never found, and two
// different names were one. Every text here is made up.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { compareQuestions, isOpen, optionOverlap, pointedQuestions, type Question } from "../shared/questions";
import { answerRecipients, askQuestion, developerAnswer, needsYouQuestions } from "../server/questions";
import { likelyDuplicates } from "../shared/issue-triage";
import { routeDecision, scoreCandidates, type WorkstreamRow } from "../shared/overseer";
import { updateObligation } from "../server/obligations";
import { sameAsk } from "../shared/inbox";
import { resolveAgentPick, type Catalog } from "../shared/agent-settings";
import { quoteSaysMore } from "../shared/daily-message";
import { judgeAsk, type OpenAsk } from "../shared/outdated-asks";
import { longEnough, plainWords, saysMore, wordsIn } from "../shared/words";
import { normTitle } from "../shared/task-dup";
import { clock, workspace } from "./fixtures";

const ask = (title: string, options: string[] = []) => ({ title, question: title, options: options.map(label => ({ label })) });

test("words are found in any script, whole", () => {
  assert.deepEqual(wordsIn("Merge the PR, then #12!"), ["merge", "the", "pr", "then", "12"]);
  assert.deepEqual(wordsIn("למזג את השינוי, ואז לפרסם"), ["למזג", "את", "השינוי", "ואז", "לפרסם"]);
  assert.deepEqual(wordsIn("릴리스를 병합해 주세요"), ["릴리스를", "병합해", "주세요"]);
  assert.deepEqual(wordsIn("Удалить старые журналы?"), ["удалить", "старые", "журналы"]);
  assert.deepEqual(wordsIn("दिन और दान"), ["दिन", "और", "दान"], "a vowel sign is part of its word");
  assert.deepEqual(wordsIn("릴리스".normalize("NFD")), ["릴리스"], "one word however it was typed");
  assert.deepEqual(wordsIn("❤️ ☀️ 👍🏽 …"), [], "emoji are no words, their invisible marks included");
  assert.ok(longEnough("배포") && longEnough("发布") && longEnough("סוד"));
  assert.ok(!longEnough("של") && !longEnough("на") && !longEnough("of") && !longEnough("를"));
});

test("a letter and its mark are the same word in capitals and in small letters", () => {
  // Small "j" with a caron is one character in Unicode; the capital only exists as two.
  for (const [big, small] of [["J\u030Cira", "j\u030Cira"], ["J\u030Cira", "\u01F0ira"], ["E\u0301clair", "\u00E9clair"]] as const) {
    assert.deepEqual(wordsIn(big), wordsIn(small)); assert.equal(wordsIn(big).length, 1);
    assert.equal(plainWords(big), plainWords(small));
    assert.ok(sameAsk(`Merge ${big}`, `merge ${small}`)); assert.equal(normTitle(`${big} login`), normTitle(`${small} login`));
  }
});

test("a pointer ask with a second request keeps its own card in every language", () => {
  const open = [{ id: "Q30", answer: null, closed: null }] as unknown as Question[];
  const ids = (text: string) => pointedQuestions({ kind: "review", ask: text }, open).map(q => q.id);
  for (const text of [
    "Answer Q30, then merge the release",
    "לענות על Q30, ואז למזג את הגרסה",
    "Q30에 답한 다음 릴리스를 병합해 주세요",
    "Ответьте на Q30, затем выпустите релиз",
    "Q30 का उत्तर दें, फिर रिलीज़ करें",
    "回答 Q30，然后合并发布分支",
    "Q30に答えてからリリースをマージしてください",
    "ตอบ Q30 แล้วรวมรีลีส",
    "Q30 をマージ",
  ]) assert.deepEqual(ids(text), [], text);
  for (const text of ["Waiting on your answer to Q30", "Q30 👍", "I’m blocked on Q30 …"]) assert.deepEqual(ids(text), ["Q30"], text);
});

test("no words means nothing is known: such questions never replace each other", () => {
  for (const [a, b] of [["👍", "🚀"], ["❤️?", "☀️?"], ["???", "!!!"], ["What should we do?", "Which is it?"]] as const) {
    assert.equal(compareQuestions(ask(a, ["1", "2"]), ask(b, ["1", "2"])), null, `${a} and ${b}`);
    assert.equal(compareQuestions(ask(a), ask(b)), null, `${a} and ${b}, free answer`);
  }
  assert.equal(compareQuestions(ask("🚀?", ["Now", "Later"]), ask("🚀?", ["Now", "Later"])), "same", "the very same question again is still one card");
});

test("a question of stop words asked again is one card, whatever the case of its title", () => {
  const w = workspace(), input = { title: "what now?", question: "What now?", options: [{ letter: "A", label: "Yes" }, { letter: "B", label: "No" }], recommend: "A" };
  assert.equal(askQuestion(w, "main-agent", input, "work-around", clock).question.title, "What now?", "stored with a capital");
  assert.equal(askQuestion(w, "main-agent", input, "work-around", clock + 60_000).outcome, "duplicate");
  assert.equal(w.questions.length, 1);
  assert.equal(compareQuestions(ask("what now?", ["Yes", "No"]), { ...ask("What now?", ["Yes", "No"]), question: "Which one?" }), null, "another question under that title");
});

test("options with no words match only when the whole label is the same", () => {
  const pick = (options: string[], title = "Choose an icon") => ask(title, options);
  for (const labels of [["❤️", "☀️"], ["🚀", "🎉"], ["👍", "👎"]]) {
    assert.equal(optionOverlap(pick(labels), pick(labels)), 1, labels.join(" "));
    assert.equal(compareQuestions(pick(labels), pick(labels)), "same", labels.join(" "));
  }
  assert.equal(optionOverlap(pick(["❤️", "☀️"]), pick(["🚀", "🎉"])), 0); assert.equal(compareQuestions(pick(["❤️", "☀️"]), pick(["🚀", "🎉"])), "changed");
  assert.equal(optionOverlap(pick(["🚀"]), pick(["🚀🚀"])), 0, "part of a label is another label");
  assert.equal(optionOverlap(pick(["👍", "👎"]), pick(["👍", "🎉"])), 0.5);
  assert.equal(compareQuestions(pick(["👍", "👎"], "Delete the old logs?"), pick(["👍", "👎"], "Move the test server?")), null, "the same icons under another question");
});

test("three decisions of one call, and those of the next, all stay open and can be answered", () => {
  const calls: Record<string, [string, string[]][]> = {
    Korean: [["오래된 로그를 삭제할까요?", ["삭제", "보관"]], ["결제 화면을 새로 만들까요?", ["새로 만들기", "그대로 두기"]], ["테스트 서버를 옮길까요?", ["이번 주", "다음 달"]]],
    Hebrew: [["למחוק את היומנים הישנים?", ["למחוק", "לשמור"]], ["לבנות מחדש את מסך התשלום?", ["לבנות", "להשאיר"]], ["להעביר את שרת הבדיקות?", ["השבוע", "בחודש הבא"]]],
    Russian: [["Удалить старые журналы?", ["Удалить", "Оставить"]], ["Переделать экран оплаты?", ["Переделать", "Не менять"]], ["Перенести тестовый сервер?", ["На этой неделе", "Через месяц"]]],
    Chinese: [["要删除旧日志吗？", ["删除", "保留"]], ["要重做付款页面吗？", ["重做", "不变"]], ["要迁移测试服务器吗？", ["本周", "下个月"]]],
    Emoji: [["❤️?", ["👍", "👎"]], ["☀️?", ["👍", "👎"]], ["🚀?", ["👍", "👎"]]],
  };
  const w = workspace({ mainAgentId: "main" });
  let n = 0;
  for (const [language, decisions] of Object.entries(calls)) {
    const r = needsYouQuestions(w, "main", { kind: "decision", decisions: decisions.map(([question, labels]) => ({ question, options: labels.map(label => ({ label })), recommend: 0 })) }, "work-around", clock + n++ * 60_000, null);
    assert.equal(new Set(r.questionIds).size, 3, `${language}: three cards`);
    assert.equal(r.createdIds.length, 3, `${language}: each its own`);
  }
  const all = w.questions.map(q => q.id);
  assert.equal(all.length, 15);
  assert.deepEqual(w.questions.filter(isOpen).map(q => q.id), all, "no decision closed another one");
  for (const id of all) assert.ok(answerRecipients(w, developerAnswer(w, id, "B", undefined, "send", clock + 3_600_000)), `${id} takes an answer`);
  assert.deepEqual(w.questions.filter(q => q.answer?.choice !== "B" || q.closed), []);
});

test("a question asked again in the same words is still one card", () => {
  for (const [question, a, b] of [["למחוק את היומנים הישנים?", "למחוק", "לשמור"], ["오래된 로그를 삭제할까요?", "삭제", "보관"], ["要删除旧日志吗？", "删除", "保留"]] as const) {
    const w = workspace(), input = { title: question, question, options: [{ letter: "A", label: a }, { letter: "B", label: b }], recommend: "A" };
    askQuestion(w, "main-agent", input, "work-around", clock);
    assert.equal(askQuestion(w, "main-agent", input, "work-around", clock + 60_000).outcome, "duplicate");
  }
});

test("issues that look alike are found in any script, and one shared word is still not enough", () => {
  const found = (title: string, like: string, other: string) => likelyDuplicates({ number: 3, title }, [{ number: 1, title: like, createdAt: 1 }, { number: 2, title: other, createdAt: 2 }]).map(o => o.number);
  assert.deepEqual(found("ייצוא הטבלה מאבד את השורה האחרונה", "השורה האחרונה חסרה אחרי ייצוא", "צבע הכפתור לא נכון"), [1]);
  assert.deepEqual(found("표 내보내기 마지막 줄 누락", "내보내기 하면 마지막 줄 사라짐", "버튼 색상 오류"), [1]);
  assert.deepEqual(found("Экспорт таблицы теряет последнюю строку", "Пропала последнюю строку теряет экспорт", "Неверный цвет кнопки"), [1]);
  assert.deepEqual(found("Экспорт таблицы теряет строку", "Экспорт картинки размыт", "Неверный цвет кнопки"), []);
});

test("a message finds its workspace by its name in any script", () => {
  const ws = (id: string, title: string): WorkstreamRow => ({ workspaceId: id, title, project: "atlas", branch: null, group: "quiet", agentId: `agent-${id}`, agentStatus: "idle", prs: [], ask: null, askKind: null, activity: null, activityAt: null, priority: null, keys: [], dormant: false });
  for (const [said, right, wrong] of [
    ["מה קורה עם מסך התשלום?", "מסך התשלום החדש", "יומני השרת"],
    ["결제 화면 어떻게 됐어요?", "결제 화면 개편", "서버 로그 정리"],
    ["Как дела, экран оплаты готов?", "Новый экран оплаты", "Журналы сервера"],
  ] as const) assert.deepEqual(scoreCandidates(said, [ws("wrong", wrong), ws("right", right)], clock).map(c => c.workspaceId), ["right"], said);
});

test("a Latin name written against another script still finds its workspace, and counts once", () => {
  const ws = (id: string, title: string, patch: Partial<WorkstreamRow> = {}): WorkstreamRow => ({ workspaceId: id, title, project: "atlas", branch: null, group: "quiet", agentId: `agent-${id}`, agentStatus: "idle", prs: [], ask: null, askKind: null, activity: null, activityAt: null, priority: null, keys: [], dormant: false, ...patch });
  const score = (said: string, title: string) => scoreCandidates(said, [ws("a", title)], clock)[0]?.score ?? 0;
  // The other one is active and has an open ask: without "API" it won, and the Assistant was sure of it.
  const both = scoreCandidates("fix API auth patch", [ws("other", "auth patch", { activityAt: new Date(clock).toISOString(), group: "needs" }), ws("right", "API認証 auth patch")], clock);
  assert.deepEqual(both.map(c => [c.workspaceId, c.score]), [["right", 46], ["other", 40]]);
  assert.equal(routeDecision(both).confident, false);
  // One word is one hit (12, and 10 more when it is the whole name), however it is written on either side.
  for (const [said, title] of [["API", "API認証"], ["API認証", "API認証"], ["API API認証", "API認証"], ["API認証", "API API認証"], ["API를 고쳐 주세요", "API"], ["API を", "APIを直す"]] as const) assert.equal(score(said, title), 22, `${said} / ${title}`);
  assert.equal(score("GitHub", "GitHub認証Slack連携"), 12, "each name in a clause can be found");
  // One script: as before. A short piece beside another script doesn't stand alone.
  for (const [said, title, points] of [["fix auth patch", "auth patch", 34], ["globex sticker", "Globex sticker export", 24], ["認証", "認証", 22], ["מסך התשלום", "מסך התשלום החדש", 24], ["v2認証", "v2認証", 22], ["v2", "v2認証", 0], ["PR", "PR認証", 0]] as const) assert.equal(score(said, title), points, `${said} / ${title}`);
  // Issue triage: two shared words make a look-alike, and a mixed word is never both of them.
  const like = (mine: string, other: string) => likelyDuplicates({ number: 2, title: mine }, [{ number: 1, title: other, createdAt: 1 }]).length;
  assert.equal(like("API認証 export", "export API"), 1); assert.equal(like("API認証", "API API認証"), 0);
  assert.equal(sameAsk("API認証", "API"), false); assert.notEqual(normTitle("API認証"), normTitle("API")); assert.equal(plainWords("API認証"), "api認証", "asks and titles keep the word whole, once");
});

test("a different title is never the same task, and a different ask never the dismissed one", () => {
  const add = (w: ReturnType<typeof workspace>, title: string) => updateObligation(w, { title, status: "pending", caller: "main-agent", now: clock });
  for (const [mine, other] of [["दिन सूची", "दान सूची"], ["🚀🚀", "👍👍"], ["❤️", "☀️"], ["למזג שינוי", "לבדוק גרסה"]] as const) {
    const w = workspace({ prs: [] }), first = add(w, mine);
    assert.notEqual(add(w, other).id, first.id, `${mine} / ${other}: two tasks`);
    assert.deepEqual(w.obligations.map(o => o.title), [mine, other]);
    assert.equal(add(w, mine).id, first.id, `${mine} again is that task`);
    assert.equal(sameAsk(mine, other), false, `${mine} / ${other}`);
  }
  assert.ok(sameAsk("למזג את השינוי?", "למזג את השינוי") && sameAsk("릴리스 병합", "릴리스  병합!"));
});

test("an agent is picked by its own name, whatever its script", () => {
  const model = (id: string, label: string) => ({ id, label, isDefault: false, thinking: [] });
  const catalog: Catalog = { error: null, fetchedAt: null, providers: [{ id: "local", label: "Local", available: true, reason: null, modes: [], defaultMode: null, models: [model("m-1", "빠른 모델"), model("m-2", "정확한 모델"), model("m-3", "מודל מהיר"), model("m-4", "⚡")] }] } as Catalog;
  const pick = (name: string) => resolveAgentPick({ provider: "local", model: name }, catalog);
  assert.deepEqual(["빠른 모델", "정확한 모델", "מודל  מהיר", "⚡"].map(n => pick(n).pick.model), ["m-1", "m-2", "m-3", "m-4"]);
  for (const unknown of ["느린 모델", "מודל אחר", "🐢"]) assert.match(pick(unknown).refusal ?? "", /has no model/, unknown);
});

test("what is left beside a moved secret stays when it says something", () => {
  for (const rest of ["Use this key for staging", "זה המפתח לשרת", "이 키를 사용하세요", "Ключ для сервера", "请用这个密钥"]) assert.ok(saysMore(rest), rest);
  for (const rest of ["", "KEY=", "\"\"", "“”", "TOKEN:"]) assert.ok(!saysMore(rest), rest);
});

test("a quote that differs only in its vowel signs says more than the title", () => {
  assert.equal(quoteSaysMore("दिन की सूची", "दान की सूची"), true);
  assert.equal(quoteSaysMore("למזג את השינוי", "את השינוי"), false);
});

test("a merged PR doesn't close an ask that wants more in another script", () => {
  const verdict = (patch: Partial<OpenAsk>) => judgeAsk({ id: "ws/Q1", kind: "question", title: "Merge #12", body: [], options: [], links: [], askedAt: "2026-05-04T09:00:00Z", agentLoaded: true, held: null, repos: ["acme/app"], archived: false, taskDropped: false, ...patch },
    { now: Date.parse("2026-05-04T12:00:00Z"), prs: new Map([["acme/app#12", { state: "MERGED", endedAt: "2026-05-04T10:00:00Z", openedAt: "2026-05-04T08:00:00Z", title: "תיקון מסך הכניסה" }]]), answered: [], quietDays: null }).verdict;
  for (const more of ["ואז לפרסם את הגרסה", "그리고 배포해 주세요", "затем выпустите релиз", "फिर रिलीज़ करें", "然后发布版本", "その後リリースして", "แล้วปล่อยเวอร์ชัน"]) {
    for (const title of [`Merge #12 ${more}`, `Merge #12 to fix the login ${more}`, `Get #12 approved to unblock the login ${more}`, `#12 is green; merge it to fix the login ${more}`, `Merge #12: ${more}`, `Merge #12 (${more})`]) assert.equal(verdict({ title }), "keep", title);
    assert.equal(verdict({ body: [more] }), "keep", more); assert.equal(verdict({ options: [more, "Wait"] }), "keep", more);
  }
  for (const title of ["Merge #12 to fix the login", "Merge #12 to fix the café page", "Ask דנה to approve #12", "Merge #12: תיקון מסך הכניסה", "Merge #12 (תיקון מסך הכניסה)"]) assert.equal(verdict({ title }), "close", title);
});

/**
 * Every split that still knows only Latin letters, and why that is right there: what it reads isn't people's text, or
 * it only makes an id whose clash is handled. A new one either uses shared/words.ts or gets its line here.
 */
const LATIN_ONLY: Record<string, string> = {
  "client/kit.tsx": "a DOM id from a row's key (ids and refs)",
  "server/account-room.ts": "a model's name in a usage limit",
  "server/archive-review.ts": "a file name from a workspace id",
  "server/batch-archive.ts": "a file name from a workspace id",
  "server/cli-reads.ts": "a tool's name as its agent spells it",
  "server/codex-tools.ts": "tool names in an error",
  "server/gitlab-review.ts": "an image's file name, alone in its own new folder",
  "server/inbox.ts": "part of an event's id, made of PR keys and commits",
  "server/mcp.mjs": "find_action searches English action names; no words lists them all",
  "server/report-issue/github.ts": "from paseo-plugin-kit; no words finds no earlier issue, and the report is still sent",
  "server/report-issue/render.ts": "from paseo-plugin-kit; a file name, \"report\" when nothing is left",
  "server/secret-core/validate.ts": "an environment variable's name can only be Latin",
  "server/slack-api.ts": "Slack's own error code",
  "server/source-hosts.ts": "folder and file names as Claude Code spells them",
  "server/transcript.ts": "a folder's name as Claude Code spells it",
  "shared/brief-sources.ts": "a tool's name",
  "shared/dispatch.ts": "a branch name; Paseo numbers one that is taken",
  "shared/highlight.ts": "code cut into pieces that add up to the same line",
  "shared/overseer.ts": "a branch name; Paseo numbers one that is taken",
  "shared/pr-sections.ts": "a section's id; a clash is numbered",
  "shared/slack-setup/index.mjs": "the name of the developer's Slack app, which they can edit",
  "shared/source-hosts.ts": "a tool's name as its agent spells it",
  "shared/workflows.ts": "a workflow's id; a clash is numbered",
};
test("every Latin-only split says why it may be one", () => {
  const latin = /\[\^(?:\\w|a-zA-Z0-9|A-Za-z0-9|a-z0-9)[^\]]*\]|\/\\w\+\|/, splits = /\b(?:split|replace|replaceAll|match|matchAll)\(/;
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(join(dir, e.name)) : /\.(?:tsx?|mjs)$/.test(e.name) && !/-source\.ts$/.test(e.name) ? [join(dir, e.name)] : []);
  const found = ["shared", "server", "client"].flatMap(files).filter(f => readFileSync(f, "utf8").split("\n").some(l => latin.test(l) && splits.test(l)));
  assert.deepEqual(found.sort(), Object.keys(LATIN_ONLY).sort(), "people's text is split with shared/words.ts; anything else gets a line with its reason");
});
