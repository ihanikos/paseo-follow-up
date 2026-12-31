import { z } from "zod";
import { lazySchema } from "./lazy-schema";
import { NEW_NAME, NEW_OF } from "./new-name";
import { english, type TextKey, type Tr } from "./i18n";

/**
 * your-settings-are-the-same-on-every-host (AGENTS.md invariant 481). With Follow-up on two hosts or more, the
 * developer's settings are the same on every host, automatically: no Sync button. Workers never reach each other (only
 * the app sees every host), so each worker stamps its own fields when they change (`{ at, host }`, kept beside the
 * values in `settings-sync.json`), and the app, whenever it sees two copies, writes each field's newest value to the
 * copies that differ (`planCatchUp`). Fields saved before any stamp existed have none; when two hosts meet with such
 * fields set differently, nothing is copied until the developer (or an agent, `use_host_settings`) picks a host once
 * (`firstMeeting`). A copy without the sync contract (an older Follow-up) is never written.
 *
 * Every stored settings field has a kind (`SETTING_SCOPE`); `tests/your-settings-are-the-same-on-every-host.test.ts`
 * fails when a store gains a field with none, so a new setting picks its kind once.
 */

export const SETTINGS_SYNC_CONTRACT = 1;
/** Hosts one app can hold: Paseo's host list is a handful; a summary or a field's values never name more. */
export const SYNC_HOSTS_MAX = 32;
/** Settings that can differ at once: every synced field of every store, with room to spare. */
export const SYNC_DIFFER_MAX = 200;

/**
 * - `yours`: the same on every host.
 * - `project`: the same on every host, keyed by the repository (`owner/name`), so `example/app` cloned on two hosts is
 *   one choice. A project with no repository stays on its host.
 * - `workspace`: about one workspace, which lives on one host: stays there.
 * - `machine`: a fact about the machine (sign-ins, providers, where reports go, the last project picked there): never
 *   copied.
 * - `one-host`: runs with the Assistant (invariant 478): saved to its host, nothing to copy.
 * - `record`: not a setting (data, caches, bookkeeping).
 */
export type SettingKind = "yours" | "project" | "workspace" | "machine" | "one-host" | "record";

