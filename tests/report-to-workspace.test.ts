import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir } from "./support/store-temp-dir";
import { workspace } from "./fixtures";
import type { State } from "../shared/model";
import { deliverLocalReport, reportDestinationView, reportTarget, REPORT_PRIVATE_LINE } from "../server/report-local";
import { messageText, tasksFor } from "../server/tasks";
import { localFingerprint, Reporter, type LocalReport } from "../server/report-issue";
import { followUpReportConfig, reportPrompt } from "../server/report-issue-adapter";
import { workspaceText, REPORT_LINE } from "../shared/agent-text.mjs";

/**
 * Reports to a workspace on this host (invariants 470 and 471; 2026-12-14, the developer: their agents' Follow-up
 * reports should land in their own Follow-up dev workspace, not on GitHub). Settings → General → Help names the
 * workspace (`reportWorkspaceId`); with one set, report_issue's last step adds a private task there whose message goes
 * to its main agent through the normal batch path, and a repeat of the same bug adds an occurrence to the open task.
 */
const NOW = Date.parse("2026-12-14T09:30:00Z");
const dev = () => workspace({ id: "ws-dev", title: "Plugin lab", mainAgentId: "agent-lab", prs: [], enable_auto_sends: true });
const other = () => workspace({ id: "ws-shop", title: "Shop checkout", mainAgentId: "agent-shop", prs: [] });
const state = (patch: Partial<State> = {}): State => ({ workspaces: [dev(), other()], ...patch } as unknown as State);

function world(s: State) {
  let current = s;
  const nudged: string[] = [];
  return {
    get state() { return current; },
    nudged,
    deps: (dir: string) => ({
      dir, now: () => NOW, nudge: (id: string) => { nudged.push(id); },
      snapshot: async () => structuredClone(current),
      mutateWorkspace: async <R>(id: string, fn: (w: State["workspaces"][number]) => R) => { const next = structuredClone(current); const out = fn(next.workspaces.find(w => w.id === id)!); current = next; return out; },
    }),
  };
}

const report = (over: Partial<LocalReport> = {}): LocalReport => ({
  caller: "agent-shop", kind: "bug", title: "Send stays queued after a reload",
  fields: { title: "Send stays queued after a reload", what_happened: "Send on acme-shop/cart#41 did nothing.", steps: ["Reload", "Press Send"], expected: "It sends.", actual: "It stays queued." },
  fingerprint: localFingerprint("bug", "Send stays queued after a reload"),
  diagnostics: { sections: [{ title: "Versions and install", level: "versions", rows: [["Follow-up", "9.1.0-beta.3"]] }], logs: ["08:14:02 warn send push failed for acme-shop/cart#41"] },
  subject: { id: "ws-shop", local: { title: "Shop checkout" }, section: { title: "This workspace", level: "state", rows: [["Status", "working"]] } },
  screenshots: [{ path: "/tmp/fixture-toast.png", description: "the toast" }],
  ...over,
});

type T = { after(fn: () => Promise<void> | void): void };
const withDir = (fn: (dir: string) => Promise<void>) => async (t: T) => fn(await tempDir(t, "report-local-"));

test("report-to-workspace (470): the target is the followed, unarchived workspace the setting names; anything else is GitHub", () => {
  assert.equal(reportTarget(state()), null, "nothing set: GitHub");
  assert.deepEqual(reportTarget(state({ reportWorkspaceId: "ws-dev" }))?.label, "Plugin lab");
  const archived = state({ reportWorkspaceId: "ws-dev" }); archived.workspaces[0].archived = true;
  assert.equal(reportTarget(archived), null);
  const unfollowed = state({ reportWorkspaceId: "ws-dev" }); unfollowed.workspaces[0].enable_tracking = false;
  assert.equal(reportTarget(unfollowed), null);
  assert.equal(reportTarget(state({ reportWorkspaceId: "ws-gone" })), null);
});

test("report-to-workspace (470): the setting's view lists followed workspaces and says when the chosen one is gone", () => {
  const v = reportDestinationView(state({ reportWorkspaceId: "ws-gone" }));
  assert.deepEqual(v.workspaces.map(w => w.id), ["ws-dev", "ws-shop"]);
  assert.equal(v.workspaceId, "ws-gone");
  assert.equal(v.available, false, "a workspace no longer followed or archived reads as GitHub, and Settings says why");
  assert.equal(reportDestinationView(state()).workspaceId, null);
});

