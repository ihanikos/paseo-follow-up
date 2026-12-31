import { z } from "zod";
import { lazySchema } from "./lazy-schema";

/**
 * Signing in to GitHub from Settings → Connections (docs/prs.md#signing-in-from-settings). The worker runs the GitHub
 * CLI's own sign-in; the page shows its one-time code and ticks itself when GitHub answers. The token stays in gh.
 */

/** GitHub's own page for a one-time code. Fixed here, so nothing the CLI prints can send a person elsewhere. */
export const GITHUB_DEVICE_URL = "https://github.com/login/device";
/** How long GitHub keeps a one-time code. */
export const GITHUB_CODE_MS = 15 * 60_000;

/**
 * This computer's GitHub login. `on` also when nothing could be learned (no network): a login is offered a replacement only
 * once GitHub itself refused every one there is. `no-token`: gh names an account but gave no login for it (a locked keyring, or a login that ended). `variable`: GH_TOKEN or GITHUB_TOKEN is set and refused; gh can't sign in over it.
 */
export const githubLoginSchema = lazySchema(() => z.enum(["on", "missing", "signed-out", "refused", "no-token", "variable"]));
export type GithubLogin = z.infer<typeof githubLoginSchema>;

/** How one press on Sign in stands: waiting for gh's code, the code, or how it ended. */
export const githubStepSchema = lazySchema(() => z.object({
  /** `already`: this computer's gh has the account. `old`, `no-token`: another account can't be added, and nothing was started. */
  state: z.enum(["starting", "code", "done", "expired", "denied", "offline", "failed", "already", "old", "no-token"]),
  /** Adding another account for Follow-up alone, not signing the computer in. */
  add: z.boolean().default(false),
  code: z.string().nullable(),
  /** Minutes the code still works, for `code`. */
  minutes: z.number().nullable(),
  /** The account, for `done`. */
  login: z.string().nullable(),
  /** gh's own words, for `failed`. */
  why: z.string().nullable(),
}));
export type GithubStep = z.infer<typeof githubStepSchema>;

export const githubSignInSchema = lazySchema(() => z.object({
  /** Null until gh and GitHub were first asked. */
  login: githubLoginSchema.nullable(),
  /** gh and GitHub are being asked, for the first time or by Check again: read again soon. */
  looking: z.boolean(),
  /** The computer gh runs on, by name, when Follow-up knows more than one. */
  computer: z.string().nullable(),
  /** Whether Paseo can reach the keyring gh keeps a login in; without it, unlocking the keyring doesn't help. */
  keyring: z.boolean().default(true),
  /** gh's accounts here: those signed in, or the ones from before while none works; empty with a GH_TOKEN, which names none. */
  accounts: z.array(z.string()).default([]),
  /** Accounts Follow-up added. `lost`: GitHub or gh no longer takes its login; `both`: the computer has it by now too; `why`: it couldn't be removed. */
  added: z.array(z.object({ login: z.string(), lost: z.boolean(), both: z.boolean().default(false), why: z.string().nullable().default(null) })).default([]),
  /** Another account can be added; `old` when gh is too old for it, null when it can't be. */
  canAdd: z.enum(["ok", "old"]).nullable().default(null),
  /** The command that puts this computer's gh back to its own account, while Follow-up couldn't. */
  putBack: z.string().nullable().default(null),
  step: githubStepSchema.nullable(),
}));
export type GithubSignInView = z.infer<typeof githubSignInSchema>;
