// The Pull requests page's Back (prs-back-leaves-the-page): out of the page to where the developer came from, however
// much was opened inside it. Hosts, workspaces and names are invented.
import test from "node:test";
import assert from "node:assert/strict";
import { workspaceLink } from "../shared/handoff";
import { leaveTo } from "../shared/prs-leave";

const app = "https://paseo.example", at = (path: string) => ({ url: app + path });
const PRS = "/h/dev-box/plugin/follow-up/surface/prs", HOME = "/h/dev-box/plugin/follow-up/surface/follow-up", WS = "/h/dev-box/workspace/wks_1";
const RETRY = { hostId: "dev-box", id: "wks_1" }, OTHER = { hostId: "laptop", id: "/srv/work tree" };
const leave = (paths: string[], o: { at?: number; workspaces?: typeof RETRY[]; listed?: string[] } = {}) =>
  leaveTo({ entries: paths.map(at), at: o.at ?? paths.length - 1, screen: "prs", home: "follow-up", workspaces: o.workspaces ?? [RETRY, OTHER], listed: new Set(o.listed ?? ["dev-box", "laptop"]) });

test("back to the workspace the page was opened from, by name", () => {
  assert.deepEqual(leave([HOME, WS, PRS]), { kind: "back", steps: 1, place: { kind: "workspace", ref: RETRY } });
  assert.deepEqual(leave(["/h/dev-box/workspace/wks_1?open=agent%3Aa1", PRS]), { kind: "back", steps: 1, place: { kind: "workspace", ref: RETRY } });
});

test("it leaves the page: List to Stats, one PR to the next and links with params are all one page", () => {
  const inside = [PRS, `${PRS}?param.view=stats&param.n=1`, `${PRS}?param.view=list`, `${PRS}?param.item=acme%2Fweb&param.from=link`, `${PRS}?param.item=acme%2Fapi`, "/h/laptop/plugin/follow-up/surface/prs"];
  assert.deepEqual(leave([WS, ...inside]), { kind: "back", steps: inside.length, place: { kind: "workspace", ref: RETRY } });
  // An earlier visit isn't this one, and what is ahead in the history doesn't count.
  assert.deepEqual(leave([WS, PRS, HOME, PRS, PRS]), { kind: "back", steps: 2, place: { kind: "home" } });
  assert.deepEqual(leave([WS, PRS, PRS, HOME], { at: 2 }), { kind: "back", steps: 2, place: { kind: "workspace", ref: RETRY } });
});

test("another plugin's page, or any other place, is gone back to without a name", () => {
  for (const path of ["/h/dev-box/plugin/smart-notes/surface/board", "/h/dev-box/plugin/smart-notes/surface/prs", "/settings/general", "/h/dev-box/sessions"])
    assert.deepEqual(leave([WS, path, PRS]), { kind: "back", steps: 1, place: null }, path);
});

test("opened directly, or in a browser that doesn't list its history: Home", () => {
  assert.deepEqual(leave([PRS]), { kind: "home" });
  assert.deepEqual(leave([PRS, `${PRS}?param.view=stats`]), { kind: "home" });
  assert.deepEqual(leaveTo({ entries: null, at: -1, screen: "prs", home: "follow-up", workspaces: [RETRY], listed: new Set(["dev-box"]) }), { kind: "home" });
  assert.deepEqual(leaveTo({ entries: [{ url: null }, at(PRS)], at: 1, screen: "prs", home: "follow-up", workspaces: [RETRY], listed: new Set(["dev-box"]) }), { kind: "home" });
});

test("a workspace archived or gone since then: Home, never its empty page", () => {
  assert.deepEqual(leave([HOME, WS, PRS], { workspaces: [OTHER] }), { kind: "home" });
  assert.deepEqual(leave([HOME, WS, PRS], { workspaces: [] }), { kind: "home" }, "the last workspace");
  assert.deepEqual(leave([WS, PRS], { workspaces: [{ hostId: "laptop", id: "wks_1" }] }), { kind: "home" }, "the same id on another host is another workspace");
});

// CodeRabbit on #1433 (review 6520429416).
test("a list still on its way says nothing about what is gone: back, without a name", () => {
  const back = { kind: "back", steps: 1, place: null };
  assert.deepEqual(leave([WS, PRS], { workspaces: [], listed: [] }), back, "right after a reload, or a Paseo that can't say");
  assert.deepEqual(leave([WS, PRS], { workspaces: [OTHER], listed: ["laptop"] }), back, "another host's list came first");
});

test("a workspace's address is matched as Paseo writes it, on its own host", () => {
  const path = new URL(workspaceLink(OTHER.hostId, OTHER.id)!).pathname;
  assert.match(path, /\/workspace\/b64_/);
  assert.deepEqual(leave([path, PRS]), { kind: "back", steps: 1, place: { kind: "workspace", ref: OTHER } });
});
