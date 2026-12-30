import type { OpenThread } from "../shared/dispatch";
import { forgeOf, parsePrKey } from "../shared/forge";
import { THREADS_CHUNK } from "./pr-inbox";

/** Pages read at most, so a reply that never ends does. */
const PAGES = 20;
const query = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { pullRequest(number: NUMBER) { reviewThreads(first: ${THREADS_CHUNK}AFTER) {
  totalCount pageInfo { hasNextPage endCursor } nodes { id isResolved comments(last: 1) { nodes { id } } } } } } }`;

/**
 * a-pr-step-needs-permission: a pull request's open review threads, each with its NEWEST comment, read from GitHub now.
 * For a permission: a press allows replies on what was there then, and a send checks that nobody wrote since. The page's
 * own read (server/pr-inbox.ts) holds a thread's first comments, so in a long one a newer comment isn't there. One
 * request for all threads (another only when a page can't hold them). All of them or an error, never a part that looks whole.
 */
export async function openThreads(key: string, graphql: (repo: string, query: string, variables: Record<string, string>) => Promise<unknown>): Promise<OpenThread[]> {
  const ref = parsePrKey(key);
  if (!ref || forgeOf(ref.repo) !== "github") throw new Error(`The review comments of ${key} can't be read this way.`);
  const [owner = "", name = ""] = ref.repo.split("/"), all = new Map<string, OpenThread | null>(), missing = () => new Error(`GitHub didn't return every review comment of ${key}.`);
  let after: string | null = null, total = 0;
  for (let page = 0; page < PAGES; page++) {
    const reply = await graphql(ref.repo, query.replace("NUMBER", String(Math.trunc(ref.number))).replace("AFTER", after ? `, after: ${JSON.stringify(after)}` : ""), { owner, name }) as any;
    const got = reply?.data?.repository?.pullRequest?.reviewThreads;
    if (reply?.errors?.length || !Array.isArray(got?.nodes) || typeof got.totalCount !== "number" || typeof got.pageInfo?.hasNextPage !== "boolean") throw missing();
    for (const t of got.nodes) {
      const last = t?.comments?.nodes?.at?.(-1)?.id;
      if (typeof t?.id !== "string" || typeof t.isResolved !== "boolean" || (!t.isResolved && typeof last !== "string")) throw missing();
      all.set(t.id, t.isResolved ? null : { id: t.id, last });
    }
    total = got.totalCount;
    if (!got.pageInfo.hasNextPage) { if (all.size < total) throw missing(); return [...all.values()].filter(t => t !== null); }
    const next: unknown = got.pageInfo.endCursor;
    if (typeof next !== "string" || !next || next === after) throw missing();
    after = next;
  }
  throw missing();
}
