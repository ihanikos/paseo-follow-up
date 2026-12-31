// The stand-in for GitHub (tests/support/review-hub.ts) and the words' world over it: two writes that arrive late both arrive,
// each once and in order, or the random test would blame Follow-up for a comment its own stand-in lost. Invented data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { KEY, hub } from "./support/review-hub";

test("two writes that land late each land once, the older first", async () => {
  const { g, api } = hub(), write = (body: string) => api.graphql(KEY, "mutation($pr: ID!, $body: String!) { addPullRequestReview(input: { pullRequestId: $pr, body: $body, event: COMMENT }) { pullRequestReview { id url state } } }", { pr: "PR_1", body });
  g.on = () => "late"; await assert.rejects(write("First.")); await assert.rejects(write("Second.")); g.on = () => undefined;
  await g.land(); assert.deepEqual(g.sent.map(s => s.body), ["First."]); await g.land(); assert.deepEqual(g.sent.map(s => s.body), ["First.", "Second."]);
  await g.land(); assert.equal(g.sent.length, 2, "nothing is left to land");
});
