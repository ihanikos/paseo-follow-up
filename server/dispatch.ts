import { clipText } from "../shared/clip-text";
import { paseoNamesFrom, workspaceName } from "../shared/workspace-name";
import { featureOffMessage } from "../shared/features.mjs";
import type { Suggestion } from "../shared/nobody";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { JsonFileStore } from "./json-file-store";
import { actionAfter } from "./saved-parts";
import { imageSupport, imagesLeftOff } from "./image-support";
import { ourLine, type ImageRef, type ImageUpload } from "../shared/images";
import type { Actor } from "../shared/actor";
import { actorBy } from "../shared/actor";
import {
  ACTIONS_MAX, DISPATCH_PENDING, HANDOFF_ACTION, NOTE_LEAD, alsoLine, asRendered, KIND_WORD, LIST_SHOWN, RECORDS_MAX, REPLY_LINE, UNDO_WINDOW_MS, ASSISTANT_UNDO_MS, type Said, actionsFor, baseReason, branchFor, dispatchFileSchema, dispatchRecordSchema,
  effectiveActions, emptyDispatchFile, linearSource, parseSource, recentRecords, renderAction, resolveWhere, retryDelay, teamOrgs, textHash, titleFor,
  undoable, usesBody, validateAction, builtinAction,
  type ActionAgent, type TeamOrgs, type DispatchPlan, type ExistingWorkspace, type SourceRoute, type DispatchAction, type DispatchFile, type DispatchRecord, type DispatchSource, type OpenThread, type WhereProject, type TYPED_PARTS,
} from "../shared/dispatch";
import type { AskedStart } from "./held-plans";
import { withDeadline } from "./delivery";
import { neverSent } from "./lasting-api";
import { TurnBusy, type SendHandle } from "../shared/send-behavior";
import { sendToAgent } from "./worker-send";
import { lazySchema } from "../shared/lazy-schema";
import type { LinearIssue } from "../shared/linear-issues";
import { answersLink, issueLink, issueOrg, mayBeSame } from "../shared/linear-queue";
import { assistantStart, handedOver, Refused } from "../shared/errors";
import { resolveAgentPick, type Catalog } from "../shared/agent-settings";
import { holderOf } from "../shared/issue-workspace";
import { AS_IS, actionsForDeveloper, savedActions } from "../shared/dispatch";
import { linearKey, teamOf } from "../shared/linked";
export type { DispatchPlan, ExistingWorkspace, SourceRoute } from "../shared/dispatch";
import type { LinearList } from "./linear-issues";
import { NO_PROJECT_ID } from "../shared/settings";
import { NEW_OF, NEW_WORK } from "../shared/new-name";
import { bareRef, prKeyOf } from "../shared/forge";

/**
 * New's worker side (docs/dispatch.md): the dispatch store (`dispatch.json`), reading a source, the preview every
 * surface shows, and the dispatch itself: create the workspace, start the agent with the rendered instructions, and
 * undo within UNDO_WINDOW_MS.
 *
 * - `dispatch-needs-a-click-or-a-confirmed-plan`: `dispatch` runs only from the developer's click (the RPC from the
 *   app) or an agent's confirmed plan (AgentActions' `dispatch` tool: dry run, then confirm with the plan id).
 * - `a-failed-dispatch-leaves-nothing-behind`: an agent that can't start archives the workspace just created, and the
 *   record says what was left.
 * - `new-reads-nothing-while-closed`: nothing here runs on a timer except a queued dispatch's own retry.
 * - The reply never waits on Paseo: `dispatch` records and returns; the create runs after the reply.
 * - `a-lost-answer-is-not-a-failure`: what a start creates has its ids and one key before Paseo is asked, kept on the
 *   record (`made`). Paseo runs a create once per key and answers a second one with the first one's outcome, so a start
 *   whose answer was lost (a timeout, a closed connection, a restart) is asked again and never made twice.
 */
const madeSchema = lazySchema(() => z.object({
  workspaceId: z.string().max(80), agentId: z.string().max(80),
  /** What Paseo was asked for and hasn't answered: it may be there. */
  sent: z.enum(["workspace", "agent"]).nullable(),
  /** The agent's config as first asked: a second ask with another one is refused. */
  config: z.record(z.string(), z.unknown()).optional(),
  /** Times it was asked for anew, under another key and ids: Paseo stopped while making it and says there is none. */
  anew: z.number().int().optional(),
}));
type Made = z.infer<typeof madeSchema>;
/** Server only: the app's copy of a record has no `made`. */
type StoredRecord = DispatchRecord & { made?: Made };
const storedRecordSchema = lazySchema(() => dispatchRecordSchema.extend({ made: madeSchema.optional() }));
const storedFileSchema = lazySchema(() => dispatchFileSchema.extend({ records: z.record(z.string().max(80), storedRecordSchema) }));
export class DispatchStore extends JsonFileStore<DispatchFile> {
  constructor(directory: string) {
    super({ path: join(directory, "dispatch.json"), schema: storedFileSchema as never, empty: emptyDispatchFile, collections: { records: { kind: "record", item: storedRecordSchema } } });
  }
}

export type DispatchProject = WhereProject & { path: string };
type WorkspaceHandle = { id: string; agents: { create(o: Record<string, unknown>): Promise<{ id: string }> } };
/** The slice of the plugin's Paseo API a dispatch uses. Typed loosely so tests can pass a fake. */
export type DispatchPaseo = {
  workspaces: {
    create(o: Record<string, unknown>): Promise<WorkspaceHandle>;
    archive(workspaceId: string): Promise<unknown>;
    /** `refresh`: null only when Paseo says there is none; it throws when it can't say. */
    ref(id: string): WorkspaceHandle & { refresh(): Promise<{ archivedAt?: string | null } | null> };
  };
  agents: { ref(id: string): Omit<SendHandle, "refresh"> & { refresh(): Promise<{ agent: { lastUserMessageAt?: string | null } } | null> } };
};
/** `picked`: the resolved provider/model/mode/thinking, so the dialog's Agent chip opens on it; `isDefault`: New's default, no override. */
export type AgentChoice = { config: Record<string, unknown>; label: string; picked?: ActionAgent; isDefault?: boolean };
export type GithubItem = { title: string; body: string | null; state: string | null };

