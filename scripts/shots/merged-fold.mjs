// --only merged-fold (finished-prs-fold): the Pull requests section with merged stacks whose deploy is unknown or still
// to come, folded and opened, on desktop and phone, and the new view's All pull requests. Every name is invented.
import * as fs from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;
const rpc = (name, input) => ({ rpc: name, input });
const msg = text => ({ item: { type: "assistant_message", text } });
const DEPLOY = { gcpProject: "acme-prod", serviceLabel: "rollout-group=app", servicePrefix: "acme-service-app-", roles: ["web"], registry: "us-central1-docker.pkg.dev", imagePath: "acme-prod/acme-docker", images: ["prod-app-web"] };
const MIXED = "Billing reports", DONE = "Rounding fixes", LONE = "Statement emails";
const PROMPT = { [MIXED]: "APP-240: monthly billing reports, with a CSV export.", [DONE]: "APP-241: round invoice totals the same way everywhere.", [LONE]: "APP-242: email monthly statements to account owners." };
/** [number, title, state, stack, parent, waits for its deploy]. A merge commit that isn't a full hash reads "unknown". */
const PRS = [
  [321, "Read ledger rows in pages", "MERGED", "Ledger reader"], [322, "Group ledger rows by month", "MERGED", "Ledger reader", 321], [323, "Cache monthly totals", "MERGED", "Ledger reader", 322], [324, "Drop the old ledger reader", "MERGED", "Ledger reader", 323],
  [331, "Add the report schema", "MERGED", "Report export"], [332, "Write reports to CSV", "MERGED", "Report export", 331, true], [333, "Email the report link", "OPEN", "Report export", 332], [334, "Let teams pick the send day", "OPEN", "Report export", 333],
  [341, "Sign report links", "MERGED", "Signed links", null, true], [342, "Expire report links after a week", "MERGED", "Signed links", 341, true],
  [351, "Round totals half to even", "MERGED", "Invoice rounding"], [352, "Round tax lines the same way", "MERGED", "Invoice rounding", 351], [353, "Backfill rounded totals", "MERGED", "Invoice rounding", 352],
  [361, "Add the statement template", "MERGED", "Statement emails"], [362, "Send statements on the first", "OPEN", "Statement emails", 361],
  [363, "Fix the sender address", "MERGED", "Sender address"], [364, "Log bounced emails", "MERGED", "Bounce log", null, true], [365, "Let owners opt out", "OPEN", "Opt out"],
];
const register = (from, to) => PRS.filter(p => p[0] >= from && p[0] <= to).map(([number, , , stack, parentNumber]) => rpc("follow.register-pr", { repo: "example/app", number, stack, ...(parentNumber ? { parentNumber } : {}) }));

export default {
  names: ["merged-fold"],
  review: true,
  init: k => { kit = k; },
  states: () => [
    { key: "mf-mixed", title: MIXED, minute: 191, prompt: PROMPT[MIXED], flag: false, steps: [rpc("follow.enroll", { goal: "APP-240 Monthly billing reports" }), ...register(321, 342), msg("The reader and signed links merged. #333 and #334 are in review.")] },
    { key: "mf-done", title: DONE, minute: 192, prompt: PROMPT[DONE], flag: false, steps: [rpc("follow.enroll", { goal: "APP-241 Invoice rounding" }), ...register(351, 353), msg("All three rounding fixes merged.")] },
    { key: "mf-lone", title: LONE, minute: 193, prompt: PROMPT[LONE], flag: false, steps: [rpc("follow.enroll", { goal: "APP-242 Statement emails" }), ...register(361, 365), msg("The template, sender address and bounce log merged. #362 and #365 are in review.")] },
  ],
  pulls: () => Object.fromEntries(PRS.map(([n, title, state, , parent, waits]) => [n, { title, state, author: "dana", ...(parent ? { base: `branch-${parent}` } : {}), ...(waits ? { merge: `${n}`.padStart(40, "a") } : {}), reviewers: ["ravi"],
    checks: ["test", "lint"].map(name => ({ name, status: "COMPLETED", conclusion: "SUCCESS" })) }])),
  env: production,
  run: ({ shoot, call, seeded }) => shots({ shoot, call, seeded }),
};

/** A fake production (Cloud Run and its image registry) that serves a commit older than every merge here. */
async function production({ bin }) {
  await fs.writeFile(join(bin, "gcloud"), "#!/bin/sh\necho fake-token\n"); await fs.chmod(join(bin, "gcloud"), 0o700);
  const ready = [{ type: "Ready", status: "True" }];
  const server = createServer((req, res) => {
    const path = new URL(req.url, "http://x").pathname;
    const body = path.includes("/manifests/") ? { config: { digest: `sha256:${"3".repeat(64)}` } }
      : path.startsWith("/v2/") ? { config: { Labels: { "org.opencontainers.image.revision": "b".repeat(40) } } }
      : path.endsWith("/services") ? { items: [{ metadata: { name: "acme-service-app-web-x", labels: { "cloud.googleapis.com/location": "us-central1" } }, status: { conditions: ready, traffic: [{ revisionName: "web-r1", percent: 100 }] } }] }
      : { spec: { containers: [{ name: "app", image: `us-central1-docker.pkg.dev/acme-prod/acme-docker/prod-app-web@sha256:${"1".repeat(64)}` }] }, status: { conditions: ready } };
    res.setHeader("content-type", "application/json"); res.end(JSON.stringify(body));
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done)); server.unref();
  const url = `http://127.0.0.1:${server.address().port}`;
  return { FOLLOW_UP_CLOUD_RUN_API: url, FOLLOW_UP_DEPLOY_REGISTRY: url };
}

