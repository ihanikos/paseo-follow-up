// The Pull requests pane's changed files as a tree or a list (invariant 434, `pr-files-tree-and-highlight`).
import { compareText } from "./kept-intl";
import type { PrFile } from "./pr-inbox";
import { mergeViewChoices, viewChoice } from "./view-choices";

/** How the pane lists a PR's changed files: one flat list (the default), folders that fold, or every diff under the last with the tree beside them (client/pr-files-all.tsx). */
export const FILES_VIEWS = ["list", "tree", "all"] as const;
/**
 * What Display `prs_files_view` holds. 2.11 refuses the whole Display document over a value it doesn't know there, so a
 * host still on it would take none of the developer's settings: All is the view choice `prs_files`, which it drops.
 */
export const SAVED_FILES_VIEWS = ["list", "tree"] as const;
export type FilesView = typeof FILES_VIEWS[number];
export const DEFAULT_FILES_VIEW: FilesView = "list";
/** Unset or unreadable reads the list (invariant 7). */
export const filesView = (display: { prs_files_view?: unknown; view_choices?: unknown } | null | undefined): FilesView => viewChoice(display, "prs_files") ? "all" : display?.prs_files_view === "tree" ? "tree" : "list";
/** What picking `v` writes into Display; All leaves the list or tree under it as it was. */
export const filesViewPatch = (v: FilesView) => (display: Record<string, unknown>) => ({ ...(v === "all" ? {} : { prs_files_view: v }), view_choices: mergeViewChoices(display.view_choices, { prs_files: v === "all" ? v : null }) });
/** The file filter shows from this many changed files: fewer read at a glance. */
export const FILTER_FROM = 4;

/** One row of the tree: a folder (a chain of single-child folders is one row, `a/b/c`) or a file, at a depth. */
export type TreeRow =
  | { kind: "folder"; path: string; label: string; depth: number; additions: number; deletions: number; files: number }
  | { kind: "file"; path: string; label: string; depth: number; file: PrFile };

type Node = { name: string; path: string; folders: Map<string, Node>; files: PrFile[] };

/**
 * Whether a file matches the filter: every word of the query is in its path, ignoring case. A word with a slash matches
 * across folders as typed (`client/pr` finds `client/pr-detail.tsx`).
 */
export function fileMatches(path: string, query: string): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const p = path.toLowerCase();
  return words.every(w => p.includes(w));
}

export const filterFiles = (files: PrFile[], query: string): PrFile[] => query.trim() ? files.filter(f => fileMatches(f.path, query)) : files;

/**
 * The files as tree rows, depth first: in each folder its folders first, then its files, each by name (GitHub's and
 * Graphite's order). A folder holding only one folder and no file folds into it (`a/b/c` is one row). A folder in
 * `closed` shows without what it holds; the filter keeps only the folders of files that match, and opens them.
 */
export function fileTree(files: PrFile[], closed: ReadonlySet<string> = new Set(), query = ""): TreeRow[] {
  const typed = !!query.trim();
  const root: Node = { name: "", path: "", folders: new Map(), files: [] };
  for (const f of filterFiles(files, query)) {
    const parts = f.path.split("/").filter(Boolean);
    let at = root;
    for (const part of parts.slice(0, -1)) {
      const path = at.path ? `${at.path}/${part}` : part;
      let next = at.folders.get(part);
      if (!next) { next = { name: part, path, folders: new Map(), files: [] }; at.folders.set(part, next); }
      at = next;
    }
    at.files.push(f);
  }
  const rows: TreeRow[] = [];
  const byName = (a: string, b: string) => compareText(a, b, "en", { sensitivity: "base", numeric: true });
  const totals = (n: Node): { additions: number; deletions: number; files: number } => {
    let additions = 0, deletions = 0, count = 0;
    for (const f of n.files) { additions += f.additions; deletions += f.deletions; count++; }
    for (const sub of n.folders.values()) { const t = totals(sub); additions += t.additions; deletions += t.deletions; count += t.files; }
    return { additions, deletions, files: count };
  };
  const walk = (n: Node, depth: number) => {
    for (const name of [...n.folders.keys()].sort(byName)) {
      let folder = n.folders.get(name)!;
      let label = folder.name;
      while (folder.files.length === 0 && folder.folders.size === 1) {
        const only = [...folder.folders.values()][0]!;
        label = `${label}/${only.name}`; folder = only;
      }
      rows.push({ kind: "folder", path: folder.path, label, depth, ...totals(folder) });
      if (typed || !closed.has(folder.path)) walk(folder, depth + 1);
    }
    for (const f of [...n.files].sort((a, b) => byName(a.path, b.path))) rows.push({ kind: "file", path: f.path, label: f.path.slice(f.path.lastIndexOf("/") + 1), depth, file: f });
  };
  walk(root, 0);
  return rows;
}