export type DispatchDeps = {
  /** Paseo's provider catalog (server/agent-settings.ts): a dispatch's own agent pick is checked against it. Absent or null: passed as given. */
  catalog?: () => Promise<Catalog | null>;
  /**
   * The Dispatch switch (shared/features.mjs, invariant 242): off, nothing starts (dispatch, preview and sources are
   * refused with the switch's words) and a queued dispatch waits, untouched, until it's on again. Absent: on.
   */
  featureGate?: (id: "dispatch:run") => Promise<boolean>;
  store: DispatchStore;
  linear: { list(o?: { limit?: number; fresh?: boolean }): Promise<LinearList>; /** `url`: the link it was started from; the server whose queue lists that issue reads it. */ get(key: string, url?: string | null): Promise<LinearIssue | null>; /** Whether a server here lists the link's organization, so `get` asks it. Absent: every link. */ reads?(key: string, url: string): Promise<boolean>; search(query: string): Promise<LinearList> };
  /** A GitHub issue or PR, read in process (server/github-api.ts); null when it can't be read. */
  github?: (kind: "issue" | "pr", repo: string, number: number) => Promise<GithubItem | null>;
  projects(): Promise<DispatchProject[]>;
  /** Team key -> project id -> tracked workspaces (archived included) with that team's issue linked. */
  learned(): Promise<Record<string, Record<string, number>>>;
  /** Which Linear organizations have each team key, and where their work is (`teamOrgs`), the dispatches' own included. Absent: only those. */
  teamOrgs?(started: DispatchRecord[]): Promise<TeamOrgs>;
  /** An unarchived workspace that already has this source (its linked key, or for a PR its owner). */
  existing(source: DispatchSource): Promise<ExistingWorkspace | null>;
  /**
   * Every queue key a live workspace already has, with that workspace (a-taken-issue-is-not-a-suggestion, the same
   * predicate as `existing`): one map per list read, never a lookup per issue.
   */
  taken?(): Promise<ReadonlyMap<string, ExistingWorkspace>>;
  /** Compass's suggestions (shared/nobody.ts): My issues sorts them first with their reason, and `{why}` carries theirs. */
  compass?(): Promise<readonly Suggestion[]>;
  /** The repository's default branch for a project, or null. */
  defaultBase(projectId: string): Promise<string | null>;
  /** The agent an action starts (the action's own, else New's default agent). */
  /** `starting`: for the agent about to start, so Paseo gone is an error, never a guess the start would keep. */
  agent(action: DispatchAction, starting?: boolean): Promise<AgentChoice>;
  /** Whether this Paseo can start another directory workspace on a project's root (Just open in the checkout). */
  multiplicity(): Promise<boolean>;
  /** The Paseo API, or null while it can't be reached. */
  paseo(): Promise<DispatchPaseo | null>;
  /**
   * The Assistant's new-workspace gate (a-true-quote-starts-it): why it can't start, and what the developer wrote; null
   * for any other caller. `key`: the source's key, or every key of a start with several; null for any other source.
   * A check that fails blocks the start.
   */
  gate?(actor: Actor, key: string | readonly string[] | null, asked?: string, /** Its task and title: the same work starts once. */ work?: string, /** The source's link: whose issue its key is. */ url?: string | null): Promise<{ refusal: string | null; said?: Said; /** What the developer said for this start: its new agent gets it. */ notes?: readonly string[] } | null>;
  /**
   * Right before a start is recorded, for every caller: throws when this work is starting already; else what the start
   * settles is settled in one write (server/held-plans.ts). Returns how to give it back when nothing was recorded.
   */
  claim?(actor: Actor, start: AskedStart): Promise<(() => Promise<void>) | null>;
  /**
   * an-undo-loses-nothing: stops the agent of a start of the Assistant's, then says what else its workspace holds (work
   * that isn't saved, another agent, a terminal), or null when nothing would be lost. What can't be read counts as held.
   */
  stopAndCheck?(record: DispatchRecord): Promise<string | null>;
  /** It was undone, from wherever. */
  undone?(record: DispatchRecord): Promise<void>;
  /** After the agent starts: link the source, set the goal. Best effort. */
  afterCreate?(record: DispatchRecord, source: DispatchSource, action: DispatchAction): Promise<void>;
  /** A pull request's open review threads, read now; throws when not all of them can be, or it isn't the developer's own. */
  openThreads?(key: string): Promise<OpenThread[]>;
  /** The developer's own pull request with open review comments, where agents ask before they reply. From what is known already. */
  asksReplies?(key: string): Promise<boolean>;
  /** Pasted images on disk (server/image-store.ts). Absent (tests): images are refused. */
  images?: { save(uploads: ImageUpload[] | undefined): Promise<ImageRef[]>; read(refs: readonly ImageRef[]): Promise<{ data: string; mimeType: string }[]>; remove(refs: readonly ImageRef[]): Promise<void> };
  /** A record changed (Home's row, the dialog). */
  onChange?(): void;
  log?(line: string): void;
  now?(): number;
};

/** What the dialog, an agent's dry run and the dispatch itself work from. */
export type DispatchInput = {
  /** A Linear key or URL, a GitHub issue or PR link, another link, or the developer's words. */
  source: string;
  actionId?: string;
  projectId?: string;
  base?: string;
  branch?: string;
  title?: string;
  workspace?: "worktree" | "local";
  note?: string;
  agent?: ActionAgent;
  /** Pasted images: they go with the new agent's first message (agents.create). */
  images?: ImageUpload[];
  /**
   * any-agent-starts-a-workspace (server/start-workspace.ts), never from an RPC or a tool's input. `context`: lines
   * after the instructions that aren't the developer's words. `start`: kept on the record; the project is the asking
   * chat's, not a pick, so it saves no rule and no last used project.
   */
  context?: string;
  /** The developer's words the Assistant quotes for this start (`gate`); the dispatch tool passes it on. */
  asked?: string;
  /** start_workspace put what the developer said into `note` itself: nothing is added to it. */
  noted?: true;
  /** More Linear keys for the same workspace, approved, listed to the agent and linked like the source's. */
  also?: readonly string[];
  /**
   * a-press-runs-its-plan (server/held-plans.ts), never from an RPC or a tool's input. `id`: the record's id, so a start
   * with an id that has a record is that one, never a second. `instructions`: sent as they are, not rendered again.
   */
  id?: string;
  instructions?: string;
  undoMs?: number;
  start?: DispatchRecord["start"];
  /** What the person typed in New themselves (the app says so; never from a tool's input): the only words of a dispatch that are theirs for a permission. */
  typed?: readonly (typeof TYPED_PARTS)[number][];
  /** They ticked that the agent also replies to the open review comments: from the app's RPC only, like `typed`. */
  reply?: true;
};

/** Whether this is a person's own press in New: not an agent's dispatch, a held plan or a start another host handed over. */
const pressedInNew = (input: DispatchInput, actor: Actor): boolean => actor.kind === "developer" && !input.start && !input.id && input.instructions === undefined;

/** Where the words a person typed stand in the first message. Only their own press in New has any: not an agent's dispatch, a held plan or one another host handed over. */
export function typedParts(input: DispatchInput, actor: Actor, source: Pick<DispatchSource, "kind" | "body">, instructions: string, asIs = false): DispatchRecord["typed"] {
  if (!pressedInNew(input, actor) || !input.typed?.length) return undefined;
  const words = source.kind === "text" && input.typed.includes("words") && !ourLine(source.body, input.images) ? asIs ? source.body.trim() : asRendered(source.body) : "", note = input.typed.includes("note") ? input.note?.trim() ?? "" : "";
  const place = (text: string, after = "", from: "indexOf" | "lastIndexOf" = "lastIndexOf"): [number, number][] => { const at = text ? instructions[from](after + text) : -1; return at < 0 ? [] : [[at + after.length, at + after.length + text.length]]; };
  // Send as is starts with their words and has no lead before the note; the same words in a note we filled in are ours.
  const parts = [...place(words, "", asIs ? "indexOf" : "lastIndexOf"), ...place(note, asIs ? "\n\n" : NOTE_LEAD)];
  return parts.length ? { length: instructions.length, parts } : undefined;
}

/** How long a held start's check may take (server/held-plans.ts): longer than its Linear, GitHub and Paseo reads one after another. */
export const CHECK_MS = 60_000;
/** How long a press waits for the open review comments; after that the agent starts and asks before it replies. */
const THREADS_MS = 8_000;
/** The check before a start took too long. Nothing was recorded: it only reads, and a late answer is dropped. */
export class CheckTookTooLong extends Error {}
export const checked = <T>(check: Promise<T>, ms: number): Promise<T> => withDeadline(check, ms, "late").catch(error => { throw error instanceof Error && error.message === "late" ? new CheckTookTooLong(`the check before the start took longer than ${ms / 1e3} s.`) : error; });

/** The action with this dispatch's own agent pick laid over its own. */
const withAgent = (action: DispatchAction, pick: ActionAgent | null | undefined): DispatchAction => pick ? { ...action, agent: pick } : action;

/** The note with what the developer said for this start before it, in the order they said it: each once, and none that the note or the source holds already. */
export const withNotes = (note: string | undefined, source: string, said: readonly string[] = []): string | undefined => {
  const kept = said.filter(s => (s === note || !note?.includes(s)) && !source.includes(s));
  return [...kept, ...note && !kept.includes(note) ? [note] : []].join("\n\n") || undefined;
};

/** The source's key of either kind (a Linear key, or a GitHub issue's or PR's owner/repo#N, invariant 417) with a start's other issues. */
export const askedKeys = (source: DispatchSource, also: readonly string[]): string | readonly string[] | null => {
  const ref = source.kind === "text" ? null : source.key ?? null;
  return also.length ? [...ref ? [ref] : [], ...also] : ref;
};
const PASEO_DOWN = /ECONNREFUSED|ECONNRESET|EPIPE|not connected|disconnected|socket (hang up|closed)|websocket|connection (closed|lost|refused)|daemon (is )?(not running|unreachable)|client (is )?closed|API is disposed|context\.paseo cannot be used|can't connect to Paseo|is shutting down|database (connection )?is not open/i;
const wordsOf = (error: unknown) => error instanceof Error ? error.message : String(error);
/** Paseo is away: no connection, or it went. A read that only took too long is not this (a provider's own list can). */
export const paseoAway = (error: unknown) => neverSent(error) || (error as { code?: unknown } | null)?.code === "DAEMON_CONNECTION_LOST" || PASEO_DOWN.test(wordsOf(error));
/**
 * A create Paseo never answered: it was down, or the connection went while it worked. It may have made it all the same,
 * unless the call never got a connection (`neverSent`). Not one Paseo refused, whose words can say "timed out" too
 * (a fetch): `answered` tells those apart.
 */
