import { clipText } from "../shared/clip-text";
import { join } from "node:path";
import { z } from "zod";
import { JsonFileStore } from "./json-file-store";
import { withGithub } from "./github-usage";
import { featureOffMessage } from "../shared/features.mjs";
import {
  DECISION, DECISIONS_KEPT, TRIAGE_DEFAULTS, TRIAGE_PAGE, canUndo, decisionLine, decisionRecordSchema, searchWords, shownDecisions,
  type Decision, type TriageSettings, type DecisionRecord, type TriageIssue, type TriageView,
} from "../shared/issue-triage";
import { bareRef, prKeyOf } from "../shared/forge";
import { cacheAge } from "../shared/cache-age";

/**
 * Issue triage's worker side (docs/prs.md#issues): one repository's open, unassigned issues, read with one GitHub
 * search as the first signed-in account that can see the repository, and the decisions made on them, kept in
 * issue-triage.json (the newest DECISIONS_KEPT per repository) so Decided today and Undo survive a reload.
 *
 * Reads only while the Issues view is on screen (the page asks); nothing reads in the background.
 */
type Node = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export type TriageDeps = {
  dir: string;
  api: { accounts(): Promise<string[]>; graphqlAs?(account: string | null, query: string, variables: Record<string, unknown>): Promise<Node>; /** Whose a write is (invariant 394). */ settle?(repo: string): Promise<string | null> };
  /** Repositories the picker offers: the Pull requests page's and the tracked workspaces'. */
  repos(): Promise<string[]>;
  /**
   * The feature's switch (shared/features.mjs `issues`, off by default). Asked before every read and write: while it is
   * off nothing here calls GitHub (invariant 1012, issue-triage-off-means-zero-reads).
   */
  on(): Promise<boolean>;
  /** The developer's Issue triage settings (Display `issue_triage`); absent: the defaults. */
  settings?(): Promise<TriageSettings>;
  /** Whether a GitHub sign-in is there to read with; false: the view says how to sign in and reads nothing. */
  signedIn?(): boolean;
  /** A live workspace already on an issue (`owner/name#12`), for Hand to an agent. */
  workspaceOf?(issueKey: string): Promise<{ id: string; title: string } | null>;
  now?: () => number;
};

const fileSchema = z.object({ decisions: z.array(z.lazy(() => decisionRecordSchema)) });
type TriageFile = z.infer<typeof fileSchema>;

/** The queue's search; its page size is written into the text (only String and ID variables, as RepoApi sends them). */
export const ISSUES_QUERY = `query IssueTriage($q: String!) {
  viewer { login }
  search(query: $q, type: ISSUE, first: ${TRIAGE_PAGE}) {
    issueCount
    nodes { ... on Issue { id number title url body createdAt updatedAt author { login }
      labels(first: 6) { nodes { name color } } comments { totalCount } reactions { totalCount } } }
  }
}`;
export const issueIdQuery = (number: number) => `query IssueId($owner: String!, $name: String!) {
  viewer { id login }
  repository(owner: $owner, name: $name) { issue(number: ${Math.trunc(number)}) { id state } }
}`;
/** The close reason is one of DECISION's fixed GitHub enum values, written into the text. */
const close = (reason: "DUPLICATE" | "NOT_PLANNED" | "COMPLETED") => `mutation CloseIssue($id: ID!, $dup: ID) {
  closeIssue(input: { issueId: $id, stateReason: ${reason}, duplicateIssueId: $dup }) { issue { number state } }
}`;
const REOPEN = `mutation ReopenIssue($id: ID!) { reopenIssue(input: { issueId: $id }) { issue { number state } } }`;
const ASSIGN = `mutation Assign($id: ID!, $who: ID!) { addAssigneesToAssignable(input: { assignableId: $id, assigneeIds: [$who] }) { clientMutationId } }`;
const UNASSIGN = `mutation Unassign($id: ID!, $who: ID!) { removeAssigneesFromAssignable(input: { assignableId: $id, assigneeIds: [$who] }) { clientMutationId } }`;


export function parseIssue(n: Node): TriageIssue | null {
  if (!n || typeof n.number !== "number" || typeof n.title !== "string") return null;
  const t = (s: unknown) => { const v = Date.parse(String(s)); return Number.isFinite(v) ? v : 0; };
  return {
    number: n.number, title: clipText(n.title, 300), url: String(n.url ?? ""), author: n.author?.login ?? null,
    createdAt: t(n.createdAt), updatedAt: t(n.updatedAt),
    labels: (n.labels?.nodes ?? []).filter((l: Node) => typeof l?.name === "string").map((l: Node) => ({ name: clipText(String(l.name), 60), color: /^[0-9a-f]{6}$/i.test(l.color ?? "") ? l.color : "888888" })),
    comments: n.comments?.totalCount ?? 0, reactions: n.reactions?.totalCount ?? 0, body: String(n.body ?? "").slice(0, 20_000),
  };
}

