import { sendToAgent } from "./worker-send";
import { clipText } from "../shared/clip-text";
import { isImageLine } from "../shared/images";
import { picksOwnMode, withoutFacts, type HelperLaunch } from "../shared/launch-mode";
import { workspaceName } from "../shared/workspace-name";
import { writeFileAtomic } from "./atomic-write";
import { jsonIfThere, NotRead } from "./kept-file";
import { CARD_CLICKS_MAX, clickLine, type CardClick } from "../shared/card-prs";
import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { resolveDispatchHost } from "../shared/dispatch-host";
import type { FleetRecord, OutboxItem } from "../shared/assistant-host";
import { z } from "zod";
import { agentActor, DEVELOPER, ledgerBy, type Actor } from "../shared/actor";
import type { InboxRow } from "../shared/inbox";
import { assistantAsks, type State } from "../shared/model";
import { assistantAlerts } from "../shared/attention";
import type { Priority } from "../shared/priorities";
import type { Brief } from "../shared/brief";
import { flagHeadline } from "../shared/headline";
import { rowFlagHeadline, tailSteps, HOME_GROUPS, type PaseoWorkspaceLite, type TailStep } from "../shared/home";
import { isOpen as questionOpen } from "../shared/questions";
import { classify, latestPrompt, ledgerSender, type Sources } from "./inbox-classifier";
import { CHANNEL_NAMES, type ChannelId } from "../shared/channel-id";
import { NO_WAY_BACK, answerThere, noticeOrigin, noticeThreads, relayPrompt, type RelayOrigin } from "../shared/relay";
import { channelOf, threadOf, threadsOf } from "../shared/channel";
import {
  EMPTY_OVERSEER, OVERSEER_LABEL, OVERSEER_TITLE, LEGACY_OVERSEER_TITLE, answersOf, pressFor, startKeyOf, workRefs, branchFor, digestFile, forwardText, pressedText, uncheckedText, unprovenText, forwardedSender, linearKeys,
  overseerStateSchema, pageRows, type DigestFile, routeDecision, scoreCandidates, workspaceTitleFor, workstreams, type OverseerState, type WorkstreamRow,
} from "../shared/overseer";
import { overseerPrompt } from "./overseer-prompt-source";
import { AS_IS, BRIEF_MAX, HANDOFF_ACTION, HANDOFF_LINE, ISSUES_MAX, alsoLine, briefLines, parseSource, titleFor, type Said } from "../shared/dispatch";
import { issueLink } from "../shared/issue-workspace";
import { askedKeys, withNotes } from "./dispatch";
import { findQuote, noQuoteLine, REQUEST_USED, shortFor, useOf, type Found, type Quote, type RequestUse } from "./open-requests";
import { handoffNote, type HandoffOrigin } from "../shared/handoff";
import { isLoaded, type LoadSignals } from "../shared/agent-load";
import { conversationGone } from "./agent-load";
import { transcriptTail } from "./transcript";
import { modelName, resolveAgentPick, type AgentPick, type Catalog } from "../shared/agent-settings";
import { refOf } from "../shared/forge";
import { linearKey } from "../shared/linked";
import { passedOn } from "../shared/message-sender";
import { lastUnproven, theirMessages } from "./their-word-gate";
import { developerTurns } from "./start-workspace";
import { chatPages, chatTail, type TailPage } from "./chat-tail";
import { recordOf } from "./agent-records";
import { cardBrief, unrecorded, usedUp, type FrozenPlan, type AskedStart, type HeldPlans, type UsedPress } from "./held-plans";

type AgentSnapshot = LoadSignals & { id: string; provider?: string; cwd?: string; persistence?: { sessionId: string; nativeHandle?: string } | null; workspaceId?: string | null; archivedAt?: string | null; title?: string | null; labels?: Record<string, string> };
/** The slice of the plugin's Paseo API the Overseer uses. Typed loosely so tests can pass a fake. */
export type OverseerPaseo = {
  workspaces: {
    create(options: Record<string, unknown>): Promise<{ id: string; agents: { create(options: Record<string, unknown>): Promise<{ id: string }> } }>;
    ref(id: string): { refresh(): Promise<{ archivedAt?: string | null; archivingAt?: string | null } | null> };
    archive?(id: string): Promise<unknown>;
  };
  agents: {
    ref(id: string): {
      refresh(): Promise<{ agent: AgentSnapshot } | null>;
      send(text: string, options?: Record<string, unknown>): Promise<void>;
      timeline: { refetch(options: Record<string, unknown>): Promise<TailPage> };
    };
  };
  projects?: { list(): Promise<unknown> };
  providers?: { listModels(provider: string): Promise<unknown> };
};

/** The backstop: while an Overseer exists, its digest is built at least this often, so the hook's fallback is bounded. */
export const DIGEST_BACKSTOP_MS = 10 * 60_000;

type StartArgs = { task?: string; title?: string; project?: string; linear_key?: string; linear_keys?: string[]; asked?: string; base?: string; provider?: string; model?: string; thinking?: string; host?: string; pr?: boolean };
/** start_workspace's own agent pick, or null when it names none (New's default agent). */
const agentPickOf = (a: StartArgs): AgentPick | null => a.provider || a.model || a.thinking ? { ...(a.provider ? { provider: a.provider } : {}), ...(a.model ? { model: a.model } : {}), ...(a.thinking ? { thinking: a.thinking } : {}) } : null;

const STARTING_NOTE = "Starting in the background; the developer sees it in New's recent list and can Undo for an hour.";
/** The GitHub issue some work names, as the gate asks about it where Dispatch doesn't read the source itself. */
const taskRef = (task: string) => workRefs([task])[0] ?? null;
/** Only the developer's yes is missing (a-press-runs-its-plan). */
const ASK_NEXT = "Only the developer's go-ahead is missing. Ask with needs_you and put approves: [askPlanId] on the option that starts it: the card then says what a press starts, and their press starts it. Don't start it yourself.";
/** No press and no quote: the Assistant's own idea, as far as anyone can tell. */
const OWN_IDEA = "Nothing here says the developer asked for this. If they did, pass their own words in asked, quoted exactly as they wrote them. If it is your idea, put it on a card. Nothing started.";
/** New's dispatch (server/dispatch.ts), which start_workspace runs through as an alias of `dispatch` with Create PR. */
export type OverseerDispatch = {
  preview(input: Record<string, unknown>, actor: Actor): Promise<{ blockers: string[]; hash: string; title: string; branch: string | null; base: { name: string } | null; where: { projectName: string | null; projectId: string | null }; instructions: string; agent?: string; gate?: string; said?: Said; workspace?: string; agentPick?: { own?: AgentPick }; taken?: { key: string; workspaceId: string; title: string }[] }>;
  dispatch(input: Record<string, unknown>, actor: Actor): Promise<{ dispatchId: string; record: { title: string; branch: string | null; projectName: string }; plan?: { said?: Said } | null }>;
  projects(): Promise<{ id: string; name: string }[]>;
  record?(id: string): Promise<{ title: string; workspaceId: string | null } | null>;
};


/** A turn's own prompt is recorded a moment before the turn is said to have started. */
const TURN_SLACK_MS = 10_000;
const wordsOf = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []);
/** The prompt a turn's forward passes on: the newest, unless an earlier one holds most of its words and the newest doesn't. */
function promptFor(prompts: readonly string[], words: string): string | null {
  const asked = [...wordsOf(words)], latest = prompts.at(-1) ?? null;
  if (!latest || !asked.length) return latest;
  const share = (text: string) => { const has = wordsOf(text); return asked.filter(w => has.has(w)).length / asked.length; };
  const [best, at] = prompts.reduce<[string, number]>((a, p) => share(p) >= a[1] ? [p, share(p)] : a, [latest, 0]);
  return at >= 0.5 && share(latest) < at / 2 ? best : latest;
}

export type OverseerDeps = {
  directory: string;
  /** When the turn an agent runs now started, or null: a message steered into it isn't what the turn before it was about. */
  turnStart?: (agentId: string) => number | null;
  /**
   * The Assistant's handoffs (server/handoffs.ts, assistant-hands-big-work-to-a-workspace): a start with pr=false is
   * recorded with where it was asked, so the workspace's start, Done and asks come back there. Absent (tests): not kept.
   */
  handoffs?: { started(input: { dispatchId?: string; workspaceId?: string; agentId?: string; title: string; origin: HandoffOrigin; startOnly?: true }): Promise<void>; saidOn?(dispatchId: string): Promise<HandoffOrigin> };
  store: { snapshot(): Promise<State> };
  inbox: { list(): Promise<{ rows: InboxRow[] }>; brief(agentId: string): Promise<Brief | null>; noteDelivery(agentId: string, messageId: string | null, by?: "developer" | `agent:${string}`, written?: string): Promise<void> };
  priorities: { read(): Promise<Priority[]> };
  /** Who sent a message (the inbox's ledger and other plugins' files): the new-workspace gate reads the same sources as Needs-you. */
  sources?: Sources;
  /** Paseo's workspace descriptors (name, project, branch): metadata only, cached. `fresh` for tool calls. */
  workspaces(fresh?: boolean): Promise<(PaseoWorkspaceLite & { projectId?: string | null })[]>;
  /** Background work waits while this is true: the resource governor's verdict (server/governor.ts). */
  tight?: () => Promise<boolean>;
  /** Whether Paseo reads a stopped agent's chat without starting the agent (0.22). Absent: no. */
  storedChats?: () => Promise<boolean>;
  /** Settings: what happens with work the developer didn't ask for. Absent: "ask". */
  ownIdeas?: () => Promise<"ask" | "do">;
  /** The active window, for workspaces Follow-up doesn't track. */
  windowMs?: () => Promise<number>;
  enabled(): Promise<boolean>;
  /** The Linear team prefixes Follow-up knows (shared/linked.ts `knownTeams`): keys in the developer's words count only for these. */
  linearTeams?: () => Promise<string[]>;
  /** Whether a Linear server here has the organization of this issue's link (Dispatch's `linear.reads`). */
  linearReads?: (key: string, url: string) => Promise<boolean>;
  /** Paseo's provider catalog, for start_workspace's own agent pick when New's dispatch isn't wired (it checks its own). */
  catalog?: () => Promise<Catalog | null>;
  /**
   * Puts a forward on the message queue (server/message-queue.ts): saved, sent in the background, retried until it
   * lands. The tool replies once it is queued. Absent (tests), the forward is sent directly.
   */
  enqueue?(agentId: string, text: string, messageId: string, by?: "developer", from?: string): void;
  /**
   * Records a relayed request (shared/relay.ts): a Your-questions request asked of `agentId` through the Assistant,
   * whose id the relay carries so the answer (context_reply, or the turn's end) comes back to where it was asked
   * (`origin`). `refused` when that agent can't answer with context_reply (not a tracked workspace's main agent or
   * contributor). Absent (tests of the plain forward), every send is a plain forward.
   */
  relay?(input: { agentId: string; ask: string; origin: RelayOrigin | null }): Promise<{ id: string } | { refused: string }>;
  /** Takes back a request whose message never went out. */
  withdraw?(id: string): Promise<unknown>;
  /** Whose chat a prompt from a line came from (a-line-answers-the-person-who-asked); null when several could have written it, undefined when there is nothing to keep. */
  asker?(channel: ChannelId, prompt: string): Promise<string | null | undefined>;
  /** The permission part of an agent's launch config (shared/launch-mode.ts), from Paseo's catalog and config. */
  launch?: HelperLaunch;
  /** The "overseer" role from Settings -> Agents. Default: Claude, newest Opus, bypass. */
  agent?: () => Promise<OverseerAgentSetting>;
  /** Harness override ("provider/model", from FOLLOW_UP_OVERSEER_PROVIDER): wins over the setting. */
  provider?: string;
  /**
   * Compass's digest block (compass-without-the-overseer): this week's plan and the live notes, built from Compass's own notes
   * only when the digest is. The Overseer never reads a Compass source.
   */
  compass?: () => Promise<string[]>;
  /** Display's filters in words (shared/filters.ts filterName), null with none on: one line of the digest. */
  filters?: () => Promise<string | null>;
  /** Re-rank Home's Priority sort now (the ranker); Tom asked the Overseer for it. */
  rerank?: () => Promise<unknown>;
  now?: () => number;
  /**
   * Paseo's workspace titles (server/rename.ts `renameDaemon`: a paged workspace read and set_workspace_title; never
   * an agent read). Names the Assistant's workspace "Assistant" (`assistantTitle`). Absent (tests), nothing is named.
   */
  titles?: { get(workspaceId: string): Promise<{ title: string | null; name: string; project?: { id: string; rootPath: string | null; customName: string | null } } | null>; set(workspaceId: string, title: string | null): Promise<void> };
  /**
   * Paseo's project rename (label only: customName, the folder never moves). Paseo's header shows the project beside
   * the workspace title, and without a label that is the folder, `overseer-home` (`assistantProjectName`). Absent
   * (tests, an older Paseo): the project keeps its name.
   */
  renameProject?: (projectId: string, name: string) => Promise<void>;
  /** How long one naming write may take before it counts as failed (`NAMING_STEP_MS`); tests shorten it. */
  namingStepMs?: number;
  /** Paseo's update_agent (name only), for the agent an older version titled "Overseer". Absent: the agent keeps it. */
  renameAgent?: (agentId: string, name: string) => Promise<void>;
  /** That agent's title now. Not the caller's `paseo`: naming goes on after the reply, when an RPC's client is closed. */
  agentTitle?: (agentId: string) => Promise<string | null>;
  /**
   * one-assistant-on-one-host (invariant 478, server/fleet.ts): with two hosts or more, the label of the host the
   * Assistant lives on when that isn't this one (null here or with one host; throws while it can't be read), the other hosts' rows the app carried
   * here, and the queue for a send to an agent on another host. Absent (tests, one host): this host's alone.
   */
  fleet?: {
    elsewhere(): string | null;
    merged(rows: readonly WorkstreamRow[]): WorkstreamRow[];
    hostOfAgent(agentId: string): { hostId: string; label: string; at: number; rows?: readonly { agentId: string | null; ask: string | null; title?: string | null }[] } | null;
    queue(host: { hostId: string; label: string }, agentId: string, text: string, by?: "developer"): Promise<{ id: string }>;
    /** start_workspace's `host` (dispatch-starts-on-the-chosen-host, invariant 505): the hosts (throws for a named one while they can't be read), and the queue for another's. */
    record?(host?: string): FleetRecord | null;
    queueDispatch?(host: { hostId: string; label: string }, input: NonNullable<OutboxItem["dispatch"]>, text: string, start?: OutboxItem["start"]): Promise<{ id: string }>;
  };
};

