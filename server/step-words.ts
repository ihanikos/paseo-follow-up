/**
 * a-pr-step-needs-permission: the sentences that ask for a step on a pull request which needs more than a verb and a
 * number (whom to ask, which label, which branch), said the short way `server/their-word.ts` reads. Pure. A form that
 * isn't here stays as it is, so it can't be read there, and then it allows nothing.
 */
const STOP = "to|on|onto|at|for|from|in|into|of|as|with|it|its|this|that|them|these|those|both|all|me|myself|us|you|him|her|someone|somebody|anyone|everyone|nobody|another|a|an|the|and|or|then|also|reviewers?|reviews?|reviewing|labels?|assignees?|prs?|pull|please|pls|too|now|asap|again|merge|land|mark|label|assign|approve|close|push|request|ask|add|remove|open|ready|draft|base";
const NAME = `(?!(?:${STOP})\\b)@?[a-z0-9][\\w.-]*(?:\\/[\\w.-]+)?`, WHO = `${NAME}(?: ${NAME})?`, LIST = `${WHO}(?:(?:,? and |, ?| ?& ?)${WHO})*`;
/** What may stand between a verb and the rest of it: a name's token, or words that point at one. */
const IT = "(?:(?:\\u0001\\d+\\u0001|it|this|that|these|those|them|both|all|of|the|prs?|pull requests?|and) )";
const AT = "(?: (?:to|on|for|in|from|of|at)\\b)?", AS = "(?:a |an |the )?";
const re = (s: string) => new RegExp(`(?<![\\w-])(?:${s})(?![\\w-])`, "g");
type Form = [RegExp, (names: (list: string) => string, ...m: string[]) => string];
const FORMS: Form[] = [
  // "Open a PR", "create a draft pull request for it": no step of its own here, but it has to be read beside one.
  [re(`(?:open|create|make|raise) ${AS}(?:new |draft )*(?:prs?|pull requests?)(?: for (?:it|this|that))?`), () => "open-pr"],
  [re(`(?:add|request|set|put) (${LIST}) as ${AS}reviewers?${AT}`), (n, who) => `ask-review ${n(who!)}`],
  [re(`(?:ask|get|request) (${LIST}) (?:to review|for ${AS}reviews?)${AT}`), (n, who) => `ask-review ${n(who!)}`],
  [re(`(?:request|get|ask for) ${AS}reviews? from (${LIST})${AT}`), (n, who) => `ask-review ${n(who!)}`],
  [re(`add (?:the )?reviewers? (${LIST})${AT}`), (n, who) => `ask-review ${n(who!)}`],
  [re(`remove (${LIST}) (?:as ${AS}reviewers?|from the reviewers)${AT}`), (n, who) => `unask-review ${n(who!)}`],
  [re(`remove (?:the )?reviewers? (${LIST})${AT}`), (n, who) => `unask-review ${n(who!)}`],
  [re(`(?:add|request|assign) (?:the |my |usual |saved )*reviewers?${AT}`), () => "ask-review"],
  [re(`request ${AS}reviews?${AT}`), () => "ask-review"],
  [re(`(?:mark|set|make) (${IT}*)(?:as |to )?ready(?: for review)?`), (_n, it) => `mark-ready ${it}`],
  [re(`take (${IT}+)out of draft`), (_n, it) => `mark-ready ${it}`],
  [re("undraft"), () => "mark-ready"],
  [re(`(?:put|set|mark|make|turn|convert|move) (${IT}+)(?:back )?(?:in |into |to |as )?(?:a )?drafts?`), (_n, it) => `mark-draft ${it}`],
  [re(`(?:add|put|set) (?:the )?labels? (${LIST})${AT}`), (n, what) => `add-label ${n(what!)}`],
  [re(`(?:add|put|set) (?:the )?(${LIST}) labels?${AT}`), (n, what) => `add-label ${n(what!)}`],
  [re(`label (${IT}+)(?:as |with )?(${LIST})`), (n, it, what) => `add-label ${n(what!)} ${it}`],
  [re(`remove (?:the )?labels? (${LIST})${AT}`), (n, what) => `drop-label ${n(what!)}`],
  [re(`remove (?:the )?(${LIST}) labels?${AT}`), (n, what) => `drop-label ${n(what!)}`],
  [re(`assign (${IT}+)to (${LIST})`), (n, it, who) => `add-assignee ${n(who!)} ${it}`],
  [re(`(?:assign (${LIST})|add (${LIST}) as (?:an? )?assignees?)${AT}`), (n, who, or) => `add-assignee ${n((who ?? or)!)}`],
  [re(`(?:unassign (${LIST})|remove (${LIST}) as (?:an? )?assignees?)${AT}`), (n, who, or) => `drop-assignee ${n((who ?? or)!)}`],
  [re(`retarget (${IT}*)(?:to|onto|on) (${NAME})`), (n, it, to) => `set-base ${n(to!)} ${it}`],
  [re(`(?:change|set|switch) (?:the |its )?base(?: branch)?(?: (?:of|for|on) (${IT}+?))? ?to (${NAME})`), (n, it, to) => `set-base ${n(to!)} ${it ?? ""}`],
];
/** "Open a PR and add Dana": whom to ask, only right beside opening one. */
const BESIDE_OPEN = re(`add (${LIST})(?= ?(?:$|,|and\\b))`);

/** A sentence with each step said the short way: `names` holds what the tokens \u0003n\u0003 stand for. */
export function shortSteps(sentence: string): { text: string; names: string[][] } {
  const names: string[][] = [];
  const keep = (list: string) => ` \u0003${names.push(list.split(/,? and |, ?| ?& ?/).map(n => n.replace(/^@/, "").trim()).filter(Boolean)) - 1}\u0003 `;
  let text = sentence;
  for (const [form, to] of FORMS) text = text.replace(form, (_m, ...rest: unknown[]) => to(keep, ...rest.slice(0, -2) as string[]));
  if (/\bopen-pr\b/.test(text)) text = text.replace(BESIDE_OPEN, (_m, who: string) => `ask-review ${keep(who)}`);
  return { text: text.replace(/\s+/g, " ").trim(), names };
}
/** A label or a login in quotes is that word, not somebody else's sentence. */
export const plainNames = (text: string) => text.replace(/(["`\u201c])([\w:./-]{1,60})["`\u201d](?=\s+labels?\b)/gi, "$2").replace(/(\blabels?\s+)["`\u201c]([\w:./-]{1,60})["`\u201d]/gi, "$1$2");

/** Work that says nothing about a pull request ("Fix the login test"): only for an agent whose messages are mostly that. */
const WORK = /^(?:(?:hey|hi|ok|okay|please|pls|also|now|then|and|first|next|can you|could you|go ahead and)\b[\s,]*)*(?:add|build|write|implement|fix|create|test|run|check|refactor|rename|document|investigate|find|improve|commit|push|verify|update|clean up|look (?:at|into)|read)\b/;
const ABOUT_STEPS = /\b(?:prs?|pull requests?|review(?:s|er|ers|ing|ed)?|merg\w*|land\w*|ready|drafts?|labels?|label\w*|assign\w*|retarget\w*|base|approv\w*|publish\w*|reply|replies|comments?|queue|ship\w*|close\w*|reopen\w*)\b/;
export const onlyWork = (sentence: string): boolean => WORK.test(sentence) && !ABOUT_STEPS.test(sentence) && !/[\u0001\u0002\u0003]/.test(sentence);
