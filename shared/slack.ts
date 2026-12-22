/**
 * The Slack channel's pure rules (docs/channels.md#slack): the app manifest Settings shows, the "open this DM" link,
 * the shapes of the ids and tokens, and the one-user rule. Both the worker and the Settings screen import this, so
 * it holds no code that talks to Slack and no schema built at import (invariant 894).
 */

import { SLACK_LIMITS, createAppUrl, ownedName } from "./slack-setup/index.mjs";

/** A Slack workspace (team) id: T or E, then capitals and digits. */
export const TEAM_ID = /^[TE][A-Z0-9]{6,20}$/;
/** A Slack member id (Profile, then the menu, then Copy member ID): U or W, then capitals and digits. */
export const MEMBER_ID = /^[UW][A-Z0-9]{6,20}$/;
/** A Slack app id: A, then capitals and digits. */
export const APP_ID = /^A[A-Z0-9]{6,20}$/;
/** An app-level token (Socket Mode): `xapp-`, a digit, then letters, digits and dashes. */
export const APP_TOKEN_SHAPE = /^xapp-\d-[A-Za-z0-9-]{20,240}$/;
/** A bot token: `xoxb-`, then letters, digits and dashes. */
export const BOT_TOKEN_SHAPE = /^xoxb-[A-Za-z0-9-]{20,240}$/;

/** The names the secret-request flow asks for (request_secrets), so every setup says the same two names. */
export const SLACK_APP_TOKEN = "SLACK_APP_TOKEN";
export const SLACK_BOT_TOKEN = "SLACK_BOT_TOKEN";

/**
 * The bot's scopes, kept to the minimum: `chat:write` to answer and to update a decision's message, `im:history` to
 * receive the DMs the developer sends the app. No channel, user, file or search scope: the app reads nothing but the
 * DMs sent to it.
 */
/** chat:write (answers), im:history (the DMs sent to it), files:read (only to fetch the developer's voice clips). */
export const BOT_SCOPES = ["chat:write", "im:history", "files:read"] as const;
/** The one event the app subscribes to: a message in a DM with it. */
export const BOT_EVENTS = ["message.im"] as const;
/** The app-level token's one scope: open the Socket Mode connection. */
export const APP_TOKEN_SCOPE = "connections:write";

/**
 * The app's names. Each teammate makes their own app (Slack may hand a Socket Mode message to any of one app's open
 * connections), so both names carry the owner's: two Follow-ups in one workspace are told apart.
 */
export function slackAppNames(owner?: string | null): { app: string; bot: string } {
  return { app: ownedName("Follow-up", owner, SLACK_LIMITS.appName), bot: ownedName("Follow-up", owner, SLACK_LIMITS.botDisplayName) };
}

/**
 * The manifest Slack creates the app from. Nothing in it names a workspace or a host, and a person only by the name
 * they gave. Socket Mode on (no public URL), interactivity on (decision buttons come back over the
 * same socket), the Messages tab on so the developer can DM the app.
 */
function manifestOf(owner?: string | null) {
  const { app, bot } = slackAppNames(owner);
  return {
    display_information: { name: app, description: "Your Paseo Assistant, one DM away." },
    features: {
      app_home: { home_tab_enabled: false, messages_tab_enabled: true, messages_tab_read_only_enabled: false },
      bot_user: { display_name: bot, always_online: true },
    },
    oauth_config: { scopes: { bot: [...BOT_SCOPES] } },
    settings: {
      event_subscriptions: { bot_events: [...BOT_EVENTS] },
      interactivity: { is_enabled: true },
      org_deploy_enabled: false,
      socket_mode_enabled: true,
      token_rotation_enabled: false,
    },
  };
}
/** The manifest as text, for "Create New App" -> "From a manifest". */
export const slackManifest = (owner?: string | null): string => JSON.stringify(manifestOf(owner), null, 2);

/** Slack's create page with the manifest filled in: Settings and agents both get it from the status. */
export const slackCreateLink = (owner?: string | null): string => createAppUrl(manifestOf(owner));

/** The same DM as a web link, which opens in the browser or the Slack app, on a computer and a phone. */
export function slackDmUrl(team: string | null | undefined, app: string | null | undefined): string | null {
  return slackDmLink(team, app) ? `https://slack.com/app_redirect?app=${app}&team=${team}` : null;
}

/**
 * The link that opens the DM with the app (`slack://app?team=<team>&id=<app>&tab=messages`). Android has no built-in
 * pin for a Slack conversation; a home-screen shortcut app takes this link. Null until both ids are known.
 */
export function slackDmLink(team: string | null | undefined, app: string | null | undefined): string | null {
  if (!team || !app || !TEAM_ID.test(team) || !APP_ID.test(app)) return null;
  return `slack://app?team=${team}&id=${app}&tab=messages`;
}

/** Who sent an envelope, as far as the one-user rule cares. */
export type SlackSender = { user: string | null | undefined; team: string | null | undefined; im: boolean; bot?: boolean };

/**
 * The one-user rule (invariant `slack-answers-one-user`): Follow-up answers exactly one configured member in one
 * workspace, in a DM with the app. Everything else (another member, another workspace, a channel, a bot, the app's own
 * echo, or anything before a member is set) is "other": no reply and no processing, only a count.
 */
export function slackSenderIs(sender: SlackSender, line: { user: string | null; team: string | null }): "developer" | "other" {
  if (!line.user || !line.team || sender.bot || !sender.im) return "other";
  return sender.user === line.user && sender.team === line.team ? "developer" : "other";
}

/** The backoff reasons Settings says in plain words; any other code shows Slack's own words (`lastError`). */
export type SlackBackoffReason = "ratelimited" | "unavailable" | "network" | "closed" | "noHello";

/**
 * Which plain sentence a backoff `reason` (server/slack-socket.ts) gets, or null for a code Follow-up doesn't know,
 * which then shows as Slack answered it.
 */
export function slackBackoffReason(reason: string | null | undefined): SlackBackoffReason | null {
  switch (reason) {
    case "ratelimited": return "ratelimited";
    case "internal_error": case "fatal_error": case "service_unavailable": case "request_timeout": case "server_error": return "unavailable";
    case "network": return "network";
    case "closed": return "closed";
    case "no_hello": return "noHello";
    default: return null;
  }
}
