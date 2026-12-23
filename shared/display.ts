import { defineSettings, settingsRpc } from "@getpaseo/plugin";
import { triageSettingsSchema } from "./issue-triage";
import { z } from "zod";
import { DEFAULT_SORT, isSortMode, SORT_MODES, type SortMode } from "./sort";
import { ACTIVE_WINDOWS, activeWindows, homeViewSchema, parseHomeView, type ActiveWindow, type HomeView, type Surface } from "./home-arrange";
import { DEFAULT_SEARCH_SHORTCUT, NEW_SHORTCUTS, SEARCH_SHORTCUTS } from "./search-key";
import { SAVED_FILES_VIEWS } from "./file-tree";
import { viewChoicesSchema } from "./view-choices";
import { lazySchema } from "./lazy-schema";
import { compareVersions, parseVersion } from "./version";
import { SPLIT_FIELDS, type SplitField } from "./split";

/** Home's right pane as a share of Home's width: the default and the range set_display and the divider accept. */
/**
 * AI priority (the ranker) on or off. Unset means the install's default (fresh-installs-start-ranker-off): a fresh
 * install starts with it off, since with only GitHub signed in it would run hourly on workdays with little to rank,
 * and an upgrade keeps what it had (on). An unknown install counts as an upgrade (invariant 7).
 */
/**
 * Trust bypass on or off (2.9, like AI priority): unset means the install's default. A fresh install starts off and
 * setup asks; an upgrade keeps it on, as it always was; an unknown install counts as an upgrade (invariant 7).
 */
export const trustBypassEnabled = (values: { enable_trust_bypass?: boolean } | null | undefined, install: "fresh" | "existing" | null | undefined): boolean =>
  values?.enable_trust_bypass ?? install !== "fresh";

/** The Follow-up sidebar row's switch: the 2.9 field, else its 2.8 name `showSidebar`, else on. */
export const followUpRowOn = (values: { enable_follow_up_sidebar_row?: boolean; showSidebar?: boolean } | null | undefined): boolean =>
  values?.enable_follow_up_sidebar_row ?? values?.showSidebar ?? true;
/**
 * The one-time move of `showSidebar` to `enable_follow_up_sidebar_row`: the patch to write, or null when there's nothing
 * to move. The value carries over; the old key is dropped on the write.
 */
export function followUpRowMigration<T extends { enable_follow_up_sidebar_row?: boolean; showSidebar?: boolean }>(values: T): T | null {
  if (values.showSidebar === undefined) return null;
  const { showSidebar, ...rest } = values;
  return { ...rest, enable_follow_up_sidebar_row: values.enable_follow_up_sidebar_row ?? showSidebar } as T;
}

/**
 * a-new-default-is-for-new-installs: the switches whose unset value depends on the install and that an update keeps on,
 * with the first version that started new installs with them off. Before it, unset was on everywhere.
 *
 * `enable_trust_bypass` is left out on purpose, don't add it: no update saves "on" for a switch that approves prompts for
 * the developer when they never chose it. On an install begun before 2.8.0 it reads off after the update; the worst case is
 * one more prompt, and one press turns it on.
 */
export const INSTALL_DEFAULTS = { enable_ranker: "2.7.0-beta.0" } as const;
/**
 * "fresh" is decided at an install's first start and never changes, so an install that began before one of these defaults
 * would lose the switch at its update. This keeps what it had: the values to save, and the earlier version that says so
 * (`VersionsStore.carried` notes it, so it happens once). With no readable earlier version nothing changes.
 */
export function keepInstallDefaults(values: Record<string, unknown>, install: "fresh" | "existing" | null, versions: { running?: unknown; previous?: unknown; carried?: unknown }): { values: Record<string, unknown>; from: string | null; /** The fields it saved. */ kept: string[] } {
  const kept: string[] = [];
  if (install !== "fresh") return { values, from: null, kept };
  // `running` is still the earlier version until this one is recorded.
  const earlier = [versions.running, versions.previous].filter((v): v is string => typeof v === "string" && v !== versions.carried && !!parseVersion(v));
  let from: string | null = null, next = values;
  for (const [field, since] of Object.entries(INSTALL_DEFAULTS)) {
    const before = earlier.find(v => compareVersions(v, since) < 0);
    if (!before) continue;
    from = before;
    if (next[field] === undefined) { next = { ...next, [field]: true }; kept.push(field); }
  }
  return { values: next, from, kept };
}

