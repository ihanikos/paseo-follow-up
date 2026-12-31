import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { shellSteps, type ShellStep, type ShellVerb } from "../shared/pr-shell";

const shapes = JSON.parse(readFileSync(new URL("./pr-shell-shapes.json", import.meta.url), "utf8")) as { cases: { command: string; steps: string[]; note: string }[]; holes: { command: string; step: string; note: string }[] };
/** The shapes' own words for a step, as the parser says them. */
const SAYS: Record<string, ShellVerb[]> = {
  "create draft": ["open-draft"], "create ready": ["open"], "submit publish": ["submit"], "submit draft": ["submit"], submit: ["submit"], "reviewer add": ["ask-review"], "reviewer re-ask": ["ask-review"], "reviewer remove": ["unask-review"],
  label: ["label", "unlabel"], assignee: ["assign", "unassign"], ready: ["ready"], draft: ["draft"], "edit text": ["update"], "update branch": ["update"], comment: ["comment"], "edit comment": ["comment"], reply: ["reply"], resolve: ["resolve"],
  "review approve": ["approve"], "review changes": ["request-changes"], "review comment": ["review"], retarget: ["retarget"], merge: ["merge"], "merge when ready": ["merge-when-ready"], "merge when ready off": ["stop-merge"], close: ["close"], reopen: ["reopen"],
};
for (const c of shapes.cases) test(`a-pr-step-needs-permission: ${c.steps.join(" + ") || "no step"} in: ${c.command.slice(0, 90).replace(/\n/g, " ")}`, () => {
  const got = new Set(shellSteps(c.command).map(s => s.verb));
  for (const step of c.steps) assert.ok(SAYS[step]!.some(v => got.has(v)), `${step} is not seen; it read ${[...got].join(", ") || "nothing"}`);
  const known = new Set(c.steps.flatMap(s => SAYS[s]!));
  // Closing with --comment also comments.
  assert.deepEqual([...got].filter(v => !known.has(v) && !(v === "comment" && got.has("close"))), [], "and nothing else");
});
test("a-pr-step-needs-permission: what a script, an interpreter or a file does is not seen, and the docs say so", () => {
  for (const h of shapes.holes.filter(h => !h.command.startsWith("curl"))) assert.deepEqual(shellSteps(h.command), [], h.command);
});