export const noAnswer = (error: unknown) => paseoAway(error) || /timed? ?out/i.test(wordsOf(error));
/** Paseo's own word that it can't tell what became of an earlier create with this key, or that it was another one. */
const PASEO_UNSURE = /_request_(outcome_unknown|key_conflict)\b/;
/** Paseo stopped while it made this one. Its receipt can keep saying so, so what isn't there is asked for under a new key. */
const PASEO_STOPPED = /_request_outcome_unknown\b|is shutting down/;
const ANEW_MAX = 5;
const newIds = () => ({ workspaceId: `wks_${randomBytes(8).toString("hex")}`, agentId: randomUUID() });
/** How long an Undo waits for a run that hasn't said yet whether it starts anything. */
const UNDO_WAIT_MS = 5_000;
const ALREADY_STARTING = "It's already starting; use Undo once it's created.";
const CHECK_SIDEBAR = "Check Paseo's sidebar before starting it again.";
/** What Paseo answers an archive it didn't do: no date (it warns first about work that isn't saved). */
const archivedNow = (out: unknown) => (out as { archivedAt?: unknown } | null | undefined)?.archivedAt !== null;
const errorLine = (error: unknown) => (error instanceof Error ? error.message : String(error)).split("\n")[0].slice(0, 300);

type Later = (sent: Made["sent"], workspaceId?: string) => Promise<void>;
type Anew = (error: unknown, workspaceId?: string) => Promise<boolean>;

/** A start another host queued, as this one takes it: under that one's id, and with the Assistant's Undo when it made it. */
export const handedInput = <T extends object>(input: T, handed: string) => ({ ...input, id: handedOver(handed), ...(handed.startsWith(assistantStart("")) ? { undoMs: ASSISTANT_UNDO_MS } : {}) });
type Started = { dispatchId: string; record: DispatchRecord; /** Null for a start that was recorded before. */ plan: DispatchPlan | null; /** Replies were ticked but not allowed: the open comments couldn't be read, or none are left. The agent asks. */ replyAsks?: true };
/** Refused hand-overs from another host that are remembered; one waits there for a day at most. */
const REFUSED_KEPT = 200;
/** A file error as it goes to another host: its message names a path here, which stays in this host's log. */
function withoutPath(error: unknown): unknown {
  const e = error as { path?: unknown; syscall?: unknown } | null;
  if (!(error instanceof Error) || typeof e?.path !== "string" || typeof e.syscall !== "string" || e.syscall.startsWith("spawn")) return error;
  console.warn(`[follow-up] a start handed over here: ${error.message}`);
  return new Error("Follow-up couldn't read or save its own files there.");
}
/** What a start is about: its name, an issue's title or the task's words, and the brief. Never the developer's note. */
const workOf = (title: string, source: DispatchSource, brief: string | undefined) => [title, source.title, source.kind === "text" ? source.body : "", brief ?? ""].filter(Boolean).join("\n");

/** A dispatch being worked on. `begins` resolves once its record says creating or starting; `ending`: it is being put off, so it starts nothing any more. */
type Run = { over: Promise<void>; begins: Promise<void>; begin(): void; ending: boolean };

export class DispatchService {
  private running = new Map<string, Run>();
  private cancelling = new Map<string, Promise<DispatchRecord>>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  constructor(private d: DispatchDeps) {}
  private now() { return this.d.now?.() ?? Date.now(); }
  private iso(ms = this.now()) { return new Date(ms).toISOString(); }

  // ---------- reads ----------

  async actions(): Promise<{ actions: DispatchAction[]; edited: boolean }> {
    const file = await this.d.store.read();
    return { actions: effectiveActions(file.actions, file.asIs), edited: file.actions !== null || !!file.asIs };
  }
  async settings() {
    const [file, projects] = await Promise.all([this.d.store.read(), this.d.projects().catch(() => [] as DispatchProject[])]);
    const name = (id: string) => projects.find(p => p.id === id)?.name ?? null;
    return {
      rules: Object.entries(file.rules).map(([team, projectId]) => ({ team, projectId, project: name(projectId) })),
      bases: Object.entries(file.bases).map(([projectId, base]) => ({ projectId, project: name(projectId), base })),
      noTeam: file.noTeam,
      lastProjectId: file.lastProjectId,
      learned: await this.d.learned().catch(() => ({})),
      projects: projects.map(p => ({ id: p.id, name: p.name, repo: p.repo, worktree: p.worktree })),
    };
  }
  private async orgs(file: DispatchFile): Promise<TeamOrgs> {
    const started = Object.values(file.records);
    return await this.d.teamOrgs?.(started).catch(() => null) ?? teamOrgs({ linked: [], started, projectOf: () => null });
  }
  /** What New lists when it opens: the developer's Linear issues (one shared read a minute) and the latest dispatches. */
  async sources(o: { fresh?: boolean; query?: string } = {}) {
    await this.requireOn();
    const [linear, file, projects, learned] = await Promise.all([
      o.query ? this.d.linear.search(o.query) : this.d.linear.list({ limit: LIST_SHOWN, fresh: o.fresh }), this.d.store.read(),
      this.d.projects().catch(() => [] as DispatchProject[]), this.d.learned().catch(() => ({})),
    ]);
    // Each row's "-> project" (or "-> which project?") and its live workspace, so the list says where Enter would go.
    // a-taken-issue-is-not-a-suggestion: an issue a live workspace has is listed in `taken`, never offered as new work.
    // By key alone: the listed issues are one server's, so no two share one. Another organization's suggestion gets no route (`withSuggestions`).
    const routes: Record<string, SourceRoute> = {};
    const orgs = await this.orgs(file);
    const taken = this.d.taken ? await this.d.taken().catch(() => null) : null;
    await Promise.all(linear.issues.map(async issue => {
      const source = linearSource(issue);
      const existing = taken ? holderOf(taken, issue.key, issue.url) : await this.d.existing(source).catch(() => null);
      const where = resolveWhere({ source, projects, picked: null, rules: file.rules, learned, orgs, lastProjectId: file.lastProjectId, workspaceProjectId: existing?.projectId ?? null, noTeam: file.noTeam });
      routes[issue.key] = { project: where.projectName, guess: where.guess, existing: existing ? { workspaceId: existing.workspaceId, title: existing.title, state: existing.state } : null };
    }));
    // Compass's suggestions: never on a search (a search is the developer's own words), and only issues nobody has.
    // Every one goes along, also when a listed issue of another organization has its key: New tells them apart (`withSuggestions`).
    const compass = o.query ? [] : (await this.d.compass?.().catch(() => []) ?? []).map(x => ({ key: x.key, title: x.title, url: x.url, reason: x.reason, source: x.source, note: x.note, urgent: x.urgent }));
    return { linear, routes, taken: linear.issues.filter(i => routes[i.key]?.existing).map(i => i.key), recent: recentRecords(file.records, 3).map(r => this.view(r)), compass };
  }
  records(): Promise<DispatchRecord[]> { return this.d.store.read().then(f => recentRecords(f.records, RECORDS_MAX).map(r => this.view(r))); }
  /**
   * The words the developer typed in New for this agent, when `text` is the first message that start gave it (what Paseo
   * adds after it is not theirs); null for any other message, and
   * for one that comes after the start's Undo has ended. The record keeps places and a hash, never the words.
   */
  async typedFor(agentId: string, text: string, at: number): Promise<string | null> {
    const r = (Object.values((await this.d.store.read()).records) as StoredRecord[]).find(x => (x.agentId ?? x.made?.agentId) === agentId);
    if (!r || r.by !== "developer" || !r.typed || r.undoUntil && at > Date.parse(r.undoUntil) || textHash(text.slice(0, r.typed.length)) !== r.promptHash) return null;
    return r.typed.parts.map(([from, to]) => text.slice(from, to)).join("\n\n") || null;
  }

