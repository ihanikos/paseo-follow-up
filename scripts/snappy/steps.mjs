// Audit steps: [label, act(page, h), done(page, cap, h)?]. Each surface opens once; steps run in order on that page.
// A surface whose steps change the server lists the workspaces they change in `keep` (put back before every surface
// pass), or says in `once` why it can't be put back (measured in the first latency pass only).
const clickTopish = async (page, loc) => { for (const el of await loc.all()) if (await el.isVisible()) { try { await el.click({ timeout: 3000 }); return; } catch {} } throw new Error("no clickable copy"); };
const v = l => l.filter({ visible: true }).first();
const btn = (page, name) => v(page.getByRole("button", { name }));
const item = (page, name) => v(page.getByRole("menuitem", { name }));
const homeDisplay = async page => { for (const b of await page.getByRole("button", { name: /^Display: / }).all()) if (await b.isVisible() && !await b.evaluate(e => !!e.closest('[data-testid="plugin-sidebar-view"]'))) return b; throw new Error("no Home Display button"); };
const rowEl = (page, title) => v(page.locator(`[id^="follow-up-row-"][aria-label^="${title}"]`));
const rowMenu = async (page, title) => { await rowEl(page, title).click({ button: "right", position: { x: 60, y: 12 } }); };
const prsUrl = kit => `${kit.ORIGIN.replace(/\/$/, "")}/h/${kit.SERVER_ID}/plugin/follow-up/surface/prs?param.n=${Date.now()}`;
const starOf = (page, title) => rowEl(page, title).getByTestId("follow-up-important");
const switchState = async (page, idx) => (await page.getByRole("switch").filter({ visible: true }).nth(idx).getAttribute("aria-checked"));
const flipped = idx => async (page, cap) => {
  // done when the switch's aria-checked differs from what it was before the click (stored on window by the act)
  await page.waitForFunction(([i, was]) => { const s = [...document.querySelectorAll('[role="switch"]')].filter(e => e.checkVisibility())[i]; return s && s.getAttribute("aria-checked") !== was; }, [idx, await page.evaluate(() => window.__was)], { timeout: cap });
};
const clickSwitch = idx => async page => { const s = page.getByRole("switch").filter({ visible: true }).nth(idx); await page.evaluate(w => { window.__was = w; }, await s.getAttribute("aria-checked")); const name = (await s.getAttribute("aria-label")) ?? (await s.evaluate(e => e.closest("[class]")?.parentElement?.innerText?.slice(0, 60) ?? "")); await s.click(); return name; };

const chip = (page, name) => v(page.getByRole("checkbox", { name, exact: true }));
const textShown = name => (page, cap) => v(page.getByText(name, { exact: true })).waitFor({ timeout: cap });
const textGone = name => (page, cap) => page.getByText(name, { exact: true }).first().waitFor({ state: "hidden", timeout: cap });
const otherRepos = page => v(page.getByRole("button", { name: /Other repositories/ }).or(page.getByRole("combobox", { name: /Other repositories/ })));
const pick = (page, name) => v(page.getByRole("option", { name }).or(page.getByRole("menuitem", { name })).or(page.getByRole("menuitemradio", { name })));

import { join } from "node:path";
import { fastGh as ghFast, ghEntered, ghLeft, slowGh } from "./gh-delay.mjs";
const ghFile = home => join(home, "gh-fixture.json");
/**
 * A slow GitHub (every fake gh call waits `ms`) and a tick on `key`'s workspace, inside a GitHub read when the click
 * happens: follow.refresh answers before its tick runs, so this waits for a fake gh call to enter the delay.
 */
const slowTick = async ({ call, home, seeded }, key, ms = 4000) => {
  await slowGh(ghFile(home), ms);
  void call("follow.refresh", { workspaceId: seeded.workspaces.find(w => w.key === key).workspaceId }).catch(() => undefined);
  await ghEntered(ghFile(home));
};
const fastGh = ({ home }) => ghFast(ghFile(home));

