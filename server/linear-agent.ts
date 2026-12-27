import { toolWords, type ReadTool } from "../shared/brief-sources";
import { PAGE_SIZE, PRIORITY_NAMES } from "../shared/linear-issues";

/**
 * Linear's newer MCP server, read as the older one (docs/morning-brief.md, "Two Linear servers"). It lists `ListIssues {view,
 * filter, select, skip}`, `RetrieveEntities {entities}` and `GetCurrentUser` where the older has `list_issues {assignee,
 * state, fields, cursor}`, `get_issue {id}` and `get_user`. `SourceDirectory.call` passes every Linear read through
 * here: a caller's arguments become the newer tool's (`linearArgs`), and its answer becomes the older one's JSON
 * (`linearReply`), so each reader knows one Linear. A server with the older tools passes through untouched.
 */

type Row = Record<string, unknown>;
const isRow = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v);

/** The older field names a caller asks for that the newer server calls something else. */
const FIELD: Record<string, string> = { id: "identifier", uuid: "id", createdBy: "creator", createdById: "creator", assigneeId: "assignee" };
/** Always asked for: what an issue is, and what says a cut-off answer's last issue is whole (`wholeIssue`). */
const ALWAYS = ["identifier", "title", "url", "status", "statusType"];
/** What the older `get_issue` answered to a caller that named no fields. */
const SINGLE = ["priority", "dueDate", "description"];

/** How many words of a search are asked for: a pasted paragraph is found by its first ones. */
const MAX_WORDS = 12;
/** A search as the newer server's filter: every word has to be in the title or the description, in any order. */
function wordsFilter(query: string): Row {
  const words = [...new Map(query.split(/\s+/).filter(Boolean).map(w => [w.toLowerCase(), w])).values()].slice(0, MAX_WORDS);
  const each = words.map(w => ({ $or: [{ title: { $contains: w } }, { description: { $contains: w } }] }));
  return each.length > 1 ? { $and: each } : each[0] ?? {};
}

/** The arguments for one role of the Linear recipe on this tool: the caller's own on the older server. */
export function linearArgs(role: string, tool: Pick<ReadTool, "name" | "props"> | null, args: Row): Row {
  if (!tool) return args;
  const has = (p: string) => tool.props.includes(p), str = (k: string) => typeof args[k] === "string" && args[k] ? args[k] as string : null;
  const select = (extra: readonly string[]) => Object.fromEntries([...ALWAYS, ...Array.isArray(args.fields) ? args.fields as string[] : extra].map(f => [FIELD[f] ?? f, true]));
  if (role === "list_issues" && has("view")) {
    const query = str("query"), state = str("state");
    const filter = {
      ...(args.assignee === "me" ? { assignee: { $is: "current" } } : {}),
      ...(state ? { statusType: { $is: state } } : {}),
      ...(query ? wordsFilter(query) : {}),
    };
    return { view: { type: "All" }, select: select([]), limit: args.limit ?? PAGE_SIZE, ...(Object.keys(filter).length ? { filter } : {}), ...(str("orderBy") ? { orderBy: args.orderBy } : {}), ...(str("cursor") ? { skip: Number(args.cursor) } : {}) };
  }
  if (role === "get_issue" && (has("entities") || toolWords(tool.name).startsWith("retrieve"))) return { entities: [{ type: "Issue", id: args.id }], selectByType: { Issue: select(SINGLE) } };
  if (role === "get_user" && /current/i.test(tool.name)) return {};
  if (role === "list_teams" && has("select")) return { select: { key: true, name: true }, limit: 50 };
  return args;
}

/** Which of the newer server's answers this is, or null: the older server's JSON has none of these pairs. */
const isNewer = (v: unknown): v is Row => isRow(v) && ("issues" in v && isRow(v.page) || "entities" in v || isRow(v.user) || "teams" in v);
/** A result's own data, when it is one of the newer server's answers: exact, where its text has to be read line by line. */
export const linearData = (structured: unknown): string | null => isNewer(structured) ? JSON.stringify(structured) : null;

/**
 * The newer server's answer in the older one's JSON; any other text as it came. An answer that was cut off keeps its
 * whole issues and ends mid-array, as a cut-off JSON page does (`parseIssuePage`'s `whole`), and one that can't be read
 * is left for the reader to refuse: never a list with nothing in it.
 */
