// What scripts/check-big-workspace.mjs calls too much (a-big-workspace-costs-what-a-small-one-does). Pure, so CI tests it
// without a browser (tests/big-workspace-rules.test.ts). Every limit is a count held against the small workspace, the
// first open or the pushes of the same run, so a busy machine moves both sides and never fails it.

/** A name only Home's model reads (shared/home.ts buildHome): how the check finds that function in the built client. */
export const HOME_MODEL_MARK = "autoSendsHeld";

/**
 * Big against small in the same round: at most `times` the small one plus `more`. Only a limit broken in every round
 * fails: work of the worker's own (a workspace pushed whole once, about 290 KB) lands in one phase of a run or another.
 * Long tasks depend on the machine most, so theirs is the widest.
 */
export const LIMITS = {
  renders: { times: 1.25, more: 500, what: "React renders" },
  calls: { times: 2.75, more: 75_000, what: "Follow-up function calls" },
  restyled: { times: 1.25, more: 500, what: "elements restyled" },
  reads: { times: 1, more: 2, what: "reads" },
  bytes: { times: 3, more: 40_000, what: "bytes from Follow-up" },
  long: { times: 3, more: 40, what: "long tasks" },
};
/** The reload: the list's share of the whole one, everything else Follow-up reads, and what a start never reads. */
export const RESUME_SHARE = 0.1, START_BYTES = 120_000, NOT_AT_START = ["follow.context-list"];
const LISTS = ["follow.workspaces-feed", "follow.list"];
const sum = (rows, key) => rows.reduce((n, r) => n + r[key], 0);
const total = (bytes, wanted) => Object.entries(bytes).reduce((n, [name, b]) => n + (wanted(name) ? b : 0), 0);
const isList = name => LISTS.includes(name);

/** How often each read was asked for. `follow.reads` is several of them in one call (invariant 1614): a start sends more than one, so what counts is what is in them. */
export function readsIn(asked) {
  const reads = {};
  for (const a of asked) for (const { name } of a.name === "follow.reads" ? a.input?.reads ?? [a] : [a]) reads[name] = (reads[name] ?? 0) + 1;
  return reads;
}

/** Every broken limit as one line; none: it passes. A run that measured nothing is a problem, never a pass. */
export function judge({ rounds, bursts, first, reload }) {
  const problems = [];
  for (const phase of ["open", "idle", "scroll"]) {
    const [small, big] = ["small", "big"].map(size => rounds.filter(r => r.phase === phase && r.size === size));
    if (!small.length || small.length !== big.length) { problems.push(`${phase}: not measured in both workspaces`); continue; }
    if (!sum(small, phase === "idle" ? "calls" : "renders")) problems.push(`${phase}: nothing was counted in the small workspace, so the run can't tell`);
    for (const [key, { times, more, what }] of Object.entries(LIMITS)) {
      if (big.every((b, i) => b[key] > small[i][key] * times + more)) problems.push(`${phase}: ${big.map(b => b[key]).join(" and ")} ${what} in the big workspace, ${small.map(x => x[key]).join(" and ")} in the small one`);
    }
  }
  // Every workspace changes at once: the count wakes once per burst, so Home's model is built for fewer than all of the
  // pushes (main: a third to two thirds; unpaced: more than one each, since Paseo's own updates wake it too). A slow
  // worker can spread one burst out, so only every burst over it fails.
  if (!sum(bursts, "models") || !sum(bursts, "pushes")) problems.push("burst: Home's model was never built, so the run can't tell");
  else if (bursts.every(b => b.models > b.pushes)) problems.push(`burst: Home's model was built ${bursts.map(b => b.models)} times for ${bursts.map(b => b.pushes)} pushes`);
  const whole = total(first.bytes, isList), again = total(reload.bytes, isList);
  if (!reload.list.length || !whole) problems.push("reload: the list was never asked for, so the run can't tell");
  if (reload.list.some(a => a.since === null)) problems.push("reload: the list was asked for whole, not from the kept copy");
  if (again > whole * RESUME_SHARE) problems.push(`reload: ${again} bytes of list, of ${whole} for the whole one`);
  const rest = total(reload.bytes, name => !isList(name));
  if (rest > START_BYTES) problems.push(`reload: ${rest} bytes beside the list (limit ${START_BYTES}), most from ${Object.entries(reload.bytes).filter(([n]) => !isList(n)).sort((a, b) => b[1] - a[1])[0][0]}`);
  for (const [name, n] of Object.entries(reload.reads)) {
    if (NOT_AT_START.includes(name)) problems.push(`reload: ${name} was read, and the home feed carries it`);
    else if (n > 1) problems.push(`reload: ${name} was read ${n} times`);
  }
  return problems;
}

/** The run in a few lines, small and big side by side. */
export function table({ rounds, bursts, first, reload }) {
  const lines = ["open", "idle", "scroll"].map(phase => `${phase.padEnd(7)}${Object.keys(LIMITS).map(key => `${key} ${["small", "big"].map(size => sum(rounds.filter(r => r.phase === phase && r.size === size), key)).join(" -> ")}`).join(" | ")}`);
  return [...lines, `burst  models ${bursts.map(b => b.models)} for ${bursts.map(b => b.pushes)} pushes`, `reload list ${total(first.bytes, isList)} -> ${total(reload.bytes, isList)} bytes, the rest ${total(reload.bytes, n => !isList(n))} bytes, ${sum(Object.values(reload.reads).map(n => ({ n })), "n")} reads`].join("\n");
}
