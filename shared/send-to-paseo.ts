import { clipText } from "./clip-text";
import { z } from "zod";
import { lazySchema } from "./lazy-schema";

/**
 * Send to Paseo on the pull request (invariant 260, `send-to-paseo-setup-says-what-is-true`): the optional companion
 * (a Paseo plugin plus a Chrome extension) that shows a PR's Follow-up state on GitHub and Graphite. Setup's last card
 * and Settings → Connections → Send to Paseo read the same view and say the same words. Pure, so each detected
 * state and its words are testable; the worker reads Paseo's plugin list and the plugin's own `summary` RPC.
 *
 * Follow-up stays generic: without the plugin everything works, the card says what it would add and how to get it.
 */

export const SEND_TO_PASEO_ID = "send-to-paseo";
/** What `paseo plugin install` and the one-click install take (an npm package). */
export const SEND_TO_PASEO_SOURCE = "npm:send-to-paseo";
export const SEND_TO_PASEO_COMMAND = "paseo plugin install send-to-paseo";
export const SEND_TO_PASEO_REPO_URL = "https://github.com/tomgrin10/send-to-paseo";
export const SEND_TO_PASEO_EXTENSION_URL = "https://chromewebstore.google.com/detail/send-to-paseo/blflbbgkckbabbkoigpocilbkkmfijfg";
/** The picture both surfaces show: Follow-up's own README pair (synthetic data). */
export const SEND_TO_PASEO_IMAGE = {
  light: "https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/main/docs/screenshots/follow-up-send-to-paseo-light.png",
  dark: "https://raw.githubusercontent.com/tomgrin10/paseo-follow-up/main/docs/screenshots/follow-up-send-to-paseo-dark.png",
  /** Its pixel size, so the frame holds its shape before it loads. */
  width: 2080, height: 978,
  alt: "Send to Paseo open on a GitHub pull request: the workspace that owns it, marked Needs you · Merge ready, an Open button, and a box to send its agent an instruction",
} as const;

/** One line: what a developer gets on the PR page. */
export const SEND_TO_PASEO_PITCH = "On any pull request in Chrome, see which workspace owns it and what it needs, open its agent, or send the agent an instruction.";

/**
 * - `absent`: the plugin isn't installed on this Paseo.
 * - `installing`: Follow-up's one-click install is running.
 * - `off`: installed, but turned off or not running (`detail` says which).
 * - `unpaired`: running; no Chrome extension has paired with it yet.
 * - `working`: running and paired.
 * - `unknown`: installed, and Follow-up couldn't read its pairing (an older plugin, a busy daemon), or Paseo's plugin
 *   list couldn't be read at all (never read as absent).
 * - `checking`: no answer yet (a read still running past the reply deadline, or a turn-on just asked for).
 */
export const SEND_STATES = ["absent", "installing", "off", "unpaired", "working", "unknown", "checking"] as const;

export const sendToPaseoViewSchema = lazySchema(() => z.object({
  state: z.enum(SEND_STATES),
  /** Why it is off, or what the last install said when it failed. */
  detail: z.string().max(300).nullable(),
  /** Off because it is disabled in Paseo (Turn on fixes it), not because it failed to start. */
  disabled: z.boolean(),
  /** Whether this Paseo can install a plugin for Follow-up (the one-click Install); else the command. */
  canInstall: z.boolean(),
  checkedAt: z.string(),
}));
export type SendToPaseoView = z.infer<typeof sendToPaseoViewSchema>;

export type PluginRow = { id: string; enabled?: boolean; status?: string; error?: string | null };
export type BridgeSummary = { state: "starting" | "running" | "failed" | "stopped"; paired: boolean };
const RUNNING = ["running", "loaded", "ready"];
const clip = (s: string) => clipText(s.replace(/\s+/g, " ").trim(), 240);

/**
 * The view from what the worker read. `rows` null: Paseo's plugin list couldn't be read (unknown, never absent).
 * `summary` null: the plugin's own status couldn't be read. A running install wins over everything it read.
 */