/**
 * The title the Assistant's workspace should get, or null to leave it: only a workspace with no title (Paseo shows its
 * folder, `overseer-home`) or the title an older version gave it ("Overseer") is renamed; any other title is the
 * developer's own and stays (the-assistant-is-never-the-overseer).
 */
export function assistantTitle(current: { title: string | null } | null): string | null {
  if (!current) return null;
  const t = current.title?.trim() ?? "";
  return !t || t === LEGACY_OVERSEER_TITLE ? OVERSEER_TITLE : null;
}

/**
 * The label the Assistant's Paseo project should get, or null to leave it. Paseo's header shows the project beside the
 * workspace title, and a project without a label shows its folder, `overseer-home` (a data path that keeps its name, so
 * the Assistant's history and cwd never move). Only the project rooted at the Assistant's own folder is labelled, and
 * only while it has no label or the old one; a name the developer gave stays. "Assistant", like the title, so Paseo
 * shows the header once ("Assistant") instead of a second, made-up word (the-assistant-is-never-the-overseer).
 */
export function assistantProjectName(project: { rootPath: string | null; customName: string | null } | null | undefined, home: string): string | null {
  if (!project?.rootPath || resolve(project.rootPath) !== resolve(home)) return null;
  const name = project.customName?.trim() ?? "";
  return !name || name === LEGACY_OVERSEER_TITLE ? OVERSEER_TITLE : null;
}

export const OVERSEER_TOOLS = ["workstreams", "agent_digest", "route_candidates", "send_to_agent", "start_workspace", "rerank"] as const;
export type OverseerTool = typeof OVERSEER_TOOLS[number];
const id = z.string().trim().min(1).max(200);
export const OVERSEER_INPUT: Record<OverseerTool, z.ZodType> = {
  workstreams: z.strictObject({ page: z.number().int().min(1).optional(), size: z.number().int().min(1).max(100).optional(), group: z.enum(HOME_GROUPS).optional(), query: z.string().trim().max(200).optional() }),
  agent_digest: z.strictObject({ agentId: id, steps: z.number().int().min(1).max(30).optional() }),
  route_candidates: z.strictObject({ ask: z.string().trim().min(1).max(4000) }),
  send_to_agent: z.strictObject({ agentId: id, text: z.string().trim().min(1).max(20_000), reply_to_ask: z.boolean().optional(), question: z.boolean().optional(), thread: z.string().trim().max(40).optional(), dry_run: z.boolean().optional() }),
  rerank: z.strictObject({}),
  start_workspace: z.strictObject({ task: z.string().trim().min(1).max(20_000).optional(), title: z.string().trim().min(1).max(80).optional(), project: id.optional(), linear_key: z.string().trim().max(30).optional(), base: z.string().trim().max(200).optional(), linear_keys: z.array(z.string().trim().min(2).max(30)).min(1).max(ISSUES_MAX).optional(),
    // The new agent (invariant 369), as Dispatch's Agent chip: ids or labels from agent_settings; absent, New's default agent.
    provider: z.string().trim().min(1).max(60).optional(), model: z.string().trim().min(1).max(120).optional(), thinking: z.string().trim().min(1).max(60).optional(),
    // The developer's own words this stands on, quoted (a-true-quote-starts-it).
    asked: z.string().trim().min(1).max(4000).optional(),
    // Where it starts (invariant 505): a host's label or id; another host's start is queued and goes through the app.
    host: z.string().trim().min(1).max(200).optional(),
    // false: the Assistant's handoff of a job that needs no PR (assistant-hands-big-work-to-a-workspace), New's hidden
    // "task" action; absent or true, Create PR.
    pr: z.boolean().optional(),
    planId: id.optional(), confirm: z.boolean().optional() }),
};

/** How many of the agents it ran as before are looked in for the developer's words. */
const BEFORE_MAX = 5;
/** How long a dry run of send_to_agent can go on a card. */
const SEND_PLAN_MS = 5 * 60_000;
/** heard-words-allow-nothing: said with a reply that doesn't settle the ask it is about. */
const ASK_STANDS = "That agent's ask is still open (askOpenWhy): never tell the developer it is answered. Say in one line that they can press it on its card or type it.";
/** The Assistant's chat couldn't be read: what the agent was told, so it says no more than that. */
const NOT_CHECKED = "Your chat with the developer couldn't be read, so the message says it comes from you and that Follow-up couldn't check whether the developer wrote it.";
type SendArgs = { agentId: string; text: string; reply_to_ask?: boolean; question?: boolean; thread?: string; dry_run?: boolean };

const ENSURE_EVERY_MS = 10 * 60_000;
/** One naming write (title, project label, agent title) that hasn't settled by then counts as failed and is retried. */
export const NAMING_STEP_MS = 30_000;
const clip = (s: string, n: number) => clipText(s, n);

/**
 * The Overseer's lifecycle and tools. One long-lived Claude agent in a Follow-up-managed workspace, created on the
 * developer's first click, recreated with a handoff summary if it is archived. State lives in overseer.json.
 */
/** One read of the Assistant's chat: the developer's latest message, theirs newest first, the cards, and what was started on their words. */
/** What a start stands on: why it can't go, or what it uses up, and the words it was asked for in. */
type Grounds = { refusal: string | null; said?: Said; /** The message quoted, as it came. */ prompt?: string; /** What they said for the new agent, in the order they wrote it. */ notes: string[]; presses: UsedPress[]; requests: RequestUse[] };

export class Overseer {
  private plans = new Map<string, { expiresAt: number; /** With the confirming call's own client: the dry run's is closed by then (an-rpc-s-client-ends-with-it). */ run: (paseo: OverseerPaseo, asked?: string) => Promise<unknown>; /** What a card's option can hold (server/held-plans.ts). */ frozen?: FrozenPlan; /** The developer's words the dry run was given. */ asked?: string }>();
  private starting: Promise<OverseerState> | null = null;
  private written: string | null = null;
  private writtenAt: string | null = null;
  /** Serialises every read-modify-write of overseer-card-clicks.json, so a press recorded mid-build is never lost. */
  private clicksLock: Promise<unknown> = Promise.resolve();
  private withClicks<T>(fn: () => Promise<T>): Promise<T> { const run = this.clicksLock.then(fn, fn); this.clicksLock = run.catch(() => undefined); return run; }
  private builtAt = -Infinity;
  /** Digest builds since start, for tests and the scale check. */
  digestBuilds = 0;
  private checkedAt = 0;
  /** The workspace whose title this worker already checked (once per worker, per workspace). */
  private named: string | null = null;
  constructor(private d: OverseerDeps) {}
  private now() { return this.d.now?.() ?? Date.now(); }
  private get path() { return join(this.d.directory, "overseer.json"); }
  /** The Assistant's folder: its agents' cwd. A data path, so it keeps its old name (assistantProjectName). */
  private get home() { return join(this.d.directory, "overseer-home"); }
  get digestPath() { return join(this.d.directory, "overseer-digest.json"); }
  get asksPath() { return join(this.d.directory, "assistant-asks.json"); }
  private get clicksPath() { return join(this.d.directory, "overseer-card-clicks.json"); }

  /**
   * Presses on the Assistant's cards still in the digest (docs/assistant-cards.md): the ones no turn carried yet, and
   * the ones the current turn carried (`sentAt`, its build), kept until the next turn starts so a rebuild before the hook
   * reads (another press, the backstop) never drops them.
   */
  async cardClicks(): Promise<(CardClick & { sentAt?: string })[]> { return this.keptClicks().catch(() => this.unsavedClicks); }
  /** Presses not in the file yet: it couldn't be read, so nothing was saved over it. */
  private unsavedClicks: CardClick[] = [];
  /** The same for whoever saves them: throws when the file can't be read (a-failed-read-is-not-nothing). */
  private async keptClicks(): Promise<(CardClick & { sentAt?: string })[]> {
    const v = await jsonIfThere<{ clicks?: CardClick[] }>(this.clicksPath);
    return [...Array.isArray(v?.clicks) ? v.clicks : [], ...this.unsavedClicks];
  }
  /** Keeps one press for the next turn's digest (the newest CARD_CLICKS_MAX) and rebuilds the digest so the hook sees it. */
  async recordCardClick(click: CardClick): Promise<void> {
    await this.withClicks(async () => {
      this.unsavedClicks = [...this.unsavedClicks, { ...click, id: click.id ?? randomUUID() }].slice(-CARD_CLICKS_MAX);
      await atomic(this.clicksPath, { version: 1, clicks: (await this.keptClicks()).slice(-CARD_CLICKS_MAX) });
      this.unsavedClicks = [];
    }).catch(error => { if (!(error instanceof NotRead)) throw error; }); // kept here: the next press or turn saves it
    await this.writeDigest().catch(() => undefined);
  }
  /** A turn's build: drops what the previous turn carried, marks what this one carries. Other builds read as is. */
  private turnClicks(builtAt: string): Promise<CardClick[]> {
    return this.withClicks(async () => {
      const all = await this.keptClicks().catch(error => { if (error instanceof NotRead) return null; throw error; });
      if (!all) return []; // none is used up: the next turn carries them
      const kept = all.filter(c => !c.sentAt).map(c => ({ ...c, sentAt: builtAt }));
      if (kept.length || all.length) await atomic(this.clicksPath, { version: 1, clicks: kept });
      this.unsavedClicks = [];
      return kept;
    });
  }

