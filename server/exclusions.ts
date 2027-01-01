import type { ExcludedStack, State, Workspace } from "../shared/model";
import { finishedTask } from "../shared/finished";

/**
 * Moves a stack registered by mistake out of the workspace, or with `only` just those PRs of it (a PR registered under a
 * wrong repository slug, invariant 1059.2 `a-wrong-pr-can-be-taken-out`). Either way the PRs and the tasks that go with them
 * land in the audit (`excludedStacks`, with the reason and time) and can't be registered again. The record is named
 * after the stack as given; a PR-only one is marked `prsOnly`, so the stack's right PRs stay registrable. A task that
 * also waits on other PRs keeps them and only loses the excluded refs.
 *
 * Only open tasks can refuse the call (`exclude-stack-guards-open-tasks`): a done or waived task is history, so it goes
 * to the audit with the PRs it waited on, or loses their refs when it also waited on others.
 *
 * Returns the record it wrote (or the one an earlier identical call wrote), so the reply is built from it and never
 * looks up again what this write moved (`a-reply-never-re-reads-its-own-write`).
 */
export function excludeStack(w: Workspace, stack: string, reason: string, obligationIds: string[], at: string, only?: string[]): ExcludedStack {
  const partial = !!only?.length;
  const excludedKeys = new Set(w.excludedStacks.flatMap(s => s.prs.map(p => p.key)));
  if (!partial) {
    const earlier = w.excludedStacks.find(s => s.name === stack && !s.prsOnly);
    if (earlier) return earlier;
  } else {
    const fresh = only!.filter(key => !excludedKeys.has(key));
    // Asked again for PRs already out: the record that call wrote answers. That is the newest of this stack whose PRs
    // are all among the asked ones: an earlier call for some of them wrote an older record, a call for others one
    // that holds a key not asked. Keys taken out some other way (a whole stack, another slug) answer with their record.
    if (!fresh.length) {
      const asked = new Set(only!);
      return w.excludedStacks.findLast(s => s.name === stack && s.prsOnly && s.prs.every(p => asked.has(p.key)))
        ?? w.excludedStacks.find(s => s.prs.some(p => asked.has(p.key)))!;
    }
    only = fresh;
  }
  if (partial) for (const key of only!) if (!w.prs.some(p => p.key === key && p.stack === stack)) throw new Error(`${key} is not registered in stack "${stack}". Give its key as workspace_status lists it.`);
  const prs = w.prs.filter(p => p.stack === stack && (!partial || only!.includes(p.key)));
  if (!prs.length) throw new Error("Stack is not registered in this workspace");
  const keys = new Set(prs.map(p => p.key));
  if (w.prs.some(p => !keys.has(p.key) && p.parent && keys.has(p.parent))) throw new Error("Reconcile dependent PRs in other stacks before excluding this stack");
  if (obligationIds.some(id => !w.obligations.some(o => o.id === id))) throw new Error("An obligation selected for exclusion is not recorded");
  const obligations = w.obligations.filter(o => obligationIds.includes(o.id) || o.afterPrs.length > 0 && o.afterPrs.every(key => keys.has(key)));
  const ids = new Set(obligations.map(o => o.id));
  const mixed = w.obligations.filter(o => !ids.has(o.id) && o.afterPrs.some(key => keys.has(key)));
  const openMixed = mixed.filter(o => !finishedTask(o));
  if (openMixed.length && !partial) throw new Error(`Task ${openMixed.map(o => o.id).join(", ")} also waits on PRs outside this stack. Re-point it with update_obligation afterPrs first, or pass its id in obligationIds to take it out too.`);
  if (partial) {
    // An open task that waits only on excluded PRs goes with them only when asked (obligationIds): it may be real work to re-point.
    const alone = obligations.filter(o => !obligationIds.includes(o.id) && !finishedTask(o));
    if (alone.length) throw new Error(`Task ${alone.map(o => o.id).join(", ")} waits only on ${[...keys].join(", ")}. Re-point it with update_obligation afterPrs first, or pass its id in obligationIds to take it out too.`);
  }
  // Every write comes after the last refusal, so a refused call changes nothing.
  for (const o of mixed) { o.afterPrs = o.afterPrs.filter(key => !keys.has(key)); o.revision++; }
  const record: ExcludedStack = { name: stack, reason, excludedAt: at, ...(partial ? { prsOnly: true } : {}), prs, obligations };
  w.excludedStacks.push(record);
  w.prs = w.prs.filter(p => !keys.has(p.key));
  w.obligations = w.obligations.filter(o => !ids.has(o.id));
  for (const b of w.batches.filter(b => b.state === "pending")) {
    b.tasks = b.tasks.filter(t => !keys.has(t.target) && !ids.has(t.target));
    if (!b.tasks.length) { b.state = "cancelled"; b.result = `${partial ? "PR" : "Stack"} excluded from workspace scope: ${reason}`; }
  }
  w.completion = null; w.declaration = null; w.updatedAt = at;
  return record;
}

/**
 * exclude_stack's answer: the workspace, and the record the write made or found. Both are returned from the write, which
 * hands on plain data: a part of its draft carried out any other way is a Proxy, which Paseo can't send, and the failed
 * send ends the whole worker.
 */
export async function excludeStackAnswer(store: { mutate<T>(change: (state: State) => T): Promise<T> }, find: (state: State) => Workspace, stack: string, reason: string, obligationIds: string[], at: string, only?: string[]): Promise<Workspace & { excluded: ExcludedStack }> {
  const { workspace, excluded } = await store.mutate(state => {
    const w = find(state), excluded = excludeStack(w, stack, reason, obligationIds, at, only);
    return { workspace: w, excluded };
  });
  return { ...workspace, excluded };
}
