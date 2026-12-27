// --only issue-triage: the Pull requests page's Issues view (docs/prs.md#issues), driven from the keyboard.
import * as fs from "node:fs/promises";
import { join } from "node:path";
import { WRITES } from "../issue-fixture.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["issue-triage"],
  review: true,
  traits: ["prs-api"],
  init: k => { kit = k; },
  run: ({ shoot, call }) => issueTriageShots({ shoot, call }),
};

/**
 * issue-triage: example/app's open, unassigned issues (scripts/issue-fixture.mjs) at 1440 (and the script's wide pass),
 * 2560 and 390, light and dark: the view with the first issue open (its decision bar, keys and Looks like), D's
 * duplicate box, N's decision (the row stays, marked, with Undo; the next issue comes up; the toast), the keys sheet,
 * and the phone's list and issue. Each decision is undone through the RPC after its shot, so every shot starts from the
 * same queue. First Settings → Pull requests → Issue triage at 1440 and on a phone, off (the default: the queue reads
 * nothing) and then on. Checks: no horizontal overflow; nothing written while off; N reaches the fake GitHub as
 * NOT_PLANNED. Writes issue-triage.json.
 */
async function issueTriageShots({ shoot, call }) {
  const { DESKTOP, PHONE, fail, openHome, openSettingsAt, out } = kit;
  const results = [];
  const url = () => `${kit.ORIGIN.replace(/\/$/, "")}/h/${kit.SERVER_ID}/plugin/follow-up/surface/prs?param.view=issues&param.repo=example%2Fapp&param.n=${Date.now()}`;
  const visible = l => l.filter({ visible: true }).first();
  const MID = DESKTOP; const BIG = { width: 2560, height: 1440 };
  const overflow = page => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  await call("follow.pr-inbox", { fresh: true, wait: true });
  // Settings → Pull requests → Issue triage, off (its default: no tab, no reads) and then on with its settings.
  const settings = async (page, vp, on) => {
    await openSettingsAt(page, "reviewers", vp);
    const head = visible(page.getByText("Issue triage", { exact: true }));
    await head.waitFor({ timeout: 60_000 });
    await head.evaluate(el => el.scrollIntoView({ block: "start" }));
    if (on) await visible(page.getByText("Which issues")).waitFor({ timeout: 10_000 });
    await page.waitForTimeout(600);
  };
  const before = (await call("follow.issue-triage", { repo: "example/app" }));
  if (!before.off) fail("issue-triage: the feature must start off");
  for (const theme of ["light", "dark"]) for (const [device, vp] of [["1440", MID], ["phone", PHONE]]) {
    await shoot(`issue-triage-settings-off-${device}-${theme}`, vp, theme, async page => {
      await settings(page, vp, false);
      results.push({ shot: `issue-triage-settings-off-${device}-${theme}`, ok: !(await overflow(page)) });
    }, { noWide: true });
  }
  if (WRITES.length) fail("issue-triage: a GitHub write while off");
  await call("follow.set-feature", { id: "issues", on: true });
  for (const theme of ["light", "dark"]) for (const [device, vp] of [["1440", MID], ["phone", PHONE]]) {
    await shoot(`issue-triage-settings-on-${device}-${theme}`, vp, theme, async page => {
      await settings(page, vp, true);
      results.push({ shot: `issue-triage-settings-on-${device}-${theme}`, ok: !(await overflow(page)) });
    }, { noWide: true });
  }
  const open = async (page, vp) => {
    await page.setViewportSize(vp); await openHome(page); await page.goto(url());
    await visible(page.getByText("Webhook retries hammer the endpoint after a 5xx")).waitFor({ timeout: 60_000 });
    await page.waitForTimeout(700);
  };
  const reset = async () => {
    const v = await call("follow.issue-triage", { repo: "example/app", fresh: true });
    for (const r of v.decided ?? []) if (!r.undone && r.state === "done") await call("follow.issue-decide", { repo: r.repo, number: r.number, decision: r.decision, undo: true }).catch(() => undefined);
    await call("follow.issue-triage", { repo: "example/app", fresh: true });
  };
  for (const theme of ["light", "dark"]) {
    for (const [size, vp] of [["1440", MID], ["2560", BIG]]) {
      const opts = size === "2560" ? { noWide: true } : undefined;
      await shoot(`issue-triage-open-${size}-${theme}`, vp, theme, async page => {
        await open(page, vp);
        results.push({ shot: `issue-triage-open-${size}-${theme}`, ok: !(await overflow(page)) });
      }, opts);
      await shoot(`issue-triage-duplicate-${size}-${theme}`, vp, theme, async page => {
        await open(page, vp);
        await page.keyboard.press("d");
        await visible(page.getByText("Close #7418 as a duplicate of")).waitFor({ timeout: 10_000 });
        await page.waitForTimeout(400);
        results.push({ shot: `issue-triage-duplicate-${size}-${theme}`, ok: !(await overflow(page)) });
      }, opts);
      await shoot(`issue-triage-decided-${size}-${theme}`, vp, theme, async page => {
        await reset();
        await open(page, vp);
        const before = WRITES.length;
        await page.keyboard.press("n");
        await visible(page.getByText("Closed #7418 as not planned")).waitFor({ timeout: 15_000 });
        await page.waitForTimeout(600);
        const wrote = WRITES.slice(before).some(w => w.close === 7418 && w.reason === "NOT_PLANNED");
        results.push({ shot: `issue-triage-decided-${size}-${theme}`, wrote, ok: wrote && !(await overflow(page)) });
      }, opts);
      await reset();
      await shoot(`issue-triage-keys-${size}-${theme}`, vp, theme, async page => {
        await open(page, vp);
        await page.keyboard.press("s");
        await visible(page.getByText("Undo the last decision").or(page.getByText("To an agent"))).waitFor({ timeout: 10_000 });
        await page.waitForTimeout(400);
        results.push({ shot: `issue-triage-keys-${size}-${theme}`, ok: !(await overflow(page)) });
      }, opts);
    }
    await shoot(`issue-triage-phone-${theme}`, PHONE, theme, async page => {
      await open(page, PHONE);
      results.push({ shot: `issue-triage-phone-${theme}`, ok: !(await overflow(page)) });
    });
    await shoot(`issue-triage-phone-issue-${theme}`, PHONE, theme, async page => {
      await open(page, PHONE);
      await visible(page.getByText("Export to CSV drops the last row")).click();
      await visible(page.getByText("To an agent")).waitFor({ timeout: 10_000 });
      await page.waitForTimeout(400);
      results.push({ shot: `issue-triage-phone-issue-${theme}`, ok: !(await overflow(page)) });
    });
  }
  await fs.writeFile(join(out, "issue-triage.json"), JSON.stringify({ results, writes: WRITES }, null, 2));
  const bad = results.filter(r => !r.ok);
  if (bad.length) fail(`issue-triage: ${JSON.stringify(bad)}`);
}
