import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { cacheAge } from "../shared/cache-age";
import { clipText } from "../shared/clip-text";
import { andList } from "../shared/dispatch";
import { forgeOf, githubRepoOf, gitlabParts, isRepo, parsePrKey, prKeyOf, refOf, sameRepo } from "../shared/forge";
import type { BatchKind } from "../shared/pr-inbox";
import { stepAllowed, type StepSettings } from "../shared/pr-steps";
import { repoOf, shellSteps, TOP, type Because, type ShellStep, type ShellVerb } from "../shared/pr-shell";
import type { Said } from "./card-acts";
import { labelVerb } from "./held-acts";
import { alwaysChange, alwaysWords, named, prTarget, SHELL_STEP, stepOf, stepWords, type StepArgs, type StepContext, type StepGate } from "./pr-steps-gate";
import { namesOf, type StepPermissions } from "./step-permissions";
import type { Act, Verb } from "./their-word";

/**
 * a-pr-step-needs-permission, for the shell (docs/prs.md#the-shell): right before an agent's command runs, its hook asks
 * here. shared/pr-shell.ts reads the steps from the text, this finds which pull requests they are about, and the one gate
 * (server/pr-steps-gate.ts) says yes or makes the card. A command that takes no step runs, whatever else goes wrong.
 */
export type ShellCall = { agent: string; command: string; cwd: string; /** The provider's own id of this tool call. */ id?: string; /** GH_REPO of the agent's shell: where gh works when the command doesn't say. */ repo?: string };
export type ShellAnswer = { allow: true } | { allow: false; reason: string };
/** What is known of a pull request. */
export type PrFact = { key: string; open: boolean; draft: boolean | null; headBranch: string };

export type FactDeps = {
  /** The pull requests of the followed workspaces and of the Pull requests page, as they stand. */ known(): Promise<readonly PrFact[]>;
  /** A GitHub REST read; it throws when it can't. */ rest(repo: string, path: string): Promise<unknown>;
  /** The repository of a checkout's origin (server/daemon.ts checkoutRepo). */ origin(folder: string): Promise<string | null>;
  git?(folder: string, args: readonly string[]): Promise<string | null>;
  now?(): number;
};
const git = (folder: string, args: readonly string[]) => new Promise<string | null>(done => execFile("git", ["-C", folder, ...args], { timeout: 5_000, maxBuffer: 4_000_000 }, (error, out) => done(error ? null : String(out))));
const FOUND_MS = 60_000, NONE_MS = 5_000, FACTS_MAX = 200;

const STACK_MAX = 50, TRUNK = Symbol("trunk");
type StackRow = { branch: string; parent: string | null; trunk: boolean };
/** Graphite's own file about its branches, only read. undefined: there is none; null: it can't be read. */
function stackRows(path: string): StackRow[] | null | undefined {
  if (!existsSync(path)) return undefined;
  try {
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite"), db = new DatabaseSync(path, { readOnly: true });
    try { return db.prepare("SELECT branch_name, parent_branch_name, validation_result FROM branch_metadata").all().map(r => ({ branch: String(r.branch_name), parent: r.parent_branch_name === null ? null : String(r.parent_branch_name), trunk: r.validation_result === "TRUNK" })); } finally { db.close(); }
  } catch { return null; }
}

/** Which repository, branch and pull request a command is about. `undefined` everywhere: it couldn't be read just now. */
export class ShellFacts {
  private seen = new Map<string, { until: number; value: Promise<unknown> }>();
  constructor(private d: FactDeps) {}
  private git(folder: string, args: readonly string[]) { return (this.d.git ?? git)(folder, args); }