  /** Who the Assistant is, to show or compare: the last known while the file can't be read. Never known yet: that throws, it isn't "none". */
  async state(): Promise<OverseerState> {
    return this.kept().catch(error => { if (this.last) return { ...this.last }; throw error; });
  }
  private last: OverseerState | null = null;
  /** The same for whoever starts, recreates, archives or saves one: throws when the file can't be read now (a-failed-read-is-not-nothing). */
  kept(): Promise<OverseerState> { return this.withFile(() => this.readState()); }
  /** overseer.json's reads and saves go one after another: an older read never becomes the last known after a newer save, nor is it saved over one. Holds the file only, never a start. */
  private fileLock: Promise<unknown> = Promise.resolve();
  private withFile<T>(fn: () => Promise<T>): Promise<T> { const run = this.fileLock.then(fn, fn); this.fileLock = run.catch(() => undefined); return run; }
  /** Only inside withFile, as `save`. */
  private async readState(): Promise<OverseerState> {
    const read = overseerStateSchema.safeParse(await jsonIfThere(this.path));
    return { ...this.last = read.success ? read.data : { ...EMPTY_OVERSEER } };
  }
  /** `state` for a start's checks: no file is no Assistant yet, but one that can't be read throws and never reads as none. */
  private async known(): Promise<OverseerState> {
    try { return overseerStateSchema.parse(JSON.parse(await readFile(this.path, "utf8"))); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ...EMPTY_OVERSEER };
      throw new Error("Follow-up can't read who its Assistant is, so it can't check that the developer asked for this. Nothing started. Try again in a minute.");
    }
  }
  /** Whether the Assistant itself is acting: its starts need the developer's word, and settle its own cards. */
  async isAssistant(actor: Actor): Promise<boolean> {
    return actor.kind === "agent" && (await this.known()).agentId === actor.agentId;
  }
  private async save(state: OverseerState) { await atomic(this.path, state); this.last = state; }

  /** First start (the developer's one-time click) or a recreation with a handoff summary. Idempotent while alive. */
  start(paseo: OverseerPaseo, handoff: string | null = null, why = "which was archived or stopped"): Promise<OverseerState> {
    if (this.starting) return this.starting;
    this.starting = (async () => {
      if (!await this.d.enabled()) throw new Error("The Assistant is off. Turn it on in Follow-up settings.");
      const away = this.d.fleet?.elsewhere();
      if (away) throw new Error(`The Assistant runs on ${away}. Open it there.`);
      const current = await this.kept();
      if (current.agentId && !handoff && await this.alive(paseo, current)) return this.recovered(current);
      const home = this.home;
      await mkdir(home, { recursive: true, mode: 0o700 });
      await writeFile(join(home, "README.md"), "Follow-up's Assistant works here. It routes your asks to the agents that own them.\n").catch(() => undefined);
      const workspace = await paseo.workspaces.create({ title: OVERSEER_TITLE, source: { kind: "directory", path: home } });
      const chosen = await this.chosen(paseo);
      const agent = await workspace.agents.create({
        config: { provider: chosen.provider, ...await this.launch(chosen.provider, chosen.mode), ...(chosen.thinking ? { thinkingOptionId: chosen.thinking } : {}), systemPrompt: overseerPrompt },
        title: OVERSEER_TITLE, labels: { [OVERSEER_LABEL]: "1" },
        ...(handoff ? { prompt: `Handoff from the previous Assistant, ${why}. Its last steps:\n${handoff}\n\nNothing to do until the developer writes. Reply "Ready." only.` } : {}),
      });
      const next: OverseerState = { version: 1, agentId: agent.id, workspaceId: workspace.id, startedAt: new Date(this.now()).toISOString(), generation: current.generation + 1, error: null,
        ...(current.agentId ? { before: [current.agentId, ...current.before ?? []].slice(0, BEFORE_MAX) } : {}),
        agent: { key: chosen.key, provider: chosen.provider.split("/")[0], model: chosen.provider.split("/").slice(1).join("/"), thinking: chosen.thinking, mode: chosen.mode } };
      await this.withFile(() => this.save(next));
      await this.writeAsks().catch(() => undefined);
      await this.writeDigest().catch(() => undefined);
      // Off the reply path: follow.overseer-start awaits start(), and a stalled Paseo write must never hold it.
      this.nameLater(workspace.id, agent.id);
      return next;
    })().catch(async error => {
      await this.withFile(async () => {
        const s = await this.readState();
        if (s.agentId) await this.save({ ...s, error: error instanceof Error ? error.message : String(error) });
      }).catch(() => undefined);
      throw error;
    }).finally(() => { this.starting = null; });
    return this.starting;
  }

  /**
   * The developer's words from the omnibox: start the Overseer if this is the first use (asking is the click), bring
   * it back if it was archived, then send the text unchanged. Sending may load the Overseer; that's the ask.
   */
  /** `by`: who wrote it, always noted (only-their-message-counts): the developer in Follow-up's own box, an agent with overseer_ask. Without one it is Follow-up's own text. */
  async ask(paseo: OverseerPaseo, text: string, images?: { data: string; mimeType: string }[], by?: ReturnType<typeof ledgerBy>): Promise<OverseerState> {
    const ask = text.trim();
    if (!ask) throw new Error("Type what you want the Assistant to do.");
    // When they sent it: starting the Assistant can take a while.
    const written = new Date(this.now()).toISOString(), s = await this.begin(paseo), messageId = randomUUID();
    await this.d.inbox.noteDelivery(s.agentId!, messageId, by, written);
    await sendToAgent(paseo.agents.ref(s.agentId!), ask, { messageId, ...(images?.length ? { images } : {}) });
    return s;
  }

  /** Why it can't take a message until the developer changes something, in words for them; null when it can. `line`: said on that line, with where to connect it. */
  async away(line?: ChannelId): Promise<string | null> {
    if (!await this.d.enabled()) return "The Assistant is off. Turn it on in Follow-up settings.";
    const host = this.d.fleet?.elsewhere();
    if (host && line) return `Your Assistant runs on ${host} now. Connect ${line === "slack" ? "Slack" : "this bot"} there, in Follow-up's settings under Connections.`;
    return host ? `The Assistant runs on ${host}. Ask it there.` : null;
  }

  /**
   * The Assistant, ready to take a message: started if this is the first use, brought back if it was archived. For a
   * caller that sends through the keyed message queue (Telegram), so a retry never sends twice.
   */
  async begin(paseo: OverseerPaseo): Promise<OverseerState> {
    const away = await this.away();
    if (away) throw new Error(away);
    let s = await this.kept();
    if (!s.agentId) s = await this.start(paseo);
    else if (!await this.alive(paseo, s)) { await this.ensure(paseo); s = await this.kept(); }
    return s;
  }

  /** The configured agent as Paseo's "provider/model", its mode and effort, and the setting key it came from. */
  private async chosen(paseo: OverseerPaseo): Promise<{ provider: string; mode: string | null; thinking: string | null; key: string }> {
    if (this.d.provider) return { provider: this.d.provider, mode: this.d.provider.startsWith("claude") ? "bypassPermissions" : null, thinking: null, key: `env:${this.d.provider}` };
    const s = await this.setting();
    const provider = s.model ? `${s.provider}/${s.model}` : s.provider === "claude" ? await providerModel(paseo, "claude", /opus/i) : await providerModel(paseo, s.provider);
    return { provider, mode: s.mode, thinking: s.thinking, key: settingKey(s) };
  }
  private get launch(): HelperLaunch { return this.d.launch ?? withoutFacts; }
  private async setting(): Promise<OverseerAgentSetting> {
    return (await this.d.agent?.().catch(() => null)) ?? DEFAULT_OVERSEER_AGENT;
  }

  /**
   * What the Overseer runs on now and, when Settings -> Agents changed since it was created, what a restart would use.
   * Cheap (no Paseo calls): read on every status poll.
   */
  async agentInfo(): Promise<{ running: { provider: string; model: string } | null; configured: OverseerAgentSetting; restart: boolean }> {
    const [s, configured] = await Promise.all([this.state(), this.setting()]);
    if (!s.agentId) return { running: null, configured, restart: false };
    const running = s.agent ? { provider: s.agent.provider, model: s.agent.model } : { provider: "claude", model: "" };
    const key = this.d.provider ? `env:${this.d.provider}` : settingKey(configured);
    return { running, configured, restart: (s.agent?.key ?? settingKey(DEFAULT_OVERSEER_AGENT)) !== key };
  }

  /**
   * The developer's "Restart the Overseer with ...": a new Overseer on the configured agent, handed the old one's last
   * steps the same way a recreation is (never a timeline read of an unloaded agent). The old agent is left as it is.
   */
  async restart(paseo: OverseerPaseo): Promise<OverseerState> {
    const s = await this.kept();
    if (!s.agentId) return this.start(paseo);
    const read = await this.steps(paseo, s.agentId, 12).catch(() => null);
    const configured = await this.setting();
    return this.start(paseo, handoffSummary(read?.steps ?? []), `which the developer replaced to run on ${configured.model ? modelName(configured.model) : configured.provider}`);
  }

  /**
   * It runs, so what an earlier try said ("Couldn't bring it back") is over. Only on the state as it is now; one that can't
   * be read or saved now stays as it is, and the next look clears it.
   */
  private async recovered(s: OverseerState): Promise<OverseerState> {
    if (!s.error) return s;
    try {
      return await this.withFile(async () => {
        const now = await this.readState();
        if (now.agentId !== s.agentId || !now.error) return now;
        const clear = { ...now, error: null };
        await this.save(clear);
        return clear;
      });
    } catch { return s; }
  }

  private async alive(paseo: OverseerPaseo, s: OverseerState): Promise<boolean> {
    if (!s.agentId) return false;
    // A read that failed says nothing: thrown, or a moment without Paseo would start a second Assistant.
    const agent = (await paseo.agents.ref(s.agentId).refresh())?.agent;
    if (!agent || agent.archivedAt) return false;
    if (s.workspaceId) {
      const w = await paseo.workspaces.ref(s.workspaceId).refresh().catch(() => undefined);
      if (w === null || w?.archivedAt || w?.archivingAt) return false;
    }
    return true;
  }

  /**
   * one-assistant-on-one-host (invariant 478): the app chose another host's Assistant, so this one steps aside. It
   * archives only the Overseer's own workspace, the one this class created; `overseer.json` and the daily messages
   * stay, so the Assistant comes back with its last steps if this host is chosen again. `ensure` stays "off" while
   * the fleet says it lives elsewhere, so the archive event recreates nothing.
   */
  async stepAside(paseo: OverseerPaseo): Promise<boolean> {
    const s = await this.kept();
    if (!s.workspaceId || !paseo.workspaces.archive) return false;
    return paseo.workspaces.archive(s.workspaceId).then(() => true, () => false);
  }

  /** Recreate the Overseer when its agent or workspace was archived. Never on a plain close: Paseo reopens it on send. */
  async ensure(paseo: OverseerPaseo, { periodic = false } = {}): Promise<"absent" | "alive" | "recreated" | "off" | "later"> {
    // The archive events recreate it at once; the periodic check is only a backstop, every 10 minutes.
    if (periodic) { if (this.now() - this.checkedAt < ENSURE_EVERY_MS) return "later"; this.checkedAt = this.now(); }
    let s: OverseerState, away: string | null | undefined;
    try { s = await this.kept(); away = this.d.fleet?.elsewhere(); } catch (error) { this.checkedAt = 0; throw error; } // not known: the next tick looks again
    if (!s.agentId) return "absent";
    if (!await this.d.enabled() || away) return "off";
    // A worker's first check, before any ask changed: an install from before the file existed gets one.
    await this.writeAsks().catch(() => undefined);
    if (await this.alive(paseo, s)) { await this.recovered(s); this.nameLater(s.workspaceId, s.agentId); return "alive"; }
    const read = await this.steps(paseo, s.agentId, 12).catch(() => null);
    await this.start(paseo, handoffSummary(read?.steps ?? []));
    return "recreated";
  }

  /**
   * Names the Assistant's Paseo workspace "Assistant" (`assistantTitle`), labels its project the same so Paseo's header
   * never shows the folder (`assistantProjectName`), and names its agent when an older version titled it
   * "Overseer", once per worker per workspace: on start
   * (create's title isn't kept by every Paseo) and on the 10-minute check, so an install the Overseer started gets it
   * too. A failed read or write, or one still pending after NAMING_STEP_MS, is tried again on the next check; it never
   * throws. Run through `nameLater`, never awaited by start() or ensure(), so no reply waits on Paseo's writes.
   */
  /** The naming pass in flight, or the last one (settled). Nothing on a reply path awaits it; tests do. */
  naming: Promise<void> = Promise.resolve();
  private namingBusy = false;
  /** Starts a naming pass unless one is running; never awaited, never throws (a stalled write times out, NAMING_STEP_MS). */
  private nameLater(workspaceId: string | null | undefined, agentId?: string | null): void {
    if (this.namingBusy || !workspaceId || !this.d.titles || this.named === workspaceId) return;
    this.namingBusy = true;
    this.naming = this.nameWorkspace(workspaceId, agentId).catch(() => undefined).finally(() => { this.namingBusy = false; });
  }

  private async nameWorkspace(workspaceId: string | null | undefined, agentId?: string | null): Promise<void> {
    if (!workspaceId || !this.d.titles || this.named === workspaceId) return;
    // Each write stands alone, so one Paseo refusing (an older Paseo without the project rename) never skips another;
    // the pass counts as done only when all of them went through, so a failed one is tried again on the next check.
    const limit = this.d.namingStepMs ?? NAMING_STEP_MS;
    const step = (work: () => Promise<unknown>) => new Promise<boolean>(resolve => {
      const timer = setTimeout(() => resolve(false), limit); timer.unref?.();
      work().then(() => resolve(true), () => resolve(false)).finally(() => clearTimeout(timer));
    });
    let row: Awaited<ReturnType<NonNullable<OverseerDeps["titles"]>["get"]>> = null;
    const ok = await Promise.all([
      step(async () => {
        row = await this.d.titles!.get(workspaceId);
        const want = assistantTitle(row);
        if (want) await this.d.titles!.set(workspaceId, want);
      }).then(async read => read && step(async () => {
        // The project Paseo shows beside the title: a label only, the folder stays (assistantProjectName).
        const project = this.d.renameProject ? assistantProjectName(row?.project, this.home) : null;
        if (project && row?.project) await this.d.renameProject!(row.project.id, project);
      })),
      // The agent: only the exact title an older version gave it (metadata read, never a wake).
      step(async () => {
        if (!agentId || !this.d.agentTitle || !this.d.renameAgent) return;
        if ((await this.d.agentTitle(agentId))?.trim() === LEGACY_OVERSEER_TITLE) await this.d.renameAgent(agentId, OVERSEER_TITLE);
      }),
    ]);
    if (ok.every(Boolean)) this.named = workspaceId;
  }

  /**
   * An agent's last steps without ever waking it: its timeline only while it is loaded, otherwise its provider
   * transcript on disk. Null when neither is readable.
   */
  private async steps(paseo: OverseerPaseo, agentId: string, n: number, snapshot?: AgentSnapshot | null): Promise<{ steps: ReturnType<typeof tailSteps>; source: "timeline" | "transcript" } | null> {
    const agent = snapshot !== undefined ? snapshot : (await paseo.agents.ref(agentId).refresh().catch(() => null))?.agent ?? null;
    if (agent && !agent.archivedAt && isLoaded(agent)) {
      const page = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: Math.max(40, n * 4), projection: "canonical" });
      const items = [...page.entries].sort((a, b) => a.seqStart - b.seqStart).map(e => e.item);
      return { steps: tailSteps(items as Parameters<typeof tailSteps>[0], n), source: "timeline" };
    }
    const steps = agent?.provider ? await transcriptTail(recordOf(agent as Parameters<typeof recordOf>[0]), n) : null;
    return steps ? { steps, source: "transcript" } : null;
  }

  /** This host's rows and, with two hosts or more, every other host's the app carried here, each naming its host. */
  async workstreams(fresh = false): Promise<WorkstreamRow[]> {
    const own = await this.ownWorkstreams(fresh);
    return this.d.fleet ? this.d.fleet.merged(own) : own;
  }

  /** This host's rows only (what the app carries to the Assistant's host, `follow.fleet-rows-out`). */
  async ownWorkstreams(fresh = false): Promise<WorkstreamRow[]> {
    const [state, inbox, paseo, priorities, me, windowMs] = await Promise.all([this.d.store.snapshot(), this.d.inbox.list(), this.d.workspaces(fresh), this.d.priorities.read(), this.state(), this.d.windowMs?.()]);
    const autoSendsHeld = !!await this.d.tight?.();
    return workstreams({ rows: inbox.rows, tracked: state.workspaces.filter(w => w.enable_tracking), paseo, priorities, now: this.now(), windowMs, autoSendsHeld, exclude: { agentId: me.agentId, workspaceId: me.workspaceId } });
  }

  /**
   * The file the agent hook reads at the start of every Overseer turn, from metadata and Follow-up's state only.
   * a-derived-view-is-built-when-read: built when the Overseer's turn starts (turnStarted), at start() and recreation,
   * and by a backstop every DIGEST_BACKSTOP_MS while an Overseer exists, never on the 15 s inbox tick. 2026-11-14 (main
   * db5f455, live mix): the tick rebuilt it from the whole Home model, 2.7 MB at 139 workspaces, ~55 of the worker's
   * ~480 MB per 5 min, for a file only the Overseer's prompt hook reads. A turn's build always writes, so `builtAt` tells
   * the hook it is fresh; other builds rewrite only when the content hash moves. `at` stays the last content change.
   * Skipped while the resource governor pauses background work.
   */
  async writeDigest(options: { turn?: boolean } = {}): Promise<"written" | "same" | "skipped"> {
    const s = await this.state();
    if (!s.agentId || !await this.d.enabled()) return "skipped";
    if (await this.d.tight?.()) return "skipped";
    if (this.written === null) {
      const prior = await readFile(this.digestPath, "utf8").then(t => JSON.parse(t) as Partial<DigestFile>, () => null);
      this.written = prior?.hash ?? ""; this.writtenAt = prior?.at ?? null;
    }
    const now = this.now();
    const builtAt = new Date(now).toISOString();
    const clicks = options.turn ? await this.turnClicks(builtAt) : await this.cardClicks();
    const file = digestFile(s.agentId, await this.workstreams(), now, await this.d.compass?.().catch(() => []) ?? [], await this.d.filters?.().catch(() => null) ?? null, clicks.map(clickLine), clicks.map(c => c.id ?? ""));
    this.builtAt = now; this.digestBuilds++;
    const same = file.hash === this.written;
    if (same && !options.turn) return "same";
    const at = same ? this.writtenAt ?? file.at : file.at;
    await atomic(this.digestPath, { ...file, at, builtAt });
    this.written = file.hash; this.writtenAt = at;
    return same ? "same" : "written";
  }
  private asksWritten: string | null = null;
  private asksTail: Promise<void> = Promise.resolve();
  /**
   * the-assistant-sees-its-open-asks: what "Asks you" shows (`assistantAsks`, `assistantAlerts`, the card's own source),
   * for the hook to say at the start of every turn. A put-off ask carries when it is due (`from`) and a row when it ends
   * (`until`), so the hook judges both at the moment it reads and never waits for a write here. One write at a time,
   * each from the newest state. Small, so the resource governor never skips it.
   */
  writeAsks(): Promise<void> {
    const run = this.asksTail.then(async () => {
      const { agentId } = await this.state();
      if (!agentId) return;
      const state = await this.d.store.snapshot();
      const file = { version: 1, agentId, asks: [
        ...assistantAsks(state, Infinity).map(q => ({ id: q.id, title: q.title, at: q.askedAt, ...(q.options.length ? { options: q.options.map(o => o.label) } : {}), ...(q.later ? { from: q.later.until } : {}) })),
        ...assistantAlerts(state, this.now()).map(a => ({ id: null, title: a.title, at: a.since, until: a.expiresAt })),
      ] };
      const text = JSON.stringify(file);
      if (text === this.asksWritten) return;
      await atomic(this.asksPath, file);
      this.asksWritten = text;
    });
    this.asksTail = run.catch(() => undefined);
    return run;
  }
  /** Builds the digest for the Overseer's turn that just started; any other agent's turn builds nothing. */
  async turnStarted(agentId: string): Promise<"written" | "same" | "skipped"> {
    if ((await this.state()).agentId !== agentId) return "skipped";
    await this.writeAsks().catch(() => undefined);
    return this.writeDigest({ turn: true });
  }
  /** The inbox tick's call: a build only once DIGEST_BACKSTOP_MS passed since the last, so a fallback is never older. */
  async backstopDigest(): Promise<"written" | "same" | "skipped" | "later"> {
    if (this.now() - this.builtAt < DIGEST_BACKSTOP_MS) return "later";
    return this.writeDigest();
  }

  /** One Overseer tool call. The caller must be the current Overseer agent. */
  async act(paseo: OverseerPaseo, caller: string, tool: OverseerTool, raw: unknown): Promise<unknown> {
    const s = await this.state();
    if (!s.agentId || caller !== s.agentId) throw new Error("These tools are for Follow-up's Assistant only.");
    if (!(OVERSEER_TOOLS as readonly string[]).includes(tool)) throw new Error(`Unknown Assistant tool ${tool}.`);
    const parsed = OVERSEER_INPUT[tool].safeParse(raw ?? {});
    if (!parsed.success) throw new Error(`${tool}: ${parsed.error.issues.map(i => `${i.path.join(".") || "arguments"} ${i.message}`).join("; ")}`);
    const args = parsed.data as Record<string, any>;
    switch (tool) {
      case "workstreams": return pageRows(await this.workstreams(true), args);
      case "agent_digest": return this.agentDigest(paseo, args.agentId, args.steps ?? 10);
      case "route_candidates": {
        const { confident, top } = routeDecision(scoreCandidates(args.ask, await this.workstreams(true), this.now()));
        return { confident, candidates: top, next: confident ? `Send it with send_to_agent to ${top[0].agentId} (${top[0].title}), then tell the developer in one line.` : "Not sure: ask the developer with needs_you kind=decision, these candidates plus \"New workspace\"." };
      }
      case "send_to_agent": return args.dry_run ? this.drySend(paseo, s, args as SendArgs) : this.send(paseo, s, args as SendArgs);
      case "start_workspace": return this.call.run(new Map(), async () => args.confirm ? this.confirm(paseo, args.planId, args.asked) : this.dispatcher ? this.planDispatch(paseo, this.dispatcher, s, args) : this.planWorkspace(paseo, s, args));
      case "rerank": { if (!this.d.rerank) throw new Error("Re-ranking isn't available on this host."); return this.d.rerank(); }
    }
  }

  private async agentDigest(paseo: OverseerPaseo, agentId: string, n: number) {
    const agent = (await paseo.agents.ref(agentId).refresh().catch(() => null))?.agent;
    const away = agent ? null : this.d.fleet?.hostOfAgent(agentId);
    if (away) throw new Error(`${agentId} is on ${away.label}; its steps can't be read from here. Its workstreams row (as of ${new Date(away.at).toISOString()}) is what's known; send_to_agent still reaches it.`);
    if (!agent) throw new Error(`No agent ${agentId}. Use an agentId from workstreams.`);
    const [read, inbox, state, brief, lites] = await Promise.all([this.steps(paseo, agentId, n, agent).catch(() => null), this.d.inbox.list(), this.d.store.snapshot(), this.d.inbox.brief(agentId).catch(() => null), this.d.workspaces().catch(() => [])]);
    const row = inbox.rows.find(r => r.agentId === agentId);
    const w = state.workspaces.find(w => w.id === agent.workspaceId && w.enable_tracking);
    // The same headline as Home's row (rowFlagHeadline, invariant 249).
    const head = row ? rowFlagHeadline(row, w, this.now()) : null;
    const loaded = isLoaded(agent);
    const asks = [
      ...(head ? [`${head.label}${head.line && head.line !== head.label ? `: ${head.line}` : ""}`] : []),
      ...(brief?.state === "open" ? brief.decisions.map(d => `Decision: ${d.question}${d.options.length ? ` (${d.options.map(o => `${o.letter}) ${o.label}`).join(", ")})` : ""}`) : []),
      ...(w && w.mainAgentId === agentId ? w.questions.filter(questionOpen).map(q => `Question ${q.id}: ${q.title}`) : []),
    ];
    return {
      agentId, title: agent.title ?? null, status: agent.status, loaded, workspaceId: agent.workspaceId ?? null,
      workspace: lites.find(l => l.id === agent.workspaceId)?.name ?? w?.title ?? null,
      // Never wakes the agent: unloaded agents are read from their transcript on disk, else Follow-up's cache.
      source: read?.source ?? "cache",
      ...(read ? {} : { goal: w?.goal ?? null, prs: (w?.prs ?? []).map(p => `${refOf(p.repo, p.number)} ${p.snapshot?.title ?? ""}`.trim()) }),
      steps: (read?.steps ?? []).map(x => ({ kind: x.kind, text: clip(x.text.replace(/\s+/g, " ").trim(), 300) })),
      openAsks: [...new Set(asks)],
      // The workspace's open tasks (its main agent's): with workstreams' PRs and checks, enough to answer "is it ready?"
      // without asking the agent (the Assistant answers from what it can read, relays only for a judgement).
      tasks: w && w.mainAgentId === agentId ? w.obligations.filter(o => o.status !== "done" && o.status !== "waived").slice(0, 20).map(o => ({ id: o.id, title: clip(o.title, 160), status: o.status })) : [],
      ...(loaded ? {} : { note: read?.source === "transcript" ? "Not loaded: steps come from its transcript on disk. Sending to it wakes it." : "Not loaded and no transcript: goal and PRs from Follow-up's cache. Sending to it wakes it." }),
    };
  }

  /** a-press-runs-any-plan: what `send_to_agent` would send, for a card's option. Where the developer asked is kept now, while that is known. */
  private async drySend(paseo: OverseerPaseo, s: OverseerState, args: SendArgs) {
    const { dry_run: _dry, ...given } = args, origin = args.reply_to_ask || !this.d.relay ? null : await this.relayOrigin(paseo, s.agentId!, args.text, args.thread);
    const reply = await this.sendPlan(paseo, given), planId = randomUUID();
    const now = this.now();
    for (const [k, p] of this.sends) if (p.expiresAt <= now) this.sends.delete(k);
    this.sends.set(planId, { expiresAt: now + SEND_PLAN_MS, args: { ...given, ...(origin ? { origin } : {}) } });
    return { dryRun: true, planId, ...reply, next: "Nothing was sent. Put planId in approves on an option of its own: the developer's press sends exactly this, as yours." };
  }
  private sends = new Map<string, { expiresAt: number; args: Record<string, unknown> }>();
  /** The arguments of such a dry run, for its card, or null when it is another plan. */
  sendForCard(planId: string): Record<string, unknown> | null { const p = this.sends.get(planId); return p && p.expiresAt > this.now() ? p.args : null; }
  /** A message it sent in chat, set by the worker: a card that offers the same one closes (server/card-runner.ts). */
  onSent: ((agentId: string, text: string) => void) | null = null;
  /** Who a message goes to, as the card names them. */
  async sendPlan(paseo: OverseerPaseo, args: Pick<SendArgs, "agentId" | "text">): Promise<{ agentId: string; to: string; host?: string; text: string }> {
    if (args.agentId === (await this.known()).agentId) throw new Error("That's you. Pick the agent that owns the work.");
    const agent = (await paseo.agents.ref(args.agentId).refresh().catch(() => null))?.agent, away = agent ? null : this.d.fleet?.hostOfAgent(args.agentId);
    if (away) { return { agentId: args.agentId, to: away.rows?.find(r => r.agentId === args.agentId)?.title ?? args.agentId, host: away.label, text: args.text }; }
    if (!agent || agent.archivedAt) throw new Error(`Agent ${args.agentId} is gone or archived. Read workstreams again.`);
    const where = (await this.d.workspaces().catch(() => [])).find(l => l.id === agent.workspaceId)?.name;
    return { agentId: args.agentId, to: where && agent.title && where !== agent.title ? `${where} (${agent.title})` : where ?? agent.title ?? args.agentId, text: args.text };
  }
  /** The developer pressed it on a card: the same message, from the Assistant with their press, never as words they typed. */
  async sendPressed(paseo: OverseerPaseo, args: SendArgs & { origin?: RelayOrigin }, /** Right before anything can go out. */ began: () => void): Promise<unknown> {
    const { origin, ...rest } = args;
    return this.send(paseo, await this.known(), rest, { origin: origin ?? null, began });
  }

  /**
   * heard-words-allow-nothing: whose words a message goes out as. An answer to that agent's ask counts as the developer's
   * only when words of theirs that count are in what the Assistant is answering now, and none that were only heard or that
   * somebody else could have written (`unproven`). `unchecked`: the chat couldn't be read, twice, so nobody looked.
   */
  private async whose(paseo: OverseerPaseo, me: string, args: SendArgs, flagged: boolean, pressed: boolean): Promise<{ sender: "developer" | "follow-up"; text: string; mark?: "unproven" | "unchecked"; standing: { askOpen?: true; askOpenWhy?: string } }> {
    if (pressed) return { sender: "follow-up", text: args.text, standing: {} };
    const at = this.d.turnStart?.(me) ?? null, now = this.now(), sender = forwardedSender({ replyToAsk: !!args.reply_to_ask, targetFlagged: flagged });
    const read = (limit: number) => chatTail(options => paseo.agents.ref(me).timeline.refetch(options), limit), sources = this.d.sources ?? NO_SOURCES;
    const look = () => theirMessages(read, me, sources, at === null ? null : { id: null, at }, now).catch(() => null);
    let said = await look() ?? await look();
    const heard = !!said?.some(m => m.heard), text = heard ? passedOn(args.text, now) : args.text, theirs = !!said?.some(m => !m.maybe);
    const before = () => lastUnproven(read, me, sources, now).catch(() => null), last = said && !theirs && !said.some(m => m.unproven) ? await before() ?? await before() : false;
    // Nobody could look at what came before: the same as a chat that can't be read.
    if (last === null) said = null;
    if (last || said?.some(m => m.unproven)) return { sender: "follow-up", text, mark: "unproven", standing: sender === "developer" ? { askOpen: true, askOpenWhy: "Somebody else runs this Slack app, so nobody can say that the developer wrote it. Their answer counts in Paseo." } : {} };
    if (!said) return { sender: "follow-up", text, mark: "unchecked", standing: sender === "developer" ? { askOpen: true, askOpenWhy: "Your chat with the developer couldn't be read." } : {} };
    if (sender !== "developer" || !heard && theirs) return { sender, text, standing: {} };
    return { sender: "follow-up", text, standing: { askOpen: true, askOpenWhy: heard ? "The developer spoke it, and spoken words can be misheard." : "No message of the developer's that counts is in what you are answering now." } };
  }
  /** Forward the developer's words. The inbox ledger records who sent it (the forwarded-message rule). */
  private async send(paseo: OverseerPaseo, s: OverseerState, args: SendArgs, /** From a card: where it was asked, kept with the card. */ pressed?: { origin: RelayOrigin | null; began: () => void }) {
    if (args.agentId === s.agentId) throw new Error("That's you. Pick the agent that owns the work.");
    const words = (text: string, mark?: "unproven" | "unchecked") => (pressed ? pressedText : mark === "unproven" ? unprovenText : mark ? uncheckedText : forwardText)(text);
    const agent = (await paseo.agents.ref(args.agentId).refresh().catch(() => null))?.agent;
    // An agent on another host (the app's rows say so): queued, delivered through that host's copy the next time the
    // app sees both (one-assistant-on-one-host). Its Needs-you row there clears when the developer's words arrive.
    const away = agent ? null : this.d.fleet?.hostOfAgent(args.agentId);
    if (away) {
      const { sender, text: said, mark, standing } = await this.whose(paseo, s.agentId!, args, !!away.rows?.find(r => r.agentId === args.agentId)?.ask, !!pressed);
      pressed?.began();
      await this.d.fleet!.queue(away, args.agentId, words(said, mark), !pressed && sender === "developer" ? "developer" : undefined);
      // Queued isn't sent: it can still expire or be refused there, so a card that offers the same stays. Its answer has no way back.
      const asks = !args.reply_to_ask && (!!args.question || !!pressed?.origin);
      return { sent: false, queued: true, agentId: args.agentId, host: away.label, ...standing, ...(asks ? { answersBack: false, why: `It runs on ${away.label}.` } : {}),
        next: `Tell the developer in one line: "Queued for ${away.label}; it goes out the next time the app sees ${away.label}."${mark === "unchecked" ? ` ${NOT_CHECKED}` : ""}${standing.askOpen ? ` ${ASK_STANDS}` : ""}${asks ? ` ${NO_WAY_BACK}` : ""}` };
    }
    if (!agent || agent.archivedAt) throw new Error(`Agent ${args.agentId} is gone or archived. Read workstreams again.`);
    const row = (await this.d.inbox.list()).rows.find(r => r.agentId === args.agentId);
    const { sender, text: said, mark, standing } = await this.whose(paseo, s.agentId!, args, !!row?.needs && !row.snooze, !!pressed);
    // a-relay-carries-its-id-and-how-to-answer: what the developer asked (anything from a channel, or a question typed
    // to the Assistant, `question`) is a request with an id, and the message names it and the call that answers it, so
    // the answer comes back to the Assistant with where it was asked (answers-come-back-to-the-assistant). Where it was
    // asked comes from the prompt the Assistant is answering, or with several Slack threads open from `thread`. The developer's answer to the agent's own ask and the Assistant's task
    // forwards stay plain forwards: no request, no row, no unread answer.
    const origin = pressed ? pressed.origin : args.reply_to_ask || !this.d.relay ? null : await this.relayOrigin(paseo, s.agentId!, args.text, args.thread);
    pressed?.began();
    const developerAsked = !args.reply_to_ask && (!!origin || !!args.question);
    const relay = developerAsked && this.d.relay ? await this.d.relay({ agentId: args.agentId, ask: args.text, origin }) : null;
    const request = relay && "id" in relay ? relay.id : null;
    const text = request ? relayPrompt({ id: request, ask: said, origin, ...(pressed ? { pressed: true } : mark ? { [mark]: true } : {}) }) : words(said, mark);
    const messageId = request ?? randomUUID();
    try {
      pressed?.began();
      await this.d.inbox.noteDelivery(args.agentId, messageId, sender === "developer" ? "developer" : undefined);
      // That write can take long too: this is the last look before the message is on its way.
      pressed?.began();
    } catch (error) {
      // Nobody was asked, so nothing may wait for the answer.
      if (request) await this.d.withdraw?.(request).catch(() => undefined);
      throw error;
    }
    // Sending to an unloaded agent wakes it. That's Tom's explicit ask here, so it's allowed, and the reply says so.
    const woke = !isLoaded(agent);
    // Queued, not awaited: the forward is saved and goes out in the background, retried until it lands.
    // Sent as the Assistant's own agent (assistant-forwards-come-from-the-assistant): the chat shows Paseo's "Sent by"
    // bubble, never a bubble that reads as the developer's typing; the words still open with whose they are.
    if (this.d.enqueue) this.d.enqueue(args.agentId, text, messageId, sender === "developer" ? "developer" : undefined, s.agentId ?? undefined);
    else {
      try { await sendToAgent(paseo.agents.ref(args.agentId), text, { messageId }); }
      catch (error) { if (conversationGone(error)) throw new Error(`${agent.title ?? args.agentId}'s conversation is gone; it can't take messages. Offer the developer a new workspace instead.`); throw error; }
    }
    const lites = await this.d.workspaces().catch(() => []);
    const where = lites.find(l => l.id === agent.workspaceId)?.name ?? agent.title ?? args.agentId;
    const who = agent.title ?? where;
    // A question's answer comes back as a message, and only then is there something to say. Handed-over work gets its one line.
    if (!pressed) void this.onSent?.(args.agentId, args.text);
    const later = `on't say where it went: when ${where} answers, Follow-up sends you the answer, and you tell them what matters ${answerThere(origin)}. Say now only what you already know about it, if anything.`;
    const next = !request ? `Tell the developer in one line: "Sent to ${where}${woke ? ` (waking ${who})` : ""}."`
      : args.question ? `D${later}` : `If this hands over work, tell the developer ${answerThere(origin)} in one line that ${where} is on it. If they asked a question, d${later}`;
    return {
      sent: true, queued: !!this.d.enqueue, agentId: args.agentId, workspace: where, woke, clearsNeedsYou: sender === "developer", ...standing,
      ...(request ? { requestId: request, origin: origin?.channel ?? "paseo" } : {}),
      ...(relay && "refused" in relay ? { answersBack: false, why: relay.refused } : {}),
      next: `${next}${mark === "unchecked" ? ` ${NOT_CHECKED}` : ""}${standing.askOpen ? ` ${ASK_STANDS}` : ""}${relay && "refused" in relay ? ` ${NO_WAY_BACK}` : ""}`,
    };
  }

  /**
   * Where the developer asked what the Assistant is relaying: the channel, and Slack's thread, of the prompt it is
   * answering (`channelOf`, or a notice's first line, `noticeOrigin`), or null for Paseo. That is its latest prompt,
   * unless another one of this turn holds the words it passes on: a message steered in from another line never takes a
   * question over. `thread`: the one the Assistant names with several open, taken only when a recent prompt came from
   * it. One timeline read of the Assistant's own tail, on the tool call only; mid-turn the Assistant is loaded, and an
   * unreadable tail counts as Paseo.
   */
  private async relayOrigin(paseo: OverseerPaseo, agentId: string, words: string, thread?: string): Promise<RelayOrigin | null> {
    const page = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 40, projection: "canonical" }).catch(() => null);
    const entries = page ? [...page.entries].sort((a, b) => a.seqStart - b.seqStart) as { item: unknown; timestamp?: string }[] : [];
    const items = entries.map(e => e.item);
    if (thread) {
      const texts = items.map(i => i as { type?: string; text?: unknown }).filter(i => i.type === "user_message").map(i => String(i.text ?? ""));
      if (!texts.some(t => channelOf(t) === "slack" && threadsOf(t).includes(thread) || noticeThreads(t).includes(thread))) throw new Error(`No recent message came from Slack thread ${thread}. Use the id a message's "Slack thread" line names, or leave thread out.`);
      return { channel: "slack", thread };
    }
    const start = this.d.turnStart?.(agentId) ?? null;
    const turn = start === null ? [] : entries.filter(e => (e.item as { type?: string }).type === "user_message" && Date.parse(e.timestamp ?? "") >= start - TURN_SLACK_MS)
      .map(e => latestPrompt([e.item])?.message?.text).filter((t): t is string => !!t);
    const text = promptFor(turn, words) ?? latestPrompt(items)?.message?.text;
    if (!text) return null;
    return this.askedOn(text);
  }
  /** The line a prompt came in on, or the one a notice names; null for Paseo. */
  private async askedOn(text: string): Promise<RelayOrigin | null> {
    const channel = channelOf(text);
    const from = channel === "slack" ? threadOf(text) : null;
    const origin: RelayOrigin | null = channel ? { channel, ...(from ? { thread: from } : {}) } : noticeOrigin(text);
    const chat = origin?.channel === "telegram" ? await this.d.asker?.(origin.channel, text).catch(() => undefined) : undefined;
    return origin && chat !== undefined ? { ...origin, chat } : origin;
  }

  private async teams(): Promise<string[]> { return await this.d.linearTeams?.().catch(() => []) ?? []; }

  /** Set by the worker once New's dispatch exists: start_workspace then runs as `dispatch` with Create PR. */
  dispatcher: OverseerDispatch | null = null;
  /** The starts on its cards (server/held-plans.ts), set by the worker: confirm goes there first. */
  held: Pick<HeldPlans, "asked" | "confirm" | "onCard" | "presses" | "claim" | "begun" | "waits"> | null = null;
  /** A dry run's plan for a card's option (needs_you `approves`), or a refusal that says what to do. */
  frozenPlan(planId: string): FrozenPlan {
    const plan = this.plans.get(planId);
    if (!plan?.frozen || plan.expiresAt <= this.now()) throw new Error(`Plan ${planId} can't go on a card: ${plan && !plan.frozen ? "it starts on another host, so ask in plain words" : "it expired or was used. Do its dry run again and use the new id"}.`);
    return plan.frozen;
  }

  /** a-true-quote-starts-it: why the Assistant can't start this, and what the developer wrote. `keys` null: work without an issue. */
  async newWorkspaceGate(paseo: OverseerPaseo, keys: string | readonly string[] | null, asked?: string, /** What the start is about (AskedStart.work). */ work = "", /** Its source's link (StartOf.url). */ url?: string | null): Promise<Pick<Grounds, "refusal" | "said" | "notes">> {
    const s = await this.known();
    return s.agentId ? this.grounds(paseo, s, keys, asked, work, url) : { refusal: null, notes: [] };
  }
  /**
   * Read once for the gate and again by the claim. A start stands on their press on a card, or on their own words, quoted;
   * both are used up by it, or the other one would start it once more. With neither it is the Assistant's own idea.
   */
  private async grounds(paseo: OverseerPaseo, s: OverseerState, keys: string | readonly string[] | null, asked: string | undefined, work: string, url?: string | null): Promise<Grounds> {
    const all: (string | null)[] = keys === null || typeof keys === "string" ? [keys] : keys.length ? [...keys] : [null];
    const [teams, cards, found] = await Promise.all([this.teams(), this.held?.presses() ?? [], asked ? this.quote(paseo, s, asked) : null]);
    const latest = cards.some(c => c.answer) ? await this.answeredLast(paseo, s.agentId!) : [];
    const press = all.map(k => ({ k, p: pressFor(k, cards, latest, teams) })), quote = found?.kind === "found" ? found.quote : null;
    const pressed = press.flatMap(({ k, p }) => p && "id" in p ? [{ k, p }] : []), missing = press.filter(({ p }) => !p || "used" in p);
    const presses = pressed.map(({ k, p }) => ({ questionId: p.id, key: k ? startKeyOf(k) : "", once: p.once }));
    const said = quote ? { said: { text: quote.text, at: quote.at === null ? null : new Date(quote.at).toISOString() } } : {};
    const refuse = (refusal: string): Grounds => ({ refusal, ...said, notes: [], presses: [], requests: [] });
    // The quote covers what no press does; one that is true but short may cover only some of the issues.
    const short = quote ? all.map(k => ({ k, why: shortFor(quote, k, teams) })) : [], covered = short.filter(x => !x.why).map(x => x.k);
    if (missing.length) {
      if (found && !quote) return refuse(noQuoteLine(found as Exclude<Found, { kind: "found" }>));
      const why = short.find(x => x.why && missing.some(m => m.k === x.k))?.why;
      if (why) return refuse(`${why} Nothing started. Quote the words that ask for this one, or put it on a card.`);
      const used = missing.flatMap(({ p }) => p && "used" in p ? [p.used] : [])[0];
      if (!quote && used) return refuse(usedUp(used));
      if (!quote && await this.d.ownIdeas?.().catch(() => "ask") !== "do") return refuse(OWN_IDEA);
    }
    const requests: RequestUse[] = [];
    for (const r of (quote ? covered : missing.map(m => m.k)).map(k => useOf(quote, k, work, url))) {
      const taken = await this.held?.asked?.taken(r);
      if (!taken) { requests.push(r); continue; }
      // Used before, and a press covers this issue: it starts on the press alone.
      if (!missing.some(m => (m.k ? startKeyOf(m.k) : "") === r.key)) continue;
      if (taken === "before") return refuse("The developer wrote this before Follow-up began to remember what was started on their words, so it may have been started already. Nothing started. Put it on a card.");
      const was = await this.dispatcher?.record?.(taken.by).catch(() => null);
      return refuse(was ? `${REQUEST_USED} It is "${was.title}"${was.workspaceId ? ` (workspace ${was.workspaceId})` : ""}.` : REQUEST_USED);
    }
    // The new agent gets what they said for it: the quote as they wrote it, and what they typed beside a pick.
    const words = [...quote && !quote.short ? [{ text: quote.said, at: quote.at ?? 0, card: -1 }] : [], ...pressed.flatMap(({ p }) => p.note && !isImageLine(p.note) ? [{ text: p.note, at: p.at, card: cards.findIndex(c => c.id === p.id) }] : [])];
    const notes = [...new Set(words.sort((a, b) => a.at - b.at || a.card - b.card).map(w => w.text))];
    return { refusal: null, ...said, ...(quote ? { prompt: quote.prompt } : {}), notes, presses, requests };
  }
  /** Looks for the quote in this chat, then in those of the agents it ran as before, where Paseo has them stored. */
  private quote(paseo: OverseerPaseo, s: OverseerState, asked: string): Promise<Found> {
    return this.once(`quote:${asked}`, async () => {
      const chatOf = (agentId: string) => ({ agentId, pages: (want: () => number) => chatPages(options => paseo.agents.ref(agentId).timeline.refetch(options), want) });
      const before = s.before ?? [], stored = before.length > 0 && await (this.d.storedChats?.() ?? false);
      const found = await findQuote(asked, [s.agentId!, ...stored ? before : []].map(chatOf), this.d.sources ?? NO_SOURCES, this.now());
      return found.kind === "none" && found.back === null && before.length && !stored ? { kind: "unread" } : found;
    });
  }
  /** The questions the developer answered in their newest message here. */
  private answeredLast(paseo: OverseerPaseo, agentId: string): Promise<string[]> {
    return this.once("latest", async () => {
      const [turn] = await developerTurns(limit => chatTail(options => paseo.agents.ref(agentId).timeline.refetch(options), limit), agentId, this.d.sources ?? NO_SOURCES, this.now(), 1);
      return turn ? answersOf(turn.message)?.map(a => a.id) ?? [] : [];
    });
  }
  /**
   * Every start the Assistant makes, right before it is recorded (Dispatch's `claim`, and the two starts that don't go
   * through Dispatch): what it stands on is read again and used up in one write of the store (HeldPlans.claim). No claim,
   * no start. Returns how to give it back when nothing started after all.
   */
  async claimStart(paseo: OverseerPaseo, start: AskedStart): Promise<(() => Promise<void>) | null> {
    const s = await this.known();
    if (!this.held || !s.agentId) return null;
    // Read anew: what they said since the gate counts.
    const { refusal, presses, requests, prompt } = await this.call.run(new Map(), () => this.grounds(paseo, s, start.ask, start.asked, start.work ?? "", start.url));
    if (refusal) throw new Error(refusal);
    const giveBack = await this.held.claim(start, presses, requests);
    // the-start-is-said-where-they-asked: known before anything is created, so no start is too quick for it.
    const origin = prompt ? await this.askedOn(prompt) : null;
    if (origin) await this.d.handoffs?.started({ dispatchId: start.id, title: start.title, origin, startOnly: true }).catch(() => undefined);
    return giveBack;
  }
  /** `work`, on a claimed start; what was claimed is given back when it fails. */
  private async claimed<T>(paseo: OverseerPaseo, start: AskedStart, work: () => Promise<T>, /** Another host's: it waits for that one, and its end says what became of it. */ host?: string): Promise<T> {
    const giveBack = await this.claimStart(paseo, start);
    const out = await work().catch(async error => { await giveBack?.().catch(() => undefined); throw error; });
    if (giveBack) { if (host) this.held!.waits(start.id, host); else await this.held!.begun(start.id); }
    return out;
  }

  /** What one start_workspace call read of the chat: the gate and the note share it. The claim reads again, and so does the next call. */
  private call = new AsyncLocalStorage<Map<string, unknown>>();
  private once<T>(key: string, read: () => Promise<T>): Promise<T> {
    const seen = this.call.getStore();
    if (!seen) return read();
    if (!seen.has(key)) seen.set(key, read());
    return seen.get(key) as Promise<T>;
  }
  /**
   * start_workspace as an alias of New's `dispatch` (action Create PR) for one release: the same dry run and confirm,
   * and the same records, Undo and failure handling as New. The developer's words go as the source, or as the note
   * when a Linear key is given.
   */
  private async planDispatch(paseo: OverseerPaseo, dispatcher: OverseerDispatch, s: OverseerState, args: StartArgs) {
    const wanted = args.project?.toLowerCase();
    const project = wanted ? (await dispatcher.projects().catch(() => [])).find(p => p.id.toLowerCase() === wanted || p.name.toLowerCase() === wanted) : undefined;
    // The developer's words go to the new agent as theirs, and the issues by their keys: the agent reads those itself
    // (the-overseer-starts-what-the-developer-asked). The Assistant's task goes along as its own brief, never as the
    // developer's note. Work with no issue has no other home, so its task text is the source.
    const where = resolveDispatchHost(args.host, this.d.fleet?.record?.(args.host) ?? null, "start_workspace");
    if (where.kind === "refused") throw new Error(where.message);
    const { key, keys, also, brief, note } = await this.startWords(paseo, s, args, where.kind === "other" ? taskRef : task => askedKeys(parseSource(task), []));
    const source = key ?? args.task!;
    const input = { source, ...(args.asked ? { asked: args.asked } : {}), ...(note && note !== source.trim() ? { note } : {}), actionId: args.pr === false ? HANDOFF_ACTION : "pr", ...(project ? { projectId: project.id } : {}), ...(args.base ? { base: args.base } : {}), ...(args.title ? { title: args.title } : {}), ...(agentPickOf(args) ? { agent: agentPickOf(args) } : {}) };
    const actor = agentActor(s.agentId!, OVERSEER_TITLE);
    if (where.kind === "other") { const { agent, asked, ...rest } = input; return this.planRemote(paseo, where, asked, { ...rest, ...(agent ? { agent } : {}), ...(args.project ? { projectId: project?.name ?? args.project } : {}) }, keys, [alsoLine(also, input.actionId), brief], project?.id ?? null); }
    const full = { ...input, noted: true as const, ...(also.length ? { also } : {}), ...(brief ? { context: brief } : {}) };
    // What it would pick by itself: the card names only what was picked and differs. Unknown, it names each pick.
    const { title: _t, base: _b, agent: _a, ...bare } = full, picked = args.title || args.base || full.agent;
    const [planned, alone] = await Promise.all([dispatcher.preview(full, actor), picked ? dispatcher.preview(bare, DEVELOPER).catch(() => null) : null]);
    const p = planned, blockers = [...p.blockers];
    const origin = args.pr === false ? await this.relayOrigin(paseo, s.agentId!, args.task ?? "") : null;
    if (wanted && !project) blockers.unshift(`No project "${args.project}".`);
    const plan = { title: p.title, branch: p.branch, base: p.base?.name ?? null, project: p.where.projectName, ...(p.agent ? { agent: p.agent } : {}), firstMessage: p.instructions };
    const { note: _said, noted: _noted, context: _brief, asked: _asked, ...rest } = full;
    const usual = picked ? alone : p;
    const own = [...(args.title && keys.length && usual?.title !== p.title ? ["name" as const] : []), ...(usual?.base?.name !== p.base?.name ? ["base" as const] : []), ...(usual?.agent !== p.agent ? ["agent" as const] : [])];
    // a-press-runs-its-plan: what the card names is picked now, so the press starts that and nothing else.
    const fresh: FrozenPlan = { id: randomUUID(), instructions: p.instructions, agent: p.agent ?? "", taken: p.taken ?? [], ...(args.pr === false ? { origin } : {}),
      input: { ...rest, projectId: p.where.projectId, ...(p.base ? { base: p.base.name } : {}), ...(p.branch ? { branch: p.branch } : {}), ...(p.workspace ? { workspace: p.workspace } : {}), ...(key || args.title ? { title: p.title } : {}), ...(p.agentPick?.own ? { agent: p.agentPick.own } : {}) },
      view: { title: p.title, project: p.where.projectName, base: p.base?.name ?? null, branch: p.branch, keys, own, brief: cardBrief({ keys, brief, task: args.task ?? "", note }) } };
    // Planned again just as it stands on an open card: that plan, so there is never a second one for the same work.
    const { same = null, near = "" } = await this.held?.onCard(fresh) ?? {};
    // Asked for in chat since a note: this start stands on that, so it doesn't take the note along. The claim uses the approval up.
    const onCard = same?.approved && !p.gate ? null : same;
    const frozen = onCard ? { ...fresh, id: onCard.id } : fresh, id = frozen.id;
    // Approved with a note already: only reading that note is missing, which confirm sees to.
    if (p.gate && onCard?.approved) blockers.splice(blockers.indexOf(p.gate), 1);
    // An approved one can go on a card again instead, when its note says no.
    const planId = blockers.length ? null : id, askPlanId = p.gate && blockers.length <= 1 && (blockers.length || onCard?.approved) ? id : null;
    if (planId || askPlanId) this.plans.set(id, { expiresAt: this.now() + 10 * 60_000, frozen, ...(args.asked ? { asked: args.asked } : {}), run: async (_paseo, asked) => {
      const out = await dispatcher.dispatch({ ...full, ...(asked ? { asked } : {}), id, expectHash: p.hash }, actor);
      // A handoff is remembered with where the request came from, so the workspace's Done and asks come back there.
      if (args.pr === false) await this.d.handoffs?.started({ dispatchId: out.dispatchId, title: out.record.title, origin }).catch(() => undefined);
      return { started: true, dispatchId: out.dispatchId, title: out.record.title, branch: out.record.branch, project: out.record.projectName, note: await this.startNote(out.dispatchId) ?? (args.pr === false ? handoffNote(out.record.title, origin) : STARTING_NOTE), ...(out.plan?.said ? { said: out.plan.said } : {}) };
    } });
    return { dryRun: true, planId, plan, ...(p.taken?.length ? { existing: p.taken } : {}), ...(p.said ? { said: p.said } : {}), blockers, ...(askPlanId ? { askPlanId } : {}), next: planId && onCard?.approved ? `The developer approved this on ${onCard.questionId} already, with a note: read it first. If the note says go, call start_workspace with confirm=true and planId=${planId}, then tell the developer in one line. If it says no and they should be asked again, ask with needs_you and approves: [askPlanId].` : askPlanId ? onCard ? `This plan is on ${onCard.questionId}'s card already, waiting for the developer's press. Don't ask again.` : ASK_NEXT + near : planId ? `Call start_workspace with confirm=true and planId=${planId}. Then tell the developer in one line.${near}` : "Blocked; resolve the blockers first." };
  }

  /** What a start works from: its issues (the first is the source), the Assistant's brief and the developer's words. */
  private async startWords(paseo: OverseerPaseo, s: OverseerState, args: StartArgs, gateRef: (task: string) => string | readonly string[] | null) {
    const given = [args.linear_key?.toUpperCase(), ...(args.linear_keys ?? []).map(k => {
      const key = linearKey(k);
      if (!key) throw new Error(`start_workspace: "${k}" isn't a Linear key. linear_keys takes keys like ACME-12.`);
      return key;
    })].filter((k): k is string => !!k);
    if (!args.task && !given.length) throw new Error("start_workspace: give linear_keys, or task (the developer's words for work with no issue).");
    const teams = await this.teams();
    const keys = given.length ? [...new Set(given)] : linearKeys([args.task], teams).slice(0, 1);
    const [key = null, ...also] = keys;
    const brief = key ? briefLines(args.task, keys) : "";
    if (brief && args.task!.length > BRIEF_MAX) throw new Error(`start_workspace: with ${keys.join(", ")}, task takes at most ${BRIEF_MAX} characters (this one has ${args.task!.length}). The new agent reads the issues itself: keep only what they don't say.`);
    // `gateRef`: work without a Linear key is looked up by the reference that path's gate asks about, so both find the same press.
    const { notes } = await this.grounds(paseo, s, keys.length ? keys : gateRef(args.task!), args.asked, [args.title, args.task].filter(Boolean).join("\n")), note = notes.join("\n\n") || null;
    return { key, keys, also, brief, note, teams };
  }

  /** `dispatch` on another host, when the Assistant asks for it: start_workspace's own dry run, and its confirm. */
  async dispatchElsewhere(paseo: OverseerPaseo, caller: string, target: { hostId: string; label: string }, asked: string | undefined, input: NonNullable<OutboxItem["dispatch"]>): Promise<object | null> {
    if (!await this.isAssistant(agentActor(caller, null))) return null;
    // A tracker's link is the issue Dispatch here reads it as (`readSource`), so its words start it once on either host.
    const { kind, key, url } = parseSource(input.source), at = kind === "link" ? issueLink(url)?.key : null;
    const issue = kind === "linear" ? key : at && await this.d.linearReads?.(at, url!).catch(() => false) ? at : null;
    return this.planRemote(paseo, target, asked, input, issue ? [issue] : [], [], null);
  }
  /**
   * start_workspace on another host (invariant 505): the same gate (the developer asked for it), then queued for that
   * host; the app starts it there through its own Dispatch. Its project may be a name (that host's ids aren't known here).
   */
  private async planRemote(paseo: OverseerPaseo, target: { hostId: string; label: string }, asked: string | undefined, input: NonNullable<OutboxItem["dispatch"]>, keys: readonly string[], more: readonly string[], projectHere: string | null) {
    const blockers: string[] = [], ask = keys.length ? keys : taskRef(input.source), { url } = parseSource(input.source);
    const work = [input.title, input.source].filter(Boolean).join("\n"), { refusal, said, notes } = await this.newWorkspaceGate(paseo, ask, asked, work, url);
    if (refusal) blockers.push(refusal);
    // That host's copy may be older than several issues and the brief: they go after the words, in the same message.
    const extra = more.filter(Boolean).join("\n\n");
    const note = [input.actionId === AS_IS ? input.note : withNotes(input.note, input.source, notes), extra].filter(Boolean).join("\n\n");
    if (note) input = { ...input, note };
    if (note.length > 4000) blockers.push(`The ${extra ? "brief" : "note"} is too long to go to another host with the developer's words. Shorten ${extra ? "task" : "note"}.`);
    if (!this.d.fleet?.queueDispatch) blockers.push("This Follow-up can't queue for another host.");
    const planId = blockers.length ? null : randomUUID();
    if (planId) this.plans.set(planId, { expiresAt: this.now() + 10 * 60_000, ...(asked ? { asked } : {}), run: async (paseo, asked) => {
      const title = clipText((input.title ?? (keys.length > 1 ? keys.join(", ") : input.source)).replace(/\s+/g, " ").trim(), 200);
      const start = { id: unrecorded(planId), keys: [...keys], ...(url ? { url } : {}), projectId: projectHere, title: input.title ?? titleFor(parseSource(input.source)) };
      const item = await this.claimed(paseo, { ...start, branch: null, ask, ...(asked ? { asked } : {}), work }, () => this.d.fleet!.queueDispatch!(target, input, title, start), target.label);
      return { queued: true, id: item.id, host: target.label, note: `Queued for ${target.label}: it starts there the next time the app is open with both hosts online. Tell the developer in one line. A notice tells you if it doesn't start. No link comes back to where they asked. Undo is in New on ${target.label}, for an hour (10 minutes where Follow-up is older than 2.12, without its check for unsaved work).` };
    } });
    const plan = { host: target.label, title: input.title ?? null, project: input.projectId ?? null, base: input.base ?? null, note: `Starts on ${target.label}; its own Dispatch picks the project, branch and agent there.` };
    return { dryRun: true, planId, plan, ...(said ? { said } : {}), blockers, next: planId ? `Call start_workspace with confirm=true and planId=${planId}. Then tell the developer in one line.` : "Blocked; resolve the blockers first." };
  }

  /** Dry run: the workspace Follow-up would start. Runs only after the developer asked for or approved it. */
  private async planWorkspace(paseo: OverseerPaseo, s: OverseerState, args: StartArgs) {
    const words = await this.startWords(paseo, s, args, taskRef), { key, keys, teams } = words;
    const task = args.task ?? key!;
    const [lites, projects] = await Promise.all([this.d.workspaces(true), listProjects(paseo)]);
    const wanted = args.project?.toLowerCase();
    // Without a project, the one most of the developer's workspaces live in.
    const counts = new Map<string, number>();
    for (const l of lites) if (l.projectId && l.id !== s.workspaceId) counts.set(l.projectId, (counts.get(l.projectId) ?? 0) + 1);
    const busiest = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
    const project = wanted ? projects.find(p => p.id.toLowerCase() === wanted || p.name.toLowerCase() === wanted) : projects.find(p => p.id === busiest);
    const named = args.title ?? workspaceTitleFor(task, key, teams);
    const title = args.title || keys.length < 2 ? named : `${named} +${keys.length - 1}`;
    const branch = branchFor(named);
    const base = args.base ?? "main";
    const blockers: string[] = [];
    if (!project) blockers.push(projects.length ? `Pick a project: ${projects.slice(0, 8).map(p => p.name).join(", ")}.` : "No Paseo project is available.");
    const ask = keys.length ? keys : taskRef(task);
    const work = `${title}\n${task}`, { refusal, said } = await this.newWorkspaceGate(paseo, ask, args.asked, work);
    if (refusal) blockers.push(refusal);
    const pickArgs = agentPickOf(args);
    // A partial pick keeps the rest of the agent this path starts without one (the provider below, in bypass on Claude).
    const fallback = this.d.provider?.split("/")[0] ?? "claude";
    const own = pickArgs ? resolveAgentPick(pickArgs, await this.d.catalog?.().catch(() => null), { provider: fallback }) : null;
    if (own?.refusal) blockers.push(own.refusal);
    const plan = { title, branch, base, project: project?.name ?? null, ...(own ? { agent: [own.pick.provider, own.pick.model, own.pick.thinking].filter(Boolean).join(" ") } : {}), firstMessage: this.firstMessage(task, words, args.pr === false) };
    const planId = blockers.length ? null : randomUUID();
    if (planId) this.plans.set(planId, { expiresAt: this.now() + 10 * 60_000, ...(args.asked ? { asked: args.asked } : {}), run: (paseo, asked) => this.claimed(paseo, { id: unrecorded(planId), keys, projectId: project!.id, branch, title, ask, ...(asked ? { asked } : {}), work }, async () => {
      // Work with no issue and no asked-for title gets Paseo's own AI name from the task (invariant 458).
      const w = await paseo.workspaces.create({ ...workspaceName(title, key || args.title ? null : task), source: { kind: "worktree", projectId: project!.id, action: "branch-off", baseBranch: base, branchName: branch } });
      // The developer's default model for the provider, in bypass like his other agents.
      // start_workspace's own pick (provider, model, thinking) wins over it.
      const providerId = own?.pick.provider ?? fallback;
      const selection = own?.pick.model ? `${providerId}/${own.pick.model}` : await providerModel(paseo, providerId);
      const agent = await w.agents.create({ config: { provider: selection, ...await this.launch(providerId, providerId === "claude" ? "bypassPermissions" : picksOwnMode(providerId) ? null : own?.pick.mode), ...(own?.pick.thinking ? { thinkingOptionId: own.pick.thinking } : {}) }, title, prompt: plan.firstMessage });
      const origin = args.pr === false ? await this.relayOrigin(paseo, s.agentId!, args.task ?? "") : null;
      if (args.pr === false) await this.d.handoffs?.started({ workspaceId: w.id, agentId: agent.id, title, origin }).catch(() => undefined);
      return { started: true, workspaceId: w.id, agentId: agent.id, title, branch, ...(args.pr === false ? { note: handoffNote(title, origin) } : {}) };
    }) });
    return { dryRun: true, planId, plan, ...(said ? { said } : {}), blockers, next: planId ? `Call start_workspace with confirm=true and planId=${planId}. Then tell the developer in one line.` : "Blocked; resolve the blockers first." };
  }
  /** The fallback's first message: an issue by its key plus the developer's own words; work with no issue, its task. */
  private firstMessage(task: string, { key, also, brief, note }: { key: string | null; also: string[]; brief: string; note: string | null }, handoff = false): string {
    // The handoff's line is New's "task" action's (one wording for both paths).
    const how = handoff ? `\n\n${HANDOFF_LINE}` : "";
    if (!key) return forwardText(`${note && note !== task.trim() ? `${task}\n\n${note}` : task}${how}`);
    return forwardText([`Work on ${key}. Read the issue and its comments yourself.${how}`, note, alsoLine(also, handoff ? HANDOFF_ACTION : "pr"), brief].filter(Boolean).join("\n\n"));
  }
  /** What the Assistant is told when Follow-up says the start itself, or null. */
  private async startNote(dispatchId: string): Promise<string | null> {
    const on = await this.d.handoffs?.saidOn?.(dispatchId).catch(() => null);
    return on ? `Starting in the background. Once it runs, Follow-up tells the developer on ${CHANNEL_NAMES[on.channel]}, where they asked, with its link and Undo for an hour: don't say it there too.` : null;
  }
  private async confirm(paseo: OverseerPaseo, planId: string | undefined, given: string | undefined) {
    if (!planId) throw new Error("start_workspace: confirm needs the planId from the dry run.");
    const s = await this.state(), asked = given ?? this.plans.get(planId)?.asked;
    const onCard = await this.held?.confirm(planId, agentActor(s.agentId!, OVERSEER_TITLE), asked);
    if (onCard && "waits" in onCard) return { started: false, note: `Approved, and on its way: ${onCard.waits} Don't start it again.` };
    if (onCard) { this.plans.delete(planId); return { started: true, dispatchId: onCard.dispatchId, title: onCard.record.title, branch: onCard.record.branch, project: onCard.record.projectName, note: await this.startNote(onCard.dispatchId) ?? STARTING_NOTE }; }
    const plan = this.plans.get(planId);
    if (!plan || plan.expiresAt <= this.now()) throw new Error("This plan expired or was used. Run the dry run again.");
    this.plans.delete(planId);
    // Refused by the gate: the plan can still go on a card.
    return plan.run(paseo, asked).catch(error => { if (plan.frozen) this.plans.set(planId, plan); throw error; });
  }
}

