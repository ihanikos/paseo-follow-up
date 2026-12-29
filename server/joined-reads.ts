/** The reads the app may send together in one call (client/joined-reads.ts): each a plain read with its own contract. */
export const JOINED_READS = ["follow.agent-titles", "follow.usage", "follow.onboarding", "follow.release-notes", "follow.pr-inbox-badge", "follow.get", "follow.cards", "follow.reviewer-settings"] as const;

/** `follow.reads`: each through `read`, all at once. One that failed, or isn't on the list, has no `output`. */
export const answerReads = async (reads: readonly { name: string; input?: unknown }[], read: (name: string, input: unknown) => Promise<unknown>): Promise<{ answers: { output?: unknown }[] }> =>
  ({ answers: await Promise.all(reads.map(async ({ name, input }) => (JOINED_READS as readonly string[]).includes(name) ? read(name, input).then(output => ({ output }), () => ({})) : {})) });
