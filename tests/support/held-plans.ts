import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Engine, type Gateway } from "../../server/engine";
import { DispatchService, DispatchStore, type DispatchDeps } from "../../server/dispatch";
import { HeldPlans, isDue, plansOf, type Shown } from "../../server/held-plans";
import { cardDecisions, CardActs } from "../../server/card-runner";
import type { CardTool, CardWorld } from "../../server/card-acts";
import { Overseer, type OverseerPaseo } from "../../server/overseer";
import { issueOrg } from "../../shared/issue-workspace";
import { needsYouQuestions } from "../../server/questions";
import { Store } from "../../server/store";
import { DEVELOPER, type Actor } from "../../shared/actor";
import type { ImageRef } from "../../shared/images";
import { ASSISTANT_KEY, assistantRecord } from "../../shared/model";
import type { Question } from "../../shared/questions";
import { ASKED_FILE, AskedStarts } from "../../server/open-requests";
import { rm, fileTempDir, testStore, trackPersistence } from "./store-temp-dir";
import { FleetStore } from "../../server/fleet";
import { testQueue } from "./queue";
import { chatRow, typedId } from "./typed";

/**
 * The Assistant's cards that start work, on the worker's own parts: the dry run, the card, the answer, the dispatch, the
 * message queue and the gate. `restart` drops everything in memory and opens the same files again. Invented data only.
 */
export const NOW = Date.parse("2026-11-23T09:00:00.000Z");
export type Dry = { planId: string | null; askPlanId?: string; blockers: string[]; next: string };
export type CardOption = { label: string; consequence?: string; approves?: string[] };
type T = { after(fn: () => unknown): void };

