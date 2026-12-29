import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  AS_IS, AS_IS_TEXT, BODY_MAX_BYTES, BUILTIN_ACTIONS, actionsForDeveloper, LEARN_MIN, actionsFor, branchFor, builtinAction, clipBytes, effectiveActions, firstSentence, freeBranch,
  learnedTeams, parseSource, renderAction, resolveWhere, titleFor, unknownPlaceholders, utf8Length, validateAction, type DispatchAction, type DispatchFile, type WhereInput, type WhereProject,
} from "../shared/dispatch";
import { imageLine } from "../shared/images";
import { githubRepoOf } from "../shared/forge";
import { parseIssue, parseIssuePage, salvageArray, toLinearIssue } from "../shared/linear-issues";

// New's pure core (shared/dispatch.ts): an-action-is-data and new-never-switches-the-project-silently. Fixtures are
// fictional (ACME, acme/web, example/app).

test("an action renders its placeholders, drops lines left empty and tidies what an empty value leaves", () => {
  const text = renderAction({ instructions: "Work on {key} “{title}” ({url}).\nIn {repo}.\n\n{body}\n{team}" }, { key: "ACME-142", title: "Retry failed charges", url: null, repo: "acme/web", body: "", team: "" });
  assert.equal(text, "Work on ACME-142 “Retry failed charges”.\nIn acme/web.");
});

test("typed text has no key or url: the built-in Create PR still reads as a sentence", () => {
  const text = renderAction(builtinAction("pr"), { title: "Export invoices as CSV", key: "", url: null, repo: "example/app", base: "main", branch: "export-invoices-as-csv", body: "Export invoices as CSV for the finance team." });
  assert.match(text, /^Work on “Export invoices as CSV”\./);
  assert.doesNotMatch(text, /\(\)|“”|\{\w+\}|  /);
  assert.match(text, /from export-invoices-as-csv against main in example\/app/);
  assert.doesNotMatch(text, /\bRead\b/, "typed words have no issue to read");
});

test("the built-ins are short: the source, one line to read all of it, what to do and Follow-up's steps", () => {
  const values = { key: "ACME-12", title: "Export times out", url: "https://linear.app/acme/issue/ACME-12", repo: "acme/web", base: "main", branch: "acme-12-export", body: "LONG DESCRIPTION" };
  for (const a of BUILTIN_ACTIONS.filter(x => x.id !== AS_IS)) {
    const text = renderAction(a, values);
    assert.match(text, /ACME-12/, a.id);
    assert.match(text, /^Read ACME-12 yourself, all of it: /m, `${a.id}: the agent reads the source itself`);
    assert.doesNotMatch(text, /LONG DESCRIPTION/, `${a.id}: never pastes the description`);
    assert.ok(text.split("\n").filter(Boolean).length <= 4, `${a.id}: at most four lines`);
    assert.ok(text.length < 400, `${a.id}: ${text.length} chars`);
  }
  assert.match(renderAction(builtinAction("pr"), values), /open a PR from acme-12-export against main in acme\/web; register it with Follow-up/);
  assert.match(renderAction(builtinAction("plan"), values), /register it as the spec\. Then ask the developer one question/);
});

test("{body} is clipped to 4 KB at a character boundary", () => {
  const body = "é".repeat(5000);
  const text = renderAction({ instructions: "{body}" }, { body });
  assert.ok(utf8Length(text) <= BODY_MAX_BYTES);
  assert.ok(text.endsWith("…"));
  assert.equal(clipBytes("short", BODY_MAX_BYTES), "short");
});

test("the developer's note is added after the instructions", () => {
  assert.equal(renderAction({ instructions: "Read {key}." }, { key: "ACME-1" }, " Keep it small. "), "Read ACME-1.\n\nNote from the developer: Keep it small.");
});