  /** GitHub's answer, kept a minute; nothing there, a few seconds: it may be opened right now. */
  private read<T>(key: string, work: () => Promise<T | null>): Promise<T | null | undefined> {
    const now = this.d.now?.() ?? Date.now(), hit = this.seen.get(key);
    if (hit && hit.until > now) return hit.value as Promise<T | null | undefined>;
    const row = { until: now + FOUND_MS, value: work().then(v => { if (v === null) row.until = now + NONE_MS; return v; }, () => { row.until = now + NONE_MS; return undefined; }) as Promise<unknown> };
    this.seen.delete(key); this.seen.set(key, row);
    if (this.seen.size > FACTS_MAX) this.seen.delete(this.seen.keys().next().value!);
    return row.value as Promise<T | null | undefined>;
  }
  /** The repository of a checkout's origin: where gt and glab work. */
  origin(folder: string): Promise<string | null> { return this.d.origin(folder); }
  /**
   * The repository gh works on in a folder, by its own order of the remotes: upstream, github, origin, and then the rest. The
   * one it marked goes first ("base": that remote's own, else the one it names, a fork's parent); without a mark, the first.
   */
  async repo(folder: string): Promise<string | null> {
    const remotes = new Map<string, { url?: string; picked?: string }>();
    for (const line of (await this.git(folder, ["config", "--get-regexp", "^remote\\..*\\.(url|gh-resolved)$"]))?.split("\n") ?? []) {
      const m = /^remote\.(.+)\.(url|gh-resolved) (.+)$/.exec(line);
      if (m) remotes.set(m[1]!, { ...remotes.get(m[1]!), [m[2] === "url" ? "url" : "picked"]: m[3]!.trim() });
    }
    const place = (name: string) => { const at = ["upstream", "github", "origin"].indexOf(name.toLowerCase()); return at < 0 ? 3 : at; };
    const all = [...remotes].sort(([a], [b]) => place(a) - place(b) || (a < b ? -1 : 1));
    // An address can be a short form of the person's own git config.
    const repoAt = async (name: string, url: string | undefined) => url ? githubRepoOf(url) ?? githubRepoOf(await this.git(folder, ["remote", "get-url", name]) ?? "") : null;
    for (const [name, { url, picked }] of all) if (picked) { const is = picked === "base" ? await repoAt(name, url) : picked; if (is && isRepo(is)) return is; }
    for (const [name, { url }] of all) { const is = await repoAt(name, url); if (is) return is; }
    return this.d.origin(folder);
  }
  /** The top of the checkout a folder is in. */
  async top(folder: string): Promise<string | null> { return (await this.git(folder, ["rev-parse", "--show-toplevel"]))?.trim() || null; }
  async branch(folder: string): Promise<string | null> { return (await this.git(folder, ["symbolic-ref", "--short", "-q", "HEAD"]))?.trim() || null; }
  /**
   * Graphite's stack around a branch: the ones under it down to trunk, and with `up` the ones on it. null: it can't be told
   * from Graphite's records, and then nobody says it is this branch alone.
   */
  async stack(folder: string, branch: string, up: boolean): Promise<string[] | null> {
    const parents = await this.records(folder), out: string[] = [];
    if (!parents) return null;
    for (let at: string | null = branch; at !== null;) {
      const parent = parents.get(at);
      if (parent === undefined || out.includes(at) || out.length >= STACK_MAX) return null;
      if (parent !== TRUNK) out.push(at);
      at = parent === TRUNK ? null : parent;
    }
    if (!up || !out.length) return out;
    const above = [branch], on = new Map<string, string[]>();
    for (const [child, p] of parents) if (typeof p === "string") on.set(p, [...on.get(p) ?? [], child]);
    for (const b of above) { for (const child of on.get(b) ?? []) if (!above.includes(child) && !out.includes(child)) above.push(child); if (above.length > STACK_MAX) return null; }
    return [...out, ...above.slice(1)];
  }
  /** Each branch Graphite tracks and what it stands on; null: it has no records here that can be read. */
  private async records(folder: string): Promise<Map<string, string | typeof TRUNK> | null> {
    const at = (await this.git(folder, ["rev-parse", "--path-format=absolute", "--git-common-dir"]))?.trim(), kept = at ? stackRows(join(at, ".graphite_metadata.db")) : undefined;
    // One it lost track of has no parent, and isn't trunk.
    if (kept !== undefined) return kept && new Map(kept.filter(r => r.trunk || r.parent).map(r => [r.branch, r.trunk ? TRUNK : r.parent!]));
    // An older Graphite: a ref for each branch, and trunk has none.
    const refs = (await this.git(folder, ["for-each-ref", "refs/branch-metadata", "--format=%(refname:lstrip=2)"]))?.split("\n").filter(Boolean) ?? [], parents = new Map<string, string | typeof TRUNK>();
    for (let i = 0; i < refs.length; i += 16) await Promise.all(refs.slice(i, i + 16).map(async b => {
      const p = /"parentBranchName"\s*:\s*"([^"]+)"/.exec(await this.git(folder, ["cat-file", "blob", `refs/branch-metadata/${b}`]) ?? "")?.[1];
      if (!p) return;
      parents.set(b, p);
      if (!refs.includes(p)) parents.set(p, TRUNK);
    }));
    return parents.size ? parents : null;
  }
  async number(repo: string, n: number): Promise<PrFact | null | undefined> {
    const key = prKeyOf(repo, n), known = (await this.d.known()).find(p => p.key.toLowerCase() === key.toLowerCase());
    if (known) return known;
    if (forgeOf(repo) !== "github") return undefined;
    return this.read(key.toLowerCase(), async () => {
      // GitHub keeps issues and pull requests in one row of numbers; this says which it is.
      const r = await this.d.rest(repo, `repos/${repo}/issues/${n}`) as { state?: string; draft?: boolean; pull_request?: unknown };
      return r.pull_request ? { key, open: r.state === "open", draft: r.draft ?? null, headBranch: "" } : null;
    });
  }
  async ofBranch(repo: string, given: string): Promise<PrFact | null | undefined> {
    const [, owner, branch] = /^(?:([^:]+):)?(.+)$/.exec(given)!;
    // What is known says no head's owner, so a branch of somebody's fork is always asked for.
    const known = owner ? [] : (await this.d.known()).filter(p => p.headBranch === branch && sameRepo(parsePrKey(p.key)?.repo ?? "", repo)).sort((a, b) => parsePrKey(b.key)!.number - parsePrKey(a.key)!.number);
    // Of several, the newest open one: gh's choice too.
    const open = known.find(p => p.open);
    if (open) return open;
    if (forgeOf(repo) !== "github") return known[0];
    return this.read(`${repo.toLowerCase()}:${given}`, async () => {
      const rows = await this.d.rest(repo, `repos/${repo}/pulls?state=all&per_page=10&head=${encodeURIComponent(`${owner ?? repo.split("/")[0]}:${branch}`)}`) as { number: number; state?: string; draft?: boolean }[];
      const r = rows.find(r => r.state === "open") ?? rows[0];
      return r ? { key: prKeyOf(repo, r.number), open: r.state === "open", draft: r.draft ?? null, headBranch: branch! } : known[0] ?? null;
    });
  }
  /** Who opened it, from GitHub: for one opened a moment ago that nothing here follows yet. */
  async author(key: string): Promise<string | null> {
    const at = parsePrKey(key);
    if (!at || forgeOf(at.repo) !== "github") return null;
    return await this.read(`author:${key.toLowerCase()}`, async () => (await this.d.rest(at.repo, `repos/${at.repo}/pulls/${at.number}`) as { user?: { login?: string } }).user?.login ?? null) ?? null;
  }
}

