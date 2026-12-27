// a-failure-links-to-its-story (AGENTS.md invariant 440): a failure shown outside Follow-up activity links to its
// story there. Home's hold line "Why →", the Pull requests page's limit or failed-read line "See GitHub use →", a
// failed source in Settings → Connections "History →" and a rolled-back install's "Details →". 2026-12-13: each of those
// lines said what failed and stopped there. Rendered under the phone's rules (tests/support/native, invariant 51).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { testQueryClient } from "./support/query-client";
import { act, create, createElement, theme } from "./support/render";

const { ActivityLink, setOpenActivity } = await import("../client/activity-link");
const { UpdateNotice } = await import("../client/updates");
const { updatesKey } = await import("../client/install-scope");
const { QueryClientProvider } = await import("@tanstack/react-query");
const { SECTIONS } = await import("../shared/activity-page");


async function render(el: unknown) {
  let r: ReturnType<typeof create> | undefined;
  const orig = console.error; console.error = () => {};
  try { await act(async () => { r = create(el); }); } finally { console.error = orig; }
  return r!;
}
const texts = (r: ReturnType<typeof create>) => r.root.findAll(n => n.type === "Text" || (typeof n.type === "string" && /text/i.test(n.type)))
  .flatMap(n => [n.props.children].flat()).filter((x): x is string => typeof x === "string");
const byTestId = (r: ReturnType<typeof create>, id: string) => r.root.findAll(n => n.props.testID === id && typeof n.props.onPress === "function");

test("a-failure-links-to-its-story: the link opens Follow-up activity at its section, and draws nothing where the page can't open", async () => {
  const opened: (string | undefined)[] = [];
  setOpenActivity(section => opened.push(section));
  const r = await render(createElement(ActivityLink, { theme, touch: true, title: "Why →", section: "now", testID: "why" }));
  const [link] = byTestId(r, "why");
  assert.ok(link, "the link is drawn");
  assert.equal(link!.props.accessibilityRole, "link");
  await act(async () => { (link!.props.onPress as () => void)(); });
  assert.deepEqual(opened, ["now"]);
  r.unmount();
  setOpenActivity(null as never);
  const none = await render(createElement(ActivityLink, { theme, title: "Why →", section: "now", testID: "why" }));
  assert.equal(byTestId(none, "why").length, 0, "no link where the page can't open");
  none.unmount();
});

test("a-failure-links-to-its-story: each failure line links to a section the page has", () => {
  const links = [
    ["client/home-list.tsx", "home.holdLine.why", "now", "follow-up-hold-why"],
    ["client/prs.tsx", "See GitHub use →", "github", "follow-up-prs-github-use"],
    ["client/morning-brief-settings.tsx", "settings.connections.pastReads", "jobs", "follow-up-source-history"],
    ["client/updates.tsx", "Details →", "jobs", "follow-up-update-details"],
  ] as const;
  for (const [file, title, section, id] of links) {
    const src = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    const tag = src.match(new RegExp(`<ActivityLink[^>]*testID="${id}"[^>]*/>`))?.[0];
    assert.ok(tag, `${file} draws ${title}`);
    if (/^\w+\.\w+\.?\w*$/.test(title)) assert.ok(tag!.includes(`title={tr("${title}")}`));
    else assert.match(tag!, new RegExp(`title="${title}"`));
    assert.match(tag!, new RegExp(`section="${section}"`));
    assert.ok((SECTIONS as readonly string[]).includes(section), `${section} is one of the page's sections`);
  }
});

test("a-failure-links-to-its-story: a rolled-back install says Details → once; without the page it keeps the Settings button", async () => {
  const view = { version: "9.0.0", installKind: "npm", mode: "notify", channel: "stable", pendingNotes: [], history: [],
    phase: { kind: "rolled-back", version: "9.1.0", from: "9.0.0", reason: "It didn't start cleanly.", at: 0 },
    notice: { id: "rolled-back:9.1.0", kind: "rolled-back", version: "9.1.0", from: "9.0.0" } };
  const notice = async () => {
    const client = testQueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    client.setQueryData(updatesKey, view);
    return render(createElement(QueryClientProvider, { client }, createElement(UpdateNotice, { theme, compact: true, openSettings: () => {} })));
  };
  setOpenActivity(() => {});
  let r = await notice();
  assert.ok(byTestId(r, "follow-up-update-details").length > 0, `Details → is drawn: ${JSON.stringify(texts(r))}`);
  assert.equal(texts(r).filter(t => t === "Details").length, 0, "no second Details button beside it");
  r.unmount();
  setOpenActivity(null as never);
  r = await notice();
  assert.equal(byTestId(r, "follow-up-update-details").length, 0);
  assert.equal(texts(r).filter(t => t === "Details").length, 1, "the Settings button stays where Activity can't open");
  r.unmount();
});

test("a new version that failed and is still installed says so on Home, with the way to Settings", async () => {
  const view = { version: "9.1.0", installKind: "registry", catalog: { parked: false, savedBeta: false }, mode: "notify", channel: "stable", pendingNotes: [], history: [],
    phase: { kind: "current", problem: "It reported an error. npm didn't answer for 9.0.0." },
    notice: { id: "still-installed:9.1.0", kind: "rolled-back", version: "9.1.0", from: null, stayed: true } };
  setOpenActivity(() => {});
  const client = testQueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(updatesKey, view);
  const r = await render(createElement(QueryClientProvider, { client }, createElement(UpdateNotice, { theme, compact: true, openSettings: () => {} })));
  try {
    assert.ok(texts(r).includes("9.1.0 had a problem and is still installed"), JSON.stringify(texts(r)));
    assert.equal(texts(r).filter(t => t === "Open Settings").length, 1);
    assert.equal(byTestId(r, "follow-up-update-details").length, 0, "one way on, not two");
  } finally { r.unmount(); setOpenActivity(null as never); }
});
