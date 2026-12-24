import { z } from "zod";
import { finishedTask } from "./finished";
import { obligationSchema, prObjectSchema, idSchema, textSchema, type Obligation, type State, type Workspace } from "./model";
import { isExcluded, noteAsked, settleItem, workspaceLinksSchema, type LinkedFile, type WorkspaceLinks } from "./linked";
import { specSchema } from "./spec";
import { lazySchema } from "./lazy-schema";

/**
 * A workspace's Follow-up state as it leaves one host and arrives on another (`follow.workspace-export`,
 * `follow.workspace-import`, `follow.workspace-moved`). Transfer calls them between its verify and archive steps; Follow-up
 * never names the caller (follow-up-stays-generic).
 *
 * What travels, by mode (`a-moved-workspace-keeps-its-follow-up-state`):
 * - **move**: the goal, tracking and Auto-send, the Important mark (invariant 319), every task (timed ones keep their time), the PRs it follows (without their
 *   GitHub snapshot: the destination reads them fresh), the spec and the linked items. The source's open tasks are then
 *   marked moved (`movedTo`), never "Didn't go out · the workspace was archived", and nothing fires twice.
 * - **copy**: the linked items only. Tasks and PRs stay with the source, which keeps working them; a copy that took them
 *   would send every timed task twice and claim every PR twice.
 * Questions, batches, cards and the inbox are conversations with this host's agents and stay behind.
 *
 * Agent ids are remapped through the import's `agentMap` (source id → destination id). An id the map doesn't name is
 * dropped from where it is optional; the main agent must be in the map, or the import refuses.
 */
export const WORKSPACE_BUNDLE_VERSION = 1;
const MODE = lazySchema(() => z.enum(["move", "copy"]));
export type TransferMode = z.infer<typeof MODE>;
const exportedPrSchema = lazySchema(() => prObjectSchema.omit({ snapshot: true, error: true }));
export const workspaceBundleSchema = lazySchema(() => z.object({
  version: z.literal(WORKSPACE_BUNDLE_VERSION),
  mode: MODE,
  workspace: z.object({
    title: textSchema, goal: textSchema, mainAgentId: idSchema, repo: z.string().nullable().optional(),
    contributorAgentIds: z.array(idSchema).optional(), enable_tracking: z.boolean(), enable_auto_sends: z.boolean(),
    /** Marked important (invariant 319): a move keeps the mark. Absent from a bundle an older Follow-up wrote: not important. */
    important: z.boolean().optional(),
  }),
  tasks: z.array(obligationSchema),
  prs: z.array(exportedPrSchema),
  spec: specSchema.nullable(),
  links: workspaceLinksSchema.pick({ items: true, excluded: true, /** What waits for Linear, and is tried on the destination. Absent from a bundle an older Follow-up wrote. */ asked: true }),
}));
export type WorkspaceBundle = z.infer<typeof workspaceBundleSchema>;
/** A bundle from another host: a version this Follow-up doesn't read is refused in words, never half-applied. */
export function parseBundle(raw: unknown): WorkspaceBundle {
  const version = (raw as { version?: unknown } | null)?.version;
  if (version !== WORKSPACE_BUNDLE_VERSION) throw new Error(`This Follow-up reads workspace bundles of version ${WORKSPACE_BUNDLE_VERSION}, not ${String(version)}. Update Follow-up on both hosts.`);
  return workspaceBundleSchema.parse(raw);
}
/** What a bundle carries, in counts: the caller's preview line, never the content. */
export type BundleCounts = { tasks: number; timed: number; prs: number; links: number };
export const bundleCounts = (b: WorkspaceBundle): BundleCounts => ({
  tasks: b.tasks.filter(o => !finishedTask(o)).length,
  timed: b.tasks.filter(o => !finishedTask(o) && o.trigger?.event === "at" && !o.trigger.sentAt && !o.trigger.notSent).length,
  prs: b.prs.length, links: b.links.items.length + (b.links.asked?.length ?? 0),
});

/** The bundle for one workspace record (or none: an untracked workspace still carries its links). */
export function exportBundle(w: Workspace | undefined, links: WorkspaceLinks | undefined, mode: TransferMode, fallbackTitle: string): WorkspaceBundle {
  const move = mode === "move" && !!w;
  return workspaceBundleSchema.parse({
    version: WORKSPACE_BUNDLE_VERSION, mode,
    workspace: { title: w?.title ?? fallbackTitle, goal: w?.goal ?? fallbackTitle, mainAgentId: w?.mainAgentId ?? "none", repo: w?.repo ?? null,
      ...(move && w!.contributorAgentIds ? { contributorAgentIds: w!.contributorAgentIds } : {}),
      enable_tracking: move ? w!.enable_tracking : false, enable_auto_sends: move ? w!.enable_auto_sends : false,
      ...(move && w!.important ? { important: true } : {}) },
    // A task already moved away isn't this host's to carry on.
    tasks: move ? w!.obligations.filter(o => !o.movedTo) : [],
    prs: move ? w!.prs.map(({ snapshot: _s, error: _e, ...pr }) => pr) : [],
    spec: move ? w!.spec ?? null : null,
    links: { items: links?.items ?? [], excluded: links?.excluded ?? [], ...(links?.asked ? { asked: links.asked } : {}) },
  });
}