export class IssueTriage {
  private store: JsonFileStore<TriageFile>;
  private cache = new Map<string, { at: number; words: string; queue: TriageIssue[]; total: number; account: string | null }>();
  constructor(private d: TriageDeps) {
    this.store = new JsonFileStore({ path: join(d.dir, "issue-triage.json"), schema: fileSchema as z.ZodType<TriageFile>, empty: () => ({ decisions: [] }) });
  }
  private now() { return this.d.now?.() ?? Date.now(); }

  /** The view for one repository; `fresh` reads GitHub even when the last read is recent. */
  async read(repo: string | null, fresh = false): Promise<TriageView> {
    const empty = { repo: null, repos: [], queue: [], decided: [], at: null, reading: false, error: null, total: null };
    if (!await this.d.on()) return { off: true, settings: TRIAGE_DEFAULTS, ...empty };
    const settings = await this.settings();
    if (this.d.signedIn && !this.d.signedIn()) return { off: false, signedOut: true, settings, ...empty };
    const known = await this.d.repos().catch((): string[] => []);
    const repos = settings.repos.length ? settings.repos : known;
    const shown = repo && repos.includes(repo) ? repo : repos[0] ?? null;
    if (!shown) return { off: false, settings, ...empty, repos };
    let error: string | null = null;
    let hit = this.cache.get(shown);
    // Settings that change the search read again (the cache is per repository and search words).
    if (hit && hit.words !== searchWords(shown, settings)) hit = undefined;
    if (fresh || !hit || cacheAge(this.now(), hit.at) > 60_000) {
      try { hit = await this.search(shown, settings); this.cache.set(shown, hit); } catch (e) { error = e instanceof Error ? e.message : String(e); }
    }
    const decided = await this.decided(shown);
    const out = new Set(decided.filter(r => !r.undone && r.state !== "failed" && r.decision !== "agent").map(r => r.number));
    const queue = await Promise.all((hit?.queue ?? []).filter(i => !out.has(i.number))
      .map(async i => ({ ...i, workspace: await this.d.workspaceOf?.(prKeyOf(shown, i.number)).catch(() => null) ?? null })));
    return { off: false, settings, repo: shown, repos, queue, decided, at: hit?.at ?? null, reading: false, error, total: hit?.total ?? null };
  }

  private async settings(): Promise<TriageSettings> { return (await this.d.settings?.().catch(() => null)) ?? TRIAGE_DEFAULTS; }
  private async search(repo: string, settings: TriageSettings) {
    if (!this.d.api.graphqlAs) throw new Error("GitHub isn't available here.");
    const accounts = await this.d.api.accounts();
    let last: unknown = null;
    for (const account of accounts.length ? accounts : [null]) {
      try {
        const r = await withGithub({ path: "issue-triage" }, () => this.d.api.graphqlAs!(account, ISSUES_QUERY, { q: searchWords(repo, settings) }));
        const nodes: Node[] = r?.data?.search?.nodes ?? [];
        return { at: this.now(), words: searchWords(repo, settings), queue: nodes.map(parseIssue).filter((i): i is TriageIssue => !!i), total: r?.data?.search?.issueCount ?? nodes.length, account };
      } catch (e) { last = e; }
    }
    throw last ?? new Error("No GitHub account could read this repository.");
  }

  /** Today's decisions in a repository (and older ones Undo still covers), newest first. */
  async decided(repo: string): Promise<DecisionRecord[]> {
    const day = new Date(this.now()); day.setHours(0, 0, 0, 0);
    const from = Math.min(day.getTime(), this.now() - 10 * 60_000);
    return (await this.store.read()).decisions.filter(r => r.repo === repo && r.at >= from).sort((a, b) => b.at - a.at);
  }