/** Every field of every settings store, with its kind. Keys are the stores' own field names. */
export const SETTING_SCOPE = {
  /** Paseo host settings document `display` (shared/display.ts). */
  display: {
    enable_header_button: "yours", enable_follow_up_sidebar_row: "yours", showSidebar: "record", enable_composer_pill: "yours",
    sidebar_rows: "yours",
    enable_inbox: "yours", enable_inbox_pr_closed: "yours", enable_brief_nudge: "yours", enable_overseer: "yours", enable_ranker: "yours",
    enable_trust_bypass: "yours", home_sort: "yours", view_choices: "yours", sidebar_sort: "yours", home_active: "yours", sidebar_active: "yours",
    notices_seen: "yours", home_view: "yours", home_detail_fraction: "yours", catch_up_rail_fraction: "yours", prs_pane_fraction: "yours", review_pane_fraction: "yours", view_index_fraction: "yours", search_shortcut: "yours",
    new_shortcut: "yours", enable_new_sidebar_row: "yours", enable_catch_up_sidebar_row: "yours", enable_dispatch: "yours",
    enable_compass: "yours", enable_prs: "yours", enable_prs_sidebar_row: "yours", enable_issues: "yours", issue_triage: "yours", enable_slack: "machine", prs_files_view: "yours", enable_pr_beside: "yours", open_workspace_on: "yours",
    header_button_opens: "yours", enable_dock_beside_chat: "yours", enable_cards: "yours", enable_chat_questions: "yours",
    enable_summaries: "yours", enable_chat_cards: "yours", enable_workspace_view_beta: "yours", language: "yours",
    // An agent's use_sidebar_view (invariant 801): a one-time request each open client acts on, not a preference.
    sidebar_view_request: "record",
  },
  /** Paseo host settings document `questions` (shared/questions.ts). */
  questions: { mode: "yours", secret_lifetime: "yours", still_needed_after: "yours", still_needed_hidden_until: "yours", own_ideas: "yours" },
  /** `state.json` (shared/model.ts `stateSchema`): Settings -> Agents's fields; the rest is tracked work. */
  state: {
    version: "record", workspaces: "record", projectDefaults: "project", enable_follow_every: "yours", enable_auto_sends_default: "yours",
    workspaceOptOuts: "workspace", migrations: "record", activeWindowDays: "yours", maxAutoSends: "yours", archive_review: "yours", autoSendsParked: "workspace",
    reportWorkspaceId: "machine", assistant: "record",
  },
  /** `agents.json` (shared/agent-settings.ts): each role's provider, model, effort and mode; Wait; Progress runs. */
  agents: {
    version: "record", roles: "yours", enable_wait: "yours", enable_outside_runs: "yours", enable_keep_tasks: "yours", enable_coordination_tips: "yours",
    enable_task_links: "yours", enable_task_movers: "yours", enable_parked_wakes: "yours", enable_turn_dispositions: "yours", turn_dispositions: "yours", enable_landed_closes: "yours", landed_closes: "yours", enable_task_nudges: "yours", enable_task_updates: "yours", parked_wakes: "yours", task_updates: "yours", outdated_asks: "yours", agent_messages_per_hour: "yours",
  },
  /** `pr-workflow.json` (shared/workflows.ts). */
  prWorkflow: { version: "record", workflows: "yours", rule: "yours", repos: "project", migratedAt: "record" },
  /** `reviewers.json` (shared/reviewers.ts). */
  reviewers: { version: "record", repos: "project", defaults: "yours", migratedAt: "record" },
  /** `dispatch.json` (shared/dispatch.ts): Dispatch's actions and rules; the records are data. */
  dispatch: { version: "record", actions: "yours", asIs: "yours", rules: "project", bases: "project", noTeam: "yours", lastProjectId: "machine", records: "record", refused: "record" },
  /** `updates.json` (server/updates.ts): the mode and channel follow the developer; each host installs on its own. */
  updates: { mode: "yours", channel: "yours", enable_whats_new: "yours", dismissed: "record", ready: "record", notes: "record", provenance: "record" },
  /** Settings of the jobs that run with the Assistant (invariant 478): saved to its host from any screen. */
  oneHost: { morningBrief: "one-host", compass: "one-host", prStats: "one-host", prSections: "one-host", briefSources: "one-host" },
  /** Facts about the machine, shown with its host's name. */
  machine: { providers: "machine", signIns: "machine", hooks: "machine", version: "machine", onboarding: "machine" },
} as const satisfies Record<string, Record<string, SettingKind>>;

export type SettingStore = keyof typeof SETTING_SCOPE;
export const kindOf = (store: SettingStore, field: string): SettingKind | null => (SETTING_SCOPE[store] as Record<string, SettingKind>)[field] ?? null;
/** The fields of a store that are copied between hosts (yours and per project). */
export const syncedFields = (store: SettingStore): string[] =>
  Object.entries(SETTING_SCOPE[store] as Record<string, SettingKind>).filter(([, k]) => k === "yours" || k === "project").map(([f]) => f);

// ---------- fields as the sync sees them ----------

/**
 * A synced field's key: `<store>.<field>` for one value (`display.home_sort`), `<store>.<field>:<part>` for one entry of
 * a map (`agents.roles:overseer`, `prWorkflow.repos:example/app`, `dispatch.bases:example/app`). A project's part is its
 * repository, lower-case.
 */
export const fieldKey = (store: SettingStore, field: string, part?: string) => `${store}.${field}${part === undefined ? "" : `:${part}`}`;
export function parseKey(key: string): { store: SettingStore; field: string; part: string | null } | null {
  const m = /^([a-zA-Z]+)\.([a-zA-Z_]+)(?::(.+))?$/.exec(key);
  if (!m || !(m[1]! in SETTING_SCOPE)) return null;
  return { store: m[1] as SettingStore, field: m[2]!, part: m[3] ?? null };
}
/** The family a key belongs to (`agents.roles:overseer` -> `agents.roles`): a copy takes only families it knows. */
export const familyOf = (key: string) => key.split(":")[0]!;

