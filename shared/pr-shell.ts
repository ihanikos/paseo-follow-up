import { prOfUrl } from "./forge";

/**
 * a-pr-step-needs-permission, for the shell: which steps on a pull request a command would take, read from its text before
 * it runs. Pure, no I/O: server/pr-shell-guard.ts finds the pull requests and asks the one gate. It reads gh, gt, glab,
 * hub and calls of GitHub's API, through quotes, loops, variables, `$(...)`, `bash -c`, wrappers and heredocs for a shell. It doesn't
 * see what a script, an interpreter or a file does. A part that can't be read is a step of its own, "unread", where it may
 * hold one: such a command stops and says how to write it. Any other command runs.
 */
export type ShellVerb =
  | "open" | "open-draft" | "submit" | "ready" | "draft" | "ask-review" | "unask-review" | "label" | "unlabel" | "assign" | "unassign"
  | "retarget" | "merge" | "merge-when-ready" | "stop-merge" | "close" | "reopen" | "comment" | "reply" | "resolve" | "unresolve"
  | "review" | "approve" | "request-changes" | "unapprove" | "update" | "unread";
export type Because = "size" | "depth" | "count" | "words" | "file";
/** Which pull request: its number, its branch, the current branch's, or one the text doesn't say (a variable, an id). */
export type ShellPr = { number: number } | { branch: string } | "current" | "unknown";
/** Where: owner/repo, the folder's own repository, or one the text doesn't say. */
export type ShellRepo = { is: string } | "folder" | "unknown";
export type ShellStep = {
  verb: ShellVerb; pr: ShellPr; repo: ShellRepo; /** The program: gh, gt, glab, hub or curl. */ by: string;
  /** Where a `cd` in the command left it, null: where the command starts. "unknown": a variable. */ dir: string | null;
  /** Whom, which labels, which branch; empty when not said. */ names: readonly string[];
  /** Only with "unread": too long, brackets too deep, too many steps, a word that decides stands in a variable, or what an API call changes stands in a file. */ because?: Because;
  /** Some of the names stand in a variable, so `names` isn't all of them. */ namesUnread?: true;
  /** A comment named by its own id, which says nothing of where it is. */ commentId?: true;
  /** The number may be an issue's: GitHub keeps both in one row of numbers. */ maybeIssue?: true;
  /** An approval or a review that posts words too, which the command holds or reads from a file. */ text?: true;
  /** Graphite takes the stack along: every branch from trunk up to this one ("down"), or the ones on it too ("all"). */ stack?: "down" | "all";
  /** With `gt submit --update-only`: a branch without a pull request gets none. */ updateOnly?: true;
  /** `gt submit`: what it does depends on whether each branch has a pull request. */
  submit?: { publish: boolean; stack: boolean; updateOnly: boolean };
};

/** The words without which no command is looked at. The hook's `sh` filter has the same ones. */
export const SHELL_WORDS = /\b(?:gh|gt|glab|hub)\b|[aA][pP][iI]\.[gG][iI][tT][hH][uU][bB]\.[cC][oO][mM]/;
/** What a step begins with: asked only when the reading itself broke. */
const STEP_LIKE = /\b(?:gh|hub|glab)\s+(?:-\S+\s+)*(?:pr|mr|api|issue|pull-request)\b|\bgt\s+(?:-\S+\s+)*(?:s|ss|submit|merge|stack|upstack|downstack)\b|api\.github\.com/i;
/**
 * GitHub takes 65,536 characters of text, so a command an agent writes stays under this once its heredocs are out; a
 * longer one is data. The second is for the whole text, and the third for one variable's value.
 */
const MAX_TEXT = 70_000, MAX_RAW = 400_000, MAX_VALUE = 10_000, MAX_DEPTH = 4, MAX_VALUES = 60, MAX_STEPS = 200;

