import { sendToAgent as send, type SendHandle } from "../shared/send-behavior";

/**
 * How the worker sends a message straight to an agent (only-their-message-counts). It always names the message's id: the
 * app's own boxes send without one and get the id of a typed message (shared/send-behavior.ts), so a worker's message
 * without one would count as the developer's. It isn't sent then. Nothing in `server/` calls the shared one itself
 * (tests/what-they-type-in-follow-up-counts.test.ts).
 */
export async function sendToAgent(handle: SendHandle, text: string, options: { messageId: string } & Record<string, unknown>): Promise<void> {
  if (!options?.messageId) throw new Error("A message Follow-up's worker sends has to name its id, so it wasn't sent.");
  await send(handle, text, options);
}
