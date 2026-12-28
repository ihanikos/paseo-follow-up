import { WATCHES_PER_AGENT, WATCH_DEFAULT_MS, parsePrRef } from "../shared/check-watch";
import { forgeOf, fullRefOf, prKeyOf, repoOfKey } from "../shared/forge";
import type { State, Workspace } from "../shared/model";
import { eventWords, spanText, tellLimitMs, type TellEvent } from "../shared/tell-me";
import { routedWaitLine } from "../shared/agent-text.mjs";
import { githubOffText, type GithubOff } from "../shared/github-setup";
import type { CheckWatches } from "./check-watches";
import { ANSWER_READ_MS, unseenAdvice, type Answer } from "./wait-for-checks";

type Input = { agentId: string; about?: string[]; events?: TellEvent[]; minutes?: number; note?: string; cancel?: boolean };
type Deps = {
  state: () => Promise<State>;
  watches: Pick<CheckWatches, "tell" | "answerTell" | "cancel" | "listTells" | "add" | "answered">;
  /** The engine's nudge of one workspace: its due PRs read with the usual backoff. */
  nudge: (workspaceId: string) => Promise<void>;
  hostVersion: () => Promise<string>;
  /** register_pr's own path, for a PR the caller just opened and waits on for its checks. */
  register?: (repo: string, number: number) => Promise<unknown>;
  readMs?: number;
  githubOff?: () => Promise<GithubOff | null>;
};
const live = (state: State) => state.workspaces.filter(w => w.enable_tracking && !w.archived);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * tell_me_when (docs/wait-for-checks.md#tell-me-when): one wait over the PRs named, answered at once when it is already
 * over, else by one message. A PR counts wherever Follow-up follows it, also in another workspace; none named means the
 * caller's own open ones. Any root agent may ask, the Assistant too: it only reads.
 */
export async function tellMeWhenAnswer(input: Input, deps: Deps): Promise<Answer> {
  const state = await deps.state();
  const own = live(state).find(w => w.mainAgentId === input.agentId || w.contributorAgentIds?.includes(input.agentId));
  const refs = input.about ?? [];
  const events: TellEvent[] = input.events?.length ? [...new Set(input.events)] : ["checks"];
  const answer = (text: string, more: Partial<Answer> = {}): Answer => ({ text, waiting: [], done: [], notFollowed: [], ...more });
  const keyOf = (ref: string): string | null => { const p = parsePrRef(ref); return !p ? null : p.repo ? prKeyOf(p.repo, p.number) : own?.prs.find(x => x.number === p.number)?.key ?? null; };
  if (input.cancel) {
    let n = 0;
    if (!refs.length) n = await deps.watches.cancel(input.agentId);
    else for (const ref of refs) { const key = keyOf(ref); if (key) n += await deps.watches.cancel(input.agentId, key); }
    return answer(n ? `Stopped waiting on ${n} PR${n === 1 ? "" : "s"}.` : "You weren't waiting on any of those.");
  }
  if (!refs.length && !own) return answer("Say what about: a PR's URL or owner/repo#N. This workspace has no PRs of its own that Follow-up follows.");
  const open = (w: Workspace) => w.prs.filter(p => p.snapshot?.state !== "MERGED" && p.snapshot?.state !== "CLOSED");
  const targets = refs.length ? refs.map(keyOf) : open(own!).map(p => p.key);
  const off = targets.length && targets.every(k => !!k && forgeOf(repoOfKey(k)) === "gitlab") ? null : await deps.githubOff?.();
  if (off) return answer(`${githubOffText(off, "Waiting on a PR")} Until then, end your turn and check once later; never poll in a loop.`, { notFollowed: refs.length ? refs : ["this workspace's PRs"] });

  const notFollowed: string[] = [], reasons: string[] = [];
  const found = new Map<string, { prKey: string; workspaceId: string; url: string }>();
  const take = (w: Workspace, key: string) => found.set(key, { prKey: key, workspaceId: w.id, url: w.prs.find(p => p.key === key)?.snapshot?.url ?? "" });
  if (!refs.length) for (const p of open(own!)) take(own!, p.key);
  for (const ref of refs) {
    const p = parsePrRef(ref);
    const miss = (why?: string) => { notFollowed.push(ref); if (why) reasons.push(why); };
    if (!p) { miss(`"${ref}" isn't a PR URL, owner/repo#N or number.`); continue; }
    if (p.forge === "other") { miss(); continue; }
    if (!p.repo) {
      const hits = own?.prs.filter(x => x.number === p.number) ?? [];
      if (hits.length === 1) take(own!, hits[0]!.key);
      else miss(hits.length ? `${ref} is ambiguous here; name its repository too (owner/repo#N, or host/group/project!N).` : `${ref} isn't one of this workspace's PRs; name its repository too (owner/repo#N).`);
      continue;
    }
    const key = prKeyOf(p.repo, p.number);
    const holds = (w: Workspace | undefined) => w?.prs.find(x => same(x.key, key))?.key;
    const w = holds(own) ? own : live(state).find(holds);
    if (w) { take(w, holds(w)!); continue; }
    // Just pushed and not registered yet. An approval or a merge can be anybody's PR, so that never registers one.
    if (own && deps.register && events.includes("checks")) {
      try { await deps.register(p.repo, p.number); found.set(key, { prKey: key, workspaceId: own.id, url: "" }); continue; }
      catch (error) { reasons.push(`${fullRefOf(p.repo, p.number)}: ${error instanceof Error ? error.message : String(error)}`); }
    }
    miss();
  }
  const missing = notFollowed.length ? `Follow-up doesn't follow ${notFollowed.join(", ")}, so nothing is watched there.${reasons.length ? ` ${reasons.join(" ")}` : ""} ${unseenAdvice(await deps.hostVersion())}` : null;
  if (!found.size) return answer(missing ?? "This workspace has no open PRs Follow-up follows. Register yours with register_pr, then call again.", { notFollowed });
  if (found.size > WATCHES_PER_AGENT) throw new Error(`One wait takes at most ${WATCHES_PER_AGENT} PRs. Name fewer.`);

  // pr-events-go-to-the-pr-owner: a coordinator's PR is watched for that coordinator too, which gets its checks' results.
  const handed: string[] = [];
  if (events.includes("checks")) for (const { prKey, workspaceId, url } of found.values()) {
    const r = workspaceId === own?.id ? own.prRoutes?.[prKey] : undefined;
    if (!r || r.agentId === input.agentId) continue;
    const w = await deps.watches.add({ agentId: r.agentId, workspaceId: r.workspaceId, prKey, url, ms: input.minutes ? input.minutes * 60_000 : WATCH_DEFAULT_MS }).catch(() => null);
    if (w) await deps.watches.answered(w.id, false).catch(() => undefined);
    handed.push(`${prKey} (${r.title ?? "its coordinator"})`);
  }
  const others = await deps.watches.listTells(input.agentId);
  const ms = input.minutes ? input.minutes * 60_000 : tellLimitMs(events);
  const tell = await deps.watches.tell({ agentId: input.agentId, events, note: input.note || null, ms, prs: [...found.values()] });
  // One read of each workspace's due PRs, bounded: past it the wait answers by message.
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([Promise.all([...new Set(tell.prs.map(p => p.workspaceId))].map(id => deps.nudge(id).catch(() => undefined))), new Promise<void>(resolve => { timer = setTimeout(resolve, deps.readMs ?? ANSWER_READ_MS); })]);
  clearTimeout(timer);
  const now = await deps.watches.answerTell(tell.id);
  const met = now?.answers.filter(a => a.state !== "waiting") ?? [];
  const done = met.map(a => ({ pr: a.prKey, result: a.kind, text: a.text }));
  if (now?.end) return answer([now.text, missing].filter(Boolean).join("\n"), { done, notFollowed });
  const waiting = tell.prs.map(p => p.prKey).filter(k => !met.some(a => a.prKey === k));
  // Others it still has: after a compaction the agent may not know.
  const older = (await deps.watches.listTells(input.agentId)).filter(t => t.id !== tell.id && others.some(o => o.id === t.id));
  const many = tell.prs.length > 1;
  return answer([
    ...met.map(a => `${a.prKey}: ${a.text}.`),
    `You get one message when ${many ? "all of them are" : `${waiting[0]} is`} ${eventWords(events)}, at once if something goes wrong, or after ${spanText(ms)} if it hasn't happened. End your turn now; don't poll or sleep meanwhile.${many ? ` Waiting on ${waiting.join(", ")}.` : ""}`,
    now?.standing.length ? `There already, so it doesn't end the wait: ${now.standing.join("; ")}.` : null,
    handed.length ? routedWaitLine(handed) : null,
    older.length ? `You also wait for: ${older.slice(0, 5).map(t => `${t.prs.map(p => p.prKey).slice(0, 5).join(", ")} (${eventWords(t.events)}${t.note ? `; ${t.note}` : ""})`).join("; ")}.` : null,
    missing,
  ].filter(Boolean).join("\n"), { waiting, done, notFollowed });
}