const brief = (s: ShellStep) => [s.verb, typeof s.pr === "string" ? s.pr : "number" in s.pr ? s.pr.number : s.pr.branch, typeof s.repo === "string" ? s.repo : s.repo.is, ...(s.names.length ? [s.names.join(",")] : [])].join(" ");
const reads: [string, string[]][] = [
  // Which pull request, and where.
  ["gh pr merge 12 -R acme/app", ["merge 12 acme/app"]],
  ["gh -R acme/app pr merge 12 --squash --body 'closes 99'", ["merge 12 acme/app"]],
  ["gh pr -R=acme/app ready 12", ["ready 12 acme/app"]],
  ["gh pr merge https://github.com/acme/app/pull/12 --squash", ["merge 12 acme/app"]],
  ["gh pr ready https://app.graphite.com/github/pr/acme/app/12/Some-title", ["ready 12 acme/app"]],
  ["GH_REPO=acme/app gh pr ready 12", ["ready 12 acme/app"]],
  ["gh pr ready feat/x", ["ready feat/x folder"]],
  ["gh pr merge --squash 2>&1 | tail -1", ["merge current folder"]],
  ["gh pr merge > 12", ["merge current folder"]],
  ["gh pr edit 12 13 --add-label a,b", ["label 12 folder a,b", "label 13 folder a,b"]],
  ["gh api -X PUT repos/{owner}/{repo}/pulls/12/merge", ["merge 12 folder"]],
  // Variables and loops: plain numbers are filled in, anything else is an unknown pull request.
  ["for p in 12 13; do gh pr ready $p -R acme/app; done", ["ready 12 acme/app", "ready 13 acme/app"]],
  ["R=acme/app; N=12\ngh pr ready \"$N\" --repo \"${R}\"", ["ready 12 acme/app"]],
  ["P='12 13'; for p in $P; do gh pr close $p; done", ["close 12 folder", "close 13 folder"]],
  ["for p in $(cat list); do gh pr ready $p; done", ["ready unknown folder"]],
  ["gh pr ready $1", ["ready unknown folder"]],
  ["gh pr ready '$p'", ["ready $p folder"]],
  ["echo 12 | xargs gh pr ready", ["ready unknown folder"]],
  ["N=$(gh pr view --json number -q .number); gh pr merge $N", ["merge current folder"]],
  ["n=$(gh pr view feat/x --json number --jq '.number' 2>/dev/null) && gh pr edit \"$n\" --add-label a", ["label feat/x folder a"]],
  ["N=$(gh pr list --head x --json number -q '.[0].number'); gh pr merge $N", ["merge unknown folder"]],
  // Names.
  ["gh pr edit 12 --add-reviewer alice,bob --add-reviewer acme/team", ["ask-review 12 folder alice,bob,acme/team"]],
  ["gh api repos/acme/app/pulls/12/requested_reviewers -f 'reviewers[]=alice' -f 'reviewers[]=bob'", ["ask-review 12 acme/app alice,bob"]],
  ["gh api -X DELETE repos/acme/app/issues/12/labels/needs%20work", ["unlabel 12 acme/app needs work"]],
  ["gh pr create -d -l x -r alice", ["open-draft current folder", "ask-review current folder alice", "label current folder x"]],
  // Values of options are no pull request and no step.
  ["gh pr comment 12 --body 'gh pr merge 13'", ["comment 12 folder"]],
  ["gh pr comment 12 -b \"$(cat <<'EOF'\ngh pr merge 13\nit's done\nEOF\n)\" -R acme/app", ["comment 12 acme/app"]],
  ["gh pr review 12 -a", ["approve 12 folder"]],
  ["gh pr create --web", []], ["gh pr create --dry-run", []],
  // The API with its body on the command line or in a heredoc.
  ["curl -X POST -H 'Authorization: x' https://api.github.com/repos/acme/app/pulls/12/requested_reviewers -d '{\"reviewers\":[\"alice\"]}'", ["ask-review 12 acme/app alice"]],
  ["gh api -X PATCH repos/acme/app/pulls/12 --input - <<'E'\n{\"state\":\"closed\"}\nE", ["close 12 acme/app"]],
  ["curl https://api.github.com/repos/acme/app/pulls/12", []],
  ["curl https://example.com/pulls -d x=1", []],
  // Other shells and heredocs a shell runs.
  ["bash <<'E'\ngh pr merge 12\nE", ["merge 12 folder"]],
  ["ssh dev-box 'cd app && gh pr merge 12'", ["merge 12 unknown"]],
  ["sudo -u alice gh pr merge 12", ["merge 12 folder"]],
  ["if gh pr checks 12; then gh pr merge 12; else echo no; fi", ["merge 12 folder"]],
  ["(gh pr merge 12 &) && wait", ["merge 12 folder"]],
  ["ready() { gh pr ready \"$1\"; }; ready 12", ["ready unknown folder"]],
  ["GH=gh; $GH pr merge 12", ["merge 12 folder"]],
  // Not a step.
  ["grep -rn 'gh pr merge' . # gh pr merge 12", []], ["echo \"gh pr merge 12\"", []], ["gh run rerun 5", []], ["gh pr view 12 --comments", []], ["gt sync", []], ["gt restack && gt log", []], ["gh pr checkout 12", []], ["gh issue create --title x", []],
];
for (const [command, want] of reads) test(`a-pr-step-needs-permission: reads ${command.slice(0, 90).replace(/\n/g, " ")}`, () => assert.deepEqual(shellSteps(command).map(brief), want));