async function shots({ shoot: shootAny, call, seeded }) {
  const { openChat, openHome, settle, until, actPlanned, BASE, VIEW } = kit;
  const { openHomeRow } = await import("../ui-home.mjs");
  // MF_BEFORE: the same fixture on a build from before the fold (no fold to wait for or open).
  const before = !!process.env.MF_BEFORE;
  // The page's clock runs a little ahead of the daemon's, or a deploy read would be from its future and count as old.
  const shoot = async (name, vp, theme, drive) => (!process.env.MF_LONE_BEFORE || name.includes("-lone-")) && shootAny(name, vp, theme, async page => { await page.clock.setFixedTime(BASE + VIEW + 30_000); return drive(page); }, { init: () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } } });
  await call("follow.set-pr-workflow", { repo: "example/app", deploy: DEPLOY });
  const mixed = seeded.workspaces.find(w => w.key === "mf-mixed"), done = seeded.workspaces.find(w => w.key === "mf-done"), lone = seeded.workspaces.find(w => w.key === "mf-lone");
  const fresh = async () => {
    for (const w of [mixed, done, lone]) await call("follow.refresh", { workspaceId: w.workspaceId }).catch(() => {});
    await until("the deploy check read every merge", async () => {
      const prs = (await call("follow.get", { workspaceId: mixed.workspaceId })).workspace.prs;
      const single = (await call("follow.get", { workspaceId: lone.workspaceId })).workspace.prs.find(p => p.number === 364);
      return single?.snapshot?.deployment?.state === "pending" && prs.filter(p => p.snapshot?.deployment?.state === "pending").length === 3 && prs.filter(p => p.snapshot?.deployment?.state === "unknown").length === 5;
    }, { tries: 60, every: 1000 });
  };
  const PANEL = { width: 1280, height: 1000 }, PHONE = { width: 420, height: 900 }, WIDE = { width: 1600, height: 1000 };
  const open = async (page, vp, title) => {
    await fresh();
    if (vp === PANEL) { await page.setViewportSize(vp); await openChat(page, title, PROMPT[title]); await page.getByRole("button", { name: "Follow-up", exact: true }).last().click(); }
    else { await openHome(page); await page.setViewportSize(vp); await openHomeRow(page, title); }
    const card = page.getByRole("button", { name: /^Pull requests(,|$)/ }).filter({ visible: true }).first();
    await card.waitFor({ timeout: 90_000 }); await settle(page);
    await card.evaluate(el => el.scrollIntoView({ block: "start" })); await page.waitForTimeout(400);
  };
  const press = async (page, name) => { const row = page.getByRole("button", { name }).filter({ visible: true }).first(); await row.waitFor({ timeout: 30_000 }); await row.click(); await page.waitForTimeout(400); };
  const sees = (page, text) => page.getByText(text).filter({ visible: true }).first().waitFor({ timeout: 30_000 });
  for (const [size, vp] of [["panel-1280", PANEL], ["phone-420", PHONE]]) {
    await shoot(`mf-mixed-folded-${size}`, vp, "light", async page => {
      await open(page, vp, MIXED);
      if (before) return;
      await sees(page, "2 settled stacks · 6 PRs · 2 not deployed yet"); await sees(page, "2 more merged · 1 not deployed yet");
      if (await page.getByText("Ledger reader", { exact: true }).filter({ visible: true }).count()) throw new Error("merged-fold: a merged stack is in the open list");
    });
    if (before) continue;
    await shoot(`mf-mixed-opened-${size}`, vp, "light", async page => {
      await open(page, vp, MIXED); await press(page, /2 merged PRs.* in Report export$/); await press(page, /2 settled stacks · /); await sees(page, "Ledger reader");
    });
  }
  await shoot("mf-done-panel-1280", PANEL, "light", async page => { await open(page, PANEL, DONE); if (!before) await sees(page, "1 settled stack · 3 PRs"); });
  // The new workspace view's All pull requests: it folds by the same rule.
  await actPlanned(call, mixed.agentId, "set_display", { values: { enable_workspace_view_beta: true } });
  try {
    await shoot("mf-new-view-1600", WIDE, "light", async page => {
      await fresh(); await openHome(page); await page.setViewportSize(WIDE); await openHomeRow(page, MIXED);
      await press(page, /^(See all pull requests|All pull requests, in the reader)/); await sees(page, before ? "Ledger reader" : "2 merged · 1 not deployed yet");
    });
    // Merged PRs outside a stack: behind one toggle at the end. MF_LONE_BEFORE: only these, on a build where each has its own row.
    const loneBefore = before || !!process.env.MF_LONE_BEFORE, toggle = "2 merged outside a stack · 1 not deployed yet";
    for (const [size, vp] of [["1600", WIDE], ["phone-420", PHONE]]) for (const opened of loneBefore ? [false] : [false, true]) {
      await shoot(`mf-new-view-lone-${opened ? "opened" : "folded"}-${size}`, vp, "light", async page => {
        await fresh(); await openHome(page); await page.setViewportSize(vp); await openHomeRow(page, LONE);
        await press(page, /^(See all pull requests|All pull requests, in the reader)/); await sees(page, "Let owners opt out");
        if (loneBefore) return sees(page, "Log bounced emails");
        await sees(page, toggle);
        if (await page.getByText("Log bounced emails", { exact: true }).filter({ visible: true }).count()) throw new Error("merged-fold: a merged PR outside a stack is in the open list");
        if (opened) { await press(page, toggle); await sees(page, "Log bounced emails"); }
      });
    }
  } finally { await actPlanned(call, mixed.agentId, "set_display", { values: { enable_workspace_view_beta: false } }); }
}
