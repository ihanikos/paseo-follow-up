import type { ArchiveReviewSetting } from "./archive-review";
import { z } from "zod";
import { ROLE_INFO, guardedProvider as isGuarded, needsGuard, providerName, providerSettling as unsettled, type AgentRole } from "./agent-settings";
import { GITHUB_ADDS, GITHUB_CLI_URL, GITHUB_LOGIN_COMMAND } from "./github-setup";
import { lazySchema } from "./lazy-schema";
import { english } from "./i18n";

/**
 * Getting started (1.4.0-beta.10). A first-run setup that takes a fresh install from "what is this?" to a configured
 * Follow-up in about two minutes. Pure, so install detection, the offer, the checks' copy and resume are testable.
 *
 * Every choice the flow offers writes through the RPC or settings document the Settings screen already uses
 * (see `CHOICE_WRITES`); the flow keeps only its own progress in `plugin-data/follow-up/onboarding.json`.
 */

/**
 * Setup's pages, each with one job (`setup-pages-one-job-each`, invariant 435): the welcome page (what Follow-up is and
 * what it adds), Connect (what it needs: GitHub, GitLab, the agent providers), Choose (what it may do on its own, each
 * with its cost), In your sidebar (Follow-up's sidebar rows) and Send to Paseo (the Chrome companion, set up right
 * there; `setup-does-it-in-place`, invariant 451), Works well with (the recommended plugins, only while one isn't
 * installed; `works-well-with-is-optional`, shared/works-well.ts), then the done page. Everything else stays in Settings.
 */
export const ONBOARDING_STEPS = ["intro", "connect", "choose", "sidebar", "send", "works"] as const;
/** Send to Paseo's page: what moving on without it means (invariant 451). */
export const SEND_SKIP_LINE = "Not now? Move on without it: nothing is installed.";
export type OnboardingStep = typeof ONBOARDING_STEPS[number];
/**
 * The steps older setups saved: 2.6's seven and 2.7-2.8's one step ("setup") read as Connect, the first page after the
 * welcome, so a setup left mid-way resumes there.
 */
export const LEGACY_STEPS = ["setup", "checks", "defaults", "shipping", "reviewers", "updates", "helpers", "tour"] as const;
const readStep = (v: unknown) => typeof v === "string" && (LEGACY_STEPS as readonly string[]).includes(v) ? "connect" : v;
/** A step as saved or asked for: an older step name means the one step. */
export const stepSchema = lazySchema(() => z.preprocess(readStep, z.enum(ONBOARDING_STEPS)));
export const isStep = (v: unknown): v is OnboardingStep => typeof v === "string" && (ONBOARDING_STEPS as readonly string[]).includes(v);

/**
 * - `fresh`: no Follow-up data on this host when the worker first started with onboarding.
 * - `existing`: Follow-up ran here before (state, inbox, reviewers or agent settings on disk). Never forced on them.
 */
export const INSTALL_KINDS = ["fresh", "existing"] as const;
export type InstallKind = typeof INSTALL_KINDS[number];
/**
 * - `new`: fresh install, not opened yet. Home shows the flow.
 * - `active`: in progress (also after "Set up Follow-up again"). Home shows the flow at `step`.
 * - `done` / `skipped`: finished or dismissed. Home is Home.
 * - `idle`: an existing install that hasn't asked for it. Home may show the quiet offer.
 */
export const ONBOARDING_STATUSES = ["new", "active", "done", "skipped", "idle"] as const;
export type OnboardingStatus = typeof ONBOARDING_STATUSES[number];

