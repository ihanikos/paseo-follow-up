// --only finish-flow (finished workspaces leave, invariants 1148-1148.6): two workspaces whose PRs all merged and
// whose agents are idle read "Finished" and join Ready to archive beside a declared Done; the strip's "to archive"
// filter shows the header's Archive N, one press opens its confirm, and the last shot archives them (Paseo's own
// archive, no agent woken). Quiet's other rows say why each stays. Desktop and phone, light and dark. The seed's
// project folders aren't git checkouts, so the git read is clean. All data fictional. The release notes show
// `finish-confirm-1440-light`, so Today beside it has a morning's news and the Assistant's model reads as a real one.
import { drawnHeadline } from "../ui-home.mjs";
import { seedMorning } from "./assistant-frame.mjs";

let kit;
const rpc = (name, input) => ({ rpc: name, input });
const msg = text => ({ item: { type: "assistant_message", text } });
const ok = name => ({ name, status: "COMPLETED", conclusion: "SUCCESS" });
const FINISHED = [
  { key: "finish-coupons", title: "Coupon expiry", number: 9411, prompt: "ACME-514: expire unused coupon codes after 90 days.", pr: "Expire unused coupon codes" },
  { key: "finish-ledger", title: "Ledger export", number: 9412, prompt: "ACME-688: export the ledger as CSV.", pr: "Export the ledger as CSV" },
];
/** Merged too, but a task is still open: it stays in Quiet and says so. */
const STAYS = { key: "finish-invoices", title: "Invoice CSV", number: 9413, prompt: "ACME-702: send invoices as CSV.", pr: "Send invoices as CSV", task: "Tell support the CSV export is live" };

export default {
  names: ["finish-flow"],
  review: true,
  traits: ["claude-labels"],
  init: k => { kit = k; },
  pulls: () => Object.fromEntries([...FINISHED, STAYS].map(f => [f.number, { title: f.pr, state: "MERGED", author: "dana", checks: [ok("lint"), ok("test")] }])),
  states: () => [...FINISHED, STAYS].map((f, i) => ({ key: f.key, title: f.title, minute: 190 + i, prompt: f.prompt, flag: false,
    steps: [rpc("follow.enroll", { goal: f.prompt }), rpc("follow.register-pr", { repo: "example/app", number: f.number, stack: f.title }),
      ...(f.task ? [rpc("follow.obligation", { title: f.task, status: "pending" })] : []),
      msg(`Merged example/app#${f.number}.`)] })),
  run: ({ shoot, call, seeded, home }) => shots({ shoot, call, seeded, home }),
};

