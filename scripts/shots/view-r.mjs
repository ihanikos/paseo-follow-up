// --only view-r: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").
import * as fs from "node:fs/promises";
import { homeRow, SHOW_MORE } from "../ui-home.mjs";
import { join } from "node:path";
import { openHomeRow } from "../ui-home.mjs";
import { tmpdir } from "node:os";
import { askCard, askStep, openAsk } from "../view-ask.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["view-r"],
  review: true,
  traits: ["fixture-owners"],
  init: k => { kit = k; },
  run: async ({ shoot, call, seeded }) => {
    await viewRShots({ shoot, call, seeded });
    await overviewShots({ shoot, call, seeded });
    await overviewHeldShots({ shoot, call, seeded });
  },
};

/**
 * Overview polish (`--only view-r --shot '^ov-'`, invariant 295, an-overview-row-says-what-it-waits-on): OV_STATES'
 * release workspace with the new view on, nothing in Needs you and the reader on the Overview, light and dark: the tab
 * at 1440 (ov-tab), its 9-PR group opened (ov-tab-group), the goal's Read all pressed (ov-tab-goal), the tab at 900
 * (ov-head-narrow: the head shows no "0 of …"), the side panel (ov-panel) and a 390x844 phone (ov-phone). The main
 * agent is compacting (Smart Session's queue holds a /compact for it). Each shot logs PASS/FAIL with its rows, which
 * are red and the head's status text, and saves either way. The same code runs on older trees (the before renders):
 * every check reads what is on screen and never throws on a missing control.
 */