export function sendToPaseoState(input: { rows: readonly PluginRow[] | null; summary: BridgeSummary | null; installing: boolean; installError: string | null; canInstall: boolean; now: number; checking?: boolean }): SendToPaseoView {
  const base = { detail: null as string | null, disabled: false, canInstall: input.canInstall, checkedAt: new Date(input.now).toISOString() };
  if (input.installing) return { ...base, state: "installing" };
  if (input.checking) return { ...base, state: "checking" };
  if (!input.rows) return { ...base, state: "unknown", detail: "Couldn't read Paseo's plugin list." };
  const row = input.rows.find(r => r.id === SEND_TO_PASEO_ID);
  if (!row) return { ...base, state: "absent", detail: input.installError ? clip(`The install didn't finish: ${input.installError}`) : null };
  if (row.enabled === false) return { ...base, state: "off", disabled: true, detail: "Turned off in Paseo." };
  if (row.status && !RUNNING.includes(row.status)) return { ...base, state: "off", detail: clip(row.error ? `It didn't start: ${row.error}` : `Paseo says it is ${row.status}.`) };
  if (!input.summary) return { ...base, state: "unknown" };
  if (input.summary.state === "failed" || input.summary.state === "stopped") return { ...base, state: "off", detail: "Its browser bridge isn't running. Open Send to Paseo in the sidebar to see why." };
  return { ...base, state: input.summary.paired ? "working" : "unpaired" };
}

/** Each step's state for the card: done, the one to do now, or waiting on the one before. */
export type StepMark = "done" | "now" | "later";
export function sendToPaseoSteps(view: Pick<SendToPaseoView, "state" | "detail">): { plugin: StepMark; extension: StepMark } {
  switch (view.state) {
    case "working": return { plugin: "done", extension: "done" };
    case "unpaired": return { plugin: "done", extension: "now" };
    // Installed, pairing unreadable: the pairing steps stay in view. Plugin list unreadable (`detail` says so): neither.
    case "unknown": return view.detail ? { plugin: "later", extension: "later" } : { plugin: "done", extension: "now" };
    case "checking": return { plugin: "later", extension: "later" };
    default: return { plugin: "now", extension: "later" };
  }
}

/** The status line both surfaces lead with, plainly. */
export function sendToPaseoLine(view: Pick<SendToPaseoView, "state" | "detail"> & { disabled?: boolean }): { tone: "success" | "warning" | "muted"; text: string } {
  switch (view.state) {
    case "working": return { tone: "success", text: "Working: paired with Chrome" };
    case "unpaired": return { tone: "muted", text: "Installed. Not paired with Chrome yet" };
    case "unknown": return { tone: "muted", text: view.detail ?? "Installed. Couldn't check the Chrome pairing" };
    case "installing": return { tone: "muted", text: "Installing…" };
    case "checking": return { tone: "muted", text: "Checking…" };
    // The plugin step says why; the line stays short.
    case "off": return { tone: "warning", text: view.disabled ? "Installed, turned off in Paseo" : "Installed, not running" };
    case "absent": return { tone: view.detail ? "warning" : "muted", text: view.detail ?? "Not installed" };
    // A reply this version doesn't know (an older worker mid-update): said as checking, never a crash.
    default: return { tone: "muted", text: "Checking…" };
  }
}

/** What to do next, for each state, in one plain sentence (setup-does-it-in-place, invariant 451). */
export function sendToPaseoNext(view: Pick<SendToPaseoView, "state" | "detail" | "disabled" | "canInstall">): string {
  switch (view.state) {
    case "absent": return view.canInstall ? "Next: press Install. Paseo adds the plugin from npm; no restart." : "Next: run the command below on the computer running Paseo.";
    case "installing": return "Installing the plugin. This takes a few seconds.";
    case "off": return view.disabled ? "Next: press Turn on. The plugin is installed but switched off in Paseo." : "Next: the plugin didn't start. Its line below says why.";
    case "unpaired": return "Next: add the Chrome extension and pair it with this Paseo.";
    case "unknown": return view.detail ? "Next: press Check again in a moment." : "Next: pair the Chrome extension if you haven't, then Check again.";
    case "working": return "Done. Open any pull request on GitHub in Chrome to see it.";
    case "checking": return "Checking what is installed…";
    default: return "Checking what is installed…";
  }
}

/** How pairing works, in send-to-paseo's own steps (its Pairing section). */
export const PAIRING_STEPS = [
  "Add the extension to Chrome.",
  "Open Send to Paseo in Paseo's sidebar and press Copy under Pairing token.",
  "Paste it into the extension's options page.",
] as const;