export const rankerEnabled = (values: { enable_ranker?: boolean } | null | undefined, install: "fresh" | "existing" | null | undefined): boolean =>
  values?.enable_ranker ?? install !== "fresh";

/** Display `sidebar_rows`: Follow-up's sidebar as one row (the default when unset) or four. */
export const SIDEBAR_ROWS = ["one", "four"] as const;
export type SidebarRows = (typeof SIDEBAR_ROWS)[number];

export const HOME_DETAIL_DEFAULT = 0.42;
export const [HOME_DETAIL_MIN, HOME_DETAIL_MAX] = SPLIT_FIELDS.home_detail_fraction;
/** Catch up's queue rail on desktop (side-panes-are-resizable): its share of the width. */
export const CATCH_UP_RAIL_DEFAULT = 0.28;
export const [CATCH_UP_RAIL_MIN, CATCH_UP_RAIL_MAX] = SPLIT_FIELDS.catch_up_rail_fraction;
/** A divider's share as a Display field (every-divider-is-saved): clamped to its range, optional with no default. */
const splitShare = (field: SplitField) => z.number().min(SPLIT_FIELDS[field][0]).max(SPLIT_FIELDS[field][1]).optional();

/** Where opening a workspace lands (Display `open_workspace_on`): its workspace view's tab, or its main agent's chat. */
export const OPEN_WORKSPACE_ON = ["view", "chat"] as const;
export type OpenWorkspaceOn = typeof OPEN_WORKSPACE_ON[number];
export const DEFAULT_OPEN_WORKSPACE_ON: OpenWorkspaceOn = "view";

/**
 * What Follow-up's button in a workspace's header opens (Display `header_button_opens`, invariant 352): the workspace
 * view as a tab in the main area ("view", the default when absent) or docked in the side panel beside the chat ("side").
 */
export const HEADER_BUTTON_OPENS = ["view", "side"] as const;
export type HeaderButtonOpens = typeof HEADER_BUTTON_OPENS[number];
export const DEFAULT_HEADER_BUTTON_OPENS: HeaderButtonOpens = "view";
/** The saved choice, or the default for unset or unknown (invariant 7). */
export const headerButtonOpens = (values: { header_button_opens?: unknown } | null | undefined): HeaderButtonOpens =>
  values?.header_button_opens === "side" ? "side" : DEFAULT_HEADER_BUTTON_OPENS;

/**
 * Where a picked row opens (Display `open_workspace_on`, invariant 135): a row with a workspace opens it on its
 * workspace view's tab (the default) or its agent's chat; Cmd/Ctrl-click opens the other one. A row with no workspace
 * opens its chat.
 */
export function rowOpens(row: { agentId: string | null; workspaceId: string | null }, setting: OpenWorkspaceOn | undefined, modified: boolean): "view" | "chat" | null {
  if (!row.workspaceId) return row.agentId ? "chat" : null;
  const want = setting ?? DEFAULT_OPEN_WORKSPACE_ON;
  const pick = modified ? (want === "view" ? "chat" : "view") : want;
  return pick === "chat" && !row.agentId ? "view" : pick;
}

/** One step of opening a picked row, in order (`rowOpenSteps`). */
export type OpenStep =
  | { kind: "agent"; agentId: string }
  | { kind: "workspace"; workspaceId: string }
  | { kind: "view"; workspaceId: string }
  | { kind: "side"; workspaceId: string };

/**
 * The steps that open a picked row (invariant 135), the one plan every surface runs: the workspace view's tab
 * (`workspace` then `view`), or the agent's chat with Follow-up docked in the side panel beside it (`agent` then
 * `side`; a phone has no side panel, and `dock` false, Display `enable_dock_beside_chat` off, opens the chat alone). 2.6.0-beta.11: the chat opens docked a tab instead of the side panel, or nothing.
 */
export function rowOpenSteps(row: { agentId: string | null; workspaceId: string | null }, setting: OpenWorkspaceOn | undefined, modified: boolean, compact: boolean, dock?: boolean): OpenStep[] {
  const opens = rowOpens(row, setting, modified);
  if (opens === "view" && row.workspaceId) return [{ kind: "workspace", workspaceId: row.workspaceId }, { kind: "view", workspaceId: row.workspaceId }];
  if (opens !== "chat" || !row.agentId) return [];
  const steps: OpenStep[] = [{ kind: "agent", agentId: row.agentId }];
  // Display enable_dock_beside_chat: off opens the chat alone. Unset or unknown docks (invariant 7).
  if (row.workspaceId && !compact && dock !== false) steps.push({ kind: "side", workspaceId: row.workspaceId });
  return steps;
}