export const onboardingFileSchema = lazySchema(() => z.object({
  version: z.literal(1),
  install: z.enum(INSTALL_KINDS),
  status: z.enum(ONBOARDING_STATUSES),
  step: stepSchema.nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string().nullable().default(null),
  /** When the existing-install offer was first shown; it disappears a day later. */
  offeredAt: z.string().nullable().default(null),
  offerDismissed: z.boolean().default(false),
  /** When a fresh install first finished or skipped setup. Auto-send is held until then; a later restart doesn't hold it again. */
  settledAt: z.string().nullable().default(null),
  /**
   * Close (X) put the popup away (setup-never-shows-twice, invariant 244). The host keeps it, so a Close on one device
   * holds on every device: the phone never pops setup the desktop put away. Starting, finishing or skipping clears it.
   */
  closed: z.boolean().default(false),
  /**
   * When "Set up Follow-up again" last reopened a settled setup. Only an explicit restart reopens one
   * (setup-never-shows-twice); a record reopened before this field existed is repaired once (`repairReopened`).
   */
  reopenedAt: z.string().nullable().default(null),
  /**
   * What a restart reopened (done or skipped), while that reopened setup is open. Closing it without finishing puts the
   * host back there, so a Set up again closed half way never keeps popping on another device.
   */
  reopenedFrom: z.enum(["done", "skipped"]).nullable().default(null),
  /** The one-time repair ran (or wasn't needed): never again on this host. */
  repaired: z.boolean().default(false),
  /**
   * The Sources switch's one-time default (a-new-default-is-for-new-installs): "due" from the first start of an install
   * where no earlier version ran, "done" once written or set by anyone. Null: an install that began before this field,
   * or one whose history can't be told. Its switch is left alone.
   */
  sourcesDefault: z.enum(["due", "done"]).nullable().default(null),
}));
export type OnboardingFile = z.infer<typeof onboardingFileSchema>;

/** What the client sees. `show` is the flow in place of Home; `offer` is the existing-install line. */
export const onboardingViewSchema = lazySchema(() => z.object({
  install: z.enum(INSTALL_KINDS),
  status: z.enum(ONBOARDING_STATUSES),
  step: stepSchema,
  show: z.boolean(),
  offer: z.boolean(),
  /** Auto-send waits until setup is finished or skipped (fresh install only). */
  holdsAutoSends: z.boolean().default(false),
  /** Close put the popup away on some device; Home keeps a Finish setup line instead (only while `show`). */
  closed: z.boolean().default(false),
  /** A finished or skipped setup reopened by Set up again: Close puts it back as it was, with no Finish setup line. */
  reopened: z.boolean().default(false),
}));
export type OnboardingView = z.infer<typeof onboardingViewSchema>;

/** Files that only exist once Follow-up has run on this host. Any one of them means an existing install. */
export const EXISTING_INSTALL_FILES = ["state.json", "inbox.json", "reviewers.json", "agents.json", "brief.json"] as const;

/** An existing install is one with any Follow-up data already on disk. */
export function classifyInstall(present: readonly string[]): InstallKind {
  return present.some(name => (EXISTING_INSTALL_FILES as readonly string[]).includes(name)) ? "existing" : "fresh";
}

/** `known`: whether the look at the folder can say that no earlier version ran here. */
export function initialOnboarding(install: InstallKind, now: Date, known = true): OnboardingFile {
  return { version: 1, install, status: install === "fresh" ? "new" : "idle", step: null, createdAt: now.toISOString(), updatedAt: null, offeredAt: null, offerDismissed: false, settledAt: null, closed: false, reopenedAt: null, reopenedFrom: null, repaired: true, sourcesDefault: install === "fresh" && known ? "due" : null };
}

/**
 * Auto-send waits on a fresh install until setup is finished or skipped, so nothing goes to an agent before the
 * developer has seen the switch. Existing installs, and a fresh one that already settled, keep sending as before.
 */
export function holdsAutoSends(file: OnboardingFile | null): boolean {
  return !!file && file.install === "fresh" && !file.settledAt && (file.status === "new" || file.status === "active");
}

export const OFFER_MS = 24 * 3600_000;

/** The existing-install offer: once, for a day from when it first showed, until dismissed or taken. */
export function offerVisible(file: OnboardingFile, now: number): boolean {
  if (file.install !== "existing" || file.status !== "idle" || file.offerDismissed) return false;
  return !file.offeredAt || now - Date.parse(file.offeredAt) < OFFER_MS;
}

/**
 * "Set up Follow-up again" in Settings -> General: what it
 * says and does for where setup stands. `resume` opens the flow where it was left instead of from the top.
 */
export type SetupEntry = { label: string; hint: string; line: string; action: string; resume: boolean };
export function setupEntry(view: Pick<OnboardingView, "status" | "step"> | null | undefined): SetupEntry {
  const label = "Set up Follow-up again";
  switch (view?.status) {
    case "new": case "active": return { label: "Continue setup", hint: english("settings.hints.setupInProgress"), line: "In progress", action: "Continue", resume: true };
    case "done": return { label, hint: english("settings.hints.setupDone"), line: "Finished. Run it again any time", action: "Open setup", resume: false };
    case "skipped": return { label, hint: english("settings.hints.setupSkipped"), line: "Skipped. About two minutes", action: "Open setup", resume: false };
    default: return { label, hint: english("settings.hints.setupNew"), line: "About two minutes", action: "Open setup", resume: false };
  }
}

