import { createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { dailyBudget } from "../shared/about";
import type { RoleConfig } from "../shared/agent-settings";
import { prKey, stacksOf, type InboxPr } from "../shared/pr-inbox";
import { isSlug, registeredName } from "../shared/stack-name";
import { checkStackName, STACK_NAMES, STACK_NAMES_SYSTEM, stackNamesPrompt, stackNamesReply } from "../shared/stack-ai-name";
import { heldBy, type AiJobs } from "./ai-jobs";
import { JsonFileStore } from "./json-file-store";

/**
 * Stack names in words (a-stack-gets-a-name-in-words, docs/prs.md#a-stacks-name): one small background job on
 * Summaries' agent names every stack that needs it, from its PR titles alone. It runs after the worker's own warm read,
 * never because the page opened, and a name is kept until its stack's titles change.
 */
const entry = z.object({ /** Null: the model's answer was no name, so it isn't asked again. */ name: z.string().max(STACK_NAMES.nameChars).nullable(), at: z.number() });
const fileSchema = z.object({ version: z.literal(1), names: z.record(z.string(), entry).default({}), daily: z.object({ date: z.string(), count: z.number().int() }).nullable().default(null) });
type StackNamesFile = z.infer<typeof fileSchema>;

export class StackNamesStore extends JsonFileStore<StackNamesFile> {
  constructor(directory: string) { super({ path: join(directory, "stack-names.json"), schema: fileSchema as never, empty: () => ({ version: 1, names: {}, daily: null }) }); }
}

/** A failed call (not a hold, which costs nothing to ask again) waits this long. */
export const STACK_NAMES_RETRY_MS = 60 * 60_000;
type Need = { id: string; titles: string[]; prs: readonly InboxPr[] };

/** The stacks a model may name: two open PRs or more, and no agent gave a name in plain words. `id` is their set of titles. */
export function stacksToName(prs: readonly InboxPr[]): Need[] {
  const out = new Map<string, Need>();
  for (const s of stacksOf(prs).values()) {
    if (out.has(s.id) || s.prs.filter(p => p.state === "OPEN").length < 2) continue;
    const registered = registeredName(s.prs);
    if (registered && !isSlug(registered)) continue;
    const titles = s.prs.map(p => p.title);
    out.set(s.id, { id: createHash("sha256").update(JSON.stringify([s.prs[0]!.repo, [...titles].sort()])).digest("hex").slice(0, 24), titles, prs: s.prs });
  }
  return [...out.values()];
}

export class StackNames {
  private retryAt = 0;
  private running: Promise<void> | null = null;
  constructor(private d: { store: StackNamesStore; jobs: Pick<AiJobs, "run" | "hold">; /** Summaries' agent. */ role(): Promise<RoleConfig>; /** Summaries' switch: off, no call and no name of the model's. */ enabled(): Promise<boolean>; now?: () => number }) {}
  private now() { return (this.d.now ?? Date.now)(); }

  /** Each PR's stack's name, by PR key, for the page's read: the file only. */
  async of(prs: readonly InboxPr[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const stacks = stacksToName(prs);
    if (!stacks.length || !await this.d.enabled()) return out;
    const { names } = await this.d.store.read();
    for (const s of stacks) { const name = names[s.id]?.name; if (name) for (const p of s.prs) out.set(prKey(p), name); }
    return out;
  }

  /** One background pass: a single call for every stack without an answer yet. */
  run(prs: readonly InboxPr[]): Promise<void> { return this.running ??= this.pass(prs).finally(() => { this.running = null; }); }
  private async pass(prs: readonly InboxPr[]): Promise<void> {
    const stacks = stacksToName(prs);
    if (!stacks.length || this.now() < this.retryAt || !await this.d.enabled()) return;
    const { names } = await this.d.store.read();
    const need = [...new Map(stacks.filter(s => !names[s.id]).map(s => [s.id, s])).values()];
    if (!need.length) return;
    const role = await this.d.role();
    const on = { provider: role.provider, model: role.model ?? undefined };
    // Asked first, so a hold writes no row and spends none of the day's calls.
    if (await this.d.jobs.hold(on)) return;
    const allowed = await this.d.store.mutate(f => { const b = dailyBudget(f.daily, this.now(), STACK_NAMES.dailyCalls); if (b.allowed) f.daily = b.next; return b.allowed; });
    if (!allowed) return;
    const { prompt, count } = stackNamesPrompt(need.map(s => s.titles));
    const r = await this.d.jobs.run({ name: "stack-names", trigger: "background", outside: true, ...on, thinking: role.thinking, prompt, system: STACK_NAMES_SYSTEM, schema: stackNamesReply });
    if (!r.ok) { if (!heldBy(r)) this.retryAt = this.now() + STACK_NAMES_RETRY_MS; return; }
    const said = new Map(r.value.names.map(n => [n.stack, n.name]));
    const live = new Set(stacks.map(s => s.id));
    await this.d.store.mutate(f => {
      need.slice(0, count).forEach((s, i) => { f.names[s.id] = { name: checkStackName(said.get(i + 1) ?? "", s.titles), at: this.now() }; });
      // Gone stacks go oldest first, past the cap: one that comes back (a filter, a failed read) keeps its name.
      const gone = Object.entries(f.names).filter(([id]) => !live.has(id)).sort((a, b) => a[1].at - b[1].at);
      for (const [id] of gone.slice(0, Math.max(0, Object.keys(f.names).length - STACK_NAMES.kept))) delete f.names[id];
    });
  }
}