const ACT: Partial<Record<ShellVerb, Verb>> = {
  ready: "ready", draft: "draft", "ask-review": "ask-review", "unask-review": "unask-review", label: "label", unlabel: "unlabel", assign: "assign", unassign: "unassign", retarget: "retarget",
  merge: "merge", "merge-when-ready": "merge-when-ready", close: "close", reopen: "reopen", comment: "comment", review: "review", approve: "approve", "request-changes": "request-changes", unapprove: "unapprove", update: "update",
};
/** The page's own action for a step, whose press does it. The rest have none: their card allows the command once. */
const TOOL: Partial<Record<Verb, [BatchKind, field?: "reviewers" | "labels" | "assignees"]>> = {
  ready: ["ready"], draft: ["draft"], "ask-review": ["add_reviewers", "reviewers"], "unask-review": ["remove_reviewers", "reviewers"], label: ["add_labels", "labels"], unlabel: ["remove_labels", "labels"],
  assign: ["add_assignees", "assignees"], unassign: ["remove_assignees", "assignees"], merge: ["merge"], "merge-when-ready": ["auto_merge"],
};
const NAMES: Partial<Record<ShellVerb, string>> = { "ask-review": "reviewer", "unask-review": "reviewer", label: "label", unlabel: "label", assign: "assignee", unassign: "assignee", retarget: "base branch" };
/** The step in plain words, when no pull request can be named. */
const STEP: Record<ShellVerb, string> = {
  open: "opens a pull request that is ready for review", "open-draft": "opens a draft", submit: "submits the branch", ready: "marks a pull request ready for review", draft: "turns a pull request back into a draft",
  "ask-review": "asks for a review", "unask-review": "takes back a review request", label: "adds a label", unlabel: "removes a label", assign: "assigns a pull request", unassign: "unassigns a pull request", retarget: "changes a pull request's base branch",
  merge: "merges a pull request", "merge-when-ready": "turns on a merge", "stop-merge": "stops a merge", close: "closes a pull request", reopen: "reopens a pull request", comment: "comments on a pull request",
  unread: "may take a step on a pull request",
  reply: "replies to a review comment", resolve: "resolves a review thread", unresolve: "reopens a review thread", review: "sends a review", approve: "approves a pull request", "request-changes": "requests changes", unapprove: "takes back an approval", update: "updates a pull request",
};
/** Written as plainly as it can be, and still nobody can tell where it is: no other way of writing it helps. */
const BY_COMMENT_ID = "This command changes or deletes a comment by the comment's own id. That id doesn't say which pull request the comment is on, so the command can't be checked, or allowed. Don't do it another way either. Go on with your other work, and tell the developer at the end of your turn which comment it is (its link) and what you would do with it.";
/** Why a command, or a part of it, couldn't be read, and how to write it. */
const UNREAD: Record<Because, string> = {
  size: "This command is too long to read here, and it may take a step on a pull request. Split it: run the gh, gt, glab or hub part by itself.",
  depth: "This command has commands inside commands, too deep to read here, and may take a step on a pull request. Split it: run the gh, gt, glab or hub part by itself.",
  count: "This command takes more steps than can be checked at once. Split it.",
  words: "This command has the word that says what it does on a pull request in a variable. Write it out, and run it again.",
  file: "This command changes a pull request with what stands in a file, so it can't be told what that is. Write the fields in the command (-f state=closed), and run it again.",
};
const THREADS: ReadonlySet<ShellVerb> = new Set(["reply", "resolve", "unresolve"]), FREE: ReadonlySet<ShellVerb> = new Set(["open-draft", "stop-merge"]);
/** A submit without --publish opens drafts and updates its own branches, whatever is set. */
const held = (s: ShellStep) => !FREE.has(s.verb) && !(s.submit && !s.submit.publish);

