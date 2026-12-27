import { builtinAction, type DispatchAction } from "./dispatch";
import { ACTION_KEYS, actionIcon, type ActionKey } from "./new-view";

/**
 * Settings → Dispatch (client/new-settings.tsx): what each row says, kept pure so the screen and its tests agree.
 * Every change goes through the RPCs the agent tools run (set_dispatch_actions, set_dispatch_settings).
 */

export type ActionRowModel = {
  id: string;
  name: string;
  description: string;
  icon: string;
  hidden: boolean;
  /** "⌘↵" / "⌥↵" / "⌥⇧↵": the first three shown for an issue, the chords Dispatch gives them. */
  key: ActionKey | null;
  /** Where it shows besides issues, links and words: "PRs only" or "Issues and PRs". */
  scope: string | null;
  /** "Edited", "Added by an agent", "Added": null for an untouched built-in. */
  origin: string | null;
  canReset: boolean;
  canDelete: boolean;
  first: boolean;
  last: boolean;
};

/** A built-in whose saved copy differs from the shipped one in anything but Show/Hide. */
export function isEdited(a: DispatchAction): boolean {
  if (!a.builtin) return false;
  const { hidden: _h, by: _b, ...mine } = a;
  const { hidden: _h2, by: _b2, ...shipped } = builtinAction(a.builtin);
  return JSON.stringify(mine) !== JSON.stringify({ ...shipped, builtin: a.builtin });
}

export function actionRows(actions: readonly DispatchAction[]): ActionRowModel[] {
  // The keys follow Dispatch's own order: the first three shown for an issue.
  const issueShown = actions.filter(a => !a.hidden && a.appliesTo.includes("issue")).map(a => a.id);
  return actions.map((a, i) => ({
    id: a.id, name: a.name, description: a.description, icon: actionIcon(a.icon), hidden: a.hidden,
    key: ACTION_KEYS[issueShown.indexOf(a.id)] ?? null,
    scope: a.appliesTo.includes("pr") ? a.appliesTo.includes("issue") ? "Issues and PRs" : "PRs only" : null,
    origin: a.builtin ? isEdited(a) ? "Edited" : null : a.by?.startsWith("agent:") ? "Added by an agent" : "Added",
    canReset: !!a.builtin && isEdited(a), canDelete: !a.builtin,
    first: i === 0, last: i === actions.length - 1,
  }));
}

export type SettingsView = {
  rules: { team: string; projectId: string; project: string | null }[];
  bases: { projectId: string; project: string | null; base: string }[];
  noTeam: "last" | "ask";
  lastProjectId: string | null;
  learned: Record<string, Record<string, number>>;
  projects: { id: string; name: string; repo: string | null; worktree: boolean }[];
};

/**
 * Where a row dragged `by` pixels lands among rows of these heights: the place whose top, with the others closed up
 * around it, is nearest to where the row now is. An open row is taller than the rest, whether it is the one dragged or
 * one on the way.
 */
export function dropPlace(heights: readonly number[], from: number, by: number): number {
  const others = heights.filter((_, i) => i !== from);
  const at = heights.slice(0, from).reduce((a, b) => a + b, 0) + by;
  let top = 0, best = 0, near = Infinity;
  for (let place = 0; place <= others.length; place++) {
    const off = Math.abs(top - at);
    if (off < near || (off === near && place === from)) { near = off; best = place; }
    top += others[place] ?? 0;
  }
  return best;
}

/** Projects as a list names them: two of one name are told apart by their repository, two of one repository by their id. */
export function projectLabels<P extends { id: string; name: string; repo: string | null }>(projects: readonly P[]): Map<string, string> {
  return new Map(projects.map(p => {
    const same = projects.filter(x => x !== p && x.name === p.name);
    const more = !same.length ? null : !p.repo ? p.id : same.some(x => x.repo === p.repo) ? `${p.repo}, ${p.id}` : p.repo;
    return [p.id, more ? `${p.name} (${more})` : p.name];
  }));
}

/** Teams whose past work points at one project but have no rule: "Make it a rule" offers each. */
export function learnedTeams(view: SettingsView, minCount = 2): { team: string; projectId: string; project: string; count: number }[] {
  const ruled = new Set(view.rules.map(r => r.team));
  return Object.entries(view.learned).flatMap(([team, counts]) => {
    if (ruled.has(team)) return [];
    const [top] = Object.entries(counts).sort((a, b) => b[1] - a[1]);
    const project = top && view.projects.find(p => p.id === top[0]);
    return top && project && top[1] >= minCount ? [{ team, projectId: top[0], project: project.name, count: top[1] }] : [];
  }).sort((a, b) => b.count - a.count || a.team.localeCompare(b.team));
}

/** A team key as New stores it: Linear's upper-case prefix, letters and digits. */
export const teamKey = (raw: string) => raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 30);

/** The category's one line: "5 actions shown · 2 team rules · 1 base". */
export function newWorkSummary(actions: readonly DispatchAction[] | null, view: SettingsView | null): string | null {
  if (!actions && !view) return null;
  const parts: string[] = [];
  if (actions) parts.push(`${actions.filter(a => !a.hidden).length} action${actions.filter(a => !a.hidden).length === 1 ? "" : "s"} shown`);
  if (view) {
    parts.push(view.rules.length ? `${view.rules.length} team rule${view.rules.length === 1 ? "" : "s"}` : "No team rules");
    if (view.bases.length) parts.push(`${view.bases.length} base${view.bases.length === 1 ? "" : "s"}`);
  }
  return parts.join(" · ");
}