/** JSON with sorted keys, so the same value always hashes the same. `undefined` is `null` (unset). */
export function canonical(value: unknown): string {
  if (value === undefined || value === null) return "null";
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object") return `{${Object.keys(value as object).sort().filter(k => (value as Record<string, unknown>)[k] !== undefined).map(k => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(value);
}
/** A short stable hash of a value (FNV-1a over its canonical JSON), the same in the app and the worker. */
export function hashValue(value: unknown): string {
  const s = canonical(value);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36) + s.length.toString(36);
}

/** When and where a field last changed. `at` 0: saved before stamps existed (or never changed since). */
export const stampSchema = lazySchema(() => z.object({ h: z.string().max(40), at: z.number(), host: z.string().max(200).nullable() }));
export type Stamp = z.infer<typeof stampSchema>;

/** One field as a copy reports it: its value (null: unset), its stamp, and whether it holds the default. */
export const syncFieldSchema = lazySchema(() => z.object({ value: z.unknown(), at: z.number(), host: z.string().max(200).nullable(), unset: z.boolean().optional() }));
export type SyncField = z.infer<typeof syncFieldSchema>;

/** A field as the app writes it: the value with the stamp it carries from where it changed. */
export const syncWriteSchema = lazySchema(() => z.object({ value: z.unknown(), at: z.number(), host: z.string().max(200).nullable(), /** The developer picked this host's settings for every host (`firstMeeting`). */ picked: z.boolean().optional() }));
export type SyncWrite = z.infer<typeof syncWriteSchema>;

/** What the app reads from each copy (`follow.settings-sync`, also pushed by `follow.settings-feed`). */
export const syncViewSchema = lazySchema(() => z.object({
  contract: z.number().int(),
  fields: z.record(z.string(), syncFieldSchema),
  /** The families this copy can take; a key outside them is never written there (an older Follow-up). */
  families: z.array(z.string()),
  /** Workspaces Follow-up tracks here: the first-meeting card offers the host with most first. */
  tracked: z.number().int(),
  /** An agent's `use_host_settings` waiting for the app: use this host's settings everywhere. */
  choice: z.object({ hostId: z.string(), at: z.number(), by: z.string().max(200) }).nullable(),
}));
export type SyncView = z.infer<typeof syncViewSchema>;

export type SyncCopy = { hostId: string; label: string; view: SyncView };

// ---------- the app's catch-up ----------

export type Difference = {
  key: string;
  /** Each copy's value, in the copies' order. */
  values: { hostId: string; label: string; value: unknown; at: number }[];
};

export type CatchUp = {
  /** What to write to each host: field key -> the value with its stamp. */
  writes: Map<string, Record<string, SyncWrite>>;
  /** Fields set differently on two hosts with no stamp to go on: they wait for the first-meeting choice. */
  unsettled: Difference[];
};

const takes = (view: SyncView, key: string) => view.families.includes(familyOf(key));

/**
 * The writes that bring every copy to each field's newest value. Per field, so a sort changed on laptop and a model
 * changed on dev-box both survive. For each field that differs:
 *
 * 1. The newest stamp wins (`at` > 0): written to every copy holding something else, with that stamp. Equal newest
 *    stamps on different values (two writes in the same millisecond, or a host that stores a value its own way) are
 *    left alone: nothing ping-pongs.
 * 2. No stamps: when the copies that hold a set (non-default) value all agree, that value goes to the copies still on
 *    the default (a host added later takes your settings silently). Otherwise the field is unsettled: it waits for the
 *    first-meeting choice.
 *
 * A copy whose families don't include a field (an older Follow-up) is neither read nor written for it.
 */