async function shots({ shoot, call, seeded, home }) {
  const { DESKTOP, PHONE, openHome, until } = kit;
  // Their agents' finished turns are news first (Updates): the developer reads them, then the rows are Finished.
  const agents = [...FINISHED, STAYS].map(f => seeded.workspaces.find(x => x.key === f.key)?.agentId).filter(Boolean);
  await until("two finished workspaces ready to archive", async () => {
    try {
      await call("follow.inbox-act", { action: "sign_off", agentIds: agents }).catch(() => undefined); const r = await call("follow.finish-status", {}); return FINISHED.every(f => r.workspaces.some(w => w.title === f.title && w.readyToArchive)); } catch { return false; }
  }, { tries: 600, every: 500 }).catch(async error => {
    // Say what keeps them (their stay lines) before failing.
    const r = await call("follow.finish-status", {}).catch(e => ({ error: String(e) }));
    console.error("[finish-flow]", JSON.stringify(r.workspaces?.map(w => [w.title, w.readyToArchive, w.line]) ?? r));
    throw error;
  });
  // The day's first message comes from GitHub and the workspaces alone (no source reads, no model); the morning replaces it.
  await call("follow.set-feature", { id: "compass", on: false });
  const day = await call("follow.regenerate-day", {});
  if (!["started", "running"].includes(day.state)) throw new Error(`regenerate-day answered ${day.state}`);
  let first;
  await until("the day's first message", async () => { first = await call("follow.daily-message", {}); return !first.running && !!first.message; }, { tries: 240, every: 250 });
  const morning = await seedMorning({ kit, call, home, now: Date.parse(first.message.createdAt) + 30_000 });
  const sideways = async (page, n) => { if (await page.evaluate(() => document.documentElement.scrollWidth) > page.viewportSize().width) throw new Error(`${n} scrolls sideways`); };
  const toArchive = async page => {
    await openHome(page);
    const chip = page.getByTestId("strip-archivable").filter({ visible: true }).first();
    await chip.waitFor({ timeout: 60_000 }); await chip.click();
    await page.getByTestId("follow-up-archive-all").filter({ visible: true }).first().waitFor({ timeout: 30_000 });
    for (const f of FINISHED) await page.getByText(f.title).filter({ visible: true }).first().waitFor();
    await page.waitForTimeout(400);
  };
  const confirm = async page => {
    await toArchive(page);
    await page.getByTestId("follow-up-archive-all").filter({ visible: true }).first().click();
    await page.getByTestId("follow-up-archive-all-confirm").filter({ visible: true }).first().waitFor();
    if (page.viewportSize().width >= DESKTOP.width) await page.getByText(drawnHeadline(morning.headline)).filter({ visible: true }).first().waitFor({ timeout: 30_000 });
    // A public picture never names the harness's provider.
    if (/test agent|followup-fixture/i.test(await page.evaluate(() => document.body.innerText))) throw new Error("the picture shows the fixture provider's name");
    await page.waitForTimeout(300);
  };
  const quiet = async page => {
    await openHome(page);
    // The strip's Quiet filter, then the app project's fold open.
    const chip = page.getByRole("toolbar", { name: /status/i }).getByRole("button", { name: /^Quiet, \d+/ }).filter({ visible: true }).first();
    await chip.waitFor({ timeout: 60_000 }); await chip.click();
    const fold = page.getByRole("button", { name: /^app, \d+\. Expand$/ }).filter({ visible: true }).first();
    await fold.waitFor({ timeout: 30_000 }); await fold.click();
    await page.getByText(/^Task open: Tell support/).filter({ visible: true }).first().waitFor({ timeout: 30_000 });
    await page.waitForTimeout(500);
  };
  const TALL = { width: DESKTOP.width, height: 1100 };
  for (const theme of ["light", "dark"]) {
    await shoot(`finish-ready-1440-${theme}`, DESKTOP, theme, async page => { await toArchive(page); await sideways(page, "finish-ready"); });
    await shoot(`finish-confirm-1440-${theme}`, DESKTOP, theme, async page => { await confirm(page); await sideways(page, "finish-confirm"); });
    await shoot(`finish-quiet-1440-${theme}`, TALL, theme, async page => { await page.setViewportSize(TALL); await quiet(page); });
    await shoot(`finish-ready-390-${theme}`, PHONE, theme, async page => { await page.setViewportSize(PHONE); await toArchive(page); await sideways(page, "finish-ready-390"); });
    await shoot(`finish-confirm-390-${theme}`, PHONE, theme, async page => { await page.setViewportSize(PHONE); await confirm(page); await sideways(page, "finish-confirm-390"); });
  }
  // The real thing, last: Archive N archives them through Paseo and the toast says so. Paseo can't unarchive from
  // here, so no wide copy (invariant 301).
  await shoot("finish-archived-1440-dark", DESKTOP, "dark", async page => {
    await confirm(page);
    await page.getByTestId("follow-up-archive-all-go").filter({ visible: true }).first().click();
    await page.getByText(/^Archived \d+ workspaces?/).filter({ visible: true }).first().waitFor({ timeout: 90_000 });
    await page.waitForTimeout(500);
  }, { noWide: true });
}