test("report-to-workspace (470): a delivery is a private task in the workspace with a now trigger, its full record in a local file", withDir(async dir => {
  const w = world(state({ reportWorkspaceId: "ws-dev" }));
  const out = await deliverLocalReport(w.deps(dir), report());
  assert.deepEqual({ where: out.where, repeat: out.repeat, occurrences: out.occurrences }, { where: "Plugin lab", repeat: false, occurrences: 1 });
  const lab = w.state.workspaces.find(x => x.id === "ws-dev")!;
  assert.equal(w.state.workspaces.find(x => x.id === "ws-shop")!.obligations.length, 0, "never the reporting workspace");
  const task = lab.obligations.find(o => o.id === out.id)!;
  assert.match(task.title, /^Private bug report: Send stays queued after a reload$/);
  assert.equal(task.status, "pending");
  assert.equal(task.enable_follow_up, true);
  assert.equal(task.trigger?.event, "now");
  assert.ok(task.note!.includes(REPORT_PRIVATE_LINE));
  assert.ok(task.note!.length <= 2000);
  const file = await readFile(task.report!.file, "utf8");
  for (const must of ["acme-shop/cart#41", "It stays queued.", "9.1.0-beta.3", "08:14:02 warn", "\"title\": \"Shop checkout\"", "/tmp/fixture-toast.png", REPORT_PRIVATE_LINE]) assert.ok(file.includes(must), must);
  assert.ok(task.report!.file.startsWith(join(dir, "reports", "local")));
  assert.deepEqual(w.nudged, ["ws-dev"], "the engine looks at it now: the batch goes out through the normal path");
}));

test("report-to-workspace (470): the batch to the main agent carries the task, the file and the privacy rule", withDir(async dir => {
  const w = world(state({ reportWorkspaceId: "ws-dev" }));
  const out = await deliverLocalReport(w.deps(dir), report());
  const lab = w.state.workspaces.find(x => x.id === "ws-dev")!;
  const tasks = tasksFor(lab, NOW).filter(t => t.kind === "obligation");
  assert.deepEqual(tasks.map(t => t.target), [out.id], "ready at once: it joins the next message");
  const text = messageText(lab, { tasks });
  assert.match(text, /Private bug report: Send stays queued after a reload/);
  assert.ok(text.includes(lab.obligations[0].report!.file));
  assert.ok(text.includes(REPORT_PRIVATE_LINE));
}));

