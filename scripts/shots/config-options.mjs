// --only config-options: moved from scripts/screenshots.mjs (one file per scene, AGENTS.md "Screenshots and the gallery").
import { homeRow } from "../ui-home.mjs";
import { askPlace } from "../view-ask.mjs";

/** The screenshot script's helpers and run state (scripts/screenshots.mjs `kit`), set before the scene runs. */
let kit;

export default {
  names: ["config-options"],
  review: true,
  init: k => { kit = k; },
  run: ({ shoot, call, seeded }) => configOptionShots({ shoot, call, seeded }),
};

/**
 * More config options (`--only config-options`, off-means-fully-off): Settings → Display (Chats) and Settings → Agents (Summaries with its switch and cost), all on and then off; Billing retries' chat with
 * the panel docked beside it (desktop) and alone (phone) with the pill and the chat's cards on, then Cards in the chat and
 * the pill off; the panel's Spec, agent and recovery card with and without its Summary row; Home's row menu with and
 * without Rewrite summary; and the new workspace view docked beside the chat, on and off. Desktop 1440 and 390, light and dark. Each off shot fails on what the switch should remove,
 * and every shot on sideways scroll.
 */
async function configOptionShots({ shoot, call, seeded }) {
  const { DESKTOP, PHONE, WORKSPACES, actPlanned, openChat, openHome, openSettingsAt } = kit;
  const billing = seeded.workspaces.find(w => w.key === "billing");
  const spec = WORKSPACES.find(w => w.key === "billing");
  const set = values => actPlanned(call, billing.agentId, "set_display", { values });
  const ON = { enable_summaries: true, enable_chat_cards: true, enable_composer_pill: true, enable_workspace_view_beta: false };
  const OFF = { enable_summaries: false, enable_chat_cards: false, enable_composer_pill: false };
  const vis = (page, text) => page.getByText(text, { exact: true }).filter({ visible: true }).first();
  // Follow-up's own layout must not widen the page. A failure names Follow-up's elements past the right edge (inside a
  // follow-up-* testid, no ancestor inside the viewport clipping it). The host's own elements are logged, not failed:
  // the phone shots open the chat at desktop width and then narrow, and Paseo's composer textarea keeps its desktop
  // width under the view (2026-12-17: about twice the phone's width, no Follow-up ancestor, no Follow-up element
  // past the edge).
  const noSideways = async (page, name) => {
    const width = page.viewportSize().width;
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    if (scrollWidth <= width) return;
    const { ours, host } = await page.evaluate(w => {
      const say = el => { const r = el.getBoundingClientRect(); const id = el.closest("[data-testid]")?.getAttribute("data-testid") ?? "?"; return `${el.tagName.toLowerCase()} in ${id} x ${Math.round(r.left)}..${Math.round(r.right)} "${(el.textContent ?? "").trim().slice(0, 40)}"`; };
      const past = [...document.querySelectorAll("body *")].filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.right > w + 1; });
      const ours = past.filter(el => {
        const root = el.closest('[data-testid^="follow-up"]'); if (!root) return false;
        // A clipper counts only inside the viewport: one that is itself past the edge still lets the page scroll to it.
        for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) if (getComputedStyle(a).overflowX !== "visible" && a.getBoundingClientRect().right <= w + 1) return false;
        return true;
      }).sort((a, b) => a.getBoundingClientRect().width - b.getBoundingClientRect().width);
      return { ours: ours.slice(0, 5).map(say), host: past.filter(el => !el.closest('[data-testid^="follow-up"]')).sort((a, b) => a.getBoundingClientRect().width - b.getBoundingClientRect().width).slice(0, 3).map(say) };
    }, width);
    if (ours.length) throw new Error(`${name} scrolls sideways (${scrollWidth} > ${width}): ${ours.join("; ")}`);
    console.log(`[shots] ${name}: the page is ${scrollWidth} px wide from the host's elements, not Follow-up's: ${host.join("; ") || "none named"}`);
  };
  const pill = page => page.getByRole("button", { name: /^Follow-up · / }).filter({ visible: true });
  // The chat's Follow-up cards: the brief card's lines, and the repair and answer cards' headers.
  const cards = page => page.getByText(/^(Needs you: |Waiting on your answer to |It didn.t say what it needs|Finished|Decision|Follow-up sent |Your answer)/).filter({ visible: true });
  for (const theme of ["light", "dark"]) for (const [device, size] of [["desktop", DESKTOP], ["phone", PHONE]]) {
    for (const [state, values] of [["on", ON], ["off", OFF]]) {
      await set(values);
      await shoot(`cfg-settings-chats-${state}-${device}-${theme}`, size, theme, async page => {
        await page.setViewportSize(size); await openSettingsAt(page, "display", size);
        await vis(page, "Cards in the chat").waitFor({ timeout: 60_000 });
        await vis(page, "Chats").evaluate(el => el.scrollIntoView({ block: "start" }));
        await page.waitForTimeout(600); await noSideways(page, "cfg-settings-chats");
      });
      await shoot(`cfg-settings-agents-${state}-${device}-${theme}`, size, theme, async page => {
        await page.setViewportSize(size); await openSettingsAt(page, "agents", size);
        // What a job costs opens under its model.
        await page.getByRole("button", { name: /^Summaries model: / }).filter({ visible: true }).first().click({ timeout: 60_000 });
        await page.getByText(/Up to 6 short calls an hour/).filter({ visible: true }).first().waitFor({ timeout: 60_000 });
        await vis(page, "Summaries").evaluate(el => { el.scrollIntoView({ block: "start" }); for (let p = el.parentElement; p; p = p.parentElement) if (p.scrollHeight > p.clientHeight && getComputedStyle(p).overflowY !== "visible") { p.scrollTop -= 120; break; } });
        await page.waitForTimeout(600); await noSideways(page, "cfg-settings-agents");
      });
      // Settings → Pull requests → How they ship (2.9; Following before): set_pr_workflow without a repository changes the
      // rule's workflow for other repositories (shared/workflows.ts), so its fold shows Review comments in every choice
      // (Fix and reply, Fix only, Off), once per device and theme. Fix with (the command) follows it, and hides under Off.
      if (state === "on") for (const choice of ["reply", "fix", "off"]) {
        await actPlanned(call, billing.agentId, "set_pr_workflow", { reviewComments: choice });
        const view = await call("follow.pr-workflow", {});
        const workflow = view.workflows.find(w => w.id === view.rule.other);
        if (workflow?.reviewComments !== choice) throw new Error(`cfg-shipping-${choice}: the rule's workflow reads ${workflow?.reviewComments}`);
        const label = { reply: "Fix and reply", fix: "Fix only", off: "Off" }[choice];
        await shoot(`cfg-shipping-${choice}-${device}-${theme}`, size, theme, async page => {
          await page.setViewportSize(size); await openSettingsAt(page, "prs", size);
          await vis(page, "How they ship").waitFor({ timeout: 60_000 }); await kit.openSettingsFold(page, /^Ways to ship/);
          const fold = page.getByRole("button", { name: new RegExp(`^(Show|Hide) ${workflow.name}'s settings$`) }).filter({ visible: true }).first();
          if (await fold.getAttribute("aria-expanded") !== "true") await fold.click();
          await vis(page, "Review comments").waitFor();
          await fold.evaluate(el => el.scrollIntoView({ block: "start" }));
          await page.getByText(label, { exact: true }).filter({ visible: true }).first().waitFor();
          const fixWith = await vis(page, "Fix with").count();
          if (choice === "off" && fixWith) throw new Error("cfg-shipping-off: Fix with shows under Off");
          if (choice !== "off" && !fixWith) throw new Error(`cfg-shipping-${choice}: no Fix with row`);
          await page.waitForTimeout(600); await noSideways(page, "cfg-shipping");
        });
      }
      await actPlanned(call, billing.agentId, "set_pr_workflow", { reviewComments: "reply" });
      await shoot(`cfg-chat-${state}-${device}-${theme}`, size, theme, async page => {
        await page.setViewportSize(DESKTOP); await openChat(page, spec.title, spec.prompt);
        // Paseo's own chat, nothing of Follow-up's docked (the panel has its own shot below).
        if (device === "phone") await page.setViewportSize(PHONE);
        await page.getByPlaceholder(/^(Message the agent|Message, @files)/).filter({ visible: true }).first().waitFor({ timeout: 60_000 });
        await page.waitForTimeout(2500);
        if (state === "on") { await pill(page).first().waitFor({ timeout: 30_000 }); if (!await cards(page).count()) throw new Error("cfg-chat-on: no Follow-up card in the chat"); }
        else { if (await pill(page).count()) throw new Error("cfg-chat-off: the pill shows with it off"); if (await cards(page).count()) throw new Error(`cfg-chat-off: a Follow-up card shows with Cards in the chat off: ${await cards(page).first().innerText()}`); }
        await noSideways(page, "cfg-chat");
      });
      await shoot(`cfg-panel-${state}-${device}-${theme}`, size, theme, async page => {
        await page.setViewportSize(DESKTOP); await openChat(page, spec.title, spec.prompt);
        await page.getByRole("button", { name: "Follow-up", exact: true }).last().click();
        if (device === "phone") await page.setViewportSize(PHONE);
        const fold = page.getByRole("button", { name: /^Spec, agent and recovery/ }).filter({ visible: true }).first();
        await fold.waitFor({ timeout: 60_000 }); await fold.evaluate(el => el.scrollIntoView({ block: "start" }));
        if (!await vis(page, "Main agent").count()) await fold.click();
        await vis(page, "Main agent").waitFor({ timeout: 30_000 });
        await page.waitForTimeout(800);
        const summaryRow = await page.getByText("Summary", { exact: true }).filter({ visible: true }).count();
        if (state === "off" && summaryRow) throw new Error("cfg-panel-off: the Summary row shows with Summaries off");
        if (state === "on" && !summaryRow) throw new Error("cfg-panel-on: no Summary row");
        await noSideways(page, "cfg-panel");
      });
      // The new workspace view (#489) with the switches on and off: off, no pill, no chat card, no Summary.
      await set({ ...values, enable_workspace_view_beta: true });
      await shoot(`cfg-newview-${state}-${device}-${theme}`, size, theme, async page => {
        await page.setViewportSize(DESKTOP); await openChat(page, spec.title, spec.prompt);
        await page.getByRole("button", { name: "Follow-up", exact: true }).last().click();
        if (device === "phone") await page.setViewportSize(PHONE);
        await page.waitForTimeout(2500);
        // The view is drawn: its index rows, or on a phone the Overview's Needs-you card (invariant 343).
        await askPlace(page);
        if (state === "off" && await pill(page).count()) throw new Error("cfg-newview-off: the pill shows with it off");
        if (state === "off" && await cards(page).count()) throw new Error("cfg-newview-off: a Follow-up card shows with Cards in the chat off");
        if (await page.getByText(/^Summary$|Writing a summary/).filter({ visible: true }).count() && state === "off") throw new Error("cfg-newview-off: a Summary shows");
        await noSideways(page, "cfg-newview");
      });
      await set({ ...values, enable_workspace_view_beta: false });
      if (device === "desktop") await shoot(`cfg-menu-${state}-${theme}`, size, theme, async page => {
        await openHome(page); await page.setViewportSize(size);
        await (await homeRow(page, spec.title)).click({ button: "right", position: { x: 160, y: 18 } });
        const menu = page.getByRole("menu", { name: `Actions for ${spec.title}` }).filter({ visible: true }).first();
        await menu.waitFor({ timeout: 30_000 }); await page.waitForTimeout(400);
        const rewrite = await menu.getByText("Rewrite summary", { exact: true }).count();
        if (state === "off" && rewrite) throw new Error("cfg-menu-off: Rewrite summary is offered with Summaries off");
        if (state === "on" && !rewrite) throw new Error("cfg-menu-on: no Rewrite summary");
      });
    }
  }
  await set(ON);
}