/** Source agent id → destination id. Throws for the main agent, drops the rest. */
function remapper(agentMap: Readonly<Record<string, string>>) {
  const optional = (id: string | undefined) => id === undefined ? undefined : agentMap[id];
  return { optional, list: (ids: readonly string[] | undefined) => ids?.map(id => agentMap[id]).filter((id): id is string => !!id) };
}

function remapTask(o: Obligation, map: ReturnType<typeof remapper>): Obligation {
  const { workingAgentId, createdBy, ...rest } = o;
  const working = map.optional(workingAgentId), creator = map.optional(createdBy);
  // Queued on the source but not sent: it goes out here instead (the source's queue cancels its copy on archive).
  const trigger = rest.trigger?.queuedAt && !rest.trigger.sentAt ? (({ queuedAt: _q, ...t }) => t)(rest.trigger) : rest.trigger;
  return { ...rest, ...(trigger !== undefined ? { trigger } : {}), ...(working ? { workingAgentId: working } : {}), ...(creator ? { createdBy: creator } : {}) };
}

export type ImportInput = { workspaceId: string; title: string; bundle: WorkspaceBundle; agentMap: Readonly<Record<string, string>>; now: number };
export type ImportResult = { tasks: number; prs: number; links: number; tracked: boolean };

/**
 * Applies a move's workspace part to the destination's state (a draft): goal, tracking, tasks, PRs and spec, ids
 * remapped. A copy changes nothing here. The destination workspace must be new to Follow-up or hold no tasks or PRs
 * yet (a record discovery made a moment ago): an import never merges into work a workspace already has, so running it
 * twice adds nothing twice.
 */
export function importWorkspace(state: State, input: ImportInput): Omit<ImportResult, "links"> {
  const { bundle, agentMap, workspaceId, now } = input;
  if (bundle.mode !== "move") return { tasks: 0, prs: 0, tracked: false };
  const map = remapper(agentMap);
  const main = agentMap[bundle.workspace.mainAgentId];
  if (!main) throw new Error("The main agent didn't arrive with the workspace, so its tasks can't be given to it.");
  const existing = state.workspaces.find(w => w.id === workspaceId);
  if (existing && (existing.obligations.length || existing.prs.length)) throw new Error("This workspace already has Follow-up tasks or PRs here; nothing was imported.");
  const at = new Date(now).toISOString();
  if (!existing) state.workspaces.push({ id: workspaceId, title: input.title, goal: bundle.workspace.goal, mainAgentId: main,
    enable_tracking: false, enable_auto_sends: false, hold: null, archived: false, prs: [], obligations: [], batches: [], excludedStacks: [], prActions: [], questions: [], spec: null, artifacts: [], completion: null,
    updatedAt: at, managedDoneLabel: false, runtimeReason: null, runtimeBusy: false, backgroundBusy: false, inventory: null });
  const w = state.workspaces.find(x => x.id === workspaceId)!;
  w.goal = bundle.workspace.goal; w.mainAgentId = main; w.archived = false;
  if (bundle.workspace.repo !== undefined) w.repo = bundle.workspace.repo;
  const contributors = map.list(bundle.workspace.contributorAgentIds);
  if (contributors?.length) w.contributorAgentIds = contributors;
  w.enable_tracking = bundle.workspace.enable_tracking; w.enable_auto_sends = bundle.workspace.enable_auto_sends;
  if (bundle.workspace.important) w.important = { at, by: "transfer" };
  w.obligations = bundle.tasks.map(o => remapTask(o, map));
  w.prs = bundle.prs.map(({ registeredAgentId, openedBy, ...pr }) => { const id = map.optional(registeredAgentId), by = map.optional(openedBy); return { ...pr, ...(id ? { registeredAgentId: id } : {}), ...(by ? { openedBy: by } : {}), snapshot: null, error: null }; });
  w.spec = bundle.spec;
  w.updatedAt = at;
  return { tasks: w.obligations.length, prs: w.prs.length, tracked: w.enable_tracking };
}

/** Adds the bundle's linked items (and removals the developer made) to the destination's linked file (a draft), skipping keys it has. What waits for Linear waits here, by the rules of one given here. */
export function importLinks(linked: LinkedFile, workspaceId: string, bundle: WorkspaceBundle): number {
  const here = linked.workspaces[workspaceId] ?? { items: [], excluded: [], candidates: [] };
  const known = new Set(here.items.map(i => i.key));
  const items = bundle.links.items.filter(i => !known.has(i.key));
  const excluded = bundle.links.excluded.filter(e => !isExcluded(here.excluded, e.key, e.url));
  if (items.length || excluded.length) linked.workspaces[workspaceId] = { ...here, items: [...here.items, ...items], excluded: [...here.excluded, ...excluded] };
  for (const i of items) settleItem(linked.workspaces[workspaceId]!, i.key);
  const asked = bundle.links.asked ?? [];
  if (asked.length) linked.workspaces[workspaceId] ??= here;
  return items.length + asked.filter(({ retryAt: _r, failures: _f, ...q }) => !noteAsked(linked.workspaces[workspaceId]!, q)).length;
}

/** On the source, after the destination imported a move: every open task says where it went and stops here. */
export function markMoved(w: Workspace, host: string, now: number): number {
  host = host.trim().slice(0, 120) || "another host";
  let n = 0;
  for (const o of w.obligations) {
    if (finishedTask(o)) continue;
    o.movedTo = { host, at: new Date(now).toISOString() };
    n++;
  }
  return n;
}
