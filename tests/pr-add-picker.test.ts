// The picker the + opens beside Labels and Assignees (invariant 1468), drawn: what is picked stays picked whenever the
// reviewer settings arrive, and a label keeps the name it was typed with.
// Invented data only: people, repositories and labels are made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, create, createElement, theme, type Rendered } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { until } from "./support/until";
import { emptyReviewerConfig } from "../shared/reviewers";

const { ReviewerPicker } = await import("../client/reviewers");
const { rpc } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown } };

/** The picker with reviewer settings that answer only once `arrive` is called. */
async function picker(t: import("node:test").TestContext, props: object) {
  const prior = rpc.reply; let arrive!: () => void; const wait = new Promise<void>(done => { arrive = done; });
  rpc.reply = (name: string) => name === "follow.reviewer-settings" ? wait.then(() => ({ config: { ...emptyReviewerConfig(), repos: { "example/app": [{ login: "lev-q", name: null }] } }, noReview: [], lastAsked: {} })) : { suggestions: [], error: null };
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } }); const asked: string[][] = [];
  let r!: Rendered;
  await act(() => { r = create(createElement(QueryClientProvider, { client }, createElement(ReviewerPicker, { repo: "example/app", author: null, theme, compact: false, busy: false, onCancel() {}, onRequest: (p: { login: string }[]) => { asked.push(p.map(x => x.login)); }, ...props }))); });
  t.after(async () => { await act(() => { r.unmount(); }); client.clear(); rpc.reply = prior; });
  const press = async (label: string) => { const [b] = r.root.findAll(n => typeof n.type !== "string" && n.props.accessibilityLabel === label && !!n.props.onPress); assert.ok(b, `a button ${label}`); await act(async () => { b!.props.onPress(); }); };
  return { asked, press,
    type: async (words: string) => { const [f] = r.root.findAll(n => typeof n.type !== "string" && !!n.props.onChangeText); await act(async () => { f!.props.onChangeText(words); }); },
    settle: async () => { arrive(); await act(async () => { await until(() => !client.isFetching(), "the reviewer settings"); }); } };
}

test("a label picked before the reviewer settings arrive stays picked, by its own name with its @", async t => {
  const p = await picker(t, { kind: "labels", taken: ["ops"] });
  await p.type("@ops"); await p.press("Add @ops");
  await p.settle();
  await p.press("Add labels @ops");
  assert.deepEqual(p.asked, [["@ops"]]);
});

test("Assignees starts from the developer at once, and a second pick before the settings arrive stays; a login loses its @", async t => {
  const p = await picker(t, { kind: "assignees", suggested: [{ login: "kai-dev", name: null }] });
  await p.type("@rin-q"); await p.press("Add rin-q");
  await p.settle();
  await p.press("Assign kai-dev, rin-q");
  assert.deepEqual(p.asked, [["kai-dev", "rin-q"]]);
});

test("Reviewers still starts from the repository's saved list, once it is read", async t => {
  const p = await picker(t, { kind: "reviewers" });
  await p.settle();
  await p.press("Request lev-q");
  assert.deepEqual(p.asked, [["lev-q"]]);
});