export async function heldFixture(t: T, o: { /** Since when Follow-up remembers what was started on their words. */ since?: number } = {}) {
  // First of all: removing the folder waits for its stores, a stalled one too.
  let unstall = () => {}; t.after(() => unstall());
  const root = fileTempDir("follow-held-plans-");
  /** What the world looks like: each test changes it between the card and the press. */
  const world = { /** What other programs recorded as sent to the Assistant; null: that can't be read. */ sent: { ids: [], texts: [] } as { ids: string[]; texts: string[] } | null, /** The words of a recording sent with Dictation. */ dictated: [] as string[], up: true, /** How much later it is for what waits for another host. */ laterBy: 0, agent: "Claude", issues: {} as Record<string, string>, /** An issue whose workspace another one shares: its id. */ shared: {} as Record<string, string>, projects: [{ id: "p", name: "acme/app", repo: "acme/app", worktree: true, path: "/work/app" }],
    /** The dispatcher can't read its records at the start. */ startFails: false, /** Runs as a workspace is being made: a crash or a failure goes here. */ creating: null as null | (() => Promise<void> | void), /** Paseo holds what is sent to the Assistant until its turn ends (`turnEnds`). */ midTurn: false, /** What Paseo held is lost, or went to a chat that isn't the Assistant's any more. */ neverComes: false, /** How long the check before a start may take. */ checkMs: 20_000, /** What reading the Assistant's chat gives. */ chat: "reads" as "reads" | "fails" | "empty", /** The setting for its own ideas. */ ownIdeas: "ask" as "ask" | "do", /** Paseo reads a stopped agent's stored chat. */ storedChats: true, /** The chats of agents it ran as before, by id. */ before: {} as Record<string, unknown[]>, /** What the workspace of a start still holds when it is undone. */ holds: null as string | null, /** Another host's start can't be queued. */ queueFails: false, baseCommit: 1, line: "Pull request, when it's ready." };
  const archived: string[] = [], made: { branch: string; base: string; prompt: string }[] = [], tail: unknown[] = [], asked: Question[] = [], reopened: { question: Question; again: boolean }[] = [], noticed: string[] = [], handed: { dispatchId: string }[] = [], queued: unknown[] = [], reads: number[] = [];
  /** What the Assistant's other tools would do and did: a test says what each dry run answers. */
  const tools = { dry: {} as Partial<Record<CardTool, (args: Record<string, unknown>) => Record<string, any> | Promise<Record<string, any>>>>, run: {} as Partial<Record<CardTool, (args: Record<string, unknown>) => unknown>>, ran: [] as { tool: string; args: Record<string, unknown> }[], world: { state: { version: 1, workspaces: [] }, rows: [], now: NOW, timeZone: "Europe/Lisbon", workflows: null } as unknown as CardWorld, /** What went with a dry run besides its arguments. */ carried: [] as unknown[], /** Refused before it starts. */ refuses: "", /** What a run waits for before it starts. */ before: null as null | (() => Promise<unknown>), /** How long a run may take. */ runMs: 120_000,
    /** Dry runs the Assistant made, by plan id. */ plans: new Map<string, { tool: string; args: Record<string, unknown> }>() };
  /** When an entry was written; one without comes two seconds after the one before it. */ const times = new Map<unknown, string>();
  const later: unknown[] = [];
  const ledger: { agentId: string; messageId: string; at: string; by?: "developer" }[] = [];
  const agents: Record<string, string> = {};
  let n = 0;
  const paseo = {
    workspaces: {
      async create(w: { source: { branchName: string; baseBranch: string } }) {
        await world.creating?.();
        const id = `w${++n}`;
        return { id, agents: { async create(a: { prompt: string }) { agents[`a${n}`] = id; made.push({ branch: w.source.branchName, base: w.source.baseBranch, prompt: a.prompt }); return { id: `a${n}` }; } } };
      },
      ref: (id: string) => ({ id, refresh: async () => Object.values(agents).includes(id) ? { archivedAt: null } : null }), archive: async (id: string) => { archived.push(id); return { archivedAt: new Date(NOW).toISOString() }; },
    },
    agents: { ref: (id: string) => ({
      refresh: async () => agents[id] ? { agent: { id, workspaceId: agents[id], status: "idle", archivedAt: null, title: "Assistant", activeTurn: null } } : null,
      send: async () => undefined, timeline: { refetch: async (o: { limit?: number }) => { reads.push(o.limit ?? 0); if (world.chat === "fails") throw new Error("no answer"); return { entries: world.chat === "empty" ? [] : (world.before[id] ?? tail).map((item, i) => ({ seqStart: i, ...chatRow(item, times.has(item) ? Date.parse(times.get(item)!) : NOW - 600_000 + i * 2_000) })) }; } },
    }) },
    projects: { list: async () => ({ entries: world.projects.map(p => ({ projectId: p.id, projectName: p.name })) }) },
  } as unknown as OverseerPaseo;
  const sources = { ledger: async () => ledger, defer: async () => false, session: async () => false, schedule: async () => false,
    sent: async () => { if (!world.sent) throw new Error("a record that can't be read"); return world.sent; }, recording: async (_agentId: string, text: string, at: number) => world.dictated.includes(text) ? { id: `rec-${at}`, words: text, from: at - 500 } : null };
  const stops: (() => Promise<void> | void)[] = [];

  await writeFile(join(root, ASKED_FILE), JSON.stringify({ version: 1, since: o.since ?? NOW - 72 * 60 * 60_000, uses: [] }));
  /** The organizations a Linear server here has: one on linear.app, one on a tracker's own address. */
  const listed = async (_key: string, url: string) => ["acme", "tracker.example:acme"].includes(issueOrg(url) ?? "");
  async function boot() {
    const store = testStore(Store, root);
    const fleet = trackPersistence(root, new FleetStore({ directory: root, now: () => NOW + world.laterBy }));
    await fleet.load();
    const inbox = { async list() { return { rows: [] }; }, async brief() { return null; }, async noteDelivery() {} };
    const overseer = new Overseer({ directory: root, store: { snapshot: async () => ({ version: 1, workspaces: [] }) }, inbox, priorities: { read: async () => [] }, enabled: async () => true, provider: "demo/claude", now: () => NOW,
      tight: async () => false, workspaces: async () => [], sources, ownIdeas: async () => world.ownIdeas, storedChats: async () => world.storedChats, linearReads: listed,
      fleet: { elsewhere: () => null, merged: (r: never[]) => r, hostOfAgent: () => null, queue: async () => ({ id: "q" }), record: () => ({ assistantHost: "srv-dev", assistantLabel: "dev-box", here: "srv-dev", hosts: [{ id: "srv-dev", label: "dev-box" }, { id: "srv-lap", label: "laptop" }], at: NOW }),
        queueDispatch: async (...args: Parameters<FleetStore["queueDispatch"]>) => { if (world.queueFails) throw new Error("disk full"); const item = await fleet.queueDispatch(...args); queued.push(args[1]); return item; } }, handoffs: { started: async (h: { dispatchId: string }) => { handed.push(h); }, saidOn: async (id: string) => (handed as { dispatchId: string; origin?: unknown }[]).find(h => h.dispatchId === id)?.origin ?? null } } as never);
    await overseer.start(paseo);
    const assistant = (await overseer.state()).agentId!;
    await store.ensureAssistant(assistant, () => assistantRecord(assistant, NOW));
    const q = await testQueue(root, { start: NOW, deliver: async (target, text, messageId, by) => {
      ledger.push({ agentId: assistant, messageId, at: new Date(NOW).toISOString(), ...(by === "developer" ? { by } : {}) });
      const message = { type: "user_message", text, messageId };
      if (world.midTurn) { later.push(message); return { to: target.recipients[0]!, receipt: { deliveryStatus: "queued" } }; }
      tail.push(message);
      return target.recipients[0]!;
    } });
    const gateway: Gateway = { observe: async () => ({ busy: false, reason: null, archived: false }), send: async () => undefined, label: async () => undefined, prepareRecovery: async () => ({ agentId: "r", contextPath: "/r.json" }) };
    const engine = new Engine(store, { observe: async () => new Map() } as never, gateway, () => NOW);
    engine.attachQueue(q.queue);
    let held: HeldPlans | null = null;
    const dispatch = new DispatchService({
      store: testStore(DispatchStore, root), linear: { list: async () => ({ status: "ok", issues: [], at: NOW, more: false }), reads: listed, get: async (key: string, url?: string | null) => ({ key, title: `Title of ${key}`, url: url?.startsWith("https://tracker.example/") ? url : `https://linear.app/acme/issue/${key}`, team: "ACME", branchName: null, description: "" }), search: async () => ({ status: "ok", issues: [], at: NOW, more: false }) },
      projects: async () => world.projects, learned: async () => ({}), defaultBase: async () => "main",
      existing: async (s: { key?: string | null }) => s.key && world.issues[s.key] ? { workspaceId: world.shared[s.key] ?? `ws-${s.key}`, title: world.issues[s.key]!, state: "tracked", projectId: "p", via: "linear" } : null,
      agent: async (action: { agent?: { model?: string } | null }) => ({ config: { provider: "claude" }, label: [world.agent, action.agent?.model].filter(Boolean).join(" ") }), multiplicity: async () => true, paseo: async () => world.up ? paseo : null, now: () => NOW,
      gate: async (actor: Actor, key: string | readonly string[] | null, asked?: string, work?: string, url?: string | null) => await overseer.isAssistant(actor) ? overseer.newWorkspaceGate(paseo, key, asked, work, url) : null,
      claim: async (actor: Actor, start: never) => await overseer.isAssistant(actor) ? overseer.claimStart(paseo, start) : null,
      stopAndCheck: async () => world.holds,
      onChange: () => held?.changed(),
    } as unknown as DispatchDeps);
    overseer.dispatcher = { preview: (i, a) => dispatch.preview(i as never, a), dispatch: (i, a) => dispatch.dispatch(i as never, a), record: id => dispatch.record(id), projects: async () => world.projects };
    held = new HeldPlans({ store, dispatch, requests: new AskedStarts({ directory: root, now: () => NOW + world.laterBy }), elsewhere: async () => fleet.outbox(), send: id => engine.sendAnswer(ASSISTANT_KEY, id), asked: (qs: readonly Question[], again?: boolean) => { asked.push(...qs); if (again) reopened.push(...qs.map(question => ({ question, again }))); }, tell: text => { noticed.push(text); }, handoffs: { started: async h => { handed.push(h); } }, now: () => NOW, retryMs: 5, get checkMs() { return world.checkMs; }, arrived: async d => world.neverComes ? "never" : tail.some(m => (m as { messageId?: string }).messageId === d.messageId) ? "read" : "waits" });
    const acts = new CardActs({ store, now: () => NOW, retryMs: 5, reachable: async () => world.up, world: async () => tools.world, send: id => engine.sendAnswer(ASSISTANT_KEY, id), asked: qs => { asked.push(...qs); },
      get runMs() { return tools.runMs; },
      dry: async (tool, args, carries) => { const dry = tools.dry[tool]; if (!dry) throw new Error(`no ${tool} here`); return { reply: await dry(args), run: async began => { await tools.before?.(); if (tools.refuses) throw new Error(tools.refuses); began(); tools.carried.push(carries); tools.ran.push({ tool, args }); return await tools.run[tool]?.(args) ?? {}; } }; } });
    engine.pressed = async (_workspaceId, id) => { await Promise.all([held!.run(id), acts.run(id)]); };
    overseer.held = held; fleet.onEnd = (item, end) => held!.landed(item, end);
    // The worker's own order (index.server.ts): the answers left from before, then the dispatcher, then the presses.
    await engine.adoptAnswers(); q.queue.start();
    await held.open(async () => { if (world.startFails) throw new Error("dispatch.json can't be read"); await dispatch.start(); });
    await acts.open();
    const stop = async () => { acts.stop(); held!.stop(); dispatch.stop(); q.queue.stop(); await q.queue.writer.flush().catch(() => undefined); await store.flush().catch(() => undefined); await fleet.flush(); };
    stops.push(stop);
    return { store, engine, overseer, dispatch, held, acts, q, assistant, fleet, stop };
  }
  let it = await boot();
  made.length = 0;
  t.after(async () => { for (const s of stops) await s(); await rm(root, { recursive: true, force: true }); });

  /** Until no press is on its way and every answer is out. */
  const settle = async () => {
    do { await it.held.settle(); await it.acts.settle(); await it.dispatch.settle(); await new Promise(done => setImmediate(done)); } while ((await questions()).some(isDue));
    await it.held.settle(); await it.acts.settle(); await it.engine.idle();
  };
  const questions = async () => (await it.store.snapshot()).assistant!.questions;
  let quoted: string | null = null;
  const planned = new Map<string, Record<string, unknown>>();
  const plan = async (args: Record<string, unknown>) => {
    const sent = quoted && !("asked" in args) ? { ...args, asked: quoted } : args, dry = await it.overseer.act(paseo, it.assistant, "start_workspace", sent) as Dry, id = dry.planId ?? dry.askPlanId;
    if (id) planned.set(id, sent);
    return dry;
  };
  return {
    /** Where its files are, for a test that hands them to the real worker. */ root,
    /** Every read of the Assistant's chat, by how many entries it asked for. */ reads,
    ledger, tools, times, world, made, /** Workspaces an Undo put away. */ archived, paseo, asked, /** The cards that came back, as they went out again. */ reopened, noticed, handed, queued, tail, settle, questions,
    get parts() { return it; },
    /** The file that says who the Assistant is can't be read any more. */
    losesAssistant: () => writeFile(join(root, "overseer.json"), "{ cut off"),
    /** The Assistant's turn ends, and what Paseo held for it arrives. */
    turnEnds: () => { world.midTurn = false; tail.push(...later.splice(0)); },
    /** What every plan of a card is now. */
    states: async (id: string) => plansOf((await questions()).find(q => q.id === id)!).map(p => p.state),
    question: async (id: string) => (await questions()).find(q => q.id === id)!,
    due: async (id: string) => isDue((await questions()).find(q => q.id === id)!),
    /** The developer's last chat message, which the gate reads. */
    typed: (text: string) => { tail.push({ type: "user_message", messageId: typedId(), text }); },
    /** They ask for a start in chat, and from then on the Assistant quotes that with every plan. */
    asks: (text: string) => { tail.push({ type: "user_message", messageId: typedId(), text }); quoted = text; },
    plan,
    /** Confirms a plan. One made before they asked goes with their words, as the Assistant has to pass them. */
    confirm: async (planId: string) => { const args = planned.get(planId); return await it.overseer.act(paseo, it.assistant, "start_workspace", { confirm: true, planId, ...(quoted && args && !("asked" in args) ? { asked: quoted } : {}) }) as { started: boolean; title: string }; },
    /** needs_you, as index.server.ts records it. `previous`: the call this one replaces in the same turn. */
    card: async (question: string, options: CardOption[], o: { context?: string; previous?: string[]; recommend?: number; /** The text the developer sends or pastes. */ text?: string } = {}) => {
      const decisions = await cardDecisions([{ question, options, recommend: o.recommend ?? 0 }], o.context, { start: id => it.overseer.frozenPlan(id), other: id => tools.plans.get(id) ?? null, acts: it.acts });
      const arrived = await it.held.arrivals();
      return it.store.mutateWorkspace(ASSISTANT_KEY, w => needsYouQuestions(w, it.assistant, { kind: "decision", ask: question, decisions, ...(o.context ? { context: o.context } : {}), ...(o.text ? { text: o.text } : {}) }, "work-around", NOW, o.previous ? { createdIds: o.previous } : null, null, { arrived })).then(r => r.questionIds[0]!);
    },
    press: (id: string, choice = "A", words?: string, actor: Actor = DEVELOPER, images: ImageRef[] = [], shown?: Shown) => it.engine.answer(ASSISTANT_KEY, id, choice, words, "send", actor, images, undefined, undefined, shown),
    held: {
      /** The runs in flight, though a press may still be due. */
      settled: async () => { await it.held.settle(); },
      /** The next start isn't recorded: its file can't be written. */
      /** The worker dies between the claim and the record: resolves when it is there. */
      stallNext: () => new Promise<void>(reached => { const store = (it.dispatch as unknown as { d: { store: { mutate?: unknown } } }).d.store; unstall = () => { delete store.mutate; }; store.mutate = () => { reached(); return new Promise(() => undefined); }; }),
      refuseNext: () => { const store = (it.dispatch as unknown as { d: { store: { mutate: unknown } } }).d.store, was = store.mutate; store.mutate = async () => { store.mutate = was; throw new Error("disk full"); }; },
    },
    /** What the Assistant was told, newest last. */
    told: () => tail.map(m => (m as { text: string }).text).filter(m => m.startsWith("Follow-up answer")),
    /** The worker stops where it is and starts again on the same files. */
    restart: async () => { await it.stop(); it = await boot(); },
  };
}
