import { prOfUrl } from "./forge";

/**
 * a-pr-step-needs-permission, for the shell: which steps on a pull request a command would take, read from its text before
 * it runs. Pure, no I/O: server/pr-shell-guard.ts finds the pull requests and asks the one gate. It reads gh, gt, glab,
 * hub and calls of GitHub's API, through quotes, loops, variables, `$(...)`, `bash -c`, wrappers and heredocs for a shell. It doesn't
 * see what a script, an interpreter or a file does. A command that can't be read has no step here, so it runs.
 */
export type ShellVerb =
  | "open" | "open-draft" | "submit" | "ready" | "draft" | "ask-review" | "unask-review" | "label" | "unlabel" | "assign" | "unassign"
  | "retarget" | "merge" | "merge-when-ready" | "stop-merge" | "close" | "reopen" | "comment" | "reply" | "resolve" | "unresolve"
  | "review" | "approve" | "request-changes" | "unapprove" | "update";
/** Which pull request: its number, its branch, the current branch's, or one the text doesn't say (a variable, an id). */
export type ShellPr = { number: number } | { branch: string } | "current" | "unknown";
/** Where: owner/repo, the folder's own repository, or one the text doesn't say. */
export type ShellRepo = { is: string } | "folder" | "unknown";
export type ShellStep = {
  verb: ShellVerb; pr: ShellPr; repo: ShellRepo; /** The program: gh, gt, glab, hub or curl. */ by: string;
  /** Where a `cd` in the command left it, null: where the command starts. "unknown": a variable. */ dir: string | null;
  /** Whom, which labels, which branch; empty when not said. */ names: readonly string[];
  /** Some of the names stand in a variable, so `names` isn't all of them. */ namesUnread?: true;
  /** The number may be an issue's: GitHub keeps both in one row of numbers. */ maybeIssue?: true;
  /** An approval or a review that posts words too, which the command holds or reads from a file. */ text?: true;
  /** Graphite takes the stack along: every branch from trunk up to this one ("down"), or the ones on it too ("all"). */ stack?: "down" | "all";
  /** With `gt submit --update-only`: a branch without a pull request gets none. */ updateOnly?: true;
  /** `gt submit`: what it does depends on whether each branch has a pull request. */
  submit?: { publish: boolean; stack: boolean; updateOnly: boolean };
};

/** The words without which no command is looked at. The hook's `sh` filter has the same ones. */
export const SHELL_WORDS = /\b(?:gh|gt|glab|hub)\b|api\.github\.com/;
/**
 * GitHub takes 65,536 characters of text, so a command an agent writes stays under this once its heredocs are out; a
 * longer one is data. The second is for the whole text, and the third for one variable's value.
 */
const MAX_TEXT = 70_000, MAX_RAW = 400_000, MAX_VALUE = 10_000, MAX_DEPTH = 4, MAX_VALUES = 60, MAX_STEPS = 200;