export default [
  {
    surface: "tick",
    // Its steps stop following Onboarding email; every pass starts with it followed again (scripts/snappy/keep.mjs).
    keep: ["email", "invoices"],
    open: async (page, { openHome, homeRow }) => { await openHome(page); await homeRow(page, "Invoice PDFs"); },
    steps: [
      ["Mark important while a tick reads GitHub", async (page, h) => { await rowMenu(page, "Invoice PDFs"); await v(item(page, "Mark important")).waitFor(); await slowTick(h, "invoices"); await item(page, "Mark important").click(); },
        (p, cap) => v(starOf(p, "Invoice PDFs")).waitFor({ timeout: cap })],
      ["Not important while a tick reads GitHub", async (page, h) => { await ghLeft(ghFile(h.home)); await rowMenu(page, "Invoice PDFs"); await v(item(page, /^Not important/)).waitFor(); await slowTick(h, "invoices"); await item(page, /^Not important/).click(); },
        (p, cap) => starOf(p, "Invoice PDFs").first().waitFor({ state: "detached", timeout: cap })],
      ["(fast GitHub again)", async (page, h) => { await fastGh(h); }],
      ["Stop following… then the row after 3 s", async page => { await page.keyboard.press("Escape"); await rowMenu(page, "Onboarding email"); await item(page, /^Stop following/).click(); const d = v(page.getByRole("dialog")); await v(d.getByRole("button").filter({ hasText: /Stop following/ })).click(); await page.waitForTimeout(3000);
        const r = page.locator('[id^="follow-up-row-"][aria-label^="Onboarding email"]'); const n = await r.count(); return n ? `row stays: ${(await r.first().getAttribute("aria-label")).slice(0, 120)} | ${(await r.first().innerText()).replace(/\s+/g, " ").slice(0, 120)}` : "row gone"; }],
    ],
  },
  {
    surface: "home",
    // Rename and Stop following change Invoice PDFs and Onboarding email; every pass starts from their seeded state.
    keep: ["email", "invoices"],
    open: async (page, { openHome, homeRow }) => { await openHome(page); await homeRow(page, "Billing retries"); },
    steps: [
      ["select row (pane opens)", async page => { await rowEl(page, "Billing retries").click({ position: { x: 60, y: 12 } }); },
        (p, cap) => v(p.getByText("Only network failures")).waitFor({ timeout: cap })],
      ["select another row", async page => { await rowEl(page, "Invoice PDFs").click({ position: { x: 60, y: 12 } }); }],
      ["fold group (Needs you)", async page => btn(page, /^Needs you, \d+\. (Expand|Collapse)$/i).click()],
      ["unfold group (Needs you)", async page => btn(page, /^Needs you, \d+\. (Expand|Collapse)$/i).click()],
      ["search: type 3 letters", async page => { const s = v(page.getByRole("textbox", { name: /^Search,? or ask the Assistant$/ })); await s.click(); await page.keyboard.type("inv"); }],
      ["search: clear", async page => { const s = v(page.getByRole("textbox", { name: /^Search,? or ask the Assistant$/ })); await s.fill(""); }],
      ["Display menu opens", async page => { await page.keyboard.press("Escape"); await (await homeDisplay(page)).click(); }, (p, cap) => item(p, /^Sort/).waitFor({ timeout: cap })],
      ["Display: Group by submenu", async page => item(page, /^Group by/).click()],
      ["row menu opens", async page => { await page.keyboard.press("Escape"); await page.keyboard.press("Escape"); await rowMenu(page, "Invoice PDFs"); }, (p, cap) => item(p, /^Pin to top|^Unpin/).waitFor({ timeout: cap })],
      ["row menu: Mark important (star shows)", async page => item(page, "Mark important").click(), (p, cap) => v(starOf(p, "Invoice PDFs")).waitFor({ timeout: cap })],
      ["row menu: Not important (star goes)", async page => { await rowMenu(page, "Invoice PDFs"); await item(page, /^Not important/).click(); }, (p, cap) => starOf(p, "Invoice PDFs").first().waitFor({ state: "detached", timeout: cap })],
      ["row menu: Pin to top", async page => { await rowMenu(page, "Invoice PDFs"); await item(page, "Pin to top").click(); }],
      ["row menu: Unpin", async page => { await rowMenu(page, "Invoice PDFs"); await item(page, /^Unpin/).click(); }],
      ["row menu: Rename title with AI (dialog)", async page => { await rowMenu(page, "Invoice PDFs"); await item(page, "Rename title with AI…").click(); }, (p, cap) => v(p.getByRole("dialog")).waitFor({ timeout: cap })],
      ["Rename dialog: Rename", async page => { const d = v(page.getByRole("dialog")); await v(d.getByRole("button", { name: /^Rename$/ })).waitFor({ timeout: 30000 }); await page.waitForTimeout(500); await v(d.getByRole("button", { name: /^Rename$/ })).click(); }],
      ["row menu: Stop following… (confirm opens)", async page => { await page.keyboard.press("Escape"); await rowMenu(page, "Onboarding email"); await item(page, /^Stop following/).click(); }, (p, cap) => v(p.getByRole("dialog")).waitFor({ timeout: cap })],
      ["Stop following confirm", async page => { const d = v(page.getByRole("dialog")); const names = await d.getByRole("button").allInnerTexts(); const b = d.getByRole("button").filter({ hasText: /Stop following/ }); if (!await b.count()) { await page.keyboard.press("Escape"); throw new Error(`no confirm: ${names.join("|")}`); } await v(b).click(); }, (p, cap) => rowEl(p, "Onboarding email").waitFor({ state: "detached", timeout: cap })],
      ["open Catch up", async page => { await page.keyboard.press("Escape"); await clickTopish(page, page.getByRole("button", { name: /^Catch up/ })); }, (p, cap) => v(p.getByRole("heading", { name: /^Catch up/ })).waitFor({ timeout: cap })],
    ],
  },
  {
    surface: "panel",
    // The header Auto-send switch flips Billing retries; every pass starts from its seeded value.
    keep: ["billing"],
    open: async (page, { openChat, billing }) => {
      await openChat(page, "Billing retries", billing.prompt);
      await page.getByRole("button", { name: "Follow-up", exact: true }).last().click();
      await v(page.locator('[data-testid="follow-up-view-r"]').or(page.getByText("Agent's tasks"))).waitFor({ timeout: 30000 });
    },
    steps: [
      ["header Auto-send switch", async page => { const s = v(page.getByRole("switch", { name: /Auto-send/i })); await page.evaluate(w => { window.__was = w; }, await s.getAttribute("aria-checked")); await s.click(); }, async (p, cap) => p.waitForFunction(was => { const s = [...document.querySelectorAll('[role="switch"]')].find(e => e.checkVisibility() && /auto-send/i.test(e.getAttribute("aria-label") ?? "")); return s && s.getAttribute("aria-checked") !== was; }, await p.evaluate(() => window.__was), { timeout: cap })],
      ["fold Agent's tasks", async page => v(page.getByText("Agent's tasks", { exact: true })).click()],
      ["unfold Agent's tasks", async page => v(page.getByText("Agent's tasks", { exact: true })).click()],
      ["open PR sheet (#142)", async page => btn(page, /#142/).click(), (p, cap) => v(p.getByRole("dialog")).waitFor({ timeout: cap })],
      ["close PR sheet", async page => page.keyboard.press("Escape")],
      ["panel ⋯ menu", async page => btn(page, /^More|⋯|Workspace menu/).click(), (p, cap) => v(p.getByRole("menuitem")).waitFor({ timeout: cap })],
    ],
  },
  {
    surface: "settings",
    open: async (page, { openSettingsAt }) => { await openSettingsAt(page, "general"); await v(page.getByRole("switch")).waitFor({ timeout: 30000 }); },
    steps: [
      ["General: first switch off", clickSwitch(0), flipped(0)],
      ["General: first switch on", clickSwitch(0), flipped(0)],
      ["General: second switch", clickSwitch(1), flipped(1)],
      ["General: second switch back", clickSwitch(1), flipped(1)],
    ],
  },
  {
    surface: "settings-agents",
    open: async (page, { openSettingsAt }) => { await openSettingsAt(page, "agents"); await v(page.getByRole("switch")).waitFor({ timeout: 30000 }); },
    steps: [
      ["Agents: first switch", clickSwitch(0), flipped(0)],
      ["Agents: first switch back", clickSwitch(0), flipped(0)],
    ],
  },
  {
    surface: "settings-sources",
    open: async (page, { openSettingsAt }) => { await openSettingsAt(page, "brief"); await chip(page, "Sun").waitFor({ timeout: 30000 }); },
    steps: [
      ["Sources: a workday chip", async page => chip(page, "Sun").click(), textShown("Set here.")],
      ["Sources: a workday chip back", async page => chip(page, "Sun").click(), textShown("The zone's usual week.")],
      ["Sources: this week's plan Off", async page => v(page.getByRole("radio", { name: "Off", exact: true })).click(), textShown("No plan")],
      ["Sources: this week's plan back", async page => v(page.getByRole("radio", { name: "From a source" })).click(), textGone("No plan")],
    ],
  },
  {
    surface: "settings-shipping",
    open: async (page, { openSettingsAt }) => { await openSettingsAt(page, "prs"); await otherRepos(page).waitFor({ timeout: 30000 }); },
    steps: [
      ["Shipping: open the rule for other repositories", async page => otherRepos(page).click(), p => pick(p, "Agent merges").waitFor({ timeout: 5000 })],
      ["Shipping: other repositories to Agent merges", async page => pick(page, "Agent merges").click(), async (p, cap) => { await p.waitForFunction(() => [...document.querySelectorAll("*")].some(e => !e.children.length && e.checkVisibility() && /^Agent merges$/.test(e.textContent ?? "") && e.closest('[role="button"],[role="combobox"]')?.getAttribute("aria-label")?.includes("Other repositories")), null, { timeout: cap }); }],
      ["(open it again)", async page => { await page.waitForTimeout(1500); await otherRepos(page).click(); await pick(page, "Team review").waitFor(); }],
      ["(back to Team review)", async page => pick(page, "Team review").click()],
    ],
  },
  {
    surface: "prs",
    // Auto-merge leaves an outcome on the PR's row that the worker keeps for 10 minutes, and nothing clears it: the row
    // then offers Retry, not Auto-merge. Measured in the first pass only; run SNAPPY_LATENCY=<ms> alone for another.
    once: "the worker keeps a PR's Auto-merge outcome for 10 minutes",
    open: async (page, { openHome, kit }) => { await openHome(page); await page.goto(prsUrl(kit)); await v(page.getByText("Rename the billing contact field")).waitFor({ timeout: 60000 }); },
    steps: [
      ["select a PR row (pane)", async page => page.locator('[data-pr-key="example/app#2207"]').first().click({ position: { x: 200, y: 14 } })],
      ["row Auto-merge (hover button)", async page => { const r = page.locator('[data-pr-key="example/app#2207"]').first(); await r.hover(); await v(r.getByRole("button", { name: /^Auto-merge/ })).click(); }],
            ["row ⋯ menu opens", async page => { const r = page.locator('[data-pr-key="example/web#334"]').first(); await r.hover(); await v(r.getByRole("button", { name: /^More for / })).click(); }, (p, cap) => v(p.getByRole("menuitem")).waitFor({ timeout: cap })],
      ["select 2 + batch Auto-merge", async page => {
        await page.keyboard.press("Escape");
        await page.locator('[data-pr-key="example/app#2207"]').first().hover();
        for (const n of [2207, 334]) await v(page.getByRole("checkbox", { name: `Select #${n}` })).click();
        await v(page.getByLabel("Selection").getByRole("button", { name: /^Auto-merge/ })).click();
      }],
    ],
  },
  {
    surface: "nav",
    open: async (page, { openHome, homeRow }) => { await openHome(page); await homeRow(page, "Billing retries"); },
    steps: [
      ["Home -> Pull requests page (rows shown)", async page => clickTopish(page, page.getByRole("button", { name: /^Pull requests/ })), (p, cap) => v(p.getByText("Rename the billing contact field")).waitFor({ timeout: cap })],
      ["back to Home", async page => page.goBack(), (p, cap) => v(p.getByText("Billing retries", { exact: true })).waitFor({ timeout: cap })],
      ["Home -> Settings (gear)", async page => clickTopish(page, page.getByRole("button", { name: /^(Follow-up )?Settings/ })), (p, cap) => v(p.getByRole("switch")).waitFor({ timeout: cap })],
    ],
  },
  {
    surface: "phone-home",
    phone: true,
    open: async (page, { openHome, homeRow, PHONE }) => { await openHome(page); await page.setViewportSize(PHONE); await homeRow(page, "Billing retries"); },
    steps: [
      ["tap row (detail)", async page => rowEl(page, "Billing retries").click({ position: { x: 60, y: 12 } }), (p, cap) => v(p.getByText("Only network failures")).waitFor({ timeout: cap })],
      ["Back", async page => btn(page, /^Back$/).click()],
    ],
  },
];