export function onboardingView(file: OnboardingFile, now: number): OnboardingView {
  return { install: file.install, status: file.status, step: file.step ?? "intro", show: file.status === "new" || file.status === "active", offer: offerVisible(file, now), holdsAutoSends: holdsAutoSends(file), closed: file.closed && (file.status === "new" || file.status === "active"), reopened: file.status === "active" && !!file.reopenedFrom };
}

export const ONBOARDING_ACTIONS = ["start", "step", "finish", "skip", "restart", "dismiss-offer", "close"] as const;
export type OnboardingAction = typeof ONBOARDING_ACTIONS[number];

/** The flow's state machine. Pure: the server stores what this returns. */
export function applyOnboarding(file: OnboardingFile, action: OnboardingAction, step: OnboardingStep | null, now: Date): OnboardingFile {
  const at = now.toISOString();
  const next = { ...file, updatedAt: at };
  switch (action) {
    // Start is also Home's Finish setup: the popup opens again on the step it was left on. It never reopens a settled
    // setup: only restart (the developer's Set up again) does (setup-never-shows-twice).
    case "start": if (settled(file)) return file; return { ...next, status: "active", step: file.status === "active" ? file.step ?? "intro" : "intro", closed: false };
    case "step": return { ...next, status: file.status === "new" || file.status === "idle" ? "active" : file.status, step: step ?? file.step };
    case "finish": return { ...next, status: "done", settledAt: file.settledAt ?? at, closed: false, reopenedFrom: null };
    case "skip": return { ...next, status: "skipped", offerDismissed: true, settledAt: file.settledAt ?? at, closed: false, reopenedFrom: null };
    // "Set up Follow-up again" from Settings or CmdK: always from the start, any install kind.
    case "restart": return { ...next, status: "active", step: "intro", offerDismissed: true, closed: false, reopenedAt: settled(file) ? at : file.reopenedAt, reopenedFrom: settled(file) ? file.status as "done" | "skipped" : file.reopenedFrom };
    case "dismiss-offer": return { ...next, offerDismissed: true };
    // Close (X): put the popup away on every device. Setup stays on its step; Finish setup (start) opens it there. A
    // settled setup that Set up again reopened goes back as it was: closing it half way never leaves it under way.
    case "close":
      if (file.status === "active" && file.reopenedFrom) return { ...next, status: file.reopenedFrom, step: null, closed: false, reopenedFrom: null };
      return file.status === "new" || file.status === "active" ? { ...next, closed: true } : file;
  }
}

const settled = (file: OnboardingFile) => file.status === "done" || file.status === "skipped";

/**
 * The one-time repair (setup-never-shows-twice, invariant 244). Before 2.7 a settled setup could be put back to its
 * welcome page with nothing to say who asked, and the popup then opened on every device on every load. A record that
 * settled once, sits on the welcome page again (never moved past it) and has no recorded restart goes back to done.
 * Runs once per host; a restart from now on is recorded and never repaired.
 */
export function repairReopened(file: OnboardingFile): OnboardingFile | null {
  if (file.repaired) return null;
  const reopened = !!file.settledAt && (file.status === "active" || file.status === "new") && (file.step ?? "intro") === "intro" && !file.reopenedAt;
  return reopened ? { ...file, status: "done", step: null, closed: false, repaired: true } : { ...file, repaired: true };
}

// ---------- readiness checks ----------

export const CHECK_STATES = ["ok", "warn", "fail", "pending", "off"] as const;
export type CheckState = typeof CHECK_STATES[number];
export const checkSchema = lazySchema(() => z.object({
  id: z.string(),
  label: z.string(),
  state: z.enum(CHECK_STATES),
  detail: z.string(),
  /** How to fix it: a sentence, an optional command to copy, an optional Settings category to open. */
  fix: z.object({ text: z.string(), command: z.string().nullable(), settings: z.string().nullable(), url: z.string().nullable().optional() }).nullable(),
}));
export type Check = z.infer<typeof checkSchema>;
export const checksSchema = lazySchema(() => z.object({ checks: z.array(checkSchema), checkedAt: z.string() }));
export type Checks = z.infer<typeof checksSchema>;
const fix = (text: string, command: string | null = null, settings: string | null = null, url: string | null = null) => ({ text, command, settings, ...(url ? { url } : {}) });