test("a-pr-step-needs-permission: gt submit says what it would open and mark ready, and a number that may be an issue's says so", () => {
  assert.deepEqual(shellSteps("gt submit --no-interactive -sp").map(s => s.submit), [{ publish: true, stack: true, updateOnly: false }]);
  assert.deepEqual(shellSteps("gt ss -u").map(s => s.submit), [{ publish: false, stack: true, updateOnly: true }]);
  assert.deepEqual(shellSteps("gt submit --branch her --publish").map(s => s.pr), [{ branch: "her" }]);
  assert.deepEqual(shellSteps("gh issue comment 12 -b x").map(s => s.maybeIssue), [true]);
  assert.deepEqual(shellSteps("gh pr comment 12 -b x").map(s => s.maybeIssue), [undefined]);
});
test("a-pr-step-needs-permission: a name in a variable is never taken for no name", () => {
  for (const c of ["gh pr edit 12 --add-label $L", "gh pr edit 12 --add-label a,$L", "gh api repos/acme/app/issues/12/labels -f \"labels[]=$L\"", "gh pr create -d --label \"$L\"", "glab mr update 5 --label $L"]) assert.equal(shellSteps(c).find(s => s.verb === "label")?.namesUnread, true, c);
  assert.equal(shellSteps("L=merge; gh pr edit 12 --add-label $L")[0]!.names[0], "merge");
});
test("a-pr-step-needs-permission: the folder a cd leaves the command in goes along", () => {
  assert.deepEqual(shellSteps("cd ~/work/app && cd ../other || exit 1; gh pr merge").map(s => s.dir), ["~/work/app/../other"]);
  assert.deepEqual(shellSteps("cd \"$D\"; gh pr merge").map(s => s.dir), ["unknown"]);
  assert.deepEqual(shellSteps("gh pr merge").map(s => s.dir), [null]);
});
test("a-pr-step-needs-permission: text nobody can read has no step, and a long one is no work", () => {
  for (const t of ["", "gh", "gh pr", "gh pr merge '", "gh \"", "gh $(", "gh `", "gh pr edit <<", "for", "for p in", "gh ${", "cd", "gt", "glab mr", "gh api", "gh api -X"]) assert.doesNotThrow(() => shellSteps(t), t);
  const long = `gh pr view 1\n${"cat <<A\n".repeat(3_000)}${"$(".repeat(3_000)}`, started = performance.now();
  shellSteps(long);
  assert.ok(performance.now() - started < 2_000, "it stays short");
});
test("a-pr-step-needs-permission: brackets in brackets take time with the length of the text, not its square", () => {
  const n = 60_000, rows: [string, string[]][] = [
    ["(".repeat(n) + " gh pr merge 1", ["merge 1 folder"]],
    ["X=" + "(".repeat(n) + " gh pr merge 1", ["merge 1 folder"]],
    ["(".repeat(n / 2) + " gh pr merge 1 " + ")".repeat(n / 2), ["merge 1 folder"]],
    ["((a) ".repeat(n / 5) + "; gh pr merge 1", ["merge 1 folder"]],
    ["(".repeat(n / 2) + "fi;".repeat(n / 6) + " gh pr merge 1", ["merge 1 folder"]],
    ["((N++)); ".repeat(n / 9) + "gh pr merge 1", ["merge 1 folder"]],
  ];
  for (const [command, want] of rows) {
    const started = process.cpuUsage(), got = shellSteps(command).map(brief), used = process.cpuUsage(started), ms = (used.user + used.system) / 1e3;
    assert.deepEqual(got, want, command.slice(0, 20));
    // The processor's time, so other work on the computer doesn't count. Read once per level it was over 10 s.
    assert.ok(ms < 3_000, `${command.slice(0, 20)} took ${Math.round(ms)} ms of processor time`);
  }
});
const more: [string, string[]][] = [
  // Heredocs: where the shell sees one, and what it runs of a body.
  ["echo '<<EOF'\ngh pr merge 12\nEOF", ["merge 12 folder"]],
  ["echo \"<<EOF\"\ngh pr merge 12\nEOF", ["merge 12 folder"]],
  ["echo \\<<EOF\ngh pr merge 12\nEOF", ["merge 12 folder"]],
  ["echo a # <<EOF\ngh pr merge 12\nEOF", ["merge 12 folder"]],
  ["echo $((1<<EOF))\ngh pr merge 12\nEOF", ["merge 12 folder"]],
  ["cat <<EOF\n$(gh pr merge 12)\nEOF", ["merge 12 folder"]],
  ["cat <<EOF\nit's `gh pr merge 12`\nEOF", ["merge 12 folder"]],
  ["cat <<'EOF'\n$(gh pr merge 12)\nEOF", []],
  ["cat <<\\EOF\n$(gh pr merge 12)\nEOF", []],
  ["cat <<EOF\n\\$(gh pr merge 12)\nEOF", []],
  ["cat <<EOF\ngh pr merge 12\nEOF", []],
  ["cat <<EOF\n$(cat <<A\n$(gh pr merge 12)\nA\n)\nEOF", ["merge 12 folder"]],
  ["cat <<EOF\nEOF; x\nit's\nEOF\ngh pr merge 12", ["merge 12 folder"]],
  ["cat <<'A B'\nit's\nA B\ngh pr merge 12", ["merge 12 folder"]],
  ["cat <<EOF \\\n| wc\ngh pr merge 13\nEOF\ngh pr merge 12", ["merge 12 folder"]],
  ["x=\"$(cat <<EOF\ngh pr merge 13\nEOF)\"; gh pr merge 12", ["merge 12 folder"]],
  ["gh pr comment 12 -b \"$(cat <<EOF\nIt's $(git log -1)\nEOF\n)\"", ["comment 12 folder"]],
  ["gh pr merge 3<<EOF\nx\nEOF", ["merge current folder"]],
  // Commands inside other words.
  ["echo \"${X:-$(gh pr merge 12)}\"", ["merge 12 folder"]],
  ["echo ${X:-`gh pr merge 12`}", ["merge 12 folder"]],
  ["echo $(case $y in a) gh pr merge 12;; esac)", ["merge 12 folder"]],
  ["echo \"$(echo ')'; gh pr merge 12)\"", ["merge 12 folder"]],
  ["echo \"$(echo x # it's\ngh pr merge 12)\"", ["merge 12 folder"]],
  ["echo $'it\\'s'; gh pr merge 12", ["merge 12 folder"]],
  ["echo `echo \\`gh pr merge 12\\``", ["merge 12 folder"]],
  // Options in a variable.
  ["R='-R acme/app'; gh pr merge 12 $R", ["merge 12 acme/app"]],
  ["F='--add-label x'; gh pr edit 12 $F", ["label 12 folder x"]],
  ["F='--add-label x'; gh pr edit 12 -t \"$F\"", ["update 12 folder"]],
  ["GH='gh -R acme/app'; $GH pr merge 12", ["merge 12 acme/app"]],
  ["g() { GH_TOKEN=x gh \"$@\"; }; g pr merge 12", ["merge 12 folder"]],
  ["g() { gh \"$@\"; }; g pr view 12", []],
  // Every address of a curl command.
  ["curl -X PUT https://api.github.com/repos/acme/app/pulls/12/merge https://api.github.com/repos/acme/app/pulls/13/merge", ["merge 12 acme/app", "merge 13 acme/app"]],
  ["curl -X PUT --url https://api.github.com/repos/acme/app/pulls/12/merge --url https://api.github.com/repos/acme/app/pulls/13/merge", ["merge 12 acme/app", "merge 13 acme/app"]],
  ["curl https://example.com --next -X PUT api.github.com/repos/acme/app/pulls/12/merge", ["merge 12 acme/app"]],
  ["curl -X PUT https://api.github.com/repos/acme/app/pulls/12/merge -: https://api.github.com/repos/acme/app/pulls/13/merge", ["merge 12 acme/app"]],
  ["curl -X PUT 'HTTPS://API.github.com/repos/acme/app/pulls/{12,13}/merge'", ["merge 12 acme/app", "merge 13 acme/app"]],
  ["curl -X PUT 'https://api.github.com/repos/acme/app/pulls/[12-13]/merge'", ["merge unknown acme/app"]],
  // GitLab keeps its host, and gh on another host is a repository nobody here knows.
  ["glab mr merge 5 -R https://gitlab.corp.example/team/app", ["merge 5 gitlab.corp.example/team/app"]],
  ["glab mr merge 5 -R gitlab.corp.example/team/app", ["merge 5 gitlab.corp.example/team/app"]],
  ["glab mr merge 5 -R git@gitlab.corp.example:team/app.git", ["merge 5 gitlab.corp.example/team/app"]],
  ...["-s 5", "-d 5", "-s -d 5", "-sd 5", "-y -s 5", "5 -s -d", "-m x -s 5", "--squash-message x -d 5"].map((c): [string, string[]] => [`glab mr merge ${c} -R team/app`, ["merge 5 team/app"]]),
  ["glab mr accept -s 5 -R team/app", ["merge 5 team/app"]],
  ["glab mr create -s topic -d text -R team/app", ["open current team/app"]],
  ["gh pr merge 5 --disable-auto", ["stop-merge 5 folder"]],
  ["gh pr merge 5 --disable-auto=false", ["merge 5 folder"]],
  ["gh pr merge 5 --disable-auto --disable-auto=false", ["merge 5 folder"]],
  ["gh pr merge 5 --disable-auto=false --disable-auto", ["stop-merge 5 folder"]],
  ["gh pr merge 5 --auto $X", ["merge-when-ready 5 folder"]],
  ["X=--squash; gh pr merge 5 --disable-auto $X", ["stop-merge 5 folder"]],
  ["gh api -X PUT repos/acme/app/pulls/5/merge $X", ["merge 5 acme/app"]],
  ["glab api -X PUT projects/acme%2Fapp/merge_requests/5/merge $X", ["merge 5 acme/app"]],
  // Whether it is merged: a question.
  ["gh api repos/acme/app/pulls/5/merge", []],
  ["gh api repos/acme/app/pulls/$N/merge --silent", []],
  ["curl -H \"Authorization: Bearer $T\" https://api.github.com/repos/acme/app/pulls/5/merge", []],
  ["gh api repos/acme/app/pulls/5 $X", []],
  ["gh api repos/acme/app/pulls/5/files $X", []],
  ["glab api projects/acme%2Fapp/merge_requests/5/merge", []],
  ["X=--silent; gh api repos/acme/app/pulls/5/merge $X", []],
  ["glab mr merge 5 -R team/sub/app", ["merge 5 team/sub/app"]],
  ["glab mr merge https://code.example/team/app/-/merge_requests/5", ["merge 5 code.example/team/app"]],
  ["gh pr merge 5 -R github.com/acme/app", ["merge 5 acme/app"]],
  ["gh pr merge 5 -R git.example/acme/app", ["merge 5 unknown"]],
  ["gh api --hostname git.example -X PUT repos/acme/app/pulls/5/merge", ["merge 5 unknown"]],
  // The repository a command is told by its environment.
  ["export GH_REPO=acme/app; gh pr merge 5", ["merge 5 acme/app"]],
  // A variable that only some branches set.
  ["if x; then N=12; fi; gh pr merge $N", ["merge unknown folder"]],
  ["if x; then N=12; else N=12; fi; gh pr merge $N", ["merge 12 folder"]],
  ["if x; then N=12; else N=13; fi; gh pr merge $N", ["merge unknown folder"]],
  ["if x; then N=12; else exit 1; fi; gh pr merge $N", ["merge unknown folder"]],
  ["[ -n \"$A\" ] && N=12\ngh pr merge $N", ["merge unknown folder"]],
  ["cd app && N=12\ngh pr merge $N", ["merge unknown folder"]],
  ["cd app && N=12 && gh pr merge $N", ["merge 12 folder"]],
  ["cd app && N=12 && [ -n \"$A\" ] && M=13; gh pr merge \"$N\"; gh pr close $M", ["merge unknown folder", "close unknown folder"]],
  ["cd app && R=acme/app; gh pr merge 12 -R $R", ["merge 12 acme/app"]],
  ["cd app && N=12; N=12; gh pr merge $N", ["merge 12 folder"]],
  ["N=12; cd app && N=12; gh pr merge $N", ["merge 12 folder"]],
  // The number of a pull request that was looked up somewhere else.
  ["gh pr merge $(gh pr view topic -R other/app --json number -q .number)", ["merge unknown folder"]],
  ["N=$(gh pr view topic --json number -q .number --repo=other/app); gh pr merge $N", ["merge unknown folder"]],
  ["N=$(GH_REPO=other/app gh pr view --json number -q .number); gh pr merge $N", ["merge unknown folder"]],
  ["N=$(GH_PAGER=cat gh pr view topic --json number -q .number); gh pr merge $N", ["merge topic folder"]],
  // A shell of its own has what it was given.
  ["N=12; bash -c 'gh pr merge $N'", ["merge unknown folder"]],
  ["N=12; bash -c \"gh pr merge $N\"", ["merge 12 folder"]],
  ["for n in 12 13; do bash -c \"gh pr merge $n\"; done", ["merge 12 folder", "merge 13 folder"]],
  ["export N=12; bash -c 'gh pr merge $N'", ["merge 12 folder"]],
  ["N=12; N=13 bash -c 'gh pr merge $N'; gh pr close $N", ["merge 13 folder", "close 12 folder"]],
  ["GH_REPO=other/app bash -c 'gh pr merge 12'; gh pr close 12", ["merge 12 other/app", "close 12 folder"]],
  ["N=12; bash <<E\ngh pr merge $N\nE", ["merge 12 folder"]],
  ["N=12; bash <<'E'\ngh pr merge $N\nE", ["merge unknown folder"]],
  // A heredoc without quotes is filled in before the new shell starts, so what that one is given or sets itself says nothing.
  ["V=merge; V=view bash <<E\ngh pr $V 12\nE", ["unread unknown folder"]],
  ["bash <<E\nV=view\ngh pr ${V} 12\nE", ["unread unknown folder"]],
  ["N=12; N=13 bash <<E\ngh pr merge $N\nE", ["merge unknown folder"]],
  ["bash <<E\nfor n in 12 13; do gh pr merge $n; done\nE", ["merge unknown folder"]],
  ["ssh dev-box <<E\nN=12\ngh pr merge $N -R acme/app\nE", ["merge unknown acme/app"]],
  ["V=merge; V=view bash <<'E'\ngh pr $V 12\nE", []],
  ["GH_REPO=other/app N=13 bash <<E\ngh pr merge 12\nE", ["merge 12 other/app"]],
  ["N=12; bash <<E\nM=13\ngh pr merge $N\nE", ["merge 12 folder"]],
  ["N=12; eval 'gh pr merge $N'", ["merge 12 folder"]],
  // On another computer nothing of this one is known.
  ["ssh dev-box 'gh pr merge 12 -R acme/app'", ["merge 12 acme/app"]],
  ["export GH_REPO=acme/app; ssh dev-box 'gh pr merge 12'", ["merge 12 unknown"]],
  ["N=12; ssh dev-box \"gh pr merge $N -R acme/app\"", ["merge 12 acme/app"]],
  ["export N=12; ssh dev-box 'gh pr merge $N -R acme/app'", ["merge unknown acme/app"]],
  // Letters written as numbers.
  ["gh pr $'\\x6derge' 12", ["merge 12 folder"]],
  ["gh pr $'\\155erge' 12", ["merge 12 folder"]],
  // What it does stands in a variable.
  ["hub \"$V\" -m T", ["unread unknown folder"]],
  ["gh pr view 12; curl -X POST \"$HOOK\" -d hello", []],
  // Several changes in one call.
  ["glab api projects/acme%2Fapp/merge_requests/5 -X PUT -f state_event=close -f add_labels=docs", ["close 5 acme/app", "label 5 acme/app"]],
  ["glab api projects/acme%2Fapp/merge_requests/5 -X PUT -f target_branch=main -f reviewer_ids=7", ["ask-review 5 acme/app", "retarget 5 acme/app"]],
  ["glab api projects/acme%2Fapp/merge_requests/5 -X PUT -f title=x", ["update 5 acme/app"]],
  // An option that is said to be off.
  ...["-d=false", "-d=0", "-d=F", "--draft=false", "--draft=0"].map((d): [string, string[]] => [`gh pr create ${d} --fill`, ["open current folder"]]),
  ...["-d", "-d=true", "-d=1", "--draft=true"].map((d): [string, string[]] => [`gh pr create ${d} --fill`, ["open-draft current folder"]]),
  ["gh pr edit 12 --add-label 0", ["label 12 folder 0"]],
  // A body that begins on a new line.
  [`curl https://api.github.com/graphql --json '{"query":"\\nmutation{mergePullRequest(input:{pullRequestId:\\"P\\"}){clientMutationId}}"}'`, ["merge unknown folder"]],
  ["gh api -X PATCH repos/acme/app/pulls/comments/$1 -f body=x", ["comment unknown acme/app"]],
  // Several states in one call.
  ["gh api -X PATCH repos/acme/app/pulls/12 -f state=open -f state=closed", ["close 12 acme/app", "reopen 12 acme/app"]],
];
for (const [command, want] of more) test(`a-pr-step-needs-permission: also reads ${command.slice(0, 90).replace(/\n/g, " ")}`, () => assert.deepEqual(shellSteps(command).map(brief), want));

