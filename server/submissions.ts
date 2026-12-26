import { realPrError } from "../shared/pr-error";
import type { Pr, State, Workspace } from "../shared/model";
import { handedOff } from "../shared/coordination";
import { prOfUrl, SUBMITTED_PR_URL, prKeyOf, samePrKey } from "../shared/forge";
import type { Store } from "./store";

export type Submission = { repo: string; number: number; agentId: string; branch: string | null };
const reference = SUBMITTED_PR_URL;

/** The word that ends a here-document, read as the shell does: any mix of plain, escaped and quoted parts. */
const DELIMITER = /<<(-?)[ \t]*((?!#)(?:'[^'\n]*'|"[^"\\$`\n]*"|\\[^\n]|[^\s'"\\$`;&|<>()])+)(?=[\s;&|<>()]|$)/y;
/** One `$( )`, `<( )` or `$(( ))` being read, or the whole command. */
type Scope = { text: string[]; quoted: boolean; depth: number; sums: boolean; unsure: boolean; bodies: { end: string; tabs: boolean }[] };
const scope = (sums = false): Scope => ({ text: [], quoted: false, depth: 0, sums, unsure: false, bodies: [] });

/**
 * The simple commands the shell runs, one string each: comments and here-document bodies are gone, quoted text is dots, and
 * a `$( )` is a dot where it stands and commands of its own, also inside double quotes. Nothing is ever executed.
 * Null when it can't be told what is a here-document's body: a PR missed is better than one credited wrongly.
 */
function commands(command: string): string[] | null {
  const read: string[] = [], outer: Scope[] = [];
  let at = scope();
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!, next = command[i + 1];
    if (c === "\\") { if (next !== "\n") at.text.push(!at.quoted && next && /\w/.test(next) ? next : "."); i++; continue; }
    const opens = c === "$" && next === "(" || !at.quoted && !at.sums && (c === "<" || c === ">") && next === "(";
    if (opens || !at.quoted && !at.sums && c === "(" && next === "(") {
      const sums = !opens || c === "$" && command[i + 2] === "(";
      at.text.push("."); outer.push(at); at = scope(sums);
      if (opens) i++;
      continue;
    }
    if (c === '"') { at.quoted = !at.quoted; at.text.push("."); continue; }
    if (at.quoted) { at.text.push("."); continue; }
    if (c === "$" && next === "'") { for (i += 2; i < command.length && command[i] !== "'"; i++) if (command[i] === "\\") i++; at.text.push("."); continue; }
    if (c === "'" || c === "`") { const end = command.indexOf(c, i + 1); at.text.push("."); i = end < 0 ? command.length : end; continue; }
    if (c === "(") at.depth++;
    if (c === ")" && at.depth) {
      // `((` that doesn't end in `))` was two subshells, where `<<` and `#` mean something else.
      if (--at.depth === 0 && at.sums && next !== ")") { if (at.unsure) return null; at.sums = false; }
    } else if (c === ")" && outer.length) {
      if (at.bodies.length) return null;
      if (!at.sums) read.push(at.text.join("")); at = outer.pop()!; continue;
    }
    if (c === "#" && at.sums) at.unsure = true;
    else if (c === "#" && /^[\s;&|()<>]?$/.test(at.text.at(-1) ?? "")) { const end = command.indexOf("\n", i); i = (end < 0 ? command.length : end) - 1; continue; }
    if (c === "<" && next === "<") {
      if (at.sums) { at.unsure = true; at.text.push(" "); i++; continue; }
      if (command[i + 2] === "<") { at.text.push(" "); i += 2; continue; }
      DELIMITER.lastIndex = i;
      const word = DELIMITER.exec(command);
      if (!word) return null;
      at.bodies.push({ tabs: !!word[1], end: word[2]!.replace(/'([^']*)'|"([^"]*)"|\\(.)/g, "$1$2$3") });
      at.text.push(" "); i += word[0].length - 1; continue;
    }
    at.text.push(c);
    if (c !== "\n") continue;
    for (const { end, tabs } of at.bodies.splice(0)) for (let last = false; !last && i < command.length;) {
      const stop = command.indexOf("\n", i + 1), line = command.slice(i + 1, stop < 0 ? undefined : stop);
      last = (tabs ? line.replace(/^\t+/, "") : line) === end;
      i = stop < 0 ? command.length : stop;
    }
  }
  const left = [...outer, at];
  if (left.some(o => o.unsure && o.sums)) return null;
  return [...read, ...left.map(o => o.text.join(""))].flatMap(text => text.split(/[;|\n()]|(?<![<>])&(?!>)/));
}

/** What may stand before the command: `timeout 60`, and variables for it alone (`GH_TOKEN=$(gh auth token) gh pr create`). */
const BEFORE = String.raw`^\s*(?:(?:if|then|else|do|!)\s+)*(?:[A-Za-z_]\w*=\S*\s+)*(?:timeout\s+\d+\s+)?`;
const GH = new RegExp(`${BEFORE}gh\\s+pr\\s+create\\b`), GT = new RegExp(`${BEFORE}gt\\s+(?:submit|ss)\\b`), GLAB = new RegExp(`${BEFORE}glab\\s+mr\\s+(?:create|new)\\b`);
/** A finished shell call that submitted PRs: which command, and what it printed. */
function submit(item: unknown): { gh: boolean; gt: boolean; glab: boolean; lines: string[] } | null {
  if (!item || typeof item !== "object") return null;
  const v = item as { type?: string; status?: string; error?: unknown; detail?: { type?: string; command?: string; output?: unknown } };
  const d = v.detail;
  if (v.type !== "tool_call" || v.status !== "completed" || v.error || d?.type !== "shell" || typeof d.command !== "string" || typeof d.output !== "string") return null;
  // A flag inside a nested `$( )` is that command's own, never the creation's.
  const runs = commands(d.command)?.filter(c => !/\s--(?:help|dry-run)\b/.test(c)) ?? [];
  const [gh, gt, glab] = [GH, GT, GLAB].map(re => runs.some(c => re.test(c))) as [boolean, boolean, boolean];
  return gh || gt || glab ? { gh, gt, glab, lines: d.output.replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/) } : null;
}

/** The PRs these calls opened, in any repository. Narrower than a submission: `gt submit` also names the PRs it only updated. */
export function openedPrs(items: readonly unknown[]): string[] {
  const keys = new Set<string>();
  for (const item of items) {
    const s = submit(item);
    // `gh pr create` prints the PR a branch already has, whoever opened it.
    if (!s || s.lines.some(l => /already exists/i.test(l))) continue;
    for (const line of s.lines) {
      const m = SUBMITTED_PR_URL.exec(line), alone = line.trim();
      if (m && (s.gh && alone === m[0] || s.gt && /^\S+: https:\/\/\S+ \(created\)\s*$/.test(line))) keys.add(prKeyOf(`${m[1] ?? m[4]}/${m[2] ?? m[5]}`, Number(m[3] ?? m[6])));
      const mr = s.glab && /^https?:\/\/\S+$/.test(alone) ? prOfUrl(alone) : null;
      if (mr?.forge === "gitlab") keys.add(prKeyOf(mr.repo.toLowerCase(), mr.number));
    }
  }
  return [...keys];
}

/** PRs one task remembers its agents opened. */
export const OPENED_MAX = 50;
const tasksOf = (state: State, agentId: string) => state.workspaces.filter(w => w.enable_tracking && !w.archived && w.mainAgentId !== agentId)
  .map(w => ({ w, tasks: w.obligations.filter(o => handedOff(w, o) && !o.movedTo && (o.workingAgentId === agentId || !!o.linked?.some(l => l.agentId === agentId))) })).filter(x => x.tasks.length);
/**
 * a-repair-goes-to-the-prs-agent: at the end of a turn of an agent on an open handed-off task, the PRs that turn opened
 * are kept on the task, whoever registers them. `items` is read only for such an agent, which is loaded: its turn just ended.
 */
export async function noteOpened(store: Pick<Store, "snapshot" | "mutateWorkspace">, agentId: string, items: () => Promise<readonly unknown[]>): Promise<void> {
  if (!tasksOf(await store.snapshot(), agentId).length) return;
  const keys = openedPrs(await items());
  if (!keys.length) return;
  for (const { w: { id } } of tasksOf(await store.snapshot(), agentId)) await store.mutateWorkspace(id, w => {
    for (const { tasks } of tasksOf({ version: 1, workspaces: [w] } as State, agentId)) for (const o of tasks) {
      const news = keys.filter(k => !o.opened?.some(x => samePrKey(x, k)));
      if (news.length) o.opened = [...(o.opened ?? []), ...news].slice(-OPENED_MAX);
    }
  });
}

/** Submission receipts are ownership evidence. Links in chat, reviews or file reads are not. */
export function submittedPrs(items: readonly unknown[], agentId: string, repository: string | null): Submission[] {
  if (!repository) return [];
  const found = new Map<string, Submission>();
  for (const item of items) {
    const call = submit(item);
    if (!call) continue;
    const { gh, gt, glab } = call;
    for (const line of call.lines) {
      // glab mr create prints the new merge request's URL alone on its line (after "!18 Title (branch)").
      if (glab) {
        const mr = /^https?:\/\/\S+$/.test(line.trim()) ? prOfUrl(line.trim()) : null;
        if (!mr || mr.forge !== "gitlab" || mr.repo.toLowerCase() !== repository.toLowerCase() || !Number.isSafeInteger(mr.number) || mr.number < 1) continue;
        // GitLab repositories are keyed in lower case everywhere (register_pr lower-cases a merge request's link).
        const key = prKeyOf(repository.toLowerCase(), mr.number);
        found.set(key, { repo: repository.toLowerCase(), number: mr.number, agentId, branch: found.get(key)?.branch ?? null });
        continue;
      }
      const match = reference.exec(line);
      if (!match) continue;
      const repo = `${match[1] ?? match[4]}/${match[2] ?? match[5]}`;
      const number = Number(match[3] ?? match[6]);
      if (repo.toLowerCase() !== repository.toLowerCase() || !Number.isSafeInteger(number) || number < 1) continue;
      const branch = gt ? /^(\S+): https:\/\/\S+ \((?:created|updated)\)\s*$/.exec(line)?.[1] ?? null : null;
      if (!(gh && line.trim() === match[0]) && !(gt && (branch || line.trim() === `View your PR at ${match[0]}`))) continue;
      // The link's own case, never the project's lower-cased name: the agent's register_pr writes the same (invariant 418).
      const key = prKeyOf(repo, number);
      const previous = found.get(key);
      found.set(key, { repo, number, agentId, branch: branch ?? previous?.branch ?? null });
    }
  }
  return [...found.values()];
}

/** Only inferred relationships follow GitHub's observed base/head branches. Explicit edits win. */
export function reconcileSubmittedStacks(w: Workspace): void {
  for (const p of w.prs.filter(p => p.discoveredFromSubmission)) {
    const s = p.snapshot;
    if (realPrError(p.error) || !s?.complete || !s.headBranch || !s.base) continue;
    const parents = w.prs.filter(row => row.key !== p.key && row.repo.toLowerCase() === p.repo.toLowerCase() && !realPrError(row.error) && row.snapshot?.complete && row.snapshot.headBranch && row.snapshot.headBranch !== row.snapshot.trunk && row.snapshot.headBranch === s.base);
    const parent = parents.length === 1 ? parents[0] : null;
    let cursor: Pr | undefined = parent ?? undefined;
    const seen = new Set([p.key]); let cycle = false;
    while (cursor) { if (seen.has(cursor.key)) { cycle = true; break; } seen.add(cursor.key); cursor = w.prs.find(row => row.key === cursor!.parent); }
    if (!cycle) p.parent = parent?.key ?? null;
  }
  for (const p of w.prs.filter(p => p.discoveredFromSubmission && !p.parent)) {
    if (!realPrError(p.error) && p.snapshot?.complete && p.snapshot.headBranch) p.stack = p.snapshot.headBranch;
  }
  for (const p of w.prs.filter(p => p.discoveredFromSubmission)) {
    let root = p; const seen = new Set([p.key]);
    while (root.parent) { const parent = w.prs.find(row => row.key === root.parent); if (!parent || seen.has(parent.key)) break; seen.add(parent.key); root = parent; }
    p.stack = root.stack;
  }
}