export const displayPreferences = defineSettings({
  id: "display",
  scope: "host",
  version: 1,
  // Fields only ever gain defaults, so documents saved by older versions keep parsing unchanged.
  // 2.9: the Follow-up sidebar row's switch is `enable_follow_up_sidebar_row` (unset: on). `showSidebar` is its 2.8 name,
  // read once (`followUpRowOn`, `followUpRowMigration`) and still accepted by set_display for a release.
  schema: lazySchema(() => z.object({ enable_header_button: z.boolean().default(true), enable_follow_up_sidebar_row: z.boolean().optional(), showSidebar: z.boolean().optional(), enable_composer_pill: z.boolean().default(true),
    // Needs-you inbox (beta). Off means nothing flags and no pill or header item shows.
    enable_inbox: z.boolean().default(true),
    // 1.2.0-beta.1 removed "Show the sidebar item at zero" (enable_inbox_header_when_empty): the one Follow-up
    // item always shows and hides only its badge at zero. zod drops the old key on read, so saved documents parse.
    // D6: a merged or closed PR flags its agent at the lowest priority.
    enable_inbox_pr_closed: z.boolean().default(true),
    // R2: Claude Code root agents that end a turn without needs_you are asked once to state what you need.
    enable_brief_nudge: z.boolean().default(true),
    // 1.4.0-beta.0: the Overseer row on Home and its per-turn digest. Off never archives an existing Overseer.
    enable_overseer: z.boolean().default(true),
    // 1.4.0-beta.0: the ranker behind Home's Priority sort (Linear, Slack, GitHub reviews, the CPO's plan).
    // 2.7: no default here. Unset reads off on a fresh install and on for an upgrade (`rankerEnabled`); a value the
    // developer or an agent saved always wins.
    enable_ranker: z.boolean().optional(),
    // Approve prompts for agents with full access (trust bypass): a plain tool permission from an agent whose
    // current mode is bypassPermissions (Claude) or full-access (Codex) is approved automatically. Off restores the
    // prompt. 2.9: no default here. Unset reads off on a fresh install and on for an upgrade (`trustBypassEnabled`).
    enable_trust_bypass: z.boolean().optional(),
    // 2.1: Home's order (the sidebar view's too until 2.6, which gave it sidebar_sort), on the host so it follows the developer across
    // devices and set_display covers it. Absent until first chosen: the first client to load writes the order it kept
    // per device before (client/home-view.ts), then everyone reads it from here.
    home_sort: z.enum(SORT_MODES).optional(),
    // 2.6: the sidebar view's own order, so the sidebar can read Recent while Home reads Priority. Absent until the
    // first client reads it: that read copies home_sort into it once (`homeSortSync`), so nothing changes until the
    // developer changes one. Each surface's sort control writes only its own key.
    sidebar_sort: z.enum(SORT_MODES).optional(),
    // 2.7 (invariant 294): Display's Active filter, per surface like the sort: Home's (`home_active`) and the sidebar
    // view's (`sidebar_active`), each written only by its own surface's menu. Absent reads Any time on both.
    home_active: z.enum(ACTIVE_WINDOWS).optional(),
    sidebar_active: z.enum(ACTIVE_WINDOWS).optional(),
    // 2.6: one-time notices closed with Got it, once per host (Home's notice slot, shared/outside-run.ts runNotice):
    // notice key -> when. set_display merges it, so an agent's Got it keeps the others.
    notices_seen: z.record(z.string().min(1).max(60), z.string().max(40)).optional(),
    // 2.5: how Home and the sidebar view arrange their rows (shared/home-arrange.ts): Grouping, Title, Show, the Project
    // and Labels filters and Show background, the choices of Paseo's own sidebar menu. One value for both lists.
    home_view: homeViewSchema.optional(),
    // 2.1: the share of Home's width the right pane (the brief or the selected item) takes, set by dragging the divider
    // (client/split.tsx). A fraction, so it carries across window sizes; absent means HOME_DETAIL_DEFAULT.
    home_detail_fraction: splitShare("home_detail_fraction"),
    // 2.2: the share of Catch up's width its queue rail takes on desktop (client/catch-up.tsx, client/split.tsx).
    // Absent means CATCH_UP_RAIL_DEFAULT.
    catch_up_rail_fraction: splitShare("catch_up_rail_fraction"),
    // 2.10 (every-divider-is-saved): the Pull requests page's pane beside its list, and the workspace view's index
    // column (before, per device only). Absent means the divider's own default (`prPaneFraction`,
    // `indexDefaultFraction`), which follows the window's width.
    prs_pane_fraction: splitShare("prs_pane_fraction"),
    // The PR beside a review session's list. Absent: the list is 288 px (client/review-session.tsx).
    review_pane_fraction: splitShare("review_pane_fraction"),
    view_index_fraction: splitShare("view_index_fraction"),
    // 2.1: the key that opens Home with the cursor in its search from anywhere in Paseo (shared/search-key.ts).
    // Absent means DEFAULT_SEARCH_SHORTCUT (CmdShiftK or Ctrl+Shift+K); "none" turns it off.
    // The retired preset must not invalidate the entire saved Display document.
    search_shortcut: z.preprocess(value => value === "mod-slash" ? DEFAULT_SEARCH_SHORTCUT : value, z.enum(SEARCH_SHORTCUTS).optional()),
    /** New from anywhere (docs/dispatch.md); absent: CmdShiftN in Paseo's desktop app, CmdShiftO in a browser tab. */
    new_shortcut: z.enum(NEW_SHORTCUTS).optional(),
    // 2.4: the sidebar's New row (client/new-entry.tsx). Off removes the row; New stays on Home, in CmdK and on its key
    // (new-row-is-optional). Settings -> Dispatch and setup's tour show it; set_display sets it.
    enable_new_sidebar_row: z.boolean().default(true),
    // 2.8 (invariant 332): the sidebar's Catch up row (client/sidebar-rows.tsx). Off removes only the row, and the
    // Needs-you count moves back to Follow-up's row (invariant 333). Settings -> Display -> Sidebar.
    enable_catch_up_sidebar_row: z.boolean().default(true),
    // 2.7 (invariant 242, one-switch-per-big-feature, shared/features.mjs): Dispatch and Compass each have one switch,
    // at the top of their Settings tab. Off: none of the feature's background work, surfaces or tools; its settings and
    // records are kept. Set through follow.set-feature / set_feature (set_display takes them too).
    enable_dispatch: z.boolean().default(true),
    enable_compass: z.boolean().default(true),
    // 2.8 (docs/prs.md#where-it-lives): the Pull requests page is a feature with one switch (shared/features.mjs `prs`),
    // and its sidebar row has its own, like Dispatch's (enable_new_sidebar_row). Both default on.
    enable_prs: z.boolean().default(true),
    enable_prs_sidebar_row: z.boolean().default(true),
    // 2.9 (invariant 1012): Issue triage, the Pull requests page's Issues tab, is off by default (shared/features.mjs
    // `issues`), and its settings (repositories, what the queue holds, labels, which decisions show, look-alikes) are
    // the developer's own, saved here so every device and agent reads the same (set_display takes them).
    enable_issues: z.boolean().default(false),
    issue_triage: triageSettingsSchema.optional(),
    // 2.10 (shared/features.mjs `slack`): the Assistant on Slack, off by default. Per machine: the line's tokens are
    // kept on the host that connected it, so the switch is never copied to another host. No schema default (invariant
    // 1107): unset reads off through `featureOn("slack", ...)`, and only the developer's choice is ever stored.
    enable_slack: z.boolean().optional(),
    // 2.9 (one-sidebar-row): one sidebar row instead of four. Follow-up's own row carries a button for each other row
    // that is on (Dispatch, Catch up, Pull requests) and Settings; the other rows are not registered. 2.9.1: one row is
    // the default, so no default here (invariant 1107, `display-defaults-stay-unset`): unset reads "one" (`oneRowOn`), and
    // only the developer's choice is ever stored. 2.9.0's `enable_one_sidebar_row` had `.default(false)`, which Paseo
    // wrote to disk on any Display save, chosen or not; it is no longer a key, so zod drops it on read.
    sidebar_rows: z.enum(SIDEBAR_ROWS).optional(),
    // 2.8 (invariant 434): how the Pull requests pane lists a PR's changed files, "list" (the default when absent) or
    // "tree" (folders that fold). Its List / Tree switch writes it; set_display sets it.
    prs_files_view: z.enum(SAVED_FILES_VIEWS).optional(),
    // 2.10 (a-pr-opens-beside-its-context): a PR pressed anywhere in Follow-up opens beside the view it was pressed in.
    // No schema default (invariant 1107): unset reads off (`prBesideOn`), and a PR link opens its page (invariant 462).
    enable_pr_beside: z.boolean().optional(),
    // 2.9 (invariant 500): the view choices made on Follow-up's pages (the Pull requests page's repository and tab, PR
    // stats' period and sort, Follow-up activity's period), so a reload, an update or another device keeps them
    // (shared/view-choices.ts). A link's params never write here. set_display merges it; null forgets one.
    view_choices: viewChoicesSchema.optional(),
    // 2.x (invariant 135): what opening a workspace from Follow-up's sidebar list (and Home's Open) shows: its
    // workspace view as a tab in the main area ("view", the default when absent) or its main agent's chat ("chat").
    open_workspace_on: z.enum(OPEN_WORKSPACE_ON).optional(),
    // 2.8 (invariant 352): what the workspace header's Follow-up button opens: the workspace view's tab ("view", the
    // default when absent) or the side panel ("side"). A second press toggles it (shared/header-press.ts).
    header_button_opens: z.enum(HEADER_BUTTON_OPENS).optional(),
    // 2.6 (settings-turn-features-off): every chat Follow-up opens (a row, Home's Enter, Open chat) docks Follow-up in
    // the side panel beside it; off opens the chat alone.
    enable_dock_beside_chat: z.boolean().default(true),
    // 2.6: agents show their work as cards in the workspace view (show_card). Off: no agent is offered show_card or told
    // about it, and no card is drawn; the cards stay saved and come back when it's on.
    enable_cards: z.boolean().default(true),
    // 2.6: a question the developer asks in an agent's chat lands in Your questions (note_question). Off: no agent is
    // offered note_question or told about it. Asking from the panel, Home or /ask still works.
    enable_chat_questions: z.boolean().default(true),
    // 2.7 (off-means-fully-off): the Summary, one sentence under each workspace's title written by a small model. Off:
    // no Summary job runs (on open, ahead of time or on Rewrite), none is drawn and none reaches an agent or a job.
    enable_summaries: z.boolean().default(true),
    // 2.7 (off-means-fully-off): Follow-up's cards in agents' chats: the card at the end of a turn saying what the agent
    // needs, and the cards for repairs, answers, Done, created agents and Follow-up's tool rows. Off: the worker appends
    // no card to any chat and the client draws Paseo's own rows; Needs you, Home and the pill still show everything.
    enable_chat_cards: z.boolean().default(true),
    // 2.7.0 (invariant 220, new-view-is-an-opt-in-beta): the new workspace view, the index and reader
    // (client/view-r.tsx), as a beta. Off, the default: the previous view. A key of its own on purpose: the 2.7 betas
    // stored `enable_new_workspace_view` (false when never touched) and then `use_previous_workspace_view` (false when
    // never touched, meaning the new view), so neither stored value tells a choice apart. zod drops both on read.
    enable_workspace_view_beta: z.boolean().default(false),
    // Follow-up's own language (invariant 199, shared/i18n.ts): "app" (Same as Paseo, also what unset means) or a
    // language Follow-up ships. Any string parses, so a language a later version stops shipping never invalidates the
    // document; it reads as English key by key. set_display accepts only shipped ones (isLanguageChoice).
    language: z.string().min(1).max(35).optional(),
    // 2.9 (invariant 801): an agent's use_sidebar_view, when and who. Open clients on Paseo 0.21+ switch Follow-up's
    // sidebar view on once each (`sidebarRequestDue`, shared/sidebar-setup.ts); set_display refuses it.
    // `view: "default"` asks for Paseo's own sidebar instead; absent is Follow-up's view, as before.
    sidebar_view_request: z.object({ at: z.string().max(40), by: z.string().max(120), view: z.enum(["follow-up", "default"]).optional() }).optional() })),
});