export function planCatchUp(copies: readonly SyncCopy[]): CatchUp {
  const writes = new Map<string, Record<string, SyncWrite>>();
  const unsettled: Difference[] = [];
  if (copies.length < 2) return { writes, unsettled };
  const put = (hostId: string, key: string, w: SyncWrite) => { const m = writes.get(hostId) ?? {}; m[key] = w; writes.set(hostId, m); };
  const keys = new Set(copies.flatMap(c => Object.keys(c.view.fields)));
  for (const key of [...keys].sort()) {
    const holders = copies.filter(c => takes(c.view, key));
    if (holders.length < 2) continue;
    const at = (c: SyncCopy) => c.view.fields[key] ?? { value: null, at: 0, host: null, unset: true };
    const hashes = new Map(holders.map(c => [c.hostId, hashValue(at(c).value)]));
    if (new Set(hashes.values()).size < 2) continue;
    const newest = Math.max(...holders.map(c => at(c).at));
    if (newest > 0) {
      const winners = holders.filter(c => at(c).at === newest);
      if (new Set(winners.map(c => hashes.get(c.hostId))).size > 1) continue;
      const w = at(winners[0]!);
      for (const c of holders) if (hashes.get(c.hostId) !== hashes.get(winners[0]!.hostId)) put(c.hostId, key, { value: w.value ?? null, at: w.at, host: w.host });
      continue;
    }
    const set = holders.filter(c => !at(c).unset);
    if (set.length && new Set(set.map(c => hashes.get(c.hostId))).size === 1) {
      const w = at(set[0]!);
      for (const c of holders) if (at(c).unset) put(c.hostId, key, { value: w.value ?? null, at: 0, host: null });
      continue;
    }
    unsettled.push({ key, values: holders.map(c => ({ hostId: c.hostId, label: c.label, value: at(c).value ?? null, at: 0 })) });
  }
  return { writes, unsettled };
}

/**
 * The first meeting's choice: every unsettled field takes `hostId`'s value on every other copy, stamped now from that
 * host, so the card never comes back for them.
 */
export function firstMeeting(copies: readonly SyncCopy[], unsettled: readonly Difference[], hostId: string, now: number): Map<string, Record<string, SyncWrite>> {
  const writes = new Map<string, Record<string, SyncWrite>>();
  const from = copies.find(c => c.hostId === hostId);
  if (!from) return writes;
  for (const d of unsettled) {
    if (!takes(from.view, d.key)) continue;
    const value = from.view.fields[d.key]?.value ?? null;
    for (const c of copies) {
      if (!takes(c.view, d.key)) continue;
      // The chosen host is stamped too, so its value reads as the newest everywhere from now on.
      const m = writes.get(c.hostId) ?? {};
      m[d.key] = { value, at: now, host: hostId, picked: true };
      writes.set(c.hostId, m);
    }
  }
  return writes;
}

/** The order the first-meeting card offers hosts in: most tracked workspaces first (the main host), then Paseo's order. */
export const offerOrder = (copies: readonly SyncCopy[]) => copies.map((c, i) => ({ c, i })).sort((a, b) => b.c.view.tracked - a.c.view.tracked || a.i - b.i).map(x => x.c);

// ---------- words ----------
// Every word here comes from the text layer (shared/text/settings.ts, settings.sync.*); each helper takes a Tr, English
// by default (the agent tools' lines), so the card and top line read in the developer's language.

