import type { SlackStatus } from "./channel";

/**
 * Whether setup's first step is behind the developer: a token Slack accepted proves the app exists. So someone who made
 * the app before (or by hand) pastes a token and the step ticks itself, with nothing to press first.
 */
export const slackAppMade = (tokens: Pick<SlackStatus["tokens"], "app" | "bot">): boolean => tokens.app !== "empty" || tokens.bot !== "empty";
