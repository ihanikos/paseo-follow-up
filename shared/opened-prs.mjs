/**
 * What a shell command opened (a-repair-goes-to-the-prs-agent): one reader for the agent hook, which sees the command
 * when it runs, and for the worker, which reads the turn at its end (server/submissions.ts). Plain JS that imports
 * nothing: scripts/build.mjs inlines it into the hook.
 */
/** The word that ends a here-document, read as the shell does: any mix of plain, escaped and quoted parts. */
const HEREDOC = /<<(-?)[ \t]*((?!#)(?:'[^'\n]*'|"[^"\\$`\n]*"|\\[^\n]|[^\s'"\\$`;&|<>()])+)(?=[\s;&|<>()]|$)/y;
/** One `$( )`, `<( )` or `$(( ))` being read, or the whole command. */
const shellScope = (sums = false) => ({ text: [], quoted: false, depth: 0, sums, unsure: false, bodies: [] });

/**
 * The simple commands the shell runs, one list for the command and for each `$( )`, in it the commands and what joins them
 * in turn: comments and here-document bodies are gone, quoted text is dots, and
 * a `$( )` is a dot where it stands and commands of its own, also inside double quotes. Nothing is ever executed.
 * Null when it can't be told what is a here-document's body: a PR missed is better than one credited wrongly.
 */
function shellCommands(command) {
  const read = [], outer = [];
  let at = shellScope();
  for (let i = 0; i < command.length; i++) {
    const c = command[i], next = command[i + 1];
    if (c === "\\") { if (next !== "\n") at.text.push(!at.quoted && next && /\w/.test(next) ? next : "."); i++; continue; }
    const opens = c === "$" && next === "(" || !at.quoted && !at.sums && (c === "<" || c === ">") && next === "(";
    if (opens || !at.quoted && !at.sums && c === "(" && next === "(") {
      const sums = !opens || c === "$" && command[i + 2] === "(";
      at.text.push("."); outer.push(at); at = shellScope(sums);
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
      if (!at.sums) read.push(at.text.join("")); at = outer.pop(); continue;
    }
    if (c === "#" && at.sums) at.unsure = true;
    else if (c === "#" && /^[\s;&|()<>]?$/.test(at.text.at(-1) ?? "")) { const end = command.indexOf("\n", i); i = (end < 0 ? command.length : end) - 1; continue; }
    if (c === "<" && next === "<") {
      if (at.sums) { at.unsure = true; at.text.push(" "); i++; continue; }
      if (command[i + 2] === "<") { at.text.push(" "); i += 2; continue; }
      HEREDOC.lastIndex = i;
      const word = HEREDOC.exec(command);
      if (!word) return null;
      at.bodies.push({ tabs: !!word[1], end: word[2].replace(/'([^']*)'|"([^"]*)"|\\(.)/g, "$1$2$3") });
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
  return [...read, ...left.map(o => o.text.join(""))].map(text => text.split(/(\|\||&&|\|&|[;|\n()]|(?<![<>])&(?!>))/));
}

/** What may stand before the command: `timeout 60`, and variables for it alone (`GH_TOKEN=$(gh auth token) gh pr create`). */
const BEFORE_SUBMIT = String.raw`^\s*(?:(?:if|then|else|do|!)\s+)*(?:[A-Za-z_]\w*=\S*\s+)*(?:timeout\s+\d+\s+)?`;
const GH_CREATE = new RegExp(`${BEFORE_SUBMIT}gh\\s+pr\\s+create\\b`), GT_SUBMIT = new RegExp(`${BEFORE_SUBMIT}gt\\s+(?:submit|ss)\\b`), GLAB_CREATE = new RegExp(`${BEFORE_SUBMIT}glab\\s+mr\\s+(?:create|new)\\b`);
/** Which commands that submit PRs this shell command runs, or null. A flag inside a nested `$( )` is that command's own, never the creation's. */
export function submitsPrs(command) {
  // Read letter by letter only when it can be one: discovery hands over every shell command of every history it reads.
  if (!/\bg(?:h|t|lab)\b/.test(command)) return null;
  const runs = shellCommands(command)?.flatMap(list => list.filter((_, i) => i % 2 === 0)).filter(c => !/\s--(?:help|dry-run)\b/.test(c)) ?? [];
  const [gh, gt, glab] = [GH_CREATE, GT_SUBMIT, GLAB_CREATE].map(re => runs.some(c => re.test(c)));
  return gh || gt || glab ? { gh, gt, glab } : null;
}
/** What passes every line on, so "already exists" is still there to be read. */
const KEEPS_LINES = /^\s*(?:cat|tee\s.*|tail(?:\s+(?:-n\s*|--lines=|-)(?!0*1?(?!\d))\d+)?)\s*$/, READS_PRS = /\b(?:gh|glab)\s+(?:pr|mr|api|search)\b/;
/**
 * How many links `gh pr create` or `glab mr create` can have printed here, or 0 when a link may be another PR's: the output
 * is cut (a failed creation names the PR the branch already has), something else runs when it fails, or another command
 * reads PRs. The first one said to have opened a PR stays, so nobody is better than the wrong agent.
 */
function creations(command) {
  const lists = shellCommands(command) ?? [], cuts = list => list.some((c, i) => i % 2 && /^\|&?$/.test(c) && !KEEPS_LINES.test(list[i + 1]));
  let n = 0;
  for (const list of lists) for (let i = 0; i < list.length; i += 2) {
    if (!GH_CREATE.test(list[i]) && !GLAB_CREATE.test(list[i])) { if (READS_PRS.test(list[i])) return 0; continue; }
    n++;
    // Past the end of a `( )` around it.
    let at = i + 1; while (list[at] === ")" && !list[at + 1].trim()) at += 2;
    for (; /^\|&?$/.test(list[at] ?? ""); at += 2) if (!KEEPS_LINES.test(list[at + 1])) return 0;
    if (list[at] === "||" && !/^\s*(?:true|false|:|exit\b[^$]*)\s*$/.test(list[at + 1]) || lists.some(l => l !== list && lists.indexOf(l) > lists.indexOf(list) && cuts(l))) return 0;
  }
  return n;
}
export const outputLines = output => output.replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/);
/** The links of the PRs a finished command opened, as printed. Narrower than a submission: `gt submit` also names the PRs it only updated. */
export function openedLinks(command, output) {
  const ran = submitsPrs(command);
  if (!ran) return [];
  const lines = outputLines(output);
  // `gh pr create` prints the PR a branch already has, whoever opened it.
  if (lines.some(l => /already exists/i.test(l))) return [];
  const most = ran.gh || ran.glab ? creations(command) : 0;
  const found = lines.flatMap(line => {
    const alone = /^https?:\/\/\S+$/.exec(line.trim())?.[0], created = /^\S+: (https:\/\/\S+) \(created\)\s*$/.exec(line)?.[1];
    return (ran.gh || ran.glab) && alone ? [alone] : ran.gt && created ? [created] : [];
  });
  return ran.gh || ran.glab ? new Set(found).size <= most ? found : [] : found;
}
