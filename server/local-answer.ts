import { get } from "node:http";
import { addressBack } from "../shared/terminal-screen";

/** From the paste to the answer's status, also for one that comes bit by bit. An address nobody listens on fails at once. */
export const ANSWER_WITHIN_MS = 10_000;
/**
 * A sign-in that ends on localhost (`a-sign-in-comes-back-to-its-command`): the developer's browser is on another
 * computer, so the last page fails there. They paste its address into the card's terminal, and it is asked for here,
 * where the command listens. One GET, and only to the loopback port in the address the command itself printed. A
 * redirect isn't followed, only the answer's status is read, never its text, and the address is neither kept nor logged:
 * it holds the code. Resolves whether the command took it (2xx or 3xx): one that refuses an old or cut-off address may
 * still wait for the right one.
 */
export function answerLocally(pasted: string, printed: string | null, within = ANSWER_WITHIN_MS): Promise<boolean> {
  const url = addressBack(pasted, printed); if (!url) return Promise.resolve(false);
  return new Promise(end => {
    const done = (took: boolean) => { clearTimeout(late); end(took); };
    // agent: false, so no connection stays open. node:http uses no proxy and follows nothing.
    const asked = get(url, { agent: false }, answer => { const { statusCode: s = 0 } = answer; answer.destroy(); done(s >= 200 && s < 400); });
    asked.on("error", () => done(false));
    const late = setTimeout(() => { done(false); asked.destroy(); }, within);
  });
}