const FIELD_STORES: readonly SettingStore[] = ["display", "questions", "state", "agents", "prWorkflow", "reviewers", "dispatch", "updates"];
const DISPATCH = { dispatch: NEW_NAME, dispatchPossessive: NEW_OF };
const humanize = (s: string) => { const w = s.replace(/^enable_/, "").replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase(); return w.charAt(0).toUpperCase() + w.slice(1); };
/** A field in plain words: "Display · Home's order", "Agents · Assistant", "Pull requests · Workflow · example/app". */
export function fieldWords(key: string, t: Tr = english): string {
  const p = parseKey(key);
  if (!p) return key;
  const store = FIELD_STORES.includes(p.store) ? t(`settings.sync.store.${p.store}` as TextKey, DISPATCH) : "";
  const roles = p.store === "agents" && p.field === "roles";
  // A key with no text reads "" (never empty for a key that has English), so the field's own name stands in. Looked
  // up by key, never through englishText()'s nesting: the packed client's tables are flat (invariant 1092).
  const name = roles && p.part ? t(`settings.sync.role.${p.part}` as TextKey, DISPATCH) || humanize(p.part)
    : t(`settings.sync.field.${p.store}.${p.field}` as TextKey, DISPATCH) || humanize(p.field);
  const part = p.part && !roles ? ` · ${p.part}` : "";
  return `${store} · ${name}${part}`;
}
/** A value in a few words: on/off, the word itself, or "custom" for a structure. */
export function valueWords(value: unknown, t: Tr = english): string {
  if (value === null || value === undefined) return t("settings.sync.value.default");
  if (typeof value === "boolean") return value ? t("settings.sync.value.on") : t("settings.sync.value.off");
  if (typeof value === "string" || typeof value === "number") return String(value).slice(0, 40);
  // A list of plain words or of people (reviewers: { login, name }) reads as its first names, so a difference says what.
  if (Array.isArray(value)) {
    const names = value.map(v => typeof v === "string" ? v : v && typeof v === "object" ? String((v as { name?: unknown; login?: unknown }).name || (v as { login?: unknown }).login || "") : "").filter(Boolean);
    if (!value.length) return t("settings.sync.value.none");
    if (names.length === value.length) { const shown = names.slice(0, 3).join(", "); return (value.length > 3 ? t("settings.sync.value.more", { shown, count: value.length - 3 }) : shown).slice(0, 60); }
  }
  return t("settings.sync.value.custom");
}

const listOf = (labels: readonly string[], t: Tr) => labels.length <= 1 ? labels.join("") : labels.length === 2 ? t("settings.sync.both", { a: labels[0]!, b: labels[1]! }) : t("settings.sync.many", { rest: labels.slice(0, -1).join(", "), last: labels.at(-1)! });

/**
 * Settings' top line with two hosts or more that have Follow-up (one host: none). `synced` are the hosts whose copy
 * keeps settings the same; `older` run a Follow-up without it; `offline` are synced hosts Paseo can't reach now.
 * `same` is the "the same on both" sentence (null with fewer than two synced), `notes` the per-host lines after it.
 */
export function syncedLine(o: { synced: readonly string[]; older: readonly string[]; offline: readonly string[] }, t: Tr = english): { title: string; same: string | null; notes: string[]; lines: string[] } | null {
  if (o.synced.length + o.older.length < 2) return null;
  const all = [...o.synced, ...o.older];
  const same = o.synced.length < 2 ? null : o.older.length ? t("settings.sync.sameOn", { hosts: listOf(o.synced, t) })
    : all.length === 2 ? t("settings.sync.sameOnBoth") : t("settings.sync.sameOnAll", { count: all.length });
  const notes = [...o.older.map(host => t("settings.sync.older", { host })), ...o.offline.map(host => t("settings.sync.offline", { host }))];
  return { title: t("settings.sync.title2", { hosts: listOf(all, t) }), same, notes, lines: same ? [same, ...notes] : notes };
}

/** The first-meeting card's line: "dev-box and laptop have 6 settings set differently." */
export const meetingLine = (labels: readonly string[], count: number, t: Tr = english) => t("settings.sync.meeting", { hosts: listOf(labels, t), count });
/** Each host's button on the card, worded the same for every host. */
export const keepSettings = (label: string, t: Tr = english) => t("settings.sync.keep", { host: label });
export const meetingDetail = (t: Tr = english) => t("settings.sync.detail");
/** Why the first button is first: the host that follows the most workspaces. */
export const offerReason = (label: string, t: Tr = english) => t("settings.sync.reason", { host: label });
/** See what differs: each host's value, or "set differently" where the words would read the same. */
export const differWords = (values: readonly unknown[], t: Tr = english): string[] => { const words = values.map(v => valueWords(v, t)); return new Set(words).size < words.length ? words.map(() => t("settings.sync.differently")) : words; };