test("report-to-workspace (471): the same bug again adds an occurrence to the open task, sends nothing new; a finished one gets a new task", withDir(async dir => {
  const w = world(state({ reportWorkspaceId: "ws-dev" }));
  const first = await deliverLocalReport(w.deps(dir), report());
  const before = tasksFor(w.state.workspaces[0], NOW).find(t => t.target === first.id)!.fingerprint;
  const again = await deliverLocalReport(w.deps(dir), report({ caller: "agent-other", fields: { ...report().fields, actual: "Still queued after two reloads." } }));
  assert.deepEqual({ id: again.id, repeat: again.repeat, occurrences: again.occurrences }, { id: first.id, repeat: true, occurrences: 2 });
  const lab = w.state.workspaces[0];
  assert.equal(lab.obligations.length, 1);
  assert.equal(tasksFor(lab, NOW).find(t => t.target === first.id)!.fingerprint, before, "same fingerprint: no second message for the same task");
  const file = await readFile(lab.obligations[0].report!.file, "utf8");
  assert.match(file, /## Occurrence 2/);
  assert.ok(file.includes("Still queued after two reloads."));
  assert.match(lab.obligations[0].note!, /2 times/);
  lab.obligations[0].status = "done"; lab.obligations[0].evidence = "Fixed in a fixture.";
  const third = await deliverLocalReport(w.deps(dir), report());
  assert.notEqual(third.id, first.id);
  assert.equal(third.repeat, false);
}));

test("report-to-workspace: a target that went away refuses the delivery with why", withDir(async dir => {
  const w = world(state({ reportWorkspaceId: "ws-gone" }));
  await assert.rejects(deliverLocalReport(w.deps(dir), report()), /no longer followed|archived|isn't/);
}));

test("report-to-workspace: Follow-up's report config sends local when set, and report_issue never touches GitHub", withDir(async dir => {
  const w = world(state({ reportWorkspaceId: "ws-dev" }));
  const calls: string[] = [];
  const config = followUpReportConfig({
    github: { send: async (_repo: string, method: string, path: string) => { calls.push(`${method} ${path}`); return { status: 404, data: {} }; } } as never,
    updates: async () => { throw new Error("no"); }, call: async () => null, snapshot: () => w.deps(dir).snapshot(), resources: () => ({ level: "normal" }) as never,
    serverInfo: async () => null, logs: { recent: () => [] } as never, toolTransport: () => "native", startedAt: NOW, now: () => NOW,
    local: w.deps(dir),
  });
  const r = new Reporter(config);
  const p = await r.run("agent-shop", { kind: "bug", summary: "Send stays queued" }) as Record<string, unknown>;
  assert.equal(p.deliversTo, "Plugin lab");
  const out = await r.run("agent-shop", { kind: "bug", fields: report().fields }) as Record<string, unknown>;
  assert.equal(out.delivered, true);
  assert.deepEqual(calls, [], "nothing leaves the machine");
  assert.equal(w.state.workspaces[0].obligations.length, 1);
}));

test("report-to-workspace: the report agent's prompt for a local destination asks for no yes", () => {
  assert.match(reportPrompt("bug", "Send fails", null, null, { session: true, local: true }), /not GitHub/);
  assert.match(reportPrompt("bug", "Send fails", null, null, { session: true }), /only after my yes/);
});

test("report-to-workspace: the agent instructions carry one sentence: report plugin bugs with the plugin's report tool, never gh issue create", () => {
  assert.match(REPORT_LINE, /report_issue/);
  assert.match(REPORT_LINE, /never gh issue create/);
  assert.equal(REPORT_LINE.split(/(?<=\.) /).length, 1, "one sentence");
  for (const contributor of [false, true]) {
    const text = workspaceText({ contributor, native: true, clientEntry: "/x/client.js", bridge: "/x/mcp.mjs" });
    assert.equal(text.split(REPORT_LINE).length - 1, 1, `once for ${contributor ? "a contributor" : "the main agent"}`);
  }
});

test("report-to-workspace (470): with a workspace set, the sheet, Help and the toast never show the GitHub wording", async () => {
  const { placeLine, sentLine, reportHint, deliveredToast, aboutLine, ABOUT_LINE } = await import("../shared/report-send");
  // The subject chip: a local report carries the subject's whole local view (deliverLocalReport writes it to the file),
  // so local mode says so instead of "the issue … never titles or text" (invariant 154 is about public issues).
  assert.doesNotMatch(aboutLine("Plugin lab"), /\bissue\b|never titles/i);
  assert.equal(aboutLine("Plugin lab"), "The report includes everything about this workspace, titles and text too.");
  assert.doesNotMatch(aboutLine("Plugin lab"), /local view/i, "no internal terms in the UI");
  assert.equal(aboutLine(null), ABOUT_LINE);
  const github = /GitHub|after your yes|before filing|files only|posts only|redact/i;
  const local = [placeLine("Shop checkout", "Plugin lab"), sentLine("Plugin lab"), reportHint("Plugin lab"), deliveredToast("Plugin lab", "Snooze resets")];
  for (const line of local) { assert.doesNotMatch(line, github, line); }
  assert.ok(local.slice(0, 3).every(line => line.includes("Plugin lab")), "each local line names the workspace");
  assert.equal(deliveredToast("Plugin lab", "Snooze resets"), "Sent to Plugin lab: Snooze resets");
  // GitHub mode keeps its words.
  assert.match(placeLine("Shop checkout", null), /after your yes/);
  assert.match(sentLine(null), /after your yes/);
  assert.match(reportHint(null), /before filing it/);
  // The client draws these lines only through those helpers, so a new surface can't hard-code the GitHub words.
  for (const file of ["client/report-issue.tsx", "client/settings.tsx"]) {
    const src = await readFile(join(import.meta.dirname, "..", file), "utf8");
    assert.doesNotMatch(src, /after your yes|before filing it|Sent to \$\{o\.where|\{ABOUT_LINE\}/, `${file} hard-codes report wording`);
  }
});

test("report-to-workspace: the delivery names the workspace by its title, which the toast and the tool result show", () => {
  assert.equal(reportTarget(state({ reportWorkspaceId: "ws-dev" }))?.label, "Plugin lab");
});