/**
 * Whether the workspace view draws as the index and reader (invariant 220): only while Display
 * `enable_workspace_view_beta` is on. Unknown (not read yet, unreadable) is the default, the previous view
 * (invariant 7). The 2.7 betas' `enable_new_workspace_view` and `use_previous_workspace_view` are never read.
 */
export const newViewOn = (values: { enable_workspace_view_beta?: unknown } | null | undefined): boolean =>
  values?.enable_workspace_view_beta === true;

/** Whether one PR opens beside the view that named it (`a-pr-opens-beside-its-context`): only once chosen; unset or unknown is off. */
export const prBesideOn = (values: { enable_pr_beside?: unknown } | null | undefined): boolean => values?.enable_pr_beside === true;

/** Every Display key, set or not: what set_display accepts. The schema's keys, written out so importing builds no
 * schema (invariant 894; a test checks they match). */
export const DISPLAY_KEYS: readonly string[] = [
  "enable_header_button", "enable_follow_up_sidebar_row", "showSidebar", "enable_composer_pill", "enable_inbox",
  "enable_inbox_pr_closed", "enable_brief_nudge", "enable_overseer", "enable_ranker", "enable_trust_bypass",
  "home_sort", "sidebar_sort", "home_active", "sidebar_active", "notices_seen", "home_view", "home_detail_fraction",
  "catch_up_rail_fraction", "prs_pane_fraction", "review_pane_fraction", "view_index_fraction", "search_shortcut", "new_shortcut", "enable_new_sidebar_row",
  "enable_catch_up_sidebar_row", "enable_dispatch", "enable_compass", "enable_prs", "enable_prs_sidebar_row", "enable_issues", "issue_triage", "enable_slack",
  "sidebar_rows", "prs_files_view", "enable_pr_beside", "view_choices", "open_workspace_on", "header_button_opens", "enable_dock_beside_chat",
  "enable_cards", "enable_chat_questions", "enable_summaries", "enable_chat_cards", "enable_workspace_view_beta",
  "language", "sidebar_view_request",
];

