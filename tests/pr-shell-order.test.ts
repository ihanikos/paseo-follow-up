import assert from "node:assert/strict";
import { test } from "node:test";
import { shellSteps, type ShellStep } from "../shared/pr-shell";

// a-pr-step-needs-permission: what stands before a step in the same command decides which pull request it is about. Invented data only.

const brief = (s: ShellStep) => [s.verb, typeof s.pr === "string" ? s.pr : "number" in s.pr ? s.pr.number : s.pr.branch, ...(s.dir === null ? [] : [`in ${s.dir}`])].join(" ");
const reads: [string, string[]][] = [
  // The branch a command changes first.
  ["git switch other && gh pr merge", ["merge other"]],
  ["git checkout other; gh pr ready", ["ready other"]],
  ["git switch -c fresh; gh pr ready", ["ready fresh"]],
  ["git checkout -b fresh origin/main && gh pr create --draft", ["open-draft fresh"]],
  ["gh pr checkout 12 && gh pr merge", ["merge 12"]],
  ["gh co 12 && gh pr ready", ["ready 12"]],
  ["glab mr checkout 12 && glab mr merge", ["merge 12"]],
  ["gt checkout b && gt merge", ["merge b"]],
  ["git rebase main topic; gh pr merge", ["merge topic"]],
  ["git switch other && echo $(gh pr view --json number -q .number) && gh pr merge \"$(gh pr view --json number -q .number)\"", ["merge other"]],
  ["B=other; git switch \"$B\" && gh pr merge", ["merge other"]],
  ...["gt down", "gt up 2", "gt top", "gt bottom", "gt create -m x", "gt get", "gt checkout", "git switch -", "git checkout -", "git switch \"$X\"", "git switch --detach v1", "gh pr checkout", "gh pr checkout 12 -R other/app", "git worktree add ../x", "git branch -m new", "git bisect start", "gh pr merge 3 -d", "for b in x y; do git switch $b; done", "[ -n \"$X\" ] && git switch other; true", "if x; then git switch other; fi"].map((c): [string, string[]] => [`${c}; gh pr ready`, [...(c.includes("merge 3") ? ["merge 3"] : []), "ready unknown"]]),
  ["for i in 1 2; do gh pr ready; git switch other; done", ["ready unknown"]],
  // What leaves it as it was.
  ...["git checkout -- other", "git checkout main a.txt", "git checkout .", "git rebase main", "git pull --rebase", "git branch other", "git worktree list", "git fetch origin main", "gt restack", "gt log", "gh pr diff 12"].map((c): [string, string[]] => [`${c}; gh pr ready`, ["ready current"]]),
  // Another folder's branch is another one, where it surely is.
  ["cd /a && git switch other; cd /b && gh pr merge", ["merge current in /b"]],
  ["git -C /a switch other; cd /a; gh pr merge", ["merge other in /a"]],
  ["git -C /a/b switch other; cd /a; gh pr merge", ["merge unknown in /a"]],
  ["git -C ../x switch other; gh pr merge", ["merge unknown"]],
  // A folder ends with its bracket.
  ["(cd /a && ls); gh pr merge", ["merge current"]],
  ["X=$(cd /a && pwd); gh pr merge", ["merge current"]],
  ["(cd /a; gh pr ready); gh pr merge", ["ready current in /a", "merge current"]],
  ["(git switch other); gh pr merge", ["merge other"]],
  ["case $x in a) cd /a;; esac; gh pr merge", ["merge current in unknown"]],
  ["cd /a; cd -; gh pr merge", ["merge current in unknown"]],
  ["pushd /a; popd; gh pr merge", ["merge current in unknown"]],
  ["bash -c 'cd /a'; gh pr merge", ["merge current"]],
  ["cd /b; gt merge --cwd /a", ["merge current in /a"]],
  ["env -C /a gh pr merge 12; gh pr ready 12", ["merge 12 in /a", "ready 12"]],
  ["cd /b; env --chdir=a X=1 gh pr merge 12", ["merge 12 in /b/a"]],
  ["env --chdir /a bash -c 'gh pr merge 12'; gh pr ready 12", ["merge 12 in /a", "ready 12"]],
  ["env -C \"$D\" gh pr merge 12", ["merge 12 in unknown"]],
  // Another computer's folder, and its branch.
  ["ssh dev-box 'cd ~/app && gh pr merge 12'; gh pr ready 12", ["merge 12 in unknown", "ready 12"]],
  ["ssh dev-box 'cd ~/app && git switch other'; gh pr merge", ["merge current"]],
  // A pipe's first part changes nothing behind it; its last one does so in some shells.
  ["N=1; N=2 | cat; gh pr merge $N", ["merge 1"]],
  ["N=1; echo 2 | read N; gh pr merge $N", ["merge unknown"]],
  ["cd /a | cat; gh pr merge 12", ["merge 12"]],
  ["ls | cd /a; gh pr merge 12", ["merge 12 in unknown"]],
  // A function does nothing until it is called, and nobody follows whether it is.
  ["f() { N=1; }; gh pr merge $N", ["merge unknown"]],
  ["f() { cd /a; }; gh pr merge 12", ["merge 12 in unknown"]],
  ["function f { N=1; }\ngh pr merge $N", ["merge unknown"]],
  ["f()\n{\n  git switch other\n}\ngh pr merge", ["merge unknown"]],
  ["f() { N=1; gh pr merge $N; }; f", ["merge 1"]],
  ["{ N=1; }; gh pr merge $N", ["merge 1"]],
  // The same repository, in other words.
  ["cd \"$(git rev-parse --show-toplevel)\"; gh pr merge", ["merge current in \u0006"]],
  ["R=$(git rev-parse --show-toplevel); cd sub && ls; cd $R && gh pr merge", ["merge current in \u0006"]],
  ["cd /a; R=$(git rev-parse --show-toplevel 2>/dev/null); cd /b; cd \"$R\"; gh pr merge", ["merge current in /a/\u0006"]],
  ["cd $HOME/x && gh pr merge", ["merge current in ~/x"]],
  ["D=$PWD; cd /a; cd $D; gh pr merge", ["merge current"]],
  // A number that was asked for before the branch changed.
  ["N=$(gh pr view --json number -q .number); gh pr merge $N", ["merge current"]],
  ["N=$(gh pr view --json number -q .number); git switch other; gh pr merge $N", ["merge unknown"]],
  // A variable that may have another value by then.
  ["N=12; read N < f; gh pr merge $N", ["merge unknown"]],
  ["gh pr list | while read N; do gh pr merge $N; done", ["merge unknown"]],
  ["N=1; for i in 1 2; do gh pr merge $N; N=2; done", ["merge unknown"]],
  ["N=1; [ x ] && N=2; gh pr merge $N", ["merge unknown"]],
  ["N=1; [ x ] || N=2\ngh pr merge $N", ["merge unknown"]],
  ["if x; then N=1; else N=2; fi; gh pr merge $N", ["merge unknown"]],
  ["case $x in a) N=1;; b) N=2;; esac; gh pr merge $N", ["merge unknown"]],
  ["N=1; ((N++)); gh pr merge $N", ["merge unknown"]],
  ["N=1; N+=2; gh pr merge $N", ["merge unknown"]],
  ["N=1; unset N; gh pr merge $N", ["merge unknown"]],
  ["N=1; printf -v N %s 2; gh pr merge $N", ["merge unknown"]],
  // And one that can't.
  ["N=1; N=2; gh pr merge $N", ["merge 2"]],
  ["N=1; (N=2); gh pr merge $N", ["merge 1"]],
  ["cd /a && N=2 && gh pr merge $N", ["merge 2 in /a"]],
  ["N=1; if x; then N=2; gh pr merge $N; fi", ["merge 2"]],
  ["for p in 1 2; do N=$p; gh pr merge $N; done; for p in 3; do N=$p; gh pr close $N; done", ["merge 1", "merge 2", "close 3"]],
  // Programs and their options.
  ["gh pr revert 12", ["open current"]], ["gh pr revert 12 --draft -t x", ["open-draft current"]],
  ["hub api -X PUT repos/example/app/pulls/12/merge", ["merge 12"]],
  ["glab mr approve 1 2", ["approve 1", "approve 2"]],
  ["bash send.sh \"gh pr merge 12 is blocked\"", []], ["bash -lc 'gh pr merge 12'", ["merge 12"]], ["bash -o pipefail -ec 'gh pr merge 12'", ["merge 12"]], ["sh -s <<E\ngh pr merge 12\nE", ["merge 12"]], ["bash send.sh <<E\ngh pr merge 12\nE", []], ["ssh dev-box 'gh pr merge 12'", ["merge 12 in unknown"]],
  ["gh pr comment 12 --body -h", ["comment 12"]], ["gh pr comment 12 --body x --help", []], ["gh pr merge -h", []], ["gt merge --help", []], ["glab mr merge 3 -h", []],
];
for (const [command, want] of reads) test(`a-pr-step-needs-permission: in order, ${command.slice(0, 100).replace(/\n/g, " ")}`, () => assert.deepEqual(shellSteps(command).map(brief), want));