test("a-pr-step-needs-permission: more steps than can be checked say so, also in one call", () => {
  const call = (n: number) => `curl -X PUT ${Array.from({ length: n }, (_, i) => `https://api.github.com/repos/acme/app/pulls/${i + 1}/merge`).join(" ")}`;
  assert.equal(shellSteps(call(200)).some(s => s.verb === "unread"), false);
  assert.deepEqual(shellSteps(call(201)).filter(s => s.verb === "unread").map(s => s.because), ["count"]);
});

test("a-pr-step-needs-permission: whether a new pull request is a draft is read from its own input", () => {
  const verbs = (c: string) => shellSteps(c).map(s => s.verb), q = (input: string) => `gh api graphql -f query='mutation{createPullRequest(input:{${input}}){pullRequest{number}}}'`;
  assert.deepEqual(verbs(q('title:"x",draft:true')), ["open-draft"]);
  for (const input of ['title:"draft: true",draft:false', 'title:"draft: true"', 'title:"a \\" draft: true"', 'body:"""draft: true"""', 'title:"x" # draft: true\n', "title:\"x\",draft:$d"]) assert.deepEqual(verbs(q(input)), ["open"], input);
  assert.deepEqual(verbs("gh api graphql -f query='mutation{a:createPullRequest(input:{draft:true}){x} b:createPullRequest(input:{draft:false}){x}}'"), ["open"]);
  const json = (query: string) => `curl https://api.github.com/graphql -d '${JSON.stringify({ query })}'`;
  assert.deepEqual(verbs(json('mutation{createPullRequest(input:{title:"draft: true",draft:false}){x}}')), ["open"]);
  assert.deepEqual(verbs(json('mutation{createPullRequest(input:{title:"x",draft:true}){x}}')), ["open-draft"]);
  assert.deepEqual(verbs("gh api graphql -f query='mutation{updatePullRequest(input:{pullRequestId:\"x\",state:CLOSED,baseRefName:\"main\"}){x}}'"), ["retarget", "close"]);
});
test("a-pr-step-needs-permission: a command that can't be read to its end says so when it may hold a step, and only then", () => {
  const because = (c: string) => shellSteps(c).filter(s => s.verb === "unread").map(s => s.because), filler = `echo ${"x".repeat(80_000)}`, nest = (inner: string, n: number) => { let c = inner; for (let i = 0; i < n; i++) c = `echo $(${c})`; return c; };
  assert.deepEqual(because(`gh pr merge 12; ${filler}`), ["size"]);
  assert.deepEqual(because(`gh pr view 12 <<'E'\n${"y ".repeat(210_000)}\nE`), ["size"]);
  assert.deepEqual(because(filler), []);
  assert.deepEqual(because(`cat > notes.md <<'E'\n${"gh pr merge 12\n".repeat(9_000)}E`), [], "a long text beside a short command");
  assert.deepEqual(because(nest("gh pr merge 12", 6)), ["depth"]);
  assert.deepEqual(because(nest("date", 6)), []);
  assert.deepEqual(because(Array.from({ length: 230 }, (_, i) => `gh pr ready ${i}`).join("\n")), ["count"]);
  for (const c of ["gh pr $DO 12", "gh $WHAT merge 12", "gh pr edit 12 $FLAGS", "gh pr create -d $FLAGS", "gh api -X $M repos/acme/app/pulls/12/merge", "gh api -X PUT \"repos/acme/app/pulls/12/$W\"", "glab mr $DO 5",
    ...["gh api repos/acme/app/pulls/5/merge $X", "gh api $X repos/acme/app/pulls/5/merge", 'gh api repos/acme/app/pulls/5/merge "${ARGS[@]}"', "gh api -X GET repos/acme/app/pulls/5/merge $X", "gh api repos/acme/app/pulls/5/merge -H $X", "gh api repos/acme/app/pulls/$N/merge $X", "hub api repos/acme/app/pulls/5/merge $X",
      ...["-X PUT", "-XPUT", "--method PUT", "--method=PUT", "-X POST", "-X PATCH"].flatMap(m => [["gh", "repos/acme/app/pulls/5/merge"], ["glab", "projects/acme%2Fapp/merge_requests/5/merge"]].flatMap(([p, at]) => [`${p} api ${m} $X ${at}`, `${p} api $X ${m} ${at}`, `${p} api $X ${at} ${m}`])),
      "curl -X PUT $X https://api.github.com/repos/acme/app/pulls/5/merge", "curl $X https://api.github.com/repos/acme/app/pulls/5/merge -X PUT",
      "curl $X https://api.github.com/repos/acme/app/pulls/5/merge", "curl https://api.github.com/repos/acme/app/pulls/5/merge $X", "curl -s --url https://api.github.com/repos/acme/app/pulls/5/merge -H $X",
      "glab api projects/acme%2Fapp/merge_requests/5/merge $X", "glab api $X projects/acme%2Fapp/merge_requests/5/merge",
      "gh pr merge 5 --disable-auto $X", "gh pr merge $X 5 --disable-auto", "gh pr merge 5 --disable-auto=$X", "gh pr merge $X --disable-auto"]]) assert.deepEqual(because(c), ["words"], c);
  for (const c of ["gh api -X PATCH repos/acme/app/pulls/12 --input body.json", "gh api repos/acme/app/pulls --input body.json", "curl -X PATCH https://api.github.com/repos/acme/app/pulls/12 -d @body.json"]) assert.deepEqual(because(c), ["file"], c);
  assert.deepEqual(because("gh api -X PATCH repos/acme/app/pulls/12 -F body=@body.md"), []);
  for (const c of ["gh run $DO 5", "gh pr view $N", "gh api \"$URL\"", "gh pr edit $N -t x", "gh pr create -d -t \"$T\" -b \"$B\"", "gh api -X POST repos/acme/app/git/$W"]) assert.deepEqual(because(c), [], c);
});
test("a-pr-step-needs-permission: the top of the repository is a folder of its own", () => {
  const dirs = (c: string) => shellSteps(c).map(s => s.dir), top = "\u0006";
  assert.deepEqual(dirs('cd "$(git rev-parse --show-toplevel)" && gh pr merge 12'), [top]);
  assert.deepEqual(dirs('cd "$(git rev-parse --show-toplevel)"; cd ../other; gh pr merge'), [`${top}/../other`]);
  assert.deepEqual(dirs('cd "$(git rev-parse --show-toplevel)/web" && gh pr merge'), [`${top}/web`]);
  assert.deepEqual(dirs('ROOT=$(git rev-parse --show-toplevel); cd /tmp; cd "$ROOT" && gh pr merge'), [top]);
  assert.deepEqual(dirs('cd /w/app/web; ROOT=$(git rev-parse --show-toplevel); cd /tmp; cd "$ROOT/x" && gh pr merge'), [`/w/app/web/${top}/x`]);
  assert.deepEqual(shellSteps('git switch topic && cd "$(git rev-parse --show-toplevel)" && gh pr merge').map(brief), ["merge topic folder"]);
});
test("a-pr-step-needs-permission: heredocs take time with the length of the text, not its square", () => {
  const n = 60_000, rows: [string, string[]][] = [
    ["echo '<<A' \"<<B\"\n".repeat(n / 16) + "gh pr merge 1", ["merge 1 folder"]],
    ["cat <<A\n$(date)\nA\n".repeat(n / 18) + "gh pr merge 1", ["merge 1 folder"]],
    ["cat <<A\n" + "$(date) ".repeat(n / 8) + "\nA\ngh pr merge 1", ["merge 1 folder"]],
    ["cat <<A\n" + "$(".repeat(n / 2) + "\nA\ngh pr merge 1", ["merge 1 folder"]],
    ["cat <<A\n".repeat(n / 8) + "gh pr merge 1", ["merge 1 folder"]],
    ["V=1 bash <<A\n" + "x=$V \\\\".repeat(n / 7) + "\nA\ngh pr merge 1", ["merge 1 folder"]],
    ["V=1 bash <<A\n" + "for".repeat(n / 3) + " ".repeat(n) + "\nA\ngh pr merge 1", ["merge 1 folder"]],
    ["echo ${X:-$(date)} ".repeat(n / 19) + "; gh pr merge 1", ["merge 1 folder"]],
  ];
  for (const [command, want] of rows) {
    const started = process.cpuUsage(), got = shellSteps(command).filter(s => s.verb !== "unread").map(brief), used = process.cpuUsage(started), ms = (used.user + used.system) / 1e3;
    assert.deepEqual(got, want, command.slice(0, 20));
    assert.ok(ms < 3_000, `${command.slice(0, 20)} took ${Math.round(ms)} ms of processor time`);
  }
});