export const displayRpc = settingsRpc(displayPreferences.id);

/** Anything that calls plugin RPCs (the client context; a fake in tests). */
export type DisplayClient = { rpc: (contract: never, input: never) => Promise<unknown> };

/**
 * Merges `patch` into the Display document, re-reading once when another write got there first. Every client write
 * of a Display field goes through here (Home's order, Home's pane width), so one never drops another's field.
 * True when it saved.
 */
export async function writeDisplay(client: DisplayClient, patch: Record<string, unknown> | ((values: Record<string, unknown>) => Record<string, unknown>)): Promise<boolean> {
  const call = (contract: unknown, input: unknown) => client.rpc(contract as never, input as never);
  for (let attempt = 0; attempt < 2; attempt++) {
    const doc = await call(displayRpc.read, {}) as { status: string; revision: string; values: unknown };
    if (doc.status !== "ready") return false;
    const values = (doc.values ?? {}) as Record<string, unknown>;
    const out = await call(displayRpc.write, { revision: doc.revision, values: { ...values, ...(typeof patch === "function" ? patch(values) : patch) } }) as { status: string };
    if (out.status !== "conflict") return out.status === "saved";
  }
  return false;
}

/**
 * The patch that saves one surface's order and leaves the other's where the developer sees it: the other key is
 * written too when it isn't stored yet (with what that surface shows now), so a change on Home never moves a sidebar
 * still reading Home's order, and the other way round.
 */