  /** What the developer allowed for this agent when they started it from New; null when nothing, or its record is gone. */
  async allowedFor(agentId: string): Promise<NonNullable<DispatchRecord["allows"]> | null> {
    const r = (Object.values((await this.d.store.read()).records) as StoredRecord[]).find(x => (x.agentId ?? x.made?.agentId) === agentId);
    return r?.by === "developer" && r.state !== "undone" ? r.allows ?? null : null;
  }
  /** The tick of a person's own press, as it is kept: the threads open right now, or nothing when they can't be read. */
  private async allowsOf(input: DispatchInput, actor: Actor, source: DispatchSource): Promise<DispatchRecord["allows"]> {
    if (!input.reply || !pressedInNew(input, actor) || source.kind !== "pr" || !source.repo || !source.number || !this.d.openThreads) return undefined;
    const pr = prKeyOf(source.repo, source.number);
    const threads = await withDeadline(this.d.openThreads(pr), THREADS_MS, "GitHub took too long").catch(error => { this.d.log?.(`replies not allowed: ${errorLine(error)}`); return null; });
    return threads?.length ? { step: "reply", pr, threads } : undefined;
  }

  private view(r: DispatchRecord): DispatchRecord { const { made: _made, typed: _typed, allows: _allows, ...shown } = r as StoredRecord; return { ...shown, prompt: null }; }

  /** The source as read: a Linear issue from the open list's cache or one get_issue, a GitHub item in process. */
  async readSource(raw: string, o: { body?: boolean; images?: number } = {}): Promise<DispatchSource> {
    const typed = parseSource(raw, o.images);
    // A tracker on its own address: its link is an issue's when a Linear server here has its organization, listed or not.
    const at = typed.kind === "link" ? issueLink(typed.url) : null, atKey = at && linearKey(at.key);
    const source: DispatchSource = atKey && await this.d.linear.reads?.(atKey, typed.url!).catch(() => false) ? { ...typed, kind: "linear", key: atKey, title: atKey, team: teamOf(atKey) } : typed;
    if (source.kind === "linear" && source.key) {
      // A link names its organization; another one's issue with the same key isn't it. A typed key takes the first.
      const same = (i: LinearIssue) => mayBeSame(i, { key: source.key!, url: source.url });
      // A listed one with no link isn't known to be the link's: the link stays as it was given.
      const inList = (i: LinearIssue) => same(i) && (!source.url || !!issueOrg(i.url));
      // No action renders the description (`{body}`): the open list's row has the key, title and url the agent needs,
      // and the agent reads the issue itself. No extra get_issue.
      if (o.body === false) {
        const listed = (await this.d.linear.list({ limit: LIST_SHOWN }).catch(() => null))?.issues.find(inList);
        if (listed) return linearSource(listed);
      }
      // The list carries no description: a pasted key is read once (one get_issue), with it.
      const issue = await this.d.linear.get(source.key, source.url).catch(() => undefined);
      // Another organization's server says nothing about a link: only one that lists the link's own can.
      const listed = !source.url || await (this.d.linear.reads?.(source.key, source.url).catch(() => false) ?? true);
      if (issue && answersLink(issue, source.url, listed)) return linearSource({ ...issue, url: issue.url ?? source.url });
      if (issue === null && listed) return { ...source, read: false, state: "Not found in Linear" };
      // Linear couldn't be read: the open list's row (already cached by the dialog) still gives the title.
      const row = (await this.d.linear.list({ limit: LIST_SHOWN }).catch(() => null))?.issues.find(inList);
      return row ? { ...linearSource(row), read: false } : source;
    }
    if ((source.kind === "issue" || source.kind === "pr") && source.repo && source.number && this.d.github) {
      const item = await this.d.github(source.kind, source.repo, source.number).catch(() => null);
      if (item) return { ...source, title: item.title || source.title, body: item.body ?? "", state: item.state, read: true };
    }
    return source;
  }

  /** The preview: everything a dispatch would do with these inputs, and what blocks it. Reads only. */
  async preview(input: DispatchInput, actor: Actor = { kind: "developer" }): Promise<DispatchPlan> {
    await this.requireOn();
    const raw = input.source.trim();
    const [file, projects] = await Promise.all([this.d.store.read(), this.d.projects().catch(() => [] as DispatchProject[])]);
    // The dialog's preview carries no images; an agent's dry run and a dispatch say what goes.
    const images = input.images?.length ?? (actor.kind === "agent" ? 0 : undefined);
    const source = raw ? await this.readSource(raw, { images, body: usesBody(effectiveActions(file.actions, file.asIs)) }) : parseSource("");
    const blockers: string[] = [];
    if (!raw) blockers.push("Give a source: a Linear key or link, a GitHub issue or PR link, or a sentence.");
    // An agent that names no action gets what it always did; the words are first only for the developer who typed them.
    const all = effectiveActions(file.actions, file.asIs), offered = actor.kind === "developer" ? actionsForDeveloper(all, source, images) : actionsFor(all, source.kind);
    const action = input.actionId ? effectiveActions(file.actions, file.asIs).find(a => a.id === input.actionId) ?? null : offered[0] ?? null;
    if (input.actionId && !action) blockers.push(`No action "${input.actionId}". dispatch_actions lists them.`);
    else if (action && !action.appliesTo.includes(source.kind === "pr" ? "pr" : "issue")) blockers.push(`${action.name} isn't offered for a ${KIND_WORD[source.kind]}.`);
    else if (!action) blockers.push(`No action is shown. Turn one on in Settings → ${NEW_WORK}.`);
    const existing = await this.d.existing(source).catch(() => null);
    const where = resolveWhere({ source, projects, picked: input.projectId ?? null, rules: file.rules, learned: await this.d.learned().catch(() => ({})), orgs: await this.orgs(file), lastProjectId: file.lastProjectId, workspaceProjectId: existing?.projectId ?? null, noTeam: file.noTeam });
    if (!where.projectId) blockers.push(`${where.reason}${where.candidates.length ? ` Projects: ${where.candidates.slice(0, 8).map(c => `${c.name} (${c.id})`).join(", ")}.` : ""}`);
    const project = where.projectId ? projects.find(p => p.id === where.projectId) ?? null : null;
    const pr = source.kind === "pr";
    // A project that isn't a Git repository can't take a worktree: its folder is the default, for the dialog and an
    // agent's dry run alike, so the plan never blocks on a default it chose itself. An explicit worktree is still refused.
    const noProject = where.projectId === NO_PROJECT_ID;
    const takesWorktree = !noProject && (!project || project.worktree);
    const workspace = pr ? "worktree" : input.workspace ?? (takesWorktree ? action?.workspace ?? "worktree" : "local");
    if (workspace === "local" && !noProject && !await this.d.multiplicity().catch(() => false)) blockers.push("This Paseo can't start another workspace in Project directory. Use New worktree.");
    if (workspace === "worktree" && project && !project.worktree) blockers.push(`${project.name} isn't a Git repository, so it can't take a worktree. Use Project directory.`);
    const savedBase = project ? file.bases[project.id] : undefined;
    const detected = project && !input.base && !savedBase ? await this.d.defaultBase(project.id).catch(() => null) : null;
    const base = workspace === "worktree" && !pr ? { name: input.base?.trim() || savedBase || detected || "main", reason: input.base ? "Your pick" : baseReason(!!savedBase, !!detected) } : null;
    const branch = workspace === "worktree" && !pr && action ? input.branch?.trim() || branchFor(source, action.branch) : null;
    const also = [...new Set(input.also ?? [])].filter(k => k !== source.key);
    const title = input.title?.trim() || `${titleFor(source)}${also.length ? ` +${also.length}` : ""}`;
    const repo = source.repo ?? project?.repo ?? project?.name ?? "";
    // `{why}` (an-action-is-data): a Compass suggestion's quote, who and date; empty for anything else.
    // The issue's own ask, else the only one that can be about it.
    const asks = source.key ? (await this.d.compass?.().catch(() => []) ?? []).filter(x => mayBeSame(x, { key: source.key!, url: source.url })) : [];
    const why = (asks.find(x => source.url && issueOrg(x.url) === issueOrg(source.url)) ?? (asks.length === 1 ? asks[0] : null))?.why ?? "";
    const ask = askedKeys(source, also);
    const gate = await this.d.gate?.(actor, ask, input.asked, workOf(title, source, input.context), source.url).catch(error => { blockers.push(errorLine(error)); return null; });
    if (gate?.refusal) blockers.push(gate.refusal);
    const rendered = action ? renderAction(action, {
      title: source.title !== source.key ? source.title : "", url: source.url, key: source.key ?? "", body: source.body, words: source.kind === "text" ? source.body : "", kind: KIND_WORD[source.kind],
      team: source.team, repo, base: base?.name ?? "", branch: branch ?? (pr ? `the PR's branch` : ""), why, input: input.source,
    }, action.id === AS_IS || input.noted ? input.note : withNotes(input.note, input.source, gate?.notes)) : "";
    const instructions = input.instructions ?? (rendered && [rendered, ...action?.id === AS_IS ? [] : [alsoLine(also, action?.id), input.context]].filter(Boolean).join("\n\n"));
    // This dispatch's own agent (the Agent chip, dispatch's `agent`, start_workspace's provider/model/thinking): ids or
    // labels, checked against Paseo's catalog by the one check (invariant 369).
    // A partial pick keeps the configured rest: it's laid over the agent this action would start without it.
    const configured = input.agent && action ? (await this.d.agent(action).catch(() => null))?.picked ?? null : null;
    const own = input.agent ? resolveAgentPick(input.agent, await this.d.catalog?.().catch(() => null), configured) : null;
    if (own?.refusal) blockers.push(own.refusal);
    const agent: AgentChoice = action ? await this.d.agent(withAgent(action, own?.pick)).catch(() => ({ label: `${NEW_OF} default agent`, config: {} })) : { label: "", config: {} };
    const others = await Promise.all(also.map(async key => ({ key, ws: await this.d.existing(parseSource(key)).catch(() => null) })));
    const taken = [...existing && source.key ? [{ key: source.key, ws: existing }] : [], ...others].flatMap(o => o.ws ? [{ key: o.key, workspaceId: o.ws.workspaceId, title: o.ws.title }] : []);
    const mayReply = actor.kind === "developer" && pr && source.repo && source.number && this.d.openThreads ? await withDeadline(Promise.resolve(this.d.asksReplies?.(prKeyOf(source.repo, source.number))), 1_000, "").catch(() => false) : false;
    return {
      ...(mayReply ? { mayReply: true as const } : {}), ...(taken.length ? { taken } : {}), ...(gate ? { assistant: true as const } : {}), ...(gate?.refusal ? { gate: gate.refusal } : {}), ...(gate?.said ? { said: gate.said } : {}), ...(also.length ? { also } : {}),
      source, action: action ? { id: action.id, name: action.name } : null,
      actions: offered.map(a => ({ id: a.id, name: a.name, icon: a.icon, description: a.description })),
      where, base, branch, title, workspace, takesWorktree, agent: agent.label,
      agentPick: { picked: agent.picked ?? null, isDefault: !input.agent && !action?.agent && agent.isDefault !== false, ...(own ? { own: own.pick } : {}) }, instructions, hash: textHash(instructions),
      existing: existing ? { workspaceId: existing.workspaceId, title: existing.title, state: existing.state } : null, blockers,
    };
  }

