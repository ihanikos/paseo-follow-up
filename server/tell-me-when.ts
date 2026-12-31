import { WATCHES_PER_AGENT, WATCH_DEFAULT_MS, parsePrRef } from "../shared/check-watch";
import { forgeOf, fullRefOf, parseBranchRef, prKeyOf, repoOfKey } from "../shared/forge";
import type { State, Workspace } from "../shared/model";
import { deployed } from "../shared/follow-up";
import { cantSeeLive, eventWords, spanText, tellLimitMs, type TellEvent } from "../shared/tell-me";
import { routedWaitLine } from "../shared/agent-text.mjs";
import { githubOffText, type GithubOff } from "../shared/github-setup";
import type { CheckWatches } from "./check-watches";
import { ANSWER_READ_MS, unseenAdvice, type Answer } from "./wait-for-checks";

type Input = { agentId: string; about?: string[]; events?: TellEvent[]; minutes?: number; note?: string; cancel?: boolean };
type Deps = {
  state: () => Promise<State>;
  watches: Pick<CheckWatches, "tell" | "answerTell" | "readOutside" | "readBranches" | "cancel" | "listTells" | "add" | "answered">;
  /** The engine's nudge of one workspace: its due PRs read with the usual backoff. */
  nudge: (workspaceId: string) => Promise<void>;
  hostVersion: () => Promise<string>;
  /** register_pr's own path, for a PR the caller just opened and waits on for its checks. */
  register?: (repo: string, number: number) => Promise<unknown>;
  /** Whether a PR nobody follows exists (`Github.prExists`). */
  exists?: (repo: string, number: number) => Promise<"found" | "no-repo" | "no-pr" | "unknown">;
  onForgejo?: (repo: string) => boolean;
  /** Why nobody can say whether a merge in this repository is live, or null. */
  cantSee?: (repo: string) => Promise<string | null>;
  readMs?: number;
  githubOff?: () => Promise<GithubOff | null>;
};
const live = (state: State) => state.workspaces.filter(w => w.enable_tracking && !w.archived);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** A new deploy check's first read gets this long; one that is slower is watched, and says so if it keeps failing. */
const LIVE_LOOK_MS = 3_000;
/** `work`'s answer, or `late` after `ms`. */
async function within<T>(work: Promise<T>, ms: number, late: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([work.catch(() => late), new Promise<T>(resolve => { timer = setTimeout(() => resolve(late), ms); })]); }
  finally { clearTimeout(timer); }
}

/**
 * tell_me_when (docs/wait-for-checks.md#tell-me-when): one wait over the PRs named, answered at once when it is already
 * over, else by one message. A PR counts wherever it is: one no workspace follows, and a branch without a PR, are read
 * for the wait alone (server/tell-outside.ts). None named means the caller's own open ones. Any root agent may ask, the Assistant too: it only reads.
 */