test("an unknown placeholder is refused when saving, by name", () => {
  assert.deepEqual(unknownPlaceholders("{title} {assignee} {title} {priority}"), ["assignee", "priority"]);
  const r = validateAction({ ...builtinAction("pr"), id: "mine", instructions: "Do {title} for {assignee}" });
  assert.equal(r.ok, false);
  assert.match((r as { reason: string }).reason, /\{assignee\}/);
  assert.equal(validateAction({ ...builtinAction("pr"), id: "mine", builtin: undefined }).ok, true);
});

test("every built-in is valid data and uses only known placeholders", () => {
  for (const a of BUILTIN_ACTIONS) { assert.equal(validateAction(a).ok, true, a.id); assert.deepEqual(unknownPlaceholders(a.instructions), a.id === AS_IS ? ["input"] : [], a.id); }
  assert.deepEqual(actionsFor(BUILTIN_ACTIONS, "linear").map(a => a.id), ["pr", "plan", "investigate", AS_IS]);
  assert.deepEqual(actionsFor(BUILTIN_ACTIONS, "pr").map(a => a.id), ["checkout", AS_IS]);
});

test("a saved list keeps its order, and a built-in it lacks is appended", () => {
  const saved = [builtinAction("plan"), { ...builtinAction("pr"), hidden: true }];
  assert.deepEqual(effectiveActions(saved).map(a => a.id), ["plan", "pr", "investigate", "open", "checkout", "task", AS_IS]);
  assert.deepEqual(actionsFor(effectiveActions(saved), "text").map(a => a.id), ["plan", "investigate", AS_IS]);
});

test("Send as is: first for typed words, behind the others for the rest, and a saved order stays as it was", () => {
  const ids = (list: readonly DispatchAction[] | null, source: string, images?: number) => actionsForDeveloper(effectiveActions(list), parseSource(source, images), images).map(a => a.id);
  assert.deepEqual(ids(null, "Export invoices as CSV"), [AS_IS, "pr", "plan", "investigate"]);
  assert.deepEqual(ids(null, "ACME-142"), ["pr", "plan", "investigate", AS_IS]); assert.deepEqual(ids(null, "https://example.com/notes"), ["pr", "plan", "investigate", AS_IS]);
  assert.deepEqual(ids(null, "https://github.com/example/app/pull/77"), ["checkout", AS_IS]);
  assert.deepEqual(ids(null, imageLine("task", 2)), ["pr", "plan", "investigate"], "only images: nothing was written");
  // Saved before this action was there. Hiding, editing or adding one is no order of their own; moving one is.
  const old = BUILTIN_ACTIONS.filter(a => a.id !== AS_IS), own: DispatchAction = { ...builtinAction("pr"), id: "mine", name: "Mine", builtin: undefined };
  assert.deepEqual(ids([...old.map(a => a.id === "plan" ? { ...a, hidden: true } : a), own], "Export invoices"), [AS_IS, "pr", "investigate", "mine"]);
  assert.deepEqual(ids([own, ...old], "Export invoices"), ["mine", "pr", "plan", "investigate", AS_IS]);
  assert.deepEqual(ids([old[1]!, old[0]!, ...old.slice(2)], "Export invoices"), ["plan", "pr", "investigate", AS_IS]);
  // An action of their own, saved before a later built-in was there: nobody moved anything.
  assert.deepEqual(ids([...old.slice(0, 5), own], "Export invoices"), [AS_IS, "pr", "plan", "investigate", "mine"]);
  const asIs = builtinAction(AS_IS), withState = (state: DispatchFile["asIs"]) => actionsForDeveloper(effectiveActions(null, state), parseSource("Export invoices")).map(a => a.id);
  assert.deepEqual(withState({ at: null, action: { ...asIs, hidden: true } }), ["pr", "plan", "investigate"]);
  assert.deepEqual(withState({ at: 1, action: asIs }), ["pr", AS_IS, "plan", "investigate"], "moved: it stays where it was put");
});

test("Send as is has no text to edit, and no other action sends the box untouched", () => {
  const { builtin: _b, ...asIs } = builtinAction(AS_IS);
  assert.equal(validateAction({ ...asIs, workspace: "local", hidden: true }).ok, true);
  assert.equal(validateAction({ ...asIs, instructions: "Work on {title}" }).ok, false); assert.equal(validateAction({ ...asIs, id: "mine" }).ok, false);
  assert.equal(validateAction({ ...asIs, id: "mine", instructions: `Look: ${AS_IS_TEXT}` }).ok, false);
});