/** `gh api user` on the daemon host: its login, or how it failed. */
export type GhResult = { login: string } | { error: "missing" | "signed-out" | "no-token" | "network"; message: string };
export function classifyGhError(error: unknown): GhResult {
  const e = error as { code?: unknown; noToken?: unknown; stderr?: unknown; message?: unknown };
  const message = String(e?.stderr || e?.message || error || "").trim().slice(0, 200);
  if (e?.code === "ENOENT") return { error: "missing", message };
  // gh has a login but gave no token (GithubAuthError.noToken): not signed out, whatever the words.
  if (e?.noToken === true) return { error: "no-token", message };
  if (/auth login|not logged|logged in to no|HTTP 401|Bad credentials|authentication|GH_TOKEN/i.test(message)) return { error: "signed-out", message };
  return { error: "network", message };
}
/** `keyring`: whether Paseo can reach the keyring gh keeps a login in (hasKeyring, server/github-api.ts). */
export function ghCheck(r: GhResult, keyring = true): Check {
  const label = "GitHub";
  if ("login" in r) return { id: "gh", label, state: "ok", detail: r.login ? `Signed in as ${r.login}` : "Signed in", fix: null };
  // Never a failure (works-without-github): without it, everything but GitHub's own parts works. Said as what it's for.
  const optional = `Needed for pull requests on GitHub: ${GITHUB_ADDS}. Everything else works without it.`;
  if (r.error === "missing") return { id: "gh", label, state: "off", detail: `The GitHub CLI isn't installed. ${optional}`, fix: fix("To turn it on, install the GitHub CLI on the computer running Paseo, then sign in there. Follow-up picks it up on its own.", GITHUB_LOGIN_COMMAND, null, GITHUB_CLI_URL) };
  if (r.error === "signed-out") return { id: "gh", label, state: "off", detail: `The GitHub CLI isn't signed in. ${optional}`, fix: fix("To turn it on, sign in from Settings, or run this on the computer running Paseo. Follow-up picks it up on its own.", GITHUB_LOGIN_COMMAND, "brief") };
  if (r.error === "no-token") return { id: "gh", label, state: "warn", detail: "The GitHub CLI didn't hand over its login, so pull requests aren't read.", fix: keyring
    ? fix("Unlock the keyring on the computer running Paseo, then check again. Or sign in again there, in a terminal:", GITHUB_LOGIN_COMMAND)
    : fix("Paseo runs without access to its computer's keyring. Start it with DBUS_SESSION_BUS_ADDRESS set, or run this on that computer, which keeps the login in a plain file:", `${GITHUB_LOGIN_COMMAND} --insecure-storage`) };
  return { id: "gh", label, state: "warn", detail: `Couldn't reach GitHub${r.message ? `: ${r.message}` : "."}`, fix: fix("Check that computer's network, then check again.") };
}

/** `glab auth status` on the daemon host: signed in to some GitLab, or why it is off (optional; never a failure). */
export type GlabResult = { signedIn: true } | { error: "missing" | "signed-out" };
export const GLAB_CLI_URL = "https://gitlab.com/gitlab-org/cli";
export const GLAB_LOGIN_COMMAND = "glab auth login";
/** GitLab's row (invariant 435): it says only what glab adds. A GitHub-only developer reads one quiet off row. */
export function glabCheck(r: GlabResult): Check {
  const label = "GitLab";
  if ("signedIn" in r) return { id: "glab", label, state: "ok", detail: "Signed in. Follow-up follows your merge requests on GitLab.", fix: null };
  const only = "Only for merge requests on GitLab; skip it if you don't use GitLab.";
  if (r.error === "missing") return { id: "glab", label, state: "off", detail: `The GitLab CLI (glab) isn't installed. ${only}`, fix: fix("To turn it on, install glab on the computer running Paseo, then sign in there. Follow-up picks it up on its own.", GLAB_LOGIN_COMMAND, null, GLAB_CLI_URL) };
  return { id: "glab", label, state: "off", detail: `The GitLab CLI (glab) isn't signed in. ${only}`, fix: fix("To turn it on, sign in on the computer running Paseo. Follow-up picks it up on its own.", GLAB_LOGIN_COMMAND) };
}