  // ---------- the dispatch ----------

  /**
   * Start one: record it and reply; the workspace and agent are created after the reply. `expectHash` (an agent's
   * confirmed plan) refuses a dispatch whose instructions changed since the dry run. A pick of a project for a team
   * that had none is saved as the team's rule (asked once per team).
   */
  dispatch(input: DispatchInput & { expectHash?: string }, actor: Actor = { kind: "developer" }, /** Gives up on its own check after this, before anything is recorded (CheckTookTooLong). */ checkMs?: number): Promise<Started> {
    const id = input.id;
    if (!id?.startsWith(handedOver(""))) return this.startOnce(input, actor, checkMs);
    // a-start-elsewhere-is-on-its-way: one start, one answer. A second hand-over of it, from another device or after a lost
    // answer, hears what became of the first: checked again, it could be refused while the first one starts.
    const before = this.handed.get(id);
    if (before) return before;
    const answer = (async () => {
      const no = (await this.record(id)) ? null : (await this.d.store.read()).refused?.[id];
      if (no) throw new Refused(no);
      return this.startOnce(input, actor, checkMs).catch(async error => {
        // Kept before it is said: what it used up is given back on it, so a later hand-over must not start it. Not kept, and
        // nobody hears that nothing started.
        if (error instanceof Refused) await this.d.store.mutate(f => { f.refused = Object.fromEntries([...Object.entries(f.refused ?? {}), [id, clipText(error.message, 500)]].slice(-REFUSED_KEPT)); });
        throw error;
      });
    })().catch(error => { throw withoutPath(error); }).finally(() => this.handed.delete(id));
    this.handed.set(id, answer);
    return answer;
  }
  /** The hand-overs being checked now. */
  private handed = new Map<string, Promise<Started>>();
  private async startOnce(input: DispatchInput & { expectHash?: string }, actor: Actor, checkMs?: number): Promise<Started> {
    // First of all: what would refuse it now (Dispatch turned off, its project gone) says nothing about one that started.
    const before = input.id ? await this.record(input.id) : null;
    if (before) return { dispatchId: before.id, record: before, plan: null };
    const check = this.preview({ ...input, images: input.images ?? [] }, actor), plan = await (checkMs ? checked(check, checkMs) : check);
    // The Assistant's gate can refuse because this very work was started: that says nothing for certain.
    if (plan.blockers.length) throw new (actor.kind === "developer" ? Refused : Error)(plan.blockers.join(" "));
    if (input.expectHash && input.expectHash !== plan.hash) throw new Refused("What this would send changed since the dry run. Run the dry run again.");
    const file = await this.d.store.read();
    const action = effectiveActions(file.actions, file.asIs).find(a => a.id === plan.action!.id)!;
    const id = input.id ?? randomUUID();
    if (input.images?.length && !this.d.images) throw new Refused("This host can't keep pasted images.");
    const images = input.images?.length ? await this.d.images!.save(input.images) : [];
    const refused = async (error: unknown) => { await this.d.images?.remove(images); throw error; };
    // Send as is adds nothing: there the switch only allows the replies.
    const allows = await this.allowsOf(input, actor, plan.source), text = allows && action.id !== AS_IS ? `${plan.instructions}\n\n${REPLY_LINE}` : plan.instructions;
    // Built before the claim: one that can't be recorded claims nothing.
    const record = await Promise.resolve().then((): DispatchRecord => dispatchRecordSchema.parse({
      id, at: this.iso(), by: actorBy(actor), source: { kind: plan.source.kind, key: plan.source.key, title: clipText(plan.source.title, 500), url: plan.source.url }, ...(plan.also ? { also: plan.also } : {}),
      actionId: action.id, actionName: action.name, projectId: plan.where.projectId!, projectName: plan.where.projectName!, workspace: plan.workspace,
      base: plan.base?.name ?? null, branch: plan.branch, prNumber: plan.source.kind === "pr" ? plan.source.number : null, title: plan.title, nameFrom: paseoNamesFrom({ kind: plan.source.kind, words: plan.source.body, typedTitle: input.title, images: images.length }), agentLabel: plan.agent, agent: input.agent ? plan.agentPick.own ?? input.agent : null,
      promptHash: textHash(text), prompt: text, images, ...(ourLine(plan.source.body, images) ? { imagesOnly: true } : {}), typed: typedParts(input, actor, plan.source, text, action.id === AS_IS), allows, state: "queued", step: "Waiting to start", workspaceId: null, agentId: null, error: null, leftBehind: null,
      attempts: 0, nextTryAt: null, undoUntil: null, ...(input.undoMs ?? (plan.assistant ? ASSISTANT_UNDO_MS : 0) ? { undoMs: input.undoMs ?? ASSISTANT_UNDO_MS } : {}), ...(input.start ? { start: input.start } : {}),
    })).catch(refused);
    const giveBack = await this.d.claim?.(actor, { id, keys: [...plan.source.kind === "linear" && plan.source.key ? [plan.source.key] : [], ...plan.also ?? []], url: plan.source.url, projectId: plan.where.projectId, branch: plan.branch, title: plan.title, ask: askedKeys(plan.source, plan.also ?? []), ...(input.asked ? { asked: input.asked } : {}), work: workOf(plan.title, plan.source, input.context) }).catch(refused);
    const dropped: ImageRef[] = [];
    const first = await this.d.store.mutate(f => {
      // Two presses at once: the first one's record stands, and only it starts.
      if (f.records[id]) return false;
      f.records[id] = record;
      if (!input.start) f.lastProjectId = record.projectId;
      const team = plan.source.team;
      if (team && !input.start && !input.id && plan.where.how === "picked" && !f.rules[team]) f.rules[team] = record.projectId;
      const keep = new Set(recentRecords(f.records, RECORDS_MAX).map(r => r.id));
      // One still on its way is never dropped: what waits on it would read "no record" as "never started".
      for (const key of Object.keys(f.records)) if (!keep.has(key) && !DISPATCH_PENDING.includes(f.records[key]!.state)) { dropped.push(...f.records[key]!.images ?? []); delete f.records[key]; }
      return true;
    }).catch(async error => { await giveBack?.().catch(() => undefined); return refused(error); });
    // It is recorded: from here on nothing may throw, or a start that runs would read as refused (shared/errors.ts notStarted).
    if (dropped.length) await this.d.images?.remove(dropped).catch(error => this.d.log?.(`old pictures: ${errorLine(error)}`));
    if (!first) return { dispatchId: id, record: (await this.record(id))!, plan };
    this.d.onChange?.();
    this.kick(id, plan.source, action);
    return { dispatchId: id, record: this.view(record), plan, ...(input.reply && !allows ? { replyAsks: true } : {}) };
  }

