import test from "node:test";
import assert from "node:assert/strict";
import { actOption } from "../server/card-acts";
import { gains, gainsSaid, workflowSaid } from "../server/workflow-gains";
import { afterChange, workflowWords } from "../server/workflow-words";
import { applyChange, emptyPrWorkflowConfig, setPrWorkflowInputSchema, type PrWorkflowConfig, type SetPrWorkflowInput } from "../shared/workflows";

// a-pr-step-needs-permission: the card of a change that lets agents do more also says each other setting that changes, by its name or as "other settings", however long its list is. Invented data only.

const LOGINS = ["sam"], STEPS = ["ready", "reviewers", "comment", "labels", "retarget", "close", "reply"] as const, ALSO = "Also changes other settings.";
const QUEUE = { kind: "label", label: "ship it", check: "the queue", needsYou: "stuck", fast: "right now", every: true };
type Said = { label: string; detail: string };
/** The card an agent's change gets and the Assistant's, with the names of what else changes. */
function cards(change: SetPrWorkflowInput, config: PrWorkflowConfig, repos: readonly string[]): { said: Said; rest: string[] }[] {
  const at = { config, logins: LOGINS }, plain = workflowWords(change, at);
  if (!plain || typeof plain === "string") return [];
  const all = gains(config, afterChange(change, at), repos, LOGINS), step = all.length ? gainsSaid({ label: plain.label, detail: plain.detail }, all, plain) : null, own = workflowSaid(change, at);
  return [step, own].filter((s): s is Said & NonNullable<typeof s> => !!s && typeof s !== "string").map(said => ({ said, rest: plain.rest.map(r => r.name) }));
}
const leftOut = ({ said, rest }: { said: Said; rest: string[] }) => said.detail.includes(ALSO) ? [] : rest.filter(name => !`${said.label}\n${said.detail}`.toLowerCase().includes(name.toLowerCase()));

test("a merge queue, the workflow picked for its repository and the rule for the others, all in one change: the card says that more changes", () => {
  // The longest names a repository can have on GitHub: the list of steps still leaves room for the sentence.
  for (const repo of ["acme/shop", `${"o".repeat(39)}/${"r".repeat(100)}`]) {
    const config = emptyPrWorkflowConfig(), make = (name: string, review: string, can: readonly string[]) => applyChange(config, { define: { name, review, ship: "github", steps: Object.fromEntries(STEPS.map(s => [s, can.includes(s) ? "agent" : "ask"])) } } as SetPrWorkflowInput, LOGINS);
    make("Mine", "team", ["retarget", "close", "reply"]); make("Others", "none", ["ready", "labels", "retarget", "close", "reply"]); make("Whole", "none", STEPS);
    for (const workflow of ["team-review", "Whole"]) {
      const all = cards({ repo, workflow, mergeQueue: QUEUE, rule: { own: "Mine", other: "Others" } } as SetPrWorkflowInput, config, [repo]);
      assert.equal(all.length, 2);
      for (const card of all) { assert.ok(card.rest.includes("Merge queue")); assert.deepEqual(leftOut(card), [], card.said.detail); assert.ok(card.said.detail.endsWith(ALSO), card.said.detail); assert.match(card.said.detail, /\n- Merge\n/); assert.ok(card.said.detail.length <= 600); }
    }
  }
});

test("no change leaves a setting out of its card's words", () => {
  let seed = 148;
  const r = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const pick = <T,>(of: readonly T[]) => of[Math.floor(r() * of.length)]!, may = (p: number) => r() < p;
  const settings = () => ({
    ...(may(.5) ? { review: pick(["none", "team"]) } : {}), ...(may(.3) ? { reviewComments: pick(["reply", "fix", "off"]) } : {}), ...(may(.3) ? { mergeMethod: pick(["squash", "rebase", "merge"]) } : {}), ...(may(.3) ? { ship: pick(["github", "graphite", "auto"]) } : {}),
    ...(may(.3) ? { reviewFix: { kind: "command", command: `/${"tidy-the-review-".repeat(may(.3) ? 4 : 1)}` } } : {}), ...(may(.7) ? { steps: Object.fromEntries(STEPS.filter(() => may(.6)).map(s => [s, pick(["agent", "agent", "ask"])])) } : {}),
  });
  let seen = 0, short = 0; const wrong: unknown[] = [];
  for (let i = 0; i < 1440; i++) {
    const config = emptyPrWorkflowConfig(), long = may(.4), repos = Array.from({ length: Math.floor(r() * 9) }, (_, n) => `${pick(["sam", "sam", "acme", "harbour-and-lantern-international"])}/${long ? "a-service-with-a-really-long-name-indeed-" : "app"}${n}`);
    const ids = () => config.workflows.map(w => w.id), apply = (c: unknown) => { applyChange(config, c as SetPrWorkflowInput, LOGINS); };
    for (const n of [1, 2]) apply({ define: { name: `${long ? "A workflow with a rather long name no " : "Flow "}${n}`, ...settings() } });
    if (may(.5)) apply({ rule: { own: pick(ids()) } });
    for (const repo of repos) if (may(.6)) apply({ repo, workflow: pick(ids()) });
    const { ship, ...own } = settings(), repo = repos[0] ?? "acme/one", kind = pick(["repo", "mix", "mix", "edit", "define"]), change = {
      ...(kind === "repo" ? { repo, ...own, ...(ship ? { setting: ship } : {}) } : {}), ...(kind === "mix" ? { repo, workflow: pick(ids()) } : {}), ...(["repo", "mix"].includes(kind) && may(.5) ? { mergeQueue: QUEUE } : {}),
      ...(kind === "edit" || kind === "mix" && may(.6) ? { edit: { workflow: pick(ids()), ...settings() } } : {}), ...(kind === "define" ? { define: { name: "New", ...settings() }, rule: { own: "New" } } : kind === "mix" && may(.6) ? { rule: { own: pick(ids()), ...(may(.5) ? { other: pick(ids()) } : {}) } } : {}),
    };
    if (!setPrWorkflowInputSchema.safeParse(change).success) continue;
    for (const card of cards(change as SetPrWorkflowInput, config, repos)) {
      if (typeof actOption([{ label: card.said.label, detail: card.said.detail }]) === "string") continue;
      seen++; if (card.said.detail.includes(ALSO)) short++;
      const out = leftOut(card); if (out.length || card.said.detail.length > 600 && card.said.label.startsWith("Let agents") && card.rest.length > 0 && card.said.detail.includes("agents then")) wrong.push({ out, change, ...card.said });
    }
  }
  assert.deepEqual(wrong.slice(0, 2), [], `${wrong.length} of ${seen} cards leave something out`);
  assert.ok(seen > 1730 && short > 0, `${seen} cards, ${short} of them too long for the names`);
});