export type ProviderInfo = { id: string; label: string; available: boolean; reason: string | null; base?: string };
/** Which providers the helper roles use right now, e.g. { claude: ["Overseer", "Summaries"] }. */
export type ProviderUse = Record<string, string[]>;
const PROVIDER_FIX: Record<string, { text: string; command: string | null }> = {
  claude: { text: "Install Claude Code on the computer running Paseo and sign in.", command: "claude" },
  codex: { text: "Install Codex on the computer running Paseo and sign in.", command: "codex login" },
};
const joinNames = (names: string[]) => names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0] ?? "";
/** Text that starts a sentence starts capitalised ("the Overseer, ..." after a stop reads "The Overseer, ..."). */
export const sentenceStart = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * The order rows and switch offers prefer among providers that are there. No provider gets a row for being on this
 * list: a provider no helper uses and that isn't ready isn't shown (an-agent-on-any-provider-gets-follow-up), so a
 * developer with only Pi sees Pi, never Claude and Codex as missing.
 */
const PREFERRED = ["claude", "codex"];
const nameOf = (catalog: { providers: ProviderInfo[] }, id: string) => providerName(id, catalog.providers.find(p => p.id === id)?.label);

/**
 * One row per provider a helper uses (any provider id), plus a quiet row for each other provider that's ready. A
 * provider no helper uses and that isn't there gets no row. A missing provider's fix offers to switch its helpers to
 * one that's ready, preferring Claude, then Codex, then the catalog's order.
 */
export function providerChecks(catalog: { providers: ProviderInfo[]; error: string | null } | null, use: ProviderUse): Check[] {
  if (!catalog || (catalog.error && !catalog.providers.length)) return [{ id: "providers", label: "Agent providers", state: "warn", detail: catalog?.error ?? "Couldn't read Paseo's providers.", fix: fix("Check again in a moment.") }];
  const ready = catalog.providers.filter(p => p.available).map(p => p.id).sort((x, y) => rank(x) - rank(y));
  // A custom provider is guarded as the provider it extends (provider-kind-from-extends).
  const guardedProvider = (id: string) => isGuarded(catalog.providers.find(p => p.id === id)?.base ?? id);
  // A provider Paseo is still checking keeps its row: it may be the one the developer has.
  const checking = catalog.providers.filter(p => !p.available && (p.reason === "Still loading" || unsettled(p))).map(p => p.id);
  const ids = [...new Set([...ready, ...checking, ...Object.keys(use).filter(id => use[id]?.length).sort((x, y) => rank(x) - rank(y))])];
  const rows: Check[] = [];
  const pendingAny = catalog.providers.some(unsettled);
  for (const id of ids) {
    const p = catalog.providers.find(x => x.id === id);
    const label = nameOf(catalog, id);
    const users = use[id] ?? [];
    const usedBy = users.length ? `Follow-up's own small jobs run on it: ${joinNames(users)}.` : "Follow-up's own jobs don't use it right now.";
    if (p?.available) { rows.push({ id: `provider-${id}`, label, state: "ok", detail: `Ready. ${usedBy}`, fix: null }); continue; }
    if (p?.reason === "Still loading") { rows.push({ id: `provider-${id}`, label, state: "pending", detail: "Paseo is still checking this provider.", fix: fix("Check again in a few seconds.") }); continue; }
    // Installed but not answering yet (a slow start, a timeout): not missing. Never "no provider", never optional.
    if (p && unsettled(p)) { rows.push({ id: `provider-${id}`, label, state: "pending", detail: `Paseo couldn't reach it yet${p.reason ? ` (${p.reason})` : ""}.`, fix: fix("Check again in a moment. If it stays, check it in Paseo's settings.") }); continue; }
    // Paseo's own reason when it gives one ("Not installed", "Turned off in Paseo"), said as the sentence it is.
    const why = p?.reason ? sentenceStart(p.reason) : p ? "Not available" : "Paseo doesn't have it";
    // No provider at all: the one "Agents" row says what to set up, so no provider gets a row of its own (never a second alarm).
    if (!ready.length && !pendingAny) continue;
    if (!users.length) { rows.push({ id: `provider-${id}`, label, state: "off", detail: `${why}. Optional: none of Follow-up's own jobs use it.`, fix: null }); continue; }
    const setup = PROVIDER_FIX[id] ?? { text: `Set up ${label} on the computer running Paseo, then check again.`, command: null };
    // A job that runs only where it can have no tools (AI priority) never moves to a provider that can't promise that.
    const guarded = users.filter(u => GUARDED_TITLES.includes(u));
    const movable = users.filter(u => !GUARDED_TITLES.includes(u));
    const other = ready.find(x => x !== id && (guarded.length && !movable.length ? guardedProvider(x) : true));
    // Another provider runs everything else and only a read-only job (AI priority) is left on this one: the helpers
    // step already says why it can't run here and what to install, so no row names a provider the developer lacks.
    if (!movable.length && ready.length && !ready.some(guardedProvider)) continue;
    const switchable = guarded.length && other && !guardedProvider(other) ? movable : users;
    rows.push({ id: `provider-${id}`, label, state: "fail", detail: `${why}. ${sentenceStart(joinNames(users))} won't run until it is.`,
      fix: other && switchable.length ? fix(`${setup.text} Or switch ${switchable.length === users.length ? "those jobs" : joinNames(switchable)} to ${nameOf(catalog, other)} in Settings → Agents.`, setup.command, "agents") : fix(setup.text, setup.command) });
  }
  // A provider Paseo is still loading isn't missing: the rows say "still checking" and the step checks again.
  if (rows.some(r => r.state === "pending")) return rows;
  // None at all: Paseo itself has nothing to run agents on yet. Said as the next step, not as a failure of Follow-up.
  if (!ready.length) rows.unshift({ id: "providers", label: "Agents", state: "warn", detail: "Paseo has no agent provider set up yet, so there are no agents to follow and Follow-up's own jobs can't run.", fix: fix("Set one up in Paseo's settings (Claude Code, Codex or any other provider Paseo runs), then check again.") });
  return rows;
}
const GUARDED_TITLES = /* @__PURE__ */ (() => (Object.keys(ROLE_INFO) as AgentRole[]).filter(needsGuard).map(r => ROLE_INFO[r].title))();
const rank = (id: string) => { const i = PREFERRED.indexOf(id); return i < 0 ? PREFERRED.length : i; };

