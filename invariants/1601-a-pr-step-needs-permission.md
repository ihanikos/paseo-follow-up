1601. **A pull request step needs permission** (`a-pr-step-needs-permission`). An agent takes a step others can see on a
   pull request (ready or back to draft, reviewers, labels, assignees, base branch, merging) only when the repository's PR
   workflow says so, when the developer asked that agent for it in a message of their own, or when they press the card
   that asks. One table says which step is which (`shared/pr-steps.ts`), one gate stands right before the act
   (`StepGate` in `server/pr-steps-gate.ts`), and the bridge refuses an agent's write that didn't pass it
   (`PR_WRITES`). What can't be read counts as no. A message allows one step on a pull request once, also after a
   restart. A message to an agent is one to the agents it started, by Paseo's parent link; one above that isn't loaded is
   never read and allows nothing (`agentsAbove`). An agent's shell commands (gh, gt, glab, GitHub's API) pass the same gate right
   before they run (`PrShellGuard`): every pull request the command would touch, a stack's too, and one the text doesn't say is
   asked for by number. While Follow-up isn't running, or gives no first answer within three seconds, a command runs
   unchecked and `pr-guard.log` says so; once it said that there is a step, a missing answer stops the command. A command that takes no step always runs, whatever is broken; one that may take a step where its text
   can't be read stops and says how to write it.
   A register_pr `agentMerges` answer is no permission. The card is the worker's:
   it names the step and the pull request, a press runs only that, once, asked twice is one card, and one whose
   pull request was merged or closed since runs nothing and says so; a new commit ends a merge's card, other steps still run.
   "It" allows a step only when one pull request can be meant. After Not now, or when the developer removed the card, it isn't asked again by itself. A setting
   that would let agents do more takes the same press when an agent changes it. "Always in this repository" on the card
   saves the setting for that one repository and takes the step, or does neither; it is offered only where a setting
   could allow the step. Settings shows each step's switch, and nobody's choice about replies as "Not chosen yet". Stopping a merge is free and says why.
   2026-12-29, the developer: "if the PR workflow allows the agent to do it himself, sure, but if not, he needs the user
   to explicitly allow him to". Guarded by `tests/pr-steps-gate.test.ts`, `tests/pr-steps-words.test.ts`,
   `tests/pr-step-settings.test.ts`, `tests/pr-step-switches.test.ts`, `tests/reply-tick.test.ts`,
   `tests/a-word-passes-down.test.ts`, `tests/pr-shell-order.test.ts`, `tests/pr-shell-guard.test.ts` and `tests/pr-guard-hook.test.ts`.
