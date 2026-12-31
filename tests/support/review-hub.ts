import { checkedApi } from "./checked-graphql";

// Invented data only (acme/app #4417).
export const KEY = "acme/app#4417", HEAD = "c0ffee1", NEXT = "c0ffee2", BODY = "Caps each client at 40 requests a second.";
export type There = { id: string; body: string; path: string; line: number | null; from?: number; side?: string; reply?: string };
/** GitHub: one pending review, which goes away with its last comment; a line it has no place for is an empty thread. */
export function hub() {
  const g = { head: HEAD, /** The description. */ body: BODY, pending: null as null | { id: string; commit?: string; comments: There[] }, sent: [] as { id: string; event: string; body: string; comments: There[]; commit: string }[], n: 0, /** Which reads fail. */ down: (_: Record<string, string>) => false as boolean, /** Comments past the ones a read brings. */ unread: 0, /** Those a read leaves out though they are there. */ hidden: [] as string[], log: [] as string[], files: ["src/limiter.ts"], /** The base branch and how often it was changed; null: not said. */ base: null as null | { name: string; changes: number },
    /** Runs before each write; "lost": it is done but the answer never comes; "late": it is done once `land` is called, once for each. */ on: (_: string, _v?: Record<string, string>) => undefined as undefined | "lost" | "fail" | "late", /** What is on its way, the oldest first. */ late: [] as (() => unknown)[], land: () => g.late.shift()?.() };
  const api = checkedApi({ graphql: async (_r: string, q: string, v: Record<string, string>) => {
    if (!q.startsWith("mutation") && g.down(v)) throw new Error("socket hang up");
    if (v.thread && !q.startsWith("mutation")) return { data: { node: { comments: { nodes: [{ id: `first_${v.thread}` }] } } } };
    const nodes = (cs: There[]) => cs.filter(c => !g.hidden.includes(c.id)).map(c => ({ ...c, originalLine: c.line, line: g.pending?.commit && g.pending.commit !== g.head ? null : c.line, replyTo: c.reply ? { id: `first_${c.reply}` } : null }));
    if (v.review && !q.startsWith("mutation")) { const r = [...g.sent, ...g.pending ? [g.pending] : []].find(x => x.id === v.review); return r ? { data: { node: { id: r.id, comments: { totalCount: r.comments.length, nodes: nodes(r.comments) } } } } : { data: { node: null }, errors: [{ type: "NOT_FOUND", message: "Could not resolve to a node" }] }; }
    if (!q.startsWith("mutation")) return { data: { repository: { pullRequest: { id: "PR_1", state: "OPEN", headRefOid: g.head, viewerDidAuthor: false, body: g.body, ...(g.base ? { baseRefName: g.base.name, rebased: { filteredCount: g.base.changes } } : {}),
      reviews: { nodes: g.pending ? [{ id: g.pending.id, body: "", viewerDidAuthor: true, commit: { oid: g.pending.commit ?? g.head }, comments: { totalCount: g.pending.comments.length + g.unread, nodes: nodes(g.pending.comments) } }] : [] },
      submitted: { nodes: g.sent.map((x, i) => ({ id: x.id, state: ({ APPROVE: "APPROVED", REQUEST_CHANGES: "CHANGES_REQUESTED" } as Record<string, string>)[x.event] ?? "COMMENTED", submittedAt: new Date(Date.UTC(2027, 0, 5, 9, i)).toISOString(), viewerDidAuthor: true, url: `https://github.com/acme/app/pull/4417#${x.id}`, body: x.body, commit: { oid: x.commit } })), pageInfo: { hasPreviousPage: false } },
      files: { nodes: g.files.map(path => ({ path, changeType: "MODIFIED" })) } } } } };
    const op = /\{ (\w+)\(/.exec(q)![1]!; g.log.push(op); const how = g.on(op, v);
    if (how === "late") { g.late.push(() => { const on = g.on; g.on = () => undefined; const done = api.graphql(_r, q, v); g.on = on; return done; }); throw new Error("socket hang up"); }
    if (how === "fail") return { errors: [{ message: "Something went wrong" }] };
    const done = (data: object) => { if (how === "lost") throw new Error("socket hang up"); return { data: { [op]: data } }; };
    // As GitHub says it, for a review with a verdict too.
    if (op === "addPullRequestReview" && g.pending) return { errors: [{ type: "UNPROCESSABLE", message: "User can only have one pending review per pull request" }] };
    if (op === "addPullRequestReview" && / event: /.test(q)) { const id = `PRR_${++g.n}`; g.sent.push({ id, event: /event: (\w+)/.exec(q)![1]!, body: v.body!, comments: [], commit: g.head }); return done({ pullRequestReview: { id, url: "https://github.com/acme/app/pull/4417#r", state: "COMMENTED" } }); }
    if (op === "addPullRequestReview") { g.pending = { id: `PRR_${++g.n}`, commit: g.head, comments: [] }; return done({ pullRequestReview: { id: g.pending.id } }); }
    if (op === "deletePullRequestReviewComment") {
      const had = g.pending?.comments.some(c => c.id === v.id); if (!had) return { errors: [{ type: "NOT_FOUND", message: "Could not resolve to a node" }] };
      g.pending!.comments = g.pending!.comments.filter(c => c.id !== v.id); const id = g.pending!.id; if (!g.pending!.comments.length) g.pending = null; return done({ pullRequestReview: { id } });
    }
    if (op === "deletePullRequestReview") { const id = g.pending!.id; g.pending = null; return done({ pullRequestReview: { id } }); }
    if (!g.pending || g.pending.id !== v.review) return { errors: [{ type: "NOT_FOUND", message: "Could not resolve to a node" }] };
    if (op === "submitPullRequestReview") { g.sent.push({ id: g.pending.id, event: /event: (\w+)/.exec(q)![1]!, body: v.body!, comments: g.pending.comments, commit: g.pending.commit ?? g.head }); const id = g.pending.id; g.pending = null; return done({ pullRequestReview: { id, url: "https://github.com/acme/app/pull/4417#r", state: "COMMENTED" } }); }
    const num = (k: string) => { const m = new RegExp(`\\b${k}: (\\d+)`).exec(q); return m ? Number(m[1]) : undefined; }, id = `PRRC_${++g.n}`;
    if (op === "addPullRequestReviewThreadReply") { g.pending.comments.push({ id, body: v.body!, path: "src/limiter.ts", line: 3, reply: v.thread! }); return done({ comment: { id } }); }
    const line = num("line"), from = num("startLine"); if (line && line > 40) return done({ thread: null });
    g.pending.comments.push({ id, body: v.body!, path: v.path!, line: line ?? null, ...(from ? { from } : {}), ...(line ? { side: / side: (\w+)/.exec(q)![1]! } : {}) });
    return done({ thread: { id: `PRRT_${g.n}`, comments: { nodes: [{ id, commit: { oid: g.head } }] } } });
  } });
  return { g, api };
}
