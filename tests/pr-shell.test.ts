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
  ["ssh dev-box 'cd app && gh pr merge 12'", ["merge 12 folder"]],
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