  /**
   * Runs one decision. GitHub's write first (assign, or close with its reason), then the record. A hand-off records
   * only: the page starts the workspace through Dispatch, and the record keeps its id. Refuses what GitHub would.
   */
  async decide(input: { repo: string; number: number; decision: Decision; duplicateOf?: number; workspaceId?: string; by: "developer" | "agent" }): Promise<DecisionRecord> {
    await this.requireOn();
    if (!shownDecisions(await this.settings()).includes(input.decision)) throw new Error(`${DECISION[input.decision].label.replace("…", "")} is hidden in Issue triage's settings.`);
    const spec = DECISION[input.decision];
    if (spec.needs === "issue" && !input.duplicateOf) throw new Error("Say which issue it duplicates.");
    if (input.duplicateOf === input.number) throw new Error("An issue can't duplicate itself.");
    const issue = this.cache.get(input.repo)?.queue.find(i => i.number === input.number);
    const rec: DecisionRecord = { repo: input.repo, number: input.number, title: issue?.title ?? `${bareRef(input.number)}`, decision: input.decision, at: this.now(), by: input.by,
      ...(input.duplicateOf ? { duplicateOf: input.duplicateOf } : {}), ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}), state: "done" };
    if (spec.forge.kind !== "none") {
      const ids = await this.ids(input.repo, input.number, input.duplicateOf);
      if (spec.forge.kind === "assign") await this.write(input.repo, ASSIGN, { id: ids.issue, who: ids.viewer });
      else await this.write(input.repo, close(spec.forge.reason), { id: ids.issue, ...(ids.dup ? { dup: ids.dup } : {}) });
    }
    await this.store.mutate(f => { f.decisions.unshift(rec); f.decisions.splice(DECISIONS_KEPT * 10); });
    return rec;
  }

  /**
   * decide_issue's dry run (planned tools, invariant 3): what the decision would do on GitHub, or why it is refused.
   * Reads nothing from GitHub; the title comes from the last read of the queue.
   */
  async plan(input: { repo: string; number: number; decision: Decision; duplicateOf?: number; workspaceId?: string; undo?: boolean }) {
    await this.requireOn();
    const issue = this.cache.get(input.repo)?.queue.find(i => i.number === input.number);
    const title = issue?.title ?? (await this.decided(input.repo)).find(r => r.number === input.number)?.title ?? `${bareRef(input.number)}`;
    const refuse = (why: string) => ({ repo: input.repo, number: input.number, title, decision: input.decision, does: null, refused: why });
    if (input.undo) {
      const rec = (await this.decided(input.repo)).find(r => r.number === input.number && !r.undone);
      if (!rec) return refuse(`Nothing to undo on ${bareRef(input.number)}.`);
      if (!canUndo(rec, this.now())) return refuse("Undo is no longer offered on this one.");
      const how = DECISION[rec.decision].undo;
      return { repo: input.repo, number: input.number, title, decision: rec.decision, does: how === "reopen" ? `Reopen ${bareRef(input.number)}` : how === "unassign" ? `Unassign you from ${bareRef(input.number)}` : `Put ${bareRef(input.number)} back in the queue`, refused: null };
    }
    if (!shownDecisions(await this.settings()).includes(input.decision)) return refuse(`${DECISION[input.decision].label.replace("…", "")} is hidden in Issue triage's settings.`);
    if (DECISION[input.decision].needs === "issue" && !input.duplicateOf) return refuse("Say which issue it duplicates (duplicateOf).");
    if (input.duplicateOf === input.number) return refuse("An issue can't duplicate itself.");
    if (input.decision === "agent" && !input.workspaceId) return refuse("A hand-off starts a workspace first: run dispatch with the issue's URL, then decide_issue agent with its workspaceId.");
    return { repo: input.repo, number: input.number, title, decision: input.decision, does: decisionLine({ number: input.number, decision: input.decision, duplicateOf: input.duplicateOf }), refused: null };
  }

  /** Undo: reopen, unassign, or (a hand-off) put the issue back in the queue. Only inside the window. */
  async undo(input: { repo: string; number: number }): Promise<DecisionRecord> {
    await this.requireOn();
    const rec = (await this.decided(input.repo)).find(r => r.number === input.number && !r.undone);
    if (!rec) throw new Error(`Nothing to undo on ${bareRef(input.number)}.`);
    if (!canUndo(rec, this.now())) throw new Error("Undo is no longer offered on this one.");
    const spec = DECISION[rec.decision];
    if (spec.undo !== "none") {
      const ids = await this.ids(input.repo, input.number);
      if (spec.undo === "reopen") await this.write(input.repo, REOPEN, { id: ids.issue });
      else await this.write(input.repo, UNASSIGN, { id: ids.issue, who: ids.viewer });
    }
    const at = this.now();
    await this.store.mutate(f => { const r = f.decisions.find(x => x.repo === rec.repo && x.number === rec.number && x.at === rec.at); if (r) r.undone = at; });
    return { ...rec, undone: at };
  }

  /** Waits for every queued write (a test's temp directory is removed only after it, invariant 39). */
  async flush(): Promise<void> { await this.store.mutate(() => undefined); }
  private async requireOn() { if (!await this.d.on()) throw new Error(featureOffMessage("issues")); }
  /** The account a decision is made as, not whichever one's search answered. */
  private async account(repo: string) { return await withGithub({ path: "issue-triage" }, () => this.d.api.settle?.(repo)) ?? this.cache.get(repo)?.account ?? null; }
  private async ids(repo: string, number: number, dup?: number) {
    const [owner, name] = repo.split("/");
    const account = await this.account(repo);
    const q = (n: number) => withGithub({ path: "issue-triage" }, () => this.d.api.graphqlAs!(account, issueIdQuery(n), { owner, name }));
    const r = await q(number);
    const issue = r?.data?.repository?.issue?.id; const viewer = r?.data?.viewer?.id;
    if (!issue) throw new Error(`GitHub has no issue ${bareRef(number)} in ${repo}.`);
    let dupId: string | undefined;
    if (dup) { dupId = (await q(dup))?.data?.repository?.issue?.id; if (!dupId) throw new Error(`GitHub has no issue ${bareRef(dup)} in ${repo}.`); }
    return { issue: String(issue), viewer: String(viewer ?? ""), dup: dupId };
  }
  private async write(repo: string, query: string, variables: Record<string, unknown>) {
    const account = await this.account(repo);
    const r = await withGithub({ path: "issue-triage" }, () => this.d.api.graphqlAs!(account, query, variables));
    if (r?.errors?.length) throw new Error(String(r.errors[0]?.message ?? "GitHub refused it."));
    return r;
  }
}
