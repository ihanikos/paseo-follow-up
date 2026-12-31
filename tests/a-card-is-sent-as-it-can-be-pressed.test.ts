import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chipActs, rowChips } from "../shared/row-chips";
import type { Question } from "../shared/questions";
import { fakeServer, hangingHost, type Registered } from "./support/hanging-host";
import { FIXTURE, sample } from "./support/sample-input";
import { seed } from "./support/seed";
import { until } from "./support/until";
import { serveWorkerPaseo } from "./support/worker-paseo";

// a-card-is-sent-as-it-can-be-pressed: every way a workspace leaves the worker says which act is on an option (`starts`), so the press
// is taken, and never holds the act itself. The real worker (index.server.ts) with a card its own gate made. Invented data only.

type Any = Record<string, any>;
const { workspaceId, agentId } = FIXTURE;

/** Every question in an answer, wherever it stands, and whether anything in it still holds acts or plans. */
function cardsIn(value: unknown, found: { cards: Any[]; held: string[] } = { cards: [], held: [] }, at = ""): { cards: Any[]; held: string[] } {
  if (value && typeof value === "object") {
    const o = value as Any;
    if (Array.isArray(o.options) && typeof o.id === "string") found.cards.push(o);
    for (const [k, v] of Object.entries(o)) { if (!Array.isArray(value) && (k === "acts" || k === "plans") && Array.isArray(v)) found.held.push(`${at}.${k}`); cardsIn(v, found, `${at}.${k}`); }
  }
  return found;
}
/** Whether a contract's answer can hold a stored question, by its schema. */
function holdsQuestion(schema: any, seen = new Set<unknown>()): boolean {
  const d = schema?._zod?.def ?? schema?.def;
  if (!d || seen.has(d)) return false;
  seen.add(d);
  if (d.type === "object") return "acts" in d.shape && "options" in d.shape || Object.values(d.shape).some(s => holdsQuestion(s, seen));
  return [d.innerType, d.element, d.in, d.out, d.valueType, ...(d.type === "lazy" ? [d.getter()] : []), ...(d.options ?? []), ...(d.items ?? [])].some(s => s && holdsQuestion(s, seen));
}

