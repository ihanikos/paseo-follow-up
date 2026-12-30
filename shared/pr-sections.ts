import { CUSTOM_MAX, SECTION_NAMES, SORT_KEYS, sortName, customSectionSchema, prSectionsSchema, type CustomSection, type PrSections, type Section, type SectionPref, type SortKey } from "./pr-inbox";
import type { RowMenuItem } from "./row-menu";

/**
 * The Pull requests page's own section settings (invariant 375, `prs-sections-on-the-page`): Add section, and each
 * card's gear (Sort, Start folded, Hide; for a custom one Rename, Edit filter, Move up/down, Delete). Pure, so the page,
 * `follow.set-pr-sections` (which `set_pr_sections` runs) and the tests share one set of rules. Every edit is a whole
 * new `PrSections` value: the page sends it, and an agent sends the same value with plan → confirm.
 */

export type SectionOp =
  | { op: "add"; name: string; filter: string }
  | { op: "edit"; id: string; name?: string; filter?: string }
  | { op: "move"; id: string; by: -1 | 1 }
  | { op: "delete"; id: string }
  | { op: "pref"; id: string; patch: SectionPref };

/** Qualifiers that can't match beside FILTER_BASE, with the plain reason. */
const NEVER: [RegExp, string][] = [
  [/(^|\s)is:(closed|merged|unmerged)\b/i, "Sections list open pull requests, so is:closed or is:merged never matches."],
  [/(^|\s)(is|type):issue\b/i, "Sections list pull requests, so is:issue never matches."],
  [/(^|\s)state:closed\b/i, "Sections list open pull requests, so state:closed never matches."],
];

const norm = (s: string) => s.trim().replace(/\s+/g, " ");

/** Whether a name and filter can be saved, with the reason in plain words when not. `id`: the section being edited. */
export function checkSection(s: PrSections, input: { name: string; filter: string }, id?: string): { ok: true; name: string; filter: string } | { ok: false; field: "name" | "filter"; why: string } {
  const name = norm(input.name); const filter = norm(input.filter);
  if (!name) return { ok: false, field: "name", why: "Give the section a name." };
  if (name.length > 40) return { ok: false, field: "name", why: "Keep the name to 40 characters." };
  const taken = [...Object.values(SECTION_NAMES), ...s.custom.filter(c => c.id !== id).map(c => c.name)];
  if (taken.some(t => t.toLowerCase() === name.toLowerCase())) return { ok: false, field: "name", why: `There's already a section called ${name}.` };
  if (!filter) return { ok: false, field: "filter", why: "Add a filter, such as label:billing or author:dana." };
  if (filter.length > 200) return { ok: false, field: "filter", why: "Keep the filter to 200 characters." };
  for (const [re, why] of NEVER) if (re.test(filter)) return { ok: false, field: "filter", why };
  return { ok: true, name, filter };
}

/** A new section's id: its name in lowercase words, made unique ("billing", "billing-2"). */
export function sectionId(name: string, taken: readonly string[]): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 20) || "section";
  let id = base; let n = 2;
  while (taken.includes(id)) id = `${base}-${n++}`;
  return id;
}

/** The page's id for a custom section's card (its prefs key too). */
export const cardId = (id: string) => `custom:${id}`;

/**
 * One edit, as the new whole value. Throws with the plain reason when the edit can't be made (the page shows it under
 * the field; `follow.set-pr-sections` refuses an agent the same way through `checkSections`).
 */
export function applySectionOp(s: PrSections, op: SectionOp): PrSections {
  const find = (id: string) => { const i = s.custom.findIndex(c => c.id === id); if (i < 0) throw new Error("That section isn't there any more."); return i; };
  switch (op.op) {
    case "add": {
      if (s.custom.length >= CUSTOM_MAX) throw new Error(`You have ${CUSTOM_MAX} sections of your own, the most the page keeps. Delete one first.`);
      const c = checkSection(s, op); if (!c.ok) throw new Error(c.why);
      return { ...s, custom: [...s.custom, { id: sectionId(c.name, s.custom.map(x => x.id)), name: c.name, filter: c.filter }] };
    }
    case "edit": {
      const i = find(op.id); const was = s.custom[i]!;
      const c = checkSection(s, { name: op.name ?? was.name, filter: op.filter ?? was.filter }, op.id); if (!c.ok) throw new Error(c.why);
      const custom = [...s.custom]; custom[i] = { ...was, name: c.name, filter: c.filter };
      return { ...s, custom };
    }
    case "move": {
      const i = find(op.id); const j = i + op.by;
      if (j < 0 || j >= s.custom.length) return s;
      const custom = [...s.custom]; [custom[i], custom[j]] = [custom[j]!, custom[i]!];
      return { ...s, custom };
    }
    case "delete": {
      find(op.id);
      const prefs = { ...s.prefs }; delete prefs[cardId(op.id)];
      return { custom: s.custom.filter(c => c.id !== op.id), prefs };
    }
    case "pref": return { ...s, prefs: { ...s.prefs, [op.id]: { ...s.prefs[op.id], ...op.patch } } };
  }
}

