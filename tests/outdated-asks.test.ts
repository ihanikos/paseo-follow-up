import test from "node:test";
import assert from "node:assert/strict";
import { judgeAsk, namedPrs, type AskFacts, type OpenAsk, type PrFact } from "../shared/outdated-asks";

const DAY = 86_400_000, now = Date.parse("2026-01-20T10:00:00Z");
const ago = (days: number) => new Date(now - days * DAY).toISOString();
const ask = (patch: Partial<OpenAsk> = {}): OpenAsk => ({ id: "ws/Q1", kind: "question", title: "Merge #12", body: [], options: [], links: [], askedAt: ago(5), agentLoaded: true, held: null, repos: ["acme/app"], archived: false, taskDropped: false, ...patch });
const merged = (days = 2): PrFact => ({ state: "MERGED", endedAt: ago(days), openedAt: ago(9), title: "Retry the parcel lookup" });
const facts = (prs: Record<string, PrFact> = { "acme/app#12": merged() }, patch: Partial<AskFacts> = {}): AskFacts => ({ now, prs: new Map(Object.entries(prs)), answered: [], quietDays: 14, ...patch });
const verdict = (a: Partial<OpenAsk>, f = facts()) => judgeAsk(ask(a), f);
const closes = (a: Partial<OpenAsk>, f = facts()) => { const v = verdict(a, f); assert.equal(v.verdict, "close", `${a.title}: ${v.reason}`); return v; };
const stays = (a: Partial<OpenAsk>, f = facts()) => { const v = verdict(a, f); assert.equal(v.verdict, "keep", `${a.title}: ${v.reason}`); return v; };