test("sources: a Linear key or URL, GitHub issue and PR links, other links and typed text", () => {
  assert.deepEqual([parseSource("acme-142").kind, parseSource("acme-142").key, parseSource("acme-142").team], ["linear", "ACME-142", "ACME"]);
  const issue = parseSource("https://github.com/example/app/issues/77");
  assert.deepEqual([issue.kind, issue.repo, issue.number], ["issue", "example/app", 77]);
  const pr = parseSource("https://github.com/example/app/pull/318");
  assert.deepEqual([pr.kind, pr.repo, pr.number], ["pr", "example/app", 318]);
  assert.equal(parseSource("https://docs.example.com/spec").kind, "link");
  const text = parseSource("Export invoices as CSV. The finance team asked for it.");
  assert.deepEqual([text.kind, text.title, text.read], ["text", "Export invoices as CSV", true]);
});

test("titles and branches", () => {
  assert.equal(titleFor({ kind: "linear", key: "ACME-142", title: "Retry failed charges", number: null }), "ACME-142 Retry failed charges");
  assert.equal(titleFor({ kind: "pr", key: "example/app#318", title: "Add CSV export", number: 318 }), "#318 Add CSV export");
  assert.ok(firstSentence("word ".repeat(40)).length <= 60);
  assert.equal(branchFor({ kind: "linear", key: "ACME-142", title: "Retry failed charges", branchHint: "alice/acme-142-retry-failed-charges", number: null }, "source-or-title"), "alice/acme-142-retry-failed-charges");
  assert.equal(branchFor({ kind: "linear", key: "ACME-142", title: "Retry failed charges", branchHint: "alice/acme-142-retry", number: null }, "title"), "acme-142-retry-failed-charges");
  assert.ok(branchFor({ kind: "text", key: null, title: "x ".repeat(80), branchHint: null, number: null }, "title").length <= 50);
  assert.equal(freeBranch("acme-142-retry", ["ACME-142-retry", "acme-142-retry-2"]), "acme-142-retry-3");
});

const P = (id: string, repo: string | null = null, worktree = true): WhereProject => ({ id, name: id, repo, worktree });
const where = (over: Partial<WhereInput>) => resolveWhere({ source: { kind: "linear", team: "ACME", repo: null }, projects: [P("web", "acme/web"), P("app", "example/app")], rules: {}, learned: {}, lastProjectId: null, noTeam: "last", ...over });

test("a source already being worked on goes where its workspace is, after an explicit pick and the link", () => {
  assert.deepEqual([where({ workspaceProjectId: "app" }).projectId, where({ workspaceProjectId: "app" }).how, where({ workspaceProjectId: "app" }).reason], ["app", "workspace", "Where its workspace is"]);
  assert.equal(where({ workspaceProjectId: "app", picked: "web" }).projectId, "web");
  assert.equal(where({ workspaceProjectId: "app", rules: { ACME: "web" } }).projectId, "app");
  assert.equal(where({ workspaceProjectId: "gone" }).how, "ambiguous");
});

