// The sources invite is a suggestion (2026-12-09 review of #646): its row sits LAST in Needs you, and no number counts
// it. The render had Needs you 3 and the sidebar badge 3 beside the panel's "Catch up on 2"; every count now says 2.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { countedAlerts, isInvite, INVITE_KEY, INVITE_TITLE } from "../shared/source-setup";
import { listEntries } from "../shared/list-entries";
import { buildHome, homeCounts, raisedLeads } from "../shared/home";

const alert = (source: string, key: string, title: string) => ({ source, key, title, severity: "warning" });
const invite = alert("follow-up", INVITE_KEY, INVITE_TITLE);
const others = [alert("guard", "disk", "Disk almost full"), alert("approvals", "a1", "Install a package")];
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const shape = (model: unknown, extra: object = {}) => listEntries({ model: model as never, closed: new Set(), openProjects: new Set(), pages: {}, results: null, hits: null, filter: null, overseer: false, touch: false, afterNeeds: false, ...extra })
  .map(e => e.type === "header" ? `header:${e.group}:${e.count}` : e.type);

test("the invite counts nowhere: every count agrees with the invite showing", () => {
  assert.ok(isInvite(invite) && !others.some(isInvite));
  const alerts = [...others, invite];
  assert.deepEqual(countedAlerts(alerts), others);
  // Home's and the sidebar's model (client/home-data.ts), the strip and badge (homeCounts), the day's ground (raisedLeads).
  const model = buildHome({ rows: [], tracked: [], paseo: [], now: Date.now(), raised: countedAlerts(alerts).length });
  assert.equal(homeCounts(model).needs, 2, "Needs you, the strip and the sidebar badge");
  assert.equal(raisedLeads(countedAlerts(alerts), []).length, 2, "the daily message's Catch up");
  assert.deepEqual(shape(model, { suggested: true }), ["header:needs:2", "raised", "suggested"], "the header says 2; the invite is drawn last");
});

test("the invite alone makes Needs you, with no number; a search or a closed group hides it", () => {
  const model = buildHome({ rows: [], tracked: [], paseo: [], now: Date.now(), raised: 0 });
  // Nothing else on the list: the first-run line still follows (the invite is a suggestion, not something followed).
  // Its header has no number: "Needs you 0" over a row reads wrong (the strip and badge show nothing, as for 0).
  assert.deepEqual(shape(model, { suggested: true }), ["header:needs:null", "suggested", "empty"]);
  assert.equal(homeCounts(model).needs, 0);
  const list = read("client/home-list.tsx");
  assert.match(list, /\{count !== null && <Text[^>]*>\{count\}<\/Text>\}/, "the header draws no number for null");
  assert.match(list, /\$\{count === null \? "" : `, \$\{count\}`\}/, "and its label says none");
  assert.ok(!shape(model, { suggested: true, filter: "needs" }).includes("label"), "Needs you's filter doesn't read empty with the invite in it");
  assert.deepEqual(shape({ groups: [], needs: 0, byKey: new Map(), hold: null, raised: 1 }, { suggested: true, closed: new Set(["needs"]) }), ["header:needs:1"]);
});

test("every surface counts countedAlerts and draws the invite in the suggested slot, last", () => {
  assert.match(read("client/home-data.ts"), /extras\.queue\(\)\.needs\.length \+ countedAlerts\(extras\.alerts\(\)\)\.length/);
  const server = read("index.server.ts");
  assert.match(server, /raisedLeads\(countedAlerts\(home\)/);
  assert.match(server, /homeRows = async \(\) => \[\.\.\.agentApprovals\.rows\(\), \.\.\.await stillNeededRows\(\)\.catch\(\(\) => \[\]\), \.\.\.await archiveReviewRows\(\)\.catch\(\(\) => \[\]\), \.\.\.await alerts\.homeRows\(\), \.\.\.await deployHealth\.row\(\)[^\n]*, \.\.\.await sourcesInvite\(\)/, "the invite is the last Home-level row");
  for (const f of ["client/home.tsx", "client/sidebar-view.tsx"]) {
    const src = read(f);
    assert.match(src, /raised=\{<(?:><)?AlertRows[^>]*alerts=\{drawnAlerts\(alerts\)\}/, `${f}: raised rows leave the invite out`);
    assert.match(src, /const last = lastAlerts\(alerts\);[^]*suggested=\{last\.length \? <AlertRows[^>]*alerts=\{last\}/, `${f}: the invite in the suggested slot`);
  }
});

test("the panel's Connect button shows only when no invite row does", () => {
  const panel = read("client/overseer-panel.tsx");
  assert.match(panel, /inviteShows = useSyncExternalStore\(extras\.subscribe, \(\) => !!extras\.alerts\?\.\(\)\.some\(isInvite\)/);
  assert.match(panel, /onSetup=\{inviteShows \? undefined : /);
});
