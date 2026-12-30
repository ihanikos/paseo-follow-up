import type { Button, DecisionRoute, SentWords } from "./telegram-decisions";
import { slackText } from "./slack-text";

/** Where a decision goes in Slack, and which ones its messages are about. */
export type SlackAsk = DecisionRoute<string> & { asks?: readonly { workspaceId: string; questionId: string }[] };
/** One message goes for each: its key ends with the decision when there are several (`put`). */
const askedIn = (route: SlackAsk, key: string) => route.asks?.length === 1 ? route.asks[0]! : route.asks?.find(x => key.endsWith(`:${x.workspaceId}:${x.questionId}`));

/**
 * A decision in Slack, with its buttons. On an app that somebody else runs its answers may not count (docs/channels.md#slack-moved):
 * then it has no button, which would do nothing, but a link to where it can be answered.
 */
export function slackAsks(o: { answersCount: () => Promise<boolean>; link: (workspaceId: string) => Promise<string | null>; reply: (text: string, key: string, agentId: string, root: string | null, buttons: Button[], plain?: boolean) => Promise<{ sent: boolean; ts: string | null; duplicate?: boolean; read?: SentWords }>; edit: (dm: string, ts: string, text: string, buttons: Button[]) => Promise<void> }) {
  return {
    send: async (route: SlackAsk, text: string, key: string, agentId: string, buttons: Button[][], _pictures: unknown, plain?: boolean): Promise<{ id: string; before: boolean; read?: SentWords } | null> => {
      const asked = askedIn(route, key), there = !asked || await o.answersCount();
      const r = await o.reply(there ? text : slackText.answerInPaseo(text, await o.link(asked.workspaceId)), key, agentId, route.replyTo ?? null, there ? buttons.flat() : [], plain);
      return r.sent && r.ts !== null ? { id: r.ts, before: !!r.duplicate, read: r.read } : null;
    },
    edit: async (dm: string, ts: string, text: string, buttons: Button[][] = []): Promise<void> => o.edit(dm, ts, text, buttons.length && await o.answersCount() ? buttons.flat() : []),
  };
}