export function linearReply(text: string): string {
  let value: unknown, whole = true;
  try { value = JSON.parse(text); } catch { ({ value, whole } = readOutline(text)); }
  if (!isNewer(value)) return text;
  if ("entities" in value) {
    const found = rows(value.entities);
    if (!whole || !found) return "Linear's answer was cut off.";
    // An issue that doesn't exist is left out of the answer, and one in the trash is deleted.
    const issue = found[0];
    if (!issue || String(issue.trashed) === "true") return "Issue not found";
    return wholeIssue(issue) ? JSON.stringify(older(issue)) : "Linear's answer was cut off.";
  }
  if (!("issues" in value)) return JSON.stringify(value);
  const page = value.page as Row, all = rows(value.issues), issues = (all ?? []).filter(wholeIssue);
  const count = Number(page.count), more = String(page.hasMore);
  const complete = whole && !!all && issues.length === count && (more === "true" || more === "false");
  const next = Number(page.offset) + count;
  const json = JSON.stringify({ issues: issues.map(older), ...(more === "true" ? { hasNextPage: true, cursor: String(next) } : { hasNextPage: false }) });
  // A page that says there is more but moves nowhere would be read forever.
  return complete && (more === "false" || count > 0 && Number.isInteger(next)) ? json : JSON.stringify({ issues: issues.map(older) }).slice(0, -1);
}

const rows = (v: unknown): Row[] | null => Array.isArray(v) ? v.filter(isRow) : v === "[]" ? [] : null;
/** A field's text; the text answer spells an unset one "null". */
const text = (v: unknown): string | null => typeof v === "string" && v !== "null" && v !== "" ? v : null;
const wholeIssue = (i: Row) => !!text(i.identifier) && typeof i.title === "string" && !!text(i.statusType);
const name = (v: unknown): string | null => isRow(v) ? text(v.name) ?? text(v.title) : text(v);
const id = (v: unknown): string | null => isRow(v) ? text(v.id) : null;

function older(i: Row): Row {
  const priority = PRIORITY_NAMES.findIndex(p => p.toLowerCase() === text(i.priority)?.toLowerCase());
  return {
    id: text(i.identifier), uuid: text(i.id), title: i.title, url: text(i.url), gitBranchName: text(i.gitBranchName),
    // "duplicate" is a kind of its own here; to every reader it is a canceled issue, as it was.
    status: name(i.status), statusType: i.statusType === "duplicate" ? "canceled" : text(i.statusType),
    priority: priority < 0 ? null : { value: priority, name: PRIORITY_NAMES[priority] },
    team: name(i.team), project: name(i.project), projectMilestone: name(i.projectMilestone),
    updatedAt: text(i.updatedAt), createdAt: text(i.createdAt), dueDate: text(i.dueDate), description: text(i.description),
    createdBy: name(i.creator), createdById: id(i.creator), assignee: name(i.assignee), assigneeId: id(i.assignee),
  };
}

/**
 * The answer's text form: an outline, one space a level, with a lone "-" before each list item and values neither
 * quoted nor escaped. So a line is a key up to its first ": " and the rest is the value, whatever it holds, and only
 * depth says where a block of text (`key: |`) ends. Values stay text ("null" and "[]" too: a title can be either).
 * `whole` false: a line didn't fit, as where an answer was cut off; what came before it stands.
 */
export function readOutline(source: string): { value: unknown; whole: boolean } {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  let at = 0, whole = true;
  const depth = (l: string) => l.length - l.trimStart().length;
  /** The next line with something on it, or null at the end. */
  const peek = (): string | null => { while (at < lines.length && !lines[at]!.trim()) at++; return lines[at] ?? null; };
  const block = (deep: number): string => {
    const out: string[] = [];
    while (at < lines.length && (!lines[at]!.trim() || depth(lines[at]!) >= deep)) out.push(lines[at++]!.slice(deep));
    return out.join("\n").trimEnd();
  };
  const node = (deep: number): unknown => {
    const items: unknown[] = [], row: Row = {};
    let list = false;
    for (let l = peek(); l !== null && depth(l) >= deep && whole; l = peek()) {
      const line = l.slice(deep), item = /^-(?: (.*))?$/.exec(line), pair = /^([A-Za-z_]\w*):(?: (.*))?$/.exec(line);
      if (item) { list = true; at++; items.push(item[1] ?? node(deep + 1)); continue; }
      if (!pair || list) { whole = false; break; }
      at++;
      const next = lines[at], below = next !== undefined && peek() !== null && depth(peek()!) > deep;
      row[pair[1]!] = !below ? pair[2] ?? "" : /^\|[-+]?$/.test(pair[2] ?? "") ? block(deep + 1) : pair[2] === undefined ? node(deep + 1) : pair[2];
    }
    return list ? items : row;
  };
  const value = node(0);
  if (peek() !== null) whole = false;
  return { value, whole };
}
