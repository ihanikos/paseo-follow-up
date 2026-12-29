// a-deploy-check-that-cant-work-says-so, on a narrow Home (its list beside the sidebar view and the Assistant): the
// row's button goes under the text, as on a phone, so the title reads whole. Every string is invented.
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClientProvider } from "@tanstack/react-query";
import { testQueryClient } from "./support/query-client";
import { act, create, createElement, theme, type Rendered, type TestNode } from "./support/render";
import { alertSchema } from "../shared/alerts";
import { DEPLOY_CHECK_KEY } from "../shared/deploy-wait";

const { AlertRows } = await import("../client/alert-rows");
const TITLE = "The deploy check isn't working";
const alert = alertSchema.parse({ source: "follow-up", key: DEPLOY_CHECK_KEY, workspaceId: null, agentId: null, title: TITLE, detail: "example/app: no Cloud Run service for site, jobs.", severity: "warning", action: null, since: "2026-01-01T07:00:00.000Z", expiresAt: "9999-12-31T00:00:00.000Z", failed: null });

test("a row in a narrow list stacks its button under the text, and goes back when there is room", async () => {
  let r!: Rendered;
  await act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(AlertRows, { theme, compact: false, alerts: [alert], onDismissed: () => {}, openShipping: () => {} }))); });
  const title = () => r.root.findAll((n: TestNode) => n.props.children === TITLE && "numberOfLines" in n.props)[0]!;
  const row = (width: number) => act(async () => { r.root.findAll((n: TestNode) => typeof n.props.onLayout === "function")[0]!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height: 60 } } }); });
  assert.equal(title().props.numberOfLines, 1, "one line until the row is measured");
  await row(458); assert.equal(title().props.numberOfLines, 2, "the title has the row's whole width, and may wrap");
  await row(0); assert.equal(title().props.numberOfLines, 2, "a hidden screen measures nothing");
  await row(900); assert.equal(title().props.numberOfLines, 1);
  await act(async () => { r.unmount(); });
});

test("a short text with a line break opens too, when the closed row can't show all its lines", async () => {
  const drawn = async (detail: string) => {
    let r!: Rendered;
    await act(async () => { r = create(createElement(QueryClientProvider, { client: testQueryClient() }, createElement(AlertRows, { theme, compact: true, stacked: true, alerts: [{ ...alert, source: "acme-sync", key: "k", detail, failed: { at: "2026-01-01T08:00:00.000Z", text: "The plugin said no" } }], onDismissed: () => {}, openShipping: () => {} }))); });
    try {
      const line = () => r.root.findAll((n: TestNode) => n.props.children === detail && "numberOfLines" in n.props)[0]!.props.numberOfLines;
      const opens = r.root.findAll((n: TestNode) => typeof n.type === "string" && n.props.accessibilityLabel === detail && n.props["aria-expanded"] === false)[0], closed = line();
      if (opens) await act(async () => { opens.props.onPress(); });
      return [closed, !!opens, line()];
    } finally { await act(async () => { r.unmount(); }); }
  };
  assert.deepEqual(await drawn("Use staging.\nDo not deploy."), [1, true, undefined]);
  assert.deepEqual(await drawn("Use staging."), [1, false, 1], "all of it shows");
});