test("where it goes, in order, with its reason", () => {
  assert.equal(where({ picked: "app", rules: { ACME: "web" } }).how, "picked");
  const link = where({ source: { kind: "issue", team: null, repo: "Example/App" } });
  assert.deepEqual([link.how, link.projectId, link.reason], ["link", "app", "From the link"]);
  assert.deepEqual([where({ rules: { ACME: "web" } }).how, where({ rules: { ACME: "web" } }).projectId], ["rule", "web"]);
  const learned = where({ learned: { ACME: { web: 9, app: 1 } } });
  assert.deepEqual([learned.how, learned.projectId, learned.reason], ["learned", "web", "9 ACME workspaces started here"]);
  // Below the share or the minimum: ambiguous, never a silent pick.
  assert.equal(where({ learned: { ACME: { web: 6, app: 4 } } }).how, "ambiguous");
  assert.equal(where({ learned: { ACME: { web: LEARN_MIN - 1 } } }).how, "ambiguous");
  // A source with no team: the last used project, drawn as a guess.
  const guess = where({ source: { kind: "text", team: null, repo: null }, lastProjectId: "app" });
  assert.deepEqual([guess.how, guess.guess, guess.reason], ["last", true, "Guess: last used project"]);
  assert.equal(where({ source: { kind: "text", team: null, repo: null }, lastProjectId: "app", noTeam: "ask" }).how, "ambiguous");
  // A team with no rule is never guessed from the last project: it asks once (the pick is saved for the team).
  const ask = where({ lastProjectId: "app" });
  assert.equal(ask.how, "ambiguous");
  assert.deepEqual(ask.candidates.map(c => [c.id, c.lastUsed]), [["app", true], ["web", false]]);
  assert.equal(where({ projects: [P("web", "acme/web"), P("notes", null, false)] }).how, "only");
});

// a-source-names-its-own-repo-and-holder. 2026-11-28, on 2.6.0-beta.7: a GitHub issue whose repository no project's key
// named went to "Guess: last used project", an unrelated repository; the same with no matching project at all.
test("a source that names its repository goes only to a project with that origin, and asks when none has it", () => {
  const issue = { kind: "issue" as const, team: null, repo: "alice/tools" };
  const none = where({ source: issue, lastProjectId: "app" });
  assert.deepEqual([none.how, none.projectId, none.guess], ["ambiguous", null, false], "never the last used project");
  assert.match(none.reason, /No Paseo project has alice\/tools as its origin/);
  assert.match(none.reason, /clone alice\/tools/);
  assert.deepEqual(none.candidates.map(c => c.id), ["app", "web"], "the picker still offers every project");
  assert.equal(where({ source: issue, projects: [P("web", "acme/web")] }).how, "ambiguous", "nor the only project");
  assert.equal(where({ source: { kind: "pr", team: null, repo: "alice/tools" }, lastProjectId: "app" }).how, "ambiguous");
  assert.equal(where({ source: { kind: "link", team: null, repo: "alice/tools" }, lastProjectId: "app" }).how, "ambiguous");
  // The developer's pick and the source's own live workspace still win.
  assert.equal(where({ source: issue, picked: "web" }).projectId, "web");
  assert.equal(where({ source: issue, workspaceProjectId: "app" }).projectId, "app");
  // A source naming no repository is unchanged: typed words still guess the last used project.
  assert.equal(where({ source: { kind: "link", team: null, repo: null }, lastProjectId: "app" }).how, "last");
});

test("a link names its repository and keeps the key follow_link_item gives it", () => {
  assert.equal(parseSource("https://github.com/example/app/issues/77").repo, "example/app");
  const blob = parseSource("https://github.com/Example/App/blob/main/README.md#usage");
  assert.deepEqual([blob.kind, blob.repo, blob.key], ["link", "example/app", "https://github.com/Example/App/blob/main/README.md"]);
  assert.equal(parseSource("https://github.com/orgs/example/projects/3").repo, null);
  assert.equal(parseSource("https://docs.example.com/spec#intro").key, "https://docs.example.com/spec", "the same key as a linked item");
  assert.equal(parseSource("https://docs.example.com/spec").repo, null);
  for (const remote of ["https://github.com/Example/App.git", "git@github.com:example/app.git", "ssh://git@github.com/example/app", "https://alice@github.com/example/app"]) assert.equal(githubRepoOf(remote), "example/app", remote);
  for (const remote of ["https://gitlab.com/example/app.git", "git@bitbucket.org:example/app.git", "", "/home/alice/app"]) assert.equal(githubRepoOf(remote), null, remote);
});