/** The handoff a recreated Overseer starts with: its predecessor's last steps, one line each. */
export type OverseerAgentSetting = { provider: string; model: string | null; thinking: string | null; mode: string | null };
export const DEFAULT_OVERSEER_AGENT: OverseerAgentSetting = { provider: "claude", model: null, thinking: null, mode: "bypassPermissions" };
/** Identifies a setting: the default is plain "claude", so older Overseers (no recorded agent) match it. */
export const settingKey = (s: OverseerAgentSetting) => s.provider === "claude" && !s.model && !s.thinking && s.mode === "bypassPermissions" ? "claude" : [s.provider, s.model ?? "", s.thinking ?? "", s.mode ?? ""].join("|");

const NO_SOURCES: Sources = { ledger: async () => [], defer: async () => false, session: async () => false, schedule: async () => false };

export function handoffSummary(steps: TailStep[]): string {
  return steps.length ? steps.map(x => `- ${x.kind === "you" ? "developer" : x.kind === "message" ? x.from : x.kind}: ${clip(x.text.replace(/\s+/g, " ").trim(), 240)}`).join("\n") : "(no history could be read)";
}

/** Write JSON to a temp file, then rename: readers never see half a file. */
export async function atomic(path: string, value: unknown) {
  await writeFileAtomic(path, JSON.stringify(value));
}