export function sortPatch(surface: "home" | "sidebar", next: SortMode, shown: { home: SortMode; sidebar: SortMode }) {
  return (values: Record<string, unknown>): Record<string, unknown> => surface === "home"
    ? { home_sort: next, ...(isSortMode(values.sidebar_sort) ? {} : { sidebar_sort: shown.sidebar }) }
    : { sidebar_sort: next, ...(isSortMode(values.home_sort) ? {} : { home_sort: shown.home }) };
}

type SortSlot = { current: () => SortMode; adopt: (sort: SortMode) => void };
/**
 * Home's and the sidebar view's orders against the Display settings `home_sort` and `sidebar_sort`. `read` takes the
 * host's orders (true when it changed this device's); with no `home_sort` stored yet, this device's old per-device
 * choice becomes everyone's, once; with `home_sort` and no `sidebar_sort`, the sidebar's is seeded from Home's, once
 * (2.6: nothing changes until the developer changes one). `write` saves Home's order, `writeSidebar` the sidebar's,
 * each re-reading once when another write got there first.
 */
export function homeSortSync(client: DisplayClient, current: () => SortMode, adopt: (sort: SortMode) => void, view?: { current: () => HomeView; adopt: (v: HomeView) => void }, sidebar?: SortSlot, active?: { current: () => Record<Surface, ActiveWindow>; adopt: (w: Record<Surface, ActiveWindow>) => void }) {
  const call = (contract: unknown, input: unknown) => client.rpc(contract as never, input as never);
  const shown = () => ({ home: current(), sidebar: sidebar?.current() ?? current() });
  const write = async (next: SortMode) => { await writeDisplay(client, sortPatch("home", next, shown())); };
  const writeSidebar = async (next: SortMode) => { await writeDisplay(client, sortPatch("sidebar", next, shown())); };
  /** Applies a Display document (read, or pushed by follow.display-feed): true when this device's orders or view changed. */
  const apply = async (doc: { status: string; values?: unknown }): Promise<boolean> => {
    if (doc.status !== "ready") return false;
    const values = doc.values as { home_sort?: unknown; sidebar_sort?: unknown; home_view?: unknown };
    let stored = values.home_sort, storedSidebar = values.sidebar_sort;
    let storedView = values.home_view === undefined ? undefined : parseHomeView(values.home_view);
    // "By project" was a sort until 2.5; it is Grouping > Project now, with Priority inside each project.
    const legacy = legacyProjectSort(values);
    if (legacy) { stored = legacy.home_sort; storedSidebar = legacy.sidebar_sort ?? storedSidebar; storedView = legacy.home_view; await writeDisplay(client, legacy); }
    let changed = false;
    // Each surface's Active filter (invariant 294): adopted as stored; neither is seeded from the other.
    if (active) { const stored = activeWindows(values as Record<string, unknown>), was = active.current(); if (stored.home !== was.home || stored.sidebar !== was.sidebar) { active.adopt(stored); changed = true; } }
    if (view && storedView && JSON.stringify(storedView) !== JSON.stringify(view.current())) { view.adopt(storedView); changed = true; }
    if (!isSortMode(stored)) {
      if (current() !== DEFAULT_SORT) await writeDisplay(client, { home_sort: current(), sidebar_sort: current() });
      return changed;
    }
    // 2.6's one-time seed: the sidebar keeps reading what it read before, now as its own setting.
    if (!isSortMode(storedSidebar)) { storedSidebar = stored; await writeDisplay(client, values => isSortMode(values.sidebar_sort) ? {} : { sidebar_sort: isSortMode(values.home_sort) ? values.home_sort : stored }); }
    changed = changed || stored !== current();
    adopt(stored);
    if (sidebar && isSortMode(storedSidebar)) { changed = changed || storedSidebar !== sidebar.current(); sidebar.adopt(storedSidebar); }
    return changed;
  };
  const read = async (): Promise<boolean> => apply(await call(displayRpc.read, {}) as { status: string; values: unknown });
  return { read, write, writeSidebar, apply };
}