async function overviewShots({ shoot: shootAny, call, seeded }) {
  const { OV_ENGINE, OV_STATES, PHONE, actPlanned, clockFile, home, log, openHome, scrollsSideways } = kit;
  const shoot = (name, vp, theme, drive) => shootAny(name, vp, theme, drive, { init: () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } } });
  const spec = OV_STATES[0];
  const ws = seeded.workspaces.find(w => w.key === spec.key);
  if (!ws) { log("ov: FAIL no release workspace seeded"); return; }
  // The main agent compacting: Smart Session's queue holds a pending /compact for it (server/daemon.ts compactionPending).
  const smart = join(home, "plugin-data", "smart-session"); await fs.mkdir(smart, { recursive: true });
  const clock = JSON.parse(await fs.readFile(clockFile, "utf8")); const nowFake = Math.round(clock.fake + (Date.now() - clock.real) * clock.rate);
  await fs.writeFile(join(smart, "compactions.json"), JSON.stringify({ version: 1, items: [{ id: "ov-compact", agentId: ws.agentId, state: "pending", createdAt: new Date(nowFake).toISOString(), reason: "Context at 82%" }] }));
  const get = async () => (await call("follow.get", { workspaceId: ws.workspaceId }))?.workspace;
  for (let i = 0; i < 60; i++) { await call("follow.refresh", {}).catch(() => {}); const w = await get(); if (w?.mainBusy === "compacting") break; await new Promise(r => setTimeout(r, 1000)); }
  { const w = await get();
    log(`ov: seed: mainBusy ${w?.mainBusy ?? "none"}, ${w?.prs?.length ?? 0} PRs (${(w?.prs ?? []).filter(p => p.snapshot?.state === "OPEN").length} open), batches ${(w?.batches ?? []).map(b => `${b.state}:${b.tasks.map(t => t.target).join("+")}`).join(", ") || "none"}, milestone ${JSON.stringify(w?.milestones?.[w.mainAgentId]?.now ?? null)}`); }
  await actPlanned(call, ws.agentId, "set_display", { values: { enable_workspace_view_beta: true } });
  const TAB = { width: 1440, height: 900 }, NARROW = { width: 900, height: 900 };
  const vis = (page, sel) => page.locator(sel).filter({ visible: true });
  const view = (page, place) => vis(page, `[data-testid="follow-up-view-${place}"]`).first();
  const index = page => vis(page, '[data-testid="follow-up-index"]').first();
  const reader = page => vis(page, '[data-testid="follow-up-reader"]').first();
  const rest = async page => { await page.mouse.move(Math.round(page.viewportSize().width / 2), 8); await page.waitForTimeout(500); };
  const wide = page => page.evaluate(() => document.documentElement.scrollWidth);
  // What sticks out past the window's right edge: the deepest elements, so a sideways scroll names its cause.
  const overflow = page => page.evaluate(() => {
    const vw = document.documentElement.clientWidth; const out = [];
    for (const e of document.querySelectorAll("body *")) {
      const r = e.getBoundingClientRect(); if (r.width <= 0 || r.right <= vw + 1) continue;
      if ([...e.children].some(k => k.getBoundingClientRect().right > vw + 1)) continue;
      out.push(`${e.tagName.toLowerCase()}[${Math.round(r.left)}-${Math.round(r.right)}] ${(e.getAttribute("data-testid") || "")} ${(e.innerText || e.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim().slice(0, 60)}`);
    }
    return out.slice(0, 12);
  });
  const openWs = async page => {
    const name = page.getByText(spec.title, { exact: true }).filter({ visible: true }).first();
    if (!await name.waitFor({ timeout: 5000 }).then(() => true, () => false))
      for (const more of await page.getByText(SHOW_MORE).filter({ visible: true }).all()) { await more.click().catch(() => {}); if (await name.isVisible().catch(() => false)) break; }
    await name.click({ timeout: 30_000 }); await page.waitForTimeout(1500);
  };
  const openTab = async page => {
    await page.setViewportSize(TAB); await openWs(page);
    await page.getByRole("button", { name: "Follow-up", exact: true }).last().click();
    await view(page, "tab").waitFor({ timeout: 60_000 }); await page.waitForTimeout(2500);
  };
  const openPanel = async page => {
    await page.setViewportSize(TAB); await openWs(page);
    await page.keyboard.press("Control+k"); await page.keyboard.type("Follow-up: open in the side panel");
    await page.getByText("Follow-up: open in the side panel").first().waitFor(); await page.keyboard.press("Enter");
    await view(page, "panel").waitFor({ timeout: 60_000 }); await page.waitForTimeout(2500);
  };
  const openPhone = async page => {
    await openHome(page); await page.setViewportSize(PHONE);
    let row = await homeRow(page, spec.title).catch(() => null);
    if (!row || !await row.waitFor({ timeout: 10_000 }).then(() => true, () => false)) {
      const quiet = page.getByRole("button", { name: /^Quiet\b/ }).filter({ visible: true }).first();
      if (await quiet.count()) { await quiet.click().catch(() => {}); await page.waitForTimeout(800); }
      row = await homeRow(page, spec.title);
    }
    await row.click(); await view(page, "home").waitFor({ timeout: 60_000 }); await page.waitForTimeout(2000);
  };
  // The Overview in the reader: it opens there when nothing needs you; else the index's goal row opens it.
  const overview = async (page, name) => {
    if (/Waiting on/.test(await reader(page).innerText({ timeout: 5000 }).catch(() => ""))) return;
    const goal = index(page).getByRole("button", { name: /^Goal: / }).first();
    if (await goal.waitFor({ timeout: 15_000 }).then(() => true, () => false)) { await goal.click({ position: { x: 48, y: 10 } }); await page.waitForTimeout(1500); }
    else log(`${name}: no goal row to open the Overview`);
  };
  // What is on screen: the Waiting-on rows (text, red or not), the goal's lines, Now, the main agent's line, Read all,
  // and the head's status text (the line with the PR count).
  const state = async page => page.evaluate(() => {
    const shown = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const red = el => [el, ...el.querySelectorAll("*")].some(e => { const m = getComputedStyle(e).color.match(/\d+/g); if (!m || !(e.textContent ?? "").trim()) return false; const [r, g, b] = m.map(Number); return r > 150 && r > 1.6 * g && r > 1.6 * b; });
    const r = [...document.querySelectorAll('[data-testid="follow-up-reader"]')].find(shown);
    const text = r ? r.innerText : "";
    const rows = r ? [...r.querySelectorAll('[role="button"]')].filter(shown).map(b => ({ text: (b.innerText || b.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim(), red: red(b) }))
      .filter(x => /^#\d+ |\bPRs? on \S+ · /.test(x.text)) : [];
    // The head: the row holding the workspace's title in the view (its status text and stack bar beside it).
    const title = [...document.querySelectorAll('[data-testid^="follow-up-view-"] *')].find(e => shown(e) && e.children.length === 0 && (e.textContent ?? "").trim() === "Release acme/shop 2.8.0");
    let row = title; for (let i = 0; i < 4 && row?.parentElement && row.innerText.trim() === "Release acme/shop 2.8.0"; i++) row = row.parentElement;
    const head = row ? [row.innerText.replace(/\s+/g, " ").trim().slice(0, 160)] : [];
    // The goal's drawn lines (a clamped goal keeps its whole text in innerText, so measure it).
    const g = r ? [...r.querySelectorAll("*")].find(e => shown(e) && /^Ship acme\/shop 2\.8\.0: the new checkout/.test((e.textContent ?? "").trim()) && ![...e.children].some(c => /^Ship acme/.test((c.textContent ?? "").trim()))) : null;
    const goalLines = g ? Math.round(g.getBoundingClientRect().height / (parseFloat(getComputedStyle(g).lineHeight) || 20)) : 0;
    const main = (text.match(/The main agent[^\n]*/) ?? [null])[0];
    const now = (text.match(/Now: [^\n]*/) ?? [null])[0];
    // Every red thing in the view (head, stack bar, index, reader): text, fill, border, icon stroke.
    const v = [...document.querySelectorAll('[data-testid^="follow-up-view-"]')].find(shown);
    const isRedStr = str => { const m = (str || "").match(/[\d.]+/g); if (!m || m.length < 3) return false; const [R, G, B, A = 1] = m.map(Number); return A >= 0.5 && R > 140 && G < 0.6 * R && B < 0.6 * R && Math.abs(G - B) < 0.3 * R; };
    const label = e => { let p = e; while (p && !(p.innerText ?? p.textContent ?? "").trim() && p.parentElement) p = p.parentElement; return ((p?.innerText ?? p?.textContent) || "").replace(/\s+/g, " ").trim().slice(0, 60); };
    const reds = [];
    for (const e of v ? [v, ...v.querySelectorAll("*")] : []) {
      if (!shown(e)) continue; const cs = getComputedStyle(e); const props = [];
      if ([...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && isRedStr(cs.color)) props.push("text");
      if (isRedStr(cs.backgroundColor)) props.push("fill");
      if (["Top", "Right", "Bottom", "Left"].some(k => parseFloat(cs[`border${k}Width`]) > 0 && isRedStr(cs[`border${k}Color`]))) props.push("border");
      if (e instanceof SVGElement && (isRedStr(e.getAttribute("stroke")) || isRedStr(cs.stroke) && cs.stroke !== "none")) props.push("icon");
      if (props.length) reds.push(`${props.join("+")}: ${label(e)}`);
    }
    return { reds: [...new Set(reds)], rows, head, main, now, readAll: /\bRead all\b/.test(text), showLess: /\bShow less\b/.test(text), goalEnd: goalLines >= 7, goalLines, waiting: /Waiting on/i.test(text), needs: (text.match(/^[^\n]*(need you|needs you)[^\n]*/m) ?? [null])[0], page: document.body.innerText };
  });
  const describe = (name, s) => {
    log(`${name}: head ${JSON.stringify(s.head)}; top ${JSON.stringify(s.needs)}; ${s.now ? JSON.stringify(s.now) : "no Now line"}; main ${JSON.stringify(s.main)}; goal ${s.goalLines} line(s), Read all ${s.readAll ? "shown" : "absent"}`);
    log(`${name}: ${s.rows.length} rows: ${s.rows.map(x => `${x.red ? "[RED] " : ""}${x.text.slice(0, 110)}`).join(" | ")}`);
    log(`${name}: red in the view: ${s.reds.length ? s.reds.join(" | ") : "none"}`);
  };
  const GROUP = /^9 PRs on octo\/engine · waiting for its maintainers to start their checks/;
  const check = (name, s, extra = []) => {
    const fails = [
      ...(s.waiting ? [] : ["the reader isn't on the Overview"]),
      ...(s.rows.some(x => GROUP.test(x.text)) ? [] : ["no \"9 PRs on octo/engine · waiting for its maintainers…\" row"]),
      ...(s.rows.some(x => x.red) ? [`red rows: ${s.rows.filter(x => x.red).map(x => x.text.slice(0, 50)).join(", ")}`] : []),
      // Red only when unhandled: every open PR here is held (a task, maintainers, checks, drafts), so nothing is red.
      ...(s.reds.length ? [`red in the view: ${s.reds.join(" | ")}`] : []),
      ...(/\b0 of \d+|\b0 of …/.test(s.head.join(" ")) ? ["the head counts \"0 of …\""] : []),
      ...(s.now === "Now: getting 2.8.0 ready for release" ? [] : ["no \"Now: getting 2.8.0 ready for release\""]),
      ...(/compacting/i.test(s.main ?? "") ? [] : ["the main agent's line doesn't say compacting"]),
      ...(/^Nothing needs you/.test(s.needs ?? "") ? [] : [`top line ${JSON.stringify(s.needs)}`]),
      ...extra];
    log(`${name}: ${fails.length ? `FAIL ${fails.join("; ")}` : "PASS"}`);
  };
  for (const theme of ["light", "dark"]) {
    await shoot(`ov-tab-${theme}`, TAB, theme, async page => {
      await openTab(page); await overview(page, `ov-tab-${theme}`); await rest(page);
      const s = await state(page); describe(`ov-tab-${theme}`, s);
      if (await scrollsSideways(page)) log(`ov-tab-${theme}: past the right edge: ${(await overflow(page)).join(" | ") || "nothing"}`);
      check(`ov-tab-${theme}`, s, [...(s.readAll && !s.goalEnd ? [] : ["the goal isn't folded to two lines with Read all"]), ...(await scrollsSideways(page) ? ["scrolls sideways"] : [])]);
    });
    await shoot(`ov-tab-group-${theme}`, TAB, theme, async page => {
      await openTab(page); await overview(page, `ov-tab-group-${theme}`);
      const g = reader(page).getByRole("button", { name: /PRs on octo\/engine/ }).first();
      const opened = await g.count() ? await g.click({ timeout: 10_000 }).then(() => true, () => false) : false;
      await page.waitForTimeout(800); await rest(page);
      const s = await state(page); describe(`ov-tab-group-${theme}`, s);
      const kids = OV_ENGINE.filter(n => s.rows.some(x => x.text.startsWith(`#${n} `)));
      log(`ov-tab-group-${theme}: group ${opened ? "pressed" : "NOT FOUND"}, ${kids.length} of 9 engine PRs listed under it`);
      check(`ov-tab-group-${theme}`, s, kids.length === 9 && opened ? [] : [`the group opened to ${kids.length} of 9 PRs`]);
    });
    await shoot(`ov-tab-goal-${theme}`, TAB, theme, async page => {
      await openTab(page); await overview(page, `ov-tab-goal-${theme}`);
      const more = reader(page).getByRole("button", { name: /Read the whole goal|^Read all$/ }).first();
      const pressed = await more.count() ? await more.click({ timeout: 10_000 }).then(() => true, () => false) : false;
      await page.waitForTimeout(800); await rest(page);
      const s = await state(page); describe(`ov-tab-goal-${theme}`, s);
      log(`ov-tab-goal-${theme}: Read all ${pressed ? "pressed" : "NOT FOUND"}; the goal's last line ${s.goalEnd ? "shown" : "hidden"}; Show less ${s.showLess ? "shown" : "absent"}`);
      check(`ov-tab-goal-${theme}`, s, pressed && s.goalEnd && s.showLess ? [] : ["Read all didn't open the whole goal with Show less"]);
    });
    await shoot(`ov-head-narrow-${theme}`, NARROW, theme, async page => {
      await openTab(page); await page.setViewportSize(NARROW); await page.waitForTimeout(1500); await overview(page, `ov-head-narrow-${theme}`); await rest(page);
      const s = await state(page); describe(`ov-head-narrow-${theme}`, s);
      const count = /\b\d+ of (\d+|…)/.exec(s.head.join(" "));
      log(`ov-head-narrow-${theme}: head count ${count ? JSON.stringify(count[0]) : "none"}; page ${await wide(page)} px wide`);
      log(`ov-head-narrow-${theme}: ${count && /^0 of|…/.test(count[0]) ? `FAIL the head shows ${JSON.stringify(count[0])}` : await scrollsSideways(page) ? "FAIL scrolls sideways" : "PASS (no \"0 of …\" in the head)"}`);
    });
    await shoot(`ov-panel-${theme}`, TAB, theme, async page => {
      await openPanel(page); await overview(page, `ov-panel-${theme}`); await rest(page);
      const s = await state(page); describe(`ov-panel-${theme}`, s); check(`ov-panel-${theme}`, s);
    });
    await shoot(`ov-phone-${theme}`, PHONE, theme, async page => {
      await openPhone(page); await overview(page, `ov-phone-${theme}`);
      const s = await state(page); describe(`ov-phone-${theme}`, s);
      check(`ov-phone-${theme}`, s, await scrollsSideways(page) ? ["scrolls sideways"] : []);
    });
  }
}

/**
 * Overview polish, the governor's hold (`--only view-r --shot '^ov-held'`, invariant 295, a-queued-fix-says-why-it-waits):
 * OV_HELD's workspace with Auto-send on, a conflict on #6320 that appears after Auto-send's baseline read it (so it is
 * new work, not backlog), its repair queued to go out now, and the host's CPU under sustained load (the preload's fake
 * /proc/pressure/cpu, memory at 22%), so the governor holds auto-sends. Light and dark: the tab at 1440 on the Overview
 * (ov-held-tab), the stack's ladder (ov-held-prs) and a 390x844 phone (ov-held-phone). Each shot logs PASS/FAIL with the
 * head's queued line, the Overview's hold line and the #6320 rows. Runs on older trees too (the before renders).
 */
async function overviewHeldShots({ shoot: shootAny, call, seeded }) {
  const { OV_HELD, PHONE, actPlanned, home, log, openHome, scrollsSideways, until } = kit;
  const shoot = (name, vp, theme, drive) => shootAny(name, vp, theme, drive, { init: () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } } });
  const spec = OV_HELD;
  const ws = seeded.workspaces.find(w => w.key === spec.key);
  if (!ws) { log("ov-held: FAIL no workspace seeded"); return; }
  const get = async () => (await call("follow.get", { workspaceId: ws.workspaceId }))?.workspace;
  const cgroup = process.env.FOLLOW_SHOTS_CGROUP;
  // 1. Auto-send on; once its baseline has read #6320 (no conflict yet), the conflict appears: new work.
  await call("follow.control", { workspaceId: ws.workspaceId, enable_auto_sends: true });
  let seen = null;
  await until(() => `ov-held: Auto-send's baseline to read #6320 (${JSON.stringify(seen)})`, async () => {
    await call("follow.refresh", { workspaceId: ws.workspaceId });
    const w = await get(); seen = w?.autoSendsBaseline ?? null;
    return !!w?.enable_auto_sends && Array.isArray(seen?.keys) && (seen.prs ?? []).some(k => k.endsWith("#6320"));
  }, { tries: 240, every: 500 });
  const fixture = join(home, "gh-fixture.json");
  { const d = JSON.parse(await fs.readFile(fixture, "utf8")); d[6320] = { ...d[6320], conflict: true }; await fs.writeFile(fixture, JSON.stringify(d)); }
  // 2. The repair is queued (it would go out after the settle minute), then the host's CPU comes under load.
  let batch = null;
  await until("ov-held: the conflict repair is queued", async () => {
    await call("follow.refresh", { workspaceId: ws.workspaceId });
    batch = (await get())?.batches.find(b => b.state === "pending" && b.tasks.some(t => t.target === "acme/ledger#6320")) ?? null;
    return !!batch;
  }, { tries: 240, every: 500 });
  await fs.writeFile(cgroup, JSON.stringify({ high: 1000, current: 220, cpuPressure: 72, cpuPct: 91, on: true }));
  await until("ov-held: the governor holds auto-sends", async () => (await call("follow.usage", {})).resources?.level === "constrained", { tries: 120, every: 500 });
  { const w = await get(); const r = (await call("follow.usage", {})).resources;
    const b = w?.batches.find(x => x.id === batch.id);
    log(`ov-held: seed: auto-sends ${w?.enable_auto_sends ? "on" : "off"}, batch ${batch.id} ${b?.state} (${b?.tasks.map(t => `${t.kind}:${t.target}`).join(", ")}), automatic ${!!b?.automatic}; governor ${r?.level} (memory ${r?.memoryPct}%, CPU ${r?.cpuPct}%, cpu pressure ${r?.cpuPressure}, memory pressure ${r?.memoryPressure})`); }
  await actPlanned(call, ws.agentId, "set_display", { values: { enable_workspace_view_beta: true } });
  const TAB = { width: 1440, height: 900 };
  const vis = (page, sel) => page.locator(sel).filter({ visible: true });
  const view = (page, place) => vis(page, `[data-testid="follow-up-view-${place}"]`).first();
  const index = page => vis(page, '[data-testid="follow-up-index"]').first();
  const reader = page => vis(page, '[data-testid="follow-up-reader"]').first();
  const rest = async page => { await page.mouse.move(Math.round(page.viewportSize().width / 2), 8); await page.waitForTimeout(500); };
  const wide = page => page.evaluate(() => document.documentElement.scrollWidth);
  const openWs = async page => {
    const name = page.getByText(spec.title, { exact: true }).filter({ visible: true }).first();
    if (!await name.waitFor({ timeout: 5000 }).then(() => true, () => false))
      for (const more of await page.getByText(SHOW_MORE).filter({ visible: true }).all()) { await more.click().catch(() => {}); if (await name.isVisible().catch(() => false)) break; }
    await name.click({ timeout: 30_000 }); await page.waitForTimeout(1500);
  };
  const openTab = async page => {
    await page.setViewportSize(TAB); await openWs(page);
    await page.getByRole("button", { name: "Follow-up", exact: true }).last().click();
    await view(page, "tab").waitFor({ timeout: 60_000 }); await page.waitForTimeout(2500);
  };
  const openPhone = async page => {
    await openHome(page); await page.setViewportSize(PHONE);
    let row = await homeRow(page, spec.title).catch(() => null);
    if (!row || !await row.waitFor({ timeout: 10_000 }).then(() => true, () => false)) {
      const quiet = page.getByRole("button", { name: /^Quiet\b/ }).filter({ visible: true }).first();
      if (await quiet.count()) { await quiet.click().catch(() => {}); await page.waitForTimeout(800); }
      row = await homeRow(page, spec.title);
    }
    await row.click(); await view(page, "home").waitFor({ timeout: 60_000 }); await page.waitForTimeout(2000);
  };
  const overview = async (page, name) => {
    if (/Waiting on/i.test(await reader(page).innerText({ timeout: 5000 }).catch(() => ""))) return;
    const goal = index(page).getByRole("button", { name: /^Goal: / }).first();
    if (await goal.waitFor({ timeout: 15_000 }).then(() => true, () => false)) { await goal.click({ position: { x: 48, y: 10 } }); await page.waitForTimeout(1500); }
    else log(`${name}: no goal row to open the Overview`);
  };
  // What is on screen: the head's lines (the view's text above the index and reader), the reader's lines about #6320,
  // the queued line and the hold line, which of them are red, and whether Send now shows.
  const state = async page => page.evaluate(() => {
    const shown = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const isRed = e => { const m = getComputedStyle(e).color.match(/\d+/g); if (!m) return false; const [r, g, b] = m.map(Number); return r > 150 && r > 1.6 * g && r > 1.6 * b; };
    const leaves = root => root ? [...root.querySelectorAll("*")].filter(e => shown(e) && [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) : [];
    const v = [...document.querySelectorAll('[data-testid^="follow-up-view-"]')].find(shown);
    const r = [...document.querySelectorAll('[data-testid="follow-up-reader"]')].find(shown);
    const head = [...document.querySelectorAll('[data-testid="follow-up-head-wide"]')].find(shown);
    const lineOf = (root, re) => { const hit = leaves(root).filter(e => re.test(e.textContent)); return hit.map(e => { let p = e; while (p.parentElement && p.parentElement !== root && p.parentElement.innerText.length < 260) p = p.parentElement; return { text: p.innerText.replace(/\s+/g, " ").trim(), red: [p, ...p.querySelectorAll("*")].some(x => (x.textContent ?? "").trim() && isRed(x)) }; }); };
    const uniq = xs => xs.filter((x, i) => xs.findIndex(y => y.text === x.text) === i);
    const readerText = r ? r.innerText : "";
    const viewText = v ? v.innerText : "";
    // The head: the wide head when drawn, else the view's text before the reader (phone, panel).
    const headText = head ? head.innerText : r && v ? viewText.slice(0, Math.max(0, viewText.indexOf(readerText.slice(0, 40)))) : viewText.slice(0, 600);
    return {
      queuedHead: (headText.match(/[^\n]*repairs? queued[^\n]*/) ?? [null])[0],
      headStatus: headText.replace(/\s+/g, " ").trim().slice(0, 220),
      hold: (readerText.match(/Auto-sends are paused on this machine[^\n]*/) ?? [null])[0],
      queuedReader: (readerText.match(/^[^\n]*repairs? queued · [^\n]*/m) ?? [null])[0],
      rows: uniq(lineOf(r, /#6320\b|fix queued|repair queued/i)),
      sendNow: !!r && [...r.querySelectorAll('[role="button"]')].some(b => shown(b) && /^Send now$/.test((b.innerText || "").trim())),
      waiting: /Waiting on/i.test(readerText),
      title: (readerText.split("\n").find(l => l.trim()) ?? "").trim().slice(0, 80),
      // The queued line: once in the head, once on #6320's row; no separate "1 repair queued ·" line in the reader.
      headQueuedCount: (headText.match(/repairs? queued · /g) ?? []).length,
      readerQueuedLines: readerText.split("\n").filter(l => /^\d+ repairs? queued · /.test(l.trim())).map(l => l.trim()),
      // Send now inside the hold box: the nearest ancestor of Send now that holds the hold text is a small box.
      sendInBox: !!r && [...r.querySelectorAll('[role="button"]')].filter(b => shown(b) && /^Send now$/.test((b.innerText || "").trim())).some(b => { for (let p = b.parentElement; p && p !== r; p = p.parentElement) if (/Auto-sends are paused on this machine/.test(p.innerText)) return p.innerText.length < 400; return false; }),
      // Every red thing in the view (head, stack bar, index, reader): text, fill, border, icon stroke.
      reds: (() => {
        const red = str => { const m = (str || "").match(/[\d.]+/g); if (!m || m.length < 3) return false; const [R, G, B, A = 1] = m.map(Number); return A >= 0.5 && R > 140 && G < 0.6 * R && B < 0.6 * R && Math.abs(G - B) < 0.3 * R; };
        const label = e => { let p = e; while (p && !(p.innerText ?? p.textContent ?? "").trim() && p.parentElement) p = p.parentElement; return ((p?.innerText ?? p?.textContent) || "").replace(/\s+/g, " ").trim().slice(0, 60); };
        const out = [];
        for (const e of v ? [v, ...v.querySelectorAll("*")] : []) {
          if (!shown(e)) continue; const cs = getComputedStyle(e); const props = [];
          if ([...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim()) && red(cs.color)) props.push("text");
          if (red(cs.backgroundColor)) props.push("fill");
          if (["Top", "Right", "Bottom", "Left"].some(k => parseFloat(cs[`border${k}Width`]) > 0 && red(cs[`border${k}Color`]))) props.push("border");
          if (e instanceof SVGElement && (red(e.getAttribute("stroke")) || red(cs.stroke) && cs.stroke !== "none")) props.push("icon");
          if (props.length) out.push(`${props.join("+")}: ${label(e)}`);
        }
        return [...new Set(out)];
      })(),
    };
  });
  const HEAD = /^1 repair queued · next when auto-sends resume$/;
  const HOLD = /^Auto-sends are paused on this machine · the machine's CPU is under sustained load\./;
  const describe = (name, s) => {
    log(`${name}: head ${JSON.stringify(s.headStatus)}`);
    log(`${name}: head queued line ${JSON.stringify(s.queuedHead)}; reader "${s.title}": hold ${JSON.stringify(s.hold)}; queued ${JSON.stringify(s.queuedReader)}; Send now ${s.sendNow ? "shown" : "absent"}`);
    log(`${name}: ${s.rows.length} #6320/queued rows: ${s.rows.map(x => `${x.red ? "[RED] " : ""}${x.text.slice(0, 140)}`).join(" | ") || "none"}`);
    log(`${name}: queued line ${s.headQueuedCount}x in the head, reader's own queued lines ${JSON.stringify(s.readerQueuedLines)}; Send now ${s.sendInBox ? "inside the hold box" : s.sendNow ? "OUTSIDE the hold box" : "absent"}; red in the view: ${s.reds.length ? s.reds.join(" | ") : "none"}`);
  };
  const verdict = (name, fails) => log(`${name}: ${fails.length ? `FAIL ${fails.join("; ")}` : "PASS"}`);
  // Red only when unhandled: #6320's fix is queued, so nothing in the view is red (head, stack bar, index, ladder, rows).
  const headFails = s => [...(HEAD.test((s.queuedHead ?? "").trim()) ? [] : [`no "1 repair queued · next when auto-sends resume" in the head (${JSON.stringify(s.queuedHead)})`]),
    ...(s.headQueuedCount === 1 ? [] : [`the head says the queued line ${s.headQueuedCount}x`]),
    ...(s.reds.length ? [`red: ${s.reds.join(" | ")}`] : [])];
  const overviewFails = s => [
    ...(s.waiting ? [] : ["the reader isn't on the Overview"]),
    ...(HOLD.test(s.hold ?? "") ? [] : ["no hold line \"Auto-sends are paused on this machine · the machine's CPU is under sustained load…\""]),
    ...(s.rows.filter(x => /^#6320\b.* repair queued, next when auto-sends resume/.test(x.text)).length === 1 ? [] : ["not exactly one \"#6320 … repair queued, next when auto-sends resume\" row"]),
    ...(s.readerQueuedLines.length ? [`a separate queued line in the reader: ${JSON.stringify(s.readerQueuedLines)}`] : []),
    ...(s.sendInBox ? [] : [s.sendNow ? "Send now isn't inside the hold box" : "no Send now"])];
  try {
    for (const theme of ["light", "dark"]) {
      await shoot(`ov-held-tab-${theme}`, TAB, theme, async page => {
        await openTab(page); await overview(page, `ov-held-tab-${theme}`); await rest(page);
        const s = await state(page); describe(`ov-held-tab-${theme}`, s);
        verdict(`ov-held-tab-${theme}`, [...headFails(s), ...overviewFails(s), ...(await scrollsSideways(page) ? ["scrolls sideways"] : [])]);
      });
      await shoot(`ov-held-prs-${theme}`, TAB, theme, async page => {
        await openTab(page);
        // The index folds Pull requests: open it, then its Rate table stack.
        const section = index(page).getByRole("button", { name: /^Pull requests\b/i }).first();
        if (await section.count() && await section.getAttribute("aria-expanded") === "false") { await section.click().catch(() => {}); await page.waitForTimeout(800); }
        const stack = index(page).getByRole("button", { name: /^Stack Rate table\b/ }).first();
        const opened = await stack.waitFor({ timeout: 15_000 }).then(() => stack.click().then(() => true), () => false);
        await page.waitForTimeout(1500); await rest(page);
        const s = await state(page); describe(`ov-held-prs-${theme}`, s);
        const ladder = s.rows.find(x => /^#6320\b/.test(x.text) || /fix queued/i.test(x.text));
        log(`ov-held-prs-${theme}: stack ${opened ? "opened" : "NOT FOUND"}; #6320's ladder row ${JSON.stringify(ladder?.text ?? null)}`);
        verdict(`ov-held-prs-${theme}`, [...(opened ? [] : ["no Rate table stack in the index"]), ...headFails(s),
          ...(s.rows.some(x => /Conflict fix queued · next when auto-sends resume/.test(x.text)) ? [] : ["no \"Conflict fix queued · next when auto-sends resume\" row"])]);
      });
      await shoot(`ov-held-phone-${theme}`, PHONE, theme, async page => {
        await openPhone(page); await overview(page, `ov-held-phone-${theme}`);
        const s = await state(page); describe(`ov-held-phone-${theme}`, s);
        verdict(`ov-held-phone-${theme}`, [...headFails(s), ...overviewFails(s), ...(await scrollsSideways(page) ? ["scrolls sideways"] : [])]);
      });
    }
  } finally {
    // Auto-send off first, so the repair doesn't go out when the load lifts; then the host reads as before (unknown).
    await call("follow.control", { workspaceId: ws.workspaceId, enable_auto_sends: false }).catch(() => {});
    await fs.writeFile(cgroup, JSON.stringify({ high: 1000, current: 220, on: false }));
  }
}

async function viewRShots({ shoot: shootAny, call, seeded }) {
  const { PHONE, R_CARDS, R_STATES, actPlanned, clockFile, log, openHome, openSettingsAt, out, setDaemonClock, writeCardFixtures } = kit;
  // Paseo 0.19 asks "Allow plugin in this app?" in a fresh browser; the developer has allowed Follow-up already.
  const shoot = (name, vp, theme, drive) => shootAny(name, vp, theme, drive, { init: () => { try { localStorage.setItem("@paseo:plugin-execution-approval-bypass", "true"); } catch { /* none */ } } });
  const spec = R_STATES[0];
  const ws = seeded.workspaces.find(w => w.key === spec.key);
  await writeCardFixtures(join(tmpdir(), "follow-up-shots-fixture", "app"));
  await call("follow.workspace-spec", { workspaceId: ws.workspaceId, action: "set", url: "https://docs.acme.dev/payments/checkout-retry-spec", title: "Checkout retry spec" });
  // The main agent's turn is still running: wait until its questions and tasks are recorded before the cards go in.
  for (let i = 0; i < 60; i++) { const w = (await call("follow.get", { workspaceId: ws.workspaceId }))?.workspace; if ((w?.questions ?? []).filter(q => !q.answer).length >= 3 && (w?.obligations ?? []).length >= 4) break; await new Promise(r => setTimeout(r, 1000)); }
  // The seed never pauses Follow-up: a hold here is a fixture fault (see R_STATES' earlier), not a state to shoot.
  { const held = (await call("follow.get", { workspaceId: ws.workspaceId }))?.workspace?.hold; if (held) throw new Error(`view-r seed is held: ${held}`); }
  const clock = JSON.parse(await fs.readFile(clockFile, "utf8")); const nowFake = Math.round(clock.fake + (Date.now() - clock.real) * clock.rate);
  for (const [id, title, hours, blocks] of [...R_CARDS()].sort((a, b) => b[2] - a[2])) {
    await setDaemonClock(nowFake - Math.round(hours * 3600_000));
    await call("follow.show", { agentId: ws.agentId, id, title, blocks });
  }
  await setDaemonClock(nowFake);
  const setView = on => actPlanned(call, ws.agentId, "set_display", { values: { enable_workspace_view_beta: on } });
  const TAB = { width: 1440, height: 900 };
  const view = (page, place) => page.locator(`[data-testid="follow-up-view-${place}"]`).filter({ visible: true }).first();
  const index = page => page.locator('[data-testid="follow-up-index"]').filter({ visible: true }).first();
  const reader = page => page.locator('[data-testid="follow-up-reader"]').filter({ visible: true }).first();
  const sideways = async (page, name) => { if (await page.evaluate(() => document.documentElement.scrollWidth) > page.viewportSize().width) throw new Error(`${name} scrolls sideways`); };
  // Off whatever the last click hovered: a sidebar row's hover card names the host and its path.
  const rest = async page => { await page.mouse.move(Math.round(page.viewportSize().width / 2), 8); await page.waitForTimeout(500); };
  const openWs = async page => { await page.getByText(spec.title, { exact: true }).first().click({ timeout: 30000 }); await page.waitForTimeout(1500); };
  const openTab = async page => {
    await page.setViewportSize(TAB); await openWs(page);
    await page.getByRole("button", { name: "Follow-up", exact: true }).last().click();
    await view(page, "tab").waitFor({ timeout: 60_000 }); await page.waitForTimeout(2500);
  };
  const openPanel = async page => {
    await page.setViewportSize(TAB); await openWs(page);
    await page.keyboard.press("Control+k"); await page.keyboard.type("Follow-up: open in the side panel");
    await page.getByText("Follow-up: open in the side panel").first().waitFor(); await page.keyboard.press("Enter");
    await view(page, "panel").waitFor({ timeout: 60_000 }); await page.waitForTimeout(2500);
  };
  const openPhone = async page => {
    await openHome(page); await page.setViewportSize(PHONE); await openHomeRow(page, spec.title);
    await view(page, "home").waitFor({ timeout: 60_000 }); await page.waitForTimeout(2000);
  };
  const fold = async (page, label) => {
    const head = index(page).getByRole("button", { name: new RegExp(`^${label}(,|$)`) }).first();
    if (await head.getAttribute("aria-expanded") !== "false") { await head.click(); await page.waitForTimeout(300); }
  };
  // The machinery (Agents, Pull requests, Tasks) starts folded (invariant 272): a row there needs its section open.
  const unfold = async (page, name) => {
    if (await index(page).getByRole("button", { name }).count()) return;
    for (const label of ["Agents", "Pull requests", "Tasks"]) {
      const head = index(page).getByRole("button", { name: new RegExp(`^${label}(,|$)`) }).first();
      if (await head.count() && await head.getAttribute("aria-expanded") === "false") { await head.click(); await page.waitForTimeout(300); }
    }
  };
  // On the title line: a question row's centre is its answer chip, and a click there sends that answer.
  // A question row by its number, as rows speak it (invariant 274, a-question-number-stays-quiet): "title, Q1, meta".
  // 2026-12-06: every `/^Q1 · /` row and reader locator here broke when the number moved after the title.
  const questionRow = n => new RegExp(`, Q${n}(,|$)`);
  const pickRow = async (page, name) => { await unfold(page, name); await index(page).getByRole("button", { name }).first().click({ position: { x: 48, y: 10 } }); await page.waitForTimeout(1500); };
  const into = async (page, row) => { await unfold(page, row); await index(page).getByRole("button", { name: row }).first().evaluate(el => el.scrollIntoView({ block: "center" })); };
  // 0. After an update from a 2.7 beta (invariant 220, new-view-is-an-opt-in-beta): the Display document with both
  // of the betas' keys saying "new view" (enable_new_workspace_view on, use_previous_workspace_view off). Neither is
  // read, so the tab and the phone open on the previous view; the beta switch in Settings is off.
  {
    const doc = await call("settings.display.read", {});
    const { enable_workspace_view_beta: _dropped, ...kept } = doc.values ?? {};
    const wrote = await call("settings.display.write", { revision: doc.revision, values: { ...kept, enable_new_workspace_view: true, use_previous_workspace_view: false } });
    log(`view-r: simulated update ${wrote?.status}; stored ${JSON.stringify((await call("settings.display.read", {})).values)}`);
  }
  const notNew = async (page, name) => { if (await page.locator('[data-testid="follow-up-index"], [data-testid="follow-up-reader"]').filter({ visible: true }).count()) throw new Error(`${name}: the new view draws while the beta is off`); };
  for (const theme of ["light", "dark"]) {
    await shoot(`r-updated-default-tab-${theme}`, TAB, theme, async page => {
      await page.setViewportSize(TAB); await openWs(page); await page.getByRole("button", { name: "Follow-up", exact: true }).last().click();
      await page.locator('[data-testid="follow-up-view-tab"]').filter({ visible: true }).first().waitFor({ timeout: 60_000 }).catch(() => undefined);
      await page.waitForTimeout(2500); await notNew(page, "r-updated-default-tab"); await rest(page); await sideways(page, "r-updated-default-tab");
    });
    await shoot(`r-updated-default-phone-${theme}`, PHONE, theme, async page => {
      await openHome(page); await page.setViewportSize(PHONE); await (await homeRow(page, spec.title)).click();
      await page.waitForTimeout(3000); await notNew(page, "r-updated-default-phone"); await sideways(page, "r-updated-default-phone");
    });
  }
  // Settings → Display with the beta switch, off (the default) and on.
  const settingsShot = (name, theme) => shoot(name, TAB, theme, async page => {
    await page.setViewportSize(TAB); await openSettingsAt(page, "display", TAB);
    const r = page.getByText("New workspace overview", { exact: true }).filter({ visible: true }).first(); await r.waitFor(); await r.evaluate(el => el.scrollIntoView({ block: "center" })); await rest(page);
  });
  for (const theme of ["light", "dark"]) await settingsShot(`r-default-settings-${theme}`, theme);
  // R_ONLY=default: just step 0 and Settings (the 2.7.0 opt-in check).
  if (process.env.R_ONLY === "default") return;
  await setView(true);
  for (const theme of ["light", "dark"]) {
    // 1. Default: the tab (Q1 open in two columns), the side panel and the phone (the index), the phone on Q1.
    await shoot(`r-default-tab-${theme}`, TAB, theme, async page => {
      await openTab(page); await reader(page).getByRole("radio", { name: /^A\. / }).first().waitFor({ timeout: 20_000 }); await rest(page); await sideways(page, "r-default-tab");
    });
    // 1 and 7: the side panel and the phone open on the index, Needs you first and the goal under it.
    await shoot(`r-default-panel-${theme}`, TAB, theme, async page => { await openPanel(page); await rest(page); await sideways(page, "r-default-panel"); });
    await shoot(`r-default-phone-${theme}`, PHONE, theme, async page => { await openPhone(page); await sideways(page, "r-default-phone"); });
    await shoot(`r-default-phone-q1-${theme}`, PHONE, theme, async page => {
      // A phone draws the Overview's Needs-you card, not index rows (invariant 343): Q1 is opened where it is drawn.
      await openPhone(page); const card = await openAsk(page, questionRow(1)); await card.getByRole("radio", { name: /^A\. / }).first().waitFor({ timeout: 20_000 }); await sideways(page, "r-default-phone-q1");
    });
    // 2. Every section but Needs you folded, from its header: each keeps its count and its state in words.
    await shoot(`r-folded-tab-${theme}`, TAB, theme, async page => {
      await openTab(page); for (const label of ["Resources", "Cards", "Agents", "Pull requests", "Tasks"]) await fold(page, label); await rest(page);
    });
    // No phone shot: a phone draws the sections as the dock's tiles, never foldable headers (invariant 225,
    // the-panel-is-needs-you-and-a-dock); r-default-phone shows them.
    // 3. The agents tree: the main agent's folded "3 subagents", opened (one nested a level deeper), a subagent read.
    const subsRow = /subagents? of Main agent$/;
    await shoot(`r-agents-folded-${theme}`, TAB, theme, async page => { await openTab(page); await into(page, subsRow); await rest(page); });
    await shoot(`r-agents-open-${theme}`, TAB, theme, async page => {
      await openTab(page); await pickRow(page, subsRow); await index(page).getByRole("button", { name: /^Index size check/ }).first().waitFor({ timeout: 20_000 });
      // The row only folds: the reader keeps the open question, never the main agent's chat (agents-as-a-tree).
      await reader(page).getByText("Q1", { exact: true }).first().waitFor({ timeout: 5_000 });
      // and the highlight stays on the row the reader shows.
      if (await index(page).getByRole("button", { name: questionRow(1) }).first().getAttribute("aria-selected") !== "true") throw new Error("r-agents-open: the click moved the highlight off Q1");
      await rest(page);
    });
    await shoot(`r-agents-sub-${theme}`, TAB, theme, async page => {
      await openTab(page); await pickRow(page, subsRow); await pickRow(page, /^Scheduler load test/); await rest(page);
    });
    // 4. Pull requests: a stack in the reader (base to top), and All (every stack and the lone PR, merged folded).
    await shoot(`r-prs-stack-${theme}`, TAB, theme, async page => { await openTab(page); await pickRow(page, /^Stack Checkout retries/); await rest(page); });
    await shoot(`r-prs-all-${theme}`, TAB, theme, async page => {
      await openTab(page); await unfold(page, "All pull requests, in the reader"); await index(page).getByRole("button", { name: "All pull requests, in the reader" }).first().click(); await page.waitForTimeout(1500); await rest(page);
    });
    // 5. A card full width in the reader: the chart, and the renders.
    await shoot(`r-card-chart-${theme}`, TAB, theme, async page => { await openTab(page); await pickRow(page, /^Retries per hour/); await rest(page); await sideways(page, "r-card-chart"); });
    await shoot(`r-card-renders-${theme}`, TAB, theme, async page => { await openTab(page); await pickRow(page, /^Renders · #2143/); await rest(page); await sideways(page, "r-card-renders"); });
    // 6. The goal row's overview while asks still wait.
    await shoot(`r-overview-${theme}`, TAB, theme, async page => { await openTab(page); await pickRow(page, /^Overview(\.|$)/); await rest(page); });
    // 8. Keys: Enter on the index moves focus to the reader's first option (its focus ring); b picks B.
    const keys = async page => {
      await openTab(page); await index(page).getByRole("button", { name: questionRow(1) }).first().focus();
      await page.keyboard.press("Enter"); await page.waitForTimeout(600);
      const on = await page.evaluate(() => { const a = document.activeElement; return { role: a?.getAttribute("role"), label: a?.getAttribute("aria-label") ?? "", inReader: !!a?.closest('[data-testid="follow-up-reader"]') }; });
      if (!(on.inReader && on.role === "radio")) throw new Error(`r-keys: Enter left focus on ${JSON.stringify(on)}, not the reader's first option`);
      // The ring is the point of this shot: capture keeps the focus (it blurs by default), and it must be drawn.
      page.keepFocus = true;
      const ring = await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle);
      if (ring === "none") throw new Error("r-keys: the focused option draws no ring");
    };
    await shoot(`r-keys-enter-${theme}`, TAB, theme, async page => { await keys(page); });
    await shoot(`r-keys-b-${theme}`, TAB, theme, async page => {
      await keys(page); await page.keyboard.press("b"); await page.waitForTimeout(600);
      if (await reader(page).getByRole("radio", { name: /^B\. / }).first().getAttribute("aria-checked") !== "true") throw new Error("r-keys: b didn't pick B");
    });
    // rt: the tab feedback (invariants 269-271, 207). The index on the right, its divider, one Back, only what isn't settled.
    // RT_BEFORE=1 (the before render, on a build without these): a missed check is logged and the shot still saves.
    const miss = message => { if (process.env.RT_BEFORE) log(`[before] ${message}`); else throw new Error(message); };
    // Follow-up's Back only: on the phone Paseo's own screen header has a "Back" arrow too.
    const backs = page => page.locator('[data-testid^="follow-up-view-"]').getByRole("button", { name: "Back", exact: true }).filter({ visible: true });
    const oneBack = async (page, name) => { const n = await backs(page).count(); if (n !== 1) miss(`${name}: ${n} Back buttons on screen, want one`); };
    const handle = page => page.locator('[data-testid="follow-up-index-split-handle"]').filter({ visible: true }).first();
    const sideOf = async page => { const [r, i] = await Promise.all([reader(page).boundingBox(), index(page).boundingBox()]); return { reader: r, index: i }; };
    const indexRight = async (page, name) => { const { reader: r, index: i } = await sideOf(page); if (!r || !i || i.x < r.x + r.width - 2) miss(`${name}: the index isn't right of the reader (${JSON.stringify({ r, i })})`); };
    const resetSplit = async page => { if (await handle(page).count()) { await handle(page).focus(); await page.keyboard.press("Enter"); await page.waitForTimeout(400); } };
    // 1. The tab: the index on the right of the reader.
    await shoot(`rt-tab-${theme}`, TAB, theme, async page => { await openTab(page); await resetSplit(page); await indexRight(page, "rt-tab"); await rest(page); await sideways(page, "rt-tab"); });
    // 2. The tab with Paseo's file explorer open (its workspace header toggle, data-testid="workspace-explorer-toggle").
    await shoot(`rt-tab-explorer-${theme}`, TAB, theme, async page => {
      await openTab(page); await resetSplit(page);
      const toggle = page.locator('[data-testid="workspace-explorer-toggle"]').filter({ visible: true }).first();
      await toggle.click({ timeout: 15_000 }); await page.waitForTimeout(1500);
      await indexRight(page, "rt-tab-explorer"); await rest(page); await sideways(page, "rt-tab-explorer");
    });
    // 3. The divider dragged ~200 px left (a wider index), kept over a reload; ← twice on the focused handle widens it.
    await shoot(`rt-divider-${theme}`, TAB, theme, async page => {
      await openTab(page); await resetSplit(page);
      const before = (await index(page).boundingBox()).width;
      const h = await handle(page).boundingBox(); const x = h.x + h.width / 2, y = h.y + h.height / 2;
      await page.mouse.move(x, y); await page.mouse.down(); for (let i = 1; i <= 10; i++) await page.mouse.move(x - 20 * i, y); await page.mouse.up(); await page.waitForTimeout(1200);
      const dragged = (await index(page).boundingBox()).width;
      if (dragged < before + 150) miss(`rt-divider: the drag left the index at ${dragged}px (was ${before}px)`);
      await page.reload(); await view(page, "tab").waitFor({ timeout: 60_000 }).catch(async () => { await openTab(page); }); await page.waitForTimeout(2500);
      const kept = (await index(page).boundingBox()).width;
      if (Math.abs(kept - dragged) > 12) miss(`rt-divider: after a reload the index is ${kept}px, dragged to ${dragged}px`);
      await handle(page).focus(); const v0 = Number(await handle(page).getAttribute("aria-valuenow"));
      await page.keyboard.press("ArrowLeft"); await page.keyboard.press("ArrowLeft"); await page.waitForTimeout(500);
      const v1 = Number(await handle(page).getAttribute("aria-valuenow"));
      if (!(v1 > v0)) miss(`rt-divider: ArrowLeft twice left aria-valuenow at ${v1} (was ${v0})`);
      log(`rt-divider-${theme}: index ${before}px -> dragged ${dragged}px -> after reload ${kept}px; aria-valuenow ${v0} -> ${v1}`);
      await page.keyboard.press("ArrowRight"); await page.keyboard.press("ArrowRight"); await page.waitForTimeout(500);
      await handle(page).evaluate(el => el.blur()); await rest(page);
    });
    // 4. One Back that follows history: Q1 -> its linked card -> Back (Q1) -> Back (the overview).
    const toCard = async page => {
      await openTab(page); await resetSplit(page); await pickRow(page, questionRow(1));
      await reader(page).getByText(/Where retry state could live/).first().click({ timeout: 20_000 }); await page.waitForTimeout(1500);
      await reader(page).getByText(/Where retry state could live/).first().waitFor({ timeout: 10_000 });
    };
    await shoot(`rt-back-card-${theme}`, TAB, theme, async page => { await toCard(page); await oneBack(page, "rt-back-card"); await rest(page); });
    // Q1's row on the Overview moves the Overview's card to Q1, no page and no step of the history (invariant 343,
    // 71b176da3): so Back from the card lands on the Overview with Q1 still on its card, and no Back is left.
    // (rt-back-overview, a second Back from Q1's own page, went with that page.)
    await shoot(`rt-back-question-${theme}`, TAB, theme, async page => {
      await toCard(page); await backs(page).first().click(); await page.waitForTimeout(1500);
      await reader(page).getByRole("radio", { name: /^A\. / }).first().waitFor({ timeout: 10_000 });
      await reader(page).getByText("Q1", { exact: true }).first().waitFor({ timeout: 5_000 });
      const left = await backs(page).count(); if (left) miss(`rt-back-question: ${left} Back on the Overview, want none`); await rest(page);
    });
    // 5. The side panel at Paseo's default sidebar width: a row open in the reader, then the PRs tile's list.
    const tile = (page, label) => page.locator('[data-testid="follow-up-dock"]').filter({ visible: true }).first().getByRole("button", { name: new RegExp(`^${label}\\b.*the list here$`) }).first();
    const showAll = page => page.getByText(/^Show all \d+$/).filter({ visible: true });
    const narrow = (prefix, vp, open) => {
      // (-back-row left in 76f947db3: a narrow view has no ask rows; its Overview card steps through the asks in place.)
      shoots.push([`${prefix}-back-tile-${theme}`, vp, async page => { await open(page); await tile(page, "PRs").click({ timeout: 15_000 }); await page.waitForTimeout(1200); await oneBack(page, `${prefix}-back-tile`); await sideways(page, `${prefix}-back-tile`); }]);
      // The PRs list: this seed has no settled top-level PR (the merged one is in a stack), so "Show all N" may not show.
      shoots.push([`${prefix}-unsettled-panel-${theme}`, vp, async page => {
        await open(page); await tile(page, "PRs").click({ timeout: 15_000 }); await page.waitForTimeout(1200);
        log(`${prefix}-unsettled-panel-${theme}: ${await showAll(page).count()} "Show all N" under the PRs list`); await sideways(page, `${prefix}-unsettled-panel`);
      }]);
      // The Tasks list: three open, the done one behind "Show all 4".
      shoots.push([`${prefix}-unsettled-tasks-${theme}`, vp, async page => {
        await open(page); await tile(page, "Tasks").click({ timeout: 15_000 }); await page.waitForTimeout(1200);
        if (!await showAll(page).count()) miss(`${prefix}-unsettled-tasks: no "Show all N" under the Tasks list`);
        await sideways(page, `${prefix}-unsettled-tasks`);
      }]);
    };
    const shoots = [];
    narrow("rt-narrow", TAB, async page => { await openPanel(page); await rest(page); });
    narrow("rt-phone", PHONE, openPhone);
    for (const [name, vp, drive] of shoots) await shoot(name.replace(/^rt-narrow-unsettled-/, "rt-unsettled-"), vp, theme, async page => { await drive(page); await rest(page); });
    // 6. The tab's Pull requests and Tasks: open ones only, each section ending with "Show all N".
    const unsettledTab = async (page, name) => {
      for (const label of ["Agents", "Resources", "Spec and linked", "Cards"]) await fold(page, label).catch(() => {});
      // Pull requests and Tasks start folded (invariant 264): open them to see where each list ends.
      for (const label of ["Pull requests", "Tasks"]) {
        const head = index(page).getByRole("button", { name: new RegExp(`^${label}(,|$)`) }).first();
        if (await head.count() && await head.getAttribute("aria-expanded") === "false") { await head.click(); await page.waitForTimeout(300); }
      }
      const n = await index(page).getByText(/^Show all \d+$/).filter({ visible: true }).count();
      log(`${name}: ${n} "Show all N" row(s) in the index`);
      if (n < 1) miss(`${name}: no "Show all N" row in the index (Tasks has a done one)`);
    };
    await shoot(`rt-unsettled-tab-${theme}`, TAB, theme, async page => { await openTab(page); await resetSplit(page); await unsettledTab(page, "rt-unsettled-tab"); await rest(page); });
        // 8. A working agent's icon in the tab's Agents section: the shared Spinner (accessibilityLabel "Working").
    await shoot(`rt-agents-${theme}`, TAB, theme, async page => {
      await openTab(page); await resetSplit(page); await pickRow(page, subsRow);
      await index(page).getByRole("button", { name: /^Index size check/ }).first().waitFor({ timeout: 20_000 });
      await index(page).getByRole("button", { name: /^Agents(,|$)/ }).first().evaluate(el => el.scrollIntoView({ block: "start" }));
      const spinning = await index(page).locator('[aria-label="Working"]').filter({ visible: true }).count();
      log(`rt-agents-${theme}: ${spinning} Spinner(s) in the index`);
      if (!spinning) miss("rt-agents: no working agent's Spinner in the index");
      await rest(page);
    });
    // mc: a row's title line is the row's (invariant 275). A press at a question row's centre (Playwright's element click)
    // opens the row and never answers it; the side panel's PRs list ends with "See all pull requests".
    // RT_BEFORE=1: a missed check is logged and the shot still saves (the before render shows the bug).
    const openQs = async (w = ws) => ((await call("follow.get", { workspaceId: w.workspaceId }))?.workspace?.questions ?? []).filter(q => !q.answer && !q.closed);
    // A question the click answered is asked again (same words), so the next shot still has it to click.
    const reask = async (q, w = ws) => { await call("follow.ask-question", { agentId: w.agentId, title: q.title, question: q.question, options: q.options.map(o => ({ letter: o.letter, label: o.label, ...(o.consequence ? { consequence: o.consequence } : {}) })), recommend: q.recommend ?? undefined }); await new Promise(r => setTimeout(r, 2000)); };
    const MC_Q = /Show the retry banner to guest shoppers too\?/;
    /** Clicks `target`'s centre, then checks nothing answered: no Sending/Sent on it, and every open question still open. */
    // `w`: the workspace whose questions the row carries; `pageWord`: also look for Sending/Sent anywhere on the page
    // (off on Home, whose status strip and Sending group always say it).
    // `at`: click this element's centre instead of the row's (Home: the title line, invariant 275).
    const centreCheck = async (page, name, target, opened, { w = ws, pageWord = true, at = null } = {}) => {
      const before = await openQs(w); const box = await target.boundingBox();
      const hit = at ? await at.boundingBox() : box;
      log(`${name}: clicking ${at ? "the title line's centre" : "the row's centre"} at (${Math.round(hit.x + hit.width / 2)}, ${Math.round(hit.y + hit.height / 2)}), row ${Math.round(box.width)}x${Math.round(box.height)}`);
      await (at ?? target).click(); await page.waitForTimeout(900);
      const held = (await target.innerText().catch(() => "")).match(/\b(Sending|Sent|Signing off)\b/)?.[0];
      const pageHeld = pageWord ? (await page.evaluate(() => document.body.innerText)).match(/\b(Sending|Sent)\b/)?.[0] : undefined;
      // The moment after the click (a chip answer shows "Sending" while it holds), then the record once any hold is over.
      await page.screenshot({ path: join(out, `follow-up-${name}-moment.png`), animations: "disabled", caret: "hide" });
      const crash = (await page.evaluate(() => document.body.innerText)).match(/Plugin failed[^\n]*/)?.[0];
      let openErr = null; if (opened) try { await opened(); } catch (e) { openErr = e; }
      await page.waitForTimeout(7000);
      const after = await openQs(w); const gone = before.filter(q => !after.some(a => a.id === q.id));
      const ok = !held && !pageHeld && !gone.length && !crash;
      log(`${name}: check ${ok ? "PASS" : "FAIL"}: row ${Math.round(box.height)} px, row word ${held ?? "none"}, page word ${pageHeld ?? "none"}, answered ${gone.map(q => `"${q.title}"`).join(", ") || "none"}, ${crash ? `blanked: ${crash.slice(0, 100)}` : "no Plugin failed"}`);
      for (const q of gone) await reask(q, w);
      if (!ok) miss(`${name}: ${crash ? `the click blanked the surface (${crash.slice(0, 100)})` : `a press at the row's centre answered (${held ?? pageHeld ?? "answer recorded"})`}`);
      if (openErr) throw openErr;
    };
    const mcShoot = (name, vp, drive) => shoot(name, vp, theme, async page => { await drive(page); await rest(page); });
    // 1. The index in the tab: Needs you's question rows with their chips.
    await mcShoot(`mc-index-${theme}`, TAB, async page => {
      await openTab(page); await resetSplit(page);
      const rows = await index(page).getByRole("button", { name: /\bQ\d+\b/ }).count();
      log(`mc-index-${theme}: ${rows} question row(s) in the index`); await sideways(page, "mc-index");
    });
    // 2. The centre of an index question row that isn't selected (Q1 is): the question opens in the reader, unanswered.
    await mcShoot(`mc-index-click-${theme}`, TAB, async page => {
      await openTab(page); await resetSplit(page);
      const row = index(page).getByRole("button", { name: MC_Q }).first();
      await row.waitFor({ timeout: 20_000 });
      if (await row.getAttribute("aria-selected") === "true") throw new Error("mc-index-click: the row is selected before the click");
      // Invariant 275 clears the centre only over a single chip line: once the line wraps (the 2000 copy's wider index
      // draws whole labels on two lines, 88 px against 62) a centre press may land on the first line, and the title line
      // is what opens the row. A wrapped row is pressed on its title line; a one-line row keeps the centre press.
      const lines = await row.evaluate(el => new Set([...el.querySelectorAll('[role="button"]')].filter(b => b !== el && b.getBoundingClientRect().height > 0).map(b => Math.round(b.getBoundingClientRect().top))).size);
      const wrapped = lines > 1;
      if (wrapped) log(`mc-index-click-${theme}: the chips wrap onto ${lines} lines, so the press goes on the title line (invariant 275)`);
      await centreCheck(page, `mc-index-click-${theme}`, row, async () => {
        const shown = await reader(page).getByText(MC_Q).first().isVisible().catch(() => false);
        if (!shown) miss(`mc-index-click-${theme}: the reader didn't open the question`); else log(`mc-index-click-${theme}: the reader shows the question`);
      }, wrapped ? { at: row.getByText(MC_Q).first() } : {});
    });
    // 3. The phone (390x844): the index's question rows with chips, a centre tap on one.
    await mcShoot(`mc-phone-${theme}`, PHONE, async page => {
      await openPhone(page);
      // A phone's asks are the Overview card's steps (invariant 343): the press is on a step, the ask shows on the card.
      const row = askStep(page, MC_Q);
      await row.waitFor({ timeout: 20_000 }); await row.evaluate(el => el.scrollIntoView({ block: "center" })); await page.waitForTimeout(400);
      await centreCheck(page, `mc-phone-${theme}`, row, async () => {
        const shown = await askCard(page).getByText(MC_Q).first().isVisible().catch(() => false);
        if (!shown) miss(`mc-phone-${theme}: the tap didn't open the question`); else log(`mc-phone-${theme}: the reader shows the question`);
      });
      await sideways(page, "mc-phone");
    });
    // 3b. The phone with a one-line title (Q3 "Alert threshold for retry spikes?"): the chip line right under one line.
    const MC_SHORT = /Alert threshold for retry spikes\?/;
    await mcShoot(`mc-phone-short-${theme}`, PHONE, async page => {
      await openPhone(page);
      // A phone's asks are the Overview card's steps (invariant 343): the press is on a step, the ask shows on the card.
      const row = askStep(page, MC_SHORT);
      await row.waitFor({ timeout: 20_000 }); await row.evaluate(el => el.scrollIntoView({ block: "center" })); await page.waitForTimeout(400);
      await centreCheck(page, `mc-phone-short-${theme}`, row, async () => {
        const shown = await askCard(page).getByText(MC_SHORT).first().isVisible().catch(() => false);
        if (!shown) miss(`mc-phone-short-${theme}: the tap didn't open the question`); else log(`mc-phone-short-${theme}: the reader shows the question`);
      });
      await sideways(page, "mc-phone-short");
    });
    // 4. Desktop Home: a Needs-you question row in the wide layout (Billing retries: a one-line title over its chip
    // line), a centre click on it. The view-r workspace's own Home row is a repairs row with no chips.
    const billing = seeded.workspaces.find(w => w.key === "billing");
    await mcShoot(`mc-home-${theme}`, TAB, async page => {
      // Fresh state: the seeded card_declined question is open (asked again if an earlier click answered it).
      const qs = await openQs(billing); const q = qs.find(x => /card_declined/.test(x.question ?? x.title));
      if (q) billing.mcQ ??= q; else if (billing.mcQ) { log(`mc-home-${theme}: asking the Billing retries question again`); await reask(billing.mcQ, billing); await new Promise(r => setTimeout(r, 3000)); }
      else throw new Error("mc-home: Billing retries has no card_declined question to click");
      await openHome(page); await page.setViewportSize(TAB); await page.waitForTimeout(1500);
      const row = await homeRow(page, billing.title);
      log(`mc-home-${theme}: row text ${JSON.stringify((await row.innerText()).replace(/\s+/g, " ").slice(0, 220))}`);
      // What sits at the row's centre (no click there): a wrapped chip line may reach it (invariant 275).
      const rb = await row.boundingBox();
      const atCentre = await page.evaluate(([x, y]) => {
        const el = document.elementFromPoint(x, y); if (!el) return "nothing";
        const btn = el.closest('[role="button"],button'); const label = btn?.getAttribute("aria-label") ?? "";
        return `<${el.tagName.toLowerCase()}> "${(el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60)}" in ${btn ? `button "${label.slice(0, 80)}"` : "no button"}`;
      }, [rb.x + rb.width / 2, rb.y + rb.height / 2]);
      log(`mc-home-${theme}: row ${Math.round(rb.height)} px; at its centre (${Math.round(rb.x + rb.width / 2)}, ${Math.round(rb.y + rb.height / 2)}): ${atCentre}`);
      const title = row.getByText(billing.title, { exact: true }).first();
      await centreCheck(page, `mc-home-${theme}`, row, async () => {
        const selected = await row.getAttribute("aria-selected", { timeout: 3000 }).catch(() => "gone");
        log(`mc-home-${theme}: the row is ${selected === "true" ? "selected (its pane open)" : `not selected (aria-selected ${selected})`}`);
      }, { w: billing, pageWord: false, at: title });
    });
    // 5. The side panel's PRs tile list, ending with the link to every PR.
    await mcShoot(`mc-prs-link-${theme}`, TAB, async page => {
      await openPanel(page); await rest(page); await tile(page, "PRs").click({ timeout: 15_000 }); await page.waitForTimeout(1200);
      const link = page.getByText("See all pull requests", { exact: true }).filter({ visible: true });
      const old = await page.getByText("All pull requests, base to top", { exact: true }).filter({ visible: true }).count();
      log(`mc-prs-link-${theme}: "See all pull requests" ${await link.count()}, "All pull requests, base to top" ${old}`);
      if (!await link.count()) miss(`mc-prs-link-${theme}: no "See all pull requests" link under the PRs list`);
      else await link.first().evaluate(el => el.scrollIntoView({ block: "center" }));
    });
    // pd: the side panel drives the tab (invariant 278). With the new view on, beside the workspace's Follow-up tab the
    // sidebar's panel draws the view's column; a press there opens the row in the tab's reader, the tab's row is
    // highlighted there, and the tab drops its own column while the panel's is on screen. Each check logs PASS/FAIL and
    // the shot still saves.
    const pdCheck = (name, ok, detail) => log(`${name}: ${ok ? "PASS" : "FAIL"} ${detail}`);
    const vis = (page, id) => page.locator(`[data-testid="${id}"]`).filter({ visible: true });
    const column = page => vis(page, "follow-up-panel-column").first();
    const splitShown = async page => (await vis(page, "follow-up-index-split").count()) > 0;
    const readerHead = async page => ((await reader(page).innerText().catch(() => "")) || "").replace(/\s+/g, " ").trim().slice(0, 90);
    const colSelected = async page => { const b = column(page).locator('[aria-selected="true"]').first(); return await b.count() ? ((await b.getAttribute("aria-label")) || (await b.innerText())).replace(/\s+/g, " ").slice(0, 70) : null; };
    const tabAndPanel = async (page, vp = TAB) => {
      await openTab(page); await page.setViewportSize(vp); await page.waitForTimeout(800);
      await page.keyboard.press("Control+k"); await page.keyboard.type("Follow-up: open in the side panel");
      await page.getByText("Follow-up: open in the side panel").first().waitFor(); await page.keyboard.press("Enter");
      await column(page).waitFor({ timeout: 30_000 }).catch(() => undefined); await page.waitForTimeout(1500);
    };
    const pdState = async (page, name) => {
      const st = { column: await column(page).count() > 0, split: await splitShown(page), reader: await readerHead(page), highlighted: await colSelected(page) };
      log(`${name}: panel column ${st.column ? "on screen" : "absent"}, tab's own column ${st.split ? "shown" : "dropped"}, reader "${st.reader}", panel highlight ${st.highlighted ? `"${st.highlighted}"` : "none"}`);
      return st;
    };
    await shoot(`pd-both-${theme}`, TAB, theme, async page => {
      await tabAndPanel(page); const st = await pdState(page, `pd-both-${theme}`);
      pdCheck(`pd-both-${theme}`, st.column && !st.split && !!st.highlighted, "(column on screen, tab reader full width, the tab's row highlighted)");
      await rest(page); await sideways(page, "pd-both").catch(e => log(`pd-both-${theme}: FAIL ${e.message}`));
    });
    await shoot(`pd-click-${theme}`, TAB, theme, async page => {
      await tabAndPanel(page); const before = await pdState(page, `pd-click-${theme} before`);
      const target = column(page).getByRole("button", { name: /^Payments data model/ }).first();
      await target.click({ timeout: 15_000 }).catch(e => log(`pd-click-${theme}: FAIL no "Payments data model" row in the panel column (${e.message.split("\n")[0]})`));
      await page.waitForTimeout(1500);
      const after = await pdState(page, `pd-click-${theme} after`);
      pdCheck(`pd-click-${theme}`, after.reader !== before.reader && /Payments data model/.test(after.reader) && /Payments data model/.test(after.highlighted ?? "") && !after.split,
        `(reader "${before.reader.slice(0, 40)}" -> "${after.reader.slice(0, 40)}", highlight "${before.highlighted}" -> "${after.highlighted}")`);
      await rest(page);
    });
    await shoot(`pd-files-${theme}`, TAB, theme, async page => {
      await tabAndPanel(page);
      const files = page.getByRole("tab", { name: /^Files/ }).or(page.getByRole("button", { name: /^Files$/ })).or(page.getByText("Files", { exact: true })).filter({ visible: true }).last();
      await files.click({ timeout: 15_000 }); await page.waitForTimeout(1500);
      const st = await pdState(page, `pd-files-${theme}`);
      pdCheck(`pd-files-${theme}`, !st.column && st.split, "(sidebar on Files: the tab's own column is back)");
      await rest(page);
    });
    await shoot(`pd-closed-${theme}`, TAB, theme, async page => {
      await tabAndPanel(page);
      await vis(page, "workspace-explorer-toggle").first().click({ timeout: 15_000 }); await page.waitForTimeout(1500);
      const st = await pdState(page, `pd-closed-${theme}`);
      pdCheck(`pd-closed-${theme}`, !st.column && st.split, "(sidebar closed: the tab's own column is back)");
      const q1 = await page.evaluate(() => {
        const r = [...document.querySelectorAll('[data-testid="follow-up-reader"]')].find(e => e.getBoundingClientRect().width > 0); if (!r) return "no reader";
        const q = [...r.querySelectorAll("*")].find(e => e.children.length === 0 && e.textContent.trim() === "Q1"); if (!q) return "no Q1 element";
        const w = document.createTreeWalker(r, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode()) && !/Where should retry state live/.test(n.textContent));
        if (!n) return "no title text"; const rg = document.createRange(); rg.selectNodeContents(n); const rs = [...rg.getClientRects()]; const last = rs[rs.length - 1];
        const qb = q.getBoundingClientRect(); return `${Math.abs(qb.top + qb.height / 2 - (last.top + last.height / 2)) < last.height / 2 ? "on the title's last line" : "on its own line"} (title ${rs.length} line rect(s), last mid ${Math.round(last.top + last.height / 2)}, Q1 mid ${Math.round(qb.top + qb.height / 2)})`;
      });
      log(`pd-closed-${theme}: Q1 ${q1}`);
      await rest(page);
    });
    const NARROW = { width: 1000, height: 800 };
    const Q1 = /Where should retry state live/;
    // The tab's state at any width: its own index (the narrow tab's follow-up-index; the panel's column carries its own
    // testID), the reader and its width against the tab's view, Back, "Showing in the tab" anywhere, sideways scroll.
    const tabState = async (page, name) => {
      const st = await pdState(page, name);
      st.tabIndex = await vis(page, "follow-up-index").count() > 0;
      st.readerOn = await vis(page, "follow-up-reader").count() > 0;
      st.readerShare = await page.evaluate(() => {
        const r = [...document.querySelectorAll('[data-testid="follow-up-reader"]')].find(e => e.getBoundingClientRect().width > 0);
        const v = r?.closest('[data-testid="follow-up-view-r"]'); return r && v ? Math.round(100 * r.getBoundingClientRect().width / v.getBoundingClientRect().width) : 0;
      });
      st.back = await vis(page, "follow-up-back").count() > 0;
      st.showing = /Showing in the tab/.test(await page.evaluate(() => document.body.innerText));
      st.wide = await page.evaluate(() => document.documentElement.scrollWidth);
      log(`${name}: tab index ${st.tabIndex ? "shown" : "absent"}, reader ${st.readerOn ? `on (${st.readerShare}% of the tab's view)` : "absent"}, Back ${st.back ? "shown" : "absent"}, "Showing in the tab" ${st.showing ? "PRESENT" : "absent"}, page ${st.wide} px wide`);
      return st;
    };
    const filesTab = page => page.getByRole("tab", { name: /^Files/ }).or(page.getByRole("button", { name: /^Files$/ })).or(page.getByText("Files", { exact: true })).filter({ visible: true }).last();
    const pressPdm = async (page, name) => {
      await column(page).getByRole("button", { name: /^Payments data model/ }).first().click({ timeout: 15_000 })
        .catch(e => log(`${name}: FAIL no "Payments data model" row in the panel column (${e.message.split("\n")[0]})`));
      await page.waitForTimeout(1500);
    };
    await shoot(`pd-narrow-${theme}`, NARROW, theme, async page => {
      await tabAndPanel(page, NARROW); const st = await tabState(page, `pd-narrow-${theme}`);
      const ok = !st.tabIndex && st.readerOn && st.readerShare >= 95 && Q1.test(st.reader) && /\bQ1\b/.test(st.reader) && st.column && Q1.test(st.highlighted ?? "") && !st.showing && st.wide <= NARROW.width;
      pdCheck(`pd-narrow-${theme}`, ok, `(1000 px: no tab index, reader full width showing Q1, panel column with Q1 highlighted ("${st.highlighted}"), no "Showing in the tab", page ${st.wide} px)`);
      await rest(page);
    });
    await shoot(`pd-narrow-click-${theme}`, NARROW, theme, async page => {
      await tabAndPanel(page, NARROW); const before = await tabState(page, `pd-narrow-click-${theme} before`);
      await pressPdm(page, `pd-narrow-click-${theme}`);
      const after = await tabState(page, `pd-narrow-click-${theme} after`);
      pdCheck(`pd-narrow-click-${theme}`, after.reader !== before.reader && /Payments data model/.test(after.reader) && /Payments data model/.test(after.highlighted ?? "") && !after.tabIndex && after.wide <= NARROW.width,
        `(reader "${before.reader.slice(0, 40)}" -> "${after.reader.slice(0, 40)}", highlight "${before.highlighted}" -> "${after.highlighted}")`);
      await rest(page);
    });
    await shoot(`pd-narrow-hidden-index-${theme}`, NARROW, theme, async page => {
      await tabAndPanel(page, NARROW); await pressPdm(page, `pd-narrow-hidden-${theme}`);
      await filesTab(page).click({ timeout: 15_000 }); await page.waitForTimeout(1500);
      const r = await tabState(page, `pd-narrow-hidden-reader-${theme}`);
      await page.screenshot({ path: join(out, `follow-up-pd-narrow-hidden-reader-${theme}.png`), animations: "disabled", caret: "hide" });
      pdCheck(`pd-narrow-hidden-reader-${theme}`, !r.column && r.readerOn && r.back && /Payments data model/.test(r.reader) && !r.tabIndex && r.wide <= NARROW.width,
        `(sidebar on Files: reader keeps "${r.reader.slice(0, 40)}" with Back ${r.back ? "shown" : "absent"})`);
      await vis(page, "follow-up-back").first().click({ timeout: 15_000 }).catch(e => log(`pd-narrow-hidden-${theme}: FAIL no Back (${e.message.split("\n")[0]})`));
      await page.waitForTimeout(1500);
      const i = await tabState(page, `pd-narrow-hidden-index-${theme}`);
      pdCheck(`pd-narrow-hidden-index-${theme}`, i.tabIndex && !i.column && i.wide <= NARROW.width, "(after Back: the tab's own index is there)");
      await rest(page);
    });
  }

  // 9. A PR with a failing optional check: Add to repairs beside it (both themes first), then after the click.
  const addBtn = page => reader(page).getByRole("button", { name: /^Add e2e \(visual\) to the repairs for #2160/ }).first();
  for (const theme of ["light", "dark"]) await shoot(`r-pr-optional-${theme}`, TAB, theme, async page => { await openTab(page); await pickRow(page, /^#2160 /); await addBtn(page).waitFor({ timeout: 20_000 }); await rest(page); });
  for (const theme of ["light", "dark"]) await shoot(`r-pr-optional-added-${theme}`, TAB, theme, async page => {
    await openTab(page); await pickRow(page, /^#2160 /);
    if (await addBtn(page).isVisible()) await addBtn(page).click();
    await reader(page).getByText("In repairs", { exact: true }).first().waitFor({ timeout: 30_000 });
    // The queued repair, once the engine has built it: the shot shows the queue, not the moment before.
    await reader(page).getByText(/added by the developer/).first().waitFor({ timeout: 60_000 }); await rest(page);
  });
  // 10. The beta off (Display enable_workspace_view_beta): the previous view unchanged, and Settings with the switch
  // off. Then off stays, the default.
  await setView(false);
  for (const theme of ["light", "dark"]) {
    await shoot(`r-off-tab-${theme}`, TAB, theme, async page => {
      await openTab(page); if (await page.locator('[data-testid="follow-up-view-r"]').filter({ visible: true }).count()) throw new Error("r-off: the new view draws with the setting off"); await rest(page);
    });
    await settingsShot(`r-off-settings-${theme}`, theme);
  }
  await setView(false);
}
