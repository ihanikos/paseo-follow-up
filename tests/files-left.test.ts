// Words typed on a PR whose files have all left it (`kept-words-can-be-seen`, invariant 1465.6) are still listed, to copy or delete. Invented data only.
import test from "node:test";
import assert from "node:assert/strict";
import { act, create, createElement, theme, type Rendered, type TestNode } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { QueryClientProvider } from "@tanstack/react-query";

const host = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: any) => unknown } };
const { Files } = await import("../client/pr-detail");
const { draftKey, EMPTY } = await import("../client/open-words");
const { forgetKept, writeKept } = await import("../client/kept");

const KEY = "acme/app#4417", line = { path: "src/limiter.ts", side: "new" as const, line: 12, code: ["const cap = 40;"], head: "sha1" };
const text = (n: TestNode | string): string => typeof n === "string" ? n : n.children.map(text).join("");

for (const words of ["Why 40?", ""]) test(words ? "every file left the PR: the words typed on one are still there" : "a PR without files and without such words shows nothing", async t => {
  forgetKept(); if (words) writeKept(draftKey(KEY, { line }), { ...EMPTY, words, line }, EMPTY);
  host.rpc.reply = name => { assert.equal(name, "follow.pr-review"); return { key: KEY, summary: "", head: "", onGithub: 0, onCode: true, comments: [] }; };
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } }), s = { key: KEY, headSha: "sha2", repo: "acme/app", number: 4417, url: "https://github.com/acme/app/pull/4417", updatedAt: 0 };
  const detail = { key: KEY, files: [], filesTotal: 0, filesCursor: null, threads: [], threadsCursor: null, state: "OPEN" };
  let r!: Rendered; await act(async () => { r = create(createElement(QueryClientProvider, { client }, createElement(Files, { ctx: { theme, compact: false, now: 0, openLink() {} }, s, detail, queryKey: ["d"] })), { createNodeMock: () => null }); });
  for (let i = 0; i < 8; i++) await act(async () => { await new Promise(done => setImmediate(done)); }); t.after(() => act(() => r.unmount()));
  if (words) assert.match(text(r.root), /src\/limiter\.ts.*Why 40\?/s); else assert.equal(text(r.root), "");
});