/** A saved `home_sort: "project"` (before 2.5) as the patch that replaces it: Grouping > Project, Priority inside. */
export function legacyProjectSort(values: { home_sort?: unknown; sidebar_sort?: unknown; home_view?: unknown }): { home_sort: SortMode; sidebar_sort?: SortMode; home_view: HomeView } | null {
  if (values.home_sort !== "project") return null;
  return { home_sort: DEFAULT_SORT, ...(values.sidebar_sort === "project" ? { sidebar_sort: DEFAULT_SORT } : {}), home_view: { ...parseHomeView(values.home_view), grouping: "project" } };
}

/**
 * "Ask agents what they need from you" (enable_brief_nudge), the one copy Settings and setup show. What it costs, as
 * a turn end works since #495: a turn that made its turn-end calls gets nothing; one that skipped needs_you is asked
 * once. Claude Code continues that turn (a reminder, never an error row), Codex's Stop hook asks before it stops, and
 * other providers get one queued message after a turn the developer started (server/turn-end.ts).
 */
/** Setup's one-sentence version: the cost, without the per-provider detail Settings gives (BRIEF_NUDGE_HINT). */
export const BRIEF_NUDGE_SETUP_HINT = "When an agent ends a turn without saying what it needs from you, Follow-up asks it once: one extra short turn, only then.";