export async function tellMeWhenAnswer(input: Input, deps: Deps): Promise<Answer> {
  const state = await deps.state();
  const own = live(state).find(w => w.mainAgentId === input.agentId || w.contributorAgentIds?.includes(input.agentId));
  const refs = input.about ?? [];
  let events: TellEvent[] = input.events?.length ? [...new Set(input.events)] : ["checks"];
  const answer = (text: string, more: Partial<Answer> = {}): Answer => ({ text, waiting: [], done: [], notFollowed: [], ...more });
  const keyOf = (ref: string): string | null => { if (parseBranchRef(ref)) return ref.trim(); const p = parsePrRef(ref); return !p ? null : p.repo ? prKeyOf(p.repo, p.number) : own?.prs.find(x => x.number === p.number)?.key ?? null; };
  if (input.cancel) {
    let n = 0;
    if (!refs.length) n = await deps.watches.cancel(input.agentId);
    else for (const ref of refs) { const key = keyOf(ref); if (key) n += await deps.watches.cancel(input.agentId, key); }
    return answer(n ? `Stopped waiting on ${n} PR${n === 1 ? "" : "s"}.` : "You weren't waiting on any of those.");
  }
  if (!refs.length && !own) return answer("Say what about: a PR's URL or owner/repo#N. This workspace has no PRs of its own that Follow-up follows.");
  const open = (w: Workspace) => w.prs.filter(p => p.snapshot?.state !== "MERGED" && p.snapshot?.state !== "CLOSED");
  const targets = refs.length ? refs.map(keyOf) : open(own!).map(p => p.key);
  const off = targets.length && targets.every(k => !!k && !parseBranchRef(k) && forgeOf(repoOfKey(k)) === "gitlab") ? null : await deps.githubOff?.();
  if (off) return answer(`${githubOffText(off, "Waiting on a PR")} Until then, end your turn and check once later; never poll in a loop.`, { notFollowed: refs.length ? refs : ["this workspace's PRs"] });

  const notFollowed: string[] = [], reasons: string[] = [];
  /** One is on a forge Follow-up can't read: who else can watch it. */
  let elsewhere = false;
  const found = new Map<string, { prKey: string; workspaceId: string; url: string; noLive?: true }>();
  const take = (w: Workspace, key: string) => found.set(key, { prKey: key, workspaceId: w.id, url: w.prs.find(p => p.key === key)?.snapshot?.url ?? "" });
  if (!refs.length) for (const p of open(own!)) take(own!, p.key);
  for (const ref of refs) {
    const b = parseBranchRef(ref);
    if (b) {
      if (deps.onForgejo?.(b.repo)) { notFollowed.push(ref); reasons.push(`${ref}: a branch can only be watched on GitHub.`); }
      else found.set(ref.trim(), { prKey: ref.trim(), workspaceId: "", url: "" });
      continue;
    }
    const p = parsePrRef(ref);
    const miss = (why?: string) => { notFollowed.push(ref); if (why) reasons.push(why); else elsewhere = true; };
    if (!p) { miss(`"${ref}" isn't a PR URL, owner/repo#N, number or owner/repo:branch.`); continue; }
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
      catch { /* Not registered: it is read for the wait alone, below. */ }
    }
    const there = await deps.exists?.(p.repo, p.number) ?? "unknown";
    if (there === "no-pr" || there === "no-repo") { miss(`${fullRefOf(p.repo, p.number)}: ${there === "no-pr" ? "its repository has no PR with that number" : "no signed-in account can see that repository"}.`); continue; }
    found.set(key, { prKey: key, workspaceId: "", url: "" });
  }
  // a-wait-for-live-says-when-it-cant-see: said now, not by a wait that could only run out.
  // Only `live` is left out: what else was asked for is still waited for.
  const blind: string[] = [], partly = new Map<string, string>(), rest = events.filter(e => e !== "live");
  if (events.includes("live")) {
    const repos = new Map<string, Promise<string | null>>();
    const seenLive = (key: string, id: string) => { const pr = state.workspaces.find(w => w.id === id)?.prs.find(x => x.key === key); return !!pr && deployed(pr); };
    const why = (repo: string) => { const known = repos.get(repo) ?? within(deps.cantSee?.(repo) ?? Promise.resolve(null), LIVE_LOOK_MS, null); repos.set(repo, known); return known; };
    await Promise.all([...found.values()].map(async ({ prKey, workspaceId }) => {
      if (parseBranchRef(prKey) || seenLive(prKey, workspaceId)) return;
      const reason = await why(repoOfKey(prKey));
      if (reason && rest.length) { found.get(prKey)!.noLive = true; partly.set(prKey, cantSeeLive(reason)); }
      else if (reason) { found.delete(prKey); blind.push(`${prKey}: ${cantSeeLive(reason)}, so nothing is watched for it. Ask for merged instead, and look at the deploy yourself after that.`); }
    }));
    // None of them can be seen live: then the wait is simply for the rest.
    if (partly.size && [...found.values()].every(p => p.noLive || parseBranchRef(p.prKey))) { events = rest; for (const p of found.values()) delete p.noLive; }
  }
  const promise = rest.length === 1 && rest[0] === "merged" ? "merges" : `is ${eventWords(rest)}`;
  const partial = (over: (key: string) => boolean) => [...partly].map(([key, why]) => `${key}: ${over(key) ? "" : `I'll tell you when it ${promise}. `}${why}.`);
  // Read before the wait begins: a repository nobody can see is said now.
  const asked = [...found.keys()].filter(k => parseBranchRef(k));
  const unread = asked.length ? await within(deps.watches.readBranches(asked), deps.readMs ?? ANSWER_READ_MS, []) : [];
  for (const key of unread) { found.delete(key); notFollowed.push(key); reasons.push(`${key}: GitHub gave no answer about that repository; check its name, or ask again.`); }
  const missing = [...blind, notFollowed.length ? `Follow-up can't watch ${notFollowed.join(", ")}, so nothing is watched there.${reasons.length ? ` ${reasons.join(" ")}` : ""}${elsewhere ? ` ${unseenAdvice(await deps.hostVersion())}` : ""}` : null].filter(Boolean).join("\n") || null;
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
  const branches = [...found.keys()].filter(k => parseBranchRef(k)), onlyBranches = branches.length === found.size;
  const ms = input.minutes ? input.minutes * 60_000 : tellLimitMs(onlyBranches ? ["merged"] : events);
  const tell = await deps.watches.tell({ agentId: input.agentId, events, note: input.note || null, ms, prs: [...found.values()] });
  // One read of each workspace's due PRs, bounded: past it the wait answers by message.
  await within(Promise.all([...[...new Set(tell.prs.flatMap(p => p.workspaceId || []))].map(id => deps.nudge(id)), deps.watches.readOutside(tell.id)].map(read => read.catch(() => undefined))), deps.readMs ?? ANSWER_READ_MS, null);
  const now = await deps.watches.answerTell(tell.id);
  const met = now?.answers.filter(a => a.state !== "waiting") ?? [];
  const done = met.map(a => ({ pr: a.prKey, result: a.kind, text: a.text }));
  if (now?.end) return answer([now.text, ...partial(() => true), missing].filter(Boolean).join("\n"), { done, notFollowed });
  const waiting = tell.prs.map(p => p.prKey).filter(k => !met.some(a => a.prKey === k));
  // Others it still has: after a compaction the agent may not know.
  const older = (await deps.watches.listTells(input.agentId)).filter(t => t.id !== tell.id && others.some(o => o.id === t.id));
  const many = tell.prs.length > 1;
  const until = onlyBranches ? `${many ? "all of them have" : `${waiting[0]} has`} a PR` : `${many ? "all of them are" : `${waiting[0]} is`} ${eventWords(events)}${branches.length ? " (a branch: once it has a PR)" : ""}`;
  return answer([
    ...met.map(a => `${a.prKey}: ${a.text}.`),
    `You get one message when ${until}, at once if something goes wrong, or after ${spanText(ms)} if it hasn't happened. End your turn now; don't poll or sleep meanwhile.${many ? ` Waiting on ${waiting.join(", ")}.` : ""}`,
    ...partial(key => met.some(a => a.prKey === key)),
    now?.standing.length ? `There already, so it doesn't end the wait: ${now.standing.join("; ")}.` : null,
    handed.length ? routedWaitLine(handed) : null,
    older.length ? `You also wait for: ${older.slice(0, 5).map(t => `${t.prs.map(p => p.prKey).slice(0, 5).join(", ")} (${t.prs.every(p => parseBranchRef(p.prKey)) ? "a PR" : eventWords(t.events)}${t.note ? `; ${t.note}` : ""})`).join("; ")}.` : null,
    missing,
  ].filter(Boolean).join("\n"), { waiting, done, notFollowed });
}