test("a rule or pick naming a vanished project asks again and says why", () => {
  const gone = where({ rules: { ACME: "old" } });
  assert.equal(gone.how, "ambiguous");
  assert.match(gone.reason, /isn't in Paseo any more/);
  assert.equal(where({ picked: "old" }).projectId, null);
});

test("Linear replies: a page, a cut-off page, one issue, and not found", () => {
  const issue = { id: "ACME-142", uuid: "u-1", title: "Retry failed charges", url: "https://linear.app/acme/issue/ACME-142", gitBranchName: "alice/acme-142-retry", status: "In Progress", statusType: "started", team: "Acme Web", updatedAt: "2026-11-20T10:00:00.000Z", priority: { value: 2, name: "High" } };
  const page = parseIssuePage(JSON.stringify({ issues: [issue, { ...issue, id: "ACME-9", statusType: "completed" }], hasNextPage: true, cursor: "c1" }), true);
  assert.equal(page.next, "c1");
  assert.deepEqual(page.issues.map(i => [i.key, i.id, i.team, i.teamName, i.assigneeIsMe, i.priority?.name]), [["ACME-142", "u-1", "ACME", "Acme Web", true, "High"], ["ACME-9", "u-1", "ACME", "Acme Web", true, "High"]]);
  const cut = `{"issues":[${JSON.stringify(issue)},{"id":"ACME-1","title":"cut`;
  assert.equal(parseIssuePage(cut).issues.length, 1);
  assert.equal(salvageArray(cut, "issues").length, 1);
  assert.equal(parseIssue(JSON.stringify({ ...issue, description: "Charges fail on retry." }))?.description, "Charges fail on retry.");
  assert.equal(parseIssue("Entity not found: Issue"), null);
  assert.equal(toLinearIssue({ id: "nope", title: "x" }), null);
});

test("D-P3-4: a workspace counts toward its team's project from what its record names, not once the linked loop confirms it", async () => {
  // Billing has its issue linked; Webhook signing names APP-160 only in its PR's title, which the linked loop would
  // confirm 90 s after start. The row's project must already be the one those two workspaces say.
  const projectOf = (id: string) => ({ billing: "app", webhooks: "app", invoices: "web" } as Record<string, string>)[id];
  const learned = learnedTeams({
    linked: [["billing", ["ACME-142"]]],
    records: [["webhooks", ["ACME-160", "https://example.com/docs/signing"]], ["invoices", ["WEB-12"]], ["billing", ["ACME-142"]]],
    projectOf,
  });
  assert.deepEqual(learned, { ACME: { app: 2 }, WEB: { web: 1 } }, "one count per workspace and team, linked or named");
  const where = resolveWhere({ source: { kind: "linear", team: "ACME", repo: null }, projects: [P("web", "acme/web"), P("app", "example/app")], rules: {}, learned, lastProjectId: null, noTeam: "last" });
  assert.deepEqual([where.how, where.projectId], ["learned", "app"]);
  // A key Linear rejected (a goal's "UTF-8") never counts; a workspace Paseo can't place doesn't either.
  assert.deepEqual(learnedTeams({ linked: [], records: [["a", ["UTF-8"]], ["gone", ["ACME-1"]]], projectOf: id => id === "a" ? "app" : null, rejected: { "UTF-8": "not found" } }), {});
  // The server reads it this way: linked items and the records, never the linked items alone.
  const server = await readFile("index.server.ts", "utf8");
  assert.match(server, /learned: async \(\) => \{[\s\S]{0,600}learnedTeams\(\{[\s\S]{0,300}records: state\.workspaces\.map\(w => \[w\.id, workspaceRefs\(w\)/);
});

test("a pasted GitLab merge request is a plain link until GitLab checkout exists: no PR number, so no GitHub checkout", () => {
  const s = parseSource("https://gitlab.acme.dev/platform/app/-/merge_requests/7");
  assert.equal(s.kind, "link");
  assert.equal(s.number, null, "a numbered source is checked out as a GitHub PR");
  assert.equal(s.url, "https://gitlab.acme.dev/platform/app/-/merge_requests/7");
  const gh = parseSource("https://github.com/example/app/pull/7");
  assert.equal(gh.kind, "pr"); assert.equal(gh.number, 7);
});