// Inside a word: a variable or a `$(...)` that is still to be filled in, a heredoc's text, "the pull request of the branch
// here" (and when that was asked), the folder the command starts in, and the top of the repository here.
const OPEN = "\u0001", CLOSE = "\u0002", DOC = "\u0003", SAME = "\u0004", START = "\u0005", WHEN = "\u0007";
/** In a step's `dir`: the top of the repository of the folder before it, as a folder of its own. */
export const TOP = "\u0006";
/** Behind a word that is one variable without quotes: the shell makes several words of its value. */
const SPLIT = "\u0008";
/** The text can't hold our own marks. */
const MARKS = /[\u0001-\u0008]/g;
const HOLE = /\u0001([^\u0002]*)\u0002/g;
const unread = (w: string) => w.includes(OPEN);
/** `$(gh pr view --json number -q .number)`: the number of the current branch's pull request, or of the one it names. In a repository that is named it is any number. */
const ITS_NUMBER = /^\s*(?:(?!GH_(?:REPO|HOST)=)\w+=\S*\s+)*gh\s+pr\s+view(?:\s+([\w./#-]*[\w/]))?\s+--json[ =]number\s+(?:-q|--jq)[ =]['"]?\.number['"]?(?:\s+2>\s*\S+)?\s*$/;
const ITS_TOP = /^\s*git\s+rev-parse\s+--show-toplevel(?:\s+2>\s*\S+)?\s*$/;
const inPlace = (body: string): string => { if (ITS_TOP.test(body)) return TOP; const m = ITS_NUMBER.exec(body); return m && !m[1]?.startsWith("-") ? SAME + (m[1] ?? "") : OPEN + CLOSE; };

type Command = readonly string[];
/** Between the commands: brackets (a shell of its own), what decides whether the next one runs, and a pipe. */
type Op = "(" | ")" | ";" | ";;" | "&&" | "||" | "|";
type Item = Command | Op;
/** The heredocs' texts. `asIs`: those with quotes around their word, where the shell fills nothing in. */
type Docs = string[] & { asIs?: Set<number> };
type Read = { items: Item[]; docs: Docs };
/** What of a command wasn't read although it may hold a step, and how many characters were looked at: a text that needs too many looks isn't read on. */
type Lost = { why: Set<Because>; looked: number };
const LOOKED_MAX = 60 * MAX_RAW;

type Kind = "(" | "sum" | '"' | "`" | "{" | '{"';
/**
 * Goes through a shell text once and keeps where it is: quotes, `$(...)`, backticks, `${...}`, sums and comments. It ends
 * with the text, or with the bracket or backtick that `first` opened right before `from`; back comes the place behind it.
 */
function scan(text: string, from: number, first: "(" | "sum" | "`" | null, lost: Lost, see: { /** A bracket: right behind its opening, right behind its end; -1: it has none. */ end?(at: number, to: number): void; /** `<<` that begins a heredoc. */ doc?(at: number, kind: Kind | undefined): number; /** The end of a line of commands. */ line?(at: number): number; /** What `first` opened has no end. */ torn?(): void }): number {
  const n = text.length, open: { kind: Kind; at: number; cases: number }[] = first ? [{ kind: first, at: from, cases: 0 }] : [];
  let ticks = first === "`" ? 1 : 0, i = from, glued = -1, before = "";
  const over = (to: number) => { lost.looked += to - from; if (lost.looked > LOOKED_MAX) throw new Error("this text takes too long to read"); return to; };
  while (i < n) {
    const c = text[i]!, top = open.at(-1), kind = top?.kind, quoted = kind === '"' || kind === '{"', runs = kind === undefined || kind === "(" || kind === "`";
    const starts = i !== glued && (i === from || /[\s;&|()`]/.test(text[i - 1]!)), was = before;
    if (c !== " " && c !== "\t") before = c;
    if (c === "\\") { i += 2; glued = i; continue; }
    if (c === "`") {
      i++;
      if (!ticks) { open.push({ kind: "`", at: i, cases: 0 }); ticks++; continue; }
      for (let o = open.pop()!; o.kind !== "`"; o = open.pop()!) if (o.kind === "(" || o.kind === "sum") see.end?.(o.at, -1);
      ticks--;
      if (!open.length && first) return over(i);
      continue;
    }
    if (c === '"') { if (kind === '"') open.pop(); else open.push({ kind: '"', at: i, cases: 0 }); i++; continue; }
    if (c === "$") {
      const next = text[i + 1];
      if (next === "'" && !quoted) { i += 2; while (i < n && text[i] !== "'") i += text[i] === "\\" ? 2 : 1; i++; continue; }
      if (next === "(") { open.push({ kind: text[i + 2] === "(" ? "sum" : "(", at: i + 2, cases: 0 }); i += 2; before = "("; continue; }
      if (next === "{") { open.push({ kind: quoted ? '{"' : "{", at: i + 2, cases: 0 }); i += 2; continue; }
      i++; continue;
    }
    if (quoted) { if (c === "}" && kind === '{"') open.pop(); i++; continue; }
    if (c === "'") { const end = text.indexOf("'", i + 1); i = end < 0 ? n : end + 1; continue; }
    if (kind === "{") { if (c === "}") open.pop(); i++; continue; }
    if (c === "(") { open.push({ kind: kind === "sum" || (starts && text[i + 1] === "(") ? "sum" : "(", at: i + 1, cases: 0 }); i++; continue; }
    if (c === ")") {
      i++;
      // The one behind a pattern of `case` closes nothing.
      if (!top || kind === "`" || top.cases) continue;
      open.pop(); see.end?.(top.at, i);
      if (!open.length && first) return over(i);
      continue;
    }
    if (!runs) { i++; continue; }
    if (c === "#" && starts) { const end = text.indexOf("\n", i); i = end < 0 ? n : end; continue; }
    if (c === "\n") { i = see.line?.(i) ?? i + 1; continue; }
    if (c === "<" && text[i + 1] === "<") { i = text[i + 2] === "<" ? i + 3 : see.doc?.(i, kind) ?? i + 2; continue; }
    if (top && starts && c === "c" && /^case\s/.test(text.slice(i, i + 5)) && (!was || /[;&|({\n]/.test(was) || /[\s;&|(](?:do|then|else)\s+$/.test(text.slice(Math.max(0, i - 12), i)))) top.cases++;
    else if (top?.cases && starts && c === "e" && /^esac(?!\w)/.test(text.slice(i, i + 5))) top.cases--;
    i++;
  }
  for (const o of open) if (o.kind === "(" || o.kind === "sum") see.end?.(o.at, -1);
  if (first) see.torn?.();
  return over(n);
}

/** The lines of a text by the word that can end a heredoc, so each one finds its end without reading the text again. */
class Lines {
  private starts = [0];
  private by = new Map<string, number[]>();
  constructor(text: string) {
    const add = (key: string, n: number) => { const list = this.by.get(key); if (list) list.push(n); else this.by.set(key, [n]); };
    for (const [n, l] of text.split("\n").entries()) {
      this.starts.push(this.starts[n]! + l.length + 1);
      const bare = l.replace(/^\t+/, "");
      add(`=${l}`, n); add(`-=${bare}`, n);
      const m = /^([^\s)"'`;|&]+)([\s)"'`;|&])/.exec(bare);
      if (!m) continue;
      const kind = /^\s*\)/.test(bare.slice(m[1]!.length, m[1]!.length + 20)) ? ")" : m[2] === "`" ? "`" : null;
      for (const dash of bare === l ? ["", "-"] : ["-"]) { add(`${dash}~${m[1]}`, n); if (kind) add(`${dash}${kind}${m[1]}`, n); }
    }
  }
  /** Where in a sorted list the first number from `n` on stands. */
  private place(list: readonly number[], n: number): number { let a = 0, b = list.length; while (a < b) { const mid = (a + b) >> 1; if (list[mid]! >= n) b = mid; else a = mid + 1; } return a; }
  private first(list: readonly number[] | undefined, n: number): number { return list?.[this.place(list, n)] ?? Infinity; }
  /** Where a body that begins at `from` ends: the start of its last line. Inside `$(...)` and backticks their end may stand right behind the word. */
  end(from: number, word: string, dash: boolean, kind: Kind | undefined): number | null {
    const d = dash ? "-" : "", n = this.place(this.starts, from), at = Math.min(this.first(this.by.get(`${d}=${word}`), n), kind === "(" ? this.first(this.by.get(`${d})${word}`), n) : kind === "`" ? this.first(this.by.get(`${d}\`${word}`), n) : Infinity);
    const found = at < Infinity ? at : this.first(this.by.get(`${d}~${word}`), n);
    return found < Infinity ? this.starts[found]! : null;
  }
}
const HEREDOC = /<<(-?)[ \t]*((?:\\[\s\S]|'[^']*'|"(?:\\[\s\S]|[^"\\])*"|[^\s;&|()<>\\'"`])+)/y;
/** Heredocs out of the text, each as one word that points at its body; what the shell runs in a body stands behind it. */
function withoutHeredocs(text: string, docs: string[], lost: Lost): string {
  return text.includes("<<") ? lift(text, 0, null, { lines: null }, docs, lost, 0)[0] : text;
}
function lift(text: string, from: number, first: "(" | "sum" | "`" | null, index: { lines: Lines | null }, docs: Docs, lost: Lost, depth: number): [text: string, end: number, torn: boolean] {
  const out: string[] = [];
  let torn = false;
  let done = from, waiting: { at: number; doc: number; word: string; dash: boolean; quoted: boolean; kind: Kind | undefined }[] = [];
  const end = scan(text, from, first, lost, {
    doc: (at, kind) => {
      HEREDOC.lastIndex = at;
      const m = HEREDOC.exec(text);
      if (!m) return at + 2;
      // `3<<A`: the number belongs to it.
      let begin = at;
      while (begin > done && /\d/.test(text[begin - 1]!)) begin--;
      if (begin > from && !/[\s;&|(]/.test(text[begin - 1]!)) begin = at;
      out.push(text.slice(done, begin));
      waiting.push({ at: out.length, doc: docs.length, dash: !!m[1], quoted: /[\\'"]/.test(m[2]!), kind, word: m[2]!.replace(/\\([\s\S])|'([^']*)'|"((?:\\[\s\S]|[^"\\])*)"/g, (_, a?: string, b?: string, c?: string) => a ?? b ?? c?.replace(/\\([$`"\\])/g, "$1") ?? "") });
      done = at + m[0].length; docs.push(""); out.push(text.slice(begin, done));
      return done;
    },
    line: at => {
      if (!waiting.length) return at + 1;
      out.push(text.slice(done, at + 1)); done = at + 1;
      const lines = index.lines ??= new Lines(text);
      for (const w of waiting) {
        const to = text[done - 1] === "\n" ? lines.end(done, w.word, w.dash, w.kind) : null;
        // Without an end it stays part of the commands.
        if (to === null) continue;
        const body = docs[w.doc] = text.slice(done, Math.max(done, to - 1));
        if (w.quoted) (docs.asIs ??= new Set()).add(w.doc);
        out[w.at] = ` ${DOC}${w.doc}${DOC} ${w.quoted ? "" : runIn(body, docs, lost, depth)}`;
        // What follows the closing word on its line ( `)"` of a `$(cat <<EOF`) still belongs to the command.
        done = to;
        if (w.dash) while (text[done] === "\t") done++;
        done += w.word.length;
        if (w !== waiting.at(-1) && text[done] === "\n") { out.push("\n"); done++; }
      }
      waiting = [];
      return done;
    },
    torn: () => { torn = true; },
  });
  out.push(text.slice(done, end));
  return [out.join(""), end, torn];
}
/** The `$(...)` and backticks of a body without quotes around its word, as the file of a redirect: no argument, and read as commands. */
function runIn(body: string, docs: string[], lost: Lost, depth: number): string {
  if (!/[$`]/.test(body)) return "";
  const out: string[] = [], next = /[\\$`]/g, index = { lines: null };
  for (let m = next.exec(body); m; m = next.exec(body)) {
    const at = m.index, tick = m[0] === "`";
    if (m[0] === "\\") { next.lastIndex = at + 2; continue; }
    if (!tick && body[at + 1] !== "(") continue;
    if (depth >= MAX_DEPTH) { if (SHELL_WORDS.test(body.slice(at))) lost.why.add("depth"); break; }
    const from = at + (tick ? 1 : 2), [inner, end, torn] = lift(body, from, tick ? "`" : body[from] === "(" ? "sum" : "(", index, docs, lost, depth + 1);
    if (torn) { if (SHELL_WORDS.test(body.slice(at))) lost.why.add("depth"); break; }
    out.push(body.slice(at, from), inner); next.lastIndex = end;
  }
  return out.length ? `>"${out.join("")}" ` : "";
}

/** The letter with this number, unless it is one of our own marks. */
const letter = (n: number): string => n > 0x10ffff ? "" : String.fromCodePoint(n).replace(MARKS, "");
/** The simple commands of a shell text in order; the ones inside `$(...)` come right before the command they are part of, in brackets. */
function split(text: string, docs: string[], depth: number, lost: Lost): Item[] {
  const out: Item[] = [], n = text.length;
  /** The brackets that are open, and `case`, whose patterns end with one that closes nothing. */ const open: ("(" | "case")[] = [];
  let words: string[] = [], w: string | null = null, inner: Item[] = [], drop = false, i = 0, /** The variable without quotes that the word began with. */ bare = "";
  const word = () => { if (w !== null) { if (drop) drop = false; else words.push(bare && w === bare ? w + SPLIT : w); w = null; } bare = ""; };
  const command = () => {
    word(); drop = false;
    for (const x of inner) out.push(x);
    inner = [];
    if (!words.length) return;
    const first = words.find(x => !KEYWORDS.has(x));
    if (first === "case") open.push("case"); else if (first === "esac" && open.at(-1) === "case") open.pop();
    out.push(words); words = [];
  };
  const nested = (body: string) => { if (depth < MAX_DEPTH) { inner.push("("); for (const x of split(body, docs, depth + 1, lost)) inner.push(x); inner.push(")"); } else if (SHELL_WORDS.test(body)) lost.why.add("depth"); };
  /** Where the bracket that opens before `from` ends, for each one a scan passed: brackets in brackets are read once, not once per level. */
  const ends = new Map<number, number>();
  /** From right after an opening bracket to right after its closing one. */
  const bracket = (from: number): [string, number] => {
    if (!ends.has(from)) scan(text, from, text[from] === "(" ? "sum" : "(", lost, { end: (at, to) => ends.set(at, to) });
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
  const fill = (quoted: boolean): string => {
    if (text[i] === "`") { let j = i + 1; while (j < n && text[j] !== "`") j += text[j] === "\\" ? 2 : 1; const body = text.slice(i + 1, j).replace(/\\([$`\\])/g, "$1"); nested(body); i = j + 1; return inPlace(body); }
    if (text[i + 1] === "(") { const [body, end] = bracket(i + 2); nested(body); i = end; return inPlace(body); }
    const name = /^\$(?:\{(\w+)\}|(\w+))/.exec(text.slice(i, i + 80));
    if (name) { i += name[0].length; return `${OPEN}${name[1] ?? name[2]}${CLOSE}`; }
    if (text[i + 1] === "{") {
      // `${x:-$(...)}`: what runs in it.
      i += 2;
      for (let q = quoted; i < n && text[i] !== "}";) {
        const c = text[i]!;
        if (c === "\\") i += 2; else if (c === "$" || c === "`") fill(q); else if (c === "'" && !q) { const end = text.indexOf("'", i + 1); i = end < 0 ? n : end + 1; } else { if (c === '"') q = !q; i++; }
      }
      i++; return OPEN + CLOSE;
    }
    if (/[@*]/.test(text[i + 1] ?? "")) { i += 2; return `${OPEN}@${CLOSE}`; }
    if (/[#?$!-]/.test(text[i + 1] ?? "")) { i += 2; return OPEN + CLOSE; }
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
        else if (text[i] === "$" || text[i] === "`") w += fill(true);
        else w += text[i++];
      }
      i++; continue;
    }
    if (c === "$" && text[i + 1] === "'") {
      const from = i + 2;
      for (i = from; i < n && text[i] !== "'";) i += text[i] === "\\" ? 2 : 1;
      w = (w ?? "") + text.slice(from, i++).replace(/\\(x[\da-fA-F]{1,2}|u[\da-fA-F]{1,4}|U[\da-fA-F]{1,6}|[0-7]{1,3}|[\s\S])/g, (_, e: string) => e === "n" ? "\n" : e === "t" ? "\t" : /[\\'"?]/.test(e) ? e : /^(?:[xuU].|\d)/.test(e) ? letter(/^\d/.test(e) ? parseInt(e, 8) : parseInt(e.slice(1), 16)) : `\\${e}`); continue;
    }
    if (c === "$" && text[i + 1] === '"') { i++; continue; }
    if (c === "$" || c === "`") { const f = fill(false); if (w === null && /^\u0001\w+\u0002$/.test(f)) bare = f; w = (w ?? "") + f; continue; }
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
      const two = text.slice(i, i + 2), op: Op = two === "&&" || two === "||" ? two : c === "|" ? "|" : c === ";" && /^;[;&]/.test(two) ? ";;" : c === "(" ? "(" : c === ")" ? ")" : ";";
      i += op.length;
      if (op === "(") open.push("(");
      if (op === ")") { if (open.at(-1) !== "(") continue; open.pop(); }
      out.push(op);
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") { word(); i++; continue; }
    w = (w ?? "") + c; i++;
  }
  command();
  return out;
}

function read(text: string, lost: Lost): Read {
  const docs: Docs = [], plain = withoutHeredocs(text, docs, lost);
  if (Math.min(plain.length, text.length) <= MAX_TEXT) return { items: split(plain, docs, 0, lost), docs };
  if (SHELL_WORDS.test(plain)) lost.why.add("size");
  return { items: [], docs };
}

/** What each variable can be: every value it is given in the text. Not there: not known. */
type Vars = Map<string, readonly string[] | null>;
/** The variables with one known value filled in, in one pass; a long value stays a hole, so filling in can't grow without end. */
const single = (word: string, vars: Vars): string => !unread(word) ? word : word.replace(HOLE, (hole, name: string) => { const v = name ? vars.get(name) : null; return v?.length === 1 && v[0]!.length <= MAX_VALUE ? v[0]! : hole; });
/** Every form a word can take with the variables filled in; what isn't known stays a hole. */
const fillIn = (word: string, vars: Vars): string[] => forms([word.replace(SPLIT, "")], vars).map(f => f[0]!);
/** A variable without quotes, once its value is known, is as many words as that has. */
const several = (word: string): string[] => word.endsWith(SPLIT) && !unread(word) ? word.slice(0, -1).split(/\s+/).filter(Boolean) : [word];

const base = (w: string) => w.slice(w.lastIndexOf("/") + 1);
const PROGRAMS = new Set(["gh", "gt", "glab", "hub", "curl"]), SHELLS = new Set(["bash", "sh", "zsh", "dash", "ssh", "su"]), LOCAL_SHELLS = new Set(["bash", "sh", "zsh", "dash"]);
const KEYWORDS = new Set(["do", "then", "else", "elif", "if", "while", "until", "!", "{", "}", "time", "command", "exec", "builtin", "nohup"]);
/** Programs that run the command after their own arguments. */
const WRAPPERS = new Set(["sudo", "env", "timeout", "nice", "ionice", "stdbuf", "xargs", "setsid", "flock", "retry", "parallel", "watch", "script", "chronic", "doas", "npx", "pnpm", "mise", "direnv"]);
const ASSIGN = /^(\w+)\+?=([\s\S]*)$/;

type Call = { program: string; args: string[]; env: Map<string, string>; /** xargs puts more arguments behind these. */ more: boolean; /** `env -C`: the folder it runs in. */ dir?: string };
/** The program a simple command runs, behind keywords, assignments and wrappers. */
function callOf(words: Command): Call | null {
  const env = new Map<string, string>();
  let more = false, dir: string | undefined;
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!, name = base(word);
    if (KEYWORDS.has(word)) continue;
    const set = ASSIGN.exec(word);
    if (set) { env.set(set[1]!, set[2]!); continue; }
    if (WRAPPERS.has(name)) {
      more ||= name === "xargs" || name === "parallel";
      let j = i + 1;
      while (j < words.length && !PROGRAMS.has(base(words[j]!)) && !SHELLS.has(base(words[j]!)) && !WRAPPERS.has(base(words[j]!))) {
        const w = words[j]!, s = ASSIGN.exec(w), to = name === "env" ? /^(?:-C|--chdir=)([\s\S]+)$/.exec(w)?.[1] ?? (w === "-C" || w === "--chdir" ? words[++j] ?? "" : undefined) : undefined;
        if (to !== undefined) dir = to; else if (s) env.set(s[1]!, s[2]!);
        j++;
      }
      i = j - 1; continue;
    }
    if (word.startsWith("-") && i) continue;
    return { program: name, args: words.slice(i + 1), env, more, ...(dir === undefined ? {} : { dir }) };
  }
  return null;
}

/** An option without a value of its own, said to be off. */
const OFF = /^(?:0|f|F|false|False|FALSE)$/;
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
      if (!takes.has(name)) { if (a[k + 1] === "=") { found.push([name, a.slice(k + 2)]); break; } found.push([name, ""]); continue; }
      const attached = a.slice(k + 1).replace(/^=/, "");
      found.push([name, attached || (args[++i] ?? "")]); break;
    }
  }
  return { rest, has: (...names) => found.some(([n, v]) => names.includes(n) && (takes.has(n) || !OFF.test(v))), all: (...names) => found.filter(([n]) => names.includes(n)).map(([, v]) => v) };
}
const listed = (values: readonly string[]) => values.flatMap(v => v.split(",")).map(v => v.trim().replace(/^@(?!me$|copilot$)/, "")).filter(Boolean);
const namesOf = (values: readonly string[]): Pick<ShellStep, "names" | "namesUnread"> => { const all = listed(values); return { names: all.filter(n => !unread(n)), ...(all.some(unread) ? { namesUnread: true as const } : {}) }; };
const set = (...names: string[]) => new Set(names);

const GITHUB = /^(?:www\.|ssh\.)?github\.com$/i;
/** A repository as an option names it. For glab with its host, where one is named; gh on another host than github.com is one nobody here knows. */
export function repoOf(value: string | undefined, by: "gh" | "glab" = "gh"): ShellRepo {
  if (!value) return "folder";
  const m = unread(value) ? null : /^(?:https?:\/\/(?:[^@/]+@)?([^/]+)\/|ssh:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/|[\w.-]+@([^:/]+):)?([\w.-]+(?:\/[\w.-]+)+)$/.exec(value.replace(/\/$/, "").replace(/\.git$/, ""));
  if (!m) return "unknown";
  const path = m[4]!.split("/"), host = m[1] ?? m[2] ?? m[3] ?? (path.length > 2 && path[0]!.includes(".") ? path.shift()! : null);
  if (by === "glab") return { is: [...(host ? [host] : []), ...path].join("/") };
  return (host && !GITHUB.test(host)) || path.length !== 2 ? "unknown" : { is: path.join("/") };
}
const PR_URL = /^https?:\/\/([^/]+)\/(.+?)\/(?:-\/)?(pull|pulls|merge_requests)\/(\d+)/;
function prOf(word: string | undefined, more: boolean): { pr: ShellPr; repo?: ShellRepo } {
  if (word === undefined) return { pr: more ? "unknown" : "current" };
  if (unread(word)) return { pr: "unknown" };
  if (word.startsWith(SAME)) return prOf(word.slice(SAME.length) || undefined, false);
  const known = prOfUrl(word);
  if (known) return { pr: { number: known.number }, repo: { is: known.repo } };
  // A forge on a host nobody told us of.
  const url = PR_URL.exec(word);
  if (url) return { pr: { number: Number(url[4]) }, repo: GITHUB.test(url[1]!) ? { is: url[2]! } : url[3] === "merge_requests" ? { is: `${url[1]}/${url[2]}` } : "unknown" };
  const number = /^[#!]?(\d+)$/.exec(word);
  return { pr: number ? { number: Number(number[1]) } : { branch: word } };
}

type Found = Omit<ShellStep, "by" | "dir">;
const NO_NAMES: readonly string[] = [];
/** What decides whether this is a step, and which one, stands in a variable, or in a file. */
const UNREAD: Found = { verb: "unread", because: "words", pr: "unknown", repo: "folder", names: NO_NAMES }, IN_FILE: Found = { ...UNREAD, because: "file" };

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
/** A GraphQL text without its strings and comments, so a word in them is no argument. */
const withoutStrings = (text: string) => text.replace(/"""[\s\S]*?"""|"(?:\\[\s\S]|[^"\\])*"|#[^\n]*/g, '""');
/** Whether every pull request a query opens is said to be a draft, in its own input. */
function allDrafts(query: string): boolean {
  // Inside a JSON text that couldn't be read as one, its quotes are escaped.
  return [query, query.replace(/\\"/g, '"')].every(t => {
    const bare = withoutStrings(t), starts = [...bare.matchAll(/\bcreatePullRequest\s*\(/g)].map(m => m.index + m[0].length);
    return starts.length > 0 && starts.every(from => {
      let to = from;
      for (let deep = 1; to < bare.length && deep; to++) if (bare[to] === "(") deep++; else if (bare[to] === ")") deep--;
      const says = [...bare.slice(from, to).matchAll(/\bdraft\s*:\s*([^\s,})]*)/g)].map(m => m[1]);
      return says.length > 0 && says.every(v => v === "true");
    });
  });
}
/** The query of a call: a JSON body's own, a field's value, or the text as it is. */
function queryOf(text: string): string {
  const v = json(text) as { query?: unknown } | null | undefined;
  return v && typeof v === "object" && typeof v.query === "string" ? v.query : text.replace(/^query=/, "");
}
/** A JSON text's value, also with variables in it; undefined: it is none. */
function json(text: string): unknown {
  if (!/^\s*[[{]/.test(text)) return undefined;
  try { return JSON.parse(text.replace(MARKS, c => String.fromCharCode(0xe000 + c.charCodeAt(0))), (_, v: unknown) => typeof v === "string" ? v.replace(/[\ue001-\ue008]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xe000)) : v) as unknown; } catch { return undefined; }
}
function graphql(texts: readonly string[]): Found[] {
  // As it is written, and as GitHub reads it out of a JSON text.
  const text = texts.flatMap(t => [t, queryOf(t)]).join("\n").replace(/\\[nrt]/g, " ");
  if (!/\bmutation\b/.test(text)) return [];
  const out: Found[] = [], add = (name: string, verb: ShellVerb, more: Partial<Found> = {}) => { if (!out.some(o => o.verb === verb)) out.push({ verb, pr: verb === "open" || verb === "open-draft" ? "current" : "unknown", repo: "folder", names: NO_NAMES, ...more, ...(ANY_SUBJECT.has(name) ? { maybeIssue: true as const } : {}) }); };
  for (const [name, verb] of MUTATIONS) {
    if (!new RegExp(`\\b${name}\\s*\\(`).test(text)) continue;
    if (name === "createPullRequest") add(name, texts.map(queryOf).filter(q => /\bcreatePullRequest\s*\(/.test(q)).every(allDrafts) ? "open-draft" : "open");
    else if (name === "updatePullRequest") {
      const state = /\bstate\\?"?\s*:/.test(text), closed = state && (/\bstate\\?"?\s*:\s*\\?"?CLOSED\b/.test(text) || !/\bstate\\?"?\s*:\s*\\?"?OPEN\b/.test(text)), opened = /\bstate\\?"?\s*:\s*\\?"?OPEN\b/.test(text), base = /\bbaseRefName\\?"?\s*:/.test(text);
      if (base) add(name, "retarget");
      if (closed) add(name, "close");
      if (opened) add(name, "reopen");
      if (!base && !state) add(name, verb);
    } else if (verb === "review") add(name, /\bAPPROVE\b/.test(text) ? "approve" : /\bREQUEST_CHANGES\b/.test(text) ? "request-changes" : verb, /\bbody\s*:/.test(text) ? { text: true } : {});
    else add(name, verb);
  }
  return out;
}

type Fields = { get(name: string): string | undefined; /** Every value it is given that isn't empty. */ list(name: string): string[]; /** The body is in a file. */ hidden: boolean };
function rest(method: string, path: string, body: Fields): Found[] {
  const clean = path.replace(/[?#].*$/, "").replace(/^\/+|\/+$/g, "");
  const at = /^repos\/(.+?)\/(pulls|issues|merges)(?:\/(.*))?$/.exec(clean) ?? /^(repositories\/[^/]+|\u0001[^\u0002]*\u0002)\/(pulls|issues|merges)(?:\/(.*))?$/.exec(clean);
  // All of the address, or the part that says what it is about, in a variable.
  if (!at) return /^(?:\u0001[^\u0002]*\u0002|repos\/[^/]+\/[^/]+\/\u0001.*)$/.test(clean) ? [UNREAD] : [];
  const where = at[1]!, kind = at[2]!, tail = (at[3] ?? "").split("/").filter(Boolean);
  const repo: ShellRepo = /^(?:\{owner\}|:owner)\/(?:\{repo\}|:repo)$/.test(where) ? "folder" : where.startsWith("repositories/") ? "unknown" : repoOf(where), issue = kind === "issues";
  const pr = prOf(tail[0], false).pr, one = (verb: ShellVerb, names = NO_NAMES): Found[] => [{ verb, pr: typeof pr === "object" && "branch" in pr ? "unknown" : pr, repo, names: names.filter(n => !unread(n)), ...(names.some(unread) ? { namesUnread: true as const } : {}), ...(issue ? { maybeIssue: true as const } : {}) }];
  if (kind === "merges") return [];
  if (unread(method) || (tail[0] !== "comments" && unread(tail[1] ?? "")) || (tail.length === 1 && unread(tail[0]!) && method !== "PATCH")) return [UNREAD];
  if (!tail.length) return issue || method !== "POST" ? [] : body.hidden && body.get("draft") === undefined ? [IN_FILE] : [{ verb: body.list("draft").length && body.list("draft").every(v => v === "true") ? "open-draft" : "open", pr: "current", repo, names: NO_NAMES }];
  // pulls/comments/99 and issues/comments/99: a comment by its own id.
  if (tail[0] === "comments") return tail[2] === "reactions" ? [] : [{ verb: "comment", pr: "unknown", repo, names: NO_NAMES, commentId: true, ...(issue ? { maybeIssue: true as const } : {}) }];
  const gone = method === "DELETE", what = tail[1];
  switch (what) {
    case undefined: {
      if (method !== "PATCH" && method !== "POST") return [];
      const state = body.list("state"), out = [...(state.some(s => s !== "open") ? one("close") : []), ...(state.includes("open") ? one("reopen") : []), ...(!issue && body.get("base") !== undefined ? one("retarget", [body.get("base")!].filter(Boolean)) : []),
        ...(issue && body.list("labels").length ? one("label", body.list("labels")) : []), ...(issue && body.list("assignees").length ? one("assign", body.list("assignees")) : [])];
      return out.length ? out : body.hidden ? [IN_FILE] : one("update");
    }
    case "requested_reviewers": return one(gone ? "unask-review" : "ask-review", [...body.list("reviewers"), ...body.list("team_reviewers")]);
    case "merge": return method === "PUT" ? one("merge") : [];
    case "update-branch": return one("update");
    case "comments": return one(issue ? "comment" : tail[3] === "replies" || body.get("in_reply_to") !== undefined ? "reply" : "review");
    case "reviews": return one(gone && !tail[3] ? "review" : tail[3] === "dismissals" ? "unapprove" : body.list("event").includes("APPROVE") ? "approve" : body.list("event").includes("REQUEST_CHANGES") ? "request-changes" : "review").map(s => body.hidden || body.get("body") ? { ...s, text: true as const } : s);
    case "labels": return one(gone ? "unlabel" : "label", gone && tail[2] ? [decode(tail[2])] : body.list("labels"));
    case "assignees": return one(gone ? "unassign" : "assign", body.list("assignees"));
    default: return [];
  }
}
const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
/** The fields of a request: `-f key=value` and a JSON text. */
function fieldsOf(pairs: readonly string[], text: string, hidden: boolean): Fields {
  const all: [string, string][] = pairs.map(p => { const eq = p.indexOf("="); return eq < 0 ? [p, ""] as [string, string] : [p.slice(0, eq).replace(/\[\]$/, ""), p.slice(eq + 1)]; });
  const v = json(text);
  if (v !== undefined) {
    if (Array.isArray(v)) all.push(...v.filter((x): x is string => typeof x === "string").map((x): [string, string] => ["labels", x]));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) for (const y of Array.isArray(x) ? x : [x]) all.push([k, String(typeof y === "object" ? "" : y)]);
  } else { for (const m of text.matchAll(/"(\w+)"\s*:\s*\[?\s*"?([^",}\]]*)/g)) all.push([m[1]!, m[2]!]); }
  return { hidden, get: name => all.find(([k]) => k === name)?.[1], list: name => all.filter(([k, v]) => k === name && v).map(([, v]) => v) };
}
/** The address that merges one, on GitHub and on GitLab. */
const MERGE_AT = /(?:^|\/)(?:pulls|merge_requests)\/[^/]+\/merge\/?(?:[?#]|$)/;
/** A word nobody can read that may hold options: one by itself, or an option's value without quotes. */
const loose = (args: readonly string[], rest: readonly string[]) => rest.some(w => unread(w) && !MERGE_AT.test(w)) || args.some(a => unread(a) && a.endsWith(SPLIT));
const API_TAKES = set("-X", "--method", "-f", "--raw-field", "-F", "--field", "-H", "--header", "--input", "-q", "--jq", "-t", "--template", "--hostname", "--cache", "-p", "--preview");
/** hub's -t is --flat, and it has no --jq. */
const HUB_API_TAKES = set("-X", "--method", "-f", "--raw-field", "-F", "--field", "-H", "--header", "--input", "--cache");
/** An address of GitHub's API as its path. `elsewhere`: it is on another host. */
function pathOf(url: string): { path: string; elsewhere: boolean } {
  const m = /^(?:https?:\/\/)?(?:[^@/\s]*@)?api\.github\.com(?::\d+)?(?=[/?#]|$)/i.exec(url);
  if (m) return { path: url.slice(m[0].length), elsewhere: false };
  const other = /^https?:\/\/[^/]+/i.exec(url), path = url.slice(other?.[0].length ?? 0);
  return { path: path.replace(/^\/?api\/v3(?=\/)/, ""), elsewhere: !!other };
}
function ghApi(args: readonly string[], docs: readonly string[], whole: () => readonly Found[], takes = API_TAKES): Found[] {
  const f = flagsOf(args, takes);
  if (f.has("--help", "-h")) return [];
  const pairs = f.all("-f", "--raw-field", "-F", "--field"), input = f.all("--input"), given = input.length ? args.flatMap(a => docOf(a, docs)) : [], doc = given.length ? given.join("\n") : undefined;
  const { path, elsewhere } = pathOf(f.rest[0] ?? ""), host = f.all("--hostname").at(-1), away = elsewhere || (host !== undefined && !GITHUB.test(host));
  if (/(^|\/)graphql$/.test(path)) {
    const text = pairs.join("\n") + (doc ?? "");
    // The query can stand in a variable the text fills elsewhere, or be read from a file it writes itself.
    const from = text.search(/\b(?:query|mutation)\b/), here = graphql([...pairs, ...given]);
    if (from >= 0 && Math.max(text.lastIndexOf("{"), text.lastIndexOf("(")) > from && !unread(text.replace(/^(?!query=).*$/gm, ""))) return here;
    return [...here, ...whole().filter(s => !here.some(h => h.verb === s.verb))];
  }
  const method = (f.all("-X", "--method").at(-1) ?? (pairs.length || input.length ? "POST" : "GET")).toUpperCase();
  if ((method !== "PUT" || !MERGE_AT.test(f.rest[0]!)) && f.rest.some(w => MERGE_AT.test(w)) && loose(args, f.rest)) return [UNREAD];
  if (method === "GET" || method === "HEAD") return [];
  const found = rest(method, path, fieldsOf(pairs, doc ?? "", input.length > 0 && doc === undefined));
  return away ? found.map(s => ({ ...s, repo: "unknown" as const })) : found;
}
const CURL_DATA = ["-d", "--data", "--data-raw", "--data-binary", "--data-ascii", "--data-urlencode", "--json", "-F", "--form"], CURL_FILE = ["-T", "--upload-file"];
const CURL_TAKES = set("-X", "--request", ...CURL_DATA, ...CURL_FILE, "-H", "--header", "-o", "--output", "-u", "--user", "-w", "--write-out", "-m", "--max-time", "--url", "-A", "--user-agent", "-e", "--referer", "-b", "--cookie", "-c", "--cookie-jar", "-x", "--proxy", "-K", "--config", "-D", "--dump-header", "-r", "--range", "-C", "--continue-at", "--retry", "--retry-delay", "--retry-max-time", "--connect-timeout", "--cacert", "--cert", "--key", "--resolve", "--oauth2-bearer");
/** curl's own `{12,13}` in an address; `[1-9]` is a number nobody wrote. */
function addresses(url: string): string[] {
  let out = [url.replace(/\[[^\]]*\]/g, OPEN + CLOSE)];
  for (let m = /\{([^{}]*,[^{}]*)\}/.exec(out[0]!); m; m = /\{([^{}]*,[^{}]*)\}/.exec(out[0]!)) {
    const parts = m[1]!.split(",");
    if (out.length * parts.length > MAX_VALUES) return out.map(u => u.replace(/\{[^{}]*\}/g, OPEN + CLOSE));
    out = out.flatMap(u => parts.map(p => u.replace(/\{[^{}]*,[^{}]*\}/, () => p)));
  }
  return out;
}
/** Every address, each with the options up to the next `--next`. */
function curl(args: readonly string[], docs: readonly string[]): Found[] {
  const calls: string[][] = [[]];
  for (const a of args) if (a === "--next" || a === "-:") calls.push([]); else calls.at(-1)!.push(a);
  return calls.flatMap(own => {
    const f = flagsOf(own, CURL_TAKES), data = f.all(...CURL_DATA), given = own.flatMap(a => docOf(a, docs)), body = [...data.filter(d => !d.startsWith("@")), ...given];
    const method = (f.all("-X", "--request").at(-1) ?? (f.has("-G", "--get", "-I", "--head") ? "GET" : data.length ? "POST" : f.has(...CURL_FILE) ? "PUT" : "GET")).toUpperCase();
    const urls = [...f.rest, ...f.all("--url")];
    return [...(urls.some(u => MERGE_AT.test(u)) && loose(own, urls) ? [UNREAD] : []), ...urls.flatMap(addresses).flatMap(url => {
      // An address whose host stands in a variable nobody can fill in is GitHub's when its path is.
      const at = /^\u0001[^\u0002]*\u0002(\/(?:repos\/|graphql$).*)$/.exec(url), { path, elsewhere } = at ? { path: at[1]!, elsewhere: false } : pathOf(url);
      if (elsewhere || (!at && path === url)) return [];
      if (/^\/graphql\/?$/.test(path)) return graphql(body);
      return method === "GET" || method === "HEAD" ? [] : rest(method, path, fieldsOf([], body.join("\n"), data.some(d => d.startsWith("@")) && !given.length));
    })];
  });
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
  if (unread(group ?? "") || ((group === "pr" || group === "issue") && unread(verb))) return [UNREAD];
  if (group !== "pr" && group !== "issue") return [];
  const does = verb === "new" ? "create" : verb, takes = GH_TAKES[does];
  if (!takes) return [];
  const f = flagsOf(args, takes), repo = repoOf(f.all("-R", "--repo").at(-1) ?? before);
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
      return [at(f.has("-d", "--draft") ? "open-draft" : "open"), ...also("ask-review", "-r", "--reviewer"), ...also("label", "-l", "--label"), ...also("assign", "-a", "--assignee"),
        // It takes nothing but options, so one of them stands in a variable.
        ...(f.rest.some(unread) ? [UNREAD] : [])];
    }
    // It opens one that takes the first one back.
    case "revert": return [{ verb: f.has("-d", "--draft") ? "open-draft" : "open", pr: "current", repo: refs[0]!.repo ?? repo, names: NO_NAMES }];
    case "ready": return on(f.has("--undo") ? "draft" : "ready");
    case "edit": { const steps = [
      ...named("ask-review", "--add-reviewer"), ...named("unask-review", "--remove-reviewer"), ...named("label", "--add-label"), ...named("unlabel", "--remove-label"),
      ...named("assign", "--add-assignee"), ...named("unassign", "--remove-assignee"), ...(group === "pr" ? named("retarget", "-B", "--base") : []),
      ...(f.has("-t", "--title", "-b", "--body", "-F", "--body-file") ? on("update") : []),
      ];
      // Beside a pull request that is named, or with no option at all, a variable may hold the options.
      return f.rest.some(unread) && (!steps.length || !f.rest.every(unread)) ? [...steps, UNREAD] : steps;
    }
    case "comment": return on("comment");
    case "review": return on(f.has("-a", "--approve") ? "approve" : f.has("-r", "--request-changes") ? "request-changes" : "review").map(s => f.has("-b", "--body", "-F", "--body-file") ? { ...s, text: true as const } : s);
    // The last --disable-auto counts, and a word nobody can read may take it back.
    case "merge": { const off = f.all("--disable-auto"), last = off.at(-1); return last !== undefined && (unread(last) || loose(args, f.rest)) ? [UNREAD] : on(last !== undefined && !OFF.test(last) ? "stop-merge" : f.has("--auto") ? "merge-when-ready" : "merge"); }
    case "close": return [...on("close"), ...(f.has("-c", "--comment") ? on("comment") : [])];
    case "reopen": return [...on("reopen"), ...(f.has("-c", "--comment") ? on("comment") : [])];
    case "update-branch": return on("update");
    default: return [];
  }
}
const HUB_TAKES = set("-m", "--message", "-F", "--file", "-b", "--base", "-h", "--head", "-r", "--reviewer", "-a", "--assign", "-M", "--milestone", "-l", "--labels", "-i", "--issue");
function hub(call: Call, docs: readonly string[], whole: () => readonly Found[]): Found[] {
  if (call.args[0] === "api") return ghApi(call.args.slice(1), docs, whole, HUB_API_TAKES);
  if (unread(call.args[0] ?? "")) return [UNREAD];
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
  if (unread(verb ?? "")) return [UNREAD];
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
    ...(f.rest.some(unread) ? [UNREAD] : []),
  ];
}

// ---- glab
const GLAB_TAKES = set("-R", "--repo", "-a", "--assignee", "-l", "--label", "-u", "--unlabel", "--reviewer", "-t", "--title", "-d", "--description", "-m", "--message", "--milestone", "-b", "--target-branch", "-s", "--source-branch", "-H", "--head", "-i", "--related-issue", "--sha", "--squash-message");
/** For a merge, -s (squash) and -d (remove the branch) have no value. */
const GLAB_MERGE_TAKES = set("-R", "--repo", "-m", "--message", "--sha", "--squash-message");
function glab(call: Call, docs: readonly string[]): Found[] {
  const { words, repo: before } = ghWords(call.args), [group, verb = "", ...args] = words;
  if (group === "api") return glabApi(words.slice(1), docs);
  if (unread(group ?? "") || (group === "mr" && unread(verb))) return [UNREAD];
  if (group !== "mr") return [];
  // -m is a message everywhere but `mr create`, where it is the milestone, and `mr update`; both take a value.
  const f = flagsOf(args, verb === "merge" || verb === "accept" ? GLAB_MERGE_TAKES : GLAB_TAKES), repo = repoOf(f.all("-R", "--repo").at(-1) ?? before, "glab"), ref = prOf(f.rest[0], call.more);
  if (f.has("--help", "-h")) return [];
  const on = (v: ShellVerb, ...flags: string[]): Found => ({ verb: v, pr: verb === "create" || verb === "new" ? "current" : ref.pr, repo: ref.repo ?? repo, ...namesOf(f.all(...flags)) });
  const named = (v: ShellVerb, ...flags: string[]) => f.has(...flags) ? [on(v, ...flags)] : [];
  const each = (v: ShellVerb): Found[] => f.rest.length > 1 ? f.rest.map(w => prOf(w, false)).map(r => ({ verb: v, pr: r.pr, repo: r.repo ?? repo, names: NO_NAMES })) : [on(v)];
  switch (verb) {
    case "create": case "new": case "for": return [on(f.has("--draft", "--wip") ? "open-draft" : "open"), ...named("ask-review", "--reviewer"), ...named("label", "-l", "--label"), ...named("assign", "-a", "--assignee")];
    case "update": {
      const steps = [...(f.has("-r", "--ready") ? [on("ready")] : []), ...(f.has("--draft", "--wip") ? [on("draft")] : []), ...named("ask-review", "--reviewer"), ...named("label", "-l", "--label"), ...named("unlabel", "-u", "--unlabel"), ...named("assign", "-a", "--assignee"), ...named("retarget", "--target-branch")];
      return [...(steps.length ? steps : [on("update")]), ...(f.rest.length > 1 && f.rest.some(unread) ? [UNREAD] : [])];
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
function glabApi(args: readonly string[], docs: readonly string[]): Found[] {
  const f = flagsOf(args, API_TAKES), pairs = f.all("-f", "--raw-field", "-F", "--field"), input = f.all("--input"), body = fieldsOf(pairs, input.length ? args.flatMap(a => docOf(a, docs)).join("\n") : "", false);
  const method = (f.all("-X", "--method").at(-1) ?? (pairs.length || input.length ? "POST" : "GET")).toUpperCase(), host = f.all("--hostname").at(-1), path = f.rest[0] ?? "";
  const at = /(?:^|\/)projects\/([^/]+)\/merge_requests(?:\/([^/?]+)(?:\/([^?]*))?)?/.exec(path);
  const hidden = f.rest.some(w => MERGE_AT.test(w)) && loose(args, f.rest);
  if (method === "GET" || method === "HEAD") return hidden ? [UNREAD] : [];
  if (!at) return hidden || /^\u0001[^\u0002]*\u0002$/.test(path) ? [UNREAD] : [];
  const named = /^(:fullpath|:id)$/.test(at[1]!) ? "folder" as const : repoOf(decode(at[1]!), "glab"), repo: ShellRepo = !host ? named : typeof named === "object" && !unread(host) ? { is: `${host}/${named.is}` } : "unknown", ref = at[2] === undefined ? "current" as const : prOf(at[2], false).pr, tail = at[3] ?? "", query = new URLSearchParams(path.split("?")[1] ?? "");
  const get = (k: string) => body.get(k) ?? query.get(k) ?? undefined, one = (verb: ShellVerb): Found[] => [{ verb, pr: typeof ref === "object" && "branch" in ref ? "unknown" : ref, repo, names: NO_NAMES }];
  if (!at[2]) return one(/^(draft|wip):/i.test(get("title") ?? "") ? "open-draft" : "open");
  if (/^discussions\/[^/]+\/notes/.test(tail)) return one("reply");
  if (/^discussions\/[^/]+/.test(tail)) return one(get("resolved") === "false" ? "unresolve" : "resolve");
  if (/^(discussions|draft_notes)/.test(tail)) return one("review");
  if (/^notes/.test(tail)) return one("comment");
  if (/^merge$/.test(tail)) return one("merge");
  if (/^approve$/.test(tail)) return one("approve");
  if (/^unapprove$/.test(tail)) return one("unapprove");
  if (unread(tail) || unread(method)) return [UNREAD];
  if (tail) return tail === "rebase" ? one("update") : [];
  const state = get("state_event"), given = (...names: string[]) => names.some(n => get(n) !== undefined || body.list(n).length);
  // One call can change several things, and each is a step.
  const steps = [...(state === "close" || unread(state ?? "") ? one("close") : state === "reopen" ? one("reopen") : []), ...(given("reviewer_ids") ? one("ask-review") : []), ...(given("target_branch") ? one("retarget") : []), ...(given("add_labels", "labels") ? one("label") : [])];
  return steps.length ? steps : one("update");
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
  if (to === "-" || unread(to) || to.lastIndexOf(START) > 0) return "unknown";
  // The top of the repository there is a folder of its own, which only git can name.
  if (to.startsWith(TOP)) { const up = same(dir); return dir === "unknown" ? dir : up ? `${up}/${to}` : to; }
  if (to.startsWith(START)) return to.slice(1).replace(/^\/+/, "") || null;
  if (to === "." || to.startsWith("/") || to.startsWith("~")) return to === "." ? dir : to;
  return dir === null ? to : dir === "unknown" ? dir : `${dir}/${to}`;
}
/** A checkout's top is on the same branch as the folder it was asked from. */
const same = (dir: string | null): string => (dir ?? "").replace(/(?:^|\/)\u0006$/, "");
/** Two folders that surely aren't in each other, so what happens in one leaves the other's branch alone. */
const apart = (a: string, b: string) => !(a + b).includes(TOP) && /^[/~]/.test(a) && a[0] === b[0] && !/(^|\/)\.\.(\/|$)/.test(a + "/" + b) && !`${a}/`.startsWith(`${b}/`) && !`${b}/`.startsWith(`${a}/`);
const EVERYWHERE = "*", MOVED_MAX = 20;
class Place {
  dir: string | null;
  /** `away`: on another computer, whose folders nobody here knows. */ constructor(readonly away = false) { this.dir = away ? "unknown" : null; }
  /** The branch a folder is on after what ran before, by folder; "": where the command starts. */ private moved = new Map<string, ShellPr>();
  /** Goes up with every change of a branch. */ moves = 0;
  /** The current branch in a folder, as the text says it; "current": the one the folder is on now. */
  on(dir: string | null): ShellPr {
    const own = this.moved.get(same(dir));
    return own ?? ([...this.moved.keys()].some(d => !apart(d, same(dir))) ? "unknown" : "current");
  }
  move(dir: string | null, to: ShellPr) {
    this.moves++;
    if (dir === "unknown" || this.moved.size > MOVED_MAX) return this.lose();
    for (const d of this.moved.keys()) if (d !== EVERYWHERE && !apart(d, same(dir))) this.moved.set(d, "unknown");
    this.moved.set(same(dir), to);
  }
  /** What changed since then may have happened or not. */
  since(before: ReadonlyMap<string, ShellPr>) { for (const [d, to] of this.moved) if (JSON.stringify(to) !== JSON.stringify(before.get(d))) { this.moves++; this.moved.set(d, "unknown"); } }
  folders(): ReadonlyMap<string, ShellPr> { return new Map(this.moved); }
  /** Any folder may be on another branch now. */
  lose() { this.moves++; this.moved.clear(); this.moved.set(EVERYWHERE, "unknown"); }
  /** The start folder and the way from it, as a variable keeps it. */
  written(): string { const d = this.dir; return d === null ? START : d === "unknown" ? OPEN + CLOSE : /^[/~]/.test(d) ? d : `${START}/${d}`; }
  now(): string { return `${WHEN}${same(this.dir)}|${this.moves}`; }
}

// ---- what a variable can be, where only some commands run
type Value = readonly string[] | null | undefined;
/** Commands that run together, or not at all, or again and again. */
type Frame = { kind: "sub" | "group" | "loop" | "if" | "case" | "and" | "or"; dir: string | null; moves: number; moved: ReadonlyMap<string, ShellPr>; /** What each variable set in here was before. */ before: Map<string, Value>; /** What the finished branches of an `if` or a `case` left. */ outs: Map<string, Value[]>; dirs: (string | null)[]; /** How many branches ended, and whether one of them surely runs (`else`). */ ended: number; whole: boolean; /** The body of a function: nobody follows whether it is called. */ maybe: boolean; /** Of `&&`: only `cd` and the like stand before, and what was set behind them. */ sure: boolean; given: Set<string> };
class Scope {
  private frames: Frame[] = [];
  /** How many of each kind are open, so an end without its beginning needs no search. */ private count = new Map<Frame["kind"], number>();
  private counted(kind: Frame["kind"], by: number) { this.count.set(kind, (this.count.get(kind) ?? 0) + by); }
  /** The variables every command gets. */ exported = new Set<string>();
  /** Set behind a `cd app &&`, and used later: not there when that failed. */ private shaky = new Set<string>();
  /** Whether the last command is one nobody asks a question with. */ sure = false;
  /** The functions that pass their words on to a program: `g() { gh "$@"; }`. */ readonly functions = new Map<string, Call>();
  constructor(readonly vars: Vars, readonly place: Place) {}
  set(name: string, value: Value) {
    const top = this.frames.at(-1);
    if (top && !top.before.has(name)) top.before.set(name, this.vars.get(name));
    if (top?.kind === "and" && top.sure) top.given.add(name);
    this.shaky.delete(name);
    this.put(name, value);
  }
  private put(name: string, value: Value) { if (value === undefined) this.vars.delete(name); else this.vars.set(name, value); }
  /** A number that may not be there: without it, a command is about the current branch's pull request. */
  gone(word: string): boolean { const name = /^\u0001(\w+)\u0002\u0008?$/.exec(word)?.[1]; return !!name && this.shaky.has(name) && /^#?\d+$/.test(this.vars.get(name)?.[0] ?? ""); }
  open(kind: Frame["kind"], maybe = false) { this.counted(kind, 1); this.frames.push({ kind, dir: this.place.dir, moves: this.place.moves, moved: this.place.folders(), before: new Map(), outs: new Map(), dirs: [], ended: 0, whole: false, maybe, sure: true, given: new Set() }); }
  /** The next branch starts where the first one did. */
  next(kind: "if" | "case", last = false) {
    this.line();
    const top = this.frames.at(-1);
    if (top?.kind !== kind) return;
    top.ended++; top.whole ||= last;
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
      if (top.kind === "group" && !top.maybe) continue;
      // It may be any of these now: known only when they are the same. Not set at all is one of them.
      const outs = top.outs.get(name) ?? [], given = top.given.has(name) && was === undefined, stays = !(top.whole && outs.length === top.ended) && !given;
      const now: Value[] = [...(stays ? [was] : []), ...outs, this.vars.get(name)];
      if (given) this.shaky.add(name);
      this.put(name, now.every(v => v !== null && JSON.stringify(v) === JSON.stringify(now[0])) ? now[0] : null);
    }
    if (top.kind === "sub") { this.place.dir = top.dir; return; }
    if (top.kind === "group" && !top.maybe) return;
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
    if (op === "(") this.open("sub"); else if (op === ")") this.close("sub"); else if (op === ";") this.line(); else if (op === ";;") this.next("case"); else if (op === "|") return;
    else if (op === "&&") { if (this.frames.at(-1)?.kind === "or") this.pop(); if (this.frames.at(-1)?.kind !== "and") this.open("and"); this.frames.at(-1)!.sure &&= this.sure; }
    else { if (this.frames.at(-1)?.kind === "and" || this.frames.at(-1)?.kind === "or") this.pop(); this.open("or"); }
  }
}
const LOOPS = new Set(["for", "while", "until", "select"]), DECLARES = new Set(["export", "local", "declare", "readonly", "typeset"]), READS = new Set(["read", "mapfile", "readarray", "getopts", "unset", "let"]);
/** What stands before `&&` and says nothing about whether the rest should run. */
const SURE = new Set(["cd", "pushd", "set", "echo", "printf", "true", ":", "mkdir", "source", "."]);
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
/**
 * The text of a heredoc without quotes: the outer shell fills in its variables before the new one starts. One that the new
 * shell is given (`own`), or that the text itself sets, gets a name nobody sets, so what stands there counts as unknown.
 */
function filledBefore(text: string, own: Iterable<string>): string {
  const names = new Set([...own, ...[...text.matchAll(/\b(?:(\w+)\+?=|for\s+(\w+))/g)].map(m => m[1] ?? m[2]!)]);
  return names.size ? text.replace(/\\[\s\S]|\$(\{?)(\w+)/g, (all, brace: string | undefined, name: string) => name && names.has(name) ? `$${brace}__outer_${name}` : all) : text;
}
/** What a shell runs of its arguments: the text behind -c, or the heredoc it reads when it has no script. `filled`: the shell before it fills in this one's variables. */
function shellTexts(call: Call, docs: Docs): { text: string; filled: boolean }[] {
  const plain = (text: string) => ({ text, filled: false });
  const heredocs = () => call.args.flatMap(a => [...a.matchAll(/\u0003(\d+)\u0003/g)]).flatMap(m => { const n = Number(m[1]), text = docs[n], filled = !docs.asIs?.has(n); return text === undefined ? [] : [{ text: filled ? filledBefore(text, call.env.keys()) : text, filled }]; });
  if (call.program === "eval") return [plain(call.args.join(" "))];
  if (!LOCAL_SHELLS.has(call.program)) return [...call.args.filter(a => /\s/.test(a) && !a.startsWith(DOC)).map(plain), ...heredocs()];
  let text = false, stdin = false;
  for (let i = 0; i < call.args.length; i++) {
    const a = call.args[i]!;
    if (a.startsWith(DOC)) continue;
    if (/^[-+]/.test(a) && a !== "-") {
      if (/^(?:--rcfile|--init-file)$/.test(a) || /^[-+]\w*[oO]$/.test(a)) i++;
      if (/^-\w*c/.test(a)) text = true; else if (/^-\w*s/.test(a)) stdin = true;
      continue;
    }
    return text ? [plain(a)] : stdin ? heredocs() : [];
  }
  return heredocs();
}

/** Every step the command would take, in order. Never throws: what may hold a step and can't be read is one that says so. */
export function shellSteps(command: string): ShellStep[] {
  if (!SHELL_WORDS.test(command)) return [];
  const lost = (because: Because): ShellStep => ({ ...UNREAD, because, by: "", dir: null });
  if (command.length > MAX_RAW) return [lost("size")];
  const left: Lost = { why: new Set(), looked: 0 };
  try {
    const steps = walk(command.replace(MARKS, ""), new Scope(new Map([["HOME", ["~"]], ["PWD", [START]]]), new Place()), 0, left);
    if (steps.length > MAX_STEPS) left.why.add("count");
    return [...steps.slice(0, MAX_STEPS), ...[...left.why].map(lost)];
  } catch { return STEP_LIKE.test(command) ? [lost("depth")] : []; }
}
/** What a function hands on to a program with all of its own words, when that program's step is among those. */
function passesOn(items: readonly Item[], from: number): Call | null {
  for (let i = from; i < items.length && i < from + 40; i++) {
    const item = items[i]!;
    if (typeof item === "string") continue;
    const call = callOf(item), rest = call?.args.findIndex(a => a === `${OPEN}@${CLOSE}`) ?? -1;
    if (call && PROGRAMS.has(call.program) && rest >= 0 && ghWords(call.args.slice(0, rest)).words.length < 2) return { ...call, args: call.args.slice(0, rest) };
    if (item.includes("}")) return null;
  }
  return null;
}
function walk(text: string, scope: Scope, depth: number, lost: Lost): ShellStep[] {
  const { items, docs } = read(text, lost), { vars, place } = scope, out: ShellStep[] = [], seen = new Set<string>(), outside = [...vars.values()];
  // The query of a call to GitHub's API can stand anywhere in the text: read once.
  let all: Found[] | null = null;
  const whole = () => all ??= graphql([...items.filter(x => typeof x !== "string").flat(), ...docs, ...outside.flatMap(v => v ?? [])]);
  const go = (to: string | null) => { place.dir = place.away ? "unknown" : to; scope.set("PWD", [place.written()]); };
  /** What `$(gh pr view ...)` was asked for holds only while the folder and its branch are the same. */
  const fresh = (w: string) => w.replace(/\u0004([^\u0007]*)(\u0007[^|]*\|\d+)/g, (_, arg: string, when: string) => when === place.now() ? SAME + arg : OPEN + CLOSE);
  const keep = (v: string) => { const here = place.written(), at = v.replace(/(?<!\/)\u0006/g, here.endsWith(TOP) ? here : `${here}/${TOP}`); return at.startsWith(SAME) && !at.includes(WHEN) ? at + place.now() : at; };
  /** What comes next is a function's body. */ let body = false;
  for (const [at, item] of items.entries()) {
    if (out.length >= MAX_STEPS) { lost.why.add("count"); break; }
    if (typeof item === "string") { scope.op(item); continue; }
    scope.sure = false;
    const called = item[0] === "function" ? item[1] : item.length === 1 && items[at + 1] === "(" && items[at + 2] === ")" ? item[0] : undefined;
    if (called) { const on = passesOn(items, at); if (on) scope.functions.set(called, on); body = true; if (item[0] !== "function") continue; }
    // The parts of a pipe are shells of their own; only the last one is this shell, and not in every one.
    const passes = items[at + 1] === "|", last = !passes && items[at - 1] === "|";
    let words: Command = item;
    for (let k = 0; ; k++) {
      const lead = item[k]!;
      words = item.slice(k);
      if (lead === "function") { k++; continue; }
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
      if (lead === "if") scope.open("if"); else if (lead === "else" || lead === "elif") scope.next("if", lead === "else"); else if (lead === "fi") scope.close("if"); else if (lead === "done") scope.close("loop"); else if (lead === "esac") scope.close("case");
      else if (lead === "{") { scope.open("group", body); body = false; } else if (lead === "}") scope.close("group");
    }
    body &&= !words.length;
    if (!words.length || words[0] === "case" || words[0] === "for" || words[0] === "select") continue;
    const declares = DECLARES.has(words[0]!), plain = declares ? words.slice(1) : words;
    if (declares || plain.every(w => ASSIGN.test(w))) {
      scope.sure = true;
      if (passes) continue;
      if (words[0] === "export" || plain.length < words.length && words.includes("-x")) for (const w of plain) scope.exported.add(ASSIGN.exec(w)?.[1] ?? w);
      for (const w of plain) {
        const [, name, value] = ASSIGN.exec(w) ?? [];
        if (!name) continue;
        const values = w[name.length] === "+" ? [OPEN + CLOSE] : fillIn(value!, vars).map(keep);
        scope.set(name, last || values.some(unread) ? null : values);
      }
      continue;
    }
    let call = callOf(words.flatMap(w => scope.gone(w) ? [OPEN + CLOSE] : several(fresh(single(w, vars)))));
    if (!call) continue;
    scope.sure = SURE.has(call.program);
    const passed = scope.functions.get(call.program);
    if (passed) call = { program: passed.program, args: [...passed.args, ...call.args], env: new Map([...call.env, ...passed.env]), more: call.more };
    if (!passes) for (const n of setsUnknown(call)) scope.set(n, null);
    if (call.program === "cd" || call.program === "pushd") { const to = call.args.find(a => a === "-" || !/^-/.test(a)) ?? (call.program === "cd" ? "~" : "-"); if (!passes) go(last ? "unknown" : into(place.dir, call.program === "pushd" && /^\+\d+$/.test(to) ? "-" : to)); continue; }
    if (call.program === "popd") { if (!passes) go("unknown"); continue; }
    const stands = call.dir === undefined ? place.dir : into(place.dir, call.dir);
    if (SHELLS.has(call.program) || call.program === "eval") {
      // What stands in the words is filled in before the new shell reads them.
      const texts = new Map(forms(call.args, vars).flatMap(args => shellTexts({ ...call!, args }, docs)).map(t => [t.text, t]));
      for (const { text: t, filled } of texts.values()) {
        if (depth >= MAX_DEPTH) { if (SHELL_WORDS.test(t)) lost.why.add("depth"); continue; }
        if (call.program === "eval") { out.push(...walk(t, scope, depth + 1, lost)); continue; }
        const own = call.program === "ssh" ? new Scope(new Map(filled ? vars : []), new Place(true)) : scope;
        if (own !== scope) { out.push(...walk(t, own, depth + 1, lost)); continue; }
        // A shell of its own keeps its folder and its variables to itself, and has only what it is given; a branch it changes stays changed.
        const exported = scope.exported;
        scope.open("sub"); scope.exported = new Set(exported);
        if (!filled) for (const name of [...vars.keys()]) if (!exported.has(name) && name !== "HOME" && name !== "PWD") scope.set(name, undefined);
        for (const [name, value] of call.env) { scope.set(name, unread(value) ? null : [value]); scope.exported.add(name); }
        if (call.dir !== undefined) go(stands);
        out.push(...walk(t, scope, depth + 1, lost));
        scope.close("sub"); scope.exported = exported;
      }
      continue;
    }
    // A program in a variable that isn't known ("$GH pr merge 12") is gh when what follows is.
    const program = unread(call.program) && /^(?:pr|api)$/.test(call.args[0] ?? "") ? "gh" : call.program;
    if (PROGRAMS.has(program)) {
      const cwd = program === "gt" ? flagsOf(call.args, GT_TAKES).all("--cwd").at(-1) : undefined, dir = cwd === undefined ? stands : into(stands, cwd), on = place.on(dir);
      // Each value a loop or a variable gives is a command of its own.
      for (const given of forms(call.args, vars)) {
        const args = given.flatMap(several).map(fresh), one: Call = { ...call, args };
        const found = program === "gh" ? gh(one, docs, whole) : program === "gt" ? gt(one) : program === "glab" ? glab(one, docs) : program === "hub" ? hub(one, docs, whole) : curl(args, docs);
        const told = (name: string) => call!.env.get(name) ?? (scope.exported.has(name) ? vars.get(name)?.length === 1 ? vars.get(name)![0]! : OPEN + CLOSE : undefined), host = program === "gh" ? told("GH_HOST") : undefined, repo = program === "gh" ? told("GH_REPO") : undefined;
        // What a function passes on is read where it is called.
        const steps = (found.includes(UNREAD) && args.some(a => a === `${OPEN}@${CLOSE}`) && [...scope.functions.values()].some(p => p.program === program) ? found.filter(s => s !== UNREAD) : found)
          .map(s => s.repo !== "folder" ? s : place.away && !repo ? { ...s, repo: "unknown" as const } : host && !GITHUB.test(host) ? { ...s, repo: "unknown" as const } : repo ? { ...s, repo: repoOf(repo) } : s);
        for (const s of steps) {
          const step: ShellStep = { ...s, ...(s.pr === "current" ? { pr: on } : {}), by: program, dir }, key = JSON.stringify(step);
          if (!seen.has(key)) { seen.add(key); out.push(step); }
        }
      }
    }
    const to = moves({ ...call, program });
    if (to) place.move(to.dir === undefined ? stands : into(stands, to.dir), to.to);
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
