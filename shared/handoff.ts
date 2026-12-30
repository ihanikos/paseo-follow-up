// The Assistant's handoff (invariant assistant-hands-big-work-to-a-workspace, docs/ai-roles.md#big-work-goes-to-a-workspace):
// work that needs subagents, code changes or a PR, or a long run, goes to a new followed workspace with its own main
// agent, never to subagents of the Assistant. What it says and how the workspace's Done and asks come back to where the
// developer asked. Pure: the worker, the Assistant and the tests agree.
import { clipText } from "./clip-text";
import { answerThere, noticeHead, type RelayOrigin } from "./relay";
import { workspaceSegment } from "./workspace-segment";

/** Where the developer asked for the work: a channel (and Slack's thread), or null for the Assistant's chat in Paseo. */
export type HandoffOrigin = RelayOrigin | null;

/** The web app's address. Paseo's desktop and phone apps open the same route. */
export const PASEO_APP_URL = "https://app.paseo.sh";

/**
 * A workspace's link in the Paseo app (Paseo's `buildHostWorkspaceRoute`): `/h/<server id>/workspace/<id>`, the id
 * as it is when URL-safe, else `b64_` and its base64url. Null without a server id.
 */
export function workspaceLink(serverId: string | null | undefined, workspaceId: string): string | null {
  const server = serverId?.trim();
  const id = workspaceId.trim();
  if (!server || !id) return null;
  return `${PASEO_APP_URL}/h/${encodeURIComponent(server)}/workspace/${encodeURIComponent(workspaceSegment(id))}`;
}

/** An agent's link, the same way (Paseo's `/h/<server id>/agent/<id>`): the Assistant's own asks are in its chat, not in a workspace of theirs. */
export function agentLink(serverId: string | null | undefined, agentId: string | null | undefined): string | null {
  const server = serverId?.trim();
  return server && agentId ? `${PASEO_APP_URL}/h/${encodeURIComponent(server)}/agent/${encodeURIComponent(agentId)}` : null;
}

/** start_workspace's note after a handoff starts: say where the work went, there, in one line. */
export function handoffNote(title: string, origin: HandoffOrigin): string {
  return `Starting "${title}" as its own workspace. In a moment Follow-up sends you its name and link; then tell the developer ${answerThere(origin)}, in one line, where the work went. Don't start subagents for it yourself. When it finishes or asks the developer something, Follow-up tells you.`;
}

/** The gate's refusal for a handoff the developer didn't ask for. */
export const HANDOFF_REFUSAL = "Nothing the developer asked for covers this work. Hand work over to a workspace only when they asked for it; otherwise answer them, or ask once in plain words whether to start it.";

/** What happened in a handed-over workspace that the Assistant tells the developer about. */
export type HandoffEvent =
  | { kind: "started" }
  | { kind: "done"; summary: string | null }
  | { kind: "asks"; question: string };

/**
 * The message Follow-up sends the Assistant about a workspace it handed work to: what happened, the name and link, and
 * where to tell the developer. An ask stays the workspace's own card in Needs you: the Assistant points at it, never
 * answers it or copies it.
 */
export function handoffReport(r: { name: string; link: string | null; origin: HandoffOrigin; event: HandoffEvent }): string {
  const where = r.link ? `${r.name} (${r.link})` : r.name;
  const tell = `Tell the developer ${answerThere(r.origin)} in one line, with the link.`;
  const head = noticeHead("handoff", r.origin);
  switch (r.event.kind) {
    case "started": return `${head} ${where} started. ${tell}`;
    case "done": return `${head} ${where} is done${r.event.summary ? `: ${clipText(r.event.summary.replace(/\s+/g, " ").trim(), 400)}` : "."} ${tell}`;
    case "asks": return `${head} ${where} asks the developer: ${clipText(r.event.question.replace(/\s+/g, " ").trim(), 300)} It's in their Needs you; ${tell.charAt(0).toLowerCase()}${tell.slice(1)} Don't answer it yourself.`;
  }
}
