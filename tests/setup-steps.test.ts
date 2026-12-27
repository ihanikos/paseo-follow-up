// setup-does-it-in-place (invariant 451): the sidebar rows and Send to Paseo are set up inside setup, each on its own
// page, with the very components Settings uses (never a copy), and the done page no longer sends you out for them.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ONBOARDING_STEPS, stepSchema } from "../shared/onboarding";
import { sendToPaseoNext, SEND_STATES } from "../shared/send-to-paseo";
import { setOnboardingRpc } from "../shared/contracts";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const onboarding = read("client/onboarding.tsx");
const between = (src: string, from: string, to: string) => src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from)));

test("setup-does-it-in-place: two more steps after Choose, then Works well with, counted 1 of 5 (1 of 4 once both plugins are installed), reachable by set_onboarding", () => {
  assert.deepEqual(ONBOARDING_STEPS.slice(-3), ["sidebar", "send", "works"]);
  assert.equal(ONBOARDING_STEPS.length - 1, 5, "five counted steps after the welcome page (works-well-with-is-optional drops the last when both are installed)");
  for (const step of ["sidebar", "send"]) {
    assert.equal(stepSchema.parse(step), step);
    assert.equal(setOnboardingRpc.input.parse({ action: "step", step }).step, step);
  }
  assert.match(read("server/mcp.mjs"), /\["set_onboarding", "[^"]*step \(intro, connect, choose, sidebar, send or works\)/);
});

test("setup-does-it-in-place: In your sidebar uses Settings' one sidebar component, with the sidebar-view picture below", () => {
  const rows = read("client/sidebar-rows.tsx");
  // One component, defined once, used by both Settings → Display → Sidebar and setup.
  assert.match(rows, /export function SidebarSetup\(/);
  assert.match(read("client/display.tsx"), /<SidebarSetup theme=\{theme\} compact=\{compact\}/);
  assert.match(onboarding, /<SidebarSetup theme=\{theme\} compact=\{compact\}/);
  for (const name of ["function SidebarPreview", "function SidebarPicture", "SIDEBAR_SETUP_IMAGE"]) assert.doesNotMatch(onboarding, new RegExp(name), `${name} lives in sidebar-rows.tsx only`);
  const shared = between(rows, "export function SidebarSetup(", "\n}\n");
  assert.match(shared, /<SidebarRows /);
  assert.match(shared, /sidebarSetupShown\(\{ offered: useSidebarViewOffered\(\), chosen: useSidebarViewActive\(\) \}\)/);
  assert.match(shared, /SIDEBAR_SETUP_PLACE/);
});

test("setup-does-it-in-place: Send to Paseo has its own page with Settings' card; skipping installs nothing and says so", () => {
  assert.match(onboarding, /<SendToPaseoCard theme=\{theme\} compact=\{compact\}/);
  assert.match(read("client/send-to-paseo.tsx"), /function SendToPaseoRow[\s\S]*<SendToPaseoCard [^>]*quiet/);
  const page = between(onboarding, "function SendStep", "\n}\n");
  // What it is, why, and what it installs, in plain words before the setup itself.
  assert.match(page, /GitHub page/);
  assert.match(page, /Chrome extension/);
  assert.match(page, /a small Paseo plugin and a Chrome extension/);
  assert.doesNotMatch(page + read("client/send-to-paseo.tsx"), /bridge/, "no term a newcomer doesn't know (ruling 9)");
  assert.match(onboarding, /\{!last && skipLink\}/, "the last step has one way out: Finish, with its plain line");
  assert.match(onboarding, /SEND_SKIP_LINE/);
  assert.match(read("shared/onboarding.ts"), /export const SEND_SKIP_LINE = "[^"]*nothing is installed[^"]*"/i);
});

test("setup-does-it-in-place: every Send to Paseo state says plainly what's next", () => {
  for (const state of SEND_STATES) {
    const next = sendToPaseoNext({ state, detail: null, disabled: state === "off", canInstall: true });
    assert.ok(next.length > 10 && next.length < 140 && !/—/.test(next), `${state}: ${next}`);
  }
  assert.match(sendToPaseoNext({ state: "absent", detail: null, disabled: false, canInstall: true }), /Install/);
  assert.match(sendToPaseoNext({ state: "absent", detail: null, disabled: false, canInstall: false }), /command/);
  assert.match(sendToPaseoNext({ state: "off", detail: null, disabled: true, canInstall: true }), /Turn on/);
  assert.match(sendToPaseoNext({ state: "unpaired", detail: null, disabled: false, canInstall: true }), /extension/);
  assert.match(sendToPaseoNext({ state: "working", detail: null, disabled: false, canInstall: true }), /pull request/);
  assert.match(read("client/send-to-paseo.tsx"), /sendToPaseoNext\(/, "the card shows it on both surfaces");
});

test("setup-does-it-in-place: Done keeps Dispatch, Assistant and Sources, and no longer sends you out for the sidebar or Send to Paseo", () => {
  const more = between(onboarding, "function MoreToTurnOn", "\n}\n");
  for (const kept of ["NEW_NAME", '"Assistant"', '"Sources"']) assert.match(more, new RegExp(kept));
  assert.doesNotMatch(more, /Send to Paseo|as your sidebar|SidebarPicture/);
  // Done names Send to Paseo only as a fact, once it works.
  assert.match(onboarding, /send\.data\?\.state === "working" \? \[\{ icon: "Globe"/);
});

test("setup-does-it-in-place: invariant 451 is in invariants/", () => {
  assert.match(read("invariants/451-setup-does-it-in-place.md"), /^451\. \*\*Setup does it in place\*\* \(`setup-does-it-in-place`\)/m);
});
