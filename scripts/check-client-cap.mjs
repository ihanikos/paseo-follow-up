#!/usr/bin/env node
// The client's budget for the release (scripts/client-budget.json, invariant 1031), judged on this checkout as a push to
// main and the publish judge it. A release runs it on the exact commit it will tag, before it tags or
// pushes (2026-12-20: v2.10.0-beta.0's publish failed on the budget after its tag was pushed, burning the tag).
//
//   npm run check:client-cap                      this checkout
//   npm run check:client-cap -- --train 41 42     PRs #41 and #42 merged onto origin/main, before the train is built
//
// --train reads the budget from this checkout, so a new number can be tried before it is committed. It builds the base,
// each PR alone and all of them together, one after the other (about 8 s each), and changes no branch and no file.
// Exit 0 within, 1 over (or a member over its own growth), 2 when it can't tell (the budget or a client
// can't be read, or the PRs conflict in the client's own files).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compiledClient, sizeOf, judgeClientSize, judgePlannedTrain, parseCap, CAP_FILE } from "./client-size.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const stop = why => { console.error(`client cap: ${why}`); process.exit(2); };
const first = e => String(e?.stderr || e?.message || e).trim().split("\n")[0];
let capText;
try { capText = readFileSync(join(root, CAP_FILE), "utf8"); } catch (e) { stop(`can't read ${CAP_FILE}: ${e?.code ?? e?.message ?? e}`); }
const cap = parseCap(capText);
if (!cap) stop(`no raw and gzip bytes in ${CAP_FILE}`);
const args = process.argv.slice(2);
let verdict;
if (args.length) {
  const prs = [...new Set(args.slice(1).map(a => a.replace(/^#/, "")))];
  if (args[0] !== "--train" || !prs.length || prs.some(n => !/^[1-9]\d*$/.test(n))) stop("usage: npm run check:client-cap -- --train <PR number>...");
  const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const ref = n => `refs/client-size/${n}`;
  try {
    git("fetch", "-q", "--no-tags", "origin", "+refs/heads/main:refs/client-size/main", ...prs.map(n => `+refs/pull/${n}/head:${ref(n)}`));
    verdict = await judgePlannedTrain({ root, base: git("rev-parse", ref("main")), members: prs.map(n => ({ name: `#${n}`, head: git("rev-parse", ref(n)) })), cap });
  } catch (e) { stop(`can't judge the train: ${first(e)}`); }
} else {
  let head;
  try { head = sizeOf(await compiledClient(root)); } catch (e) { stop(`the client doesn't build: ${first(e)}`); }
  verdict = judgeClientSize({ head, cap });
}
console.log(verdict.lines.join("\n"));
process.exit(verdict.ok ? 0 : verdict.unknown ? 2 : 1);