/**
 * The server's check on a whole value (the page's and an agent's): the schema, unique ids, and each custom section
 * passing `checkSection` against the others. Returns the value with names and filters trimmed.
 */
export function checkSections(next: PrSections): PrSections {
  const parsed = prSectionsSchema.parse(next);
  const ids = parsed.custom.map(c => c.id);
  if (new Set(ids).size !== ids.length) throw new Error("Two custom sections have the same id.");
  const custom: CustomSection[] = [];
  for (const c of parsed.custom) {
    const ok = checkSection({ ...parsed, custom: parsed.custom }, c, c.id);
    if (!ok.ok) throw new Error(`${c.name}: ${ok.why}`);
    custom.push(customSectionSchema.parse({ id: c.id, name: ok.name, filter: ok.filter }));
  }
  return { custom, prefs: parsed.prefs };
}

/** The gear's actions; each has a ROW_ACTIONS entry naming `set_pr_sections`. */
export const SECTION_MENU_ACTIONS = ["section_sort", "section_fold", "section_hide", "section_rename", "section_filter", "section_move", "section_delete"] as const;

/**
 * A section card's gear menu. Sort lists the four orders (the current one checked); Start folded / Start open and Hide
 * are every section's; Rename…, Edit filter…, Move up, Move down (only where it can move) and Delete are a custom one's.
 */
/** Under a custom section's Edit filter…: its PRs keep their built-in sections (invariant 379). */
export const ALSO_ABOVE = "its PRs also show in the sections above";
export function sectionMenu(section: Pick<Section, "id" | "name" | "sort" | "folded" | "custom">, place: { index: number; of: number } | null): RowMenuItem[] {
  const sorts: RowMenuItem[] = SORT_KEYS.map((k: SortKey) => ({ key: `sort:${k}`, action: "section_sort", label: sortName(k, section.id), icon: "ArrowDownWideNarrow", arg: k, ...(k === section.sort ? { current: true } : {}) }));
  const items: RowMenuItem[] = [
    { key: "sort", action: "section_sort", label: "Sort", icon: "ArrowDownWideNarrow", hint: sortName(section.sort, section.id), children: sorts },
    section.folded
      ? { key: "fold", action: "section_fold", label: "Start open", icon: "ChevronDown", arg: "open" }
      : { key: "fold", action: "section_fold", label: "Start folded", icon: "ChevronRight", arg: "folded" },
    { key: "hide", action: "section_hide", label: "Hide", icon: "EyeOff", hint: "Bring it back from the sections list" },
  ];
  if (!section.custom) return items;
  items.push(
    { key: "rename", action: "section_rename", label: "Rename…", icon: "Pencil" },
    // The hint says what the filter is and that its PRs stay in their built-in sections too (invariant 379).
    { key: "filter", action: "section_filter", label: "Edit filter…", icon: "Filter", hint: `${section.custom.filter} · ${ALSO_ABOVE}` },
  );
  if (place && place.index > 0) items.push({ key: "up", action: "section_move", label: "Move up", icon: "ArrowUp", arg: "-1" });
  if (place && place.index < place.of - 1) items.push({ key: "down", action: "section_move", label: "Move down", icon: "ArrowDown", arg: "1" });
  items.push({ key: "delete", action: "section_delete", label: "Delete", icon: "Trash2", confirm: `Delete ${section.name}?\nIts name and filter go. Your pull requests stay as they are.` });
  return items;
}

/**
 * A custom section's words. Its filter is GitHub search, whatever else the page lists, so these name GitHub on
 * purpose (the page's other copy takes the page's noun).
 */
export const SECTION_WORDS = {
  refused: "GitHub couldn't search this filter",
  reading: (filter: string) => `Searching GitHub for ${filter}…`,
  none: (filter: string) => `None of your open GitHub pull requests match ${filter}.`,
  filterLabel: "Filter, in GitHub's search words",
  filterHelp: "GitHub's search words, such as author:dana, base:release or label:billing. The section shows your open pull requests that match.",
  githubOnly: "This searches GitHub only, so GitLab merge requests never show in it.",
  example: ["repo:example/app label:billing", "label:billing"],
};

/** Whether a sections change gives a search something new to find: a custom section added, removed or refiltered. */
export function filtersChanged(before: PrSections, after: PrSections): boolean {
  return JSON.stringify(before.custom) !== JSON.stringify(after.custom);
}
/** What a section's count shows: its number, "reading" while its search hasn't run yet (never an empty 0), or "refused". */
export function sectionTally(s: { count: number; reading?: boolean; filterError?: string }): number | "reading" | "refused" {
  return s.filterError ? "refused" : s.reading ? "reading" : s.count;
}