// Inside a word: a variable or a `$(...)` that is still to be filled in, a heredoc's text, "the pull request of the branch
// here" (and when that was asked), the folder the command starts in, and the top of the repository here.
const OPEN = "\u0001", CLOSE = "\u0002", DOC = "\u0003", SAME = "\u0004", START = "\u0005", TOP = "\u0006", WHEN = "\u0007";
/** The text can't hold our own marks. */
const MARKS = /[\u0001-\u0007]/g;
const HOLE = /\u0001([^\u0002]*)\u0002/g;
const unread = (w: string) => w.includes(OPEN);
/** `$(gh pr view --json number -q .number)`: the number of the current branch's pull request, or of the one it names. */
const ITS_NUMBER = /^\s*(?:\w+=\S*\s+)*gh\s+pr\s+view(?:\s+([\w./#-]*[\w/]))?(?:\s+(?:-R|--repo)[ =]\S+)?\s+--json[ =]number(?:\s+(?:-R|--repo)[ =]\S+)?\s+(?:-q|--jq)[ =]['"]?\.number['"]?(?:\s+(?:-R|--repo)[ =]\S+)?(?:\s+2>\s*\S+)?\s*$/;
const ITS_TOP = /^\s*git\s+rev-parse\s+--show-toplevel(?:\s+2>\s*\S+)?\s*$/;
const inPlace = (body: string): string => { if (ITS_TOP.test(body)) return TOP; const m = ITS_NUMBER.exec(body); return m && !m[1]?.startsWith("-") ? SAME + (m[1] ?? "") : OPEN + CLOSE; };

type Command = readonly string[];
/** Between the commands: brackets (a shell of its own), and what decides whether the next one runs. */
type Op = "(" | ")" | ";" | ";;" | "&&" | "||";
type Item = Command | Op;
type Read = { items: Item[]; docs: string[] };

/** Heredocs out of the text, each as one word that points at its body. */
function withoutHeredocs(text: string, docs: string[]): string {
  if (!text.includes("<<")) return text;
  const lines = text.split("\n"), out: string[] = [];
  // Which lines begin with a word, so a heredoc finds its end without reading the rest of the text again.
  const begins = new Map<string, number[]>(), tabbed = new Map<string, number[]>();
  for (const [n, l] of lines.entries()) {
    const m = /^(\t*)([A-Za-z_][\w.-]*)(?=[\s)"'`;|&]|$)/.exec(l);
    if (m) for (const at of m[1] ? [tabbed] : [begins, tabbed]) { const list = at.get(m[2]!); if (list) list.push(n); else at.set(m[2]!, [n]); }
  }
  const after = (list: number[] | undefined, n: number): number | undefined => { let a = 0, b = list?.length ?? 0; while (a < b) { const mid = (a + b) >> 1; if (list![mid]! > n) b = mid; else a = mid + 1; } return list?.[a]; };
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]!, at = i;
    line = line.replace(/(?<!<)<<(-?)[ \t]*(['"]?)([A-Za-z_][\w.-]*)\2/g, (all, dash: string, _q, word: string) => {
      const end = after((dash ? tabbed : begins).get(word), at);
      if (end === undefined) return all;
      docs.push(lines.slice(at + 1, end).join("\n"));
      // What follows the closing word on its line ( `)"` of a `$(cat <<EOF`) still belongs to the command.
      lines[end] = (dash ? lines[end]!.replace(/^\t+/, "") : lines[end]!).slice(word.length);
      at = end - 1;
      return ` ${DOC}${docs.length - 1}${DOC} `;
    });
    out.push(line);
    i = at;
  }
  return out.join("\n");
}

/** The simple commands of a shell text in order; the ones inside `$(...)` come right before the command they are part of, in brackets. */
function split(text: string, docs: string[], depth: number): Item[] {
  const out: Item[] = [], n = text.length;
  /** The brackets that are open, and `case`, whose patterns end with one that closes nothing. */ const open: ("(" | "case")[] = [];
  let words: string[] = [], w: string | null = null, inner: Item[] = [], drop = false, i = 0;
  const word = () => { if (w !== null) { if (drop) drop = false; else words.push(w); w = null; } };
  const command = () => {
    word(); drop = false;
    for (const x of inner) out.push(x);
    inner = [];
    if (!words.length) return;
    const first = words.find(x => !KEYWORDS.has(x));
    if (first === "case") open.push("case"); else if (first === "esac" && open.at(-1) === "case") open.pop();
    out.push(words); words = [];
  };
  const nested = (body: string) => { if (depth < MAX_DEPTH) { inner.push("("); for (const x of split(body, docs, depth + 1)) inner.push(x); inner.push(")"); } };
  /** Where the bracket that opens before `from` ends, for each one a scan passed: brackets in brackets are read once, not once per level. */
  const ends = new Map<number, number>();
  /** From right after an opening bracket to right after its closing one. */
  const bracket = (from: number): [string, number] => {
    if (!ends.has(from)) {
      const inside = [from];
      let q = "";
      for (let j = from; j < n && inside.length; j++) {
        const c = text[j]!;
        if (q) { if (c === "\\" && q === '"') j++; else if (c === q) q = ""; }
        else if (c === "'" || c === '"') q = c; else if (c === "\\") j++; else if (c === ")") ends.set(inside.pop()!, j + 1);
        else if (c === "(") { const known = ends.get(j + 1); if (known === undefined) inside.push(j + 1); else j = (known < 0 ? n : known) - 1; }
      }
      // Never closed.
      for (const at of inside) ends.set(at, -1);
    }
    const end = ends.get(from)!;
    return end < 0 ? [text.slice(from), n] : [text.slice(from, end - 1), end];
  };
  /** Whether one of SHELL_WORDS stands from `from` to `to`. Asked from left to right, so the text is searched once. */
  let programs: { at: number; end: number }[] | null = null, passed = 0;
  const names = (from: number, to: number): boolean => {
    programs ??= [...text.matchAll(new RegExp(SHELL_WORDS, "g"))].map(m => ({ at: m.index, end: m.index + m[0].length }));
    while (passed < programs.length && programs[passed]!.at < from) passed++;
    return passed < programs.length && programs[passed]!.end <= to;
  };
  /** `$...` or a backtick at i: what stands in the word for it. */
  const fill = (): string => {
    if (text[i] === "`") { let j = i + 1; while (j < n && text[j] !== "`") j += text[j] === "\\" ? 2 : 1; nested(text.slice(i + 1, j)); const stands = inPlace(text.slice(i + 1, j)); i = j + 1; return stands; }
    if (text[i + 1] === "(") { const [body, end] = bracket(i + 2); nested(body); i = end; return inPlace(body); }
    const name = /^\$(?:\{(\w+)\}|(\w+))/.exec(text.slice(i, i + 80));
    if (name) { i += name[0].length; return `${OPEN}${name[1] ?? name[2]}${CLOSE}`; }
    if (text[i + 1] === "{") { const end = text.indexOf("}", i); i = end < 0 ? n : end + 1; return OPEN + CLOSE; }
    if (/[@*#?$!-]/.test(text[i + 1] ?? "")) { i += 2; return OPEN + CLOSE; }
    i++; return "$";
  };
  while (i < n) {
    const c = text[i]!;
    if (c === "\\") { if (text[i + 1] !== "\n") w = (w ?? "") + (text[i + 1] ?? ""); i += 2; continue; }
    if (c === "'") { const end = text.indexOf("'", i + 1), to = end < 0 ? n : end; w = (w ?? "") + text.slice(i + 1, to); i = to + 1; continue; }
    if (c === '"') {
      i++; w ??= "";
      while (i < n && text[i] !== '"') {
        if (text[i] === "\\") { const next = text[i + 1] ?? ""; w += next === "\n" ? "" : /[$`"\\]/.test(next) ? next : `\\${next}`; i += 2; }
        else if (text[i] === "$" || text[i] === "`") w += fill();
        else w += text[i++];
      }
      i++; continue;
    }
    if (c === "$" && text[i + 1] === "'") { i++; continue; }
    if (c === "$" || c === "`") { const f = fill(); w = (w ?? "") + f; continue; }
    if (c === "#" && w === null) { const end = text.indexOf("\n", i); i = end < 0 ? n : end; continue; }
    if ((c === "<" || c === ">") && text[i + 1] === "(") { const [body, end] = bracket(i + 2); nested(body); w = (w ?? "") + OPEN + CLOSE; i = end; continue; }
    if (c === "<" || c === ">" || (c === "&" && text[i + 1] === ">")) {
      // A redirect and its file are no arguments.
      if (w !== null && /^\d+$/.test(w)) w = null; else word();
      while (i < n && /[<>&|]/.test(text[i]!)) i++;
      drop = true; continue;
    }
    if (c === "(" && text[i + 1] === "(" && w === null) {
      // ((N++)): sums, no commands.
      const [body, end] = bracket(i + 1);
      if (!names(i + 1, end)) { command(); words = ["let", body]; command(); i = end; continue; }
    }
    if (/[;\n|()&]/.test(c)) {
      command();
      const two = text.slice(i, i + 2), op: Op | null = two === "&&" || two === "||" ? two : c === "|" ? null : c === ";" && /^;[;&]/.test(two) ? ";;" : c === "(" ? "(" : c === ")" ? ")" : ";";
      i += op && op.length === 2 ? 2 : 1;
      if (op === "(") open.push("(");
      if (op === ")") { if (open.at(-1) !== "(") continue; open.pop(); }
      if (op) out.push(op);
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") { word(); i++; continue; }
    w = (w ?? "") + c; i++;
  }
  command();
  return out;
}

function read(text: string): Read {
  const docs: string[] = [];
  const plain = withoutHeredocs(text, docs);
  return { items: plain.length > MAX_TEXT ? [] : split(plain, docs, 0), docs };
}

/** What each variable can be: every value it is given in the text. Not there: not known. */
type Vars = Map<string, readonly string[] | null>;
/** The variables with one known value filled in, in one pass; a long value stays a hole, so filling in can't grow without end. */
const single = (word: string, vars: Vars): string => !unread(word) ? word : word.replace(HOLE, (hole, name: string) => { const v = name ? vars.get(name) : null; return v?.length === 1 && v[0]!.length <= MAX_VALUE ? v[0]! : hole; });
/** Every form a word can take with the variables filled in; what isn't known stays a hole. */
const fillIn = (word: string, vars: Vars): string[] => forms([word], vars).map(f => f[0]!);

const base = (w: string) => w.slice(w.lastIndexOf("/") + 1);
const PROGRAMS = new Set(["gh", "gt", "glab", "hub", "curl"]), SHELLS = new Set(["bash", "sh", "zsh", "dash", "ssh", "su"]), LOCAL_SHELLS = new Set(["bash", "sh", "zsh", "dash"]);
const KEYWORDS = new Set(["do", "then", "else", "elif", "if", "while", "until", "!", "{", "}", "time", "command", "exec", "builtin", "nohup"]);
/** Programs that run the command after their own arguments. */
const WRAPPERS = new Set(["sudo", "env", "timeout", "nice", "ionice", "stdbuf", "xargs", "setsid", "flock", "retry", "parallel", "watch", "script", "chronic", "doas", "npx", "pnpm", "mise", "direnv"]);
const ASSIGN = /^(\w+)\+?=([\s\S]*)$/;

type Call = { program: string; args: string[]; env: Map<string, string>; /** xargs puts more arguments behind these. */ more: boolean };
/** The program a simple command runs, behind keywords, assignments and wrappers. */
function callOf(words: Command): Call | null {
  const env = new Map<string, string>();
  let more = false;
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!, name = base(word);
    if (KEYWORDS.has(word)) continue;
    const set = ASSIGN.exec(word);
    if (set) { env.set(set[1]!, set[2]!); continue; }
    if (WRAPPERS.has(name)) {
      more ||= name === "xargs" || name === "parallel";
      let j = i + 1;
      while (j < words.length && !PROGRAMS.has(base(words[j]!)) && !SHELLS.has(base(words[j]!)) && !WRAPPERS.has(base(words[j]!))) { const s = ASSIGN.exec(words[j]!); if (s) env.set(s[1]!, s[2]!); j++; }
      i = j - 1; continue;
    }
    if (word.startsWith("-") && i) continue;
    return { program: name, args: words.slice(i + 1), env, more };
  }
  return null;
}

type Flags = { /** Each value of these options, in order. */ all(...names: string[]): string[]; has(...names: string[]): boolean; rest: string[] };
/** Options and what stands by itself. `takes`: the options that have a value; the short ones may have it attached. */
function flagsOf(args: readonly string[], takes: ReadonlySet<string>): Flags {
  const found: [string, string][] = [], rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--") { rest.push(...args.slice(i + 1)); break; }
    if (!/^--?[A-Za-z]/.test(a)) { if (!a.startsWith(DOC)) rest.push(a); continue; }
    const eq = a.indexOf("=");
    if (a.startsWith("--")) {
      const name = eq < 0 ? a : a.slice(0, eq);
      found.push([name, eq >= 0 ? a.slice(eq + 1) : takes.has(name) ? args[++i] ?? "" : ""]);
      continue;
    }
    // -R acme/app, -Racme/app, and several in one: -dw.
    for (let k = 1; k < a.length; k++) {
      const name = `-${a[k]}`;
      if (!takes.has(name)) { found.push([name, ""]); continue; }
      const attached = a.slice(k + 1).replace(/^=/, "");
      found.push([name, attached || (args[++i] ?? "")]); break;
    }
  }
  return { rest, has: (...names) => found.some(([n, v]) => names.includes(n) && v !== "false"), all: (...names) => found.filter(([n]) => names.includes(n)).map(([, v]) => v) };
}
const listed = (values: readonly string[]) => values.flatMap(v => v.split(",")).map(v => v.trim().replace(/^@(?!me$|copilot$)/, "")).filter(Boolean);
const namesOf = (values: readonly string[]): Pick<ShellStep, "names" | "namesUnread"> => { const all = listed(values); return { names: all.filter(n => !unread(n)), ...(all.some(unread) ? { namesUnread: true as const } : {}) }; };
const set = (...names: string[]) => new Set(names);

const REPO = /^(?:https?:\/\/[^/]+\/|git@[^:]+:|[\w.-]+\.[a-z]+\/(?=[^/]+\/[^/]+$))?([\w.-]+(?:\/[\w.-]+)+?)(?:\.git)?\/?$/;
const repoOf = (value: string | undefined): ShellRepo => value === undefined || value === "" ? "folder" : unread(value) ? "unknown" : REPO.test(value) ? { is: REPO.exec(value)![1]! } : "unknown";
const PR_URL = /^https?:\/\/[^/]+\/(.+?)\/(?:-\/)?(?:pull|pulls|merge_requests)\/(\d+)/;
function prOf(word: string | undefined, more: boolean): { pr: ShellPr; repo?: ShellRepo } {
  if (word === undefined) return { pr: more ? "unknown" : "current" };
  if (unread(word)) return { pr: "unknown" };
  if (word.startsWith(SAME)) return prOf(word.slice(SAME.length) || undefined, false);
  const known = prOfUrl(word);
  if (known) return { pr: { number: known.number }, repo: { is: known.repo } };
  // A forge on a host nobody told us of.
  const url = PR_URL.exec(word);
  if (url) return { pr: { number: Number(url[2]) }, repo: { is: url[1]! } };
  const number = /^[#!]?(\d+)$/.exec(word);
  return { pr: number ? { number: Number(number[1]) } : { branch: word } };
}

type Found = Omit<ShellStep, "by" | "dir">;
const NO_NAMES: readonly string[] = [];

// ---- GitHub's API: gh api and curl
/** GraphQL's changes, by the mutation's name. Longer names first where one begins another. */
const MUTATIONS: readonly [string, ShellVerb][] = [
  ["markPullRequestReadyForReview", "ready"], ["convertPullRequestToDraft", "draft"], ["requestReviewsByLogin", "ask-review"], ["requestReviews", "ask-review"],
  ["addPullRequestReviewThreadReply", "reply"], ["addPullRequestReviewComment", "reply"], ["addPullRequestReviewThread", "review"], ["addPullRequestReview", "review"], ["submitPullRequestReview", "review"],
  ["dismissPullRequestReview", "unapprove"], ["unresolveReviewThread", "unresolve"], ["resolveReviewThread", "resolve"], ["enablePullRequestAutoMerge", "merge-when-ready"], ["disablePullRequestAutoMerge", "stop-merge"],
  ["enqueuePullRequest", "merge-when-ready"], ["dequeuePullRequest", "stop-merge"], ["mergePullRequest", "merge"], ["addLabelsToLabelable", "label"], ["removeLabelsFromLabelable", "unlabel"], ["clearLabelsFromLabelable", "unlabel"],
  ["addAssigneesToAssignable", "assign"], ["removeAssigneesFromAssignable", "unassign"], ["closePullRequest", "close"], ["reopenPullRequest", "reopen"], ["createPullRequest", "open"],
  ["updatePullRequestReviewComment", "comment"], ["deletePullRequestReviewComment", "comment"], ["updatePullRequestBranch", "update"], ["updatePullRequest", "update"],
  ["updateIssueComment", "comment"], ["deleteIssueComment", "comment"], ["minimizeComment", "comment"], ["addComment", "comment"],
];
/** These take any issue or pull request by its id, so the text alone doesn't say which it is. */
const ANY_SUBJECT = set("addLabelsToLabelable", "removeLabelsFromLabelable", "clearLabelsFromLabelable", "addAssigneesToAssignable", "removeAssigneesFromAssignable", "updateIssueComment", "deleteIssueComment", "minimizeComment", "addComment");
function graphql(text: string): Found[] {
  if (!/\bmutation\b/.test(text)) return [];
  const out: Found[] = [];
  for (const [name, verb] of MUTATIONS) {
    if (!new RegExp(`\\b${name}\\s*\\(`).test(text)) continue;
    const is = name === "createPullRequest" && /\bdraft\s*:\s*true\b/.test(text) ? "open-draft"
      : name === "updatePullRequest" && /\bbaseRefName\s*:/.test(text) ? "retarget"
        : name === "updatePullRequest" && /\bstate\s*:\s*(CLOSED|OPEN)\b/.test(text) ? (/\bstate\s*:\s*CLOSED\b/.test(text) ? "close" : "reopen")
          : verb === "review" && /\bAPPROVE\b/.test(text) ? "approve" : verb === "review" && /\bREQUEST_CHANGES\b/.test(text) ? "request-changes" : verb;
    if (!out.some(o => o.verb === is)) out.push({ verb: is, ...(verb === "review" && /\bbody\s*:/.test(text) ? { text: true as const } : {}), pr: is === "open" || is === "open-draft" ? "current" : "unknown", repo: "folder", names: NO_NAMES, ...(ANY_SUBJECT.has(name) ? { maybeIssue: true as const } : {}) });
  }
  return out;
}

type Fields = { get(name: string): string | undefined; list(name: string): string[]; /** The body is in a file. */ hidden: boolean };
function rest(method: string, path: string, body: Fields): Found[] {
  const clean = path.replace(/^https?:\/\/api\.github\.com/, "").replace(/[?#].*$/, "").replace(/^\/+|\/+$/g, "");
  const at = /^repos\/(.+?)\/(pulls|issues|merges)(?:\/(.*))?$/.exec(clean) ?? /^(\u0001[^\u0002]*\u0002)\/(pulls|issues|merges)(?:\/(.*))?$/.exec(clean);
  if (!at) return [];
  const where = at[1]!, kind = at[2]!, tail = (at[3] ?? "").split("/").filter(Boolean);
  const repo: ShellRepo = /^(?:\{owner\}|:owner)\/(?:\{repo\}|:repo)$/.test(where) ? "folder" : repoOf(where), issue = kind === "issues";
  const pr = prOf(tail[0], false).pr, one = (verb: ShellVerb, names = NO_NAMES): Found[] => [{ verb, pr: typeof pr === "object" && "branch" in pr ? "unknown" : pr, repo, names: names.filter(n => !unread(n)), ...(names.some(unread) ? { namesUnread: true as const } : {}), ...(issue ? { maybeIssue: true as const } : {}) }];
  if (kind === "merges") return [];
  if (!tail.length) return issue || method !== "POST" ? [] : body.hidden && body.get("draft") === undefined ? [] : [{ verb: body.get("draft") === "true" ? "open-draft" : "open", pr: "current", repo, names: NO_NAMES }];
  // pulls/comments/99 and issues/comments/99: a comment by its own id.
  if (tail[0] === "comments") return tail[2] === "reactions" ? [] : [{ verb: "comment", pr: "unknown", repo, names: NO_NAMES, ...(issue ? { maybeIssue: true as const } : {}) }];
  const gone = method === "DELETE", what = tail[1];
  switch (what) {
    case undefined: {
      if (method !== "PATCH" && method !== "POST") return [];
      const state = body.get("state"), out = [...(state === "closed" ? one("close") : state === "open" ? one("reopen") : []), ...(!issue && body.get("base") !== undefined ? one("retarget", [body.get("base")!].filter(Boolean)) : []),
        ...(issue && body.list("labels").length ? one("label", body.list("labels")) : []), ...(issue && body.list("assignees").length ? one("assign", body.list("assignees")) : [])];
      return out.length ? out : one("update");
    }
    case "requested_reviewers": return one(gone ? "unask-review" : "ask-review", [...body.list("reviewers"), ...body.list("team_reviewers")]);
    case "merge": return method === "PUT" ? one("merge") : [];
    case "update-branch": return one("update");
    case "comments": return one(issue ? "comment" : tail[3] === "replies" || body.get("in_reply_to") !== undefined ? "reply" : "review");
    case "reviews": return one(gone && !tail[3] ? "review" : tail[3] === "dismissals" ? "unapprove" : body.get("event") === "APPROVE" ? "approve" : body.get("event") === "REQUEST_CHANGES" ? "request-changes" : "review").map(s => body.hidden || body.get("body") ? { ...s, text: true as const } : s);
    case "labels": return one(gone ? "unlabel" : "label", gone && tail[2] ? [decode(tail[2])] : body.list("labels"));
    case "assignees": return one(gone ? "unassign" : "assign", body.list("assignees"));
    default: return [];
  }
}
const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
/** The fields of a request: `-f key=value` and a JSON text. */
function fieldsOf(pairs: readonly string[], json: string, hidden: boolean): Fields {
  const all: [string, string][] = pairs.map(p => { const eq = p.indexOf("="); return eq < 0 ? [p, ""] as [string, string] : [p.slice(0, eq).replace(/\[\]$/, ""), p.slice(eq + 1)]; });
  try {
    const v = JSON.parse(json) as unknown;
    if (Array.isArray(v)) all.push(...v.filter((x): x is string => typeof x === "string").map((x): [string, string] => ["labels", x]));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) for (const y of Array.isArray(x) ? x : [x]) all.push([k, String(typeof y === "object" ? "" : y)]);
  } catch { for (const m of json.matchAll(/"(\w+)"\s*:\s*\[?\s*"?([^",}\]]*)/g)) all.push([m[1]!, m[2]!]); }
  return { hidden, get: name => all.find(([k]) => k === name)?.[1], list: name => all.filter(([k, v]) => k === name && v).map(([, v]) => v) };
}
const API_TAKES = set("-X", "--method", "-f", "--raw-field", "-F", "--field", "-H", "--header", "--input", "-q", "--jq", "-t", "--template", "--hostname", "--cache", "-p", "--preview");
/** hub's -t is --flat, and it has no --jq. */
const HUB_API_TAKES = set("-X", "--method", "-f", "--raw-field", "-F", "--field", "-H", "--header", "--input", "--cache");
function ghApi(args: readonly string[], docs: readonly string[], whole: () => readonly Found[], takes = API_TAKES): Found[] {
  const f = flagsOf(args, takes);
  if (f.has("--help", "-h")) return [];
  const pairs = f.all("-f", "--raw-field", "-F", "--field"), input = f.all("--input"), doc = input.length ? args.flatMap(a => docOf(a, docs))[0] : undefined;
  const path = f.rest[0] ?? "";
  if (/(^|\/)graphql$/.test(path)) {
    const text = pairs.join("\n") + (doc ?? "");
    // The query can stand in a variable the text fills elsewhere, or be read from a file it writes itself.
    const from = text.search(/\b(?:query|mutation)\b/), here = graphql(text);
    if (from >= 0 && Math.max(text.lastIndexOf("{"), text.lastIndexOf("(")) > from && !unread(text.replace(/^(?!query=).*$/gm, ""))) return here;
    return [...here, ...whole().filter(s => !here.some(h => h.verb === s.verb))];
  }
  const method = (f.all("-X", "--method").at(-1) ?? (pairs.length || input.length ? "POST" : "GET")).toUpperCase();
  return method === "GET" || method === "HEAD" ? [] : rest(method, path, fieldsOf(pairs, doc ?? "", input.length > 0 && doc === undefined));
}
const CURL_TAKES = set("-X", "--request", "-d", "--data", "--data-raw", "--data-binary", "--json", "-H", "--header", "-o", "--output", "-u", "--user", "-w", "--write-out", "-m", "--max-time", "--url", "-A", "--user-agent", "-e", "-b", "-c", "-T", "--retry", "--connect-timeout");
function curl(args: readonly string[], docs: readonly string[]): Found[] {
  const f = flagsOf(args, CURL_TAKES), url = [...f.rest, ...f.all("--url")].find(u => /^https?:\/\/api\.github\.com\//.test(u));
  if (!url) return [];
  const data = f.all("-d", "--data", "--data-raw", "--data-binary", "--json"), doc = args.flatMap(a => docOf(a, docs))[0], body = [...data.filter(d => !d.startsWith("@")), ...(doc ? [doc] : [])].join("\n");
  if (/\/graphql$/.test(url)) return graphql(body);
  const method = (f.all("-X", "--request").at(-1) ?? (data.length ? "POST" : "GET")).toUpperCase();
  return method === "GET" || method === "HEAD" ? [] : rest(method, url, fieldsOf([], body, data.some(d => d.startsWith("@")) && !doc));
}
const docOf = (word: string, docs: readonly string[]): string[] => [...word.matchAll(/\u0003(\d+)\u0003/g)].flatMap(m => docs[Number(m[1])] ?? []);

// ---- gh, hub
const GH_COMMON = ["-R", "--repo"];
const GH_TAKES: Record<string, ReadonlySet<string>> = {
  create: set(...GH_COMMON, "-a", "--assignee", "-B", "--base", "-b", "--body", "-F", "--body-file", "-H", "--head", "-l", "--label", "-m", "--milestone", "-p", "--project", "--recover", "-r", "--reviewer", "-T", "--template", "-t", "--title"),
  edit: set(...GH_COMMON, "--add-assignee", "--add-label", "--add-project", "--add-reviewer", "-B", "--base", "-b", "--body", "-F", "--body-file", "-m", "--milestone", "--remove-assignee", "--remove-label", "--remove-project", "--remove-reviewer", "-t", "--title"),
  merge: set(...GH_COMMON, "-A", "--author-email", "-b", "--body", "-F", "--body-file", "--match-head-commit", "-t", "--subject"),
  comment: set(...GH_COMMON, "-b", "--body", "-F", "--body-file"), review: set(...GH_COMMON, "-b", "--body", "-F", "--body-file"),
  close: set(...GH_COMMON, "-c", "--comment", "-r", "--reason"), reopen: set(...GH_COMMON, "-c", "--comment"), ready: set(...GH_COMMON), "update-branch": set(...GH_COMMON),
  revert: set(...GH_COMMON, "-b", "--body", "-F", "--body-file", "-t", "--title"),
};
/** `gh pr -R acme/app merge 12` and `gh -R acme/app pr merge 12` are the same: the repository out, the words together. */
function ghWords(args: readonly string[]): { words: string[]; repo: string | undefined } {
  const words: string[] = [];
  let repo: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (words.length < 2 && (a === "-R" || a === "--repo")) { repo = args[++i]; continue; }
    if (words.length < 2 && /^(?:--repo=|-R)./.test(a)) { repo = a.replace(/^(?:--repo=|-R=?)/, ""); continue; }
    words.push(a);
  }
  return { words, repo };
}
function gh(call: Call, docs: readonly string[], whole: () => readonly Found[]): Found[] {
  const { words, repo: before } = ghWords(call.args), [group, verb = "", ...args] = words;
  if (group === "api") return ghApi(words.slice(1), docs, whole);
  if (group !== "pr" && group !== "issue") return [];
  const does = verb === "new" ? "create" : verb, takes = GH_TAKES[does];
  if (!takes) return [];
  const f = flagsOf(args, takes), repo = repoOf(f.all("-R", "--repo").at(-1) ?? before ?? call.env.get("GH_REPO"));
  if (f.has("--help", "-h")) return [];
  if (group === "issue") {
    if (!["comment", "close", "reopen", "edit"].includes(does)) return [];
  }
  const maybe = group === "issue" ? { maybeIssue: true as const } : {};
  const refs = (f.rest.length ? does === "edit" ? f.rest : f.rest.slice(0, 1) : [undefined]).map(w => prOf(w, call.more));
  const on = (v: ShellVerb, names: readonly string[] = NO_NAMES): Found[] => refs.map(r => ({ verb: v, pr: r.pr, repo: r.repo ?? repo, ...namesOf(names), ...maybe }));
  const named = (v: ShellVerb, ...flags: string[]) => f.has(...flags) ? on(v, f.all(...flags)) : [];
  switch (does) {
    case "create": {
      if (f.has("--dry-run", "-w", "--web")) return [];
      const at = (v: ShellVerb, names: readonly string[] = NO_NAMES): Found => ({ verb: v, pr: "current", repo, ...namesOf(names) });
      const also = (v: ShellVerb, ...flags: string[]) => f.has(...flags) ? [at(v, f.all(...flags))] : [];
      return [at(f.has("-d", "--draft") ? "open-draft" : "open"), ...also("ask-review", "-r", "--reviewer"), ...also("label", "-l", "--label"), ...also("assign", "-a", "--assignee")];
    }
    // It opens one that takes the first one back.
    case "revert": return [{ verb: f.has("-d", "--draft") ? "open-draft" : "open", pr: "current", repo: refs[0]!.repo ?? repo, names: NO_NAMES }];
    case "ready": return on(f.has("--undo") ? "draft" : "ready");
    case "edit": return [
      ...named("ask-review", "--add-reviewer"), ...named("unask-review", "--remove-reviewer"), ...named("label", "--add-label"), ...named("unlabel", "--remove-label"),
      ...named("assign", "--add-assignee"), ...named("unassign", "--remove-assignee"), ...(group === "pr" ? named("retarget", "-B", "--base") : []),
      ...(f.has("-t", "--title", "-b", "--body", "-F", "--body-file") ? on("update") : []),
    ];
    case "comment": return on("comment");
    case "review": return on(f.has("-a", "--approve") ? "approve" : f.has("-r", "--request-changes") ? "request-changes" : "review").map(s => f.has("-b", "--body", "-F", "--body-file") ? { ...s, text: true as const } : s);
    case "merge": return on(f.has("--disable-auto") ? "stop-merge" : f.has("--auto") ? "merge-when-ready" : "merge");
    case "close": return [...on("close"), ...(f.has("-c", "--comment") ? on("comment") : [])];
    case "reopen": return [...on("reopen"), ...(f.has("-c", "--comment") ? on("comment") : [])];
    case "update-branch": return on("update");
    default: return [];
  }
}
const HUB_TAKES = set("-m", "--message", "-F", "--file", "-b", "--base", "-h", "--head", "-r", "--reviewer", "-a", "--assign", "-M", "--milestone", "-l", "--labels", "-i", "--issue");
function hub(call: Call, docs: readonly string[], whole: () => readonly Found[]): Found[] {
  if (call.args[0] === "api") return ghApi(call.args.slice(1), docs, whole, HUB_API_TAKES);
  if (call.args[0] !== "pull-request") return [];
  const f = flagsOf(call.args.slice(1), HUB_TAKES), at = (verb: ShellVerb, flags: string[] = []): Found => ({ verb, pr: "current", repo: "folder", ...namesOf(f.all(...flags)) });
  return [at(f.has("-d", "--draft") ? "open-draft" : "open"), ...(f.has("-r", "--reviewer") ? [at("ask-review", ["-r", "--reviewer"])] : []), ...(f.has("-l", "--labels") ? [at("label", ["-l", "--labels"])] : []), ...(f.has("-a", "--assign") ? [at("assign", ["-a", "--assign"])] : [])];
}

// ---- gt
/** `gt` without what changes nothing here, and where `--cwd` puts it. */
const gtWords = (args: readonly string[]): string[] => { const out: string[] = []; for (let i = 0; i < args.length; i++) { const a = args[i]!; if (a === "--cwd" && !out.length) i++; else if (a !== "--no-interactive" && !(a.startsWith("--cwd=") && !out.length)) out.push(a); } return out; };
const GT_TAKES = set("--branch", "--comment", "--target-trunk", "--cwd", "-r", "--reviewers", "-t", "--team-reviewers");
function gt(call: Call): Found[] {
  let [verb, ...args] = gtWords(call.args), stack = false;
  if ((verb === "stack" || verb === "upstack" || verb === "downstack") && /^s(?:ubmit)?$/.test(args[0] ?? "")) { stack = true; verb = "submit"; args = args.slice(1); }
  const f = flagsOf(args, GT_TAKES);
  if (f.has("--help", "-h", "--dry-run")) return [];
  // Every pull request from trunk up to this branch's.
  if (verb === "merge") return [{ verb: "merge", pr: "current", repo: "folder", names: NO_NAMES, stack: "down" }];
  if (verb !== "submit" && verb !== "s" && verb !== "ss") return [];
  stack ||= verb === "ss" || f.has("-s", "--stack");
  const branch = f.all("--branch").at(-1), pr: ShellPr = branch === undefined ? "current" : unread(branch) ? "unknown" : { branch };
  // What goes along is for every pull request that is submitted.
  const at = (v: ShellVerb, names: readonly string[] = NO_NAMES): Found => ({ verb: v, pr, repo: "folder", ...namesOf(names), stack: stack ? "all" : "down", ...(f.has("-u", "--update-only") ? { updateOnly: true as const } : {}) });
  const publish = f.has("-p", "--publish") && !f.has("-d", "--draft");
  return [
    { ...at("submit"), submit: { publish, stack, updateOnly: f.has("-u", "--update-only") } },
    ...(f.has("-r", "--reviewers", "-t", "--team-reviewers") ? [at("ask-review", f.all("-r", "--reviewers", "-t", "--team-reviewers").filter(n => !n.startsWith("-")))] : []),
    ...(f.has("--rerequest-review") ? [at("ask-review")] : []),
    ...(f.has("-m", "--merge-when-ready") ? [at("merge-when-ready")] : []), ...(f.has("--comment") ? [at("comment")] : []),
  ];
}

// ---- glab
const GLAB_TAKES = set("-R", "--repo", "-a", "--assignee", "-l", "--label", "-u", "--unlabel", "--reviewer", "-t", "--title", "-d", "--description", "-m", "--message", "--milestone", "-b", "--target-branch", "-s", "--source-branch", "-H", "--head", "-i", "--related-issue", "--sha", "--squash-message");
function glab(call: Call): Found[] {
  const { words, repo: before } = ghWords(call.args), [group, verb = "", ...args] = words;
  if (group === "api") return glabApi(words.slice(1));
  if (group !== "mr") return [];
  // -m is a message everywhere but `mr create`, where it is the milestone, and `mr update`; both take a value.
  const f = flagsOf(args, GLAB_TAKES), repo = repoOf(f.all("-R", "--repo").at(-1) ?? before), ref = prOf(f.rest[0], call.more);
  if (f.has("--help", "-h")) return [];
  const on = (v: ShellVerb, ...flags: string[]): Found => ({ verb: v, pr: verb === "create" || verb === "new" ? "current" : ref.pr, repo: ref.repo ?? repo, ...namesOf(f.all(...flags)) });
  const named = (v: ShellVerb, ...flags: string[]) => f.has(...flags) ? [on(v, ...flags)] : [];
  const each = (v: ShellVerb): Found[] => f.rest.length > 1 ? f.rest.map(w => prOf(w, false)).map(r => ({ verb: v, pr: r.pr, repo: r.repo ?? repo, names: NO_NAMES })) : [on(v)];
  switch (verb) {
    case "create": case "new": case "for": return [on(f.has("--draft", "--wip") ? "open-draft" : "open"), ...named("ask-review", "--reviewer"), ...named("label", "-l", "--label"), ...named("assign", "-a", "--assignee")];
    case "update": {
      const steps = [...(f.has("-r", "--ready") ? [on("ready")] : []), ...(f.has("--draft", "--wip") ? [on("draft")] : []), ...named("ask-review", "--reviewer"), ...named("label", "-l", "--label"), ...named("unlabel", "-u", "--unlabel"), ...named("assign", "-a", "--assignee"), ...named("retarget", "--target-branch")];
      return steps.length ? steps : [on("update")];
    }
    case "merge": case "accept": return [on("merge")];
    case "approve": return each("approve");
    case "revoke": return [on("unapprove")];
    case "close": return each("close");
    case "reopen": return each("reopen");
    case "note": case "comment": return [on("comment")];
    case "rebase": return [on("update")];
    default: return [];
  }
}
function glabApi(args: readonly string[]): Found[] {
  const f = flagsOf(args, API_TAKES), pairs = f.all("-f", "--raw-field", "-F", "--field"), body = fieldsOf(pairs, "", false);
  const method = (f.all("-X", "--method").at(-1) ?? (pairs.length ? "POST" : "GET")).toUpperCase(), path = f.rest[0] ?? "";
  const at = /(?:^|\/)projects\/([^/]+)\/merge_requests(?:\/([^/?]+)(?:\/([^?]*))?)?/.exec(path);
  if (!at || method === "GET") return [];
  const repo = /^(:fullpath|:id)$/.test(at[1]!) ? "folder" : repoOf(decode(at[1]!)), ref = at[2] === undefined ? "current" as const : prOf(at[2], false).pr, tail = at[3] ?? "", query = new URLSearchParams(path.split("?")[1] ?? "");
  const get = (k: string) => body.get(k) ?? query.get(k) ?? undefined, one = (verb: ShellVerb): Found[] => [{ verb, pr: typeof ref === "object" && "branch" in ref ? "unknown" : ref, repo, names: NO_NAMES }];
  if (!at[2]) return one(/^(draft|wip):/i.test(get("title") ?? "") ? "open-draft" : "open");
  if (/^discussions\/[^/]+\/notes/.test(tail)) return one("reply");
  if (/^discussions\/[^/]+/.test(tail)) return one(get("resolved") === "false" ? "unresolve" : "resolve");
  if (/^(discussions|draft_notes)/.test(tail)) return one("review");
  if (/^notes/.test(tail)) return one("comment");
  if (/^merge$/.test(tail)) return one("merge");
  if (/^approve$/.test(tail)) return one("approve");
  if (/^unapprove$/.test(tail)) return one("unapprove");
  if (tail) return tail === "rebase" ? one("update") : [];
  const state = get("state_event");
  return state === "close" ? one("close") : state === "reopen" ? one("reopen") : get("reviewer_ids") !== undefined || body.list("reviewer_ids").length ? one("ask-review") : get("target_branch") !== undefined ? one("retarget") : get("add_labels") !== undefined || get("labels") !== undefined ? one("label") : one("update");
}

// ---- which branch a command leaves the folder on
const GIT_TAKES = set("-c", "-C", "--create", "--force-create", "-b", "-B", "--orphan", "--onto", "-s", "--strategy", "-X", "--strategy-option", "-x", "--exec", "--conflict");
/** What a git command leaves as the current branch: null, the one it was; "unknown", another one the text doesn't say. */
function gitMoves(words: readonly string[]): ShellPr | null {
  const [verb, ...args] = words, f = flagsOf(args, GIT_TAKES), is = (name: string | undefined): ShellPr => !name || name === "-" || name.startsWith("@") || unread(name) ? "unknown" : { branch: name };
  const made = f.all("-c", "-C", "--create", "--force-create", "-b", "-B", "--orphan").at(-1);
  switch (verb) {
    case "switch": return f.has("-d", "--detach") ? "unknown" : is(made ?? (args.includes("-") ? "-" : f.rest[0]));
    case "checkout":
      if (made !== undefined) return is(made);
      if (f.has("-d", "--detach", "-t", "--track") || args.includes("-")) return "unknown";
      // With files behind it, it brings those back and stays.
      return args.includes("--") || f.has("-p", "--patch", "--ours", "--theirs", "--pathspec-from-file") || f.rest.length !== 1 || f.rest[0] === "." ? null : is(f.rest[0]);
    // It ends on the branch it began on; one that stops in the middle is on none, and gh finds no pull request there.
    case "rebase": return f.rest.length > 1 ? is(f.rest[1]) : null;
    case "worktree": return /^(?:list|prune|lock|unlock)$/.test(args[0] ?? "") ? null : "unknown";
    case "branch": return f.has("-m", "-M", "--move") ? "unknown" : null;
    case "stash": return args[0] === "branch" ? is(args[1]) : null;
    case "symbolic-ref": return f.rest.length > 1 ? "unknown" : null;
    case "bisect": return "unknown";
    default: return null;
  }
}
const GT_MOVES = set("up", "u", "down", "d", "top", "t", "bottom", "b", "create", "c", "get", "sync", "pop", "delete", "dl", "fold", "split", "sp", "rename", "rn", "undo", "continue", "cont", "abort", "unlink");
function moves(call: Call): { to: ShellPr; /** `git -C` */ dir?: string } | null {
  const { program, args } = call;
  if (program === "git") {
    let i = 0, dir: string | undefined;
    for (; i < args.length && args[i]!.startsWith("-"); i++) if (args[i] === "-C") dir = args[++i]; else if (args[i] === "-c") i++;
    const to = gitMoves(args.slice(i));
    return to && { to: args.slice(0, i).some(a => /^--(?:git-dir|work-tree)/.test(a)) ? "unknown" : to, ...(dir === undefined ? {} : { dir }) };
  }
  if (program === "gt") {
    const words = gtWords(args), [verb = "", name] = words;
    if (words.includes("--help")) return null;
    if (verb === "checkout" || verb === "co") { const to = name === undefined || name.startsWith("-") ? "unknown" as const : gitMoves(["switch", name]); return to && { to }; }
    const to = GT_MOVES.has(verb) ? "unknown" as const : gitMoves(words);
    return to && { to };
  }
  if (program !== "gh" && program !== "glab") return null;
  const { words, repo } = ghWords(args), [group, verb] = words, f = flagsOf(words.slice(group === "co" ? 1 : 2), set("-R", "--repo", "-b", "--branch", "--worktree"));
  if (group === "co" || ((group === "pr" || group === "mr") && (verb === "checkout" || verb === "co"))) {
    const ref = prOf(f.rest[0], call.more);
    return { to: !f.rest.length || repo || ref.repo || f.has("-R", "--repo", "--detach", "--worktree") ? "unknown" : ref.pr };
  }
  // It leaves the branch it deletes.
  return group === "pr" && verb === "merge" && f.has("-d", "--delete-branch") ? { to: "unknown" } : null;
}

// ---- where a command stands
/** `cd`: a folder from another one. null is where the command starts. */
function into(dir: string | null, to: string): string | null {
  if (to === TOP) return dir;
  if (to === "-" || unread(to) || to.includes(TOP) || to.lastIndexOf(START) > 0) return "unknown";
  if (to.startsWith(START)) return to.slice(1).replace(/^\/+/, "") || null;
  if (to === "." || to.startsWith("/") || to.startsWith("~")) return to === "." ? dir : to;
  return dir === null ? to : dir === "unknown" ? dir : `${dir}/${to}`;
}
/** Two folders that surely aren't in each other, so what happens in one leaves the other's branch alone. */
const apart = (a: string, b: string) => /^[/~]/.test(a) && a[0] === b[0] && !/(^|\/)\.\.(\/|$)/.test(a + "/" + b) && !`${a}/`.startsWith(`${b}/`) && !`${b}/`.startsWith(`${a}/`);
const EVERYWHERE = "*", MOVED_MAX = 20;
class Place {
  dir: string | null = null;
  /** The branch a folder is on after what ran before, by folder; "": where the command starts. */ private moved = new Map<string, ShellPr>();
  /** Goes up with every change of a branch. */ moves = 0;
  /** The current branch in a folder, as the text says it; "current": the one the folder is on now. */
  on(dir: string | null): ShellPr {
    const own = this.moved.get(dir ?? "");
    return own ?? ([...this.moved.keys()].some(d => !apart(d, dir ?? "")) ? "unknown" : "current");
  }
  move(dir: string | null, to: ShellPr) {
    this.moves++;
    if (dir === "unknown" || this.moved.size > MOVED_MAX) return this.lose();
    for (const d of this.moved.keys()) if (d !== EVERYWHERE && !apart(d, dir ?? "")) this.moved.set(d, "unknown");
    this.moved.set(dir ?? "", to);
  }
  /** What changed since then may have happened or not. */
  since(before: ReadonlyMap<string, ShellPr>) { for (const [d, to] of this.moved) if (JSON.stringify(to) !== JSON.stringify(before.get(d))) { this.moves++; this.moved.set(d, "unknown"); } }
  folders(): ReadonlyMap<string, ShellPr> { return new Map(this.moved); }
  /** Any folder may be on another branch now. */
  lose() { this.moves++; this.moved.clear(); this.moved.set(EVERYWHERE, "unknown"); }
  /** The start folder and the way from it, as a variable keeps it. */
  written(): string { const d = this.dir; return d === null ? START : d === "unknown" ? OPEN + CLOSE : /^[/~]/.test(d) ? d : `${START}/${d}`; }
  now(): string { return `${WHEN}${this.dir}|${this.moves}`; }
}

// ---- what a variable can be, where only some commands run
type Value = readonly string[] | null | undefined;
/** Commands that run together, or not at all, or again and again. */
type Frame = { kind: "sub" | "group" | "loop" | "if" | "case" | "and" | "or"; dir: string | null; moves: number; moved: ReadonlyMap<string, ShellPr>; /** What each variable set in here was before. */ before: Map<string, Value>; /** What the finished branches of an `if` or a `case` left. */ outs: Map<string, Value[]>; dirs: (string | null)[] };
class Scope {
  private frames: Frame[] = [];
  /** How many of each kind are open, so an end without its beginning needs no search. */ private count = new Map<Frame["kind"], number>();
  private counted(kind: Frame["kind"], by: number) { this.count.set(kind, (this.count.get(kind) ?? 0) + by); }
  constructor(readonly vars: Vars, readonly place: Place) {}
  set(name: string, value: Value) {
    const top = this.frames.at(-1);
    if (top && !top.before.has(name)) top.before.set(name, this.vars.get(name));
    this.put(name, value);
  }
  private put(name: string, value: Value) { if (value === undefined) this.vars.delete(name); else this.vars.set(name, value); }
  open(kind: Frame["kind"]) { this.counted(kind, 1); this.frames.push({ kind, dir: this.place.dir, moves: this.place.moves, moved: this.place.folders(), before: new Map(), outs: new Map(), dirs: [] }); }
  /** The next branch starts where the first one did. */
  next(kind: "if" | "case") {
    this.line();
    const top = this.frames.at(-1);
    if (top?.kind !== kind) return;
    for (const [name, was] of top.before) { const outs = top.outs.get(name); if (outs) outs.push(this.vars.get(name)); else top.outs.set(name, [this.vars.get(name)]); this.put(name, was); }
    top.dirs.push(this.place.dir); this.place.dir = top.dir;
    if (this.place.moves !== top.moves) this.place.since(top.moved);
  }
  private pop() {
    const top = this.frames.pop()!, up = this.frames.at(-1);
    this.counted(top.kind, -1);
    for (const [name, was] of top.before) {
      if (top.kind === "sub") { this.put(name, was); continue; }
      if (up && !up.before.has(name)) up.before.set(name, was);
      if (top.kind === "group") continue;
      // It may be any of these now: known only when they are the same.
      const now = [was, ...(top.outs.get(name) ?? []), this.vars.get(name)].filter(v => v !== undefined);
      this.put(name, now.length ? now.every(v => v && JSON.stringify(v) === JSON.stringify(now[0])) ? now[0] : null : undefined);
    }
    if (top.kind === "sub") { this.place.dir = top.dir; return; }
    if (top.kind === "group") return;
    // `cd app && x` on a line of its own: the next line is taken to be in app.
    if (top.kind !== "and" && [...top.dirs, this.place.dir].some(d => d !== top.dir)) this.place.dir = "unknown";
    if (this.place.moves !== top.moves) this.place.since(top.moved);
  }
  /** The end of a line: what && and || began ends here. */
  line() { while (this.frames.at(-1)?.kind === "and" || this.frames.at(-1)?.kind === "or") this.pop(); }
  close(kind: Frame["kind"]) { if (!this.count.get(kind)) return; while (this.frames.at(-1)!.kind !== kind) this.pop(); this.pop(); }
  /** Loops in loops, deeper than anybody writes. */
  get deep() { return this.frames.length > 40; }
  op(op: Op) {
    if (op === "(") this.open("sub"); else if (op === ")") this.close("sub"); else if (op === ";") this.line(); else if (op === ";;") this.next("case");
    else if (op === "&&") { if (this.frames.at(-1)?.kind === "or") this.pop(); if (this.frames.at(-1)?.kind !== "and") this.open("and"); }
    else { if (this.frames.at(-1)?.kind === "and" || this.frames.at(-1)?.kind === "or") this.pop(); this.open("or"); }
  }
}
const LOOPS = new Set(["for", "while", "until", "select"]), DECLARES = new Set(["export", "local", "declare", "readonly", "typeset"]), READS = new Set(["read", "mapfile", "readarray", "getopts", "unset", "let"]);
const LEADS = new Set(["do", "then", "else", "elif", "if", "!", "{", "}", "time", "fi", "done", "esac", "while", "until"]);
/** The variables a command sets to something the text doesn't say. */
function setsUnknown(call: Call | null): string[] {
  if (call?.program === "printf") { const v = call.args.indexOf("-v"); return v < 0 ? [] : [call.args[v + 1] ?? ""]; }
  if (!call || !READS.has(call.program)) return [];
  if (call.program === "let") return call.args.flatMap(a => [...a.matchAll(/([A-Za-z_]\w*)\s*(?:[-+*/%|&^]?=(?!=)|<<=|>>=|\+\+|--)|(?:\+\+|--)\s*([A-Za-z_]\w*)/g)].map(m => m[1] ?? m[2]!));
  const names = call.args.filter(a => /^[A-Za-z_]\w*$/.test(a));
  return names.length ? names : ["REPLY"];
}
/** What the body of the loop at `from` sets, and whether it changes a branch: true from its second round on. */
function loopSets(items: readonly Item[], from: number): { names: Set<string>; moves: boolean } {
  const names = new Set<string>();
  let deep = 1, moved = false;
  for (let i = from + 1; i < items.length && deep; i++) {
    const item = items[i]!;
    if (typeof item === "string") continue;
    let k = 0;
    for (; k < item.length && LEADS.has(item[k]!); k++) if (item[k] === "done") deep--; else if (item[k] === "while" || item[k] === "until") deep++;
    const words = item.slice(k);
    if (words[0] === "for" || words[0] === "select") { deep++; names.add(words[1] ?? ""); continue; }
    for (const w of words) { const set = ASSIGN.exec(w); if (set) names.add(set[1]!); else if (!DECLARES.has(w)) break; }
    const call = callOf(words);
    for (const n of setsUnknown(call)) names.add(n);
    moved ||= !!call && !!moves(call);
  }
  return { names, moves: moved };
}
/** What a shell runs of its arguments: the text behind -c, or the heredoc it reads when it has no script. */
function shellTexts(call: Call, docs: readonly string[]): string[] {
  const heredocs = () => call.args.flatMap(a => docOf(a, docs));
  if (call.program === "eval") return [call.args.join(" ")];
  if (!LOCAL_SHELLS.has(call.program)) return [...call.args.filter(a => /\s/.test(a) && !a.startsWith(DOC)), ...heredocs()];
  let text = false, stdin = false;
  for (let i = 0; i < call.args.length; i++) {
    const a = call.args[i]!;
    if (a.startsWith(DOC)) continue;
    if (/^[-+]/.test(a) && a !== "-") {
      if (/^(?:--rcfile|--init-file)$/.test(a) || /^[-+]\w*[oO]$/.test(a)) i++;
      if (/^-\w*c/.test(a)) text = true; else if (/^-\w*s/.test(a)) stdin = true;
      continue;
    }
    return text ? [a] : stdin ? heredocs() : [];
  }
  return heredocs();
}

/** Every step the command would take, in order. Never throws: what can't be read has none. */
export function shellSteps(command: string): ShellStep[] {
  if (command.length > MAX_RAW || !SHELL_WORDS.test(command)) return [];
  try { return walk(command.replace(MARKS, ""), new Scope(new Map([["HOME", ["~"]], ["PWD", [START]]]), new Place()), 0).slice(0, MAX_STEPS); } catch { return []; }
}
function walk(text: string, scope: Scope, depth: number): ShellStep[] {
  const { items, docs } = read(text), { vars, place } = scope, out: ShellStep[] = [], seen = new Set<string>(), outside = [...vars.values()];
  // The query of a call to GitHub's API can stand anywhere in the text: read once.
  let all: Found[] | null = null;
  const whole = () => all ??= graphql([...items.filter(x => typeof x !== "string").flat(), ...docs, ...outside.flatMap(v => v ?? [])].join("\n"));
  const go = (to: string | null) => { place.dir = to; scope.set("PWD", [place.written()]); };
  /** What `$(gh pr view ...)` was asked for holds only while the folder and its branch are the same. */
  const fresh = (w: string) => w.replace(/\u0004([^\u0007]*)(\u0007[^|]*\|\d+)/g, (_, arg: string, when: string) => when === place.now() ? SAME + arg : OPEN + CLOSE);
  const keep = (v: string) => { const at = v.replaceAll(TOP, place.written()); return at.startsWith(SAME) && !at.includes(WHEN) ? at + place.now() : at; };
  for (const [at, item] of items.entries()) {
    if (out.length >= MAX_STEPS) break;
    if (typeof item === "string") { scope.op(item); continue; }
    let words: Command = item;
    for (let k = 0; ; k++) {
      const lead = item[k]!;
      words = item.slice(k);
      if (!words.length || LOOPS.has(lead) || lead === "case" || !LEADS.has(lead)) {
        if (lead === "case") scope.open("case");
        if (LOOPS.has(lead)) {
          const sets = scope.deep ? { names: new Set(vars.keys()), moves: true } : loopSets(items, at);
          for (const n of sets.names) if (vars.has(n)) scope.set(n, null);
          if (sets.moves) place.lose();
          scope.open("loop");
          if (lead === "while" || lead === "until") continue;
          const values = words[2] === "in" ? words.slice(3).flatMap(v => fillIn(v, vars)) : null;
          scope.set(words[1] ?? "", !values || values.some(unread) ? null : values.flatMap(v => v.split(/\s+/).filter(Boolean)).slice(0, MAX_VALUES + 1));
        }
        break;
      }
      if (lead === "if") scope.open("if"); else if (lead === "else" || lead === "elif") scope.next("if"); else if (lead === "fi") scope.close("if"); else if (lead === "done") scope.close("loop"); else if (lead === "esac") scope.close("case");
      else if (lead === "{") scope.open("group"); else if (lead === "}") scope.close("group");
    }
    if (!words.length || words[0] === "case" || words[0] === "for" || words[0] === "select") continue;
    const declares = DECLARES.has(words[0]!), plain = declares ? words.slice(1) : words;
    if (declares || plain.every(w => ASSIGN.test(w))) {
      for (const w of plain) {
        const [, name, value] = ASSIGN.exec(w) ?? [];
        if (!name) continue;
        const values = w[name.length] === "+" ? [OPEN + CLOSE] : fillIn(value!, vars).map(keep);
        scope.set(name, values.some(unread) ? null : values);
      }
      continue;
    }
    const call = callOf(words.map(w => fresh(single(w, vars))));
    if (!call) continue;
    for (const n of setsUnknown(call)) scope.set(n, null);
    if (call.program === "cd" || call.program === "pushd") { const to = call.args.find(a => a === "-" || !/^-/.test(a)) ?? (call.program === "cd" ? "~" : "-"); go(into(place.dir, call.program === "pushd" && /^\+\d+$/.test(to) ? "-" : to)); continue; }
    if (call.program === "popd") { go("unknown"); continue; }
    if (SHELLS.has(call.program) || call.program === "eval") {
      if (depth >= MAX_DEPTH) continue;
      for (const t of shellTexts(call, docs)) {
        // A shell of its own keeps its folder and its variables to itself; a branch it changes stays changed.
        if (call.program !== "eval") scope.open("sub");
        out.push(...walk(t, scope, depth + 1));
        if (call.program !== "eval") scope.close("sub");
      }
      continue;
    }
    // A program in a variable that isn't known ("$GH pr merge 12") is gh when what follows is.
    const program = unread(call.program) && /^(?:pr|api)$/.test(call.args[0] ?? "") ? "gh" : call.program;
    if (PROGRAMS.has(program)) {
      const cwd = program === "gt" ? flagsOf(call.args, GT_TAKES).all("--cwd").at(-1) : undefined, dir = cwd === undefined ? place.dir : into(place.dir, cwd), on = place.on(dir);
      // Each value a loop or a variable gives is a command of its own.
      for (const given of forms(call.args, vars)) {
        const args = given.map(fresh), one: Call = { ...call, args };
        const steps = program === "gh" ? gh(one, docs, whole) : program === "gt" ? gt(one) : program === "glab" ? glab(one) : program === "hub" ? hub(one, docs, whole) : curl(args, docs);
        for (const s of steps) {
          const step: ShellStep = { ...s, ...(s.pr === "current" ? { pr: on } : {}), by: program, dir }, key = JSON.stringify(step);
          if (!seen.has(key)) { seen.add(key); out.push(step); }
        }
      }
    }
    const to = moves({ ...call, program });
    if (to) place.move(to.dir === undefined ? place.dir : into(place.dir, to.dir), to.to);
  }
  return out;
}
/** The words with every known variable filled in, one list per combination; too many: the variable stays unknown. */
function forms(args: readonly string[], vars: Vars): string[][] {
  if (!args.some(unread)) return [[...args]];
  let out: string[][] = [args.map(a => single(a, vars))];
  for (const name of new Set(out[0]!.flatMap(a => [...a.matchAll(HOLE)].map(m => m[1]!)))) {
    const values = name ? vars.get(name) : null;
    if (!values?.length || values.length < 2 || out.length * values.length > MAX_VALUES || values.some(v => v.length > MAX_VALUE)) continue;
    out = out.flatMap(list => values.map(v => list.map(a => a.replaceAll(OPEN + name + CLOSE, v))));
  }
  return out;
}