export type GuardDeps = {
  facts: ShellFacts;
  gate: Pick<StepGate, "run" | "together" | "ended">;
  workflow(repo: string): Promise<StepSettings | null>;
  mine(key: string): Promise<boolean | null>;
  context: Pick<StepContext, "saved" | "into" | "mergeLabels" | "call" | "workspace">;
  permissions: StepPermissions;
  /** Saves what "Always in this repository" lets agents do. */ always(change: ReturnType<typeof alwaysChange>): Promise<unknown>;
  log?(line: string): void;
  now?(): number;
};
type Found = { act: Act; args: Omit<StepArgs, "by"> };
const PASSED = Symbol("passed");
/** Another step of the command was refused, so nothing runs: every word of theirs that was read for it stays unused. */
class Stopped extends Error { readonly posted = false; }
/** How long a tool call's own answer is kept: a provider can ask twice for one call. */
const CALL_MS = 10 * 60_000, CALLS_MAX = 200;
/** The steps in a command, for the hook's first answer: something here has to be checked. */
export const takesSteps = (command: string): boolean => shellSteps(command).some(held);
const commandId = (command: string) => createHash("sha256").update(command.trim()).digest("hex").slice(0, 16);

export class PrShellGuard {
  /** `gone`: whether each one that asked has stopped waiting. */
  private answers = new Map<string, { at: number; answer: Promise<ShellAnswer>; gone: (() => boolean)[] }>();
  constructor(private d: GuardDeps) {}

