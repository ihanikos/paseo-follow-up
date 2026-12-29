import type { OwnerRepair } from "./model";
import { sendItems } from "./send-words";

/**
 * What a repair with the PR's own agent reads as (a-repair-goes-to-the-prs-agent, shared/owner-repairs.ts), for every
 * status surface that says the same of the main agent's message: the summary, the live line, Home's Sending group, the
 * PR rows and the stack bar. A leaf, so shared/model.ts can read it.
 */
type Repairs = { readonly ownerRepairs?: readonly Pick<OwnerRepair, "id" | "agentId" | "title" | "tasks" | "state" | "createdAt" | "sentAt" | "activityAt" | "triedAt">[] };
/** Out with its agent. Until then it is queued, also while its message is on the queue and waits for the agent. */
export const ownerSent = (r: Pick<OwnerRepair, "state">) => r.state === "sent";
export const openOwnerRepair = (r: Pick<OwnerRepair, "state">) => r.state === "queued" || r.state === "sending" || r.state === "sent";
/** What happens next, said on the Messages card and on Home's row. */
export const OWNER_SENT = "passes on after an hour without change";
export const OWNER_FREE = "goes when it is free";
export const ownerName = (r: { title: string | null }) => r.title?.trim() || "the PR's own agent";
/** The open repair of one PR, or undefined. */
export const ownerRepairFor = <W extends Repairs>(w: W, prKey: string): NonNullable<W["ownerRepairs"]>[number] | undefined =>
  w.ownerRepairs?.find(r => openOwnerRepair(r) && r.tasks.some(t => t.target.toLowerCase() === prKey.toLowerCase()));

/** A repair's state on its PR's page: where it is, and with which agent when that isn't the main agent. */
export const repairState = (sent: boolean, own: { title: string | null } | null) => own ? `${sent ? "Sent to" : "Queued for"} ${ownerName(own)}` : sent ? "Sent" : "Queued";

export type OwnerLine = { phase: "queued" | "sent"; id: string; count: number; what: string; to: string; line: string; since: string | null; sentAt: string | null };
/** The repairs PRs' own agents have, in one line: those that are out, else those that are queued. Null: none open. */
export function ownerLine(w: Repairs): OwnerLine | null {
  const open = (w.ownerRepairs ?? []).filter(openOwnerRepair);
  if (!open.length) return null;
  const out = open.filter(ownerSent), rs = out.length ? out : open;
  const agents = new Map(rs.map(r => [r.agentId, ownerName(r)]));
  const to = agents.size === 1 ? [...agents.values()][0]! : `${agents.size} agents`;
  const tasks = rs.flatMap(r => r.tasks), what = sendItems(tasks), first = rs[0]!;
  const line = out.length ? `${to[0]!.toUpperCase()}${to.slice(1)} ${out.every(r => r.triedAt) ? agents.size === 1 ? "has" : "have" : agents.size === 1 ? "is working on" : "are working on"} ${what}` : `${what} queued for ${to}`;
  return { phase: out.length ? "sent" : "queued", id: first.id, count: tasks.length, what, to, line, since: out.length ? first.activityAt ?? first.sentAt : first.createdAt, sentAt: first.sentAt };
}