test("an ask that only wants a PR merged, approved or reviewed closes once the PR merged after it asked", () => {
  for (const title of ["Merge #12", "Please merge PR #12.", "Can you approve #12?", "Approve and merge PR #12 today", "Review pull request acme/app#12", "Squash and merge the PR https://github.com/acme/app/pull/12",
    "Merge #12 (Retry the parcel lookup)", "Review #12: Retry the parcel lookup", "Sign off on #12", "Merge #12 now?",
    "Approve and merge #12 (all checks green)", "Get #12 approved and merged", "Get #12 approved, then merge it.", "Get PR #12 merged; CI is green on the rebased head.", "#12 is green; approve and merge", "#12 is ready: merge it",
    "#12 is green; approve and merge to fix the blank parcel page"]) {
    const v = closes({ title }); assert.equal(v.rule, "pr-merged"); assert.match(v.reason, /#12 merged/);
  }
  closes({ title: "Merge it", links: ["acme/app#12"] });
  closes({ title: "Merge #12?", options: ["Merge it", "Not yet"] });
  closes({ title: "Merge #12", body: ["Checks are green and two people approved it."] });
});

test("asks that look outdated and aren't stay, marked doubtful", () => {
  for (const title of ["Check production after #12 merged", "Merge #12, then deploy it", "Merge #12 and rotate the sandbox key", "Approve the 1.4 release (#12)", "Publish the notes for #12", "Merge #12 after the freeze",
    "Tell Alice that #12 merged", "Did #12 fix the parcel lookup?", "Revert #12", "Merge #12 to production", "Review the numbers from #12", "Merge #12; also pick a name", "Approve the budget in #12",
    "Get #12 approved, then deploy it", "Get #12 approved and tell Alice", "#12 is green; approve and merge, then run the backfill", "#12 is green; nudge Alice or approve it yourself", "#12 broke the parcel page; merge the fix",
    "Merge #12 (CI green); run the migrations for the idle schemas", "#12 is green; merge it to production", "Get #12 reverted"]) {
    const v = stays({ title }); assert.equal(v.doubt, true, title);
  }
  assert.equal(stays({ title: "Merge #12", body: ["Then run the backfill once it lands."] }).doubt, true);
  assert.equal(stays({ title: "Merge #12?", options: ["Merge and publish", "Wait"] }).doubt, true);
  assert.equal(stays({ title: "Merge #12?", options: ["Merge with the flag on", "Merge with the flag off"] }).doubt, true, "how it was merged isn't known");
  assert.equal(stays({ title: "Merge #12", links: ["https://docs.example.com/plan"] }).doubt, true, "the other link may ask something");
});

test("an ask to get people to approve closes too, also with words beside it about nothing but that", () => {
  const two = facts({ "acme/app#12": merged(), "acme/app#14": merged(1) });
  for (const title of ["Get Dana or Lee to approve #12 and #14", "Ask dana to review #12", "Please get Dana, Lee or Rin to approve #12", "Get one of Dana or Lee to approve and merge #12", "Remind @dana to approve #12", "Get an approval from dana or lee on #12",
    "Ask dana for a review of #12", "Get a second approval on #12", "Get Dana or Lee to approve #12: it needs one approval", "Ask a code owner to approve #12", "Get @dana to approve #12", "Get a code owner to approve #12", "Get somebody to review #12", "Get Dana Reed to approve #12", "Have a reviewer approve #12", "Have Dana review #12"]) closes({ title }, two);
  for (const body of ["Each one needs an approval from dana or lee.", "Both need one approval. #14 goes in after #12.", "Checks are green. Reply here when it's done.", "They can't merge before that. Tell me once they're merged.", "#14 is on top of #12, so merge #12 first."])
    closes({ kind: "action", title: "Get Dana or Lee to approve #12 and #14", body: [body] }, two);
});

test("another thing to do beside it, for whoever it is, keeps the ask", () => {
  for (const title of ["Get dana to approve #12 and rotate the sandbox key", "Get dana or lee to deploy #12", "Ask dana whether #12 fixed the lookup", "Ask dana to approve #12, then deploy it", "Tell dana to stop, #12 merged", "Ask dana for the numbers from #12", "Get dana to approve the budget in #12", "Ask dana or publish #12"])
    assert.equal(stays({ title }).doubt, true, title);
  for (const body of ["Reply here with the deploy time.", "Then ask lee for the sandbox key.", "Tell me once it's merged and which flag you want.", "It needs a new token after that.", "After #12 merges, run the backfill.", "It needs an approval and a new name.", "Reply when it's done, or pick another reviewer for the rest."])
    assert.equal(stays({ title: "Get Dana or Lee to approve #12", body: [body] }).doubt, true, body);
});

test("whatever the words beside it ask for, in no list of theirs, keeps the ask", () => {
  const beside = ["Paste the sandbox key here.", "Give me the token.", "Grant lee access to the repo.", "Log in to the registry.", "Your sandbox key is missing. Put it in the vault.", "Share the numbers with me.", "Install the app on the org.", "Restart the worker.",
    "Fill in the form at the registry.", "Review the contract.", "Merge the other one too.", "Merge the other one.", "It needs another PR.", "It needs one more PR.", "It needs one from the vault.", "Approve the budget.", "Review the code.", "I can't approve it: my seat is missing.",
    "It needs an approval from dana and access.", "Retry the parcel lookup on the new host."];
  for (const title of ["Get Dana or Lee to approve #12", "Merge #12"]) for (const body of beside) assert.equal(stays({ title, body: [body] }).doubt, true, `${title} / ${body}`);
  for (const title of ["Get dana to approve #12: paste the key here", "Get dana to approve #12. Paste the key here", "Get dana to approve #12 (grant lee access)", "Merge #12: paste the key here", "Merge #12.Paste the key here", "Merge #12 (grant lee access)", "Merge #12 (Retry the parcel lookup). Paste the key here",
    "Merge #12 to unblock lee and grant them access"]) assert.equal(stays({ title }).doubt, true, title);
});

test("a PR's own title beside it asks for nothing, whatever its words; another text there does", () => {
  const named = (title: string) => facts({ "acme/app#12": { ...merged(), title } });
  for (const title of ["Merge #12 (Add a retry, then log it)", "Get Dana to approve #12: Add a retry, then log it", "Review #12: add a retry, then log it"]) for (const own of ["Add a retry, then log it", "fix(parcels): Add a retry, then log it"]) closes({ title }, named(own));
  closes({ title: "Merge #12", body: ["Add a retry, then log it. Checks are green."] }, named("Add a retry, then log it"));
  assert.equal(stays({ title: "Merge #12 (Add a retry, then log it)" }, named("Drop the cache")).doubt, true);
  assert.equal(stays({ title: "Merge #12 (Retry the parcel lookup)" }, facts({ "acme/app#12": { ...merged(), title: null } })).doubt, true, "its title wasn't read");
  assert.equal(stays({ title: "Merge #12", body: ["Paste the key here."] }, named("Paste")).doubt, true, "a title is only itself, never a part of a sentence");
});

test("a PR closed without merging settles the ask like a merge, and the reason says which it was", () => {
  const ended = { ...merged(), state: "CLOSED" as const }, one = closes({ title: "Merge #12" }, facts({ "acme/app#12": ended }));
  assert.equal(one.rule, "pr-closed"); assert.equal(one.reason, "#12 closed without merging.");
  assert.equal(closes({ title: "Merge #12 and #13" }, facts({ "acme/app#12": merged(), "acme/app#13": ended })).reason, "#12 merged and #13 closed without merging.");
  assert.match(stays({ title: "Merge #12 and #13" }, facts({ "acme/app#12": ended, "acme/app#13": { state: "OPEN", endedAt: null, openedAt: null } })).reason, /#13 is open/);
  assert.equal(stays({ title: "Merge #12" }, facts({ "acme/app#12": { ...ended, endedAt: ago(8) } })).doubt, true, "it had closed before the ask");
  const more = stays({ title: "Merge #12, then deploy it" }, facts({ "acme/app#12": ended })); assert.equal(more.doubt, true); assert.match(more.reason, /#12 closed without merging, but it may ask for more/);
});

test("getting something, whatever it is called, is no person: only a sure person or role settles with the PR", () => {
  for (const title of ["Get dana access to review #12", "Get a token to approve #12", "Get access to approve #12", "Get Access to approve #12", "Get production access to merge #12", "Get Dana access to approve #12", "Get Production Access to merge #12", "Have a seat to review #12",
    "Get the sandbox key to review #12", "Get CI to approve #12", "Get Dana or a token to approve #12", "Get permission to merge #12", "Get Time to review #12", "Get dana to approve #12"]) assert.equal(stays({ title }).doubt, true, title);
});

test("a sentence beside it that asks for something else, or for after the merge, keeps the ask, though every word is about PRs", () => {
  for (const body of ["Review the CI checks after merge.", "Then review the checks", "Once merged, approve the first two", "Rebase the stack when it lands", "Review CI.", "After merge review the checks.", "It needs a review after it lands.", "Checks need a review once it's merged.", "Approve the first two.",
    "It needs one approval and review the checks.", "It needs two people to review the checks.", "It needs an approval, then the checks need a review.", "When #12 is merged, review it.", "It's to review after.", "Merge it, then review."])
    for (const title of ["Merge #12", "Get Dana to approve #12"]) assert.equal(stays({ title, body: [body] }).doubt, true, `${title} / ${body}`);
  assert.equal(stays({ title: "Merge #12 (review the checks after merge)" }).doubt, true);
  for (const body of ["Checks are green.", "It needs one more approval.", "It can merge once it's approved.", "It needs two people to approve it.", "They can't merge before that.", "CI is green and two people approved it.", "Approve it.", "Checks are green, so merge #12 first."]) closes({ title: "Merge #12", body: [body] });
});

test("a PR closed when it was last read, and not read again since, closes nothing: it can be open again", () => {
  const stale = { ...merged(), state: "CLOSED" as const, stale: true as const };
  for (const a of [{ title: "Merge #12" }, { title: "Merge #12", step: ["acme/app#12"] }]) { const v = stays(a, facts({ "acme/app#12": stale })); assert.equal(v.rule, "pr-unread"); assert.match(v.reason, /read again/); }
});

test("reading a long ask takes no longer than its length", () => {
  const long = [`Get ${"dana or ".repeat(3_000)}lee to approve #12`, `Ask ${"dana ".repeat(4_000)}`, `Get dana to approve #12 ${"and ".repeat(5_000)}`, `Merge #12 to fix ${"the page ".repeat(4_000)}(`], started = performance.now();
  for (const title of long) { judgeAsk(ask({ title }), facts()); judgeAsk(ask({ body: [title] }), facts()); }
  assert.ok(performance.now() - started < 2_000, `${Math.round(performance.now() - started)} ms`);
});

test("every PR it names must be over, one of them since it asked", () => {
  const two = { title: "Merge #12 and #13" };
  closes(two, facts({ "acme/app#12": merged(8), "acme/app#13": merged() }));
  assert.match(stays(two, facts({ "acme/app#12": merged(), "acme/app#13": { state: "OPEN", endedAt: null, openedAt: null } })).reason, /#13 is open/);
  assert.match(stays(two).reason, /#13.*isn't read/);
  assert.equal(stays({ title: "Merge #12" }, facts({ "acme/app#12": merged(8) })).doubt, true, "it had merged before the ask");
  assert.equal(stays({ title: "Merge #12" }, facts({ "acme/app#12": { ...merged(), endedAt: null } })).doubt, true, "no merge time");
  assert.equal(stays({ title: "Merge #12" }, facts({ "acme/app#12": { ...merged(), openedAt: ago(4) } })).doubt, true, "opened after the ask, so it's another repository's number");
  closes({ title: "Merge PRs #12, #13 and #14" }, facts({ "acme/app#12": merged(), "acme/app#13": merged(), "acme/app#14": merged() }));
  assert.equal(verdict({ title: "Merge #12", links: ["acme/app#13"] }).verdict, "keep", "a linked PR counts too");
});

test("a bare number counts only where it can mean one repository", () => {
  assert.deepEqual(namedPrs(ask({ repos: ["acme/app", "acme/site"] })), { keys: [], unsure: ["#12"] });
  assert.match(stays({ repos: ["acme/app", "acme/site"] }).reason, /which repository/);
  assert.deepEqual(namedPrs(ask({ repos: [] })).unsure, ["#12"]);
  assert.deepEqual(namedPrs(ask({ title: "Merge site#12", repos: ["acme/app", "acme/site"] })).keys, ["acme/site#12"]);
  assert.deepEqual(namedPrs(ask({ title: "Merge other-repo #12" })), { keys: [], unsure: ["other-repo #12"] });
  assert.deepEqual(namedPrs(ask({ title: "Merge acme/site#12" })).keys, ["acme/site#12"], "said whole");
  assert.deepEqual(namedPrs(ask({ title: "Merge !12", repos: ["acme/app"] })).unsure, ["!12"], "GitHub has no !N");
  assert.deepEqual(namedPrs(ask({ title: "Merge #12", repos: ["gitlab.example.com/acme/app"] })).unsure, ["#12"], "on GitLab #N is an issue");
  assert.deepEqual(namedPrs(ask({ title: "Merge Acme/App#12 and #12" })).keys, ["acme/app#12"], "one PR, whatever its case");
});

test("news, a dropped task and an archived workspace ask nothing", () => {
  assert.equal(closes({ kind: "news", title: "#12 merged" }).rule, "news");
  assert.equal(closes({ title: "Pick a color", taskDropped: true }).rule, "task-dropped");
  assert.equal(closes({ title: "Pick a color", archived: true }).rule, "archived");
});

test("the same question answered elsewhere closes only when words, options and the thing it names are the same", () => {
  const title = "Which plan should acme/app#40 use?", options = ["Monthly", "Yearly"];
  const elsewhere = { id: "other/Q3", title, body: [], options, links: [], answeredAt: ago(1), byDeveloper: true };
  const f = (patch: object = {}) => facts({}, { answered: [{ ...elsewhere, ...patch }] });
  assert.match(closes({ title, options }, f()).reason, /other\/Q3/);
  for (const patch of [{ byDeveloper: false }, { answeredAt: ago(6) }, { options: ["Monthly", "Never"] }, { title: "Which plan should acme/app#41 use?" }]) assert.equal(verdict({ title, options }, f(patch)).verdict, "keep", JSON.stringify(patch));
  const vague = { title: "Merge the PR now?", options: ["Yes", "No"] };
  assert.equal(verdict(vague, f(vague)).verdict, "keep", "two workspaces each mean their own");
  assert.equal(verdict({ title: "Which plan for #40?", options }, f({ title: "Which plan for #40?" })).verdict, "keep", "a bare number is each workspace's own");
  const near = verdict({ title, options, body: ["Yearly is cheaper."] }, f());
  assert.equal(near.verdict, "still-needed", "alike but not the same is asked, not closed"); assert.match(near.reason, /other\/Q3/);
});

test("an old ask whose agent isn't loaded goes to Still needed?, never closed by age", () => {
  const old = { title: "Pick a color", askedAt: ago(20) };
  assert.equal(verdict({ ...old, agentLoaded: false }).verdict, "still-needed");
  stays(old); stays({ ...old, askedAt: ago(13), agentLoaded: false });
  stays({ ...old, agentLoaded: false }, facts({}, { quietDays: null }));
  const doubtful = verdict({ title: "Check production after #12 merged", askedAt: ago(20), agentLoaded: false });
  assert.equal(doubtful.verdict, "still-needed"); assert.equal(doubtful.doubt, true); assert.match(doubtful.reason, /#12/, "with what we know");
  stays({ title: "Pick a color", askedAt: "soon", agentLoaded: false });
  for (const held of ["important", "running"] as const) {
    stays({ ...old, agentLoaded: false, askedAt: ago(90), held });
    assert.equal(verdict({ held }).verdict, "close", "a fact that settles all of it still closes it");
  }
});

test("judging changes nothing it reads", () => {
  const a = Object.freeze(ask()), f = Object.freeze(facts());
  judgeAsk(a, f); assert.deepEqual(a, ask());
});

test("a card for an agent's step closes once its pull request merged or was closed after it asked", () => {
  const step = { title: "Mark acme/app#12 ready for review?", body: ["\"Follows up on #7\".", "An agent would like to do this."], options: ["Do it", "Not now"], step: ["acme/app#12"] };
  assert.equal(closes(step).reason, "#12 merged.");
  const v = closes(step, facts({ "acme/app#12": { ...merged(), state: "CLOSED" } })); assert.deepEqual([v.rule, v.reason], ["pr-ended", "#12 was closed."]);
  stays(step, facts({ "acme/app#12": { state: "OPEN", endedAt: null, openedAt: null } })); stays(step, facts({}));
  stays({ ...step, title: "Reopen acme/app#12?" }, facts({ "acme/app#12": { ...merged(8), state: "CLOSED" } }));
  stays({ ...step, step: ["acme/app#12", "acme/app#13"] }, facts({ "acme/app#12": merged(), "acme/app#13": { state: "OPEN", endedAt: null, openedAt: null } }));
});