test("a-pr-step-needs-permission: gt takes the stack along, and what goes with a submit too", () => {
  const of = (c: string) => shellSteps(c).map(s => `${s.verb} ${s.stack ?? "one"}`);
  assert.deepEqual(of("gt merge"), ["merge down"]);
  assert.deepEqual(of("gt submit -m --reviewers dana-k --comment hi"), ["submit down", "ask-review down", "merge-when-ready down", "comment down"]);
  assert.deepEqual(of("gt submit --stack --rerequest-review"), ["submit all", "ask-review all"]);
  assert.deepEqual(of("gt ss -m"), ["submit all", "merge-when-ready all"]);
  assert.deepEqual(of("gh pr merge"), ["merge one"]);
});
test("a-pr-step-needs-permission: a text that is made to be slow is read as fast as any other", () => {
  const fill = (piece: string, n = 65_000) => piece.repeat(Math.ceil(n / piece.length)).slice(0, n);
  const slow: Record<string, string> = {
    heredocs: `gh pr merge 1\n${fill("cat <<word\n")}`, heredocsOneLine: `gh pr merge 1\n${fill("<<word ")}`, query: `gh api graphql -f query='${fill("query ")}'`, queries: fill("gh api graphql -f query=query\n"), holes: `gh pr merge 1; echo "${fill("$a")}"`, names: `gh pr merge 1; echo "${Array.from({ length: 9_000 }, (_, i) => `$a${i}`).join("")}"`,
    known: `gh pr merge 1; ${Array.from({ length: 3_500 }, (_, i) => `a${i}=1;`).join("")} echo "${Array.from({ length: 3_500 }, (_, i) => `$a${i}`).join("")}"`, doubled: `gh pr merge 1; A=xxxxxxxxxx; ${fill("A=$A$A;", 6_000)} echo $A`,
    brackets: `gh pr merge 1; ${fill("(")}`, nested: `gh pr merge 1; ${fill("$(")}`, chains: `gh pr merge 1; ${fill("a=1;", 30_000)}${fill("x&&y;", 30_000)}`, loops: `gh pr merge 1; ${fill("for i in 1; do ", 60_000)}`, folders: `gh pr merge 1; ${fill("cd a;", 60_000)}`, moves: `gh pr merge 1; ${fill("git switch a;", 60_000)}`, spaces: `gh pr merge 1; ${fill("a ")}`, quotes: `gh pr merge 1; ${fill("'a'\"b\"")}`, cases: `gh pr merge 1; ${fill("case x in a) ")}`,
  };
  for (const [name, text] of Object.entries(slow)) { shellSteps("gh pr merge 1"); const from = performance.now(); shellSteps(text); const ms = performance.now() - from; assert.ok(ms < 1_500, `${name}: ${Math.round(ms)} ms`); if (process.env.TIMES) console.log(name, Math.round(ms)); }
});
test("a-pr-step-needs-permission: a long file beside a step hides nothing, and our own marks in a text mean nothing", () => {
  assert.deepEqual(shellSteps(`cat > notes.md <<'E'\n${"a long line of notes\n".repeat(6_000)}E\ngh pr merge 12`).map(brief), ["merge 12"]);
  assert.deepEqual(shellSteps("gh pr merge \u000412\u0001").map(brief), ["merge 12"]);
});
