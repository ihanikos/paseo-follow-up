// one-close-path: an ask closes through closeAsk and opens again through reopenAsk (shared/questions.ts), nowhere else.
// What a closed ask must lose, or a reopened one must get, then has one place to live.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { closeAsk, isOpen, questionSchema, reopenAsk } from "../shared/questions";

const ROOT = join(import.meta.dirname, "..");
const ask = (over: Record<string, unknown> = {}) => questionSchema.parse({ id: "Q1", title: "Ship acme-web?", question: "Ship acme-web today?", options: [], askedBy: "a1", askedAt: "2026-01-05T09:00:00.000Z", mode: "work-around", ...over });
const AT = Date.parse("2026-01-05T10:00:00.000Z");

test("closing an open ask says when, why and who", () => {
  const q = ask();
  assert.equal(closeAsk(q, { reason: "The plan changed.", by: "a1", at: AT }), true);
  assert.deepEqual(q.closed, { at: "2026-01-05T10:00:00.000Z", reason: "The plan changed.", by: "a1" });
  assert.equal(isOpen(q), false);
});

test("an answered or closed ask keeps what it says: closing it again changes nothing", () => {
  const answered = ask({ answer: { choice: "a", at: "2026-01-05T09:30:00.000Z", by: "developer", delivery: { state: "sent", to: "a1", messageId: null, at: "2026-01-05T09:30:00.000Z", reason: null } } });
  assert.equal(closeAsk(answered, { reason: "The plan changed.", by: "a1", at: AT }), false);
  assert.equal(answered.closed, null);
  const closed = ask({ closed: { at: "2026-01-05T09:30:00.000Z", reason: "First.", by: null } });
  assert.equal(closeAsk(closed, { reason: "Second.", by: "a1", at: AT }), false);
  assert.equal(closed.closed?.reason, "First.");
});

test("a reopened ask is open as it was", () => {
  const before = ask(), q = ask();
  closeAsk(q, { reason: "The plan changed.", by: null, at: AT });
  reopenAsk(q);
  assert.deepEqual(q, before);
});

test("no other code closes or opens an ask by hand", () => {
  const files = ["index.server.ts", ...["server", "shared"].flatMap(d => readdirSync(join(ROOT, d), { recursive: true }).map(f => join(d, String(f)))).filter(f => /\.(ts|tsx|mjs)$/.test(f))];
  const found = files.flatMap(f => readFileSync(join(ROOT, f), "utf8").split("\n").flatMap(l => /\.closed = (\{|null)/.test(l) ? [`${f}: ${l.trim().slice(0, 90)}`] : []));
  assert.deepEqual(found.map(l => l.split(":")[0]), ["shared/questions.ts", "shared/questions.ts"], found.join("\n"));
});
