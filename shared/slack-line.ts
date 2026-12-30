import { z } from "zod";
import { defineRpc } from "@getpaseo/plugin";
import { lazySchema } from "./lazy-schema";

/**
 * What Follow-up and the Slack plugin (`paseo-slack`, id `slack`) ask each other (docs/channels.md#slack-moved). The
 * plugin's docs/contract.md is the other half: every call carries `v: 1`, and an answer is data.
 */
export const SLACK_PLUGIN = "slack";
// Schemas are built on first use, their shared parts too (schemas-build-on-first-use).
const V = lazySchema(() => z.literal(1));
const ts = lazySchema(() => z.string().regex(/^\d{1,12}\.\d{6}$/));

/** Up to where one side handled the messages: every one up to `mark`, and these. `threads`: where replies may still come. */
export const handledSchema = lazySchema(() => z.object({ mark: ts.nullable(), seen: z.array(ts).max(2000), threads: z.array(ts).max(50).default([]) }));
export type Handled = { mark: string | null; seen: string[]; threads: string[] };

/**
 * The move. `look` changes nothing. `give` closes the connection, writes the record (server/line-owner), then answers;
 * asked again during the same trial it answers the same. `done` and `back` only say to look at the record now. `take` is
 * the way back: the record already gives the app to Follow-up, and `handled` says where to read on from.
 */
export const slackHandoverRpc = defineRpc({
  name: "follow.slack-handover",
  input: lazySchema(() => z.discriminatedUnion("ask", [
    z.object({ v: V, ask: z.literal("look") }),
    z.object({ v: V, ask: z.literal("give"), to: z.string().max(61), ms: z.number().int().positive().max(600_000) }),
    z.object({ v: V, ask: z.literal("done") }),
    z.object({ v: V, ask: z.literal("back") }),
    z.object({ v: V, ask: z.literal("take"), app: z.string().max(40), handled: handledSchema }),
  ])),
  output: lazySchema(() => z.object({
    has: z.boolean(), app: z.string().nullable(), team: z.object({ id: z.string(), name: z.string() }).nullable(),
    given: z.object({ directory: z.string(), until: z.number(), bot: z.string(), name: z.string().nullable(),
      person: z.object({ user: z.string(), dm: z.string().nullable() }).nullable(), handled: handledSchema,
      chat: z.object({ rpc: z.string(), label: z.string() }) }).nullable(),
  })),
});
export type SlackHandoverInput = { ask: "look" } | { ask: "done" } | { ask: "back" } | { ask: "give"; to: string; ms: number } | { ask: "take"; app: string; handled: Handled };
export type SlackHandoverAnswer = { has: boolean; app: string | null; team: { id: string; name: string } | null;
  given: { directory: string; until: number; bot: string; name: string | null; person: { user: string; dm: string | null } | null; handled: Handled; chat: { rpc: string; label: string } } | null };

const common = () => ({ v: V, id: z.string().max(300), app: z.string().max(40), person: z.object({ id: z.string(), user: z.string(), team: z.string() }), dm: z.string().max(40), ts, at: z.number(),
  /** Whoever runs the app could have written it in their name (shared by a team, run by somebody else), and they didn't say that it counts all the same: words, never their OK. */
  unproven: z.literal(true).optional() });
const sources = lazySchema(() => z.array(z.object({ at: z.string().max(4000), smaller: z.literal(true).optional() })));
/** A message or a press the plugin passes on: answered once it is saved. The same one can come twice. */
export const slackInRpc = defineRpc({
  name: "follow.slack-in",
  input: lazySchema(() => z.discriminatedUnion("kind", [
    z.object({ ...common(), kind: z.literal("message"), thread: ts.nullable(), text: z.string(), late: z.literal(true).optional(), cut: z.number(), undelivered: z.array(z.string()),
      forwards: z.array(z.object({ by: z.string().nullable(), where: z.string().nullable(), at: z.number().nullable(), text: z.string(), cut: z.number().optional() })),
      pictures: z.array(z.object({ name: z.string(), words: z.string(), bytes: z.number(), type: z.string(), sources, forward: z.number().int().optional() })),
      clip: z.object({ name: z.string(), bytes: z.number(), type: z.string(), sources, theirs: z.literal(true).optional() }).nullable() }),
    z.object({ ...common(), kind: z.literal("press"), value: z.string(), action: z.string() }),
  ])),
  output: lazySchema(() => z.object({ saved: z.literal(true) })),
});
export type SlackDelivery = z.output<typeof slackInRpc.input>;

// What Follow-up reads of the plugin's answers.
const refused = lazySchema(() => z.object({ code: z.string(), words: z.string(), retry: z.boolean() }).optional());
export const slackSentSchema = lazySchema(() => z.object({ sent: z.boolean(), ts: z.string().nullable(), dm: z.string().nullable(), refused }));
export const slackEditedSchema = lazySchema(() => z.object({ edited: z.boolean(), refused }));
export const slackFileSchema = lazySchema(() => z.object({ state: z.enum(["ready", "loading", "refused"]), path: z.string().nullable(), refused }));
export const slackPluginStatusSchema = lazySchema(() => z.object({ connected: z.boolean(), state: z.string(), app: z.string().nullable(),
  person: z.object({ user: z.string(), team: z.string() }).nullable(), chat: z.string().nullable(),
  /** False: what comes from there is `unproven`. An older plugin leaves it out, and has no such app. */ counts: z.boolean().optional() }));
export type SlackPluginStatus = { connected: boolean; state: string; app: string | null; person: { user: string; team: string } | null; chat: string | null; counts?: boolean };