export type ToolsInput = {
  /** Paseo's config.json (or null when unreadable). */
  config: { daemon?: { mcp?: { enabled?: boolean; injectIntoAgents?: boolean } }; agents?: { providers?: Record<string, { paseoTools?: { enabled?: boolean; disabledTools?: string[] } }> } } | null;
  /** Agents that got Follow-up's tools through Paseo's own MCP since install. */
  nativeAgents: number;
  hookError: string | null;
  /** Follow-up's hook events Codex won't run until the developer reviews them in Codex's /hooks (server/codex-hooks.ts). */
  codexHooksOff?: readonly string[];
  /** The command that turns the check of agents' shell commands on again, while it is turned off here (server/agent-hooks.ts guardOff). */
  guardOff?: string | null;
};
/** Whether Follow-up's tools reach agents: through Paseo's MCP, or a small bridge per agent; and its hooks. */
/**
 * The rows setup's Connect page shows (invariant 435): everything but the agent tools row unless the tools actually
 * fail. Tools served through the fallback process work, so on that page they're no note; Settings and the docs still
 * say it.
 */
export const setupChecks = (checks: readonly Check[]): Check[] => checks.filter(c => c.id !== "tools" || c.state === "fail");

export function toolsCheck({ config, nativeAgents, hookError, codexHooksOff = [], guardOff = null }: ToolsInput): Check[] {
  const own = [...(codexHooksOff.length ? [codexHooksRow(codexHooksOff)] : []), ...(guardOff ? [guardOffRow(guardOff)] : [])];
  const label = "Agent tools";
  const mcpOff = config?.daemon?.mcp?.enabled === false || config?.daemon?.mcp?.injectIntoAgents === false;
  const blocked = Object.keys(config?.agents?.providers ?? {}).filter(id => { const p = config?.agents?.providers?.[id]?.paseoTools; return p?.enabled === false || !!p?.disabledTools?.some(n => n.startsWith("follow_")); });
  const seen = nativeAgents ? ` Seen on ${nativeAgents} agent${nativeAgents === 1 ? "" : "s"} so far.` : "";
  let row: Check;
  if (mcpOff || blocked.length) {
    const why = mcpOff ? "Paseo's MCP is off" : `Paseo's tools are off for ${joinNames(blocked.map(b => providerName(b)))}`;
    row = { id: "tools", label, state: "warn", detail: `${why}, so each agent gets Follow-up's tools through a small extra process. It works, and uses a little more memory.`,
      fix: mcpOff ? fix("Optional. To serve them through Paseo instead, set this in Paseo's config.json (in Paseo's home folder) and restart Paseo.", `"daemon": { "mcp": { "enabled": true } }`) : fix("Optional. Turn Paseo tools back on for that provider in Paseo's config.json, under agents.providers.") };
  } else if (!nativeAgents) {
    // Nothing to check or do until the first agent starts: no row (every row on the checks step says something).
    return [...(hookError ? [hooksRow(hookError)] : []), ...own];
  } else row = { id: "tools", label, state: "ok", detail: `Agents get Follow-up's tools through Paseo.${seen}`, fix: null };
  const rows = [row];
  if (hookError) rows.push(hooksRow(hookError));
  rows.push(...own);
  return rows;
}
const hooksRow = (_error: string): Check => ({ id: "hooks", label: "Agent instructions", state: "warn", detail: "Follow-up couldn't add its instructions for every provider. Following still works; agents just aren't reminded to report PRs.", fix: fix("Check your providers' hook settings (Claude Code and Codex have them), then restart Follow-up from Paseo's plugin settings.") });