  /** One tool call has one answer, also when it is asked about twice. One that nobody waits for any more uses nothing up, and its call can be asked again. */
  check(call: ShellCall, gone: () => boolean = () => false): Promise<ShellAnswer> {
    if (!call.id) return this.answer(call, gone);
    const now = this.d.now?.() ?? Date.now(), id = JSON.stringify([call.agent, call.id, call.cwd, commandId(call.command)]), was = this.answers.get(id);
    if (was && cacheAge(now, was.at) < CALL_MS) { was.gone.push(gone); return was.answer; }
    const asked = [gone], left = () => { if (!asked.every(g => g())) return false; if (this.answers.get(id)?.gone === asked) this.answers.delete(id); return true; }, answer = this.answer(call, left);
    this.answers.delete(id); this.answers.set(id, { at: now, answer, gone: asked });
    if (this.answers.size > CALLS_MAX) this.answers.delete(this.answers.keys().next().value!);
    return answer;
  }
  private async answer(call: ShellCall, gone: () => boolean): Promise<ShellAnswer> {
    const steps = shellSteps(call.command).filter(held);
    if (!steps.length) return { allow: true };
    try { return await this.judge(call, steps, gone); } catch (error) {
      this.d.log?.(`a command with a step on a pull request couldn't be checked: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
      return no([`This command ${andList([...new Set(steps.map(s => STEP[s.verb]))])}, and Follow-up couldn't check just now whether it may. Try again in a minute.`]);
    }
  }

  private async judge(call: ShellCall, steps: readonly ShellStep[], gone: () => boolean): Promise<ShellAnswer> {
    const found: Found[] = [], stops = new Set<string>(), opens = shellSteps(call.command).some(s => s.verb === "open" || s.verb === "open-draft" || s.verb === "submit");
    for (const s of steps) {
      const each = s.stack && !s.submit ? await this.spread(call, s) : [s];
      if (typeof each === "string") { stops.add(each); continue; }
      for (const s of each) { const one = await this.find(call, s, opens); if (typeof one === "string") stops.add(one); else found.push(...one); }
    }
    // What can't be asked about as it is written: said first, so nobody's word is used up for a command that can't run.
    if (stops.size) return no([...stops]);
    const acts = together(found), taken: { back(): Promise<void> }[] = [], refused: string[] = [], cards = new Set<string>();
    let stuck = false;
    // Each step runs the ones after it, so their words count as used only when the whole command passes. Every step is
    // looked at also after a refusal, so each has its card.
    const go = async (i: number): Promise<unknown> => {
      const one = acts[i];
      if (!one) { if (refused.length || gone()) throw new Stopped(); return PASSED; }
      const once = await this.allowed(call.agent, one.act);
      if (once) { taken.push(once); return go(i + 1); }
      let passed = false;
      const out = await this.d.gate.run(call.agent, one.act, one.args, () => { passed = true; return go(i + 1); });
      if (passed) return out;
      const { why, next, card } = out as { why?: string; next?: string; card?: string };
      if (card) cards.add(card); else stuck = true;
      refused.push(`${stepWords(one.act)}: ${[why, next].filter(Boolean).join(" ")}`);
      return go(i + 1);
    };
    try { await go(0); } catch (error) {
      for (const t of taken) await t.back();
      if (!(error instanceof Stopped)) throw error;
      if (!refused.length) return no(["Nobody waited for the answer any more, so nothing was used up."]);
      // Only what a press says depends on it, so the answer never does.
      await this.d.gate.together(call.agent, [...cards], stuck).catch(e => this.d.log?.(`the cards of one command weren't kept together: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`));
      return no(refused);
    }
    return { allow: true };
  }

  /** Uses up a press that allows this step, unless they said no since. */
  private async allowed(agent: string, act: Act): Promise<{ back(): Promise<void> } | null> {
    const given = await this.d.permissions.look(agent, act);
    if (!given) return null;
    const { words, cards } = await this.d.gate.ended(agent, act, given);
    if (words.length) await this.d.permissions.drop(agent, act, given, words);
    return words.length || cards.length ? null : this.d.permissions.take(agent, act, given);
  }

  /** `gt merge` and what goes along with `gt submit` act on every pull request of the stack: a step for each, or why that can't be told. */
  private async spread(call: ShellCall, s: ShellStep): Promise<ShellStep[] | string> {
    const folder = await this.folderOf(call.cwd, s.dir), repo = await this.repo(call, s, folder), merges = s.verb === "merge", tool = s.verb === "ask-review" ? "add_reviewers" : "pr_batch";
    const why = (what: string) => `This command ${STEP[s.verb]}, and so for ${s.stack === "all" ? "every branch of the stack" : "every branch of the stack up to this one"}. ${what} ${merges ? "Merge with pr_batch and the plain numbers instead" : `Submit without that, and then do it with ${tool} and the plain numbers`}: that runs if you may, or asks the developer.`;
    const branch = repo && folder ? await this.branchOf(s, repo, folder) : null, stack = branch && await this.d.facts.stack(folder!, branch, s.stack === "all");
    if (!repo || !stack) return why("Follow-up can't tell from Graphite's records here which ones those are.");
    const out: ShellStep[] = [];
    for (const b of stack) {
      const pr = await this.d.facts.ofBranch(repo, b);
      if (pr === undefined) return why(`Follow-up couldn't read the pull request of ${b} just now.`);
      if (pr?.open) out.push({ ...s, pr: { number: parsePrKey(pr.key)!.number }, repo: { is: parsePrKey(pr.key)!.repo } });
      // One below that is merged already is left behind; a branch without one is merged by nobody knows what.
      else if (merges ? !pr : !s.updateOnly) { if (merges) return why(`Follow-up finds no pull request for ${b}.`); out.push({ ...s, pr: { branch: b } }); }
    }
    return out;
  }
  private async branchOf(s: ShellStep, repo: string, folder: string): Promise<string | null> {
    if (s.pr === "unknown") return null;
    if (s.pr === "current") return this.d.facts.branch(folder);
    return "branch" in s.pr ? s.pr.branch : (await this.d.facts.number(repo, s.pr.number))?.headBranch || null;
  }
  /** The folder a step happens in; null: it can't be told. */
  private async folderOf(cwd: string, dir: string | null): Promise<string | null> {
    if (dir === "unknown") return null;
    let at: string | null = cwd || null;
    // Each top is the one of the folder before it, and the rest of the way goes on from there.
    for (const [i, part] of (dir ?? "").split(TOP).entries()) {
      if (i && at) at = await this.d.facts.top(at);
      const way = i ? part.replace(/^\/+/, "") : part.replace(/(.)\/$/, "$1");
      if (!way) continue;
      at = way === "~" || way.startsWith("~/") ? join(homedir(), way.slice(1)) : isAbsolute(way) ? way : at && resolve(at, way);
    }
    return at;
  }
  /** Whose it is; not known, or not readable just now: null. */
  private mine(key: string): Promise<boolean | null> { return this.d.mine(key).catch(() => null); }

  /** What a step is about: acts for the gate, none when it is free, or why it can't be told as it is written. */
  private async find(call: ShellCall, s: ShellStep, /** The command opens a pull request too. */ opens: boolean): Promise<Found[] | string> {
    if (s.verb === "unread") return UNREAD[s.because ?? "words"];
    const folder = await this.folderOf(call.cwd, s.dir), what = `This command ${STEP[s.verb]}`;
    const repo = await this.repo(call, s, folder), workflow = repo ? await this.d.workflow(repo) : null;
    if (s.verb === "open") return stepAllowed(workflow, "ready") ? [] : `${what}. Open it as a draft (--draft), and then mark it ready with pr_batch: that runs if you may, or asks the developer.`;
    if (s.submit) {
      if (stepAllowed(workflow, "ready")) return [];
      return await this.publish(s, repo, folder);
    }
    if (THREADS.has(s.verb)) {
      const key = repo && typeof s.pr === "object" && "number" in s.pr ? prKeyOf(repo, s.pr.number) : null;
      if (s.maybeIssue && repo && key && await this.d.facts.number(repo, parsePrKey(key)!.number) === null) return [];
      // answers-wait-on-one-card: by the setting on the developer's own; every other answer is for the tools, which send it on their word or keep it for the card.
      if (stepAllowed(workflow, "reply") && key && await this.mine(key) === true) return [];
      return (workflow?.reviewComments ?? "reply") !== "reply" ? `${what}. The PR workflow doesn't let agents do that here. Say in your answer what you would write.`
        : `${what}. Use pr_reply and pr_resolve for it: the answer goes out if it may, or waits for the developer's press. Where they can't do it (GitLab), say in your answer what you would write.`;
    }
    let verb = ACT[s.verb]!;
    const names = [...new Set(s.names.flatMap(n => n.split(",")).map(n => n.trim()).filter(Boolean))], noun = NAMES[s.verb], unread = !!noun && (!!s.namesUnread || !names.length);
    if (verb === "label" && repo && !unread) {
      const does = await labelVerb([prKeyOf(repo, 1)], names, this.d.context);
      if ("verb" in does) verb = does.verb ?? verb;
      else if (!stepAllowed(workflow, "merge")) return `${does.stop.replace(/, so no label was added\.$/, ".")} So this command wasn't run. Go on with your other work, and tell the developer at the end of your turn.`;
    }
    const step = stepOf({ verb, targets: [prTarget("")] })!, may = step !== "review" && stepAllowed(workflow, step) && (step !== "labels" || !unread || stepAllowed(workflow, "merge"));
    let at = repo ? await this.pr(s, repo, folder) : undefined;
    // Submitting opens one for a branch whose last one is over.
    if (at && !at.open && s.stack) at = null;
    if (at === null) {
      // Nothing there: an issue, or the pull request this very command opens.
      if (s.maybeIssue || s.verb === "update" || (opens && (step === "reviewers" ? may && !unread && this.saved(repo!, names) : may))) return [];
      if (!opens) return `${what}, and Follow-up finds no pull request for this branch. Write it with the plain number, and run it again.`;
      return `${what} together with opening it. Open the draft first, without that, and then do it with ${s.verb === "ask-review" ? "add_reviewers" : "pr_batch"}: that runs if you may, or asks the developer.`;
    }
    if (at === undefined) {
      if (s.commentId) return BY_COMMENT_ID;
      if (s.maybeIssue && repo && typeof s.pr === "object" && "number" in s.pr) return `Follow-up couldn't read whether ${refOf(repo, s.pr.number)} is a pull request just now. Run it again.`;
      // A setting is for the developer's own pull requests, so it says nothing about one that can't be told.
      if (s.verb === "update") return [];
      if (opens && s.pr === "unknown") return `${what} together with opening one. Open the draft first, without that, and then do it with ${s.verb === "ask-review" ? "add_reviewers" : "pr_batch"} and the plain number: that runs if you may, or asks the developer.`;
      if (repo && s.pr !== "unknown") return `${what}, but Follow-up couldn't read just now which pull request this branch has. Write it with the plain number, and run it again.`;
      return `${what}, but not which one can be told from the text. Write it with the plain number${repo ? "" : " and the repository (-R owner/repo)"} instead of a variable, and run it again.`;
    }
    if (verb === "update" && await this.mine(at.key) !== false) return [];
    if (unread && !(may && step !== "reviewers")) return `${what}. Write the ${noun} in plain words instead of a variable, and run it again.`;
    if (unread) return await this.mine(at.key) === true ? [] : `${what}. Write the ${noun} in plain words instead of a variable, and run it again.`;
    return [await this.build(verb, at.key, names, s)];
  }

  private async repo(call: ShellCall, s: ShellStep, folder: string | null): Promise<string | null> {
    // gh works on the repository its shell names, wherever it stands.
    const told = s.by === "gh" && s.repo === "folder" && call.repo ? repoOf(call.repo) : s.repo;
    if (told === "unknown") return null;
    const here = folder ? await (s.by === "gh" || s.by === "hub" ? this.d.facts.repo(folder) : this.d.facts.origin(folder)).catch(() => null) : null;
    if (told === "folder") return here;
    const is = told.is;
    // glab names a host only before a group and a project: `gitlab.example/group/app`.
    if (s.by !== "glab" || (forgeOf(is) === "gitlab" && /^[^/]*[.:]/.test(is))) return isRepo(is) ? is : null;
    const full = `${here && forgeOf(here) === "gitlab" ? gitlabParts(here).host : "gitlab.com"}/${is}`;
    return isRepo(full) ? full : null;
  }
  private async pr(s: ShellStep, repo: string, folder: string | null): Promise<PrFact | null | undefined> {
    if (s.pr === "unknown") return undefined;
    if (typeof s.pr === "object" && "number" in s.pr) {
      const fact = await this.d.facts.number(repo, s.pr.number);
      // Said as a pull request, it is one, whatever could be read of it.
      return fact ?? (s.maybeIssue ? fact : { key: prKeyOf(repo, s.pr.number), open: true, draft: null, headBranch: "" });
    }
    const branch = typeof s.pr === "object" ? s.pr.branch : folder ? await this.d.facts.branch(folder) : null;
    return branch ? this.d.facts.ofBranch(repo, branch) : undefined;
  }
  private saved(repo: string, names: readonly string[]): boolean {
    const list = this.d.context.saved(repo).map(p => p.login.toLowerCase());
    return names.length > 0 && names.every(n => list.includes(n.toLowerCase()));
  }
  /** `gt submit --publish`: a new pull request opens ready, a draft becomes ready, the rest is an update. */
  private async publish(s: ShellStep, repo: string | null, folder: string | null): Promise<Found[] | string> {
    const NEW = "This command opens a pull request that is ready for review. Leave out --publish, so it opens as a draft, and then mark it ready with pr_batch: that runs if you may, or asks the developer.";
    const branch = repo && folder ? await this.branchOf(s, repo, folder) : null, stack = branch && await this.d.facts.stack(folder!, branch, s.submit!.stack);
    if (!repo || !stack) return NEW;
    const drafts: string[] = [];
    for (const b of stack) {
      const pr = await this.d.facts.ofBranch(repo, b);
      if (pr === undefined) return NEW;
      if (!pr?.open) { if (!s.submit!.updateOnly) return NEW; } else if (pr.draft !== false) drafts.push(pr.key);
    }
    return Promise.all(drafts.map(key => this.build("ready", key, [], s)));
  }

  private async build(verb: Verb, key: string, names: readonly string[], s: ShellStep): Promise<Found> {
    const step = stepOf({ verb, targets: [prTarget(key)] }), tool = TOOL[verb];
    const people = step === "reviewers" || step === "assignees";
    const act: Act = people ? { ...named(verb, [{ key, logins: names }], this.d.context) } : { verb, targets: [prTarget(key)], ...(names.length ? { names: names.map(is => ({ is })) } : {}) };
    // The people saved for a repository are its reviewers: nobody's assignees by themselves.
    if (step === "assignees") delete act.saved;
    if (step === "review" && (s.text || verb === "review")) act.unseen = "The command posts a text the developer hasn't seen.";
    let args: Omit<StepArgs, "by"> = { tool: SHELL_STEP, args: { verb, keys: [key], names: [...names] } };
    if (verb === "retarget") {
      const into = await this.d.context.into(key).catch(() => null);
      if (into && into === names[0]) { act.saved = true; args = { tool: "pr_batch", args: { action: "retarget", keys: [key] } }; }
    } else if (step === "merge" && s.verb === "label") args = { tool: "pr_batch", args: { action: "add_labels", keys: [key], labels: [...names] } };
    else if (names.some(n => n.startsWith("@"))) { /* "@me" is whoever runs the command, so only the command can do it. */ }
    else if (tool) args = { tool: "pr_batch", args: { action: tool[0], keys: [key], ...(tool[1] ? { [tool[1]]: [...names] } : {}) } };
    // A label that merges is a merge to the gate, and the card says so.
    if (s.verb === "label" && verb !== "label") delete act.names;
    return { act, args };
  }

  /** The dry run and the press of an "Allow once" card: it writes the permission, and the agent runs its command again. */
  async plan({ by, args, always }: StepArgs): Promise<{ reply: Record<string, unknown>; run(began: () => void): Promise<unknown> }> {
    const { verb, keys, names } = args as { verb: Verb; keys: string[]; names: string[] }, act = shellAct(verb, keys, names), said = allowSaid(act);
    const over: string[] = [];
    if (verb !== "reopen") for (const k of keys) { const at = parsePrKey(k), pr = at && await this.d.facts.number(at.repo, at.number).catch(() => undefined); if (pr && !pr.open) over.push(k); }
    if (always) said.detail = [said.detail, alwaysWords(always)].filter(Boolean).join(" ");
    // The setting first: when it can't be saved, the command isn't allowed either.
    const run = async (began: () => void) => { began(); if (always) await this.d.always(alwaysChange(always)); await this.d.permissions.give(by, act); return { again: true, results: keys.map(key => ({ key, state: "done" })) }; };
    return { reply: over.length ? { why: `${andList(over)} isn't open any more.` } : { said }, run };
  }
}
export const shellAct = (verb: Verb, keys: readonly string[], names: readonly string[]): Act => ({ verb, targets: keys.map(prTarget), ...(names.length ? { names: names.map(is => ({ is })) } : {}) });
/** The card's words. It never quotes the command: it says the step, the pull request and whom it names. */
export function allowSaid(act: Act): Said {
  const words = stepWords(act), whole = stepWords(act, true), names = words === whole ? "" : `${andList((act.names ?? []).map(n => n.is))}.`, text = act.verb === "comment" ? "The agent writes the text itself, and it isn't shown here." : "";
  return { label: words, detail: [act.targets.length > 1 ? `${act.targets.map(t => t.name).join(", ")}.` : "", names, text].filter(Boolean).join(" "),
    items: act.targets.map(t => ({ key: t.key, name: stepWords({ ...act, targets: [t] }, true).replace(/^./, c => c.toLowerCase()), exact: JSON.stringify([act.verb, namesOf(act)]) })) };
}

/** One step with the same names on several pull requests is one act, so one card. */
function together(found: readonly Found[]): Found[] {
  const out = new Map<string, Found>();
  for (const f of found) {
    const { keys, ...rest } = f.args.args as { keys: string[] }, id = JSON.stringify([f.act.verb, namesOf(f.act), f.act.unseen, !!f.act.saved, f.args.tool, rest]), was = out.get(id);
    if (!was) out.set(id, { act: { ...f.act, targets: [...f.act.targets] }, args: { ...f.args, args: { ...rest, keys: [...keys] } } });
    else if (!was.act.targets.some(t => t.key.toLowerCase() === f.act.targets[0]!.key.toLowerCase())) { was.act = { ...was.act, targets: [...was.act.targets, ...f.act.targets] }; (was.args.args.keys as string[]).push(...keys); }
  }
  return [...out.values()];
}
const REASON_MAX = 2_500;
/** For a command that is too long to be handed over at all. */
export const TOO_LONG = `Follow-up stopped this command before it ran, so nothing in it ran.\n${UNREAD.size}`;
const no = (lines: readonly string[]): ShellAnswer => ({ allow: false, reason: clipText(`Follow-up stopped this command before it ran, so nothing in it ran.\n${lines.map(l => lines.length > 1 ? `- ${l}` : l).join("\n")}`, REASON_MAX) });
