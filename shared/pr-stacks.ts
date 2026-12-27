/**
 * Stacks on the Pull requests page (invariants 1003 and 1101, docs/prs.md#group-by-stack). Pure: the page and its tests
 * read it, over the same `Inbox` the sections come from (shared/pr-inbox.ts).
 *
 * - Every stacked row shows it: a rail through its stack's neighbours drawn beside it (`railLinks`) and its place
 *   ("2/3", whose tip names the stack and where its other PRs sit, `stackTip`).
 * - Group by stack (the `prs_group` view choice is `stack`): the sections stay exactly as they are; inside each, a
 *   stack's PRs sit together, head first, the block placed where its best PR sorts under the section's sort
 *   (`connectStacks`). A stack split over sections says where its other PRs are (`stackElsewhere`).
 *
 * 2026-12-17, the developer: "can you do an option to group pull requests in the PRs page by PR stacks? Make it the
 * best UI I've seen" and "I want to also easily know which PRs belong to a stack". 2026-12-20: "I anyway thought the
 * grouping will be inside the existing groups".
 */
import { refOf } from "./forge";
import { english, type Tr } from "./i18n";
import { stackLabel } from "./stack-name";
import { SECTION_IDS, prKey, sortRows, type Inbox, type InboxPr, type Row, type Section } from "./pr-inbox";

/** The `prs_group` view choice's value that joins each stack's PRs inside their sections (absent: the flat list). */
export const GROUP_STACK = "stack";

/**
 * Group by stack (invariant 1101): every section as it is, the same PRs and counts, but each stack's PRs in one block,
 * head first, the block placed by its best PR under the section's own sort (ties by that PR's key, never the order
 * the read came in).
 */
export function connectStacks(inbox: Pick<Inbox, "sections" | "stacks">): Section[] {
  return inbox.sections.map(s => {
    const rows = sortRows(s.rows, s.sort, inbox.stacks, s.id, true);
    return rows.every((r, i) => r === s.rows[i]) ? s : { ...s, rows };
  });
}

/** Where else a stack's open PRs sit: each other built-in section that holds some, with their refs head first. */
export function stackElsewhere(sections: readonly Section[], section: string, stackId: string): { section: string; name: string; refs: string[] }[] {
  return sections.filter(s => s.id !== section && (SECTION_IDS as readonly string[]).includes(s.id)).flatMap(s => {
    const refs = s.rows.filter(r => r.stack?.id === stackId).map(r => refOf(r.pr.repo, r.pr.number));
    return refs.length ? [{ section: s.id, name: s.name, refs }] : [];
  });
}

/** The words for `stackElsewhere`: "#4102 in Returned to you · #4105, #4106 in Drafts". */
export function elsewhereWords(where: readonly { name: string; refs: readonly string[] }[], t: Tr = english): string {
  return where.map(w => t("prs.stack.elsewhereIn", { refs: w.refs.join(", "), section: w.name })).join(" · ");
}

/** The quiet cue on a block whose stack has PRs in other sections: "+1 in Returned to you", or "+3 elsewhere". */
export function elsewhereCue(where: readonly { name: string; refs: readonly string[] }[], t: Tr = english): string {
  const count = where.reduce((n, w) => n + w.refs.length, 0);
  if (!count) return "";
  return where.length === 1 ? t("prs.stack.moreIn", { count, section: where[0]!.name }) : t("prs.stack.moreElsewhere", { count });
}

/** A stack's counts, beside the Stack section's name in a PR's pane: "3 open", or "3 open, 2 merged". */
export function stackCounts(card: { open: number; merged: number }, t: Tr = english): string {
  return card.merged ? t("prs.stack.nameMerged", { open: card.open, merged: card.merged }) : t("prs.stack.name", { open: card.open });
}

/**
 * Where each stacked row joins its stack's rail. A row in a stack links up to the row drawn above it and down to the
 * row below when that row is in the same stack, so a stack kept whole in a section (head first) reads as one connected
 * run at a glance; a stacked row with no neighbour of its stack draws its node alone.
 */
export function railLinks(rows: readonly Pick<Row, "key" | "stack">[]): Map<string, { up: boolean; down: boolean }> {
  const out = new Map<string, { up: boolean; down: boolean }>();
  rows.forEach((r, i) => {
    if (!r.stack) return;
    const same = (o: Pick<Row, "stack"> | undefined) => !!o?.stack && o.stack.id === r.stack!.id;
    out.set(r.key, { up: same(rows[i - 1]), down: same(rows[i + 1]) });
  });
  return out;
}

/**
 * The tip on a row's stack place ("2/3"): where it sits in its stack, the base counted first, and its neighbours:
 * "2 of 3 open in a stack, counting from the base · on #N · under #M", then where its other PRs sit when some are in
 * other sections (`stackElsewhere`).
 */
export function stackTip(row: Pick<Row, "stack" | "pr">, stack: readonly InboxPr[], t: Tr = english, elsewhere: readonly { name: string; refs: readonly string[] }[] = []): string {
  if (!row.stack) return "";
  const open = stack.filter(p => p.state === "OPEN");
  const i = open.findIndex(p => prKey(p) === prKey(row.pr));
  const below = i > 0 ? open[i - 1]! : null; const above = i >= 0 && i < open.length - 1 ? open[i + 1]! : null;
  const merged = stack.length - open.length;
  return [
    t("prs.stack.tipName", { name: stackLabel(stack) }),
    t("prs.stack.tipAt", { at: row.stack.at, of: row.stack.of }),
    below ? t("prs.stack.tipOn", { ref: refOf(below.repo, below.number) }) : t("prs.stack.tipNextInto", { trunk: stack[0]!.baseRef }),
    above ? t("prs.stack.tipUnder", { ref: refOf(above.repo, above.number) }) : "",
    merged ? t("prs.stack.tipMerged", { count: merged }) : "",
    elsewhere.length ? t("prs.stack.tipAlso", { where: elsewhereWords(elsewhere, t) }) : "",
  ].filter(Boolean).join(" · ");
}