/**
 * "provider/model" for a provider: the first model matching `prefer` (the Overseer wants Opus), else the provider's
 * default, else its first. Paseo requires the model in the selection.
 */
export async function providerModel(paseo: OverseerPaseo, provider: string, prefer?: RegExp, /** Told of a failed read; it may throw instead of taking the guess below. */ failed?: (error: unknown) => void): Promise<string> {
  try {
    const result = await paseo.providers?.listModels(provider) as { models?: { id: string; isDefault?: boolean; isSelectable?: boolean }[] } | undefined;
    const models = (result?.models ?? []).filter(m => m.isSelectable !== false && !/\[1m\]/.test(m.id));
    const pick = (prefer && models.find(m => prefer.test(m.id))) || models.find(m => m.isDefault) || models[0];
    if (pick) return `${provider}/${pick.id}`;
  } catch (error) { failed?.(error); }
  return provider === "claude" ? "claude/claude-opus-5-5" : `${provider}/default`;
}

async function listProjects(paseo: OverseerPaseo): Promise<{ id: string; name: string }[]> {
  try {
    const r = await paseo.projects?.list() as { entries?: unknown[]; projects?: unknown[] } | undefined;
    const rows = (r?.entries ?? r?.projects ?? []) as { projectId?: string; id?: string; projectName?: string | null; name?: string | null; displayName?: string | null; projectDisplayName?: string | null }[];
    return rows.flatMap(p => { const pid = p.projectId ?? p.id; const name = p.projectName ?? p.displayName ?? p.projectDisplayName ?? p.name ?? pid; return pid ? [{ id: pid, name: name! }] : []; });
  } catch { return []; }
}