  private kick(id: string, source: DispatchSource | null, action: DispatchAction | null) {
    if (this.stopped || this.running.has(id)) return;
    this.hold(id, () => this.run(id, source, action).catch(error => this.d.log?.(`dispatch ${id}: ${errorLine(error)}`)));
  }
  /** One piece of work on a dispatch at a time: held until it is over. */
  private hold(id: string, work: () => Promise<unknown>) {
    let begin = () => {};
    const begins = new Promise<void>(done => { begin = done; }), run: Run = { over: Promise.resolve(), begins, begin, ending: false };
    this.running.set(id, run);
    run.over = work().then(() => undefined, () => undefined).finally(() => { this.running.delete(id); this.schedule(); });
  }
  /** Waits for the dispatches in flight (tests, stop). */
  async settle(): Promise<void> { while (this.running.size) await Promise.all([...this.running.values()].map(r => r.over)); }

  /** A dispatch's record once it has started its agent, failed or been put off, or as it stands after `ms`. */
  async wait(id: string, ms: number): Promise<DispatchRecord | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.running.get(id)?.over, new Promise<void>(done => { timer = setTimeout(done, ms); })]);
    clearTimeout(timer);
    const r = (await this.d.store.read()).records[id];
    return r ? this.view(r) : null;
  }

  /** A dispatch's record as it stands, or null when there is none. */
  async record(id: string): Promise<DispatchRecord | null> { const r = (await this.d.store.read()).records[id]; return r ? this.view(r) : null; }
  /** Whether Paseo and its projects can be read now: a check made while they can't says nothing about the work. */
  async reachable(): Promise<boolean> { return !!await this.d.paseo().catch(() => null) && !!await this.d.projects().catch(() => null); }

  /** Image ids a record still needs (its prompt not sent yet): the worker's start sweeps the rest. */
  async imageIds(): Promise<string[]> {
    return Object.values((await this.d.store.read()).records).filter(r => r.prompt).flatMap(r => (r.images ?? []).map(i => i.id));
  }
  private async patch(id: string, change: Partial<StoredRecord>): Promise<DispatchRecord | null> {
    let done: ImageRef[] = [];
    const next = await this.d.store.mutate(f => {
      const r = f.records[id];
      if (!r) return null;
      // The prompt is gone (sent, or the dispatch failed): its images go with it.
      if (change.prompt === null && r.images?.length) { done = r.images; change = { ...change, images: [] }; }
      for (const [k, v] of Object.entries(change)) if ((r as Record<string, unknown>)[k] !== v) (r as Record<string, unknown>)[k] = v;
      return { ...r };
    });
    if (change.state === "creating" || change.state === "starting") this.running.get(id)?.begin();
    if (done.length) await this.d.images?.remove(done);
    this.d.onChange?.();
    return next;
  }

  private async run(id: string, source: DispatchSource | null, action: DispatchAction | null): Promise<void> {
    const r = (await this.d.store.read()).records[id] as StoredRecord | undefined;
    if (!r || r.state !== "queued" || !r.prompt) return;
    const paseo = await this.d.paseo().catch(() => null);
    if (!paseo) { await this.retryLater(r, "Paseo can't be reached."); return; }
    const made: Made = { ...r.made ?? { ...newIds(), sent: null } };
    const key = `follow-dispatch:${id}${made.anew ? `:${made.anew}` : ""}`, attempts = r.attempts + 1;
    // The store freezes what it keeps, so it gets a copy of `made` each time.
    /** Not answered: asked again later with the same key and words. `sent`: what Paseo was asked for by now and may have made. */
    const later: Later = async (sent, workspaceId) => {
      await this.patch(id, { made: { ...made, sent }, ...(workspaceId ? { workspaceId } : {}) });
      await this.retryLater({ ...r, attempts }, "Paseo can't be reached.");
    };
    /** Paseo stopped while making it and has none: the next ask is a new one. False: that was tried enough. */
    const anew: Anew = async (error, workspaceId) => {
      if (!PASEO_STOPPED.test(errorLine(error)) || (made.anew ?? 0) >= ANEW_MAX) return false;
      Object.assign(made, newIds(), { anew: (made.anew ?? 0) + 1 });
      await later(null, workspaceId);
      return true;
    };
    const workspace = r.workspaceId ? paseo.workspaces.ref(r.workspaceId) : await this.workspaceFor(r, paseo, made, key, later, anew);
    if (!workspace) return;
    // A workspace just made is known by now, so only its agent can be on its way.
    const before = r.workspaceId ? r.made?.sent ?? null : null;
    const fileNow = await this.d.store.read();
    const act = action ?? effectiveActions(fileNow.actions, fileNow.asIs).find(a => a.id === r.actionId) ?? null;
    let agentId: string, answered = false;
    try {
      let config = made.config;
      if (!config) {
        try { config = act ? (await this.d.agent(withAgent(act, r.agent), true)).config : {}; }
        catch (error) { if (!noAnswer(error)) throw error; await later(before, workspace.id); return; }
      }
      made.config = config; made.sent = "agent";
      await this.patch(id, { state: "starting", step: `Starting ${r.agentLabel || "the agent"}`, workspaceId: workspace.id, made: { ...made }, attempts, nextTryAt: null, error: null });
      // The pasted images go with the new agent's first message.
      const images = r.images?.length && this.d.images ? await this.d.images.read(r.images) : [];
      // An agent that can't take images starts with the words and a line saying so (the dialog said it before Start).
      const support = images.length ? imageSupport({ provider: String((config as { provider?: unknown }).provider ?? "") || null }) : null;
      const prompt = support && !support.ok ? r.prompt + imagesLeftOff(images.length, support) : r.prompt;
      const first = { ...(images.length && support?.ok ? { images } : {}) };
      try {
        agentId = (await workspace.agents.create({ config, title: r.title, prompt, ...first, idempotencyKey: key, agentId: made.agentId, onEvent: (e: { phase?: string }) => { if (e.phase === "failed") answered = true; } })).id;
      } catch (error) {
        if (!answered && noAnswer(error)) { await later(neverSent(error) ? before : "agent"); return; }
        if (!PASEO_UNSURE.test(errorLine(error)) && !PASEO_STOPPED.test(errorLine(error))) throw error;
        // Paseo restarted while it made this one. There: it has its first message, or gets it now. Not there: asked for anew.
        const there = await paseo.agents.ref(made.agentId).refresh().then(a => a ?? "none", () => null);
        if (!there) { await later("agent"); return; }
        if (there === "none") { if (await anew(error, workspace.id)) return; throw error; }
        try { if (!there.agent.lastUserMessageAt) await sendToAgent(paseo.agents.ref(made.agentId), prompt, { messageId: key, ...first }); }
        // The agent is there: its words wait, and its workspace is never archived for it.
        catch (error) { if (!noAnswer(error) && !(error instanceof TurnBusy)) throw error; await later("agent"); return; }
        agentId = made.agentId;
      }
    } catch (error) {
      // a-failed-dispatch-leaves-nothing-behind: the workspace just created goes again, as Report an issue's Send does.
      const archived = await paseo.workspaces.archive(workspace.id).then(archivedNow, () => false);
      await this.patch(id, { state: "failed", error: errorLine(error), leftBehind: archived ? "The workspace was archived again; nothing is left behind." : "The workspace couldn't be archived; archive it from Paseo's sidebar.", workspaceId: archived ? null : workspace.id, prompt: null, made: undefined });
      return;
    }
    const done = await this.patch(id, { state: "created", step: null, agentId, prompt: null, made: undefined, undoUntil: this.iso(this.now() + (r.undoMs ?? UNDO_WINDOW_MS)) });
    if (done && act) await this.d.afterCreate?.(done, source ?? { kind: r.source.kind, key: r.source.key, title: r.source.title, url: r.source.url, body: "", team: null, repo: null, number: r.prNumber, branchHint: null, state: null, read: false }, act).catch(error => this.d.log?.(`dispatch ${id} after create: ${errorLine(error)}`));
  }

  /** The start's workspace: made now, or found when an earlier ask for it wasn't answered. Null: it waits or failed, and the record says so. */
  private async workspaceFor(r: StoredRecord, paseo: DispatchPaseo, made: Made, key: string, later: Later, anew: Anew): Promise<WorkspaceHandle | null> {
    const id = r.id, before = made.sent;
    const noProject = r.projectId === NO_PROJECT_ID;
    // Only a list that was read can say the project is gone: the worker starts before Paseo listens.
    const projects = noProject ? [] : await this.d.projects().catch(() => null);
    if (!projects) { await later(before); return null; }
    const project = projects.find(p => p.id === r.projectId);
    if (!project && !noProject) { await this.patch(id, { state: "failed", step: "Finding the project", error: `${r.projectName} isn't in Paseo any more.`, leftBehind: before ? CHECK_SIDEBAR : "Nothing was created.", prompt: null, made: undefined }); return null; }
    const local = r.workspace === "local";
    made.sent = "workspace";
    await this.patch(id, { state: "creating", step: noProject ? "Creating the workspace" : local ? `Opening ${project!.name}` : r.prNumber ? `Checking out ${bareRef(r.prNumber)}` : `Creating the worktree from ${r.base}`, attempts: r.attempts + 1, nextTryAt: null, error: null, made: { ...made } });
    const mine = paseo.workspaces.ref(made.workspaceId);
    /** Whether it is in Paseo: null when Paseo doesn't say. */
    const there = () => mine.refresh().then(w => !!w && !w.archivedAt, () => null);
    // Asked for before, with no answer: looked for first.
    if (before && await there()) return mine;
    let answered = false;
    try {
      const sourceSpec = !project ? { kind: "managed_directory" } : local ? { kind: "directory", path: project.path, projectId: project.id }
        : r.prNumber ? { kind: "worktree", projectId: project.id, action: "checkout", githubPrNumber: r.prNumber, checkoutSource: { kind: "change_request", forge: "github", number: r.prNumber } }
        : { kind: "worktree", projectId: project.id, action: "branch-off", baseBranch: r.base, branchName: r.branch };
      // Named as Paseo's New workspace names it, unless Dispatch's title is the right name (invariant 458).
      return await paseo.workspaces.create({ ...workspaceName(r.title, r.nameFrom), source: sourceSpec, idempotencyKey: key, workspaceId: made.workspaceId, onEvent: (e: { phase?: string }) => { if (e.phase === "failed") answered = true; } });
    } catch (error) {
      if (!answered && noAnswer(error)) { await later(neverSent(error) ? before : "workspace"); return null; }
      // Paseo said no. "Nothing was created." takes its word that the workspace isn't there, not the error alone.
      const found = await there();
      if (found) return mine;
      if (found === null) { await later("workspace"); return null; }
      if (await anew(error)) return null;
      await this.patch(id, { state: "failed", error: errorLine(error), leftBehind: made.anew || PASEO_UNSURE.test(errorLine(error)) ? CHECK_SIDEBAR : "Nothing was created.", prompt: null, made: undefined });
      return null;
    }
  }

  private async retryLater(r: DispatchRecord, why: string) {
    const attempts = Math.max(r.attempts, 1), run = this.running.get(r.id);
    // Before the record says so: whoever reads "queued" from here on knows this run is only ending.
    if (run) run.ending = true;
    await this.patch(r.id, { state: "queued", step: "Waiting for Paseo", error: why, attempts, nextTryAt: this.iso(this.now() + retryDelay(attempts)) });
  }

  /** One timer for the earliest queued retry; none while nothing is queued (nothing runs while New is idle). */
  private schedule() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (this.stopped) return;
    void this.d.store.read().then(file => {
      const due = Object.values(file.records).filter(r => r.state === "queued" && r.nextTryAt && !this.running.has(r.id)).map(r => Date.parse(r.nextTryAt!)).sort((a, b) => a - b)[0];
      if (due === undefined || this.stopped) return;
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(() => { this.timer = null; void this.retryDue(); }, Math.max(0, due - this.now()));
      this.timer.unref?.();
    });
  }
  private async gated(id: "dispatch:run"): Promise<boolean> { try { return await this.d.featureGate?.(id) ?? true; } catch { return true; } }
  private async requireOn(): Promise<void> { if (!await this.gated("dispatch:run")) throw new Refused(featureOffMessage("dispatch")); }
  /** Runs every queued dispatch whose retry is due (the timer, the worker's start, a reconnect, the switch turned on). */
  async retryDue(): Promise<void> {
    // Off: the queued ones wait as they are; turning Dispatch on calls this again (index.server.ts features.onSet).
    if (!await this.gated("dispatch:run")) return;
    const file = await this.d.store.read();
    for (const r of Object.values(file.records)) if (r.state === "queued" && (!r.nextTryAt || Date.parse(r.nextTryAt) <= this.now())) this.kick(r.id, null, null);
    this.schedule();
  }
  /**
   * At the worker's start: a dispatch that was creating or starting when the worker stopped can't be known to have
   * finished, so it is asked for again under its own key, which never makes a second one. One from before starts had a
   * key is failed with what to check. Queued ones are retried.
   */
  async start(): Promise<void> {
    await this.d.store.mutate(f => {
      // One this worker is running itself was not cut off: a start that couldn't be read is read again later.
      for (const r of Object.values(f.records) as StoredRecord[]) if ((r.state === "creating" || r.state === "starting") && !this.running.has(r.id)) {
        if (r.made && r.prompt) { f.records[r.id] = { ...r, state: "queued", step: "Waiting for Paseo", nextTryAt: null } as StoredRecord; continue; }
        f.records[r.id] = { ...r, state: "failed", error: "Follow-up restarted while this was starting.", leftBehind: r.workspaceId ? "Check Paseo's sidebar: the workspace may be there without its agent." : "Check Paseo's sidebar before starting it again.", prompt: null, images: [] };
      }
    });
    await this.retryDue();
  }
  stop() { this.stopped = true; if (this.timer) clearTimeout(this.timer); this.timer = null; }

  /** Cancel a dispatch still waiting for Paseo. Two presses at once are one cancel. */
  cancel(dispatchId: string): Promise<DispatchRecord> {
    const going = this.cancelling.get(dispatchId);
    if (going) return going;
    const work = this.cancelWaiting(dispatchId).finally(() => { this.cancelling.delete(dispatchId); });
    this.cancelling.set(dispatchId, work);
    return work;
  }
  /**
   * A record can say "queued" while a run still holds it: one that was just put off, or a try that may be. That run is
   * waited for and the record read again. One that really starts it is never cancelled here.
   */
  private async cancelWaiting(dispatchId: string): Promise<DispatchRecord> {
    let timer: ReturnType<typeof setTimeout> | undefined, late = false;
    const limit = new Promise<void>(done => { timer = setTimeout(() => { late = true; done(); }, UNDO_WAIT_MS); });
    try {
      for (;;) {
        this.cancellable((await this.d.store.read()).records[dispatchId]);
        const run = this.running.get(dispatchId);
        if (!run) break;
        if (late) throw new Error(ALREADY_STARTING);
        await Promise.race(run.ending ? [run.over, limit] : [run.over, run.begins, limit]);
      }
    } finally { clearTimeout(timer); }
    // Held as a run is while its workspace is archived, so a retry coming due meanwhile doesn't start an agent in it.
    const work = this.cancelNow(dispatchId);
    this.hold(dispatchId, () => work);
    return work;
  }
  private cancellable(r: StoredRecord | undefined): StoredRecord {
    if (!r) throw new Error("No such dispatch. It may be older than the last 50.");
    if (r.state !== "queued") throw new Error(r.state === "creating" || r.state === "starting" ? ALREADY_STARTING : "Only a dispatch waiting for Paseo can be cancelled.");
    if (r.made?.sent) throw new Error("Paseo was asked for it already and hasn't answered, so it may be there. Undo is offered once it answers.");
    return r;
  }
  private async cancelNow(dispatchId: string): Promise<DispatchRecord> {
    const r = this.cancellable((await this.d.store.read()).records[dispatchId]);
    // Its workspace is made, its agent isn't: that one goes too.
    if (r.workspaceId) { const paseo = await this.d.paseo(); if (!paseo || !archivedNow(await paseo.workspaces.archive(r.workspaceId))) throw new Error("Paseo couldn't archive its workspace. Try again in a moment."); }
    return (await this.patch(dispatchId, { state: "cancelled", step: null, nextTryAt: null, prompt: null }))!;
  }
  /**
   * Undo: cancel a dispatch still waiting for Paseo, or archive the workspace a dispatch created, within UNDO_WINDOW_MS (the developer's click or an agent's confirmed
   * plan; Paseo can bring an archived workspace back from its History).
   */
  undo(dispatchId: string): Promise<DispatchRecord> {
    // Two presses at once are one Undo: the later check would read a workspace that is already gone.
    const going = this.undoing.get(dispatchId);
    if (going) return going;
    const work = this.undoNow(dispatchId).finally(() => { this.undoing.delete(dispatchId); });
    this.undoing.set(dispatchId, work);
    return work;
  }
  private undoing = new Map<string, Promise<DispatchRecord>>();
  private async undoNow(dispatchId: string): Promise<DispatchRecord> {
    const r = (await this.d.store.read()).records[dispatchId];
    if (!r) throw new Error("No such dispatch. It may be older than the last 50.");
    // Still waiting for Paseo: nothing exists yet, so Undo is a cancel.
    if (r.state === "queued") return this.cancel(dispatchId);
    if (!undoable(r, this.now())) throw new Error(r.state === "undone" ? "Already undone." : r.state !== "created" ? "Only a created workspace can be undone." : `Undo was offered for ${r.undoMs ? "an hour" : "10 minutes"} after the start. "${r.title}" is still there: archive it from Paseo's sidebar.`);
    const paseo = await this.d.paseo();
    if (!paseo) throw new Error("Paseo can't be reached. Try again in a moment.");
    const held = r.undoMs ? await this.d.stopAndCheck?.(r) : null;
    if (held) return this.told((await this.patch(dispatchId, { state: "undone", undoUntil: null, leftBehind: held }))!);
    if (!archivedNow(await paseo.workspaces.archive(r.workspaceId!))) throw new Error("Paseo didn't archive it: something in it isn't saved yet. Archive it from Paseo's sidebar.");
    return this.told((await this.patch(dispatchId, { state: "undone", undoUntil: null }))!);
  }
  private async told(record: DispatchRecord): Promise<DispatchRecord> { await this.d.undone?.(record).catch(() => undefined); return record; }

  // ---------- settings ----------

  /**
   * Change the actions: add, edit, move, hide or show, reset a built-in, delete one of yours. Each written action is
   * validated (placeholders included) before anything is saved.
   */
  async setActions(change: ActionChange, actor: Actor = { kind: "developer" }, /** The action's agent names only what changes. */ parts = false): Promise<{ actions: DispatchAction[] }> {
    const by = actorBy(actor);
    const next = await this.d.store.mutate(f => {
      const list = effectiveActions(f.actions, f.asIs).map(a => ({ ...a }));
      const at = (id: string) => { const i = list.findIndex(a => a.id === id); if (i < 0) throw new Error(`No action "${id}". dispatch_actions lists them.`); return i; };
      switch (change.op) {
        case "upsert": {
          const v = validateAction({ ...parts ? actionAfter(list.find(a => a.id === change.action.id), change.action) : change.action, by });
          if (!v.ok) throw new Error(v.reason);
          const i = list.findIndex(a => a.id === v.action.id);
          const prior = i >= 0 ? list[i] : null;
          const action = { ...v.action, ...(prior?.builtin ? { builtin: prior.builtin } : { builtin: undefined }) };
          if (!action.builtin) delete action.builtin;
          if (i >= 0) list[i] = action; else { if (list.length >= ACTIONS_MAX) throw new Error(`${ACTIONS_MAX} actions at most. Delete one first.`); list.push(action); }
          break;
        }
        case "move": { const i = at(change.id); const [a] = list.splice(i, 1); list.splice(Math.max(0, Math.min(list.length, change.to)), 0, a); break; }
        case "hide": { const i = at(change.id); list[i] = { ...list[i], hidden: change.hidden, by }; break; }
        case "reset": {
          const i = at(change.id);
          const id = list[i].builtin;
          if (!id) throw new Error("Only a built-in action can be reset.");
          list[i] = { ...builtinAction(id) };
          // Its place is its own too (`asIs`), so it goes back to the end.
          if (id === AS_IS) list.push(...list.splice(i, 1));
          break;
        }
        case "delete": {
          const i = at(change.id);
          if (list[i].builtin) throw new Error("A built-in action can be hidden, not deleted.");
          list.splice(i, 1);
          break;
        }
        case "reset-all": { f.actions = null; delete f.asIs; return effectiveActions(null); }
      }
      Object.assign(f, savedActions(list, f.actions));
      return list;
    });
    this.d.onChange?.();
    return { actions: next };
  }
  /** Rules (team -> project), bases (project -> branch) and the no-team rule. null removes one. */
  async setSettings(change: SettingsChange): Promise<Awaited<ReturnType<DispatchService["settings"]>>> {
    const projects = await this.d.projects().catch(() => [] as DispatchProject[]);
    const known = (id: string) => { if (projects.length && !projects.some(p => p.id === id)) throw new Error(`No project ${id}. dispatch_settings lists them.`); };
    for (const projectId of Object.values(change.rules ?? {})) if (projectId) known(projectId);
    for (const projectId of Object.keys(change.bases ?? {})) known(projectId);
    await this.d.store.mutate(f => {
      for (const [team, projectId] of Object.entries(change.rules ?? {})) { if (projectId) f.rules[team.toUpperCase()] = projectId; else delete f.rules[team.toUpperCase()]; }
      for (const [projectId, base] of Object.entries(change.bases ?? {})) { if (base) f.bases[projectId] = base; else delete f.bases[projectId]; }
      if (change.noTeam) f.noTeam = change.noTeam;
    });
    this.d.onChange?.();
    return this.settings();
  }
}

export type ActionChange =
  | { op: "upsert"; action: Omit<DispatchAction, "by"> }
  | { op: "move"; id: string; to: number }
  | { op: "hide"; id: string; hidden: boolean }
  | { op: "reset"; id: string }
  | { op: "delete"; id: string }
  | { op: "reset-all" };
export type SettingsChange = { rules?: Record<string, string | null>; bases?: Record<string, string | null>; noTeam?: "last" | "ask" };