/**
 * Codex runs a hook only after the developer reviews it in its /hooks (a-hook-codex-doesnt-run-falls-back). Until then
 * Codex agents get the turn-end reminders as a message after the turn instead of inside it: said once here, plainly.
 */
const codexHooksRow = (off: readonly string[]): Check => {
  const until = [off.includes("stop") ? "Codex agents get Follow-up's end-of-turn reminders as a message after each turn" : null, off.includes("preToolUse") ? "their shell commands aren't checked for steps on a pull request" : null].filter(Boolean).join(", and ");
  return { id: "codex-hooks", label: "Codex hooks", state: "warn", detail: `Codex skips Follow-up's hooks until you approve them.${until ? ` Until then, ${until.replace(/^their/, "Codex agents'")}.` : ""}`, fix: fix("In Codex, type /hooks and approve Follow-up's hooks (the ones that name agent-hook.mjs). Then choose Check again.") };
};

const guardOffRow = (command: string): Check => ({ id: "shell-guard", label: "Shell commands aren't checked", state: "warn", detail: "The check before an agent's gh, gt, glab and hub commands is turned off on this computer.", fix: fix("To turn it on again, run this on the computer running Paseo. Then choose Check again.", command) });

/** The rows the checks step leads with: the worst state first is the one to fix. */
export function checksSummary(checks: readonly Check[]): { state: CheckState; line: string } {
  const fails = checks.filter(c => c.state === "fail").length;
  const warns = checks.filter(c => c.state === "warn").length;
  if (checks.some(c => c.id === "providers")) return { state: "warn", line: "Set up an agent provider in Paseo to start" };
  if (fails) return { state: "fail", line: warns ? `${fails} to fix, ${warns} to look at` : `${fails} thing${fails === 1 ? "" : "s"} to fix` };
  // GitHub off is never a failure (works-without-github), but the line says what it means: never "All set" without it.
  const gh = checks.some(c => c.id === "gh" && c.state === "off") ? "GitHub isn't signed in: pull requests won't be followed" : null;
  if (warns) return { state: "warn", line: `Ready, with ${warns} note${warns === 1 ? "" : "s"}${gh ? `. ${gh}` : ""}` };
  if (checks.some(c => c.state === "pending")) return { state: "pending", line: gh ?? "Ready so far" };
  return { state: "ok", line: gh ?? "All set" };
}

// ---------- choices ----------

/**
 * Where each choice is saved: the RPC or settings document (and field) Settings uses for the same control.
 * The client calls exactly these; tests hold them to the Settings screen's own.
 */
export const CHOICE_WRITES = {
  followEvery: { rpc: "follow.set-follow-settings", field: "enable_follow_every" },
  autoSendDefault: { rpc: "follow.set-follow-settings", field: "enable_auto_sends_default" },
  autoSendWorkspace: { rpc: "follow.set-follow-settings", field: "workspace.enable_auto_sends" },
  summaries: { settings: "display", field: "enable_summaries" },
  briefNudge: { settings: "display", field: "enable_brief_nudge" },
  trustBypass: { settings: "display", field: "enable_trust_bypass" },
  questionMode: { settings: "questions", field: "mode" },
  updates: { rpc: "follow.set-updates", field: "mode" },
} as const;