test("a card that does something is pressed from what each surface was sent, and no answer or feed holds what it does", { timeout: 240_000 }, async t => {
  // First: the worker's folder is read as its files load.
  const host = await hangingHost();
  await seed(host.directory, 2); // Two questions already: in a workspace with less, a new card is more than half of it, and the list sends all.
  const { default: contribute } = await import("../index.server");
  const { server, handlers } = fakeServer(), outputs = new Map<string, unknown>(), feeds = new Map<string, (input: any, context: any) => unknown>();
  const handle = server.handle;
  (server as Any).handle = (contract: Any, run: any) => { if (contract.event) feeds.set(contract.name, run); else { outputs.set(contract.name, contract.output); handle(contract as never, run); } };
  const agent = (id: string) => ({ id, workspaceId, labels: {}, parentAgentId: null, provider: "claude", cwd: host.root, status: "idle", archivedAt: null });
  const paseo = { agents: { ref: (id: string) => ({ refresh: async () => ({ agent: agent(id) }) }) } };
  const pageInfo = { hasMore: false, nextCursor: null };
  t.after(serveWorkerPaseo(paseo, { fetchAgents: async () => ({ entries: [{ agent: agent(agentId) }], pageInfo }), fetchWorkspaces: async () => ({ entries: [{ id: workspaceId, projectId: "p", name: "Migration rollout", workspaceDirectory: host.root, archivedAt: null }], pageInfo }), listProjects: async () => ({ projects: [], entries: [] }) }));
  const stop = contribute(server as never) as unknown as () => Promise<void>;
  t.after(async () => { await stop(); await host.close(); });
  const call = async (name: string, input: unknown) => { const h = handlers.get(name) as Registered; return await h.run(await h.input.parseAsync(input), { paseo }) as Any; };
  const pushed: Any[] = [];
  await feeds.get("follow.workspaces-feed")!({ patch: true }, { push: async (e: Any) => { pushed.push(structuredClone(e)); }, signal: new AbortController().signal });

  // The agent asks to be let do more in a repository: the gate runs nothing and makes the card.
  const ask = async (repo: string) => {
    const act = (args: Any) => call("follow.agent-act", { agentId, tool: "set_pr_workflow", args: { repo, review: "none", ...args } });
    const dry = await act({}), said = await act({ confirm: true, planId: dry.planId });
    assert.equal(said.ran, false, JSON.stringify(said)); assert.ok(said.card, JSON.stringify(said));
    return said.card as string;
  };
  const workflows = () => readFile(join(host.directory, "pr-workflow.json"), "utf8").catch(() => "");
  const list = async (since?: number) => call("follow.list", { ...(since === undefined ? {} : { since, patch: true }) });
  const detail = async () => (await call("follow.get", { workspaceId })).workspace as Any;
  const find = (out: unknown, id: string) => cardsIn(out).cards.find(q => q.id === id)!;
  const starts = (q: Any) => { const s = q.options.find((o: Any) => o.letter === "A").starts; assert.match(s, /^do:/, "the option says what it does"); return s as string; };
  /** The app's press: `asked`, `askedText` and `starts` from what it was sent; the card says it showed the message whole, a chip and Catch up don't. */
  const press = async (q: Any, more: Any = {}) => {
    await call("follow.answer-question", { workspaceId, questionId: q.id, choice: "A", action: "send", asked: q.question, askedText: q.text ?? "", starts: starts(q), ...more });
    const outcome = async () => String((JSON.parse(await readFile(join(host.directory, "state.json"), "utf8")).workspaces[0].questions.find((x: Any) => x.id === q.id).acts as Any[]).map(a => a.outcome));
    await until(async () => /./.test(await outcome().catch(() => "")), `${q.id} to run`, 60_000);
    assert.match(await outcome(), /^done: /);
  };

  const before = (await list()).revision as number;
  const one = await ask("example/one"), whole = await list(), patch = await list(before);
  assert.ok(patch.patches?.length && !patch.workspaces.length, "the second read is a patch");
  assert.equal(starts(find(whole, one)), starts(find(patch, one)));
  await until(() => pushed.some(e => find(e, one)), "the feed to push it");
  assert.equal(starts(find(pushed.find(e => find(e, one)), one)), starts(find(whole, one)));
  await press(find(whole, one), { whole: true });
  assert.match(await workflows(), /example\/one/);

  // The workspace's own page draws from follow.get.
  const two = await ask("example/two");
  assert.doesNotMatch(await workflows(), /example\/two/);
  await press(find(await detail(), two), { whole: true });
  assert.match(await workflows(), /example\/two/);

  // Catch up and a row's chip don't say `whole`: this card sends no message, so their press is taken. A chip of it opens the card, as its option says more than its label.
  const three = await ask("example/three"), row = find(await list(), three) as Question;
  const chip = rowChips({ key: "decision", agentId, workspaceId, brief: null, questions: [row] } as never)!.chips.find(c => c.kind === "pick" && c.letter === "A")!;
  assert.equal((chip as Any).starts, starts(row)); assert.equal(chipActs({ chip, whole: true }), false);
  await press(row);
  assert.match(await workflows(), /example\/three/);
  assert.equal((await workflows()).match(/example\/one/g)?.length, 1);

  // Every RPC that can answer with a question, and whatever else answers with one: none holds what a card does.
  const four = await ask("example/four"), page = { workspaceId, tab: "questions" };
  const inputs: Record<string, Any> = { "follow.activity": page, "follow.agent-status": { agentId, detail: "full" }, "follow.answer-question": { workspaceId, questionId: "Q1", choice: "B", action: "send" }, "follow.dismiss-question": { workspaceId, questionId: one, undo: true }, "follow.list": {} };
  const can = [...outputs].filter(([, schema]) => holdsQuestion(schema)).map(([name]) => name).sort(), had: string[] = [];
  await Promise.all(can.map(async name => {
    const out = await Promise.race([call(name, inputs[name] ?? sample(handlers.get(name)!.input)).catch(() => null), new Promise<null>(r => setTimeout(r, 5_000, null))]);
    const { cards, held } = cardsIn(out);
    assert.deepEqual(held, [], name);
    const card = cards.find(q => q.id === four);
    if (card) { starts(card); had.push(name); }
  }));
  for (const name of ["follow.activate", "follow.activity", "follow.agent-status", "follow.answer-question", "follow.get", "follow.list", "follow.recover"]) assert.ok(had.includes(name), `${name} answered with the card: ${had.join(", ")}`);
  assert.deepEqual(cardsIn(pushed).held, []);
});

test("an answer without such a card leaves as it is, and only a question is changed", async () => {
  const { leaving } = await import("../server/held-plans");
  const plain = { workspace: { questions: [{ id: "Q1", options: [{ letter: "A" }] }], at: new Date(0) }, plans: [1], acts: "x" };
  assert.equal(leaving(plain), plain);
  const card = { id: "Q2", options: [{ letter: "A" }], acts: [], plans: [] }, out = leaving(Object.freeze({ a: plain, list: Object.freeze([card, 1]) }));
  assert.equal(out.a, plain); assert.deepEqual(out.list, [{ id: "Q2", options: [{ letter: "A" }] }, 1]);
  assert.ok("acts" in card, "the stored card keeps its own");
});
