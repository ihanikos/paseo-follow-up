import { createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { dailyBudget } from "../shared/about";
import type { RoleConfig } from "../shared/agent-settings";
import { prKey, stacksOf, type InboxPr } from "../shared/pr-inbox";
import { isSlug, plainTitle, registeredName, sharedName } from "../shared/stack-name";
import { checkStackName, STACK_NAMES, STACK_NAMES_SYSTEM, stackNamesPrompt, stackNamesReply } from "../shared/stack-ai-name";
import { heldBy, type AiJobs } from "./ai-jobs";
import { JsonFileStore } from "./json-file-store";

/**
 * Stack names in words (a-stack-gets-a-name-in-words, docs/prs.md#a-stacks-name): one small background job on
 * Summaries' agent names every stack that needs it, from its PR titles alone. It runs after the worker's own warm read,
 * never because the page opened. A name is kept until its stack gets a title it didn't have: a stack that lands from the
 * bottom keeps the name it had whole.
 */
const entry = z.object({ /** Null: the model's answer was no name, so it isn't asked again. */ name: z.string().max(STACK_NAMES.nameChars).nullable(), at: z.number(), /** Each title's own hash. */ titles: z.array(z.string()).default([]) });
const fileSchema = z.object({ version: z.literal(1), names: z.record(z.string(), entry).default({}), daily: z.object({ date: z.string(), count: z.number().int() }).nullable().default(null) });
type StackNamesFile = z.infer<typeof fileSchema>;

export class StackNamesStore extends JsonFileStore<StackNamesFile> {
  constructor(directory: string) { super({ path: join(directory, "stack-names.json"), schema: fileSchema as never, empty: () => ({ version: 1, names: {}, daily: null }) }); }
}

/** A failed call (not a hold, which costs nothing to ask again) waits this long. */
export const STACK_NAMES_RETRY_MS = 60 * 60_000;
type Need = { id: string; hashes: string[]; titles: string[]; prs: readonly InboxPr[] };
const hash = (of: unknown) => createHash("sha256").update(JSON.stringify(of)).digest("hex").slice(0, 24);

/** The stacks that may have a model's name: `open` open PRs or more, and no agent gave a name in plain words. `id` is their set of titles. */
export function stacksToName(prs: readonly InboxPr[], open = 2): Need[] {
  const out = new Map<string, Need>();
  for (const s of stacksOf(prs).values()) {
    if (out.has(s.id) || s.prs.filter(p => p.state === "OPEN").length < open) continue;
    const registered = registeredName(s.prs);
    if (registered && !isSlug(registered)) continue;
    const titles = s.prs.map(p => p.title);
    const repo = s.prs[0]!.repo;
    out.set(s.id, { id: hash([repo, [...titles].sort()]), hashes: titles.map(x => hash([repo, x])), titles, prs: s.prs });
  }
  return [...out.values()];
}

/** The id a stack's answer is under: its own titles', else the newest name given to a stack that had all of them (PRs below merged and left). */
function answerId(names: StackNamesFile["names"], s: Need): string | null {
  if (names[s.id]) return s.id;
  let best: string | null = null;
  for (const [id, e] of Object.entries(names)) if (e.name && s.hashes.every(h => e.titles.includes(h)) && (!best || e.at > names[best]!.at)) best = id;
  return best;
}

export class StackNames {
  private retryAt = 0;
  private running: Promise<void> | null = null;
  constructor(private d: { store: StackNamesStore; jobs: Pick<AiJobs, "run" | "hold">; /** Summaries' agent. */ role(): Promise<RoleConfig>; /** Summaries' switch: off, no call and no name of the model's. */ enabled(): Promise<boolean>; now?: () => number }) {}
  private now() { return (this.d.now ?? Date.now)(); }

  /** Each PR's stack's name, by PR key, for the page's read: the file only. */
  async of(prs: readonly InboxPr[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    // One open PR left over merged ones is asked nothing new, and still shows the name it had.
    const stacks = stacksToName(prs, 1);
    if (!stacks.length || !await this.d.enabled()) return out;
    const { names } = await this.d.store.read();
    for (const s of stacks) { const id = answerId(names, s), name = id && names[id]!.name; if (name) for (const p of s.prs) out.set(prKey(p), name); }
    return out;
  }

  /** One background pass: a single call for every stack without an answer yet. */
  run(prs: readonly InboxPr[]): Promise<void> { return this.running ??= this.pass(prs).finally(() => { this.running = null; }); }
  private async pass(prs: readonly InboxPr[]): Promise<void> {
    // Titles that already share a name, or are nothing but keys, leave a model nothing to word.
    const stacks = stacksToName(prs).filter(s => !sharedName(s.prs) && s.titles.some(plainTitle));
    if (!stacks.length || this.now() < this.retryAt || !await this.d.enabled()) return;
    const { names } = await this.d.store.read();
    const need = [...new Map(stacks.filter(s => !answerId(names, s)).map(s => [s.id, s])).values()];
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
    const live = new Set(stacks.flatMap(s => [s.id, answerId(names, s) ?? s.id]));
    await this.d.store.mutate(f => {
      need.slice(0, count).forEach((s, i) => { f.names[s.id] = { name: checkStackName(said.get(i + 1) ?? "", s.titles), at: this.now(), titles: s.hashes }; });
      // Gone stacks go oldest first, past the cap: one that comes back (a filter, a failed read) keeps its name.
      const gone = Object.entries(f.names).filter(([id]) => !live.has(id)).sort((a, b) => a[1].at - b[1].at);
      for (const [id] of gone.slice(0, Math.max(0, Object.keys(f.names).length - STACK_NAMES.kept))) delete f.names[id];
    });
  }
}
