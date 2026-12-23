import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Invariant a-map-by-id-forgets-what-is-gone. The worker runs for days, so a Map or Set it keeps (a class field, a
 * module's constant, one made in index.server.ts's worker) needs something that removes entries. One that only ever
 * adds is listed here with what bounds it, or as a gap still open. A new one fails until it does either.
 *
 * What this can't see: a map whose `delete` runs only in some cases (TurnTimeline's turn reads, 2026-12-22, were deleted
 * only when the same agent was read again). A map keyed by agent, workspace or PR needs its own come-and-go test.
 */
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const FEW = "bounded: ";
const GAP = "gap: ";
const KNOWN: Record<string, string> = {
  "server/about.ts found": `${GAP}workspaces`,
  "server/codex-hooks.ts homes": `${FEW}one per Codex home`,
  "server/context-requests.ts lastTurnEnd": `${GAP}agents, one number each`,
  "server/daemon.ts originCache": `${GAP}checkout paths, one short text each`,
  "server/daemon.ts workspaceCwds": `${GAP}workspaces`,
  "server/daemon.ts labels": `${GAP}workspaces, one flag each`,
  "server/daily-message.ts delivered": `${FEW}one short text a day`,
  "server/directory.ts looked": `${GAP}agents, one id each`,
  "server/engine.ts observedPass": `${GAP}workspaces, each with its last whole state`,
  "server/engine.ts followChoices": `${GAP}workspaces, one number each`,
  "server/github-usage.ts times": `${FEW}one per kind of request`,
  "server/github.ts ruleCache": `${FEW}one per repository and branch`,
  "server/github.ts readAt": `${GAP}PRs, one number each`,
  "server/github.ts budgets": `${FEW}one per account`,
  "server/github.ts counters": `${FEW}one per account`,
  "server/github.ts fullSpent": `${FEW}one per owner`,
  "server/github.ts perPr": `${FEW}one per owner`,
  "server/github.ts last": `${GAP}PRs, each with its last status`,
  "server/github.ts prints": `${GAP}PRs, each with its status as text`,
  "server/github.ts changedAt": `${GAP}PRs, one number each`,
  "server/github.ts seenAt": `${GAP}PRs, one number each`,
  "server/gitlab-hosts.ts known": `${FEW}one per host`,
  "server/gitlab-review.ts versions": `${FEW}one per host`,
  "server/gitlab-review.ts users": `${FEW}one per host`,
  "server/gitlab.ts last": `${GAP}merge requests, each with its last status`,
  "server/gitlab.ts readAt": `${GAP}merge requests, one number each`,
  "server/gitlab.ts changedAt": `${GAP}merge requests, one number each`,
  "server/gitlab.ts seenAt": `${GAP}merge requests, one number each`,
  "server/gitlab.ts prints": `${GAP}merge requests, each with its status as text`,
  "server/gitlab.ts full": `${GAP}merge requests, each with its threads and jobs`,
  "server/gitlab.ts users": `${FEW}one per host`,
  "server/gitlab.ts access": `${FEW}one per repository`,
  "server/inbox.ts hints": `${GAP}agents`,
  "server/inbox.ts sealedBriefs": `${GAP}agents, one id each`,
  "server/issue-triage.ts cache": `${FEW}one per search shown`,
  "server/job-runs.ts jobs": `${FEW}one per kind of job`,
  "server/landed-closes.ts readAt": `${GAP}PRs, one number each`,
  "server/message-queue.ts channels": `${FEW}one per kind of message`,
  "server/message-queue.ts lastEnqueue": `${GAP}message keys, one number each`,
  "server/message-queue.ts sentAt": `${GAP}agents, one number each`,
  "server/pr-inbox.ts bodies": `${GAP}merge requests, each with its description`,
  "server/pr-inbox.ts claims": `${GAP}PRs acted on, one id each`,
  "server/pr-inbox.ts merged": `${GAP}PRs known merged, one time each`,
  "server/pr-workflow.ts detected": `${FEW}one per repository`,
  "server/report-issue/redact.ts counts": `${FEW}one per kind of replacement`,
  "server/source-setup.ts used": `${FEW}one per sign-in link used`,
  "server/workspace-state.ts writtenAt": `${GAP}workspaces, one number each`,
  "index.server.ts startedTurns": `${GAP}agents, one id each`,
  "index.server.ts turnStartedAt": `${GAP}agents, one number each`,
  "index.server.ts baseCache": `${FEW}one per project`,
  "index.server.ts handlers": `${FEW}one per RPC`,
  "index.server.ts usageSeen": `${FEW}one per period`,
};

/** The long-lived Maps and Sets of one file that start empty, get entries, and never lose one. */
export function onlyAdds(file: string, text: string): string[] {
  const out: string[] = [];
  for (const line of text.split("\n")) {
    const field = /^ {2}(?:(?:private|protected|public|readonly|static) )*(\w+)(?:: [^=]+)? = new (?:Map|Set)\b.*\(\);/.exec(line);
    const constant = /^(?:export )?(?:const|let) (\w+)(?:: [^=]+)? = new (?:Map|Set)\b.*\(\);/.exec(line);
    const worker = file === "index.server.ts" ? /^ {2}(?:const|let) (\w+)(?:: [^=]+)? = new (?:Map|Set)\b.*\(\);/.exec(line) : null;
    const name = (field ?? constant ?? worker)?.[1];
    if (!name) continue;
    const it = field ? `this\\.${name}` : `(?<!\\.)\\b${name}`;
    const has = (use: string) => new RegExp(`${it}\\??${use}`).test(text);
    if (has("\\.(?:set|add)\\(") && !has("\\.(?:delete|clear)\\(") && !new RegExp(`^(?!.*(?:private|const|let) ).*${it} = `, "m").test(text)) out.push(`${file} ${name}`);
  }
  return out;
}

test("a-map-by-id-forgets-what-is-gone: a map the worker keeps loses entries, or says what bounds it", () => {
  const files = ["index.server.ts", ...readdirSync(join(ROOT, "server"), { recursive: true }).map(f => `server/${f}`).filter(f => f.endsWith(".ts")).sort()];
  const found = files.flatMap(f => onlyAdds(f, readFileSync(join(ROOT, f), "utf8")));
  assert.deepEqual(found.filter(x => !(x in KNOWN)), [], "only ever adds entries: remove those of agents, workspaces and PRs that are gone, or say in KNOWN what bounds it");
  assert.deepEqual(Object.keys(KNOWN).filter(x => !found.includes(x)), [], "no longer only adds (or is gone): take it out of KNOWN");
});

test("a-map-by-id-forgets-what-is-gone: the check sees a map that only adds, and not one that also removes", () => {
  const field = (more: string) => `class A {\n  private seen = new Map<string, number>();\n  add(id: string) { this.seen.set(id, 1); }\n${more}}\n`;
  assert.deepEqual(onlyAdds("server/a.ts", field("")), ["server/a.ts seen"]);
  assert.deepEqual(onlyAdds("server/a.ts", field("  drop(id: string) { this.seen.delete(id); }\n")), []);
  assert.deepEqual(onlyAdds("server/a.ts", field("  reset() { this.seen = new Map(); }\n")), []);
  assert.deepEqual(onlyAdds("server/a.ts", "const seen = new Set<string>();\nexport const add = (id: string) => seen.add(id);\n"), ["server/a.ts seen"]);
});