/**
 * Setup's Updates row (invariant 435) shows the mode updates run in now: a saved choice, or the default, Tell me first,
 * on every install (invariant 1260; `settingsOf` in server/updates.ts). Changing it saves through set-updates at
 * once; Finish saves what the row shows when nothing was saved yet, so the choice is on record. Skip and Close save
 * nothing: the default keeps applying, never a silent write.
 */
export const finishSavesUpdates = (view: { modeChosen?: boolean } | null | undefined): boolean => !!view && !view.modeChosen;

type FollowRow = { id: string; enable_tracking: boolean; enable_auto_sends: boolean; optedOut: boolean };
/**
 * "Auto-send" in setup: the default for new workspaces, and the same switch for each workspace
 * already followed whose value differs (Settings' per-workspace switch). Returns the inputs for set-follow-settings.
 */
export function autoSendWrites(value: boolean, workspaces: readonly FollowRow[]): { enable_auto_sends_default?: boolean; workspace?: { workspaceId: string; enable_auto_sends: boolean } }[] {
  return [{ enable_auto_sends_default: value }, ...workspaces.filter(w => w.enable_tracking && !w.optedOut && w.enable_auto_sends !== value).map(w => ({ workspace: { workspaceId: w.id, enable_auto_sends: value } }))];
}

type FollowInput = { enable_follow_every?: boolean; enable_auto_sends_default?: boolean; activeWindowDays?: number; maxAutoSends?: number; archive_review?: ArchiveReviewSetting | null;
  workspace?: WorkspaceChange; workspaces?: WorkspaceChange[] };
type WorkspaceChange = { workspaceId: string; follow?: boolean; enable_auto_sends?: boolean };

/** Several Following writes as one (`workspaces`): "Change N followed" and setup's Auto-send are one store write. */
/**
 * One change per workspace, in order, later fields over earlier ones: set-follow-settings writes and activates from the
 * same final choice, so a follow: false after a follow: true for one workspace is never undone by the true's activation.
 */
export function oneChangePerWorkspace(changes: readonly WorkspaceChange[]): WorkspaceChange[] {
  const merged = new Map<string, WorkspaceChange>();
  for (const c of changes) merged.set(c.workspaceId, { ...merged.get(c.workspaceId), ...c });
  return [...merged.values()];
}

export function mergeFollowWrites(inputs: readonly FollowInput[]): FollowInput {
  const out: FollowInput = {}; const list: WorkspaceChange[] = [];
  for (const { workspace, workspaces, ...rest } of inputs) { Object.assign(out, rest); if (workspace) list.push(workspace); if (workspaces) list.push(...workspaces); }
  return list.length ? { ...out, workspaces: list } : out;
}

/**
 * The Following copy as it will be once a write lands (a-click-draws-in-its-frame, invariant 1143): the switch shows its
 * new value in the click's frame. The worker's reply replaces it; a refusal reads the server's copy again.
 */
export function applyFollowChange<D extends { enable_follow_every: boolean; enable_auto_sends_default: boolean; activeWindowDays?: number; maxAutoSends?: number; archive_review?: ArchiveReviewSetting | null; workspaces: (FollowRow & { optedOut: boolean })[] }>(data: D, input: FollowInput): D {
  const changes = new Map([...input.workspace ? [input.workspace] : [], ...input.workspaces ?? []].map(w => [w.workspaceId, w]));
  const pick = <K extends keyof FollowInput & keyof D>(k: K) => (input[k] !== undefined ? { [k]: input[k] } : {});
  return { ...data, ...pick("enable_follow_every"), ...pick("enable_auto_sends_default"), ...pick("activeWindowDays"), ...pick("maxAutoSends"), ...pick("archive_review"),
    workspaces: changes.size ? data.workspaces.map(w => {
      const c = changes.get(w.id); if (!c) return w;
      // An explicit Auto-send ends the migration's parking on the server (set-follow-settings), so the copy drops it too.
      return { ...w, ...c.enable_auto_sends !== undefined ? { enable_auto_sends: c.enable_auto_sends, parked: false } : {},
        ...c.follow === false ? { optedOut: true, enable_tracking: false } : c.follow === true ? { optedOut: false, enable_tracking: true } : {} };
    }) : data.workspaces };
}
